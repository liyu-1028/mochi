import { describe, expect, it } from "vitest";
import { PhysicalPosition } from "@tauri-apps/api/dpi";
import { isCuePose } from "@mochi/protocol";
import { fileDragStep, fileReaction } from "./fileReflex";

const rect = { left: 8, top: 8, width: 304, height: 336 };
const position = new PhysicalPosition(320, 352);
const hit = () => true;

describe("file anticipation", () => {
  it("uses logical coordinates, fires only once and releases gaze on leave", () => {
    const over = { type: "over" as const, position };
    expect(fileDragStep(false, over, rect, 2, hit)).toEqual({
      point: { x: 160, y: 176 },
      reaction: "expect",
    });
    expect(fileDragStep(true, over, rect, 2, hit).reaction).toBeNull();
    expect(fileDragStep(true, over, rect, 1, hit).reaction).toBe("withdraw");
    expect(fileDragStep(true, { type: "leave" }, rect, 2, hit).point).toBeNull();
    expect(fileDragStep(false, { type: "leave" }, rect, 2, hit).reaction).toBeNull();
  });

  it.each([
    ["screenshot.PNG", "image"],
    ["notes.pdf", "document"],
    ["error.log", "code"],
    ["bundle.zip", "other"],
  ])("only reacts to %s on a direct hit without retaining paths", (path, kind) => {
    const drop = { type: "drop" as const, position, paths: [path] };
    expect(fileDragStep(true, drop, rect, 2, () => false).reaction).toBe("withdraw");
    const { reaction } = fileDragStep(true, drop, rect, 2, hit);
    expect(reaction).toBe(kind);
    if (!reaction) throw new Error("missing reaction");
    const cue = fileReaction(reaction, 42);
    expect(isCuePose(cue.pose)).toBe(true);
    expect(JSON.stringify(cue)).not.toContain(path);
  });
});
