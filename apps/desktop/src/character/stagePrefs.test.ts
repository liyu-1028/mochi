import { describe, expect, it } from "vitest";
import { loadStagePrefs } from "./stagePrefs";

describe("stagePrefs 默认陪伴开关", () => {
  it("无持久化数据时默认开启重逢打招呼、久坐与深夜关怀", () => {
    const prefs = loadStagePrefs();
    expect(prefs.live2dSample).toBe("Hiyori");
    expect(prefs.reunionGreetingEnabled).toBe(true);
    expect(prefs.workCareEnabled).toBe(true);
    expect(prefs.lateNightCareEnabled).toBe(true);
  });
});
