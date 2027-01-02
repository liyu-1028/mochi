# Monorepo 结构规范

> 工具链：pnpm workspaces + uv + Cargo（Tauri v2）

## 1. 技术栈基线

| 层            | 选型                                    | 版本基线                                                       |
| ------------- | --------------------------------------- | -------------------------------------------------------------- |
| 桌面壳        | Tauri v2（Rust）                        | tauri ^2 · Rust 1.97.1（`rust-toolchain.toml` 固定）           |
| 前端与渲染    | React 19 + TypeScript + Vite + PixiJS 7 | Live2D Cubism 4/5 · Node 20.x（`.nvmrc` 固定）                 |
| 后端 sidecar  | Python + FastAPI + Agno                 | Python 3.12（`server/.python-version` 固定；允许 ≥3.11,<3.14） |
| JS 包管理     | pnpm workspaces                         | pnpm 10.8.1（`packageManager` 字段固定）                       |
| Python 包管理 | uv                                      | ≥0.12（CI 固定 0.12.1）                                        |

## 2. 目录结构

```text
mochi/
├── apps/
│   └── desktop/                # @mochi/desktop —— Tauri 桌面壳与 React 前端
│       ├── src/                # React UI、Live2D 舞台、具身状态与环境感知内核
│       ├── src-tauri/          # Rust 壳（托盘、窗口、鼠标穿透、sidecar 生命周期、原生状态采样）
│       ├── index.html
│       ├── vite.config.ts
│       └── package.json
├── packages/
│   └── protocol/               # @mochi/protocol —— 事件协议 TS 事实源 + 黄金样例
├── server/                     # mochi-server —— Python Agno sidecar（uv 工程）
│   ├── src/mochi_server/       # FastAPI、Agno Agent/MemoryManager、模型与语音适配、配置/皮肤管理
│   ├── tests/
│   ├── config.example.toml
│   └── pyproject.toml
├── assets/                     # 应用图标与资产许可说明（见 LICENSE-ASSETS.md）
├── docs/                       # 面向贡献者的协议与工程规范
│   ├── images/                 # README 展示素材
│   ├── protocol/               # Agent 事件协议规范
│   └── specs/                  # 工程、配置、代码风格与皮肤清单规范
├── scripts/                    # 启动、Live2D 资产拉取、sidecar 打包与构建脚本
├── .husky/                     # Git 钩子（commit-msg / pre-commit）
├── eslint.config.js            # 根级 ESLint flat config
├── commitlint.config.js
├── pnpm-workspace.yaml
└── package.json                # 根脚本 + lint-staged 配置
```

## 3. 工作区职责与依赖规则

1. `packages/protocol` 是**前端侧协议唯一事实源**，只能被依赖、不得依赖任何内部包。
2. `apps/desktop` 通过 `workspace:*` 依赖 `@mochi/protocol`；事件类型一律从协议包导入，禁止在业务代码中散落事件名字符串字面量。
3. `server/` 与 pnpm workspace **互相独立**（两套工具链并行，CI 中分别执行）。
4. Live2D Cubism Core 运行时与官方样板角色由 `scripts/setup-live2d-assets.mjs` 拉取并校验 SHA-256，保存在 `.gitignore` 覆盖的 `apps/desktop/public/live2d/`，不入源码仓。

## 4. 协议双端一致性规则

`packages/protocol/src/index.ts`（TS）与 `server/src/mochi_server/events.py`（Python）为人工镜像。约束：

- 任何协议变更必须**同一提交**内同时修改两侧 + 协议文档（commit scope 用 `protocol`）。
- 黄金样例 `packages/protocol/testdata/*.jsonl` 作为双端解析测试的共享夹具（Python 侧 pytest 逐行解析、TS 侧 vitest 类型校验）。

## 5. 常用命令

| 命令                   | 说明                                               |
| ---------------------- | -------------------------------------------------- |
| `pnpm install`         | 安装 JS 依赖并激活 husky 钩子                      |
| `pnpm assets:live2d`   | 拉取并校验本地 Live2D Cubism Core 与样板模型       |
| `pnpm dev`             | 启动 Tauri 桌面应用（开发模式）                    |
| `pnpm dev:web`         | 仅启动前端 Vite（浏览器调试 UI）                   |
| `pnpm dev:server`      | 启动 Python sidecar（uvicorn --reload，端口 8199） |
| `pnpm test`            | 运行前端、协议与服务端全量测试                     |
| `pnpm lint`            | ESLint + Ruff 检查                                 |
| `pnpm format`          | Prettier + Ruff format                             |
| `pnpm typecheck`       | 全工作区 `tsc --noEmit`                            |
| `cd server && uv sync` | 安装 Python 依赖                                   |

## 6. Rust / 桌面壳约定

- Rust 代码风格遵循 `cargo fmt` 默认规则，CI 运行 `cargo clippy --locked --all-targets -- -D warnings`。
- Release profile 已配置体积优化（`lto`、`opt-level = "s"`、`strip`），勿随意回退。
- Tauri capabilities 遵循最小权限原则，新增插件必须在 `capabilities/default.json` 显式授权。

## 7. sidecar 分发策略

- 开发模式：`uv run` 直接跑源码（`lib.rs` dev 分支自动拉起）。
- 发布模式：**PyInstaller onedir + noarchive**，由 `scripts/package-sidecar.sh` 构建并经 `bundle.resources` 打进安装包（`$RESOURCE/sidecar/`），Rust 侧 `sidecar.rs` 负责拉起、端口发现、监督重启与状态广播。
- 发布链路约束：PyInstaller 不支持交叉编译，各平台在 `.github/workflows/release.yml` 对应原生 runner 现机构建。

## 8. 版本与依赖可复现政策

- 应用版本（`apps/desktop/src-tauri/tauri.conf.json`、`Cargo.toml`、`Cargo.lock`）遵循 SemVer，发布前统一对齐。
- **协议版本**（`PROTOCOL_VERSION`）与 **skin.json manifest 版本**独立演进，不与应用版本绑定。
- **依赖可复现**：三端锁文件（`pnpm-lock.yaml` / `server/uv.lock` / `apps/desktop/src-tauri/Cargo.lock`）必须入库；CI 一律 frozen / locked 安装。
- **工具链固定**：Node 由 `.nvmrc`、pnpm 由 `packageManager`、Rust 由 `rust-toolchain.toml`、Python 由 `server/.python-version`、uv 由 CI `setup-uv.version` 固定。升级任一项时同步更新对应文件与 CI 工作流。
