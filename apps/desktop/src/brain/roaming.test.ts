import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defaultAutonomy } from "./activityArea";
import { moveWithinArea } from "./roaming";

const native = vi.hoisted(() => ({
  monitor: vi.fn(),
  outerPosition: vi.fn(),
  outerSize: vi.fn(),
  setPosition: vi.fn(),
}));
vi.mock("@tauri-apps/api/window", () => ({
  currentMonitor: native.monitor,
  getCurrentWindow: () => native,
  cursorPosition: () => ({ x: 1200, y: 400 }),
  PhysicalPosition: class {
    constructor(
      public x: number,
      public y: number,
    ) {}
  },
}));

const prefs = { ...defaultAutonomy, roam: true, right: 50 };
const start = { x: 300, y: 200 };

describe("roaming in native screen coordinates", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["performance", "setTimeout", "clearTimeout"] });
    vi.stubGlobal("window", globalThis);
    native.monitor.mockResolvedValue({
      scaleFactor: 2,
      position: { x: 0, y: 0 },
      size: { width: 1600, height: 1280 },
      workArea: { position: { x: 0, y: 0 }, size: { width: 1600, height: 1200 } },
    });
    native.outerPosition.mockResolvedValue(start);
    native.outerSize.mockResolvedValue({ width: 400, height: 400 });
    native.setPosition.mockImplementation((point) => {
      native.outerPosition.mockResolvedValue(point);
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.resetAllMocks();
  });

  it("never reads display geometry without the opt-in", async () => {
    await moveWithinArea(defaultAutonomy, "approach", () => true);
    expect(native.monitor).not.toHaveBeenCalled();
  });

  it("only moves to the nearest permitted edge with both permissions", async () => {
    await moveWithinArea(prefs, "edge", () => true);
    expect(native.setPosition).not.toHaveBeenCalled();
    const task = moveWithinArea({ ...prefs, fullscreen: true }, "edge", () => true);
    await vi.advanceTimersByTimeAsync(1600);
    await task;
    expect(native.setPosition).toHaveBeenLastCalledWith({ x: 400, y: 200 });
    const back = moveWithinArea(
      { ...prefs, fullscreen: true, left: 10, right: 100 },
      "edge",
      () => true,
    );
    await vi.advanceTimersByTimeAsync(1600);
    await back;
    expect(native.setPosition).toHaveBeenLastCalledWith({ x: 160, y: 200 });
  });

  it("approaches the cursor smoothly without crossing the right boundary", async () => {
    const task = moveWithinArea(prefs, "approach", () => true);
    await vi.advanceTimersByTimeAsync(1600);
    await task;
    expect(native.setPosition.mock.calls.length).toBeGreaterThan(5);
    for (const [point] of native.setPosition.mock.calls) {
      expect(point.x).toBeGreaterThanOrEqual(start.x);
      expect(point.x + 400).toBeLessThanOrEqual(800);
    }
    expect(native.setPosition).toHaveBeenLastCalledWith({ x: 400, y: 200 });
  });

  it("does not ask for front window bounds without permission or during fullscreen retreat", async () => {
    const read = vi.fn();
    const task = moveWithinArea(prefs, "approach", () => true, read);
    await vi.advanceTimersByTimeAsync(1600);
    await task;
    await moveWithinArea({ ...prefs, geometry: true, fullscreen: true }, "edge", () => true, read);
    expect(read).not.toHaveBeenCalled();
  });

  it("does not start a move when front window data is unavailable", async () => {
    const read = vi.fn().mockResolvedValue(null);
    await moveWithinArea({ ...prefs, geometry: true }, "roam", () => true, read);
    expect(read).toHaveBeenCalledOnce();
    expect(native.setPosition).not.toHaveBeenCalled();
  });

  it.each(["moved", "closed", "revoked"])(
    "abandons a landing if the window is %s",
    async (reason) => {
      const front = { x: 120, y: 300, width: 300, height: 200 };
      let allowed = true;
      const read = vi
        .fn()
        .mockResolvedValueOnce(front)
        .mockImplementation(async () => {
          if (reason === "revoked") allowed = false;
          return reason === "closed" ? null : { ...front, x: reason === "moved" ? 100 : front.x };
        });
      const task = moveWithinArea({ ...prefs, geometry: true }, "roam", () => allowed, read);
      await vi.advanceTimersByTimeAsync(180);
      const frames = native.setPosition.mock.calls.length;
      expect(frames).toBeGreaterThan(0);
      await vi.advanceTimersByTimeAsync(1500);
      await task;
      expect(read).toHaveBeenCalledTimes(2);
      expect(native.setPosition).toHaveBeenCalledTimes(frames);
    },
  );

  it("tolerates work area fluctuations while rounding inward to Retina points", async () => {
    const task = moveWithinArea({ ...prefs, fullscreen: true }, "edge", () => true);
    await vi.advanceTimersByTimeAsync(100);
    native.monitor.mockResolvedValue({
      scaleFactor: 2,
      position: { x: 0, y: 0 },
      size: { width: 1600, height: 1280 },
      workArea: { position: { x: 0, y: 0 }, size: { width: 1598, height: 1202 } },
    });
    await vi.advanceTimersByTimeAsync(1600);
    await task;
    expect(native.setPosition).toHaveBeenLastCalledWith({ x: 398, y: 200 });
  });

  it.each(["manual", "revoked", "disconnected"])(
    "stops on %s without snapping back",
    async (reason) => {
      let allowed = true;
      const task = moveWithinArea(prefs, "approach", () => allowed);
      await vi.advanceTimersByTimeAsync(320);
      const count = native.setPosition.mock.calls.length;
      expect(count).toBeGreaterThan(0);
      if (reason === "manual") native.outerPosition.mockResolvedValue({ x: 30, y: 50 });
      if (reason === "revoked") allowed = false;
      if (reason === "disconnected") native.monitor.mockResolvedValue(null);
      await vi.advanceTimersByTimeAsync(1600);
      await task;
      expect(native.setPosition).toHaveBeenCalledTimes(count);
    },
  );
});
