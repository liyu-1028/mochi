#!/usr/bin/env node
/**
 * motion-quality-gate.mjs —— 动作资产自动质量门（S0-3）。
 *
 * 对齐 `docs/internal/motion-asset-coverage.md` §3：
 * 评估 VRMA 片段重定向到默认 VRM 模型后的客观指标：
 * - 时长与有效骨骼轨道数
 * - 骨长一致性（< 1%）
 * - 高频抖动能量（> 10 Hz 归一化角加速度 RMS，rad/s²）
 * - 循环接缝误差（位移 < 1 cm 且旋转 < 2°；仅对循环类片段作为阻断项）
 * - 近静态高频噪声比（提示是否应改用关键姿态 + 程序化）
 * - 接触期间脚底滑移估算（< 2% 身高 / 步）
 *
 * 用法（从仓库根目录或 apps/desktop 运行）：
 *   node scripts/motion-quality-gate.mjs [--loop] [--json] <file1.vrma> [file2.vrma ...]
 */
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");

// 复用 apps/desktop 的 three 与 @pixiv/three-vrm，不引入额外依赖
const desktopRequire = createRequire(path.join(repoRoot, "apps/desktop/package.json"));
const THREE = desktopRequire("three");
const { GLTFLoader } = desktopRequire("three/examples/jsm/loaders/GLTFLoader.js");
const { VRMLoaderPlugin } = desktopRequire("@pixiv/three-vrm");

globalThis.self ??= globalThis;
if (typeof globalThis.createImageBitmap === "undefined") {
  globalThis.createImageBitmap = async () => ({ width: 2, height: 2, close() {} });
}

export const QUALITY_THRESHOLDS = {
  maxBoneLengthDriftPct: 1.0,
  maxLoopPosErrorCm: 1.0,
  maxLoopRotErrorDeg: 2.0,
  maxFootSlipPctHeight: 2.0,
  /** >10 Hz 高频角加速度 RMS 上限（rad/s²，S0 实测基线校准） */
  maxHighFreqJitterRms: 35.0,
  /** 近静态判定：平均总角速度低于此阈值（rad/s）且抖动比偏高时给出改关键姿态警告 */
  nearStaticMeanSpeedRad: 0.35,
};

async function loadVrm(modelPath) {
  const buf = fs.readFileSync(modelPath);
  const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
  const loader = new GLTFLoader();
  loader.register((p) => new VRMLoaderPlugin(p));
  const gltf = await loader.parseAsync(ab, "");
  return gltf.userData.vrm;
}

async function parseVrmaFile(vrmaPath) {
  const buf = fs.readFileSync(vrmaPath);
  const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
  const loader = new GLTFLoader();
  const gltf = await loader.parseAsync(ab, "");
  const ext = gltf.parser.json.extensions?.["VRMC_vrm_animation"];
  if (!ext?.humanoid?.humanBones) {
    throw new Error("缺少 VRMC_vrm_animation.humanoid.humanBones 扩展");
  }
  const nodes = await gltf.parser.getDependencies("node");
  gltf.scene.updateWorldMatrix(false, true);
  const clip = gltf.animations[0];
  if (!clip) throw new Error("文件不含动画轨道");

  const boneByIndex = new Map();
  for (const [name, entry] of Object.entries(ext.humanoid.humanBones)) {
    if (entry?.node != null) boneByIndex.set(entry.node, name);
  }
  const channels = gltf.parser.json.animations?.[0]?.channels ?? [];
  const rotation = new Map();
  let hipsTranslation = null;

  channels.forEach((ch, idx) => {
    const nodeIdx = ch.target?.node;
    const targetPath = ch.target?.path;
    const track = clip.tracks[idx];
    if (nodeIdx == null || !track) return;
    const bone = boneByIndex.get(nodeIdx);
    if (!bone) return;
    const node = nodes[nodeIdx];
    if (!node) return;
    if (targetPath === "rotation" && track.ValueTypeName === "quaternion") {
      const restWorld = node.getWorldQuaternion(new THREE.Quaternion()).invert();
      const parentWorld = (node.parent ?? node).getWorldQuaternion(new THREE.Quaternion());
      const values = track.values.slice();
      const q = new THREE.Quaternion();
      for (let i = 0; i < values.length; i += 4) {
        q.fromArray(values, i).premultiply(parentWorld).multiply(restWorld).toArray(values, i);
      }
      rotation.set(
        bone,
        new THREE.QuaternionKeyframeTrack(`${bone}.quaternion`, track.times, values),
      );
    } else if (
      targetPath === "translation" &&
      bone === "hips" &&
      track.ValueTypeName === "vector"
    ) {
      hipsTranslation = track.clone();
    }
  });

  return { duration: clip.duration, rotation, hipsTranslation };
}

function quatAngleRad(q1, q2) {
  const dot = Math.min(1, Math.max(-1, Math.abs(q1.dot(q2))));
  return 2 * Math.acos(dot);
}

function measureBoneLengths(vrm) {
  const pairs = [
    ["hips", "spine"],
    ["spine", "chest"],
    ["leftUpperArm", "leftLowerArm"],
    ["leftLowerArm", "leftHand"],
    ["rightUpperArm", "rightLowerArm"],
    ["rightLowerArm", "rightHand"],
    ["leftUpperLeg", "leftLowerLeg"],
    ["leftLowerLeg", "leftFoot"],
    ["rightUpperLeg", "rightLowerLeg"],
    ["rightLowerLeg", "rightFoot"],
  ];
  const a = new THREE.Vector3();
  const b = new THREE.Vector3();
  const lengths = new Map();
  for (const [p, c] of pairs) {
    const np = vrm.humanoid.getNormalizedBoneNode(p);
    const nc = vrm.humanoid.getNormalizedBoneNode(c);
    if (!np || !nc) continue;
    np.getWorldPosition(a);
    nc.getWorldPosition(b);
    lengths.set(`${p}->${c}`, a.distanceTo(b));
  }
  return lengths;
}

export async function inspectVrma(vrmaPath, modelPath, opts = { isLoop: false }) {
  const vrm = await loadVrm(modelPath);
  vrm.scene.updateMatrixWorld(true);
  const restLengths = measureBoneLengths(vrm);
  const restHeight = Math.max(
    0.5,
    new THREE.Box3().setFromObject(vrm.scene, true).getSize(new THREE.Vector3()).y,
  );
  const leftFootNode = vrm.humanoid.getNormalizedBoneNode("leftFoot");
  const rightFootNode = vrm.humanoid.getNormalizedBoneNode("rightFoot");
  const restAnkleY = Math.min(
    leftFootNode ? leftFootNode.getWorldPosition(new THREE.Vector3()).y : 0.1,
    rightFootNode ? rightFootNode.getWorldPosition(new THREE.Vector3()).y : 0.1,
  );

  const tracks = await parseVrmaFile(vrmaPath);
  const clipTracks = [];
  for (const [bone, track] of tracks.rotation) {
    const node = vrm.humanoid.getNormalizedBoneNode(bone);
    if (!node) continue;
    clipTracks.push(
      new THREE.QuaternionKeyframeTrack(
        `${node.name}.quaternion`,
        track.times,
        track.values.slice(),
      ),
    );
  }
  if (tracks.hipsTranslation) {
    const hips = vrm.humanoid.getNormalizedBoneNode("hips");
    const restY = vrm.humanoid.normalizedRestPose.hips?.position?.[1] ?? 0.92;
    const firstY = tracks.hipsTranslation.values[1] || restY;
    if (hips) {
      const scale = restY / firstY;
      const vals = tracks.hipsTranslation.values.map((v, i) => v * (i % 3 === 1 ? scale : 1));
      clipTracks.push(
        new THREE.VectorKeyframeTrack(`${hips.name}.position`, tracks.hipsTranslation.times, vals),
      );
    }
  }

  const clip = new THREE.AnimationClip(path.basename(vrmaPath), tracks.duration, clipTracks);
  const mixer = new THREE.AnimationMixer(vrm.scene);
  const action = mixer.clipAction(clip);
  action.play();

  const sampleHz = 30;
  const dt = 1 / sampleHz;
  const frameCount = Math.max(4, Math.min(600, Math.ceil(tracks.duration * sampleHz)));
  const evalBones = [
    "hips",
    "spine",
    "chest",
    "head",
    "leftUpperArm",
    "leftLowerArm",
    "rightUpperArm",
    "rightLowerArm",
    "leftUpperLeg",
    "rightUpperLeg",
  ];

  let maxBoneDriftPct = 0;
  let maxFootSlipMeters = 0;
  const prevFootPos = { left: null, right: null };
  const boneQuats = new Map(evalBones.map((b) => [b, []]));
  const hipsPos = [];

  for (let i = 0; i <= frameCount; i += 1) {
    const t = Math.min(tracks.duration, (i / frameCount) * tracks.duration);
    mixer.setTime(t);
    vrm.update(0);
    vrm.scene.updateMatrixWorld(true);

    const curLengths = measureBoneLengths(vrm);
    for (const [k, baseLen] of restLengths) {
      if (baseLen < 1e-4) continue;
      const cur = curLengths.get(k) ?? baseLen;
      const driftPct = (Math.abs(cur - baseLen) / baseLen) * 100;
      if (driftPct > maxBoneDriftPct) maxBoneDriftPct = driftPct;
    }

    const hipsNode = vrm.humanoid.getNormalizedBoneNode("hips");
    if (hipsNode) hipsPos.push(hipsNode.getWorldPosition(new THREE.Vector3()));

    for (const b of evalBones) {
      const node = vrm.humanoid.getNormalizedBoneNode(b);
      if (node) boneQuats.get(b).push(node.quaternion.clone());
    }

    // 简化接触态脚底滑移估算：脚踝低于 restAnkleY + 2cm 视为接地
    for (const [side, node] of [
      ["left", leftFootNode],
      ["right", rightFootNode],
    ]) {
      if (!node) continue;
      const pos = node.getWorldPosition(new THREE.Vector3());
      const grounded = pos.y <= restAnkleY + 0.025;
      if (grounded && prevFootPos[side]) {
        const horiz = Math.hypot(pos.x - prevFootPos[side].x, pos.z - prevFootPos[side].z);
        if (horiz > maxFootSlipMeters) maxFootSlipMeters = horiz;
      }
      prevFootPos[side] = grounded ? pos : null;
    }
  }

  // 角速度与 >10 Hz 高频抖动（一阶高通残差角加速度 RMS）
  const speeds = [];
  const highFreqAccSq = [];
  let maxLoopRotDeg = 0;

  for (const [, qs] of boneQuats) {
    if (qs.length < 4) continue;
    const loopDeg = THREE.MathUtils.radToDeg(quatAngleRad(qs[0], qs[qs.length - 1]));
    if (loopDeg > maxLoopRotDeg) maxLoopRotDeg = loopDeg;

    const boneSpeeds = [];
    for (let i = 1; i < qs.length; i += 1) {
      const angVel = quatAngleRad(qs[i - 1], qs[i]) / dt;
      boneSpeeds.push(angVel);
      speeds.push(angVel);
    }
    for (let i = 1; i < boneSpeeds.length - 1; i += 1) {
      // 局部均值差分近似高频分量（>10 Hz at 30 Hz sampling）
      const smoothed = (boneSpeeds[i - 1] + 2 * boneSpeeds[i] + boneSpeeds[i + 1]) / 4;
      const highFreq = boneSpeeds[i] - smoothed;
      const acc = highFreq / dt;
      highFreqAccSq.push(acc * acc);
    }
  }

  const meanAngSpeedRad = speeds.length > 0 ? speeds.reduce((a, b) => a + b, 0) / speeds.length : 0;
  const highFreqJitterRms =
    highFreqAccSq.length > 0
      ? Math.sqrt(highFreqAccSq.reduce((a, b) => a + b, 0) / highFreqAccSq.length)
      : 0;
  const loopPosErrorCm =
    hipsPos.length >= 2 ? hipsPos[0].distanceTo(hipsPos[hipsPos.length - 1]) * 100 : 0;
  const footSlipPctHeight = (maxFootSlipMeters / restHeight) * 100;
  const nearStatic = meanAngSpeedRad < QUALITY_THRESHOLDS.nearStaticMeanSpeedRad;

  const failures = [];
  const warnings = [];
  if (tracks.rotation.size === 0) {
    failures.push("未提取到任何有效人形骨骼旋转轨道");
  }
  if (maxBoneDriftPct >= QUALITY_THRESHOLDS.maxBoneLengthDriftPct) {
    failures.push(
      `骨长偏差 ${maxBoneDriftPct.toFixed(2)}% ≥ ${QUALITY_THRESHOLDS.maxBoneLengthDriftPct}%`,
    );
  }
  if (highFreqJitterRms > QUALITY_THRESHOLDS.maxHighFreqJitterRms) {
    failures.push(
      `高频抖动 ${highFreqJitterRms.toFixed(2)} rad/s² > ${QUALITY_THRESHOLDS.maxHighFreqJitterRms}`,
    );
  }
  if (footSlipPctHeight >= QUALITY_THRESHOLDS.maxFootSlipPctHeight) {
    warnings.push(`单帧脚底滑移 ${footSlipPctHeight.toFixed(2)}% 身高（若含位移需补脚部接触锁定）`);
  }
  if (opts.isLoop) {
    if (loopPosErrorCm >= QUALITY_THRESHOLDS.maxLoopPosErrorCm) {
      failures.push(
        `循环位置接缝 ${loopPosErrorCm.toFixed(2)} cm ≥ ${QUALITY_THRESHOLDS.maxLoopPosErrorCm} cm`,
      );
    }
    if (maxLoopRotDeg >= QUALITY_THRESHOLDS.maxLoopRotErrorDeg) {
      failures.push(
        `循环旋转接缝 ${maxLoopRotDeg.toFixed(2)}° ≥ ${QUALITY_THRESHOLDS.maxLoopRotErrorDeg}°`,
      );
    }
  }
  if (nearStatic && highFreqJitterRms > 4.0) {
    warnings.push("近静态片段存在可感知抖动，建议改用关键姿态 + 程序化微动");
  }

  return {
    file: path.relative(repoRoot, vrmaPath),
    durationSec: Number(tracks.duration.toFixed(3)),
    boneTrackCount: tracks.rotation.size,
    expressionTrackCount: 0,
    maxBoneDriftPct: Number(maxBoneDriftPct.toFixed(3)),
    highFreqJitterRms: Number(highFreqJitterRms.toFixed(2)),
    meanAngSpeedRad: Number(meanAngSpeedRad.toFixed(3)),
    loopPosErrorCm: Number(loopPosErrorCm.toFixed(2)),
    loopRotErrorDeg: Number(maxLoopRotDeg.toFixed(2)),
    footSlipPctHeight: Number(footSlipPctHeight.toFixed(2)),
    nearStatic,
    passed: failures.length === 0,
    failures,
    warnings,
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2);
  const isLoop = args.includes("--loop");
  const asJson = args.includes("--json");
  const files = args.filter((a) => !a.startsWith("--"));
  if (files.length === 0) {
    console.error("用法: node scripts/motion-quality-gate.mjs [--loop] [--json] <file.vrma ...>");
    process.exit(2);
  }
  const modelPath = path.join(repoRoot, "assets/skins/mochi-vrm/model.vrm");
  const results = [];
  for (const file of files) {
    const abs = path.resolve(process.cwd(), file);
    results.push(await inspectVrma(abs, modelPath, { isLoop }));
  }
  if (asJson) {
    console.log(JSON.stringify(results, null, 2));
  } else {
    for (const r of results) {
      const badge = r.passed ? "PASS" : "FAIL";
      console.log(
        `[${badge}] ${r.file} | ${r.durationSec}s | bones=${r.boneTrackCount} | drift=${r.maxBoneDriftPct}% | jitter=${r.highFreqJitterRms} | loopPos=${r.loopPosErrorCm}cm | loopRot=${r.loopRotErrorDeg}° | slip=${r.footSlipPctHeight}%`,
      );
      for (const f of r.failures) console.log(`  FAIL: ${f}`);
      for (const w of r.warnings) console.log(`  WARN: ${w}`);
    }
  }
  if (results.some((r) => !r.passed)) process.exit(1);
}
