import * as THREE from "three";
import { describe, expect, it } from "vitest";
import type { VRM } from "@pixiv/three-vrm";
import { PropAnchorManager } from "./propAnchor";

function mockVrmAndScene() {
  const scene = new THREE.Scene();
  const hand = new THREE.Object3D();
  hand.position.set(0.2, 1.1, 0.15);
  const middle = new THREE.Object3D();
  middle.position.set(0.285, 1.1, 0.15); // 距离 = 0.085m => handScale = 1
  scene.add(hand, middle);
  scene.updateMatrixWorld(true);
  const vrm = {
    humanoid: {
      getNormalizedBoneNode: (name: string) =>
        name === "leftHand" ? hand : name === "leftMiddleProximal" ? middle : null,
    },
  } as unknown as VRM;
  return { vrm, scene, hand };
}

describe("PropAnchorManager (S1-5 骨骼挂点道具)", () => {
  it("mounts book prop to leftHand, fades in smoothly, tracks bone, and cleans up on fade-out", () => {
    const { vrm, scene, hand } = mockVrmAndScene();
    const mgr = new PropAnchorManager(vrm, scene);

    mgr.setProp("book");
    expect(mgr.currentProp).toBe("book");

    for (let i = 0; i < 30; i += 1) mgr.step(1 / 60);
    expect(mgr.currentScale).toBeGreaterThan(0.9);
    const mounted = scene.getObjectByName("mochi-prop-book");
    expect(mounted).toBeDefined();
    expect(mounted?.visible).toBe(true);
    // 道具位于手部附近且不反写手部骨骼位置
    expect(mounted!.position.distanceTo(hand.position)).toBeLessThan(0.2);
    expect(hand.position.x).toBeCloseTo(0.2, 5);

    mgr.setProp(null);
    for (let i = 0; i < 45; i += 1) mgr.step(1 / 60);
    expect(scene.getObjectByName("mochi-prop-book")).toBeUndefined();
    expect(mgr.currentProp).toBeNull();
  });
});
