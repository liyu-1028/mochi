# -*- mode: python ; coding: utf-8 -*-
# Mochi sidecar 生产构建（onedir + noarchive）。
#
# 构建方式：scripts/package-sidecar.sh（勿手工运行 pyinstaller，
# 该脚本负责 --clean 与产物落位 Tauri bundle.resources）。
#
# 关键原则：
# - onedir + noarchive：模块以 .pyc 散文件落盘，绕开 zipimport 冷启动开销；
# - 禁止 collect_submodules("agno")：agno 单包内置上百第三方适配器，仅按需声明
#   实际使用的子模块与 SQLAlchemy SQLite 方言，并显式排除测试/开发依赖。
from pathlib import Path
from PyInstaller.utils.hooks import collect_data_files, collect_submodules

# uvicorn 动态挑选 loop/http/websocket/lifespan 实现，静态分析追踪不到
hiddenimports = [
    "uvicorn.loops.auto",
    "uvicorn.protocols.http.auto",
    "uvicorn.protocols.websockets.auto",
    "uvicorn.lifespan.on",
]
# keyring 经 entry points 动态发现后端（macOS Keychain / Windows Credentials 等）
hiddenimports += collect_submodules("keyring.backends")
# python-multipart 由 FastAPI 运行时按需导入（UploadFile，皮肤导入）
hiddenimports += ["multipart", "multipart.multipart"]
# 云语音与模型经 httpx / websockets 调用；certifi 的 CA 包需随独立运行时分发
hiddenimports += ["certifi"]
# Agno 认知底座与 SQLAlchemy SQLite 方言（按需精确声明，避免全量收包膨胀）
hiddenimports += [
    "greenlet",
    "sqlalchemy.dialects.sqlite",
    "sqlalchemy.dialects.sqlite.pysqlite",
    "sqlalchemy.dialects.sqlite.aiosqlite",
    "agno.agent",
    "agno.db.sqlite",
    "agno.db.in_memory",
    "agno.memory",
    "agno.models.openai",
    "agno.models.openai.like",
    "agno.models.anthropic",
    "agno.tools.function",
]

excludes = [
    "pytest",
    "_pytest",
    "setuptools",
    "pkg_resources",
    "pip",
    "wheel",
    "agno.os",
    "agno.cli",
]

datas = collect_data_files("keyring")  # backends.toml 等优先级配置
datas += collect_data_files("certifi")  # cacert.pem
server_dir = Path(SPECPATH).parent
public_motions = server_dir / "src/mochi_server/motion/defaults/mochi-vrm"
if public_motions.is_dir():
    datas += [(str(public_motions), "mochi_server/motion/defaults/mochi-vrm")]
local_motions = server_dir.parent / "assets/local-motions/mochi-vrm-defaults"
if local_motions.is_dir():
    datas += [(str(local_motions), "mochi_server/motion/defaults/mochi-vrm-release")]

a = Analysis(
    ["entry.py"],
    pathex=["../src"],  # 相对 spec 文件目录 → server/src
    binaries=[],
    datas=datas,
    hiddenimports=hiddenimports,
    hookspath=[],
    hooksconfig={},
    runtime_hooks=[],
    excludes=excludes,
    noarchive=True,  # 关键：散文件 .pyc 落盘，绕开 zipimport 的冷启动开销
)

pyz = PYZ(a.pure)

exe = EXE(
    pyz,
    a.scripts,
    [],
    exclude_binaries=True,
    name="mochi-server",
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    upx=False,
    console=False,
)

coll = COLLECT(
    exe,
    a.binaries,
    a.zipfiles,
    a.datas,
    strip=False,
    upx=False,
    name="mochi-server",
)
