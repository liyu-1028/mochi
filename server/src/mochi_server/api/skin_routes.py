"""皮肤 REST 端点（M1-S1，功能清单 3.2/3.3/3.5）。

- ``GET /skins``：注册表列表（内置 + 用户），含双轨 resourceBaseUrl；
- ``DELETE /skins/{id}`：用户皮肤可删（内置 403），删 active 自动回退 default；
- ``GET /user-skins/{id}/{path}``：用户皮肤资源分发——普通路由 + FileResponse，
  继承应用级 CORS 中间件（ADR-0006 D2）；路径穿越校验。

导入端点（POST /skins/import）见 importer 提交。
"""

from __future__ import annotations

import asyncio
import logging
import tempfile

from fastapi import APIRouter, Depends, Form, HTTPException, Request, UploadFile
from fastapi.responses import FileResponse

from ..config import AppConfig
from ..paths import get_skins_dir
from ..skin.importer import MAX_ZIP_SIZE, ZIP_MAGIC, import_zip_skin
from ..skin.registry import SkinRegistry
from ..skin_manifest import manifest_to_summary
from .config_routes import _apply, _config_path, _registry
from .security import localhost_only

logger = logging.getLogger(__name__)

router = APIRouter(tags=["skins"], dependencies=[Depends(localhost_only)])


def _skin_registry(request: Request) -> SkinRegistry:
    registry = request.app.state.skin_registry
    if registry is None:
        raise HTTPException(status_code=503, detail="皮肤服务未就绪")
    return registry


@router.get("/skins")
async def list_skins(request: Request) -> list[dict]:
    """Mochi 内置角色与用户导入的角色。"""
    registry = _skin_registry(request)
    items = await asyncio.to_thread(registry.list_all)
    return [s.model_dump(by_alias=True, exclude_none=True) for s in items]


@router.post("/skins/import", status_code=201)
async def import_skin(
    request: Request,
    file: UploadFile,
    skin_id: str | None = Form(default=None),
) -> dict:
    """导入 Live2D 模型压缩包（.zip，支持含 skin.json 或原生 .model3.json）。"""
    skin_registry = _skin_registry(request)
    # 分块流式落盘到带内存阈值的临时文件，边读边卡上限，避免大上传直接打爆进程内存
    chunk_size = 64 * 1024
    total_bytes = 0
    magic = b""
    try:
        with tempfile.SpooledTemporaryFile(max_size=4 * 1024 * 1024, mode="w+b") as spool:
            while True:
                chunk = await file.read(chunk_size)
                if not chunk:
                    break
                if len(magic) < 4:
                    magic += chunk[: 4 - len(magic)]
                total_bytes += len(chunk)
                if total_bytes > MAX_ZIP_SIZE:
                    raise HTTPException(
                        status_code=422,
                        detail=f"文件过大（zip 上限 {MAX_ZIP_SIZE // 1024 // 1024}MB）",
                    )
                spool.write(chunk)

            if magic != ZIP_MAGIC:
                raise HTTPException(
                    status_code=422,
                    detail="不支持的文件格式（请导入包含 .model3.json 的 Live2D .zip 压缩包）",
                )
            spool.seek(0)
            manifest = await asyncio.to_thread(
                import_zip_skin, spool, skin_id, skin_registry, file.filename
            )
    finally:
        await file.close()
    logger.info("导入皮肤：%s（%s）", manifest.id, manifest.resource_type)
    return manifest_to_summary(
        manifest, source="user", base_url=skin_registry.user_base_url(manifest.id)
    ).model_dump(by_alias=True, exclude_none=True)


@router.delete("/skins/{skin_id}", status_code=204)
async def delete_skin(skin_id: str, request: Request) -> None:
    """删除用户皮肤。若正是 active_skin → 清空选择（空 = 未设置）并落盘。"""
    skin_registry = _skin_registry(request)
    if skin_registry.is_builtin(skin_id):
        raise HTTPException(status_code=403, detail=f"内置皮肤 {skin_id} 不可删除")
    if not await asyncio.to_thread(skin_registry.delete, skin_id):
        raise HTTPException(status_code=404, detail=f"皮肤 {skin_id} 不存在")

    provider_registry = _registry(request)
    if provider_registry.config.character.active_skin == skin_id:

        def mutate(config: AppConfig) -> None:
            config.character.active_skin = ""

        _apply(provider_registry, _config_path(request), mutate)
        logger.info("删除的 %s 正是当前皮肤，已清空选择", skin_id)
    logger.info("删除皮肤：%s", skin_id)


@router.get("/user-skins/{skin_id}/{path:path}")
async def get_user_skin_file(skin_id: str, path: str, request: Request) -> FileResponse:
    """用户皮肤静态资源（CORS 继承应用级中间件）。优先走内存缓存，路径穿越 → 404。"""
    registry = _skin_registry(request)
    if registry.is_builtin(skin_id):
        raise HTTPException(status_code=404, detail="资源不存在")
    exists = registry.has_cached(skin_id) or await asyncio.to_thread(registry.has, skin_id)
    if not exists:
        raise HTTPException(status_code=404, detail="资源不存在")
    base = get_skins_dir().resolve()
    skin_dir = (base / skin_id).resolve()
    target = (skin_dir / path).resolve()
    if skin_dir.parent != base or not target.is_relative_to(skin_dir) or not target.is_file():
        raise HTTPException(status_code=404, detail="资源不存在")
    return FileResponse(target)
