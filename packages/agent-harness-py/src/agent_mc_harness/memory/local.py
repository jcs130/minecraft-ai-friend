"""Local fallback store (stdlib sqlite3): always available, no network, no LLM.

Lexical recall only (word tokens + CJK bigrams, the same features the sidecar's HashEmbedder uses). It is the source
of truth whenever Graphiti is off, unconfigured or failing, so memory never silently disappears.
"""
from __future__ import annotations

import asyncio
import json
import re
import sqlite3
import threading
from contextlib import contextmanager
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from .base import Fact, MemoryEpisode, check_group

_WORD = re.compile(r"[a-z0-9_:.\-]+")
_CJK = re.compile(r"[\u3400-\u9fff]+")


def features(text: str) -> set[str]:
    lower = text.lower()
    out = set(_WORD.findall(lower))
    for run in _CJK.findall(lower):
        out.update(run if len(run) == 1 else (run[i:i + 2] for i in range(len(run) - 1)))
    return out


class LocalMemory:
    name = "local"

    def __init__(self, path: str | Path = ":memory:", *, timeout: float = 5.0) -> None:
        self.path = str(path)
        self.timeout = max(0.05, float(timeout))
        self._busy_ms = max(50, int(self.timeout * 1000))
        self._is_memory = self.path == ":memory:"
        self._lock = threading.Lock()
        self._closed = False
        self._memory_db: sqlite3.Connection | None = None
        if not self._is_memory:
            Path(self.path).parent.mkdir(parents=True, exist_ok=True)
        with self._lock:
            if self._is_memory:
                self._memory_db = self._connect()
                try:
                    self._ensure_schema(self._memory_db)
                except Exception:
                    self._memory_db.close()
                    self._memory_db = None
                    raise
            else:
                conn = self._connect()
                try:
                    self._ensure_schema(conn)
                finally:
                    conn.close()

    def _connect(self) -> sqlite3.Connection:
        conn = sqlite3.connect(self.path, timeout=self.timeout, check_same_thread=False)
        try:
            conn.execute(f"PRAGMA busy_timeout={self._busy_ms}")
            if not self._is_memory:
                mode = conn.execute("PRAGMA journal_mode").fetchone()
                if not mode or str(mode[0]).lower() != "wal":
                    conn.execute("PRAGMA journal_mode=WAL")
                conn.execute("PRAGMA synchronous=FULL")
        except Exception:
            conn.close()
            raise
        return conn

    def _ensure_schema(self, conn: sqlite3.Connection) -> None:
        columns = {row[1] for row in conn.execute("PRAGMA table_info(episodes)")}
        if not columns:
            conn.execute(
                """CREATE TABLE IF NOT EXISTS episodes (group_id TEXT NOT NULL, id TEXT NOT NULL, kind TEXT, name TEXT, body TEXT,
                   reference_time TEXT, actors TEXT, provenance TEXT, PRIMARY KEY (group_id, id))"""
            )
            return
        if "provenance" not in columns:
            conn.execute("ALTER TABLE episodes ADD COLUMN provenance TEXT")

    @contextmanager
    def _session(self):
        if self._is_memory:
            with self._lock:
                if self._closed or self._memory_db is None:
                    raise sqlite3.ProgrammingError("Cannot operate on a closed database.")
                yield self._memory_db
            return
        with self._lock:
            if self._closed:
                raise sqlite3.ProgrammingError("Cannot operate on a closed database.")
        conn = self._connect()
        try:
            yield conn
        finally:
            conn.close()

    def _add_sync(self, group_id: str, episode: MemoryEpisode) -> bool:
        with self._session() as conn:
            with conn:
                cursor = conn.execute(
                    "INSERT INTO episodes (group_id, id, kind, name, body, reference_time, actors, provenance)"
                    " VALUES (?,?,?,?,?,?,?,?) ON CONFLICT (group_id,id) DO NOTHING",
                    (
                        group_id,
                        episode.id,
                        episode.kind,
                        episode.name,
                        episode.body,
                        episode.reference_time.astimezone(UTC).isoformat(),
                        json.dumps(episode.actors, ensure_ascii=False),
                        json.dumps(episode.provenance, ensure_ascii=False),
                    ),
                )
                inserted = cursor.rowcount == 1
                if not inserted:
                    previous = conn.execute(
                        "SELECT kind,name,body FROM episodes WHERE group_id=? AND id=?",
                        (group_id, episode.id),
                    ).fetchone()
                    if previous != (episode.kind, episode.name, episode.body):
                        raise ValueError("memory_episode_id_conflict")
                return inserted

    async def add(self, group_id: str, episode: MemoryEpisode, hints: list[str] | None = None) -> dict[str, Any]:
        check_group(group_id)
        inserted = await asyncio.to_thread(self._add_sync, group_id, episode)
        return {"stored": "local", "episode": episode.id, "inserted": inserted}

    def _search_sync(self, sql: str, params: list[Any]) -> list[tuple[Any, ...]]:
        with self._session() as conn:
            return conn.execute(sql + " ORDER BY reference_time DESC LIMIT 2000", params).fetchall()

    async def search(self, group_id: str, query: str, limit: int = 8, at: datetime | None = None) -> list[Fact]:
        check_group(group_id)
        wanted = features(query)
        sql, params = "SELECT id, kind, name, body, reference_time, provenance FROM episodes WHERE group_id = ?", [group_id]
        if at is not None:
            sql += " AND reference_time <= ?"
            params.append(at.astimezone(UTC).isoformat())
        rows = await asyncio.to_thread(self._search_sync, sql, params)
        scored = []
        for rid, kind, name, body, when, prov in rows:
            have = features(body + " " + name)
            score = len(wanted & have) / (len(wanted) or 1)
            if score > 0 or not wanted:
                scored.append(Fact(fact=body, source="local", valid_at=when, score=score, data={"id": rid, "kind": kind},
                                   provenance=json.loads(prov) if prov else {}))
        scored.sort(key=lambda f: (f.score, f.valid_at or ""), reverse=True)
        return scored[:limit]

    def _close_sync(self) -> None:
        with self._lock:
            self._closed = True
            if self._memory_db is not None:
                self._memory_db.close()
                self._memory_db = None

    async def close(self) -> None:
        await asyncio.to_thread(self._close_sync)
