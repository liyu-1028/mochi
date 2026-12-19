#!/usr/bin/env node
// 无头冒烟（ADR-0010 教训④ 方法论）：CDP 驱动系统 Chrome（SwiftShader 软件
// WebGL），等待 VRM 舞台就绪打点，截图落盘。观测判据：
//   [mochi] character-ready(vrm) +ms —— 舞台就绪（模型/stance/循环全通）
//   [VrmStage] 模型加载失败 —— 降级路径
// 用法（前置：sidecar 8199 与 vite 1420 已运行）：
//   node --experimental-websocket scripts/vrm-smoke.mjs [url] [--out xxx.png]
//   [--cue <actionId>]：就绪后经 sidecar /dev/cue 广播 body 动作，验证
//   调度→解析→（资产）加载→播放全链路（如 dance 走 Mixamo 重定向）。
import { spawn } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { URL } from "node:url";

const args = process.argv.slice(2);
const url = args.find((a) => !a.startsWith("--")) ?? "http://localhost:1420/";
const out = args[args.indexOf("--out") + 1] ?? "vrm-smoke.png";
const CHROME =
  process.env.CHROME_BIN ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const PORT = 9777;

const chrome = spawn(
  CHROME,
  [
    "--headless=new",
    "--disable-gpu",
    "--use-angle=swiftshader",
    "--enable-unsafe-swiftshader",
    `--remote-debugging-port=${PORT}`,
    "--no-first-run",
    "about:blank",
  ],
  { stdio: "ignore" },
);

const exit = async (code, message) => {
  console.log(message);
  chrome.kill();
  process.exit(code);
};

try {
  // 等 DevTools 端点就绪
  let version = null;
  for (let i = 0; i < 40; i += 1) {
    try {
      version = await (await fetch(`http://127.0.0.1:${PORT}/json/version`)).json();
      break;
    } catch {
      await delay(250);
    }
  }
  if (!version) await exit(1, "[smoke] DevTools 端点未就绪");

  const { webSocketDebuggerUrl } = version;
  const ws = new globalThis.WebSocket(webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = reject;
  });

  let seq = 0;
  const pending = new Map();
  const events = [];
  const send = (method, params = {}, sessionId) =>
    new Promise((resolve, reject) => {
      const id = ++seq;
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
    });

  const logs = [];
  ws.onmessage = (message) => {
    const data = JSON.parse(message.data);
    if (data.id && pending.has(data.id)) {
      const { resolve, reject } = pending.get(data.id);
      pending.delete(data.id);
      if (data.error) reject(new Error(data.error.message));
      else resolve(data.result);
      return;
    }
    if (data.method === "Runtime.consoleAPICalled") {
      const text = data.params.args.map((a) => a.value ?? a.description ?? "").join(" ");
      logs.push(text);
      if (/character-ready|加载失败|error/i.test(text)) events.push(text);
    }
    if (data.method === "Runtime.exceptionThrown") {
      const detail = data.params.exceptionDetails;
      logs.push(`EXCEPTION: ${detail.text} ${detail.exception?.description ?? ""}`);
      events.push(logs[logs.length - 1]);
    }
  };

  const { targetId } = await send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
  await send("Runtime.enable", {}, sessionId);
  await send("Page.enable", {}, sessionId);
  if (args.includes("--night") || args.includes("--day")) {
    const desiredHour = args.includes("--night") ? 2 : 13;
    const offset = ((new Date().getUTCHours() - desiredHour + 36) % 24) - 12;
    const timezoneId = "Etc/GMT" + (offset > 0 ? "+" : "") + offset;
    await send("Emulation.setTimezoneOverride", { timezoneId }, sessionId);
  }
  if (args.includes("--no-motions")) {
    await send(
      "Page.addScriptToEvaluateOnNewDocument",
      {
        source: `const fetchMotionFixture = window.fetch.bind(window);
        window.fetch = (input, init) => {
          if (typeof input === "string" && new URL(input, location.href).pathname === "/motions") {
            return Promise.resolve(Response.json([]));
          }
          return fetchMotionFixture(input, init);
        };`,
      },
      sessionId,
    );
  }
  await send("Page.navigate", { url }, sessionId);

  // 等就绪打点（模型 10.7MB + SwiftShader 解码，headless 下宽限 60s）
  let readyLog = null;
  for (let i = 0; i < 120 && !readyLog; i += 1) {
    await delay(500);
    readyLog = logs.find((l) => l.includes("character-ready(vrm)")) ?? null;
  }

  // cue 冒烟：广播 body 动作，收 [director] accept + 后续无加载错误。
  // 稳定期：页面 WS 注册与业务握手完成后再广播（就绪打点只代表模型加载完）
  const cueAction = args.includes("--cue") ? args[args.indexOf("--cue") + 1] : null;
  const cueDelayMs = Number(args[args.indexOf("--cue-delay") + 1] ?? 15000);
  if (cueAction && readyLog) {
    if (cueDelayMs > 0) await delay(cueDelayMs);
    const resp = await fetch("http://127.0.0.1:8199/dev/cue", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ channel: "body", actionId: cueAction }),
    }).catch((err) => ({ ok: false, status: err.message }));
    let respBody = {};
    try {
      respBody = await resp.json();
    } catch {
      /* 非 JSON */
    }
    logs.push(`[smoke] /dev/cue ${cueAction} -> ${resp.status} ${JSON.stringify(respBody)}`);
    await delay(8000); // dance.fbx 3.7MB 加载 + 重定向 + 播放头
    // 观测钩子断言（dev 构建）：__mochiDirector.lastPlayMotion 由 VrmStage 写入
    const evalRes = await send(
      "Runtime.evaluate",
      {
        expression: "JSON.stringify(window.__mochiDirector?.lastPlayMotion ?? null)",
        returnByValue: true,
      },
      sessionId,
    );
    logs.push(`[smoke] lastPlayMotion = ${evalRes.result.value}`);
  }

  if (args.includes("--pose") && readyLog) {
    const zones = await send(
      "Runtime.evaluate",
      {
        expression: `(() => {
          const rect = document.querySelector(".character-stage canvas").getBoundingClientRect();
          const counts = {};
          for (let pixel = 0; pixel < rect.height; pixel += 5) {
            const zone = window.__mochiDirector.hitZone(rect.left + rect.width / 2, rect.top + pixel);
            if (zone) counts[zone] = (counts[zone] ?? 0) + 1;
          }
          return counts;
        })()`,
        returnByValue: true,
      },
      sessionId,
    );
    const counts = zones.result.value;
    console.log("[smoke] touch zones", counts);
    if (!counts?.Head || !counts.Face || !counts.Body) await exit(1, "[smoke] 分区命中不完整");
    const fixture = new URL("../packages/protocol/testdata/character-cue.json", import.meta.url);
    const { pose } = JSON.parse(readFileSync(fixture, "utf8"));
    const result = await send(
      "Runtime.evaluate",
      { expression: `window.__mochiDirector.previewPose(${JSON.stringify(pose)})` },
      sessionId,
    );
    if (result.exceptionDetails) await exit(1, "[smoke] pose 预览入口不可用");
    await delay(pose.durationMs / 2);
    const status = await send(
      "Runtime.evaluate",
      { expression: "window.__mochiDirector.lastPlayMotion?.group", returnByValue: true },
      sessionId,
    );
    if (status.result.value !== "reply_pose") await exit(1, "[smoke] pose 未进入动作调度");
    logs.push("[smoke] pose accepted");
  }

  if (args.includes("--autonomy") && readyLog) {
    let brain;
    for (let attempt = 0; attempt < 180; attempt++) {
      await delay(250);
      const state = await send(
        "Runtime.evaluate",
        { expression: "window.__mochiBrain", returnByValue: true },
        sessionId,
      );
      brain = state.result.value;
      if (brain && brain.goal !== "quiet") break;
    }
    console.log("[smoke] autonomy", brain);
    if (args.includes("--night") && brain?.goal !== "nap")
      await exit(1, "[smoke] 深夜没有进入打盹");
    if (args.includes("--day") && args.includes("--no-motions") && brain?.goal !== "observe")
      await exit(1, "[smoke] 无动作库时未进入观察");
    if (!brain || brain.goal === "quiet" || brain.goal === "roam" || brain.goal === "welcome")
      await exit(1, "[smoke] 未观察到预期的本地决策");
    const drives = ["energy", "curiosity", "social", "focusShield"];
    if (!drives.every((key) => brain.needs[key] >= 0 && brain.needs[key] <= 100))
      await exit(1, "[smoke] 内驱力越界");
    await delay(750);
    const action = await send(
      "Runtime.evaluate",
      { expression: "window.__mochiDirector.lastPlayMotion?.group", returnByValue: true },
      sessionId,
    );
    if (
      brain.goal !== "nap" &&
      (!action.result.value ||
        (brain.goal !== "play" && action.result.value !== `autonomy_${brain.goal}`))
    )
      await exit(1, "[smoke] 自主动作未进入舞台");
  }
  if (args.includes("--focus") && readyLog) {
    const response = await send(
      "Runtime.evaluate",
      {
        expression: `(async () => {
          const loaded = performance.getEntriesByType("resource").find(
            entry => new URL(entry.name).pathname === "/src/brain/focusGuard.ts",
          );
          if (!loaded) throw new Error("focusGuard was not loaded by the stage");
          const { focusGuard, startFocusMonitor } = await import(loaded.name);
          const stop = startFocusMonitor(
            { fullscreen: true, typing: false, meeting: false },
            async (flags) => ({ fullscreen: flags.fullscreen, typing: null, meeting: null, protected: false }),
            (state) => focusGuard.setState(state),
          );
          await new Promise(resolve => setTimeout(resolve, 1350));
          const { goal, needs } = window.__mochiBrain;
          const focused = focusGuard.getState().active;
          stop();
          return { focused, goal, shield: needs.focusShield, revoked: !focusGuard.getState().active };
        })()`,
        returnByValue: true,
        awaitPromise: true,
      },
      sessionId,
    );
    const result = response.result.value;
    console.log("[smoke] focus", result ?? response.exceptionDetails?.text);
    if (!result?.focused || result.goal !== "quiet" || result.shield !== 100 || !result.revoked)
      await exit(1, "[smoke] 专注进入或撤权未生效");
    logs.push("[smoke] focus enter and revoke accepted");
  }
  if (args.includes("--area-preview") && readyLog) {
    const settingsUrl = new URL("?panel=settings", url);
    await send(
      "Emulation.setDeviceMetricsOverride",
      { width: 860, height: 750, deviceScaleFactor: 1, mobile: false },
      sessionId,
    );
    await send("Page.navigate", { url: settingsUrl.href }, sessionId);
    await delay(1200);
    const preview = await send(
      "Runtime.evaluate",
      {
        expression: `(async () => {
        const section = document.querySelector(".autonomy");
        const [enabled, , roam] = section.querySelectorAll('input[type="checkbox"]');
        const render = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        if (!enabled.checked) enabled.click();
        await render();
        if (!roam.checked) roam.click();
        await render();
        const fields = section.querySelectorAll('input[type="number"]');
        const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
        const change = (index, value) => {
          setValue.call(fields[index], String(value));
          fields[index].dispatchEvent(new Event("input", { bubbles: true }));
        };
        change(0, 100);
        await render();
        const save = section.querySelector(".btn--primary");
        if (!save.disabled) return false;
        [30, 100, 20, 95].forEach((value, index) => change(index, value));
        await render();
        section.scrollIntoView({block: "center"});
        return !save.disabled && section.querySelector(".autonomy__monitor > div")?.style.left === "30%";
      })()`,
        awaitPromise: true,
        returnByValue: true,
      },
      sessionId,
    );
    if (!preview.result.value) await exit(1, "[smoke] 活动范围预览或边界校验失败");
    await delay(300);
    const monitor = await send(
      "Runtime.evaluate",
      {
        expression: 'document.querySelector(".autonomy__monitor").getBoundingClientRect().toJSON()',
        returnByValue: true,
      },
      sessionId,
    );
    const rect = monitor.result.value;
    for (const [type, horizontal, vertical] of [
      ["mousePressed", 0.95, 0.94],
      ["mouseMoved", 0.22, 0.12],
      ["mouseReleased", 0.22, 0.12],
    ]) {
      await send(
        "Input.dispatchMouseEvent",
        {
          type,
          button: "left",
          buttons: type === "mouseReleased" ? 0 : 1,
          clickCount: 1,
          x: rect.left + horizontal * rect.width,
          y: rect.top + vertical * rect.height,
        },
        sessionId,
      );
    }
    await delay(150);
    const bounds = await send(
      "Runtime.evaluate",
      {
        expression:
          'Array.from(document.querySelectorAll(".autonomy__bounds input"), field => field.valueAsNumber)',
        returnByValue: true,
      },
      sessionId,
    );
    if (
      ![22, 95, 12, 94].every((value, index) => Math.abs(value - bounds.result.value[index]) <= 1)
    )
      await exit(1, "[smoke] 反向拖选未更新四条边界");
  }
  const shot = await send(
    "Page.captureScreenshot",
    { format: "png", captureBeyondViewport: false },
    sessionId,
  );
  writeFileSync(out, Buffer.from(shot.data, "base64"));
  if (args.includes("--autonomy") && !args.includes("--area-preview") && readyLog) {
    await send(
      "Input.dispatchMouseEvent",
      { type: "mousePressed", button: "left", x: 1, y: 1, clickCount: 1 },
      sessionId,
    );
    await send(
      "Input.dispatchMouseEvent",
      { type: "mouseReleased", button: "left", x: 1, y: 1, clickCount: 1 },
      sessionId,
    );
    await delay(1300);
    const state = await send(
      "Runtime.evaluate",
      { expression: "window.__mochiBrain?.goal", returnByValue: true },
      sessionId,
    );
    if (state.result.value !== "quiet") await exit(1, "[smoke] 点击后未切回安静待机");
  }
  const failed = logs.find((l) => l.includes("加载失败"));

  console.log("---- console 摘要 ----");
  for (const l of logs.filter(
    (l) =>
      l.startsWith("[mochi]") ||
      l.includes("EXCEPTION") ||
      l.startsWith("[smoke]") ||
      l.includes("[director]") ||
      l.includes("[locomotion]"),
  )) {
    console.log(" ", l.slice(0, 160));
  }
  const cueAccepted = logs.find((l) => l.startsWith("[smoke] lastPlayMotion = {"));
  const loadError = logs.find((l) => l.includes("加载失败") || l.includes("EXCEPTION"));
  if (readyLog && !loadError) {
    console.log(
      `[smoke] PASS ${readyLog}；截图 ${out}` +
        (cueAction
          ? `；cue=${cueAction} ${cueAccepted ? "已受理" : "未受理（查 sidecar /dev/cue）"}`
          : ""),
    );
    await chrome.kill();
    process.exit(0);
  }
  if (failed) {
    console.log(`[smoke] FAIL 走降级路径：${failed}`);
    await chrome.kill();
    process.exit(1);
  }
  console.log("[smoke] FAIL 60s 内未见就绪打点（无降级日志——加载悬挂或日志缺失）");
  await chrome.kill();
  process.exit(1);
} catch (error) {
  await exit(1, `[smoke] 异常：${error.message}`);
}
