"""skin.json 清单模型测试（纯 Live2D 路线）：校验/默认值/别名。"""

from __future__ import annotations

import pytest
from pydantic import ValidationError

from mochi_server.skin_manifest import (
    SkinManifest,
    SkinSummary,
    manifest_to_summary,
)


def _minimal(**over) -> dict:
    return {
        "id": "t",
        "name": "T",
        "resourceType": "live2d",
        "modelFile": "model.model3.json",
        **over,
    }


def test_minimal_manifest_defaults():
    m = SkinManifest.model_validate(_minimal())
    assert m.resource_type == "live2d"
    assert m.version == "1.0.0"
    assert m.credits == {}


def test_id_pattern_enforced():
    for bad in ("UPPER", "-leading", "with_underscore", "a" * 33, ""):
        with pytest.raises(ValidationError):
            SkinManifest.model_validate(_minimal(id=bad))
    for good in ("a", "mochi-hiyori", "l2d-mochi"):
        assert SkinManifest.model_validate(_minimal(id=good)).id == good


def test_resource_type_only_accepts_live2d():
    """静态与 VRM 类型已下线：仅接受 live2d。"""
    with pytest.raises(ValidationError):
        SkinManifest.model_validate(_minimal(resourceType="static"))
    with pytest.raises(ValidationError):
        SkinManifest.model_validate(_minimal(resourceType="vrm"))
    l2d = SkinManifest.model_validate(
        _minimal(resourceType="live2d", modelFile="Hiyori.model3.json")
    )
    assert l2d.resource_type == "live2d"


def test_model_file_required():
    with pytest.raises(ValidationError):
        SkinManifest.model_validate({"id": "t", "name": "T", "resourceType": "live2d"})


def test_camel_and_snake_case_both_accepted():
    by_snake = SkinManifest.model_validate(
        {"id": "t", "name": "T", "resource_type": "live2d", "model_file": "model.model3.json"}
    )
    assert by_snake.model_dump(by_alias=True) == SkinManifest.model_validate(_minimal()).model_dump(
        by_alias=True
    )


def test_dump_by_alias_roundtrip():
    m = SkinManifest.model_validate(_minimal(license="MIT"))
    dumped = m.model_dump(by_alias=True, exclude_none=True)
    assert dumped["resourceType"] == "live2d"
    assert dumped["modelFile"] == "model.model3.json"
    assert SkinManifest.model_validate(dumped).id == "t"


def test_manifest_to_summary():
    m = SkinManifest.model_validate(_minimal(license="MIT", credits={"model": "X"}))
    s = manifest_to_summary(m, source="user", base_url="http://127.0.0.1:8199/user-skins/t")
    assert isinstance(s, SkinSummary)
    assert s.source == "user"
    assert s.resource_base_url.endswith("/user-skins/t")
    dumped = s.model_dump(by_alias=True)
    assert dumped["resourceBaseUrl"] == s.resource_base_url
    assert dumped["resourceType"] == "live2d"


def test_summary_carries_full_manifest_for_rendering():
    m = SkinManifest.model_validate(
        _minimal(
            actions=[
                {
                    "id": "flick_head",
                    "agentSelectable": True,
                }
            ],
        )
    )
    dumped = manifest_to_summary(
        m, source="user", base_url="http://127.0.0.1:8199/user-skins/t"
    ).model_dump(by_alias=True, exclude_none=True)
    assert dumped["modelFile"] == "model.model3.json"
    assert dumped["actions"][0]["id"] == "flick_head"
    assert dumped["actions"][0]["agentSelectable"]
