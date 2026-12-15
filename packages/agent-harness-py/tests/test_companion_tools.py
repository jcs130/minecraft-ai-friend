"""Owner-tool aliases must not duplicate writes or rebind an existing companion."""
from __future__ import annotations

from typing import Any

import pytest
from fakes import COMPANION, MAID, OWNER, FakeBridge, text
from test_contract import SCOPE

from agent_mc_harness import BodyAction
from agent_mc_harness.body.maid import MaidBody
from agent_mc_harness.companions import companion_rows, tool_arguments
from agent_mc_harness.guide_roles import parse_guide_roster


class Connection(FakeBridge):
    def __init__(self, name: str = "mc_companions") -> None:
        super().__init__()
        self.name = name
        self.row = {"companionId": MAID, "ownerId": OWNER, "name": "A"}
        self.operation: dict[str, Any] = {}
        self.ctx: dict[str, Any] = {}
        self.result_data: dict[str, Any] = {}

    async def open(self) -> None:
        schema = {"properties": {"action": {"enum": ["list", "context", "transfer", "receipt", "inventory", "follow"]},
                                 "companionId": {"type": "string"}, "requestId": {"type": "string"},
                                 "playerWindowSlot": {"type": "integer"}}}
        self.tools = [{"name": name, "inputSchema": schema} for name in ("mc_maids", self.name)]

    async def call(self, name: str, arguments: dict[str, Any], *, timeout: float = 45, request_id: str | None = None,
                   **extra: Any) -> dict[str, Any]:
        self.calls.append((name, arguments, request_id))
        assert name == self.name and "maidId" not in arguments
        action = arguments["action"]
        data: dict[str, Any] = {"companionId": MAID, "ownerId": OWNER}
        if action == "list":
            data = {"companions": [self.row]}
        elif action == "context":
            data = {**data, "lifeState": "alive", "dimension": "minecraft:overworld", **self.ctx}
        elif action == "inventory":
            data["slots"] = []
        elif action == "receipt":
            data.update({"operationId": arguments["operationId"], "action": arguments["operationAction"],
                         "status": "completed", **self.result_data})
        else:
            assert request_id == arguments["requestId"]
            op = {**data, "action": action, "status": "queued", "operationId": request_id,
                  "goalCompleted": False, **self.operation}
            return text("queued, query original ID", structured={"protocol": "agent-mc/v1", "data": {"companionOperation": op}})
        return text({"action": action, "recipientUuid": OWNER, "data": data, "ok": True})


def bind(bridge: Connection, **settings: Any) -> MaidBody:
    return MaidBody(bridge, scope=SCOPE, owner_id=OWNER, poll_seconds=0, result_poll_seconds=0, context_poll_seconds=0, **settings)


@pytest.mark.parametrize("name", ["mc_companions", "mymc_companions"])
def test_canonical_discovery_and_reconciliation(run: Any, name: str) -> None:
    async def go() -> None:
        bridge = Connection(name)
        body = bind(bridge)
        await body.spawn()
        try:
            assert body.companion_id == MAID and body.health().extra["companionId"] == MAID
            identity = body.identity()
            assert identity and identity.body_id == MAID and identity.scope == SCOPE
            snap = await body.snapshot()
            assert snap.inventory is not None and snap.inventory["companionId"] == MAID
            assert "companionId" not in str(body.capabilities().native_actions)
            action = BodyAction(verb="transfer", args={"direction": "put", "slot": 1, "playerSlot": 2, "count": 1},
                                request_id="transfer_1")
            first = await body.act(action)
            assert first.status == "accepted" and not first.terminal
            assert bridge.calls[-1] == (name, {"direction": "put", "slot": 1, "playerWindowSlot": 38, "count": 1,
                                               "action": "transfer", "companionId": MAID, "requestId": "transfer_1"}, "transfer_1")
            bridge.result_data = {"companionId": COMPANION}
            assert (await body.result("transfer_1")).status != "completed"
            bridge.result_data = {}
            assert (await body.result("transfer_1")).status == "completed"
            assert bridge.calls[-1][1]["operationId"] == "transfer_1"
            assert (await body.act(action)).status == "completed"
            assert len([call for call in bridge.calls if call[2]]) == 1
        finally:
            await body.destroy()
    run(go())


def test_conflicting_body_aliases_fail_closed(run: Any) -> None:
    async def go() -> None:
        bridge = Connection()
        with pytest.raises(ValueError, match="identity_conflict"):
            bind(bridge, companion_id=COMPANION, maid_id=MAID)
        for bad in ({"maidId": COMPANION}, {"ownerId": COMPANION}, {"companionId": COMPANION}):
            broken = Connection()
            broken.ctx = bad
            with pytest.raises(RuntimeError, match="context"):
                await bind(broken, companion_id=MAID).spawn()
            assert not any(req for _, _, req in broken.calls)
        body = bind(bridge, companion_id=MAID)
        await body.spawn()
        count = len(bridge.calls)
        try:
            invalid = [{"companionId": COMPANION}, {"companionId": MAID, "maidId": COMPANION},
                       {"playerWindowSlot": 45}, {"playerSlot": 1, "playerWindowSlot": 37}]
            for index, args in enumerate(invalid):
                act = BodyAction(verb="native", name="transfer", request_id=f"mismatch_{index}", args=args)
                assert (await body.act(act)).status == "rejected"
            assert len(bridge.calls) == count
            bridge.operation = {"operationId": "wrong"}
            uncertain = BodyAction(verb="follow", request_id="original")
            assert (await body.act(uncertain)).status == "unknown"
            await body.act(uncertain)
            assert len([call for call in bridge.calls if call[2]]) == 1
        finally:
            await body.destroy()
    run(go())


def test_guide_migration_keeps_character_and_scope() -> None:
    config = {"model": "test"}
    old = {"protocol": "qiandengji-maid-body/v1",
           "maids": [{"maidId": MAID, "ownerId": OWNER, "name": "model.sample", "autoEnroll": True}]}
    modern = {"companions": [{"companionId": MAID, "ownerId": OWNER, "name": "model.sample", "autoEnroll": True}]}
    current = parse_guide_roster(old, "one", config)
    for payload in (old | modern, {"protocol": old["protocol"], **modern}):
        roles = parse_guide_roster(payload, "one", config)
        assert roles == current
        role = next(iter(roles.values()))
        assert role.name == "伙伴·" + MAID[:6] and "女仆" not in role.persona
    with pytest.raises(ValueError, match="conflict"):
        companion_rows(old | {"companions": [{"companionId": COMPANION}]})
    with pytest.raises(ValueError, match="conflict"):
        companion_rows({"companions": [{"companionId": MAID, "maidId": COMPANION}]})


def test_slots_round_trip_without_mutating_original() -> None:
    for slot in range(36):
        args = {"action": "transfer", "playerSlot": slot, "maidId": MAID}
        bound = tool_arguments(args, True)
        assert bound["playerWindowSlot"] == (slot if slot > 8 else slot + 36)
        assert tool_arguments(bound, False) == args and "playerSlot" in args
    for value in (-1, 36, False):
        with pytest.raises(ValueError):
            tool_arguments({"action": "transfer", "playerSlot": value}, True)
