#!/usr/bin/env python3
"""Read-only LiveOps daily patrol and NPC dialogue canon auditor.

Strictly read-only: opens SQLite databases in read-only URI mode, never writes
to any input file or database, and never prints credentials or secrets.
"""

from __future__ import annotations

import argparse
from collections import Counter
from dataclasses import dataclass
from datetime import datetime, timezone
import json
from pathlib import Path
import re
import sqlite3
import sys
import time
from typing import Any
from urllib.parse import quote


LOG_TS_RE = re.compile(r"^\[(\d{2}:\d{2}:\d{2})\]")
LOG_LEVEL_RE = re.compile(r"\[[^/\]]+/(INFO|WARN|ERROR|FATAL)\]")
LOG_SOURCE_RE = re.compile(r"\[(?:[^/\]]+/(?:INFO|WARN|ERROR|FATAL))\]:\s*(?:\[([^\]]+)\])?\s*(.*)$")
UUID_RE = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}", re.I)
NUM_RE = re.compile(r"-?\d+(?:\.\d+)?")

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


def normalize_error_signature(message: str) -> str:
    cleaned = UUID_RE.sub("<uuid>", message.strip())
    cleaned = NUM_RE.sub("<n>", cleaned)
    cleaned = re.sub(r"\s+", " ", cleaned)
    return cleaned[:140]


def analyze_server_log(log_path: Path, max_samples: int = 10) -> dict[str, Any]:
    if not log_path.exists():
        return {"present": False, "path": str(log_path)}

    total_lines = 0
    first_ts = None
    last_ts = None
    level_counts: Counter[str] = Counter()
    cant_keep_up = 0
    error_signatures: Counter[str] = Counter()
    warn_signatures: Counter[str] = Counter()
    recent_errors: list[str] = []

    with log_path.open("r", encoding="utf-8", errors="replace") as fh:
        for raw_line in fh:
            line = raw_line.rstrip("\r\n")
            total_lines += 1

            ts_match = LOG_TS_RE.match(line)
            if ts_match:
                ts = ts_match.group(1)
                if first_ts is None:
                    first_ts = ts
                last_ts = ts

            if "Can't keep up!" in line or "请检查服务器是否过载" in line:
                cant_keep_up += 1

            lvl_match = LOG_LEVEL_RE.search(line)
            if not lvl_match:
                continue
            level = lvl_match.group(1)
            level_counts[level] += 1

            src_match = LOG_SOURCE_RE.search(line)
            if src_match:
                plugin = src_match.group(1) or "server"
                msg = src_match.group(2)
            else:
                plugin = "server"
                msg = line

            if level in ("ERROR", "FATAL"):
                sig = f"[{plugin}] {normalize_error_signature(msg)}"
                error_signatures[sig] += 1
                recent_errors.append(line[:240])
                if len(recent_errors) > max_samples:
                    recent_errors.pop(0)
            elif level == "WARN":
                sig = f"[{plugin}] {normalize_error_signature(msg)}"
                warn_signatures[sig] += 1

    return {
        "present": True,
        "totalLines": total_lines,
        "firstTimestamp": first_ts,
        "lastTimestamp": last_ts,
        "levels": dict(level_counts),
        "cantKeepUpCount": cant_keep_up,
        "topErrors": [{"signature": k, "count": v} for k, v in error_signatures.most_common(10)],
        "topWarns": [{"signature": k, "count": v} for k, v in warn_signatures.most_common(10)],
        "recentErrors": recent_errors,
    }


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
        resident_counts[display_name] += 1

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

    return {
        "present": True,
        "hasResidentTurns": True,
        "totalTurns": len(rows),
        "windowSinceHours": since_hours,
        "minReceivedAtMs": min_ts,
        "maxReceivedAtMs": max_ts,
        "decisions": dict(decision_counts),
        "outcomes": dict(outcome_counts),
        "topResidents": [{"resident": k, "turns": v} for k, v in resident_counts.most_common(12)],
        "findingCount": len(findings),
        "findings": [f.to_dict() for f in findings],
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
        lines += [
            "## 一、服务端日志健康摘要",
            "",
            f"- 日志总行数：`{log_info['totalLines']}`（时间段：`{log_info['firstTimestamp']}` ~ `{log_info['lastTimestamp']}`）",
            f"- `ERROR`：`{levels.get('ERROR', 0)}` · `FATAL`：`{levels.get('FATAL', 0)}` · `WARN`：`{levels.get('WARN', 0)}` · `Can't keep up!`：`{log_info['cantKeepUpCount']}`",
            "",
        ]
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
        lines += [
            "## 二、居民与伙伴对话质检（只读）",
            "",
            f"- 采样轮次：`{turns['totalTurns']}`",
            f"- 决策分布：`{json.dumps(turns['decisions'], ensure_ascii=False)}`",
            f"- 结果分布：`{json.dumps(turns['outcomes'], ensure_ascii=False)}`",
            f"- 命中的质检告警：`{turns['findingCount']}` 条",
            "",
        ]
        if turns["topResidents"]:
            lines += ["### 活跃居民 Top 10", ""]
            for item in turns["topResidents"][:10]:
                lines.append(f"- **{item['resident']}**：{item['turns']} 轮")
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
        lines += [
            "## 三、世界观真源核对",
            "",
            f"- `worldName`：`{canon['worldName']}`，核心真源条数：`{canon['coreTruthCount']}`",
            "",
        ]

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
) -> dict[str, Any]:
    roster_map = load_roster_map(roster_path)
    log_report = analyze_server_log(log_path) if log_path else {"present": False}
    turns_report = analyze_turns_db(turns_db, roster_map, since_hours=since_hours) if turns_db else {"present": False}

    canon_report: dict[str, Any] = {"present": False}
    if canon_path and canon_path.exists():
        cdata = json.loads(canon_path.read_text(encoding="utf-8"))
        canon_report = {
            "present": True,
            "worldName": cdata.get("worldName"),
            "coreTruthCount": len(cdata.get("coreTruths") or []),
        }

    p0_or_err = (log_report.get("levels", {}).get("FATAL", 0) > 0) or any(
        f["severity"] == "P0" for f in turns_report.get("findings", [])
    )
    has_warn = (
        (log_report.get("levels", {}).get("ERROR", 0) > 0)
        or (log_report.get("cantKeepUpCount", 0) >= 5)
        or (turns_report.get("findingCount", 0) > 0)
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
    parser.add_argument("--log", type=Path, help="Path to Minecraft server log (read-only)")
    parser.add_argument("--turns-db", type=Path, help="Path to resident turns SQLite DB (read-only)")
    parser.add_argument("--roster", type=Path, help="Optional resident-roster.json for name lookup")
    parser.add_argument("--canon", type=Path, help="Optional world-canon.json")
    parser.add_argument("--since-hours", type=float, default=None, help="Filter turns within recent N hours")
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
