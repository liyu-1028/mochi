import { describe, expect, it } from "vitest";
import type { EmotionSample } from "../../brain/emotionField";
import {
  computeLive2DParamTargets,
  computeLive2DTransform,
  Live2DParamSmoother,
  type Live2DFrameInput,
} from "./live2dParamMapper";

function makeEmotion(
  p: number,
  a: number,
  dominant: EmotionSample["dominant"] = "content",
): EmotionSample {
  return {
    pad: { p, a, d: 0.1 },
    fast: { p, a, d: 0 },
    slow: { p: p * 0.5, a: a * 0.5, d: 0.1 },
    prototypeWeights: { [dominant]: Math.min(1, Math.hypot(p, a)) },
    dominant,
    moodWord: "平静",
    dominance: { headPitchBiasDeg: 0, gazeDirectness: 0.85 },
  };
}

function makeInput(patch: Partial<Live2DFrameInput> = {}): Live2DFrameInput {
  return {
    dtSec: 1 / 60,
    timeSec: 1.5,
    behavior: "stand_idle",
    emotion: makeEmotion(0.1, 0.1),
    baselinePleasure: 0.12,
    energyNorm: 0.8,
    gazeX: 0,
    gazeY: 0,
    breath01: 0.5,
    blinkOpen: 1,
    mouthOpen: 0,
    dragVx: 0,
    dragVy: 0,
    dragging: false,
    visualEmotesEnabled: true,
    hybridMode: "ambient",
    ...patch,
  };
}

describe("Live2D 参数映射与混合态构图（L0）", () => {
  it("keeps eye-head-body 3-tier staggered lag in smoother", () => {
    const smoother = new Live2DParamSmoother();
    const rest = computeLive2DParamTargets(makeInput({ gazeX: 0 }));
    smoother.step(rest, 0.016);

    const lookRight = computeLive2DParamTargets(makeInput({ gazeX: 1, hybridMode: "companion" }));
    const after80ms = smoother.step(lookRight, 0.08);

    const eyeProgress =
      Math.abs(after80ms.ParamEyeBallX - rest.ParamEyeBallX) /
      Math.max(0.01, Math.abs(lookRight.ParamEyeBallX - rest.ParamEyeBallX));
    const headProgress =
      Math.abs(after80ms.ParamAngleX - rest.ParamAngleX) /
      Math.max(0.01, Math.abs(lookRight.ParamAngleX - rest.ParamAngleX));
    const bodyProgress =
      Math.abs(after80ms.ParamBodyAngleX - rest.ParamBodyAngleX) /
      Math.max(0.01, Math.abs(lookRight.ParamBodyAngleX - rest.ParamBodyAngleX));

    expect(eyeProgress).toBeGreaterThan(headProgress);
    expect(headProgress).toBeGreaterThan(bodyProgress);
  });

  it("maps petted, refuse_annoyed, doze, read_book, and drag_dangle into distinct readable parameters", () => {
    const petted = computeLive2DParamTargets(
      makeInput({ behavior: "petted", emotion: makeEmotion(0.65, 0.35, "affectionate") }),
    );
    expect(petted.ParamCheek).toBeGreaterThan(0.6);
    expect(petted.ParamEyeLSmile).toBeGreaterThan(0.8);
    expect(petted.ParamEyeLOpen).toBeLessThan(0.3);

    const annoyed = computeLive2DParamTargets(
      makeInput({ behavior: "refuse_annoyed", emotion: makeEmotion(-0.55, 0.4, "annoyed") }),
    );
    expect(annoyed.ParamAngleX).toBeLessThan(-15);
    expect(annoyed.ParamEyeBallX).toBeLessThan(-0.6);
    expect(annoyed.ParamBrowLAngle).toBeLessThan(-0.5);
    expect(annoyed.ParamMouthForm).toBeLessThan(-0.5);
    expect(annoyed.ParamMouthAngry).toBeGreaterThan(0.7);

    const doze = computeLive2DParamTargets(makeInput({ behavior: "doze" }));
    expect(doze.ParamEyeLOpen).toBeLessThan(0.35);
    expect(doze.ParamAngleY).toBeLessThan(-8);

    const readLeft = computeLive2DParamTargets(makeInput({ behavior: "read_book", timeSec: 0.1 }));
    const readRight = computeLive2DParamTargets(makeInput({ behavior: "read_book", timeSec: 2.0 }));
    expect(readRight.ParamEyeBallX).toBeGreaterThan(readLeft.ParamEyeBallX);

    const drag = computeLive2DParamTargets(
      makeInput({ behavior: "drag_dangle", dragging: true, dragVx: 600, dragVy: -100 }),
    );
    expect(drag.ParamAngleX).toBeLessThan(-8);
    expect(drag.ParamShoulder).toBeGreaterThan(0.5);
  });

  it("arbitrates lip-sync without distorting extreme mouthForm and zooms closer in companion mode", () => {
    const talking = computeLive2DParamTargets(
      makeInput({ emotion: makeEmotion(0.95, 0.5, "joy"), mouthOpen: 0.72 }),
    );
    expect(talking.ParamMouthOpenY).toBeCloseTo(0.72, 2);
    expect(talking.ParamA).toBeCloseTo(0.72, 2);
    expect(talking.ParamMouthForm).toBeLessThanOrEqual(0.65);

    const ambient = computeLive2DTransform(320, 400, 1000, 1800, "ambient");
    const companion = computeLive2DTransform(320, 400, 1000, 1800, "companion");
    // 常驻态完整容纳全身（模型高度不超过舞台高度）
    expect(ambient.scale * 1800).toBeLessThanOrEqual(400);
    expect(companion.scale).toBeGreaterThan(ambient.scale * 1.25);
  });
});
