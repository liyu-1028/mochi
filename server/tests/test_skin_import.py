"""Live2D 皮肤导入测试：标准 zip、零配置 .model3.json zip、校验、zip-slip 与旧格式拦截。"""

from __future__ import annotations

import io
import json
import zipfile

import pytest
from fastapi.testclient import TestClient

from mochi_server.config import AppConfig
from mochi_server.main import create_app
from mochi_server.paths import get_skins_dir


def _live2d_zip(
    *,
    with_skin_json: bool = True,
    skin_id: str = "my-l2d",
    prefix: str = "MyChar",
    include_moc: bool = True,
    include_texture: bool = True,
    extra_entries: dict[str, bytes] | None = None,
) -> bytes:
    buf = io.BytesIO()
    p = f"{prefix}/" if prefix else ""
    model3 = {
        "Version": 3,
        "FileReferences": {
            "Moc": "MyChar.moc3",
            "Textures": ["MyChar.2048/texture_00.png"],
            "Physics": "MyChar.physics3.json",
        },
    }
    with zipfile.ZipFile(buf, "w") as zf:
        if with_skin_json:
            zf.writestr(
                f"{p}skin.json",
                json.dumps(
                    {
                        "id": skin_id,
                        "name": "MyL2D",
                        "resourceType": "live2d",
                        "modelFile": "MyChar.model3.json",
                    }
                ),
            )
        zf.writestr(f"{p}MyChar.model3.json", json.dumps(model3))
        if include_moc:
            zf.writestr(f"{p}MyChar.moc3", b"MOC3fake")
        if include_texture:
            zf.writestr(f"{p}MyChar.2048/texture_00.png", b"\x89PNG\r\n\x1a\n")
        zf.writestr(f"{p}MyChar.physics3.json", "{}")
        zf.writestr("__MACOSX/MyChar/._MyChar.model3.json", b"junk")
        for path, data in (extra_entries or {}).items():
            zf.writestr(path, data)
    return buf.getvalue()


@pytest.fixture
def client() -> TestClient:
    with TestClient(create_app(config=AppConfig())) as c:
        yield c


def _post(client, content: bytes, filename="up.zip", **forms):
    return client.post(
        "/skins/import", files={"file": (filename, content, "application/octet-stream")}, data=forms
    )


def test_import_zip_live2d_with_manifest_succeeds(client):
    resp = _post(client, _live2d_zip(with_skin_json=True), filename="my-l2d.zip")
    assert resp.status_code == 201
    body = resp.json()
    assert body["id"] == "my-l2d"
    assert body["source"] == "user"
    assert body["resourceType"] == "live2d"
    assert body["modelFile"] == "MyChar.model3.json"
    assert (get_skins_dir() / "my-l2d" / "MyChar.moc3").is_file()
    assert not (get_skins_dir() / "my-l2d" / "__MACOSX").exists()
    assert client.get("/user-skins/my-l2d/MyChar.model3.json").status_code == 200


def test_import_zip_live2d_zero_config_auto_synthesizes_skin_json(client):
    resp = _post(client, _live2d_zip(with_skin_json=False), filename="MyChar.zip")
    assert resp.status_code == 201
    body = resp.json()
    assert body["id"].startswith("l2d-")
    assert body["name"] == "MyChar"
    assert body["resourceType"] == "live2d"
    assert body["modelFile"] == "MyChar.model3.json"
    assert (get_skins_dir() / body["id"] / "skin.json").is_file()
    assert (get_skins_dir() / body["id"] / "MyChar.2048" / "texture_00.png").is_file()


def test_import_zip_live2d_missing_moc_or_texture_422(client):
    resp_moc = _post(client, _live2d_zip(include_moc=False), filename="nomoc.zip")
    assert resp_moc.status_code == 422
    assert "核心文件" in resp_moc.json()["detail"]

    resp_tex = _post(client, _live2d_zip(include_texture=False), filename="notex.zip")
    assert resp_tex.status_code == 422
    assert "贴图文件" in resp_tex.json()["detail"]


def test_import_zip_missing_model_file_422(client):
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as zf:
        zf.writestr(
            "skin.json",
            json.dumps(
                {"id": "z2", "name": "Z", "resourceType": "live2d", "modelFile": "nope.model3.json"}
            ),
        )
    resp = _post(client, buf.getvalue())
    assert resp.status_code == 422
    assert "模型文件" in resp.json()["detail"]


def test_import_zip_legacy_static_and_vrm_rejected_friendly(client):
    for legacy_type in ("static", "vrm"):
        buf = io.BytesIO()
        with zipfile.ZipFile(buf, "w") as zf:
            zf.writestr(
                "skin.json",
                json.dumps(
                    {
                        "id": f"old-{legacy_type}",
                        "name": "O",
                        "resourceType": legacy_type,
                        "modelFile": "model.vrm",
                    }
                ),
            )
        resp = _post(client, buf.getvalue())
        assert resp.status_code == 422
        assert "格式已下线" in resp.json()["detail"]


def test_import_zip_conflict_409(client):
    assert _post(client, _live2d_zip(), skin_id="dup").status_code == 201
    assert _post(client, _live2d_zip(), skin_id="dup").status_code == 409
    assert _post(client, _live2d_zip(), skin_id="mochi-live2d-hiyori").status_code == 409


def test_import_zip_bad_id_422(client):
    assert _post(client, _live2d_zip(), skin_id="Bad_ID").status_code == 422


def test_import_zip_missing_manifest_and_model3_422(client):
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as zf:
        zf.writestr("readme.txt", b"hello")
    resp = _post(client, buf.getvalue())
    assert resp.status_code == 422
    assert "model3.json" in resp.json()["detail"]


def test_import_zip_bad_manifest_422(client):
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as zf:
        zf.writestr("skin.json", "{broken")
    assert _post(client, buf.getvalue()).status_code == 422


def test_import_zip_slip_blocked(client):
    resp = _post(
        client,
        _live2d_zip(skin_id="slip", extra_entries={"../evil.png": b"x"}),
    )
    assert resp.status_code == 422
    assert "越权路径" in resp.json()["detail"]
    assert not (get_skins_dir() / "slip").exists()


def test_import_non_zip_or_raw_vrm_rejected_friendly(client):
    for content, name in (
        (b"\x89PNG\r\n\x1a\n" + b"\x00" * 16, "pic.png"),
        (b"glTF\x02\x00\x00\x00", "old.vrm"),
        (b"\x00\x01\x02\x03garbage", "up.bin"),
    ):
        resp = _post(client, content, filename=name)
        assert resp.status_code == 422
        assert "Live2D" in resp.json()["detail"]


def test_import_zip_bomb_entry_limit_blocked_and_cleaned(client, monkeypatch):
    from mochi_server.skin import importer

    monkeypatch.setattr(importer, "MAX_ENTRY_UNCOMPRESSED_BYTES", 1024)
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        zf.writestr(
            "MyChar/MyChar.model3.json",
            json.dumps(
                {
                    "Version": 3,
                    "FileReferences": {
                        "Moc": "MyChar.moc3",
                        "Textures": ["MyChar.2048/texture_00.png"],
                    },
                }
            ),
        )
        zf.writestr("MyChar/MyChar.moc3", b"A" * 4096)
        zf.writestr("MyChar/MyChar.2048/texture_00.png", b"\x89PNG\r\n\x1a\n")
    resp = _post(client, buf.getvalue(), skin_id="bomb-entry")
    assert resp.status_code == 422
    assert "解压体积超限" in resp.json()["detail"]
    assert not (get_skins_dir() / "bomb-entry").exists()


def test_import_zip_symlink_entry_blocked(client):
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as zf:
        zf.writestr(
            "MyChar/MyChar.model3.json",
            json.dumps(
                {
                    "Version": 3,
                    "FileReferences": {
                        "Moc": "MyChar.moc3",
                        "Textures": ["MyChar.2048/texture_00.png"],
                    },
                }
            ),
        )
        zf.writestr("MyChar/MyChar.moc3", b"MOC3")
        zf.writestr("MyChar/MyChar.2048/texture_00.png", b"\x89PNG")
        info = zipfile.ZipInfo("MyChar/link.txt")
        info.external_attr = 0o120777 << 16
        zf.writestr(info, "/etc/passwd")
    resp = _post(client, buf.getvalue(), skin_id="sym-l2d")
    assert resp.status_code == 422
    assert "符号链接" in resp.json()["detail"]
    assert not (get_skins_dir() / "sym-l2d").exists()


def test_import_skin_streaming_upload_size_limit(client, monkeypatch):
    from mochi_server.api import skin_routes

    monkeypatch.setattr(skin_routes, "MAX_ZIP_SIZE", 512)
    resp = _post(client, _live2d_zip(with_skin_json=True), filename="too-big.zip")
    assert resp.status_code == 422
    assert "文件过大" in resp.json()["detail"]


def test_import_zip_with_windows_backslash_entries_succeeds(client):
    buf = io.BytesIO()
    model3 = {
        "Version": 3,
        "FileReferences": {
            "Moc": "WinChar.moc3",
            "Textures": ["WinChar.2048\\texture_00.png"],
        },
    }
    with zipfile.ZipFile(buf, "w") as zf:
        zf.writestr(
            "WinChar\\skin.json",
            json.dumps(
                {
                    "id": "win-l2d",
                    "name": "WinL2D",
                    "resourceType": "live2d",
                    "modelFile": "WinChar.model3.json",
                }
            ),
        )
        zf.writestr("WinChar\\WinChar.model3.json", json.dumps(model3))
        zf.writestr("WinChar\\WinChar.moc3", b"MOC3win")
        zf.writestr("WinChar\\WinChar.2048\\texture_00.png", b"\x89PNG\r\n\x1a\n")
    resp = _post(client, buf.getvalue(), filename="win-l2d.zip")
    assert resp.status_code == 201
    assert resp.json()["id"] == "win-l2d"
    assert (get_skins_dir() / "win-l2d" / "WinChar.2048" / "texture_00.png").is_file()
