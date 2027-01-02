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
import os
import posixpath
import re
import shutil
import stat
import uuid
import zipfile
import zlib
from pathlib import Path
from typing import IO

from fastapi import HTTPException
from pydantic import ValidationError

from ..paths import get_skins_dir
from ..skin_manifest import SkinManifest

MAX_ZIP_SIZE = 100 * 1024 * 1024
MAX_ZIP_ENTRIES = 1000
MAX_MANIFEST_BYTES = 2 * 1024 * 1024
MAX_ENTRY_UNCOMPRESSED_BYTES = 50 * 1024 * 1024
MAX_TOTAL_UNCOMPRESSED_BYTES = 300 * 1024 * 1024
_COPY_CHUNK_SIZE = 64 * 1024

_ID_PATTERN = re.compile(r"^[a-z0-9][a-z0-9-]{0,31}$")
ZIP_MAGIC = b"PK\x03\x04"


def _normalize_zip_name(name: str) -> str:
    return name.replace("\\", "/")


def _is_symlink_entry(info: zipfile.ZipInfo) -> bool:
    return stat.S_ISLNK(info.external_attr >> 16)


def _is_ignored_zip_entry(name: str) -> bool:
    parts = [p for p in _normalize_zip_name(name).split("/") if p]
    return not parts or parts[0] == "__MACOSX" or parts[-1] == ".DS_Store"


def _read_entry_bounded(
    zf: zipfile.ZipFile,
    entry: zipfile.ZipInfo | str,
    max_bytes: int,
    label: str,
) -> bytes:
    """带硬字节上限读取 zip 内单个条目，防止高压缩比 JSON 引发内存 OOM。"""
    try:
        with zf.open(entry) as src:
            data = src.read(max_bytes + 1)
    except KeyError as exc:
        raise HTTPException(status_code=422, detail=f"zip 缺少条目：{label}") from exc
    except (RuntimeError, zlib.error, zipfile.BadZipFile) as exc:
        raise HTTPException(status_code=422, detail=f"zip 读取 {label} 失败：{exc}") from exc
    if len(data) > max_bytes:
        raise HTTPException(
            status_code=422,
            detail=f"{label}过大（上限 {max_bytes // 1024 // 1024}MB）",
        )
    return data


def _resolve_zip_rel(prefix: str, rel: str) -> str:
    clean_rel = rel.replace("\\", "/").lstrip("/")
    if ".." in clean_rel.split("/"):
        raise HTTPException(status_code=422, detail=f"Live2D 清单包含非法相对路径：{rel}")
    joined = f"{prefix}/{clean_rel}" if prefix else clean_rel
    return posixpath.normpath(joined)


def _validate_live2d_zip(
    zf: zipfile.ZipFile,
    model_entry: str,
    info_by_norm: dict[str, zipfile.ZipInfo],
) -> None:
    """校验 Cubism 3/4/5 `*.model3.json` 清单及引用的核心 `.moc3` 与贴图文件均在 zip 内。"""
    raw_bytes = _read_entry_bounded(
        zf, info_by_norm[model_entry], MAX_MANIFEST_BYTES, "Live2D 清单"
    )
    try:
        doc = json.loads(raw_bytes)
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
    if moc_entry not in info_by_norm:
        raise HTTPException(status_code=422, detail=f"zip 内缺少 Live2D 核心文件：{moc}")

    textures = refs.get("Textures")
    if not isinstance(textures, list) or not textures:
        raise HTTPException(status_code=422, detail="Live2D 清单缺少 Textures 贴图列表")
    for tex in textures:
        if not isinstance(tex, str) or not tex.strip():
            raise HTTPException(status_code=422, detail="Live2D 贴图引用格式无效")
        tex_entry = _resolve_zip_rel(model_dir, tex)
        if tex_entry not in info_by_norm:
            raise HTTPException(status_code=422, detail=f"zip 内缺少 Live2D 贴图文件：{tex}")


def _assert_safe_paths(zf: zipfile.ZipFile, target_dir: Path) -> None:
    """zip-slip 与符号链接防护：任何越权路径、绝对路径或 symlink 成员即拒绝。"""
    base = target_dir.resolve()
    for info in zf.infolist():
        norm = _normalize_zip_name(info.filename)
        if _is_ignored_zip_entry(norm):
            continue
        if _is_symlink_entry(info):
            raise HTTPException(status_code=422, detail=f"zip 包含非法符号链接：{info.filename}")
        if norm.startswith("/") or (len(norm) >= 2 and norm[1] == ":"):
            raise HTTPException(status_code=422, detail=f"zip 包含越权路径：{info.filename}")
        resolved = (base / norm).resolve()
        if (not info.is_dir() and resolved == base) or not resolved.is_relative_to(base):
            raise HTTPException(status_code=422, detail=f"zip 包含越权路径：{info.filename}")


def _extract_safe(zf: zipfile.ZipFile, skin_dir: Path, prefix: str) -> None:
    """安全解包 zip：剥离单层前缀、拦截 symlink 与越权路径，并硬限实际解压字节数（防 ZIP 炸弹）。"""
    prefix_slash = f"{prefix}/" if prefix else ""
    base = skin_dir.resolve()
    skin_dir.mkdir(parents=True, exist_ok=False)
    total_written = 0
    try:
        for info in zf.infolist():
            norm = _normalize_zip_name(info.filename)
            if info.is_dir() or _is_ignored_zip_entry(norm):
                continue
            if _is_symlink_entry(info):
                raise HTTPException(
                    status_code=422, detail=f"zip 包含非法符号链接：{info.filename}"
                )
            if prefix_slash and not norm.startswith(prefix_slash):
                continue
            rel = norm[len(prefix_slash) :] if prefix_slash else norm
            dest = (base / rel).resolve()
            if dest == base or not dest.is_relative_to(base):
                raise HTTPException(status_code=422, detail=f"zip 包含越权路径：{info.filename}")
            entry_written = 0
            try:
                dest.parent.mkdir(parents=True, exist_ok=True)
                with zf.open(info) as src, dest.open("wb") as out:
                    while True:
                        chunk = src.read(_COPY_CHUNK_SIZE)
                        if not chunk:
                            break
                        entry_written += len(chunk)
                        if entry_written > MAX_ENTRY_UNCOMPRESSED_BYTES:
                            raise HTTPException(
                                status_code=422,
                                detail=(
                                    f"zip 单文件解压体积超限"
                                    f"（上限 {MAX_ENTRY_UNCOMPRESSED_BYTES // 1024 // 1024}MB）"
                                ),
                            )
                        total_written += len(chunk)
                        if total_written > MAX_TOTAL_UNCOMPRESSED_BYTES:
                            raise HTTPException(
                                status_code=422,
                                detail=(
                                    f"zip 总解压体积超限"
                                    f"（上限 {MAX_TOTAL_UNCOMPRESSED_BYTES // 1024 // 1024}MB）"
                                ),
                            )
                        out.write(chunk)
            except (RuntimeError, zlib.error, zipfile.BadZipFile, OSError) as exc:
                raise HTTPException(status_code=422, detail=f"zip 解压失败：{exc}") from exc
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
    content: bytes | IO[bytes],
    skin_id: str | None,
    registry,
    filename: str | None = None,
) -> SkinManifest:
    """Live2D zip 皮肤包导入：支持含 skin.json 的包，或零配置原生 `.model3.json` 压缩包。"""
    if isinstance(content, bytes):
        zip_size = len(content)
        stream: IO[bytes] = io.BytesIO(content)
    else:
        content.seek(0, os.SEEK_END)
        zip_size = content.tell()
        content.seek(0)
        stream = content

    if zip_size > MAX_ZIP_SIZE:
        raise HTTPException(
            status_code=422, detail=f"文件过大（zip 上限 {MAX_ZIP_SIZE // 1024 // 1024}MB）"
        )
    try:
        zf_ctx = zipfile.ZipFile(stream)
    except zipfile.BadZipFile:
        raise HTTPException(status_code=422, detail="不是有效的 zip 文件") from None

    with zf_ctx as zf:
        all_infos = zf.infolist()
        if len(all_infos) > MAX_ZIP_ENTRIES:
            raise HTTPException(status_code=422, detail=f"zip 条目过多（上限 {MAX_ZIP_ENTRIES}）")

        # 以规范化 POSIX 路径映射原始 ZipInfo，兼容 Windows 反斜杠压缩包（避免 zf.open 抛 KeyError）
        info_by_norm: dict[str, zipfile.ZipInfo] = {}
        for info in all_infos:
            norm = _normalize_zip_name(info.filename)
            if _is_ignored_zip_entry(norm):
                continue
            info_by_norm[norm] = info
        names = list(info_by_norm.keys())
        manifest_entry = next(
            (n for n in names if posixpath.basename(n) == "skin.json" and n.count("/") <= 1),
            None,
        )

        synthesized = False
        if manifest_entry is not None:
            raw_bytes = _read_entry_bounded(
                zf, info_by_norm[manifest_entry], MAX_MANIFEST_BYTES, "skin.json"
            )
            try:
                raw = json.loads(raw_bytes)
            except (json.JSONDecodeError, UnicodeDecodeError) as exc:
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
            _reserve_skin_dir(generated_id, registry)
            try:
                manifest = SkinManifest(
                    id=generated_id,
                    name=stem,
                    version="1.0.0",
                    resourceType="live2d",
                    modelFile=model3_filename,
                    license="User Imported Live2D Model",
                )
            except ValidationError as exc:
                raise HTTPException(status_code=422, detail=f"skin.json 校验失败：{exc}") from exc
            synthesized = True

        target_id = skin_id or manifest.id
        if not synthesized:
            _reserve_skin_dir(target_id, registry)
        original_id = manifest.id
        if target_id != original_id:
            manifest = manifest.model_copy(update={"id": target_id})

        model_entry = _resolve_zip_rel(prefix, manifest.model_file)
        if model_entry not in info_by_norm:
            raise HTTPException(
                status_code=422, detail=f"zip 内缺少模型文件：{manifest.model_file}"
            )

        skins_root = get_skins_dir()
        skin_dir = skins_root / target_id
        _assert_safe_paths(zf, skin_dir)
        _validate_live2d_zip(zf, model_entry, info_by_norm)

        # 全程在同父目录临时目录内解包并写 skin.json，完成后原子 rename 落位，消除并发覆盖与半写残留
        staging_dir = skins_root / f".staging-{target_id}-{uuid.uuid4().hex[:8]}"
        try:
            _extract_safe(zf, staging_dir, prefix)
            if synthesized or target_id != original_id:
                try:
                    (staging_dir / "skin.json").write_text(
                        json.dumps(
                            manifest.model_dump(by_alias=True, exclude_none=True),
                            ensure_ascii=False,
                            indent=2,
                        ),
                        encoding="utf-8",
                    )
                except OSError as exc:
                    raise HTTPException(
                        status_code=422, detail=f"写入 skin.json 失败：{exc}"
                    ) from exc
            try:
                os.rename(staging_dir, skin_dir)
            except OSError as exc:
                if skin_dir.exists():
                    raise HTTPException(
                        status_code=409, detail=f"皮肤 ID 已存在：{target_id}"
                    ) from exc
                raise HTTPException(status_code=422, detail=f"保存皮肤目录失败：{exc}") from exc
        except Exception:
            shutil.rmtree(staging_dir, ignore_errors=True)
            raise

        registry.add_user_skin(manifest)
        return manifest
