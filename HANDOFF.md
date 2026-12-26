# Mochi 桌面交互重构交接

2026-12-19 · 本地 `main` · 本轮变更范围 `af6c499..e0ea4b3`，另加本交接文档

**从阶段 2.4 继续。** Mac 已能在用户指定范围内移动、避开前台窗口并在上沿站立。下一步先确认原生拖动结束时能收到哪些事件，再做惯性、落地缓冲和撤屏回位。Windows 11 真机验收等有安装包后再做，当前无需配置 SSH 或局域网。

## 在 Mac 上启动

在仓库根目录运行 `pnpm dev`。首次检出先运行 `pnpm install && (cd server && uv sync)`，需要本机已有 Rust、pnpm 和 uv。桌面端会尝试启动 Python 服务。若连接失败，用 `curl -fsS http://127.0.0.1:8199/health` 检查服务，未启动时在另一终端运行 `pnpm dev:server`。

1. 保持默认配置，观察自然待机，轻触头顶、脸和身体，右键检查径向菜单。普通待机和本地行为评分无需模型。
2. 在「设置 → 通用 → 自主陪伴」允许移动，划定足够容纳整个角色窗口的区域并保存。若角色在范围外，先手动拖入。只在测试窗口避让时开启「避开前台窗口，允许站在窗口上沿」。
3. 切回普通应用，给窗口上沿留出足够空间。自主行为按目标变化触发，打开开关不会立即移动。开发模式下可在角色窗口控制台查看 `window.__mochiBrain` 的目标与评分。需要稳定复现移动时使用下方原生测试。

## 变更索引

| 本地提交                        | 内容与入口                                                                                                                                                                                                |
| ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `3e509c4`、`b232696`            | [协议](docs/protocol/agent-events-v0.1.md)与[流式解析](server/src/mochi_server/agent/cue_extractor.py)。普通回复可附带一段受限上身姿态，客户端和服务端均校验角度与时长。                                  |
| `fc84832`、`b807897`            | [自主搭话频率](server/src/mochi_server/attention/engine.py)与[专注中断](apps/desktop/src/hooks/useMochiConnection.ts)。进入专注时按回合中断自主搭话，过滤迟到的文字、语音与动作。保留用户提问和约定提醒。 |
| `5639a53`、`d06764d`            | [系统感知](apps/desktop/src-tauri/src/focus.rs)、[权限与配置](docs/specs/config-format.md)。自然待机和自主选择默认开启，系统感知及移动需单独授权。自主陪伴设置仅在本机保存，不参与配置迁移。              |
| `6e76ffa`、`3031830`、`3e977f2` | 径向菜单、[VRM 驱动](apps/desktop/src/character/vrm/driver.ts)、触碰与[文件拖放反馈](apps/desktop/src/character/fileReflex.ts)。文件反馈仅在原生开发模式启用，只用扩展名分类。                            |
| `cca299c`                       | [本地决策](apps/desktop/src/brain/useAutonomy.ts)选择目标，[移动执行](apps/desktop/src/brain/roaming.ts)逐帧检查边界，[空间规划](apps/desktop/src/brain/space.ts)计算避让与落点。                         |
| `a13e136`、`e0ea4b3`            | [原生测试入口](apps/desktop/scripts/native-smoke.mjs)与[功能清单](docs/feature-list.md)。                                                                                                                 |

## 验证记录

12 月 19 日重跑了以下检查。协议 33 项、桌面 462 项、Python 714 项、Rust 14 项，共 1,223 项测试通过。类型、静态检查及 Rust 格式检查也通过。

```sh
pnpm typecheck && pnpm lint && pnpm test
(cd apps/desktop/src-tauri && cargo fmt --check && cargo clippy --locked --all-targets -- -D warnings && cargo test --locked)
```

12 月 18 日在 Mac 单屏 2 倍缩放下运行了 `pnpm smoke:native`。复测前先释放 Vite 端口 1420。测试使用同一进程的两个原生窗口，记录的 64 次位置更新均未越界。测试窗口移动后，Mochi 停止旧动作，重新发起移动时脚底与新上沿间距为零。两秒采样为 30 FPS。报告和角色画布默认保存在本地 `lab-results/`，不随 Git 提交。

**尚未验证**真实跨应用窗口选择、多屏切换、从 Finder 拖入再撤回时的鼠标穿透、不同模型体型和真实模型生成姿态的遵从度。原生测试直接触发移动，未覆盖自主决策到前台应用选择的完整链路。

## 下一步与验收条件

1. **确认拖动结束信号。** [VrmStage](apps/desktop/src/components/VrmStage.tsx) 命中角色后调用 `startDragging()`。先实测快速松手、长按拖动和移出窗口松手，核对原生移动事件及指针抬起事件。现有长按计时不能直接代表拖动结束。
2. **加入惯性和落地缓冲。** 复用 [活动范围计算](apps/desktop/src/brain/activityArea.ts)。保持用户手动定位优先，自动续移需要移动授权，整窗含底部输入区不得越界。重拖、撤权或进入专注时停止。覆盖边角、快速反向、空间不足和负坐标屏幕。
3. **处理显示器断开。** 当前检测到屏幕变化会停止移动。下一步验证撤屏后的窗口可见性，区分撤屏与用户主动把角色拖出范围，避免错误回弹。补充实际双屏断开和重新连接测试。
4. **补齐阶段验收。** 复测原生拖放和跨应用避让（上一轮执行计划已删除，验收条件见 `git show 24b0d6a:docs/specs/embodied-refactor-plan.md`）。停稳后目前不会持续跟随目标窗口。后续文件分析需用户确认，普通待机继续走本地决策。
