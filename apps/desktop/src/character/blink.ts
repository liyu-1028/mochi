/**
 * blink —— 生理眨眼与视线/短语耦合控制器（S1-4，设计 §4.6）。
 *
 * 规格：
 * - 基线 12–20 次/分（均值间隔 ~3.6 s），非对称时序：闭合 40 ms + 睁开 80 ms；
 * - 唤醒度高/认知负荷高时频次增加；惊吓时短暂抑制；
 * - 视线转移 > 15° 时以 0.6–0.8 概率伴随眨眼；
 * - 说话短语边界触发高概率眨眼。
 */

export const BLINK_CLOSE_SEC = 0.04;
export const BLINK_OPEN_SEC = 0.08;
export const BLINK_TOTAL_SEC = BLINK_CLOSE_SEC + BLINK_OPEN_SEC;

const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));

export class BlinkController {
  private cooldownSec: number;
  private activeElapsed: number | null = null;
  private suppressRemaining = 0;
  private arousal = 0;
  private cognitiveLoad = 0;
  private minGapSec = 0.35;
  private sinceLastBlink = 1.0;

  value = 0;

  constructor(private readonly random = Math.random) {
    this.cooldownSec = this.sampleIntervalSec();
  }

  setState(opts: { arousal?: number; cognitiveLoad?: number }): void {
    if (opts.arousal != null) this.arousal = clamp(opts.arousal, -1, 1);
    if (opts.cognitiveLoad != null) this.cognitiveLoad = clamp(opts.cognitiveLoad, 0, 1);
  }

  /** 惊吓等瞬间短暂抑制眨眼。 */
  suppress(durationSec: number): void {
    this.suppressRemaining = Math.max(this.suppressRemaining, Math.max(0, durationSec));
  }

  /** 立即请求一次眨眼（受最小间隔与抑制窗口保护）。 */
  triggerNow(force = false): boolean {
    if (!force && (this.suppressRemaining > 0 || this.sinceLastBlink < this.minGapSec)) {
      return false;
    }
    this.activeElapsed = 0;
    this.sinceLastBlink = 0;
    this.cooldownSec = this.sampleIntervalSec();
    return true;
  }

  /** 视线转移耦合：转移角 > 15° 时以 0.6–0.8 概率触发伴随眨眼。 */
  onGazeShift(angleDeg: number): boolean {
    if (angleDeg <= 15) return false;
    const prob = clamp(0.6 + ((angleDeg - 15) / 45) * 0.2, 0.6, 0.8);
    if (this.random() < prob) return this.triggerNow();
    return false;
  }

  /** 短语边界耦合：说话停顿处以 0.65 概率伴随自然眨眼。 */
  onPhraseBoundary(): boolean {
    if (this.random() < 0.65) return this.triggerNow();
    return false;
  }

  step(dt: number, enabled = true): number {
    const safeDt = Math.min(Math.max(dt, 0), 0.1);
    this.sinceLastBlink += safeDt;
    if (this.suppressRemaining > 0) {
      this.suppressRemaining = Math.max(0, this.suppressRemaining - safeDt);
    }

    if (this.activeElapsed !== null) {
      this.activeElapsed += safeDt;
      if (this.activeElapsed >= BLINK_TOTAL_SEC) {
        this.activeElapsed = null;
        this.value = 0;
      } else if (this.activeElapsed <= BLINK_CLOSE_SEC) {
        const u = this.activeElapsed / BLINK_CLOSE_SEC;
        // 快速闭合（ease-in）
        this.value = u * u;
      } else {
        const u = (this.activeElapsed - BLINK_CLOSE_SEC) / BLINK_OPEN_SEC;
        // 较缓睁开（ease-out）
        this.value = 1 - u * (2 - u);
      }
      return this.value;
    }

    if (this.suppressRemaining <= 0) {
      this.cooldownSec -= safeDt;
      if (this.cooldownSec <= 0) {
        this.activeElapsed = 0;
        this.sinceLastBlink = 0;
        this.cooldownSec = enabled ? this.sampleIntervalSec() : 3.6;
        this.value = 0;
      }
    }

    return this.value;
  }

  /** 按唤醒度与认知负荷采样下一次眨眼间隔，对应静息 12–20 次/分（平均 ~3.6 s）。 */
  private sampleIntervalSec(): number {
    // 唤醒度与认知负荷越高，眨眼间隔越短（频次更高）
    const rateFactor = 1 + Math.max(0, this.arousal) * 0.25 + this.cognitiveLoad * 0.3;
    // 用两次均匀随机均值近似偏态钟形分布，落在 ~2.0–5.4 s（均 ~3.7 s ≈ 16.2 次/分）
    const u = (this.random() + this.random()) * 0.5;
    const baseSec = 2.0 + u * 3.4;
    return clamp(baseSec / rateFactor, 1.3, 6.2);
  }
}
