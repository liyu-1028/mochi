"""Agno 模型工厂、错误码翻译、连通性测试与 agno_store 单元测试（阶段 A1）。"""

from __future__ import annotations

from pathlib import Path
from types import SimpleNamespace
from typing import Any

import anthropic
import httpx
import openai
import pytest
from agno.exceptions import (
    ContextWindowExceededError,
    ModelAuthenticationError,
    ModelProviderError,
    ModelRateLimitError,
    RemoteServerUnavailableError,
)
from agno.models.anthropic import Claude
from agno.models.openai import OpenAIChat, OpenAIResponses
from agno.models.openai.like import OpenAILike

from mochi_server.agent.emotion import classify_reply_emotion
from mochi_server.agent.errors import AgentError
from mochi_server.agent.model_factory import (
    build_agno_model,
    complete_text,
    ping_model,
    translate_model_error,
    translate_run_error_event,
)
from mochi_server.agno_store import build_agno_db, close_agno_db
from mochi_server.config import ResolvedModelTarget
from mochi_server.events import Emotion, ErrorCode


class _FakeKeyStore:
    def __init__(self, keys: dict[str, str] | None = None) -> None:
        self._keys = keys or {}

    def get_key(self, connection_id: str) -> str | None:
        return self._keys.get(connection_id)


def _httpx_response(status: int) -> httpx.Response:
    return httpx.Response(status, request=httpx.Request("POST", "https://api.example.com/v1/chat"))


# ---------------------------------------------------------------------------
# 模型构造分流
# ---------------------------------------------------------------------------


def test_build_agno_model_routes_protocols_and_presets() -> None:
    keys = _FakeKeyStore({"conn": "sk-test"})

    # 1. 官方 OpenAI chat → OpenAIChat
    m_openai = build_agno_model(
        "conn",
        ResolvedModelTarget(
            connection_id="conn",
            preset_id="openai",
            display_name="OpenAI",
            protocol="openai_chat",
            base_url=None,
            model="gpt-4o",
        ),
        keys,
    )
    assert isinstance(m_openai, OpenAIChat)
    assert not isinstance(m_openai, OpenAILike)
    assert m_openai.max_retries == 0

    # 2. 第三方兼容（百炼/DeepSeek/智谱）→ OpenAILike（避免 developer role 400）
    m_bailian = build_agno_model(
        "conn",
        ResolvedModelTarget(
            connection_id="conn",
            preset_id="bailian",
            display_name="百炼",
            protocol="openai_chat",
            base_url="https://dashscope.aliyuncs.com/compatible-mode/v1",
            model="qwen-plus",
        ),
        keys,
    )
    assert isinstance(m_bailian, OpenAILike)
    assert m_bailian.base_url == "https://dashscope.aliyuncs.com/compatible-mode/v1"

    # 3. openai_responses → OpenAIResponses
    m_resp = build_agno_model(
        "conn",
        ResolvedModelTarget(
            connection_id="conn",
            preset_id="zhipu",
            display_name="智谱",
            protocol="openai_responses",
            base_url="https://open.bigmodel.cn/api/v1",
            model="glm-5",
        ),
        keys,
        temperature=0.1,
    )
    assert isinstance(m_resp, OpenAIResponses)
    assert m_resp.temperature == 0.1

    # 5. anthropic_messages → Claude，base_url 与 max_retries 落 client_params
    m_claude = build_agno_model(
        "conn",
        ResolvedModelTarget(
            connection_id="conn",
            preset_id="anthropic",
            display_name="Claude",
            protocol="anthropic_messages",
            base_url="https://claude.proxy.example/v1",
            model="claude-3-7-sonnet",
        ),
        keys,
    )
    assert isinstance(m_claude, Claude)
    assert m_claude.client_params == {
        "max_retries": 0,
        "base_url": "https://claude.proxy.example/v1",
    }

    # 6. DeepSeek / MiniMax CN / MiniMax 走 OpenAILike（openai_chat）或 Claude（anthropic_messages）
    for pid, url, model_id in (
        ("deepseek", "https://api.deepseek.com/v1", "deepseek-flash"),
        ("minimax_cn", "https://api.minimaxi.com/v1", "MiniMax-M4"),
        ("minimax", "https://api.minimax.io/v1", "MiniMax-M4"),
    ):
        m_compat = build_agno_model(
            "conn",
            ResolvedModelTarget(
                connection_id="conn",
                preset_id=pid,
                display_name=pid,
                protocol="openai_chat",
                base_url=url,
                model=model_id,
            ),
            keys,
        )
        assert isinstance(m_compat, OpenAILike)
        assert m_compat.base_url == url

    m_mm_anthropic = build_agno_model(
        "conn",
        ResolvedModelTarget(
            connection_id="conn",
            preset_id="minimax_cn",
            display_name="MiniMax CN",
            protocol="anthropic_messages",
            base_url="https://api.minimaxi.com/anthropic",
            model="MiniMax-M4",
        ),
        keys,
    )
    assert isinstance(m_mm_anthropic, Claude)
    assert m_mm_anthropic.client_params == {
        "max_retries": 0,
        "base_url": "https://api.minimaxi.com/anthropic",
    }


def test_build_agno_model_missing_key_raises_agent_error() -> None:
    target = ResolvedModelTarget(
        connection_id="conn",
        preset_id="deepseek",
        display_name="DeepSeek",
        protocol="openai_chat",
        base_url="https://api.deepseek.com/v1",
        model="deepseek-chat",
    )
    with pytest.raises(AgentError) as exc_info:
        build_agno_model("conn", target, _FakeKeyStore())
    assert exc_info.value.payload.code == ErrorCode.MODEL_AUTH
    assert "DeepSeek" in (exc_info.value.payload.hint or "")


# ---------------------------------------------------------------------------
# 错误码翻译（SDK 原始异常 + Agno ModelProviderError 包装 + 直抛 Agno 异常）
# ---------------------------------------------------------------------------


def test_translate_zhipu_429_1113_wrapped_in_model_provider_error() -> None:
    sdk_err = openai.RateLimitError(
        "账户已欠费",
        response=_httpx_response(429),
        body={"error": {"code": "1113", "message": "您的账户已欠费"}},
    )
    wrapped = ModelProviderError(message="Rate limit", status_code=429)
    wrapped.__cause__ = sdk_err
    err = translate_model_error(wrapped, model="glm-4", preset_id="zhipu")
    assert err.payload.code == ErrorCode.MODEL_QUOTA
    assert err.payload.retryable is False


def test_translate_bailian_403_arrearage_and_minimax_402() -> None:
    bailian_err = openai.PermissionDeniedError(
        "Arrearage",
        response=_httpx_response(403),
        body={"error": {"type": "Arrearage", "message": "Account in arrears"}},
    )
    assert (
        translate_model_error(bailian_err, model="qwen-plus", preset_id="bailian").payload.code
        == ErrorCode.MODEL_QUOTA
    )

    minimax_err = openai.APIStatusError(
        "Insufficient balance",
        response=_httpx_response(402),
        body={"error": {"message": "payment required"}},
    )
    assert (
        translate_model_error(minimax_err, model="MiniMax-M1", preset_id="minimax").payload.code
        == ErrorCode.MODEL_QUOTA
    )


def test_translate_zhipu_400_1261_and_1211() -> None:
    overflow = openai.BadRequestError(
        "prompt 超长",
        response=_httpx_response(400),
        body={"error": {"code": "1261", "message": "prompt 超长"}},
    )
    assert (
        translate_model_error(overflow, model="glm-4", preset_id="zhipu").payload.code
        == ErrorCode.CONTEXT_OVERFLOW
    )

    missing = openai.BadRequestError(
        "模型不存在",
        response=_httpx_response(400),
        body={"error": {"code": "1211", "message": "模型不存在"}},
    )
    assert (
        translate_model_error(missing, model="glm-ghost", preset_id="zhipu").payload.code
        == ErrorCode.MODEL_UNAVAILABLE
    )


def test_translate_direct_agno_exceptions() -> None:
    assert (
        translate_model_error(ModelAuthenticationError("bad key"), model="m").payload.code
        == ErrorCode.MODEL_AUTH
    )
    assert (
        translate_model_error(ContextWindowExceededError("too long"), model="m").payload.code
        == ErrorCode.CONTEXT_OVERFLOW
    )
    assert (
        translate_model_error(ModelRateLimitError("slow down"), model="m").payload.code
        == ErrorCode.MODEL_RATE_LIMIT
    )
    assert (
        translate_model_error(ModelRateLimitError("error 1113 欠费"), model="m").payload.code
        == ErrorCode.MODEL_QUOTA
    )
    assert (
        translate_model_error(RemoteServerUnavailableError("down"), model="m").payload.code
        == ErrorCode.NETWORK
    )
    assert (
        translate_model_error(
            anthropic.AuthenticationError(
                "invalid", response=_httpx_response(401), body={"error": {"message": "invalid"}}
            ),
            model="claude",
            preset_id="anthropic",
        ).payload.code
        == ErrorCode.MODEL_AUTH
    )


# ---------------------------------------------------------------------------
# complete_text / ping_model / emotion Agno 路径 / agno_store
# ---------------------------------------------------------------------------


class _FakeAgnoModel:
    def __init__(self, reply: str | Exception) -> None:
        self._reply = reply
        self.calls: list[Any] = []

    async def aresponse(self, *, messages: list[Any], **kwargs: Any) -> Any:
        self.calls.append(messages)
        if isinstance(self._reply, Exception):
            raise self._reply
        return SimpleNamespace(content=self._reply)


@pytest.mark.asyncio
async def test_complete_text_ping_and_emotion_with_agno_model() -> None:
    ok_model = _FakeAgnoModel("happy")
    assert await complete_text(ok_model, system_prompt="sys", user_text="hi") == "happy"
    assert await classify_reply_emotion(ok_model, "今天真开心！") is Emotion.HAPPY

    ok, msg = await ping_model(ok_model, model_name="demo")
    assert ok is True
    assert msg == "连接成功"

    bad_model = _FakeAgnoModel(ModelAuthenticationError("invalid api key"))
    ok, msg = await ping_model(bad_model, model_name="demo")
    assert ok is False
    assert "API Key" in msg


def test_translate_run_error_event_requires_http_status_context() -> None:
    """P2-1：非 HTTP 状态语境的裸数字（如 request_id=req_401999、4290）不得被误判为鉴权/限流错误。"""
    assert (
        translate_run_error_event(
            None, "upstream failed request_id=req_401999", model="m"
        ).payload.code
        == ErrorCode.INTERNAL
    )
    assert (
        translate_run_error_event(None, "token count 4290 failed", model="m").payload.code
        == ErrorCode.INTERNAL
    )
    assert (
        translate_run_error_event(None, "trace_id=111399 failed", model="m").payload.code
        == ErrorCode.INTERNAL
    )
    assert (
        translate_run_error_event(None, "Error code: 401 - invalid token", model="m").payload.code
        == ErrorCode.MODEL_AUTH
    )
    assert (
        translate_run_error_event(None, "HTTP/1.1 429 Too Many Requests", model="m").payload.code
        == ErrorCode.MODEL_RATE_LIMIT
    )
    assert (
        translate_run_error_event(None, "status code: 503", model="m").payload.code
        == ErrorCode.MODEL_UNAVAILABLE
    )
    assert (
        translate_run_error_event(None, "error 1113 账户余额不足", model="m").payload.code
        == ErrorCode.MODEL_QUOTA
    )


def test_agno_store_creates_db_and_disposes(tmp_path: Path) -> None:
    db_file = tmp_path / "nested" / "mochi-agno.db"
    db = build_agno_db(db_file)
    assert db_file.parent.exists()
    assert db.session_table_name == "agno_sessions"
    assert db.memory_table_name == "user_memories"
    close_agno_db(db)
