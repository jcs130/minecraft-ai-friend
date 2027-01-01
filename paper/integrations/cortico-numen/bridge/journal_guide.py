"""Project exact private command replies without inventing a claim or a path.

Only the requested read gets JSON. Movement, terrain checks and turn-in stay
ordinary decisions. Native transcripts are immutable, including older builds
that listed a final-stage submit button before the objective was complete.
"""
import json
import re

from team_travel import DUNGEON_STATUS, structured_command

_READ = re.compile(r"/?mycli journal(?: (?:mine|all|guild|ready|story|skills))?(?: [1-9]\d{0,3})?(?: --json)?")
_SUBMIT = re.compile(r"/?mycli journal submit ([a-z][a-z0-9_]{0,47}:[a-z0-9_.:-]{1,180})(?: --json)?")
_READY = ("ready_to_turn_in", "ready_to_claim")
MINE = "/mycli journal mine --json"
RUN = re.compile(r"[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}")


def _unique(pairs):
    if len(dict(pairs)) != len(pairs):
        raise ValueError("duplicate key")
    return dict(pairs)


def _packet(action, view, tag):
    """Use the original port message, since the normal preview stops at 4000."""
    if (action.verb != "command" or action.request_id != view.get("request_id")
            or view.get("dispatch_skipped") or view.get("verb") != "command"
            or view.get("status") != "completed" or view.get("terminal") is not True
            or view.get("execution_id") is not None):
        return None
    data = view.get("data") or {}
    if data.get("id") != action.request_id or data.get("state") not in ("partial", "complete"):
        return None
    native = json.loads(data["message"], object_pairs_hook=_unique)
    text = native["message"]
    if (native.get("success") is not True or not isinstance(text, str) or len(text) > 65536
            or view.get("text") != text[:4000]):
        return None
    text = text.replace("\r\n", "\n")
    head, found, output = text.partition("\nstdout:\n")
    command = structured_command(action).args["line"]
    echo = 'numen_command_receipt = {command = "' + command + '", output = {'
    if (not found or echo not in head or head.count("numen_command_receipt") != 1
            or not head.rstrip().endswith(", result = 1}}")
            or text.count("\nstdout:\n") != 1 or "stderr:" in text):
        return None
    rows = output.strip().splitlines()
    if tag == "MC_SITE_DUNGEON_STATE":
        rows = [line for line in rows if not line.startswith("MC_TRIAL_RESCUE_STATE ")]
    if len(rows) != 1 or not rows[0].startswith(tag + " "):
        return None
    packet = json.loads(rows[0][len(tag)+1:], object_pairs_hook=_unique)
    if isinstance(packet, dict) and type(packet.get("schemaVersion")) is int and packet["schemaVersion"] == 1:
        return packet


def refusal(action, receipt, body):
    if not body or not _SUBMIT.fullmatch(action.args.get("line", "")):
        return None
    try:
        row = _packet(action, receipt.model_dump(mode="json"), "MC_QUERY_ERROR")
        if (not row or row.get("kind") != "error" or row.get("scope") != "self"
                or row.get("playerUuid") != body or row.get("errorCode") != "TASK_NOT_SUBMITTABLE"
                or row.get("retryable") is not False or row.get("readOnly") is not True
                or type(row.get("observedAt")) is not int or row["observedAt"] <= 0):
            return None
        return receipt.model_copy(update={
            "status": "rejected", "terminal": True,
            "text": "本次没有交付。章节或阶段号不代表达成。核对该任务的剩余条件，满足前先做其他事。",
            "data": {"kind": "journal_refusal", "reason": "task_not_submittable",
                     "effectsApplied": False, "receipt": row, "next_safe_command": MINE},
        })
    except (KeyError, ValueError, TypeError, AttributeError, RecursionError):
        return None


def _ready(item):
    return (item.get("journalState") in _READY and item.get("canSubmit", True) is True
            and item.get("requiresVerification", False) is False
            and item.get("remaining", 0) == 0 and item.get("state") not in
            ("complete", "failed", "unavailable", "cancelled", "expired", "idle"))


def _summary(row, output, body, server):
    if (row.get("scope") != "self" or row.get("subjectUuid") != body or row.get("type") != "journal"
            or row.get("readOnly") is not True or row.get("serverId", server) != server
            or not isinstance(row.get("items"), list)):
        return output
    checks = []
    for item in row["items"]:
        if not isinstance(item, dict):
            return output
        if (row.get("storageUncertain") is False and row.get("counts", {}).get("sourcesPending") == 0
                and _ready(item)):
            continue
        removed = {item.pop(k, None) for k in ("submitCommand", "journalSubmitCommand")} - {None, ""}
        if item.get("nextCommand") in removed or _SUBMIT.fullmatch(item.get("nextCommand") or ""):
            item.update(nextCommand=MINE, nextAction="核对本人当前进度和未满足的条件")
        if removed or item.get("canSubmit") is True:
            item["canSubmit"] = False
        if item.get("sourceSystem") == "contract" and item.get("journalState") in ("in_progress", "paused", "blocked"):
            checks.append({k: item[k] for k in ("itemId", "stage", "stages", "progress", "target", "remaining") if k in item})
    view = {**output, "text": "MC_JOURNAL " + json.dumps(row, ensure_ascii=False, separators=(",", ":"))}
    if checks:
        return {"taskGuide": {"incompleteContracts": checks, "hint":
                "阶段号只表示做到哪一步。以上委托未达成，按剩余目标推进，暂不要提交。"}, **view}
    return view


def _point(v):
    return (isinstance(v, list) and len(v) == 3 and all(type(i) is int for i in v)
            and abs(v[0]) <= 30000000 and -2048 <= v[1] <= 2048 and abs(v[2]) <= 30000000)


def _waiting(row, step, ref, output):
    """An in-room wait is neither a route nor evidence of a clear or a join."""
    # rescueActive is coverage at this point. Only downed indicates incapacitation.
    kind, seconds = step.get("kind"), row.get("remainingSeconds")
    if (row.get("insideCombatArea") is not True or kind not in ("await_room", "boss_room_blocked", "enemy_capacity")
            or type(row.get("rescueActive")) is not bool or row.get("storageRecovery") != "none"
            or type(row.get("remainingMobs")) is not int or row["remainingMobs"] != 0
            or type(seconds) is not int or seconds <= 0
            or type(row.get("timeLimitSeconds")) is not int or seconds > row["timeLimitSeconds"]
            or type(row.get("attempt")) is not int or row["attempt"] < 0
            or not isinstance(ref["siteWorld"], str) or not ref["siteWorld"].strip()
            or step.get("world", ref["siteWorld"]) != ref["siteWorld"]
            or step.get("bounds", ref["bounds"]) != ref["bounds"]):
        return output
    wait = {k: ref[k] for k in ("site", "runId", "room", "rooms", "siteWorld")}
    wait.update({"kind": kind, "attempt": row["attempt"], "remainingAtSample": seconds})
    if kind != "await_room":
        at = step.get("checkAfter")
        if (step.get("runId") != ref["runId"] or type(at) is not int
                or not 1000000000000 <= at < 10000000000000):
            return output
        wait["checkAfter"] = at
    if kind == "boss_room_blocked":
        if row.get("bossRoomLocked") is not True or ref["room"] != ref["rooms"]:
            return output
        hint = "首领房有场外角色。核实现场和同伴报名，可请未参战者先退到门外。"
    elif kind == "enemy_capacity":
        hint = "本场在等刷怪名额，暂留房内即可。"
    else:
        hint = "尚未开战，服务端没说明原因。先留意现场和开战通知。"
    wait["hint"] = ("已到房内。" + hint + "别重走或重开，不要反复查状态。没有新情况就结束本轮，"
                    "持续无进展可告知同伴，兼做不离场的事。敌人出现、有人倒地或场次更新时以新情况为准。")
    return {"roomWait": wait, **output}


def _movement(row, status, output, name):
    run = row.get("run")
    step, bounds = row.get("nextStep") or {}, row.get("combatBounds") or {}
    stage, stages, target = row.get("stage"), row.get("stages"), row.get("target")
    if (not name or row.get("recipient") != name or row.get("activityType") != "site_dungeon"
            or row.get("commandRoot") != "/mycli dungeon" or not re.fullmatch(r"[a-z0-9_]{1,48}", row["id"])
            or (status[1] and status[1] != row["id"]) or not RUN.fullmatch(run)
            or run != row.get("participantRun") or run != row.get("runId", run)
            or row.get("participant") is not True or row.get("active") is not True
            or row.get("phase") != "moving" or row.get("paused") is not False or row.get("fault") != ""
            or row.get("downed") is not False or row.get("retrying") is not False
            or step.get("runId", run) != run or not _point(target)
            or type(stage) is not int or type(stages) is not int or not 1 <= stage <= stages <= 500):
        return output
    if any(not isinstance(bounds.get(k), list) or len(bounds[k]) != 3
           or any(type(n) not in (int, float) or not -30000001 <= n <= 30000001 for n in bounds[k])
           for k in ("min", "max")) or not all(a <= b <= c for a, b, c in zip(bounds["min"], target, bounds["max"])):
        return output
    ref = {"site": row["id"], "runId": run, "room": stage, "rooms": stages, "roomCenter": target,
           "siteWorld": bounds.get("world"), "bounds": bounds}
    if row.get("insideCombatArea") is True:
        return _waiting(row, step, ref, output)
    if (row.get("insideCombatArea") is not False or step.get("kind") != "reach_room" or not step.get("world")
            or step["world"] != bounds.get("world") or step.get("bounds") != bounds):
        return output
    if "waypoint" in step:
        if not _point(step["waypoint"]):
            return output
        ref["waypoint"] = step["waypoint"]
    ref["hint"] = ("先核对副本世界和当前位置。存档点只用于救援。沿可见通道向路点或目标房间分段步行，"
                   "先查看地形，进入范围即可，不挖墙、不必踩中心。无进展时换路，别围着原房间绕圈。")
    return {"routeGuide": ref, **output}


def project(action, original, output, body, name, server):
    """A route describes the site. It never attests a body's world, movement or arrival."""
    if action.verb != "command" or not body or not server or (output.get("data") or {}).get("id") != action.request_id:
        return output
    try:
        line = action.args["line"]
        if _READ.fullmatch(line):
            row = _packet(action, original, "MC_JOURNAL")
            if row:
                return _summary(row, output, body, server)
        elif status := DUNGEON_STATUS.fullmatch(line):
            row = _packet(action, original, "MC_SITE_DUNGEON_STATE")
            if row:
                return _movement(row, status, output, name)
    except (KeyError, ValueError, TypeError, AttributeError, RecursionError):
        pass
    return output
