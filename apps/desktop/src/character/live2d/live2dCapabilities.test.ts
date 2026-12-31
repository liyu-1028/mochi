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

  it("prioritizes explicit Head/Face HitAreas and falls back to anatomical ratio for generic Body", () => {
    expect(classifyLive2DHitZone(["Head"], 0.6, "ambient")).toBe("Head");
    expect(classifyLive2DHitZone(["FaceCheek"], 0.7, "ambient")).toBe("Face");
    // 泛化 Body HitArea 按全身/特写比例切分
    expect(classifyLive2DHitZone(["Body"], 0.12, "ambient")).toBe("Head");
    expect(classifyLive2DHitZone(["Body"], 0.25, "ambient")).toBe("Face");
    expect(classifyLive2DHitZone(["Body"], 0.55, "ambient")).toBe("Body");
    expect(classifyLive2DHitZone([], 0.4, "companion")).toBe("Face");
  });
});
