"""One nearby say for the adjacent chat / SVC aliases of a hosted Numen seat."""
from __future__ import annotations

import asyncio
from dataclasses import dataclass
import hashlib
import re
import time
from uuid import UUID

from agent_mc_harness.models import ActionReceipt, BodyAction


# Service policy, not evidence that two client-generated IDs are identical.
PAIR_SECONDS = 1.5
DISPATCHED = "Speech dispatched; it is not evidence of a reply."


@dataclass(frozen=True)
class Scope:
    server: str
    owner: str
    actor: str
    generation: str
    world: str
    instance: str | None

    def reference(self, operation, native=None):
        ref = {"speakerUuid": self.actor, "operationId": operation, "scope": "nearby",
               "worldKey": self.world, "serverId": self.server}
        if self.instance is not None:
            ref["instanceId"] = self.instance
        if (not isinstance(native, dict) or native.get("id") != operation
                or native.get("operationId") != operation or native.get("speakerUuid") != self.actor
                or native.get("worldKey") != self.world):
            return ref
        event = native.get("hostedSpeechId")
        if not isinstance(event, str) or not re.fullmatch(r"speech-[0-9a-f-]{36}-[0-9]{1,20}", event):
            return ref
        # Java UUID.nameUUIDFromBytes in NpcDialoguePolicy.speechId. Echo only
        # an actual transport key, never derive it from a model/tool ID.
        key = f"npc-speech-v1\0{self.actor}\0{event}".encode()
        expected = str(UUID(bytes=hashlib.md5(key, usedforsecurity=False).digest(), version=3))
        if native.get("speechRequestId") == expected:
            ref.update(hostedSpeechId=event, speechRequestId=expected)
        return ref


@dataclass(frozen=True)
class Candidate:
    scope: Scope
    action: BodyAction
    at: float


class NearbySpeech:
    """One slot per live controller. Never persist text in a second index."""

    def __init__(self, config, *, clock=time.monotonic):
        self.actor = config["bodyId"]
        self.owner = config["ownerId"]
        self.server = config["serverId"]
        self.clock = clock
        self.previous: Candidate | None = None
        self.lock = asyncio.Lock()

    def interrupt(self):
        self.previous = None

    async def scope(self, body):
        port = body.port
        generation = port.generation()
        # Hosted facts are scoped by the MCP owner and the seat. On this specific
        # protocol dimension is body.level().dimension().location(), not its type.
        try:
            async with asyncio.timeout(1):
                facts = await port.rpc("facts")
        except (OSError, TimeoutError, ValueError, RuntimeError):
            return None
        if (not isinstance(facts, dict) or facts.get("ready") is not True
                or body.port is not port or port.body != self.actor or port.generation() != generation
                or port.cfg["ownerId"] != self.owner or facts.get("serverId") != self.server
                or facts.get("protocol") != "qiandengji-hosted-body/v1" or facts.get("bodyKind") != "numen"
                or facts.get("roleUuid") != self.actor or facts.get("mode") != "harness"
                or facts.get("fenced") is not True or type(facts.get("epoch")) is not int
                or facts["epoch"] != port.epoch):
            return None
        world = facts.get("worldKey", facts.get("dimension"))
        instance = facts.get("instanceId")
        if not isinstance(world, str) or not re.fullmatch(r"[a-z0-9_.-]+:[a-z0-9_./-]+", world):
            return None
        if instance is not None and (not isinstance(instance, str) or not instance.strip()):
            return None
        return Scope(self.server, self.owner, self.actor, generation, world, instance)

    def pair(self, action, scope, now, journal):
        old = self.previous
        self.interrupt()
        if (not old or scope != old.scope or not 0 <= now - old.at <= PAIR_SECONDS
                or {old.action.name, action.name} != {None, "svc"}
                or set(action.args) != {"text"} or action.args != old.action.args):
            return None
        original = old.action.request_id
        receipt = journal.receipt(self.actor, original)
        if receipt and receipt.terminal and receipt.status in {"rejected", "unsupported", "blocked_by_safety"}:
            return None
        submitted = (receipt is not None and receipt.request_id == original and receipt.verb == "chat"
                     and receipt.terminal and receipt.status == "completed" and receipt.text == DISPATCHED
                     and isinstance(receipt.data, dict) and receipt.data.get("id") == original)
        status = "speech_alias_already_submitted" if submitted else "original_speech_unconfirmed"
        return ActionReceipt(request_id=action.request_id, verb="chat", status="blocked_by_safety", terminal=True,
            text="This alias did not send anything. Check the original speech request only.",
            data={"kind": "speech_gate", "reason": status, "dispatchSkipped": True,
                  "effectsApplied": False, "previousRequestId": original, "nextSafeRead": "numen_result",
                  "nextSafeArgs": {"requestId": original},
                  "speech": scope.reference(original, receipt.data if submitted else None)})

    def remember(self, action, scope, now):
        self.previous = Candidate(scope, action, now)
