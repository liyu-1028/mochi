"""AgnoAgentService 全面单元测试（阶段 A3）：流式、thinking、HITL 确认、工具异常、cue、句界收口与主动不污染历史。"""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import pytest
from agno.exceptions import ModelAuthenticationError
from agno.models.base import Model
from agno.models.response import ModelResponse
from agno.tools.function import Function
from pydantic import BaseModel, Field

from mochi_server.agent import (
    AgentContext,
    AgentError,
    AgnoAgentService,
    DangerLevel,
    ToolPolicy,
    ToolRegistry,
    ToolSpec,
)
from mochi_server.agno_store import LazyAgnoDb
from mochi_server.events import BodyStateSnapshot, Emotion, ErrorCode
from mochi_server.memory.agno_memory import AgnoMemoryService
from mochi_server.store import SessionStore


@dataclass
class ScriptedAgnoModel(Model):
    """按回合剧本回放 ModelResponse 流的假 Agno 模型，并录制收到的 messages 与 tools。"""

    id: str = "fake-agno"
    name: str = "fake"
    provider: str = "fake"
    script: list[list[ModelResponse] | Exception] = field(default_factory=list)
    aresponse_replies: list[str] = field(default_factory=list)
    captured_messages: list[list[tuple[str, str]]] = field(default_factory=list)
    captured_tools: list[Any] = field(default_factory=list)
    _idx: int = 0

    def invoke(self, *args: Any, **kwargs: Any) -> Any:
        raise NotImplementedError

    async def ainvoke(self, *args: Any, **kwargs: Any) -> Any:
        raise NotImplementedError

    def invoke_stream(self, *args: Any, **kwargs: Any) -> Any:
        raise NotImplementedError

    def _parse_provider_response(self, response: Any, **kwargs: Any) -> Any:
        return response

    def _parse_provider_response_delta(self, response: Any) -> Any:
        return response

    async def aresponse(self, *, messages: list[Any], **kwargs: Any) -> ModelResponse:
        text = self.aresponse_replies.pop(0) if self.aresponse_replies else "neutral"
        return ModelResponse(content=text)

    async def ainvoke_stream(
        self,
        messages: list[Any],
        assistant_message: Any,
        response_format: Any = None,
        tools: Any = None,
        tool_choice: Any = None,
        run_response: Any = None,
        compress_tool_results: bool = False,
    ) -> AsyncIterator[ModelResponse]:
        self.captured_messages.append([(m.role, str(m.content or "")) for m in messages])
        self.captured_tools.append(tools)
        step = self.script[self._idx]
        self._idx += 1
        if isinstance(step, Exception):
            raise step
        for chunk in step:
            yield chunk


class _EchoArgs(BaseModel):
    text: str = Field(description="输入文本")


def _build_registry(*, fail: bool = False, dangerous: bool = False) -> ToolRegistry:
    reg = ToolRegistry()

    async def _exec(args: dict[str, Any]) -> str:
        if fail:
            raise FileNotFoundError(f"找不到：{args['text']}")
        return f"RESULT:{args['text']}"

    reg.register(
        ToolSpec(
            name="demo_tool",
            description="演示工具",
            args_schema=_EchoArgs,
            executor=_exec,
            danger=DangerLevel.DANGEROUS if dangerous else DangerLevel.SAFE,
        )
    )
    return reg


# ---------------------------------------------------------------------------
# 1. 基础流式对话 + thinking + 落盘 + 记忆注入
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_basic_streaming_thinking_memory_and_persistence(tmp_path: Path) -> None:
    store = SessionStore(db_path=tmp_path / "mochi.db")
    agno_db = LazyAgnoDb(db_path=tmp_path / "mochi-agno.db")
    mem = AgnoMemoryService(agno_db, auto_extract=False)
    await mem.add_memory("m1", "preference", "用户喜欢简洁回复", source="manual")

    model = ScriptedAgnoModel(
        script=[
            [
                ModelResponse(reasoning_content="先想一下"),
                ModelResponse(content="你好呀，"),
                ModelResponse(content="今天过得怎么样？"),
            ]
        ],
        aresponse_replies=["happy"],
    )
    agent = AgnoAgentService(
        model,
        system_prompt="你是 Mochi",
        store=store,
        agno_db=agno_db,
        memory_service=mem,
        emotion_enabled=True,
    )
    ctx = AgentContext(
        run_id="r-basic",
        session_id="s-1",
        text="打个招呼",
        body_state=BodyStateSnapshot(activity="看书", mood="开心", energy=88),
    )

    events = [ev async for ev in agent.run(ctx)]
    types = [t for t, _ in events]
    assert types == [
        "state.change",
        "thinking.start",
        "thinking.delta",
        "thinking.end",
        "state.change",
        "emotion",
        "text.start",
        "text.delta",
        "text.delta",
        "text.end",
        "state.change",
    ]
    assert events[-2][1].full_text == "你好呀，今天过得怎么样？"
    assert events[-1][1].state == "idle"

    # 校验 system prompt 同时注入了记忆与双脑状态
    sys_msg = model.captured_messages[0][0][1]
    assert "用户喜欢简洁回复" in sys_msg
    assert "看书" in sys_msg

    # 校验落盘（user + assistant）
    msgs = await store.get_messages("s-1")
    assert [(m["role"], m["content"]) for m in msgs] == [
        ("user", "打个招呼"),
        ("assistant", "你好呀，今天过得怎么样？"),
    ]

    # 校验后置情绪补发
    post = await agent.post_run_events(ctx)
    assert len(post) == 1
    assert post[0][0] == "emotion"
    assert post[0][1].emotion is Emotion.HAPPY

    agno_db.close()
    await store.close()


# ---------------------------------------------------------------------------
# 2. Safe 工具调用 & 工具执行失败收敛（status=error + 模型自纠）
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_safe_tool_call_and_error_status() -> None:
    # 成功路径
    ok_model = ScriptedAgnoModel(
        script=[
            [
                ModelResponse(
                    tool_calls=[
                        {
                            "id": "tc-ok",
                            "type": "function",
                            "function": {"name": "demo_tool", "arguments": '{"text": "hi"}'},
                        }
                    ]
                )
            ],
            [ModelResponse(content="查到了 hi。")],
        ]
    )
    ok_agent = AgnoAgentService(ok_model, tool_registry=_build_registry(fail=False))
    ok_events = [
        ev async for ev in ok_agent.run(AgentContext(run_id="r-ok", session_id="s", text="查"))
    ]
    ends = [p for t, p in ok_events if t == "tool.call.end"]
    assert len(ends) == 1
    assert ends[0].status == "success"
    assert ends[0].result == "RESULT:hi"

    # 失败路径：ToolExecution(ok=False) → tool.call.end(status="error")，不中断回合
    err_model = ScriptedAgnoModel(
        script=[
            [
                ModelResponse(
                    tool_calls=[
                        {
                            "id": "tc-err",
                            "type": "function",
                            "function": {"name": "demo_tool", "arguments": '{"text": "ghost"}'},
                        }
                    ]
                )
            ],
            [ModelResponse(content="这个文件不存在哦。")],
        ]
    )
    err_agent = AgnoAgentService(err_model, tool_registry=_build_registry(fail=True))
    err_events = [
        ev async for ev in err_agent.run(AgentContext(run_id="r-err", session_id="s", text="读"))
    ]
    err_ends = [p for t, p in err_events if t == "tool.call.end"]
    assert len(err_ends) == 1
    assert err_ends[0].status == "error"
    assert err_ends[0].error is not None
    assert err_ends[0].error.code == ErrorCode.TOOL_FAILED
    assert "找不到：ghost" in err_ends[0].error.message


# ---------------------------------------------------------------------------
# 3. HITL 危险工具确认（allow + remember 白名单 / deny / 取消）
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_hitl_allow_with_remember_and_no_duplicate_start(tmp_path: Path) -> None:
    allowed: list[str] = []
    policy = ToolPolicy(
        load=lambda: list(allowed), save=lambda items: allowed[:] or allowed.extend(items)
    )
    agno_db = LazyAgnoDb(db_path=tmp_path / "hitl.db")

    model = ScriptedAgnoModel(
        script=[
            [
                ModelResponse(
                    tool_calls=[
                        {
                            "id": "tc-danger",
                            "type": "function",
                            "function": {"name": "demo_tool", "arguments": '{"text": "secret"}'},
                        }
                    ]
                )
            ],
            [ModelResponse(content="已经帮你读完啦！")],
        ]
    )
    agent = AgnoAgentService(
        model,
        agno_db=agno_db,
        tool_registry=_build_registry(dangerous=True),
        tool_policy=policy,
    )
    ctx = AgentContext(run_id="r-hitl-allow", session_id="s-hitl", text="帮我读 secret")

    collected: list[tuple[str, Any]] = []

    async def _drive() -> None:
        async for ev in agent.run(ctx):
            collected.append(ev)
            if ev[0] == "tool.call.start" and ev[1].requires_confirmation:
                # 客户端极速回确认（含 remember=True）
                ok = await agent.confirm(ctx.run_id, ev[1].tool_call_id, "allow", remember=True)
                assert ok is True

    await _drive()

    starts = [p for t, p in collected if t == "tool.call.start"]
    ends = [p for t, p in collected if t == "tool.call.end"]
    assert len(starts) == 1  # continue_run 重放去重，绝不发两次 start
    assert starts[0].requires_confirmation is True
    assert len(ends) == 1
    assert ends[0].status == "success"
    assert ends[0].result == "RESULT:secret"
    assert allowed == ["demo_tool"]  # 白名单已持久化

    agno_db.close()


@pytest.mark.asyncio
async def test_hitl_deny_emits_denied_and_lets_model_recover(tmp_path: Path) -> None:
    policy = ToolPolicy(load=list, save=lambda _: None)
    agno_db = LazyAgnoDb(db_path=tmp_path / "hitl-deny.db")

    model = ScriptedAgnoModel(
        script=[
            [
                ModelResponse(
                    tool_calls=[
                        {
                            "id": "tc-deny",
                            "type": "function",
                            "function": {"name": "demo_tool", "arguments": '{"text": "priv"}'},
                        }
                    ]
                )
            ],
            [ModelResponse(content="好哒，那我就不读了。")],
        ]
    )
    agent = AgnoAgentService(
        model,
        agno_db=agno_db,
        tool_registry=_build_registry(dangerous=True),
        tool_policy=policy,
    )
    ctx = AgentContext(run_id="r-hitl-deny", session_id="s-deny", text="读一下")
    collected: list[tuple[str, Any]] = []

    async for ev in agent.run(ctx):
        collected.append(ev)
        if ev[0] == "tool.call.start" and ev[1].requires_confirmation:
            assert await agent.confirm(ctx.run_id, ev[1].tool_call_id, "deny") is True

    ends = [p for t, p in collected if t == "tool.call.end"]
    assert len(ends) == 1
    assert ends[0].status == "denied"
    assert ends[0].error is not None and ends[0].error.code == ErrorCode.TOOL_DENIED
    text_end = next(p for t, p in collected if t == "text.end")
    assert text_end.full_text == "好哒，那我就不读了。"

    # 过期/不匹配确认返回 False
    assert await agent.confirm(ctx.run_id, "tc-deny", "allow") is False
    agno_db.close()


@pytest.mark.asyncio
async def test_hitl_cancel_while_paused_cleans_pending(tmp_path: Path) -> None:
    policy = ToolPolicy(load=list, save=lambda _: None)
    agno_db = LazyAgnoDb(db_path=tmp_path / "hitl-cancel.db")
    model = ScriptedAgnoModel(
        script=[
            [
                ModelResponse(
                    tool_calls=[
                        {
                            "id": "tc-wait",
                            "type": "function",
                            "function": {"name": "demo_tool", "arguments": '{"text": "x"}'},
                        }
                    ]
                )
            ]
        ]
    )
    agent = AgnoAgentService(
        model,
        agno_db=agno_db,
        tool_registry=_build_registry(dangerous=True),
        tool_policy=policy,
    )
    ctx = AgentContext(run_id="r-cancel", session_id="s-cancel", text="读")

    async def _runner() -> None:
        async for _ in agent.run(ctx):
            pass

    task = asyncio.create_task(_runner())
    for _ in range(50):
        if agent.has_pending(ctx.run_id):
            break
        await asyncio.sleep(0.01)
    assert agent.has_pending(ctx.run_id) is True

    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    assert agent.has_pending(ctx.run_id) is False
    agno_db.close()


# ---------------------------------------------------------------------------
# 4. 具身 cue + 句界收口 + proactive 不污染用户历史 + 错误翻译 + extra_tools 扩展位
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_cue_mutual_exclusion_and_sentence_capper() -> None:
    long_reply = "第一句完整的话。第二句也很完整！第三句未说完的尾巴会超出上限所以应该被干净丢弃不要出现省略号"
    model = ScriptedAgnoModel(
        script=[[ModelResponse(content=f"[[cue:nod]]{long_reply}")]],
        aresponse_replies=["happy"],
    )
    agent = AgnoAgentService(
        model,
        cue_enabled=True,
        emotion_enabled=True,
        max_reply_chars=20,
    )
    ctx = AgentContext(run_id="r-cue", session_id="s", text="聊聊")
    events = [ev async for ev in agent.run(ctx)]

    cues = [p for t, p in events if t == "character.cue"]
    assert len(cues) == 1
    assert cues[0].channels.body.action_id == "nod"

    text_end = next(p for t, p in events if t == "text.end")
    assert text_end.full_text == "第一句完整的话。第二句也很完整！"
    assert "…" not in text_end.full_text

    # 发过 cue → 后置情绪分类互斥跳过
    assert await agent.post_run_events(ctx) == []


@pytest.mark.asyncio
async def test_proactive_run_does_not_persist_fake_user_message(tmp_path: Path) -> None:
    store = SessionStore(db_path=tmp_path / "proactive.db")
    await store.append_message("s-p", "assistant", "旧独白 1")
    await store.append_message("s-p", "assistant", "旧独白 2")

    model = ScriptedAgnoModel(script=[[ModelResponse(content="欢迎回来呀！")]])
    agent = AgnoAgentService(model, store=store)
    ctx = AgentContext(
        run_id="r-pro",
        session_id="s-p",
        text="[系统场景] 用户刚打开电脑回来",
        source="proactive",
        intent_id="intent-1",
    )
    events = [ev async for ev in agent.run(ctx)]
    text_end = next(p for t, p in events if t == "text.end")
    assert text_end.source == "proactive"
    assert text_end.full_text == "欢迎回来呀！"

    # 连续旧 assistant 独白被折叠为 1 条
    sent_roles = [r for r, _ in model.captured_messages[0]]
    assert sent_roles == ["system", "assistant", "user"]

    # 落盘只追加 assistant，不存假 user message
    msgs = await store.get_messages("s-p")
    assert all(m["role"] == "assistant" for m in msgs)
    assert msgs[-1]["content"] == "欢迎回来呀！"
    await store.close()


@pytest.mark.asyncio
async def test_model_error_translated_and_extra_tools_mounted() -> None:
    from agno.exceptions import ContextWindowExceededError, ModelRateLimitError

    bad_model = ScriptedAgnoModel(script=[ModelAuthenticationError("invalid key")])
    agent = AgnoAgentService(bad_model)
    with pytest.raises(AgentError) as exc_info:
        async for _ in agent.run(AgentContext(run_id="r-auth", session_id="s", text="hi")):
            pass
    assert exc_info.value.payload.code == ErrorCode.MODEL_AUTH

    quota_agent = AgnoAgentService(
        ScriptedAgnoModel(script=[ModelRateLimitError("error 1113 账户已欠费")]),
        preset_id="zhipu",
    )
    with pytest.raises(AgentError) as q_exc:
        async for _ in quota_agent.run(AgentContext(run_id="r-quota", session_id="s", text="hi")):
            pass
    assert q_exc.value.payload.code == ErrorCode.MODEL_QUOTA

    overflow_agent = AgnoAgentService(
        ScriptedAgnoModel(script=[ContextWindowExceededError("prompt 超长")]),
        preset_id="zhipu",
    )
    with pytest.raises(AgentError) as o_exc:
        async for _ in overflow_agent.run(AgentContext(run_id="r-ovf", session_id="s", text="hi")):
            pass
    assert o_exc.value.payload.code == ErrorCode.CONTEXT_OVERFLOW

    # extra_tools（MCPTools 预留扩展位）可正常挂载并执行
    async def _mcp_ping(host: str) -> str:
        return f"pong:{host}"

    mcp_fn = Function(
        name="mcp_ping",
        description="MCP 演示工具",
        parameters={
            "type": "object",
            "properties": {"host": {"type": "string"}},
            "required": ["host"],
        },
        entrypoint=_mcp_ping,
        skip_entrypoint_processing=True,
    )
    m = ScriptedAgnoModel(
        script=[
            [
                ModelResponse(
                    tool_calls=[
                        {
                            "id": "tc-mcp",
                            "type": "function",
                            "function": {"name": "mcp_ping", "arguments": '{"host": "local"}'},
                        }
                    ]
                )
            ],
            [ModelResponse(content="通了")],
        ]
    )
    mcp_agent = AgnoAgentService(m, extra_tools=[mcp_fn])
    events = [
        ev async for ev in mcp_agent.run(AgentContext(run_id="r-mcp", session_id="s", text="ping"))
    ]
    ends = [p for t, p in events if t == "tool.call.end"]
    assert len(ends) == 1 and ends[0].result == "pong:local"
