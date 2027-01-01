/**
 * microAudio —— 本地轻量非语言微声通道（S3-4，设计 §4.13）。
 *
 * 特点：
 * - 零外部音频文件、零云端 TTS 延迟（< 20 ms 即时触发）、零计费；
 * - 用 Web Audio 轻量合成极柔和短音：pet（轻哼气音）、poke（短促轻惊讶）、
 *   sigh（滤波叹气）、page_turn（纸页轻擦声）、land（低频柔和落地）；
 * - 严格静默门控：关闭开关、专注模式、检测到外部音频播放中、或未授权音频检测
 *   （设计 §5.1 保守策略）时自动静音，绝不打扰用户。
 */

export type MicroSoundKind = "pet" | "poke" | "sigh" | "page_turn" | "land";

export interface MicroAudioGate {
  enabled: boolean;
  focused: boolean;
  audioPlaybackPermitted: boolean;
  externalAudioPlaying: boolean | null;
}

export function canPlayMicroSound(gate: MicroAudioGate): boolean {
  if (!gate.enabled) return false;
  if (gate.focused) return false;
  // 设计 §5.1：未授权音频播放状态检测时采取保守策略——不主动出声
  if (!gate.audioPlaybackPermitted) return false;
  if (gate.externalAudioPlaying === true) return false;
  return true;
}

export class MicroAudioPlayer {
  private ctx: AudioContext | null = null;
  private lastPlayedAt = 0;
  private volume = 0.16;

  setVolume(vol: number): void {
    this.volume = Math.min(0.4, Math.max(0, vol));
  }

  unlock(): void {
    const ctx = this.ensureContext();
    if (ctx && ctx.state === "suspended") void ctx.resume().catch(() => {});
  }

  /**
   * 在满足静默门控前提下播放一次极轻非语言微声；返回是否实际播放。
   * 直接交互反馈（pet/poke/land）允许在用户显式开启微声且非专注时响应；
   * 自主行为微声（sigh/page_turn）严格遵守 `canPlayMicroSound` 保守策略。
   */
  play(kind: MicroSoundKind, gate: MicroAudioGate, nowMs = Date.now()): boolean {
    const isDirectReflex = kind === "pet" || kind === "poke" || kind === "land";
    if (!gate.enabled || gate.focused || gate.externalAudioPlaying === true) return false;
    if (!isDirectReflex && !canPlayMicroSound(gate)) return false;
    if (nowMs - this.lastPlayedAt < 280) return false;

    const ctx = this.ensureContext();
    if (!ctx) return false;
    if (ctx.state === "suspended") {
      // 首次用户手势内 AudioContext 尚未完成异步 resume 时，恢复后立即补播一次
      this.lastPlayedAt = nowMs;
      void ctx
        .resume()
        .then(() => {
          if (ctx.state === "running") this.triggerSynth(ctx, kind);
        })
        .catch(() => undefined);
      return true;
    }
    if (ctx.state !== "running") return false;
    this.lastPlayedAt = nowMs;
    return this.triggerSynth(ctx, kind);
  }

  private triggerSynth(ctx: AudioContext, kind: MicroSoundKind): boolean {
    try {
      const t0 = ctx.currentTime;
      const master = ctx.createGain();
      master.gain.value = this.volume;
      master.connect(ctx.destination);

      if (kind === "pet") {
        this.synthTone(ctx, master, t0, 390, 440, 0.18, "sine", 0.55);
      } else if (kind === "poke") {
        this.synthTone(ctx, master, t0, 520, 680, 0.09, "triangle", 0.65);
      } else if (kind === "land") {
        this.synthTone(ctx, master, t0, 145, 78, 0.11, "sine", 0.7);
      } else if (kind === "sigh") {
        this.synthNoise(ctx, master, t0, 0.45, 650, 0.35);
      } else if (kind === "page_turn") {
        this.synthNoise(ctx, master, t0, 0.16, 2200, 0.25);
      }
      return true;
    } catch {
      return false;
    }
  }

  private synthTone(
    ctx: AudioContext,
    dest: AudioNode,
    t0: number,
    fStart: number,
    fEnd: number,
    dur: number,
    type: OscillatorType,
    peak: number,
  ): void {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(fStart, t0);
    osc.frequency.exponentialRampToValueAtTime(Math.max(40, fEnd), t0 + dur);
    gain.gain.setValueAtTime(0.0001, t0);
    gain.gain.linearRampToValueAtTime(peak, t0 + dur * 0.22);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    osc.connect(gain);
    gain.connect(dest);
    osc.start(t0);
    osc.stop(t0 + dur + 0.02);
  }

  private synthNoise(
    ctx: AudioContext,
    dest: AudioNode,
    t0: number,
    dur: number,
    centerHz: number,
    peak: number,
  ): void {
    const frames = Math.max(1, Math.floor(ctx.sampleRate * dur));
    const buf = ctx.createBuffer(1, frames, ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < frames; i += 1) data[i] = Math.random() * 2 - 1;
    const src = ctx.createBufferSource();
    src.buffer = buf;
    const filter = ctx.createBiquadFilter();
    filter.type = "bandpass";
    filter.frequency.setValueAtTime(centerHz, t0);
    filter.Q.setValueAtTime(1.4, t0);
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, t0);
    gain.gain.linearRampToValueAtTime(peak, t0 + dur * 0.25);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    src.connect(filter);
    filter.connect(gain);
    gain.connect(dest);
    src.start(t0);
    src.stop(t0 + dur + 0.02);
  }

  private ensureContext(): AudioContext | null {
    if (this.ctx) return this.ctx;
    if (typeof AudioContext === "undefined") return null;
    try {
      this.ctx = new AudioContext();
    } catch {
      this.ctx = null;
    }
    return this.ctx;
  }
}

export const microAudio = new MicroAudioPlayer();
