/**
 * 关键姿态运动学与解剖学约束校验器（产品化替代临时 `pose-calibration/verify.mjs` 规则）。
 */
import * as THREE from "three";
import { VRMHumanBoneName, type VRM } from "@pixiv/three-vrm";
import type { KeyPoseDef, PoseValidationIssue } from "./types";

const VALID_BONES = new Set<string>(Object.values(VRMHumanBoneName));
const DEG2RAD = Math.PI / 180;

/** 纯角度约束校验（无需加载 VRM 即可运行）。 */
export function validatePoseAngles(pose: KeyPoseDef): PoseValidationIssue[] {
  const issues: PoseValidationIssue[] = [];
  const pushErr = (message: string) => issues.push({ poseId: pose.id, severity: "error", message });

  for (const [bone, euler] of Object.entries(pose.bones)) {
    if (!VALID_BONES.has(bone)) {
      pushErr(`未知 VRM humanoid 骨骼名：${bone}`);
      continue;
    }
    if (!euler || euler.some((v) => !Number.isFinite(v))) {
      pushErr(`骨骼 ${bone} 包含非法数值`);
    }
  }

  // 颈部+头部总转角不超 70°
  const neckYaw = Math.abs((pose.bones.neck?.[1] ?? 0) + (pose.bones.head?.[1] ?? 0));
  if (neckYaw > 70) pushErr(`颈头总水平转角 ${neckYaw}° 超过 70° 生理上限`);

  // 脊柱总前后弯曲不超 45°
  const spinePitch = Math.abs((pose.bones.spine?.[0] ?? 0) + (pose.bones.chest?.[0] ?? 0));
  if (spinePitch > 45) pushErr(`脊柱总前后弯曲 ${spinePitch}° 超过 45° 上限`);

  // 膝盖禁止反折（归一化空间下小腿屈曲为 +X）
  for (const leg of ["leftLowerLeg", "rightLowerLeg"] as const) {
    const kneePitch = pose.bones[leg]?.[0] ?? 0;
    if (kneePitch < -5) pushErr(`${leg} 出现反折（X=${kneePitch}°）`);
  }

  // 肘部禁止反向过伸（左前臂前屈为 Y<=0，右前臂前屈为 Y>=0；坐姿特殊 X=90 旋前态豁免）
  const leftElbow = pose.bones.leftLowerArm;
  if (leftElbow && leftElbow[0] < 45 && leftElbow[1] > 10) {
    pushErr(`leftLowerArm 反向弯折（Y=${leftElbow[1]}°）`);
  }
  const rightElbow = pose.bones.rightLowerArm;
  if (rightElbow && rightElbow[0] < 45 && rightElbow[1] < -10) {
    pushErr(`rightLowerArm 反向弯折（Y=${rightElbow[1]}°）`);
  }

  if (pose.holdSeconds <= 0) pushErr("holdSeconds 必须为正数");
  return issues;
}

/** 结合实际 VRM 归一化骨架校验脚底接地与合理高度（防入地穿模）。 */
export function validatePoseOnVrm(pose: KeyPoseDef, vrm: VRM): PoseValidationIssue[] {
  const issues = validatePoseAngles(pose);
  const humanoid = vrm.humanoid;
  const hipsNode = humanoid.getNormalizedBoneNode("hips");
  const leftFoot = humanoid.getNormalizedBoneNode("leftFoot");
  const rightFoot = humanoid.getNormalizedBoneNode("rightFoot");
  if (!hipsNode || !leftFoot || !rightFoot) return issues;

  // 先复位为 T-pose 测 rest 基准
  for (const bone of Object.values(VRMHumanBoneName)) {
    const node = humanoid.getNormalizedBoneNode(bone);
    if (node) node.rotation.set(0, 0, 0);
  }
  const restHipsLocal = hipsNode.position.clone();
  vrm.scene.updateMatrixWorld(true);
  const restH = hipsNode.getWorldPosition(new THREE.Vector3()).y;
  const restAnkleY = Math.min(
    leftFoot.getWorldPosition(new THREE.Vector3()).y,
    rightFoot.getWorldPosition(new THREE.Vector3()).y,
  );

  // 应用目标姿态
  for (const [bone, euler] of Object.entries(pose.bones)) {
    const node = humanoid.getNormalizedBoneNode(bone as VRMHumanBoneName);
    if (!node || !euler) continue;
    node.rotation.set(euler[0] * DEG2RAD, euler[1] * DEG2RAD, euler[2] * DEG2RAD, "XYZ");
  }
  hipsNode.position.set(
    restHipsLocal.x + pose.hipsOffset[0] * restH,
    restHipsLocal.y + pose.hipsOffset[1] * restH,
    restHipsLocal.z + pose.hipsOffset[2] * restH,
  );
  vrm.scene.updateMatrixWorld(true);

  const curAnkleY = Math.min(
    leftFoot.getWorldPosition(new THREE.Vector3()).y,
    rightFoot.getWorldPosition(new THREE.Vector3()).y,
  );
  // 允许极小误差（-3 cm 内，例如落地缓冲微压缩）；更深则判定为脚踝严重入地
  if (curAnkleY - restAnkleY < -0.04) {
    issues.push({
      poseId: pose.id,
      severity: "error",
      message: `脚踝入地过深：相对静止低 ${((restAnkleY - curAnkleY) * 100).toFixed(1)} cm`,
    });
  }

  // 还原 hips 位置以免污染后续调用
  hipsNode.position.copy(restHipsLocal);
  return issues;
}
