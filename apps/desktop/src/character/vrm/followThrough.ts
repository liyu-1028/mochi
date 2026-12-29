/**
 * followThrough —— 运动链分层重叠与拖尾二阶动力学（S1-2，设计 §4.3）。
 *
 * 同一目标驱动下，躯干先动、头/上臂次之、前臂与手最晚并带轻微过冲：
 * - torso:    f=2.5 Hz, ζ=1.0,  delay=0 ms
 * - head:     f=3.5 Hz, ζ=0.85, delay=20 ms
 * - upperArm: f=3.0 Hz, ζ=0.85, delay=30 ms
 * - forearm:  f=3.5 Hz, ζ=0.75, delay=60 ms
 * 同一阶跃输入下，末端峰值比近端晚 40–120 ms。
 */

export type ChainTier = "torso" | "head" | "upperArm" | "forearm";

export interface SecondOrderConfig {
  /** 自然频率（Hz） */
  frequencyHz: number;
  /** 阻尼比（<1 允许自然轻微过冲，=1 临界阻尼） */
  dampingRatio: number;
  /** 显式相位延迟（ms） */
  delayMs: number;
}

export const CHAIN_TIER_CONFIGS: Record<ChainTier, SecondOrderConfig> = {
  torso: { frequencyHz: 2.8, dampingRatio: 1.0, delayMs: 0 },
  head: { frequencyHz: 3.5, dampingRatio: 0.85, delayMs: 25 },
  upperArm: { frequencyHz: 3.0, dampingRatio: 0.85, delayMs: 40 },
  forearm: { frequencyHz: 3.1, dampingRatio: 0.75, delayMs: 75 },
};

/** 标量二阶系统（支持显式输入延迟线 + 稳定半隐式子步积分）。 */
export class DelayedSecondOrderScalar {
  private y: number;
  private yd = 0;
  private readonly history: Array<{ t: number; v: number }> = [];
  private clock = 0;

  constructor(
    private readonly config: SecondOrderConfig,
    initial = 0,
  ) {
    this.y = initial;
    this.history.push({ t: 0, v: initial });
  }

  get value(): number {
    return this.y;
  }

  get velocity(): number {
    return this.yd;
  }

  reset(value = 0): void {
    this.y = value;
    this.yd = 0;
    this.clock = 0;
    this.history.length = 0;
    this.history.push({ t: 0, v: value });
  }

  step(target: number, dt: number): number {
    const safeDt = Math.min(Math.max(dt, 0), 0.1);
    if (safeDt === 0) return this.y;

    this.clock += safeDt;
    this.history.push({ t: this.clock, v: target });
    const delaySec = this.config.delayMs / 1000;
    const sampleTime = this.clock - delaySec;

    // 清理过旧历史，仅保留延迟窗口所需
    while (this.history.length > 2 && this.history[1].t <= sampleTime) {
      this.history.shift();
    }

    let delayedTarget = target;
    if (delaySec > 0) {
      if (sampleTime <= this.history[0].t) {
        delayedTarget = this.history[0].v;
      } else {
        // 线性插值获取精确延迟值
        for (let i = 1; i < this.history.length; i += 1) {
          const prev = this.history[i - 1];
          const curr = this.history[i];
          if (curr.t >= sampleTime) {
            const span = Math.max(1e-6, curr.t - prev.t);
            const alpha = (sampleTime - prev.t) / span;
            delayedTarget = prev.v + (curr.v - prev.v) * alpha;
            break;
          }
        }
      }
    }

    // 子步积分保证即使低帧率（15–30 FPS）也绝对稳定
    const omega = 2 * Math.PI * this.config.frequencyHz;
    const zeta = this.config.dampingRatio;
    const subSteps = Math.max(1, Math.ceil(safeDt / (1 / 120)));
    const h = safeDt / subSteps;
    for (let s = 0; s < subSteps; s += 1) {
      const accel = omega * omega * (delayedTarget - this.y) - 2 * zeta * omega * this.yd;
      this.yd += accel * h;
      this.y += this.yd * h;
    }
    return this.y;
  }
}

/** 3 轴向量延迟二阶跟随器（用于单个骨骼的欧拉/位移拖尾）。 */
export class DelayedSecondOrderVec3 {
  private readonly sx: DelayedSecondOrderScalar;
  private readonly sy: DelayedSecondOrderScalar;
  private readonly sz: DelayedSecondOrderScalar;

  constructor(config: SecondOrderConfig, initial: readonly [number, number, number] = [0, 0, 0]) {
    this.sx = new DelayedSecondOrderScalar(config, initial[0]);
    this.sy = new DelayedSecondOrderScalar(config, initial[1]);
    this.sz = new DelayedSecondOrderScalar(config, initial[2]);
  }

  step(x: number, y: number, z: number, dt: number): [number, number, number] {
    return [this.sx.step(x, dt), this.sy.step(y, dt), this.sz.step(z, dt)];
  }

  reset(x = 0, y = 0, z = 0): void {
    this.sx.reset(x);
    this.sy.reset(y);
    this.sz.reset(z);
  }
}
