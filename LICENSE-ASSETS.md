# 角色资产与 Live2D 运行时许可声明 / Character Assets & Live2D License Notice

> 本文件是 Mochi 许可体系的组成部分。根目录 `LICENSE`（MIT）**仅覆盖源代码**；
> Live2D Cubism 运行时与角色资产（`.moc3`、`.model3.json`、贴图、物理与动作数据等）
> **不包含在 MIT 授权范围内**，按本文件及各自独立许可条款使用与分发。

## 1. Live2D Cubism 运行时与内置样板资产

| 资产路径（均被 `.gitignore` 忽略，不入 Git 仓） | 名称 | 版权与来源 | 许可条款 | 备注 |
| --- | --- | --- | --- | --- |
| `apps/desktop/public/live2d/live2dcubismcore.min.js` | Live2D Cubism Core for Web | Live2D Inc. | [Live2D Proprietary Software License Agreement](https://www.live2d.com/eula/live2d-proprietary-software-license-agreement_en.html) | 闭源专有运行时；由 `scripts/setup-live2d-assets.mjs` 在开发/构建期拉取并校验 SHA-256；个人与年营收 < 1,000 万日元小规模开发者可免费使用，严禁提交进公开源码仓 |
| `apps/desktop/public/live2d/Hiyori/` | Hiyori（桃濑日和） | Live2D Inc.（CubismWebSamples） | [Live2D Free Material License Agreement](https://www.live2d.com/eula/live2d-free-material-license-agreement_en.html) | 锁定官方仓库 commit SHA 拉取，用于开发验收与个人体验；公开商业发行前应替换为获完整分发授权的 Mochi 原创 Live2D 角色 |
| `apps/desktop/public/live2d/Mao/` | Mao（虹色真央） | Live2D Inc.（CubismWebSamples） | [Live2D Free Material License Agreement](https://www.live2d.com/eula/live2d-free-material-license-agreement_en.html) | 同上，作为高表现力微表情对照样板 |

## 2. 第三方 Live2D 皮肤包（`skin.json` 许可字段）

用户通过「装扮」面板导入任意标准 `.zip` 或零配置 Cubism 3/4/5 `.model3.json` 压缩包时，角色清单的 `license` 字段用于记录来源许可。分发第三方 Live2D 模型时，须遵循原作者的许可协议与署名要求。

## 3. 开源前端渲染依赖署名

- `pixi.js`（MIT License）
- `pixi-live2d-display-lipsyncpatch`（MIT License）

## 4. 免责声明

所有第三方角色资产与专有运行时均按「现状」提供。资产引发的授权纠纷由对应资产提供者承担，Mochi 项目保留在接到有效权利通知后下架或替换相关引用的权利。
