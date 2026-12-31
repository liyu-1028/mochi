"""SkinRegistry 测试（纯 Live2D 路线）：内置角色 + 用户目录扫描 + 增删查。"""

from __future__ import annotations

import json

from mochi_server.paths import get_skins_dir
from mochi_server.skin.registry import SkinRegistry


def _write_user_skin(skin_id: str, **over) -> None:
    skin_dir = get_skins_dir() / skin_id
    skin_dir.mkdir(parents=True, exist_ok=True)
    manifest = {
        "id": skin_id,
        "name": skin_id,
        "resourceType": "live2d",
        "modelFile": "model.model3.json",
        **over,
    }
    (skin_dir / "skin.json").write_text(json.dumps(manifest), encoding="utf-8")


def test_scan_user_skin():
    _write_user_skin("mycat")
    registry = SkinRegistry(http_base_url="http://127.0.0.1:8199")

    summaries = registry.list_all()
    mycat = next((s for s in summaries if s.id == "mycat"), None)
    assert mycat is not None
    assert mycat.source == "user"
    assert mycat.resource_base_url == "http://127.0.0.1:8199/user-skins/mycat"
    assert registry.has("mycat")


def test_list_all_builtin_live2d_skins_without_user_skins():
    registry = SkinRegistry()
    summaries = registry.list_all()
    ids = [s.id for s in summaries]
    assert ids == ["mochi-live2d-hiyori", "mochi-live2d-mao"]
    assert all(s.source == "builtin" and s.resource_type == "live2d" for s in summaries)
    assert registry.is_builtin("mochi-live2d-hiyori")
    assert not registry.has("mochi-vrm")
    assert registry.get("mochi-live2d-hiyori") is not None


def test_scan_skips_corrupt_and_legacy_vrm_manifest():
    broken = get_skins_dir() / "broken"
    broken.mkdir(parents=True, exist_ok=True)
    (broken / "skin.json").write_text("{not json", encoding="utf-8")
    _write_user_skin("legacy-vrm", resourceType="vrm", modelFile="model.vrm")

    registry = SkinRegistry()
    assert not registry.has("broken")
    assert not registry.has("legacy-vrm")
    assert [s.id for s in registry.list_all()] == ["mochi-live2d-hiyori", "mochi-live2d-mao"]


def test_get_unknown_skin_returns_none():
    registry = SkinRegistry()
    assert registry.get("default") is None
    assert registry.has("default") is False


def test_delete_user_skin_removes_dir():
    _write_user_skin("gone")
    registry = SkinRegistry()
    assert registry.has("gone")

    assert registry.delete("gone") is True
    assert not registry.has("gone")
    assert not (get_skins_dir() / "gone").exists()

    assert registry.delete("gone") is False
