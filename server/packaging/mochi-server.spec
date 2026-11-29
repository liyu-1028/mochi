# -*- mode: python ; coding: utf-8 -*-
# Mochi sidecar 生产构建（M0-S4，功能清单 1.2）。
#
# 构建方式：scripts/package-sidecar.sh（勿手工运行 pyinstaller，
# 该脚本负责 --clean 与产物落位 Tauri bundle.resources）。
#
# 选型记录见 docs/internal/adr/0004-packaging.md：
# - onedir + noarchive：onedir 每次启动都解压千余文件且走 zipimport，
#   实测冷启动 13-27s；onedir+noarchive（模块以 .pyc 散文件落盘）暖缓存
#   实测 spawn→/health <1s，满足 1.1 冷启动 ≤5s 验收
# - console=False：用户全程不接触终端（1.2 验收）；终端手动运行时 stderr 仍可见
from PyInstaller.utils.hooks import collect_data_files, collect_submodules
from pathlib import Path
import os

# uvicorn 用 importlib 动态挑选 loop/http/websocket/lifespan 实现，静态分析追踪不到；
# 显式声明后 PyInstaller 会分析这些模块并连带收集 uvloop/httptools/websockets。
hiddenimports = [
    "uvicorn.loops.auto",
    "uvicorn.protocols.http.auto",
    "uvicorn.protocols.websockets.auto",
    "uvicorn.lifespan.on",
]
# keyring 经 entry points 动态发现后端（macOS Keychain / Windows Credentials 等）
hiddenimports += collect_submodules("keyring.backends")
# python-multipart 由 FastAPI 运行时按需导入（UploadFile，M1-S1 皮肤导入）
hiddenimports += ["multipart", "multipart.multipart"]
# 云语音经 httpx / websockets 调用；certifi 的 CA 包需随独立运行时分发。
hiddenimports += ["certifi"]
# langchain-openai / tiktoken 动态插件（tiktoken_ext.openai_public）
hiddenimports += collect_submodules("tiktoken_ext")
# langgraph（M1-S4，ADR-0008 D7）：checkpointer 后端按字符串参数动态导入，
# 静态分析追踪不到；langchain 各 provider 包的序列化器同样懒加载
hiddenimports += collect_submodules("langgraph")
hiddenimports += collect_submodules("langchain_core", filter=lambda name: "serialization" in name)

datas = collect_data_files("keyring")  # backends.toml 等优先级配置
datas += collect_data_files("certifi")  # cacert.pem
server_dir = Path(SPECPATH).parent
public_motions = server_dir / "src/mochi_server/motion/defaults/mochi-vrm"
datas += [(str(public_motions), "mochi_server/motion/defaults/mochi-vrm")]
# 原有六个动作由 CI 从发布草稿获取，与源码中的动作一起打包。
local_motions = server_dir.parent / "assets/local-motions/mochi-vrm-defaults"
if os.environ.get("MOCHI_RELEASE_BUILD") == "1" and not (local_motions / "index.json").is_file():
    raise RuntimeError("发布构建缺少已授权的 Mochi 内置动作素材")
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
    excludes=[],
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
