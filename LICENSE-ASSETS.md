# 角色资产、运行时与第三方依赖许可声明 / Assets, Runtime & Third-Party License Notice

> 本文件是 Mochi 许可体系的组成部分。根目录 [`LICENSE`](LICENSE)（Apache License 2.0）与 [`NOTICE`](NOTICE) **仅覆盖 Mochi 源代码**；
> Live2D Cubism 运行时、角色资产（`.moc3`、`.model3.json`、贴图、物理与动作数据等）以及第三方开源组件
> 按本文件及各自独立许可条款使用与分发。

## 1. Live2D Cubism 运行时与内置样板资产

| 资产路径（均被 `.gitignore` 忽略，不入 Git 仓） | 名称 | 版权与来源 | 许可条款 | 备注 |
| --- | --- | --- | --- | --- |
| `apps/desktop/public/live2d/live2dcubismcore.min.js` | Live2D Cubism Core for Web | Live2D Inc. | [Live2D Proprietary Software License Agreement](https://www.live2d.com/eula/live2d-proprietary-software-license-agreement_en.html) | 闭源专有运行时；由 `scripts/setup-live2d-assets.mjs` 在开发/构建期拉取并校验 SHA-256；个人与年营收 < 1,000 万日元小规模开发者可免费使用，严禁提交进公开源码仓 |
| `apps/desktop/public/live2d/Hiyori/` | Hiyori（桃濑日和） | Live2D Inc.（CubismWebSamples） | [Live2D Free Material License Agreement](https://www.live2d.com/eula/live2d-free-material-license-agreement_en.html) | 锁定官方仓库 commit SHA 拉取，用于开发验收与个人体验；商业发行须替换为具备完整商用授权的角色资产 |
| `apps/desktop/public/live2d/Mao/` | Mao（虹色真央） | Live2D Inc.（CubismWebSamples） | [Live2D Free Material License Agreement](https://www.live2d.com/eula/live2d-free-material-license-agreement_en.html) | 同上，作为高表现力微表情对照样板 |

## 2. 第三方 Live2D 角色包（`skin.json` 许可字段）

用户通过「装扮管理」导入任意标准 `.zip` 或零配置 Cubism 3/4/5 `.model3.json` 压缩包时，角色清单的 `license` 与 `credits` 字段用于记录来源许可与作者署名。分发第三方 Live2D 模型时，须严格遵循原作者的许可协议与署名要求。

## 3. 核心开源依赖署名

- [`agno`](https://github.com/agno-agi/agno)（Apache License 2.0，Copyright 2025-2026 Agno Inc.）
- [`tauri`](https://github.com/tauri-apps/tauri)（MIT OR Apache-2.0）
- [`fastapi`](https://github.com/fastapi/fastapi)（MIT License）
- [`react`](https://github.com/facebook/react)（MIT License）
- [`pixi.js`](https://github.com/pixijs/pixijs)（MIT License）
- `pixi-live2d-display-lipsyncpatch`（MIT License）

完整依赖清单与版本锁定见 `pnpm-lock.yaml`、`server/uv.lock` 与 `apps/desktop/src-tauri/Cargo.lock`。

## 4. 免责声明

所有第三方角色资产与专有运行时均按「现状」提供。因第三方资产引发的授权纠纷由对应资产提供者承担，Mochi 项目保留在接到有效权利通知后下架或替换相关引用的权利。
