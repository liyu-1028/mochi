"""皮肤 REST 端点测试（纯 Live2D 路线）：列表/删除/active 回退/用户资源分发。"""

from __future__ import annotations

import json

import pytest
from fastapi.testclient import TestClient

from mochi_server.config import AppConfig
from mochi_server.main import create_app
from mochi_server.paths import get_skins_dir


@pytest.fixture
def client() -> TestClient:
    with TestClient(create_app(config=AppConfig())) as c:
        yield c


def _write_user_skin(
    skin_id: str, filename: str = "model.model3.json", *, resource_type="live2d"
) -> None:
    skin_dir = get_skins_dir() / skin_id
    skin_dir.mkdir(parents=True, exist_ok=True)
    (skin_dir / filename).write_bytes(b'{"Version":3}')
    manifest = {
        "id": skin_id,
        "name": skin_id,
        "resourceType": resource_type,
        "modelFile": filename,
    }
    (skin_dir / "skin.json").write_text(json.dumps(manifest), encoding="utf-8")


def test_list_skins_builtin_by_default(client):
    skins = client.get("/skins").json()
    assert [s["id"] for s in skins] == ["mochi-live2d-hiyori", "mochi-live2d-mao"]
    assert all(s["source"] == "builtin" and s["resourceType"] == "live2d" for s in skins)

    _write_user_skin("mycat")
    skins = client.get("/skins").json()
    mycat = next((s for s in skins if s["id"] == "mycat"), None)
    assert mycat is not None
    assert mycat["source"] == "user"
    assert mycat["resourceBaseUrl"].startswith("http://127.0.0.1:")
    assert mycat["resourceBaseUrl"].endswith("/user-skins/mycat")
    assert mycat["modelFile"] == "model.model3.json"


def test_delete_unknown_404(client):
    assert client.delete("/skins/nope").status_code == 404


def test_delete_user_skin(client):
    _write_user_skin("gone")
    assert client.delete("/skins/gone").status_code == 204
    assert not any(s["id"] == "gone" for s in client.get("/skins").json())


def test_delete_active_skin_falls_back_to_empty(client):
    _write_user_skin("doomed")
    assert client.put("/config/character", json={"activeSkin": "doomed"}).status_code == 200

    assert client.delete("/skins/doomed").status_code == 204
    assert client.get("/config/character").json()["activeSkin"] == ""


def test_user_skin_file_served(client):
    _write_user_skin("served")
    resp = client.get("/user-skins/served/model.model3.json")
    assert resp.status_code == 200
    assert resp.content == b'{"Version":3}'


def test_user_skin_file_missing_404(client):
    assert client.get("/user-skins/nobody/model.model3.json").status_code == 404


def test_user_skin_path_traversal_blocked(client):
    _write_user_skin("trav")
    resp = client.get("/user-skins/trav/%2e%2e/%2e%2e/config.toml")
    assert resp.status_code == 404


def test_legacy_vrm_builtin_migrates_to_live2d_and_builtins_protected(client):
    assert client.put("/config/character", json={"activeSkin": "mochi-vrm"}).status_code == 422
    assert client.delete("/skins/mochi-live2d-hiyori").status_code == 403
    assert client.delete("/skins/mochi-live2d-mao").status_code == 403
    assert client.get("/config/character").json()["activeSkin"] == "mochi-live2d-hiyori"


def test_removed_active_vrm_is_migrated_to_live2d():
    config = AppConfig()
    config.character.active_skin = "mochi-vrm"
    with TestClient(create_app(config=config)) as client:
        assert client.get("/config/character").json()["activeSkin"] == "mochi-live2d-hiyori"
        assert [s["id"] for s in client.get("/skins").json()] == [
            "mochi-live2d-hiyori",
            "mochi-live2d-mao",
        ]


def test_upgrade_keeps_user_live2d_skin_and_serves_its_files():
    _write_user_skin("legacy-user", "legacy.model3.json", resource_type="live2d")
    config = AppConfig()
    config.character.active_skin = "legacy-user"
    with TestClient(create_app(config=config)) as client:
        assert client.get("/config/character").json()["activeSkin"] == "legacy-user"
        assert any(skin["id"] == "legacy-user" for skin in client.get("/skins").json())
        assert client.get("/user-skins/legacy-user/legacy.model3.json").status_code == 200
        assert client.post("/skins/import-motion-pack").status_code == 405
