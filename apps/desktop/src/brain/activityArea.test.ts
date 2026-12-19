import { describe, expect, it } from "vitest";
import { boundedDestination, defaultAutonomy, validSettings } from "./activityArea";

const work = { position: { x: -1920, y: 40 }, size: { width: 1920, height: 1040 } };
const start = { x: -1300, y: 400 };
const size = { width: 480, height: 600 };
const prefs = { ...defaultAutonomy, roam: true, left: 25, top: 10, right: 90, bottom: 95 };

describe("physical desktop limits", () => {
  it("keeps the entire window inside the selected area on a negative-origin monitor", () => {
    expect(boundedDestination(prefs, work, size, start, { x: 500, y: 4000 })).toEqual({
      x: -672,
      y: 428,
    });
    expect(boundedDestination(prefs, work, size, start, { x: -3000, y: -50 })).toEqual({
      x: -1440,
      y: 144,
    });
  });

  it("stays put when disabled, too large, or manually positioned outside", () => {
    expect(boundedDestination(defaultAutonomy, work, size, start, start)).toBeNull();
    expect(boundedDestination(prefs, work, work.size, start, start)).toBeNull();
    expect(boundedDestination(prefs, work, size, work.position, start)).toBeNull();
    expect(validSettings({ ...prefs, left: 95 })).toBe(false);
    expect(validSettings({ ...prefs, top: NaN })).toBe(false);
    expect(validSettings({ ...prefs, bottom: 101 })).toBe(false);
  });
});
