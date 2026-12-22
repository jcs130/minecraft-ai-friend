"""The server's single model endpoint for resident conversations."""

from __future__ import annotations

import argparse
import asyncio
import hashlib
import json
import logging
import re
import sqlite3
import threading
import time
import urllib.request
from contextlib import closing, contextmanager
from http.server import ThreadingHTTPServer
from pathlib import Path
from typing import Any, Literal

import httpx
from pydantic import AliasChoices, Field, ValidationError

from .guide_feedback import merchant_supply_answer
from .models import BodyIdentity, Scope, WorldRef
from .npc import ModelClient
from .resident_lines import Candidate, Library, may_save_reply, needs_live_facts, reusable_context, select_line, shortlist, social_reply
from .resident_roster import Personality, ResidentRoster
from .resident_tools import validate_local_plugins_dir
from .typed_choice import SystemOneClient
from .villager_service import (
    DECISION_HTTP_WINDOW_SECONDS,
    EVENT_ID,
    KEY,
    MAX_AGE_MS,
    MAX_BYTES,
    MODEL,
    MODEL_NAME,
    UUID,
    Continue,
    FallbackProviderSettings,
    Handler,
    MemoryTurn,
    ModelAuth,
    ModelBackoffPool,
    ModelRoute,
    Observation,
    Profile,
    Reply,
    Scene,
    Server,
    ServiceError,
    Strict,
    ThinkingControl,
    Worksites,
    choose,
    envelope,
    read_token,
    remember_dialogue_turn,
    resolve_model_routes,
    strict_json,
    validate_model_settings,
)

DECIDE = "/v1/resident/decide"
OUTCOME = "/v1/resident/outcome"
STATUS = "/v1/resident/status"
HEALTH = "/v1/resident/health"
WINDOW_MS = 7 * 24 * 60 * 60 * 1000
RECENT_LIMIT = 6
REUSABLE_LIMIT = 12
Outcome = Literal[
    "reply_delivered",
    "observed_reply",
    "continued",
    "no_reply",
    "timed_out",
    "audience_changed",
    "resident_unavailable",
    "resting",
    "disconnected",
    "backend_unavailable",
    "stopped",
]
logger = logging.getLogger("resident-dialogue")


class EventKey(Strict):
    schema_version: Literal[1] = Field(alias="schemaVersion")
    event_id: EVENT_ID = Field(alias="eventId")
    character_id: UUID = Field(alias="characterId")
    body_uuid: UUID = Field(alias="bodyUuid")
    speaker_uuid: UUID = Field(alias="speakerUuid")


class Turn(EventKey):
    channel: Literal["chat", "voice", "private"]
    observed_at: int = Field(alias="observedAt", ge=0, le=9_999_999_999_999)
    utterance: str = Field(min_length=1, max_length=400)
    world: KEY
    profession: KEY
    game_time: int | None = Field(default=None, alias="gameTime", ge=0, le=23999)
    sleeping: bool | None = None
    hostiles_nearby: int | None = Field(default=None, alias="hostilesNearby", ge=0, le=65536)
    worksites: Worksites | None = None


class Delivery(EventKey):
    outcome: Outcome


class ResidentProfile(Profile):
    persona: Personality


class ResidentReply(Reply):
    audio_scope: Literal["shared", "private"] = Field(exclude=True)


class SelectorSettings(Strict):
    endpoint: str
    model: str
    token_file: str | None = Field(default=None, alias="tokenFile")
    provider_file: str | None = Field(default=None, alias="providerFile")
    timeout_seconds: float = Field(default=1.5, alias="timeoutSeconds", ge=0.2, le=3)

    def client(self) -> SystemOneClient:
        if self.provider_file is None:
            return SystemOneClient(self.endpoint, self.model, api_key_file=self.token_file, timeout=self.timeout_seconds)
        provider = strict_json(Path(self.provider_file).read_bytes())
        if (
            not isinstance(provider, dict)
            or not isinstance(provider.get("baseUrl"), str)
            or provider["baseUrl"].rstrip("/") + "/systemone" != self.endpoint
            or not isinstance(provider.get("apiKey"), str)
            or not provider["apiKey"].strip()
        ):
            raise ValueError("selector endpoint does not match its provider")
        return SystemOneClient(
            self.endpoint,
            self.model,
            timeout=self.timeout_seconds,
            http=httpx.AsyncClient(
                headers={"Authorization": "Bearer " + provider["apiKey"]},
                timeout=self.timeout_seconds,
                trust_env=False,
                follow_redirects=False,
            ),
        )


class Settings(Strict):
    port: int = Field(default=19122, ge=1, le=65535)
    roster_file: str = Field(alias="rosterFile")
    journal_file: str = Field(alias="journalFile")
    memory_file: str | None = Field(default=None, alias="memoryFile")
    plugins_dir: str | None = Field(default=None, alias="pluginsDir")
    token_file: str | None = Field(default=None, alias="tokenFile")
    model_token_file: str | None = Field(default=None, alias="modelTokenFile")
    model_base_url: str = Field(default="http://127.0.0.1:4000/v1", alias="modelBaseUrl")
    model: MODEL_NAME = Field(default=MODEL, validation_alias=AliasChoices("model", "modelName"))
    model_auth: ModelAuth = Field(default="bearer", alias="modelAuth")
    thinking_control: ThinkingControl = Field(default="top_level", alias="thinkingControl")
    model_timeout_seconds: float = Field(default=11, alias="modelTimeoutSeconds", ge=1, le=13)
    fallback_models: list[MODEL_NAME] = Field(default_factory=list, alias="fallbackModels", max_length=4)
    fallback_provider_file: str | None = Field(default=None, alias="fallbackProviderFile")
    fallback_providers: list[FallbackProviderSettings] = Field(default_factory=list, alias="fallbackProviders", max_length=4)
    workers: int = Field(default=3, ge=1, le=6)
    reply_library_file: str | None = Field(default=None, alias="replyLibraryFile")
    selector: SelectorSettings | None = None


def settings_at(path: Path) -> Settings:
    settings = Settings.model_validate(strict_json(path.read_bytes()))
    validate_model_settings(
        model_base_url=settings.model_base_url,
        model=settings.model,
        model_auth=settings.model_auth,
        model_token_file=settings.model_token_file,
        fallback_models=settings.fallback_models,
        fallback_provider_file=settings.fallback_provider_file,
        fallback_providers=settings.fallback_providers,
    )
    if not all(Path(value).is_absolute() for value in (settings.roster_file, settings.journal_file)):
        raise ValueError("roster and journal require absolute local paths")
    if settings.memory_file is not None and not Path(settings.memory_file).is_absolute():
        raise ValueError("memoryFile must be an absolute local path")
    if settings.plugins_dir is not None:
        validate_local_plugins_dir(settings.plugins_dir)
    if (settings.reply_library_file is None) != (settings.selector is None):
        raise ValueError("replyLibraryFile and selector must be configured together")
    if settings.reply_library_file is not None and not Path(settings.reply_library_file).is_absolute():
        raise ValueError("replyLibraryFile must be an absolute local path")
    if settings.selector is not None:
        selector = settings.selector
        if selector.token_file is not None and selector.provider_file is not None:
            raise ValueError("configure one selector credential source")
        for value in (selector.token_file, selector.provider_file):
            if value is not None and not Path(value).is_absolute():
                raise ValueError("selector credentials require an absolute local path")
        SystemOneClient(selector.endpoint, selector.model)  # Validate the endpoint without connecting.
    return settings


class DialogueJournal:
    """Only delivered turns contribute to the bounded per-speaker context."""

    def __init__(self, path: str):
        self.path = path
        self._deadline = threading.local()
        with closing(self.connection()) as db:
            db.executescript("""
                PRAGMA journal_mode=WAL;
                CREATE TABLE IF NOT EXISTS resident_turns (
                    event_id TEXT PRIMARY KEY, character_id TEXT NOT NULL,
                    body_uuid TEXT NOT NULL, speaker_uuid TEXT NOT NULL,
                    fingerprint TEXT NOT NULL, received_at INTEGER NOT NULL,
                    decision TEXT, outcome TEXT, question TEXT, answer TEXT, reuse_context TEXT
                );
                CREATE INDEX IF NOT EXISTS resident_turns_recent
                    ON resident_turns(character_id,speaker_uuid,received_at DESC)
                    WHERE outcome='reply_delivered';
                CREATE INDEX IF NOT EXISTS resident_turns_age ON resident_turns(received_at);
            """)
            with db:
                db.execute("BEGIN IMMEDIATE")
                if "reuse_context" not in {row["name"] for row in db.execute("PRAGMA table_info(resident_turns)")}:
                    db.execute("ALTER TABLE resident_turns ADD COLUMN reuse_context TEXT")
                db.execute("""
                    CREATE INDEX IF NOT EXISTS resident_turns_reusable
                    ON resident_turns(character_id,speaker_uuid,body_uuid,reuse_context,received_at DESC)
                    WHERE reuse_context IS NOT NULL AND outcome='reply_delivered'
                """)

    @contextmanager
    def deadline_scope(self, deadline: float):
        previous = getattr(self._deadline, "value", None)
        self._deadline.value = deadline
        try:
            yield
        finally:
            self._deadline.value = previous

    def connection(self) -> sqlite3.Connection:
        timeout = 3.0
        active_deadline = getattr(self._deadline, "value", None)
        if active_deadline is not None:
            timeout = min(3.0, max(0.05, active_deadline - time.monotonic() - 0.25))
        db = sqlite3.connect(self.path, timeout=timeout)
        db.row_factory = sqlite3.Row
        return db

    @staticmethod
    def original(db: sqlite3.Connection, key: EventKey) -> sqlite3.Row | None:
        row = db.execute("SELECT * FROM resident_turns WHERE event_id=?", (key.event_id,)).fetchone()
        if row is not None and (row["character_id"], row["body_uuid"], row["speaker_uuid"]) != (
            key.character_id,
            key.body_uuid,
            key.speaker_uuid,
        ):
            raise ServiceError(409, "event_identity_reused")
        return row

    def claim(self, turn: Turn, now: int) -> None:
        fingerprint = hashlib.sha256(turn.model_dump_json().encode()).hexdigest()
        with closing(self.connection()) as db, db:
            db.execute(
                """
                UPDATE resident_turns SET outcome='timed_out',question=NULL,answer=NULL
                WHERE received_at < ? AND outcome IS NULL
            """,
                (now - MAX_AGE_MS,),
            )
            db.execute("DELETE FROM resident_turns WHERE received_at < ?", (now - WINDOW_MS,))
            cursor = db.execute(
                """
                INSERT OR IGNORE INTO resident_turns
                    (event_id,character_id,body_uuid,speaker_uuid,received_at,fingerprint)
                VALUES (?,?,?,?,?,?)
            """,
                (turn.event_id, turn.character_id, turn.body_uuid, turn.speaker_uuid, now, fingerprint),
            )
            if cursor.rowcount == 0:
                row = self.original(db, turn)
                code = "event_identity_reused" if row["fingerprint"] not in ("", fingerprint) else "event_already_claimed"
                raise ServiceError(409, code)

    def recent(self, turn: Turn, now: int) -> list[MemoryTurn]:
        with closing(self.connection()) as db:
            rows = db.execute(
                """
                SELECT question,answer FROM resident_turns WHERE character_id=? AND speaker_uuid=?
                    AND outcome='reply_delivered' AND received_at>=?
                    AND question IS NOT NULL AND answer IS NOT NULL
                ORDER BY received_at DESC,rowid DESC LIMIT ?
            """,
                (turn.character_id, turn.speaker_uuid, now - WINDOW_MS, RECENT_LIMIT),
            ).fetchall()
        return [MemoryTurn(player=row["question"], villager=row["answer"]) for row in reversed(rows)]

    def reusable(self, observation: Observation, character_id: str, context: str, now: int) -> list[str]:
        with closing(self.connection()) as db:
            rows = db.execute(
                """
                SELECT answer FROM resident_turns WHERE character_id=? AND speaker_uuid=? AND body_uuid=?
                    AND reuse_context=? AND outcome='reply_delivered' AND received_at>=? AND answer IS NOT NULL
                GROUP BY answer ORDER BY MAX(received_at) DESC LIMIT ?
                """,
                (character_id, observation.speaker_uuid, observation.body_uuid, context, now - WINDOW_MS, REUSABLE_LIMIT),
            ).fetchall()
        return [row["answer"] for row in rows]

    def decision(self, turn: Turn, choice: Reply | Continue, reuse_context: str | None = None) -> bool:
        with closing(self.connection()) as db, db:
            cursor = db.execute(
                """
                UPDATE resident_turns SET decision=?,question=?,answer=?,reuse_context=?
                WHERE event_id=? AND outcome IS NULL AND received_at>=?
            """,
                (
                    choice.kind,
                    turn.utterance if isinstance(choice, Reply) else None,
                    choice.text if isinstance(choice, Reply) else None,
                    reuse_context,
                    turn.event_id,
                    int(time.time() * 1000) - MAX_AGE_MS,
                ),
            )
            return cursor.rowcount == 1

    def context(self, key: EventKey) -> dict[str, Any]:
        with closing(self.connection()) as db, db:
            db.execute("BEGIN IMMEDIATE")
            row = self.original(db, key)
            if row is None:
                raise ServiceError(404, "unknown_event")
            outcome = row["outcome"]
            if outcome is None and row["received_at"] < int(time.time() * 1000) - MAX_AGE_MS:
                outcome = "timed_out"
                db.execute("UPDATE resident_turns SET outcome=?,question=NULL,answer=NULL WHERE event_id=?", (outcome, key.event_id))
            return {
                "schemaVersion": 1,
                "eventId": key.event_id,
                "decision": row["decision"],
                "outcome": outcome,
                "receivedAt": row["received_at"],
            }

    def finish(self, delivery: Delivery) -> tuple[str, str, int] | None:
        with closing(self.connection()) as db, db:
            db.execute("BEGIN IMMEDIATE")
            row = self.original(db, delivery)
            if row is None:
                if delivery.outcome in ("reply_delivered", "continued"):
                    raise ServiceError(409, "decision_outcome_mismatch")
                db.execute(
                    """
                    INSERT INTO resident_turns
                        (event_id,character_id,body_uuid,speaker_uuid,received_at,fingerprint,outcome)
                    VALUES (?,?,?,?,?,'',?)
                """,
                    (
                        delivery.event_id,
                        delivery.character_id,
                        delivery.body_uuid,
                        delivery.speaker_uuid,
                        int(time.time() * 1000),
                        delivery.outcome,
                    ),
                )
                return None
            if row["outcome"] is not None:
                if row["outcome"] != delivery.outcome:
                    raise ServiceError(409, "event_already_finished")
                return None
            if delivery.outcome == "reply_delivered" and row["received_at"] < int(time.time() * 1000) - MAX_AGE_MS:
                raise ServiceError(409, "event_timed_out")
            if (
                delivery.outcome == "reply_delivered"
                and row["decision"] != "reply"
                or delivery.outcome == "continued"
                and row["decision"] != "continue"
            ):
                raise ServiceError(409, "decision_outcome_mismatch")
            if delivery.outcome == "reply_delivered":
                question = row["question"]
                answer = row["answer"]
                received_at = int(row["received_at"])
                db.execute("UPDATE resident_turns SET outcome=? WHERE event_id=?", (delivery.outcome, delivery.event_id))
                db.execute(
                    """
                    UPDATE resident_turns SET reuse_context=NULL WHERE event_id IN (
                        SELECT event_id FROM resident_turns WHERE character_id=? AND speaker_uuid=?
                            AND outcome='reply_delivered' AND reuse_context IS NOT NULL
                        ORDER BY received_at DESC,rowid DESC LIMIT -1 OFFSET ?
                    )
                """,
                    (delivery.character_id, delivery.speaker_uuid, REUSABLE_LIMIT),
                )
                db.execute(
                    """
                    UPDATE resident_turns SET question=NULL,answer=NULL WHERE reuse_context IS NULL AND event_id IN (
                        SELECT event_id FROM resident_turns WHERE character_id=? AND speaker_uuid=?
                            AND outcome='reply_delivered' AND question IS NOT NULL
                        ORDER BY received_at DESC,rowid DESC LIMIT -1 OFFSET ?
                    )
                """,
                    (delivery.character_id, delivery.speaker_uuid, RECENT_LIMIT),
                )
                if isinstance(question, str) and isinstance(answer, str) and question and answer:
                    return (question, answer, received_at)
                return None
            else:
                db.execute(
                    "UPDATE resident_turns SET outcome=?,question=NULL,answer=NULL WHERE event_id=?", (delivery.outcome, delivery.event_id)
                )
                return None


class ResidentDecisions:
    def __init__(self, settings: Settings, roster: ResidentRoster, model_token: str | None):
        self.settings = settings
        self.profiles = {profile.character_id: profile for profile in roster.residents}
        self.model_token = model_token
        self.model_routes = resolve_model_routes(settings, model_token)
        self.backoff_pool = ModelBackoffPool()
        self.provider_backoff = self.backoff_pool.for_route(self.model_routes[0])
        self.library = (
            Library.read(Path(settings.reply_library_file), {row.body.resident_id for row in roster.residents})
            if settings.reply_library_file is not None
            else None
        )
        self.journal = DialogueJournal(settings.journal_file)
        self._turn_deadline = threading.local()
        self.lanes = {key: threading.Lock() for key in self.profiles}
        self.slots = threading.BoundedSemaphore(settings.workers)

    def _deadline_for(self, observed_at_ms: int) -> float:
        now_mono = time.monotonic()
        age_budget = MAX_AGE_MS / 1000 - (time.time() - observed_at_ms / 1000)
        total_budget = min(self.settings.model_timeout_seconds, DECISION_HTTP_WINDOW_SECONDS, age_budget)
        return now_mono + max(0.0, total_budget)

    def identity(self, request: EventKey):
        resident = self.profiles.get(request.character_id)
        if resident is None or resident.body.uuid != request.body_uuid or request.speaker_uuid == request.body_uuid:
            raise ServiceError(403, "resident_identity_mismatch")
        return resident

    def record_outcome(self, delivery: Delivery) -> None:
        resident = self.identity(delivery)
        delivered = self.journal.finish(delivery)
        if delivered is None or self.settings.memory_file is None:
            return
        question, answer, received_at = delivered
        body_identity = BodyIdentity(
            kind="villager",
            body_id=delivery.body_uuid,
            name=resident.display_name,
            world=WorldRef(server_id="qiandengji", dimension=resident.body.world or "minecraft:overworld"),
            scope=Scope(
                realm="qiandengji",
                account=delivery.speaker_uuid,
                agent=resident.body.resident_id,
                character=delivery.character_id,
            ),
        )
        asyncio.run(
            remember_dialogue_turn(
                self.settings.memory_file,
                body_identity,
                delivery.event_id,
                question,
                answer,
                received_at,
                timeout=1.0,
            )
        )

    async def evaluate(self, profile: Profile, observation: Observation) -> Reply | Continue:
        # Use the end-to-end absolute deadline established at decide() entry (before claim/recent).
        deadline = getattr(self._turn_deadline, "value", None)
        if deadline is None:
            deadline = self._deadline_for(observation.scene.observed_at)
        resident = self.profiles[profile.memory_character_id]
        directions = merchant_supply_answer(resident.body.resident_id, observation.utterance)
        if directions and not observation.scene.sleeping:
            return Reply(kind="reply", text=directions)
        selector = self.settings.selector
        library = self.library
        interchangeable = not needs_live_facts(observation)
        if library is not None and selector is not None and interchangeable:
            authored = library.residents.get(observation.resident_id, [])
            social = social_reply(resident, observation, authored)
            if social is not None:
                return ResidentReply(kind="reply", text=social.text, audio_scope="shared")
            context = reusable_context(resident, observation)
            historical = self.journal.reusable(observation, resident.character_id, context, int(time.time() * 1000))
            candidates = shortlist(observation, authored, historical)
            if candidates:
                timeout = min(selector.timeout_seconds, deadline - time.monotonic() - 0.5)
                selected = await pick_candidate(selector, observation, candidates, timeout)
                if selected is not None and time.monotonic() < deadline:
                    return ResidentReply(kind="reply", text=selected.text, audio_scope=selected.audio_scope)
        can_reuse = library is not None and selector is not None and interchangeable
        primary = self.model_routes[0]
        clients: list[ModelClient] = []
        try:
            primary_client = ModelClient(
                primary.base_url,
                primary.api_key,
                backoff=self.backoff_pool.for_route(primary),
                allow_unauthenticated_loopback=primary.allow_unauthenticated_loopback,
            )
            clients.append(primary_client)
            fallbacks: list[tuple[ModelRoute, ModelClient]] = []
            for route in self.model_routes[1:]:
                fb_client = ModelClient(
                    route.base_url,
                    route.api_key,
                    backoff=self.backoff_pool.for_route(route),
                    allow_unauthenticated_loopback=route.allow_unauthenticated_loopback,
                )
                clients.append(fb_client)
                fallbacks.append((route, fb_client))
            extra: dict[str, Any] = {}
            if self.settings.memory_file is not None:
                extra["memory_file"] = self.settings.memory_file
            if self.settings.plugins_dir is not None:
                extra["plugins_dir"] = self.settings.plugins_dir
            if primary.model != MODEL:
                extra["model_name"] = primary.model
            if primary.thinking_control != "top_level":
                extra["thinking_control"] = primary.thinking_control
            if fallbacks:
                extra["fallback_clients"] = fallbacks
            if primary.base_url != "http://127.0.0.1:4000/v1" or primary.model != MODEL or fallbacks:
                extra["primary_route"] = primary
            choice = await choose(
                primary_client,
                profile,
                observation,
                max(0.0, deadline - time.monotonic()),
                review_reuse=can_reuse,
                **extra,
            )
            if isinstance(choice, Reply) and choice.reusable and can_reuse and may_save_reply(choice.text):
                return ResidentReply(kind="reply", text=choice.text, audio_scope="private", reusable=True)
            return choice
        finally:
            for client in clients:
                await client.close()

    def decide(self, request: Turn) -> dict[str, Any]:
        resident = self.identity(request)
        now = int(time.time() * 1000)
        if not -1000 <= now - request.observed_at <= MAX_AGE_MS:
            raise ServiceError(422, "stale_observation")
        if resident.body.world and resident.body.world != request.world:
            raise ServiceError(403, "resident_world_mismatch")
        if "dialogue" not in resident.capabilities:
            raise ServiceError(403, "resident_cannot_speak")
        if request.worksites is not None and resident.driver != "folkways_native":
            raise ServiceError(422, "invalid_worksites_source")
        # Establish the unified end-to-end deadline before SQLite claim/recent and model execution.
        deadline = self._deadline_for(request.observed_at)
        scene = Scene(
            name=resident.display_name,
            profession=request.profession,
            world=request.world,
            observedAt=request.observed_at,
            gameTime=request.game_time,
            sleeping=request.sleeping,
            hostilesNearby=request.hostiles_nearby,
            openCommissions=None,
            worksites=request.worksites,
        )
        lane = self.lanes[request.character_id]
        if not lane.acquire(blocking=False):
            raise ServiceError(429, "resident_busy")
        try:
            if not self.slots.acquire(blocking=False):
                raise ServiceError(429, "resident_service_busy")
            try:
                with self.journal.deadline_scope(deadline):
                    self.journal.claim(request, now)
                    profile = ResidentProfile(
                        residentId=resident.body.resident_id,
                        bodyUuid=request.body_uuid,
                        characterId=request.character_id,
                        persona=resident.personality,
                    )
                    observation = Observation(
                        schemaVersion=1,
                        residentId=profile.resident_id,
                        bodyUuid=request.body_uuid,
                        speakerUuid=request.speaker_uuid,
                        eventId=request.event_id,
                        channel=request.channel,
                        persona="",
                        scene=scene,
                        utterance=request.utterance,
                        conciseMemory=self.journal.recent(request, now),
                    )
                    previous_deadline = getattr(self._turn_deadline, "value", None)
                    self._turn_deadline.value = deadline
                    try:
                        choice = asyncio.run(self.evaluate(profile, observation))
                    finally:
                        self._turn_deadline.value = previous_deadline
                    context = reusable_context(resident, observation) if isinstance(choice, ResidentReply) and choice.reusable else None
                    if not self.journal.decision(request, choice, context):
                        raise ServiceError(409, "event_already_finished")
                    result = envelope(request.event_id, choice)
                    if isinstance(choice, ResidentReply):
                        result["decision"]["reuseAudio"] = choice.audio_scope
                    return result
            finally:
                self.slots.release()
        finally:
            lane.release()


class ResidentServer(Server):
    def __init__(self, settings: Settings, secret: str, model_token: str | None, roster: ResidentRoster):
        self.secret = ("Bearer " + secret).encode()
        self.decisions = ResidentDecisions(settings, roster, model_token)
        self.roster_revision = revision(roster)
        self.slots = threading.BoundedSemaphore(settings.workers + 8)
        ThreadingHTTPServer.__init__(self, ("127.0.0.1", settings.port), ResidentHandler)


class ResidentHandler(Handler):
    server: ResidentServer

    def do_GET(self) -> None:  # noqa: N802
        if not self.authorize():
            self.respond(401, {"error": "unauthorized"})
        elif self.path == HEALTH:
            self.respond(
                200,
                {
                    "ready": True,
                    "runtime": "resident_dialogue",
                    "model": self.server.decisions.settings.model,
                    "residents": len(self.server.decisions.profiles),
                    "rosterRevision": self.server.roster_revision,
                },
            )
        else:
            self.respond(404, {"error": "not_found"})

    def input(self) -> Any:
        lengths = self.headers.get_all("Content-Length", [])
        if (
            len(lengths) != 1
            or re.fullmatch(r"[0-9]{1,5}", lengths[0]) is None
            or self.headers.get("Transfer-Encoding")
            or self.headers.get_content_type() != "application/json"
        ):
            raise ServiceError(400, "invalid_headers")
        length = int(lengths[0])
        if not 1 <= length <= MAX_BYTES:
            raise ServiceError(413, "invalid_body_size")
        raw = self.rfile.read(length)
        if len(raw) != length:
            raise ValueError("incomplete observation")
        return strict_json(raw.decode("utf-8"))

    def do_POST(self) -> None:  # noqa: N802
        if not self.authorize():
            self.respond(401, {"error": "unauthorized"})
            return
        request = None
        decisions = self.server.decisions
        status = 200
        try:
            if self.path == DECIDE:
                request = Turn.model_validate(self.input())
                body = decisions.decide(request)
            elif self.path == OUTCOME:
                request = Delivery.model_validate(self.input())
                decisions.record_outcome(request)
                body = {"schemaVersion": 1, "eventId": request.event_id, "outcome": request.outcome}
            elif self.path == STATUS:
                request = EventKey.model_validate(self.input())
                decisions.identity(request)
                body = decisions.journal.context(request)
            else:
                status, body = 404, {"error": "not_found"}
        except ServiceError as error:
            status, body = error.status, dict(error.body)
            if error.status == 503:
                logger.warning(
                    "resident decision unavailable (model=%s, reason=%s, providerStatus=%s)",
                    decisions.settings.model,
                    error.body.get("reason", error.body.get("error", "unknown")),
                    error.body.get("providerStatus", "unknown"),
                )
        except (UnicodeError, ValueError, ValidationError, TimeoutError):
            status, body = 422, {"error": "invalid_observation"}
        except Exception as error:
            logger.error("resident request unavailable (%s)", type(error).__name__)
            status, body = 503, {"error": "decision_unavailable"}
        if status != 200 and request is not None:
            body.update(schemaVersion=1, eventId=request.event_id)
        self.respond(status, body)


def revision(roster: ResidentRoster) -> str:
    return hashlib.sha256(roster.model_dump_json(by_alias=True).encode()).hexdigest()


async def pick_candidate(
    selector: SelectorSettings,
    observation: Observation,
    candidates: tuple[Candidate, ...],
    budget_s: float,
) -> Candidate | None:
    if budget_s <= 0:
        return None
    try:
        client = selector.client()
    except (OSError, ValueError):
        return None
    try:
        return await select_line(client, observation, candidates, budget_s)
    finally:
        await client.aclose()


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--config", type=Path, required=True)
    parser.add_argument("--check", action="store_true")
    parser.add_argument("--validate-config", action="store_true", help="Validate config, roster, credentials, routes, and pluginsDir offline")
    args = parser.parse_args()
    logging.basicConfig(level=logging.INFO)
    try:
        settings = settings_at(args.config)
        roster = ResidentRoster.model_validate(strict_json(Path(settings.roster_file).read_bytes()))
        secret = read_token(settings.token_file, "RESIDENT_DIALOGUE_KEY")
        # Validate primary model credentials, pluginsDir, and all referenced fallback provider/token files offline.
        model_token = read_token(settings.model_token_file, "RESIDENT_DIALOGUE_LLM_KEY") if settings.model_auth == "bearer" else None
        routes = resolve_model_routes(settings, model_token)
        if settings.plugins_dir is not None:
            validate_local_plugins_dir(settings.plugins_dir, require_exists=True)
        if args.validate_config:
            print(
                json.dumps(
                    {
                        "valid": True,
                        "runtime": "resident_dialogue",
                        "model": settings.model,
                        "fallbacks": len(routes) - 1,
                        "residents": len(roster.residents),
                        "rosterRevision": revision(roster),
                    }
                )
            )
            return 0
        if args.check:
            request = urllib.request.Request(f"http://127.0.0.1:{settings.port}{HEALTH}", headers={"Authorization": "Bearer " + secret})
            with urllib.request.build_opener(urllib.request.ProxyHandler({})).open(request, timeout=3) as response:
                health = strict_json(response.read(4096))
            expected = {
                "ready": True,
                "runtime": "resident_dialogue",
                "model": settings.model,
                "residents": len(roster.residents),
                "rosterRevision": revision(roster),
            }
            if health != expected:
                if isinstance(health, dict) and health.get("ready") is True and health.get("runtime") == "resident_dialogue":
                    drifted = [k for k in ("model", "residents", "rosterRevision") if health.get(k) != expected.get(k)]
                    logger.warning(
                        "Resident dialogue health drifted on %s (live_model=%s expected_model=%s live_residents=%s expected_residents=%s)",
                        ",".join(drifted) or "unknown",
                        health.get("model"),
                        expected["model"],
                        health.get("residents"),
                        expected["residents"],
                    )
                    return 2
                raise ValueError("unexpected resident service")
            print(json.dumps(health))
            return 0
        with ResidentServer(settings, secret, model_token, roster) as server:
            logger.info(
                "Resident dialogue ready for %d identities (model=%s, fallbacks=%d)",
                len(roster.residents),
                settings.model,
                len(server.decisions.model_routes) - 1,
            )
            server.serve_forever()
    except KeyboardInterrupt:
        return 0
    except (OSError, ValueError, sqlite3.Error) as error:
        logger.error("Resident dialogue startup failed (%s)", type(error).__name__)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
