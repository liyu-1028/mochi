/**
 * behaviorGraph —— MVL 11 项行为状态机（渲染无关，直连 Live2D 参数与物理表现层）。
 *
 * 每个行为显式定义进入(enter) → 循环(loop，含变体不连重复) → 退出(exit) / 被打断(interrupt)。
 */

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
  /** 进入/退出过渡时长（ms） */
  enterMs?: number;
  exitMs?: number;
  /** 循环变体数量与单变体停留基准时长（ms） */
  loopVariants: number;
  loopHoldMs: number;
  /** 拒绝或活动时的简短可读短语（状态面板与具身快照使用） */
  activityWord: string;
}

export const MVL_BEHAVIORS: Record<BehaviorId, BehaviorSpec> = {
  stand_idle: {
    id: "stand_idle",
    label: "站立待机",
    minDwellMs: 5000,
    switchCost: 2,
    softInterruptible: true,
    loopVariants: 3,
    loopHoldMs: 6500,
    activityWord: "在发呆",
  },
  sit_idle: {
    id: "sit_idle",
    label: "坐姿待机",
    minDwellMs: 7000,
    switchCost: 6,
    softInterruptible: true,
    enterMs: 750,
    exitMs: 750,
    loopVariants: 3,
    loopHoldMs: 7000,
    activityWord: "坐着歇会儿",
  },
  doze: {
    id: "doze",
    label: "打盹",
    minDwellMs: 8000,
    switchCost: 8,
    softInterruptible: false,
    enterMs: 900,
    exitMs: 800,
    loopVariants: 2,
    loopHoldMs: 8000,
    activityWord: "在打盹",
  },
  head_tilt: {
    id: "head_tilt",
    label: "歪头观察",
    minDwellMs: 3200,
    switchCost: 1,
    softInterruptible: true,
    loopVariants: 1,
    loopHoldMs: 3600,
    activityWord: "好奇张望",
  },
  read_book: {
    id: "read_book",
    label: "看书与翻页",
    minDwellMs: 8000,
    switchCost: 10,
    softInterruptible: false,
    enterMs: 800,
    exitMs: 800,
    loopVariants: 2,
    loopHoldMs: 6000,
    activityWord: "在看书",
  },
  petted: {
    id: "petted",
    label: "被抚头",
    minDwellMs: 1400,
    switchCost: 0,
    softInterruptible: false,
    enterMs: 300,
    exitMs: 400,
    loopVariants: 1,
    loopHoldMs: 1500,
    activityWord: "正被摸头",
  },
  poked: {
    id: "poked",
    label: "被戳反应",
    minDwellMs: 900,
    switchCost: 0,
    softInterruptible: false,
    loopVariants: 1,
    loopHoldMs: 900,
    activityWord: "被戳了一下",
  },
  drag_dangle: {
    id: "drag_dangle",
    label: "被拖拽悬垂",
    minDwellMs: 250,
    switchCost: 0,
    softInterruptible: false,
    loopVariants: 2,
    loopHoldMs: 1600,
    activityWord: "被拎起来了",
  },
  land_cushion: {
    id: "land_cushion",
    label: "落地缓冲",
    minDwellMs: 450,
    switchCost: 0,
    softInterruptible: false,
    loopVariants: 1,
    loopHoldMs: 450,
    activityWord: "刚落地稳住",
  },
  refuse_tired: {
    id: "refuse_tired",
    label: "疲惫拒绝",
    minDwellMs: 8000,
    switchCost: 12,
    softInterruptible: false,
    enterMs: 900,
    exitMs: 800,
    loopVariants: 2,
    loopHoldMs: 8000,
    activityWord: "太困了想先歇会儿",
  },
  refuse_annoyed: {
    id: "refuse_annoyed",
    label: "赌气拒绝",
    minDwellMs: 6000,
    switchCost: 10,
    softInterruptible: false,
    loopVariants: 1,
    loopHoldMs: 6000,
    activityWord: "有点烦先忙自己的",
  },
};

export interface BehaviorMachineSnapshot {
  behavior: BehaviorId;
  phase: BehaviorPhase;
  variantIndex: number;
  /** 看书翻页等周期节拍进度 [0, 1] */
  propAnimPhase: number;
  dwellMs: number;
}

/** 确定性行为状态机：自动推进 enter → loop（变体不连重复）→ exit。 */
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

  transitionTo(next: BehaviorId): void {
    if (next === this.current && this.phase !== "exit") {
      this.pendingNext = null;
      return;
    }
    const spec = MVL_BEHAVIORS[this.current];
    if (spec.exitMs && this.phase === "loop") {
      this.pendingNext = next;
      this.phase = "exit";
      this.phaseElapsedMs = 0;
      return;
    }
    this.enterImmediate(next);
  }

  hardInterrupt(next: BehaviorId): void {
    this.pendingNext = null;
    this.enterImmediate(next);
  }

  private enterImmediate(next: BehaviorId): void {
    this.current = next;
    const spec = MVL_BEHAVIORS[next];
    this.phase = spec.enterMs ? "enter" : "loop";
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
      if (this.phaseElapsedMs >= (spec.enterMs ?? 800)) {
        this.phase = "loop";
        this.phaseElapsedMs = 0;
      }
    } else if (this.phase === "exit") {
      if (this.phaseElapsedMs >= (spec.exitMs ?? 800)) {
        const next = this.pendingNext ?? "stand_idle";
        this.pendingNext = null;
        this.enterImmediate(next);
      }
    } else if (this.phase === "loop") {
      if (spec.loopVariants > 1 && this.phaseElapsedMs >= spec.loopHoldMs) {
        this.phaseElapsedMs = 0;
        const candidates: number[] = [];
        for (let idx = 0; idx < spec.loopVariants; idx += 1) {
          if (idx !== this.variantIdx) candidates.push(idx);
        }
        this.variantIdx =
          candidates[Math.floor(this.random() * candidates.length) % candidates.length] ?? 0;
      }
    }

    if (this.current === "read_book" && this.phase === "loop" && this.variantIdx === 1) {
      this.turnPagePhase = Math.min(1, this.phaseElapsedMs / 1800);
    } else {
      this.turnPagePhase = 0;
    }

    return {
      behavior: this.current,
      phase: this.phase,
      variantIndex: this.variantIdx,
      propAnimPhase: this.turnPagePhase,
      dwellMs: this.totalDwellMs,
    };
  }
}
