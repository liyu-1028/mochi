"""工具注册表测试（M1-S4，ADR-0008 D5）：注册校验、声明轨桥接、执行轨收敛。"""

from __future__ import annotations

from typing import Any

import pytest
from pydantic import BaseModel, Field

from mochi_server.agent import (
    DangerLevel,
    ToolPolicy,
    ToolRegistry,
    ToolRegistryError,
    ToolSpec,
)


class EchoArgs(BaseModel):
    text: str = Field(description="要回显的文本")
    times: int = Field(default=1, ge=1, le=5, description="重复次数")


async def _echo_executor(args: dict[str, Any]) -> str:
    return args["text"] * args["times"]


def _spec(**overrides) -> ToolSpec:
    params: dict[str, Any] = {
        "name": "echo_text",
        "description": "回显文本的示例工具",
        "args_schema": EchoArgs,
        "executor": _echo_executor,
    }
    params.update(overrides)
    return ToolSpec(**params)


# ---------------------------------------------------------------------------
# 注册与查询
# ---------------------------------------------------------------------------


def test_register_and_roundtrip() -> None:
    registry = ToolRegistry()
    registry.register(_spec())
    spec = registry.get("echo_text")
    assert spec is not None
    assert spec.description == "回显文本的示例工具"
    assert spec.danger is DangerLevel.SAFE  # 默认分级
    assert [s.name for s in registry.list_specs()] == ["echo_text"]


def test_dangerous_level_preserved() -> None:
    registry = ToolRegistry()
    registry.register(_spec(danger=DangerLevel.DANGEROUS))
    assert registry.get("echo_text").danger is DangerLevel.DANGEROUS


def test_get_unknown_returns_none() -> None:
    assert ToolRegistry().get("ghost") is None


# ---------------------------------------------------------------------------
# 注册校验（五连）
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("bad_name", ["Echo", "echo-text", "回显", "1echo", "a" * 65, ""])
def test_register_rejects_invalid_name(bad_name: str) -> None:
    with pytest.raises(ToolRegistryError, match="不合规"):
        ToolRegistry().register(_spec(name=bad_name))


def test_register_rejects_duplicate_name() -> None:
    registry = ToolRegistry()
    registry.register(_spec())
    with pytest.raises(ToolRegistryError, match="重复"):
        registry.register(_spec(description="另一个描述"))


@pytest.mark.parametrize("bad_desc", ["", " ", "x" * 1025])
def test_register_rejects_bad_description(bad_desc: str) -> None:
    with pytest.raises(ToolRegistryError, match="description"):
        ToolRegistry().register(_spec(description=bad_desc))


def test_register_rejects_non_pydantic_schema() -> None:
    with pytest.raises(ToolRegistryError, match="BaseModel"):
        ToolRegistry().register(_spec(args_schema=dict[str, str]))  # type: ignore[arg-type]


def test_register_rejects_sync_executor() -> None:
    with pytest.raises(ToolRegistryError, match="async"):

        def _sync_executor(args: dict[str, Any]) -> str:  # pragma: no cover
            return args["text"]

        ToolRegistry().register(_spec(executor=_sync_executor))


# ---------------------------------------------------------------------------
# 声明轨：agno_tools 桥接
# ---------------------------------------------------------------------------


def test_agno_tools_carries_declaration_and_confirmation_flag() -> None:
    registry = ToolRegistry()
    registry.register(_spec())
    registry.register(_spec(name="danger_echo", danger=DangerLevel.DANGEROUS))
    policy = ToolPolicy(load=list, save=lambda _: None)
    tools = registry.agno_tools(policy)
    assert len(tools) == 2
    safe_t, danger_t = tools
    assert safe_t.name == "echo_text"
    assert safe_t.description == "回显文本的示例工具"
    assert safe_t.requires_confirmation is False
    assert danger_t.requires_confirmation is True
    # JSON schema 与 args_schema 字段一致（含字段级 description）
    props = safe_t.parameters["properties"]
    assert props["text"]["type"] == "string"
    assert props["text"]["description"] == "要回显的文本"
    assert props["times"]["default"] == 1


@pytest.mark.asyncio
async def test_agno_tool_entrypoint_routes_to_execute() -> None:
    registry = ToolRegistry()
    registry.register(_spec())
    tool = registry.agno_tools()[0]
    assert tool.entrypoint is not None
    result = await tool.entrypoint(text="嗨", times=2)
    assert result == "嗨嗨"


# ---------------------------------------------------------------------------
# 执行轨：execute 四路
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_execute_success() -> None:
    registry = ToolRegistry()
    registry.register(_spec())
    result = await registry.execute("echo_text", {"text": "好", "times": 3})
    assert result.ok is True
    assert result.output == "好好好"
    assert result.error_code is None


@pytest.mark.asyncio
async def test_execute_unknown_tool() -> None:
    result = await ToolRegistry().execute("ghost", {})
    assert result.ok is False
    assert result.error_code == "unknown_tool"
    assert "ghost" in result.output


@pytest.mark.asyncio
async def test_execute_invalid_args_readable() -> None:
    registry = ToolRegistry()
    registry.register(_spec())
    result = await registry.execute("echo_text", {"text": "好", "times": 99})
    assert result.ok is False
    assert result.error_code == "invalid_args"
    assert "times" in result.output  # 可读中文指明字段


@pytest.mark.asyncio
async def test_execute_executor_exception_not_leaked() -> None:
    async def _boom(args: dict[str, Any]) -> str:  # pragma: no cover
        raise RuntimeError("磁盘炸了")

    registry = ToolRegistry()
    registry.register(_spec(executor=_boom))
    result = await registry.execute("echo_text", {"text": "好"})
    assert result.ok is False
    assert result.error_code == "execution_error"
    assert "echo_text" in result.output
    assert "磁盘炸了" in result.output


# ---------------------------------------------------------------------------
# ToolPolicy（M1-S4，6.5）：白名单读查/幂等持久化
# ---------------------------------------------------------------------------


def test_tool_policy_roundtrip_and_idempotent() -> None:
    state = {"allowed": ["fs.read_file"]}
    saved: list[list[str]] = []

    def _save(names: list[str]) -> None:
        state["allowed"] = list(names)
        saved.append(list(names))

    policy = ToolPolicy(load=lambda: list(state["allowed"]), save=_save)
    assert policy.is_allowed("fs.read_file") is True
    assert policy.is_allowed("fs.write_text") is False

    policy.allow_always("fs.write_text")
    assert state["allowed"] == ["fs.read_file", "fs.write_text"]
    assert len(saved) == 1

    policy.allow_always("fs.write_text")  # 幂等：已在名单则不动盘
    assert len(saved) == 1
