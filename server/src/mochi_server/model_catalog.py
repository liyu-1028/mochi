"""模型厂商目录：为设置界面提供友好默认值，运行时不硬编码在前端。

目录只描述稳定的接入知识（认证方式、支持协议、默认端点与常用模型推荐）；
模型名称仍允许用户任意手填，避免把厂商模型列表写死。
"""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, Field

from .config import WireProtocol

AuthKind = Literal["api_key", "none"]


class ProviderPreset(BaseModel):
    id: str
    display_name: str
    description: str
    auth_kind: AuthKind
    protocols: list[WireProtocol]
    recommended_protocol: WireProtocol
    default_endpoints: dict[WireProtocol, str] = Field(default_factory=dict)
    model_placeholder: str
    suggested_models: list[str] = Field(default_factory=list)
    allows_custom_endpoint: bool = True


_PRESETS = (
    ProviderPreset(
        id="deepseek",
        display_name="DeepSeek",
        description="DeepSeek 官方接口，支持 OpenAI 与 Anthropic 兼容协议",
        auth_kind="api_key",
        protocols=["openai_chat", "anthropic_messages"],
        recommended_protocol="openai_chat",
        default_endpoints={
            "openai_chat": "https://api.deepseek.com/v1",
            "anthropic_messages": "https://api.deepseek.com/anthropic",
        },
        model_placeholder="如 deepseek-flash",
        suggested_models=["deepseek-flash", "deepseek-v4-pro"],
    ),
    ProviderPreset(
        id="minimax_cn",
        display_name="MiniMax（国内）",
        description="MiniMax 中国大陆官方接口（api.minimaxi.com）",
        auth_kind="api_key",
        protocols=["openai_chat", "anthropic_messages"],
        recommended_protocol="openai_chat",
        default_endpoints={
            "openai_chat": "https://api.minimaxi.com/v1",
            "anthropic_messages": "https://api.minimaxi.com/anthropic",
        },
        model_placeholder="如 MiniMax-M4",
        suggested_models=["MiniMax-M4", "MiniMax-M3.1-Flash"],
    ),
    ProviderPreset(
        id="minimax",
        display_name="MiniMax（国际）",
        description="MiniMax 国际官方接口（api.minimax.io）",
        auth_kind="api_key",
        protocols=["openai_chat", "anthropic_messages"],
        recommended_protocol="openai_chat",
        default_endpoints={
            "openai_chat": "https://api.minimax.io/v1",
            "anthropic_messages": "https://api.minimax.io/anthropic",
        },
        model_placeholder="如 MiniMax-M4",
        suggested_models=["MiniMax-M4", "MiniMax-M3.1-Flash"],
    ),
    ProviderPreset(
        id="dashscope",
        display_name="阿里云百炼",
        description="适合通义千问及百炼托管模型",
        auth_kind="api_key",
        protocols=["openai_responses", "openai_chat"],
        recommended_protocol="openai_responses",
        default_endpoints={
            "openai_chat": "https://dashscope.aliyuncs.com/compatible-mode/v1",
            "openai_responses": "https://dashscope.aliyuncs.com/compatible-mode/v1",
        },
        model_placeholder="如 qwen3.8-flash",
        suggested_models=["qwen3.8-flash", "qwen-plus"],
    ),
    ProviderPreset(
        id="zhipu",
        display_name="智谱 AI",
        description="GLM 系列模型，Chat 与 Responses 使用不同地址",
        auth_kind="api_key",
        protocols=["openai_responses", "openai_chat"],
        recommended_protocol="openai_responses",
        default_endpoints={
            "openai_chat": "https://open.bigmodel.cn/api/paas/v4",
            "openai_responses": "https://open.bigmodel.cn/api/v1",
        },
        model_placeholder="如 glm-5.3-flash",
        suggested_models=["glm-5.3-flash", "glm-5"],
    ),
    ProviderPreset(
        id="openai",
        display_name="OpenAI",
        description="OpenAI 官方接口",
        auth_kind="api_key",
        protocols=["openai_responses", "openai_chat"],
        recommended_protocol="openai_responses",
        default_endpoints={
            "openai_chat": "https://api.openai.com/v1",
            "openai_responses": "https://api.openai.com/v1",
        },
        model_placeholder="如 gpt-5-mini",
        suggested_models=["gpt-5-mini", "gpt-5"],
    ),
    ProviderPreset(
        id="anthropic",
        display_name="Anthropic",
        description="Claude 官方 Messages 接口",
        auth_kind="api_key",
        protocols=["anthropic_messages"],
        recommended_protocol="anthropic_messages",
        default_endpoints={},
        model_placeholder="如 claude-sonnet-4-5",
        suggested_models=["claude-sonnet-4-5", "claude-haiku-4-5"],
    ),
    ProviderPreset(
        id="custom",
        display_name="自定义兼容接口",
        description="适用于其他 OpenAI 或 Anthropic 兼容服务（含本地兼容网关）",
        auth_kind="api_key",
        protocols=["openai_chat", "openai_responses", "anthropic_messages"],
        recommended_protocol="openai_chat",
        default_endpoints={},
        model_placeholder="填写服务商提供的模型名称",
    ),
)

CATALOG = {preset.id: preset for preset in _PRESETS}


def get_preset(preset_id: str) -> ProviderPreset:
    try:
        return CATALOG[preset_id]
    except KeyError as exc:
        raise ValueError(f"未知模型厂商模板：{preset_id}") from exc


def catalog_view() -> list[dict]:
    return [preset.model_dump(mode="json", by_alias=True) for preset in _PRESETS]
