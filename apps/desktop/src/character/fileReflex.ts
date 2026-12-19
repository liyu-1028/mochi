import type { DragDropEvent } from "@tauri-apps/api/window";
import type { CuePose } from "@mochi/protocol";
import { buildCue } from "./reflexRules";
import type { StageRect } from "./gaze";
import type { DirectorCue } from "./actionDirector";

const poses = {
  expect: [8, 0, 0, 0, 21, 21],
  withdraw: [4, -4, -12, -3, 0, 0],
  image: [7, 5, 9, 3, 15, 15],
  document: [14, 0, 0, 0, 8, 8],
  code: [6, -9, 5, -2, 0, 12],
  other: [0, 6, -15, -3, 0, 0],
} as const;

function fileKind(paths: string[]): keyof typeof poses {
  if (paths.length !== 1) return "other";
  const suffix = /\.([a-z0-9]+)$/i.exec(paths[0])?.[1].toLowerCase();
  if (!suffix) return "other";
  if (["png", "jpg", "jpeg", "webp", "gif", "heic"].includes(suffix)) return "image";
  if (["pdf", "md", "doc", "docx", "txt"].includes(suffix)) return "document";
  if (["log", "py", "ts", "tsx", "js", "rs", "json"].includes(suffix)) return "code";
  return "other";
}

export function fileReaction(kind: keyof typeof poses, now: number): DirectorCue {
  const [pitch, yaw, tilt, lean, leftArm, rightArm] = poses[kind];
  const durationMs = kind === "expect" ? 1800 : 1200;
  const pose: CuePose = { durationMs, pitch, yaw, tilt, lean, leftArm, rightArm };
  const cue = buildCue(`file_${kind}`, {
    channel: "body",
    source: "reflex",
    priority: kind === "expect" ? 30 : 35,
    ttlMs: 250,
    durationMs,
    now,
  });
  return { ...cue, pose };
}

export function fileDragStep(
  pending: boolean,
  event: DragDropEvent,
  rect: StageRect,
  scale: number,
  hitTest: (clientX: number, clientY: number) => boolean,
) {
  if (event.type !== "leave" && scale > 0 && rect.width > 0 && rect.height > 0) {
    const point = { x: event.position.x / scale, y: event.position.y / scale };
    if (event.type === "drop") {
      if (event.paths.length && hitTest(point.x, point.y)) {
        return { point: null, reaction: fileKind(event.paths) };
      }
    } else {
      const distance = Math.hypot(
        point.x - rect.left - rect.width / 2,
        point.y - rect.top - rect.height / 2,
      );
      if (distance <= 200) return { point, reaction: pending ? null : ("expect" as const) };
    }
  }
  return { point: null, reaction: pending ? ("withdraw" as const) : null };
}
