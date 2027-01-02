"""核心回归测试套件（已迁至 Agno 底座）。

覆盖关键不变量：
1. 模型工厂：Ollama /v1 规整、缺 Key 鉴权报错、全矩阵 SDK 错误码翻译、thinking/text 流分拣；
2. 工具注册表：五重注册校验、声明/执行双轨原则、执行期错误分类收敛；
3. Agno 推理循环：tool_call → 执行 → tool role 消息回灌 → 文本流式完整时序；
4. 协议确认模型：tool.confirm 与 requiresConfirmation；
5. 危险工具确认：HITL 挂起、allow 续跑、deny 善后回灌、remember 白名单免弹窗、过期容错、取消清理；
6. SessionStore：str 路径自动包装与懒建目录。
"""

from __future__ import annotations

import asyncio
from pathlib import Path
from typing import Any

import openai
import pytest
from agno.db.in_memory import InMemoryDb
from agno.models.response import ModelResponse
from fakes import ScriptedAgnoModel, sdk_error, tool_call_chunk
from pydantic import BaseModel, Field

from mochi_server.agent import (
    AgnoAgentService,
    DangerLevel,
    ToolRegistry,
    ToolRegistryError,
    ToolSpec,
)
from mochi_server.agent.errors import AgentError
from mochi_server.agent.model_factory import (
    _ollama_v1_url,
    build_agno_model,
    translate_model_error,
)
from mochi_server.agent.service import AgentContext
from mochi_server.agent.tools.policy import ToolPolicy
from mochi_server.config import ResolvedModelTarget
from mochi_server.events import (
    ErrorCode,
    ToolCallStartData,
    ToolConfirmData,
)
from mochi_server.secrets import KeyStore
from mochi_server.store import SessionStore

# ===========================================================================
# 1. 模型工厂与错误翻译回归
# ===========================================================================


class TestModelFactoryRegression:
    def test_ollama_v1_endpoint_formatting(self) -> None:
        assert _ollama_v1_url(None) == "http://127.0.0.1:11434/v1"
        assert _ollama_v1_url("http://localhost:11434") == "http://localhost:11434/v1"
        assert _ollama_v1_url("http://localhost:11434/") == "http://localhost:11434/v1"
        assert _ollama_v1_url("http://localhost:11434/v1") == "http://localhost:11434/v1"
        assert _ollama_v1_url("http://localhost:11434/v1/") == "http://localhost:11434/v1"

    def test_missing_key_raises_model_auth(self) -> None:
        cfg = ResolvedModelTarget(
            connection_id="openai",
            preset_id="openai",
            display_name="OpenAI",
            base_url="https://api.openai.com/v1",
            protocol="openai_chat",
            model="gpt-4o",
        )
        with pytest.raises(AgentError) as exc_info:
            build_agno_model("openai", cfg, KeyStore())
        assert exc_info.value.payload.code == ErrorCode.MODEL_AUTH

    def test_sdk_error_translation_matrix(self) -> None:
        err_401 = translate_model_error(
            sdk_error(openai.AuthenticationError, 401, "Invalid key"), model="gpt-4o"
        )
        assert err_401.payload.code == ErrorCode.MODEL_AUTH
        assert err_401.payload.retryable is False

        err_429 = translate_model_error(
            sdk_error(openai.RateLimitError, 429, "Too many requests"), model="gpt-4o"
        )
        assert err_429.payload.code == ErrorCode.MODEL_RATE_LIMIT
        assert err_429.payload.retryable is True

        err_402 = translate_model_error(
            sdk_error(openai.APIStatusError, 402, "Insufficient balance"), model="gpt-4o"
        )
        assert err_402.payload.code == ErrorCode.MODEL_QUOTA
        assert err_402.payload.retryable is False

        err_500 = translate_model_error(
            sdk_error(openai.InternalServerError, 500, "Server error"), model="gpt-4o"
        )
        assert err_500.payload.code == ErrorCode.MODEL_UNAVAILABLE
        assert err_500.payload.retryable is True

        err_timeout = translate_model_error(
            sdk_error(openai.APITimeoutError, 0, "Timeout"), model="gpt-4o"
        )
        assert err_timeout.payload.code == ErrorCode.NETWORK
        assert err_timeout.payload.retryable is True

    @pytest.mark.asyncio
    async def test_thinking_stream_extraction(self) -> None:
        model = ScriptedAgnoModel(
            script=[
                [
                    ModelResponse(reasoning_content="深度推理中..."),
                    ModelResponse(content="最终答复"),
                ]
            ]
        )
        agent = AgnoAgentService(model)
        events = [
            ev async for ev in agent.run(AgentContext(run_id="r-think", session_id="s", text="hi"))
        ]
        thinking_deltas = [p.delta for t, p in events if t == "thinking.delta"]
        text_deltas = [p.delta for t, p in events if t == "text.delta"]
        assert thinking_deltas == ["深度推理中..."]
        assert text_deltas == ["最终答复"]


# ===========================================================================
# 2. 工具注册表——声明/执行双轨与危险分级
# ===========================================================================


class DummyToolArgs(BaseModel):
    query: str = Field(description="搜索关键词")
    count: int = Field(default=5, description="数量")


async def _dummy_executor(args: dict[str, Any]) -> str:
    return f"search_results_{args['query']}_{args['count']}"


class TestToolRegistryRegression:
    def test_five_registration_validations(self) -> None:
        reg = ToolRegistry()

        with pytest.raises(ToolRegistryError, match="不合规"):
            reg.register(
                ToolSpec(
                    name="Tool_Bad",
                    description="d",
                    args_schema=DummyToolArgs,
                    executor=_dummy_executor,
                )
            )

        with pytest.raises(ToolRegistryError, match="description"):
            reg.register(
                ToolSpec(
                    name="tool_ok",
                    description="  ",
                    args_schema=DummyToolArgs,
                    executor=_dummy_executor,
                )
            )

        with pytest.raises(ToolRegistryError, match="BaseModel"):
            reg.register(
                ToolSpec(
                    name="tool_ok", description="d", args_schema=dict, executor=_dummy_executor
                )  # type: ignore[arg-type]
            )

        def _sync_fn(args):
            return "sync"

        with pytest.raises(ToolRegistryError, match="async 函数"):
            reg.register(
                ToolSpec(
                    name="tool_ok", description="d", args_schema=DummyToolArgs, executor=_sync_fn
                )  # type: ignore[arg-type]
            )

        reg.register(
            ToolSpec(
                name="tool_ok", description="d", args_schema=DummyToolArgs, executor=_dummy_executor
            )
        )
        with pytest.raises(ToolRegistryError, match="重复注册"):
            reg.register(
                ToolSpec(
                    name="tool_ok",
                    description="d",
                    args_schema=DummyToolArgs,
                    executor=_dummy_executor,
                )
            )

    def test_two_track_principle(self) -> None:
        reg = ToolRegistry()
        reg.register(
            ToolSpec(
                name="search_items",
                description="搜索项目",
                args_schema=DummyToolArgs,
                executor=_dummy_executor,
                danger=DangerLevel.DANGEROUS,
            )
        )

        agno_tools = reg.agno_tools()
        assert len(agno_tools) == 1
        assert agno_tools[0].name == "search_items"
        assert agno_tools[0].description == "搜索项目"

        spec = reg.get("search_items")
        assert spec is not None
        assert spec.danger == DangerLevel.DANGEROUS

    @pytest.mark.asyncio
    async def test_execute_error_code_classification(self) -> None:
        reg = ToolRegistry()
        reg.register(
            ToolSpec(
                name="test_tool",
                description="d",
                args_schema=DummyToolArgs,
                executor=_dummy_executor,
            )
        )

        r1 = await reg.execute("no_such_tool", {})
        assert r1.ok is False and r1.error_code == "unknown_tool"

        r2 = await reg.execute("test_tool", {})
        assert r2.ok is False and r2.error_code == "invalid_args"

        async def _boom(args):
            raise RuntimeError("disk failure")

        reg_boom = ToolRegistry()
        reg_boom.register(
            ToolSpec(name="boom_tool", description="d", args_schema=DummyToolArgs, executor=_boom)
        )
        r3 = await reg_boom.execute("boom_tool", {"query": "test"})
        assert r3.ok is False and r3.error_code == "execution_error"


# ===========================================================================
# 3. Agno 推理循环与工具回灌
# ===========================================================================


class TestAgnoKernelRegression:
    @pytest.mark.asyncio
    async def test_react_loop_and_tool_message_feedback(self) -> None:
        reg = ToolRegistry()
        reg.register(
            ToolSpec(
                name="query_db",
                description="查询",
                args_schema=DummyToolArgs,
                executor=_dummy_executor,
            )
        )

        model = ScriptedAgnoModel(
            script=[
                [tool_call_chunk("query_db", {"query": "mochi", "count": 3})],
                [ModelResponse(content="查询完毕，找到 3 条记录")],
            ]
        )
        agent = AgnoAgentService(model, tool_registry=reg)

        ctx = AgentContext(run_id="r-react", session_id="s-react", text="查数据")
        events = [(t, p) async for t, p in agent.run(ctx)]
        types = [t for t, _ in events]

        assert types == [
            "state.change",  # thinking
            "thinking.start",
            "thinking.end",
            "state.change",  # working
            "tool.call.start",
            "tool.call.end",
            "state.change",  # talking
            "emotion",
            "text.start",
            "text.delta",
            "text.end",
            "state.change",  # idle
        ]

        assert len(model.received) == 2
        tool_msg = next(m for m in model.received[1] if m.role == "tool")
        assert tool_msg.tool_call_id == "tc-1"
        assert tool_msg.content == "search_results_mochi_3"


# ===========================================================================
# 4. 协议 tool.confirm 与 requiresConfirmation
# ===========================================================================


class TestProtocolConfirmRegression:
    def test_tool_confirm_data_serialization(self) -> None:
        raw = {"runId": "r-1", "toolCallId": "tc-1", "decision": "allow", "remember": True}
        data = ToolConfirmData.model_validate(raw)
        assert data.run_id == "r-1"
        assert data.tool_call_id == "tc-1"
        assert data.decision == "allow"
        assert data.remember is True

        data_default = ToolConfirmData.model_validate(
            {"runId": "r-1", "toolCallId": "tc-1", "decision": "deny"}
        )
        assert data_default.remember is False

    def test_tool_call_start_requires_confirmation_field(self) -> None:
        d1 = ToolCallStartData(run_id="r-1", tool_call_id="tc-1", name="fs.write", args={})
        assert d1.requires_confirmation is False

        d2 = ToolCallStartData(
            run_id="r-1", tool_call_id="tc-1", name="fs.write", args={}, requires_confirmation=True
        )
        assert d2.requires_confirmation is True


# ===========================================================================
# 5. 危险工具确认机制（HITL 挂起 / allow / deny / remember / cancel）
# ===========================================================================


class TestDangerousConfirmMechanismRegression:
    @staticmethod
    def _make_policy() -> tuple[ToolPolicy, list[str]]:
        whitelist: list[str] = []

        def _save(names: list[str]) -> None:
            whitelist[:] = list(names)

        return ToolPolicy(load=lambda: list(whitelist), save=_save), whitelist

    @staticmethod
    async def _wait_pending(agent: AgnoAgentService, run_id: str) -> None:
        for _ in range(500):
            if agent.has_pending(run_id):
                return
            await asyncio.sleep(0)
        raise AssertionError(f"等待挂起超时：run={run_id}")

    @staticmethod
    async def _collect(agent: AgnoAgentService, ctx: AgentContext) -> list[tuple[str, Any]]:
        return [(t, p) async for t, p in agent.run(ctx)]

    @pytest.mark.asyncio
    async def test_dangerous_tool_triggers_pause_and_allow_flow(self) -> None:
        reg = ToolRegistry()
        reg.register(
            ToolSpec(
                name="delete_files",
                description="删除文件",
                args_schema=DummyToolArgs,
                executor=_dummy_executor,
                danger=DangerLevel.DANGEROUS,
            )
        )
        policy, _ = self._make_policy()
        db = InMemoryDb()

        model = ScriptedAgnoModel(
            script=[
                [tool_call_chunk("delete_files", {"query": "temp", "count": 1})],
                [ModelResponse(content="文件已成功删除")],
            ]
        )
        agent = AgnoAgentService(model, agno_db=db, tool_registry=reg, tool_policy=policy)

        ctx = AgentContext(run_id="r-confirm-allow", session_id="s-confirm", text="删文件")
        task = asyncio.create_task(self._collect(agent, ctx))
        await self._wait_pending(agent, "r-confirm-allow")

        assert agent.has_pending("r-confirm-allow") is True
        assert await agent.confirm("r-confirm-allow", "tc-1", "allow", remember=False) is True

        events = await task
        start_evt = next(p for t, p in events if t == "tool.call.start")
        assert start_evt.requires_confirmation is True
        assert start_evt.name == "delete_files"

        end_evt = next(p for t, p in events if t == "tool.call.end")
        assert end_evt.status == "success"

        text_end = next(p for t, p in events if t == "text.end")
        assert text_end.full_text == "文件已成功删除"

    @pytest.mark.asyncio
    async def test_dangerous_tool_deny_flow_injects_remediation(self) -> None:
        reg = ToolRegistry()
        reg.register(
            ToolSpec(
                name="delete_files",
                description="删除文件",
                args_schema=DummyToolArgs,
                executor=_dummy_executor,
                danger=DangerLevel.DANGEROUS,
            )
        )
        policy, _ = self._make_policy()
        db = InMemoryDb()

        model = ScriptedAgnoModel(
            script=[
                [tool_call_chunk("delete_files", {"query": "temp", "count": 1})],
                [ModelResponse(content="收到，已取消删除操作。")],
            ]
        )
        agent = AgnoAgentService(model, agno_db=db, tool_registry=reg, tool_policy=policy)

        ctx = AgentContext(run_id="r-confirm-deny", session_id="s-confirm", text="删文件")
        task = asyncio.create_task(self._collect(agent, ctx))
        await self._wait_pending(agent, "r-confirm-deny")

        assert await agent.confirm("r-confirm-deny", "tc-1", "deny", remember=False) is True
        events = await task

        end_evt = next(p for t, p in events if t == "tool.call.end")
        assert end_evt.status == "denied"

        tool_msg = next(m for m in model.received[1] if m.role == "tool")
        assert "拒绝" in str(tool_msg.content)

    @pytest.mark.asyncio
    async def test_remember_allow_persists_and_skips_next_time(self) -> None:
        reg = ToolRegistry()
        reg.register(
            ToolSpec(
                name="write_file",
                description="写入文件",
                args_schema=DummyToolArgs,
                executor=_dummy_executor,
                danger=DangerLevel.DANGEROUS,
            )
        )
        policy, whitelist = self._make_policy()
        db = InMemoryDb()

        model_1 = ScriptedAgnoModel(
            script=[
                [tool_call_chunk("write_file", {"query": "a", "count": 1})],
                [ModelResponse(content="写入完成 1")],
            ]
        )
        agent_1 = AgnoAgentService(model_1, agno_db=db, tool_registry=reg, tool_policy=policy)
        ctx_1 = AgentContext(run_id="r-rem-1", session_id="s-rem", text="写文件 1")
        task_1 = asyncio.create_task(self._collect(agent_1, ctx_1))
        await self._wait_pending(agent_1, "r-rem-1")
        await agent_1.confirm("r-rem-1", "tc-1", "allow", remember=True)
        await task_1

        assert policy.is_allowed("write_file") is True
        assert "write_file" in whitelist

        # 第 2 轮：白名单生效，免确认直通
        model_2 = ScriptedAgnoModel(
            script=[
                [tool_call_chunk("write_file", {"query": "b", "count": 2})],
                [ModelResponse(content="写入完成 2")],
            ]
        )
        agent_2 = AgnoAgentService(model_2, agno_db=db, tool_registry=reg, tool_policy=policy)
        events_2 = [
            (t, p)
            async for t, p in agent_2.run(
                AgentContext(run_id="r-rem-2", session_id="s-rem", text="写文件 2")
            )
        ]
        start_evt = next(p for t, p in events_2 if t == "tool.call.start")
        assert start_evt.requires_confirmation is False
        assert agent_2.has_pending("r-rem-2") is False

    @pytest.mark.asyncio
    async def test_stale_or_mismatched_confirm_returns_false(self) -> None:
        agent = AgnoAgentService(ScriptedAgnoModel(script=[]))
        assert await agent.confirm("r-non-existent", "tc-1", "allow") is False

    @pytest.mark.asyncio
    async def test_cancel_during_pending_cleans_table(self) -> None:
        reg = ToolRegistry()
        reg.register(
            ToolSpec(
                name="dangerous_tool",
                description="d",
                args_schema=DummyToolArgs,
                executor=_dummy_executor,
                danger=DangerLevel.DANGEROUS,
            )
        )
        policy = ToolPolicy(load=list, save=lambda _items: None)
        db = InMemoryDb()
        model = ScriptedAgnoModel(
            script=[[tool_call_chunk("dangerous_tool", {"query": "x", "count": 1})]]
        )
        agent = AgnoAgentService(model, agno_db=db, tool_registry=reg, tool_policy=policy)
        ctx = AgentContext(run_id="r-cancel", session_id="s-cancel", text="操作")

        task = asyncio.create_task(self._collect(agent, ctx))
        await self._wait_pending(agent, "r-cancel")
        assert agent.has_pending("r-cancel") is True

        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task
        assert agent.has_pending("r-cancel") is False


# ===========================================================================
# 6. SessionStore 自定义 db_path 补 Path 包装
# ===========================================================================


class TestSessionStorePathRegression:
    @pytest.mark.asyncio
    async def test_session_store_str_path_resolution(self, tmp_path: Path) -> None:
        str_path = str(tmp_path / "sub_dir" / "custom.db")
        store = SessionStore(str_path)
        await store.append_message("sess-1", "user", "你好")
        msgs = await store.get_messages("sess-1")
        assert len(msgs) == 1
        assert msgs[0]["content"] == "你好"
        await store.close()
