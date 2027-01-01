"""Live2D 角色清单与装扮列表类型。清单采用 camelCase，兼容已有 snake_case 字段。"""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, Field, field_validator, model_validator

from .events import ACTION_CHANNELS, SEMANTIC_ACTIONS

ResourceType = Literal["live2d"]
SkinSource = Literal["builtin", "user"]

# 皮肤 id：小写字母/数字开头，可含连字符，≤32 字符（目录名安全）。
SKIN_ID_PATTERN = r"^[a-z0-9][a-z0-9-]{0,31}$"

# 语义动作 id：snake_case，≤48 字符（与协议规范 §11 词表同命名规则）。
ACTION_ID_PATTERN = r"^[a-z][a-z0-9_]{0,47}$"

ActionKind = Literal["oneshot", "loop"]
InterruptPolicy = Literal["replace", "queue", "ignore"]


class SkinAction(BaseModel):
    """语义动作元数据，供 Agent 能力注入使用。"""

    id: str = Field(..., pattern=ACTION_ID_PATTERN)
    kind: ActionKind = "oneshot"
    channels: list[str] = Field(default_factory=list)
    priority: int = Field(default=50, ge=0, le=100)
    interrupt_policy: InterruptPolicy = Field("replace", alias="interruptPolicy")
    cooldown_ms: int = Field(default=0, ge=0, alias="cooldownMs")
    # 白名单铁律：模型（LLM）只能选择 agentSelectable=true 的动作（协议规范 §11）
    agent_selectable: bool = Field(default=False, alias="agentSelectable")
    # 降级链：指向同清单其他动作或语义词表（SEMANTIC_ACTIONS）内的内置安全动作
    fallback: str | None = Field(default=None, pattern=ACTION_ID_PATTERN)
    duration_ms: int | None = Field(default=None, ge=1, le=10_000, alias="durationMs")

    model_config = {"populate_by_name": True}

    @model_validator(mode="after")
    def _validate_bindings(self) -> SkinAction:
        unknown = [ch for ch in self.channels if ch not in ACTION_CHANNELS]
        if unknown:
            raise ValueError(
                f"动作 {self.id} 含未知通道：{', '.join(unknown)}（合法：{', '.join(ACTION_CHANNELS)}）"
            )
        return self


class SkinManifest(BaseModel):
    """skin.json 完整清单（v2，M-A 起 actions 为可选字段）。modelFile 必填性由运行时校验。"""

    id: str = Field(..., pattern=SKIN_ID_PATTERN)
    name: str
    version: str = "1.0.0"
    resource_type: ResourceType = Field(..., alias="resourceType")
    license: str = ""
    model_file: str = Field(..., alias="modelFile")
    actions: list[SkinAction] = Field(default_factory=list)
    credits: dict[str, str] = Field(default_factory=dict)

    model_config = {"populate_by_name": True}

    @field_validator("model_file")
    @classmethod
    def _validate_model_file(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("modelFile 不能为空")
        if cleaned.startswith("/") or "\\" in cleaned or (len(cleaned) >= 2 and cleaned[1] == ":"):
            raise ValueError(f"modelFile 必须为相对 POSIX 路径：{value}")
        parts = [p for p in cleaned.split("/") if p]
        if not parts or any(p in (".", "..") for p in parts):
            raise ValueError(f"modelFile 包含非法路径段：{value}")
        return cleaned

    @model_validator(mode="after")
    def _validate_actions(self) -> SkinManifest:
        """动作注册表交叉校验（422 可读文案由 ValueError 直接给出）。"""
        if not self.actions:
            return self
        ids = [action.id for action in self.actions]
        duplicates = sorted({aid for aid in ids if ids.count(aid) > 1})
        if duplicates:
            raise ValueError(f"动作 id 重复：{', '.join(duplicates)}")
        local_ids = set(ids)
        # fallback 引用必须可解析：同清单其他动作或语义词表内置安全动作
        for action in self.actions:
            # 全链路兑底约束：idle_neutral 是终点，不得再指向任何动作
            if action.id == "idle_neutral" and action.fallback is not None:
                raise ValueError("动作 idle_neutral 是全链路兑底终点，不得声明 fallback")
            if (
                action.fallback is not None
                and action.fallback not in local_ids
                and action.fallback not in SEMANTIC_ACTIONS
            ):
                raise ValueError(
                    f"动作 {action.id} 的 fallback 指向未定义动作：{action.fallback}"
                    "（须为同清单动作 id 或语义词表内动作）"
                )
        # fallback 链循环检测：仅沿本清单内引用下探，语义词表引用即终止
        for start in self.actions:
            seen: set[str] = set()
            current: str | None = start.id
            while current is not None and current in local_ids:
                if current in seen:
                    raise ValueError(f"动作 fallback 链循环：{' -> '.join([*seen, current])}")
                seen.add(current)
                current = next(a.fallback for a in self.actions if a.id == current)
        return self


class SkinSummary(SkinManifest):
    """GET /skins 列表条目：完整清单 + 来源 + 资源基址。

    前端使用 modelFile 与资源基址拼出模型 URL。
    """

    source: SkinSource
    resource_base_url: str = Field(alias="resourceBaseUrl")


def manifest_to_summary(
    manifest: SkinManifest, *, source: SkinSource, base_url: str
) -> SkinSummary:
    return SkinSummary(
        source=source,
        resourceBaseUrl=base_url,
        **manifest.model_dump(by_alias=True, exclude_none=True),
    )
