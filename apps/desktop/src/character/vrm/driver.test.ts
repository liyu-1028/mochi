import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as THREE from "three";
import {
  BUBBLE_HEADROOM,
  TARGET_CHARACTER_HEIGHT,
  VRM_TOP_HEADROOM_RATIO,
} from "../../layout/characterLayout";
import { loadVrmStage } from "./driver";
import type { VRMHumanBoneName } from "@pixiv/three-vrm";
import type { VrmMotionDef } from "./motions";

const mocks = vi.hoisted(() => ({
  load: vi.fn(),
  motionLoad: vi.fn(),
  render: vi.fn(),
  dispose: vi.fn(),
  remove: vi.fn(),
  loop: null as ((now: number) => void) | null,
  resize: null as (() => void) | null,
}));

vi.mock("three", async (importOriginal) => ({
  ...(await importOriginal<typeof import("three")>()),
  WebGLRenderer: class {
    domElement = { style: {}, setAttribute: vi.fn(), remove: mocks.remove };
    setClearColor() {}
    setPixelRatio() {}
    setSize() {}
    setAnimationLoop(fn: typeof mocks.loop) {
      mocks.loop = fn;
    }
    render = mocks.render;
    dispose = mocks.dispose;
  },
}));
vi.mock("three/addons/loaders/GLTFLoader.js", () => ({
  GLTFLoader: class {
    register() {}
    loadAsync = mocks.load;
  },
}));
vi.mock("./motionLoader", () => ({ loadMotionTracks: mocks.motionLoad }));

function idleTracks() {
  const rotation = new Map<VRMHumanBoneName, THREE.QuaternionKeyframeTrack>();
  for (const side of ["left", "right"] as const) {
    const upper = side === "left" ? -1.45 : 1.45;
    for (const [part, keys] of [
      [
        "Shoulder",
        [
          [0, 0, 0],
          [0, 0, 0],
          [0, 0, 0],
        ],
      ],
      [
        "UpperArm",
        [
          [0, 0, upper],
          [0, 0, upper],
          [0, 0, upper],
        ],
      ],
      [
        "LowerArm",
        [
          [0.2, 0, 0],
          [0.28, 0, 0],
          [0.2, 0, 0],
        ],
      ],
      [
        "Hand",
        [
          [0.1, 0, 0],
          [0.1, 0, 0],
          [0.1, 0, 0],
        ],
      ],
    ] as const) {
      const values = keys.flatMap(([x, y, z]) =>
        new THREE.Quaternion().setFromEuler(new THREE.Euler(x, y, z)).toArray(),
      );
      const name = `${side}${part}` as const;
      rotation.set(
        name,
        new THREE.QuaternionKeyframeTrack(`${name}.quaternion`, [0, 1, 2], values),
      );
    }
  }
  return { duration: 2, rotation, hipsTranslation: null, expressions: new Map() };
}

function fixture() {
  const scene = new THREE.Group();
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(0.65, 1.7, 0.2));
  mesh.position.y = 0.85;
  scene.add(mesh);
  const bones = new Map(
    [
      "spine",
      "neck",
      "head",
      "leftShoulder",
      "leftUpperArm",
      "leftLowerArm",
      "leftHand",
      "leftIndexProximal",
      "leftIndexIntermediate",
      "leftIndexDistal",
      "leftLittleProximal",
      "leftThumbMetacarpal",
      "rightShoulder",
      "rightUpperArm",
      "rightLowerArm",
      "rightHand",
      "rightIndexProximal",
      "rightIndexIntermediate",
      "rightIndexDistal",
      "rightLittleProximal",
      "rightThumbMetacarpal",
    ].map((name) => {
      const node = new THREE.Object3D();
      node.name = name;
      scene.add(node);
      return [name, node];
    }),
  );
  const weights = new Map<string, number>();
  const vrm = {
    scene,
    lookAt: { target: new THREE.Object3D() },
    meta: { metaVersion: "1" },
    humanoid: { getNormalizedBoneNode: (name: string) => bones.get(name), normalizedRestPose: {} },
    expressionManager: {
      expressions: [],
      setValue: (name: string, weight: number) =>
        weights.set(name, THREE.MathUtils.clamp(weight, 0, 1)),
      getExpressionTrackName: () => null,
    },
    update: vi.fn(),
  };
  mocks.load.mockResolvedValue({ userData: { vrm } });
  const host = {
    clientWidth: 304,
    clientHeight: BUBBLE_HEADROOM + TARGET_CHARACTER_HEIGHT * (1 + VRM_TOP_HEADROOM_RATIO),
    appendChild: vi.fn(),
  };
  const frame = (ms = 100) => {
    now += ms;
    mocks.loop?.(now);
    const camera = mocks.render.mock.lastCall?.[1] as THREE.OrthographicCamera;
    camera?.updateMatrixWorld(true);
    return camera;
  };
  return { host: host as unknown as HTMLElement, frame, bones, weights, lookAt: vrm.lookAt };
}

let now = 0;
beforeEach(() => {
  vi.clearAllMocks();
  mocks.motionLoad.mockReset().mockResolvedValue(idleTracks());
  now = 0;
  vi.spyOn(performance, "now").mockReturnValue(0);
  let seed = 1;
  vi.spyOn(Math, "random").mockImplementation(() => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 2 ** 32;
  });
  vi.stubGlobal("window", { devicePixelRatio: 1 });
  vi.stubGlobal("document", { hidden: false });
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(callback: () => void) {
        mocks.resize = callback;
      }
      observe() {}
      disconnect() {}
    },
  );
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("VRM stage rendering", () => {
  const motion: VrmMotionDef = {
    id: "test-motion",
    label: "test",
    kind: "oneshot",
    durationMs: 1000,
    priority: 50,
    cooldownMs: 0,
    agentSelectable: false,
    tags: [],
  };

  function armTracks() {
    const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(0, 0, 0.4));
    return {
      duration: 1,
      rotation: new Map([
        [
          "leftUpperArm" as const,
          new THREE.QuaternionKeyframeTrack(
            "leftUpperArm.quaternion",
            [0, 1],
            [...q.toArray(), ...q.toArray()],
          ),
        ],
      ]),
      expressions: new Map(),
      hipsTranslation: null,
    };
  }

  it("plays authored rotations at full weight while preserving unanimated limbs", async () => {
    const { host, frame, bones } = fixture();
    const stage = await loadVrmStage(host, "/model.vrm");
    stage.driver.playAction(motion, armTracks());
    for (let i = 0; i < 5; i++) frame();
    expect(bones.get("leftUpperArm")!.rotation.z).toBeCloseTo(0.4);
    expect(bones.get("rightUpperArm")!.rotation.z).toBeCloseTo(1.4);
    stage.dispose();
  });

  it("returns to stance after a one-shot finishes", async () => {
    const { host, frame, bones } = fixture();
    const stage = await loadVrmStage(host, "/model.vrm");
    stage.driver.playAction(motion, armTracks());
    for (let i = 0; i < 17; i++) frame();
    expect(bones.get("leftUpperArm")!.rotation.z).toBeCloseTo(-1.4);
    stage.dispose();
  });

  it("does not cancel a pending asset when the previous one-shot finishes", async () => {
    const { host, frame, bones } = fixture();
    const stage = await loadVrmStage(host, "/model.vrm");
    let resolve!: (value: ReturnType<typeof armTracks>) => void;
    mocks.motionLoad.mockReturnValue(
      new Promise((done) => {
        resolve = done;
      }),
    );
    stage.driver.playAction(motion, armTracks());
    stage.driver.playAction({ ...motion, assetUrl: "/next.vrma" });
    await vi.dynamicImportSettled();
    for (let i = 0; i < 17; i++) frame();
    resolve(armTracks());
    await Promise.resolve();
    for (let i = 0; i < 5; i++) frame();
    expect(bones.get("leftUpperArm")!.rotation.z).toBeCloseTo(0.4);
    stage.dispose();
  });

  it("does not play a late asset after its cue is stopped", async () => {
    const { host, frame, bones } = fixture();
    const stage = await loadVrmStage(host, "/model.vrm");
    let resolve!: (value: ReturnType<typeof armTracks>) => void;
    mocks.motionLoad.mockReturnValue(
      new Promise((done) => {
        resolve = done;
      }),
    );
    stage.driver.playAction({ ...motion, assetUrl: "/late.vrma" });
    await vi.dynamicImportSettled();
    stage.driver.stopAction();
    resolve(armTracks());
    await Promise.resolve();
    for (let i = 0; i < 5; i++) frame();
    expect(bones.get("leftUpperArm")!.rotation.z).toBeCloseTo(-1.4);
    stage.dispose();
  });

  it("keeps desktop character height and feet fixed with 20% room above the head", async () => {
    const { host, frame } = fixture();
    const stage = await loadVrmStage(host, "/model.vrm");
    const camera = frame();
    const head = new THREE.Vector3(0, 1.7, 0).project(camera);
    const foot = new THREE.Vector3(0, 0, 0).project(camera);
    expect(head.y).toBeLessThanOrEqual(1);
    expect(foot.y).toBeGreaterThanOrEqual(-1);
    expect(((head.y - foot.y) / 2) * host.clientHeight).toBeCloseTo(TARGET_CHARACTER_HEIGHT, 0);
    expect(((1 - head.y) / 2) * host.clientHeight).toBeCloseTo(
      TARGET_CHARACTER_HEIGHT * VRM_TOP_HEADROOM_RATIO,
      0,
    );
    expect(foot.y).toBeCloseTo(-1);
    const raisedHand = new THREE.Vector3(0, 1.7 * 1.19, 0).project(camera);
    expect(raisedHand.y).toBeLessThan(1);
    Object.defineProperty(host, "clientWidth", { value: 480 });
    mocks.resize?.();
    expect((camera.right - camera.left) / (camera.top - camera.bottom)).toBeCloseTo(
      480 / host.clientHeight,
    );
    Object.defineProperty(host, "clientHeight", { value: 240 });
    mocks.resize?.();
    camera.updateMatrixWorld(true);
    expect(new THREE.Vector3(0, 1.7 * 1.19, 0).project(camera).y).toBeLessThan(1);
    expect(new THREE.Vector3(0, 0, 0).project(camera).y).toBeCloseTo(-1);
    stage.dispose();
  });

  it("applies the stance before declaring the stage ready", async () => {
    const { host, bones } = fixture();
    const stage = await loadVrmStage(host, "/model.vrm");
    expect(Math.abs(bones.get("leftUpperArm")!.rotation.z)).toBeGreaterThan(1);
    expect(mocks.motionLoad).not.toHaveBeenCalled();
    expect(bones.get("leftLowerArm")!.rotation.x).toBeCloseTo(0);
    expect(bones.get("leftLowerArm")!.rotation.y).toBeLessThan(0);
    expect(bones.get("rightLowerArm")!.rotation.y).toBeGreaterThan(0);
    expect(bones.get("leftHand")!.rotation.z).toBeCloseTo(-bones.get("rightHand")!.rotation.z);
    expect(bones.get("leftIndexProximal")!.rotation.z).toBeLessThan(0);
    expect(bones.get("leftLittleProximal")!.rotation.z).toBeLessThan(
      bones.get("leftIndexProximal")!.rotation.z,
    );
    stage.dispose();
  });

  it("loops the imported idle file and restores static rest when it is removed", async () => {
    const { host, frame, bones } = fixture();
    const stage = await loadVrmStage(host, "/model.vrm");
    const tracks = idleTracks();
    const openFinger = new THREE.QuaternionKeyframeTrack(
      "leftIndexProximal.quaternion",
      [0, 2],
      [0, 0, 0, 1, 0, 0, 0, 1],
    );
    tracks.rotation.set("leftIndexProximal", openFinger);
    stage.driver.setIdleMotion(tracks);
    const elbow = bones.get("leftLowerArm")!;
    const rest = elbow.quaternion.clone();
    frame();
    expect(elbow.quaternion.angleTo(rest)).toBeGreaterThan(0);
    expect(elbow.quaternion.angleTo(rest)).toBeLessThan(0.12);
    for (let index = 0; index < 4; index++) frame();
    const initial = elbow.quaternion.clone();
    expect(elbow.rotation.x).toBeCloseTo(0.24, 3);
    for (let i = 0; i < 5; i++) frame();
    expect(elbow.quaternion.angleTo(initial)).toBeGreaterThan(0.03);
    for (let i = 0; i < 15; i++) frame();
    expect(elbow.quaternion.angleTo(initial)).toBeLessThan(0.001);
    expect(bones.get("leftHand")!.rotation.x).toBeCloseTo(0.1);
    expect(bones.get("leftIndexProximal")!.rotation.z).toBeCloseTo(0);
    expect(bones.get("rightIndexProximal")!.rotation.z).toBeGreaterThan(0);
    stage.driver.setIdleMotion(null);
    for (let i = 0; i < 5; i++) frame();
    expect(elbow.rotation.x).toBeCloseTo(0);
    expect(elbow.rotation.y).toBeLessThan(0);
    expect(bones.get("leftIndexProximal")!.rotation.z).toBeLessThan(0);
    const resting = elbow.quaternion.clone();
    for (let i = 0; i < 10; i++) frame();
    expect(elbow.quaternion.angleTo(resting)).toBeLessThan(0.001);
    stage.dispose();
  });

  it("layers a pose over idle during speech, leaves the other arm alone and returns", async () => {
    const { host, frame, bones, weights } = fixture();
    const stage = await loadVrmStage(host, "/model.vrm");
    stage.driver.setIdleMotion(idleTracks());
    stage.driver.applyState("talking", null);
    stage.driver.setMouthOpen(0.6);
    const pose = {
      durationMs: 1600,
      pitch: 4,
      yaw: 0,
      tilt: 14,
      lean: 4,
      leftArm: 0,
      rightArm: 35,
    };
    expect(stage.driver.playPose(pose)).toBe(true);
    const rightArm = bones.get("rightUpperArm")!;
    for (let index = 0; index < 8; index++) frame();
    expect(rightArm.rotation.z).toBeCloseTo(1.45 - THREE.MathUtils.degToRad(35));
    expect(bones.get("leftUpperArm")!.rotation.z).toBeCloseTo(-1.45);
    expect(bones.get("head")!.rotation.z).toBeCloseTo(THREE.MathUtils.degToRad(14));
    expect(weights.get("aa")).toBe(0.6);
    for (let index = 0; index < 8; index++) frame();
    expect(rightArm.rotation.z).toBeCloseTo(1.45);
    expect(bones.get("head")!.rotation.z).toBeCloseTo(0);
    expect(stage.driver.playPose({ ...pose, pitch: 999 })).toBe(false);
    expect(stage.driver.playPose(pose)).toBe(true);
    frame();
    stage.driver.stopAction();
    frame();
    expect(rightArm.rotation.z).toBeCloseTo(1.45);
    stage.driver.applyState("sleeping", null);
    expect(stage.driver.playPose(pose)).toBe(false);
    stage.dispose();
  });

  it("damps neck tracking behind the eyes, limits the angle and suppresses happy blinks", async () => {
    const { host, frame, bones, weights, lookAt } = fixture();
    const stage = await loadVrmStage(host, "/model.vrm");
    const neck = bones.get("neck")!;
    stage.driver.applyState("idle", "happy");
    stage.driver.setGaze(1, 0);
    frame(20);
    expect(lookAt.target.position.x).toBeGreaterThan(2);
    expect(neck.rotation.y).toBeGreaterThan(0);
    expect(neck.rotation.y).toBeLessThan(0.04);
    expect(weights.get("happy")).toBeLessThan(0.75);
    for (let index = 0; index < 200; index++) {
      frame(20);
      expect(weights.get("blink")).toBe(0);
    }
    expect(neck.rotation.y).toBeCloseTo(THREE.MathUtils.degToRad(14), 4);
    stage.driver.applyState("sleeping", null);
    frame();
    expect(neck.rotation.y).toBeCloseTo(0);
    expect(weights.get("blink")).toBe(1);
    stage.dispose();
  });

  it("closes the eyes gradually for a local nap and wakes for speech", async () => {
    const { host, frame, weights } = fixture();
    const stage = await loadVrmStage(host, "/model.vrm");
    stage.driver.setDozing(true);
    frame(40);
    expect(weights.get("blink")).toBeLessThan(0.5);
    for (let index = 0; index < 45; index++) frame(40);
    expect(weights.get("blink")).toBeGreaterThan(0.98);
    stage.driver.applyState("talking", "happy");
    for (let index = 0; index < 15; index++) frame(40);
    expect(weights.get("blink")).toBe(0);
    stage.dispose();
  });

  it("clears prior emotion and face overrides when returning to neutral", async () => {
    const { host, frame, weights } = fixture();
    const stage = await loadVrmStage(host, "/model.vrm");
    stage.driver.applyState("idle", "happy");
    frame();
    stage.driver.setFaceOverride("worried");
    frame();
    expect(weights.get("happy")).toBe(0);
    expect(weights.get("sad")).toBe(0.35);
    stage.driver.setFaceOverride(null);
    stage.driver.applyState("idle", "neutral");
    frame();
    expect(weights.get("sad")).toBe(0);
    expect(weights.get("happy")).toBe(0);
    stage.dispose();
  });

  it("opens the eyes after one blink instead of oscillating for the rest of the cycle", async () => {
    const { host, frame, weights } = fixture();
    const stage = await loadVrmStage(host, "/model.vrm");
    let blinks = 0;
    let closed = false;
    for (let i = 0; i < 400; i++) {
      frame(20);
      const next = (weights.get("blink") ?? 0) > 0;
      if (next && !closed) blinks++;
      closed = next;
    }
    expect(blinks).toBeGreaterThanOrEqual(2);
    expect(blinks).toBeLessThanOrEqual(3);
    stage.dispose();
  });

  it("releases the canvas and renderer when model loading fails", async () => {
    const { host } = fixture();
    mocks.load.mockRejectedValue(new Error("model unavailable"));
    await expect(loadVrmStage(host, "/missing.vrm")).rejects.toThrow("model unavailable");
    expect(mocks.dispose).toHaveBeenCalledOnce();
    expect(mocks.remove).toHaveBeenCalledOnce();
  });

  it.each([30, 15])("holds the %i fps budget with rounded display timestamps", async (fps) => {
    const { host, frame } = fixture();
    const stage = await loadVrmStage(host, "/model.vrm");
    stage.driver.setFps(fps);
    for (let index = 0; index < 600; index++) frame(index % 3 === 0 ? 16 : 17);
    expect(Math.abs(mocks.render.mock.calls.length - fps * 10)).toBeLessThanOrEqual(1);
    stage.dispose();
  });

  it("breathes and shifts weight without drift or assets, and restores the exact resting pose", async () => {
    const { host, frame, bones, lookAt } = fixture();
    const stage = await loadVrmStage(host, "/model.vrm");
    const spine = bones.get("spine")!;
    const head = bones.get("head")!;
    stage.driver.setGaze(0.5, 0);
    let maxBreath = 0;
    let maxSway = 0;
    let maxGlance = 0;
    for (let index = 0; index < 1200; index++) {
      frame(50);
      maxBreath = Math.max(maxBreath, Math.abs(spine.rotation.x));
      maxSway = Math.max(maxSway, Math.abs(spine.rotation.z));
      maxGlance = Math.max(maxGlance, Math.abs(lookAt.target.position.x - 1.1));
    }
    expect(maxBreath).toBeGreaterThan(0.01);
    expect(maxBreath).toBeLessThan(0.015);
    expect(maxSway).toBeGreaterThan(0.015);
    expect(maxSway).toBeLessThan(0.025);
    expect(maxGlance).toBeGreaterThan(0.01);
    expect(maxGlance).toBeLessThanOrEqual(0.06);
    expect(mocks.motionLoad).not.toHaveBeenCalled();
    stage.driver.setNaturalIdle(false);
    frame();
    expect(spine.quaternion.toArray()).toEqual([0, 0, 0, 1]);
    expect(head.quaternion.toArray()).toEqual([0, 0, 0, 1]);
    expect(lookAt.target.position.toArray()).toEqual([1.1, 1.25, 2.5]);
    stage.dispose();
  });

  it("gives speech, sleep and authored actions priority and resumes on idle", async () => {
    const { host, frame, bones, weights } = fixture();
    const stage = await loadVrmStage(host, "/model.vrm");
    const spine = bones.get("spine")!;
    frame();
    expect(spine.rotation.x).not.toBe(0);
    stage.driver.applyState("talking", "happy");
    stage.driver.setMouthOpen(0.72);
    frame();
    expect(spine.rotation.x).toBeCloseTo(0, 8);
    expect(weights.get("aa")).toBe(0.72);
    expect(weights.get("happy")).toBe(0.75);
    stage.driver.applyState("sleeping", null);
    frame();
    expect(weights.get("blink")).toBe(1);
    stage.driver.applyState("idle", null);
    stage.driver.playAction(motion, armTracks());
    for (let index = 0; index < 5; index++) frame();
    expect(spine.rotation.x).toBeCloseTo(0, 8);
    stage.driver.stopAction();
    for (let index = 0; index < 5; index++) frame();
    expect(spine.rotation.x).toBeGreaterThan(0.008);
    stage.dispose();
  });

  it("attenuates the overlay on imported idle and preserves posture across repeated frames", async () => {
    const { host, frame, bones } = fixture();
    const stage = await loadVrmStage(host, "/model.vrm");
    const spine = bones.get("spine")!;
    frame();
    stage.driver.setIdleMotion(idleTracks());
    stage.driver.setPosture({ bodyZ: 10 });
    for (let index = 0; index < 50; index++) frame();
    expect(Math.abs(spine.rotation.x)).toBeGreaterThan(0.001);
    expect(Math.abs(spine.rotation.x)).toBeLessThan(0.004);
    expect(spine.rotation.z).toBeCloseTo(THREE.MathUtils.degToRad(10), 1);
    stage.driver.setNaturalIdle(false);
    frame();
    expect(spine.rotation.z).toBeCloseTo(THREE.MathUtils.degToRad(10), 6);
    stage.driver.setPosture({ bodyZ: 0 });
    frame();
    expect(spine.rotation.z).toBeCloseTo(0, 8);
    stage.dispose();
  });

  it("keeps the original static fallback with natural idle disabled and no assets", async () => {
    const { host, frame, bones } = fixture();
    mocks.motionLoad.mockRejectedValue(new Error("motion library empty"));
    const stage = await loadVrmStage(host, "/model.vrm");
    stage.driver.setNaturalIdle(false);
    const initial = bones.get("head")!.quaternion.clone();
    for (let i = 0; i < 30; i++) frame();
    expect(mocks.motionLoad).not.toHaveBeenCalled();
    expect(bones.get("head")!.quaternion.angleTo(initial)).toBe(0);
    stage.driver.playAction(motion);
    for (let i = 0; i < 5; i++) frame();
    expect(mocks.motionLoad).not.toHaveBeenCalled();
    expect(bones.get("leftUpperArm")!.rotation.z).toBeCloseTo(-1.4);
    stage.dispose();
  });

  it("supports S1 key pose inertialization, prop anchoring, drag physics, and bottom padding", async () => {
    const { host, frame, bones } = fixture();
    const stage = await loadVrmStage(host, "/model.vrm");
    stage.driver.setNaturalIdle(false);
    frame(20);

    // 切入看书姿态（带 book 挂点道具）
    stage.driver.setKeyPose({
      id: "read_book:loop_hold",
      behaviorId: 45,
      behavior: "read_book",
      role: "loop",
      variant: "hold_reading",
      intent: "捧书看书",
      readableAs: "在看书",
      hipsOffset: [0, 0, 0],
      bones: {
        head: [16, 0, 2],
        leftUpperArm: [-8, -42, -58],
      },
      prop: "book",
      holdSeconds: 10,
      source: "test",
    });
    for (let i = 0; i < 20; i++) frame(20);
    expect(bones.get("head")!.rotation.x).toBeGreaterThan(0.15);

    // 输入拖拽横向速度产生脊柱滞后倾角，松手后回归
    stage.driver.setDragPhysics(900, 0, 400, 0, true);
    for (let i = 0; i < 15; i++) frame(20);
    expect(bones.get("spine")!.rotation.z).toBeLessThan(-0.05);
    stage.driver.setDragPhysics(0, 0, 0, 0, false);
    for (let i = 0; i < 40; i++) frame(20);
    expect(Math.abs(bones.get("spine")!.rotation.z)).toBeLessThan(0.02);

    // 底部悬垂余量可动态扩展
    const camBefore = frame(20).bottom;
    stage.driver.setBottomPaddingMeters(0.35);
    const camAfter = frame(20).bottom;
    expect(camAfter).toBeLessThan(camBefore - 0.3);

    stage.driver.setKeyPose(null);
    stage.dispose();
  });
});
