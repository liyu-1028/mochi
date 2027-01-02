"""记忆端到端集成测试（AgnoMemoryService + AgnoAgentService）。

验证目标：
- 手动/自动记忆在对话中正确召回注入 system prompt；
- 跨会话共享同一份记忆库；
- REST API 持久化、重启后生效、编辑/删除/清空立即反映到召回；
- 字符预算、小上下文窗口保护、CJK/英文检索及后台自动沉淀闸门。
"""

from __future__ import annotations

import asyncio
import uuid
from pathlib import Path

import pytest
from agno.models.response import ModelResponse
from fakes import ScriptedAgnoModel
from fastapi.testclient import TestClient

from mochi_server.agent import AgnoAgentService
from mochi_server.agent.prompt_builder import estimate_tokens
from mochi_server.agent.reply_capper import reply_length_requirement
from mochi_server.agent.service import AgentContext
from mochi_server.agno_store import LazyAgnoDb
from mochi_server.config import AppConfig
from mochi_server.main import create_app
from mochi_server.memory import AgnoMemoryService
from mochi_server.store import SessionStore


@pytest.fixture
def store(tmp_path: Path) -> SessionStore:
    return SessionStore(db_path=tmp_path / "mochi.db")


@pytest.fixture
def mm(tmp_path: Path):
    agno_db = LazyAgnoDb(db_path=tmp_path / "mochi-agno.db")
    svc = AgnoMemoryService(agno_db, auto_extract=False)
    yield svc
    agno_db.close()


def _recording_agent(
    store: SessionStore,
    memory_service: AgnoMemoryService | None,
    reply: str = "好的，我知道了！",
    *,
    extract_json: str = "[]",
    preset_id: str = "deepseek",
    model_id: str = "deepseek-flash",
) -> tuple[AgnoAgentService, ScriptedAgnoModel]:
    model = ScriptedAgnoModel(
        id=model_id,
        script=[[ModelResponse(content=reply)]],
        aresponse_replies=[extract_json],
    )
    agent = AgnoAgentService(
        model,
        preset_id=preset_id,
        system_prompt="你是助手",
        store=store,
        memory_service=memory_service,
        emotion_enabled=False,
    )
    return agent, model


def _ctx(text: str = "你好", session_id: str = "s-1") -> AgentContext:
    return AgentContext(run_id=f"r-{uuid.uuid4().hex[:8]}", session_id=session_id, text=text)


async def _collect_events(agent: AgnoAgentService, ctx: AgentContext) -> list[tuple[str, object]]:
    return [(t, p) async for t, p in agent.run(ctx)]


async def _settle(agent: AgnoAgentService) -> None:
    for _ in range(200):
        if not agent._background:
            return
        await asyncio.sleep(0)
    raise AssertionError("后台提取任务未结束")


# ---------------------------------------------------------------------------
# 1. 召回：记忆注入 system prompt
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_fact_and_preference_injected_into_system_prompt(
    store: SessionStore, mm: AgnoMemoryService
):
    await mm.add_memory(None, "fact", "用户是 Python 开发者", source="manual")
    await mm.add_memory(None, "preference", "用户喜欢简洁的回答", source="manual")

    agent, model = _recording_agent(store, mm)
    await _collect_events(agent, _ctx(text="帮我写个Python脚本"))

    system_content = model.captured_messages[0][0][1]
    assert "关于用户的记忆" in system_content
    assert "[事实] 用户是 Python 开发者" in system_content
    assert "[偏好] 用户喜欢简洁的回答" in system_content
    await store.close()


@pytest.mark.asyncio
async def test_manual_preference_recalled_without_repeating_its_keywords(
    store: SessionStore, mm: AgnoMemoryService
):
    await mm.add_memory(None, "preference", "我需要你的回答比较活泼和幽默。", source="manual")
    agent, model = _recording_agent(store, mm)
    await _collect_events(agent, _ctx(text="我的个人偏好是什么？", session_id="new-session"))
    assert "活泼和幽默" in model.captured_messages[0][0][1]
    await store.close()


@pytest.mark.asyncio
async def test_manual_memory_api_persists_and_is_used_after_restart():
    with TestClient(create_app(config=AppConfig())) as client:
        preference = client.post(
            "/memories", json={"category": "preference", "content": "回答要活泼幽默"}
        ).json()
        fact = client.post("/memories", json={"category": "fact", "content": "昵称是松子"}).json()

    with TestClient(create_app(config=AppConfig())) as restarted:
        assert {m["id"] for m in restarted.get("/memories").json()} == {
            preference["id"],
            fact["id"],
        }
        store = SessionStore()
        try:
            mem = restarted.app.state.memory_service
            mem.set_auto_extract(False)
            agent, model = _recording_agent(store, mem)
            await _collect_events(agent, _ctx(text="你知道我的哪些信息？"))
            assert "回答要活泼幽默" in model.captured_messages[0][0][1]
            assert "昵称是松子" in model.captured_messages[0][0][1]

            restarted.put(f"/memories/{preference['id']}", json={"content": "回答要简洁严谨"})
            restarted.delete(f"/memories/{fact['id']}")
            recalled = await mem.recall_for_prompt("我的个人偏好是什么？")
            assert "回答要简洁严谨" in recalled
            assert "回答要活泼幽默" not in recalled
            assert "昵称是松子" not in recalled

            restarted.delete("/memories")
            assert await mem.recall_for_prompt("我的个人偏好是什么？") == ""
        finally:
            await store.close()


@pytest.mark.asyncio
async def test_no_memory_or_none_service_keeps_clean_system_prompt(
    store: SessionStore, mm: AgnoMemoryService
):
    from mochi_server.agent.agno_agent import _EMPTY_MEMORY_NOTE

    # 启用记忆但库为空且全新会话：明确告知模型当前无用户记忆，防止小模型把 Mochi 误认成用户名字
    agent, model = _recording_agent(store, mm)
    await _collect_events(agent, _ctx(text="我叫什么？"))
    assert model.captured_messages[0][0][1] == (
        "你是助手" + _EMPTY_MEMORY_NOTE + reply_length_requirement(200)
    )

    # 已有同会话历史时不再注入空白提示（避免干扰刚在对话里告知的名字）
    agent_follow, model_follow = _recording_agent(store, mm)
    await _collect_events(agent_follow, _ctx(text="我叫什么？"))
    assert model_follow.captured_messages[0][0][1] == "你是助手" + reply_length_requirement(200)

    # 未启用记忆服务时保持干净 system prompt
    agent2, model2 = _recording_agent(store, None)
    await _collect_events(agent2, _ctx(text="你好"))
    assert model2.captured_messages[0][0][1] == "你是助手" + reply_length_requirement(200)
    await store.close()


@pytest.mark.asyncio
async def test_memory_persists_across_sessions_and_cjk_english_recall(
    store: SessionStore, mm: AgnoMemoryService
):
    await mm.add_memory(None, "fact", "用户的名字叫小明", source="manual")
    await mm.add_memory(None, "fact", "用户养了一只柯基犬", source="auto")
    await mm.add_memory(None, "fact", "用户使用 React 框架", source="auto")

    agent, model = _recording_agent(store, mm)
    await _collect_events(
        agent, _ctx(text="帮我优化 React 组件性能，我的柯基在旁边看", session_id="s-2")
    )
    sys_text = model.captured_messages[0][0][1]
    assert "小明" in sys_text
    assert "柯基" in sys_text
    assert "React" in sys_text
    await store.close()


# ---------------------------------------------------------------------------
# 2. 预算与小上下文窗口保护
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_recall_limits_and_small_context_window_budget(
    store: SessionStore, mm: AgnoMemoryService
):
    for i in range(30):
        await mm.add_memory(None, "preference", f"用户偏好{i}：" + "简洁" * 80, source="auto")

    result = await mm.recall_for_prompt("我的个人偏好是什么？", max_chars=400)
    assert result and len(result) <= 400
    assert await mm.recall_for_prompt("我的个人偏好是什么？", max_chars=0) == ""

    model = ScriptedAgnoModel(script=[[ModelResponse(content="好")]])
    agent = AgnoAgentService(
        model,
        system_prompt="你是助手",
        store=store,
        memory_service=mm,
        context_window=512,
    )
    await _collect_events(agent, _ctx(text="我的个人偏好是什么？"))
    total_tokens = sum(estimate_tokens(c) for _, c in model.captured_messages[0])
    assert total_tokens < 512
    await store.close()


# ---------------------------------------------------------------------------
# 3. 后台自动沉淀与冲突覆盖端到端钩子
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_auto_extract_fires_after_round_and_updates_conflicts(
    store: SessionStore, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    from agno.db.schemas import UserMemory

    agno_db = LazyAgnoDb(db_path=tmp_path / "auto.db")
    try:
        mem = AgnoMemoryService(agno_db, auto_extract=True)
        dog_id_box: dict[str, str] = {}

        async def _fake_acreate(self, *, message=None, user_id=None, **kwargs):
            if "柴犬" in str(message):
                saved = self.add_user_memory(
                    memory=UserMemory(memory="用户养了一只柴犬", topics=["category:fact"]),
                    user_id=user_id,
                )
                dog_id_box["id"] = str(saved)
            elif "布偶猫" in str(message):
                self.replace_user_memory(
                    memory_id=dog_id_box["id"],
                    memory=UserMemory(
                        memory="用户养了一只柴犬和一只布偶猫", topics=["category:fact"]
                    ),
                    user_id=user_id,
                )
            return "ok"

        monkeypatch.setattr(
            "mochi_server.memory.agno_memory.AgnoMemoryManager.acreate_user_memories",
            _fake_acreate,
        )

        # Round 1: 新增记忆（走 Agno 原生 MemoryManager）
        agent1, _ = _recording_agent(store, mem, reply="好呀，记住啦！")
        await _collect_events(agent1, _ctx(text="我家养了一只柴犬哦"))
        await _settle(agent1)

        items1 = await mem.list_memories()
        assert len(items1) == 1
        dog_id = items1[0]["id"]
        assert items1[0]["content"] == "用户养了一只柴犬"

        # Round 2: 同类变更 → 自动覆盖，不产生第二条冲突记忆
        agent2, _ = _recording_agent(store, mem, reply="柴犬和布偶猫都很可爱！")
        await _collect_events(agent2, _ctx(text="最近又领养了一只布偶猫"))
        await _settle(agent2)

        items2 = await mem.list_memories()
        assert len(items2) == 1
        assert items2[0]["id"] == dog_id
        assert items2[0]["content"] == "用户养了一只柴犬和一只布偶猫"
    finally:
        agno_db.close()
        await store.close()
