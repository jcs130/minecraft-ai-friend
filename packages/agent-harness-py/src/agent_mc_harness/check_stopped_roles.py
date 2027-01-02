"""Offline identity check for a first hold registration, restart and cold restore.

This command only reads supplied snapshots. The operator must separately verify
their provenance, service binary, freshness, native leases and process lifetimes.
"""
import argparse
import json
from pathlib import Path

from .guide_roles import parse_guide_roster
from .stopped_roles import StoppedRoles, _unique, _uuid


def _require(condition):
    if not condition:
        raise ValueError("stopped_roles_not_equivalent")


def _zero(value):
    return type(value) is int and value == 0


def _seats(report, server_id, *, drained=False):
    _require(type(report["schema"]) is int and report["schema"] == 1)
    _require(report.get("serverId", server_id) == server_id)
    _require(report["pausing"] is drained and report.get("shutdownComplete", False) is drained)
    _require(report.get("gameOffline", False) is False and report.get("attention", []) == [])
    _require(report.get("readyForMaintenance", drained) is drained and _zero(report.get("deferredOriginals", 0)))
    _require(type(report["pid"]) is int and report["pid"] > 0 and isinstance(report["roles"], list))
    seats = {}
    bodies, characters = set(), set()
    for row in report["roles"]:
        key = row["id"]
        body, character = _uuid(row["bodyId"]), _uuid(row["characterId"])
        _require(isinstance(key, str) and key and key not in seats and body not in bodies and character not in characters)
        _require(row["bodyKind"] in {"maid", "villager", "numen"})
        _require(type(row["running"]) is bool and _zero(row["unknownRequests"]))
        health, autonomy = row["health"], row["autonomy"]
        _require(health["kind"] == row["bodyKind"] and row["error"] is None and health.get("last_error") is None)
        _require(autonomy["pendingRequests"] == [] and _zero(autonomy["pendingDialogueCount"])
                 and autonomy["needsAttention"] is False)
        if row["running"]:
            _require(not drained and row.get("controlMode") is None and row["cleanupComplete"] is False
                     and health["connected"] is True and health["lifecycle"] == "ready")
        else:
            _require(row["cleanupComplete"] is True and health["connected"] is False and health["lifecycle"] == "destroyed")
        lease = row.get("externalLeaseObserved")
        if row.get("controlMode") == "waiting_for_external_release":
            _require(row["bodyKind"] == "numen")
            if not drained or lease is not None:
                _require(isinstance(lease, dict) and type(lease.get("epoch")) is int and lease["epoch"] > 0
                         and type(lease.get("sampledAt")) is int and lease["sampledAt"] > 0 and lease.get("workPending") is False)
        else:
            _require(lease is None)
        seats[key] = (body, character, row["bodyKind"], row["running"], row.get("controlMode"))
        bodies.add(body)
        characters.add(character)
    return seats


def _proof(stopped, report):
    summary = report["stoppedRoles"]
    _require(type(summary["schema"]) is int and type(summary["count"]) is int
             and summary == stopped.summary("verified") and summary["status"] == "verified")


def verify(stopped, server_id, original_roster, baseline, shutdown, recovered):
    """Compare the original running set plus external occupants and explicit holds."""
    _require(stopped is not None and stopped.by_id and stopped.intact())
    source = parse_guide_roster(original_roster, server_id, {"model": "offline"})
    before, closed = _seats(baseline, server_id), _seats(shutdown, server_id, drained=True)
    _require(baseline["pid"] == shutdown["pid"] and before.keys() == closed.keys())
    registered = "stoppedRoles" in baseline
    if registered:
        _proof(stopped, baseline)
        _proof(stopped, shutdown)
    else:
        _require("stoppedRoles" not in shutdown and stopped.by_id.keys() <= before.keys())
    for key, hold in stopped.by_id.items():
        _require(key in source and source[key].owner_id == hold.owner and source[key].body_id == hold.body
                 and source[key].character_id == hold.character)
    for key, seat in before.items():
        _require(closed[key][:3] == seat[:3] and closed[key][4] == seat[4])
        if key in stopped.by_id:
            hold = stopped.by_id[key]
            _require(not registered and seat == (hold.body, hold.character, "maid", False, "available_for_external_controller"))
        else:
            _require(seat[0] not in stopped.bodies and seat[1] not in stopped.characters)
            _require(seat[3] or seat[4] == "waiting_for_external_release")
    expected = {k: v for k, v in before.items() if k not in stopped.by_id}
    _require(recovered["pid"] != baseline["pid"])
    _proof(stopped, recovered)
    _require(_seats(recovered, server_id) == expected)
    return {"equivalent": True, "total": len(expected) + len(stopped.by_id), "held": len(stopped.by_id),
            "running": sum(v[3] for v in expected.values()), "external": sum(not v[3] for v in expected.values())}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("state", "server-id", "sha256", "roster", "baseline", "shutdown", "recovered"):
        parser.add_argument("--" + name, required=True)
    args = parser.parse_args()
    try:
        holds = StoppedRoles.load(Path(args.state), {"serverId": args.server_id, "stoppedRolesSha256": args.sha256})
        docs = [json.loads(Path(p).read_text(encoding="utf-8-sig"), object_pairs_hook=_unique)
                for p in (args.roster, args.baseline, args.shutdown, args.recovered)]
        result = verify(holds, args.server_id, *docs)
    except (OSError, ValueError, TypeError, AttributeError, KeyError):
        print(json.dumps({"equivalent": False}))
        return 1
    print(json.dumps(result))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
