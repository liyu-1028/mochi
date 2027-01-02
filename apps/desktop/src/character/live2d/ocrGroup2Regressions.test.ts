import { describe, expect, it } from "vitest";
import { createMemorySelfStateClient } from "../../api/selfStateClient";
import { LifeformRuntime } from "../../brain/lifeformRuntime";
import { shouldShowQuickBar, splitStageNotes } from "../../components/SpeechBubbleArea";
import { resolveCircadianPhase } from "./ambientLighting";
import { classifyLive2DHitZone } from "./live2dCapabilities";
import { Live2DCuePlayer } from "./live2dCueOverlay";

describe("OCR Group 2 Live2D & Stage regressions", () => {
  it("classifies overlapping HitAreaHair + HitAreaHead on bangs as Head (head-pat)", () => {
    expect(classifyLive2DHitZone(["HitAreaHair", "HitAreaHead"], 0.16, "ambient")).toBe("Head");
    expect(classifyLive2DHitZone(["HitAreaHead"], 0.2, "ambient")).toBe("Face");
  });

  it("guards Live2DCuePlayer against NaN dtSec and smoothly cross-fades interrupted cues", () => {
    const player = new Live2DCuePlayer();
    expect(player.trigger("shake_head")).toBe(true);
    // Duplicate active trigger returns false so caller skips re-triggering TapBody
    expect(player.trigger("shake_head")).toBe(false);

    const d1 = player.step(0.25);
    expect(d1).not.toBeNull();
    expect(Number.isFinite(d1?.angleX ?? 0)).toBe(true);

    // NaN dtSec must not poison active elapsed time
    const dNan = player.step(Number.NaN);
    expect(Number.isFinite(dNan?.angleX ?? 0)).toBe(true);

    // Switching to pout mid-swing blends smoothly instead of hard-snapping
    expect(player.trigger("pout")).toBe(true);
    const blended = player.step(0.02);
    expect(blended).not.toBeNull();
    expect(Math.abs(blended?.angleX ?? 0)).toBeGreaterThan(0);
  });

  it("preserves short English parentheticals in bubble body while extracting CJK stage notes", () => {
    expect(splitStageNotes("好 (ok)")).toEqual({ notes: [], body: "好 (ok)" });
    expect(splitStageNotes("收到 (PS)")).toEqual({ notes: [], body: "收到 (PS)" });
    expect(splitStageNotes("（微笑）嗨～（挥手）")).toEqual({
      notes: ["微笑", "挥手"],
      body: "嗨～",
    });
  });

  it("requires action === 'ask' for shouldShowQuickBar", () => {
    expect(shouldShowQuickBar({ action: "speak", quickReplies: ["later"] })).toBe(false);
    expect(shouldShowQuickBar({ action: "ask", quickReplies: ["later"] })).toBe(true);
  });

  it("handles non-finite hours safely in resolveCircadianPhase", () => {
    expect(resolveCircadianPhase(Number.NaN)).toBe("day");
    expect(resolveCircadianPhase(Number.POSITIVE_INFINITY)).toBe("day");
  });

  it("eliminates 2x double emotion integration when 60fps stepFrame runs alongside 1Hz stepDecision", async () => {
    let now = 1_700_000_000_000;
    const rtFrameAndDecision = new LifeformRuntime({
      store: createMemorySelfStateClient(() => now),
      now: () => now,
    });
    const rtDecisionOnly = new LifeformRuntime({
      store: createMemorySelfStateClient(() => now),
      now: () => now,
    });
    await rtFrameAndDecision.hydrate();
    await rtDecisionOnly.hydrate();

    rtFrameAndDecision.onConversationEmotion("happy");
    rtDecisionOnly.onConversationEmotion("happy");

    // Simulate 1 second: 60 frames + 1 decision tick vs 1 decision tick alone
    for (let i = 0; i < 60; i++) {
      now += 1000 / 60;
      rtFrameAndDecision.stepFrame(1 / 60, now);
    }
    const snapHybrid = rtFrameAndDecision.stepDecision({
      nowMs: now,
      focused: false,
      idleMs: 0,
      cursorNovelty: false,
    });
    const snap1Hz = rtDecisionOnly.stepDecision({
      nowMs: now,
      focused: false,
      idleMs: 0,
      cursorNovelty: false,
    });

    expect(Math.abs(snapHybrid.emotion.fast.p - snap1Hz.emotion.fast.p)).toBeLessThan(0.01);
  });
});
