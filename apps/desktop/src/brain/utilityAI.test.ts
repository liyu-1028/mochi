import { describe, expect, it } from "vitest";
import { UtilityAI, type Perception, updateNeeds } from "./utilityAI";

const sample = (now: number, overrides: Partial<Perception> = {}): Perception => ({
  now,
  hour: 13,
  focused: false,
  idleMs: null,
  interacted: false,
  novelty: false,
  canRoam: false,
  hasMotion: false,
  ...overrides,
});

describe("local goal selection", () => {
  it("replays the same decisions, and never roams without permission", () => {
    const replay = (canRoam: boolean) => {
      const brain = new UtilityAI(0, 13, () => 0);
      return Array.from({ length: 180 }, (_, index) =>
        brain.step(sample(index * 1000, { canRoam, focused: index === 30, novelty: index === 70 })),
      );
    };
    expect(replay(true)).toEqual(replay(true));
    expect(replay(true)).toContain("roam");
    expect(replay(false)).not.toContain("roam");
  });

  it("does not start a lively motion or wake every minute during a long absence", () => {
    const brain = new UtilityAI(0, 13, () => 0);
    brain.needs.curiosity = 100;
    for (let now = 300000; now < 480000; now += 10000) {
      brain.step(sample(now, { idleMs: now, canRoam: true, hasMotion: true }));
      expect(brain.goal).toBe("nap");
    }
  });

  it("prefers observation by day, sleep at night, and never replays the same goal every tick", () => {
    const day = new UtilityAI(0, 13, () => 0);
    const night = new UtilityAI(0, 1, () => 0);
    expect(day.step(sample(11000))).toBeNull();
    expect(day.step(sample(12000))).toBe("observe");
    expect(day.step(sample(13000))).toBeNull();
    expect(night.step(sample(12000, { hour: 1 }))).toBe("nap");
    expect(night.step(sample(22000, { hour: 1 }))).toBeNull();
  });

  it("drops into focus immediately without queuing reactions on release", () => {
    const brain = new UtilityAI(0, 13, () => 0);
    brain.step(sample(12000));
    expect(brain.step(sample(12001, { focused: true }))).toBe("quiet");
    expect(brain.needs.focusShield).toBe(100);
    expect(brain.step(sample(14000, { novelty: true }))).toBeNull();
    expect(brain.goal).toBe("quiet");
  });

  it("welcomes exactly once, and never infers a return from permission loss", () => {
    const brain = new UtilityAI(0, 13, () => 0);
    expect(brain.step(sample(300000, { idleMs: 300000 }))).toBe("nap");
    expect(brain.step(sample(301000, { idleMs: 0 }))).toBe("welcome");
    expect(brain.step(sample(302000, { idleMs: 0 }))).toBeNull();
    brain.step(sample(610000, { idleMs: 305000 }));
    expect(brain.step(sample(611000))).toBeNull();
    expect(brain.step(sample(612000, { idleMs: 0 }))).toBeNull();
  });

  it("selects social contact and satisfies it on a touch", () => {
    const brain = new UtilityAI(0, 13, () => 0);
    brain.needs.social = 95;
    expect(brain.step(sample(12000))).toBe("approach");
    expect(brain.step(sample(13000, { interacted: true }))).toBe("quiet");
    expect(brain.needs.social).toBeLessThan(60);
  });

  it("clamps every drive and recovers energy when sleeping", () => {
    const needs = { energy: 99, curiosity: 95, social: 0, focusShield: 0 };
    const input = sample(0, { novelty: true, interacted: true });
    expect(updateNeeds(needs, input, "nap", 30)).toEqual({
      energy: 100,
      curiosity: 100,
      social: 0,
      focusShield: 0,
    });
  });
});
