import { cpSync, existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

const LIVE2D_LOCAL_DIR = resolve(fileURLToPath(new URL("./public/live2d", import.meta.url)));
const LIVE2D_URL = "/live2d/";

const CONTENT_TYPES: Record<string, string> = {
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".webp": "image/webp",
  ".wav": "audio/wav",
};

/**
 * 把 .gitignore 覆盖的本地 Live2D 运行时与样板模型（public/live2d/）映射到 /live2d/*：
 * 既遵守 Live2D Cubism Core 专有文件不入库规范，又避免与 publicDir="static" 冲突。
 */
function live2dLocalAssets(): Plugin {
  let outDir = "";
  return {
    name: "mochi:live2d-local-assets",
    configResolved(config) {
      outDir = resolve(config.root, config.build.outDir);
    },
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const url = req.url ?? "";
        if (!url.startsWith(LIVE2D_URL)) return next();
        let rel = "";
        try {
          rel = decodeURIComponent(url.slice(LIVE2D_URL.length).split("?")[0]);
        } catch {
          res.statusCode = 400;
          return res.end("Malformed Live2D asset URL");
        }
        const file = resolve(LIVE2D_LOCAL_DIR, rel);
        if (
          !file.startsWith(LIVE2D_LOCAL_DIR + sep) ||
          !existsSync(file) ||
          !statSync(file).isFile()
        ) {
          res.statusCode = 404;
          return res.end("Live2D local asset not found. Run pnpm assets:live2d.");
        }
        // 解析符号链接真实路径，防止 public/live2d 内 symlink 越权读取外部文件
        const realRoot = realpathSync(LIVE2D_LOCAL_DIR);
        const realFile = realpathSync(file);
        if (!realFile.startsWith(realRoot + sep)) {
          res.statusCode = 403;
          return res.end("Forbidden Live2D asset path");
        }
        res.setHeader(
          "content-type",
          CONTENT_TYPES[extname(realFile).toLowerCase()] ?? "application/octet-stream",
        );
        res.end(readFileSync(realFile));
      });
    },
    writeBundle() {
      if (existsSync(LIVE2D_LOCAL_DIR)) {
        cpSync(LIVE2D_LOCAL_DIR, join(outDir, LIVE2D_URL), {
          recursive: true,
          filter: (source) => !source.endsWith(".DS_Store"),
        });
      }
    },
  };
}

// Tauri 开发模式固定端口；envPrefix 保留 TAURI_ENV_* 供 Rust 侧构建判断
export default defineConfig({
  plugins: [react(), live2dLocalAssets()],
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
