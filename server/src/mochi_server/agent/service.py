"""AgentService 策略接口 —— 认知核心的可插拔边界。

参照同类项目（Open-LLM-VTuber）的工厂模式：LLM/引擎可替换，
上层（RunManager、WebSocket 管线）只消费标准协议事件。
S2 接入 LangGraph 时只需新增实现，不改管线。
"""

from __future__ import annotations

from abc import ABC, abstractmethod
from collections.abc import AsyncIterator
from dataclasses import dataclass

from ..events import BodyStateSnapshot, CamelModel

# Agent yield 的中间事件：(事件类型, 负载模型)。
# run.started / run.finished 由 RunManager 包裹，Agent 不负责。
AgentEvent = tuple[str, CamelModel]


@dataclass(frozen=True)
class AgentContext:
    """单次对话回合的输入上下文。"""

    run_id: str
    session_id: str
    text: str
    #: 回合来源（M-D）：user = 用户输入；proactive = 主动发起（text 为触发
    #: 指令，不落盘为 user message，D4 记忆边界）
    source: str = "user"
    #: proactive 时关联的意图 id（run.started.intentId）
    intent_id: str | None = None
    #: 客户端实时具身状态快照（L3 双脑合一：当前活动、心情、精力、拒绝态与近期事件）
    body_state: BodyStateSnapshot | None = None


class AgentService(ABC):
    """认知核心抽象：输入回合上下文，流式产出协议中间事件。"""

    @abstractmethod
    def run(self, ctx: AgentContext) -> AsyncIterator[AgentEvent]:
        """流式 yield 中间事件。

        约定：
        - 只产出中间事件（state.change / thinking.* / text.* / tool.call.* / emotion）；
        - run.started / run.finished 由 RunManager 统一包裹；
        - 实现方无需处理取消：RunManager 通过 asyncio.Task.cancel() 中断。
        """

    async def post_run_events(self, ctx: AgentContext) -> list[AgentEvent]:
        """回合收口后的补发事件（2.5 情绪后置，ADR-0009）。

        RunManager 在 run.finished 之后、任务结束之前 await 本钩子并转发
        结果（带超时兑底）：晚到的情绪不阻塞回合收口，也不被丢弃。
        默认空；由真实 LLM Agent 实现。ctx 含本轮回复文本（见实现）。"""
        return []

    async def confirm(
        self,
        run_id: str,
        tool_call_id: str,
        decision: str,
        *,
        remember: bool = False,
    ) -> bool:
        """处理客户端发来的危险工具确认裁决（默认不支持，返回 False）。"""
        return False
