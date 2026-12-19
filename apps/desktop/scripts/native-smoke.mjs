import { Buffer } from "node:buffer";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { arch, cpus, homedir, release, totalmem } from "node:os";
import { join, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath, URL } from "node:url";
import { createServer } from "vite";

const desktop = fileURLToPath(new URL("../", import.meta.url));
const root = resolve(desktop, "../..");
const tauri = join(desktop, "src-tauri");
const windows = process.platform === "win32";
const out = resolve(process.env.MOCHI_LAB_OUT || join(root, "lab-results", String(Date.now())));
const report = {
  started: new Date().toISOString(),
  platform: process.platform,
  arch: arch(),
  os: release(),
  cpu: cpus()[0]?.model,
  ramGiB: Math.round(totalmem() / 2 ** 30),
  node: process.version,
  steps: [],
};
mkdirSync(out, { recursive: true });
if (existsSync(join(out, "report.json"))) throw new Error("Use a fresh MOCHI_LAB_OUT");
const log = (line) => {
  const clean = String(line).replaceAll(homedir(), "~");
  appendFileSync(join(out, "run.log"), clean);
  process.stdout.write(clean);
};
const env = { ...process.env, MOCHI_PROBE_DIR: out };
async function step(name, action) {
  const started = Date.now();
  const result = { name, ok: false };
  report.steps.push(result);
  log("\n== " + name + " ==\n");
  try {
    await action();
    result.ok = true;
  } catch (error) {
    result.error = String(error.message).replaceAll(homedir(), "~");
    log(result.error + "\n");
  }
  result.ms = Date.now() - started;
  return result.ok;
}

function execute(program, args, cwd = root) {
  return new Promise((accept, reject) => {
    const child = spawn(program, args, {
      cwd,
      env,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    for (const stream of [child.stdout, child.stderr]) {
      stream.setEncoding("utf8");
      stream.on("data", log);
    }
    child.on("error", reject);
    child.on("close", (code) =>
      code === 0 ? accept() : reject(new Error(program + " exit " + code)),
    );
  });
}

async function native() {
  const server = await createServer({
    root: desktop,
    configFile: join(desktop, "vite.config.ts"),
    server: { host: "localhost", port: 1420, strictPort: true, hmr: false },
  });
  try {
    await server.listen();
    const binary = join(
      resolve(tauri, env.CARGO_TARGET_DIR || "target"),
      "debug/examples",
      windows ? "focus_smoke.exe" : "focus_smoke",
    );
    await execute(binary, [], tauri);
    const nativeReport = JSON.parse(readFileSync(join(out, "native.json"), "utf8"));
    if (
      !nativeReport.ok ||
      !nativeReport.detail.inside ||
      !nativeReport.detail.frames ||
      !nativeReport.detail.render?.fps
    )
      throw new Error("Missing movement or render evidence");
    if (
      process.platform === "darwin" &&
      (!nativeReport.detail.perch || nativeReport.detail.render.frames.idle.bottomGap > 2)
    )
      throw new Error("Expected character feet on the test window");
    const hashes = new Set(
      ["idle", "pose", "nap"].map((label) => {
        const png = readFileSync(join(out, label + ".png"));
        if (!png.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex")))
          throw new Error("Invalid " + label);
        return createHash("sha256").update(png).digest("hex");
      }),
    );
    if (hashes.size !== 3) throw new Error("Reused image across poses");
  } finally {
    await server.close();
  }
}

const cargo = (...args) => execute("cargo", [...args, "--locked"], tauri);
try {
  const built = await step("probe-build", () => cargo("build", "--example", "focus_smoke"));
  if (built) await step("native-webview", native);
} catch (error) {
  report.steps.push({ name: "runner", ok: false });
  log(String(error));
} finally {
  report.ok = report.steps.length > 0 && report.steps.every((step) => step.ok);
  report.finished = new Date().toISOString();
  writeFileSync(join(out, "report.json"), JSON.stringify(report, null, 2));
  log(report.ok ? "PASS\n" : "FAIL: see report.json and run.log\n");
  process.exitCode = report.ok ? 0 : 1;
}
