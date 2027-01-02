"""AgnoMemoryService 单元测试：冲突覆盖更新、去重、小模型对账、检索与 CRUD。"""

from __future__ import annotations

import json
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest
from agno.db.schemas import UserMemory

from mochi_server.agno_store import LazyAgnoDb
from mochi_server.memory.agno_memory import AgnoMemoryService


class _ScriptedJsonModel:
    """模拟不支持工具调用而走 JSON 增量对账兜底的模型响应。"""

    def __init__(self, responses: list[str], *, model_id: str = "compat-json") -> None:
        self.id = model_id
        self._responses = list(responses)
        self.calls: list[Any] = []

    async def aresponse(self, *, messages: list[Any], **kwargs: Any) -> Any:
        self.calls.append(messages)
        text = self._responses.pop(0) if self._responses else "[]"
        return SimpleNamespace(content=text)


@pytest.fixture
def agno_db(tmp_path: Path):
    handle = LazyAgnoDb(db_path=tmp_path / "mochi-agno.db")
    yield handle
    handle.close()


# ---------------------------------------------------------------------------
# 基础 CRUD 与召回
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_crud_and_recall_ranking(agno_db: LazyAgnoDb) -> None:
    svc = AgnoMemoryService(agno_db)
    assert await svc.list_memories() == []

    m1 = await svc.add_memory(None, "fact", "用户目前在北京工作", source="auto")
    m2 = await svc.add_memory(None, "preference", "用户喜欢喝冰美式", source="manual")

    items = await svc.list_memories()
    assert len(items) == 2
    assert {i["id"] for i in items} == {m1["id"], m2["id"]}
    assert m1["createdAt"] >= 10**12  # epoch 毫秒

    # 分类过滤
    prefs = await svc.list_memories(category="preference")
    assert len(prefs) == 1 and prefs[0]["id"] == m2["id"]

    # 编辑更新保留 source/category，不存在返回 None
    updated = await svc.update_memory(m2["id"], "用户改喝热拿铁")
    assert updated is not None
    assert updated["content"] == "用户改喝热拿铁"
    assert updated["category"] == "preference"
    assert updated["source"] == "manual"
    assert await svc.update_memory("nonexistent", "x") is None

    # 召回：编辑即时生效
    prompt = await svc.recall_for_prompt("今天喝什么咖啡")
    assert "用户改喝热拿铁" in prompt
    assert "冰美式" not in prompt

    # 删除与重复删除
    assert await svc.delete_memory(m1["id"]) is True
    assert await svc.delete_memory(m1["id"]) is False

    # 清空
    assert await svc.clear_all_memories() == 1
    assert await svc.list_memories() == []


# ---------------------------------------------------------------------------
# 冲突覆盖更新与删除（核心痛点验收）
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_tiny_model_conflict_update_replaces_without_duplicates(agno_db: LazyAgnoDb) -> None:
    svc = AgnoMemoryService(agno_db)

    # 第一轮：新增城市与咖啡偏好
    turn1 = json.dumps(
        [
            {"action": "add", "category": "fact", "content": "用户目前在北京做前端开发"},
            {"action": "add", "category": "preference", "content": "用户喜欢喝冰美式"},
        ],
        ensure_ascii=False,
    )
    model = _ScriptedJsonModel([turn1])

    changed1 = await svc.extract_and_store(model, "我在北京做前端开发，平时喜欢喝冰美式")
    assert changed1 == 2
    after1 = await svc.list_memories()
    assert len(after1) == 2
    city_id = next(m["id"] for m in after1 if "北京" in m["content"])
    coffee_id = next(m["id"] for m in after1 if "冰美式" in m["content"])

    # 第二轮：同类事实变更 → UPDATE 覆盖旧 ID，不产生冲突重复条
    turn2 = json.dumps(
        [
            {
                "action": "update",
                "id": city_id,
                "category": "fact",
                "content": "用户目前在上海做 AI 开发",
            },
            {
                "action": "update",
                "id": coffee_id,
                "category": "preference",
                "content": "用户现在喜欢喝热拿铁",
            },
        ],
        ensure_ascii=False,
    )
    model2 = _ScriptedJsonModel([turn2])
    changed2 = await svc.extract_and_store(model2, "我搬去上海转做 AI 了，现在改喝热拿铁")
    assert changed2 == 2
    after2 = await svc.list_memories()
    assert len(after2) == 2  # 总条数仍是 2，没有冲突重复！
    contents = {m["content"] for m in after2}
    assert contents == {"用户目前在上海做 AI 开发", "用户现在喜欢喝热拿铁"}

    # 第三轮：明确失效 → DELETE
    turn3 = json.dumps([{"action": "delete", "id": coffee_id}], ensure_ascii=False)
    model3 = _ScriptedJsonModel([turn3])
    changed3 = await svc.extract_and_store(model3, "别记我喝咖啡的事了")
    assert changed3 == 1
    after3 = await svc.list_memories()
    assert len(after3) == 1
    assert after3[0]["id"] == city_id


@pytest.mark.asyncio
async def test_native_agno_memory_manager_path_and_topic_normalization(
    agno_db: LazyAgnoDb, monkeypatch: pytest.MonkeyPatch
) -> None:
    """云端模型优先走 Agno 原生 MemoryManager.acreate_user_memories 并规范化 topics。"""
    from agno.models.openai.like import OpenAILike

    svc = AgnoMemoryService(agno_db)
    existing = await svc.add_memory("m-city", "fact", "用户住在杭州", source="auto")

    cloud_model = OpenAILike(id="qwen-plus", api_key="sk-test", base_url="https://api.example/v1")

    called = {"native": 0}

    async def _fake_acreate(self, *, message=None, user_id=None, **kwargs):
        called["native"] += 1
        # 模拟 Agno 原生 update_memory 工具覆盖旧记忆（无标准前缀 topics）
        self.replace_user_memory(
            memory_id=existing["id"],
            memory=UserMemory(memory="用户搬到了深圳", topics=["location"]),
            user_id=user_id,
        )
        return "updated"

    monkeypatch.setattr(
        "mochi_server.memory.agno_memory.AgnoMemoryManager.acreate_user_memories",
        _fake_acreate,
    )

    changed = await svc.extract_and_store(cloud_model, "我搬去深圳了")
    assert called["native"] == 1
    assert changed == 1
    items = await svc.list_memories()
    assert len(items) == 1
    assert items[0]["id"] == "m-city"
    assert items[0]["content"] == "用户搬到了深圳"
    assert items[0]["category"] == "fact"
    assert items[0]["source"] == "auto"


def test_mochi_memory_manager_always_injects_existing_memories_and_ids() -> None:
    """回归：自定义中文规则时绝不能丢弃 <existing_memories> 列表及 memory_id，否则模型无法 update。"""
    from mochi_server.memory.agno_memory import _MochiMemoryManager

    mm = _MochiMemoryManager()
    sys_msg = mm.get_system_message(
        existing_memories=[
            {"memory_id": "mem-abc123", "memory": "用户叫李渔，是一个AI。"},
        ]
    )
    content = str(sys_msg.content)
    assert "<existing_memories>" in content
    assert "ID: mem-abc123" in content
    assert "Memory: 用户叫李渔，是一个AI。" in content
    assert "update_memory" in content


@pytest.mark.asyncio
async def test_native_update_preserves_existing_preference_and_manual_source(
    agno_db: LazyAgnoDb, monkeypatch: pytest.MonkeyPatch
) -> None:
    """回归：原生 update_memory 未回传完整 topics 时，保留原有 preference 分类与 manual 来源。"""
    from agno.models.openai.like import OpenAILike

    svc = AgnoMemoryService(agno_db)
    existing = await svc.add_memory("m-coffee", "preference", "用户喜欢喝冰美式", source="manual")
    cloud_model = OpenAILike(
        id="deepseek-flash", api_key="sk-test", base_url="https://api.example/v1"
    )

    async def _fake_acreate(self, *, message=None, user_id=None, **kwargs):
        self.replace_user_memory(
            memory_id=existing["id"],
            memory=UserMemory(memory="用户现在喜欢喝热拿铁", topics=None),
            user_id=user_id,
        )
        return "updated"

    monkeypatch.setattr(
        "mochi_server.memory.agno_memory.AgnoMemoryManager.acreate_user_memories",
        _fake_acreate,
    )

    changed = await svc.extract_and_store(cloud_model, "我改喝热拿铁了")
    assert changed == 1
    items = await svc.list_memories()
    assert len(items) == 1
    assert items[0]["id"] == "m-coffee"
    assert items[0]["content"] == "用户现在喜欢喝热拿铁"
    assert items[0]["category"] == "preference"
    assert items[0]["source"] == "manual"


@pytest.mark.asyncio
async def test_native_failure_falls_back_to_json_reconcile(
    agno_db: LazyAgnoDb, monkeypatch: pytest.MonkeyPatch
) -> None:
    """原生 MemoryManager 抛异常时自动回落 JSON 对账，保证记忆仍能更新。"""
    svc = AgnoMemoryService(agno_db)

    async def _boom(self, **kwargs):
        raise RuntimeError("tool schema rejected")

    monkeypatch.setattr(
        "mochi_server.memory.agno_memory.AgnoMemoryManager.acreate_user_memories",
        _boom,
    )
    from fakes import ScriptedAgnoModel

    model = ScriptedAgnoModel(
        id="deepseek-flash",
        aresponse_replies=[
            json.dumps([{"action": "add", "category": "fact", "content": "用户养了一只橘猫"}])
        ],
    )
    changed = await svc.extract_and_store(model, "我家养了一只橘猫")
    assert changed == 1
    items = await svc.list_memories()
    assert len(items) == 1 and items[0]["content"] == "用户养了一只橘猫"


@pytest.mark.asyncio
async def test_daily_auto_limit_and_auto_extract_switch(agno_db: LazyAgnoDb) -> None:
    svc = AgnoMemoryService(agno_db, auto_extract=False)
    model = _ScriptedJsonModel(
        [json.dumps([{"action": "add", "category": "fact", "content": "不该写入"}])]
    )
    assert await svc.extract_and_store(model, "记住这个") == 0
    assert await svc.list_memories() == []

    # 打开后超过 20 条每日自动上限不再自动写入，但手动添加不受限
    svc.set_auto_extract(True)
    for i in range(20):
        await svc.add_memory(f"m-{i}", "fact", f"自动记忆 {i}", source="auto")
    assert await svc.extract_and_store(model, "第 21 条事实") == 0
    assert len(await svc.list_memories()) == 20
    await svc.add_memory(None, "fact", "手动记忆不受限", source="manual")
    assert len(await svc.list_memories()) == 21


# ---------------------------------------------------------------------------
# P1-3 / P0-1 / CJK+英文检索 回归测试
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_tiny_model_update_omitting_category_preserves_existing_preference(
    agno_db: LazyAgnoDb,
) -> None:
    """P1-3：小模型 JSON 对账 update 缺省或传非法 category 时，必须保留原 preference 分类。"""
    svc = AgnoMemoryService(agno_db)
    pref = await svc.add_memory("m-pref", "preference", "用户喜欢喝冰美式", source="manual")

    # 省略 category
    model1 = _ScriptedJsonModel(
        [json.dumps([{"action": "update", "id": pref["id"], "content": "用户喜欢喝燕麦拿铁"}])]
    )
    assert await svc.extract_and_store(model1, "我现在改喝燕麦拿铁了") == 1
    after1 = await svc.list_memories()
    assert len(after1) == 1
    assert after1[0]["content"] == "用户喜欢喝燕麦拿铁"
    assert after1[0]["category"] == "preference"

    # 传入非法 category 时同样保留原分类，不静默改成 fact
    model2 = _ScriptedJsonModel(
        [
            json.dumps(
                [
                    {
                        "action": "update",
                        "id": pref["id"],
                        "category": "invalid_cat",
                        "content": "用户最喜欢喝手冲咖啡",
                    }
                ]
            )
        ]
    )
    assert await svc.extract_and_store(model2, "其实最爱手冲") == 1
    after2 = await svc.list_memories()
    assert after2[0]["content"] == "用户最喜欢喝手冲咖啡"
    assert after2[0]["category"] == "preference"


@pytest.mark.asyncio
async def test_search_memories_cjk_english_and_ranking(agno_db: LazyAgnoDb) -> None:
    svc = AgnoMemoryService(agno_db)
    await svc.add_memory("m1", "fact", "用户是 Python 和 Rust 后端工程师", source="manual")
    await svc.add_memory("m2", "preference", "用户周末喜欢在公园慢跑", source="auto")
    await svc.add_memory("m3", "fact", "用户养了一只橘猫叫团子", source="auto")

    # 英文大小写不敏感检索
    py_hits = await svc.search_memories("帮我写一段 python 异步脚本")
    assert py_hits and py_hits[0]["id"] == "m1"

    # 中文 CJK 2-gram 检索
    cat_hits = await svc.search_memories("我家橘猫今天很乖")
    assert cat_hits and cat_hits[0]["id"] == "m3"

    # 空查询返回空列表；limit 生效
    assert await svc.search_memories("   ") == []
    limited = await svc.search_memories("用户", limit=2)
    assert len(limited) == 2


@pytest.mark.asyncio
async def test_deleted_and_cleared_memories_stay_deleted_after_restart(tmp_path: Path) -> None:
    """P0-1：删除或清空的记忆在重启新实例后绝不复活，且无旧库迁移接口残留。"""
    db_path = tmp_path / "fresh-agno.db"
    assert not hasattr(AgnoMemoryService, "migrate_legacy_memories")

    handle1 = LazyAgnoDb(db_path=db_path)
    svc1 = AgnoMemoryService(handle1)
    m1 = await svc1.add_memory("mem-keep", "fact", "用户叫李鱼", source="manual")
    m2 = await svc1.add_memory("mem-del", "preference", "喜欢简洁回复", source="auto")
    assert await svc1.delete_memory(m2["id"]) is True
    handle1.close()

    # 模拟进程重启重新挂载同一库
    handle2 = LazyAgnoDb(db_path=db_path)
    svc2 = AgnoMemoryService(handle2)
    reloaded = await svc2.list_memories()
    assert [m["id"] for m in reloaded] == [m1["id"]]

    assert await svc2.clear_all_memories() == 1
    handle2.close()

    handle3 = LazyAgnoDb(db_path=db_path)
    svc3 = AgnoMemoryService(handle3)
    assert await svc3.list_memories() == []
    handle3.close()
