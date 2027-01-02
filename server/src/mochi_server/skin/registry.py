"""皮肤注册表（M1-S1，功能清单 3.2/3.3）：内置常量表 + 用户目录扫描。

内置皮肤经前端资产链路分发（base URL 相对 ``/skins/<id>``）；用户皮肤存
``<userData>/skins/<id>/``，经 sidecar 路由分发（绝对 URL，ADR-0006 D2）。
"""

from __future__ import annotations

import json
import logging
import shutil
import threading

from pydantic import ValidationError

from ..paths import get_skins_dir
from ..skin_manifest import SkinManifest, SkinSummary, manifest_to_summary

logger = logging.getLogger(__name__)

# 历史兼容说明：配置里可能残留 active_skin="default"（旧内置静态皮肤占位）；
# 静态类型已下线，该值解析不到任何皮肤（get 返回 None → 前端走未设置路径）。

# 默认内置角色（纯 Live2D 2.5D 路线）
DEFAULT_BUILTIN_SKIN_ID = "mochi-live2d-hiyori"

BUILTIN_SKINS: list[SkinManifest] = [
    SkinManifest(
        id="mochi-live2d-hiyori",
        name="Mochi · Hiyori",
        version="1.0.0",
        resourceType="live2d",
        license="Live2D Free Material License Agreement",
        modelFile="Hiyori.model3.json",
        credits={"model": "Live2D Inc. (Hiyori Sample Model)"},
    ),
    SkinManifest(
        id="mochi-live2d-mao",
        name="Mochi · Mao",
        version="1.0.0",
        resourceType="live2d",
        license="Live2D Free Material License Agreement",
        modelFile="Mao.model3.json",
        credits={"model": "Live2D Inc. (Mao Sample Model)"},
    ),
]
_BUILTIN_BY_ID = {m.id: m for m in BUILTIN_SKINS}
_BUILTIN_BASE_URLS: dict[str, str] = {
    "mochi-live2d-hiyori": "/live2d/Hiyori",
    "mochi-live2d-mao": "/live2d/Mao",
}


class SkinRegistry:
    """皮肤注册表。用户皮肤在构造时扫描一次，import/delete 后增量维护。"""

    def __init__(self, http_base_url: str = "") -> None:
        # http_base_url 用于拼用户皮肤资源 URL（lifespan 端口确定后注入）。
        self._http_base_url = http_base_url
        self._lock = threading.RLock()
        self._user_skins: dict[str, SkinManifest] = {}
        self.reload()

    def set_base_url(self, url: str) -> None:
        self._http_base_url = url

    def user_base_url(self, skin_id: str) -> str:
        """用户皮肤资源基址（绝对 URL，经 sidecar 路由分发）。"""
        return f"{self._http_base_url}/user-skins/{skin_id}"

    # ------------------------------------------------------------------
    # 查询
    # ------------------------------------------------------------------

    def list_all(self) -> list[SkinSummary]:
        self.reload()  # 读时扫描：手动放置/外部变更即时可见
        with self._lock:
            user_manifests = list(self._user_skins.values())
        builtin = [
            manifest_to_summary(
                m,
                source="builtin",
                base_url=_BUILTIN_BASE_URLS.get(m.id, f"/skins/{m.id}"),
            )
            for m in BUILTIN_SKINS
        ]
        users = [
            manifest_to_summary(m, source="user", base_url=self.user_base_url(m.id))
            for m in user_manifests
        ]
        # 用户 id 与内置冲突时保留内置项（与 get 同口径：内置优先），过滤掉同 id 用户条目
        return builtin if not users else builtin + [u for u in users if u.id not in _BUILTIN_BY_ID]

    def get(self, skin_id: str) -> SkinManifest | None:
        if skin_id in _BUILTIN_BY_ID:
            return _BUILTIN_BY_ID[skin_id]
        with self._lock:
            cached = self._user_skins.get(skin_id)
        if cached is not None:
            return cached
        self.reload()
        with self._lock:
            return self._user_skins.get(skin_id)

    def has_cached(self, skin_id: str) -> bool:
        """无磁盘扫描的快速内存命中检查，供静态资源高频请求使用。"""
        if skin_id in _BUILTIN_BY_ID:
            return True
        with self._lock:
            return skin_id in self._user_skins

    def is_builtin(self, skin_id: str) -> bool:
        return skin_id in _BUILTIN_BY_ID

    def has(self, skin_id: str) -> bool:
        return self.get(skin_id) is not None

    # ------------------------------------------------------------------
    # 变更
    # ------------------------------------------------------------------

    def add_user_skin(self, manifest: SkinManifest) -> None:
        with self._lock:
            self._user_skins[manifest.id] = manifest

    def delete(self, skin_id: str) -> bool:
        """删除用户皮肤；返回目录是否被移除。"""
        self.reload()
        with self._lock:
            if self._user_skins.pop(skin_id, None) is None:
                return False
        skin_dir = get_skins_dir() / skin_id
        try:
            shutil.rmtree(skin_dir)
        except FileNotFoundError:
            pass
        except OSError as exc:
            logger.error("删除用户皮肤目录失败：%s（%s）", skin_id, exc)
            raise
        return True

    def reload(self) -> None:
        """先扫描构建局部字典再原子替换，避免并发读遇到短暂空字典 404。"""
        scanned = self._scan_user_skins()
        with self._lock:
            self._user_skins = scanned

    # ------------------------------------------------------------------
    # 内部
    # ------------------------------------------------------------------

    def _scan_user_skins(self) -> dict[str, SkinManifest]:
        scanned: dict[str, SkinManifest] = {}
        skins_dir = get_skins_dir(create=False)
        if not skins_dir.exists():
            return scanned
        for entry in sorted(skins_dir.iterdir()):
            manifest_path = entry / "skin.json"
            if not entry.is_dir() or not manifest_path.is_file():
                continue
            try:
                raw = json.loads(manifest_path.read_text(encoding="utf-8"))
                if isinstance(raw, dict) and raw.get("resourceType", raw.get("resource_type")) in (
                    "static",
                    "vrm",
                ):
                    continue
                manifest = SkinManifest.model_validate(raw)
            except (OSError, json.JSONDecodeError, ValidationError) as exc:
                logger.warning("用户皮肤 %s 清单校验失败，跳过：%s", entry.name, exc)
                continue
            if manifest.id != entry.name:
                logger.warning(
                    "用户皮肤目录名 %s 与 skin.json id=%s 不一致，跳过以防寻址与删除错位",
                    entry.name,
                    manifest.id,
                )
                continue
            scanned[manifest.id] = manifest
        return scanned
