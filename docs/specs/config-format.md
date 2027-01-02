# 配置格式规范

> 事实源：`server/src/mochi_server/config.py` + `server/config.example.toml`

## 1. 基本决策

| 项       | 决策                                                                         | 理由                                                             |
| -------- | ---------------------------------------------------------------------------- | ---------------------------------------------------------------- |
| 格式     | **TOML**                                                                     | 支持注释、人类可编辑；Python 标准库 `tomllib` 原生读取           |
| 文件位置 | `<userData>/config.toml`（各 OS 用户数据目录，经 Tauri / platformdirs 解析） | 不污染安装目录；macOS / Windows 权限友好                         |
| 事实源   | **sidecar 独占读写**；前端经 REST API 访问，不直接操作文件                   | 避免双写竞争；配置变更由 sidecar 统一落盘                        |
| 校验     | pydantic 模型（`config.py`）                                                 | 边界数据严格校验，避免非法配置破坏运行态                         |
| 敏感信息 | **API Key 永不落配置文件**，只存 `key_ref`（系统钥匙串条目名）               | 安全红线：凭据隔离在 macOS Keychain / Windows Credential Manager |

## 2. 文件结构

```toml
config_version = 3            # schema 版本，迁移依据（§4）

[general]                     # 语言 / 省电模式 / 自然待机 / 自主陪伴
[character]                   # 当前激活 Live2D 角色与三维人格设定
[model]                       # default_profile + connections + profiles
[voice]                       # 阿里云百炼云语音连接引用 / 音色 / 语速 / 音量 / 静音
[privacy]                     # 隐私偏好
[tools]                       # 危险工具「总是允许」白名单
[agent]                       # 情绪推断开关与回复长度上限（max_reply_chars）
[memory]                      # Agno 长期记忆自动提取开关与每日上限
```

完整示例与字段注释见 `server/config.example.toml`。

### 模型配置三层模型

- `preset_id`：内置厂商目录项（`deepseek`、`minimax_cn`、`minimax`、`bailian`、`zhipu`、`openai`、`anthropic`、`custom`），提供推荐协议、默认 Base URL 与常用模型建议；
- `[model.connections.<id>]`：一个云端账号连接，持有端点与 `key_ref`；
- `[model.profiles.<id>]`：具体可选模型，引用 connection，声明 `protocol`、`model` 与可选 `context_window`。

同一 connection 可挂多个 profile，复用同一个 API Key 与端点，无需重复录入。

## 3. 敏感信息处理

1. `[model.connections.<id>]` 中只允许保存 `key_ref = "mochi:provider:<id>"`，绝不落盘明文 Key。
2. 真实 Key 由 Python `keyring` 写入系统钥匙串（macOS Keychain / Windows Credential Manager）。
3. 日志、诊断包与错误上报路径禁止输出明文 Key 或未脱敏连接信息。
4. 「导出设置」只包含可迁移偏好，不包含模型连接、API Key 或 `key_ref`。

## 4. 版本迁移与原子写入

1. 顶层 `config_version` 为整数递增 schema 版本，独立于应用 SemVer。
2. 加载时按序执行幂等迁移并自动清理历史废弃项（例如早期 Ollama 配置）；校验失败时将损坏文件备份为 `config.toml.bak-<ts>` 并回退默认配置，避免覆盖用户数据。
3. 写入一律走「临时文件 + `os.replace`」原子替换，杜绝半截文件。

## 5. 设置备份与恢复

- `GET /config/export` 返回 `format: "mochi-settings"`、`version: 1` 的偏好快照（语言、省电、当前角色、语音参数、回复长度与人格）。
- `POST /config/import` 全量校验全部字段后一次性原子落盘；损坏 JSON、无效角色或无效人格预设直接报错且不产生部分修改。
