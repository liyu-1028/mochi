import { useCallback, useEffect, useRef, type RefObject } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import type { MotionEntry } from "../api/motionsClient";
import { submitCue, type DirectorContext, type DirectorState } from "../character/actionDirector";
import { buildCue } from "../character/reflexRules";
import { isIdleMotion } from "../character/vrm/motions";
import { getCursor } from "../passthrough/cursorTracker";
import { useSettings } from "../store/settings";
import { moveWithinArea } from "./roaming";
import { focusGuard } from "./focusGuard";
import { UtilityAI, type Goal } from "./utilityAI";

const gestures = {
  observe: [4, 18, 9, 3, 0, 0],
  approach: [5, 0, 10, 2, 8, 9],
  roam: [0, 10, 0, 3, 6, 6],
  welcome: [-5, 0, -6, -2, 8, 49],
} as const;

function goalCue(goal: keyof typeof gestures, now: number) {
  const [pitch, yaw, tilt, lean, leftArm, rightArm] = gestures[goal];
  const durationMs = goal === "observe" ? 2200 : 1700;
  const cue = buildCue(`autonomy_${goal}`, {
    source: "autonomy",
    channel: "body",
    priority: 15,
    ttlMs: 300,
    durationMs,
    now,
  });
  cue.pose = { pitch, yaw, tilt, lean, leftArm, rightArm, durationMs };
  cue.interruptPolicy = "ignore";
  return cue;
}

export function useAutonomy(
  ready: boolean,
  blocked: boolean,
  director: RefObject<DirectorState>,
  context: RefObject<DirectorContext>,
  motions: RefObject<Map<string, MotionEntry>>,
) {
  const prefs = useSettings((state) => state.autonomy);
  const paused = useRef(blocked);
  paused.current = blocked;
  const goal = useRef<Goal>("quiet");
  const interrupted = useRef(false);

  useEffect(() => {
    if (!ready || !prefs.enabled) return;
    const brain = new UtilityAI(Date.now(), new Date().getHours());
    const native = isTauri();
    let alive = true;
    let sampling = false;
    let lastCursor = getCursor();
    let lastInteraction = 0;
    let interacted = false;
    const body = director.current.channels.body;
    const busy = (edging = false) => {
      const ctx = context.current;
      return (
        !alive ||
        (!edging && focusGuard.getState().active) ||
        document.hidden ||
        paused.current ||
        ctx.state !== "idle" ||
        ctx.dragging ||
        ctx.speaking ||
        ctx.decorationsPaused ||
        Date.now() - lastInteraction < 3000 ||
        (body.active !== null && body.active.cue.source !== "autonomy") ||
        director.current.channels.face.active !== null
      );
    };
    const onFocus = focusGuard.subscribe((state, previous) => {
      if (!state.active) return;
      interrupted.current = true;
      goal.current = "quiet";
      if (body.active?.cue.source === "autonomy") body.active = null;
      if (native && prefs.roam && prefs.fullscreen && state.edge && !previous.active) {
        void moveWithinArea(prefs, "edge", () => focusGuard.getState().edge && !busy(true)).catch(
          () => undefined,
        );
      }
    });
    const interrupt = () => {
      lastInteraction = Date.now();
      interacted = true;
      goal.current = "quiet";
      if (body.active?.cue.source === "autonomy") body.active = null;
    };
    const tick = async () => {
      if (!alive || sampling) return;
      sampling = true;
      try {
        const idleMs =
          native && prefs.idle && !document.hidden && !focusGuard.getState().protected
            ? await invoke<number | null>("system_idle_ms").catch(() => null)
            : null;
        if (!alive) return;
        const cursor = getCursor();
        const novelty =
          cursor.fresh &&
          lastCursor.fresh &&
          Math.hypot(cursor.x - lastCursor.x, cursor.y - lastCursor.y) > 120;
        lastCursor = cursor;
        const candidates = [...motions.current.values()].filter(isIdleMotion);
        const now = Date.now();
        const focused = busy() || interrupted.current;
        interrupted.current = false;
        const change = brain.step({
          now,
          hour: new Date(now).getHours(),
          focused,
          idleMs,
          novelty,
          interacted,
          canRoam: native && prefs.roam,
          hasMotion: candidates.length > 0,
        });
        interacted = false;
        goal.current = brain.goal;
        if (import.meta.env.DEV) {
          const info = { goal: brain.goal, needs: brain.needs, scores: brain.scores };
          (window as unknown as Record<string, unknown>).__mochiBrain = info;
        }
        if (focused || !change || change === "quiet" || change === "nap") return;
        if (change === "play") {
          const motion = candidates[Math.floor(Math.random() * candidates.length)];
          if (!motion) return;
          const cue = buildCue(motion.id, {
            source: "autonomy",
            channel: "body",
            priority: 15,
            ttlMs: 300,
            durationMs: motion.durationMs,
            now,
          });
          cue.cooldownMs = motion.cooldownMs;
          cue.interruptPolicy = "ignore";
          submitCue(director.current, cue, context.current, now);
          return;
        }
        const cue = goalCue(change, now);
        const verdict = submitCue(director.current, cue, context.current, now);
        if (
          native &&
          prefs.roam &&
          verdict.accepted &&
          (change === "approach" || change === "roam")
        ) {
          void moveWithinArea(prefs, change, () => !busy() && goal.current === change).catch(
            () => undefined,
          );
        }
      } finally {
        sampling = false;
      }
    };
    window.addEventListener("pointerdown", interrupt, true);
    window.addEventListener("keydown", interrupt, true);
    const timer = window.setInterval(() => void tick(), 1000);
    return () => {
      alive = false;
      onFocus();
      window.clearInterval(timer);
      window.removeEventListener("pointerdown", interrupt, true);
      window.removeEventListener("keydown", interrupt, true);
      if (body.active?.cue.source === "autonomy") body.active = null;
      goal.current = "quiet";
      if (import.meta.env.DEV) delete (window as unknown as Record<string, unknown>).__mochiBrain;
    };
  }, [ready, prefs, director, context, motions]);

  return useCallback(() => {
    const ctx = context.current;
    const body = director.current.channels.body;
    if (
      paused.current ||
      ctx.focused ||
      ctx.state !== "idle" ||
      ctx.dragging ||
      ctx.speaking ||
      ctx.decorationsPaused ||
      director.current.channels.face.active !== null ||
      (body.active && body.active.cue.source !== "autonomy")
    ) {
      interrupted.current = true;
      if (body.active?.cue.source === "autonomy") body.active = null;
      goal.current = "quiet";
    }
    return goal.current;
  }, [context, director]);
}
