import { describe, expect, it } from "vitest";
import { appraiseEvent } from "./appraisal";
import { EmotionField } from "./emotionField";
import {
  applyPersonalityDrift,
  applySliderChange,
  MAX_PERSONALITY_DRIFT,
  resetPersonalityState,
  resolveEffectiveParams,
  slidersToBaseParams,
} from "./personality";
import { HierarchicalGazeController } from "../character/gaze";

describe("S2-3 & S2-4 emotion field, appraisal, personality, and gaze avoidance", () => {
  it("separates fast mood decay from slow mood afterglow and keeps traceable causes", () => {
    const field = new EmotionField();
    const trace = field.applyPerturbation({
      delta: { p: -0.5, a: 0.4, d: 0.1 },
      salience: 0.8,
      source: "touch",
      rule: "poke_repeated",
      summary: "连续被戳",
      tsMs: 1000,
    });
    expect(trace.rule).toBe("poke_repeated");
    expect(field.getRecentTraces(1)[0].summary).toBe("连续被戳");

    // 推进 60 秒：快层显著回落，慢层仍保留明显负向心情余韵
    const after1Min = field.step(60);
    expect(Math.abs(after1Min.fast.p)).toBeLessThan(0.05);
    expect(after1Min.slow.p).toBeLessThan(0.0);
  });

  it("modulates identical events differently across relationship, context, and personality", () => {
    const closePoke = appraiseEvent("poke", {
      relation: { familiarity: 80, trust: 80, closeness: 80 },
      energy: 80,
      repeatCount: 1,
    });
    const repeatedPoke = appraiseEvent("poke", {
      relation: { familiarity: 80, trust: 80, closeness: 80 },
      energy: 80,
      repeatCount: 3,
    });
    expect(closePoke.delta.p).toBeGreaterThan(0);
    expect(repeatedPoke.delta.p).toBeLessThan(-0.2);
    expect(repeatedPoke.pulse?.prototype).toBe("annoyed");

    // 同一次扰动在低/高情绪强度人格下幅度不同
    const calm = new EmotionField(
      slidersToBaseParams({ liveliness: 50, clinginess: 50, curiosity: 60, emotionality: 10 }),
    );
    const intense = new EmotionField(
      slidersToBaseParams({ liveliness: 50, clinginess: 50, curiosity: 60, emotionality: 95 }),
    );
    const t1 = calm.applyPerturbation({
      delta: { p: 0.3, a: 0.3, d: 0 },
      salience: 0.5,
      source: "chat",
      rule: "praise",
      summary: "夸奖",
    });
    const t2 = intense.applyPerturbation({
      delta: { p: 0.3, a: 0.3, d: 0 },
      salience: 0.5,
      source: "chat",
      rule: "praise",
      summary: "夸奖",
    });
    expect(t2.deltaFast.p).toBeGreaterThan(t1.deltaFast.p * 1.3);
  });

  it("bounds personality drift to +/-20% and clears drift when user adjusts sliders", () => {
    let st = resetPersonalityState();
    for (let i = 0; i < 50; i += 1) {
      st = applyPersonalityDrift(st, "sociability", 0.05);
    }
    expect(st.drift.sociability).toBeCloseTo(MAX_PERSONALITY_DRIFT, 5);
    expect(resolveEffectiveParams(st).sociability).toBeGreaterThan(st.params.sociability);

    st = applySliderChange(st, { clinginess: 70 });
    expect(st.drift.sociability).toBeUndefined();
    expect(st.sliders.clinginess).toBe(70);
  });

  it("enforces gaze avoidance rules for focus, shyness, cognitive load, and prolonged fixation", () => {
    const gaze = new HierarchicalGazeController(() => 0.5);
    gaze.setMicroSaccadesEnabled(false);
    gaze.setSource("conversation", { x: 0, y: 0 });

    // 1. 专注时不直盯中心
    gaze.setAvoidanceContext({ focused: true });
    let out = gaze.step(0.05);
    expect(out.averted).toBe(true);
    for (let i = 0; i < 10; i += 1) out = gaze.step(0.02);
    expect(Math.abs(out.eyeX)).toBeGreaterThan(0.3);

    // 2. 害羞瞬间移开并请求伴随眨眼
    gaze.setAvoidanceContext({ focused: false, shy: true });
    out = gaze.step(0.05);
    expect(out.averted).toBe(true);
    expect(out.avertBlinkRequested).toBe(true);

    // 3. 解除害羞并持续直视超过 4s 后自动插入游离避免监控感
    gaze.setAvoidanceContext({ shy: false, cognitiveLoad: 0, speaking: false });
    let wandered = false;
    for (let i = 0; i < 120; i += 1) {
      out = gaze.step(0.05);
      if (out.averted) {
        wandered = true;
        break;
      }
    }
    expect(wandered).toBe(true);
  });
});
