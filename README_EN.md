<div align="center">

<img src="docs/images/mochi-hero.svg" width="100%" alt="Mochi — A living, breathing desktop AI companion" />

<br />

**A living, breathing desktop AI companion** for macOS and Windows.

[![GitHub release](https://img.shields.io/github/v/release/liyu-1028/mochi?style=flat-square&logo=github&color=369eff)](https://github.com/liyu-1028/mochi/releases)
[![License](https://img.shields.io/badge/license-Apache--2.0-2da44e?style=flat-square)](./LICENSE)
[![Platform](https://img.shields.io/badge/platform-macOS%20%7C%20Windows-blue?style=flat-square)](#-installation-releases)
[![Tauri](https://img.shields.io/badge/Tauri-v2-orange?style=flat-square&logo=tauri)](https://v2.tauri.app/)
[![Agno](https://img.shields.io/badge/Agent-Agno-ff6b8b?style=flat-square)](https://github.com/agno-agi/agno)

[简体中文](README.md) · English ｜ [Demo](#-demo) · [Features](#-features) · [Installation](#-installation-releases) · [Quick Start](#-quick-start) · [Changelog](CHANGELOG.md) · [Contributing](CONTRIBUTING.md)

Featured on [Agent2048](https://agent2048.com/zh/projects/ipriqjvx2gnh)

</div>

> 🎉 **First milestone release [v1.0.0](https://github.com/liyu-1028/mochi/releases/tag/v1.0.0) is out!** Rebuilt end-to-end with a **Live2D 2.5D embodied stage**, open-source **Agno** agent core, local context-aware companionship, and streamlined cloud model setup. See [CHANGELOG.md](CHANGELOG.md) for details.

## ✨ Features

- 🍡 **Hybrid Live2D 2.5D Stage** — Rests transparently in the corner of your screen with click-through margins, then smoothly transitions into a warm ambient-lit close-up stage when chatting. Features natural breathing, eye-blinking, cursor gaze tracking, blushing emotions, head-pat/annoyance interactions, and drag physics.
- 🌿 **Context-Aware Companionship** — Remembers how long you were away (light greeting after 15 min, warm LLM-generated reunion after 8 hours), senses local work rhythm and late-night sessions without recording keystrokes or screenshots, and stays quiet during fullscreen apps, meetings, or fast typing.
- 🧠 **Open-Source Agno Core & Smart Memory** — Powered by Python FastAPI + [Agno](https://github.com/agno-agi/agno) (`telemetry=False`), supporting multi-session streaming chat, conflict-resolving long-term memory updates, and human-in-the-loop (HITL) confirmation for sensitive tool calls.
- ⚡ **Streamlined Multi-Provider Setup** — Built-in presets for DeepSeek, MiniMax (CN / Global), Alibaba Bailian, Zhipu, OpenAI, Anthropic, and custom OpenAI/Anthropic-compatible endpoints. 3-step setup with per-provider key reuse; all API keys stay in the OS keychain.
- 🎨 **Custom Live2D Skins & Cloud Voice** — Ships with official Live2D samples (Hiyori / Mao) and zero-config drag-and-drop import for any Cubism 3/4/5 `.zip` package. Includes customizable 3-axis persona, Alibaba Bailian CosyVoice v3 TTS, and Paraformer push-to-talk.
- 💬 **Cheek-Anchored Bubbles & Native Panels** — Side-wing speech bubbles stay close to Mochi without covering the character, with clean sentence-boundary capping, a redesigned borderless 5-tab Settings panel, portable settings backup, and sanitized diagnostics export.

## 🖼️ Demo

<div align="center">
<img src="docs/images/mochi-live2d-demo.gif" width="540" alt="Mochi Live2D full-body gaze tracking, close-up companion stage, and streaming speech bubble"/>
</div>

<div align="center">
<table>
<tr>
<td align="center"><img src="docs/images/desktop-live2d.png" width="420" alt="Live2D companion close-up stage and cheek-anchored speech bubble"/></td>
<td align="center"><img src="docs/images/settings-v1.png" width="420" alt="Redesigned Settings center with DeepSeek and MiniMax setup"/></td>
</tr>
<tr>
<td align="center">Close-up companion stage &amp; side-wing bubble</td>
<td align="center">Settings center: 3-step cloud model setup</td>
</tr>
<tr>
<td align="center"><img src="docs/images/skins-live2d.png" width="420" alt="Live2D Wardrobe with .zip drag-and-drop import"/></td>
<td align="center"><img src="docs/images/memory-agno.png" width="420" alt="Agno long-term memory management panel"/></td>
</tr>
<tr>
<td align="center">Wardrobe: built-in samples &amp; .zip skin import</td>
<td align="center">Long-term memory: auto-extraction &amp; conflict updates</td>
</tr>
</table>
</div>

## 🎭 Custom Live2D Characters

Mochi includes Live2D official sample characters **Hiyori** and **Mao**, and supports importing any Cubism 3/4/5 model:

1. Download a Live2D `.zip` archive containing `.model3.json` and `.moc3` from [nizima](https://nizima.com/), [BOOTH](https://booth.pm/), or [Live2D Official Samples](https://www.live2d.com/en/learn/sample/) (respecting the creator's license).
2. Right-click Mochi → **Wardrobe** → drag-and-drop or pick the `.zip` file. Mochi auto-detects `.model3.json` with zero manual config and switches immediately.
3. For custom manifest fields, see [skin-manifest-format.md](docs/specs/skin-manifest-format.md).

## 📦 Installation (Releases)

Download the installer for your platform from [GitHub Releases](https://github.com/liyu-1028/mochi/releases/latest) (bundles a standalone PyInstaller Agno sidecar — no local Python required):

- **macOS 12+** (Apple Silicon / Intel): Download `Mochi_<version>_<arch>.dmg` and drag **Mochi** into Applications.
- **Windows 10+** (x64): Download `Mochi_<version>_x64-setup.exe` or the portable `Mochi_<version>_x64-portable.zip` (extract and run `Mochi.exe`; requires WebView2 Runtime).

<details>
<summary><b>⚠️ macOS "App is damaged" or Windows SmartScreen warning?</b></summary>

Release binaries are currently unsigned. After confirming you downloaded from official GitHub Releases:

- **macOS**: Run `xattr -cr /Applications/Mochi.app` in Terminal, then launch normally.
- **Windows**: Click **More info → Run anyway** in the SmartScreen prompt.

</details>

## 🚀 Quick Start

```bash
pnpm install                  # Install JS dependencies and husky hooks
pnpm assets:live2d            # Fetch & SHA-256 verify Live2D Cubism Core and sample models (gitignored)
cd server && uv sync && cd .. # Install Python / Agno sidecar dependencies

./scripts/start.sh            # Start Tauri desktop app + Vite + Agno sidecar
./scripts/stop.sh             # Stop all local dev processes
./scripts/start.sh --web-only # Browser-only mode: Vite (1420) + sidecar (8199)
```

Useful scripts: `pnpm dev:server` · `pnpm dev:web` · `pnpm dev` · `pnpm test` · `pnpm lint` · `pnpm typecheck`

Build installers locally: `./scripts/build-install-run.sh` (macOS) or `pnpm --filter @mochi/desktop build` (outputs under `apps/desktop/src-tauri/target/release/bundle/`).

## ⌨️ Tech Stack & Toolchain

| Layer                | Stack                                                                                               |
| -------------------- | --------------------------------------------------------------------------------------------------- |
| Desktop Shell        | Tauri v2 (Rust 1.97.1)                                                                              |
| Frontend & Rendering | React 19 + TypeScript + Vite + PixiJS 7 + Live2D Cubism 4/5                                         |
| Agent Backend        | Python 3.12 (`uv`) + FastAPI + [Agno](https://github.com/agno-agi/agno)                             |
| Protocol & Storage   | Local WebSocket + REST ([Protocol v0.1](docs/protocol/agent-events-v0.1.md)) · SQLite · OS Keychain |

> Pinned versions: Node `20.x` (`.nvmrc`), pnpm `10.8.1` (`packageManager`), Rust `1.97.1` (`rust-toolchain.toml`), Python `3.12` (`server/.python-version`), uv `≥0.12`.

## 📚 Developer Docs & Contributing

Issues and Pull Requests are welcome! Please check [CONTRIBUTING.md](CONTRIBUTING.md) before opening a PR:

- [CONTRIBUTING.md](CONTRIBUTING.md) — Setup, test gates, safety rules, and PR checklist
- [docs/protocol/agent-events-v0.1.md](docs/protocol/agent-events-v0.1.md) — Agent Event Protocol v0.1
- [docs/specs/monorepo-structure.md](docs/specs/monorepo-structure.md) — Monorepo layout & packaging
- [docs/specs/code-style.md](docs/specs/code-style.md) — Code style & lint hooks
- [docs/specs/commit-convention.md](docs/specs/commit-convention.md) — Git & Conventional Commits
- [docs/specs/config-format.md](docs/specs/config-format.md) — `config.toml` & keychain boundary
- [docs/specs/skin-manifest-format.md](docs/specs/skin-manifest-format.md) — Live2D `.zip` / `skin.json` spec

## 🔗 License

Mochi separates **source code** licensing from **character assets and proprietary runtimes**:

| Scope                              | License                                                                              | Summary                                                                                                                                                                                                      |
| ---------------------------------- | ------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Mochi Source Code**              | [Apache License 2.0](LICENSE) + [NOTICE](NOTICE)                                     | Free to use, modify, distribute, and use commercially; retain copyright, `LICENSE`, `NOTICE`, and change notes; **does not grant** trademark rights to the `Mochi` name/icon; includes explicit patent grant |
| **Live2D Runtime & Sample Models** | Live2D Proprietary / Free Material Licenses ([LICENSE-ASSETS.md](LICENSE-ASSETS.md)) | **Not covered by Apache-2.0** and not stored in Git (fetched at build time); check Live2D licensing and supply original commercial assets before commercial redistribution                                   |
| **User-Imported Skins**            | Original Creator's License                                                           | Third-party `.zip` models imported via Wardrobe remain governed by their respective authors' terms                                                                                                           |

Full third-party open-source attributions (Agno, Tauri, FastAPI, PixiJS, etc.) are listed in [LICENSE-ASSETS.md](LICENSE-ASSETS.md).

## ⭐ Star History

[![Star History Chart](https://api.star-history.com/svg?repos=liyu-1028/mochi&type=Date)](https://star-history.com/#liyu-1028/mochi&Date)

---

<div align="center">

**Enjoy your new companion!** 🍡

</div>
