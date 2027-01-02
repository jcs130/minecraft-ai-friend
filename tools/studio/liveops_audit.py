#!/usr/bin/env python3
"""Read-only LiveOps daily patrol and NPC dialogue canon auditor.

Strictly read-only: opens SQLite databases in read-only URI mode, never writes
to any input file or database, and never prints credentials or secrets.

With --since-hours, dated .log.zip and .log.gz archives beside the current log
are included. The report splits that full window from the current log and
records shutdown save conflicts plus world-canon anchor status. Any VortexRPG
revision conflict, unconfirmed profile save, or RCON async dispatch is a
CONFLICT. MythicMobs shutdown failures are counted apart and still raise attention.
"""

from __future__ import annotations

import argparse
from collections import Counter
from dataclasses import dataclass
from datetime import date, datetime, time as clock_time, timedelta, timezone
import gzip
import json
from pathlib import Path
import re
import sqlite3
import sys
import time
from typing import Any
import zipfile
import zlib
from urllib.parse import quote


LOG_TS_RE = re.compile(r"^\[(\d{2}:\d{2}:\d{2})\]")
DATED_ARCHIVE_RE = re.compile(r"^(\d{4}-\d{2}-\d{2})-(\d+)\.log\.(?:zip|gz)$", re.I)
IPV4_RE = re.compile(r"\b\d{1,3}(?:\.\d{1,3}){3}\b")
KIRITO_PATH_RE = re.compile(r"\[numen-path\]\s+Kirito#\S*.*寻路用了")
PATH_DENIED_RE = re.compile(r"pathfinding denied", re.I)
VORTEX_REVISION_RE = re.compile(r"Revision conflict while saving", re.I)
VORTEX_UNCONFIRMED_RE = re.compile(r"Native profile save not confirmed", re.I)
RCON_ASYNC_RE = re.compile(r"failed main thread check: Command Dispatched Async", re.I)
MYTHIC_SHUTDOWN_RE = re.compile(
    r"MythicMobs.*(?:not properly shutting down its async tasks|\[SCHEDULER\] Exception thrown whilst executing task)",
    re.I,
)
CANON_ANCHORS = ("青穗里", "黑旗", "伊尔芬格", "六大职业")
LOG_LEVEL_RE = re.compile(r"^(?:\[[^\]]+\]\s+)?\[([^\]]+)/(INFO|WARN|ERROR|FATAL)\]")
# Matches both Paper/Spigot (`[Server thread/ERROR]: [Plugin] msg`) and
# Youer/NeoForge Log4j2 (`[Server thread/WARN] [Plugin]: msg` or `[Server thread/ERROR] [Bukkit]: [Plugin] msg`).
# Thread names may contain slashes, as in `RCON Client /127.0.0.1 #5`.
LOG_SOURCE_RE = re.compile(
    r"^(?:\[[^\]]+\]\s+)?\[[^\]]+/(?:INFO|WARN|ERROR|FATAL)\](?:\s*\[([^\]]+)\])?:\s*(?:\[([^\]]+)\])?\s*(.*)$"
)
WATCHDOG_DETAIL_RE = re.compile(r"(?:无响应|has not responded)", re.I)
EXC_TAIL_RE = re.compile(r"([A-Za-z0-9_$.]+(?:Exception|Error)(?::\s*[^\r\n]+)?)$")
UUID_RE = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}", re.I)
NUM_RE = re.compile(r"-?\d+(?:\.\d+)?")

DELIVERED_OUTCOMES = {"reply_delivered", "observed_reply"}
FAILED_OUTCOMES = {"backend_unavailable", "timed_out", "resident_unavailable", "stopped"}

DENIAL_TERMS = ("不存在", "没有", "已移除", "彻底移除", "早就没", "不是千灯纪", "无此", "并无", "并未")
COMMAND_ASK_TERMS = ("指令", "命令", "mycli", "warp", "agent", "机器人", "脚本", "cli", "json")
ONBOARDING_RESIDENT_IDS = {
    "spawn-welcome-guide",
    "spawn-quest-guide",
    "spawn-skill-guide",
    "spawn-supply-guide",
}
ONBOARDING_NAME_TOKENS = ("灯芽", "书衡", "星岚", "米禾")


@dataclass
class AuditFinding:
    severity: str
    rule: str
    resident: str
    event_id: str
    question: str
    answer: str
    detail: str

    def to_dict(self) -> dict[str, str]:
        return {
            "severity": self.severity,
            "rule": self.rule,
            "resident": self.resident,
            "eventId": self.event_id,
            "question": self.question,
            "answer": self.answer,
            "detail": self.detail,
        }


def normalize_error_signature(message: str, max_len: int = 240) -> str:
    cleaned = IPV4_RE.sub("<ip>", message.strip())
    cleaned = re.sub(r"(Kirito)#\S+", r"\1#<id>", cleaned)
    cleaned = UUID_RE.sub("<uuid>", cleaned)
    cleaned = NUM_RE.sub("<n>", cleaned)
    cleaned = re.sub(r"\s+", " ", cleaned)
    if len(cleaned) <= max_len:
        return cleaned
    # Keep exception class and core reason intact when a log line exceeds max_len.
    exc_match = EXC_TAIL_RE.search(cleaned)
    if exc_match and len(exc_match.group(1)) < max_len - 24:
        tail = exc_match.group(1)
        head_budget = max_len - len(tail) - 5
        return cleaned[:head_budget].rstrip() + " ... " + tail
    return cleaned[: max_len - 1].rstrip() + "…"


def _extract_source_and_message(line: str) -> tuple[str, str]:
    src_match = LOG_SOURCE_RE.search(line)
    if not src_match:
        return "server", line
    outer_tag, inner_tag, msg = src_match.group(1), src_match.group(2), src_match.group(3)
    if inner_tag and (not outer_tag or outer_tag.lower() in ("bukkit", "minecraft", "server")):
        plugin = inner_tag
    elif outer_tag:
        plugin = outer_tag
        if inner_tag:
            msg = f"[{inner_tag}] {msg}" if msg else f"[{inner_tag}]"
    else:
        plugin = "server"
    return plugin, msg


def _as_local_naive(now: datetime | None) -> datetime:
    if now is None:
        return datetime.now().replace(tzinfo=None)
    if now.tzinfo is not None:
        return now.astimezone().replace(tzinfo=None)
    return now


def _clock_seconds(line: str) -> int | None:
    match = LOG_TS_RE.match(line)
    if not match:
        return None
    hour, minute, second = (int(part) for part in match.group(1).split(":"))
    if not (0 <= hour < 24 and 0 <= minute < 60 and 0 <= second < 60):
        return None
    return hour * 3600 + minute * 60 + second


def _mtime_date(path: Path) -> date | None:
    try:
        return datetime.fromtimestamp(path.stat().st_mtime).date()
    except OSError:
        return None


def _clock_text(second_of_day: int) -> clock_time:
    return clock_time(second_of_day // 3600, (second_of_day % 3600) // 60, second_of_day % 60)


def _infer_latest_start_date(lines: list[str], now_local: datetime, path: Path | None = None) -> date:
    seconds = [_clock_seconds(line) for line in lines]
    last = next((sec for sec in reversed(seconds) if sec is not None), None)
    mtime_day = _mtime_date(path) if path is not None else None
    if last is None:
        if mtime_day is not None and mtime_day < now_local.date():
            return mtime_day
        return now_local.date()
    end_date = now_local.date()
    # A stopped server keeps an old latest.log. Its mtime, not today's clock, is the end day.
    if mtime_day is not None and mtime_day < end_date:
        end_date = mtime_day
    else:
        now_sec = now_local.hour * 3600 + now_local.minute * 60 + now_local.second
        if last > now_sec + 120:
            end_date -= timedelta(days=1)
    wraps = 0
    prev = last
    for sec in reversed(seconds):
        if sec is None:
            continue
        if sec > prev + 3600:
            wraps += 1
        prev = sec
    return end_date - timedelta(days=wraps)


def _start_date_for_file(path: Path, lines: list[str], now_local: datetime) -> date:
    match = DATED_ARCHIVE_RE.match(path.name)
    if match:
        try:
            return date.fromisoformat(match.group(1))
        except ValueError:
            pass
    return _infer_latest_start_date(lines, now_local, path)


def _stamp_times(lines: list[str], start_day: date) -> list[datetime | None]:
    stamps: list[datetime | None] = [None] * len(lines)
    current = start_day
    prev: int | None = None
    last_stamp: datetime | None = None
    for index, line in enumerate(lines):
        sec = _clock_seconds(line)
        if sec is None:
            stamps[index] = last_stamp
            continue
        if prev is not None and sec + 3600 < prev:
            current += timedelta(days=1)
        stamped = datetime.combine(current, _clock_text(sec))
        stamps[index] = stamped
        last_stamp = stamped
        prev = sec
    return stamps


def _read_log_lines(path: Path) -> list[str]:
    name = path.name.lower()
    if name.endswith(".gz"):
        with gzip.open(path, "rt", encoding="utf-8", errors="replace") as handle:
            return [line.rstrip("\r\n") for line in handle]
    if name.endswith(".zip"):
        lines: list[str] = []
        with zipfile.ZipFile(path) as archive:
            for info in archive.infolist():
                if info.is_dir():
                    continue
                with archive.open(info, "r") as raw:
                    lines.extend(raw.read().decode("utf-8", "replace").splitlines())
        return lines
    with path.open("r", encoding="utf-8", errors="replace") as handle:
        return [line.rstrip("\r\n") for line in handle]


def _dated_archives(directory: Path, window_start: datetime, window_end: datetime) -> list[Path]:
    found: list[tuple[date, int, Path]] = []
    try:
        children = list(directory.iterdir())
    except OSError:
        return []
    for candidate in children:
        if not candidate.is_file():
            continue
        match = DATED_ARCHIVE_RE.match(candidate.name)
        if not match:
            continue
        try:
            day = date.fromisoformat(match.group(1))
        except ValueError:
            continue
        seq = int(match.group(2))
        # Dated Paper archives cover that civil day and the midnight rotation, not the following afternoon.
        file_start = datetime.combine(day, clock_time.min)
        file_end = datetime.combine(day + timedelta(days=1), clock_time.min) + timedelta(minutes=5)
        if file_end >= window_start and file_start <= window_end:
            found.append((day, seq, candidate))
    found.sort(key=lambda item: (item[0], item[1], item[2].name))
    return [item[2] for item in found]


def _empty_shutdown_save() -> dict[str, Any]:
    return {
        "vortexRevisionConflicts": 0,
        "vortexSaveUnconfirmed": 0,
        "rconAsyncDispatchFailures": 0,
        "mythicMobsShutdownFailures": 0,
        "detected": False,
        "mythicObserved": False,
    }


def _finalize_shutdown_save(shutdown: dict[str, Any]) -> dict[str, Any]:
    """Core save or async dispatch is CONFLICT. MythicMobs stays a separate watch."""
    shutdown["detected"] = bool(
        shutdown["vortexRevisionConflicts"]
        or shutdown["vortexSaveUnconfirmed"]
        or shutdown["rconAsyncDispatchFailures"]
    )
    shutdown["mythicObserved"] = bool(shutdown["mythicMobsShutdownFailures"])
    return shutdown


def _scan_log_lines(
    lines: list[str],
    *,
    max_samples: int,
    stamps: list[datetime | None] | None,
    window_start: datetime | None,
    window_end: datetime | None,
) -> dict[str, Any]:
    total_lines = 0
    first_ts = None
    last_ts = None
    earliest_at = None
    latest_at = None
    level_counts: Counter[str] = Counter()
    cant_keep_up = 0
    kirito_pathing = 0
    path_denied = 0
    shutdown = _empty_shutdown_save()
    error_signatures: Counter[str] = Counter()
    warn_signatures: Counter[str] = Counter()
    recent_errors: list[str] = []
    watchdog_events = 0
    watchdog_collapsed_lines = 0

    in_watchdog = False
    watchdog_lines = 0
    watchdog_severity = "ERROR"
    watchdog_detail = ""
    watchdog_first_line = ""

    def flush_watchdog() -> None:
        nonlocal in_watchdog, watchdog_lines, watchdog_severity, watchdog_detail, watchdog_first_line
        nonlocal watchdog_events, watchdog_collapsed_lines
        if not in_watchdog:
            return
        watchdog_events += 1
        watchdog_collapsed_lines += watchdog_lines
        level_counts[watchdog_severity] += 1
        summary = watchdog_detail or "Server unresponsive thread dump"
        sig = f"[Watchdog] {normalize_error_signature(summary)}"
        error_signatures[sig] += 1
        recent_errors.append(
            f"{normalize_error_signature(watchdog_first_line, max_len=200)} (collapsed {watchdog_lines} watchdog lines)"
        )
        if len(recent_errors) > max_samples:
            recent_errors.pop(0)
        in_watchdog = False
        watchdog_lines = 0
        watchdog_severity = "ERROR"
        watchdog_detail = ""
        watchdog_first_line = ""

    for index, line in enumerate(lines):
        stamped = stamps[index] if stamps is not None else None
        if window_start is not None and (stamped is None or stamped < window_start or (window_end is not None and stamped > window_end)):
            if in_watchdog:
                flush_watchdog()
            continue
        total_lines += 1
        if stamped is not None:
            earliest_at = stamped if earliest_at is None else min(earliest_at, stamped)
            latest_at = stamped if latest_at is None else max(latest_at, stamped)

        ts_match = LOG_TS_RE.match(line)
        if ts_match:
            ts = ts_match.group(1)
            if first_ts is None:
                first_ts = ts
            last_ts = ts

        if KIRITO_PATH_RE.search(line):
            kirito_pathing += 1
        if PATH_DENIED_RE.search(line):
            path_denied += 1
        if VORTEX_REVISION_RE.search(line):
            shutdown["vortexRevisionConflicts"] += 1
        if VORTEX_UNCONFIRMED_RE.search(line):
            shutdown["vortexSaveUnconfirmed"] += 1
        if RCON_ASYNC_RE.search(line):
            shutdown["rconAsyncDispatchFailures"] += 1
        if MYTHIC_SHUTDOWN_RE.search(line):
            shutdown["mythicMobsShutdownFailures"] += 1

        lvl_match = LOG_LEVEL_RE.match(line)
        if lvl_match and "watchdog" in lvl_match.group(1).lower() and lvl_match.group(2) in ("ERROR", "FATAL"):
            wlevel = lvl_match.group(2)
            _, wmsg = _extract_source_and_message(line)
            is_detail = bool(WATCHDOG_DETAIL_RE.search(wmsg))
            if in_watchdog and is_detail and watchdog_detail:
                flush_watchdog()
            if not in_watchdog:
                in_watchdog = True
                watchdog_lines = 1
                watchdog_severity = wlevel
                watchdog_first_line = line[:200]
                watchdog_detail = wmsg if is_detail else ""
            else:
                watchdog_lines += 1
                if wlevel == "FATAL":
                    watchdog_severity = "FATAL"
                if not watchdog_detail and is_detail:
                    watchdog_detail = wmsg
            continue

        if in_watchdog:
            flush_watchdog()

        if "Can't keep up!" in line or "请检查服务器是否过载" in line:
            cant_keep_up += 1

        if not lvl_match:
            continue
        level = lvl_match.group(2)
        level_counts[level] += 1

        plugin, msg = _extract_source_and_message(line)

        if level in ("ERROR", "FATAL"):
            sig = f"[{plugin}] {normalize_error_signature(msg)}"
            error_signatures[sig] += 1
            recent_errors.append(normalize_error_signature(line, max_len=240))
            if len(recent_errors) > max_samples:
                recent_errors.pop(0)
        elif level == "WARN":
            sig = f"[{plugin}] {normalize_error_signature(msg)}"
            warn_signatures[sig] += 1

    flush_watchdog()
    _finalize_shutdown_save(shutdown)
    return {
        "totalLines": total_lines,
        "firstTimestamp": first_ts,
        "lastTimestamp": last_ts,
        "earliestLineAt": earliest_at.strftime("%Y-%m-%d %H:%M:%S") if earliest_at else None,
        "latestLineAt": latest_at.strftime("%Y-%m-%d %H:%M:%S") if latest_at else None,
        "levels": dict(level_counts),
        "cantKeepUpCount": cant_keep_up,
        "kiritoPathingWarns": kirito_pathing,
        "pathfindingDenied": path_denied,
        "shutdownSave": shutdown,
        "watchdogEvents": watchdog_events,
        "watchdogCollapsedLines": watchdog_collapsed_lines,
        "topErrors": [{"signature": key, "count": count} for key, count in error_signatures.most_common(10)],
        "topWarns": [{"signature": key, "count": count} for key, count in warn_signatures.most_common(10)],
        "recentErrors": recent_errors,
        "_errorCounts": error_signatures,
        "_warnCounts": warn_signatures,
    }


_LOG_METRIC_KEYS = (
    "totalLines",
    "firstTimestamp",
    "lastTimestamp",
    "earliestLineAt",
    "latestLineAt",
    "levels",
    "cantKeepUpCount",
    "kiritoPathingWarns",
    "pathfindingDenied",
    "shutdownSave",
    "watchdogEvents",
    "watchdogCollapsedLines",
    "topErrors",
    "topWarns",
    "recentErrors",
)


def _merge_log_metrics(parts: list[dict[str, Any]], max_samples: int) -> dict[str, Any]:
    levels: Counter[str] = Counter()
    errors: Counter[str] = Counter()
    warns: Counter[str] = Counter()
    recent: list[str] = []
    shutdown = _empty_shutdown_save()
    merged: dict[str, Any] = {
        "totalLines": 0,
        "firstTimestamp": None,
        "lastTimestamp": None,
        "earliestLineAt": None,
        "latestLineAt": None,
        "cantKeepUpCount": 0,
        "kiritoPathingWarns": 0,
        "pathfindingDenied": 0,
        "watchdogEvents": 0,
        "watchdogCollapsedLines": 0,
    }
    for part in parts:
        merged["totalLines"] += part["totalLines"]
        merged["cantKeepUpCount"] += part["cantKeepUpCount"]
        merged["kiritoPathingWarns"] += part["kiritoPathingWarns"]
        merged["pathfindingDenied"] += part["pathfindingDenied"]
        merged["watchdogEvents"] += part["watchdogEvents"]
        merged["watchdogCollapsedLines"] += part["watchdogCollapsedLines"]
        if part.get("earliestLineAt") and (merged["earliestLineAt"] is None or part["earliestLineAt"] < merged["earliestLineAt"]):
            merged["earliestLineAt"] = part["earliestLineAt"]
            if part.get("firstTimestamp"):
                merged["firstTimestamp"] = part["firstTimestamp"]
        elif not part.get("earliestLineAt") and merged["earliestLineAt"] is None and part.get("firstTimestamp"):
            if merged["firstTimestamp"] is None:
                merged["firstTimestamp"] = part["firstTimestamp"]
        if part.get("latestLineAt") and (merged["latestLineAt"] is None or part["latestLineAt"] > merged["latestLineAt"]):
            merged["latestLineAt"] = part["latestLineAt"]
            if part.get("lastTimestamp"):
                merged["lastTimestamp"] = part["lastTimestamp"]
        elif not part.get("latestLineAt") and merged["latestLineAt"] is None and part.get("lastTimestamp"):
            merged["lastTimestamp"] = part["lastTimestamp"]
        levels.update(part.get("levels") or {})
        private_errors = part.get("_errorCounts")
        if isinstance(private_errors, Counter):
            errors.update(private_errors)
        else:
            for item in part.get("topErrors") or []:
                errors[item["signature"]] += item["count"]
        private_warns = part.get("_warnCounts")
        if isinstance(private_warns, Counter):
            warns.update(private_warns)
        else:
            for item in part.get("topWarns") or []:
                warns[item["signature"]] += item["count"]
        recent.extend(part.get("recentErrors") or [])
        part_shutdown = part.get("shutdownSave") or {}
        for key in ("vortexRevisionConflicts", "vortexSaveUnconfirmed", "rconAsyncDispatchFailures", "mythicMobsShutdownFailures"):
            shutdown[key] += int(part_shutdown.get(key) or 0)
    if len(recent) > max_samples:
        recent = recent[-max_samples:]
    _finalize_shutdown_save(shutdown)
    merged["levels"] = dict(levels)
    merged["shutdownSave"] = shutdown
    merged["topErrors"] = [{"signature": key, "count": count} for key, count in errors.most_common(10)]
    merged["topWarns"] = [{"signature": key, "count": count} for key, count in warns.most_common(10)]
    merged["recentErrors"] = recent
    return merged


def _public_log_metrics(metrics: dict[str, Any]) -> dict[str, Any]:
    return {key: metrics[key] for key in _LOG_METRIC_KEYS}


def analyze_server_log(
    log_path: Path,
    max_samples: int = 10,
    since_hours: float | None = None,
    now: datetime | None = None,
    log_dir: Path | None = None,
) -> dict[str, Any]:
    if not log_path.exists():
        return {"present": False, "path": log_path.name}

    now_local = _as_local_naive(now)
    window_start = None
    window_end = None
    if since_hours is not None and since_hours > 0:
        # A minute of slack covers lines written while rotated archives are still being read.
        window_end = now_local + timedelta(seconds=60)
        window_start = now_local - timedelta(hours=float(since_hours))

    primary = log_path
    directory = log_dir if log_dir is not None else primary.parent
    sources = [primary]
    if window_start is not None and directory.is_dir():
        sources = _dated_archives(directory, window_start, window_end or now_local) + [primary]

    parts: list[dict[str, Any]] = []
    names: list[str] = []
    unreadable: list[str] = []
    current_metrics = None
    seen: set[str] = set()
    for source in sources:
        key = str(source.resolve()) if source.exists() else str(source)
        if key in seen:
            continue
        seen.add(key)
        if not source.is_file():
            continue
        try:
            lines = _read_log_lines(source)
        except (OSError, zipfile.BadZipFile, zipfile.LargeZipFile, zlib.error, EOFError, RuntimeError):
            unreadable.append(source.name)
            continue
        stamps = _stamp_times(lines, _start_date_for_file(source, lines, now_local)) if window_start is not None else None
        metrics = _scan_log_lines(
            lines,
            max_samples=max_samples,
            stamps=stamps,
            window_start=window_start,
            window_end=window_end,
        )
        parts.append(metrics)
        names.append(source.name)
        if source.resolve() == primary.resolve():
            current_metrics = metrics

    if not parts:
        return {"present": False, "path": primary.name, "unreadableFiles": unreadable}

    window = _merge_log_metrics(parts, max_samples)
    window["present"] = True
    window["sinceHours"] = since_hours
    window["scope"] = "window" if window_start is not None else "single_file"
    window["filesScanned"] = names
    window["archivedFileCount"] = sum(1 for name in names if name != primary.name)
    window["unreadableFiles"] = unreadable
    if current_metrics is not None:
        current = _public_log_metrics(current_metrics)
        current["fileName"] = primary.name
        window["currentLog"] = current
    else:
        window["currentLog"] = {"present": False, "fileName": primary.name}
    window["windowLog"] = _public_log_metrics(window)
    return window


def load_roster_map(roster_path: Path | None) -> dict[str, dict[str, str]]:
    if roster_path is None or not roster_path.exists():
        return {}
    data = json.loads(roster_path.read_text(encoding="utf-8"))
    mapping: dict[str, dict[str, str]] = {}
    for entry in data.get("residents", []):
        cid = str(entry.get("characterId", "")).strip()
        if not cid:
            continue
        body = entry.get("body") or {}
        mapping[cid] = {
            "displayName": str(entry.get("displayName") or cid),
            "residentId": str(body.get("residentId") or ""),
        }
    return mapping


def _is_onboarding_guide(display_name: str, resident_id: str) -> bool:
    if resident_id in ONBOARDING_RESIDENT_IDS:
        return True
    return any(tok in display_name for tok in ONBOARDING_NAME_TOKENS)


def check_dialogue_canon(
    event_id: str,
    display_name: str,
    resident_id: str,
    decision: str,
    outcome: str,
    question: str,
    answer: str,
) -> list[AuditFinding]:
    findings: list[AuditFinding] = []
    q = (question or "").strip()
    a = (answer or "").strip()

    if decision == "reply" and outcome and outcome not in ("reply_delivered", "audience_changed"):
        findings.append(
            AuditFinding(
                severity="P1",
                rule="delivery_not_completed",
                resident=display_name,
                event_id=event_id,
                question=q[:120],
                answer=a[:160],
                detail=f"decision=reply 但 outcome={outcome}",
            )
        )

    if not a:
        return findings

    if "青穗里" in a and not any(term in a for term in DENIAL_TERMS):
        findings.append(
            AuditFinding(
                severity="P1",
                rule="qingsuili_hallucination",
                resident=display_name,
                event_id=event_id,
                question=q[:120],
                answer=a[:160],
                detail="提及已移除地名「青穗里」但未明确否认其存在",
            )
        )

    for match in re.finditer("伊尔凡格", a):
        prefix = a[max(0, match.start() - 12) : match.start()]
        if any(neg in prefix for neg in ("不可写作", "严禁误写", "不要写作", "不是", "勿写", "别写")):
            continue
        findings.append(
            AuditFinding(
                severity="P1",
                rule="boss_name_typo",
                resident=display_name,
                event_id=event_id,
                question=q[:120],
                answer=a[:160],
                detail="艾恩葛朗特首领名错写为「伊尔凡格」（正确为「伊尔芬格」）",
            )
        )
        break

    lower_a = a.lower()
    for bad_cmd in ("/mycli class info", "/mycli guild guide"):
        idx = lower_a.find(bad_cmd)
        if idx != -1:
            window = a[max(0, idx - 16) : min(len(a), idx + len(bad_cmd) + 16)]
            if any(neg in window for neg in ("没有", "不存在", "别用", "不要用", "严禁", "别输错", "无效")):
                continue
            findings.append(
                AuditFinding(
                    severity="P1",
                    rule="nonexistent_command",
                    resident=display_name,
                    event_id=event_id,
                    question=q[:120],
                    answer=a[:160],
                    detail=f"推荐了不存在的命令：{bad_cmd}",
                )
            )

    for bad_skill in ("盾击", "重斩"):
        if bad_skill in a and not any(term in a for term in DENIAL_TERMS):
            findings.append(
                AuditFinding(
                    severity="P1",
                    rule="hallucinated_knight_skill",
                    resident=display_name,
                    event_id=event_id,
                    question=q[:120],
                    answer=a[:160],
                    detail=f"提及不存在的骑士技能「{bad_skill}」",
                )
            )

    if re.search(r"(?:黑旗(?:营地|林营)[^。！？\n]{0,8}(?:不存在|已移除)|(?:不存在|并没有|没有)黑旗(?:营地|林营)(?!的))", a):
        findings.append(
            AuditFinding(
                severity="P1",
                rule="black_flag_denial",
                resident=display_name,
                event_id=event_id,
                question=q[:120],
                answer=a[:160],
                detail="否认真实主线地标「黑旗营地 / 黑旗林营」存在",
            )
        )

    if re.search(r"(?:没有|不存在|无)[“\"「『]?技能点[”\"」』]?(?:分配|系统|机制)?", a):
        findings.append(
            AuditFinding(
                severity="P1",
                rule="skill_points_denial",
                resident=display_name,
                event_id=event_id,
                question=q[:120],
                answer=a[:160],
                detail="错误否认千灯纪技能点机制（权威真源：初始6点，每5级Aura+1点，上限30点）",
            )
        )

    if _is_onboarding_guide(display_name, resident_id):
        lower_q = q.lower()
        asked_for_cli = any(term in lower_q for term in COMMAND_ASK_TERMS)
        if not asked_for_cli and ("/mycli" in lower_a or "/warp" in lower_a):
            findings.append(
                AuditFinding(
                    severity="P2",
                    rule="onboarding_cli_leak",
                    resident=display_name,
                    event_id=event_id,
                    question=q[:120],
                    answer=a[:160],
                    detail="新手引导角色在玩家未询问命令时主动输出了 /mycli 或 /warp",
                )
            )

    if "讯号卡了一下" in a:
        findings.append(
            AuditFinding(
                severity="P2",
                rule="fallback_reply_triggered",
                resident=display_name,
                event_id=event_id,
                question=q[:120],
                answer=a[:160],
                detail="触发了对话超时/异常兜底回复",
            )
        )

    return findings


def _sqlite_ro_uri(db_path: Path) -> str:
    resolved = db_path.resolve().as_posix()
    encoded = quote(resolved, safe="/:")
    return f"file:///{encoded}?mode=ro" if not encoded.startswith("/") else f"file://{encoded}?mode=ro"


def analyze_turns_db(
    db_path: Path,
    roster_map: dict[str, dict[str, str]],
    since_hours: float | None = None,
) -> dict[str, Any]:
    if not db_path.exists():
        return {"present": False}

    conn = sqlite3.connect(_sqlite_ro_uri(db_path), uri=True, timeout=5.0)
    try:
        tables = {
            row[0]
            for row in conn.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall()
        }
        if "resident_turns" not in tables:
            return {"present": True, "tables": sorted(tables), "hasResidentTurns": False}

        params: list[Any] = []
        where = ""
        if since_hours is not None and since_hours > 0:
            cutoff_ms = int((time.time() - since_hours * 3600.0) * 1000)
            where = "WHERE received_at >= ?"
            params.append(cutoff_ms)

        rows = conn.execute(
            f"""
            SELECT event_id, character_id, received_at, decision, outcome, question, answer
            FROM resident_turns
            {where}
            ORDER BY received_at ASC
            """,
            params,
        ).fetchall()
    finally:
        conn.close()

    decision_counts: Counter[str] = Counter()
    outcome_counts: Counter[str] = Counter()
    resident_counts: Counter[str] = Counter()
    resident_outcomes: dict[str, Counter[str]] = {}
    resident_display_names: dict[str, str] = {}
    findings: list[AuditFinding] = []
    min_ts = None
    max_ts = None

    for event_id, character_id, received_at, decision, outcome, question, answer in rows:
        if received_at is not None:
            min_ts = received_at if min_ts is None else min(min_ts, received_at)
            max_ts = received_at if max_ts is None else max(max_ts, received_at)
        decision_str = str(decision or "unknown")
        outcome_str = str(outcome or "unknown")
        decision_counts[decision_str] += 1
        outcome_counts[outcome_str] += 1

        meta = roster_map.get(str(character_id), {})
        display_name = meta.get("displayName") or str(character_id)
        resident_id = meta.get("residentId") or ""
        resident_key = str(character_id or display_name)
        resident_counts[resident_key] += 1
        resident_outcomes.setdefault(resident_key, Counter())[outcome_str] += 1
        resident_display_names[resident_key] = display_name

        findings.extend(
            check_dialogue_canon(
                event_id=str(event_id),
                display_name=display_name,
                resident_id=resident_id,
                decision=decision_str,
                outcome=outcome_str,
                question=str(question or ""),
                answer=str(answer or ""),
            )
        )

    def _ms_to_utc(ms: int | None) -> str | None:
        if ms is None:
            return None
        return datetime.fromtimestamp(ms / 1000.0, tz=timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")

    top_residents: list[dict[str, Any]] = []
    for key, total in resident_counts.most_common(12):
        oc = resident_outcomes.get(key, Counter())
        delivered = sum(v for k, v in oc.items() if k in DELIVERED_OUTCOMES)
        failed = sum(v for k, v in oc.items() if k in FAILED_OUTCOMES)
        other = total - delivered - failed
        top_residents.append(
            {
                "characterId": key,
                "resident": resident_display_names.get(key, key),
                "turns": total,
                "delivered": delivered,
                "failed": failed,
                "other": other,
                "outcomes": dict(oc),
            }
        )

    return {
        "present": True,
        "hasResidentTurns": True,
        "totalTurns": len(rows),
        "windowSinceHours": since_hours,
        "minReceivedAtMs": min_ts,
        "maxReceivedAtMs": max_ts,
        "minReceivedAtUtc": _ms_to_utc(min_ts),
        "maxReceivedAtUtc": _ms_to_utc(max_ts),
        "decisions": dict(decision_counts),
        "outcomes": dict(outcome_counts),
        "topResidents": top_residents,
        "findingCount": len(findings),
        "findings": [f.to_dict() for f in findings],
    }


def _shutdown_save_line(shutdown: dict[str, Any]) -> str:
    state = "CONFLICT" if shutdown.get("detected") else "CLEAR"
    mythic_count = int(shutdown.get("mythicMobsShutdownFailures") or 0)
    mythic_note = "；MythicMobs 关服失败单独观察" if mythic_count else ""
    return (
        "- 关服存盘冲突："
        f"`{state}`"
        f"（VortexRPG 修订冲突 `{shutdown.get('vortexRevisionConflicts', 0)}`"
        f" / 存盘未确认 `{shutdown.get('vortexSaveUnconfirmed', 0)}`"
        f" / RCON 异步派发 `{shutdown.get('rconAsyncDispatchFailures', 0)}`"
        f" / MythicMobs 关服失败 `{mythic_count}`）"
        f"{mythic_note}"
    )


def _metric_block(title: str, metrics: dict[str, Any]) -> list[str]:
    levels = metrics.get("levels") or {}
    span = ""
    if metrics.get("earliestLineAt") and metrics.get("latestLineAt"):
        span = f"（`{metrics['earliestLineAt']}` ~ `{metrics['latestLineAt']}`）"
    shutdown = metrics.get("shutdownSave") or {}
    return [
        f"### {title}",
        "",
        f"- 行数：`{metrics.get('totalLines', 0)}`{span}",
        (
            f"- `ERROR`：`{levels.get('ERROR', 0)}` · `WARN`：`{levels.get('WARN', 0)}` · "
            f"`Can't keep up!`：`{metrics.get('cantKeepUpCount', 0)}` · "
            f"Kirito 寻路偏慢：`{metrics.get('kiritoPathingWarns', 0)}` · "
            f"寻路被拒：`{metrics.get('pathfindingDenied', 0)}`"
        ),
        _shutdown_save_line(shutdown),
        "",
    ]


def _window_split_lines(log_info: dict[str, Any]) -> list[str]:
    files = log_info.get("filesScanned") or []
    file_note = "、".join(f"`{name}`" for name in files) if files else "（无）"
    lines = [
        f"- 采样范围：全窗口（`--since-hours={log_info.get('sinceHours')}`），扫描 `{len(files)}` 个文件，其中旋转归档 `{log_info.get('archivedFileCount', 0)}` 个。",
        f"- 文件：{file_note}",
        "",
    ]
    window = log_info.get("windowLog") or log_info
    current = log_info.get("currentLog") or {}
    lines += _metric_block("全窗口（含旋转日志）", window)
    current_name = current.get("fileName") or "latest.log"
    if current.get("present") is False or current.get("totalLines") is None:
        lines += [f"### 当前 `{current_name}`", "", "- 未读到当前日志。", ""]
    else:
        lines += _metric_block(f"当前 `{current_name}`", current)
    unreadable = log_info.get("unreadableFiles") or []
    if unreadable:
        names = "、".join(f"`{name}`" for name in unreadable)
        lines += [f"- 未能读取的归档：{names}", ""]
    return lines


def analyze_world_canon(canon_path: Path | None) -> dict[str, Any]:
    if canon_path is None or not canon_path.exists():
        return {"present": False, "status": "MISSING", "missingAnchors": list(CANON_ANCHORS)}
    data = json.loads(canon_path.read_text(encoding="utf-8"))
    truths = data.get("coreTruths") or []
    joined = "\n".join(str(item) for item in truths)
    missing = [anchor for anchor in CANON_ANCHORS if anchor not in joined]
    if not isinstance(truths, list) or not truths or missing:
        status = "INCOMPLETE"
    else:
        status = "OK"
    return {
        "present": True,
        "status": status,
        "worldName": data.get("worldName"),
        "coreTruthCount": len(truths) if isinstance(truths, list) else 0,
        "missingAnchors": missing,
    }


def render_markdown(report: dict[str, Any]) -> str:
    lines: list[str] = [
        "# 千灯纪 · 运营只读巡检日报（LiveOps Audit）",
        "",
        f"- **生成时间 (UTC)**：`{report['generatedAtUtc']}`",
        f"- **巡检结论**：`{report['status']}`",
        "",
    ]

    log_info = report.get("serverLog")
    if log_info and log_info.get("present"):
        levels = log_info.get("levels", {})
        wd_events = log_info.get("watchdogEvents", 0)
        wd_lines = log_info.get("watchdogCollapsedLines", 0)
        wd_note = f" · 看门狗转储事件：`{wd_events}`（折叠 `{wd_lines}` 行）" if wd_events else ""
        lines += [
            "## 一、服务端日志健康摘要",
            "",
            f"- 日志总行数：`{log_info['totalLines']}`（时间段：`{log_info['firstTimestamp']}` ~ `{log_info['lastTimestamp']}`）",
            f"- `ERROR`：`{levels.get('ERROR', 0)}` · `FATAL`：`{levels.get('FATAL', 0)}` · `WARN`：`{levels.get('WARN', 0)}` · `Can't keep up!`：`{log_info['cantKeepUpCount']}`{wd_note}",
            f"- Kirito 寻路偏慢：`{log_info.get('kiritoPathingWarns', 0)}` · 寻路被拒：`{log_info.get('pathfindingDenied', 0)}`",
            _shutdown_save_line(log_info.get("shutdownSave") or {}),
            "",
        ]
        if log_info.get("scope") == "window":
            lines += _window_split_lines(log_info)
        if log_info["topErrors"]:
            lines += ["### Top ERROR 聚类", ""]
            for item in log_info["topErrors"]:
                lines.append(f"- `{item['count']}x` {item['signature']}")
            lines.append("")
        if log_info["topWarns"]:
            lines += ["### Top WARN 聚类（前 5）", ""]
            for item in log_info["topWarns"][:5]:
                lines.append(f"- `{item['count']}x` {item['signature']}")
            lines.append("")
    else:
        lines += ["## 一、服务端日志健康摘要", "", "- 本次未提供或未找到服务端日志。", ""]

    turns = report.get("residentTurns")
    if turns and turns.get("present") and turns.get("hasResidentTurns"):
        since_h = turns.get("windowSinceHours")
        window_label = f"最近 `{since_h:g}h`（`--since-hours={since_h:g}`）" if since_h is not None else "全量历史（未传 `--since-hours`）"
        min_utc = turns.get("minReceivedAtUtc")
        max_utc = turns.get("maxReceivedAtUtc")
        range_label = f"；实际记录范围：`{min_utc}` ~ `{max_utc}`" if min_utc and max_utc else ""
        lines += [
            "## 二、居民与伙伴对话质检（只读）",
            "",
            f"- 采样时间窗口：{window_label}{range_label}",
            f"- 采样轮次：`{turns['totalTurns']}`",
            f"- 决策分布：`{json.dumps(turns['decisions'], ensure_ascii=False)}`",
            f"- 结果分布：`{json.dumps(turns['outcomes'], ensure_ascii=False)}`",
            f"- 命中的质检告警：`{turns['findingCount']}` 条",
            "",
        ]
        if turns["topResidents"]:
            lines += [
                "### 活跃居民与送达/失败明细（Top 10）",
                "",
                "| 居民 | 总轮次 | 已送达 | 失败 | 其他 | 结果明细 |",
                "| :--- | ---: | ---: | ---: | ---: | :--- |",
            ]
            for item in turns["topResidents"][:10]:
                outcomes_map = item.get("outcomes") or {}
                detail = ", ".join(f"{k}:{v}" for k, v in sorted(outcomes_map.items(), key=lambda kv: (-kv[1], kv[0])))
                lines.append(
                    f"| **{item['resident']}** | {item['turns']} | {item.get('delivered', 0)} | "
                    f"{item.get('failed', 0)} | {item.get('other', 0)} | `{detail}` |"
                )
            lines.append("")
        if turns["findings"]:
            lines += ["### 质检告警明细", ""]
            for f in turns["findings"]:
                lines.append(
                    f"- **[{f['severity']}] `{f['rule']}`**（{f['resident']}）：{f['detail']}  \n"
                    f"  问：`{f['question']}` ｜ 答：`{f['answer']}`"
                )
            lines.append("")
        else:
            lines += ["- 本次采样未发现世界观穿帮、禁词或兜底异常。", ""]
    else:
        lines += ["## 二、居民与伙伴对话质检（只读）", "", "- 本次未提供对话数据库或库中无 `resident_turns` 表。", ""]

    canon = report.get("worldCanon")
    if canon and canon.get("present"):
        missing = canon.get("missingAnchors") or []
        missing_note = f"；缺少锚点：`{', '.join(missing)}`" if missing else ""
        lines += [
            "## 三、世界观真源核对",
            "",
            f"- 核对状态：`{canon.get('status', 'UNKNOWN')}`",
            f"- `worldName`：`{canon.get('worldName')}`，核心真源条数：`{canon.get('coreTruthCount')}`{missing_note}",
            "",
        ]
    else:
        lines += ["## 三、世界观真源核对", "", "- 核对状态：`MISSING`（未提供 world-canon.json）", ""]

    lines += [
        "---",
        "*本报告由 `tools/studio/liveops_audit.py` 在严格只读模式下生成。如需修代码请按 `.github/ISSUE_TEMPLATE/studio-liveops-proposal.yml` 转研发部处理。*",
        "",
    ]
    return "\n".join(lines)


def build_report(
    log_path: Path | None,
    turns_db: Path | None,
    roster_path: Path | None,
    canon_path: Path | None,
    since_hours: float | None,
    now: datetime | None = None,
    log_dir: Path | None = None,
) -> dict[str, Any]:
    roster_map = load_roster_map(roster_path)
    log_report = (
        analyze_server_log(log_path, since_hours=since_hours, now=now, log_dir=log_dir)
        if log_path
        else {"present": False}
    )
    turns_report = analyze_turns_db(turns_db, roster_map, since_hours=since_hours) if turns_db else {"present": False}
    canon_report = analyze_world_canon(canon_path)

    p0_or_err = (log_report.get("levels", {}).get("FATAL", 0) > 0) or any(
        f["severity"] == "P0" for f in turns_report.get("findings", [])
    )
    shutdown = log_report.get("shutdownSave") or {}
    has_warn = (
        (log_report.get("levels", {}).get("ERROR", 0) > 0)
        or (log_report.get("cantKeepUpCount", 0) >= 5)
        or shutdown.get("detected")
        or shutdown.get("mythicObserved")
        or int(shutdown.get("mythicMobsShutdownFailures") or 0) > 0
        or (turns_report.get("findingCount", 0) > 0)
        or canon_report.get("status") == "INCOMPLETE"
    )
    status = "ACTION_REQUIRED" if p0_or_err else ("ATTENTION" if has_warn else "HEALTHY")

    return {
        "generatedAtUtc": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "status": status,
        "serverLog": log_report,
        "residentTurns": turns_report,
        "worldCanon": canon_report,
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--log", type=Path, help="Path to Minecraft server log (read-only), usually latest.log")
    parser.add_argument(
        "--log-dir",
        type=Path,
        help="Directory of rotated server logs. With --since-hours, dated .log.zip and .log.gz archives in this directory are included. Defaults to the parent of --log.",
    )
    parser.add_argument("--turns-db", type=Path, help="Path to resident turns SQLite DB (read-only)")
    parser.add_argument("--roster", type=Path, help="Optional resident-roster.json for name lookup")
    parser.add_argument("--canon", type=Path, help="Optional world-canon.json")
    parser.add_argument(
        "--since-hours",
        type=float,
        default=None,
        help="Limit dialogue rows and server logs to the last N hours, including rotated archives beside --log",
    )
    parser.add_argument("--out-md", type=Path, help="Write Markdown report to file")
    parser.add_argument("--out-json", type=Path, help="Write JSON report to file")
    args = parser.parse_args(argv)

    if not args.log and not args.turns_db and not args.canon:
        parser.error("At least one of --log, --turns-db, or --canon must be specified.")

    report = build_report(
        log_path=args.log,
        turns_db=args.turns_db,
        roster_path=args.roster,
        canon_path=args.canon,
        since_hours=args.since_hours,
        log_dir=args.log_dir,
    )
    md = render_markdown(report)

    if args.out_json:
        args.out_json.parent.mkdir(parents=True, exist_ok=True)
        args.out_json.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    if args.out_md:
        args.out_md.parent.mkdir(parents=True, exist_ok=True)
        args.out_md.write_text(md, encoding="utf-8")
    else:
        print(md)

    return 0


if __name__ == "__main__":
    sys.exit(main())
