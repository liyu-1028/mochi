"""EchoAgentService —— M0-S1 桩模型。

不调用任何真实 LLM，按协议时序回显用户输入，用于：
- 验证端到端事件管线（握手 → 流式 → 取消）
- 前端开发不依赖模型 Key / 本地 Ollama
事件序列严格遵循协议文档 §8.1 的普通回合时序。
"""

from __future__ import annotations

import asyncio
import logging
import uuid
from collections.abc import AsyncIterator

from ..events import (
    Emotion,
    EmotionData,
    StateChangeData,
    TextDeltaData,
    TextEndData,
    TextStartData,
    ThinkingDeltaData,
    ThinkingEndData,
    ThinkingStartData,
)
from ..store import SessionStore
from .service import AgentContext, AgentEvent, AgentService

logger = logging.getLogger(__name__)

_CHUNK_SIZE = 4  # 每个 text.delta 的字符数


class EchoAgentService(AgentService):
    """回显桩：模拟 思考 → 说话 的完整事件序列。"""

    def __init__(
        self,
        chunk_delay: float = 0.03,
        thinking_delay: float = 0.15,
        store: SessionStore | None = None,
    ) -> None:
        # 延迟可在测试中置 0 加速；store 注入后与真实 Agent 同构落盘（M1-S1）
        self._chunk_delay = chunk_delay
        self._thinking_delay = thinking_delay
        self._store = store

    async def run(self, ctx: AgentContext) -> AsyncIterator[AgentEvent]:
        message_id = f"m-{uuid.uuid4().hex[:12]}"
        # proactive 回合（M-D）：ctx.text 是引擎触发指令，不是用户发言——
        # 不引用、不落盘 user message（D4 记忆边界，与 AgnoAgentService 同构）
        proactive = ctx.source == "proactive"

        # --- 思考阶段（驱动角色 thinking 动画）---
        yield "state.change", StateChangeData(state="thinking")
        yield "thinking.start", ThinkingStartData(run_id=ctx.run_id, message_id=message_id)
        thought = f"用户说：「{ctx.text}」，我来原样回应……"
        for i in range(0, len(thought), _CHUNK_SIZE * 2):
            if self._thinking_delay:
                await asyncio.sleep(self._thinking_delay)
            yield (
                "thinking.delta",
                ThinkingDeltaData(
                    run_id=ctx.run_id, message_id=message_id, delta=thought[i : i + _CHUNK_SIZE * 2]
                ),
            )
        yield "thinking.end", ThinkingEndData(run_id=ctx.run_id, message_id=message_id)

        # --- 说话阶段 ---
        yield "state.change", StateChangeData(state="talking")
        yield "emotion", EmotionData(run_id=ctx.run_id, emotion=Emotion.HAPPY, intensity=0.6)

        if proactive:
            reply = "我是 Mochi 的 echo 桩（主动模式）：链路已打通，稍后由真实模型来关心你。"
        else:
            # 引用的用户输入截断（60 字）：回显超长输入同样会撑破气泡（2026-09-28）
            quoted = ctx.text if len(ctx.text) <= 60 else ctx.text[:60] + "…"
            reply = (
                f"收到你的消息：「{quoted}」。"
                "我是 Mochi 的 echo 桩模型，端到端链路已打通，真实模型将在 S2 接入。"
            )
        yield "text.start", TextStartData(run_id=ctx.run_id, message_id=message_id)
        for i in range(0, len(reply), _CHUNK_SIZE):
            if self._chunk_delay:
                await asyncio.sleep(self._chunk_delay)
            yield (
                "text.delta",
                TextDeltaData(
                    run_id=ctx.run_id, message_id=message_id, delta=reply[i : i + _CHUNK_SIZE]
                ),
            )

        # 落盘本轮（4.3，与 AgnoAgentService 同构；存储故障不阻断回显）；
        # proactive 只落 assistant（D4：不伪造 user message）
        if self._store is not None:
            try:
                if not proactive:
                    await self._store.append_message(ctx.session_id, "user", ctx.text)
                await self._store.append_message(ctx.session_id, "assistant", reply)
            except Exception:
                logger.exception("会话落盘失败（不影响本回合回复）：session_id=%s", ctx.session_id)

        yield "text.end", TextEndData(run_id=ctx.run_id, message_id=message_id, full_text=reply)

        # --- 回到待机 ---
        yield "state.change", StateChangeData(state="idle")
