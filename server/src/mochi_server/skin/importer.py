"""Live2D 角色导入：标准皮肤包或零配置 Live2D 模型压缩包（.zip）。

zip 导入支持两种形态：
1. 标准皮肤包：根或单层子目录内含 skin.json（resourceType="live2d"）；
2. 零配置 Live2D 模型包：无 skin.json 但含 Cubism 3/4/5 `*.model3.json`，自动探测并生成 skin.json。
**逐成员校验解包路径落在皮肤目录内（zip-slip 防护），跳过 macOS `__MACOSX/` 垃圾目录。**
所有失败抛 HTTPException(422/409)，detail 为可读文案供前端直接展示。
"""

from __future__ import annotations

import io
import json
import posixpath
import re
import shutil
import uuid
import zipfile
from pathlib import Path

from fastapi import HTTPException
from pydantic import ValidationError

from ..paths import get_skins_dir
from ..skin_manifest import SkinManifest

MAX_ZIP_SIZE = 100 * 1024 * 1024
MAX_ZIP_ENTRIES = 1000

_ID_PATTERN = re.compile(r"^[a-z0-9][a-z0-9-]{0,31}$")
ZIP_MAGIC = b"PK\x03\x04"


def _is_ignored_zip_entry(name: str) -> bool:
    parts = [p for p in name.split("/") if p]
    return not parts or parts[0] == "__MACOSX" or parts[-1] == ".DS_Store"


def _resolve_zip_rel(prefix: str, rel: str) -> str:
    clean_rel = rel.replace("\\", "/").lstrip("/")
    if ".." in clean_rel.split("/"):
        raise HTTPException(status_code=422, detail=f"Live2D 清单包含非法相对路径：{rel}")
    joined = f"{prefix}/{clean_rel}" if prefix else clean_rel
    return posixpath.normpath(joined)


def _validate_live2d_zip(zf: zipfile.ZipFile, model_entry: str, names_set: set[str]) -> None:
    """校验 Cubism 3/4/5 `*.model3.json` 清单及引用的核心 `.moc3` 与贴图文件均在 zip 内。"""
    try:
        doc = json.loads(zf.read(model_entry))
    except (json.JSONDecodeError, UnicodeDecodeError) as exc:
        raise HTTPException(status_code=422, detail=f"Live2D 清单解析失败：{exc}") from exc

    if not isinstance(doc, dict):
        raise HTTPException(status_code=422, detail="Live2D 清单格式错误：根节点必须为 JSON 对象")
    refs = doc.get("FileReferences")
    if not isinstance(refs, dict):
        raise HTTPException(
            status_code=422,
            detail="不是有效的 Cubism 3/4/5 Live2D 模型（缺少 FileReferences）",
        )
    model_dir = model_entry.rsplit("/", 1)[0] if "/" in model_entry else ""

    moc = refs.get("Moc")
    if not isinstance(moc, str) or not moc.strip():
        raise HTTPException(status_code=422, detail="Live2D 清单缺少 Moc 模型文件引用")
    moc_entry = _resolve_zip_rel(model_dir, moc)
    if moc_entry not in names_set:
        raise HTTPException(status_code=422, detail=f"zip 内缺少 Live2D 核心文件：{moc}")

    textures = refs.get("Textures")
    if not isinstance(textures, list) or not textures:
        raise HTTPException(status_code=422, detail="Live2D 清单缺少 Textures 贴图列表")
    for tex in textures:
        if not isinstance(tex, str) or not tex.strip():
            raise HTTPException(status_code=422, detail="Live2D 贴图引用格式无效")
        tex_entry = _resolve_zip_rel(model_dir, tex)
        if tex_entry not in names_set:
            raise HTTPException(status_code=422, detail=f"zip 内缺少 Live2D 贴图文件：{tex}")


def _assert_safe_paths(zf: zipfile.ZipFile, target_dir: Path) -> None:
    """zip-slip 防护：任何成员解出 target_dir 之外即拒绝。"""
    base = target_dir.resolve()
    for name in zf.namelist():
        resolved = (base / name).resolve()
        if resolved != base and not resolved.is_relative_to(base):
            raise HTTPException(status_code=422, detail=f"zip 包含越权路径：{name}")


def _extract_safe(zf: zipfile.ZipFile, skin_dir: Path, prefix: str) -> None:
    """安全解包 zip 并剥离单层前缀目录（跳过 `__MACOSX` 与 `.DS_Store`）。"""
    prefix_slash = f"{prefix}/" if prefix else ""
    base = skin_dir.resolve()
    skin_dir.mkdir(parents=True, exist_ok=False)
    try:
        for info in zf.infolist():
            name = info.filename
            if info.is_dir() or _is_ignored_zip_entry(name):
                continue
            if prefix_slash and not name.startswith(prefix_slash):
                continue
            rel = name[len(prefix_slash) :] if prefix_slash else name
            dest = (base / rel).resolve()
            if dest != base and not dest.is_relative_to(base):
                raise HTTPException(status_code=422, detail=f"zip 包含越权路径：{name}")
            dest.parent.mkdir(parents=True, exist_ok=True)
            with zf.open(info) as src, dest.open("wb") as out:
                shutil.copyfileobj(src, out)
    except Exception:
        shutil.rmtree(skin_dir, ignore_errors=True)
        raise


def _reserve_skin_dir(skin_id: str, registry) -> None:
    if not _ID_PATTERN.match(skin_id):
        raise HTTPException(
            status_code=422, detail=f"非法皮肤 ID：{skin_id}（仅限小写字母/数字/连字符）"
        )
    if registry.has(skin_id) or (get_skins_dir(create=False) / skin_id).exists():
        raise HTTPException(status_code=409, detail=f"皮肤 ID 已存在：{skin_id}")


def import_zip_skin(
    content: bytes,
    skin_id: str | None,
    registry,
    filename: str | None = None,
) -> SkinManifest:
    """Live2D zip 皮肤包导入：支持含 skin.json 的包，或零配置原生 `.model3.json` 压缩包。"""
    if len(content) > MAX_ZIP_SIZE:
        raise HTTPException(
            status_code=422, detail=f"文件过大（zip 上限 {MAX_ZIP_SIZE // 1024 // 1024}MB）"
        )
    try:
        zf = zipfile.ZipFile(io.BytesIO(content))
    except zipfile.BadZipFile:
        raise HTTPException(status_code=422, detail="不是有效的 zip 文件") from None

    all_names = zf.namelist()
    if len(all_names) > MAX_ZIP_ENTRIES:
        raise HTTPException(status_code=422, detail=f"zip 条目过多（上限 {MAX_ZIP_ENTRIES}）")

    names = [n for n in all_names if not _is_ignored_zip_entry(n)]
    names_set = set(names)
    manifest_entry = next(
        (n for n in names if n.endswith("skin.json") and n.count("/") <= 1),
        None,
    )

    synthesized = False
    if manifest_entry is not None:
        try:
            raw = json.loads(zf.read(manifest_entry))
        except json.JSONDecodeError as exc:
            raise HTTPException(status_code=422, detail=f"skin.json 校验失败：{exc}") from exc
        if isinstance(raw, dict) and raw.get("resourceType", raw.get("resource_type")) in (
            "static",
            "vrm",
        ):
            raise HTTPException(
                status_code=422,
                detail="此角色包的格式已下线，请导入 Live2D 角色（包含 .model3.json 的 .zip 压缩包）",
            )
        try:
            manifest = SkinManifest.model_validate(raw)
        except ValidationError as exc:
            raise HTTPException(status_code=422, detail=f"skin.json 校验失败：{exc}") from exc
        prefix = manifest_entry.rsplit("/", 1)[0] if "/" in manifest_entry else ""
    else:
        model3_candidates = sorted(
            (n for n in names if n.lower().endswith(".model3.json") and n.count("/") <= 2),
            key=lambda s: (s.count("/"), len(s)),
        )
        if not model3_candidates:
            raise HTTPException(
                status_code=422,
                detail="zip 内缺少 skin.json 或 Live2D 模型清单（*.model3.json）",
            )
        model3_entry = model3_candidates[0]
        prefix = model3_entry.rsplit("/", 1)[0] if "/" in model3_entry else ""
        model3_filename = model3_entry.rsplit("/", 1)[-1]
        stem = model3_filename[: -len(".model3.json")] or (
            Path(filename).stem if filename else "Live2D"
        )
        generated_id = skin_id or f"l2d-{uuid.uuid4().hex[:12]}"
        manifest = SkinManifest(
            id=generated_id,
            name=stem,
            version="1.0.0",
            resourceType="live2d",
            modelFile=model3_filename,
            license="User Imported Live2D Model",
        )
        synthesized = True

    target_id = skin_id or manifest.id
    _reserve_skin_dir(target_id, registry)
    original_id = manifest.id
    if target_id != original_id:
        manifest = manifest.model_copy(update={"id": target_id})

    model_entry = _resolve_zip_rel(prefix, manifest.model_file)
    if model_entry not in names_set:
        raise HTTPException(status_code=422, detail=f"zip 内缺少模型文件：{manifest.model_file}")

    skin_dir = get_skins_dir() / target_id
    _assert_safe_paths(zf, skin_dir)
    _validate_live2d_zip(zf, model_entry, names_set)
    _extract_safe(zf, skin_dir, prefix)

    if synthesized or target_id != original_id:
        (skin_dir / "skin.json").write_text(
            json.dumps(
                manifest.model_dump(by_alias=True, exclude_none=True),
                ensure_ascii=False,
                indent=2,
            ),
            encoding="utf-8",
        )

    registry.add_user_skin(manifest)
    return manifest
