/**
 * ProceduralLifeController —— 抗循环随机微动、慢漂移、变化节拍与生理呼吸（S1-3，设计 §4.5、§4.8）。
 *
 * 相比 S0 固定周期双正弦（600s 自相关 0.852）：
 * 1. 噪声微动：每通道由 3 条互质无理周期（4.13s / 6.71s / 10.89s）加平滑随机目标驱动；
 * 2. 有界慢漂移：Ornstein-Uhlenbeck 随机游走确保 1 小时窗口内永不回到同一静态姿态；
 * 3. 变化节拍：每 20–40 s 插入一次轻量习惯微动作（歪头微调、看别处、松肩、换重心）；
 * 4. 呼吸与眨眼交由独立 `BreathingController` 与 `BlinkController` 驱动。
 */
import { BlinkController } from "../blink";
import { BreathingController, type BreathingModulation } from "./breathing";

export type IdleBeatKind = "none" | "head_tilt" | "look_aside" | "shoulder_relax" | "shift_weight";

const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));

/** 有界 Ornstein-Uhlenbeck 慢漂移通道（平滑、有界、永不严格周期重复）。 */
class BoundedDriftChannel {
  value = 0;
  private velocity = 0;

  constructor(
    private readonly limit: number,
    private readonly stiffness: number,
    private readonly diffusion: number,
  ) {}

  step(dt: number, random: () => number): number {
    // Box-Muller 近似（3 均匀和中心化，零额外状态）
    const noise = (random() + random() + random() - 1.5) * 1.6;
    const accel = -this.stiffness * this.value - 1.6 * this.velocity + this.diffusion * noise;
    this.velocity += accel * dt;
    this.value = clamp(this.value + this.velocity * dt, -this.limit, this.limit);
    return this.value;
  }

  reset(): void {
    this.value = 0;
    this.velocity = 0;
  }
}

export class ProceduralLifeController {
  private elapsed = 0;
  private strength = 0;
  private nextGlance = 0;
  private targetX = 0;
  private targetY = 0;
  private glanceX = 0;
  private glanceY = 0;

  // 抗循环：3 通道有界慢漂移 + 20–40 s 变化节拍
  private readonly swayDrift = new BoundedDriftChannel(0.65, 0.08, 0.32);
  private readonly headYawDrift = new BoundedDriftChannel(0.08, 0.1, 0.045);
  private readonly headPitchDrift = new BoundedDriftChannel(0.05, 0.12, 0.03);
  private readonly headRollDrift = new BoundedDriftChannel(0.06, 0.1, 0.035);

  private nextBeatSec: number;
  private activeBeat: {
    kind: Exclude<IdleBeatKind, "none">;
    elapsed: number;
    duration: number;
    sign: number;
  } | null = null;

  readonly breathing = new BreathingController();
  readonly blinker: BlinkController;

  // 兼容既有公共输出
  blink = 0;
  breath = 0;
  sway = 0;
  gazeX = 0;
  gazeY = 0;

  // S1-3 新增通道（供 upperBody / driver 消费）
  driftPitch = 0;
  driftYaw = 0;
  driftRoll = 0;
  shoulderDrop = 0;
  yawnOpen = 0;
  currentBeat: IdleBeatKind = "none";

  // 省电/低帧降级开关：关闭时停掉高频微扰与慢漂移
  private microMotionEnabled = true;

  constructor(private readonly random = Math.random) {
    this.blinker = new BlinkController(random);
    this.nextBeatSec = 20 + random() * 20;
  }

  setMicroMotionEnabled(enabled: boolean): void {
    this.microMotionEnabled = enabled;
  }

  setPhysiology(mod: BreathingModulation & { cognitiveLoad?: number }): void {
    this.breathing.setModulation(mod);
    this.blinker.setState({ arousal: mod.arousal, cognitiveLoad: mod.cognitiveLoad });
  }

  triggerSigh(strength = 1): void {
    this.breathing.triggerSigh(strength);
  }

  triggerYawn(strength = 1): void {
    this.breathing.triggerYawn(strength);
  }

  triggerInhaleBoost(strength = 0.5): void {
    this.breathing.triggerInhaleBoost(strength);
  }

  onGazeShift(angleDeg: number): boolean {
    return this.blinker.onGazeShift(angleDeg);
  }

  onPhraseBoundary(): boolean {
    return this.blinker.onPhraseBoundary();
  }

  step(delta: number, enabled: boolean, amplitude: number): void {
    const dt = Math.min(Math.max(delta, 0), 0.1);
    this.blink = this.blinker.step(dt, enabled);

    if (!enabled || amplitude === 0) {
      this.strength = 0;
      this.breath = 0;
      this.sway = 0;
      this.gazeX = 0;
      this.gazeY = 0;
      this.driftPitch = 0;
      this.driftYaw = 0;
      this.driftRoll = 0;
      this.shoulderDrop = 0;
      this.yawnOpen = 0;
      this.currentBeat = "none";
      return;
    }

    this.elapsed += dt;
    this.strength += (amplitude - this.strength) * (1 - Math.exp(-dt * 5));
    const s = this.elapsed;

    // 1. 独立生理呼吸（静息幅度稳态限在 [-1, 1]，离散叹气/哈欠允许超出）
    const bSample = this.breathing.step(dt, this.random);
    const quietBreath = clamp(bSample.chest, -1, 1);
    const discreteBoost =
      bSample.shoulderDrop > 0 || bSample.yawnOpen > 0 ? bSample.chest : quietBreath;
    this.breath = discreteBoost * this.strength;
    this.shoulderDrop = bSample.shoulderDrop * this.strength;
    this.yawnOpen = bSample.yawnOpen * this.strength;

    // 2. 抗循环噪声微动 + 有界慢漂移（使用互质周期 4.13 / 6.71 / 10.89s + OU 随机游走）
    let beatSway = 0;
    let beatYaw = 0;
    let beatRoll = 0;
    let beatGazeX = 0;

    if (this.microMotionEnabled) {
      const swayDriftVal = this.swayDrift.step(dt, this.random);
      const yawDriftVal = this.headYawDrift.step(dt, this.random);
      const pitchDriftVal = this.headPitchDrift.step(dt, this.random);
      const rollDriftVal = this.headRollDrift.step(dt, this.random);

      const multiFreqSway =
        0.28 * Math.sin((s * 2 * Math.PI) / 7.31 + swayDriftVal * 3.1) +
        0.36 * Math.sin((s * 2 * Math.PI) / 11.87 - yawDriftVal * 15) +
        0.36 * Math.sin((s * 2 * Math.PI) / 19.13 + pitchDriftVal * 18);

      // 3. 20–40 s 随机变化节拍
      if (this.activeBeat) {
        this.activeBeat.elapsed += dt;
        const u = this.activeBeat.elapsed / this.activeBeat.duration;
        if (u >= 1) {
          this.activeBeat = null;
          this.currentBeat = "none";
        } else {
          const env = Math.sin(u * Math.PI);
          this.currentBeat = this.activeBeat.kind;
          if (this.activeBeat.kind === "head_tilt") {
            beatRoll = env * 0.11 * this.activeBeat.sign;
            beatYaw = env * 0.05 * this.activeBeat.sign;
          } else if (this.activeBeat.kind === "look_aside") {
            beatYaw = env * 0.14 * this.activeBeat.sign;
            beatGazeX = env * 0.16 * this.activeBeat.sign;
          } else if (this.activeBeat.kind === "shoulder_relax") {
            this.shoulderDrop = Math.max(this.shoulderDrop, env * 0.45 * this.strength);
          } else if (this.activeBeat.kind === "shift_weight") {
            beatSway = env * 0.55 * this.activeBeat.sign;
          }
        }
      } else {
        this.nextBeatSec -= dt;
        if (this.nextBeatSec <= 0) {
          const pool: Exclude<IdleBeatKind, "none">[] = [
            "head_tilt",
            "look_aside",
            "shoulder_relax",
            "shift_weight",
          ];
          const pick = pool[Math.floor(this.random() * pool.length) % pool.length];
          this.activeBeat = {
            kind: pick,
            elapsed: 0,
            duration: 2.2 + this.random() * 1.8,
            sign: this.random() < 0.5 ? -1 : 1,
          };
          this.nextBeatSec = 20 + this.random() * 20;
        }
      }

      this.sway =
        clamp(multiFreqSway * 0.78 + swayDriftVal * 0.9 + beatSway, -1, 1) * this.strength;
      this.driftPitch = pitchDriftVal * this.strength;
      this.driftYaw = (yawDriftVal + beatYaw) * this.strength;
      this.driftRoll = (rollDriftVal + beatRoll) * this.strength;
    } else {
      this.sway = 0;
      this.driftPitch = 0;
      this.driftYaw = 0;
      this.driftRoll = 0;
      this.currentBeat = "none";
    }

    // 4. 注视期间微扫视（0.5–2.0 s，严格限幅在 ±0.06 内）
    this.nextGlance -= dt;
    if (this.nextGlance <= 0) {
      this.nextGlance = 0.5 + 1.5 * this.random();
      this.targetX = (this.random() - 0.5) * 0.11;
      this.targetY = (this.random() - 0.5) * 0.06;
    }
    const follow = 1 - Math.exp(-dt * 28);
    this.glanceX += (this.targetX - this.glanceX) * follow;
    this.glanceY += (this.targetY - this.glanceY) * follow;
    this.gazeX = clamp(this.glanceX + beatGazeX * 0.18, -0.059, 0.059) * this.strength;
    this.gazeY = clamp(this.glanceY, -0.03, 0.03) * this.strength;
  }
}
