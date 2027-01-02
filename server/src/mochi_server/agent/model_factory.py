"""Agno 模型工厂、国产/国际厂商报错翻译与单发文本调用。

职责：
- 将配置解析结果 ``ResolvedModelTarget`` 映射为对应 Agno ``Model`` 实例：
  - ``anthropic_messages`` → ``Claude``（通过 ``client_params`` 透传 ``base_url`` 与 ``max_retries=0``）
  - ``openai_responses`` → ``OpenAIResponses``
  - ``openai_chat``（官方 OpenAI）→ ``OpenAIChat``
  - ``openai_chat``（Ollama / 百炼 / DeepSeek / 智谱 / MiniMax / custom）→ ``OpenAILike``
    （第三方 OpenAI 兼容端点统一使用标准 ``system`` 角色，避免 ``OpenAIChat`` 默认发 ``developer`` 角色触发 400）
- 统一将 OpenAI/Anthropic SDK 异常与 Agno ``ModelProviderError`` 家族翻译为可读 ``AgentError``；
- 提供 ``ping_model``（设置页连通性测试）与 ``complete_text``（情绪后置分类等轻量单发调用）。
"""

from __future__ import annotations

import logging
import re
from typing import Any

import anthropic
import openai
from agno.exceptions import (
    AgnoError,
    ContextWindowExceededError,
    ModelAuthenticationError,
    ModelProviderError,
    ModelRateLimitError,
    RemoteServerUnavailableError,
)
from agno.models.anthropic import Claude
from agno.models.base import Model
from agno.models.message import Message
from agno.models.openai import OpenAIChat, OpenAIResponses
from agno.models.openai.like import OpenAILike

from ..config import OLLAMA_DEFAULT_BASE_URL, ResolvedModelTarget
from ..events import ErrorCode, ErrorPayload
from .errors import AgentError

logger = logging.getLogger(__name__)

OLLAMA_API_KEY_PLACEHOLDER = "ollama"
_OLLAMA_V1_SUFFIX = "/v1"
_REQUEST_TIMEOUT_SECONDS = 60.0
_DEFAULT_ANTHROPIC_MAX_TOKENS = 1024


def _ollama_v1_url(base_url: str | None) -> str:
    url = (base_url or OLLAMA_DEFAULT_BASE_URL).rstrip("/")
    return url if url.endswith(_OLLAMA_V1_SUFFIX) else url + _OLLAMA_V1_SUFFIX


def _require_key(connection_id: str, target: ResolvedModelTarget, key_store: Any) -> str:
    """云端提供方构造期取 Key；缺失即抛 AgentError（由 RunManager 转 run.error）。"""
    api_key = key_store.get_key(connection_id)
    if not api_key:
        raise AgentError(
            ErrorPayload(
                code=ErrorCode.MODEL_AUTH,
                message="尚未配置 API Key",
                retryable=False,
                hint=f"请在设置中为「{target.display_name}」填入 API Key",
            )
        )
    return api_key


def build_agno_model(
    connection_id: str,
    target: ResolvedModelTarget,
    key_store: Any,
    *,
    temperature: float | None = None,
) -> Model:
    """按已解析目标构造 Agno Model；协议与厂商差异在此收敛。

    max_retries=0：错误即时翻译给用户（重试交由协议 retryable 语义）。
    """
    if target.protocol == "anthropic_messages":
        api_key = _require_key(connection_id, target, key_store)
        client_params: dict[str, Any] = {"max_retries": 0}
        if target.base_url:
            client_params["base_url"] = target.base_url
        kwargs: dict[str, Any] = {
            "id": target.model,
            "api_key": api_key,
            "max_tokens": _DEFAULT_ANTHROPIC_MAX_TOKENS,
            "timeout": _REQUEST_TIMEOUT_SECONDS,
            "client_params": client_params,
        }
        if temperature is not None:
            kwargs["temperature"] = temperature
        return Claude(**kwargs)

    if target.preset_id == "ollama":
        api_key = OLLAMA_API_KEY_PLACEHOLDER
        base_url = _ollama_v1_url(target.base_url)
    else:
        api_key = _require_key(connection_id, target, key_store)
        base_url = target.base_url

    common: dict[str, Any] = {
        "id": target.model,
        "api_key": api_key,
        "base_url": base_url,
        "timeout": _REQUEST_TIMEOUT_SECONDS,
        "max_retries": 0,
    }
    if temperature is not None:
        common["temperature"] = temperature

    if target.protocol == "openai_responses":
        return OpenAIResponses(**common)
    if target.preset_id == "openai":
        return OpenAIChat(**common)
    return OpenAILike(**common)


async def complete_text(
    model: Model,
    *,
    system_prompt: str,
    user_text: str,
) -> str:
    """用 Agno Model 做一次轻量单发文本补全，返回正文文本。"""
    messages = [
        Message(role="system", content=system_prompt),
        Message(role="user", content=user_text),
    ]
    response = await model.aresponse(messages=messages)
    content = getattr(response, "content", None)
    if content is None:
        return ""
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        parts: list[str] = []
        for item in content:
            if isinstance(item, str):
                parts.append(item)
            elif isinstance(item, dict) and item.get("type") == "text":
                parts.append(str(item.get("text", "")))
        return "".join(parts)
    return str(content)


async def ping_model(
    model: Model,
    *,
    model_name: str,
    preset_id: str = "custom",
) -> tuple[bool, str]:
    """以最小请求验证端点可达 + Key 有效 + 模型存在。"""
    try:
        await model.aresponse(messages=[Message(role="user", content="ping")])
    except Exception as exc:
        err = (
            exc
            if isinstance(exc, AgentError)
            else translate_model_error(exc, model=model_name, preset_id=preset_id)
        )
        return False, err.payload.hint or err.payload.message
    return True, "连接成功"


# ---------------------------------------------------------------------------
# SDK / Agno 异常 → 协议错误码映射（与既有国产厂商业务码逐条对齐）
# ---------------------------------------------------------------------------

_AUTH_ERRORS = (openai.AuthenticationError, anthropic.AuthenticationError)
_PERMISSION_ERRORS = (openai.PermissionDeniedError, anthropic.PermissionDeniedError)
_NOT_FOUND_ERRORS = (openai.NotFoundError, anthropic.NotFoundError)
_RATE_LIMIT_ERRORS = (openai.RateLimitError, anthropic.RateLimitError)
_TIMEOUT_ERRORS = (openai.APITimeoutError, anthropic.APITimeoutError)
_CONNECTION_ERRORS = (openai.APIConnectionError, anthropic.APIConnectionError)
_BAD_REQUEST_ERRORS = (openai.BadRequestError, anthropic.BadRequestError)
_STATUS_ERRORS = (openai.APIStatusError, anthropic.APIStatusError)
_ALL_SDK_ERRORS = (
    *_AUTH_ERRORS,
    *_PERMISSION_ERRORS,
    *_NOT_FOUND_ERRORS,
    *_RATE_LIMIT_ERRORS,
    *_TIMEOUT_ERRORS,
    *_CONNECTION_ERRORS,
    *_BAD_REQUEST_ERRORS,
    *_STATUS_ERRORS,
)


def _unwrap_sdk_error(exc: Exception) -> Exception | None:
    """沿异常链（__cause__ / __context__ / original_error）找回底层 SDK 异常。"""
    visited: set[int] = set()
    cur: BaseException | None = exc
    while cur is not None and id(cur) not in visited:
        visited.add(id(cur))
        if isinstance(cur, _ALL_SDK_ERRORS):
            return cur
        next_exc = (
            getattr(cur, "original_error", None)
            or getattr(cur, "__cause__", None)
            or getattr(cur, "__context__", None)
        )
        cur = next_exc if isinstance(next_exc, BaseException) else None
    return None


def _has_http_status(text: str, *codes: int) -> bool:
    """要求带 HTTP/状态码语境才匹配数字状态码，避免被 request_id/token 数等裸数字误触发。"""
    joined = "|".join(str(c) for c in codes)
    return bool(
        re.search(
            rf"(?:error\s*code|status(?:\s*code)?|http(?:/\d(?:\.\d)?)?)\s*[:=#]?\s*(?:{joined})\b"
            rf"|\b(?:{joined})\s+(?:unauthorized|too\s+many\s+requests|payment\s+required|"
            rf"forbidden|not\s+found|internal\s+server\s+error|bad\s+gateway|"
            rf"service\s+unavailable|gateway\s+timeout)\b",
            text,
            re.IGNORECASE,
        )
    )


def _has_vendor_code(text: str, code: str) -> bool:
    return bool(re.search(rf"\b{re.escape(code)}\b", text))


def translate_run_error_event(
    error_type: str | None,
    content: str,
    *,
    model: str,
    preset_id: str = "custom",
) -> AgentError:
    """将 Agno 流式 RunErrorEvent（error_type + content）翻译为可读 AgentError。"""
    etype = (error_type or "").lower()
    text = content or ""
    lowered = text.lower()

    if (
        etype == "model_authentication_error"
        or _has_http_status(text, 401)
        or any(
            k in lowered
            for k in ("authentication", "unauthorized", "invalid api key", "invalid_api_key")
        )
    ):
        return _auth_error()
    if _has_vendor_code(text, "1113") or _looks_like_arrears(text) or _has_http_status(text, 402):
        return _quota_error()
    if (
        etype == "context_window_exceeded_error"
        or _has_vendor_code(text, "1261")
        or _looks_like_context_overflow(text)
    ):
        return _context_overflow_error()
    if (
        etype == "model_rate_limit_error"
        or _has_http_status(text, 429)
        or "rate limit" in lowered
        or "too many requests" in lowered
    ):
        return _rate_limit_error()
    if _has_http_status(text, 403) or "permission" in lowered or "forbidden" in lowered:
        return _permission_error()
    if (
        _has_http_status(text, 404)
        or _has_vendor_code(text, "1211")
        or (preset_id != "anthropic" and _looks_like_model_not_found(text))
    ):
        return _model_not_found_error(model, openai_family=preset_id != "anthropic")
    if _looks_like_timeout(text):
        return _timeout_error()
    if _looks_like_connection(text):
        return _connection_error()
    if _has_http_status(text, 500, 502, 503, 504):
        return _server_unavailable_error()
    logger.warning("未分类的 Agno RunErrorEvent：type=%s content=%s", error_type, text)
    return AgentError(
        ErrorPayload(
            code=ErrorCode.INTERNAL,
            message="我这边出了点小状况，请再试一次",
            retryable=True,
        )
    )


def translate_model_error(exc: Exception, *, model: str, preset_id: str = "custom") -> AgentError:
    """将 OpenAI/Anthropic SDK 或 Agno 异常统一收敛为可读 AgentError。"""
    if isinstance(exc, AgentError):
        return exc

    # 优先解包底层 stainless SDK 异常，保留结构化 error.code / error.type
    sdk_exc = _unwrap_sdk_error(exc)
    if sdk_exc is not None:
        return _translate_sdk_error(sdk_exc, model=model, preset_id=preset_id)

    # Agno 原生异常兜底（无底层 SDK 异常链时按异常类型 + status_code + 文案甄别）
    vendor_text = str(exc)
    if isinstance(exc, ModelAuthenticationError):
        return _auth_error()
    if isinstance(exc, ContextWindowExceededError):
        return _context_overflow_error()
    if isinstance(exc, ModelRateLimitError):
        if "1113" in vendor_text or _looks_like_arrears(vendor_text):
            return _quota_error()
        return _rate_limit_error()
    if isinstance(exc, RemoteServerUnavailableError):
        return _connection_error()
    if isinstance(exc, (ModelProviderError, AgnoError)):
        status_code = getattr(exc, "status_code", None)
        if status_code == 401:
            return _auth_error()
        if status_code == 402:
            return _quota_error()
        if status_code == 403:
            if _looks_like_arrears(vendor_text):
                return _quota_error()
            return _permission_error()
        if status_code == 404:
            return _model_not_found_error(model, openai_family=preset_id != "anthropic")
        if status_code == 429:
            if "1113" in vendor_text or _looks_like_arrears(vendor_text):
                return _quota_error()
            return _rate_limit_error()
        if status_code == 400:
            if "1261" in vendor_text or _looks_like_context_overflow(vendor_text):
                return _context_overflow_error()
            if "1211" in vendor_text or (
                preset_id != "anthropic" and _looks_like_model_not_found(vendor_text)
            ):
                return _model_not_found_error(model, openai_family=False)
            return _bad_request_error()
        if isinstance(status_code, int) and status_code >= 500:
            if _looks_like_timeout(vendor_text):
                return _timeout_error()
            if _looks_like_connection(vendor_text):
                return _connection_error()
            return _server_unavailable_error()

    if isinstance(exc, TimeoutError) or _looks_like_timeout(vendor_text):
        return _timeout_error()
    if _looks_like_connection(vendor_text):
        return _connection_error()
    if _looks_like_context_overflow(vendor_text):
        return _context_overflow_error()
    logger.warning("未分类的模型调用异常：%s", exc)
    return AgentError(
        ErrorPayload(
            code=ErrorCode.INTERNAL,
            message="我这边出了点小状况，请再试一次",
            retryable=True,
        )
    )


def _translate_sdk_error(exc: Exception, *, model: str, preset_id: str = "custom") -> AgentError:
    provider_code, provider_type = _structured_error_facts(exc)
    vendor_text = str(exc)
    if isinstance(exc, _AUTH_ERRORS):  # 401
        return _auth_error()
    if isinstance(exc, _PERMISSION_ERRORS):  # 403
        # 百炼欠费以 403 + type=Arrearage 报出，语义是余额而非权限
        if provider_type == "arrearage" or _looks_like_arrears(vendor_text):
            return _quota_error()
        return _permission_error()
    if isinstance(exc, _NOT_FOUND_ERRORS):  # 404
        return _model_not_found_error(model, openai_family=isinstance(exc, openai.NotFoundError))
    if isinstance(exc, _RATE_LIMIT_ERRORS):  # 429
        # 智谱欠费走 429 + 业务码 1113，须甄别为余额问题
        if provider_code == "1113" or _looks_like_arrears(vendor_text):
            return _quota_error()
        return _rate_limit_error()
    if isinstance(exc, _TIMEOUT_ERRORS):
        return _timeout_error()
    if isinstance(exc, _CONNECTION_ERRORS):
        return _connection_error()
    if isinstance(exc, _BAD_REQUEST_ERRORS):  # 400
        if provider_code == "1261" or _looks_like_context_overflow(vendor_text):
            return _context_overflow_error()
        if provider_code == "1211" or (
            preset_id != "anthropic" and _looks_like_model_not_found(vendor_text)
        ):
            return _model_not_found_error(model, openai_family=False)
        return _bad_request_error()
    if isinstance(exc, _STATUS_ERRORS):
        if exc.status_code == 402:
            # MiniMax 等兼容端点以 402 表示余额/配额不足
            return _quota_error()
        if exc.status_code >= 500:
            return _server_unavailable_error()
    if _looks_like_context_overflow(vendor_text):
        return _context_overflow_error()
    logger.warning("未分类的模型调用异常：%s", exc)
    return AgentError(
        ErrorPayload(
            code=ErrorCode.INTERNAL,
            message="我这边出了点小状况，请再试一次",
            retryable=True,
        )
    )


def _auth_error() -> AgentError:
    return AgentError(
        ErrorPayload(
            code=ErrorCode.MODEL_AUTH,
            message="模型授权失败",
            retryable=False,
            hint="请检查 API Key 是否正确，可在设置中重新输入",
        )
    )


def _permission_error() -> AgentError:
    return AgentError(
        ErrorPayload(
            code=ErrorCode.MODEL_AUTH,
            message="账号无权访问该模型",
            retryable=False,
            hint="请确认账号已开通该模型的访问权限",
        )
    )


def _rate_limit_error() -> AgentError:
    return AgentError(
        ErrorPayload(
            code=ErrorCode.MODEL_RATE_LIMIT,
            message="请求太频繁了",
            retryable=True,
            hint="请稍等片刻再试",
        )
    )


def _timeout_error() -> AgentError:
    return AgentError(
        ErrorPayload(
            code=ErrorCode.NETWORK,
            message="连接模型超时",
            retryable=True,
            hint="请检查网络连接，或确认 base_url 是否正确",
        )
    )


def _connection_error() -> AgentError:
    return AgentError(
        ErrorPayload(
            code=ErrorCode.NETWORK,
            message="无法连接到模型服务",
            retryable=True,
            hint="请检查网络；本地模型请确认服务已启动",
        )
    )


def _bad_request_error() -> AgentError:
    return AgentError(
        ErrorPayload(
            code=ErrorCode.INTERNAL,
            message="模型拒绝了这次请求",
            retryable=False,
            hint="请稍后再试，或检查模型配置",
        )
    )


def _server_unavailable_error() -> AgentError:
    return AgentError(
        ErrorPayload(
            code=ErrorCode.MODEL_UNAVAILABLE,
            message="模型服务暂时不可用",
            retryable=True,
            hint="服务端繁忙，请稍后再试",
        )
    )


def _model_not_found_error(model: str, *, openai_family: bool) -> AgentError:
    hint = (
        "请检查模型名称；Ollama 用户可先执行 ollama pull 拉取模型"
        if openai_family
        else "请检查模型名称是否正确"
    )
    return AgentError(
        ErrorPayload(
            code=ErrorCode.MODEL_UNAVAILABLE,
            message=f"模型 {model} 不存在",
            retryable=False,
            hint=hint,
        )
    )


def _quota_error() -> AgentError:
    """余额/配额不足（402 直报；智谱 429+1113、百炼 403+Arrearage 甄别后收敛至此）。"""
    return AgentError(
        ErrorPayload(
            code=ErrorCode.MODEL_QUOTA,
            message="模型服务账户余额不足",
            retryable=False,
            hint="请到服务商控制台充值或检查套餐状态后重试",
        )
    )


def _context_overflow_error() -> AgentError:
    return AgentError(
        ErrorPayload(
            code=ErrorCode.CONTEXT_OVERFLOW,
            message="对话过长，模型装不下了",
            retryable=False,
            hint="请新开会话，或换上下文更大的模型",
        )
    )


def _looks_like_arrears(text: str) -> bool:
    lowered = text.lower()
    return any(
        k in lowered for k in ("欠费", "余额不足", "无可用资源包", "arrearage", "good standing")
    )


def _structured_error_facts(exc: Exception) -> tuple[str | None, str | None]:
    body = getattr(exc, "body", None)
    if not isinstance(body, dict):
        return None, None
    payload = body.get("error") if isinstance(body.get("error"), dict) else body
    code = payload.get("code")
    error_type = payload.get("type")
    return (
        str(code).lower() if code is not None else None,
        str(error_type).lower() if error_type is not None else None,
    )


def _looks_like_model_not_found(text: str) -> bool:
    lowered = text.lower()
    return any(k in lowered for k in ("model_not_found", "does not exist", "模型不存在"))


def _looks_like_context_overflow(text: str) -> bool:
    lowered = text.lower()
    return any(
        k in lowered
        for k in (
            "context_length",
            "context length",
            "maximum context",
            "prompt is too long",
            "prompt 超长",
            "range of input length",
        )
    )


def _looks_like_timeout(text: str) -> bool:
    lowered = text.lower()
    return any(k in lowered for k in ("timed out", "timeout", "readtimeout", "connecttimeout"))


def _looks_like_connection(text: str) -> bool:
    lowered = text.lower()
    return any(
        k in lowered
        for k in ("connection error", "connection refused", "failed to connect", "connecterror")
    )
