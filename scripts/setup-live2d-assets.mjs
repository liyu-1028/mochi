/**
 * setup-live2d-assets.mjs —— 拉取本地开发期 Live2D Cubism Core 与官方免费样板模型（Hiyori / Mao）。
 *
 * 合规说明：
 * - Live2D Cubism Core 为专有闭源运行时，严禁提交进 Git 仓库；
 * - 所有下载产物均落在 `.gitignore` 覆盖的 `apps/desktop/public/live2d/`；
 * - 样板模型遵循 Live2D Free Material License Agreement（个人与年营收 < 1,000 万日元开发者可免费开发/测试使用）。
 */
import console from "node:console";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(SCRIPT_DIR, "..");
const OUT_DIR = path.join(ROOT, "apps/desktop/public/live2d");
const CORE_URL = "https://cubism.live2d.com/sdk-web/cubismcore/live2dcubismcore.min.js";
const CORE_SHA256 = "25ae938cb4fe282ce189b357bcc97e603d1e1f7ec78bf04150d401c23cdc792f";
// 锁定官方样板仓库具体 commit SHA，避免浮动分支引发供应链漂移
const CUBISM_SAMPLES_COMMIT = "0fb78a3798933ec87c2d81a2567681690506767a";
const CDN_BASE = `https://cdn.jsdelivr.net/gh/Live2D/CubismWebSamples@${CUBISM_SAMPLES_COMMIT}/Samples/Resources`;
const FETCH_TIMEOUT_MS = 30_000;

function sha256Hex(buf) {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

function resolveSafeDest(rootDir, rel) {
  if (typeof rel !== "string" || !rel.trim()) {
    throw new Error(`远端清单包含空路径：${String(rel)}`);
  }
  const normalized = rel.replace(/\\/g, "/");
  if (path.isAbsolute(normalized) || /^[A-Za-z]:/.test(normalized)) {
    throw new Error(`远端清单包含非法绝对路径：${rel}`);
  }
  const resolvedRoot = path.resolve(rootDir);
  const dest = path.resolve(resolvedRoot, normalized);
  if (dest !== resolvedRoot && !dest.startsWith(resolvedRoot + path.sep)) {
    throw new Error(`远端清单路径越权：${rel}`);
  }
  if (dest === resolvedRoot) {
    throw new Error(`远端清单路径指向根目录：${rel}`);
  }
  return dest;
}

async function downloadFile(url, dest, expectedSha256 = null) {
  await fs.mkdir(path.dirname(dest), { recursive: true });
  try {
    const stat = await fs.stat(dest);
    if (stat.size > 0) {
      if (!expectedSha256) return false;
      const existing = await fs.readFile(dest);
      if (sha256Hex(existing) === expectedSha256) return false;
      throw new Error(
        `本地文件校验和不一致：${dest}（若 Live2D 官网已升级 Cubism Core，请核验后更新 scripts/setup-live2d-assets.mjs 中的 CORE_SHA256，或删除该文件重试）`,
      );
    }
  } catch (err) {
    // 仅 ENOENT（文件不存在）继续下载，其余错误（含校验和不一致）直接抛出
    if (err?.code !== "ENOENT") throw err;
  }
  const resp = await fetch(url, { signal: globalThis.AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  if (!resp.ok) {
    throw new Error(`下载失败 ${resp.status} ${resp.statusText}: ${url}`);
  }
  const buf = Buffer.from(await resp.arrayBuffer());
  if (expectedSha256) {
    const actual = sha256Hex(buf);
    if (actual !== expectedSha256) {
      throw new Error(
        `SHA-256 校验失败（${url}）：期望 ${expectedSha256}，实际 ${actual}（若官方已发布新版 Cubism Core，请核验来源后更新 CORE_SHA256）`,
      );
    }
  }
  const tmpDest = `${dest}.tmp.${process.pid}.${Date.now()}`;
  try {
    await fs.writeFile(tmpDest, buf);
    await fs.rename(tmpDest, dest);
  } catch (err) {
    await fs.rm(tmpDest, { force: true }).catch(() => undefined);
    throw err;
  }
  return true;
}

function collectModelFiles(manifest) {
  const refs = manifest.FileReferences ?? {};
  const files = new Set();
  if (refs.Moc) files.add(refs.Moc);
  if (refs.Physics) files.add(refs.Physics);
  if (refs.Pose) files.add(refs.Pose);
  if (refs.UserData) files.add(refs.UserData);
  if (refs.DisplayInfo) files.add(refs.DisplayInfo);
  for (const tex of refs.Textures ?? []) files.add(tex);
  for (const exp of refs.Expressions ?? []) {
    if (exp?.File) files.add(exp.File);
  }
  for (const group of Object.values(refs.Motions ?? {})) {
    if (!Array.isArray(group)) continue;
    for (const item of group) {
      if (item?.File) files.add(item.File);
      if (item?.Sound) files.add(item.Sound);
    }
  }
  return [...files];
}

async function downloadModel(modelName) {
  const modelRoot = resolveSafeDest(OUT_DIR, modelName);
  const manifestRel = `${modelName}.model3.json`;
  const manifestUrl = `${CDN_BASE}/${modelName}/${manifestRel}`;
  const manifestPath = resolveSafeDest(modelRoot, manifestRel);
  await downloadFile(manifestUrl, manifestPath);
  const manifest = JSON.parse(await fs.readFile(manifestPath, "utf8"));
  const files = collectModelFiles(manifest);
  let downloaded = 0;
  for (const rel of files) {
    const dest = resolveSafeDest(modelRoot, rel);
    const normalizedRel = rel.replace(/\\/g, "/");
    const url = `${CDN_BASE}/${modelName}/${normalizedRel}`;
    const created = await downloadFile(url, dest);
    if (created) downloaded += 1;
  }
  console.log(`[live2d-assets] ${modelName}: 共 ${files.length} 个资源（新下载 ${downloaded}）`);
}

async function main() {
  const coreCreated = await downloadFile(
    CORE_URL,
    path.join(OUT_DIR, "live2dcubismcore.min.js"),
    CORE_SHA256,
  );
  console.log(
    `[live2d-assets] live2dcubismcore.min.js: ${coreCreated ? "已下载" : "已存在（跳过）"}`,
  );
  await downloadModel("Hiyori");
  await downloadModel("Mao");
}

main().catch((err) => {
  console.error("[live2d-assets] 准备失败：", err);
  process.exit(1);
});
