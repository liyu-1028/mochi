"""Agno 测试假模型与共用构造器（供全套单元测试共享）。"""

from __future__ import annotations

import json
from collections.abc import AsyncIterator
from dataclasses import dataclass, field
from typing import Any

import httpx
import openai
from agno.models.base import Model
from agno.models.response import ModelResponse


def tool_call_chunk(name: str, args: dict[str, Any], call_id: str = "tc-1") -> ModelResponse:
    """构造单次工具调用的 ModelResponse。"""
    return ModelResponse(
        tool_calls=[
            {
                "id": call_id,
                "type": "function",
                "function": {"name": name, "arguments": json.dumps(args, ensure_ascii=False)},
            }
        ]
    )


def batch_tool_call_chunk(calls: list[tuple[str, dict[str, Any], str]]) -> ModelResponse:
    """构造批量并行工具调用的 ModelResponse。"""
    return ModelResponse(
        tool_calls=[
            {
                "id": call_id,
                "type": "function",
                "function": {"name": name, "arguments": json.dumps(args, ensure_ascii=False)},
            }
            for name, args, call_id in calls
        ]
    )


@dataclass
class ScriptedAgnoModel(Model):
    """按「每次调用一个剧本」回放 ModelResponse 流，并录制收到的 messages 与 tools。"""

    id: str = "fake-agno"
    name: str = "fake"
    provider: str = "fake"
    script: list[list[ModelResponse] | Exception] = field(default_factory=list)
    aresponse_replies: list[str] = field(default_factory=list)
    received: list[list[Any]] = field(default_factory=list)
    captured_messages: list[list[tuple[str, str]]] = field(default_factory=list)
    captured_tools: list[Any] = field(default_factory=list)
    call_index: int = 0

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
        self.received.append(list(messages))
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
        self.received.append(list(messages))
        self.captured_messages.append([(m.role, str(m.content or "")) for m in messages])
        self.captured_tools.append(tools)
        if self.call_index >= len(self.script):
            raise AssertionError(f"剧本耗尽：第 {self.call_index + 1} 次模型调用无剧本")
        step = self.script[self.call_index]
        self.call_index += 1
        if isinstance(step, Exception):
            raise step
        for chunk in step:
            yield chunk


def sdk_error(cls: type[Exception], status: int, message: str) -> Exception:
    """构造 openai 族 SDK 异常（供错误翻译与回退测试使用）。"""
    body = {"error": {"message": message, "type": "invalid_request_error"}}
    request = httpx.Request("POST", "https://api.example.com/v1/chat/completions")
    if cls is openai.APITimeoutError or cls is openai.APIConnectionError:
        return cls(request=request)  # type: ignore[call-arg]
    return cls(message, response=httpx.Response(status, json=body, request=request), body=body)
