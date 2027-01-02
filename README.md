<div align="center">

# <img src="assets/icon-1024.png" width="52" alt="团子图标" align="absmiddle" /> 团子 Mochi

[![GitHub release](https://img.shields.io/github/v/release/liyu-1028/mochi?style=flat-square&logo=github&color=369eff)](https://github.com/liyu-1028/mochi/releases)
[![License](https://img.shields.io/github/license/liyu-1028/mochi?style=flat-square)](./LICENSE)
[![Platform](https://img.shields.io/badge/platform-macOS%20%7C%20Windows-blue?style=flat-square&logo=windows)](#-安装与使用发行版)
[![Tauri](https://img.shields.io/badge/Tauri-v2-orange?style=flat-square&logo=tauri)](https://v2.tauri.app/)
[![Agno](https://img.shields.io/badge/Agent-Agno-ff6b8b?style=flat-square)](https://github.com/agno-agi/agno)

**会呼吸、懂陪伴的桌面具身 AI 伙伴** 🍡

团子 Mochi 将冰冷的命令行与聊天框升级为常驻桌面的有温度伙伴：
前端以 **PixiJS 7 + Live2D Cubism 4/5** 呈现 2.5D 混合态具身舞台，
后端以开源 **[Agno](https://github.com/agno-agi/agno)** 驱动多模型对话、工具确认与可更新的长期记忆，
结合多维本机环境感知，在日常工作与重逢时刻给予恰到好处的自然陪伴。

[功能特性](#-功能特性) · [效果演示](#-效果演示) · [快速开始](#-快速开始) · [安装使用](#-安装与使用发行版) · [参与贡献](#-参与贡献)

已收录于 [Agent2048](https://agent2048.com/zh/projects/ipriqjvx2gnh)

</div>

> 🎉 **首个正式里程碑版本 [v1.0.0](https://github.com/liyu-1028/mochi/releases/tag/v1.0.0) 已发布**：
> 完成 **VRM → Live2D 2.5D 具身舞台**、**自建内核 → 开源 Agno Agent 基座**、**多维环境感知主动陪伴**与**极简云端模型配置**全面重构。完整变更见 [CHANGELOG.md](CHANGELOG.md)。

## ✨ 功能特性

### 🍡 Live2D 2.5D 具身表现与混合态舞台

- **全身常驻 × 特写陪伴混合舞台** —— 平时以透明全身轻驻桌面角落，空白区域鼠标穿透不遮挡工作；对话、语音播报或互动时平滑切换至柔和氛围光特写画框，随昼夜与情绪呼吸调光。
- **生理级生命微动内核** —— 内置呼气末停顿生理呼吸、视线耦合自然眨眼、光标扫视追踪、快慢双层 PAD 情绪场与脸红反应，以及五阶段摸头、连戳赌气与安抚修复、拖拽悬垂物理和静默门控微声。
- **双脑合一具身联动** —— 前端实时身体状态（活动、心情、精力、关系亲密度、近期互动与离线经历）自动同步给 Agent 对话上下文，并持久化本地自我状态，让神态、微动作与话语保持一致。
- **性能护栏与省电模式** —— 支持自动降帧与手动省电模式，常驻桌面轻盈低耗。

### 🌿 多维环境感知与自然互动陪伴

- **离别与重逢问候** —— 记住上次关闭应用、系统休眠或长时间离开的间隔：离开满 15 分钟归来轻声打招呼，离开满 8 小时（完整工作日或隔夜）触发温暖重逢问候；全部由接入的大模型自然表达，不复用枯燥模板。
- **工作强度感知与深夜关怀** —— 仅在本机轻量统计键鼠活跃节律、屏幕活跃时长与深夜时段（**不记录按键内容、不截屏、不上传**），持续高强度工作或深夜仍在电脑前时送上轻声关心。
- **专注免打扰保护** —— 全屏、会议应用前台或高速输入期间自动保持安静，不打断你的心流。
- **侧翼贴脸气泡与自然句末收尾** —— 透明侧翼气泡紧贴角色脸颊且不遮挡人物，支持 Markdown / 代码块渲染、快捷回复与历史回溯；回复长度上限同时写入系统提示词与句末截断器，避免出现半截话。

### 🧠 Agno 开源认知内核与长期记忆

- **基于开源 Agno 构建** —— Python sidecar 采用 **FastAPI + [Agno](https://github.com/agno-agi/agno)** 承接多模型流式生成、工具调用、多会话持久化与长期记忆，并显式关闭框架外部遥测（`telemetry=False`）。
- **可冲突更新的长期记忆** —— 由 Agno `MemoryManager` 驱动并注入已有记忆上下文：跨会话自动提取并召回你的事实与偏好，当信息变化时自动识别冲突并覆盖更新旧条目，不再重复堆叠；随时可在「记忆管理」中手动增删改。
- **极简多云端模型配置** —— 内置 **DeepSeek**、**MiniMax（国内 / 国际）**、**阿里云百炼**、**智谱**、**OpenAI**、**Anthropic** 及自定义 OpenAI / Anthropic 兼容端点预设；三步快速配置、快捷模型芯片、同厂商自动复用 Key，热切换无需重启。
- **工具调用与人机确认（HITL）** —— 内置时间查询与本地文本文件读取，敏感工具调用需经人工确认或「总是允许」白名单授权；API Key 全部存入系统钥匙串（macOS Keychain / Windows Credential Manager），绝不明文落盘。
- **开放事件协议** —— 前后端通过 [标准事件协议 v0.1](docs/protocol/agent-events-v0.1.md) 通信，清晰解耦桌面舞台与 Agent 内核。

### 🎨 装扮定制、云端语音与原生体验

- **Live2D 角色自由换装** —— 内置官方 Live2D 样板角色（Hiyori / Mao），「装扮管理」支持直接拖入任意 Cubism 3/4/5 `.zip` 角色包，零配置自动识别 `.model3.json`，换装无需重启。
- **三维人格定制** —— 自由组合灵魂、性格与说话风格预设，或编写专属自定义人设，下一轮对话即刻生效。
- **阿里云百炼云语音与按住说话** —— 集成 CosyVoice v3（39 款内置音色，支持试听、语速与音量调节；默认关闭，配置百炼 Key 后按需开启）与 Paraformer 按住说话语音转文字，文字流与音频播报口型无缝同步。
- **重构设置中心与维护工具** —— 无边框实体设置工作台（通用 / 模型 / 角色 / 语音 / 隐私五分页）、清爽列表右键菜单，支持设置备份导入/导出、脱敏诊断包导出与 GitHub 新版本检查。

## 🖼️ 效果演示

<h3 align="center">Live2D 全身常驻 → 视线追踪 → 特写陪伴与流式对话</h3>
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

## 🎭 换一个你喜欢的 Live2D 角色

应用内置 Live2D 官方样板角色 **Hiyori（桃濑日和）** 与 **Mao（虹色真央）**，你也可以随时导入自己喜欢的 Live2D Cubism 3 / 4 / 5 角色：

1. 在 [nizima](https://nizima.com/)、[BOOTH](https://booth.pm/) 或 [Live2D 官方样板库](https://www.live2d.com/en/learn/sample/) 获取包含 `.model3.json` 与 `.moc3` 的 Live2D 模型压缩包（`.zip`），并遵循对应作者的许可与署名要求。
2. 右键角色 → **装扮管理** → 直接拖入或点击 **导入 Live2D 角色** 选择 `.zip` 文件（无需手写 `skin.json`，系统自动探测入口并安全校验）。
3. 导入完成后自动切换生效，无需重启应用；如需自定义清单字段与署名信息，可参考 [Live2D 角色清单规范](docs/specs/skin-manifest-format.md)。

## 🚀 快速开始

```bash
pnpm install                  # 安装 JS 依赖并激活 husky 钩子
pnpm assets:live2d            # 拉取并校验本地 Live2D Cubism Core 与样板模型（不入 Git 仓）
cd server && uv sync && cd .. # 安装 Python / Agno sidecar 依赖

./scripts/start.sh            # 一键启动桌面端：Tauri 窗口 + Vite + Agno sidecar
./scripts/stop.sh             # 一键停止本地开发进程
./scripts/start.sh --web-only # 仅启动浏览器侧调试：Vite（1420）+ sidecar（不开桌面窗）
```

> 本地 Live2D Cubism Core 与官方样板模型（Hiyori / Mao）由 `scripts/setup-live2d-assets.mjs`
> 按锁定版本拉取并校验 SHA-256，保存在 `.gitignore` 覆盖的 `apps/desktop/public/live2d/`；
> 许可与署名边界见 [LICENSE-ASSETS.md](LICENSE-ASSETS.md)。

按需单独启动或检查：

```bash
pnpm dev:server               # 启动 Agno sidecar（http://127.0.0.1:8199/health）
pnpm dev:web                  # 启动前端 Vite（http://localhost:1420）
pnpm dev                      # 启动 Tauri 桌面应用（开发模式，需 Rust 环境）
pnpm test                     # 运行协议、前端与后端全量测试
pnpm lint                     # 运行 ESLint + Ruff 检查
pnpm typecheck                # 运行 TypeScript 类型检查
```

## ⌨️ 技术栈与开发环境

| 层         | 选型                                                                        |
| ---------- | --------------------------------------------------------------------------- |
| 桌面壳     | Tauri v2（Rust）                                                            |
| 前端       | React 19 + TypeScript + Vite + Zustand                                      |
| 角色渲染   | PixiJS 7 + Live2D Cubism 4/5 · 混合态全身常驻与特写陪伴舞台                 |
| Agent 后端 | Python sidecar（FastAPI + [Agno](https://github.com/agno-agi/agno)）        |
| 持久化     | 本地 SQLite（会话与 Agno 长期记忆）· TOML 配置 · OS 钥匙串凭据              |
| 前后端通信 | 本地 WebSocket + REST · [事件协议 v0.1](docs/protocol/agent-events-v0.1.md) |

| 工具    | 版本基线                                        | 安装                                                                                                                                |
| ------- | ----------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| Node.js | 20.x（`.nvmrc` 固定）                           | `nvm use`                                                                                                                           |
| pnpm    | 10.8.1（`packageManager` 字段固定）             | `corepack enable`                                                                                                                   |
| Rust    | 1.97.1（`rust-toolchain.toml` 固定，自动安装）  | `curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs \| sh`，另需 [Tauri 平台依赖](https://v2.tauri.app/start/prerequisites/) |
| uv      | ≥0.12（CI 固定 0.12.1）                         | `curl -LsSf https://astral.sh/uv/install.sh \| sh`                                                                                  |
| Python  | 3.12（`server/.python-version` 固定，无需手装） | 由 uv 自动管理                                                                                                                      |

## 📦 安装与使用（发行版）

从 [GitHub Releases](https://github.com/liyu-1028/mochi/releases/latest) 下载对应平台的发行包。
Python Agno sidecar 由 PyInstaller 打包为独立可执行文件随包分发（用户无需预装 Python 环境），桌面壳自动拉起并在异常时监督重启。

- **macOS 12+**（Apple Silicon / Intel）：`Mochi_<版本>_<架构>.dmg` → 拖入「应用程序」文件夹。
- **Windows 10+**（x64）：`Mochi_<版本>_x64-setup.exe` 安装包，或 `Mochi_<版本>_x64-portable.zip` 便携版（解压到可写目录后运行 `Mochi.exe`，数据存于便携目录，需系统已安装 WebView2 运行时）。

<details>
<summary><b>⚠️ 首次打开提示「已损坏」或「无法验证开发者」怎么办？</b></summary>

当前阶段安装包**未签名、未公证**，macOS Gatekeeper / Windows SmartScreen 可能拦截从网络下载的未知应用。确认安装包来自本仓库的 GitHub Releases 后，可按以下步骤打开：

**macOS — 提示「已损坏，无法打开」：**

打开「终端」（Terminal），粘贴以下命令清除系统的网络下载标记：

```bash
xattr -cr /Applications/Mochi.app
```

之后即可正常双击打开（若安装到其他路径，替换路径即可）。

**Windows — SmartScreen 提示「未知发布者」或「Windows 已保护你的电脑」：**

点击弹窗中的 **「更多信息」** → **「仍要运行」** 即可。

</details>

自行构建安装包：

```bash
# macOS 一键构建：打包 dmg → 安装到 /Applications → 启动（--app 跳过 dmg 更快）
./scripts/build-install-run.sh

# 或手动分步构建：
pnpm install && (cd server && uv sync)
pnpm --filter @mochi/desktop build      # 自动拉取 Live2D 资产、打包 sidecar 并构建安装包
# 产物位于 apps/desktop/src-tauri/target/release/bundle/
```

> PyInstaller sidecar 需在与目标平台同架构的机器上原生构建；三平台发布流水线见 `.github/workflows/release.yml`。

## 📚 开发者文档

| 文档                                                                     | 内容                                             |
| ------------------------------------------------------------------------ | ------------------------------------------------ |
| [docs/protocol/agent-events-v0.1.md](docs/protocol/agent-events-v0.1.md) | Agent 事件协议 v0.1（前后端 WebSocket 通信契约） |
| [docs/specs/monorepo-structure.md](docs/specs/monorepo-structure.md)     | Monorepo 目录结构、工作区边界与构建分发规范      |
| [docs/specs/code-style.md](docs/specs/code-style.md)                     | TS / Python / Rust 代码规范与提交钩子            |
| [docs/specs/commit-convention.md](docs/specs/commit-convention.md)       | Git 分支与 Conventional Commits 规范             |
| [docs/specs/config-format.md](docs/specs/config-format.md)               | 用户配置 `config.toml` 结构与钥匙串安全边界      |
| [docs/specs/skin-manifest-format.md](docs/specs/skin-manifest-format.md) | Live2D 角色包与 `skin.json` 清单规范             |

## 🤝 参与贡献

欢迎提交 Issue 与 Pull Request！贡献代码前请先阅读 [Monorepo 结构规范](docs/specs/monorepo-structure.md)、[代码规范](docs/specs/code-style.md) 与 [Commit 规范](docs/specs/commit-convention.md)。

## 💬 联系作者

欢迎添加作者微信交流（请备注来意）：

<img src="docs/images/mywechatqr.jpg" width="180" alt="作者微信二维码">

## ☕ 赞赏

如果你喜欢团子 Mochi，不妨赞赏作者，请它再吃一颗小团子 🍡
你的每一份喜欢，都是它继续成长的养分。

<img src="docs/images/myzanshangqr.jpg" width="180" alt="作者赞赏码">

## ⭐ Star History

[![Star History Chart](https://api.star-history.com/svg?repos=liyu-1028/mochi&type=Date)](https://star-history.com/#liyu-1028/mochi&Date)

## 🔗 许可证

- **源代码**：[MIT](LICENSE)
- **Live2D 运行时与角色资产**：适用各自独立许可，详见 [角色资产与运行时许可声明](LICENSE-ASSETS.md)。

---

<div align="center">

**Enjoy your new companion!** 🍡

</div>
