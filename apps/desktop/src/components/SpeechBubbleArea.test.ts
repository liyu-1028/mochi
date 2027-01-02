/**
 * pickBubbleStack / computeHideDelay 纯函数测试：
 * 气泡栈最多取最新两条 assistant 回复（更早丢弃、历史回显过滤）。
 */
import { describe, expect, it } from "vitest";
import type { ChatMessage } from "../store/conversation";
import { computeHideDelay, pickBubbleStack, splitStageNotes } from "./SpeechBubbleArea";

const assistant = (id: string, text = "hi", extra: Partial<ChatMessage> = {}): ChatMessage => ({
  id,
  role: "assistant",
  text,
  streaming: false,
  ...extra,
});

it("does not bring a previous bubble back when focus silences an unsolicited message", () => {
  const messages = [assistant("old"), assistant("suggestion", "hello", { silenced: true })];
  expect(pickBubbleStack(messages)).toEqual({});
  const reply = assistant("reply");
  expect(pickBubbleStack([...messages, reply])).toEqual({ prev: undefined, latest: reply });
});

const user = (id: string, text = "q"): ChatMessage => ({
  id,
  role: "user",
  text,
  streaming: false,
});

describe("pickBubbleStack", () => {
  it("空消息列表 → 空栈", () => {
    expect(pickBubbleStack([])).toEqual({ prev: undefined, latest: undefined });
  });

  it("只有 user 消息 → 空栈", () => {
    expect(pickBubbleStack([user("u1"), user("u2")])).toEqual({
      prev: undefined,
      latest: undefined,
    });
  });

  it("仅 1 条 assistant → 只有 latest，无预览", () => {
    const a1 = assistant("a1");
    expect(pickBubbleStack([user("u1"), a1])).toEqual({ prev: undefined, latest: a1 });
  });

  it("2 条 assistant → prev 为第一条、latest 为第二条", () => {
    const a1 = assistant("a1");
    const a2 = assistant("a2");
    expect(pickBubbleStack([user("u1"), a1, user("u2"), a2])).toEqual({ prev: a1, latest: a2 });
  });

  it("3 条 assistant → 取最新两条，最老一条丢弃", () => {
    const a1 = assistant("a1");
    const a2 = assistant("a2");
    const a3 = assistant("a3");
    expect(pickBubbleStack([a1, a2, a3])).toEqual({ prev: a2, latest: a3 });
  });

  it("fromHistory 回显消息不参与组栈", () => {
    const h1 = assistant("h1", "history", { fromHistory: true });
    const a1 = assistant("a1");
    expect(pickBubbleStack([h1, a1])).toEqual({ prev: undefined, latest: a1 });
  });
});

describe("computeHideDelay", () => {
  it("空文本 → 基础 2000ms", () => {
    expect(computeHideDelay("")).toBe(2000);
  });

  it("随字数线性增长（150ms/字）", () => {
    expect(computeHideDelay("十个字的文本一二三四")).toBe(2000 + 10 * 150);
  });

  it("超长文本封顶 15000ms", () => {
    expect(computeHideDelay("长".repeat(200))).toBe(15000);
  });
});

describe("splitStageNotes", () => {
  it("拆出句首与句尾的简短动作括注，正文保持干净自然", () => {
    expect(splitStageNotes("(微笑) 嗨，李鱼～！ （挥手）")).toEqual({
      notes: ["微笑", "挥手"],
      body: "嗨，李鱼～！",
    });
  });

  it("重复动作去重且支持中英文括号混用", () => {
    expect(splitStageNotes("（歪头）你回来啦 (歪头)")).toEqual({
      notes: ["歪头"],
      body: "你回来啦",
    });
  });

  it("不误伤技术括号、长补充说明、含全角句读的注记或纯动作文本", () => {
    expect(splitStageNotes("访问地址 (https://example.com)")).toEqual({
      notes: [],
      body: "访问地址 (https://example.com)",
    });
    expect(splitStageNotes("（注：仅供参考）请按这个步骤执行")).toEqual({
      notes: [],
      body: "（注：仅供参考）请按这个步骤执行",
    });
    expect(splitStageNotes("(as requested) here is the plan")).toEqual({
      notes: [],
      body: "(as requested) here is the plan",
    });
    expect(splitStageNotes("今天完成了很多事（这段括号说明超过六字不应该提取）")).toEqual({
      notes: [],
      body: "今天完成了很多事（这段括号说明超过六字不应该提取）",
    });
    expect(splitStageNotes("（挥手）")).toEqual({
      notes: [],
      body: "（挥手）",
    });
  });
});
