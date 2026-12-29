/**
 * expressionProber —— VRM 模型面部表情能力自动探测（S2-1，设计 §4.7）。
 *
 * 在模型加载时扫描全部网格 morphTargetDictionary 与 expressionManager，自动定级：
 * - `L1-arkit`：具备 ARKit 52 分区/左右 morph targets；
 * - `L1-vroid`：具备 VRoid `Fcl_BRW_*` / `Fcl_EYE_*` / `Fcl_MTH_*` 分区 morph targets（默认 model.vrm）；
 * - `L0-standard`：仅暴露 VRM 标准 `expressionManager` 预设，自动走降级驱动。
 */
import * as THREE from "three";
import type { VRM } from "@pixiv/three-vrm";
import type { BrowChannel, EyeChannel, MouthChannel } from "./expressionPrototypes";

export type ExpressionTier = "L1-arkit" | "L1-vroid" | "L0-standard";

export interface MorphBinding {
  mesh: THREE.Mesh;
  index: number;
}

export interface ExpressionCapability {
  tier: ExpressionTier;
  asymmetrySupported: boolean;
  hasCheekMorph: boolean;
  brow: Partial<Record<BrowChannel, MorphBinding[]>>;
  eye: Partial<Record<EyeChannel, MorphBinding[]>>;
  /** 左右分离眼部通道（VRoid Fcl_EYE_Joy_L/R 或 ARKit 左右眼，用于 ±5–10% 微不对称） */
  eyeLeft: Partial<Record<"joy" | "close", MorphBinding[]>>;
  eyeRight: Partial<Record<"joy" | "close", MorphBinding[]>>;
  mouth: Partial<Record<MouthChannel, MorphBinding[]>>;
  availablePresets: Set<string>;
}

const VROID_BROW_MAP: Record<BrowChannel, string[]> = {
  joy: ["Fcl_BRW_Joy"],
  fun: ["Fcl_BRW_Fun"],
  angry: ["Fcl_BRW_Angry"],
  sorrow: ["Fcl_BRW_Sorrow"],
  surprised: ["Fcl_BRW_Surprised"],
};

const VROID_EYE_MAP: Record<EyeChannel, string[]> = {
  joy: ["Fcl_EYE_Joy"],
  fun: ["Fcl_EYE_Fun"],
  angry: ["Fcl_EYE_Angry"],
  sorrow: ["Fcl_EYE_Sorrow"],
  surprised: ["Fcl_EYE_Surprised"],
  close: ["Fcl_EYE_Close"],
  spread: ["Fcl_EYE_Spread"],
};

const VROID_MOUTH_MAP: Record<MouthChannel, string[]> = {
  joy: ["Fcl_MTH_Joy"],
  fun: ["Fcl_MTH_Fun"],
  angry: ["Fcl_MTH_Angry"],
  sorrow: ["Fcl_MTH_Sorrow"],
  surprised: ["Fcl_MTH_Surprised"],
  up: ["Fcl_MTH_Up"],
  down: ["Fcl_MTH_Down"],
  small: ["Fcl_MTH_Small"],
  close: ["Fcl_MTH_Close"],
};

const ARKIT_BROW_MAP: Record<BrowChannel, string[]> = {
  joy: ["browOuterUpLeft", "browOuterUpRight"],
  fun: ["browInnerUp"],
  angry: ["browDownLeft", "browDownRight"],
  sorrow: ["browInnerUp"],
  surprised: ["browInnerUp", "browOuterUpLeft", "browOuterUpRight"],
};

const ARKIT_EYE_MAP: Record<EyeChannel, string[]> = {
  joy: ["eyeSquintLeft", "eyeSquintRight"],
  fun: ["eyeSquintLeft", "eyeSquintRight"],
  angry: ["eyeSquintLeft", "eyeSquintRight"],
  sorrow: ["eyeBlinkLeft", "eyeBlinkRight"],
  surprised: ["eyeWideLeft", "eyeWideRight"],
  close: ["eyeBlinkLeft", "eyeBlinkRight"],
  spread: ["eyeWideLeft", "eyeWideRight"],
};

const ARKIT_MOUTH_MAP: Record<MouthChannel, string[]> = {
  joy: ["mouthSmileLeft", "mouthSmileRight"],
  fun: ["mouthSmileLeft", "mouthSmileRight"],
  angry: ["mouthFrownLeft", "mouthFrownRight"],
  sorrow: ["mouthFrownLeft", "mouthFrownRight"],
  surprised: ["jawOpen"],
  up: ["mouthSmileLeft", "mouthSmileRight"],
  down: ["mouthFrownLeft", "mouthFrownRight"],
  small: ["mouthPucker"],
  close: ["mouthClose"],
};

function collectBindings(meshes: THREE.Mesh[], suffixes: readonly string[]): MorphBinding[] {
  const found: MorphBinding[] = [];
  for (const mesh of meshes) {
    const dict = mesh.morphTargetDictionary;
    if (!dict || !mesh.morphTargetInfluences) continue;
    for (const [key, idx] of Object.entries(dict)) {
      const matched = suffixes.some(
        (s) => key === s || key.endsWith(`.${s}`) || key.toLowerCase() === s.toLowerCase(),
      );
      if (matched) found.push({ mesh, index: idx });
    }
  }
  return found;
}

export function probeExpressionCapability(vrm: VRM): ExpressionCapability {
  const meshes: THREE.Mesh[] = [];
  const allNames = new Set<string>();
  vrm.scene.traverse((obj) => {
    if (obj instanceof THREE.Mesh && obj.morphTargetDictionary && obj.morphTargetInfluences) {
      meshes.push(obj);
      for (const key of Object.keys(obj.morphTargetDictionary)) allNames.add(key);
    }
  });

  const availablePresets = new Set<string>();
  for (const expr of vrm.expressionManager?.expressions ?? []) {
    availablePresets.add(expr.expressionName);
  }

  const hasName = (needle: string) => {
    for (const name of allNames) {
      if (
        name === needle ||
        name.endsWith(`.${needle}`) ||
        name.toLowerCase() === needle.toLowerCase()
      ) {
        return true;
      }
    }
    return false;
  };

  const hasArkit =
    hasName("browInnerUp") && hasName("mouthSmileLeft") && hasName("mouthSmileRight");
  const hasVroid = hasName("Fcl_BRW_Joy") && hasName("Fcl_EYE_Joy") && hasName("Fcl_MTH_Joy");

  const tier: ExpressionTier = hasArkit ? "L1-arkit" : hasVroid ? "L1-vroid" : "L0-standard";

  const brow: Partial<Record<BrowChannel, MorphBinding[]>> = {};
  const eye: Partial<Record<EyeChannel, MorphBinding[]>> = {};
  const mouth: Partial<Record<MouthChannel, MorphBinding[]>> = {};
  const eyeLeft: Partial<Record<"joy" | "close", MorphBinding[]>> = {};
  const eyeRight: Partial<Record<"joy" | "close", MorphBinding[]>> = {};

  if (tier !== "L0-standard") {
    const browMap = tier === "L1-arkit" ? ARKIT_BROW_MAP : VROID_BROW_MAP;
    const eyeMap = tier === "L1-arkit" ? ARKIT_EYE_MAP : VROID_EYE_MAP;
    const mouthMap = tier === "L1-arkit" ? ARKIT_MOUTH_MAP : VROID_MOUTH_MAP;

    for (const [ch, names] of Object.entries(browMap) as Array<[BrowChannel, string[]]>) {
      const list = collectBindings(meshes, names);
      if (list.length > 0) brow[ch] = list;
    }
    for (const [ch, names] of Object.entries(eyeMap) as Array<[EyeChannel, string[]]>) {
      const list = collectBindings(meshes, names);
      if (list.length > 0) eye[ch] = list;
    }
    for (const [ch, names] of Object.entries(mouthMap) as Array<[MouthChannel, string[]]>) {
      const list = collectBindings(meshes, names);
      if (list.length > 0) mouth[ch] = list;
    }

    const leftJoy = collectBindings(
      meshes,
      tier === "L1-arkit" ? ["eyeSquintLeft"] : ["Fcl_EYE_Joy_L"],
    );
    const rightJoy = collectBindings(
      meshes,
      tier === "L1-arkit" ? ["eyeSquintRight"] : ["Fcl_EYE_Joy_R"],
    );
    if (leftJoy.length > 0 && rightJoy.length > 0) {
      eyeLeft.joy = leftJoy;
      eyeRight.joy = rightJoy;
    }
    const leftClose = collectBindings(
      meshes,
      tier === "L1-arkit" ? ["eyeBlinkLeft"] : ["Fcl_EYE_Close_L"],
    );
    const rightClose = collectBindings(
      meshes,
      tier === "L1-arkit" ? ["eyeBlinkRight"] : ["Fcl_EYE_Close_R"],
    );
    if (leftClose.length > 0 && rightClose.length > 0) {
      eyeLeft.close = leftClose;
      eyeRight.close = rightClose;
    }
  }

  const asymmetrySupported =
    Boolean(eyeLeft.joy && eyeRight.joy) ||
    Boolean(eyeLeft.close && eyeRight.close) ||
    (availablePresets.has("blinkLeft") && availablePresets.has("blinkRight"));

  const hasCheekMorph =
    hasName("cheekSquintLeft") || hasName("cheekPuff") || hasName("Fcl_CHK_Blush");

  return {
    tier,
    asymmetrySupported,
    hasCheekMorph,
    brow,
    eye,
    eyeLeft,
    eyeRight,
    mouth,
    availablePresets,
  };
}
