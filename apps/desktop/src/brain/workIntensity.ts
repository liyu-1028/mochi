/**
 * workIntensity —— 用户工作强度感知与「自然停顿呼吸点」关怀判定（阶段 I2）。
 *
 * 汇总三维隐私安全信号（绝不读取按键内容与窗口标题）：
 * 1. 屏幕活跃时长（基于系统级 system_idle_ms + 主屏息屏状态）；
 * 2. 键鼠输入强度（APM 滑动均值）；
 * 3. 前台应用粗粒度类别（ide / browser / chat / media / meeting / other）。
 *
 * 核心原则：
 * - 绝不在用户高速敲键盘、全屏或开会时打断心流；
 * - 仅在用户连续忙碌达到阈值后的「自然停顿点」（停手 8s~180s）才产出
 *   overwork_break / late_night_care 关怀事件；
 * - 同时持续输出简练只读摘要 `summary`，喂入 BodyStateSnapshot 实现双脑合一。
 */

export type WorkCareType = "overwork_break" | "late_night_care";
export type WorkIntensityLevel = "resting" | "light" | "medium" | "high";

export interface ScreenStatusSample {
  screenAsleep: boolean | null;
}

export interface WorkCarePreferences {
  workCareEnabled?: boolean;
  lateNightCareEnabled?: boolean;
}

export interface WorkTelemetrySample {
  nowMs: number;
  localHour: number;
  systemIdleMs: number | null;
  inputRateApm: number | null;
  windowCategory: string | null;
  screenAsleep: boolean | null;
  focusGuarded: boolean;
  prefs?: WorkCarePreferences;
}

export interface WorkCareEvent {
  careType: WorkCareType;
  occurredAtMs: number;
  activeMinutes: number;
  intensity: WorkIntensityLevel;
  avgApm: number | null;
  appCategory: string | null;
  localHour: number;
  dedupeKey: string;
}

export interface WorkIntensitySnapshot {
  level: WorkIntensityLevel;
  continuousActiveMinutes: number;
  rollingAvgApm: number | null;
  dominantAppCategory: string | null;
  inNaturalBreather: boolean;
  /** 写入 BodyStateSnapshot.userWorkSummary 的客观短述（无显著状态时为 null） */
  summary: string | null;
}

export interface WorkIntensityStepResult {
  snapshot: WorkIntensitySnapshot;
  careEvent: WorkCareEvent | null;
}

/** 休息重置阈值：离开键鼠 ≥ 5 分钟或息屏 → 视为已获得休息，连续工作时长清零 */
export const WORK_BREAK_RESET_MS = 5 * 60_000;
/** 自然停顿呼吸窗口：停手 8 秒 ~ 3 分钟之间（既不是正在打字，也没走远） */
export const BREATHER_MIN_IDLE_MS = 8_000;
export const BREATHER_MAX_IDLE_MS = 180_000;
/** 连续高强度（APM≥55 或 IDE 深耕）关怀阈值：45 分钟 */
export const OVERWORK_HIGH_MINUTES = 45;
/** 常规连续工作关怀阈值：55 分钟 */
export const OVERWORK_MEDIUM_MINUTES = 55;
/** 深夜（23:00–03:59）关怀阈值：30 分钟 */
export const LATE_NIGHT_CARE_MINUTES = 30;
/** 两次久坐/深夜关怀的最小冷却间隔 */
export const OVERWORK_COOLDOWN_MS = 50 * 60_000;
export const LATE_NIGHT_COOLDOWN_MS = 90 * 60_000;

const ROLLING_WINDOW_MS = 3 * 60_000;
const MAX_STEP_DELTA_MS = 30_000;
const ACTIVE_IDLE_THRESHOLD_MS = 60_000;
const SUMMARY_MIN_ACTIVE_MINUTES = 25;
const SUMMARY_MIN_LATE_NIGHT_MINUTES = 15;

interface RollingPoint {
  tsMs: number;
  apm: number | null;
  category: string | null;
}

function isLateNightHour(hour: number): boolean {
  return hour >= 23 || hour < 4;
}

function appCategoryLabel(cat: string | null): string {
  switch (cat) {
    case "ide":
      return "开发工具";
    case "browser":
      return "浏览器";
    case "chat":
      return "聊天软件";
    case "media":
      return "影音应用";
    case "meeting":
      return "会议软件";
    default:
      return "电脑前";
  }
}

export function toWorkCareSignalPayload(evt: WorkCareEvent): Record<string, unknown> {
  return {
    careType: evt.careType,
    activeMinutes: evt.activeMinutes,
    intensity: evt.intensity,
    avgApm: evt.avgApm,
    appCategory: evt.appCategory,
    localHour: evt.localHour,
  };
}

export class WorkIntensityTracker {
  private lastSampleAtMs: number | null = null;
  private activeMs = 0;
  private rolling: RollingPoint[] = [];
  private lastOverworkCareAtMs: number | null = null;
  private lastLateNightCareAtMs: number | null = null;
  private lastSnapshot: WorkIntensitySnapshot = {
    level: "resting",
    continuousActiveMinutes: 0,
    rollingAvgApm: null,
    dominantAppCategory: null,
    inNaturalBreather: false,
    summary: null,
  };

  get snapshot(): WorkIntensitySnapshot {
    return this.lastSnapshot;
  }

  /** 系统休眠/长期离开归来时重置连续工作累计，避免把离开前时长叠到重逢后。 */
  resetSession(): void {
    this.activeMs = 0;
    this.rolling = [];
    this.lastSampleAtMs = null;
  }

  step(sample: WorkTelemetrySample): WorkIntensityStepResult {
    const prevTs = this.lastSampleAtMs;
    this.lastSampleAtMs = sample.nowMs;
    const rawDt = prevTs === null ? 0 : Math.max(0, sample.nowMs - prevTs);
    // 超过 30s 的采样缺口（例如电脑休眠）绝不计入工作时长，超 5min 或息屏直接清零
    if (rawDt >= WORK_BREAK_RESET_MS || sample.screenAsleep === true) {
      this.activeMs = 0;
      this.rolling = [];
    }
    const dtMs = Math.min(rawDt, MAX_STEP_DELTA_MS);

    const idleMs = sample.systemIdleMs;
    if (idleMs !== null && idleMs >= WORK_BREAK_RESET_MS) {
      this.activeMs = 0;
      this.rolling = [];
    } else if (
      sample.screenAsleep !== true &&
      (idleMs === null
        ? sample.inputRateApm !== null && sample.inputRateApm > 0
        : idleMs < ACTIVE_IDLE_THRESHOLD_MS)
    ) {
      this.activeMs += dtMs;
    }

    // 维护近 3 分钟 APM 与前台类别滑动窗口
    if (sample.inputRateApm !== null || sample.windowCategory !== null) {
      this.rolling.push({
        tsMs: sample.nowMs,
        apm: sample.inputRateApm,
        category: sample.windowCategory,
      });
    }
    const cutoff = sample.nowMs - ROLLING_WINDOW_MS;
    if (this.rolling.length > 0) {
      this.rolling = this.rolling.filter((p) => p.tsMs >= cutoff);
    }

    const rollingAvgApm = this.computeAvgApm();
    const dominantAppCategory = this.computeDominantCategory();
    const continuousActiveMinutes = Math.floor(this.activeMs / 60_000);
    const level = this.computeIntensityLevel(
      idleMs,
      sample.screenAsleep ?? false,
      rollingAvgApm,
      dominantAppCategory,
    );

    const inNaturalBreather =
      !sample.focusGuarded &&
      sample.screenAsleep !== true &&
      idleMs !== null &&
      idleMs >= BREATHER_MIN_IDLE_MS &&
      idleMs <= BREATHER_MAX_IDLE_MS &&
      (sample.inputRateApm === null || sample.inputRateApm < 15);

    const summary = this.buildSummary(
      continuousActiveMinutes,
      level,
      dominantAppCategory,
      sample.localHour,
    );

    const snapshot: WorkIntensitySnapshot = {
      level,
      continuousActiveMinutes,
      rollingAvgApm,
      dominantAppCategory,
      inNaturalBreather,
      summary,
    };
    this.lastSnapshot = snapshot;

    const careEvent = this.evaluateCareEvent(sample, snapshot);
    return { snapshot, careEvent };
  }

  private computeAvgApm(): number | null {
    const apms = this.rolling
      .map((p) => p.apm)
      .filter((v): v is number => v !== null && Number.isFinite(v) && v >= 0);
    if (apms.length === 0) return null;
    const avg = apms.reduce((a, b) => a + b, 0) / apms.length;
    return Math.round(avg);
  }

  private computeDominantCategory(): string | null {
    const counts = new Map<string, number>();
    for (const pt of this.rolling) {
      if (!pt.category) continue;
      counts.set(pt.category, (counts.get(pt.category) ?? 0) + 1);
    }
    let best: string | null = null;
    let bestCount = 0;
    for (const [cat, count] of counts.entries()) {
      if (count > bestCount) {
        best = cat;
        bestCount = count;
      }
    }
    return best;
  }

  private computeIntensityLevel(
    idleMs: number | null,
    screenAsleep: boolean,
    avgApm: number | null,
    dominantApp: string | null,
  ): WorkIntensityLevel {
    if (screenAsleep || (idleMs !== null && idleMs >= WORK_BREAK_RESET_MS)) {
      return "resting";
    }
    if (avgApm !== null) {
      if (avgApm >= 60 || (avgApm >= 42 && dominantApp === "ide")) return "high";
      if (avgApm >= 15) return "medium";
      return this.activeMs > 0 ? "light" : "resting";
    }
    if (idleMs !== null && idleMs < ACTIVE_IDLE_THRESHOLD_MS) {
      return dominantApp === "ide" ? "medium" : "light";
    }
    return "resting";
  }

  private buildSummary(
    activeMinutes: number,
    level: WorkIntensityLevel,
    appCategory: string | null,
    localHour: number,
  ): string | null {
    const lateNight = isLateNightHour(localHour);
    if (
      activeMinutes >= SUMMARY_MIN_ACTIVE_MINUTES ||
      (lateNight && activeMinutes >= SUMMARY_MIN_LATE_NIGHT_MINUTES)
    ) {
      const intensityText =
        level === "high" ? "高强度工作" : level === "medium" ? "持续专注" : "守在屏幕前";
      const timePrefix = lateNight ? "深夜仍在" : "已连续在";
      return `${timePrefix}${appCategoryLabel(appCategory)}${intensityText}约 ${activeMinutes} 分钟`;
    }
    return null;
  }

  private evaluateCareEvent(
    sample: WorkTelemetrySample,
    snap: WorkIntensitySnapshot,
  ): WorkCareEvent | null {
    // 专注守护（全屏/开会/高速打字/密码输入）期间绝不弹出主动关怀
    if (sample.focusGuarded || sample.screenAsleep === true) {
      return null;
    }

    // 深夜久坐与高强度工作关怀：严格等到「自然停顿呼吸点」才开口
    if (!snap.inNaturalBreather) {
      return null;
    }

    const lateNightEnabled = sample.prefs?.lateNightCareEnabled ?? true;
    const workCareEnabled = sample.prefs?.workCareEnabled ?? true;

    if (
      lateNightEnabled &&
      isLateNightHour(sample.localHour) &&
      snap.continuousActiveMinutes >= LATE_NIGHT_CARE_MINUTES &&
      (this.lastLateNightCareAtMs === null ||
        sample.nowMs - this.lastLateNightCareAtMs >= LATE_NIGHT_COOLDOWN_MS)
    ) {
      this.lastLateNightCareAtMs = sample.nowMs;
      return this.makeCareEvent("late_night_care", sample, snap, "work_care:late_night");
    }

    const overworkThreshold =
      snap.level === "high" || snap.dominantAppCategory === "ide"
        ? OVERWORK_HIGH_MINUTES
        : OVERWORK_MEDIUM_MINUTES;
    if (
      workCareEnabled &&
      snap.continuousActiveMinutes >= overworkThreshold &&
      (this.lastOverworkCareAtMs === null ||
        sample.nowMs - this.lastOverworkCareAtMs >= OVERWORK_COOLDOWN_MS)
    ) {
      this.lastOverworkCareAtMs = sample.nowMs;
      return this.makeCareEvent("overwork_break", sample, snap, "work_care:break");
    }

    return null;
  }

  private makeCareEvent(
    careType: WorkCareType,
    sample: WorkTelemetrySample,
    snap: WorkIntensitySnapshot,
    dedupeKey: string,
  ): WorkCareEvent {
    return {
      careType,
      occurredAtMs: sample.nowMs,
      activeMinutes: snap.continuousActiveMinutes,
      intensity: snap.level,
      avgApm: snap.rollingAvgApm,
      appCategory: snap.dominantAppCategory,
      localHour: sample.localHour,
      dedupeKey,
    };
  }
}
