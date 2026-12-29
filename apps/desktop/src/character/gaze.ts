/**
 * gaze —— 视线跟随纯函数 + 分级眼/头/颈肩动力学控制器（S1-4，设计 §4.6）。
 *
 * 保留既有纯函数 `normalizeGaze` / `lerpGaze` 以保证零回归；
 * 新增 `HierarchicalGazeController` 实现：
 * - 语义目标优先级：直接交互对象 > 对话对象 > 当前活动物件 > 环境兴趣点 > 默认游离；
 * - 眼球：弹道式扫视（50–70 ms 最小加加速度曲线，大幅扫视带轻微过冲）+ 微扫视；
 * - 头部：二阶弹簧（f≈3.5 Hz, ζ≈0.8），比眼球显式延迟 95 ms（80–120 ms 规格）；
 * - 颈/肩：更慢二阶跟随（f≈1.8 Hz, ζ≈1.0）；
 * - 眼睑随垂直视线联动；大幅转移（>15°）回报转移角度供 BlinkController 耦合眨眼。
 */
import { DelayedSecondOrderScalar } from "./vrm/followThrough";

/** 灵敏度：光标到舞台边缘时眼球约到 60% 行程，观感更自然 */
export const GAZE_SENSITIVITY = 0.6;

export interface GazeTarget {
  x: number;
  y: number;
}

export interface StageRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

const clamp = (v: number, limit: number) => Math.min(limit, Math.max(-limit, v));

/** 光标页面坐标 → 归一化视线目标（舞台中心为 0,0） */
export function normalizeGaze(
  cursorX: number,
  cursorY: number,
  rect: StageRect,
  sensitivity: number = GAZE_SENSITIVITY,
): GazeTarget {
  if (rect.width <= 0 || rect.height <= 0) return { x: 0, y: 0 };
  const nx = (cursorX - (rect.left + rect.width / 2)) / (rect.width / 2);
  // 屏幕 Y 向下为正，场景 Y 轴向上为正 → 取反
  const ny = -(cursorY - (rect.top + rect.height / 2)) / (rect.height / 2);
  // `|| 0` 消除 -0（严格相等断言与参数写入都更干净）
  return { x: clamp(nx, 1) * sensitivity || 0, y: clamp(ny, 1) * sensitivity || 0 };
}

/** 每帧向目标逼近的 lerp 系数（60fps 下约 8 帧到位，无跳变） */
export const GAZE_LERP = 0.12;

export function lerpGaze(
  current: GazeTarget,
  target: GazeTarget,
  t: number = GAZE_LERP,
): GazeTarget {
  return {
    x: current.x + (target.x - current.x) * t,
    y: current.y + (target.y - current.y) * t,
  };
}

/** 最小加加速度曲线（Minimum-Jerk）：s(u) = 10u³ - 15u⁴ + 6u⁵，u ∈ [0,1]。 */
export function minimumJerk(u: number): number {
  const t = Math.min(1, Math.max(0, u));
  return t * t * t * (10 + t * (-15 + 6 * t));
}

export type GazePriority = "interaction" | "conversation" | "activity" | "interest" | "ambient";

const PRIORITY_RANK: Record<GazePriority, number> = {
  interaction: 5,
  conversation: 4,
  activity: 3,
  interest: 2,
  ambient: 1,
};

export interface GazeAvoidanceContext {
  /** 认知负荷（思考/工具调用）[0, 1] */
  cognitiveLoad?: number;
  /** 害羞或尴尬状态 */
  shy?: boolean;
  /** 用户专注模式：不直盯用户，避免监控感 */
  focused?: boolean;
  /** 当前正在说话 */
  speaking?: boolean;
}

export interface HierarchicalGazeOutput {
  /** 眼球最终归一化目标 [-1, 1]（已含弹道扫视、回避偏移与微扫视） */
  eyeX: number;
  eyeY: number;
  /** 头部跟随角（度）：比眼晚 ~95 ms */
  headYawDeg: number;
  headPitchDeg: number;
  /** 颈肩慢跟随角（度） */
  neckYawDeg: number;
  neckPitchDeg: number;
  /** 眼睑随垂直视线微闭增量 [0, 0.25]（下看时上眼睑自然下垂） */
  eyelidFollow: number;
  /** 若本帧触发新扫视，返回扫视跨越角度（度），用于 BlinkController 耦合眨眼 */
  saccadeShiftDeg: number;
  /** 是否正处于视线回避/游离状态 */
  averted: boolean;
  /** 害羞回避瞬间建议触发一次伴随眨眼 */
  avertBlinkRequested: boolean;
}

export class HierarchicalGazeController {
  private readonly sources = new Map<GazePriority, GazeTarget>();
  private eyeCurX = 0;
  private eyeCurY = 0;
  private saccadeStartX = 0;
  private saccadeStartY = 0;
  private saccadeEndX = 0;
  private saccadeEndY = 0;
  private saccadeElapsed = 1;
  private saccadeDuration = 0.06;
  private saccadeOvershoot = 0;

  private microTimer = 0.9;
  private microX = 0;
  private microY = 0;
  private microEnabled = true;

  // S2-4 视线回避状态
  private avoidance: Required<GazeAvoidanceContext> = {
    cognitiveLoad: 0,
    shy: false,
    focused: false,
    speaking: false,
  };
  private prevShy = false;
  private prevSpeaking = false;
  private postSpeechHoldSec = 0;
  private directFixationSec = 0;
  private nextWanderThresholdSec = 4.0;
  private wanderRemainingSec = 0;
  private wanderTarget: GazeTarget = { x: 0.45, y: 0.1 };
  private cogGlanceTimer = 3.2;
  private cogGlanceBackSec = 0;

  private readonly headYaw = new DelayedSecondOrderScalar({
    frequencyHz: 3.5,
    dampingRatio: 0.8,
    delayMs: 95,
  });
  private readonly headPitch = new DelayedSecondOrderScalar({
    frequencyHz: 3.5,
    dampingRatio: 0.8,
    delayMs: 95,
  });
  private readonly neckYaw = new DelayedSecondOrderScalar({
    frequencyHz: 1.8,
    dampingRatio: 1.0,
    delayMs: 130,
  });
  private readonly neckPitch = new DelayedSecondOrderScalar({
    frequencyHz: 1.8,
    dampingRatio: 1.0,
    delayMs: 130,
  });

  constructor(private readonly random = Math.random) {}

  setMicroSaccadesEnabled(enabled: boolean): void {
    this.microEnabled = enabled;
    if (!enabled) {
      this.microX = 0;
      this.microY = 0;
    }
  }

  /** 注册或清除某个语义优先级的视线目标。 */
  setSource(priority: GazePriority, target: GazeTarget | null): void {
    if (!target) {
      this.sources.delete(priority);
      return;
    }
    this.sources.set(priority, { x: clamp(target.x, 1), y: clamp(target.y, 1) });
  }

  /** 设置视线回避语义上下文（认知负荷、害羞、专注、说话状态）。 */
  setAvoidanceContext(ctx: GazeAvoidanceContext): void {
    const nextSpeaking = ctx.speaking ?? this.avoidance.speaking;
    // 说完话后保持注视 0.5–1.5 s 再自然移开（设计 §4.6）
    if (this.prevSpeaking && !nextSpeaking) {
      this.postSpeechHoldSec = 0.5 + this.random() * 1.0;
    }
    this.prevSpeaking = nextSpeaking;
    this.avoidance = {
      cognitiveLoad: Math.min(1, Math.max(0, ctx.cognitiveLoad ?? this.avoidance.cognitiveLoad)),
      shy: ctx.shy ?? this.avoidance.shy,
      focused: ctx.focused ?? this.avoidance.focused,
      speaking: nextSpeaking,
    };
  }

  /** 按优先级解析当前生效的语义目标。 */
  resolveTarget(): GazeTarget {
    let bestRank = -1;
    let best: GazeTarget = { x: 0, y: 0 };
    for (const [prio, target] of this.sources) {
      const rank = PRIORITY_RANK[prio];
      if (rank > bestRank) {
        bestRank = rank;
        best = target;
      }
    }
    return best;
  }

  step(dt: number, explicitTarget?: GazeTarget): HierarchicalGazeOutput {
    const safeDt = Math.min(Math.max(dt, 0), 0.1);
    let desired = explicitTarget
      ? { x: clamp(explicitTarget.x, 1), y: clamp(explicitTarget.y, 1) }
      : this.resolveTarget();

    // S2-4 视线回避规则（§4.6）：专注不盯人 / 害羞低移+眨眼 / 认知负荷移开+间歇回瞥 / 久视 3–5s 插入游离
    let averted = false;
    let avertBlinkRequested = false;
    if (this.postSpeechHoldSec > 0) {
      this.postSpeechHoldSec = Math.max(0, this.postSpeechHoldSec - safeDt);
    }

    if (this.avoidance.shy) {
      averted = true;
      if (!this.prevShy) avertBlinkRequested = true;
      desired = { x: desired.x >= 0 ? -0.55 : 0.55, y: -0.45 };
    } else if (this.avoidance.focused && !explicitTarget) {
      // 用户专注时不直盯屏幕中心/用户，自然偏看一侧
      averted = true;
      desired = { x: this.wanderTarget.x >= 0 ? 0.5 : -0.5, y: -0.15 };
    } else if (this.avoidance.cognitiveLoad >= 0.5) {
      this.cogGlanceTimer -= safeDt;
      if (this.cogGlanceBackSec > 0) {
        this.cogGlanceBackSec = Math.max(0, this.cogGlanceBackSec - safeDt);
      } else if (this.cogGlanceTimer <= 0) {
        this.cogGlanceBackSec = 0.4;
        this.cogGlanceTimer = 2.5 + this.random() * 2.0;
      } else {
        averted = true;
        desired = { x: 0.52, y: 0.32 };
      }
    } else if (this.postSpeechHoldSec <= 0 && !this.avoidance.speaking && !explicitTarget) {
      const lookingAtCenter = Math.hypot(desired.x, desired.y) < 0.25;
      if (this.wanderRemainingSec > 0) {
        this.wanderRemainingSec = Math.max(0, this.wanderRemainingSec - safeDt);
        averted = true;
        desired = this.wanderTarget;
      } else if (lookingAtCenter) {
        this.directFixationSec += safeDt;
        if (this.directFixationSec >= this.nextWanderThresholdSec) {
          this.directFixationSec = 0;
          this.nextWanderThresholdSec = 3.0 + this.random() * 2.0; // 3–5 s
          this.wanderRemainingSec = 0.8 + this.random() * 0.7;
          const side = this.random() < 0.5 ? -1 : 1;
          this.wanderTarget = {
            x: side * (0.35 + this.random() * 0.3),
            y: (this.random() - 0.5) * 0.25,
          };
          averted = true;
          desired = this.wanderTarget;
        }
      } else {
        this.directFixationSec = 0;
      }
    }
    this.prevShy = this.avoidance.shy;

    // 检测显著目标位移（映射约 35° 满行程）触发弹道式扫视（50–70 ms）
    let saccadeShiftDeg = 0;
    const dxEnd = desired.x - this.saccadeEndX;
    const dyEnd = desired.y - this.saccadeEndY;
    const deltaNorm = Math.hypot(dxEnd, dyEnd);
    if (deltaNorm > 0.08) {
      saccadeShiftDeg = deltaNorm * 38;
      this.saccadeStartX = this.eyeCurX;
      this.saccadeStartY = this.eyeCurY;
      this.saccadeEndX = desired.x;
      this.saccadeEndY = desired.y;
      this.saccadeElapsed = 0;
      this.saccadeDuration = 0.05 + Math.min(1, deltaNorm) * 0.02; // 50–70 ms
      // 大幅度扫视（>0.4）附加轻微过冲（~4%）
      this.saccadeOvershoot = deltaNorm > 0.4 ? 0.04 : 0;
    } else {
      // 小幅连续跟踪（如慢移光标）直接平滑逼近
      this.saccadeEndX = desired.x;
      this.saccadeEndY = desired.y;
    }

    if (this.saccadeElapsed < this.saccadeDuration) {
      this.saccadeElapsed = Math.min(this.saccadeDuration, this.saccadeElapsed + safeDt);
      const u = this.saccadeElapsed / this.saccadeDuration;
      const base = minimumJerk(u);
      const overshoot = this.saccadeOvershoot * Math.sin(u * Math.PI);
      const progress = base + overshoot;
      this.eyeCurX = this.saccadeStartX + (this.saccadeEndX - this.saccadeStartX) * progress;
      this.eyeCurY = this.saccadeStartY + (this.saccadeEndY - this.saccadeStartY) * progress;
    } else {
      const follow = 1 - Math.exp(-safeDt * 24);
      this.eyeCurX += (this.saccadeEndX - this.eyeCurX) * follow;
      this.eyeCurY += (this.saccadeEndY - this.eyeCurY) * follow;
    }

    // 注视微扫视（0.5–2.0 s，±0.5–1.5° ≈ ±0.015–0.04 归一化）
    if (this.microEnabled) {
      this.microTimer -= safeDt;
      if (this.microTimer <= 0) {
        this.microTimer = 0.5 + this.random() * 1.5;
        this.microX = (this.random() - 0.5) * 0.05;
        this.microY = (this.random() - 0.5) * 0.03;
      }
    }

    const eyeX = clamp(this.eyeCurX + this.microX, 1);
    const eyeY = clamp(this.eyeCurY + this.microY, 1);

    // 头部与颈肩分级延迟跟随
    const targetHeadYaw = clamp(desired.x * 22, 18);
    const targetHeadPitch = clamp(-desired.y * 14, 12);
    const headYawDeg = this.headYaw.step(targetHeadYaw, safeDt);
    const headPitchDeg = this.headPitch.step(targetHeadPitch, safeDt);

    const neckYawDeg = this.neckYaw.step(targetHeadYaw * 0.55, safeDt);
    const neckPitchDeg = this.neckPitch.step(targetHeadPitch * 0.5, safeDt);

    // 下看时眼睑自然微下垂
    const eyelidFollow = eyeY < 0 ? Math.min(0.25, -eyeY * 0.25) : 0;

    return {
      eyeX,
      eyeY,
      headYawDeg,
      headPitchDeg,
      neckYawDeg,
      neckPitchDeg,
      eyelidFollow,
      saccadeShiftDeg,
      averted,
      avertBlinkRequested,
    };
  }
}
