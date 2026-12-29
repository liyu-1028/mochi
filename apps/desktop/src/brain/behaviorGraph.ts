/**
 * behaviorGraph —— MVL 11 项行为状态机与关键姿态映射（S3-2，设计 §5.5）。
 *
 * 每个行为显式定义进入(enter) → 循环(loop，含变体不连重复) → 退出(exit) / 被打断(interrupt)，
 * 并直连 S0 的 25 个 `MVL_KEY_POSES` 与 `PropAnchor` 书本挂点。
 */
import { MVL_KEY_POSES } from "../character/vrm/poses/mvlPoses";
import type { KeyPoseDef } from "../character/vrm/poses/types";
import type { PropId } from "../character/vrm/propAnchor";

export type BehaviorId =
  | "stand_idle"
  | "sit_idle"
  | "doze"
  | "head_tilt"
  | "read_book"
  | "petted"
  | "poked"
  | "drag_dangle"
  | "land_cushion"
  | "refuse_tired"
  | "refuse_annoyed";

export type BehaviorPhase = "enter" | "loop" | "exit" | "interrupt" | "recover";

export interface BehaviorSpec {
  id: BehaviorId;
  label: string;
  /** 最小停留时长（ms，规格 3–8 s；瞬时交互反应可更短） */
  minDwellMs: number;
  /** 离开该行为的切换成本（用于 Utility 滞回防抖） */
  switchCost: number;
  /** 是否允许被软打断抢占 */
  softInterruptible: boolean;
  /** 姿态阶段映射 */
  enterPoseId?: string;
  loopPoseIds: readonly string[];
  exitPoseId?: string;
  interruptPoseId?: string;
  /** 配套轻量 3D 挂点道具 */
  prop?: PropId;
  /** 拒绝或活动时的简短可读短语（状态面板与具身快照使用） */
  activityWord: string;
}

const POSE_BY_ID = new Map<string, KeyPoseDef>(MVL_KEY_POSES.map((p) => [p.id, p]));

export function getKeyPoseById(id: string | undefined): KeyPoseDef | null {
  if (!id) return null;
  return POSE_BY_ID.get(id) ?? null;
}

export const MVL_BEHAVIORS: Record<BehaviorId, BehaviorSpec> = {
  stand_idle: {
    id: "stand_idle",
    label: "站立待机",
    minDwellMs: 5000,
    switchCost: 2,
    softInterruptible: true,
    loopPoseIds: ["stand_idle:relaxed", "stand_idle:weight_left", "stand_idle:hands_behind"],
    activityWord: "在发呆",
  },
  sit_idle: {
    id: "sit_idle",
    label: "坐姿待机",
    minDwellMs: 7000,
    switchCost: 6,
    softInterruptible: true,
    enterPoseId: "sit_idle:enter",
    loopPoseIds: ["sit_idle:hands_lap", "sit_idle:hand_side", "sit_idle:lean_forward"],
    exitPoseId: "sit_idle:exit",
    activityWord: "坐着歇会儿",
  },
  doze: {
    id: "doze",
    label: "打盹",
    minDwellMs: 8000,
    switchCost: 8,
    softInterruptible: false,
    enterPoseId: "doze:enter",
    loopPoseIds: ["doze:loop_stand", "doze:loop_sit"],
    exitPoseId: "doze:exit",
    interruptPoseId: "doze:interrupt",
    activityWord: "在打盹",
  },
  head_tilt: {
    id: "head_tilt",
    label: "歪头观察",
    minDwellMs: 3200,
    switchCost: 1,
    softInterruptible: true,
    loopPoseIds: ["head_tilt:curious"],
    activityWord: "好奇张望",
  },
  read_book: {
    id: "read_book",
    label: "看书与翻页",
    minDwellMs: 8000,
    switchCost: 10,
    softInterruptible: false,
    enterPoseId: "read_book:enter",
    loopPoseIds: ["read_book:loop_hold", "read_book:loop_turn_page"],
    exitPoseId: "read_book:exit",
    prop: "book",
    activityWord: "在看书",
  },
  petted: {
    id: "petted",
    label: "被抚头",
    minDwellMs: 1400,
    switchCost: 0,
    softInterruptible: false,
    enterPoseId: "petted:enter",
    loopPoseIds: ["petted:loop"],
    exitPoseId: "petted:exit",
    activityWord: "正被摸头",
  },
  poked: {
    id: "poked",
    label: "被戳反应",
    minDwellMs: 900,
    switchCost: 0,
    softInterruptible: false,
    loopPoseIds: ["poked:interrupt"],
    interruptPoseId: "poked:interrupt",
    activityWord: "被戳了一下",
  },
  drag_dangle: {
    id: "drag_dangle",
    label: "被拖拽悬垂",
    minDwellMs: 250,
    switchCost: 0,
    softInterruptible: false,
    loopPoseIds: ["drag_dangle:relaxed", "drag_dangle:squirm"],
    activityWord: "被拎起来了",
  },
  land_cushion: {
    id: "land_cushion",
    label: "落地缓冲",
    minDwellMs: 450,
    switchCost: 0,
    softInterruptible: false,
    loopPoseIds: ["land_cushion:impact"],
    activityWord: "刚落地稳住",
  },
  refuse_tired: {
    id: "refuse_tired",
    label: "疲惫拒绝",
    minDwellMs: 8000,
    switchCost: 12,
    softInterruptible: false,
    enterPoseId: "doze:enter",
    loopPoseIds: ["doze:loop_sit", "doze:loop_stand"],
    exitPoseId: "doze:exit",
    activityWord: "太困了想先歇会儿",
  },
  refuse_annoyed: {
    id: "refuse_annoyed",
    label: "赌气拒绝",
    minDwellMs: 6000,
    switchCost: 10,
    softInterruptible: false,
    loopPoseIds: ["poked:interrupt"],
    activityWord: "有点烦先忙自己的",
  },
};

export interface BehaviorMachineSnapshot {
  behavior: BehaviorId;
  phase: BehaviorPhase;
  pose: KeyPoseDef | null;
  prop: PropId | null;
  /** 书本翻页等道具动画进度 [0, 1] */
  propAnimPhase: number;
  dwellMs: number;
}

/** 确定性行为状态机：自动推进 enter → loop（变体不连重复）→ exit，并输出当前姿态与道具相位。 */
export class BehaviorStateMachine {
  private current: BehaviorId = "stand_idle";
  private phase: BehaviorPhase = "loop";
  private variantIdx = 0;
  private phaseElapsedMs = 0;
  private totalDwellMs = 0;
  private pendingNext: BehaviorId | null = null;
  private turnPagePhase = 0;

  constructor(private readonly random = Math.random) {}

  get behavior(): BehaviorId {
    return this.current;
  }

  get currentPhase(): BehaviorPhase {
    return this.phase;
  }

  get dwellMs(): number {
    return this.totalDwellMs;
  }

  /** 优雅切换到新行为（先走当前行为 exit 姿态再入新行为 enter）。 */
  transitionTo(next: BehaviorId): void {
    if (next === this.current && this.phase !== "exit") {
      this.pendingNext = null;
      return;
    }
    const spec = MVL_BEHAVIORS[this.current];
    if (spec.exitPoseId && this.phase === "loop") {
      this.pendingNext = next;
      this.phase = "exit";
      this.phaseElapsedMs = 0;
      return;
    }
    this.enterImmediate(next);
  }

  /** 硬打断：立即抢占（惊吓、拖拽、被戳、对话开始）。 */
  hardInterrupt(next: BehaviorId): void {
    this.pendingNext = null;
    this.enterImmediate(next);
  }

  private enterImmediate(next: BehaviorId): void {
    this.current = next;
    const spec = MVL_BEHAVIORS[next];
    this.phase = spec.enterPoseId ? "enter" : "loop";
    this.phaseElapsedMs = 0;
    this.totalDwellMs = 0;
    this.variantIdx = 0;
    this.turnPagePhase = 0;
  }

  step(dtMs: number): BehaviorMachineSnapshot {
    const safeDt = Math.min(Math.max(dtMs, 0), 200);
    this.phaseElapsedMs += safeDt;
    this.totalDwellMs += safeDt;

    const spec = MVL_BEHAVIORS[this.current];

    if (this.phase === "enter") {
      const enterPose = getKeyPoseById(spec.enterPoseId);
      const enterMs = (enterPose?.holdSeconds ?? 0.8) * 1000;
      if (this.phaseElapsedMs >= enterMs) {
        this.phase = "loop";
        this.phaseElapsedMs = 0;
      }
    } else if (this.phase === "exit") {
      const exitPose = getKeyPoseById(spec.exitPoseId);
      const exitMs = (exitPose?.holdSeconds ?? 0.8) * 1000;
      if (this.phaseElapsedMs >= exitMs) {
        const next = this.pendingNext ?? "stand_idle";
        this.pendingNext = null;
        this.enterImmediate(next);
      }
    } else if (this.phase === "loop") {
      const activePose = getKeyPoseById(spec.loopPoseIds[this.variantIdx]);
      // 抗循环：循环变体时长抖动 ±15%，且切换时不连续重复
      const baseHoldMs = (activePose?.holdSeconds ?? 6) * 1000;
      if (spec.loopPoseIds.length > 1 && this.phaseElapsedMs >= baseHoldMs) {
        this.phaseElapsedMs = 0;
        const candidates = spec.loopPoseIds
          .map((_, idx) => idx)
          .filter((idx) => idx !== this.variantIdx);
        this.variantIdx =
          candidates[Math.floor(this.random() * candidates.length) % candidates.length] ?? 0;
      }
    }

    const activeSpec = MVL_BEHAVIORS[this.current];
    const poseId =
      this.phase === "enter"
        ? activeSpec.enterPoseId
        : this.phase === "exit"
          ? activeSpec.exitPoseId
          : activeSpec.loopPoseIds[this.variantIdx];

    if (this.current === "read_book" && poseId === "read_book:loop_turn_page") {
      this.turnPagePhase = Math.min(1, this.phaseElapsedMs / 1800);
    } else {
      this.turnPagePhase = 0;
    }

    return {
      behavior: this.current,
      phase: this.phase,
      pose: getKeyPoseById(poseId),
      prop: activeSpec.prop ?? null,
      propAnimPhase: this.turnPagePhase,
      dwellMs: this.totalDwellMs,
    };
  }
}
