# Live2D 角色清单规范（`skin.json`）

Mochi 采用 **PixiJS 7 + Live2D Cubism 4/5** 渲染角色。应用内置官方 Live2D 样板角色（Hiyori / Mao），用户可通过「装扮管理」拖拽或选择导入任意 Cubism 3/4/5 `.zip` 角色包，数据保存在本机 `<userData>/skins/<id>/`。

## 1. 零配置 `.zip` 导入规则

导入 `.zip` 角色包时支持两种方式：

1. **带清单的皮肤包**：压缩包根目录或唯一一级子目录下包含 `skin.json` 与对应的 `.model3.json` 及其贴图、`.moc3`、物理/动作/表情等关联资产。
2. **零配置标准 Live2D 压缩包**：不含 `skin.json` 时，服务端会自动探测包内 `.model3.json` 入口并生成默认 `skin.json`（以模型文件名作为显示名称，许可标记为 `custom`）。

> 安全校验：导入过程会拦截路径穿越（`..`）、符号链接、超大解压体积与不支持的文件格式，并校验 `.model3.json` 及 `.moc3` 存在。

## 2. `skin.json` 字段定义

| 字段           | 必填 | 说明                                                         |
| -------------- | ---- | ------------------------------------------------------------ |
| `id`           | 是   | 角色 ID，1–32 个小写字母、数字或连字符，以小写字母或数字开头 |
| `name`         | 是   | 显示名称                                                     |
| `resourceType` | 是   | 固定为 `live2d`                                              |
| `modelFile`    | 是   | `.model3.json` 在角色目录中的相对路径                        |
| `version`      | 否   | 角色版本，默认 `1.0.0`                                       |
| `license`      | 否   | 角色许可说明                                                 |
| `credits`      | 否   | 署名映射（如 `{ "model": "作者名" }`）                       |

## 3. 相关 API

- `GET /skins`：返回内置与用户已安装角色清单列表及资源访问基址 `resourceBaseUrl`。
- `POST /skins/import`：上传 `.zip` 角色包并校验解压，返回新角色摘要。
- `DELETE /skins/{id}`：删除用户导入的角色（内置角色不可删除）。
- `PUT /config/character`：更新当前激活的 `activeSkin` 并跨窗口同步。

角色素材许可独立于项目 Apache-2.0 源码许可，详见 [LICENSE-ASSETS.md](../../LICENSE-ASSETS.md)。
