/**
 * setup-live2d-assets.mjs —— 拉取本地开发期 Live2D Cubism Core 与官方免费样板模型（Hiyori / Mao）。
 *
 * 合规说明：
 * - Live2D Cubism Core 为专有闭源运行时，严禁提交进 Git 仓库；
 * - 所有下载产物均落在 `.gitignore` 覆盖的 `apps/desktop/public/live2d/`；
 * - 样板模型遵循 Live2D Free Material License Agreement（个人与年营收 < 1,000 万日元开发者可免费开发/测试使用）。
 */
import console from "node:console";
import fs from "node:fs/promises";
import path from "node:path";
import process from "node:process";

const ROOT = path.resolve(process.cwd());
const OUT_DIR = path.join(ROOT, "apps/desktop/public/live2d");
const CORE_URL = "https://cubism.live2d.com/sdk-web/cubismcore/live2dcubismcore.min.js";
const CDN_BASE = "https://cdn.jsdelivr.net/gh/Live2D/CubismWebSamples@master/Samples/Resources";

async function downloadFile(url, dest) {
  await fs.mkdir(path.dirname(dest), { recursive: true });
  try {
    const stat = await fs.stat(dest);
    if (stat.size > 0) return false;
  } catch {
    // 文件不存在，继续下载
  }
  const resp = await fetch(url);
  if (!resp.ok) {
    throw new Error(`下载失败 ${resp.status} ${resp.statusText}: ${url}`);
  }
  const buf = Buffer.from(await resp.arrayBuffer());
  await fs.writeFile(dest, buf);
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
  const manifestRel = `${modelName}/${modelName}.model3.json`;
  const manifestUrl = `${CDN_BASE}/${manifestRel}`;
  const manifestPath = path.join(OUT_DIR, manifestRel);
  await downloadFile(manifestUrl, manifestPath);
  const manifest = JSON.parse(await fs.readFile(manifestPath, "utf8"));
  const files = collectModelFiles(manifest);
  let downloaded = 0;
  for (const rel of files) {
    const url = `${CDN_BASE}/${modelName}/${rel}`;
    const dest = path.join(OUT_DIR, modelName, rel);
    const created = await downloadFile(url, dest);
    if (created) downloaded += 1;
  }
  console.log(`[live2d-assets] ${modelName}: 共 ${files.length} 个资源（新下载 ${downloaded}）`);
}

async function main() {
  const coreCreated = await downloadFile(CORE_URL, path.join(OUT_DIR, "live2dcubismcore.min.js"));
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
