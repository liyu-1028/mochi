import { cpSync, existsSync, readFileSync, statSync } from "node:fs";
import { extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

const DEFAULT_SKIN_DIR = fileURLToPath(new URL("../../assets/skins/mochi-vrm", import.meta.url));
const DEFAULT_SKIN_URL = "/skins/mochi-vrm/";
const DANCE_DIR = resolve(
  fileURLToPath(new URL("../../assets/prototypes/vrm-dance", import.meta.url)),
);

/** 评估素材仅提供给开发服务器；不拷入正式发行包。 */
function dancePrototypeAssets(): Plugin {
  return {
    name: "mochi:dance-prototype-assets",
    apply: "serve",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const path = req.url?.split("?")[0];
        const name =
          path === "/prototype-assets/sample.vrm"
            ? "sample.vrm"
            : path === "/prototype-assets/samba.fbx"
              ? "samba.fbx"
              : null;
        if (!name) return next();
        const file = join(DANCE_DIR, name);
        if (!existsSync(file)) {
          res.statusCode = 404;
          return res.end("Run pnpm dev:dance to download prototype assets.");
        }
        res.setHeader("content-type", "application/octet-stream");
        res.end(readFileSync(file));
      });
    },
  };
}

const CONTENT_TYPES: Record<string, string> = {
  ".json": "application/json",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".webp": "image/webp",
};

/**
 * 把仓库根 assets/skins/（许可隔离区，见 assets/README.md）以 /skins/* 提供给前端：
 * dev 走中间件直读，build 时整体拷入产物（Tauri 打包随包分发）。
 */
function skinAssets(): Plugin {
  let outDir = "";
  return {
    name: "mochi:skin-assets",
    configResolved(config) {
      outDir = config.build.outDir;
    },
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const url = req.url ?? "";
        if (!url.startsWith(DEFAULT_SKIN_URL)) return next();
        const rel = decodeURIComponent(url.slice(DEFAULT_SKIN_URL.length).split("?")[0]);
        const file = resolve(DEFAULT_SKIN_DIR, rel);
        if (
          !file.startsWith(DEFAULT_SKIN_DIR + sep) ||
          !existsSync(file) ||
          !statSync(file).isFile()
        ) {
          return next();
        }
        res.setHeader("content-type", CONTENT_TYPES[extname(file)] ?? "application/octet-stream");
        res.end(readFileSync(file));
      });
    },
    writeBundle() {
      if (existsSync(DEFAULT_SKIN_DIR)) {
        cpSync(DEFAULT_SKIN_DIR, join(outDir, DEFAULT_SKIN_URL), {
          recursive: true,
          filter: (source) => !source.endsWith(".DS_Store"),
        });
      }
    },
  };
}

// Tauri 开发模式固定端口；envPrefix 保留 TAURI_ENV_* 供 Rust 侧构建判断
export default defineConfig({
  plugins: [react(), skinAssets(), dancePrototypeAssets()],
  publicDir: "static",
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
  },
  envPrefix: ["VITE_", "TAURI_ENV_*"],
  build: {
    // Tauri 目标基于 Chromium/WebKit，可用较新语法
    target: "es2022",
    sourcemap: !!process.env.TAURI_ENV_DEBUG,
    chunkSizeWarningLimit: 1000,
  },
});
