/**
 * lifeformMetrics —— 具身生命体客观质量指标计算器（S0-1，纯函数，无副作用）。
 *
 * 对齐 `embodied-lifeform-design.md` §11.1 的 7 项可测指标：
 * 1. 反应延迟（事件到首个可感知反应）
 * 2. 姿态平滑度（角速度跳变峰值 + 加加速度 jerk RMS）
 * 3. 循环可检测性（姿态序列归一化自相关峰值 + 3s 滑窗最小距离）
 * 4. 视线到位误差
 * 5. 眨眼间隔分布与每分钟频率
 * 6. 行为切换频率、最小停留与 1 分钟往返抖动次数
 * 7. 迟到数据影响次数
 */

export interface ReactionSample {
  eventAtMs: number;
  firstResponseAtMs: number;
}

export interface LatencySummary {
  count: number;
  meanMs: number;
  p95Ms: number;
  maxMs: number;
}

export interface PoseSample {
  /** 时间戳（秒，严格递增） */
  t: number;
  /** 展平后的关键骨骼欧拉角/弧度或关键关节特征向量 */
  values: readonly number[];
}

export interface SmoothnessSummary {
  sampleCount: number;
  maxVelocityJump: number;
  jerkRms: number;
}

export interface CyclicitySummary {
  peakAutocorrelation: number;
  peakLagFrames: number;
  minWindowDistance: number;
}

export interface GazeErrorSample {
  targetDegX: number;
  targetDegY: number;
  actualDegX: number;
  actualDegY: number;
}

export interface GazeErrorSummary {
  count: number;
  meanDeg: number;
  p95Deg: number;
  maxDeg: number;
}

export interface BlinkSummary {
  count: number;
  meanIntervalSec: number;
  stdIntervalSec: number;
  blinksPerMinute: number;
}

export interface BehaviorSwitchEvent {
  atMs: number;
  behavior: string;
}

export interface BehaviorSwitchSummary {
  switchCount: number;
  minDwellMs: number;
  backAndForthCount1Min: number;
  switchesPerMinute: number;
}

export interface StaleEventSample {
  turnId: number;
  activeTurnId: number;
  mutatedState: boolean;
}

function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * p) - 1));
  return sorted[idx];
}

function vecDistance(a: readonly number[], b: readonly number[]): number {
  const len = Math.min(a.length, b.length);
  let sum = 0;
  for (let i = 0; i < len; i += 1) {
    const d = a[i] - b[i];
    sum += d * d;
  }
  return Math.sqrt(sum);
}

/** 1. 反应延迟统计（目标 ≤ 100 ms）。 */
export function computeReactionLatency(samples: readonly ReactionSample[]): LatencySummary {
  if (samples.length === 0) return { count: 0, meanMs: 0, p95Ms: 0, maxMs: 0 };
  const latencies = samples
    .map((s) => Math.max(0, s.firstResponseAtMs - s.eventAtMs))
    .sort((a, b) => a - b);
  const sum = latencies.reduce((acc, v) => acc + v, 0);
  return {
    count: latencies.length,
    meanMs: sum / latencies.length,
    p95Ms: percentile(latencies, 0.95),
    maxMs: latencies[latencies.length - 1],
  };
}

/** 2. 姿态平滑度：计算相邻帧速度跳变峰值与三阶差分加加速度（jerk）RMS。 */
export function computePoseSmoothness(frames: readonly PoseSample[]): SmoothnessSummary {
  if (frames.length < 4) {
    return { sampleCount: frames.length, maxVelocityJump: 0, jerkRms: 0 };
  }
  const vel: number[][] = [];
  const dtList: number[] = [];
  for (let i = 1; i < frames.length; i += 1) {
    const dt = frames[i].t - frames[i - 1].t;
    if (dt <= 0) continue;
    dtList.push(dt);
    const a = frames[i - 1].values;
    const b = frames[i].values;
    const len = Math.min(a.length, b.length);
    const v = new Array<number>(len);
    for (let k = 0; k < len; k += 1) v[k] = (b[k] - a[k]) / dt;
    vel.push(v);
  }
  if (vel.length < 3) {
    return { sampleCount: frames.length, maxVelocityJump: 0, jerkRms: 0 };
  }

  let maxVelocityJump = 0;
  const acc: number[][] = [];
  for (let i = 1; i < vel.length; i += 1) {
    const jump = vecDistance(vel[i], vel[i - 1]);
    if (jump > maxVelocityJump) maxVelocityJump = jump;
    const dt = (dtList[i] + dtList[i - 1]) * 0.5;
    const len = vel[i].length;
    const a = new Array<number>(len);
    for (let k = 0; k < len; k += 1) a[k] = (vel[i][k] - vel[i - 1][k]) / dt;
    acc.push(a);
  }

  let jerkSqSum = 0;
  let jerkCount = 0;
  for (let i = 1; i < acc.length; i += 1) {
    const dt = (dtList[i + 1] + dtList[i]) * 0.5;
    const len = acc[i].length;
    let normSq = 0;
    for (let k = 0; k < len; k += 1) {
      const j = (acc[i][k] - acc[i - 1][k]) / dt;
      normSq += j * j;
    }
    jerkSqSum += normSq;
    jerkCount += 1;
  }

  return {
    sampleCount: frames.length,
    maxVelocityJump,
    jerkRms: jerkCount > 0 ? Math.sqrt(jerkSqSum / jerkCount) : 0,
  };
}

/**
 * 3. 循环可检测性：
 * - 对零均值化后的姿态序列在 [minLag, maxLag] 内计算最大归一化自相关；
 * - 对不重叠的窗口段计算最小欧氏距离（检测是否重复回到同一姿态）。
 */
export function computeCyclicity(
  frames: readonly PoseSample[],
  minLagFrames: number,
  maxLagFrames: number,
  windowFrames = 30,
): CyclicitySummary {
  const n = frames.length;
  if (n === 0 || frames[0].values.length === 0) {
    return { peakAutocorrelation: 0, peakLagFrames: 0, minWindowDistance: 0 };
  }
  const dim = frames[0].values.length;
  const mean = new Array<number>(dim).fill(0);
  for (const f of frames) {
    for (let k = 0; k < dim; k += 1) mean[k] += f.values[k] ?? 0;
  }
  for (let k = 0; k < dim; k += 1) mean[k] /= n;

  const centered = frames.map((f) =>
    Array.from({ length: dim }, (_, k) => (f.values[k] ?? 0) - mean[k]),
  );

  let energy = 0;
  for (const row of centered) {
    for (const v of row) energy += v * v;
  }

  let peakAutocorrelation = 0;
  let peakLagFrames = 0;
  if (energy > 1e-12) {
    const startLag = Math.max(1, minLagFrames);
    const endLag = Math.min(n - 2, maxLagFrames);
    for (let lag = startLag; lag <= endLag; lag += 1) {
      let dot = 0;
      let normA = 0;
      let normB = 0;
      for (let i = 0; i < n - lag; i += 1) {
        const a = centered[i];
        const b = centered[i + lag];
        for (let k = 0; k < dim; k += 1) {
          dot += a[k] * b[k];
          normA += a[k] * a[k];
          normB += b[k] * b[k];
        }
      }
      const denom = Math.sqrt(normA * normB);
      const corr = denom > 1e-12 ? dot / denom : 0;
      if (corr > peakAutocorrelation) {
        peakAutocorrelation = corr;
        peakLagFrames = lag;
      }
    }
  }

  // 计算不重叠窗口的均值特征向量之间的最小距离
  const winCount = Math.floor(n / Math.max(1, windowFrames));
  let minWindowDistance = winCount >= 2 ? Infinity : 0;
  if (winCount >= 2) {
    const signatures: number[][] = [];
    for (let w = 0; w < winCount; w += 1) {
      const sig = new Array<number>(dim).fill(0);
      const base = w * windowFrames;
      for (let i = 0; i < windowFrames; i += 1) {
        for (let k = 0; k < dim; k += 1) sig[k] += frames[base + i].values[k] ?? 0;
      }
      for (let k = 0; k < dim; k += 1) sig[k] /= windowFrames;
      signatures.push(sig);
    }
    for (let i = 0; i < signatures.length; i += 1) {
      for (let j = i + 1; j < signatures.length; j += 1) {
        const d = vecDistance(signatures[i], signatures[j]);
        if (d < minWindowDistance) minWindowDistance = d;
      }
    }
  }

  return {
    peakAutocorrelation,
    peakLagFrames,
    minWindowDistance: Number.isFinite(minWindowDistance) ? minWindowDistance : 0,
  };
}

/** 4. 视线到位误差（度）。 */
export function computeGazeError(samples: readonly GazeErrorSample[]): GazeErrorSummary {
  if (samples.length === 0) return { count: 0, meanDeg: 0, p95Deg: 0, maxDeg: 0 };
  const errs = samples
    .map((s) => Math.hypot(s.targetDegX - s.actualDegX, s.targetDegY - s.actualDegY))
    .sort((a, b) => a - b);
  const sum = errs.reduce((acc, v) => acc + v, 0);
  return {
    count: errs.length,
    meanDeg: sum / errs.length,
    p95Deg: percentile(errs, 0.95),
    maxDeg: errs[errs.length - 1],
  };
}

/** 5. 眨眼间隔与频率统计（基线目标 12–20 次/分）。 */
export function computeBlinkStats(
  blinkTimestampsMs: readonly number[],
  totalDurationMs?: number,
): BlinkSummary {
  if (blinkTimestampsMs.length < 2) {
    const durationMin = totalDurationMs && totalDurationMs > 0 ? totalDurationMs / 60_000 : 0;
    return {
      count: blinkTimestampsMs.length,
      meanIntervalSec: 0,
      stdIntervalSec: 0,
      blinksPerMinute: durationMin > 0 ? blinkTimestampsMs.length / durationMin : 0,
    };
  }
  const sorted = [...blinkTimestampsMs].sort((a, b) => a - b);
  const intervals: number[] = [];
  for (let i = 1; i < sorted.length; i += 1) {
    intervals.push((sorted[i] - sorted[i - 1]) / 1000);
  }
  const mean = intervals.reduce((a, b) => a + b, 0) / intervals.length;
  const variance =
    intervals.reduce((acc, v) => acc + (v - mean) * (v - mean), 0) / intervals.length;
  const spanMs = totalDurationMs ?? Math.max(1, sorted[sorted.length - 1] - sorted[0]);
  return {
    count: sorted.length,
    meanIntervalSec: mean,
    stdIntervalSec: Math.sqrt(variance),
    blinksPerMinute: sorted.length / (spanMs / 60_000),
  };
}

/** 6. 行为切换频率、最小停留与 1 分钟内 A→B→A 往返抖动次数。 */
export function computeBehaviorSwitchStats(
  events: readonly BehaviorSwitchEvent[],
  totalDurationMs?: number,
): BehaviorSwitchSummary {
  if (events.length < 2) {
    return {
      switchCount: 0,
      minDwellMs: totalDurationMs ?? 0,
      backAndForthCount1Min: 0,
      switchesPerMinute: 0,
    };
  }
  const sorted = [...events].sort((a, b) => a.atMs - b.atMs);
  let minDwellMs = Infinity;
  let backAndForthCount1Min = 0;

  for (let i = 1; i < sorted.length; i += 1) {
    const dwell = sorted[i].atMs - sorted[i - 1].atMs;
    if (dwell < minDwellMs) minDwellMs = dwell;
    if (
      i >= 2 &&
      sorted[i].behavior === sorted[i - 2].behavior &&
      sorted[i].behavior !== sorted[i - 1].behavior &&
      sorted[i].atMs - sorted[i - 2].atMs <= 60_000
    ) {
      backAndForthCount1Min += 1;
    }
  }
  const spanMs = totalDurationMs ?? Math.max(1, sorted[sorted.length - 1].atMs - sorted[0].atMs);
  const switchCount = sorted.length - 1;
  return {
    switchCount,
    minDwellMs: Number.isFinite(minDwellMs) ? minDwellMs : 0,
    backAndForthCount1Min,
    switchesPerMinute: switchCount / (spanMs / 60_000),
  };
}

/** 7. 迟到数据影响次数（目标 = 0）。 */
export function computeStaleDataImpactCount(samples: readonly StaleEventSample[]): number {
  let impacts = 0;
  for (const s of samples) {
    if (s.turnId < s.activeTurnId && s.mutatedState) impacts += 1;
  }
  return impacts;
}
