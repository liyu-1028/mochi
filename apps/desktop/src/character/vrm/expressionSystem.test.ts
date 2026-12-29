import fs from "node:fs";
import path from "node:path";
import * as THREE from "three";
import { describe, expect, it } from "vitest";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { VRMLoaderPlugin, type VRM } from "@pixiv/three-vrm";
import { EMOTION_PROTOTYPES } from "./expressionPrototypes";
import { probeExpressionCapability } from "./expressionProber";
import { ExpressionDriver } from "./expressionDriver";
import { VisualEmoteOverlay } from "./visualEmotes";

const MODEL_PATH = path.resolve(process.cwd(), "../../assets/skins/mochi-vrm/model.vrm");

function makeStandardL0Vrm() {
  const scene = new THREE.Scene();
  const head = new THREE.Object3D();
  head.position.set(0, 1.4, 0);
  scene.add(head);
  scene.updateMatrixWorld(true);
  const presets = new Map<string, number>();
  const vrm = {
    scene,
    humanoid: { getNormalizedBoneNode: (n: string) => (n === "head" ? head : null) },
    expressionManager: {
      expressions: ["happy", "angry", "sad", "relaxed", "surprised", "neutral"].map((name) => ({
        expressionName: name,
      })),
      setValue: (name: string, v: number) => presets.set(name, v),
    },
  } as unknown as VRM;
  return { vrm, scene, presets };
}

function makeMockVroidL1Vrm() {
  const scene = new THREE.Scene();
  const geo = new THREE.BoxGeometry(0.1, 0.1, 0.1);
  const mesh = new THREE.Mesh(geo, new THREE.MeshBasicMaterial());
  const morphNames = [
    "Face.Fcl_BRW_Joy",
    "Face.Fcl_BRW_Fun",
    "Face.Fcl_BRW_Angry",
    "Face.Fcl_BRW_Sorrow",
    "Face.Fcl_BRW_Surprised",
    "Face.Fcl_EYE_Joy",
    "Face.Fcl_EYE_Joy_L",
    "Face.Fcl_EYE_Joy_R",
    "Face.Fcl_EYE_Fun",
    "Face.Fcl_EYE_Angry",
    "Face.Fcl_EYE_Sorrow",
    "Face.Fcl_EYE_Surprised",
    "Face.Fcl_EYE_Close",
    "Face.Fcl_EYE_Close_L",
    "Face.Fcl_EYE_Close_R",
    "Face.Fcl_EYE_Spread",
    "Face.Fcl_MTH_Joy",
    "Face.Fcl_MTH_Fun",
    "Face.Fcl_MTH_Angry",
    "Face.Fcl_MTH_Sorrow",
    "Face.Fcl_MTH_Surprised",
    "Face.Fcl_MTH_Up",
    "Face.Fcl_MTH_Down",
    "Face.Fcl_MTH_Small",
    "Face.Fcl_MTH_Close",
  ];
  mesh.morphTargetDictionary = Object.fromEntries(morphNames.map((n, i) => [n, i]));
  mesh.morphTargetInfluences = new Array<number>(morphNames.length).fill(0);
  scene.add(mesh);
  const vrm = {
    scene,
    humanoid: { getNormalizedBoneNode: () => null },
    expressionManager: { expressions: [], setValue: () => {} },
  } as unknown as VRM;
  return { vrm, mesh };
}

describe("S2-1 & S2-2 expression probing, L1/L0 driver, and visual compensation", () => {
  it("probes real default model.vrm as L1-vroid with asymmetry and no native cheek morph", async () => {
    if (!fs.existsSync(MODEL_PATH)) return;
    const g = globalThis as unknown as Record<string, unknown>;
    g.self ??= globalThis;
    g.createImageBitmap ??= async () => ({ width: 2, height: 2, close() {} });

    const buf = fs.readFileSync(MODEL_PATH);
    const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
    const loader = new GLTFLoader();
    loader.register((p) => new VRMLoaderPlugin(p));
    const gltf = await loader.parseAsync(ab, "");
    const vrm = gltf.userData.vrm as VRM;

    const cap = probeExpressionCapability(vrm);
    expect(cap.tier).toBe("L1-vroid");
    expect(cap.asymmetrySupported).toBe(true);
    expect(cap.hasCheekMorph).toBe(false);
    expect(cap.brow.joy?.length).toBeGreaterThan(0);
    expect(cap.eye.joy?.length).toBeGreaterThan(0);
    expect(cap.mouth.joy?.length).toBeGreaterThan(0);
  });

  it("drives L1 regions with eye-before-mouth timing, non-zero baseline, asymmetry, and <=30% speech mouth cap", () => {
    const { vrm, mesh } = makeMockVroidL1Vrm();
    const driver = new ExpressionDriver(vrm, () => 0.8);
    expect(driver.capability.tier).toBe("L1-vroid");

    // 1. 静息绝不归零
    let out = driver.step(0.1, { weights: {}, mouthOpen: 0, baselinePleasure: 0.6 });
    expect(out.metrics.mouthEnergy).toBeGreaterThan(0.01);
    expect(out.metrics.eyeEnergy).toBeGreaterThan(0.01);

    // 2. 喜悦起势：40ms 时眼已明显上升，口部尚处于眼先于口延迟期
    out = driver.step(0.04, { weights: { joy: 0.9 }, mouthOpen: 0 });
    expect(out.metrics.eyeEnergy).toBeGreaterThan(out.metrics.mouthEnergy);

    // 充分稳定后验证左右眼存在 ±5–10% 微不对称
    for (let i = 0; i < 40; i += 1) {
      out = driver.step(0.025, { weights: { joy: 0.9 }, mouthOpen: 0 });
    }
    const idxL = mesh.morphTargetDictionary!["Face.Fcl_EYE_Joy_L"];
    const idxR = mesh.morphTargetDictionary!["Face.Fcl_EYE_Joy_R"];
    const leftVal = mesh.morphTargetInfluences![idxL];
    const rightVal = mesh.morphTargetInfluences![idxR];
    expect(Math.abs(leftVal - rightVal)).toBeGreaterThan(0.03);

    // 3. 说话时口部表情权重被压至 ≤ 30%，同时眉眼情绪完整保留
    for (let i = 0; i < 40; i += 1) {
      out = driver.step(0.05, { weights: { joy: 0.95 }, mouthOpen: 0.7 });
    }
    expect(out.metrics.mouthEnergy).toBeLessThanOrEqual(0.31);
    expect(out.metrics.browEnergy).toBeGreaterThan(0.5);
    expect(out.metrics.eyeEnergy).toBeGreaterThan(0.5);
  });

  it("gracefully degrades standard VRM skins to L0 for all 15 prototypes with speech clamping", () => {
    const { vrm, scene, presets } = makeStandardL0Vrm();
    const driver = new ExpressionDriver(vrm);
    const overlay = new VisualEmoteOverlay(vrm, scene);
    expect(driver.capability.tier).toBe("L0-standard");

    // 全部 15 种原型在 L0 下均可驱动且无报错
    for (const proto of EMOTION_PROTOTYPES) {
      const out = driver.step(0.1, { weights: { [proto]: 0.85 }, mouthOpen: 0 });
      expect(out.tier).toBe("L0-standard");
    }

    // 说话时强口型 preset (happy) 限幅 ≤ 0.35 防穿模
    for (let i = 0; i < 30; i += 1) {
      driver.step(0.1, { weights: { joy: 1.0 }, mouthOpen: 0.8 });
    }
    expect(presets.get("happy") ?? 0).toBeLessThanOrEqual(0.36);

    // 视觉补偿：害羞激活脸颊 blush，困倦激活 Zzz，关闭后立即隐藏
    const shyOut = driver.step(0.1, { weights: { shy: 0.9 }, mouthOpen: 0 });
    for (let i = 0; i < 20; i += 1) {
      const s = driver.step(0.05, { weights: { shy: 0.9 }, mouthOpen: 0 });
      overlay.step(0.05, s.blush, s.symbol);
    }
    expect(shyOut.blush).toBeGreaterThan(0.1);
    expect(overlay.currentBlushOpacity).toBeGreaterThan(0.3);

    overlay.step(0.1, 0, "zzz");
    expect(overlay.currentSymbol).toBe("zzz");
    overlay.setEnabled(false);
    expect(overlay.isEnabled()).toBe(false);
    overlay.dispose();
  });
});
