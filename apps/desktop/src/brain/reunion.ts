/**
 * reunion —— 把关机、关闭应用、合盖休眠与离开桌面包装为“人与人分开后再见面”的纯逻辑判定（阶段 I1）。
 *
 * 分级阈值（按真实人类工作节律设定）：
 * - < 15 分钟：不触发重逢打招呼（保持连续陪伴）；
 * - 15 分钟 ≤ away < 8 小时：轻招呼（`brief`），简短自然的一句招呼；
 * - ≥ 8 小时（一个完整工作日或隔夜/多日）：完整重逢问候（`full`），结合上次离开时段与关系亲密度温暖寒暄。
 *
 * 所有话术均交由已接通的 LLM 结合记忆个性化生成，本地绝不输出机械模板兜底文案。
 */

export const REUNION_BRIEF_MIN_MS = 15 * 60 * 1000;
export const REUNION_FULL_MIN_MS = 8 * 60 * 60 * 1000;
export const WALL_CLOCK_SLEEP_JUMP_MS = 5 * 60 * 1000;
export const AWAY_IDLE_MIN_MS = REUNION_BRIEF_MIN_MS;
export const REUNION_PENDING_TTL_MS = 2 * 60 * 1000;

export type ReunionTier = "brief" | "full";
export type ReunionTrigger = "app_launch" | "system_wake" | "return_from_away";

export interface ReunionEvent {
  tier: ReunionTier;
  trigger: ReunionTrigger;
  awayMs: number;
  awayMinutes: number;
  departedAtMs: number;
  departedHour: number;
  departedPeriod: string;
  returnedAtMs: number;
  returnedHour: number;
  returnedPeriod: string;
  sameDay: boolean;
  relationTier: string;
  offlineSummary?: string;
  lastActivity?: string;
}

export interface EvaluateReunionInput {
  departedAtMs: number;
  returnedAtMs: number;
  trigger: ReunionTrigger;
  relationTier: string;
  offlineSummary?: string | null;
  lastActivity?: string | null;
  /** 首次安装（尚未有过真实离开记录）时不触发重逢 */
  isFirstRun?: boolean;
}

export function formatTimePeriod(hour: number): string {
  const h = ((Math.floor(hour) % 24) + 24) % 24;
  if (h < 5) return "凌晨";
  if (h < 9) return "早上";
  if (h < 12) return "上午";
  if (h < 14) return "中午";
  if (h < 18) return "下午";
  if (h < 20) return "傍晚";
  if (h < 23) return "晚上";
  return "深夜";
}

function isSameLocalDay(aMs: number, bMs: number): boolean {
  const a = new Date(aMs);
  const b = new Date(bMs);
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

/** 根据上次离开时刻与此刻见面时刻评估是否构成重逢及重逢等级。 */
export function evaluateReunion(input: EvaluateReunionInput): ReunionEvent | null {
  if (input.isFirstRun) return null;
  if (!Number.isFinite(input.departedAtMs) || input.departedAtMs <= 0) return null;
  if (!Number.isFinite(input.returnedAtMs) || input.returnedAtMs <= input.departedAtMs) {
    return null;
  }

  const awayMs = input.returnedAtMs - input.departedAtMs;
  if (awayMs < REUNION_BRIEF_MIN_MS) return null;

  const tier: ReunionTier = awayMs >= REUNION_FULL_MIN_MS ? "full" : "brief";
  const departedDate = new Date(input.departedAtMs);
  const returnedDate = new Date(input.returnedAtMs);
  const departedHour = departedDate.getHours();
  const returnedHour = returnedDate.getHours();

  const evt: ReunionEvent = {
    tier,
    trigger: input.trigger,
    awayMs,
    awayMinutes: Math.max(1, Math.round(awayMs / 60_000)),
    departedAtMs: input.departedAtMs,
    departedHour,
    departedPeriod: formatTimePeriod(departedHour),
    returnedAtMs: input.returnedAtMs,
    returnedHour,
    returnedPeriod: formatTimePeriod(returnedHour),
    sameDay: isSameLocalDay(input.departedAtMs, input.returnedAtMs),
    relationTier: input.relationTier,
  };
  if (input.offlineSummary && input.offlineSummary.trim()) {
    evt.offlineSummary = input.offlineSummary.trim();
  }
  if (input.lastActivity && input.lastActivity.trim()) {
    evt.lastActivity = input.lastActivity.trim();
  }
  return evt;
}

/** 转为发送给服务端 `companion.signal(kind="reunion")` 的标准事实载荷。 */
export function toReunionSignalPayload(evt: ReunionEvent): Record<string, unknown> {
  return {
    tier: evt.tier,
    trigger: evt.trigger,
    awayMs: evt.awayMs,
    awayMinutes: evt.awayMinutes,
    departedAtMs: evt.departedAtMs,
    departedHour: evt.departedHour,
    departedPeriod: evt.departedPeriod,
    returnedHour: evt.returnedHour,
    returnedPeriod: evt.returnedPeriod,
    sameDay: evt.sameDay,
    relationTier: evt.relationTier,
    ...(evt.offlineSummary ? { offlineSummary: evt.offlineSummary } : null),
    ...(evt.lastActivity ? { lastActivity: evt.lastActivity } : null),
  };
}
