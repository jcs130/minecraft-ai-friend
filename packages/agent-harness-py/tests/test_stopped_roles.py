import asyncio
import json
import shutil
from copy import deepcopy
from hashlib import sha256
from uuid import uuid4

import httpx
import pytest

from agent_mc_harness import npc_service
from agent_mc_harness.check_stopped_roles import verify
from agent_mc_harness.guide_roles import parse_guide_roster
from agent_mc_harness.resident_slots import BirthRegistry
from agent_mc_harness.stopped_roles import StoppedRoles

SERVER = "offline-test"


def member(**changes):
    return {"ownerId": str(uuid4()), "maidId": str(uuid4()), "name": "灯", "autoEnroll": True, **changes}


def roster(*rows):
    return {"protocol": "qiandengji-maid-body/v1", "maids": list(rows)}


def roles(*rows):
    return parse_guide_roster(roster(*rows), SERVER, {"model": "test"})


def entry(role):
    return {"id": role.id, "bodyId": str(role.body_id), "characterId": str(role.character_id), "ownerId": str(role.owner_id)}


def register(state, *rows, **changes):
    payload = {"schema": 1, "serverId": SERVER, "roles": list(rows), **changes}
    data = json.dumps(payload).encode()
    (state / "stopped-roles.json").write_bytes(data)
    return {"serverId": SERVER, "stoppedRolesSha256": sha256(data).hexdigest()}


@pytest.mark.parametrize("guide", [False, True])
def test_hold_survives_absence_rename_and_reappearance(tmp_path, guide):
    a, b = member(), member()
    if guide:
        a["confirmed"] = True
    first, other = roles(a, b).values()
    settings = register(tmp_path, entry(first))
    holds = StoppedRoles.load(tmp_path, settings)
    assert holds.eligible(roles()) == ({}, "verified")
    assert holds.eligible(roles(a | {"name": "重命名"}, b)) == ({other.id: other}, "verified")
    alias = a | ({"maidId": str(uuid4())} if guide else {"ownerId": str(uuid4())})
    assert holds.eligible(roles(alias, b)) == ({other.id: other}, "conflict")
    body_alias = {**a, "confirmed": True} if not guide else member(maidId=a["maidId"])
    assert holds.eligible(roles(body_alias)) == ({}, "conflict")
    holds.require_available(other)
    for key in ("id", "body_id", "character_id"):
        with pytest.raises(ValueError, match="reserved"):
            holds.require_available(other.model_copy(update={key: getattr(first, key)}))
    with pytest.raises(ValueError, match="reserved"):
        holds.require_available(other.model_copy(update={"social_previous_bodies": [first.body_id]}))
    assert set(holds.summary("verified")) == {"count", "schema", "status", "sha256"}


def test_opt_in_requires_both_files_and_exact_bytes(tmp_path):
    assert StoppedRoles.load(tmp_path, {}) is None
    settings = register(tmp_path, entry(next(iter(roles(member()).values()))))
    with pytest.raises(ValueError, match="unreviewed"):
        StoppedRoles.load(tmp_path, {})
    registry = StoppedRoles.load(tmp_path, settings)
    path = tmp_path / "stopped-roles.json"
    path.write_bytes(path.read_bytes() + b" ")
    assert registry.summary("verified")["status"] == "unavailable"
    with pytest.raises(ValueError, match="digest"):
        StoppedRoles.load(tmp_path, settings)
    path.unlink()
    with pytest.raises(FileNotFoundError):
        StoppedRoles.load(tmp_path, settings)


def test_ambiguous_configuration_rejected(tmp_path):
    row = entry(next(iter(roles(member()).values())))
    for fields in ({"serverId": "other"}, {"schema": True}, {"schema": 1.0}, {"roles": [row, row]},
                   {"roles": [row | {"id": "alias"}]}, {"roles": [row | {"characterId": str(uuid4())}]},
                   {"roles": [row | {"ownerId": row["bodyId"]}]}, {"extra": True}):
        with pytest.raises(ValueError):
            StoppedRoles.load(tmp_path, register(tmp_path, row, **fields))
    raw = b'{"schema":1,"schema":1,"serverId":"offline-test","roles":[]}'
    (tmp_path / "stopped-roles.json").write_bytes(raw)
    with pytest.raises(ValueError, match="duplicate"):
        StoppedRoles.load(tmp_path, {"serverId": SERVER, "stoppedRolesSha256": sha256(raw).hexdigest()})


def test_new_and_previous_births_cannot_take_a_reserved_character(tmp_path):
    held, other = roles(member(), member()).values()
    holds = StoppedRoles.load(tmp_path, register(tmp_path, entry(held)))
    templates = {other.id: other}
    profile = {"characterId": str(held.character_id), "name": "试验", "persona": "试验"}
    registry = BirthRegistry(tmp_path, templates, [], reserved=holds.by_id.values())
    try:
        with pytest.raises(ValueError, match="already_assigned"):
            registry.bind(other, profile)
        assert registry.restore(other) is None
    finally:
        registry.db.close()
    previous = BirthRegistry(tmp_path, templates, [])
    try:
        previous.bind(other, profile)
    finally:
        previous.db.close()
    with pytest.raises(ValueError, match="binding_changed"):
        BirthRegistry(tmp_path, templates, [], reserved=holds.by_id.values())


def test_service_never_constructs_or_posts_held_body_after_cold_restore(tmp_path, monkeypatch):
    row = member(confirmed=True)
    held = next(iter(roles(row).values()))
    pause = tmp_path / "pause"
    state = tmp_path / "state"
    state.mkdir()
    token, provider, static, config = (tmp_path / key for key in ("token", "provider", "static", "settings"))
    token.write_text("fixture")
    provider.write_text('{"baseUrl":"http://127.0.0.1:1/v1","apiKey":"fixture"}')
    static.write_text('{"schema":1,"roles":[]}')
    config.write_text(json.dumps({
        **register(state, entry(held)), "schema": 1, "rolesFile": str(static), "stateDirectory": str(state),
        "providers": {"tokenplan": str(provider)}, "bodies": {}, "pauseFile": str(pause),
        "guideCompanions": {"model": "test", "tokenFile": str(token), "endpoint": "http://127.0.0.1:1/maid-body",
                            "portal": {"tokenFile": str(token), "endpoint": "http://127.0.0.1:1/api/v1/internal/player-companions"}},
    }))
    calls = []

    def route(request):
        data = json.loads(request.content)
        calls.append(data)
        if data == {"operation": "maid_list"}:
            return httpx.Response(200, json={"protocol": "qiandengji-maid-body/v1", "guides": [row]})
        assert data == {"guides": []}
        return httpx.Response(200, json={"profiles": []})

    client = httpx.AsyncClient
    monkeypatch.setattr(httpx, "AsyncClient", lambda **kw: client(transport=httpx.MockTransport(route), **kw))
    publish = npc_service.StatusFile.publish

    def record(file, report):
        assert report["roles"] == [] and report["stoppedRoles"]["status"] == "verified"
        pause.touch()
        return publish(file, report)

    monkeypatch.setattr(npc_service.StatusFile, "publish", record)
    monkeypatch.setattr(npc_service, "NativeMaidBridge", lambda *a, **kw: pytest.fail("held bridge constructed"))
    sleep = asyncio.sleep
    monkeypatch.setattr(asyncio, "sleep", lambda t: sleep(0))
    backup = tmp_path / "cold"
    shutil.copytree(state, backup)
    for index in range(2):
        if index:
            state.rename(tmp_path / "previous")
            shutil.copytree(backup, state)
            pause.unlink()
        asyncio.run(asyncio.wait_for(npc_service.serve(config), timeout=5))
        assert json.loads((state / "health.json").read_bytes())["shutdownComplete"] is True
        assert not (state / held.id).exists()
    assert calls == [{"operation": "maid_list"}, {"guides": []}] * 2


def snapshot(role, active):
    return {"id": role.id, "bodyId": str(role.body_id), "characterId": str(role.character_id), "bodyKind": "maid",
            "running": active, "controlMode": None if active else "available_for_external_controller",
            "health": {"kind": "maid", "connected": active, "lifecycle": "ready" if active else "destroyed"},
            "cleanupComplete": not active, "error": None, "unknownRequests": 0,
            "autonomy": {"pendingRequests": [], "pendingDialogueCount": 0, "needsAttention": False}}


def test_inventory_check_requires_exact_membership_modes_and_original_owner(tmp_path):
    a, b = member(), member()
    held, active = roles(a, b).values()
    holds = StoppedRoles.load(tmp_path, register(tmp_path, entry(held)))
    before = {"schema": 1, "pid": 10, "pausing": False, "roles": [snapshot(held, False), snapshot(active, True)]}
    drained = {**before, "pausing": True, "shutdownComplete": True,
               "roles": [snapshot(held, False), snapshot(active, False) | {"controlMode": None}]}
    after = {**before, "pid": 11, "roles": [snapshot(active, True)], "stoppedRoles": holds.summary("verified")}
    assert verify(holds, SERVER, roster(a), before, drained, after) == {
        "equivalent": True, "total": 2, "running": 1, "held": 1, "external": 0}
    for mutation in ({"roles": []}, {"roles": before["roles"]}, {"pid": 10}, {"stoppedRoles": holds.summary("conflict")},
                     {"shutdownComplete": True}, {"serverId": "other"}, {"deferredOriginals": 1},
                     {"roles": [snapshot(held, True)]}, {"roles": [snapshot(active, False)]},
                     {"roles": [snapshot(active, True) | {"unknownRequests": 1}]}):
        with pytest.raises(ValueError):
            verify(holds, SERVER, roster(a), before, drained, after | mutation)
    with pytest.raises(ValueError):
        verify(holds, SERVER, roster(a | {"ownerId": str(uuid4())}), before, drained, after)
    invalid = deepcopy(drained)
    invalid["roles"][0]["autonomy"]["pendingDialogueCount"] = 1
    with pytest.raises(ValueError):
        verify(holds, SERVER, roster(a), before, invalid, after)
    for mode in ("closing", "close_failed", "available_for_external_controller"):
        invalid = deepcopy(drained)
        invalid["roles"][1]["controlMode"] = mode
        with pytest.raises(ValueError):
            verify(holds, SERVER, roster(a), before, invalid, after)
    next_stop = {**drained, "pid": 11, "stoppedRoles": after["stoppedRoles"], "roles": drained["roles"][1:]}
    assert verify(holds, SERVER, roster(a), after, next_stop, after | {"pid": 12})["total"] == 2


def test_external_host_requires_positive_lease_evidence_and_unmodified_role(tmp_path):
    a = member()
    held, external = roles(a, member()).values()
    holds = StoppedRoles.load(tmp_path, register(tmp_path, entry(held)))
    lease = {"epoch": 5, "sampledAt": 1000, "workPending": False}
    idle = snapshot(external, False)
    idle["health"]["kind"] = "numen"
    idle.update(bodyKind="numen", controlMode="waiting_for_external_release")
    proved = idle | {"externalLeaseObserved": lease}
    baseline = {"schema": 1, "pid": 10, "pausing": False, "roles": [snapshot(held, False), proved]}
    shutdown = {**baseline, "pausing": True, "shutdownComplete": True, "roles": [snapshot(held, False), idle]}
    recovered = {**baseline, "pid": 11, "stoppedRoles": holds.summary("verified"), "roles": [proved]}
    assert verify(holds, SERVER, roster(a), baseline, shutdown, recovered)["external"] == 1
    for bad in (idle, proved | {"error": "close_TimeoutError"}, proved | {"controlMode": "closing"},
                proved | {"externalLeaseObserved": lease | {"workPending": True}}):
        with pytest.raises(ValueError):
            verify(holds, SERVER, roster(a), baseline, shutdown, recovered | {"roles": [bad]})
