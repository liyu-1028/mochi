/**
 * lifeformSim —— 无头时间快进仿真器（S3-2，设计 §5.4）。
 *
 * 以可注入虚拟时钟在 1 秒内跑完 7 天（604,800 秒）模拟，支持 4 类用户互动剧本：
 * - `active`：日常高频互动与工作专注交替
 * - `sparse`：稀疏使用（每天仅短暂现身 + 长时间离线模拟）
 * - `neglected`：长期冷落（无交互挂机）
 * - `poked`：周期性高频戳击骚扰与轻抚修复
 * 用于检验承诺滞回（1 分钟往返切换 = 0）、最小停留、无需求/情绪死锁与看书项目推进。
 */
import { createMemorySelfStateClient } from "../api/selfStateClient";
import { computeBehaviorSwitchStats, type BehaviorSwitchEvent } from "../character/lifeformMetrics";
import { LifeformRuntime } from "./lifeformRuntime";

export type SimulationScenario = "active" | "sparse" | "neglected" | "poked";

export interface SimulationReport {
  scenario: SimulationScenario;
  days: number;
  switchCount: number;
  minDwellMs: number;
  backAndForth1Min: number;
  behaviorSharePct: Record<string, number>;
  minEnergy: number;
  maxEnergy: number;
  pleasureStd: number;
  pagesAdvanced: number;
  refusalCount: number;
  passed: boolean;
  failures: string[];
}

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * 1 Hz 步进快进仿真（步长 5 秒等效推进，加速比 > 1000x，完整校验 7 天作息与交互）。
 */
export function runHeadlessSimulation(
  scenario: SimulationScenario,
  days = 7,
  seed = 2026,
): SimulationReport {
  const stepSec = 5;
  const totalSteps = Math.floor((days * 86_400) / stepSec);
  let virtualNow = Date.UTC(2026, 11, 1, 9, 0, 0);

  const store = createMemorySelfStateClient(() => virtualNow);
  const runtime = new LifeformRuntime({
    store,
    now: () => virtualNow,
    random: mulberry32(seed),
  });

  const switches: BehaviorSwitchEvent[] = [];
  const behaviorCounts: Record<string, number> = {};
  const pleasures: number[] = [];
  let minEnergy = 100;
  let maxEnergy = 0;
  let prevBehavior = "";
  let refusalCount = 0;

  for (let i = 0; i < totalSteps; i += 1) {
    virtualNow += stepSec * 1000;
    const secOfDay = (i * stepSec) % 86_400;
    const hour = Math.floor(((9 * 3600 + secOfDay) % 86_400) / 3600);

    const focused =
      scenario === "active"
        ? (hour >= 10 && hour < 12) || (hour >= 14 && hour < 17)
        : scenario === "sparse"
          ? hour === 15
          : false;

    const idleMs =
      scenario === "neglected"
        ? 30 * 60_000
        : scenario === "sparse"
          ? hour >= 10 && hour <= 11
            ? 0
            : 20 * 60_000
          : hour >= 0 && hour < 8
            ? 60 * 60_000
            : 0;

    // 注入剧本互动
    if (scenario === "active" && i > 0 && i % 360 === 0 && !focused && idleMs === 0) {
      runtime.onTouch("Head", false, virtualNow);
    } else if (scenario === "poked" && i > 0 && i % 500 === 0) {
      runtime.onTouch("Face", false, virtualNow);
      runtime.onTouch("Face", false, virtualNow + 300);
      runtime.onTouch("Face", true, virtualNow + 600);
    } else if (scenario === "poked" && i > 0 && i % 500 === 15) {
      // 75 秒后轻抚安抚修复
      runtime.onTouch("Head", false, virtualNow);
    }

    const snap = runtime.stepDecision({
      nowMs: virtualNow,
      hour,
      focused,
      idleMs,
      cursorNovelty: scenario === "active" && !focused && i % 90 === 0,
    });
    runtime.stepFrame(stepSec, virtualNow);

    behaviorCounts[snap.behavior] = (behaviorCounts[snap.behavior] ?? 0) + 1;
    // 自主决策防抖统计仅跟踪自主行为（排除用户硬打断产生的瞬时 petted/poked 回归）
    const isTransientReflex =
      snap.behavior === "petted" ||
      snap.behavior === "poked" ||
      snap.behavior === "drag_dangle" ||
      snap.behavior === "land_cushion";
    if (!isTransientReflex && snap.behavior !== prevBehavior) {
      switches.push({ atMs: virtualNow, behavior: snap.behavior });
      if (snap.behavior === "refuse_tired" || snap.behavior === "refuse_annoyed") {
        refusalCount += 1;
      }
      prevBehavior = snap.behavior;
    }

    const e = runtime.currentState.needs.energy;
    if (e < minEnergy) minEnergy = e;
    if (e > maxEnergy) maxEnergy = e;
    if (i % 12 === 0) pleasures.push(snap.emotion.pad.p);
  }

  const swStats = computeBehaviorSwitchStats(switches, days * 86_400 * 1000);
  const behaviorSharePct: Record<string, number> = {};
  for (const [k, cnt] of Object.entries(behaviorCounts)) {
    behaviorSharePct[k] = Number(((cnt / totalSteps) * 100).toFixed(1));
  }

  const meanP = pleasures.reduce((a, b) => a + b, 0) / Math.max(1, pleasures.length);
  const pleasureStd = Math.sqrt(
    pleasures.reduce((acc, v) => acc + (v - meanP) * (v - meanP), 0) /
      Math.max(1, pleasures.length),
  );

  const book = runtime.currentState.projects.find((p) => p.id === "read_book");
  const pagesAdvanced = Math.round((book?.progress ?? 0) + (book?.completedCount ?? 0) * 100);

  const failures: string[] = [];
  if (swStats.backAndForthCount1Min > 0) {
    failures.push(`1 分钟内出现 ${swStats.backAndForthCount1Min} 次来回抖动切换`);
  }
  if (Object.keys(behaviorCounts).length < 2) {
    failures.push("7 天内行为陷入单一状态死锁");
  }
  if (maxEnergy - minEnergy < 10) {
    failures.push("精力曲线缺乏昼夜节律波动");
  }
  if (scenario === "poked" && refusalCount === 0) {
    failures.push("高频骚扰剧本未触发赌气拒绝边界");
  }
  if ((scenario === "active" || scenario === "sparse") && pagesAdvanced < 5) {
    failures.push(`看书项目未随时间推进（仅 ${pagesAdvanced} 页）`);
  }

  return {
    scenario,
    days,
    switchCount: swStats.switchCount,
    minDwellMs: swStats.minDwellMs,
    backAndForth1Min: swStats.backAndForthCount1Min,
    behaviorSharePct,
    minEnergy: Number(minEnergy.toFixed(1)),
    maxEnergy: Number(maxEnergy.toFixed(1)),
    pleasureStd: Number(pleasureStd.toFixed(4)),
    pagesAdvanced,
    refusalCount,
    passed: failures.length === 0,
    failures,
  };
}
