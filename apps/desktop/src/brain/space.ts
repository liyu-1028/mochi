import { DOCK_HEIGHT, GAP, PAD } from "../layout/characterLayout";
import type { Point, Size } from "./activityArea";

export type Bounds = Point & Size;

// CoreGraphics uses points. Tauri moves the outer window in physical pixels.
// The transparent dock stays inside the activity area but below the model's feet.
export function planAroundWindow(
  front: Bounds,
  scale: number,
  size: Size,
  start: Point,
  desired: Point,
  perch: boolean,
  bound: (point: Point) => Point | null,
): Point | null {
  const feet = size.height - (DOCK_HEIGHT + GAP + PAD) * scale;
  if (!(front.width > 0 && front.height > 0 && feet > 0 && scale > 0)) return null;
  // Expand the obstacle so that only the top-left corner needs to be tested.
  const left = front.x * scale - size.width;
  const right = (front.x + front.width) * scale;
  const above = front.y * scale - feet;
  const below = (front.y + front.height) * scale;
  if (![left, right, above, below].every(Number.isFinite)) return null;

  const top = Math.floor(above / scale) * scale;
  const center = start.x + size.width / 2;
  const overWindow = center >= front.x * scale && center <= right;
  const landing = bound({ x: start.x, y: top });
  const canLand = landing && landing.y === top && overWindow;
  if (
    perch &&
    canLand &&
    start.y !== top &&
    start.y < below &&
    Math.abs(start.y - top) <= 120 * scale
  )
    return landing;

  // Keep both endpoints on the same side. Every interpolated point then
  // clears the window, even if a frame is skipped or the move is diagonal.
  const next = bound(desired);
  if (!next) return null;
  if (
    Math.max(start.x, next.x) <= left ||
    Math.min(start.x, next.x) >= right ||
    Math.max(start.y, next.y) <= above ||
    Math.min(start.y, next.y) >= below
  )
    return next;
  if (start.y <= above) return bound({ ...desired, y: Math.min(desired.y, top) });
  if (start.y >= below)
    return bound({ ...desired, y: Math.max(desired.y, Math.ceil(below / scale) * scale) });
  if (start.x <= left)
    return bound({ ...desired, x: Math.min(desired.x, Math.floor(left / scale) * scale) });
  if (start.x >= right)
    return bound({ ...desired, x: Math.max(desired.x, Math.ceil(right / scale) * scale) });

  // A newly opened window already overlaps the character. Exit along one
  // axis, discarding any exit that the user's boundaries make unreachable.
  const exits = [
    landing,
    bound({ x: start.x, y: Math.ceil(below / scale) * scale }),
    bound({ x: Math.floor(left / scale) * scale, y: start.y }),
    bound({ x: Math.ceil(right / scale) * scale, y: start.y }),
  ];
  const distance = (p: Point) => Math.hypot(p.x - start.x, p.y - start.y);
  const clear = (p: Point | null): p is Point =>
    !!p && (p.x <= left || p.x >= right || p.y <= above || p.y >= below);
  return exits.filter(clear).sort((a, b) => distance(a) - distance(b))[0] ?? null;
}
