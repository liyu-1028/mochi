import { describe, expect, it } from "vitest";
import { computeAmbientAtmosphere, resolveCircadianPhase } from "./ambientLighting";

describe("昼夜与情绪陪伴氛围光（L2）", () => {
  it("classifies 24 hours cleanly into dawn, day, dusk, and night", () => {
    expect(resolveCircadianPhase(6)).toBe("dawn");
    expect(resolveCircadianPhase(13)).toBe("day");
    expect(resolveCircadianPhase(19)).toBe("dusk");
    expect(resolveCircadianPhase(23)).toBe("night");
    expect(resolveCircadianPhase(2)).toBe("night");
  });

  it("modulates indicator dot and rim border for happy, tired, and annoyed states", () => {
    const happy = computeAmbientAtmosphere(14, { p: 0.6, a: 0.3, d: 0.1 }, "none");
    const tired = computeAmbientAtmosphere(23, { p: -0.1, a: -0.5, d: -0.2 }, "tired");
    const annoyed = computeAmbientAtmosphere(19, { p: -0.5, a: 0.4, d: 0.3 }, "annoyed");

    expect(happy.phase).toBe("day");
    expect(tired.phase).toBe("night");
    expect(annoyed.phase).toBe("dusk");
    expect(happy.dotColor).not.toBe(tired.dotColor);
    expect(annoyed.dotColor).not.toBe(happy.dotColor);
  });
});
