import {
  currentMonitor,
  cursorPosition,
  getCurrentWindow,
  PhysicalPosition,
} from "@tauri-apps/api/window";
import { invoke } from "@tauri-apps/api/core";
import { boundedDestination, type AutonomySettings, type Point } from "./activityArea";
import { planAroundWindow, type Bounds } from "./space";

function readForeground({ enabled, roam, geometry }: AutonomySettings) {
  return invoke<Bounds | null>("foreground_bounds", { enabled, roam, geometry });
}

export async function moveWithinArea(
  prefs: AutonomySettings,
  goal: "roam" | "approach" | "edge",
  allowed: () => boolean,
  readBounds = readForeground,
) {
  if (!prefs.enabled || !prefs.roam || (goal === "edge" && !prefs.fullscreen) || !allowed()) return;
  const win = getCurrentWindow();
  const [monitor, size, start] = await Promise.all([
    currentMonitor(),
    win.outerSize(),
    win.outerPosition(),
  ]);
  if (!monitor || !allowed()) return;
  const scale = monitor.scaleFactor;
  const step = Number.isInteger(scale) && scale > 1 ? scale : 1;
  const work = monitor.workArea;
  const bound = (point: Point) => boundedDestination(prefs, work, size, start, point, step);
  if (!bound(start)) return;
  let desired;
  if (goal === "edge") {
    const midpoint = work.position.x + (work.size.width * (prefs.left + prefs.right)) / 200;
    const left = start.x + size.width / 2 <= midpoint;
    desired = { x: work.position.x + (left ? 0 : work.size.width), y: start.y };
  } else {
    const cursor = goal === "approach" ? await cursorPosition() : null;
    const angle = Math.random() * Math.PI * 2;
    const dx = cursor ? cursor.x - start.x - size.width / 2 : Math.cos(angle) * 110 * scale;
    const dy = cursor ? cursor.y - start.y - size.height / 2 : Math.sin(angle) * 70 * scale;
    const distance = Math.hypot(dx, dy);
    const gap = cursor ? Math.max(size.width, size.height) / 2 + 50 * scale : 0;
    if (distance <= gap) return;
    const fraction = Math.min(distance - gap, 120 * scale) / distance;
    desired = { x: start.x + dx * fraction, y: start.y + dy * fraction };
  }
  if (!allowed()) return;
  const avoid = prefs.geometry && goal !== "edge";
  const front = avoid ? await readBounds(prefs) : null;
  if (!allowed() || (avoid && !front)) return;
  const target = front
    ? planAroundWindow(front, scale, size, start, desired, goal === "roam", bound)
    : bound(desired);
  if (!target || (target.x === start.x && target.y === start.y)) return;
  let previous = start;
  const began = performance.now();
  let checked = began;
  while (allowed()) {
    await new Promise((resolve) => window.setTimeout(resolve, 40));
    if (!allowed()) return;
    const now = performance.now();
    const phase = Math.min(1, (now - began) / 1400);
    if (front && (now - checked >= 200 || phase === 1)) {
      const next = await readBounds(prefs);
      if (
        !allowed() ||
        !next ||
        next.x !== front.x ||
        next.y !== front.y ||
        next.width !== front.width ||
        next.height !== front.height
      )
        return;
      checked = now;
    }
    const [display, actual, currentSize] = await Promise.all([
      currentMonitor(),
      win.outerPosition(),
      win.outerSize(),
    ]);
    if (
      !display ||
      display.position.x !== monitor.position.x ||
      display.position.y !== monitor.position.y ||
      display.size.width !== monitor.size.width ||
      display.size.height !== monitor.size.height ||
      display.scaleFactor !== scale ||
      currentSize.width !== size.width ||
      currentSize.height !== size.height ||
      Math.abs(actual.x - previous.x) > 1 ||
      Math.abs(actual.y - previous.y) > 1
    )
      return;
    const progress = phase * phase * (3 - 2 * phase);
    const point = boundedDestination(
      prefs,
      display.workArea,
      currentSize,
      actual,
      {
        x: start.x + (target.x - start.x) * progress,
        y: start.y + (target.y - start.y) * progress,
      },
      step,
    );
    if (!point || !allowed()) return;
    previous = new PhysicalPosition(point.x, point.y);
    await win.setPosition(previous);
    if (phase === 1) return;
  }
}
