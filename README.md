<div align="center">

<img src="docs/images/mochi-hero.svg" width="100%" alt="Mochi — 会呼吸、懂陪伴的桌面 AI 伙伴" />

<br />

**会呼吸、懂陪伴的桌面具身 AI 伙伴**，支持 macOS 与 Windows。

[![GitHub release](https://img.shields.io/github/v/release/liyu-1028/mochi?style=flat-square&logo=github&color=369eff)](https://github.com/liyu-1028/mochi/releases)
[![License](https://img.shields.io/badge/license-Apache--2.0-2da44e?style=flat-square)](./LICENSE)
[![Platform](https://img.shields.io/badge/platform-macOS%20%7C%20Windows-blue?style=flat-square)](#-安装与使用发行版)
[![Tauri](https://img.shields.io/badge/Tauri-v2-orange?style=flat-square&logo=tauri)](https://v2.tauri.app/)
[![Agno](https://img.shields.io/badge/Agent-Agno-ff6b8b?style=flat-square)](https://github.com/agno-agi/agno)

简体中文 · [English](README_EN.md) ｜ [效果演示](#-效果演示) · [核心特性](#-核心特性) · [安装使用](#-安装与使用发行版) · [快速开始](#-快速开始) · [更新日志](CHANGELOG.md) · [参与贡献](CONTRIBUTING.md)

已收录于 [Agent2048](https://agent2048.com/zh/projects/ipriqjvx2gnh)

</div>

> 🎉 **首个正式里程碑版本 [v1.0.0](https://github.com/liyu-1028/mochi/releases/tag/v1.0.0) 已发布**：完成 Live2D 2.5D 具身舞台、开源 Agno 认知内核、多维环境感知主动陪伴与极简云端模型配置全面重构。详情见 [CHANGELOG.md](CHANGELOG.md)。

## ✨ 核心特性

- 🍡 **Live2D 2.5D 混合态舞台** —— 平时透明全身轻驻角落（空白区穿透），互动与说话时平滑切入柔和氛围光特写画框，内置呼吸、眨眼、视线追踪、情绪脸红、摸头/赌气安抚与拖拽物理。
- 🌿 **环境感知与自然陪伴** —— 记住离开时长，满 15 分钟轻声招呼、满 8 小时由 LLM 生成重逢问候；本机感知工作节律与深夜时段主动关怀，全屏/会议/高速输入时自动免打扰（不录按键、不截屏、不上传）。
- 🧠 **开源 Agno 认知与记忆内核** —— 基于 Python FastAPI + [Agno](https://github.com/agno-agi/agno)（关闭外部遥测 `telemetry=False`），支持多会话流式对话、冲突自动覆盖更新的长期记忆与敏感工具人工确认（HITL）。
- ⚡ **多云端模型极简配置** —— 内置 DeepSeek、MiniMax（国内/国际）、阿里云百炼、智谱、OpenAI、Anthropic 及自定义兼容端点预设；三步配置、同厂商自动复用 Key，API Key 仅存系统钥匙串。
- 🎨 **自由换装与云端语音** —— 内置 Hiyori / Mao 样板，支持拖入任意 Live2D Cubism 3/4/5 `.zip` 角色包即时换装；支持三维人格定制、阿里云百炼 CosyVoice v3 语音播报与 Paraformer 按住说话。
- 💬 **侧翼贴脸气泡与原生工作台** —— 透明侧翼气泡紧贴角色脸颊不挡人、句末自然收尾；配备无边框五分页设置中心、设置备份导入/导出与一键脱敏诊断包。

## 🖼️ 效果演示

<div align="center">
<img src="docs/images/mochi-live2d-demo.gif" width="540" alt="Mochi Live2D 全身视线追踪、特写陪伴态与侧翼流式气泡演示"/>
</div>

<div align="center">
<table>
<tr>
<td align="center"><img src="docs/images/desktop-live2d.png" width="420" alt="Live2D 特写陪伴态与侧翼贴脸对话气泡"/></td>
<td align="center"><img src="docs/images/settings-v1.png" width="420" alt="重构设置中心与 DeepSeek / MiniMax 多模型配置"/></td>
</tr>
<tr>
<td align="center">特写陪伴态与侧翼贴脸气泡</td>
<td align="center">设置中心：DeepSeek / MiniMax 等云端模型三步配置</td>
</tr>
<tr>
<td align="center"><img src="docs/images/skins-live2d.png" width="420" alt="Live2D 装扮管理与 .zip 角色包导入"/></td>
<td align="center"><img src="docs/images/memory-agno.png" width="420" alt="Agno 长期记忆管理面板"/></td>
</tr>
<tr>
<td align="center">装扮管理：内置样板与 Live2D .zip 一键导入</td>
<td align="center">长期记忆：Agno 自动沉淀与冲突覆盖更新</td>
</tr>
</table>
</div>

## 🎭 更换 Live2D 角色

应用内置 Live2D 官方样板 **Hiyori（桃濑日和）** 与 **Mao（虹色真央）**，也支持随时导入自己的 Cubism 3/4/5 角色：

1. 在 [nizima](https://nizima.com/)、[BOOTH](https://booth.pm/) 或 [Live2D 官方样板库](https://www.live2d.com/en/learn/sample/) 获取包含 `.model3.json` 与 `.moc3` 的 `.zip` 模型包（遵循原作者许可与署名要求）。
2. 右键角色 → **装扮管理** → 拖入或选择 `.zip` 文件（零配置自动识别入口，无需手写 `skin.json`），导入即刻切换。
3. 如需自定义清单字段，见 [Live2D 角色清单规范](docs/specs/skin-manifest-format.md)。

## 📦 安装与使用（发行版）

从 [GitHub Releases](https://github.com/liyu-1028/mochi/releases/latest) 下载对应平台安装包（内置独立打包的 Python Agno sidecar，无需本机预装 Python）：

- **macOS 12+**（Apple Silicon / Intel）：下载 `Mochi_<版本>_<架构>.dmg` → 拖入「应用程序」。
- **Windows 10+**（x64）：下载 `Mochi_<版本>_x64-setup.exe` 安装包，或 `Mochi_<版本>_x64-portable.zip` 便携版（解压后运行 `Mochi.exe`，需系统已装 WebView2 运行时）。

<details>
<summary><b>⚠️ 首次打开提示「已损坏」或「无法验证开发者」怎么办？</b></summary>

当前阶段安装包未进行代码签名与公证，确认来源为本仓库 Releases 后可按如下方式打开：

- **macOS**：在「终端」执行 `xattr -cr /Applications/Mochi.app`，再双击打开。
- **Windows**：在 SmartScreen 弹窗中点击 **「更多信息」→「仍要运行」**。

</details>

## 🚀 快速开始

```bash
pnpm install                  # 安装前端依赖并激活 husky 钩子
pnpm assets:live2d            # 拉取并校验本地 Live2D Cubism Core 与样板模型（不入 Git 仓）
cd server && uv sync && cd .. # 安装 Python / Agno sidecar 依赖

./scripts/start.sh            # 一键启动：Tauri 桌面窗口 + Vite + Agno sidecar
./scripts/stop.sh             # 一键停止本地开发进程
./scripts/start.sh --web-only # 仅浏览器调试：Vite (1420) + sidecar (8199)
```

常用命令：`pnpm dev:server` · `pnpm dev:web` · `pnpm dev` · `pnpm test` · `pnpm lint` · `pnpm typecheck`

自行打包安装包：`./scripts/build-install-run.sh`（macOS 一键）或 `pnpm --filter @mochi/desktop build`（产物位于 `apps/desktop/src-tauri/target/release/bundle/`）。

## ⌨️ 技术栈与工具链

| 层         | 选型                                                                                         |
| ---------- | -------------------------------------------------------------------------------------------- |
| 桌面壳     | Tauri v2（Rust 1.97.1）                                                                      |
| 前端与渲染 | React 19 + TypeScript + Vite + PixiJS 7 + Live2D Cubism 4/5                                  |
| Agent 后端 | Python 3.12（uv）+ FastAPI + [Agno](https://github.com/agno-agi/agno)                        |
| 通信与存储 | 本地 WebSocket + REST（[协议 v0.1](docs/protocol/agent-events-v0.1.md)）· SQLite · OS 钥匙串 |

> 工具链版本锁定：Node `20.x`（`.nvmrc`）、pnpm `10.8.1`（`packageManager`）、Rust `1.97.1`（`rust-toolchain.toml`）、Python `3.12`（`server/.python-version`）、uv `≥0.12`。

## 📚 开发者文档与贡献

欢迎提交 Issue 与 Pull Request！贡献前请阅读 [贡献指南（CONTRIBUTING.md）](CONTRIBUTING.md)：

| 文档                                                                     | 说明                                             |
| ------------------------------------------------------------------------ | ------------------------------------------------ |
| [CONTRIBUTING.md](CONTRIBUTING.md)                                       | 环境搭建、测试门禁、开发红线与 PR 自检清单       |
| [docs/protocol/agent-events-v0.1.md](docs/protocol/agent-events-v0.1.md) | Agent 事件协议 v0.1（前后端 WebSocket 通信契约） |
| [docs/specs/monorepo-structure.md](docs/specs/monorepo-structure.md)     | Monorepo 目录结构、工作区边界与构建分发规范      |
| [docs/specs/code-style.md](docs/specs/code-style.md)                     | TS / Python / Rust 代码规范与提交钩子            |
| [docs/specs/commit-convention.md](docs/specs/commit-convention.md)       | Git 分支与 Conventional Commits 规范             |
| [docs/specs/config-format.md](docs/specs/config-format.md)               | 用户配置 `config.toml` 结构与钥匙串安全边界      |
| [docs/specs/skin-manifest-format.md](docs/specs/skin-manifest-format.md) | Live2D 角色包与 `skin.json` 清单规范             |

## 🔗 开源协议与许可说明

本项目采用 **源代码与角色资产分离授权**，使用或二次分发前请注意以下边界：

| 范围                        | 适用协议                                                             | 关键说明                                                                                                                                          |
| --------------------------- | -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Mochi 源代码**            | [Apache License 2.0](LICENSE)（含 [NOTICE](NOTICE)）                 | 允许自由使用、修改、分发与商用；二次分发须保留版权声明、`LICENSE`、`NOTICE` 及修改说明；**不授予** `Mochi` 名称与图标商标权；附带明确专利授权条款 |
| **Live2D 运行时与样板角色** | Live2D 专有 / 免费素材许可（[LICENSE-ASSETS.md](LICENSE-ASSETS.md)） | **不受 Apache-2.0 覆盖**，不入源码仓，构建期拉取；公开商业分发请确认 Live2D 授权并替换为拥有商用授权的原创角色                                    |
| **用户导入的第三方角色**    | 各原作者许可协议                                                     | 通过「装扮管理」导入的 `.zip` 角色归原作者所有，须遵循其署名与使用限制                                                                            |

完整第三方开源依赖署名（Agno、Tauri、FastAPI、PixiJS 等）见 [LICENSE-ASSETS.md](LICENSE-ASSETS.md)。

## 💬 联系作者与赞赏

<div align="center">
<table>
<tr>
<td align="center"><img src="docs/images/mywechatqr.jpg" width="168" alt="作者微信二维码" /></td>
<td align="center"><img src="docs/images/myzanshangqr.jpg" width="168" alt="作者赞赏码" /></td>
</tr>
<tr>
<td align="center">微信交流（请备注来意）</td>
<td align="center">请团子吃一颗小团子 🍡</td>
</tr>
</table>
</div>

## ⭐ Star History

[![Star History Chart](https://api.star-history.com/svg?repos=liyu-1028/mochi&type=Date)](https://star-history.com/#liyu-1028/mochi&Date)

---

<div align="center">

**Enjoy your new companion!** 🍡

</div>
