"""AgnoMemoryService 单元测试（阶段 A2）：冲突覆盖更新、去重、小模型对账、老库迁移与 CRUD。"""

from __future__ import annotations

import json
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest
from agno.db.schemas import UserMemory

from mochi_server.agno_store import LazyAgnoDb
from mochi_server.memory.agno_memory import AgnoMemoryService, _is_tiny_local_model
from mochi_server.store import SessionStore


class _ScriptedJsonModel:
    """模拟本地小模型（如 ollama/qwen2.5:1.5b）单发返回 JSON 增量指令。"""

    def __init__(self, responses: list[str], *, model_id: str = "qwen2.5:1.5b") -> None:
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
    model = _ScriptedJsonModel([turn1], model_id="qwen2.5:1.5b")
    assert _is_tiny_local_model(model, "ollama") is True

    changed1 = await svc.extract_and_store(
        model, "我在北京做前端开发，平时喜欢喝冰美式", preset_id="ollama"
    )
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
    model2 = _ScriptedJsonModel([turn2], model_id="qwen2.5:1.5b")
    changed2 = await svc.extract_and_store(
        model2, "我搬去上海转做 AI 了，现在改喝热拿铁", preset_id="ollama"
    )
    assert changed2 == 2
    after2 = await svc.list_memories()
    assert len(after2) == 2  # 总条数仍是 2，没有冲突重复！
    contents = {m["content"] for m in after2}
    assert contents == {"用户目前在上海做 AI 开发", "用户现在喜欢喝热拿铁"}

    # 第三轮：明确失效 → DELETE
    turn3 = json.dumps([{"action": "delete", "id": coffee_id}], ensure_ascii=False)
    model3 = _ScriptedJsonModel([turn3], model_id="qwen2.5:1.5b")
    changed3 = await svc.extract_and_store(model3, "别记我喝咖啡的事了", preset_id="ollama")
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

    changed = await svc.extract_and_store(cloud_model, "我搬去深圳了", preset_id="bailian")
    assert called["native"] == 1
    assert changed == 1
    items = await svc.list_memories()
    assert len(items) == 1
    assert items[0]["id"] == "m-city"
    assert items[0]["content"] == "用户搬到了深圳"
    assert items[0]["category"] == "fact"
    assert items[0]["source"] == "auto"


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
    model = _ScriptedJsonModel(
        [json.dumps([{"action": "add", "category": "fact", "content": "用户养了一只橘猫"}])],
        model_id="deepseek-chat",
    )
    changed = await svc.extract_and_store(model, "我家养了一只橘猫", preset_id="deepseek")
    assert changed == 1
    items = await svc.list_memories()
    assert len(items) == 1 and items[0]["content"] == "用户养了一只橘猫"


@pytest.mark.asyncio
async def test_daily_auto_limit_and_auto_extract_switch(agno_db: LazyAgnoDb) -> None:
    svc = AgnoMemoryService(agno_db, auto_extract=False)
    model = _ScriptedJsonModel(
        [json.dumps([{"action": "add", "category": "fact", "content": "不该写入"}])]
    )
    assert await svc.extract_and_store(model, "记住这个", preset_id="ollama") == 0
    assert await svc.list_memories() == []

    # 打开后超过 20 条每日自动上限不再自动写入，但手动添加不受限
    svc.set_auto_extract(True)
    for i in range(20):
        await svc.add_memory(f"m-{i}", "fact", f"自动记忆 {i}", source="auto")
    assert await svc.extract_and_store(model, "第 21 条事实", preset_id="ollama") == 0
    assert len(await svc.list_memories()) == 20
    await svc.add_memory(None, "fact", "手动记忆不受限", source="manual")
    assert len(await svc.list_memories()) == 21


# ---------------------------------------------------------------------------
# 老库无损幂等迁移
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_migrate_legacy_memories_is_idempotent(tmp_path: Path, agno_db: LazyAgnoDb) -> None:
    legacy_store = SessionStore(db_path=tmp_path / "mochi.db")
    await legacy_store.add_memory("mem-old-1", "fact", "用户叫李鱼", source="manual")
    await legacy_store.add_memory("mem-old-2", "preference", "喜欢简洁直接的回答", source="auto")

    svc = AgnoMemoryService(agno_db)
    count1 = await svc.migrate_legacy_memories(legacy_store)
    assert count1 == 2
    # 重复执行幂等，不产生重复条
    count2 = await svc.migrate_legacy_memories(legacy_store)
    assert count2 == 0

    migrated = await svc.list_memories()
    assert len(migrated) == 2
    by_id = {m["id"]: m for m in migrated}
    assert by_id["mem-old-1"]["content"] == "用户叫李鱼"
    assert by_id["mem-old-1"]["source"] == "manual"
    assert by_id["mem-old-2"]["category"] == "preference"
    await legacy_store.close()
