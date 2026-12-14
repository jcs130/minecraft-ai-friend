"""Bounded historical evidence only, from this seat's private, single-server journal.

dispatch has no server column. Pass the journal opened by load_body together with
the same config's bodyId/serverId. Do not call for a shared or migrated database.
No replay, network access, inventory mutation, raw text or execution authority.
"""
import json
import re
import sqlite3
import time

_JOURNAL = re.compile(r"/mycli journal(?: (?:all|mine))?(?: 1)?(?: --json)?")
_STATUS = re.compile(r"/mycli guild status(?: --json)?")
_CHANGE = re.compile(r"/mycli (?:guild (?:accept|abandon|claim|exam (?:start|cancel|submit))|journal submit|"
                     r"commission (?:accept|claim|cancel)|tasks (?:accept|claim)|dungeon (?:start|claim))(?: |$)")
_KINDS = {"contract", "assessment", "story", "native_task", "commission", "dungeon", "site_reward"}
_OPEN = {"in_progress", "paused", "ready_to_claim", "ready_to_turn_in", "blocked"}
_PHASES = {"find_target", "resume_same_structure", "return_to_required_dimension", "resume_survival",
           "wait_for_terrain", "travel_to_stage_area", "find_target_biome", "plan_optional_expedition"}
_MISSING = {"进入任务指定的天然结构内部": "natural_structure_interior",
            "回到原先记录的同一座遗迹内部": "same_structure_interior"}


def _number(x):
    return type(x) is int and 0 <= x <= 2**53-1


def _read(rid, cmd, value, body, server, journal):
    r = json.loads(value or "{}")
    d = r.get("data") or {}
    if (r.get("status") != "completed" or r.get("terminal") is not True or r.get("verb") != "command"
            or r.get("request_id") != rid or d.get("id") != rid):
        return None
    # Lua uses 'partial' for the envelope even when the inner read succeeded.
    msg = json.loads(d["message"])
    text = r["text"].replace("\r\n", "\n")
    head, _, stdout = text.partition("\nstdout:\n")
    if (msg.get("success") is not True or msg.get("message") != r["text"]
            or ('numen_command_receipt = {command = "' + cmd + '",') not in head
            or not head.rstrip().endswith(", result = 1}}")):
        return None
    matches = []
    for row in stdout.partition("\nstderr:\n")[0].splitlines():
        row = row.strip()
        if journal and row.startswith("MC_JOURNAL "):
            matches.append(json.loads(row[11:]))
        elif not journal and row.startswith('{"type":"MC_MARKET_STATUS",'):
            matches.append(json.loads(row))
    if len(matches) != 1:
        return None
    v = matches[0]
    if (not _number(v.get("schemaVersion")) or v["schemaVersion"] != 1
            or v.get("subjectUuid", None if journal else body) != body
            or v.get("scope", None if journal else "self") != "self"
            or v.get("serverId", server) != server):
        return None
    return v


def _project(v, status, now):
    at = v.get("observedAt")
    if (v.get("type") != "journal" or v.get("readOnly") is not True or v.get("filter") not in ("mine", "all")
            or v.get("page") != 1 or v.get("storageUncertain") is not False
            or not _number(at) or not 0 <= now-at <= 86_400_000
            or not isinstance(v.get("items"), list)):
        return {}
    objectives, blockers, seen = [], set(), set()
    for z in v["items"][:16]:
        kind, key, phase = z.get("sourceSystem"), z.get("sourceId"), z.get("journalState")
        if (kind not in _KINDS or phase not in _OPEN or z.get("readOnly") is not True
                or not re.fullmatch(r"[a-z][a-z0-9_]{0,47}", key or "")
                or z.get("itemId") != f"{kind}:{key}" or (kind, key) in seen):
            continue
        expiry = z.get("expiresAt")
        if expiry is not None and (not _number(expiry) or 0 < expiry <= now):
            continue
        seen.add((kind, key))
        obj = {"kind": kind, "id": key, "phase": phase}
        p, t = z.get("progress"), z.get("target")
        if _number(p) and _number(t) and 0 <= p <= t and t > 0 and z.get("remaining") == t-p:
            obj.update(progress=p, target=t, remaining=t-p)
            if (kind == "contract" and status and status.get("task") == key
                    and status.get("progress") == p and status.get("target") == t
                    and status.get("remaining") == t-p and status.get("phase") in _PHASES):
                blockers.add(status["phase"])
        missing = sorted({_MISSING[x] for x in z.get("missingConditions", []) if x in _MISSING})
        if missing:
            obj["missing"] = missing
            blockers.update(missing)
        if phase == "blocked":
            blockers.add("blocked")
        objectives.append(obj)
        if len(objectives) >= 4:
            break
    return ({"scope": "historical", "stale": True, "observedAt": at, "objectives": objectives,
             "blockers": sorted(blockers), "refresh": "journal_mine"} if objectives else {})


def read_objective_evidence(journal, body_id, server_id):
    """No fallback past a newer malformed/self-inconsistent or known superseding read."""
    if not all(isinstance(v, str) and v.strip() for v in (body_id, server_id)):
        return {}
    try:
        status = None
        rows = journal.db.execute("SELECT id, action, receipt FROM dispatch WHERE body=? "
                                  "ORDER BY rowid DESC LIMIT 64", (body_id,))
        for rid, action, raw in rows:
            a = json.loads(action)
            if a.get("verb") != "command":
                continue
            cmd = " ".join(a["args"]["line"].split())
            if a.get("request_id") != rid or a.get("serverId", server_id) != server_id or _CHANGE.match(cmd):
                return {}
            if _STATUS.fullmatch(cmd) and status is None:
                status = _read(rid, cmd, raw, body_id, server_id, False) or {}
            if _JOURNAL.fullmatch(cmd):
                v = _read(rid, cmd, raw, body_id, server_id, True)
                return _project(v, status, int(time.time()*1000)) if v else {}
    except (sqlite3.Error, TypeError, KeyError, ValueError, AttributeError, RecursionError):
        pass
    return {}


def live_objectives(action, view, body_id, server_id):
    """Typed facts only. The SDK ignores frames from lookups and prior attachments."""
    try:
        if action.verb != "command" or not body_id or not server_id:
            return None
        line = action.args["line"]
        journal = bool(_JOURNAL.fullmatch(line))
        if not journal and not _STATUS.fullmatch(line):
            return None
        value = _read(action.request_id, line, json.dumps(view), body_id, server_id, journal)
        if not value:
            return None
        now = int(time.time() * 1000)
        if not journal:
            # MC_MARKET_STATUS has no run ID. Only refine an existing
            # same-task snapshot. Never create an active contract from it.
            key = value.get("task")
            done, total = value.get("progress"), value.get("target")
            if (value.get("type") != "MC_MARKET_STATUS" or value.get("phase") not in _PHASES
                    or not re.fullmatch(r"[a-z][a-z0-9_]{0,47}", key or "")
                    or not _number(done) or not _number(total) or not 0 <= done <= total
                    or total == 0 or value.get("remaining") != total - done):
                return None
            return dict(kind="detail", key="contract:"+key, phase=value["phase"],
                        progress=done, target=total)
        at = value.get("observedAt")
        if (not _number(at) or not 0 <= now-at <= 120_000 or value.get("type") != "journal"
                or value.get("readOnly") is not True or value.get("storageUncertain") is not False
                or value.get("counts", {}).get("sourcesPending") != 0 or value.get("page") != 1
                or value.get("filter") not in {"all","mine"} or not isinstance(value.get("items"), list)):
            return None
        projected = _project(value, None, now)
        items = []
        for item in projected.get("objectives", []):
            key = item["kind"] + ":" + item["id"]
            rows = [z for z in value["items"] if z.get("itemId") == key]
            if len(rows) != 1:
                return None
            row = rows[0]
            instance = row.get("taskKey")
            run = row.get("runId")
            if (not re.fullmatch(r"[A-Za-z0-9_.:/#-]{1,150}", instance or "")
                    or (run and instance != key+":"+run)
                    or (item["kind"] in {"assessment", "contract"} and not run)):
                continue
            phase = {"in_progress":"active", "ready_to_claim":"deliver",
                     "ready_to_turn_in":"deliver"}.get(item["phase"], item["phase"])
            slot = dict(key=key, instance=instance, phase=phase, observedAt=at)
            if row.get("expiresAt"):
                slot["expiresAt"] = row["expiresAt"]
            if "progress" in item:
                slot.update(progress=item["progress"], target=item["target"])
            if item.get("missing"):
                slot["missing"] = item["missing"]
            items.append(slot)
        return dict(kind="journal", observedAt=at, objectives=items, total=value["counts"].get("accepted"),
                    partial=value.get("pages") != 1 or len(items) != value["counts"].get("accepted"))
    except (AttributeError, KeyError, TypeError, ValueError, RecursionError):
        return None
