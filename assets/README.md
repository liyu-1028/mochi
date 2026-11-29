# assets/ —— 角色资产目录（许可隔离区）

⚠️ **本目录下的所有资产不受根目录 MIT 协议约束**，许可边界见
[`LICENSE-Live2D.md`](../LICENSE-Live2D.md)。

## 规则

1. 默认装扮位于 `assets/skins/mochi-vrm/`。新增角色资产时，请在 [角色资产声明](../LICENSE-ASSETS.md) 登记来源、署名和许可。
2. 动作采用 `.vrma`，导入和打包见 [VRMA 动作导入](../docs/specs/vrma-import-workflow.md)。
3. 二进制资产由 `.gitattributes` 配置。单文件超过 5 MB 入库需在提交规范 §5 登记例外。

## 默认角色和导入

应用只预装 Mochi（`assets/skins/mochi-vrm/`），其他角色通过装扮管理导入。
从 VRoid Hub 或 BOOTH 下载作者允许下载的 VRM 模型，解压后选择 `.vrm`；
也可以用 VRoid Studio 制作角色并「导出为 VRM」后导入，`.vroid` 是工程文件。

直接导入会保存原始 `.vrm`，自动生成本地 `skin.json`，读取 VRM 0.x/1.0 中的
角色名称、版本、作者和许可信息。作者对模型的使用约定仍以原说明为准。
模型副本放在本机应用数据目录的 `skins/<id>/`，不写入源码或预装资产目录。
