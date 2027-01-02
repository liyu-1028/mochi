"""流式回复长度与完整句子边界收口控制器（与底层 Agent 框架解耦）。

职责：
- 按用户配置的 ``max_reply_chars`` 生成 system prompt 置底长度要求；
- 流式吐字时前段零延迟直通，尾部按句末标点放出完整句子，避免腰斩半句话；
- 仅当全文无标点长串触发硬截断时才补「…」兜底。
"""

from __future__ import annotations

#: 单回合回复文本上限的缺省值（字符数，cue 清洗后正文，不含动作标记）：
#: 实际值来自 [agent].max_reply_chars（用户可在设置中调整，50–4000）。
DEFAULT_MAX_REPLY_CHARS = 200
#: 主动开口（重逢/工作关怀）置底提示词的长度口径上限，防宽泛对话限额覆盖「1 句简短招呼」
_PROACTIVE_PROMPT_MAX_CHARS = 60
#: 触发收口后允许继续吸收尾部 [[cue:...]] 的最大溢出冗余字符数，超出则立刻止损停流
_TRUNCATE_DRAIN_GRACE_CHARS = 80
#: 若到达字数上限时单句尚未结束，最多额外放行的句尾完结宽容字数（避免腰斩唯一一句话）
_SENTENCE_FINISH_GRACE_CHARS = 35
_SENTENCE_END_CHARS = frozenset("。！？!?\n")
_SENTENCE_TRAIL_CHARS = frozenset("”’\"'』」）)】》〕~～")


def reply_length_requirement(cap: int) -> str:
    """system prompt 中的回复长度硬性要求片段（run() 与测试共用事实源）。

    按用户设置的 max_reply_chars 动态给出「上限 + 80% 安全目标 + 句数节奏」，
    并置于 system prompt 最末尾（记忆段落之后），让大小模型在限额内自然讲完完整一句。
    """
    safe_target = max(1, min(cap, max(30, int(cap * 0.8))))
    if cap <= 120:
        pacing = f"请严格控制在 {safe_target} 字以内（最多 1~2 句完整的话，不要分段，说完即止）。"
    elif cap <= 250:
        pacing = f"请尽量控制在 {safe_target} 字以内（2~3 句完整的话，精炼自然）。"
    else:
        pacing = f"请控制在 {cap} 个字符以内，内容完整精炼。"
    return f"\n\n[回复长度硬性限制] 你的整条回复绝对不能超过 {cap} 个字符。{pacing}"


def _consume_sentence_trail(text: str, pos: int, limit: int) -> int:
    while pos < limit and text[pos] in _SENTENCE_TRAIL_CHARS:
        pos += 1
    return pos


def _last_sentence_end_idx(text: str, limit: int) -> int:
    """在 text[:limit] 内找最后一个完整句末标点后的切片位置；无则返回 -1。"""
    end = min(len(text), limit)
    for i in range(end - 1, -1, -1):
        if text[i] in _SENTENCE_END_CHARS:
            return _consume_sentence_trail(text, i + 1, end)
    return -1


def _first_sentence_end_idx(text: str, limit: int) -> int:
    """在 text[:limit] 内找第一个完整句末标点后的切片位置；无则返回 -1。"""
    end = min(len(text), limit)
    for i in range(end):
        if text[i] in _SENTENCE_END_CHARS:
            return _consume_sentence_trail(text, i + 1, end)
    return -1


def _has_non_trailing_content(text: str) -> bool:
    """除空白与句尾收口符号（引号/括号/波浪线）外是否还含实质正文。"""
    stripped = text.strip(" \t\r")
    return any(ch not in _SENTENCE_TRAIL_CHARS for ch in stripped)


def _ends_at_sentence(text: str) -> bool:
    stripped = text.rstrip(" \t\r")
    if not stripped:
        return False
    if stripped.endswith("\n"):
        return True
    i = len(stripped) - 1
    while i >= 0 and stripped[i] in _SENTENCE_TRAIL_CHARS:
        i -= 1
    return i >= 0 and stripped[i] in _SENTENCE_END_CHARS


class _SentenceReplyCapper:
    """按完整句子边界收口的流式回复长度控制器。

    - 前 (cap - tail_buffer) 字零延迟直通流式输出；
    - 接近上限的尾部缓冲按句末标点放出完整句子：若模型继续多说超出 cap，
      直接丢弃未说完的半句开头，绝不向用户展示半截话或生硬「…」；
    - 若到达 cap 时整条回复尚未出现过句末标点，允许最多宽容 35 字让该句自然说完；
    - 仅当全文完全无标点（如纯长串）且超出上限时，才回退为硬截断 +「…」兜底。
    """

    def __init__(self, cap: int) -> None:
        self._cap = cap
        tail_buffer = min(30, max(16, int(cap * 0.25)))
        self._direct_limit = max(0, cap - tail_buffer)
        self._emitted = 0
        self._ended_at_sentence = False
        self._buffer = ""
        self._closed = False
        self.discarded = 0
        self.needs_ellipsis = False

    def feed(self, chunk: str) -> str:
        if not chunk:
            return ""
        if self._closed:
            self.discarded += len(chunk)
            return ""

        out: list[str] = []
        rest = chunk

        # 1. 未到尾部句缓冲阈值前零延迟直通
        if not self._buffer and self._emitted < self._direct_limit:
            direct_room = self._direct_limit - self._emitted
            if len(rest) <= direct_room:
                self._emitted += len(rest)
                if _has_non_trailing_content(rest):
                    self._ended_at_sentence = _ends_at_sentence(rest)
                return rest
            head = rest[:direct_room]
            out.append(head)
            self._emitted += len(head)
            if _has_non_trailing_content(head):
                self._ended_at_sentence = _ends_at_sentence(head)
            rest = rest[direct_room:]

        self._buffer += rest
        remaining = max(0, self._cap - self._emitted)

        # 2. 在剩余 cap 额度内，有完整句子立刻放出
        if remaining > 0 and self._buffer:
            last_end = _last_sentence_end_idx(self._buffer, remaining)
            if last_end > 0:
                seg = self._buffer[:last_end]
                out.append(seg)
                self._emitted += len(seg)
                self._ended_at_sentence = True
                self._buffer = self._buffer[last_end:]
                remaining = max(0, self._cap - self._emitted)

        # 3. 缓冲区超出 cap 剩余额度 → 完整句干净收口，或等待当前长句说完
        if len(self._buffer) > remaining:
            if self._ended_at_sentence:
                # 已在完整句末收尾：直接丢弃未闭合半句，无需省略号
                self.discarded += len(self._buffer)
                self._buffer = ""
                self._closed = True
            else:
                grace_limit = remaining + _SENTENCE_FINISH_GRACE_CHARS
                first_end = _first_sentence_end_idx(self._buffer, grace_limit)
                if first_end > 0:
                    seg = self._buffer[:first_end].rstrip("\r\n")
                    if seg:
                        out.append(seg)
                        self._emitted += len(seg)
                    self.discarded += len(self._buffer) - first_end
                    self._buffer = ""
                    self._ended_at_sentence = True
                    self._closed = True
                elif len(self._buffer) >= grace_limit:
                    # 超过宽容窗仍无任何句末标点：回退硬截断 +「…」兜底
                    seg = self._buffer[:remaining]
                    if seg:
                        out.append(seg)
                        self._emitted += len(seg)
                    self.discarded += len(self._buffer) - len(seg)
                    self._buffer = ""
                    self._closed = True
                    self.needs_ellipsis = True

        return "".join(out)

    def flush(self) -> str:
        if self._closed or not self._buffer:
            self._buffer = ""
            return ""
        remaining = max(0, self._cap - self._emitted)
        if len(self._buffer) <= remaining:
            seg = self._buffer
            self._buffer = ""
            self._emitted += len(seg)
            return seg
        if self._ended_at_sentence:
            self.discarded += len(self._buffer)
            self._buffer = ""
            self._closed = True
            return ""
        first_end = _first_sentence_end_idx(self._buffer, remaining + _SENTENCE_FINISH_GRACE_CHARS)
        if first_end > 0:
            seg = self._buffer[:first_end].rstrip("\r\n")
            self.discarded += len(self._buffer) - first_end
            self._buffer = ""
            self._closed = True
            return seg
        seg = self._buffer[:remaining]
        self.discarded += len(self._buffer) - len(seg)
        self._buffer = ""
        self._closed = True
        self.needs_ellipsis = True
        return seg
