import { describe, expect, it } from "vitest";
import { boundedDestination, defaultAutonomy, type Point } from "./activityArea";
import { planAroundWindow, type Bounds } from "./space";

const work = { position: { x: -2400, y: 40 }, size: { width: 2400, height: 1560 } };
const size = { width: 640, height: 800 };
const prefs = { ...defaultAutonomy, roam: true };
const start = { x: -1500, y: 300 };
const desired = { x: -1300, y: 500 };
const front = { x: -740, y: 450, width: 460, height: 350 };

function plan(window: Bounds, from = start, perch = true, to = desired) {
  const bound = (point: Point) => boundedDestination(prefs, work, size, from, point, 2);
  return planAroundWindow(window, 2, size, from, to, perch, bound);
}

describe("window-aware movement", () => {
  it("aligns feet with a Retina edge, rounded away from the obstacle", () => {
    expect(plan(front)).toEqual({ x: start.x, y: 216 });
    expect(plan({ ...front, y: 450.5 })).toEqual({ x: start.x, y: 216 });
  });

  it("stays outside on a diagonal approach from the left", () => {
    const from = { x: -2300, y: 360 };
    expect(plan(front, from, false)).toEqual({ x: -2120, y: 500 });
  });

  it("does not constrain vertical travel alongside a distant window", () => {
    expect(plan({ ...front, x: 100 }, { ...start, y: 100 })).toEqual(desired);
  });

  it("keeps feet clear when moving along the top edge", () => {
    expect(plan(front, { x: start.x, y: 216 })).toEqual({ x: desired.x, y: 216 });
  });

  it("does not cross from below to reach a perch", () => {
    expect(plan({ ...front, y: 180, height: 110 }, { x: -1500, y: 720 })).toEqual({
      x: -1300,
      y: 580,
    });
  });

  it("exits to the nearest available side if the top is just out of bounds", () => {
    expect(plan({ ...front, y: 361 })).toEqual({ x: -2120, y: start.y });
  });

  it("stays put if no exit fits or bounds are invalid", () => {
    expect(plan({ x: -1200, y: 20, width: 1200, height: 780 })).toBeNull();
    expect(plan({ ...front, width: NaN })).toBeNull();
    expect(plan({ ...front, x: Infinity })).toBeNull();
    expect(plan({ ...front, height: -1 })).toBeNull();
  });
});
