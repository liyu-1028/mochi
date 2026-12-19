import { useEffect } from "react";
import { createStore } from "zustand/vanilla";
import { isTauri, invoke } from "@tauri-apps/api/core";
import { useSettings } from "../store/settings";
import type { AutonomySettings } from "./activityArea";

type Permissions = Pick<AutonomySettings, "fullscreen" | "typing" | "meeting">;
export interface FocusSample {
  fullscreen: boolean | null;
  typing: boolean | null;
  meeting: boolean | null;
  protected: boolean;
}

const disabled = { fullscreen: false, typing: false, meeting: false };
const clear = { active: false, edge: false, protected: false };
export const focusGuard = createStore(() => clear);

export function startFocusMonitor(
  permissions: Permissions,
  read: (flags: Permissions) => Promise<FocusSample>,
  onChange: (state: typeof clear) => void,
) {
  if (!permissions.fullscreen && !permissions.typing && !permissions.meeting) return;
  let alive = true;
  let previous = clear;
  let typingUntil = 0;
  let pending = false;
  const poll = async () => {
    if (pending || !alive) return;
    pending = true;
    const sample = await read(permissions).catch(() => null);
    pending = false;
    if (!alive) return;
    const now = performance.now();
    if (sample?.typing && permissions.typing) typingUntil = now + 6000;
    const protectedInput = sample?.protected === true;
    const fullscreen = permissions.fullscreen && sample?.fullscreen === true;
    const meeting = permissions.meeting && sample?.meeting === true;
    const quiet = protectedInput || meeting || now < typingUntil;
    const next = {
      active: quiet || fullscreen,
      edge: fullscreen && !quiet,
      protected: protectedInput,
    };
    if (
      previous.active !== next.active ||
      previous.edge !== next.edge ||
      previous.protected !== next.protected
    ) {
      previous = next;
      onChange(next);
    }
  };
  void poll();
  const timer = setInterval(() => void poll(), 500);
  return () => {
    alive = false;
    clearInterval(timer);
    onChange(clear);
    void read(disabled).catch(() => undefined);
  };
}

export function useFocusGuard(connected: boolean, report: (active: boolean) => void) {
  const { enabled, fullscreen, typing, meeting } = useSettings((state) => state.autonomy);
  useEffect(() => {
    if (!enabled || !isTauri()) return;
    return startFocusMonitor(
      { fullscreen, typing, meeting },
      (permissions) => invoke<FocusSample>("sample_focus", { permissions }),
      (state) => focusGuard.setState(state),
    );
  }, [enabled, fullscreen, typing, meeting]);

  useEffect(() => {
    if (!connected) return;
    if (focusGuard.getState().active) report(true);
    return focusGuard.subscribe((state, previous) => {
      if (state.active !== previous.active) report(state.active);
    });
  }, [connected, report]);
}
