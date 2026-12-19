import { describe, expect, it } from "vitest";
import { toWindowPoint } from "./cursorTracker";

describe("desktop cursor to window CSS pixels", () => {
  it.each([1, 1.25, 1.5, 2])("handles negative screen origins at scale %s", (factor) => {
    const rect = { x: -1920, y: -240, factor };
    const cursor = { x: rect.x + 160 * factor, y: rect.y + 200 * factor };
    expect(toWindowPoint(cursor, rect)).toEqual({ x: 160, y: 200 });
  });

  it("keeps fractional, out-of-window coordinates for gaze tracking", () => {
    const cursor = { x: 99, y: 1005 };
    expect(toWindowPoint(cursor, { x: 100, y: 200, factor: 2 })).toEqual({ x: -0.5, y: 402.5 });
  });
});
