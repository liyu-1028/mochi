import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { startFocusMonitor, type FocusSample } from "./focusGuard";

const off = { fullscreen: false, typing: false, meeting: false };
const unknown: FocusSample = { fullscreen: null, typing: null, meeting: null, protected: false };
const clear = { active: false, edge: false, protected: false };

describe("focus monitor", () => {
  beforeEach(() => vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "performance"] }));
  afterEach(() => vi.useRealTimers());

  it("does not sample when all permissions are off", () => {
    const read = vi.fn();
    startFocusMonitor(off, read, vi.fn());
    expect(read).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("holds fast input for six seconds, ignoring unrequested signals", async () => {
    const report = vi.fn();
    const read = vi
      .fn()
      .mockResolvedValueOnce({ ...unknown, typing: true })
      .mockResolvedValue({ ...unknown, meeting: true, fullscreen: true });
    const stop = startFocusMonitor({ ...off, typing: true }, read, report);
    await vi.advanceTimersByTimeAsync(5999);
    expect(report.mock.calls).toEqual([[{ ...clear, active: true }]]);
    await vi.advanceTimersByTimeAsync(1);
    expect(report).toHaveBeenLastCalledWith(clear);
    stop?.();
    expect(read).toHaveBeenLastCalledWith(off);
  });

  it("keeps the character still during meetings and secure input, and drops unknown state", async () => {
    const report = vi.fn();
    const read = vi
      .fn()
      .mockResolvedValueOnce({ ...unknown, fullscreen: true })
      .mockResolvedValueOnce({ ...unknown, fullscreen: true, meeting: true })
      .mockResolvedValueOnce({ ...unknown, protected: true })
      .mockRejectedValueOnce(new Error("unavailable"))
      .mockResolvedValue(unknown);
    const stop = startFocusMonitor({ ...off, fullscreen: true, meeting: true }, read, report);
    await vi.advanceTimersByTimeAsync(1500);
    expect(report.mock.calls.map(([state]) => state)).toEqual([
      { ...clear, active: true, edge: true },
      { ...clear, active: true },
      { ...clear, active: true, protected: true },
      clear,
    ]);
    stop?.();
  });

  it("ignores late reads after revocation and never overlaps polls", async () => {
    const report = vi.fn();
    let resolve!: (sample: FocusSample) => void;
    const pending = new Promise<FocusSample>((done) => {
      resolve = done;
    });
    const read = vi.fn().mockReturnValueOnce(pending).mockResolvedValue(unknown);
    const stop = startFocusMonitor({ ...off, fullscreen: true }, read, report);
    await vi.advanceTimersByTimeAsync(2000);
    expect(read).toHaveBeenCalledTimes(1);
    stop?.();
    resolve({ ...unknown, fullscreen: true });
    await vi.advanceTimersByTimeAsync(5000);
    expect(report.mock.calls).toEqual([[clear]]);
    expect(read).toHaveBeenCalledTimes(2);
    expect(read).toHaveBeenLastCalledWith(off);
  });
});
