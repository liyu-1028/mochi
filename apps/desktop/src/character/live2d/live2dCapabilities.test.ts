import { describe, expect, it } from "vitest";
import { classifyLive2DHitZone, probeLive2DCapabilities } from "./live2dCapabilities";

describe("Live2D 能力探测与命中区归类（L1）", () => {
  it("probes both Cubism 4/5 standard parameter IDs and legacy PARAM_* aliases", () => {
    const legacyIds = new Set([
      "PARAM_ANGLE_X",
      "PARAM_ANGLE_Y",
      "PARAM_EYE_L_OPEN",
      "PARAM_CHEEK",
      "PARAM_MOUTH_OPEN_Y",
    ]);
    const caps = probeLive2DCapabilities(
      { getParameterIndex: (id) => (legacyIds.has(id) ? 1 : -1) },
      { expressionNames: ["happy", "shy"], motionGroups: ["Idle", "TapBody"] },
    );
    expect(caps.paramMap.ParamAngleX).toBe("PARAM_ANGLE_X");
    expect(caps.paramMap.ParamCheek).toBe("PARAM_CHEEK");
    expect(caps.hasCheek).toBe(true);
    expect(caps.hasVowelMouth).toBe(false);
    expect(caps.expressionNames).toEqual(["happy", "shy"]);
    expect(caps.motionGroups).toEqual(["Idle", "TapBody"]);
  });

  it("prioritizes explicit Face/Hair HitAreas, splits generic Head into crown/face, and falls back to anatomical ratio", () => {
    expect(classifyLive2DHitZone(["Head"], 0.08, "ambient")).toBe("Head");
    expect(classifyLive2DHitZone(["Head"], 0.18, "ambient")).toBe("Face");
    expect(classifyLive2DHitZone(["Hair"], 0.3, "ambient")).toBe("Head");
    expect(classifyLive2DHitZone(["FaceCheek"], 0.7, "ambient")).toBe("Face");
    // 泛化 Body HitArea（如 Hiyori 全身）按头顶 / 脸颊 / 身体解剖比例切分
    expect(classifyLive2DHitZone(["Body"], 0.08, "ambient")).toBe("Head");
    expect(classifyLive2DHitZone(["Body"], 0.18, "ambient")).toBe("Face");
    expect(classifyLive2DHitZone(["Body"], 0.55, "ambient")).toBe("Body");
    expect(classifyLive2DHitZone([], 0.15, "companion")).toBe("Head");
    expect(classifyLive2DHitZone([], 0.34, "companion")).toBe("Face");
    expect(classifyLive2DHitZone([], 0.7, "companion")).toBe("Body");
  });
});
