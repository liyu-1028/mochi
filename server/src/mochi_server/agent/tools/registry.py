"""工具注册表：声明轨（Agno Function）与执行轨（ToolRegistry.execute）双轨收口。

双轨原则：
- **声明轨**：``agno_tools(policy)`` 产出 Agno ``Function`` 列表（按 ``ToolPolicy`` 动态标记
  ``requires_confirmation``），向模型声明工具签名；
- **执行轨**：``execute(name, args)`` 是唯一执行入口——Pydantic 参数校验、异常收敛、
  日志均在此收口，不存在第二条执行路径。
"""

from __future__ import annotations

import inspect
import logging
import re
from collections import deque
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from enum import StrEnum
from typing import Any

from agno.tools.function import Function
from pydantic import BaseModel, ValidationError

from .policy import ToolPolicy

logger = logging.getLogger(__name__)

#: 模型侧工具标识符：小写开头，小写数字下划线，≤64
_NAME_PATTERN = re.compile(r"^[a-z][a-z0-9_]{0,63}$")
_DESCRIPTION_MAX = 1024


class DangerLevel(StrEnum):
    """危险分级：决定执行前是否需要用户确认。"""

    SAFE = "safe"  # 只读/无副作用
    DANGEROUS = "dangerous"  # 写删/外发/隐私读取，须确认


class ToolRegistryError(ValueError):
    """注册期校验失败（name 非法/重复、schema/executor 不合规等）。"""


@dataclass(frozen=True)
class ToolSpec:
    """单个工具的完整声明（内容不是协议，留在服务端域内）。"""

    name: str
    description: str  # 模型据此决策是否调用，须写清用途与边界
    args_schema: type[BaseModel]  # pydantic v2，JSON schema 之源
    executor: Callable[[dict[str, Any]], Awaitable[str]]  # 单参 dict，返回文本
    danger: DangerLevel = DangerLevel.SAFE


@dataclass(frozen=True)
class ToolExecution:
    """execute 的统一结果：成功输出或可读失败原因。"""

    ok: bool
    output: str
    error_code: str | None = None  # unknown_tool | invalid_args | execution_error


class ToolRegistry:
    """工具注册与执行收口。生命周期：sidecar 进程级实例。"""

    def __init__(self) -> None:
        self._specs: dict[str, ToolSpec] = {}

    # -- 注册 ----------------------------------------------------------------

    def register(self, spec: ToolSpec) -> None:
        """校验并注册；不合规抛 ToolRegistryError（启动期暴露配置错误）。"""
        if not _NAME_PATTERN.match(spec.name):
            raise ToolRegistryError(f"工具名 {spec.name!r} 不合规：需匹配 {_NAME_PATTERN.pattern}")
        if spec.name in self._specs:
            raise ToolRegistryError(f"工具名重复注册：{spec.name}")
        if not spec.description.strip() or len(spec.description) > _DESCRIPTION_MAX:
            raise ToolRegistryError(
                f"工具 {spec.name} 的 description 须非空且 ≤{_DESCRIPTION_MAX} 字"
            )
        if not (inspect.isclass(spec.args_schema) and issubclass(spec.args_schema, BaseModel)):
            raise ToolRegistryError(f"工具 {spec.name} 的 args_schema 须为 pydantic BaseModel 子类")
        try:
            spec.args_schema.model_json_schema()
        except Exception as exc:
            raise ToolRegistryError(
                f"工具 {spec.name} 的 args_schema 无法生成 JSON schema：{exc}"
            ) from exc
        if not isinstance(spec.danger, DangerLevel):
            raise ToolRegistryError(f"工具 {spec.name} 的 danger 须为 DangerLevel 枚举成员")
        if not inspect.iscoroutinefunction(spec.executor):
            raise ToolRegistryError(f"工具 {spec.name} 的 executor 须为 async 函数")
        self._specs[spec.name] = spec

    def get(self, name: str) -> ToolSpec | None:
        return self._specs.get(name)

    def list_specs(self) -> list[ToolSpec]:
        return list(self._specs.values())

    # -- 声明轨（Agno Function） --------------------------------------------

    def agno_tools(
        self,
        policy: ToolPolicy | None = None,
        *,
        result_sink: dict[str, deque[ToolExecution]] | None = None,
    ) -> list[Function]:
        """导出 Agno ``Function`` 列表，统一经 ``execute()`` 收口执行与参数校验。

        - ``requires_confirmation`` 结合 ``DangerLevel`` 与 ``ToolPolicy`` 白名单动态计算
          （``policy is None`` 时沿用原语义：不弹窗确认，直接执行）；
        - 传 ``result_sink``（按工具名分桶队列）时记录每次 ``ToolExecution``，
          便于上层精准区分 ``success`` / ``error``，且免疫批量调用中未知工具的错位。
        """
        functions: list[Function] = []
        for spec in self._specs.values():
            needs_confirm = (
                spec.danger == DangerLevel.DANGEROUS
                and policy is not None
                and not policy.is_allowed(spec.name)
            )
            functions.append(
                Function(
                    name=spec.name,
                    description=spec.description,
                    parameters=spec.args_schema.model_json_schema(),
                    entrypoint=self._declare_agno_entrypoint(spec.name, result_sink),
                    skip_entrypoint_processing=True,
                    requires_confirmation=needs_confirm,
                )
            )
        return functions

    def _declare_agno_entrypoint(
        self, name: str, result_sink: dict[str, deque[ToolExecution]] | None
    ) -> Callable[..., Awaitable[str]]:
        async def _run(**kwargs: Any) -> str:
            execution = await self.execute(name, kwargs)
            if result_sink is not None:
                result_sink.setdefault(name, deque()).append(execution)
            return execution.output

        return _run

    # -- 执行轨（唯一执行入口） ----------------------------------------------

    async def execute(self, name: str, args: dict[str, Any]) -> ToolExecution:
        """执行工具并收敛一切异常为 ToolExecution（不外抛）。"""
        spec = self._specs.get(name)
        if spec is None:
            return ToolExecution(ok=False, output=f"未知工具：{name}", error_code="unknown_tool")

        try:
            validated = spec.args_schema.model_validate(args)
        except ValidationError as exc:
            detail = "；".join(
                f"{'.'.join(str(loc) for loc in e['loc']) or '参数'}：{e['msg']}"
                for e in exc.errors()
            )
            return ToolExecution(
                ok=False, output=f"工具 {name} 参数不合法：{detail}", error_code="invalid_args"
            )
        except Exception as exc:
            return ToolExecution(
                ok=False, output=f"工具 {name} 参数不合法：{exc}", error_code="invalid_args"
            )

        try:
            output = await spec.executor(validated.model_dump())
        except Exception as exc:  # 执行器异常收敛：不中断回合，结果回灌模型自纠
            logger.exception("工具执行失败：%s", name)
            return ToolExecution(
                ok=False,
                output=f"工具 {name} 执行失败：{exc}",
                error_code="execution_error",
            )
        return ToolExecution(ok=True, output=output)
