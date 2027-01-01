/**
 * lifeformDecider —— 带承诺机制、习惯化、切换成本与拒绝边界的 MVL Utility AI（S3-2，设计 §5.2、§5.4）。
 *
 * 与现有 `UtilityAI` 共存（不破坏既有测试），面向 MVL 11 项行为：
 * - 1–2 Hz 评估；
 * - 承诺机制：候选最高分必须 > 当前分 × 1.15（15% 滞回）+ 切换成本，且已满足当前行为 `minDwellMs`；
 * - 习惯化：重复执行行为的新鲜感衰减至 0.45，空闲后缓慢恢复到 1.0；
 * - 拒绝边界：低精力(<22)进入 `refuse_tired`，短时连续被戳/极烦躁进入 `refuse_annoyed`。
 */
import type {
  NeedsState,
  PadVector,
  PersonalityParams,
  ProjectState,
  RelationState,
} from "../api/selfStateClient";
import { MVL_BEHAVIORS, type BehaviorId } from "./behaviorGraph";

export type AutonomousBehaviorId =
  | "stand_idle"
  | "sit_idle"
  | "doze"
  | "head_tilt"
  | "read_book"
  | "refuse_tired"
  | "refuse_annoyed";

export interface DeciderInput {
  nowMs: number;
  hour: number;
  focused: boolean;
  /** 用户无操作时长（ms）；null 表示未授权系统空闲感知 */
  idleMs: number | null;
  /** 光标是否在角色附近产生新刺激 */
  cursorNovelty: boolean;
  /** 最近刚发生用户直接交互 */
  interacted: boolean;
  /** 当前连续被戳计数（触发烦躁拒绝用） */
  recentPokeCount: number;
  /** 当前赌气拒绝态剩余时长（ms） */
  annoyedRefusalRemainingMs: number;
  needs: NeedsState;
  mood: PadVector;
  personality: PersonalityParams;
  relation: RelationState;
  projects: readonly ProjectState[];
}

export interface DeciderStepResult {
  needs: NeedsState;
  chosen: AutonomousBehaviorId;
  switched: boolean;
  scores: Record<AutonomousBehaviorId, number>;
  reason: string | null;
}

const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));
const isNightHour = (h: number) => h < 6 || h >= 23;
const HYSTERESIS_RATIO = 1.15;

export class LifeformUtilityDecider {
  private current: AutonomousBehaviorId = "stand_idle";
  private sinceMs: number;
  private lastTickMs: number;
  /** 行为习惯化新鲜度 [0.45, 1.0] */
  private readonly freshness = new Map<AutonomousBehaviorId, number>();
  /** 离开某自主行为的时间戳：65 秒内禁止普通自主决策反向切回，消灭 1 分钟内 A→B→A 抖动 */
  private readonly departedAtMs = new Map<AutonomousBehaviorId, number>();

  constructor(
    nowMs: number,
    private readonly random = Math.random,
  ) {
    this.sinceMs = nowMs;
    this.lastTickMs = nowMs;
  }

  get currentBehavior(): AutonomousBehaviorId {
    return this.current;
  }

  forceBehavior(behavior: AutonomousBehaviorId, nowMs: number): void {
    if (this.current !== behavior) {
      this.departedAtMs.set(this.current, nowMs);
    }
    this.current = behavior;
    this.sinceMs = nowMs;
  }

  getFreshness(id: AutonomousBehaviorId): number {
    return this.freshness.get(id) ?? 1.0;
  }

  private pickRecoveryBehavior(
    order: readonly AutonomousBehaviorId[],
    nowMs: number,
  ): AutonomousBehaviorId {
    for (const id of order) {
      const leftAt = this.departedAtMs.get(id);
      if (leftAt === undefined || nowMs - leftAt >= 65_000) return id;
    }
    return order[0];
  }

  step(input: DeciderInput): DeciderStepResult {
    const dtSec = Math.max(0, Math.min(10, (input.nowMs - this.lastTickMs) / 1000));
    this.lastTickMs = input.nowMs;

    // 1. 内稳态需求有界积分（设计 §5.2）
    const night = isNightHour(input.hour);
    const energyTarget = night ? 22 : 82;
    const isResting =
      this.current === "doze" || this.current === "refuse_tired" || this.current === "sit_idle";
    const energyDeltaRate =
      this.current === "doze" || this.current === "refuse_tired"
        ? 0.55
        : this.current === "sit_idle"
          ? 0.14
          : (energyTarget - input.needs.energy) / 1800 -
            (this.current === "read_book" ? 0.035 : 0.02);

    const nextNeeds: NeedsState = {
      energy: clamp(
        input.needs.energy + energyDeltaRate * dtSec - (input.interacted ? 0.8 : 0),
        0,
        100,
      ),
      curiosity: clamp(
        input.needs.curiosity +
          (input.cursorNovelty ? 8 : 0) +
          (this.current === "read_book" || this.current === "head_tilt" ? -0.18 : 0.12) * dtSec,
        0,
        100,
      ),
      social: clamp(
        input.needs.social - (input.interacted ? 18 : 0) + (input.focused ? 0.01 : 0.05) * dtSec,
        0,
        100,
      ),
    };

    // 2. 更新习惯化新鲜度：当前行为缓慢衰减，其余行为缓慢恢复
    const candidates: AutonomousBehaviorId[] = [
      "stand_idle",
      "sit_idle",
      "doze",
      "head_tilt",
      "read_book",
      "refuse_tired",
      "refuse_annoyed",
    ];
    for (const id of candidates) {
      const f = this.freshness.get(id) ?? 1.0;
      if (id === this.current) {
        this.freshness.set(id, clamp(f - dtSec * 0.0012, 0.45, 1.0));
      } else {
        this.freshness.set(id, clamp(f + dtSec * 0.0018, 0.45, 1.0));
      }
    }

    // 3. 计算 7 个自主候选行为效用分
    const away = input.idleMs !== null && input.idleMs >= 5 * 60_000;
    const book = input.projects.find((p) => p.id === "read_book");
    const bookInterest = book?.interest ?? 0.6;
    const curTrait = 0.7 + input.personality.curiosityTrait * 0.6;

    const rawScores: Record<AutonomousBehaviorId, number> = {
      stand_idle: (34 + (input.focused ? 16 : 0)) * this.getFreshness("stand_idle"),
      sit_idle:
        (26 + (100 - nextNeeds.energy) * 0.25 + (input.focused ? 14 : 0)) *
        this.getFreshness("sit_idle"),
      doze:
        (Math.max(0, 68 - nextNeeds.energy) * 1.15 + (night ? 24 : 0) + (away ? 32 : 0)) *
        this.getFreshness("doze"),
      head_tilt:
        input.focused || away || this.current === "read_book"
          ? 0
          : ((input.cursorNovelty ? 48 : 10) + nextNeeds.curiosity * 0.35 * curTrait) *
            this.getFreshness("head_tilt"),
      read_book:
        nextNeeds.energy < 24 || input.annoyedRefusalRemainingMs > 0
          ? 0
          : (24 + nextNeeds.curiosity * 0.55 * curTrait * bookInterest + (input.focused ? 18 : 0)) *
            this.getFreshness("read_book"),
      refuse_tired: nextNeeds.energy < 22 ? 85 + (22 - nextNeeds.energy) * 1.5 : 0,
      refuse_annoyed:
        input.annoyedRefusalRemainingMs > 0 || (input.recentPokeCount >= 3 && input.mood.p < -0.15)
          ? 92
          : 0,
    };

    // 极小确定性扰动打破平分，不破坏承诺滞回
    const scores = { ...rawScores };
    for (const id of candidates) {
      if (scores[id] > 0) scores[id] += this.random() * 1.5;
    }

    // 4. 承诺机制 + 最小停留时间 + 15% 滞回 + 切换成本
    const dwellMs = input.nowMs - this.sinceMs;
    const currentSpec = MVL_BEHAVIORS[this.current];

    // 明确解除不再有效的拒绝态
    if (
      this.current === "refuse_annoyed" &&
      input.annoyedRefusalRemainingMs <= 0 &&
      dwellMs >= currentSpec.minDwellMs
    ) {
      this.departedAtMs.set(this.current, input.nowMs);
      this.current = this.pickRecoveryBehavior(["stand_idle", "sit_idle", "doze"], input.nowMs);
      this.sinceMs = input.nowMs;
      return {
        needs: nextNeeds,
        chosen: this.current,
        switched: true,
        scores,
        reason: "赌气平复回到常态",
      };
    }
    if (
      this.current === "refuse_tired" &&
      nextNeeds.energy >= 48 &&
      dwellMs >= currentSpec.minDwellMs
    ) {
      this.departedAtMs.set(this.current, input.nowMs);
      this.current = this.pickRecoveryBehavior(["sit_idle", "stand_idle", "doze"], input.nowMs);
      this.sinceMs = input.nowMs;
      return {
        needs: nextNeeds,
        chosen: this.current,
        switched: true,
        scores,
        reason: "精力恢复结束疲惫拒绝",
      };
    }

    // 硬拒绝优先级直接抢占（疲惫或被连戳烦躁）
    if (scores.refuse_annoyed >= 90 && this.current !== "refuse_annoyed") {
      this.departedAtMs.set(this.current, input.nowMs);
      this.current = "refuse_annoyed";
      this.sinceMs = input.nowMs;
      return {
        needs: nextNeeds,
        chosen: this.current,
        switched: true,
        scores,
        reason: "频繁被打扰进入赌气拒绝",
      };
    }
    if (scores.refuse_tired >= 85 && this.current !== "refuse_tired") {
      this.departedAtMs.set(this.current, input.nowMs);
      this.current = "refuse_tired";
      this.sinceMs = input.nowMs;
      return {
        needs: nextNeeds,
        chosen: this.current,
        switched: true,
        scores,
        reason: "精力过低进入疲惫拒绝",
      };
    }

    // 未达到最小停留时间：坚决不切换（防抖动）
    if (dwellMs < currentSpec.minDwellMs) {
      return { needs: nextNeeds, chosen: this.current, switched: false, scores, reason: null };
    }

    let best: AutonomousBehaviorId = this.current;
    for (const id of candidates) {
      if (id === this.current) continue;
      const leftAt = this.departedAtMs.get(id);
      if (leftAt !== undefined && input.nowMs - leftAt < 65_000) continue;
      if (scores[id] > scores[best]) best = id;
    }

    if (best === this.current) {
      return { needs: nextNeeds, chosen: this.current, switched: false, scores, reason: null };
    }

    const threshold = scores[this.current] * HYSTERESIS_RATIO + currentSpec.switchCost;
    if (scores[best] > threshold) {
      const prev = this.current;
      const prevLabel = MVL_BEHAVIORS[prev].label;
      const nextLabel = MVL_BEHAVIORS[best].label;
      this.departedAtMs.set(prev, input.nowMs);
      this.current = best;
      this.sinceMs = input.nowMs;
      return {
        needs: nextNeeds,
        chosen: best,
        switched: true,
        scores,
        reason: `${prevLabel} → ${nextLabel}（评分 ${scores[best].toFixed(1)} > 阈值 ${threshold.toFixed(1)}）`,
      };
    }

    // 若长期停留在非休息状态超过 3 分钟且存在疲劳，允许自然回落
    const sitLeftAt = this.departedAtMs.get("sit_idle");
    const sitCooling = sitLeftAt !== undefined && input.nowMs - sitLeftAt < 65_000;
    if (
      !isResting &&
      !sitCooling &&
      dwellMs > 180_000 &&
      nextNeeds.energy < 45 &&
      scores.sit_idle > 25
    ) {
      this.departedAtMs.set(this.current, input.nowMs);
      this.current = "sit_idle";
      this.sinceMs = input.nowMs;
      return {
        needs: nextNeeds,
        chosen: "sit_idle",
        switched: true,
        scores,
        reason: "久站后自然坐下歇息",
      };
    }

    return { needs: nextNeeds, chosen: this.current, switched: false, scores, reason: null };
  }
}

export type { BehaviorId };
