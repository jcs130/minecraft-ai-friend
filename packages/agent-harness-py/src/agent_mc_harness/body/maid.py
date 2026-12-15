"""Touhou Little Maid (qiandengji-maids/v1) adapter.

The owner-connection transport drives a companion through its owner's authenticated connection. From Python
that connection is an agent-mc-world runtime advertising ``mc_companions`` (legacy v1: ``mc_maids``); we reach it with an agent-mc-autonomy ``MinecraftBridge`` (or the numen-hosting
core RPC). Everything protocol-specific stays in maid-port: command building/validation (``maidCommand``), transport
negotiation (plugin message vs. rate-limited ``/qdmaid``), reply matching, pacing and the 8-pending limit. This adapter
only maps unified verbs to companion actions, keeps requestIds, reconciles with ``receipt`` and turns
``inbox``/``context``/lifecycle envelopes into body events. The action list and schema are read from the live tool,
not copied.

NativeMaidBridge binds the same private companion through the local server executor. Its server-side
generation fences writes even while the owner is offline. This transport does not register a public resident.
"""
from __future__ import annotations

import asyncio
import contextlib
import copy
import json
import math
import re
import time
from collections import OrderedDict
from datetime import datetime
from typing import Any

from ..bridges import (
    MAID_READS,
    ControlChanged,
    EventCursor,
    MaidApiBridge,
    MaidRequestRejected,
    NativeMaidBridge,
    ToolBridge,
    json_text,
    maid_read_only,
)
from ..companions import COMPANION_TOOLS, LEGACY_TOOL, companion_id, companion_rows, owner_reply, tool_arguments
from ..models import (
    ActionReceipt,
    ActionStatus,
    ActionSupport,
    BodyAction,
    BodyEventKind,
    BodyIdentity,
    BodySnapshot,
    Capabilities,
    LifecycleCaps,
    NativeAction,
    SafetyCaps,
    Scope,
    WorldRef,
)
from .base import ArgumentError, BaseBody, new_request_id, obj, rendezvous_arrival, xyz
from .hearing import ServerHearing, native_transcript
from .numen import classify_envelope

UUID = re.compile(r"^[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$")
READS = MAID_READS
# unified verb -> (companion action, argument names passed through, async?)
VERBS: dict[str, tuple[str, tuple[str, ...], bool]] = {
    "move": ("walk", ("x", "y", "z"), True),
    "follow": ("follow", (), False), "stay": ("stay", (), False), "sit": ("sit", (), False), "recall": ("recall", (), True),
    "chat": ("speak", ("text",), False), "equip": ("equip", ("slot", "hand"), False),
    "transfer": ("transfer", ("direction", "slot", "count", "playerSlot", "playerWindowSlot"), False),
    "craft": ("make", ("workshopId", "recipeId", "quantity", "inventory"), True), "cast": ("cast", ("spellId",), True),
    "pickup": ("pickup", ("enabled",), False), "observe": ("context", (), False), "inventory": ("inventory", (), False),
    "stop": ("stay", (), False),
}
PENDING = {"pending", "reserved", "accepted", "queued", "running", "dispatched", "sent"}
FAILED = {"rejected", "failed", "refused", "blocked", "cancelled", "expired"}
DIRECT_CAST_REFUSALS = frozenset({
    "paused_by_owner_or_world", "rpg_unavailable", "rpg_guard_unavailable", "rpg_staff_required", "rpg_protected_area",
    "rpg_spell_unavailable", "rpg_spell_level_required", "rpg_spell_cooldown", "rpg_mana_low", "rpg_no_clear_target",
    "rpg_equipment_changed", "rpg_hit_blocked",
})


def native_argument_schema(schema: dict[str, Any], action: str) -> dict[str, Any]:
    """Expose only this action's arguments; identity and request routing belong to the host."""
    routing = {"action", "companionId", "maidId", "requestId", "ownerId"}
    props = schema.get("properties", {})
    branch = next((row for row in schema.get("oneOf", [])
                   if row.get("properties", {}).get("action", {}).get("const") == action), None)
    if branch is not None and isinstance(branch.get("propertyNames", {}).get("enum"), list):
        allowed = set(branch["propertyNames"]["enum"]) - routing
        return {"type": "object", "properties": {k: copy.deepcopy(v) for k, v in props.items() if k in allowed},
                "required": [k for k in branch.get("required", []) if k in allowed], "additionalProperties": False}
    # Owner-connection transports can advertise a shared schema without branches.
    return {"type": "object", "properties": {k: copy.deepcopy(v) for k, v in props.items() if k not in routing},
            "required": [k for k in schema.get("required", []) if k not in routing]}


def reply_status(reply: Any, is_error: bool) -> ActionStatus:
    """Map a maid-port reply ({ok, status, reason, data}) to a unified status."""
    if not isinstance(reply, dict):
        return "unknown"
    data = reply.get("data")
    if not isinstance(data, dict):
        data = {}
    status = str(reply.get("status") or data.get("status") or "")
    if status == "not_dispatched":
        return "rejected"
    if status == "unknown":
        return "unknown"
    if reply.get("ok") is False or is_error:
        return "failed" if status in FAILED or status in ("unavailable", "") else "failed"
    if status in PENDING:
        return "accepted"
    if status in FAILED:
        return "failed"
    if status in ("completed", "applied", "replied", "closed") or (not status and reply.get("ok") is True):
        return "completed"
    return "unknown"


def workshop_completed(receipt: dict, request_id: str) -> bool:
    detail = receipt.get("observation")
    return (receipt.get("operationId") == request_id and receipt.get("action") == "make"
            and receipt.get("status") == "completed" and receipt.get("goalCompleted") is True
            and isinstance(detail, dict) and detail.get("effectsApplied") is True and detail.get("verified") is True
            and isinstance(detail.get("itemId"), str) and bool(detail["itemId"])
            and type(detail.get("count")) is int and detail["count"] > 0
            and detail.get("inventory") in {"chest", "backpack"})


def rendezvous_completed(receipt, request_id, target):
    detail = receipt.get("observation")
    if not (receipt.get("operationId") == request_id and receipt.get("action") == "rendezvous"
            and receipt.get("status") == "completed" and receipt.get("goalCompleted") is True
            and isinstance(detail, dict) and detail.get("arrived") is True and target
            and detail.get("targetUuid") == target):
        return False
    return rendezvous_arrival(detail.get("actualPosition"), detail.get("targetPosition"))


def fishing_completed(receipt: dict) -> bool:
    detail = receipt.get("observation")
    return (receipt.get("status") == "completed" and receipt.get("goalCompleted") is True
            and isinstance(detail, dict) and detail.get("verifiedCatch") is True
            and isinstance(detail.get("nativeLoot"), list) and bool(detail["nativeLoot"]))


def legacy_cast_outcome(receipt: Any, *, owner: str, maid: str | None, request: str, spell: Any) -> ActionStatus | None:
    """Older direct-cast receipts stored the observed effect under a nonterminal status."""
    if maid is None or not isinstance(receipt, dict) or not isinstance(spell, str) or not spell:
        return None
    expected = {"namespace": "native-body", "maidId": maid, "ownerId": owner, "action": "cast",
                "requestId": request, "operationId": request, "status": "unknown"}
    if (type(receipt.get("schema")) is not int or receipt["schema"] != 1
            or any(receipt.get(key) != value for key, value in expected.items())
            or receipt.get("terminal") is not False or receipt.get("retryAllowed") is not False):
        return None
    detail = receipt.get("observation")
    if not isinstance(detail, dict) or "status" in detail or detail.get("spellId") != spell:
        return None
    try:
        args = json.loads(receipt.get("arguments", ""))
    except (TypeError, ValueError):
        return None
    if args != {"action": "cast", "maidId": maid, "requestId": request, "spellId": spell}:
        return None
    state = detail.get("state")
    hits, healed = detail.get("hitTargetIds"), detail.get("healedTargetIds")
    if (isinstance(state, str) and state in DIRECT_CAST_REFUSALS and detail.get("error") == state
            and detail.get("effectsApplied") is False and hits in (None, []) and healed in (None, [])):
        return "failed"
    targets = hits if state == "rpg_cast_hit" else healed if state == "rpg_cast_healed" else None
    mana = detail.get("manaRemaining")
    if (detail.get("effectsApplied") is True and isinstance(targets, list) and targets
            and all(isinstance(target, str) and UUID.fullmatch(target) for target in targets)
            and isinstance(mana, (int, float)) and not isinstance(mana, bool) and 0 <= mana < math.inf):
        return "completed"
    return None


class MaidBody(BaseBody):
    kind = "maid"

    def __init__(self, bridge: ToolBridge, *, scope: Scope, owner_id: str, companion_id: str | None = None,
                 maid_id: str | None = None, server_id: str | None = None,
                 world_key: str | None = None, open_bridge: bool = True, poll_seconds: float | None = None, result_poll_seconds: float = 3.0,
                 context_poll_seconds: float = 10.0) -> None:
        super().__init__()
        if not UUID.match(owner_id):
            raise ValueError("owner_id must be the owner's UUID")
        if companion_id is not None:
            if maid_id is not None and companion_id.lower() != maid_id.lower():
                raise ValueError("companion_identity_conflict")
            maid_id = companion_id
        if maid_id is not None and not UUID.fullmatch(maid_id):
            raise ValueError("companion_id must be the original body UUID")
        self.bridge, self.scope, self.owner_id = bridge, scope, owner_id.lower()
        self.maid_id = maid_id.lower() if maid_id else None
        self._native = isinstance(bridge, NativeMaidBridge)
        if isinstance(bridge, NativeMaidBridge):
            if self.owner_id != bridge.owner_id or self.maid_id != bridge.maid_id:
                raise ValueError("native bridge and body identities must match")
        self.server_id, self.world_key, self.open_bridge = server_id, world_key, open_bridge
        if poll_seconds is None:
            poll_seconds = 0.5 if self._native and not isinstance(bridge, MaidApiBridge) else 3.0
        self.poll_seconds, self.result_poll_seconds, self.context_poll_seconds = poll_seconds, result_poll_seconds, context_poll_seconds
        self.last_inbox_delay_ms: float | None = None
        self.cursor = EventCursor(bridge)
        self._identity: BodyIdentity | None = None
        self._tool_name = LEGACY_TOOL
        self._schema: dict[str, Any] = {}
        self._actions: list[str] = []
        self._tasks: list[asyncio.Task[None]] = []
        self._seen: OrderedDict[str, None] = OrderedDict()
        self._hearing = ServerHearing()
        self._life = "unknown"
        self._context: dict[str, Any] = {}
        self._generation = 0
        self.workshop = False
        self._act_lock = asyncio.Lock()
        self._inputs: OrderedDict[str, BodyAction] = OrderedDict()

    # ---- discovery --------------------------------------------------------------------------------
    @property
    def companion_id(self) -> str | None:
        return self.maid_id

    def identity(self) -> BodyIdentity | None:
        return self._identity

    def capabilities(self) -> Capabilities:
        actions = set(self._actions)
        acts: dict[str, ActionSupport] = {}
        for verb, (native, args, is_async) in VERBS.items():
            if native in actions and (native != "make" or self.workshop):
                if verb == "move" and self._native:
                    args = (*args, "dimension")
                    if "release_rendezvous" in actions:
                        args = (*args, "targetUuid")
                acts[verb] = ActionSupport(native=f"mc_companions {native}", args=list(args), async_=is_async,
                                           notes="mode setting, not arrival/completion" if verb in ("follow", "stay", "sit") else None)
        props = self._schema.get("properties", {})
        native_actions = [NativeAction(name=a, read_only=a in READS and (a != "brain" or "choice" not in props),
                                       input_schema=native_argument_schema(self._schema, a)) for a in self._actions]
        events: list[BodyEventKind] = ["death", "respawn", "lifecycle", "dimension", "action_result"]
        if not self._native:
            events += ["dialogue", "position", "system_message", "chat", "safety", "other"]
        elif "inbox" in actions:
            events.append("dialogue")
        return Capabilities(
            kind="maid", transport=self.bridge.transport if isinstance(self.bridge, NativeMaidBridge) else "companion (owner connection)",
            actions=acts, native_actions=native_actions,
            events=events,
            snapshot=["life_state", "dimension", "position", "health", "inventory", "text"],
            lifecycle=LifecycleCaps(spawn="bind-existing", reconnect=True, destroy="detach"), perception="poll",
            safety=SafetyCaps(native_guards=["server controller generation" if self._native else "companion request pacing and max 8 pending", "TLM ownership",
                                             "no automatic retry or recreate", "owner-only shared inference"]),
            limits=["movement only through advertised native actions; tasks use the original native AI",
                    "stop = stay", "craft only via workshop make (after the workshop handshake)",
                    "health and life state are sampled from context; hunger is not available"],
        )

    # ---- tool calls -------------------------------------------------------------------------------
    async def _maids(self, args: dict[str, Any], request_id: str | None = None) -> tuple[Any, dict[str, Any]]:
        try:
            try:
                routed = tool_arguments(args, self._tool_name in COMPANION_TOOLS)
            except ValueError as exc:
                raise ArgumentError(str(exc)) from exc
            result = await self.bridge.call(self._tool_name, routed, request_id=request_id)
        except ControlChanged:
            self._set_state("error", "server control changed; explicit handoff required")
            raise
        except MaidRequestRejected as error:
            status = "unknown" if error.original_request else "not_dispatched"
            return {"ok": False, "status": status, "reason": str(error)}, {"isError": True}
        if self._native:
            text = "\n".join(c.get("text", "") for c in result.get("content", []) if c.get("type") == "text")
            try:
                reply = json.loads(text)
            except ValueError:
                reply = None
        else:
            reply = owner_reply(result, args, self.maid_id, self.owner_id)
            if reply is None:
                reply = json_text(result)
        if isinstance(reply, dict) and reply.get("ok") is True:
            data = reply.get("data")
            if not isinstance(data, dict):
                data = {}
            try:
                same_body = companion_id(data, self.maid_id) == self.maid_id
            except ValueError:
                same_body = False
            if (not same_body or str(data.get("ownerId", self.owner_id)).lower() != self.owner_id
                    or str(reply.get("recipientUuid", self.owner_id)).lower() != self.owner_id
                    or reply.get("action", args["action"]) != args["action"]
                    or (request_id and (reply.get("operationId", request_id) != request_id
                                        or data.get("operationId", request_id) != request_id))):
                reply = {"ok": False, "status": "unknown", "reason": "companion_reply_identity_mismatch"}
        if reply is None:
            reply = {"ok": False, "status": "unknown", "reason": "unstructured_reply_query_original_request"}
        if args["action"] == "inventory" and isinstance(reply, dict):
            data = reply.get("data")
            if reply.get("ok") is not True:
                # A rejected read may carry diagnostics, never a verified inventory.
                reply = {key: value for key, value in reply.items() if key != "data"}
            elif (reply_status(reply, bool(result.get("isError"))) != "completed"
                  or reply.get("action", "inventory") != "inventory"
                  or not isinstance(data, dict) or companion_id(data) != self.maid_id
                  or str(data.get("ownerId", self.owner_id)).lower() != self.owner_id
                  or not isinstance(data.get("slots"), list)):
                reply = {"ok": False, "status": "failed", "reason": "inventory_observation_unconfirmed"}
        return reply, result

    # ---- lifecycle --------------------------------------------------------------------------------
    async def spawn(self) -> None:
        if self._state in ("ready", "spawning"):
            return
        self._set_state("spawning")
        try:
            if self.open_bridge and not self.bridge.tools:
                await self.bridge.open()
            # Choose on bind, never by retrying a write with the other name.
            tools = {t.get("name"): t for t in self.bridge.tools}
            tool = next((tools[name] for name in (*COMPANION_TOOLS, LEGACY_TOOL) if name in tools), None)
            if tool is None:
                raise RuntimeError("transport does not expose mc_companions; check the configured server or owner bridge")
            self._tool_name = tool["name"]
            self._schema = tool.get("inputSchema") or tool.get("parameters") or {}
            self._actions = list(self._schema.get("properties", {}).get("action", {}).get("enum", []))
            listed, outcome = await self._maids({"action": "list"})
            if outcome.get("isError") or not isinstance(listed, dict) or listed.get("ok") is not True or not isinstance(listed.get("data"), dict):
                raise RuntimeError("owned companion list unavailable")
            rows = companion_rows(listed["data"], legacy_id=self._tool_name == LEGACY_TOOL)
            ids = [str(m.get("companionId") or "").lower() for m in rows]
            if any(not UUID.fullmatch(uid) for uid in ids) or len(ids) != len(set(ids)):
                raise RuntimeError("invalid owned companion identity")
            if self.maid_id is None:
                if len(ids) != 1:
                    raise RuntimeError(f"bind needs exactly one owned companion or an explicit body UUID (found {len(ids)}); never creating one")
                self.maid_id = ids[0]
            elif self.maid_id not in ids:
                raise RuntimeError("configured companion is not owned by this connection")
            entry = rows[ids.index(self.maid_id)]
            if entry.get("ownerId", self.owner_id) != self.owner_id:
                raise RuntimeError("listed companion owner does not match configured identity")
            await self._read_context(emit=False)
            if "workshop" in self._actions:
                try:
                    shop, _ = await self._maids({"action": "workshop", "maidId": self.maid_id})
                    self.workshop = isinstance(shop, dict) and shop.get("ok") is True
                except ControlChanged:
                    raise
                except Exception:
                    self.workshop = False
        except Exception as error:
            self.last_error = type(error).__name__
            self._set_state("error", f"bind failed: {error}"[:300])
            if self._native and self.open_bridge:
                try:
                    await self.bridge.close()
                except Exception as release_error:
                    raise RuntimeError("bind_failed_control_release_unconfirmed") from release_error
            raise
        self._generation += 1
        self._identity = BodyIdentity(kind="maid", body_id=self.maid_id, name=entry.get("name"), owner_id=self.owner_id,
                                      world=WorldRef(server_id=self.server_id, world_key=self.world_key, dimension=self._context.get("dimension")),
                                      scope=self.scope, generation=self.bridge.generation if isinstance(self.bridge, NativeMaidBridge) else f"bind-{self._generation}")
        self._set_state("dead" if self._life == "dead" else "ready", "companion bound (existing entity)")
        self._tasks = []
        if self.poll_seconds > 0:
            self._tasks.append(asyncio.create_task(self._loop(self.poll_seconds, self.poll_once), name="maid-events"))
        if self.result_poll_seconds > 0:
            self._tasks.append(asyncio.create_task(self._loop(self.result_poll_seconds, self.reconcile), name="maid-results"))
        if self.context_poll_seconds > 0:
            self._tasks.append(asyncio.create_task(self._loop(self.context_poll_seconds, self._read_context), name="maid-context"))

    async def reconnect(self) -> None:
        await self._halt_tasks()
        self._state = "detached"
        await self.spawn()

    async def destroy(self) -> None:
        await self._halt_tasks()
        if self.open_bridge:
            if self._native:
                try:
                    await self.bridge.close()
                except Exception:
                    self._set_state("error", "control release unconfirmed; inspect the original controller")
                    raise
            else:
                with contextlib.suppress(Exception):
                    await self.bridge.close()
        self._set_state("destroyed", "detached; the companion keeps its native AI and data")

    async def _halt_tasks(self) -> None:
        tasks, self._tasks = self._tasks, []
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)

    async def _loop(self, seconds: float, fn: Any) -> None:
        while True:
            await asyncio.sleep(seconds)
            try:
                await fn()
            except asyncio.CancelledError:
                raise
            except ControlChanged:
                return
            except Exception as error:
                self.last_error = type(error).__name__

    # ---- actions ----------------------------------------------------------------------------------
    def _remember_input(self, action: BodyAction) -> None:
        rid = action.request_id
        if rid is None:
            raise ValueError("original_request_id_required")
        original = self._inputs.get(rid)
        if original is not None and original != action:
            raise ValueError("request_id_conflict; query the original request")
        self._inputs[rid] = action.model_copy(deep=True)
        self._inputs.move_to_end(rid)
        while len(self._inputs) > self.LEDGER:
            self._inputs.popitem(last=False)

    def restore_request(self, action: BodyAction) -> None:
        # Keep the durable verb/arguments so restart recovery cannot mistake a
        # read for a write, or brain(choice=...) for its read-only variant.
        self._remember_input(action)
        super().restore_request(action)

    def _failed_read(self, request_id: str, verb: str, name: str) -> ActionReceipt:
        return self.receipt(request_id, verb, "failed", "read_result_unavailable; obtain a fresh observation",
                            data={"maidAction": name, "readOnly": True, "effectsApplied": False})

    async def act(self, action: BodyAction) -> ActionReceipt:
        action = action.model_copy(deep=True)
        action.request_id = action.request_id or new_request_id()
        rid = action.request_id
        async with self._act_lock:
            original = self._inputs.get(rid)
            if original is not None and original != action:
                return self.receipt(rid, action.verb, "rejected", "request_id_conflict; query the original request")
            self._remember_input(action)
            return await super().act(action)

    async def _do_act(self, action: BodyAction, request_id: str) -> ActionReceipt:
        if action.verb == "native":
            name = str(action.name)
            args = {**action.args, "action": name}
            for key in ("companionId", "maidId"):
                if key in args and args.pop(key) != self.maid_id:
                    raise ArgumentError("action companionId must match the bound original body")
            if "ownerId" in args and args["ownerId"] != self.owner_id:
                raise ArgumentError("action ownerId must match the bound owner")
            if {"controllerId", "generation", "operation"}.intersection(args):
                raise ArgumentError("controller fields belong to the transport")
            if name == "release_rendezvous" and not UUID.fullmatch(obj(args, "targetUuid", str)):
                raise ArgumentError("Release requires the UUID of the previously selected companion.")
            if self.maid_id and name not in ("list", "nearby", "resources", "resource-pack") and "maidId" not in args:
                args["maidId"] = self.maid_id
        else:
            native, names, _ = VERBS[action.verb]
            if action.verb == "follow" and action.args:
                raise ArgumentError("body:follow takes no arguments and follows the owner. "
                                    "Choose companion with a name or UUID from the skill compass to approach someone else.")
            args = {"action": native, "maidId": self.maid_id}
            for key in names:
                if key in action.args:
                    args[key] = action.args[key]
            if action.verb == "chat":
                text = obj(action.args, "text", str)
                if not 1 <= len(text) <= 140:
                    raise ArgumentError("text must be 1..140 characters (companion speech limit)")
            if action.verb == "cast":
                obj(action.args, "spellId", str)
            if action.verb == "move":
                args["x"], args["y"], args["z"] = xyz(action.args)
                if self._native and "dimension" in action.args:
                    args["dimension"] = obj(action.args, "dimension", str)
                if "targetUuid" in action.args:
                    target = obj(action.args, "targetUuid", str)
                    if not self._native or "release_rendezvous" not in self._actions or not UUID.fullmatch(target):
                        raise ArgumentError("Use a current compass UUID and a native bridge with targeted navigation.")
                    args["targetUuid"] = target
                if "trackCharacter" in action.args:
                    if (action.args["trackCharacter"] is not True or not args.get("targetUuid")
                            or not args.get("dimension")
                            or "trackCharacter" not in self._schema.get("properties", {})):
                        raise ArgumentError("Tracking needs a current target, dimension and native tracking support.")
                    args["trackCharacter"] = True
            if action.verb == "craft":
                obj(action.args, "workshopId", str)
                obj(action.args, "recipeId", str)
            if action.verb in ("equip",):
                obj(action.args, "slot", int)
                obj(action.args, "hand", str)
            if action.verb == "transfer":
                obj(action.args, "direction", str)
                obj(action.args, "slot", int)
        if args["action"] == "make":
            inventory = args.setdefault("inventory", "chest")
            if inventory not in ("chest", "backpack"):
                raise ArgumentError("inventory must be 'chest' (workshop supply chest) or 'backpack' (companion backpack)")
        write = not maid_read_only(args)
        if write:
            args["requestId"] = request_id
        try:
            reply, result = await self._maids(args, request_id if write else None)
        except ControlChanged:
            raise  # A failed read never grants a new controller generation.
        except Exception:
            if write:
                raise
            return self._failed_read(request_id, action.verb, args["action"])
        if self._native and write and isinstance(reply, dict) and reply.get("ok") is True:
            data = reply.get("data")
            if (not isinstance(data, dict) or data.get("operationId") != request_id or data.get("action") != args["action"]
                    or data.get("maidId", self.maid_id) != self.maid_id or data.get("ownerId", self.owner_id) != self.owner_id):
                reply = {"ok": False, "status": "unknown", "reason": "action_reply_mismatch_query_original_request"}
        status = reply_status(reply, bool(result.get("isError")))
        verified_cast = None
        if self._native and args["action"] == "cast" and status == "unknown" and not result.get("isError"):
            verified_cast = legacy_cast_outcome((reply or {}).get("data"), owner=self.owner_id, maid=self.maid_id,
                                                request=request_id, spell=args.get("spellId"))
            status = verified_cast or status
        if self._native and args["action"] == "walk" and status == "completed":
            data = reply.get("data") or {}
            if data.get("status") != "completed" or data.get("goalCompleted") is not True:
                status = "accepted"
        if args["action"] == "rendezvous" and status == "completed" and not rendezvous_completed(
                reply.get("data") or {}, request_id, args.get("targetUuid")):
            status = "unknown"
        if args["action"] == "make" and status == "completed" and not workshop_completed(reply.get("data") or {}, request_id):
            status = "unknown"
        if args["action"] == "fish" and status == "completed" and not fishing_completed(reply.get("data") or {}):
            status = "unknown"
        if not write and status == "accepted":
            status = "completed"
        if not write and status == "unknown":
            return self._failed_read(request_id, action.verb, args["action"])
        text = str((reply or {}).get("reason") or (reply or {}).get("error") or (reply or {}).get("text") or f"{args['action']} {status}")
        if verified_cast and reply is not None:
            text = reply["data"]["observation"]["state"]
        if args["action"] == "context" and isinstance(reply, dict) and reply.get("ok"):
            self._apply_context(reply.get("data") or {}, emit=True)
        if args["action"] == "workshop" and status == "completed":
            self.workshop = True
        operation = (reply or {}).get("operationId") if isinstance(reply, dict) else None
        receipt = self.receipt(request_id, action.verb, status, text[:2000], execution_id=operation or (request_id if write else None),
                               data={"maidAction": args["action"], "reply": reply})
        if receipt.terminal and write:
            self.emit("action_result", text[:300], request_id=request_id, status=status, data={"verb": action.verb, "maidAction": args["action"]})
        return receipt

    async def stop(self, reason: str | None = None) -> ActionReceipt:
        if "stop" not in self.capabilities().actions:
            return self.receipt("stop_unsupported", "stop", "unsupported", "companion has no stay action")
        return await self.act(BodyAction(verb="stop", request_id=new_request_id("stop")))

    async def result(self, request_id: str) -> ActionReceipt:
        if not re.fullmatch(r"[A-Za-z0-9_-]{1,48}", request_id):
            return self.receipt(request_id[:48] or "invalid", "native", "rejected", "invalid original requestId")
        if self._native and request_id not in self._receipts:
            self._remember(self.receipt(request_id, "native", "unknown", "querying the original server receipt"))
        return await super().result(request_id)

    async def _do_result(self, request_id: str, previous: ActionReceipt) -> ActionReceipt:
        maid_action = (previous.data or {}).get("maidAction") if isinstance(previous.data, dict) else None
        original = self._inputs.get(request_id)
        if maid_action is None and original is not None:
            maid_action = original.name if original.verb == "native" else VERBS.get(original.verb, (None, (), False))[0]
        if original is not None and maid_read_only({**original.args, "action": maid_action}):
            # Reads have no server-side operation receipt. A lost observation is
            # a failed read, never a completed action and never a reason to replay.
            # Settle the original ID locally; the host may then plan a fresh read.
            return self._remember(self._failed_read(request_id, original.verb, str(maid_action)))
        args: dict[str, Any] = {"action": "receipt", "maidId": self.maid_id, "operationId": previous.execution_id or request_id}
        if maid_action and maid_action not in READS:
            args["operationAction"] = maid_action
        reply, result = await self._maids(args)
        data = reply.get("data") if isinstance(reply, dict) and reply.get("ok") is True else None
        if not isinstance(data, dict):
            return previous
        if data.get("operationId") != args["operationId"]:
            return previous
        if data.get("maidId", self.maid_id) != self.maid_id or data.get("ownerId", self.owner_id) != self.owner_id:
            return previous
        if maid_action and data.get("action", maid_action) != maid_action:
            return previous
        if self._native and (not isinstance(data.get("action"), str) or not data.get("action")):
            return previous
        if self._native and maid_action == "cast" and original is not None and not result.get("isError"):
            verified = legacy_cast_outcome(data, owner=self.owner_id, maid=self.maid_id, request=request_id,
                                           spell=original.args.get("spellId"))
            if verified:
                return self.settle(request_id, verified, data["observation"]["state"], {"maidAction": "cast", "reply": reply}) or previous
        status = reply_status(data, bool(result.get("isError")))
        if data.get("action") == "rendezvous" and status == "completed" and not rendezvous_completed(
                data, request_id, original.args.get("targetUuid") if original else None):
            return previous
        if data.get("action") == "make" and status == "completed" and not workshop_completed(data, request_id):
            return previous
        if data.get("action") == "fish" and status == "completed" and not fishing_completed(data):
            return previous
        if self._native and data.get("action") == "walk" and status == "completed":
            if data.get("status") != "completed" or data.get("goalCompleted") is not True:
                return previous
        if status in ("accepted",) or (status == "unknown" and previous.status == "unknown"):
            return previous
        settled = {"maidAction": data["action"], "reply": reply} if self._native and data.get("action") in {"make", "fish"} else reply
        return self.settle(request_id, status, f"receipt: {status}", settled) or previous

    async def reconcile(self) -> None:
        for rid, receipt in list(self._receipts.items()):
            if receipt.status == "accepted":
                with contextlib.suppress(Exception):
                    await self._do_result(rid, receipt)

    # ---- perception -------------------------------------------------------------------------------
    async def _read_context(self, emit: bool = True) -> None:
        if not self.maid_id:
            return
        reply, outcome = await self._maids({"action": "context", "maidId": self.maid_id})
        if not outcome.get("isError") and isinstance(reply, dict) and reply.get("ok"):
            data = reply.get("data") or {}
            if data.get("maidId", self.maid_id) != self.maid_id or data.get("ownerId", self.owner_id) != self.owner_id:
                raise RuntimeError("context_identity_mismatch")
            self._apply_context(data, emit=emit)
        elif self._native or self._tool_name in COMPANION_TOOLS or (isinstance(reply, dict) and reply.get("reason") == "companion_reply_identity_mismatch"):
            self._apply_context({"lifeState": "unknown"}, emit=emit)
            raise RuntimeError("companion_context_unavailable")

    def _apply_context(self, data: dict[str, Any], emit: bool) -> None:
        previous = dict(self._context)
        life = data.get("lifeState")
        self._context = {"lifeState": life, "dimension": data.get("dimension"),
                         "position": data.get("position"), "raw": data}
        if life == "dead":
            new_life = "dead"
        elif life == "alive":
            new_life = "alive"
        else:
            new_life = "unloaded" if life == "unloaded_or_unavailable" else "unknown"
        if emit and new_life != self._life:
            if new_life == "dead":
                self.emit("death", "companion died", data={"death": data.get("death")})
            elif self._life == "dead" and new_life == "alive":
                self.emit("respawn", "companion alive again", data={"recovery": data.get("recovery")})
        if emit and previous.get("dimension") and previous.get("dimension") != self._context["dimension"]:
            self.emit("dimension", f"dimension {self._context['dimension']}", data={"dimension": self._context["dimension"]})
        self._life = new_life
        if new_life == "dead" and self._state == "ready":
            self._state = "dead"
        elif new_life != "dead" and self._state == "dead":
            self._state = "ready"

    async def snapshot(self) -> BodySnapshot:
        await self._read_context(emit=True)
        inv = None
        if self._life == "alive":
            inv, _ = await self._maids({"action": "inventory", "maidId": self.maid_id})
        pos = self._context.get("position")
        if isinstance(pos, list) and len(pos) == 3:
            pos = dict(zip("xyz", pos, strict=True))
        position = {k: float(pos[k]) for k in "xyz"} if isinstance(pos, dict) and all(_number(pos.get(k)) is not None for k in "xyz") else None
        raw = self._context.get("raw") or {}
        return BodySnapshot(life_state=self._life, position=position, dimension=self._context.get("dimension"),
                            health=_number(raw.get("health")), max_health=_number(raw.get("maxHealth")),
                            inventory=(inv or {}).get("data") if isinstance(inv, dict) else None,
                            text=f"companion {self.maid_id} lifeState={self._context.get('lifeState')}", raw=self._context.get("raw"))

    def _fresh(self, key: str) -> bool:
        if key in self._seen:
            return False
        self._seen[key] = None
        while len(self._seen) > 2048:
            self._seen.popitem(last=False)
        return True

    async def poll_once(self) -> int:
        """Inbox (attributed, untrusted human dialogue) + owner-connection events (system text for anti-cheat)."""
        count = 0
        if "inbox" in self._actions:
            receiver = self._identity
            reply, _ = await self._maids({"action": "inbox", "maidId": self.maid_id})
            data = (reply.get("data") or {}) if isinstance(reply, dict) else {}
            # The original DialogueInbox uses messages with senderUuid/senderName/receivedAt.
            rows: list[Any] = next((data[k] for k in ("events", "items", "pending", "messages") if isinstance(data.get(k), list)), [])
            for row in rows:
                if isinstance(row, dict) and row.get("eventId"):
                    voice = self._native and native_transcript(row)
                    # Only consume a speech ID after its evidence passed. Unlike
                    # ordinary inbox IDs, voice aliases share a scoped utterance.
                    if not voice and not self._fresh("inbox:" + str(row["eventId"])):
                        continue
                    received_at = row.get("receivedAt")
                    if isinstance(received_at, str):
                        try:
                            received_at = datetime.fromisoformat(received_at).timestamp() * 1000
                        except ValueError:
                            received_at = None
                    self.last_inbox_delay_ms = (round(max(0.0, time.time() * 1000 - received_at), 1)
                                               if isinstance(received_at, (int, float)) and not isinstance(received_at, bool)
                                               and math.isfinite(received_at) else None)
                    context = self._context.get("raw") or {}
                    hearing = None
                    if voice:
                        if (not isinstance(self.bridge, NativeMaidBridge) or not receiver
                                or receiver is not self._identity or self._state != "ready"
                                or self.bridge.stopping.is_set() or not receiver.generation
                                or self.bridge.generation != receiver.generation
                                or data.get("maidId", receiver.body_id) != receiver.body_id):
                            continue
                        hearing = self._hearing.accept(row, listener=receiver.body_id,
                                                       world=context.get("worldKey") or context.get("dimension"),
                                                       world_id=context.get("worldId"))
                        if hearing is None:
                            continue
                    speaker = row.get("senderUuid") or row.get("speakerId")
                    prefix = "qdvoice:" + str(speaker) + ":"
                    relay = str(row["eventId"])[len(prefix):] if str(row["eventId"]).startswith(prefix) else ""
                    channel = ("public" if relay.startswith("public_") else "voice" if relay.startswith("voice_")
                               else "npc_chat" if relay.startswith("npc_") else "chat")
                    if self._native and relay and row.get("channel") in ("voice", "chat", "npc_chat"):
                        channel = row["channel"]
                    # Native inbox operations use sender UUID + operation ID for addressed chat/talk.
                    # The qdvoice relay instead supplies observations that may have merely been overheard.
                    direct = (self._native and isinstance(speaker, str) and UUID.fullmatch(speaker)
                              and re.fullmatch(re.escape(speaker) + r":[A-Za-z0-9_-]{1,64}", str(row["eventId"])))
                    self.emit("dialogue", str(row.get("text") or "")[:1000], severity=2,
                              data={"eventId": row["eventId"], "maidId": self.maid_id, "ownerId": self.owner_id,
                                    "speaker": row.get("speaker") or row.get("senderName"),
                                    "speakerId": speaker,
                                    "channel": channel, "listenerId": self.maid_id,
                                    **({"deliveryScope": "addressed", "recipientId": self.maid_id} if direct
                                       else {"deliveryScope": "nearby"} if relay else {}),
                                    "receivedAt": row.get("receivedAt"),
                                    **({"hearing": hearing} if hearing else {}),
                                    **({k: hearing[k] for k in ("utteranceId", "asrSource", "captureStartedAt",
                                                               "captureEndedAt", "speakerKind")}
                                       if hearing and "asrSource" in hearing else {}),
                                    **{key: row[key] for key in ("world", "worldId", "occurredAt") if key in row},
                                    "source": row.get("source") or "untrusted_game_dialogue",
                                    "trusted": False,
                                    "serverAttributed": isinstance(self.bridge, NativeMaidBridge),
                                    "memoryNamespace": row.get("memoryNamespace") or data.get("memoryNamespace") or context.get("memoryNamespace"),
                                    "sessionKey": row.get("sessionKey") or data.get("sessionKey") or context.get("sessionKey")}, raw=row)
                    count += 1
        for e in await self.cursor.read():
            kind = classify_envelope(str(e.get("type") or ""))
            if kind in ("system_message", "server_status", "chat", "whisper"):
                self.emit(kind, str(e.get("text") or "")[:2000], data={"type": e.get("type")}, raw=e)
                count += 1
        return count

    async def ack(self, event_id: str) -> ActionReceipt:
        """Acknowledge an inbox event after the host has handled it (maid-port contract: speak, then ack)."""
        return await self.act(BodyAction(verb="native", name="ack", args={"eventId": event_id}, request_id=new_request_id("ack")))

    def feed_envelope(self, envelope: dict[str, Any]) -> bool:
        """For hosts that receive qiandengji-maids/v1 envelopes directly (maid-port onDialogue/onLifecycle/onChatResult)."""
        if not isinstance(envelope, dict) or envelope.get("protocol") != "qiandengji-maids/v1" or envelope.get("schema") != 1 or not envelope.get("ok"):
            return False
        if str(envelope.get("recipientUuid", "")).lower() != self.owner_id:
            return False
        data = envelope.get("data") or {}
        try:
            if (not isinstance(data, dict) or not self.maid_id or companion_id(data) != self.maid_id
                    or str(data.get("ownerId", self.owner_id)).lower() != self.owner_id):
                return False
        except ValueError:
            return False
        action, key = envelope.get("action"), str(data.get("eventId") or envelope.get("requestId"))
        if not self._fresh(f"{action}:{key}"):
            return False
        if action == "dialogue":
            self.emit("dialogue", str(data.get("text") or "")[:1000], severity=2, data={k: data.get(k) for k in ("eventId", "sessionKey", "speaker")}, raw=envelope)
        elif action == "lifecycle":
            dead = bool(data.get("death")) and not data.get("recovery")
            self.emit("death" if dead else "respawn", "companion death" if dead else "companion recovered", data={"eventId": data.get("eventId")}, raw=envelope)
            self._life = "dead" if dead else "alive"
            self._state = "dead" if dead and self._state == "ready" else ("ready" if not dead and self._state == "dead" else self._state)
        elif action == "chat-result":
            rid = str(data.get("requestId") or envelope.get("requestId"))
            status: ActionStatus = "completed" if data.get("status") in ("replied", "completed", None) else reply_status(data, False)
            if self.settle(rid, status, str(data.get("text") or "chat result")[:500], data) is None:
                self.emit("other", "chat-result", data=data, raw=envelope)
        else:
            return False
        return True

    def health(self):
        h = super().health()
        h.extra = {"companionId": self.maid_id, "lifeState": self._life, "workshop": self.workshop,
                   "inboxPollSeconds": self.poll_seconds, "lastInboxDelayMs": self.last_inbox_delay_ms}
        return h


# Preferred SDK name. The legacy class and its memory partition remain valid.
CompanionBody = MaidBody


def _number(value: Any) -> float | None:
    return float(value) if isinstance(value, int | float) and not isinstance(value, bool) and math.isfinite(value) else None
