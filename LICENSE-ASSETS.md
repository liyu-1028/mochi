# 角色资产许可声明 / Character Assets License Notice

> 本文件是 Mochi 许可体系的组成部分。根目录 `LICENSE`（MIT）**仅覆盖源代码**；
> 仓库中的角色资产（VRM 模型、贴图、动作数据等）
> **不包含在 MIT 授权范围内**，按本文件及各资产目录内的独立许可条款发布。
>

## 1. 内置角色资产（逐条登记）

| 资产目录 | 名称 | 作者 | 许可条款 | 备注 |
| --- | --- | --- | --- | --- |
| `assets/skins/mochi-vrm/` | VRM1_Constraint_Twist_Sample | pixiv Inc.（three-vrm 示例） | [VRM Public License 1.0](https://vrm.dev/licenses/1.0/) 与模型内许可设置 | VRM 1.0；Bone 型 LookAt；`scripts/download-vrm-assets.mjs` 固定 commit 下载 |
| `assets/VRMA_MotionPack/` | 用户下载的 VRoid 官方七动作包 | pixiv Inc. / VRoid Project | 原始说明：允许本地使用与修改；禁止未经许可分发可提取的动作；商用须署名 | 本版本由维护者确认获准随安装包分发五个选定动作；保留作者署名；原始文件不单独公开 |
| `server/src/mochi_server/motion/defaults/mochi-vrm/motions/think.vrma` | 思考（Thinking） | 来源为 [tk256ailab/vrm-viewer](https://github.com/tk256ailab/vrm-viewer/blob/main/VRMA/Thinking.vrma) | 维护者确认 Mochi 获准公开上传原始文件并随安装包分发 | 保留原始动作文件及来源署名 |
| `server/src/mochi_server/motion/defaults/mochi-vrm/motions/shy_shake.vrma` | 害羞（Bashful） | 来源为 [Shapeweld](https://shapeweld.com/tools/vrm-animations#the-clips) | [Shapeweld 素材条款](https://shapeweld.com/terms)，维护者确认 Mochi 获准公开上传原始文件并随安装包分发 | 保留原始动作文件及来源署名 |
<!-- 2026-09-28：内置静态皮肤（pikachu/eevee/snorlax，pokesprite）已随静态皮肤类型下线移除。
历史版本（≤ 2026-09-28 之前）曾包含上述三只精灵图皮肤，许可：© Nintendo / Creatures Inc. / GAME FREAK inc.
（精灵图来源：<https://github.com/msikma/pokesprite>）。 -->

## 2. 第三方皮肤包（skin.json 许可字段）

角色清单的 `license` 字段用于记录许可。分发第三方 VRM 或 VRMA 时须遵循对应素材的许可和署名要求。

## 3. 免责声明

角色资产按「现状」提供。资产引发的授权纠纷由资产提供者承担，
Mochi 项目保留在接到有效权利通知后下架相关资产的权利。

## 4. README 演示素材

`docs/images/mochi-dance.gif` 为应用实际播放的短录制，无配乐。角色为上述
pixiv VRM 示例；演示动作「愛包ダンスホール」作者为八ツ橋まろん
（Maron Yatsuhashi）。原包 `Terms_of_service.txt` 允许视频与影像作品使用，
禁止未授权再分发原始动作；GIF 仅包含渲染画面。本版本由维护者确认已获随安装包分发授权；
该动作仅作为应用内置动作提供，署名保持不变，原始素材不单独公开。
作者说明：[动作使用指引](https://maron.fanbox.cc/posts/6813390)。

默认角色的内嵌元数据声明允许再分发和修改后再分发，版权为
(c) 2022 pixiv Inc.；保持原始模型及许可设置。three-vrm 渲染库的 MIT 许可
与模型的 VRM 许可分别适用。角色目录的 README 同时随前端资产打包。
