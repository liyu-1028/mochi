/**
 * VRM 渲染驱动（ADR-0011 D2/D3）：Three.js + @pixiv/three-vrm。
 *
 * 待机资产经 normalized 骨架重定向；换模型/调动作前仍需验证姿态和取景。
 */
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { VRMLoaderPlugin, VRMUtils, VRMHumanBoneName, type VRM } from "@pixiv/three-vrm";
import { isCuePose, type CharacterState, type CuePose, type Emotion } from "@mochi/protocol";
import { createUpperBody, type PostureAngles } from "./upperBody";
import { classifyTouch, type TouchZone } from "../reflexRules";
import { createVrmWorld, type VrmViewOptions } from "./world";
import { loadMotionTracks, type VrmTracks } from "./motionLoader";
import type { VrmMotionDef } from "./motions";
import { ProceduralLifeController } from "./proceduralLife";
import { SkeletonInertializer } from "./inertializer";
import {
  evaluateAnticipationEnvelope,
  planAnticipation,
  type AnticipationPlan,
} from "./anticipation";
import { CHAIN_TIER_CONFIGS, DelayedSecondOrderScalar } from "./followThrough";
import { PropAnchorManager, type PropId } from "./propAnchor";
import type { BreathingModulation } from "./breathing";
import type { KeyPoseDef } from "./poses/types";
import { ExpressionDriver } from "./expressionDriver";
import type { ExpressionCapability } from "./expressionProber";
import { VisualEmoteOverlay } from "./visualEmotes";
import type { EmotionSample } from "../../brain/emotionField";

/** 逻辑像素/米：布局倒置的桥（computeCharacterLayout 吃逻辑像素尺寸） */
export const PIXELS_PER_METER = 900;

/** crossfade 时长（ms）：L2 进出 stance */
const FADE_MS = 220;

/** 情绪 → VRM 标准 preset 映射（模型缺 preset 时自动跳过，fallback neutral 零表情） */
const EMOTION_PRESET: Record<Emotion, { preset: string; weight: number }> = {
  neutral: { preset: "", weight: 0 },
  happy: { preset: "happy", weight: 0.75 },
  sad: { preset: "sad", weight: 0.7 },
  confused: { preset: "", weight: 0 }, // VRM 无标准 confused；由姿态层表意（P1 细化）
  surprised: { preset: "surprised", weight: 0.8 },
  embarrassed: { preset: "", weight: 0 },
  angry: { preset: "angry", weight: 0.65 },
};

/** face 通道反射专用（非词表情绪） */
const FACE_REFLEX_PRESET: Record<string, { preset: string; weight: number }> = {
  worried: { preset: "sad", weight: 0.35 },
};

export type { PostureAngles } from "./upperBody";

export interface VrmDriver {
  readonly kind: "vrm";
  /** 状态基调（6 状态机 + 情绪 → L0/L3 参数） */
  applyState(state: CharacterState, emotion: Emotion | null): void;
  /** 播放 one-shot 动作（L2）：内部含资产加载，异步完成前保持当前姿态 */
  playAction(def: VrmMotionDef, tracks?: VrmTracks): void;
  playPose(pose: CuePose): boolean;
  /** face 通道覆写：情绪名或反射名；null = 回落状态基调 */
  setFaceOverride(face: string | null): void;
  setMouthOpen(open: number): void;
  setGaze(nx: number, ny: number): void;
  setPosture(partial: Partial<PostureAngles>): void;
  /** 命中分区（视口坐标 → Raycaster → Head/Body） */
  hitTestAt(clientX: number, clientY: number): TouchZone[];
  setFps(fps: number): void;
  setNaturalIdle(enabled: boolean): void;
  setDozing(dozing: boolean): void;
  /** 停止当前表演动作（idle_neutral 语义：crossfade 回 L0 基底） */
  stopAction(): void;
  /** 触发一次 springbone 复位（位移/seek 后，防姿态抽搐） */
  resetSprings(): void;
  /** Imported idle_neutral becomes the looping base; null restores static rest. */
  setIdleMotion(tracks: VrmTracks | null): void;
  /** S1：设置静态关键姿态目标（自动规划预备相位、惯性化平滑过渡与挂点道具）。 */
  setKeyPose(pose: KeyPoseDef | null, opts?: { anticipationScale?: number }): void;
  /** S1：手动挂载或卸载轻量 3D 骨骼挂点道具。 */
  setProp(prop: PropId | null): void;
  /** S1：推进挂点道具内部动画相位 [0, 1]（如翻页）。 */
  setPropAnimPhase(phase: number): void;
  /** S1：输入窗口拖拽速度/加速度矢量，驱动脊柱/重心弹簧滞后。 */
  setDragPhysics(vx: number, vy: number, ax: number, ay: number, active: boolean): void;
  /** S1：同步生理状态（精力/唤醒/认知负荷/说话），调制呼吸与眨眼节奏。 */
  setPhysiology(mod: BreathingModulation & { cognitiveLoad?: number }): void;
  /** S1：触发一次离散叹气（呼吸深呼气 + 塌肩）。 */
  triggerSigh(strength?: number): void;
  /** S1：动态调整相机底部扩展余量（米，窗沿坐姿/下蹲防裁切）。 */
  setBottomPaddingMeters(meters: number): void;
  /** S2：输入连续情绪场样本（激活 L1/L0 双轨表情驱动与视觉补偿；传 null 退回旧兼容情绪路径）。 */
  setEmotionSample(sample: EmotionSample | null, baselinePleasure?: number): void;
  /** S2：设置说话音高/重音增量 [0, 1]（音高峰值微幅加强眉毛表现）。 */
  setPitchAccent(accent: number): void;
  /** S2：开关脸颊 blush 与头顶轻量神态微符号补偿层。 */
  setVisualEmotesEnabled(enabled: boolean): void;
  /** S2：查询当前加载 VRM 模型的表情能力档位（L1-arkit / L1-vroid / L0-standard）。 */
  getExpressionCapability(): ExpressionCapability;
}

export interface VrmStage {
  driver: VrmDriver;
  /** 模型逻辑尺寸（米 × PIXELS_PER_METER），onModelReady 布局用 */
  modelWidth: number;
  modelHeight: number;
  setRunning(running: boolean): void;
  resetView(): void;
  dispose(): void;
}

/** 中间轨道 → 目标模型 clip：轨道重命名到 normalized 骨骼 + hips 等比缩放 */
export function tracksToClip(
  tracks: VrmTracks,
  vrm: VRM,
  name: string,
): THREE.AnimationClip | null {
  const humanoid = vrm.humanoid;
  const out: THREE.KeyframeTrack[] = [];
  for (const [bone, track] of tracks.rotation) {
    const node = humanoid.getNormalizedBoneNode(bone);
    if (!node) continue;
    out.push(
      new THREE.QuaternionKeyframeTrack(
        `${node.name}.quaternion`,
        track.times,
        track.values.slice(),
      ),
    );
  }
  if (tracks.hipsTranslation) {
    const hips = humanoid.getNormalizedBoneNode("hips");
    const restY = humanoid.normalizedRestPose.hips?.position?.[1] ?? 0.92;
    const firstY = tracks.hipsTranslation.values[1];
    if (hips && firstY) {
      const scale = restY / firstY;
      // x/z 水平位移保留（脚步走位），y 缩放到目标髋高
      const values = tracks.hipsTranslation.values.map((v, i) => v * (i % 3 === 1 ? scale : 1));
      out.push(
        new THREE.VectorKeyframeTrack(
          `${hips.name}.position`,
          tracks.hipsTranslation.times,
          values,
        ),
      );
    }
  }
  const em = vrm.expressionManager;
  if (em) {
    for (const [expressionName, track] of tracks.expressions) {
      const trackName = em.getExpressionTrackName(expressionName);
      if (trackName) {
        out.push(new THREE.NumberKeyframeTrack(trackName, track.times, track.values.slice()));
      }
    }
  }
  if (out.length === 0) return null;
  return new THREE.AnimationClip(name, tracks.duration, out);
}

/** Static relaxed rest pose; no animation asset, breathing or authored gesture is bundled. */
function makeRestClip(vrm: VRM): THREE.AnimationClip {
  const rotations: Partial<Record<VRMHumanBoneName, THREE.Euler>> = {};
  // A loose resting curl, increasing towards the little finger; never a fist.
  const curls = {
    Index: [0.16, 0.24, 0.12],
    Middle: [0.22, 0.3, 0.16],
    Ring: [0.28, 0.34, 0.18],
    Little: [0.34, 0.38, 0.2],
  } as const;
  const joints = ["Proximal", "Intermediate", "Distal"] as const;
  for (const side of ["left", "right"] as const) {
    const sign = side === "left" ? -1 : 1;
    rotations[`${side}UpperArm`] = new THREE.Euler(-0.03, 0, sign * 1.4);
    // Normalized arms extend along X: mirrored Y bends the elbows forward;
    // X would only twist the forearms. Keep the wrists nearly in line.
    rotations[`${side}LowerArm`] = new THREE.Euler(0, sign * 0.12, sign * 0.05);
    rotations[`${side}Hand`] = new THREE.Euler(0.05, 0, sign * 0.03);

    for (const finger of ["Index", "Middle", "Ring", "Little"] as const) {
      for (const [index, joint] of joints.entries()) {
        rotations[`${side}${finger}${joint}`] = new THREE.Euler(0, 0, sign * curls[finger][index]);
      }
    }
    rotations[`${side}ThumbMetacarpal`] = new THREE.Euler(0, -sign * 0.35, sign * 0.08);
    rotations[`${side}ThumbProximal`] = new THREE.Euler(0, 0, sign * 0.16);
    rotations[`${side}ThumbDistal`] = new THREE.Euler(0, 0, sign * 0.1);
  }

  const tracks: THREE.KeyframeTrack[] = [];
  for (const bone of Object.values(VRMHumanBoneName)) {
    const node = vrm.humanoid.getNormalizedBoneNode(bone);
    if (!node) continue;
    const q = node.quaternion.clone();
    const rotation = rotations[bone];
    if (rotation) q.setFromEuler(rotation);
    tracks.push(
      new THREE.QuaternionKeyframeTrack(
        `${node.name}.quaternion`,
        [0, 1],
        [...q.toArray(), ...q.toArray()],
      ),
    );
    if (bone === "hips") {
      tracks.push(
        new THREE.VectorKeyframeTrack(
          `${node.name}.position`,
          [0, 1],
          [...node.position.toArray(), ...node.position.toArray()],
        ),
      );
    }
  }
  return new THREE.AnimationClip("mochi-static-rest", 1, tracks);
}

export async function loadVrmStage(
  host: HTMLElement,
  url: string,
  options: VrmViewOptions & { onFrame?: (canvas: HTMLCanvasElement) => void } = {},
): Promise<VrmStage> {
  const world = createVrmWorld(host, options);
  const loader = new GLTFLoader();
  loader.register((parser) => new VRMLoaderPlugin(parser));
  const gltf = await loader.loadAsync(url).catch((error: unknown) => {
    world.dispose();
    throw error;
  });
  const vrm = gltf.userData.vrm as VRM | undefined;
  if (!vrm) {
    world.dispose();
    throw new Error("资源不是可识别的 VRM 模型");
  }

  VRMUtils.removeUnnecessaryVertices(vrm.scene);
  VRMUtils.rotateVRM0(vrm);
  vrm.scene.traverse((object) => {
    object.frustumCulled = false;
  });

  const mixer = new THREE.AnimationMixer(vrm.scene);
  const upperBody = createUpperBody(vrm.humanoid);
  const retiring = new Map<THREE.AnimationAction, number>();
  const restClip = makeRestClip(vrm);
  let stanceClip = restClip;
  let stanceAction = mixer.clipAction(stanceClip);
  stanceAction.setLoop(THREE.LoopRepeat, Infinity).play();
  // 测量实际站姿，不能使用未推进 mixer 的 T-pose 或蒙皮旧包围盒。
  mixer.update(0);
  vrm.update(0);

  // 校准落地：脚底贴 y=0（世界原点在脚底，布局/命中计算据此）
  vrm.scene.updateMatrixWorld(true);
  const groundBounds = new THREE.Box3().setFromObject(vrm.scene, true);
  const size = groundBounds.getSize(new THREE.Vector3());
  vrm.scene.position.y -= groundBounds.min.y;
  vrm.scene.updateMatrixWorld(true);
  groundBounds.translate(new THREE.Vector3(0, -groundBounds.min.y, 0));
  world.frame(groundBounds);

  world.scene.add(vrm.scene);

  // ------------------------------------------------------------------
  // 驱动状态
  // ------------------------------------------------------------------
  let emotionBase: Emotion | null = null;
  let faceOverride: string | null = null;
  let mouthOpen = 0;
  const life = new ProceduralLifeController();
  const inertializer = new SkeletonInertializer(vrm.humanoid);
  const props = new PropAnchorManager(vrm, world.scene);
  const expressionDriver = new ExpressionDriver(vrm);
  const visualEmotes = new VisualEmoteOverlay(vrm, world.scene);
  const dragTiltSpring = new DelayedSecondOrderScalar(CHAIN_TIER_CONFIGS.torso, 0);
  const dragPitchSpring = new DelayedSecondOrderScalar(CHAIN_TIER_CONFIGS.torso, 0);
  let activeEmotionSample: EmotionSample | null = null;
  let activeBaselinePleasure = 0.5;
  let pitchAccent = 0;
  const hipsNode = vrm.humanoid.getNormalizedBoneNode("hips");
  const restHipsPos = hipsNode ? hipsNode.position.clone() : new THREE.Vector3();
  const restHipsHeight =
    vrm.humanoid.normalizedRestPose.hips?.position?.[1] ??
    (restHipsPos.y > 0.2 ? restHipsPos.y : 0.908);
  const deg2rad = Math.PI / 180;
  const poseEuler = new THREE.Euler(0, 0, 0, "XYZ");

  let activeKeyPose: KeyPoseDef | null = null;
  let activeAnticipation: { plan: AnticipationPlan; elapsed: number } | null = null;
  let dragTargetTiltZ = 0;
  let dragTargetPitchX = 0;
  let naturalIdle = options.view !== "preview";
  let dozing = false;
  let drowsiness = 0;
  let currentState: CharacterState = "idle";
  let performing: { action: THREE.AnimationAction; def: VrmMotionDef } | null = null;
  let posture: PostureAngles = { bodyZ: 0, headZ: 0, bodyY: 0, headY: 0 };
  let running = true;
  let fpsCap = 60;
  let disposed = false;
  let actionRequest = 0;

  const applyKeyPoseFrame = (delta: number) => {
    if (!activeKeyPose) return;
    let antiWeight = 0;
    let antiPlan: AnticipationPlan | null = null;
    if (activeAnticipation) {
      activeAnticipation.elapsed += delta;
      if (activeAnticipation.elapsed >= activeAnticipation.plan.durationSec) {
        activeAnticipation = null;
        inertializer.triggerTransition();
      } else {
        antiPlan = activeAnticipation.plan;
        antiWeight = evaluateAnticipationEnvelope(
          activeAnticipation.elapsed,
          activeAnticipation.plan.durationSec,
        );
      }
    }

    for (const bone of Object.values(VRMHumanBoneName)) {
      const node = vrm.humanoid.getNormalizedBoneNode(bone);
      if (!node) continue;
      const targetDeg = activeKeyPose.bones[bone];
      let rx = targetDeg ? targetDeg[0] : 0;
      let ry = targetDeg ? targetDeg[1] : 0;
      let rz = targetDeg ? targetDeg[2] : 0;
      if (antiPlan && bone === "spine") {
        // 预备相位：相对起点反向微蓄力，尚未进入主目标姿态
        rx = antiPlan.spinePreDeltaDeg[0] * antiWeight;
        ry = antiPlan.spinePreDeltaDeg[1] * antiWeight;
        rz = antiPlan.spinePreDeltaDeg[2] * antiWeight;
      }
      if (targetDeg || (antiPlan && bone === "spine")) {
        node.quaternion.setFromEuler(
          poseEuler.set(rx * deg2rad, ry * deg2rad, rz * deg2rad, "XYZ"),
        );
      }
    }
    if (hipsNode) {
      const off = activeKeyPose.hipsOffset;
      const ox = antiPlan ? antiPlan.hipsPreDelta[0] * antiWeight : off[0];
      const oy = antiPlan ? antiPlan.hipsPreDelta[1] * antiWeight : off[1];
      const oz = antiPlan ? antiPlan.hipsPreDelta[2] * antiWeight : off[2];
      hipsNode.position.set(
        restHipsPos.x + ox * restHipsHeight,
        restHipsPos.y + oy * restHipsHeight,
        restHipsPos.z + oz * restHipsHeight,
      );
    }
  };

  const gazeTarget = new THREE.Object3D();
  const gazeBase = new THREE.Vector3(0, 1.3, 3);
  gazeTarget.position.copy(gazeBase);
  if (vrm.lookAt) vrm.lookAt.target = gazeTarget;
  world.scene.add(gazeTarget);

  const em = vrm.expressionManager ?? null;
  const weights = new Map<string, number>();
  const applyEmotionWeight = (delta: number) => {
    if (!em) return;
    const source = faceOverride ?? emotionBase;
    const motionExpression = faceOverride === null ? performing?.def.expression : null;
    const mapping = motionExpression
      ? { preset: motionExpression.preset, weight: motionExpression.intensity }
      : source
        ? (EMOTION_PRESET[source as Emotion] ?? FACE_REFLEX_PRESET[source])
        : null;
    if (mapping?.preset && !weights.has(mapping.preset)) weights.set(mapping.preset, 0);
    for (const [preset, previous] of weights) {
      const target = mapping?.preset === preset ? mapping.weight : 0;
      const weight = THREE.MathUtils.lerp(previous, target, Math.min(1, delta / 0.1));
      if (Math.abs(target - weight) < 0.001) {
        if (!target) weights.delete(preset);
        else weights.set(preset, target);
        em.setValue(preset, target);
      } else {
        weights.set(preset, weight);
        em.setValue(preset, weight);
      }
    }
  };

  const stopPerformance = (cancelPending = true) => {
    if (cancelPending) actionRequest += 1;
    if (!performing) return;
    performing.action.fadeOut(FADE_MS / 1000);
    retiring.set(performing.action, mixer.time + FADE_MS / 1000);
    performing = null;
    if (stanceAction) {
      stanceAction.enabled = true;
      stanceAction.fadeIn(FADE_MS / 1000).play();
    }
  };

  const startAction = (def: VrmMotionDef, clip: THREE.AnimationClip) => {
    upperBody.play(null);
    stopPerformance();
    // 补齐没有 authored 轨道的基底骨骼，再整体交叉淡化；否则 stance 与表演
    // 同时满权重会把旋转平均，或者关掉 stance 后未动的手臂突然回到 T-pose。
    const animated = new Set(clip.tracks.map((track) => track.name));
    for (const track of stanceClip?.tracks ?? []) {
      if (!animated.has(track.name)) clip.tracks.push(track.clone());
    }
    const action = mixer.clipAction(clip);
    action.reset();
    action.setLoop(
      def.kind === "loop" ? THREE.LoopRepeat : THREE.LoopOnce,
      def.kind === "loop" ? Infinity : 1,
    );
    action.clampWhenFinished = true;
    stanceAction?.fadeOut(FADE_MS / 1000);
    action.fadeIn(FADE_MS / 1000).play();
    performing = { action, def };
  };
  mixer.addEventListener("finished", ({ action }) => {
    if (performing?.action === action) stopPerformance(false);
  });

  // ------------------------------------------------------------------
  // 帧循环
  // ------------------------------------------------------------------
  let lastTime = performance.now();
  let accumulator = 0;
  let sinceRenderMs = 0;
  const raycaster = new THREE.Raycaster();
  const ndc = new THREE.Vector2();
  const headBone = vrm.humanoid.getNormalizedBoneNode("head");
  const localHit = new THREE.Vector3();
  let gazeX = 0;
  let gazeY = 0;

  world.renderer.setAnimationLoop((now: number) => {
    const deltaMs = Math.min(Math.max(now - lastTime, 0), 100);
    lastTime = now;
    if (!running || document.hidden) return;
    accumulator += deltaMs;
    sinceRenderMs += deltaMs;
    const budget = 1000 / fpsCap;
    if (accumulator + 0.5 < budget) return;
    accumulator = accumulator >= 2 * budget ? 0 : Math.max(0, accumulator - budget);
    const delta = sinceRenderMs / 1000;
    sinceRenderMs = 0;

    upperBody.restore();
    mixer.update(delta);
    for (const [action, end] of retiring) {
      if (mixer.time < end) continue;
      action.stop();
      mixer.uncacheAction(action.getClip());
      retiring.delete(action);
    }
    if (activeKeyPose && !performing) {
      applyKeyPoseFrame(delta);
    }
    const idle = currentState === "idle" && !performing;
    life.step(delta, naturalIdle, !idle ? 0 : stanceClip === restClip ? 1 : 0.25);
    const sleepy = idle && dozing;
    drowsiness = THREE.MathUtils.damp(drowsiness, sleepy ? 1 : 0, sleepy ? 3 : 14, delta);
    if (!sleepy && drowsiness < 0.001) drowsiness = 0;
    const follow =
      !performing && !sleepy && (currentState === "idle" || currentState === "talking");
    const dragTiltZ = dragTiltSpring.step(dragTargetTiltZ, delta);
    const dragPitchX = dragPitchSpring.step(dragTargetPitchX, delta);
    upperBody.apply(delta, life, posture, gazeX, gazeY, follow, dragTiltZ, dragPitchX);
    if (activeKeyPose || inertializer.isActive()) {
      inertializer.apply(delta);
    }
    gazeTarget.position.copy(gazeBase);
    gazeTarget.position.x += life.gazeX;
    gazeTarget.position.y += life.gazeY;
    const effectiveMouth = Math.min(1, Math.max(0, Math.max(mouthOpen, life.yawnOpen)));
    let blushVal = 0;
    let symbolVal: "none" | "zzz" | "question" | "exclaim" | "anger" | "sweat" = "none";
    if (activeEmotionSample) {
      const exprOut = expressionDriver.step(delta, {
        weights: activeEmotionSample.prototypeWeights,
        mouthOpen: effectiveMouth,
        pitchAccent,
        baselinePleasure: activeBaselinePleasure,
      });
      blushVal = exprOut.blush;
      symbolVal = exprOut.symbol;
    } else if (em) {
      applyEmotionWeight(delta);
    }
    if (em) {
      const suppressBlink = activeEmotionSample
        ? (activeEmotionSample.prototypeWeights.joy ?? 0) +
            (activeEmotionSample.prototypeWeights.affectionate ?? 0) >
          0.35
        : (weights.get("happy") ?? 0) > 0.1;
      const blink = suppressBlink ? 0 : life.blink;
      em.setValue("blink", currentState === "sleeping" ? 1 : Math.max(blink, drowsiness));
      em.setValue("aa", effectiveMouth);
    }

    vrm.update(delta);
    props.step(delta);
    visualEmotes.step(delta, blushVal, symbolVal);
    world.updateView();
    world.renderer.render(world.scene, world.camera);
    if (import.meta.env.DEV) options.onFrame?.(world.renderer.domElement);
  });

  const driver: VrmDriver = {
    kind: "vrm",

    applyState(state, emotion) {
      emotionBase = emotion;
      currentState = state;
      if (state !== "idle" && state !== "talking") upperBody.play(null);
      if (state !== "idle") stopPerformance();
    },

    playPose(pose) {
      if (disposed || !isCuePose(pose) || currentState === "sleeping" || currentState === "error")
        return false;
      stopPerformance();
      upperBody.play(pose);
      return true;
    },

    playAction(def, tracks) {
      const request = ++actionRequest;
      const run = (clip: THREE.AnimationClip | null) => {
        if (!clip || disposed || request !== actionRequest) return;
        startAction(def, clip);
      };
      if (tracks) {
        run(tracksToClip(tracks, vrm, `mochi-${def.id}`));
        return;
      }
      if (!def.assetUrl) return;
      // Imported VRMA assets are the only source of performed motion.
      void loadMotionTracks(def.assetUrl)
        .then((loaded) => {
          run(tracksToClip(loaded, vrm, `mochi-${def.id}`));
        })
        .catch((error: unknown) => {
          if (!disposed) console.warn(`[mochi] 动作 ${def.id} 加载失败：`, error);
        });
    },

    setFaceOverride(face) {
      faceOverride = face;
    },

    setMouthOpen(open) {
      mouthOpen = open;
    },

    setGaze(nx, ny) {
      const shiftDeg = Math.hypot(nx - gazeX, ny - gazeY) * 38;
      gazeX = nx;
      gazeY = ny;
      if (shiftDeg > 15) life.onGazeShift(shiftDeg);
      // 归一化 [-1,1] → 头前 2m 平面目标；y 以头部基准高度为中心
      gazeBase.set(nx * 2.2, 1.25 + ny * 1.4, 2.5);
    },

    setPosture(partial) {
      posture = { ...posture, ...partial };
    },

    hitTestAt(clientX, clientY) {
      const canvas = world.renderer.domElement;
      const rect = canvas.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) return [];
      ndc.set(
        ((clientX - rect.left) / rect.width) * 2 - 1,
        -((clientY - rect.top) / rect.height) * 2 + 1,
      );
      raycaster.setFromCamera(ndc, world.camera);
      const hits = raycaster.intersectObject(vrm.scene, true);
      const hit = hits.find((h) => h.object instanceof THREE.Mesh);
      if (!hit) return [];
      if (!headBone || size.y <= 0) return ["Body"];
      headBone.worldToLocal(localHit.copy(hit.point)).divideScalar(size.y);
      return [classifyTouch(localHit.x, localHit.y)];
    },

    setFps(fps) {
      fpsCap = fps;
      // 省电/低帧档自动关闭高频微动与慢漂移（设计 §10 降级矩阵）
      life.setMicroMotionEnabled(fps > 20);
    },

    setNaturalIdle(enabled) {
      naturalIdle = enabled;
      if (!enabled) inertializer.reset();
    },

    setDozing(next) {
      dozing = next;
    },

    stopAction() {
      upperBody.play(null);
      stopPerformance();
    },

    setIdleMotion(tracks) {
      upperBody.restore();
      stopPerformance();
      const nextClip = tracks ? (tracksToClip(tracks, vrm, "imported-idle") ?? restClip) : restClip;
      if (nextClip === stanceClip) return;
      const previous = stanceAction;
      stanceClip = nextClip;
      const animated = new Set(stanceClip.tracks.map((track) => track.name));
      for (const track of restClip.tracks) {
        if (!animated.has(track.name)) stanceClip.tracks.push(track.clone());
      }
      stanceAction = mixer.clipAction(stanceClip);
      retiring.delete(stanceAction);
      stanceAction.reset().setLoop(THREE.LoopRepeat, Infinity).play();
      previous.crossFadeTo(stanceAction, 0.35, false);
      retiring.set(previous, mixer.time + 0.35);
    },

    resetSprings() {
      vrm.springBoneManager?.reset();
    },

    setKeyPose(next, opts) {
      if (activeKeyPose?.id === next?.id) return;
      const fromHips = activeKeyPose?.hipsOffset ?? ([0, 0, 0] as const);
      const fromSpine = activeKeyPose?.bones.spine ?? ([0, 0, 0] as const);
      const toHips = next?.hipsOffset ?? ([0, 0, 0] as const);
      const toSpine = next?.bones.spine ?? ([0, 0, 0] as const);

      const plan = planAnticipation({
        fromHipsOffset: fromHips,
        toHipsOffset: toHips,
        fromSpineDeg: fromSpine,
        toSpineDeg: toSpine,
        anticipationScale: opts?.anticipationScale,
      });
      activeKeyPose = next;
      if (plan.active && next) {
        activeAnticipation = { plan, elapsed: 0 };
        life.triggerInhaleBoost(plan.inhaleBoost);
      } else {
        activeAnticipation = null;
      }
      inertializer.triggerTransition();
      if (next?.prop === "book" || next?.prop === "origami") {
        props.setProp(next.prop);
      } else if (!next) {
        props.setProp(null);
      }
    },

    setProp(prop) {
      props.setProp(prop);
    },

    setPropAnimPhase(phase) {
      props.setAnimPhase(phase);
    },

    setDragPhysics(vx, vy, ax, ay, active) {
      if (!active) {
        dragTargetTiltZ = 0;
        dragTargetPitchX = 0;
        return;
      }
      // 窗口向右加速拖曳时，下半身滞后、上身向左微倾（受限在 ±0.22 rad 内）
      dragTargetTiltZ = THREE.MathUtils.clamp(-vx * 0.00018 - ax * 0.000015, -0.22, 0.22);
      dragTargetPitchX = THREE.MathUtils.clamp(vy * 0.00014 + ay * 0.000012, -0.18, 0.18);
    },

    setPhysiology(mod) {
      life.setPhysiology(mod);
    },

    triggerSigh(strength) {
      life.triggerSigh(strength);
    },

    setBottomPaddingMeters(meters) {
      world.setBottomPaddingMeters(meters);
    },

    setEmotionSample(sample, baselinePleasure) {
      if (!sample && activeEmotionSample) expressionDriver.clear();
      activeEmotionSample = sample;
      if (baselinePleasure != null) activeBaselinePleasure = baselinePleasure;
    },

    setPitchAccent(accent) {
      pitchAccent = THREE.MathUtils.clamp(accent, 0, 1);
    },

    setVisualEmotesEnabled(enabled) {
      visualEmotes.setEnabled(enabled);
    },

    getExpressionCapability() {
      return expressionDriver.capability;
    },
  };

  console.info(
    `[mochi] vrm-stage size=${size.x.toFixed(2)}x${size.y.toFixed(2)}m expressions=${em?.expressions.length ?? 0}`,
  );

  return {
    driver,
    modelWidth: Math.round(size.x * PIXELS_PER_METER),
    modelHeight: Math.round(size.y * PIXELS_PER_METER),
    setRunning(next: boolean) {
      running = next;
    },
    resetView: world.resetView,
    dispose() {
      if (disposed) return;
      disposed = true;
      actionRequest += 1;
      running = false;
      world.renderer.setAnimationLoop(null);
      props.dispose();
      visualEmotes.dispose();
      mixer.stopAllAction();
      mixer.uncacheRoot(vrm.scene);
      VRMUtils.deepDispose(vrm.scene);
      world.dispose();
    },
  };
}
