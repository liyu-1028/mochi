"""OCR 核心组 1（Python 后端）P0 / P1 修复回归测试。"""

from __future__ import annotations

import asyncio
import subprocess
from pathlib import Path

import httpx
import openai
import pytest
from keyring.errors import KeyringError

from mochi_server import secrets
from mochi_server.agent.cue_extractor import CueStreamParser
from mochi_server.agent.emotion import parse_emotion_label
from mochi_server.agent.model_factory import translate_model_error
from mochi_server.agent.reply_capper import _SentenceReplyCapper, reply_length_requirement
from mochi_server.agent.run_manager import RunManager
from mochi_server.agent.service import AgentContext, AgentService
from mochi_server.agent.stage_directions import StageDirectionScanner
from mochi_server.agent.tools.builtin import _MAX_FILE_BYTES, _read_text_file
from mochi_server.config import (
    AppConfig,
    ModelConfig,
    ModelConnectionConfig,
    ModelProfileConfig,
)
from mochi_server.events import ChatSendData, Emotion, ErrorCode
from mochi_server.model_runtime import ModelRuntime
from mochi_server.secrets import KeyStore, KeyStoreError


def test_cli_set_uses_stdin_not_argv_and_scrubs_errors(monkeypatch: pytest.MonkeyPatch) -> None:
    """P0-1：macOS security CLI 兜底不得在 argv 或异常消息中暴露明文 API Key。"""
    secret = "sk-top-secret-never-in-ps-9988"
    recorded: dict[str, object] = {}

    def fake_run(cmd: list[str], **kwargs: object) -> subprocess.CompletedProcess[str]:
        recorded["cmd"] = cmd
        recorded["input"] = kwargs.get("input")
        assert all(secret not in part for part in cmd)
        raise subprocess.CalledProcessError(25308, [*cmd, secret])

    class BrokenKeyring:
        def set_password(self, service: str, username: str, password: str) -> None:
            raise KeyringError("ACL mismatch")

    monkeypatch.setattr(secrets.keyring, "get_keyring", lambda: BrokenKeyring())
    monkeypatch.setattr(secrets, "_on_macos", lambda: True)
    monkeypatch.setattr(secrets.subprocess, "run", fake_run)

    with pytest.raises(KeyStoreError) as exc_info:
        KeyStore().set_key("deepseek", secret)

    assert recorded["cmd"] == ["/usr/bin/security", "-i"]
    assert secret in str(recorded["input"])
    assert secret not in str(exc_info.value)


def test_cue_stream_parser_zero_leak_and_fullwidth_paren_depth() -> None:
    """P0-2：流末半截 [[cu 零外泄、闭合坏标记不吞噬后续合法标记、全角括号不锁死分句。"""
    # 1) 半截前缀在流末必须丢弃，不泄漏 [[cu
    p1 = CueStreamParser("r1", "m1")
    out1 = p1.feed("你好呀[[cu") + p1.flush()
    texts1 = "".join(o.text for o in out1 if o.kind == "text")
    assert texts1 == "你好呀"

    # 2) 畸形闭合标记后紧跟合法标记：坏标记丢弃，合法标记正常触发且不外泄文本
    p2 = CueStreamParser("r2", "m2")
    out2 = p2.feed("前文[[cue:NOT_EXIST]]中间[[cue:happy]]后文") + p2.flush()
    texts2 = "".join(o.text for o in out2 if o.kind == "text")
    cues2 = [o.cue for o in out2 if o.kind == "cue"]
    assert texts2 == "前文中间后文"
    assert len(cues2) == 1
    assert cues2[0].channels.face is not None
    assert cues2[0].channels.face.emotion == "happy"

    # 3) 全角括号闭合后，后续句号分句计数正常推进（第一句完成 + 第二句句中 = 2；旧 bug 因深度卡在 1 会停在 1）
    p3 = CueStreamParser("r3", "m3")
    out3 = p3.feed("（笑）第一句。") + p3.feed("第二句[[cue:nod]]。") + p3.flush()
    cues3 = [o.cue for o in out3 if o.kind == "cue"]
    assert len(cues3) == 1
    assert cues3[0].sentence_index == 2


@pytest.mark.asyncio
async def test_read_text_file_handles_multibyte_utf8_at_256kb_boundary(tmp_path: Path) -> None:
    """P0-5：256KB 截断边界切中 3 字节中文 UTF-8 序列中间时，不应误判为二进制文件。"""
    # 262144 % 3 == 1，纯 3 字节汉字填满必然在 256KB 边界处把一个汉字切成 1 字节残片
    assert _MAX_FILE_BYTES % 3 != 0
    big_cn = "团" * ((_MAX_FILE_BYTES // 3) + 20)
    target = tmp_path / "big_cn.txt"
    target.write_text(big_cn, encoding="utf-8")

    result = await _read_text_file({"path": str(target)})
    assert result.startswith("团团团")
    assert "超出上限，仅返回前" in result


@pytest.mark.asyncio
async def test_run_manager_arms_run_active_on_user_turn_and_counts_concurrent() -> None:
    """P0-7：普通用户回合也应置位 notify_run_active(True)，并发回合直到全部结束才置 False。"""
    gate1 = asyncio.Event()
    gate2 = asyncio.Event()
    active_signals: list[bool] = []

    class SlowAgent(AgentService):
        async def run(self, ctx: AgentContext):
            if ctx.run_id == "r1":
                await gate1.wait()
            else:
                await gate2.wait()
            if False:
                yield  # pragma: no cover

    class FakeCoordinator:
        def notify_user_message(self) -> None:
            pass

        def notify_run_active(self, active: bool) -> None:
            active_signals.append(active)

    sent: list[dict[str, object]] = []

    async def fake_send(frame: dict[str, object]) -> None:
        sent.append(frame)

    mgr = RunManager(lambda: SlowAgent(), fake_send)
    mgr.attach_coordinator(FakeCoordinator())

    await mgr.start_run(ChatSendData(run_id="r1", session_id="s1", text="hi"))
    await mgr.start_run(ChatSendData(run_id="r2", session_id="s1", text="hello"))
    assert active_signals == [True]

    gate1.set()
    await asyncio.sleep(0.02)
    # r2 仍在运行，不应提前置 False
    assert active_signals == [True]

    gate2.set()
    await asyncio.sleep(0.02)
    assert active_signals == [True, False]


def test_emotion_and_stage_direction_negation_boundaries() -> None:
    """P1：unhappy 不应子串误判为 happy；舞台词（不开心）应映射为 sad 而非 happy。"""
    assert parse_emotion_label("unhappy") is None
    assert parse_emotion_label("情绪：confused、happy") == Emotion.CONFUSED

    scanner = StageDirectionScanner("r-neg", "m-neg")
    cues = scanner.feed("（不开心）哼。") + scanner.flush()
    assert len(cues) == 1
    assert cues[0].channels.face is not None
    assert cues[0].channels.face.emotion == "sad"


def test_custom_preset_requires_endpoint_and_429_insufficient_quota_maps_to_quota() -> None:
    """P1：custom 预设缺 base_url 拒绝回落官方端点；429 insufficient_quota 判为配额耗尽。"""
    cfg = AppConfig(
        model=ModelConfig(
            default_profile="p1",
            connections={
                "c1": ModelConnectionConfig(preset_id="custom", display_name="Gateway"),
            },
            profiles={
                "p1": ModelProfileConfig(
                    connection_id="c1",
                    display_name="Custom Model",
                    protocol="openai_chat",
                    model="my-llm",
                )
            },
        )
    )
    rt = ModelRuntime(cfg, KeyStore())
    with pytest.raises(ValueError, match="缺少 openai_chat 端点地址"):
        rt.resolve("p1")

    req = httpx.Request("POST", "https://api.openai.com/v1/chat/completions")
    resp = httpx.Response(
        429,
        request=req,
        json={
            "error": {
                "message": "You exceeded your current quota.",
                "type": "insufficient_quota",
                "code": "insufficient_quota",
            }
        },
    )
    exc = openai.RateLimitError("quota exceeded", response=resp, body=resp.json())
    err = translate_model_error(exc, model="gpt-4o", preset_id="openai")
    assert err.payload.code == ErrorCode.MODEL_RATE_LIMIT or err.payload.retryable is False
    assert err.payload.retryable is False


def test_reply_capper_straight_quotes_and_small_cap() -> None:
    """P1：英文直引号紧随句末标点时一并保留，小 cap 提示词目标不反超上限。"""
    prompt = reply_length_requirement(20)
    assert "30 字以内" not in prompt

    capper = _SentenceReplyCapper(10)
    emitted = capper.feed('他说"好呀。"后面还有很多很多字会被截断') + capper.flush()
    assert emitted == '他说"好呀。"'
    assert not capper.needs_ellipsis
