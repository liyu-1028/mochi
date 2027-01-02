"""AgentFactory —— Agent 装配与默认模型热切换（ADR-0002 D4）。

职责：按 ``config.model.default_profile`` 解析当前 AgentService；
配置更新后无需重启即生效（版本号缓存失效）。

解析规则：
- ``trial`` → EchoAgentService（试用模式，功能清单 1.5）
- 其他 profile → ModelRuntime 解析连接、厂商目录与协议，再装配 AgnoAgentService
- default_profile 引用缺失 → 回退试用模式（可用性优先）
"""

from __future__ import annotations

import logging
from pathlib import Path

from ..agno_store import LazyAgnoDb
from ..config import (
    TRIAL_PROFILE_ID,
    AppConfig,
    ModelProfileConfig,
    ResolvedModelTarget,
    save_config,
)
from ..events import SEMANTIC_ACTIONS
from ..memory import AgnoMemoryService
from ..model_runtime import ModelRuntime
from ..motion.library import MotionLibrary
from ..persona import build_system_prompt
from ..secrets import KeyStore
from ..skin.registry import SkinRegistry
from ..skin_manifest import SkinAction, SkinManifest
from ..store import SessionStore
from .agno_agent import AgnoAgentService
from .echo_agent import EchoAgentService
from .errors import AgentError
from .service import AgentService
from .tools import ToolPolicy, ToolRegistry, register_builtin_tools

logger = logging.getLogger(__name__)


class AgentFactory:
    """每个 sidecar 进程一个实例；配置变更经 update_config 注入。"""

    def __init__(
        self,
        config: AppConfig,
        key_store: KeyStore | None = None,
        store: SessionStore | None = None,
        *,
        agno_db: LazyAgnoDb | None = None,
        memory_service: AgnoMemoryService | None = None,
        config_path: Path | None = None,
        skin_registry: SkinRegistry | None = None,
        motion_library: MotionLibrary | None = None,
    ) -> None:
        self._config = config
        self._key_store = key_store or KeyStore()
        self._model_runtime = ModelRuntime(config, self._key_store)
        self._store = store  # 会话持久化；None 时 Agent 保持单轮行为
        self._agno_db = agno_db
        self._memory: AgnoMemoryService | None = (
            memory_service
            if memory_service is not None
            else (
                AgnoMemoryService(agno_db, auto_extract=config.memory.auto_extract)
                if agno_db is not None
                else None
            )
        )
        # 工具注册表：进程级共享，挂内置工具
        self._tools = ToolRegistry()
        register_builtin_tools(self._tools)
        # 白名单持久化目标：None → 仅内存态（测试注入路径）
        self._config_path = config_path
        # 皮肤注册表（G2）：提示词能力注入的清单来源；None → 静态全词表（零回归）
        self._skin_registry = skin_registry
        self._motion_library = motion_library
        # registry 级单例：load 闭包读 self._config，配置热切换后自动读到新值
        self._tool_policy = ToolPolicy(
            load=lambda: list(self._config.tools.allowed),
            save=self._persist_tool_whitelist,
        )
        self._version = 0  # 配置版本号：update_config 递增，驱动缓存失效
        self._agent_cache: tuple[int, str, AgentService] | None = None
        self._trial = EchoAgentService(store=store)

    # -- 配置 ----------------------------------------------------------------

    @property
    def config(self) -> AppConfig:
        return self._config

    @property
    def key_store(self) -> KeyStore:
        return self._key_store

    @property
    def tool_registry(self) -> ToolRegistry:
        """进程级共享工具注册表（任务 9 内置技能包 / API 路由挂载点）。"""
        return self._tools

    @property
    def tool_policy(self) -> ToolPolicy:
        """危险工具白名单（6.5「总是允许」；管理面板/任务 9 API 挂载点）。"""
        return self._tool_policy

    def _persist_tool_whitelist(self, names: list[str]) -> None:
        """「总是允许」白名单落盘（沿 config_routes._apply 惯例：深拷贝内存配置 → 落盘 → 热更新）。

        无 config_path（测试注入路径）时仅更新内存配置，热生效不落盘。
        """
        if self._config_path is None:
            self._config.tools.allowed = list(names)
            return
        config = self._config.model_copy(deep=True)
        config.tools.allowed = list(names)
        save_config(self._config_path, config)
        self.update_config(config)  # 热生效（含 agent 缓存失效）

    def update_config(self, config: AppConfig) -> None:
        """整包替换配置并使适配器缓存失效（下一回合即用新配置）。"""
        self._config = config
        self._model_runtime.update_config(config)
        if isinstance(self._memory, AgnoMemoryService):
            self._memory.set_auto_extract(config.memory.auto_extract)
        self._version += 1
        self._agent_cache = None

    # -- 解析 ----------------------------------------------------------------

    def current_agent(self) -> AgentService:
        """解析当前回合使用的 AgentService；可能抛 AgentError（由 RunManager 捕获）。"""
        profile_id = self._config.model.default_profile
        if profile_id == TRIAL_PROFILE_ID:
            return self._trial

        cfg = self._config.model.profiles.get(profile_id)
        if cfg is None:
            logger.warning("default_profile=%s 未定义，回退试用模式", profile_id)
            return self._trial

        cache = self._agent_cache
        if cache is not None and cache[0] == self._version and cache[1] == profile_id:
            return cache[2]

        try:
            agent = self._build_agent(profile_id, cfg)
        except ValueError as exc:
            from ..events import ErrorCode, ErrorPayload
            from .errors import AgentError

            raise AgentError(
                ErrorPayload(
                    code=ErrorCode.MODEL_UNAVAILABLE,
                    message=str(exc),
                    retryable=False,
                    hint="请在设置中检查模型连接的厂商、协议与端点配置是否完整",
                )
            ) from exc
        self._agent_cache = (self._version, profile_id, agent)
        return agent

    def _performance_skin(self) -> SkinManifest | None:
        if self._skin_registry is None:
            return None
        skin = self._skin_registry.get(self._config.character.active_skin)
        if skin is None:
            skin = self._skin_registry.get("mochi-live2d-hiyori")
        if skin is None:
            return None
        entries = self._motion_library.list_all(skin.id) if self._motion_library is not None else []
        actions = [
            SkinAction(
                id=entry.id,
                kind=entry.kind,
                channels=["body"],
                priority=entry.priority,
                cooldownMs=entry.cooldown_ms,
                agentSelectable=entry.agent_selectable,
            )
            for entry in entries
            if entry.id in SEMANTIC_ACTIONS
        ]
        return skin.model_copy(update={"actions": actions})

    def _build_agent(self, profile_id: str, cfg: ModelProfileConfig) -> AgentService:
        # 缺 Key 等构造期问题在工厂内抛 AgentError，由 RunManager 转为 run.error
        model, target = self._model_runtime.model_for(profile_id)
        # 人格注入（6.13）：system prompt 由 [character.persona] 拼装。
        # 全空回退 DEFAULT_SYSTEM_PROMPT；配置更新经 update_config 缓存失效后重建生效。
        system_prompt = build_system_prompt(self._config.character.persona)
        # 皮肤能力提供者（G2）：闭包读活动配置 + 注册表，换肤即时生效（无需重建 agent）
        skin_provider = self._performance_skin if self._skin_registry is not None else None
        return AgnoAgentService(
            model,
            model_name=target.model,
            preset_id=target.preset_id,
            protocol=target.protocol,
            system_prompt=system_prompt,
            store=self._store,
            agno_db=self._agno_db,
            memory_service=self._memory,
            tool_registry=self._tools,
            tool_policy=self._tool_policy,
            context_window=cfg.context_window,
            emotion_enabled=self._config.agent.emotion == "auto",
            cue_enabled=self._config.agent.cues == "auto",
            max_reply_chars=self._config.agent.max_reply_chars,
            skin_provider=skin_provider,
        )

    # -- 连通性测试（功能清单 7.2） ------------------------------------------

    async def test_profile(self, profile_id: str) -> tuple[bool, str]:
        if profile_id == TRIAL_PROFILE_ID:
            return True, "试用模式始终可用"
        if profile_id not in self._config.model.profiles:
            return False, f"模型配置 {profile_id} 不存在"
        try:
            model, target = self._model_runtime.model_for(profile_id)
        except (AgentError, ValueError) as exc:
            if isinstance(exc, ValueError):
                return False, str(exc)
            return False, exc.payload.hint or exc.payload.message
        from .model_factory import ping_model

        return await ping_model(model, model_name=target.model, preset_id=target.preset_id)

    async def test_draft(
        self, target: ResolvedModelTarget, *, api_key: str | None = None
    ) -> tuple[bool, str]:
        return await self._model_runtime.probe(target, api_key=api_key)


# 兼容内部旧导入；新代码应使用 AgentFactory，避免把厂商目录与 Agent 装配混为一层。
ProviderRegistry = AgentFactory
