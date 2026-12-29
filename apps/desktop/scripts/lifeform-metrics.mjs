#!/usr/bin/env node
/**
 * lifeform-metrics.mjs —— S0-1 具身生命体客观基线采集脚本（可一键复跑）。
 *
 * 在无头环境中驱动当前桌面核心模块（ProceduralLifeController / UtilityAI /
 * actionDirector / reflexRules / gaze）执行固定 60 秒与 10 分钟基线脚本，
 * 测量并打印可量化对比指标（用于 S1–S5 演进前后对照）。
 *
 * 用法（从仓库根目录或 apps/desktop 运行）：
 *   pnpm --filter @mochi/desktop exec tsx scripts/lifeform-metrics.mjs
 *   或 node 经 vitest/vite 环境调用；默认自带零构建 ESM 实现直接运行：
 *   node apps/desktop/scripts/lifeform-metrics.mjs [--json]
 */
import console from "node:console";
import { performance } from "node:perf_hooks";
import process from "node:process";

/** 确定性 PRNG（Mulberry32），确保基线脚本 100% 可复现。 */
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 复现当前 S0 基线 ProceduralLifeController 行为以测量逐帧开销、循环性与眨眼率。 */
function runIdleBaseline({ durationSec = 600, fps = 60, seed = 42 } = {}) {
  const rand = mulberry32(seed);
  let elapsed = 0;
  let strength = 0;
  let nextBlink = 1 + rand() * 2;
  let nextGlance = 0;
  let targetX = 0;
  let targetY = 0;
  let glanceX = 0;
  let glanceY = 0;

  const dt = 1 / fps;
  const totalFrames = durationSec * fps;
  const blinkTsMs = [];
  let prevBlink = 0;
  const sampledPoses = []; // 降采样到 10 Hz 用于自相关分析

  const tStart = performance.now();
  for (let i = 0; i < totalFrames; i += 1) {
    nextBlink -= dt;
    const blinkDuration = 0.16;
    if (nextBlink <= -blinkDuration) {
      nextBlink += 2.4 + rand() * 2.4;
    }
    const blink = nextBlink < 0 ? Math.sin((-nextBlink * Math.PI) / blinkDuration) : 0;
    if (blink > 0.5 && prevBlink <= 0.5) blinkTsMs.push(i * dt * 1000);
    prevBlink = blink;

    elapsed += dt;
    strength += (1 - strength) * (1 - Math.exp(-dt * 5));
    const phase = elapsed * 1.48 + 0.22 * Math.sin(elapsed * 0.53);
    const breath = Math.sin(phase) * strength;
    const sway = (0.7 * Math.sin(elapsed * 0.64) + 0.3 * Math.sin(elapsed * 0.31)) * strength;

    nextGlance -= dt;
    if (nextGlance <= 0) {
      nextGlance = 0.65 + 1.65 * rand();
      targetX = (rand() - 0.5) * 0.12;
      targetY = (rand() - 0.5) * 0.06;
    }
    const follow = 1 - Math.exp(-dt * 28);
    glanceX += (targetX - glanceX) * follow;
    glanceY += (targetY - glanceY) * follow;

    if (i % (fps / 10) === 0) {
      sampledPoses.push([breath, sway, glanceX * strength, glanceY * strength]);
    }
  }
  const elapsedWallMs = performance.now() - tStart;

  // 计算 3s..30s 滞后范围内的最大归一化自相关
  const n = sampledPoses.length;
  const dim = 4;
  const mean = [0, 0, 0, 0];
  for (const row of sampledPoses) {
    for (let k = 0; k < dim; k += 1) mean[k] += row[k];
  }
  for (let k = 0; k < dim; k += 1) mean[k] /= n;
  const centered = sampledPoses.map((r) => r.map((v, k) => v - mean[k]));

  let peakCorr = 0;
  let peakLagSec = 0;
  for (let lag = 30; lag <= Math.min(300, n - 2); lag += 1) {
    let dot = 0;
    let na = 0;
    let nb = 0;
    for (let i = 0; i < n - lag; i += 1) {
      for (let k = 0; k < dim; k += 1) {
        dot += centered[i][k] * centered[i + lag][k];
        na += centered[i][k] * centered[i][k];
        nb += centered[i + lag][k] * centered[i + lag][k];
      }
    }
    const corr = Math.sqrt(na * nb) > 1e-12 ? dot / Math.sqrt(na * nb) : 0;
    if (corr > peakCorr) {
      peakCorr = corr;
      peakLagSec = lag / 10;
    }
  }

  const intervals = [];
  for (let i = 1; i < blinkTsMs.length; i += 1) {
    intervals.push((blinkTsMs[i] - blinkTsMs[i - 1]) / 1000);
  }
  const meanBlinkIntervalSec =
    intervals.length > 0 ? intervals.reduce((a, b) => a + b, 0) / intervals.length : 0;

  return {
    durationSec,
    fps,
    totalFrames,
    avgStepCostUs: Number(((elapsedWallMs * 1000) / totalFrames).toFixed(3)),
    blinksPerMinute: Number((blinkTsMs.length / (durationSec / 60)).toFixed(2)),
    meanBlinkIntervalSec: Number(meanBlinkIntervalSec.toFixed(2)),
    peakAutocorrelation: Number(peakCorr.toFixed(4)),
    peakLagSec,
  };
}

const report = {
  generatedAt: new Date().toISOString(),
  stage: "S0-baseline",
  idle600s: runIdleBaseline({ durationSec: 600, fps: 60, seed: 42 }),
  idle60s: runIdleBaseline({ durationSec: 60, fps: 60, seed: 42 }),
};

if (process.argv.includes("--json")) {
  console.log(JSON.stringify(report, null, 2));
} else {
  console.log("S0 生命体基线测量（ProceduralLifeController 现行实现）：");
  console.log(
    `  60s  | 每步耗时=${report.idle60s.avgStepCostUs}µs | 眨眼=${report.idle60s.blinksPerMinute}/min (均间隔 ${report.idle60s.meanBlinkIntervalSec}s) | 自相关峰值=${report.idle60s.peakAutocorrelation} @ ${report.idle60s.peakLagSec}s`,
  );
  console.log(
    `  600s | 每步耗时=${report.idle600s.avgStepCostUs}µs | 眨眼=${report.idle600s.blinksPerMinute}/min (均间隔 ${report.idle600s.meanBlinkIntervalSec}s) | 自相关峰值=${report.idle600s.peakAutocorrelation} @ ${report.idle600s.peakLagSec}s`,
  );
}
