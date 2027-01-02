# 贡献指南（Contributing to Mochi）

感谢你关注并愿意参与 **团子 Mochi** 的建设！无论是报告问题、改进文档、制作 Live2D 角色指南，还是提交新功能与 Bug 修复，我们都非常欢迎。

## 1. 参与方式

- **反馈问题与建议**：在 [GitHub Issues](https://github.com/liyu-1028/mochi/issues) 提交 Bug 报告或功能建议。报告 Bug 时请尽量附上操作系统版本、应用版本、复现步骤以及脱敏后的日志（可在应用「设置 → 通用」导出一键脱敏诊断包）。
- **贡献代码与文档**：Fork 本仓库，从 `main` 拉出短生命周期分支完成改动并提交 Pull Request。较大规模的功能改动建议先开 Issue 讨论方案，避免返工。

## 2. 项目结构速览

```text
mochi/
├── apps/desktop/          # @mochi/desktop —— Tauri v2 (Rust) + React 19 + PixiJS 7 + Live2D 前端
│   ├── src/               # UI、Live2D 舞台、生命微动内核、环境感知与 WebSocket 客户端
│   └── src-tauri/         # Rust 桌面壳（透明窗口、鼠标穿透、托盘、sidecar 监管、原生状态采样）
├── packages/protocol/     # @mochi/protocol —— 前后端事件协议 v0.1 TypeScript 事实源与黄金测试样例
├── server/                # mochi-server —— Python FastAPI + Agno sidecar（uv 独立工程）
├── scripts/               # 启动、Live2D 资产拉取与 sidecar 打包脚本
└── docs/                  # 面向贡献者的协议与工程规范
```

详细目录职责与依赖边界见 [Monorepo 结构规范](docs/specs/monorepo-structure.md)。

## 3. 本地开发环境准备

### 工具链基线

| 工具    | 版本要求                                              |
| ------- | ----------------------------------------------------- |
| Node.js | 20.x（见 `.nvmrc`）                                   |
| pnpm    | 10.8.1（见根目录 `package.json` 的 `packageManager`） |
| Rust    | 1.97.1（见 `rust-toolchain.toml`）                    |
| uv      | ≥ 0.12（CI 固定 `0.12.1`）                            |
| Python  | 3.12（见 `server/.python-version`，由 `uv` 自动托管） |

### 初始化与启动

```bash
# 1. 安装前端依赖并激活 husky 提交钩子
pnpm install

# 2. 拉取本地 Live2D Cubism Core 运行时与样板模型（自动校验 SHA-256，不入 Git）
pnpm assets:live2d

# 3. 安装 Python / Agno sidecar 依赖
cd server && uv sync && cd ..

# 4. 启动本地开发环境
./scripts/start.sh            # Tauri 桌面端 + Vite + sidecar 一键启动
./scripts/start.sh --web-only # 仅启动浏览器侧 Vite (1420) + sidecar (8199)
./scripts/stop.sh             # 一键停止本地开发进程
```

也可以分终端按需运行 `pnpm dev:server`、`pnpm dev:web` 或 `pnpm dev`。

## 4. 代码检查与测试

提交 PR 前，请确保本地三端检查全部通过（与 CI 门禁保持一致）：

```bash
# TypeScript / React / 协议层
pnpm lint
pnpm typecheck
pnpm --filter @mochi/protocol test
pnpm --filter @mochi/desktop test

# Python / Agno sidecar
cd server && uv run ruff check src tests && uv run ruff format --check src tests && uv run pytest -q

# Rust 桌面壳
cd apps/desktop/src-tauri && cargo test --locked && cargo clippy --locked --all-targets -- -D warnings
```

如需一键格式化代码，可运行 `pnpm format`。完整规范见 [代码规范](docs/specs/code-style.md)。

## 5. 开发与协作红线

1. **事件协议双端同步**：`packages/protocol/src/index.ts` 与 `server/src/mochi_server/events.py` 为双端镜像，修改协议必须在**同一个提交**内同步更新两侧代码、黄金样例与 [agent-events-v0.1.md](docs/protocol/agent-events-v0.1.md)。
2. **凭据与隐私红线**：API Key 仅允许存入操作系统钥匙串（`key_ref` 引用），禁止以任何形式写入配置文件、日志、测试夹具或提交到仓库；本机感知数据（空闲时长、键鼠节律、专注窗口状态）仅在本机处理，不得上传或记录敏感内容。
3. **资产与运行时许可红线**：严禁将闭源 `live2dcubismcore.min.js`、未获再分发许可的第三方 Live2D 模型或大于 5 MB 的未登记二进制提交到源码仓库。详见 [LICENSE-ASSETS.md](LICENSE-ASSETS.md)。
4. **不要绕过 Git 钩子**：`pre-commit`（Prettier / ESLint / Ruff）与 `commit-msg`（commitlint）报错请直接修复，不要使用 `--no-verify` 跳过。

## 6. Commit 与 Pull Request 规范

本仓库采用 [Conventional Commits](docs/specs/commit-convention.md)：

```text
<type>(<scope>): <简短祈使句描述，不超过 72 字符>

可选正文（每行不超过 100 字符）
```

- 常用 `type`：`feat`、`fix`、`docs`、`refactor`、`perf`、`test`、`build`、`ci`、`chore`
- 推荐 `scope`：`desktop`、`protocol`、`server`、`skin`、`voice`、`docs`、`ci`、`repo`

### 提交 PR 前自检清单

- [ ] 改动范围聚焦，单次 PR 只解决一个明确问题或功能
- [ ] 已补充或更新对应的单元测试 / 回归测试
- [ ] 本地运行 `pnpm lint`、`pnpm typecheck`、`pnpm test` 与 Rust `cargo test` / `cargo clippy` 全部通过
- [ ] 若涉及配置项、协议事件或对外行为变更，已同步更新对应 `docs/` 文档
- [ ] 未包含任何 API Key、个人隐私数据或闭源资产文件

## 7. 许可协议

向本仓库提交源代码贡献即表示你同意将你的代码贡献以根目录 [Apache License 2.0](LICENSE)（详见第 5 条「Submission of Contributions」）开源授权；涉及第三方资产与运行时时，须遵循 [LICENSE-ASSETS.md](LICENSE-ASSETS.md)。
