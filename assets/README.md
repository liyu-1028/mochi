# assets/ —— 应用资产目录

> ⚠️ 本目录下的角色资产与运行时不受根目录 Apache-2.0 源码许可约束，许可边界见 [LICENSE-ASSETS.md](../LICENSE-ASSETS.md)。

- `assets/icon-1024.png`：Mochi 应用主图标。
- Live2D Cubism Core 运行时与官方样板角色（Hiyori / Mao）不入源码仓，由 `pnpm assets:live2d`（`scripts/setup-live2d-assets.mjs`）按锁定版本拉取并校验 SHA-256 至 `apps/desktop/public/live2d/`。
- 自定义 Live2D 角色（Cubism 3/4/5 `.zip` 包）请通过应用内「装扮管理」导入，角色清单规范见 [docs/specs/skin-manifest-format.md](../docs/specs/skin-manifest-format.md)。
