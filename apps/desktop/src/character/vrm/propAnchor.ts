/**
 * propAnchor —— 轻量 3D 骨骼挂点道具系统（S1-5，设计 §4.13）。
 *
 * 解决"折纸/看书"等内在生活项目在透明小窗里的"空气哑剧"问题：
 * - 将极简低模程序化道具挂到标准 VRM humanoid 骨骼（`leftHand` / `rightHand` / `hips`）；
 * - 按当前 VRM 模型实测手长自动等比缩放，适配任意导入角色体型；
 * - 随行为进入/退出平滑缩放淡入淡出，只读骨骼世界矩阵、绝不反写骨骼。
 */
import * as THREE from "three";
import type { VRM, VRMHumanBoneName } from "@pixiv/three-vrm";

export type PropId = "book" | "origami";

interface MountedProp {
  id: PropId;
  bone: VRMHumanBoneName;
  root: THREE.Group;
  localOffset: THREE.Vector3;
  localEuler: THREE.Euler;
  /** 可选内部动画钩子（例如翻页） */
  updateAnim?: (phase: number) => void;
  dispose: () => void;
}

const REFERENCE_HAND_LENGTH = 0.085;

/** 测量模型手部参考长度（hand -> middleProximal），失败时回落默认模型实测值。 */
export function measureHandScale(vrm: VRM): number {
  const hand = vrm.humanoid.getNormalizedBoneNode("leftHand");
  const finger = vrm.humanoid.getNormalizedBoneNode("leftMiddleProximal");
  if (!hand || !finger) return 1;
  const a = hand.getWorldPosition(new THREE.Vector3());
  const b = finger.getWorldPosition(new THREE.Vector3());
  const dist = a.distanceTo(b);
  if (!Number.isFinite(dist) || dist < 0.02 || dist > 0.3) return 1;
  return THREE.MathUtils.clamp(dist / REFERENCE_HAND_LENGTH, 0.5, 2.0);
}

/** 极简低模 3D 展开书本（柔和封面 + 左右书页 + 可动翻页片，总面数 < 40 三角面）。 */
function createBookProp(): MountedProp {
  const root = new THREE.Group();
  root.name = "mochi-prop-book";

  const coverMat = new THREE.MeshStandardMaterial({
    color: 0x5c7fa3,
    roughness: 0.75,
    metalness: 0.05,
  });
  const pageMat = new THREE.MeshStandardMaterial({
    color: 0xfbf7ef,
    roughness: 0.9,
    metalness: 0.0,
  });

  const leftCoverGeo = new THREE.BoxGeometry(0.11, 0.008, 0.15);
  const leftCover = new THREE.Mesh(leftCoverGeo, coverMat);
  leftCover.position.set(-0.055, 0, 0);
  leftCover.rotation.z = -0.22;

  const rightCoverGeo = new THREE.BoxGeometry(0.11, 0.008, 0.15);
  const rightCover = new THREE.Mesh(rightCoverGeo, coverMat);
  rightCover.position.set(0.055, 0, 0);
  rightCover.rotation.z = 0.22;

  const pagesGeo = new THREE.BoxGeometry(0.1, 0.012, 0.14);
  const leftPages = new THREE.Mesh(pagesGeo, pageMat);
  leftPages.position.set(-0.052, 0.008, 0);
  leftPages.rotation.z = -0.2;

  const rightPages = new THREE.Mesh(pagesGeo, pageMat);
  rightPages.position.set(0.052, 0.008, 0);
  rightPages.rotation.z = 0.2;

  // 单张可翻动书页（pivot 位于书脊）
  const turnPivot = new THREE.Group();
  turnPivot.position.set(0, 0.016, 0);
  const sheetGeo = new THREE.BoxGeometry(0.095, 0.002, 0.136);
  const sheet = new THREE.Mesh(sheetGeo, pageMat);
  sheet.position.set(0.048, 0, 0);
  turnPivot.add(sheet);

  root.add(leftCover, rightCover, leftPages, rightPages, turnPivot);

  return {
    id: "book",
    bone: "leftHand",
    root,
    localOffset: new THREE.Vector3(0.09, 0.02, 0.05),
    localEuler: new THREE.Euler(0.35, 0, 0),
    updateAnim(phase: number) {
      // phase ∈ [0, 1]：书页从右侧平滑翻向左侧
      const clamped = THREE.MathUtils.clamp(phase, 0, 1);
      turnPivot.rotation.z = THREE.MathUtils.lerp(0.22, Math.PI - 0.22, clamped);
    },
    dispose() {
      leftCoverGeo.dispose();
      rightCoverGeo.dispose();
      pagesGeo.dispose();
      sheetGeo.dispose();
      coverMat.dispose();
      pageMat.dispose();
    },
  };
}

/** 极简低模折纸方片/折纸阶段模型（S5 折纸项目复用）。 */
function createOrigamiProp(): MountedProp {
  const root = new THREE.Group();
  root.name = "mochi-prop-origami";
  const paperMat = new THREE.MeshStandardMaterial({
    color: 0xf7d6c4,
    roughness: 0.85,
    side: THREE.DoubleSide,
  });
  const wingGeo = new THREE.BoxGeometry(0.09, 0.003, 0.09);
  const mesh = new THREE.Mesh(wingGeo, paperMat);
  root.add(mesh);
  return {
    id: "origami",
    bone: "leftHand",
    root,
    localOffset: new THREE.Vector3(0.07, 0.02, 0.04),
    localEuler: new THREE.Euler(0.25, 0.4, 0),
    updateAnim(phase: number) {
      mesh.rotation.y = phase * Math.PI * 0.5;
    },
    dispose() {
      wingGeo.dispose();
      paperMat.dispose();
    },
  };
}

export class PropAnchorManager {
  private readonly handScale: number;
  private active: MountedProp | null = null;
  private targetVisible = false;
  private scaleFactor = 0;
  private animPhase = 0;
  private readonly tmpPos = new THREE.Vector3();
  private readonly tmpQuat = new THREE.Quaternion();
  private readonly tmpLocalQuat = new THREE.Quaternion();
  private readonly tmpOffset = new THREE.Vector3();

  constructor(
    private readonly vrm: VRM,
    private readonly scene: THREE.Scene,
  ) {
    this.handScale = measureHandScale(vrm);
  }

  get currentProp(): PropId | null {
    return this.targetVisible && this.active ? this.active.id : null;
  }

  get currentScale(): number {
    return this.scaleFactor;
  }

  setProp(id: PropId | null): void {
    if (!id) {
      this.targetVisible = false;
      return;
    }
    if (this.active?.id === id) {
      this.targetVisible = true;
      return;
    }
    this.clearImmediate();
    const created = id === "book" ? createBookProp() : createOrigamiProp();
    created.root.visible = false;
    created.root.scale.setScalar(0.001);
    this.scene.add(created.root);
    this.active = created;
    this.targetVisible = true;
    this.scaleFactor = 0;
    this.animPhase = 0;
  }

  setAnimPhase(phase: number): void {
    this.animPhase = THREE.MathUtils.clamp(phase, 0, 1);
  }

  /** 第 9 步调用：只读取骨骼最终世界矩阵，更新挂点道具变换与淡入淡出。 */
  step(dt: number): void {
    if (!this.active) return;
    const safeDt = Math.min(Math.max(dt, 0), 0.1);
    const target = this.targetVisible ? 1 : 0;
    const rate = this.targetVisible ? 10 : 12;
    this.scaleFactor += (target - this.scaleFactor) * (1 - Math.exp(-safeDt * rate));

    if (!this.targetVisible && this.scaleFactor < 0.02) {
      this.clearImmediate();
      return;
    }

    const boneNode = this.vrm.humanoid.getNormalizedBoneNode(this.active.bone);
    if (!boneNode) {
      this.active.root.visible = false;
      return;
    }

    boneNode.getWorldPosition(this.tmpPos);
    boneNode.getWorldQuaternion(this.tmpQuat);
    this.tmpOffset
      .copy(this.active.localOffset)
      .multiplyScalar(this.handScale)
      .applyQuaternion(this.tmpQuat);

    this.active.root.position.copy(this.tmpPos).add(this.tmpOffset);
    this.tmpLocalQuat.setFromEuler(this.active.localEuler);
    this.active.root.quaternion.copy(this.tmpQuat).multiply(this.tmpLocalQuat);
    this.active.root.scale.setScalar(Math.max(0.001, this.scaleFactor * this.handScale));
    this.active.root.visible = true;
    this.active.updateAnim?.(this.animPhase);
  }

  dispose(): void {
    this.clearImmediate();
  }

  private clearImmediate(): void {
    if (!this.active) return;
    this.scene.remove(this.active.root);
    this.active.dispose();
    this.active = null;
    this.scaleFactor = 0;
  }
}
