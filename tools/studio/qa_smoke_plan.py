#!/usr/bin/env python3
"""Studio QA L1 static configuration validator and optional staging HTTP probe.

Validates repository gameplay/canon invariants before staging server tests or PR
handoff. Zero third-party dependencies (pure Python 3 standard library).
"""

from __future__ import annotations

import argparse
from dataclasses import dataclass
from datetime import datetime, timezone
import json
from pathlib import Path
import re
import subprocess
import sys
from typing import Any
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen


ROUTE_DESC_MAX_CHARS = 180
REQUIRED_STUDIO_FILES = (
    "docs/studio/README.md",
    "docs/studio/roles/dev.md",
    "docs/studio/roles/qa.md",
    "docs/studio/roles/liveops.md",
    "docs/studio/roles/release-sre.md",
    ".github/ISSUE_TEMPLATE/studio-liveops-proposal.yml",
    ".github/ISSUE_TEMPLATE/studio-qa-bug.yml",
    ".github/PULL_REQUEST_TEMPLATE.md",
)


@dataclass
class CheckResult:
    name: str
    passed: bool
    detail: str

    def to_dict(self) -> dict[str, Any]:
        return {"name": self.name, "passed": self.passed, "detail": self.detail}


def check_world_canon(repo: Path) -> CheckResult:
    path = repo / "paper/integrations/resident-registry/resident-docs/world-canon.json"
    if not path.exists():
        alt = repo / "paper/integrations/resident-registry/characters.zh-CN.json"
        if not alt.exists():
            return CheckResult("world_canon_json", False, f"Missing {path.relative_to(repo).as_posix()} and {alt.relative_to(repo).as_posix()}")
        try:
            raw = alt.read_text(encoding="utf-8")
            data = json.loads(raw)
        except Exception as exc:
            return CheckResult("world_canon_json", False, f"Invalid JSON in {alt.name}: {exc}")
        if _has_unnegated_boss_typo(raw):
            return CheckResult("world_canon_json", False, f"Found unnegated forbidden boss typo '伊尔凡格' in {alt.name}")
        count = len(data) if isinstance(data, (list, dict)) else 0
        return CheckResult("world_canon_json", count > 0, f"Valid {alt.name} ({count} entries), zero unnegated boss typos")
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except Exception as exc:
        return CheckResult("world_canon_json", False, f"Invalid JSON: {exc}")

    truths = data.get("coreTruths")
    if not isinstance(truths, list) or not truths:
        return CheckResult("world_canon_json", False, "coreTruths must be a non-empty list")

    joined = "\n".join(str(t) for t in truths)
    missing = [kw for kw in ("青穗里", "黑旗", "伊尔芬格", "六大职业") if kw not in joined]
    if missing:
        return CheckResult("world_canon_json", False, f"Missing critical canon anchors: {missing}")

    return CheckResult("world_canon_json", True, f"Valid JSON with {len(truths)} coreTruths and all key anchors")


def _has_unnegated_boss_typo(raw_text: str) -> bool:
    for match in re.finditer("伊尔凡格", raw_text):
        prefix = raw_text[max(0, match.start() - 12) : match.start()]
        if any(neg in prefix for neg in ("不可写作", "严禁误写", "不要写作", "不是", "勿写", "别写")):
            continue
        return True
    return False


def check_dossiers(repo: Path) -> CheckResult:
    path = repo / "paper/integrations/resident-registry/resident-docs/dossiers.json"
    if not path.exists():
        alt = repo / "paper/integrations/resident-registry/resident-lines.zh-CN.json"
        if not alt.exists():
            return CheckResult("dossiers_json", False, f"Missing {path.relative_to(repo).as_posix()} and {alt.relative_to(repo).as_posix()}")
        try:
            raw = alt.read_text(encoding="utf-8")
            data = json.loads(raw)
        except Exception as exc:
            return CheckResult("dossiers_json", False, f"Invalid JSON in {alt.name}: {exc}")
        if _has_unnegated_boss_typo(raw):
            return CheckResult("dossiers_json", False, f"Found unnegated forbidden boss typo '伊尔凡格' in {alt.name}")
        count = len(data) if isinstance(data, (list, dict)) else 0
        return CheckResult("dossiers_json", count > 0, f"Valid {alt.name} ({count} entries), zero unnegated boss typos")
    try:
        raw = path.read_text(encoding="utf-8")
        data = json.loads(raw)
    except Exception as exc:
        return CheckResult("dossiers_json", False, f"Invalid JSON: {exc}")

    if _has_unnegated_boss_typo(raw):
        return CheckResult("dossiers_json", False, "Found unnegated forbidden boss typo '伊尔凡格' in dossiers.json")

    entries = (
        data.get("residents") or data.get("dossiers")
        if isinstance(data, dict)
        else data
    )
    count = len(entries) if isinstance(entries, (list, dict)) else 0
    if count == 0:
        return CheckResult("dossiers_json", False, "No dossier entries found")
    return CheckResult("dossiers_json", True, f"Valid JSON ({count} resident dossiers), zero unnegated boss typos")


def _extract_yaml_descriptions(text: str) -> list[tuple[int, str]]:
    """Extract `description:` values (including folded continuation lines) without requiring PyYAML."""
    lines = text.splitlines()
    results: list[tuple[int, str]] = []
    i = 0
    while i < len(lines):
        m = re.match(r"^(\s*)description:\s*(.*)$", lines[i])
        if not m:
            i += 1
            continue
        base_indent = len(m.group(1))
        first_val = m.group(2).strip()
        start_line = i + 1
        parts: list[str] = []
        if first_val and first_val not in ("|", ">", "|-", ">-"):
            parts.append(first_val.strip("'\""))
        j = i + 1
        while j < len(lines):
            nxt = lines[j]
            if not nxt.strip():
                j += 1
                continue
            indent = len(nxt) - len(nxt.lstrip(" "))
            if indent <= base_indent:
                break
            if re.match(r"^\s*-\s+", nxt) and indent <= base_indent + 2:
                break
            parts.append(nxt.strip())
            j += 1
        combined = " ".join(parts).strip()
        results.append((start_line, combined))
        i = j
    return results


def check_route_contracts(repo: Path, max_chars: int = ROUTE_DESC_MAX_CHARS) -> CheckResult:
    path = repo / "paper/plugins/AgentFriend/resources/route-contracts.yml"
    if not path.exists():
        return CheckResult("route_contracts_yml", False, f"Missing {path.relative_to(repo).as_posix()}")

    text = path.read_text(encoding="utf-8")
    descriptions = _extract_yaml_descriptions(text)
    if not descriptions:
        return CheckResult("route_contracts_yml", False, "No description fields found in route-contracts.yml")

    too_long = [(ln, len(val), val[:40]) for ln, val in descriptions if len(val) > max_chars]
    if too_long:
        preview = "; ".join(f"L{ln}({length} chars)" for ln, length, _ in too_long[:5])
        return CheckResult(
            "route_contracts_yml",
            False,
            f"{len(too_long)} description(s) exceed {max_chars} chars: {preview}",
        )

    return CheckResult(
        "route_contracts_yml",
        True,
        f"Checked {len(descriptions)} descriptions; all <= {max_chars} chars",
    )


def check_skill_manifest_sync(repo: Path) -> CheckResult:
    lock_path = repo / "paper/integrations/agent-portal/skill/runtime-lock.json"
    js_path = repo / "paper/integrations/agent-portal/src/agent-skill.mjs"
    if not lock_path.exists() or not js_path.exists():
        return CheckResult("skill_manifest_sync", False, "Missing runtime-lock.json or agent-skill.mjs")

    try:
        lock = json.loads(lock_path.read_text(encoding="utf-8"))
    except Exception as exc:
        return CheckResult("skill_manifest_sync", False, f"Invalid runtime-lock.json: {exc}")

    js_raw = js_path.read_text(encoding="utf-8")
    m = re.search(r"Object\.freeze\((\{.*\})\)", js_raw)
    if not m:
        return CheckResult("skill_manifest_sync", False, "Could not parse agentSkill JSON in agent-skill.mjs")
    try:
        portal_skill = json.loads(m.group(1))
    except Exception as exc:
        return CheckResult("skill_manifest_sync", False, f"Invalid agentSkill object: {exc}")

    if lock.get("version") != portal_skill.get("version"):
        return CheckResult(
            "skill_manifest_sync",
            False,
            f"Version mismatch: runtime-lock={lock.get('version')} vs agent-skill.mjs={portal_skill.get('version')}",
        )
    if lock.get("sdkVersion") != portal_skill.get("sdkVersion"):
        return CheckResult(
            "skill_manifest_sync",
            False,
            f"SDK version mismatch: runtime-lock={lock.get('sdkVersion')} vs agent-skill.mjs={portal_skill.get('sdkVersion')}",
        )
    return CheckResult(
        "skill_manifest_sync",
        True,
        f"Aligned on Skill {lock.get('version')} (SDK {lock.get('sdkVersion')})",
    )


def check_studio_docs(repo: Path) -> CheckResult:
    missing = [rel for rel in REQUIRED_STUDIO_FILES if not (repo / rel).is_file()]
    if missing:
        return CheckResult("studio_docs_present", False, f"Missing files: {missing}")
    return CheckResult("studio_docs_present", True, f"All {len(REQUIRED_STUDIO_FILES)} studio docs & templates present")


def check_public_source(repo: Path) -> CheckResult:
    script = repo / "tools/check_public_source.py"
    if not script.exists():
        return CheckResult("public_source_hygiene", False, "Missing tools/check_public_source.py")
    proc = subprocess.run(
        [sys.executable, str(script)],
        cwd=str(repo),
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
    )
    out = (proc.stdout or proc.stderr).strip()
    return CheckResult("public_source_hygiene", proc.returncode == 0, out[:200])


def probe_http(name: str, url: str, accept_statuses: tuple[int, ...] = (200,)) -> CheckResult:
    req = Request(url, headers={"User-Agent": "qiandengji-studio-qa/1.0"})
    try:
        with urlopen(req, timeout=5) as resp:
            ok = resp.status in accept_statuses
            return CheckResult(name, ok, f"HTTP {resp.status} from {url}")
    except HTTPError as exc:
        ok = exc.code in accept_statuses
        return CheckResult(name, ok, f"HTTP {exc.code} from {url}")
    except URLError as exc:
        return CheckResult(name, False, f"Connection error for {url}: {exc.reason}")
    except Exception as exc:
        return CheckResult(name, False, f"Error probing {url}: {exc}")


def run_suite(
    repo: Path,
    with_public_check: bool = False,
    portal_url: str | None = None,
    resident_url: str | None = None,
) -> dict[str, Any]:
    checks: list[CheckResult] = [
        check_studio_docs(repo),
        check_world_canon(repo),
        check_dossiers(repo),
        check_route_contracts(repo),
        check_skill_manifest_sync(repo),
    ]
    if with_public_check:
        checks.append(check_public_source(repo))
    if portal_url:
        base = portal_url.rstrip("/")
        checks.append(probe_http("staging_portal_health", f"{base}/api/v1/health", (200,)))
        checks.append(probe_http("staging_portal_site", f"{base}/api/v1/site", (200,)))
    if resident_url:
        base = resident_url.rstrip("/")
        checks.append(probe_http("staging_resident_health", f"{base}/health", (200, 401)))

    passed = sum(1 for c in checks if c.passed)
    failed = len(checks) - passed
    return {
        "generatedAtUtc": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "repo": repo.name,
        "summary": {"total": len(checks), "passed": passed, "failed": failed},
        "allPassed": failed == 0,
        "checks": [c.to_dict() for c in checks],
    }


def render_markdown(result: dict[str, Any]) -> str:
    s = result["summary"]
    lines = [
        "# 千灯纪 · QA 预检与配置验收回执",
        "",
        f"- **生成时间 (UTC)**：`{result['generatedAtUtc']}`",
        f"- **总计**：`{s['passed']}/{s['total']}` 通过（失败：`{s['failed']}`）",
        "",
        "| 检查项 | 结果 | 说明 |",
        "| :--- | :--- | :--- |",
    ]
    for c in result["checks"]:
        badge = "PASS" if c["passed"] else "FAIL"
        lines.append(f"| `{c['name']}` | **{badge}** | {c['detail']} |")
    lines.append("")
    return "\n".join(lines)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo", type=Path, default=Path("."), help="Path to repository worktree")
    parser.add_argument("--with-public-check", action="store_true", help="Also run tools/check_public_source.py")
    parser.add_argument("--portal-url", type=str, default=None, help="Optional staging portal base URL to probe")
    parser.add_argument("--resident-url", type=str, default=None, help="Optional staging resident service base URL")
    parser.add_argument("--out-json", type=Path, default=None, help="Write JSON receipt to file")
    parser.add_argument("--out-md", type=Path, default=None, help="Write Markdown receipt to file")
    args = parser.parse_args(argv)

    result = run_suite(
        repo=args.repo.resolve(),
        with_public_check=args.with_public_check,
        portal_url=args.portal_url,
        resident_url=args.resident_url,
    )
    md = render_markdown(result)

    if args.out_json:
        args.out_json.parent.mkdir(parents=True, exist_ok=True)
        args.out_json.write_text(json.dumps(result, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    if args.out_md:
        args.out_md.parent.mkdir(parents=True, exist_ok=True)
        args.out_md.write_text(md, encoding="utf-8")
    else:
        print(md)

    return 0 if result["allPassed"] else 1


if __name__ == "__main__":
    sys.exit(main())
