"""AgnoAgentService —— 基于开源 Agno 引擎的 AgentService 实现（阶段 A3）。

职责：
- 接管多模型流式对话、thinking 分拣、工具调用循环与 HITL 危险工具暂停/续跑；
- 100% 保持既有 WebSocket 协议事件序列（黄金样例 ``turn-with-tool-call.jsonl`` /
  ``turn-with-tool-confirm.jsonl``）：
    state.change(thinking) → thinking.start → [thinking.delta...] → thinking.end
    （若有工具）state.change(working) → tool.call.start → [tool.confirm] → tool.call.end
    state.change(talking) → emotion(neutral) → text.start → [text.delta...] → text.end
    → state.change(idle)
- 保留 Mochi 独有的具身外框：
  - 双脑实时身心状态注入（``format_body_state_prompt``）；
  - 表演节拍与舞台指示扫描（``CueStreamParser`` + ``StageDirectionScanner``）；
  - 完整句子边界长度收口（``_SentenceReplyCapper``）；
  - 主动开口不污染用户历史（``_persist_assistant_only`` + ``_trim_proactive_history``）；
  - 回合后置情绪补发（``post_run_events``，与 ``character.cue`` 互斥）；
  - 后台异步记忆沉淀与冲突覆盖更新（``AgnoMemoryService``）；
  - 预留 ``extra_tools``（Agno ``MCPTools``）挂载扩展位。
"""

from __future__ import annotations

import asyncio
import contextlib
import logging
import uuid
from collections import deque
from collections.abc import AsyncIterator, Callable, Sequence
from dataclasses import dataclass
from typing import Any

from agno.agent import Agent
from agno.db.base import BaseDb
from agno.db.in_memory import InMemoryDb
from agno.db.sqlite import SqliteDb
from agno.models.base import Model
from agno.run.agent import RunEvent

from ..agno_store import LazyAgnoDb
from ..events import (
    Emotion,
    EmotionData,
    ErrorCode,
    ErrorPayload,
    StateChangeData,
    TextDeltaData,
    TextEndData,
    TextStartData,
    ThinkingDeltaData,
    ThinkingEndData,
    ThinkingStartData,
    ToolCallEndData,
    ToolCallStartData,
)
from ..memory.agno_memory import AgnoMemoryService
from ..persona import DEFAULT_SYSTEM_PROMPT
from ..skin_manifest import SkinManifest
from ..store import HISTORY_LIMIT, SessionStore
from .cue_extractor import POSE_PROMPT, CueStreamParser, _performable_actions, cue_prompt_section
from .emotion import classify_reply_emotion
from .errors import AgentError
from .model_factory import translate_model_error, translate_run_error_event
from .prompt_builder import (
    _TOOL_NUDGE,
    PROACTIVE_SYSTEM_HINT,
    _trim_proactive_history,
    build_agno_messages,
    compute_memory_budget,
    format_body_state_prompt,
    trim_history_to_window,
)
from .reply_capper import (
    _PROACTIVE_PROMPT_MAX_CHARS,
    _TRUNCATE_DRAIN_GRACE_CHARS,
    DEFAULT_MAX_REPLY_CHARS,
    _SentenceReplyCapper,
    reply_length_requirement,
)
from .service import AgentContext, AgentEvent, AgentService
from .stage_directions import StageDirectionScanner
from .tools import ToolExecution, ToolPolicy, ToolRegistry

logger = logging.getLogger(__name__)

_EMOTION_INTENSITY = 0.75
_DENIED_TOOL_MESSAGE = "用户拒绝了本次操作"
_MAX_PAUSE_ROUNDS = 16
# 新会话且长期记忆为空时的显式边界提示，防止小模型把“Mochi”误当成用户的名字
_EMPTY_MEMORY_NOTE = (
    "\n\n[关于用户的记忆] 目前为空（你自己是 Mochi；你目前还不知道用户的名字或任何个人信息）。"
)


@dataclass
class _PendingConfirm:
    """挂起等待用户裁决的危险工具调用（run_id → 本表）。"""

    tool_call_id: str
    name: str
    future: asyncio.Future[tuple[str, bool]]  # (decision, remember)


class AgnoAgentService(AgentService):
    """基于 Agno Agent 的认知核心实现。"""

    def __init__(
        self,
        model: Model,
        *,
        model_name: str | None = None,
        preset_id: str = "custom",
        protocol: str = "openai_chat",
        system_prompt: str = DEFAULT_SYSTEM_PROMPT,
        store: SessionStore | None = None,
        agno_db: SqliteDb | LazyAgnoDb | BaseDb | None = None,
        memory_service: AgnoMemoryService | None = None,
        tool_registry: ToolRegistry | None = None,
        tool_policy: ToolPolicy | None = None,
        extra_tools: Sequence[Any] | None = None,
        context_window: int | None = None,
        emotion_enabled: bool = True,
        cue_enabled: bool = False,
        max_reply_chars: int = DEFAULT_MAX_REPLY_CHARS,
        skin_provider: Callable[[], SkinManifest | None] | None = None,
    ) -> None:
        self._model = model
        self._model_name = model_name or str(getattr(model, "id", "unknown"))
        self._preset_id = preset_id
        self._protocol = protocol
        self._system_prompt = system_prompt
        self._store = store
        self._agno_db = agno_db
        self._memory = memory_service
        self._tools = tool_registry
        self._policy = tool_policy
        # MCPTools 等外部 Agno 工具扩展挂载位
        self._extra_tools = list(extra_tools) if extra_tools else []
        self._context_window = context_window
        self._emotion_enabled = emotion_enabled
        self._cue_enabled = cue_enabled
        self._max_reply_chars = max_reply_chars
        self._skin_provider = skin_provider
        self._pending: dict[str, _PendingConfirm] = {}
        self._background: set[asyncio.Task[None]] = set()
        self._last_reply: dict[str, str] = {}

    @property
    def model(self) -> Model:
        return self._model

    def _resolve_db(self, *, needs_checkpoint: bool) -> BaseDb | None:
        if isinstance(self._agno_db, LazyAgnoDb):
            return self._agno_db.db
        if self._agno_db is not None:
            return self._agno_db
        if needs_checkpoint:
            return InMemoryDb()
        return None

    async def _load_history(self, session_id: str) -> list[dict[str, Any]]:
        if self._store is None:
            return []
        try:
            return [
                {"role": m["role"], "content": m["content"]}
                for m in await self._store.recent_messages(session_id, limit=HISTORY_LIMIT)
            ]
        except Exception:
            logger.exception("读取会话历史失败，降级为单轮：session_id=%s", session_id)
            return []

    async def _persist_assistant_only(self, session_id: str, reply: str) -> None:
        if self._store is None:
            return
        try:
            await self._store.append_message(session_id, "assistant", reply)
        except Exception:
            logger.exception("主动回复落盘失败（不影响本回合）：session_id=%s", session_id)

    async def _persist_turn(self, session_id: str, user_text: str, reply: str) -> None:
        if self._store is None:
            return
        try:
            await self._store.append_message(session_id, "user", user_text)
            await self._store.append_message(session_id, "assistant", reply)
        except Exception:
            logger.exception("会话落盘失败（不影响本回合回复）：session_id=%s", session_id)

    def _current_skin(self) -> SkinManifest | None:
        if self._skin_provider is None:
            return None
        try:
            skin = self._skin_provider()
        except Exception:
            logger.exception("皮肤能力读取失败，cue 提示词回落全词表")
            return None
        if skin is not None:
            performable = _performable_actions(skin)
            logger.info(
                "cue 提示词按皮肤能力注入：%s（%d 个可演动作）",
                skin.name,
                len(performable) if performable else 0,
            )
        return skin

    def _assemble_tools(self) -> tuple[list[Any], dict[str, deque[ToolExecution]]]:
        result_sink: dict[str, deque[ToolExecution]] = {}
        tools: list[Any] = []
        if self._tools is not None and self._tools.list_specs():
            tools.extend(self._tools.agno_tools(self._policy, result_sink=result_sink))
        if self._extra_tools:
            tools.extend(self._extra_tools)
        return tools, result_sink

    async def run(self, ctx: AgentContext) -> AsyncIterator[AgentEvent]:
        message_id = f"m-{uuid.uuid4().hex[:12]}"
        proactive = ctx.source == "proactive"

        # 1. 多轮历史（SessionStore 唯一事实源）+ 具身提示词拼装
        history = await self._load_history(ctx.session_id)
        if proactive:
            history = _trim_proactive_history(history)

        effective_system = self._system_prompt
        if ctx.body_state is not None:
            effective_system += format_body_state_prompt(ctx.body_state)
        if proactive:
            effective_system += PROACTIVE_SYSTEM_HINT

        tools, result_sink = self._assemble_tools()
        if tools:
            effective_system += _TOOL_NUDGE
        if self._cue_enabled:
            skin = self._current_skin()
            effective_system += cue_prompt_section(skin)
            if not proactive and (skin is None or skin.resource_type != "live2d"):
                effective_system += POSE_PROMPT

        effective_prompt_cap = (
            min(self._max_reply_chars, _PROACTIVE_PROMPT_MAX_CHARS)
            if proactive
            else self._max_reply_chars
        )
        length_req = reply_length_requirement(effective_prompt_cap)

        # 长期记忆召回（proactive 的 ctx.text 是触发背景，跳过记忆检索）
        if self._memory is not None and not proactive:
            memory_budget = compute_memory_budget(
                effective_system + length_req, ctx.text, context_window=self._context_window
            )
            recalled = await self._memory.recall_for_prompt(ctx.text, max_chars=memory_budget)
            if recalled:
                effective_system += recalled
            elif not history and memory_budget >= len(_EMPTY_MEMORY_NOTE):
                effective_system += _EMPTY_MEMORY_NOTE

        effective_system += length_req
        effective_system, trimmed_history, dropped = trim_history_to_window(
            effective_system, history, ctx.text, context_window=self._context_window
        )
        if dropped:
            logger.info("上下文历史裁剪：dropped=%d", dropped)

        agno_messages = build_agno_messages(
            trimmed_history,
            ctx.text,
            merge_same_role=self._protocol == "anthropic_messages",
        )

        # 2. 构造本回合 Agno Agent（单回合独立 session，避免与 SessionStore 双计历史）
        has_confirm_tools = any(bool(getattr(t, "requires_confirmation", False)) for t in tools)
        agent = Agent(
            model=self._model,
            db=self._resolve_db(needs_checkpoint=has_confirm_tools),
            system_message=effective_system,
            tools=tools or None,
            markdown=False,
            telemetry=False,
            add_history_to_context=False,
            store_history_messages=False,
            store_events=False,
        )
        agno_session_id = f"{ctx.session_id}:{ctx.run_id}"

        # 3. 思考阶段骨架先行
        yield "state.change", StateChangeData(state="thinking")
        yield "thinking.start", ThinkingStartData(run_id=ctx.run_id, message_id=message_id)

        thinking_closed = False
        text_started = False
        parts: list[str] = []
        capper = _SentenceReplyCapper(self._max_reply_chars)
        cue_source = "proactive" if proactive else "reply"
        cue_parser = (
            CueStreamParser(ctx.run_id, message_id, source=cue_source)
            if self._cue_enabled
            else None
        )
        direction_scanner = (
            StageDirectionScanner(ctx.run_id, message_id, source=cue_source)
            if cue_parser is not None
            else None
        )
        cue_emitted = False

        emitted_starts: set[str] = set()
        emitted_ends: set[str] = set()
        fallback_tool_ids: dict[str, deque[str]] = {}
        stop_stream = False
        pause_rounds = 0

        def _pop_execution(tool_name: str) -> ToolExecution | None:
            bucket = result_sink.get(tool_name)
            return bucket.popleft() if bucket else None

        def _resolve_tool_end_id(tool_name: str, raw_id: str) -> str:
            if raw_id:
                return raw_id
            bucket = fallback_tool_ids.get(tool_name)
            return bucket.popleft() if bucket else f"tc-{uuid.uuid4().hex[:8]}"

        def _peek_or_mint_fallback_id(tool_name: str, raw_id: str) -> str:
            if raw_id:
                return raw_id
            bucket = fallback_tool_ids.get(tool_name)
            if bucket:
                return bucket[0]
            minted = f"tc-{uuid.uuid4().hex[:8]}"
            fallback_tool_ids.setdefault(tool_name, deque()).append(minted)
            return minted

        try:
            current_stream: AsyncIterator[Any] = agent.arun(
                agno_messages,
                stream=True,
                stream_events=True,
                session_id=agno_session_id,
                run_id=ctx.run_id,
            )

            while True:
                paused_event: Any = None
                stream_cm = (
                    contextlib.aclosing(current_stream)
                    if hasattr(current_stream, "aclose")
                    else contextlib.nullcontext(current_stream)
                )
                async with stream_cm:
                    async for ev in current_stream:
                        ev_type = getattr(ev, "event", None)

                        if ev_type == RunEvent.run_error or ev_type == "RunError":
                            err_msg = str(getattr(ev, "content", None) or "模型调用失败")
                            err_type = getattr(ev, "error_type", None)
                            raise translate_run_error_event(
                                str(err_type) if err_type is not None else None,
                                err_msg,
                                model=self._model_name,
                                preset_id=self._preset_id,
                            )

                        if ev_type in (
                            RunEvent.reasoning_content_delta,
                            "ReasoningContentDelta",
                        ):
                            delta = getattr(ev, "reasoning_content", None) or ""
                            if delta and not thinking_closed:
                                yield (
                                    "thinking.delta",
                                    ThinkingDeltaData(
                                        run_id=ctx.run_id, message_id=message_id, delta=delta
                                    ),
                                )
                            continue

                        if ev_type in (RunEvent.tool_call_started, "ToolCallStarted"):
                            tool_exec = getattr(ev, "tool", None)
                            if tool_exec is None:
                                continue
                            tool_name = str(getattr(tool_exec, "tool_name", "") or "")
                            raw_tc_id = str(getattr(tool_exec, "tool_call_id", "") or "")
                            if raw_tc_id:
                                tc_id = raw_tc_id
                            else:
                                tc_id = f"tc-{uuid.uuid4().hex[:8]}"
                                fallback_tool_ids.setdefault(tool_name, deque()).append(tc_id)
                            if tc_id in emitted_starts:
                                continue  # HITL 确认后 continue_run 重放，去重
                            emitted_starts.add(tc_id)
                            if not thinking_closed:
                                thinking_closed = True
                                yield (
                                    "thinking.end",
                                    ThinkingEndData(run_id=ctx.run_id, message_id=message_id),
                                )
                            yield "state.change", StateChangeData(state="working")
                            yield (
                                "tool.call.start",
                                ToolCallStartData(
                                    run_id=ctx.run_id,
                                    tool_call_id=tc_id,
                                    name=tool_name,
                                    args=dict(getattr(tool_exec, "tool_args", None) or {}),
                                    requires_confirmation=bool(
                                        getattr(tool_exec, "requires_confirmation", False)
                                    ),
                                ),
                            )
                            continue

                        if ev_type in (RunEvent.tool_call_completed, "ToolCallCompleted"):
                            tool_exec = getattr(ev, "tool", None)
                            if tool_exec is None:
                                continue
                            tool_name = str(getattr(tool_exec, "tool_name", "") or "")
                            tc_id = _resolve_tool_end_id(
                                tool_name, str(getattr(tool_exec, "tool_call_id", "") or "")
                            )
                            if tc_id in emitted_ends:
                                continue
                            emitted_ends.add(tc_id)
                            agno_failed = bool(getattr(tool_exec, "tool_call_error", False))
                            recorded = None if agno_failed else _pop_execution(tool_name)
                            failed = agno_failed or (recorded is not None and not recorded.ok)
                            output_text = (
                                recorded.output
                                if recorded is not None
                                else str(getattr(tool_exec, "result", "") or "")
                            )
                            yield (
                                "tool.call.end",
                                ToolCallEndData(
                                    run_id=ctx.run_id,
                                    tool_call_id=tc_id,
                                    status="error" if failed else "success",
                                    result=None if failed else output_text,
                                    error=(
                                        ErrorPayload(
                                            code=ErrorCode.TOOL_FAILED,
                                            message=output_text or "工具执行失败",
                                            retryable=True,
                                        )
                                        if failed
                                        else None
                                    ),
                                ),
                            )
                            continue

                        if ev_type in (RunEvent.tool_call_error, "ToolCallError"):
                            tool_exec = getattr(ev, "tool", None)
                            if tool_exec is None:
                                continue
                            tool_name = str(getattr(tool_exec, "tool_name", "") or "")
                            tc_id = _resolve_tool_end_id(
                                tool_name, str(getattr(tool_exec, "tool_call_id", "") or "")
                            )
                            if tc_id in emitted_ends:
                                continue
                            emitted_ends.add(tc_id)
                            err_text = str(
                                getattr(ev, "error", None)
                                or getattr(tool_exec, "result", None)
                                or "工具执行失败"
                            )
                            yield (
                                "tool.call.end",
                                ToolCallEndData(
                                    run_id=ctx.run_id,
                                    tool_call_id=tc_id,
                                    status="error",
                                    result=None,
                                    error=ErrorPayload(
                                        code=ErrorCode.TOOL_FAILED,
                                        message=err_text,
                                        retryable=True,
                                    ),
                                ),
                            )
                            continue

                        if ev_type in (RunEvent.run_paused, "RunPaused"):
                            paused_event = ev
                            continue

                        if ev_type in (RunEvent.run_content, "RunContent"):
                            # 思考增量（部分 provider 通过 RunContent.reasoning_content 发出）
                            reasoning = getattr(ev, "reasoning_content", None) or ""
                            if reasoning and not thinking_closed:
                                yield (
                                    "thinking.delta",
                                    ThinkingDeltaData(
                                        run_id=ctx.run_id, message_id=message_id, delta=reasoning
                                    ),
                                )
                            delta = getattr(ev, "content", None)
                            if not isinstance(delta, str) or not delta:
                                continue
                            if not text_started:
                                for event_type, event_payload in self._open_text_phase(
                                    ctx, message_id, thinking_closed
                                ):
                                    if event_type == "thinking.end":
                                        thinking_closed = True
                                    elif event_type == "text.start":
                                        text_started = True
                                    yield event_type, event_payload
                            if cue_parser is None:
                                piece = capper.feed(delta)
                                if piece:
                                    parts.append(piece)
                                    yield (
                                        "text.delta",
                                        TextDeltaData(
                                            run_id=ctx.run_id,
                                            message_id=message_id,
                                            delta=piece,
                                            source=ctx.source,
                                        ),
                                    )
                                if capper.discarded > _TRUNCATE_DRAIN_GRACE_CHARS:
                                    stop_stream = True
                                    break
                            else:
                                for out in cue_parser.feed(delta):
                                    if out.kind == "text":
                                        piece = capper.feed(out.text)
                                        if piece:
                                            parts.append(piece)
                                            yield (
                                                "text.delta",
                                                TextDeltaData(
                                                    run_id=ctx.run_id,
                                                    message_id=message_id,
                                                    delta=piece,
                                                    source=ctx.source,
                                                ),
                                            )
                                            if direction_scanner is not None:
                                                for cue in direction_scanner.feed(piece):
                                                    cue_emitted = True
                                                    yield "character.cue", cue
                                    else:
                                        cue_emitted = True
                                        yield "character.cue", out.cue
                                if capper.discarded > _TRUNCATE_DRAIN_GRACE_CHARS:
                                    stop_stream = True
                                    break

                if stop_stream or paused_event is None:
                    break

                pause_rounds += 1
                if pause_rounds > _MAX_PAUSE_ROUNDS:
                    logger.warning(
                        "HITL 暂停轮次超过上限 (%d)，中止续跑：run_id=%s",
                        _MAX_PAUSE_ROUNDS,
                        ctx.run_id,
                    )
                    break

                # HITL 挂起：逐项向客户端请求确认，再调用 acontinue_run 原地续跑
                active_reqs = list(getattr(paused_event, "active_requirements", None) or [])
                if not active_reqs:
                    break
                resolved_count = 0
                for req in active_reqs:
                    if not getattr(req, "needs_confirmation", False):
                        continue
                    resolved_count += 1
                    tool_exec = req.tool_execution
                    tool_name = str(getattr(tool_exec, "tool_name", ""))
                    tc_id = _peek_or_mint_fallback_id(
                        tool_name, str(getattr(tool_exec, "tool_call_id", "") or "")
                    )
                    tool_args = dict(getattr(tool_exec, "tool_args", None) or {})

                    # 预注册挂起表后再发 tool.call.start，防客户端极速回 confirm 竞态死锁
                    self._pending[ctx.run_id] = _PendingConfirm(
                        tc_id,
                        tool_name,
                        asyncio.get_running_loop().create_future(),
                    )
                    if tc_id not in emitted_starts:
                        emitted_starts.add(tc_id)
                        if not thinking_closed:
                            thinking_closed = True
                            yield (
                                "thinking.end",
                                ThinkingEndData(run_id=ctx.run_id, message_id=message_id),
                            )
                        yield "state.change", StateChangeData(state="working")
                        yield (
                            "tool.call.start",
                            ToolCallStartData(
                                run_id=ctx.run_id,
                                tool_call_id=tc_id,
                                name=tool_name,
                                args=tool_args,
                                requires_confirmation=True,
                            ),
                        )

                    decision, remember = await self._await_confirmation(ctx, tc_id, tool_name)
                    if decision == "allow":
                        if remember and self._policy is not None:
                            self._policy.allow_always(tool_name)
                        req.confirm()
                    else:
                        req.reject(note=_DENIED_TOOL_MESSAGE)
                        # 已决绝不再进入 completed/error，若使用的是兜底 ID 需出队避免后续同名调用误复用
                        if not str(getattr(tool_exec, "tool_call_id", "") or ""):
                            _resolve_tool_end_id(tool_name, "")
                        emitted_ends.add(tc_id)
                        yield (
                            "tool.call.end",
                            ToolCallEndData(
                                run_id=ctx.run_id,
                                tool_call_id=tc_id,
                                status="denied",
                                result=None,
                                error=ErrorPayload(
                                    code=ErrorCode.TOOL_DENIED,
                                    message=_DENIED_TOOL_MESSAGE,
                                    retryable=False,
                                ),
                            ),
                        )

                if resolved_count == 0:
                    logger.warning(
                        "RunPaused 不含待确认项（%d 个未支持的暂停需求），中止续跑：run_id=%s",
                        len(active_reqs),
                        ctx.run_id,
                    )
                    break

                current_stream = agent.acontinue_run(
                    run_id=getattr(paused_event, "run_id", None) or ctx.run_id,
                    session_id=agno_session_id,
                    requirements=paused_event.requirements,
                    stream=True,
                    stream_events=True,
                )
        except AgentError:
            raise
        except Exception as exc:
            raise translate_model_error(
                exc, model=self._model_name, preset_id=self._preset_id
            ) from exc
        finally:
            self._pending.pop(ctx.run_id, None)

        # 4. 流末收口（空流仍走完协议骨架；flush cue / capper / 舞台指示）
        if not text_started:
            for event_type, event_payload in self._open_text_phase(
                ctx, message_id, thinking_closed
            ):
                yield event_type, event_payload

        if cue_parser is not None:
            for out in cue_parser.flush():
                if out.kind == "text":
                    piece = capper.feed(out.text)
                    if piece:
                        parts.append(piece)
                        yield (
                            "text.delta",
                            TextDeltaData(
                                run_id=ctx.run_id,
                                message_id=message_id,
                                delta=piece,
                                source=ctx.source,
                            ),
                        )
                        if direction_scanner is not None:
                            for cue in direction_scanner.feed(piece):
                                cue_emitted = True
                                yield "character.cue", cue
                else:
                    cue_emitted = True
                    yield "character.cue", out.cue
            if cue_parser.dropped:
                logger.info("character.cue 丢弃计数：run_id=%s %s", ctx.run_id, cue_parser.dropped)

        tail = capper.flush()
        if tail:
            parts.append(tail)
            yield (
                "text.delta",
                TextDeltaData(
                    run_id=ctx.run_id,
                    message_id=message_id,
                    delta=tail,
                    source=ctx.source,
                ),
            )
            if direction_scanner is not None:
                for cue in direction_scanner.feed(tail):
                    cue_emitted = True
                    yield "character.cue", cue

        if direction_scanner is not None:
            if direction_scanner.dropped:
                logger.info(
                    "舞台指示丢弃计数：run_id=%s %s",
                    ctx.run_id,
                    direction_scanner.dropped,
                )
            for cue in direction_scanner.flush():
                cue_emitted = True
                yield "character.cue", cue

        if capper.needs_ellipsis:
            parts.append("…")
            yield (
                "text.delta",
                TextDeltaData(
                    run_id=ctx.run_id,
                    message_id=message_id,
                    delta="…",
                    source=ctx.source,
                ),
            )

        full_text = "".join(parts)
        if proactive:
            await self._persist_assistant_only(ctx.session_id, full_text)
        else:
            await self._persist_turn(ctx.session_id, ctx.text, full_text)
            self._schedule_extract(ctx.text)

        if not cue_emitted:
            self._last_reply[ctx.run_id] = full_text
            if len(self._last_reply) > 64:
                for stale_id in list(self._last_reply)[:-64]:
                    self._last_reply.pop(stale_id, None)

        yield (
            "text.end",
            TextEndData(
                run_id=ctx.run_id,
                message_id=message_id,
                full_text=full_text,
                source=ctx.source,
            ),
        )
        yield "state.change", StateChangeData(state="idle")

    def _schedule_extract(self, user_text: str) -> None:
        if self._memory is None:
            return

        async def _run() -> None:
            await self._memory.extract_and_store(self._model, user_text)

        def _done(t: asyncio.Task[None]) -> None:
            self._background.discard(t)
            exc = None if t.cancelled() else t.exception()
            if exc is not None:
                logger.error("后台记忆沉淀任务异常（已忽略）", exc_info=exc)

        task = asyncio.create_task(_run())
        self._background.add(task)
        task.add_done_callback(_done)

    # -- 情绪后置（2.5）------------------------------------------------------

    async def post_run_events(self, ctx: AgentContext) -> list[AgentEvent]:
        reply = self._last_reply.pop(ctx.run_id, "")
        if not self._emotion_enabled or not reply.strip():
            return []
        emotion = await classify_reply_emotion(self._model, reply)
        if emotion is None or emotion is Emotion.NEUTRAL:
            return []
        return [
            (
                "emotion",
                EmotionData(run_id=ctx.run_id, emotion=emotion, intensity=_EMOTION_INTENSITY),
            )
        ]

    # -- 危险确认（HITL）-----------------------------------------------------

    async def confirm(
        self,
        run_id: str,
        tool_call_id: str,
        decision: str,
        *,
        remember: bool = False,
    ) -> bool:
        pending = self._pending.get(run_id)
        if pending is None or pending.future.done():
            return False
        if pending.tool_call_id != tool_call_id:
            logger.warning(
                "忽略不匹配的 tool.confirm：run_id=%s tool=%s expected=%s got=%s",
                run_id,
                pending.name,
                pending.tool_call_id,
                tool_call_id,
            )
            return False
        pending.future.set_result((decision, remember))
        return True

    def has_pending(self, run_id: str) -> bool:
        return run_id in self._pending

    async def _await_confirmation(
        self, ctx: AgentContext, tool_call_id: str, name: str
    ) -> tuple[str, bool]:
        pending = self._pending.get(ctx.run_id)
        if pending is None or pending.tool_call_id != tool_call_id:
            future: asyncio.Future[tuple[str, bool]] = asyncio.get_running_loop().create_future()
            self._pending[ctx.run_id] = _PendingConfirm(tool_call_id, name, future)
        else:
            future = pending.future
        try:
            return await asyncio.wait_for(future, timeout=300.0)
        except TimeoutError:
            logger.warning("等待工具确认超时，按拒绝处理：run_id=%s tool=%s", ctx.run_id, name)
            return "deny", False
        finally:
            self._pending.pop(ctx.run_id, None)

    @staticmethod
    def _open_text_phase(
        ctx: AgentContext, message_id: str, thinking_closed: bool
    ) -> list[AgentEvent]:
        events: list[AgentEvent] = []
        if not thinking_closed:
            events.append(
                ("thinking.end", ThinkingEndData(run_id=ctx.run_id, message_id=message_id))
            )
        events.append(("state.change", StateChangeData(state="talking")))
        events.append(
            ("emotion", EmotionData(run_id=ctx.run_id, emotion=Emotion.NEUTRAL, intensity=0.5))
        )
        events.append(
            (
                "text.start",
                TextStartData(
                    run_id=ctx.run_id,
                    message_id=message_id,
                    source=getattr(ctx, "source", "user"),
                ),
            )
        )
        return events
