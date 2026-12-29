import * as THREE from "three";
import type { VRM, VRMHumanBoneName } from "@pixiv/three-vrm";
import type { CuePose } from "@mochi/protocol";
import type { ProceduralLifeController } from "./proceduralLife";

export interface PostureAngles {
  bodyZ: number;
  headZ: number;
  bodyY: number;
  headY: number;
}

const degrees = Math.PI / 180;
const clamp = THREE.MathUtils.clamp;

function overlay(humanoid: VRM["humanoid"], bone: VRMHumanBoneName) {
  const node = humanoid.getNormalizedBoneNode(bone);
  const base = new THREE.Quaternion();
  const offset = new THREE.Quaternion();
  const angles = new THREE.Euler(0, 0, 0, "ZYX");
  let applied = false;
  return {
    restore() {
      if (node && applied) node.quaternion.copy(base);
      applied = false;
    },
    rotate(pitch: number, yaw: number, roll: number) {
      if (!node || !(pitch || yaw || roll)) return;
      base.copy(node.quaternion);
      node.quaternion.multiply(offset.setFromEuler(angles.set(pitch, yaw, roll)));
      applied = true;
    },
  };
}

export function createUpperBody(humanoid: VRM["humanoid"]) {
  const spine = overlay(humanoid, "spine");
  const chest = overlay(humanoid, "chest");
  const head = overlay(humanoid, "head");
  const neck = overlay(humanoid, "neck");
  const leftShoulder = overlay(humanoid, "leftShoulder");
  const rightShoulder = overlay(humanoid, "rightShoulder");
  const left = overlay(humanoid, "leftUpperArm");
  const right = overlay(humanoid, "rightUpperArm");
  const bones = [spine, chest, head, neck, leftShoulder, rightShoulder, left, right];
  let pose: CuePose | null = null;
  let elapsedMs = 0;
  let neckYaw = 0;
  let neckPitch = 0;

  return {
    play(next: CuePose | null) {
      pose = next;
      elapsedMs = 0;
    },
    restore() {
      for (const bone of bones) bone.restore();
    },
    apply(
      delta: number,
      life: ProceduralLifeController,
      posture: PostureAngles,
      gazeX: number,
      gazeY: number,
      follow: boolean,
      dragTiltZ = 0,
      dragPitchX = 0,
    ) {
      elapsedMs += delta * 1000;
      if (pose && elapsedMs >= pose.durationMs) pose = null;
      const phase = pose ? elapsedMs / pose.durationMs : 0;
      const amount = THREE.MathUtils.smoothstep(Math.min(phase, 1 - phase), 0, 0.4);
      const weight = amount * degrees;
      const lean = (pose?.lean ?? 0) * weight;
      spine.rotate(
        life.breath * 0.014 + dragPitchX,
        posture.bodyY * degrees,
        posture.bodyZ * degrees + life.sway * 0.024 + lean + dragTiltZ,
      );
      chest.rotate(life.breath * 0.012, 0, 0);
      if (life.shoulderDrop > 0.001) {
        const drop = life.shoulderDrop * 0.06;
        leftShoulder.rotate(0, 0, -drop);
        rightShoulder.rotate(0, 0, drop);
      }
      if (pose) {
        left.rotate(0, 0, pose.leftArm * weight);
        right.rotate(0, 0, -pose.rightArm * weight);
      }
      head.rotate(
        -life.breath * 0.016 + life.driftPitch + (pose?.pitch ?? 0) * weight - dragPitchX * 0.35,
        posture.headY * degrees + life.driftYaw + (pose?.yaw ?? 0) * weight,
        posture.headZ * degrees - life.sway * 0.01 + life.driftRoll + (pose?.tilt ?? 0) * weight,
      );
      const damping = 1 - Math.exp(-delta * 5);
      neckYaw += (clamp(gazeX * 22, -14, 14) - neckYaw) * damping;
      neckPitch += (clamp(-gazeY * 14, -9, 9) - neckPitch) * damping;
      const tracking = follow ? (1 - amount) * degrees : 0;
      neck.rotate(neckPitch * tracking, neckYaw * tracking, 0);
    },
  };
}
