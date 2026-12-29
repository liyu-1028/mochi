import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { VRMLoaderPlugin, type VRM } from "@pixiv/three-vrm";
import { MVL_KEY_POSES } from "./mvlPoses";
import { validatePoseAngles, validatePoseOnVrm } from "./validator";

const MODEL_PATH = path.resolve(process.cwd(), "../../assets/skins/mochi-vrm/model.vrm");

async function loadDefaultVrm(): Promise<VRM> {
  const g = globalThis as unknown as Record<string, unknown>;
  g.self ??= globalThis;
  g.createImageBitmap ??= async () => ({ width: 2, height: 2, close() {} });
  const buf = fs.readFileSync(MODEL_PATH);
  const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
  const loader = new GLTFLoader();
  loader.register((parser) => new VRMLoaderPlugin(parser));
  const gltf = await loader.parseAsync(ab, "");
  return gltf.userData.vrm as VRM;
}

describe("MVL 25 key poses library (S0-4)", () => {
  it("contains exact 25 unique MVL poses covering all 9 pose-driven MVL behaviors", () => {
    expect(MVL_KEY_POSES).toHaveLength(25);
    const ids = new Set(MVL_KEY_POSES.map((p) => p.id));
    expect(ids.size).toBe(25);

    const behaviors = new Set(MVL_KEY_POSES.map((p) => p.behaviorId));
    expect([...behaviors].sort((a, b) => a - b)).toEqual([1, 2, 4, 14, 28, 29, 30, 31, 45]);

    const readPoses = MVL_KEY_POSES.filter((p) => p.behavior === "read_book");
    expect(readPoses).toHaveLength(4);
    expect(readPoses.every((p) => p.prop === "book")).toBe(true);
  });

  it("passes anatomical angle constraints for all 25 poses", () => {
    const errors = MVL_KEY_POSES.flatMap((pose) => validatePoseAngles(pose)).filter(
      (i) => i.severity === "error",
    );
    expect(errors).toEqual([]);
  });

  it("passes normalized skeleton ground-clearance checks on default model.vrm", async () => {
    if (!fs.existsSync(MODEL_PATH)) return;
    const vrm = await loadDefaultVrm();
    const errors = MVL_KEY_POSES.flatMap((pose) => validatePoseOnVrm(pose, vrm)).filter(
      (i) => i.severity === "error",
    );
    expect(errors).toEqual([]);
  });
});
