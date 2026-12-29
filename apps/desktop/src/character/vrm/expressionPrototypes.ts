/**
 * expressionPrototypes —— 15 种情绪原型库（S2-2，设计 §4.7）。
 *
 * 每个原型定义：
 * - PAD 坐标锚点（供情绪场按距离做非线性高斯核混合）；
 * - L1 分区目标（眉 / 眼 / 口各自独立语义键与权重）；
 * - L0 标准 VRM preset 回落表与姿态微倾补偿；
 * - 起落时间常数（ms）与眼/口先后延迟（ms，正值表示眼先于口，负值表示口先于眼）；
 * - 视觉补偿（脸颊 blush 强度与可选克制微符号）。
 */

export type EmotionPrototype =
  | "joy"
  | "content"
  | "excited"
  | "angry"
  | "annoyed"
  | "sad"
  | "tired"
  | "surprised"
  | "afraid"
  | "disgusted"
  | "shy"
  | "curious"
  | "focused"
  | "bored"
  | "affectionate";

export const EMOTION_PROTOTYPES: readonly EmotionPrototype[] = [
  "joy",
  "content",
  "excited",
  "angry",
  "annoyed",
  "sad",
  "tired",
  "surprised",
  "afraid",
  "disgusted",
  "shy",
  "curious",
  "focused",
  "bored",
  "affectionate",
];

export type BrowChannel = "joy" | "fun" | "angry" | "sorrow" | "surprised";
export type EyeChannel = "joy" | "fun" | "angry" | "sorrow" | "surprised" | "close" | "spread";
export type MouthChannel =
  "joy" | "fun" | "angry" | "sorrow" | "surprised" | "up" | "down" | "small" | "close";

export type VisualEmoteSymbol = "none" | "zzz" | "question" | "exclaim" | "anger" | "sweat";

export interface PrototypeSpec {
  id: EmotionPrototype;
  /** PAD 空间锚点 [-1, 1] */
  pad: readonly [number, number, number];
  /** L1 分区通道权重（0..1） */
  brow: Partial<Record<BrowChannel, number>>;
  eye: Partial<Record<EyeChannel, number>>;
  mouth: Partial<Record<MouthChannel, number>>;
  /** L0 标准 VRM expressionManager 回落映射 */
  l0Presets: Partial<Record<"happy" | "angry" | "sad" | "relaxed" | "surprised", number>>;
  /** 表情起势时间常数（ms） */
  onsetMs: number;
  /** 表情回落时间常数（ms） */
  decayMs: number;
  /** 眼相对口的先导延迟（ms）：正值=眼先于口（正性情绪 40–80ms），负值=口先于眼（悲伤） */
  eyeLeadMs: number;
  /** 脸颊 blush 视觉补偿强度（0..1） */
  blush: number;
  /** 可选轻量神态微符号 */
  symbol: VisualEmoteSymbol;
  /** L0 降级或情绪增强时的头部微倾补偿（度）[pitch, roll] */
  postureHintDeg: readonly [number, number];
  /** 中文状态词（供状态面板与具身快照使用） */
  moodWord: string;
}

export const PROTOTYPE_LIBRARY: Record<EmotionPrototype, PrototypeSpec> = {
  joy: {
    id: "joy",
    pad: [0.75, 0.35, 0.25],
    brow: { joy: 0.7 },
    eye: { joy: 0.8 },
    mouth: { joy: 0.75, up: 0.3 },
    l0Presets: { happy: 0.78 },
    onsetMs: 220,
    decayMs: 420,
    eyeLeadMs: 60,
    blush: 0.2,
    symbol: "none",
    postureHintDeg: [-2, 3],
    moodWord: "开心",
  },
  content: {
    id: "content",
    pad: [0.45, -0.25, 0.15],
    brow: { fun: 0.35 },
    eye: { fun: 0.45 },
    mouth: { up: 0.45 },
    l0Presets: { relaxed: 0.65, happy: 0.2 },
    onsetMs: 320,
    decayMs: 650,
    eyeLeadMs: 55,
    blush: 0.1,
    symbol: "none",
    postureHintDeg: [0, 2],
    moodWord: "惬意",
  },
  excited: {
    id: "excited",
    pad: [0.85, 0.85, 0.45],
    brow: { joy: 0.85, surprised: 0.25 },
    eye: { fun: 0.7, spread: 0.35 },
    mouth: { joy: 0.9, fun: 0.35 },
    l0Presets: { happy: 0.9, surprised: 0.25 },
    onsetMs: 140,
    decayMs: 360,
    eyeLeadMs: 50,
    blush: 0.3,
    symbol: "exclaim",
    postureHintDeg: [-4, 0],
    moodWord: "兴奋",
  },
  angry: {
    id: "angry",
    pad: [-0.75, 0.75, 0.65],
    brow: { angry: 0.9 },
    eye: { angry: 0.8 },
    mouth: { angry: 0.75 },
    l0Presets: { angry: 0.82 },
    onsetMs: 180,
    decayMs: 520,
    eyeLeadMs: 40,
    blush: 0.15,
    symbol: "anger",
    postureHintDeg: [4, 0],
    moodWord: "生气",
  },
  annoyed: {
    id: "annoyed",
    pad: [-0.45, 0.3, 0.25],
    brow: { angry: 0.55 },
    eye: { angry: 0.4 },
    mouth: { down: 0.5, small: 0.25 },
    l0Presets: { angry: 0.45 },
    onsetMs: 220,
    decayMs: 600,
    eyeLeadMs: 30,
    blush: 0,
    symbol: "anger",
    postureHintDeg: [3, -4],
    moodWord: "有点烦",
  },
  sad: {
    id: "sad",
    pad: [-0.75, -0.45, -0.6],
    brow: { sorrow: 0.85 },
    eye: { sorrow: 0.75 },
    mouth: { sorrow: 0.7, down: 0.3 },
    l0Presets: { sad: 0.78 },
    onsetMs: 520,
    decayMs: 950,
    eyeLeadMs: -50, // 悲伤时口角可先微落
    blush: 0,
    symbol: "none",
    postureHintDeg: [8, -3],
    moodWord: "低落",
  },
  tired: {
    id: "tired",
    pad: [-0.2, -0.85, -0.45],
    brow: { sorrow: 0.3 },
    eye: { close: 0.55 },
    mouth: { close: 0.4, small: 0.2 },
    l0Presets: { relaxed: 0.45, sad: 0.2 },
    onsetMs: 600,
    decayMs: 900,
    eyeLeadMs: 60,
    blush: 0,
    symbol: "zzz",
    postureHintDeg: [10, 4],
    moodWord: "犯困",
  },
  surprised: {
    id: "surprised",
    pad: [0.1, 0.9, -0.25],
    brow: { surprised: 0.9 },
    eye: { surprised: 0.85, spread: 0.5 },
    mouth: { surprised: 0.75 },
    l0Presets: { surprised: 0.85 },
    onsetMs: 95, // 80–120 ms 规格
    decayMs: 320,
    eyeLeadMs: 45,
    blush: 0,
    symbol: "exclaim",
    postureHintDeg: [-5, 0],
    moodWord: "惊讶",
  },
  afraid: {
    id: "afraid",
    pad: [-0.7, 0.8, -0.85],
    brow: { sorrow: 0.6, surprised: 0.55 },
    eye: { surprised: 0.75, spread: 0.4 },
    mouth: { sorrow: 0.5, small: 0.45 },
    l0Presets: { surprised: 0.5, sad: 0.45 },
    onsetMs: 100,
    decayMs: 460,
    eyeLeadMs: 40,
    blush: 0,
    symbol: "sweat",
    postureHintDeg: [-3, -5],
    moodWord: "害怕",
  },
  disgusted: {
    id: "disgusted",
    pad: [-0.65, 0.2, 0.15],
    brow: { angry: 0.55, sorrow: 0.25 },
    eye: { angry: 0.45, close: 0.2 },
    mouth: { down: 0.65, small: 0.35 },
    l0Presets: { angry: 0.4, sad: 0.25 },
    onsetMs: 240,
    decayMs: 520,
    eyeLeadMs: 35,
    blush: 0,
    symbol: "sweat",
    postureHintDeg: [-2, -6],
    moodWord: "嫌弃",
  },
  shy: {
    id: "shy",
    pad: [0.35, 0.45, -0.65],
    brow: { sorrow: 0.35, joy: 0.25 },
    eye: { fun: 0.5, close: 0.15 },
    mouth: { small: 0.45, up: 0.25 },
    l0Presets: { relaxed: 0.45, happy: 0.3 },
    onsetMs: 220,
    decayMs: 780,
    eyeLeadMs: 65,
    blush: 0.85,
    symbol: "sweat",
    postureHintDeg: [7, 6],
    moodWord: "害羞",
  },
  curious: {
    id: "curious",
    pad: [0.3, 0.45, 0.1],
    brow: { surprised: 0.45, fun: 0.2 },
    eye: { spread: 0.35, fun: 0.2 },
    mouth: { small: 0.3, up: 0.15 },
    l0Presets: { surprised: 0.35, happy: 0.2 },
    onsetMs: 180,
    decayMs: 420,
    eyeLeadMs: 60,
    blush: 0,
    symbol: "question",
    postureHintDeg: [-2, -10],
    moodWord: "好奇",
  },
  focused: {
    id: "focused",
    pad: [0.1, 0.15, 0.4],
    brow: { angry: 0.22 },
    eye: { angry: 0.15 },
    mouth: { close: 0.55 },
    l0Presets: { relaxed: 0.2 },
    onsetMs: 340,
    decayMs: 520,
    eyeLeadMs: 40,
    blush: 0,
    symbol: "none",
    postureHintDeg: [5, 0],
    moodWord: "专注",
  },
  bored: {
    id: "bored",
    pad: [-0.25, -0.55, -0.15],
    brow: { sorrow: 0.2 },
    eye: { close: 0.3 },
    mouth: { down: 0.3, small: 0.25 },
    l0Presets: { relaxed: 0.35, sad: 0.15 },
    onsetMs: 500,
    decayMs: 800,
    eyeLeadMs: 40,
    blush: 0,
    symbol: "none",
    postureHintDeg: [4, -5],
    moodWord: "无聊",
  },
  affectionate: {
    id: "affectionate",
    pad: [0.8, 0.1, 0.05],
    brow: { joy: 0.55, fun: 0.3 },
    eye: { joy: 0.75 },
    mouth: { up: 0.6, joy: 0.35 },
    l0Presets: { happy: 0.65, relaxed: 0.35 },
    onsetMs: 260,
    decayMs: 700,
    eyeLeadMs: 70,
    blush: 0.6,
    symbol: "none",
    postureHintDeg: [3, 8],
    moodWord: "亲昵",
  },
};
