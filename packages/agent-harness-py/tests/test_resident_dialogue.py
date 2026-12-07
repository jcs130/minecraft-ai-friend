from __future__ import annotations

import asyncio
import concurrent.futures
import threading
import time
from pathlib import Path

import httpx
import pytest

from agent_mc_harness.resident_dialogue import (
    DECIDE,
    HEALTH,
    OUTCOME,
    STATUS,
    Delivery,
    EventKey,
    ResidentDecisions,
    ResidentServer,
    Settings,
    Turn,
)
from agent_mc_harness.resident_roster import ResidentRoster
from agent_mc_harness.villager_service import Reply, ServiceError


def uid(number: int) -> str:
    return f"00000000-0000-4000-8000-{number:012d}"


def profile(number: int) -> dict:
    return {
        "characterId": uid(number),
        "displayName": f"居民{number}",
        "personality": "诚实的向导",
        "voice": "test_voice",
        "aliases": {"text": [], "spoken": []},
        "body": {"kind": "villager", "residentId": f"resident-{number}", "uuid": uid(number + 100)},
        "driver": "hosted_villager",
        "capabilities": ["observe", "dialogue", "receipts", "walk", "stop"],
    }


def turn(event: str, actor: int = 1, speaker: int = 400, question: str = "领补给怎么走？"):
    return {
        "schemaVersion": 1,
        "eventId": event,
        "characterId": uid(actor),
        "bodyUuid": uid(actor + 100),
        "speakerUuid": uid(speaker),
        "channel": "chat",
        "observedAt": int(time.time() * 1000),
        "utterance": question,
        "world": "minecraft:overworld",
        "profession": "minecraft:librarian",
    }


def key(raw: dict) -> dict:
    return {field: raw[field] for field in ("schemaVersion", "eventId", "characterId", "bodyUuid", "speakerUuid")}


@pytest.fixture
def settings(tmp_path: Path):
    return Settings(rosterFile=str(tmp_path / "roster.json"), journalFile=str(tmp_path / "receipts.sqlite3"), workers=2, port=19148)


@pytest.fixture
def roster():
    return ResidentRoster.model_validate({"schema": 1, "residents": [profile(n) for n in (1, 2, 3)]})


def test_two_residents_can_plan_at_once_but_one_lane_cannot_overlap(settings, roster, monkeypatch):
    service = ResidentDecisions(settings, roster, "fixture-secret")
    started: set[str] = set()
    lock = threading.Lock()
    pair_ready = threading.Event()
    release = threading.Event()

    async def evaluate(chosen, _observation):
        with lock:
            started.add(chosen.resident_id)
            if len(started) == 2:
                pair_ready.set()
        assert await asyncio.to_thread(release.wait, 4)
        return Reply(kind="reply", text="请走村中大道。")

    monkeypatch.setattr(service, "evaluate", evaluate)
    with concurrent.futures.ThreadPoolExecutor() as workers:
        first = workers.submit(service.decide, Turn.model_validate(turn("one", 1)))
        second = workers.submit(service.decide, Turn.model_validate(turn("two", 2)))
        try:
            assert pair_ready.wait(4)
            with pytest.raises(ServiceError, match="resident_busy"):
                service.decide(Turn.model_validate(turn("busy", 1)))
            with pytest.raises(ServiceError, match="resident_service_busy"):
                service.decide(Turn.model_validate(turn("busy-other", 3)))
        finally:
            release.set()
        assert [first.result()["eventId"], second.result()["eventId"]] == ["one", "two"]


def test_original_delivery_and_private_retention_survive_worker_restart(settings, roster, monkeypatch):
    initial = ResidentDecisions(settings, roster, "fixture-secret")

    async def evaluate(_p, _o):
        return Reply(kind="reply", text="在村口向导旁。")

    monkeypatch.setattr(initial, "evaluate", evaluate)
    original = turn("original", question="我们约在公会门口？")
    unseen = turn("unseen", question="暂未发出的回复")
    for raw in (original, unseen):
        initial.decide(Turn.model_validate(raw))
    restarted = ResidentDecisions(settings, roster, "fixture-secret")
    with pytest.raises(ServiceError, match="event_already_claimed"):
        restarted.decide(Turn.model_validate(original))
    with pytest.raises(ServiceError, match="event_identity_reused"):
        restarted.decide(Turn.model_validate({**original, "speakerUuid": uid(401)}))
    assert restarted.journal.context(EventKey.model_validate(key(original)))["decision"] == "reply"
    assert restarted.journal.recent(Turn.model_validate(original), original["observedAt"]) == []
    delivered = Delivery.model_validate({**key(original), "outcome": "reply_delivered"})
    restarted.journal.finish(delivered)
    restarted.journal.finish(delivered)
    with pytest.raises(ServiceError, match="event_already_finished"):
        restarted.journal.finish(Delivery.model_validate({**key(original), "outcome": "disconnected"}))
    private = restarted.journal.recent(Turn.model_validate(turn("another")), original["observedAt"])
    assert [(entry.player, entry.villager) for entry in private] == [(original["utterance"], "在村口向导旁。")]
    for different in (turn("another-speaker", speaker=401), turn("another-resident", actor=2)):
        assert restarted.journal.recent(Turn.model_validate(different), original["observedAt"]) == []
    assert restarted.journal.context(EventKey.model_validate(key(unseen)))["outcome"] is None


def test_timeout_wins_over_a_late_model_reply(settings, roster, monkeypatch):
    service = ResidentDecisions(settings, roster, "fixture-secret")
    raw = turn("observed-timeout")
    phase_reached = threading.Event()
    release = threading.Event()

    async def evaluate(_profile, _observation):
        phase_reached.set()
        assert await asyncio.to_thread(release.wait, 4)
        return Reply(kind="reply", text="这句话已过期。")

    monkeypatch.setattr(service, "evaluate", evaluate)
    with concurrent.futures.ThreadPoolExecutor() as executor:
        future = executor.submit(service.decide, Turn.model_validate(raw))
        try:
            assert phase_reached.wait(4)
            service.journal.finish(Delivery.model_validate({**key(raw), "outcome": "timed_out"}))
        finally:
            release.set()
        with pytest.raises(ServiceError, match="event_already_finished"):
            future.result()
    event = service.journal.context(EventKey.model_validate(key(raw)))
    assert event["outcome"] == "timed_out"
    assert event["decision"] is None
    assert service.journal.recent(Turn.model_validate(raw), raw["observedAt"]) == []


def test_status_expires_an_unfinished_event_without_a_new_decision(settings, roster, monkeypatch):
    service = ResidentDecisions(settings, roster, "fixture-secret")
    raw = turn("expired")
    original = Turn.model_validate(raw)
    service.journal.claim(original, raw["observedAt"] - 25_000)
    request = EventKey.model_validate(key(raw))
    assert service.journal.context(request)["outcome"] == "timed_out"
    assert not service.journal.decision(original, Reply(kind="reply", text="这句话已过期。"))


def test_full_registered_personality_reaches_model(settings, monkeypatch):
    personality = "她记得每条走进村庄的路，只为来访者介绍自己确知的地方。" * 50
    registered = ResidentRoster.model_validate({"schema": 1, "residents": [profile(1) | {"personality": personality}]})
    service = ResidentDecisions(settings, registered, "fixture-secret")

    async def evaluate(chosen, _observation):
        assert chosen.persona == personality
        return Reply(kind="reply", text="沿村中铺石路走。")

    monkeypatch.setattr(service, "evaluate", evaluate)
    assert service.decide(Turn.model_validate(turn("long-persona")))["decision"]["kind"] == "reply"


def test_real_http_authority_and_result_contract(settings, roster, monkeypatch):
    # Port zero is used only for this isolated HttpServer fixture.
    settings = settings.model_copy(update={"port": 0})
    server = ResidentServer(settings, "fixture-secret", "not-used", roster)
    worker = threading.Thread(target=server.serve_forever)
    worker.start()

    async def evaluate(chosen, observation):
        assert chosen.persona == "诚实的向导"
        assert observation.scene.name == "居民1"
        assert observation.scene.sleeping is None
        return Reply(kind="reply", text="请找公会柜台。")

    monkeypatch.setattr(server.decisions, "evaluate", evaluate)
    base = "http://127.0.0.1:" + str(server.server_address[1])
    original = turn("authenticated-http")
    try:
        with httpx.Client(base_url=base, timeout=4, trust_env=False) as browser:
            assert browser.get(HEALTH).status_code == 401
            browser.headers["Authorization"] = "Bearer fixture-secret"
            assert browser.get(HEALTH).json()["residents"] == 3
            forged = browser.post(DECIDE, json={**original, "bodyUuid": uid(199)})
            assert (forged.status_code, forged.json()["error"]) == (403, "resident_identity_mismatch")
            response = browser.post(DECIDE, json=original)
            assert response.json() == {
                "schemaVersion": 1,
                "eventId": "authenticated-http",
                "decision": {"kind": "reply", "text": "请找公会柜台。"},
            }
            original_key = key(original)
            assert browser.post(STATUS, json=original_key).json()["outcome"] is None
            outcome = browser.post(OUTCOME, json={**original_key, "outcome": "reply_delivered"})
            assert outcome.json()["outcome"] == "reply_delivered"
            assert browser.post(STATUS, json=original_key).json()["outcome"] == "reply_delivered"
            assert browser.post(DECIDE, json=original).status_code == 409
            assert browser.post("/v1/villager/decide", json=original).status_code == 404
            queued = {**original, "eventId": "queued-then-disconnected"}
            queued_key = key(queued)
            assert browser.post(OUTCOME, json={**queued_key, "outcome": "reply_delivered"}).status_code == 409
            assert browser.post(OUTCOME, json={**queued_key, "outcome": "disconnected"}).status_code == 200
            assert browser.post(STATUS, json=queued_key).json()["outcome"] == "disconnected"
            assert browser.post(DECIDE, json=queued).status_code == 409
    finally:
        server.shutdown()
        worker.join(5)
        server.server_close()
