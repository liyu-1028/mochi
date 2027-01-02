"""Agno SQLite 存储装配（独立文件 ``mochi-agno.db``）。

职责：
- 托管 Agno 的长期记忆表（``user_memories``）与 HITL 暂停态会话表（``agno_sessions``）；
- 独立于 ``SessionStore`` 的 ``mochi.db``（``aiosqlite`` 单连接全局锁），彻底避免跨引擎争锁
  导致 ``database is locked``；
- 提供 ``LazyAgnoDb`` 懒打开封装，模块导入期不做任何文件 I/O（与 ``SessionStore`` 习惯一致）。
"""

from __future__ import annotations

import logging
import threading
from pathlib import Path

from agno.db.sqlite import SqliteDb

from .paths import get_data_dir

logger = logging.getLogger(__name__)

AGNO_DB_FILENAME = "mochi-agno.db"


def get_agno_db_path() -> Path:
    """Agno 专用 SQLite 落盘路径（与 Tauri app_data_dir 对齐）。"""
    return get_data_dir() / AGNO_DB_FILENAME


def build_agno_db(db_path: Path | None = None) -> SqliteDb:
    """创建并确保目录就绪的 Agno SqliteDb 实例。"""
    target = Path(db_path) if db_path is not None else get_agno_db_path()
    target.parent.mkdir(parents=True, exist_ok=True)
    return SqliteDb(
        db_file=str(target),
        session_table="agno_sessions",
        memory_table="user_memories",
    )


def close_agno_db(db: SqliteDb | None) -> None:
    """释放底层 SQLAlchemy Engine 连接池（应用退出时调用，幂等）。"""
    if db is None:
        return
    engine = getattr(db, "db_engine", None)
    if engine is not None:
        try:
            engine.dispose()
        except Exception:
            logger.exception("释放 Agno SQLite 连接池失败（忽略）")


class LazyAgnoDb:
    """懒打开的 Agno SqliteDb 句柄：首次访问 ``.db`` 才建库，退出时 ``.close()`` 释放。"""

    def __init__(self, db_path: Path | None = None) -> None:
        self._db_path = db_path
        self._db: SqliteDb | None = None
        self._lock = threading.Lock()

    @property
    def db(self) -> SqliteDb:
        with self._lock:
            if self._db is None:
                self._db = build_agno_db(self._db_path)
            return self._db

    def close(self) -> None:
        with self._lock:
            if self._db is not None:
                close_agno_db(self._db)
                self._db = None
