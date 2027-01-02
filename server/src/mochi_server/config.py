"""用户配置 schema 与读写（规范：docs/specs/config-format.md）。

原则：
- sidecar 是配置的唯一事实源，前端经 RPC 读写，不直接碰文件；
- TOML 存储、pydantic 校验、原子写入（tmp + os.replace）；
- 敏感信息（API Key）只存 key_ref（系统钥匙串条目名），永不落明文。
"""

from __future__ import annotations

import logging
import os
import threading
import time
import tomllib
from collections.abc import Callable
from copy import deepcopy
from pathlib import Path
from typing import Any, Literal

import tomli_w
from pydantic import BaseModel, ConfigDict, Field, ValidationError, model_validator

logger = logging.getLogger(__name__)

CONFIG_VERSION = 3

# 厂商和通信协议是两个独立概念：同一厂商可同时提供 Chat Completions 与
# Responses；一个连接（账号/Key）可挂多个模型配置。
WireProtocol = Literal["openai_chat", "openai_responses", "anthropic_messages"]

# 界面语言（功能清单 7.8 的 M1 前置：设置项先行，文案双语化在桌面端）。
Language = Literal["zh-CN", "en"]

# 试用模式：内置 echo 桩（功能清单 1.5），不在 profiles 表中持久化。
TRIAL_PROFILE_ID = "trial"

# 损坏配置备份保留份数（§4.4）。
_MAX_BACKUPS = 3

_WRITE_LOCK = threading.Lock()


class ConfigError(ValueError):
    """配置读取/校验/迁移失败。"""


class AutonomyConfig(BaseModel):
    model_config = ConfigDict(strict=True, extra="forbid")

    enabled: bool = True
    roam: bool = False
    idle: bool = False
    fullscreen: bool = False
    typing: bool = False
    meeting: bool = False
    geometry: bool = False
    left: int = Field(default=0, ge=0, le=100)
    top: int = Field(default=0, ge=0, le=100)
    right: int = Field(default=100, ge=0, le=100)
    bottom: int = Field(default=100, ge=0, le=100)

    @model_validator(mode="after")
    def validate_area(self) -> AutonomyConfig:
        if self.right <= self.left or self.bottom <= self.top:
            raise ValueError("活动范围必须具有正宽度和高度")
        return self


class GeneralConfig(BaseModel):
    language: Language = "zh-CN"
    launch_at_startup: bool = False
    telemetry: bool = False
    # 省电模式（2.6 性能护栏）：true → 角色渲染钉 15fps + 暂停装饰动画
    power_save: bool = False
    natural_idle: bool = True
    autonomy: AutonomyConfig = Field(default_factory=AutonomyConfig)


class PersonaConfig(BaseModel):
    """人格设定（功能清单 6.13，ADR-0005）：三维度各一对字段。

    `{soul,personality,style}_preset` 引用内置预设 id（空串 = 未选择），
    `_custom` 为用户自定义文本（非空时覆盖 preset）。全空 = 默认人设。
    """

    soul_preset: str = ""
    soul_custom: str = Field(default="", max_length=500)
    personality_preset: str = ""
    personality_custom: str = Field(default="", max_length=500)
    style_preset: str = ""
    style_custom: str = Field(default="", max_length=500)


class CharacterConfig(BaseModel):
    # 默认使用内置长发女性 VRM；空串仍表示清空选择，由前端回落内置角色。
    active_skin: str = "mochi-live2d-hiyori"
    persona: PersonaConfig = Field(default_factory=PersonaConfig)


class ModelConnectionConfig(BaseModel):
    """一个厂商账号或本地实例；Key 与端点在多个模型间共享。"""

    preset_id: str
    display_name: str
    endpoints: dict[WireProtocol, str] = Field(default_factory=dict)
    key_ref: str | None = None


class ModelProfileConfig(BaseModel):
    """一个可被设为默认项的具体模型。"""

    connection_id: str
    display_name: str
    protocol: WireProtocol
    model: str
    context_window: int | None = None  # token 窗口（4.4 预算裁剪）；None → 缺省 8192


class ResolvedModelTarget(BaseModel):
    """运行时已解析的模型目标；调用方无需再理解目录默认值。"""

    connection_id: str
    preset_id: str
    display_name: str
    protocol: WireProtocol
    base_url: str | None = None
    model: str
    context_window: int | None = None


class ModelConfig(BaseModel):
    default_profile: str = TRIAL_PROFILE_ID
    connections: dict[str, ModelConnectionConfig] = Field(default_factory=dict)
    profiles: dict[str, ModelProfileConfig] = Field(default_factory=dict)


class VoiceConfig(BaseModel):
    """语音（ADR-0007 修订：云端唯一引擎）。连接引用 model.connections——
    Key 事实源唯一（KeyStore），voice 段永不落凭证。"""

    tts_enabled: bool = False  # 计费安全：默认关，配好连接后手动开
    connection_id: str | None = None  # 云语音连接；None = 未配置
    voice_id: str = "longxing_v3"  # CosyVoice v3 默认音色（温婉邻家女）
    volume: float = Field(default=1.0, ge=0.0, le=1.0)  # 前端播放增益（不传云端）
    rate: float = Field(default=1.0, ge=0.5, le=2.0)  # 直接映射 DashScope speed
    muted: bool = False


class PrivacyConfig(BaseModel):
    local_only: bool = False


class SkillsConfig(BaseModel):
    enabled: list[str] = Field(default_factory=list)


class MemoryConfig(BaseModel):
    """记忆行为开关（6.4：自动沉淀 v0.8.1 重开，带质量闸门）。"""

    auto_extract: bool = True  # 对话后自动提取记忆；False → 仅手动


class AgentConfig(BaseModel):
    """认知行为开关（2.5 情绪推断，ADR-0009；M-C 表演节拍；M-D 注意力引擎）。"""

    emotion: Literal["auto", "off"] = "auto"  # 回复后置情绪分类；off → 恒 neutral
    # 表演节拍 cue（M-C）：auto → 回复流解析 [[cue:id]] 标记并发 character.cue；
    # off → 标记解析完全旁路（标记原样进文本），行为与 M-B 结束点一致
    cues: Literal["auto", "off"] = "auto"
    # 注意力引擎（M-D）：auto → 接收 companion.signal 并按门控主动开口；
    # off（默认）→ 信号直接忽略，行为与 M-C 结束点一致（主动陪伴 opt-in，克制默认）
    attention: Literal["auto", "off"] = "off"
    # 单回合回复文本上限（字符数，2026-09-28 用户可配）：桌宠气泡/TTS 的阅读
    # 尺度决定长回复没有价值；超限截断 + system prompt 同步告知模型。
    # 下限 50 防误填过小（回不出完整句子），上限 4000 防失控长回复
    max_reply_chars: int = Field(default=200, ge=50, le=4000)


class AttentionConfig(BaseModel):
    """注意力引擎门控参数（M-D，调研报告 §8.6）。持久化在 config.toml ——
    勿扰时段等设置重启后仍生效（验收项）；预算/冷却进程内记账、重启重置。"""

    # 勿扰/安静时段（本地时区，支持跨午夜如 22:00–08:00）；None = 不启用
    quiet_hours: tuple[str, str] | None = None

    @model_validator(mode="after")
    def _validate_quiet_hours(self) -> AttentionConfig:
        if self.quiet_hours is not None:
            for item in self.quiet_hours:
                hh, sep, mm = item.partition(":")
                if (
                    sep != ":"
                    or len(hh) not in (1, 2)
                    or len(mm) != 2
                    or not hh.isdigit()
                    or not mm.isdigit()
                    or not (0 <= int(hh) <= 23)
                    or not (0 <= int(mm) <= 59)
                ):
                    raise ValueError(f"quiet_hours 时间格式必须是 HH:MM：{item!r}")
        return self

    silence_window_ms: int = 5 * 60 * 1000  # 用户刚发消息后的静默窗
    topic_cooldown_ms: int = 30 * 60 * 1000  # 同主题冷却
    snooze_ms: int = 10 * 60 * 1000  # 「稍后」
    hourly_budget: int = 2
    daily_budget: int = 6
    ask_expires_ms: int = 10 * 60 * 1000  # ask_intent 无声过期
    long_tool_ms: int = 30_000  # 工具完成超过该时长才值得庆祝
    focus_active_ms: int = 50 * 60 * 1000  # 连续活跃超过该时长才建议休息


class ToolsConfig(BaseModel):
    """工具授权（M1-S4，功能清单 6.5）：dangerous 工具的「总是允许」白名单。"""

    allowed: list[str] = Field(default_factory=list)


class AppConfig(BaseModel):
    config_version: int = CONFIG_VERSION
    general: GeneralConfig = Field(default_factory=GeneralConfig)
    character: CharacterConfig = Field(default_factory=CharacterConfig)
    model: ModelConfig = Field(default_factory=ModelConfig)
    voice: VoiceConfig = Field(default_factory=VoiceConfig)
    privacy: PrivacyConfig = Field(default_factory=PrivacyConfig)
    skills: SkillsConfig = Field(default_factory=SkillsConfig)
    tools: ToolsConfig = Field(default_factory=ToolsConfig)
    agent: AgentConfig = Field(default_factory=AgentConfig)
    attention: AttentionConfig = Field(default_factory=AttentionConfig)
    memory: MemoryConfig = Field(default_factory=MemoryConfig)


# ---------------------------------------------------------------------------
# 默认配置（Zero Config 关键路径，规范 §6）
# ---------------------------------------------------------------------------


def default_config() -> AppConfig:
    """首次启动的默认配置：空模型列表，默认走试用模式（echo 桩），待用户配置云端模型。"""
    return AppConfig()


# ---------------------------------------------------------------------------
# 版本迁移（规范 §4）
# ---------------------------------------------------------------------------


def _infer_preset_id(kind: str, base_url: str | None) -> str:
    if kind == "anthropic":
        return "anthropic"
    url = (base_url or "").lower()
    if "deepseek.com" in url:
        return "deepseek"
    if "minimaxi.com" in url:
        return "minimax_cn"
    if "minimax.io" in url:
        return "minimax"
    if "dashscope" in url or "maas.aliyuncs.com" in url:
        return "dashscope"
    if "bigmodel.cn" in url:
        return "zhipu"
    if not url or "api.openai.com" in url:
        return "openai"
    return "custom"


def _migrate_1_to_2(raw: dict[str, Any]) -> dict[str, Any]:
    """旧 provider（一项混合账号/协议/模型）拆为 connection + profile。"""
    migrated = deepcopy(raw)
    old_model = migrated.get("model", {})
    if not isinstance(old_model, dict):
        raise ConfigError(f"v1 配置 model 字段格式损坏：{type(old_model).__name__}")
    old_providers = old_model.get("providers", {})
    if not isinstance(old_providers, dict):
        raise ConfigError(f"v1 配置 model.providers 字段格式损坏：{type(old_providers).__name__}")
    connections: dict[str, Any] = {}
    profiles: dict[str, Any] = {}
    protocol_by_kind: dict[str, WireProtocol] = {
        "ollama": "openai_chat",
        "openai_compatible": "openai_chat",
        "openai_responses": "openai_responses",
        "anthropic": "anthropic_messages",
    }
    for provider_id, provider in old_providers.items():
        if not isinstance(provider, dict):
            raise ConfigError(f"v1 配置 provider={provider_id!r} 格式损坏")
        kind = provider.get("kind", "openai_compatible")
        protocol = protocol_by_kind.get(kind, "openai_chat")
        base_url = provider.get("base_url")
        endpoints: dict[str, str] = {}
        if base_url:
            endpoints[protocol] = base_url
        connection: dict[str, Any] = {
            "preset_id": "ollama" if kind == "ollama" else _infer_preset_id(kind, base_url),
            "display_name": provider.get("display_name", provider_id),
            "endpoints": endpoints,
        }
        if provider.get("key_ref"):
            connection["key_ref"] = provider["key_ref"]
        profile: dict[str, Any] = {
            "connection_id": provider_id,
            "display_name": provider.get("display_name", provider_id),
            "protocol": protocol,
            "model": provider.get("model", ""),
        }
        if provider.get("context_window") is not None:
            profile["context_window"] = provider["context_window"]
        connections[provider_id] = connection
        profiles[provider_id] = profile
    migrated["model"] = {
        "default_profile": old_model.get("default_provider", TRIAL_PROFILE_ID),
        "connections": connections,
        "profiles": profiles,
    }
    return migrated


def _migrate_2_to_3(raw: dict[str, Any]) -> dict[str, Any]:
    """语音接云端（ADR-0007 修订）：engine 字段作废、音色映射、默认关。

    存量文件显式写着 engine="edge"——schema 已删该 Literal，无迁移会在
    校验时 ConfigError 误走「损坏配置备份」路径。计费安全红线：从免费
    edge 升级到付费云引擎，不替用户默认打开。
    """
    # 延迟导入：voices 零依赖，但 import 子模块会执行 tts/__init__
    from .tts.voices import _LEGACY_VOICE_MAP, DEFAULT_VOICE_ID, VOICES

    migrated = deepcopy(raw)
    raw_voice = migrated.get("voice")
    if raw_voice is not None and not isinstance(raw_voice, dict):
        raise ConfigError(f"v2 配置 voice 字段格式损坏：{type(raw_voice).__name__}")
    voice = dict(raw_voice or {})
    if voice:
        voice["tts_enabled"] = False
        # 旧 edge id 走映射；已是 CosyVoice 目录内 id 原样；其余未知值回默认
        # （迁移语境比 PUT 保守：旧文件的 voice_id 只可能来自旧目录）
        current = str(voice.get("voice_id") or "")
        known = {v.id for v in VOICES}
        voice["voice_id"] = _LEGACY_VOICE_MAP.get(
            current, current if current in known else DEFAULT_VOICE_ID
        )
        voice.pop("engine", None)  # pydantic 忽略多余键，残留无害；顺手清掉
        # 悬空绑定静默清掉（引用可重建），避免整份配置被误判损坏重置为默认
        bound = voice.get("connection_id")
        model_sec = migrated.get("model")
        conns = model_sec.get("connections") if isinstance(model_sec, dict) else None
        if bound and (not isinstance(conns, dict) or bound not in conns):
            voice.pop("connection_id", None)
        migrated["voice"] = voice
    return migrated


# config_version N → N+1 的迁移函数注册表；迁移必须幂等且只增不删。
_MIGRATIONS: dict[int, Callable[[dict[str, Any]], dict[str, Any]]] = {
    1: _migrate_1_to_2,
    2: _migrate_2_to_3,
}


def migrate(raw: dict[str, Any]) -> dict[str, Any]:
    """按迁移链把 raw 升级到当前 CONFIG_VERSION。"""
    version = raw.get("config_version", 1)
    if isinstance(version, bool) or not isinstance(version, int):
        raise ConfigError(f"config_version 非法：{version!r}")
    if version > CONFIG_VERSION:
        raise ConfigError(f"配置来自更高版本（{version} > {CONFIG_VERSION}），拒绝降级读取")
    while version < CONFIG_VERSION:
        step = _MIGRATIONS.get(version)
        if step is None:
            raise ConfigError(f"缺少迁移函数：v{version} → v{version + 1}")
        raw = step(raw)
        version += 1
        raw["config_version"] = version
    return raw


def _validate_model_references(config: AppConfig) -> None:
    """默认模型、profile 与语音绑定 → connection 引用必须完整。"""
    default = config.model.default_profile
    if default != TRIAL_PROFILE_ID and default not in config.model.profiles:
        raise ConfigError(f"default_profile={default!r} 未在 profiles 中定义")
    for profile_id, profile in config.model.profiles.items():
        if profile.connection_id not in config.model.connections:
            raise ConfigError(
                f"profile={profile_id!r} 引用了不存在的 connection={profile.connection_id!r}"
            )
    if config.voice.connection_id is not None and (
        config.voice.connection_id not in config.model.connections
    ):
        raise ConfigError(
            f"voice.connection_id={config.voice.connection_id!r} 未在 connections 中定义"
        )


# ---------------------------------------------------------------------------
# 读写（规范 §4/§5）
# ---------------------------------------------------------------------------


def _prune_retired_ollama(config: AppConfig) -> bool:
    """平滑清理旧配置中已下线的 ollama 预设条目，避免触发损坏配置回退。"""
    retired_conns = {
        cid for cid, conn in config.model.connections.items() if conn.preset_id == "ollama"
    }
    if not retired_conns:
        return False
    removed_profiles = [
        pid
        for pid, profile in config.model.profiles.items()
        if profile.connection_id in retired_conns
    ]
    for pid in removed_profiles:
        del config.model.profiles[pid]
    for cid in retired_conns:
        del config.model.connections[cid]
    if config.model.default_profile in removed_profiles:
        config.model.default_profile = TRIAL_PROFILE_ID
    if config.voice.connection_id in retired_conns:
        config.voice.connection_id = None
    logger.info("已自动清理已下线的旧 ollama 模型配置：%s", sorted(retired_conns))
    return True


def load_config(path: Path) -> AppConfig:
    """读取并校验配置；文件不存在时生成默认配置并落盘。

    损坏/校验失败：备份为 ``config.toml.bak-<ts>``（保留最近 _MAX_BACKUPS 份），
    以默认配置重启（规范 §4.4；UI 提示由调用方负责）。
    """
    if not path.exists():
        config = default_config()
        try:
            save_config(path, config)
        except OSError as exc:
            logger.warning("默认配置落盘失败（%s），本次仅内存生效：%s", exc, path)
        return config

    try:
        with path.open("rb") as f:
            raw = tomllib.load(f)
        source_version = raw.get("config_version", 1)
        raw = migrate(raw)
        config = AppConfig.model_validate(raw)
        pruned = _prune_retired_ollama(config)
        _validate_model_references(config)
        if (isinstance(source_version, int) and source_version < CONFIG_VERSION) or pruned:
            try:
                save_config(path, config)
            except OSError as exc:
                # 内存中的已迁移配置仍可正常运行；避免仅因升级落盘失败就把原文件
                # 当作损坏配置备份并覆盖为默认值。
                logger.warning("配置已更新但暂时无法落盘，将在下次启动重试：%s", exc)
        return config
    except (OSError, tomllib.TOMLDecodeError, ValidationError, ConfigError) as exc:
        logger.warning("配置加载失败（%s），备份后使用默认配置：%s", exc, path)
        backed_up = _backup_corrupt(path)
        config = default_config()
        if backed_up:
            try:
                save_config(path, config)
            except OSError as write_exc:
                logger.warning("默认配置写回失败（%s），本次仅内存生效：%s", write_exc, path)
        return config


def save_config(path: Path, config: AppConfig) -> None:
    """原子写入：tomli_w 序列化 → 同目录 tmp 文件 → os.replace。

    None 字段（如未设置的 base_url）序列化时省略，读回时由 pydantic 默认值补齐。
    """
    payload = tomli_w.dumps(config.model_dump(mode="json", exclude_none=True))
    with _WRITE_LOCK:
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = path.with_name(f"{path.name}.tmp")
        tmp.write_text(payload, encoding="utf-8")
        os.replace(tmp, path)


def _backup_corrupt(path: Path) -> bool:
    base_ts = time.time_ns() // 1_000_000
    backup = path.with_name(f"{path.name}.bak-{base_ts}")
    suffix = 1
    while backup.exists():
        backup = path.with_name(f"{path.name}.bak-{base_ts}-{suffix}")
        suffix += 1
    try:
        path.rename(backup)
    except OSError as exc:
        logger.warning("损坏配置备份失败（保留原文件不覆盖）：%s", exc)
        return False
    _prune_backups(path)
    return True


def _prune_backups(path: Path) -> None:
    backups = sorted(path.parent.glob(f"{path.name}.bak-*"))
    for stale in backups[:-_MAX_BACKUPS]:
        stale.unlink(missing_ok=True)
