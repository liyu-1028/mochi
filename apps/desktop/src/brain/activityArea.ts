export interface AutonomySettings {
  enabled: boolean;
  idle: boolean;
  fullscreen: boolean;
  typing: boolean;
  meeting: boolean;
  geometry: boolean;
  roam: boolean;
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export const defaultAutonomy: AutonomySettings = {
  enabled: true,
  idle: false,
  fullscreen: false,
  typing: false,
  meeting: false,
  geometry: false,
  roam: false,
  left: 0,
  top: 0,
  right: 100,
  bottom: 100,
};

export function validSettings(value: AutonomySettings | undefined): value is AutonomySettings {
  if (!value) return false;
  const { left, right, top, bottom, enabled, roam, idle } = value;
  return (
    [enabled, roam, idle, value.fullscreen, value.typing, value.meeting, value.geometry].every(
      (flag) => typeof flag === "boolean",
    ) &&
    [left, right, top, bottom].every(Number.isInteger) &&
    left >= 0 &&
    left < right &&
    right <= 100 &&
    top >= 0 &&
    top < bottom &&
    bottom <= 100
  );
}

export interface Point {
  x: number;
  y: number;
}

export interface Size {
  width: number;
  height: number;
}

export function boundedDestination(
  prefs: AutonomySettings,
  work: { position: Point; size: Size },
  size: Size,
  start: Point,
  desired: Point,
  step = 1,
) {
  if (!validSettings(prefs) || !prefs.enabled || !prefs.roam) return null;
  if (!(size.width > 0 && size.height > 0)) return null;
  const lower = (value: number) => Math.ceil(value / step) * step;
  const upper = (value: number) => Math.floor(value / step) * step;
  const nearest = (value: number) => Math.round(value / step) * step;
  const left = lower(work.position.x + (work.size.width * prefs.left) / 100);
  const top = lower(work.position.y + (work.size.height * prefs.top) / 100);
  const right = upper(work.position.x + (work.size.width * prefs.right) / 100 - size.width);
  const bottom = upper(work.position.y + (work.size.height * prefs.bottom) / 100 - size.height);
  if (![left, top, right, bottom, desired.x, desired.y].every(Number.isFinite)) return null;
  if (!(left <= start.x && start.x <= right && top <= start.y && start.y <= bottom)) return null;
  return {
    x: Math.max(left, Math.min(right, nearest(desired.x))),
    y: Math.max(top, Math.min(bottom, nearest(desired.y))),
  };
}
