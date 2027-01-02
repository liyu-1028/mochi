"""情绪推断测试（功能清单 2.5）：分类器、降级链、AgnoAgentService 补发管线。"""

from __future__ import annotations

import asyncio
from typing import Any

import pytest
from agno.models.response import ModelResponse
from fakes import ScriptedAgnoModel

from mochi_server.agent import AgnoAgentService, RunManager
from mochi_server.agent.emotion import classify_reply_emotion, parse_emotion_label
from mochi_server.agent.service import AgentContext
from mochi_server.events import Emotion

# ---------------------------------------------------------------------------
# 标签解析
# ---------------------------------------------------------------------------


def test_parse_exact_label() -> None:
    assert parse_emotion_label("happy") is Emotion.HAPPY
    assert parse_emotion_label("  sad\n") is Emotion.SAD


def test_parse_tolerates_junk() -> None:
    assert parse_emotion_label("**happy**") is Emotion.HAPPY
    assert parse_emotion_label("情绪：confused。") is Emotion.CONFUSED
    assert parse_emotion_label("我认为是 surprised") is Emotion.SURPRISED


def test_parse_unknown_returns_none() -> None:
    assert parse_emotion_label("excited") is None
    assert parse_emotion_label("") is None
    assert parse_emotion_label("无法判断") is None


# ---------------------------------------------------------------------------
# 分类调用（假 Agno Model）
# ---------------------------------------------------------------------------


class _ScriptedClassifier:
    """按序返回响应的假 aresponse。"""

    def __init__(self, reply: str, *, delay: float = 0.0) -> None:
        self._reply = reply
        self._delay = delay
        self.calls: list[list[Any]] = []

    async def aresponse(self, *, messages: list[Any], **kwargs: Any) -> ModelResponse:
        self.calls.append(messages)
        if self._delay:
            await asyncio.sleep(self._delay)
        return ModelResponse(content=self._reply)


@pytest.mark.asyncio
async def test_classify_success() -> None:
    classifier = _ScriptedClassifier("embarrassed")
    emotion = await classify_reply_emotion(classifier, "哎呀，被你发现了…")
    assert emotion is Emotion.EMBARRASSED
    system, user = classifier.calls[0]
    assert "情绪分类器" in str(system.content)
    assert "被你发现了" in str(user.content)


@pytest.mark.asyncio
async def test_classify_timeout_returns_none() -> None:
    classifier = _ScriptedClassifier("happy", delay=5.0)
    assert await classify_reply_emotion(classifier, "太开心了") is None


@pytest.mark.asyncio
async def test_classify_model_error_returns_none() -> None:
    class _Boom:
        async def aresponse(self, *, messages: list[Any], **kwargs: Any) -> ModelResponse:
            raise RuntimeError("网络炸了")

    assert await classify_reply_emotion(_Boom(), "文本") is None


@pytest.mark.asyncio
async def test_classify_empty_text_short_circuits() -> None:
    classifier = _ScriptedClassifier("happy")
    assert await classify_reply_emotion(classifier, "   ") is None
    assert classifier.calls == []  # 空回复不发调用


# ---------------------------------------------------------------------------
# post_run_events（AgnoAgentService 集成）
# ---------------------------------------------------------------------------


def _agent(script: list[list[ModelResponse]], *, emotion_enabled: bool = True) -> AgnoAgentService:
    return AgnoAgentService(
        ScriptedAgnoModel(script=script),
        emotion_enabled=emotion_enabled,
    )


def _ctx() -> AgentContext:
    return AgentContext(run_id="r-emotion", session_id="s", text="夸夸我")


@pytest.mark.asyncio
async def test_post_run_emits_classified_emotion() -> None:
    agent = _agent([[ModelResponse(content="哇，你太棒啦！")]])

    captured_reply: list[str] = []

    async def _fake_classify(model, reply):
        captured_reply.append(reply)
        return Emotion.HAPPY

    import mochi_server.agent.agno_agent as mod

    original = mod.classify_reply_emotion
    mod.classify_reply_emotion = _fake_classify
    try:
        _ = [e async for e in agent.run(_ctx())]
        events = await agent.post_run_events(_ctx())
    finally:
        mod.classify_reply_emotion = original

    assert captured_reply == ["哇，你太棒啦！"]
    assert len(events) == 1
    event_type, payload = events[0]
    assert event_type == "emotion"
    assert payload.emotion is Emotion.HAPPY
    assert payload.intensity == 0.75
    assert payload.run_id == "r-emotion"


@pytest.mark.asyncio
async def test_post_run_neutral_or_failure_no_event() -> None:
    agent = _agent([[ModelResponse(content="好的。")]])
    _ = [e async for e in agent.run(_ctx())]

    import mochi_server.agent.agno_agent as mod

    original = mod.classify_reply_emotion

    async def _none(model, reply):
        return None

    mod.classify_reply_emotion = _none
    try:
        assert await agent.post_run_events(_ctx()) == []
    finally:
        mod.classify_reply_emotion = original


@pytest.mark.asyncio
async def test_post_run_disabled_no_event() -> None:
    agent = _agent([[ModelResponse(content="好")]], emotion_enabled=False)
    _ = [e async for e in agent.run(_ctx())]
    assert await agent.post_run_events(_ctx()) == []


# ---------------------------------------------------------------------------
# RunManager 补发管线（run.finished 之后送达）
# ---------------------------------------------------------------------------


@pytest.mark.asyncio
async def test_run_manager_forwards_post_events_after_finished() -> None:
    agent = _agent([[ModelResponse(content="哼！")]])

    async def _fake_classify(model, reply):
        return Emotion.ANGRY

    import mochi_server.agent.agno_agent as mod

    original = mod.classify_reply_emotion
    mod.classify_reply_emotion = _fake_classify
    frames: list[tuple[str, Any]] = []

    async def send(frame: dict) -> None:
        frames.append((frame["type"], frame["data"]))

    try:
        manager = RunManager(lambda: agent, send)
        from types import SimpleNamespace

        await manager.start_run(SimpleNamespace(run_id="r-emotion", session_id="s", text="哼"))
        await manager._runs["r-emotion"]
    finally:
        mod.classify_reply_emotion = original

    types = [t for t, _ in frames]
    assert types[-1] == "emotion"
    assert types[-2] == "run.finished"
    assert frames[-1][1]["emotion"] == Emotion.ANGRY
