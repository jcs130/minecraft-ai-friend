from __future__ import annotations

import asyncio
import concurrent.futures
import json
import sqlite3
import threading
import time
from pathlib import Path

import httpx
import pytest

import agent_mc_harness.resident_dialogue as dialogue
from agent_mc_harness.resident_dialogue import (
    DECIDE,
    HEALTH,
    OUTCOME,
    STATUS,
    Delivery,
    EventKey,
    ResidentDecisions,
    ResidentServer,
    SelectorSettings,
    Settings,
    Turn,
)
from agent_mc_harness.resident_roster import ResidentRoster
from agent_mc_harness.typed_choice import SystemOneClient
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
            observed = {**original, "eventId": "observed-fallback-reply"}
            observed_key = key(observed)
            observed_resp = browser.post(OUTCOME, json={**observed_key, "outcome": "observed_reply"})
            assert observed_resp.status_code == 200
            assert observed_resp.json()["outcome"] == "observed_reply"
            assert browser.post(STATUS, json=observed_key).json()["outcome"] == "observed_reply"
    finally:
        server.shutdown()
        worker.join(5)
        server.server_close()


@pytest.fixture
def enabled(settings, tmp_path):
    path = tmp_path / "resident-lines.json"
    path.write_text(
        json.dumps(
            {
                "schema": 1,
                "residents": {
                    "resident-1": [
                        {"intent": "greeting", "text": "你好，欢迎来村里。", "when": "只对普通问候回答。"},
                        {"intent": "role", "text": "我是村里的向导。", "when": "询问居民的工作。"},
                    ],
                },
            },
            ensure_ascii=False,
        ),
        encoding="utf-8",
    )
    return settings.model_copy(
        update={
            "reply_library_file": str(path),
            "selector": SelectorSettings(endpoint="http://127.0.0.1:8090/v1/systemone", model="selector", timeoutSeconds=0.2),
        }
    )


def fixture_selector(monkeypatch, answer):
    calls = []

    async def provider(request):
        payload = json.loads(request.content)
        calls.append(payload)
        selected = await answer(payload["questions"]["line"]["criteria"])
        probabilities = dict.fromkeys(payload["questions"]["line"]["criteria"], 0)
        if selected in probabilities:
            probabilities[selected] = 1
        return httpx.Response(
            200,
            json={
                "answers": {
                    "line": {
                        "type": "choice",
                        "choice": selected,
                        "confidence": 1,
                        "probabilities": probabilities,
                    }
                }
            },
        )

    def client(setting):
        return SystemOneClient(setting.endpoint, setting.model, http=httpx.AsyncClient(transport=httpx.MockTransport(provider)))

    monkeypatch.setattr(SelectorSettings, "client", client)
    return calls


async def select_first(_criteria):
    return "line_1"


def test_authored_selection_uses_only_registered_text_and_zero_live_generations(enabled, roster, monkeypatch):
    calls = fixture_selector(monkeypatch, select_first)

    async def unexpected(*_args, **_kwargs):
        pytest.fail("an exact authored reply must not invoke generation")

    monkeypatch.setattr(dialogue, "choose", unexpected)
    service = ResidentDecisions(enabled, roster, "fixture-secret")
    request = Turn.model_validate(turn("authored", question="居民1，你的工作是什么？"))
    assert service.decide(request)["decision"] == {"kind": "reply", "text": "我是村里的向导。", "reuseAudio": "shared"}
    with pytest.raises(ServiceError, match="event_already_claimed"):
        service.decide(request)
    assert len(calls) == 1
    assert calls[0]["state"] == {"resident": "居民1", "playerUtterance": "居民1，你的工作是什么？"}
    assert set(calls[0]["questions"]["line"]["criteria"]) == {"line_1", "line_2", "generate"}


def test_greeting_followed_by_a_question_keeps_relevant_options(enabled, roster, monkeypatch):
    async def choose_role(criteria):
        return next(key for key, value in criteria.items() if "我是村里的向导。" in value)

    fixture_selector(monkeypatch, choose_role)
    request = Turn.model_validate(turn("multiple-intents", question="居民1，你好，请问你负责什么？"))
    result = ResidentDecisions(enabled, roster, "fixture-secret").decide(request)
    assert result["decision"]["text"] == "我是村里的向导。"


def test_expanded_library_keeps_relevant_late_line_and_delivered_history(enabled, roster, monkeypatch):
    path = Path(enabled.reply_library_file)
    library = json.loads(path.read_text(encoding="utf-8"))
    lines = library["residents"]["resident-1"]
    lines.extend(
        {"intent": "guidance", "text": f"补充说明第{index}条。", "when": "询问普通路线。"}
        for index in range(8)
    )
    authored = "打开技能罗盘，选择法术轮盘即可。"
    remembered = "用罗盘的技能页打开轮盘。"
    lines.append({"intent": "guidance", "text": authored, "when": "询问手柄怎么快速选择法术。"})
    path.write_text(json.dumps(library, ensure_ascii=False), encoding="utf-8")
    service = ResidentDecisions(enabled, roster, "fixture-secret")
    monkeypatch.setattr(service.journal, "reusable", lambda *_: [remembered])

    async def answer(criteria):
        assert len(criteria) == 4
        assert any(remembered in value for value in criteria.values())
        return next(key for key, value in criteria.items() if authored in value)

    fixture_selector(monkeypatch, answer)
    request = Turn.model_validate(turn("expanded", question="手柄怎么快速选择法术？"))
    assert service.decide(request)["decision"] == {"kind": "reply", "text": authored, "reuseAudio": "shared"}


def test_pure_greeting_rotates_single_authored_option(enabled, roster, monkeypatch):
    path = Path(enabled.reply_library_file)
    library = json.loads(path.read_text(encoding="utf-8"))
    library["residents"]["resident-1"].append(
        {"intent": "greeting", "text": "你好呀，进村歇歇吧。", "when": "只对普通问候回答。"}
    )
    path.write_text(json.dumps(library, ensure_ascii=False), encoding="utf-8")
    calls = fixture_selector(monkeypatch, select_first)
    service = ResidentDecisions(enabled, roster, "fixture-secret")
    replies = {
        service.decide(Turn.model_validate(turn(f"hello-{index}", question="居民1，你好！")))["decision"]["text"]
        for index in range(8)
    }
    assert replies == {"你好，欢迎来村里。", "你好呀，进村歇歇吧。"}
    assert not calls


@pytest.mark.parametrize("mode", ["miss", "invalid_id", "timeout"])
def test_selection_miss_bad_id_or_timeout_generates_once(enabled, roster, monkeypatch, mode):
    async def answer(_criteria):
        if mode == "timeout":
            await asyncio.sleep(10)
        return "generate" if mode == "miss" else "unlisted_phrase"

    calls = fixture_selector(monkeypatch, answer)
    budgets = []

    async def generate(_model, _profile, _observation, timeout, **_kwargs):
        budgets.append(timeout)
        return Reply(kind="reply", text="我可以帮你了解活动。")

    monkeypatch.setattr(dialogue, "choose", generate)
    result = ResidentDecisions(enabled, roster, "fixture-secret").decide(Turn.model_validate(turn("miss", question="村里的建筑是什么风格？")))
    assert result["decision"] == {"kind": "reply", "text": "我可以帮你了解活动。"}
    assert len(calls) == len(budgets) == 1
    assert 0.5 < budgets[0] <= enabled.model_timeout_seconds
    if mode == "timeout":
        assert budgets[0] < enabled.model_timeout_seconds - 0.1


def test_history_only_reuses_delivered_same_speaker_channel_and_context_after_restart(enabled, roster, monkeypatch):
    old_line = "公共菜单有基础路线说明。"

    async def choose_archive(criteria):
        return next((key for key, value in criteria.items() if old_line in value), "generate")

    def request(event, **updates):
        return Turn.model_validate(turn(event, question="有什么一般引导？") | updates)

    calls = fixture_selector(monkeypatch, choose_archive)
    generations = []

    async def generate(_model, _profile, _observation, _timeout, *, review_reuse):
        assert review_reuse
        generations.append(True)
        return Reply(kind="reply", text=old_line, reusable=True)

    monkeypatch.setattr(dialogue, "choose", generate)
    original = ResidentDecisions(enabled, roster, "fixture-secret")
    unconfirmed = request("undelivered")
    assert original.decide(unconfirmed)["decision"]["reuseAudio"] == "private"
    settled = request("will-be-delivered")
    original.decide(settled)
    assert len(generations) == 2
    assert all(old_line not in str(call["questions"]) for call in calls)
    original.journal.finish(
        Delivery.model_validate(
            {
                **key(settled.model_dump(by_alias=True)),
                "outcome": "reply_delivered",
            }
        )
    )
    restarted = ResidentDecisions(enabled, roster, "fixture-secret")
    assert restarted.decide(request("same"))["decision"] == {"kind": "reply", "text": old_line, "reuseAudio": "private"}
    assert len(generations) == 2
    variants = [
        request("other-speaker", speakerUuid=uid(401)),
        request("private-channel", channel="private"),
        request("changed-world", world="minecraft:the_nether"),
        request("changed-question", utterance="怎样买卖装备呢？"),
        request("different-resident", characterId=uid(2), bodyUuid=uid(102)),
    ]
    for variant in variants:
        restarted.decide(variant)
    assert len(generations) == 2 + len(variants)
    assert all(old_line not in str(call["questions"]) for call in calls[3:])


def test_dynamic_questions_use_live_facts_and_never_mark_audio_reusable(enabled, roster, monkeypatch):
    calls = fixture_selector(monkeypatch, select_first)

    async def generate(_model, _profile, _observation, _timeout, *, review_reuse):
        assert not review_reuse
        return Reply(kind="reply", text="现在已经冶炼完了。", reusable=True)

    monkeypatch.setattr(dialogue, "choose", generate)
    service = ResidentDecisions(enabled, roster, "fixture-secret")
    result = service.decide(Turn.model_validate(turn("live-facts", question="炉子现在还在冶炼吗？")))
    assert "reuseAudio" not in result["decision"]
    assert not calls


def test_journal_schema_migration_keeps_existing_reply_receipt(settings, roster):
    with sqlite3.connect(settings.journal_file) as db:
        db.execute("""
            CREATE TABLE resident_turns (
                event_id TEXT PRIMARY KEY, character_id TEXT NOT NULL, body_uuid TEXT NOT NULL, speaker_uuid TEXT NOT NULL,
                fingerprint TEXT NOT NULL, received_at INTEGER NOT NULL, decision TEXT, outcome TEXT, question TEXT, answer TEXT
            )
        """)
        db.execute(
            "INSERT INTO resident_turns VALUES (?,?,?,?,?,?, 'reply','reply_delivered',?,?)",
            ("legacy", uid(1), uid(101), uid(400), "", int(time.time() * 1000), "你好", "你好，旅人。"),
        )
    service = ResidentDecisions(settings, roster, "fixture-secret")
    event = EventKey.model_validate(key(turn("legacy")))
    assert service.journal.context(event)["outcome"] == "reply_delivered"
    with sqlite3.connect(settings.journal_file) as db:
        assert db.execute("SELECT reuse_context FROM resident_turns WHERE event_id='legacy'").fetchone() == (None,)


def test_configurable_local_model_and_thinking_control_on_health_and_chat(tmp_path: Path, roster, monkeypatch):
    captured: list[tuple[dict[str, str], dict]] = []

    def transport_handler(request: httpx.Request) -> httpx.Response:
        captured.append((dict(request.headers), json.loads(request.content)))
        return httpx.Response(
            200,
            json={"choices": [{"message": {"content": '{"decision":{"kind":"reply","text":"本地模型已响应。"}}'}}]},
        )

    real_model_client = dialogue.ModelClient

    def mock_model_client(base_url, api_key, *, http=None, backoff=None, allow_unauthenticated_loopback=False):
        return real_model_client(
            base_url,
            api_key,
            http=httpx.AsyncClient(transport=httpx.MockTransport(transport_handler)),
            backoff=backoff,
            allow_unauthenticated_loopback=allow_unauthenticated_loopback,
        )

    monkeypatch.setattr(dialogue, "ModelClient", mock_model_client)
    local_settings = Settings.model_validate(
        {
            "port": 19148,
            "rosterFile": str(tmp_path / "roster.json"),
            "journalFile": str(tmp_path / "turns.sqlite3"),
            "modelBaseUrl": "http://127.0.0.1:18110/v1",
            "modelName": "qwen4-35b-a3b-nvfp4",
            "modelAuth": "none",
            "thinkingControl": "chat_template_kwargs",
            "modelTimeoutSeconds": 11,
            "workers": 2,
        }
    ).model_copy(update={"port": 0})
    server = ResidentServer(local_settings, "fixture-secret", None, roster)
    worker = threading.Thread(target=server.serve_forever, daemon=True)
    worker.start()
    try:
        base = f"http://127.0.0.1:{server.server_address[1]}"
        with httpx.Client(base_url=base, headers={"Authorization": "Bearer fixture-secret"}, timeout=4, trust_env=False) as client:
            health = client.get(HEALTH)
            assert health.status_code == 200
            assert health.json()["model"] == "qwen4-35b-a3b-nvfp4"
            res = client.post(DECIDE, json=turn("local-gpu-turn", question="今天天气如何？"))
            assert res.status_code == 200
            assert res.json()["decision"] == {"kind": "reply", "text": "本地模型已响应。"}
    finally:
        server.shutdown()
        worker.join(5)
        server.server_close()

    assert len(captured) == 1
    headers, payload = captured[0]
    assert "authorization" not in {k.lower() for k in headers}
    assert payload["model"] == "qwen4-35b-a3b-nvfp4"
    assert payload["chat_template_kwargs"] == {"enable_thinking": False}
    assert "enable_thinking" not in payload


def test_429_backoff_skips_same_upstream_and_fails_over_to_independent_local_model(
    tmp_path: Path, roster, monkeypatch, caplog
):
    same_upstream_file = tmp_path / "same-upstream-provider.json"
    same_upstream_file.write_text(
        json.dumps(
            {
                "baseUrl": "https://coding.dashscope.aliyuncs.com/v1",
                "model": "qwen3.7-plus",
                "apiKey": "fixture-only-unused-token-1234567890",
            }
        ),
        encoding="utf-8",
    )
    calls: list[tuple[str, str]] = []

    def transport_handler(request: httpx.Request) -> httpx.Response:
        payload = json.loads(request.content)
        calls.append((str(request.url), payload["model"]))
        if payload["model"] == "codingplan-qwen3.7-plus":
            return httpx.Response(429, headers={"Retry-After": "60"})
        if "coding.dashscope.aliyuncs.com" in str(request.url):
            pytest.fail("same rate-limited upstream fallback must be skipped after primary 429")
        assert payload["model"] == "qwen4-35b-a3b-nvfp4"
        assert payload["chat_template_kwargs"] == {"enable_thinking": False}
        return httpx.Response(
            200,
            json={"choices": [{"message": {"content": '{"decision":{"kind":"reply","text":"已切至本地兜底。"}}'}}]},
        )

    real_model_client = dialogue.ModelClient

    def mock_model_client(base_url, api_key, *, http=None, backoff=None, allow_unauthenticated_loopback=False):
        return real_model_client(
            base_url,
            api_key,
            http=httpx.AsyncClient(transport=httpx.MockTransport(transport_handler)),
            backoff=backoff,
            allow_unauthenticated_loopback=allow_unauthenticated_loopback,
        )

    monkeypatch.setattr(dialogue, "ModelClient", mock_model_client)
    cfg_settings = Settings.model_validate(
        {
            "port": 19148,
            "rosterFile": str(tmp_path / "roster.json"),
            "journalFile": str(tmp_path / "turns.sqlite3"),
            "modelBaseUrl": "http://127.0.0.1:4000/v1",
            "model": "codingplan-qwen3.7-plus",
            "fallbackProviders": [
                {"providerFile": str(same_upstream_file)},
                {
                    "baseUrl": "http://127.0.0.1:18110/v1",
                    "model": "qwen4-35b-a3b-nvfp4",
                    "auth": "none",
                    "thinkingControl": "chat_template_kwargs",
                },
            ],
            "workers": 2,
        }
    )
    with caplog.at_level("INFO"):
        service = ResidentDecisions(cfg_settings, roster, "fixture-primary-secret-1234567890")
        first = service.decide(Turn.model_validate(turn("failover-1", question="请问村口往哪走？")))
        second = service.decide(Turn.model_validate(turn("failover-2", question="晚上会关门吗？")))

    assert first["decision"] == {"kind": "reply", "text": "已切至本地兜底。"}
    assert second["decision"] == {"kind": "reply", "text": "已切至本地兜底。"}
    assert calls == [
        ("http://127.0.0.1:4000/v1/chat/completions", "codingplan-qwen3.7-plus"),
        ("http://127.0.0.1:18110/v1/chat/completions", "qwen4-35b-a3b-nvfp4"),
        ("http://127.0.0.1:18110/v1/chat/completions", "qwen4-35b-a3b-nvfp4"),
    ]
    assert "shares rate-limited upstream" in caplog.text
    assert "provider_cooling_down" in caplog.text
    assert "failover succeeded" in caplog.text


def test_all_providers_429_returns_503_with_observable_reason_and_logs(tmp_path: Path, roster, monkeypatch, caplog):
    def transport_handler(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(429, headers={"Retry-After": "120"})

    real_model_client = dialogue.ModelClient

    def mock_model_client(base_url, api_key, *, http=None, backoff=None, allow_unauthenticated_loopback=False):
        return real_model_client(
            base_url,
            api_key,
            http=httpx.AsyncClient(transport=httpx.MockTransport(transport_handler)),
            backoff=backoff,
            allow_unauthenticated_loopback=allow_unauthenticated_loopback,
        )

    monkeypatch.setattr(dialogue, "ModelClient", mock_model_client)
    cfg_settings = Settings.model_validate(
        {
            "port": 19148,
            "rosterFile": str(tmp_path / "roster.json"),
            "journalFile": str(tmp_path / "turns.sqlite3"),
            "workers": 2,
        }
    ).model_copy(update={"port": 0})
    server = ResidentServer(cfg_settings, "fixture-secret", "fixture-model-secret", roster)
    worker = threading.Thread(target=server.serve_forever, daemon=True)
    worker.start()
    try:
        base = f"http://127.0.0.1:{server.server_address[1]}"
        with caplog.at_level("WARNING"), httpx.Client(
            base_url=base, headers={"Authorization": "Bearer fixture-secret"}, timeout=4, trust_env=False
        ) as client:
            first = client.post(DECIDE, json=turn("rate-limit-1", question="有人在吗？"))
            second = client.post(DECIDE, json=turn("rate-limit-2", question="再问一次。"))
    finally:
        server.shutdown()
        worker.join(5)
        server.server_close()

    assert first.status_code == 503
    assert first.json()["error"] == "provider_unavailable"
    assert first.json()["providerStatus"] == 429
    assert first.json()["reason"] == "rate_limited"
    assert second.status_code == 503
    assert second.json()["providerStatus"] == 429
    assert second.json()["reason"] == "provider_cooling_down"
    assert "resident decision unavailable" in caplog.text


def test_settings_validation_rejects_duplicate_and_unsafe_fallbacks(tmp_path: Path):
    base = {
        "rosterFile": str(tmp_path / "roster.json"),
        "journalFile": str(tmp_path / "turns.sqlite3"),
        "modelBaseUrl": "http://127.0.0.1:4000/v1",
        "model": "qwen4-35b-a3b-nvfp4",
    }
    cases = [
        base | {"fallbackModels": ["qwen4-35b-a3b-nvfp4"]},
        base | {"fallbackProviders": [{"baseUrl": "https://example.invalid/v1", "model": "alt", "auth": "none"}]},
        base | {"fallbackProviders": [{"baseUrl": "http://198.51.100.10:8000/v1", "model": "alt", "auth": "none"}]},
        base | {"modelAuth": "none", "modelTokenFile": str(tmp_path / "tok.txt")},
    ]
    for index, raw in enumerate(cases):
        path = tmp_path / f"bad-{index}.json"
        path.write_text(json.dumps(raw), encoding="utf-8")
        with pytest.raises(ValueError):
            dialogue.settings_at(path)


def test_cli_check_distinguishes_healthy_drifted_and_unverified(tmp_path: Path, roster, monkeypatch, caplog):
    secret = "a" * 40
    roster_path = tmp_path / "roster.json"
    roster_path.write_text(roster.model_dump_json(by_alias=True), encoding="utf-8")
    token_path = tmp_path / "service.token"
    token_path.write_text(secret, encoding="utf-8")
    server_settings = Settings.model_validate(
        {
            "port": 19148,
            "rosterFile": str(roster_path),
            "journalFile": str(tmp_path / "turns.sqlite3"),
            "tokenFile": str(token_path),
            "model": "qwen4-35b-a3b-nvfp4",
            "modelAuth": "none",
            "workers": 2,
        }
    ).model_copy(update={"port": 0})
    server = ResidentServer(server_settings, secret, None, roster)
    worker = threading.Thread(target=server.serve_forever, daemon=True)
    worker.start()
    config_path = tmp_path / "config.json"

    def write_cfg(**updates):
        payload = {
            "port": server.server_address[1],
            "rosterFile": str(roster_path),
            "journalFile": str(tmp_path / "turns.sqlite3"),
            "tokenFile": str(token_path),
            "model": "qwen4-35b-a3b-nvfp4",
            "modelAuth": "none",
            "workers": 2,
        } | updates
        config_path.write_text(json.dumps(payload), encoding="utf-8")

    try:
        write_cfg()
        monkeypatch.setattr("sys.argv", ["resident_dialogue", "--config", str(config_path), "--check"])
        assert dialogue.main() == 0

        # Roster updated on disk while live service holds old revision -> exit code 2 (stale)
        updated_roster = ResidentRoster.model_validate(
            {"schema": 1, "residents": [profile(1) | {"personality": "更新后的性格"}, profile(2), profile(3)]}
        )
        roster_path.write_text(updated_roster.model_dump_json(by_alias=True), encoding="utf-8")
        with caplog.at_level("WARNING"):
            assert dialogue.main() == 2
        assert "rosterRevision" in caplog.text

        # Restore roster, change model in config -> exit code 2 (stale)
        roster_path.write_text(roster.model_dump_json(by_alias=True), encoding="utf-8")
        write_cfg(model="tokenplan/qwen3.8-flash")
        assert dialogue.main() == 2

        # Wrong token -> 401 -> exit code 1 (unverified)
        bad_token = tmp_path / "wrong.token"
        bad_token.write_text("b" * 40, encoding="utf-8")
        write_cfg(tokenFile=str(bad_token))
        assert dialogue.main() == 1
    finally:
        server.shutdown()
        worker.join(5)
        server.server_close()


def test_fallback_never_inherits_primary_thinking_control_via_real_config_parsing(tmp_path: Path, roster, monkeypatch):
    roster_path = tmp_path / "roster.json"
    roster_path.write_text(roster.model_dump_json(by_alias=True), encoding="utf-8")
    cfg_path = tmp_path / "config.json"
    cfg_path.write_text(
        json.dumps(
            {
                "port": 19148,
                "rosterFile": str(roster_path),
                "journalFile": str(tmp_path / "turns.sqlite3"),
                "modelBaseUrl": "http://127.0.0.1:4000/v1",
                "model": "qwen4-35b-a3b-nvfp4",
                "thinkingControl": "chat_template_kwargs",
                "modelTimeoutSeconds": 11,
                "fallbackModels": ["tokenplan/qwen3.8-flash"],
                "fallbackProviders": [{"model": "alt-strict-model", "thinkingControl": "none"}],
                "workers": 2,
            }
        ),
        encoding="utf-8",
    )
    parsed = dialogue.settings_at(cfg_path)
    seen: list[dict] = []

    def transport_handler(request: httpx.Request) -> httpx.Response:
        payload = json.loads(request.content)
        seen.append(payload)
        if payload["model"] == "qwen4-35b-a3b-nvfp4":
            return httpx.Response(429)
        if payload["model"] == "tokenplan/qwen3.8-flash":
            return httpx.Response(503)
        return httpx.Response(
            200,
            json={"choices": [{"message": {"content": '{"decision":{"kind":"reply","text":"第三路兜底已回复。"}}'}}]},
        )

    real_model_client = dialogue.ModelClient

    def mock_model_client(base_url, api_key, *, http=None, backoff=None, allow_unauthenticated_loopback=False):
        return real_model_client(
            base_url,
            api_key,
            http=httpx.AsyncClient(transport=httpx.MockTransport(transport_handler)),
            backoff=backoff,
            allow_unauthenticated_loopback=allow_unauthenticated_loopback,
        )

    monkeypatch.setattr(dialogue, "ModelClient", mock_model_client)
    service = ResidentDecisions(parsed, roster, "fixture-primary-secret-1234567890")
    result = service.decide(Turn.model_validate(turn("thinking-isolation", question="附近有什么商店？")))
    assert result["decision"] == {"kind": "reply", "text": "第三路兜底已回复。"}
    assert [entry["model"] for entry in seen] == ["qwen4-35b-a3b-nvfp4", "tokenplan/qwen3.8-flash", "alt-strict-model"]
    # Primary uses chat_template_kwargs only
    assert seen[0]["chat_template_kwargs"] == {"enable_thinking": False}
    assert "enable_thinking" not in seen[0]
    # Cloud fallbackModels NEVER inherits chat_template_kwargs
    assert seen[1]["enable_thinking"] is False
    assert "chat_template_kwargs" not in seen[1]
    # Explicit thinkingControl="none" sends neither flag
    assert "enable_thinking" not in seen[2]
    assert "chat_template_kwargs" not in seen[2]


def test_slow_primary_uses_reserved_budget_so_fallback_succeeds_before_deadline(tmp_path: Path, roster, monkeypatch):
    roster_path = tmp_path / "roster.json"
    roster_path.write_text(roster.model_dump_json(by_alias=True), encoding="utf-8")
    cfg_path = tmp_path / "config.json"
    cfg_path.write_text(
        json.dumps(
            {
                "port": 19148,
                "rosterFile": str(roster_path),
                "journalFile": str(tmp_path / "turns.sqlite3"),
                "modelBaseUrl": "http://127.0.0.1:4000/v1",
                "model": "qwen4-35b-a3b-nvfp4",
                "thinkingControl": "chat_template_kwargs",
                "modelTimeoutSeconds": 2.0,
                "fallbackModels": ["tokenplan/qwen3.8-flash"],
                "workers": 2,
            }
        ),
        encoding="utf-8",
    )
    parsed = dialogue.settings_at(cfg_path)
    seen: list[str] = []

    async def transport_handler(request: httpx.Request) -> httpx.Response:
        payload = json.loads(request.content)
        seen.append(payload["model"])
        if payload["model"] == "qwen4-35b-a3b-nvfp4":
            await asyncio.sleep(5.0)
            return httpx.Response(200, json={"choices": [{"message": {"content": '{"decision":{"kind":"reply","text":"too late"}}'}}]})
        return httpx.Response(
            200,
            json={"choices": [{"message": {"content": '{"decision":{"kind":"reply","text":"超时切换兜底成功。"}}'}}]},
        )

    real_model_client = dialogue.ModelClient

    def mock_model_client(base_url, api_key, *, http=None, backoff=None, allow_unauthenticated_loopback=False):
        return real_model_client(
            base_url,
            api_key,
            http=httpx.AsyncClient(transport=httpx.MockTransport(transport_handler)),
            backoff=backoff,
            allow_unauthenticated_loopback=allow_unauthenticated_loopback,
        )

    monkeypatch.setattr(dialogue, "ModelClient", mock_model_client)
    service = ResidentDecisions(parsed, roster, "fixture-primary-secret-1234567890")
    started = time.monotonic()
    result = service.decide(Turn.model_validate(turn("slow-primary", question="现在几点了？")))
    elapsed = time.monotonic() - started
    assert result["decision"] == {"kind": "reply", "text": "超时切换兜底成功。"}
    assert seen == ["qwen4-35b-a3b-nvfp4", "tokenplan/qwen3.8-flash"]
    assert elapsed < 2.0


def test_concurrent_residents_share_primary_backoff_and_failover_independently(tmp_path: Path, roster, monkeypatch):
    cfg_settings = Settings.model_validate(
        {
            "port": 19148,
            "rosterFile": str(tmp_path / "roster.json"),
            "journalFile": str(tmp_path / "turns.sqlite3"),
            "modelBaseUrl": "http://127.0.0.1:4000/v1",
            "model": "codingplan-qwen3.7-plus",
            "fallbackProviders": [
                {
                    "baseUrl": "http://127.0.0.1:18110/v1",
                    "model": "qwen4-35b-a3b-nvfp4",
                    "auth": "none",
                    "thinkingControl": "chat_template_kwargs",
                }
            ],
            "workers": 2,
        }
    )
    lock = threading.Lock()
    primary_hits = 0
    fallback_hits = 0
    first_429_recorded = threading.Event()

    def transport_handler(request: httpx.Request) -> httpx.Response:
        nonlocal primary_hits, fallback_hits
        payload = json.loads(request.content)
        if payload["model"] == "codingplan-qwen3.7-plus":
            with lock:
                primary_hits += 1
            return httpx.Response(429, headers={"Retry-After": "60"})
        with lock:
            fallback_hits += 1
        return httpx.Response(
            200,
            json={"choices": [{"message": {"content": '{"decision":{"kind":"reply","text":"并发兜底正常。"}}'}}]},
        )

    real_model_client = dialogue.ModelClient

    def mock_model_client(base_url, api_key, *, http=None, backoff=None, allow_unauthenticated_loopback=False):
        return real_model_client(
            base_url,
            api_key,
            http=httpx.AsyncClient(transport=httpx.MockTransport(transport_handler)),
            backoff=backoff,
            allow_unauthenticated_loopback=allow_unauthenticated_loopback,
        )

    monkeypatch.setattr(dialogue, "ModelClient", mock_model_client)
    service = ResidentDecisions(cfg_settings, roster, "fixture-primary-secret-1234567890")
    primary_gate = service.backoff_pool.for_route(service.model_routes[0])
    original_finish = primary_gate.finish

    def tracked_finish(probe, *, limited=False, delay=0.0, success=False):
        try:
            return original_finish(probe, limited=limited, delay=delay, success=success)
        finally:
            if limited:
                first_429_recorded.set()

    monkeypatch.setattr(primary_gate, "finish", tracked_finish)

    def run_second():
        assert first_429_recorded.wait(4)
        return service.decide(Turn.model_validate(turn("concurrent-2", actor=2, question="广场怎么走？")))

    with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
        f1 = pool.submit(service.decide, Turn.model_validate(turn("concurrent-1", actor=1, question="你好呀？")))
        f2 = pool.submit(run_second)
        r1, r2 = f1.result(timeout=5), f2.result(timeout=5)
    assert r1["decision"] == {"kind": "reply", "text": "并发兜底正常。"}
    assert r2["decision"] == {"kind": "reply", "text": "并发兜底正常。"}
    assert primary_hits == 1
    assert fallback_hits == 2
    assert service.backoff_pool.for_route(service.model_routes[0]).failures == 1
    assert service.backoff_pool.for_route(service.model_routes[1]).failures == 0


def test_non_http_final_failure_clears_stale_provider_status_and_canonical_dedup(tmp_path: Path, roster, monkeypatch):
    # Canonical URL dedup: case + default port + trailing slash normalize to identical key
    token_file = tmp_path / "tok.txt"
    token_file.write_text("x" * 40, encoding="utf-8")
    dup_cfg = tmp_path / "dup-canonical.json"
    dup_cfg.write_text(
        json.dumps(
            {
                "rosterFile": str(tmp_path / "roster.json"),
                "journalFile": str(tmp_path / "turns.sqlite3"),
                "modelBaseUrl": "http://127.0.0.1:4000/v1",
                "model": "qwen4-35b-a3b-nvfp4",
                "fallbackProviders": [
                    {"baseUrl": "https://Example.COM/v1/", "model": "alt", "tokenFile": str(token_file)},
                    {"baseUrl": "https://example.com:443/v1", "model": "alt", "tokenFile": str(token_file)},
                ],
            }
        ),
        encoding="utf-8",
    )
    with pytest.raises(ValueError, match="duplicate"):
        dialogue.settings_at(dup_cfg)

    # Distinct ports on loopback remain distinct routes
    distinct_cfg = tmp_path / "distinct-ports.json"
    distinct_cfg.write_text(
        json.dumps(
            {
                "rosterFile": str(tmp_path / "roster.json"),
                "journalFile": str(tmp_path / "turns.sqlite3"),
                "modelBaseUrl": "http://127.0.0.1:4000/v1",
                "model": "qwen4-35b-a3b-nvfp4",
                "fallbackProviders": [
                    {"baseUrl": "http://127.0.0.1:18110/v1", "model": "qwen4-35b-a3b-nvfp4", "auth": "none"}
                ],
            }
        ),
        encoding="utf-8",
    )
    parsed = dialogue.settings_at(distinct_cfg).model_copy(update={"port": 0})

    def transport_handler(request: httpx.Request) -> httpx.Response:
        if request.url.port == 4000:
            return httpx.Response(429)
        raise httpx.ConnectError("connection refused", request=request)

    real_model_client = dialogue.ModelClient

    def mock_model_client(base_url, api_key, *, http=None, backoff=None, allow_unauthenticated_loopback=False):
        return real_model_client(
            base_url,
            api_key,
            http=httpx.AsyncClient(transport=httpx.MockTransport(transport_handler)),
            backoff=backoff,
            allow_unauthenticated_loopback=allow_unauthenticated_loopback,
        )

    monkeypatch.setattr(dialogue, "ModelClient", mock_model_client)
    server = ResidentServer(parsed, "fixture-secret", "fixture-model-secret", roster)
    worker = threading.Thread(target=server.serve_forever, daemon=True)
    worker.start()
    try:
        base = f"http://127.0.0.1:{server.server_address[1]}"
        with httpx.Client(
            base_url=base, headers={"Authorization": "Bearer fixture-secret"}, timeout=4, trust_env=False
        ) as client:
            res = client.post(DECIDE, json=turn("stale-status-cleared", question="有人在吗？"))
    finally:
        server.shutdown()
        worker.join(5)
        server.server_close()

    assert res.status_code == 503
    body = res.json()
    assert body["error"] == "provider_unavailable"
    assert body["reason"] == "connection_error"
    assert "providerStatus" not in body


def test_pre_model_sqlite_lock_delay_reduces_remaining_model_budget(tmp_path: Path, roster, monkeypatch):
    cfg_settings = Settings.model_validate(
        {
            "port": 19148,
            "rosterFile": str(tmp_path / "roster.json"),
            "journalFile": str(tmp_path / "turns.sqlite3"),
            "modelTimeoutSeconds": 1.6,
            "workers": 2,
        }
    )
    service = ResidentDecisions(cfg_settings, roster, "fixture-primary-secret-1234567890")
    observed_budgets: list[float] = []

    async def capture_choose(_model, _profile, _observation, timeout, **_kwargs):
        observed_budgets.append(timeout)
        return Reply(kind="reply", text="锁释放后正常响应。")

    monkeypatch.setattr(dialogue, "choose", capture_choose)

    lock_acquired = threading.Event()

    def hold_sqlite_write_lock():
        with sqlite3.connect(cfg_settings.journal_file, isolation_level=None) as locker:
            locker.execute("BEGIN EXCLUSIVE")
            lock_acquired.set()
            time.sleep(0.45)
            locker.execute("COMMIT")

    holder = threading.Thread(target=hold_sqlite_write_lock, daemon=True)
    holder.start()
    assert lock_acquired.wait(4)
    started = time.monotonic()
    result = service.decide(Turn.model_validate(turn("sqlite-lock-delay", question="有人在吗？")))
    total_elapsed = time.monotonic() - started
    holder.join(4)

    assert result["decision"] == {"kind": "reply", "text": "锁释放后正常响应。"}
    assert len(observed_budgets) == 1
    # Budget passed to choose() must reflect the ~0.45s spent waiting on the SQLite lock during claim().
    assert 0.5 <= observed_budgets[0] <= 1.25
    assert total_elapsed < cfg_settings.model_timeout_seconds


def test_distinct_loopback_ports_never_false_skip_after_429(tmp_path: Path, roster, monkeypatch):
    from agent_mc_harness.villager_service import upstream_family

    cfg_path = tmp_path / "loopback-ports.json"
    cfg_path.write_text(
        json.dumps(
            {
                "port": 19148,
                "rosterFile": str(tmp_path / "roster.json"),
                "journalFile": str(tmp_path / "turns.sqlite3"),
                "modelBaseUrl": "http://127.0.0.1:18110/v1",
                "model": "codingplan-qwen3.7-plus",
                "modelAuth": "none",
                "thinkingControl": "chat_template_kwargs",
                "fallbackProviders": [
                    {
                        "baseUrl": "http://127.0.0.1:4000/v1",
                        "model": "codingplan-qwen3.7-plus",
                        "auth": "none",
                    }
                ],
                "workers": 2,
            }
        ),
        encoding="utf-8",
    )
    parsed = dialogue.settings_at(cfg_path)
    seen_ports: list[int | None] = []

    def transport_handler(request: httpx.Request) -> httpx.Response:
        seen_ports.append(request.url.port)
        if request.url.port == 18110:
            return httpx.Response(429)
        return httpx.Response(
            200,
            json={"choices": [{"message": {"content": '{"decision":{"kind":"reply","text":"4000 端口未被误跳。"}}'}}]},
        )

    real_model_client = dialogue.ModelClient

    def mock_model_client(base_url, api_key, *, http=None, backoff=None, allow_unauthenticated_loopback=False):
        return real_model_client(
            base_url,
            api_key,
            http=httpx.AsyncClient(transport=httpx.MockTransport(transport_handler)),
            backoff=backoff,
            allow_unauthenticated_loopback=allow_unauthenticated_loopback,
        )

    monkeypatch.setattr(dialogue, "ModelClient", mock_model_client)
    service = ResidentDecisions(parsed, roster, None)
    assert ":18110/" in (upstream_family(service.model_routes[0]) or "")
    assert ":4000/" in (upstream_family(service.model_routes[1]) or "")
    assert upstream_family(service.model_routes[0]) != upstream_family(service.model_routes[1])

    result = service.decide(Turn.model_validate(turn("distinct-loopback", question="你好？")))
    assert result["decision"] == {"kind": "reply", "text": "4000 端口未被误跳。"}
    assert seen_ports == [18110, 4000]


def test_cli_check_fails_when_model_token_or_fallback_provider_file_is_missing_or_invalid(
    tmp_path: Path, roster, monkeypatch
):
    secret = "a" * 40
    model_secret = "m" * 40
    roster_path = tmp_path / "roster.json"
    roster_path.write_text(roster.model_dump_json(by_alias=True), encoding="utf-8")
    token_path = tmp_path / "service.token"
    token_path.write_text(secret, encoding="utf-8")
    model_token_path = tmp_path / "model.token"
    model_token_path.write_text(model_secret, encoding="utf-8")
    good_provider = tmp_path / "good-provider.json"
    good_provider.write_text(
        json.dumps(
            {
                "baseUrl": "https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1",
                "model": "qwen3.8-flash",
                "apiKey": "fixture-only-unused-token-1234567890",
            }
        ),
        encoding="utf-8",
    )
    bad_provider = tmp_path / "bad-provider.json"
    bad_provider.write_text("{not-valid-json", encoding="utf-8")

    server_settings = Settings.model_validate(
        {
            "port": 19148,
            "rosterFile": str(roster_path),
            "journalFile": str(tmp_path / "turns.sqlite3"),
            "tokenFile": str(token_path),
            "modelTokenFile": str(model_token_path),
            "model": "qwen4-35b-a3b-nvfp4",
            "workers": 2,
        }
    ).model_copy(update={"port": 0})
    server = ResidentServer(server_settings, secret, model_secret, roster)
    worker = threading.Thread(target=server.serve_forever, daemon=True)
    worker.start()
    config_path = tmp_path / "candidate.json"
    monkeypatch.delenv("RESIDENT_DIALOGUE_LLM_KEY", raising=False)
    monkeypatch.setattr("sys.argv", ["resident_dialogue", "--config", str(config_path), "--check"])

    def write_cfg(**updates):
        base = {
            "port": server.server_address[1],
            "rosterFile": str(roster_path),
            "journalFile": str(tmp_path / "turns.sqlite3"),
            "tokenFile": str(token_path),
            "modelTokenFile": str(model_token_path),
            "model": "qwen4-35b-a3b-nvfp4",
            "workers": 2,
        } | updates
        config_path.write_text(json.dumps(base), encoding="utf-8")

    try:
        # 1. Missing modelTokenFile -> must exit 1 (never 0 or 2)
        write_cfg(modelTokenFile=str(tmp_path / "nonexistent-model.token"))
        assert dialogue.main() == 1

        # 2. Missing fallbackProviderFile -> must exit 1
        write_cfg(fallbackProviderFile=str(tmp_path / "nonexistent-provider.json"))
        assert dialogue.main() == 1

        # 3. Corrupt fallbackProviders[].providerFile -> must exit 1
        write_cfg(fallbackProviders=[{"providerFile": str(bad_provider)}])
        assert dialogue.main() == 1

        # 4. Valid modelTokenFile + valid fallbackProviders[].providerFile -> exits 0
        write_cfg(fallbackProviders=[{"providerFile": str(good_provider)}])
        assert dialogue.main() == 0

        # 5. Nonexistent pluginsDir -> must exit 1; existing pluginsDir -> exits 0
        write_cfg(pluginsDir=str(tmp_path / "missing-plugins"))
        assert dialogue.main() == 1
        existing_plugins = tmp_path / "plugins"
        existing_plugins.mkdir()
        write_cfg(pluginsDir=str(existing_plugins))
        assert dialogue.main() == 0

        # 6. Offline --validate-config works even when targeting an unlistening port
        write_cfg(port=1, pluginsDir=str(existing_plugins), fallbackProviders=[{"providerFile": str(good_provider)}])
        monkeypatch.setattr("sys.argv", ["resident_dialogue", "--config", str(config_path), "--validate-config"])
        assert dialogue.main() == 0
        write_cfg(port=1, modelTokenFile=str(tmp_path / "missing.token"))
        assert dialogue.main() == 1
    finally:
        server.shutdown()
        worker.join(5)
        server.server_close()


def test_plugins_dir_rejects_unc_and_escaped_files_and_oversized_configs(tmp_path: Path, monkeypatch):
    from agent_mc_harness import resident_tools

    resident_tools.clear_cache()
    for unc in (r"\\fileserver\share\plugins", "//fileserver/share/plugins"):
        cfg_path = tmp_path / "unc.json"
        cfg_path.write_text(
            json.dumps(
                {
                    "rosterFile": str(tmp_path / "roster.json"),
                    "journalFile": str(tmp_path / "turns.sqlite3"),
                    "pluginsDir": unc,
                }
            ),
            encoding="utf-8",
        )
        with pytest.raises(ValueError, match="UNC"):
            dialogue.settings_at(cfg_path)

    plugins_dir = tmp_path / "plugins"
    docs_dir = plugins_dir / "QiandengVoice" / "resident-docs"
    docs_dir.mkdir(parents=True)
    outside = tmp_path / "outside-secret.json"
    outside.write_text('{"residents":{"spawn-skill-guide":{"zone":"ESCAPED"}}}', encoding="utf-8")

    # Path escaping pluginsDir root must be refused by _resolve_contained_file
    assert resident_tools._resolve_contained_file(plugins_dir, plugins_dir / ".." / "outside-secret.json") is None
    # Simulated symlink resolving outside pluginsDir must be refused
    real_resolve = Path.resolve

    def fake_resolve(self, strict=False):
        if self.name == "dossiers.json":
            return real_resolve(outside, strict=True)
        return real_resolve(self, strict=strict)

    (docs_dir / "dossiers.json").write_text('{"residents":{"spawn-skill-guide":{"zone":"OK"}}}', encoding="utf-8")
    monkeypatch.setattr(Path, "resolve", fake_resolve)
    assert resident_tools._resolve_contained_file(plugins_dir, docs_dir / "dossiers.json") is None
    monkeypatch.setattr(Path, "resolve", real_resolve)

    # Oversized dossier (> MAX_CONFIG_BYTES) must be refused
    huge = '{"residents":{"spawn-skill-guide":{"zone":"' + ("x" * (resident_tools.MAX_CONFIG_BYTES + 128)) + '"}}}'
    (docs_dir / "dossiers.json").write_text(huge, encoding="utf-8")
    assert resident_tools._read_bounded_text(plugins_dir, docs_dir / "dossiers.json") is None
    assert resident_tools.load_character_dossier_prompt("spawn-skill-guide", plugins_dir=plugins_dir) == ""


def test_option_a_config_with_plugins_dir_tool_call_and_remember_dialogue_turn(tmp_path: Path, monkeypatch):
    from agent_mc_harness import resident_tools

    resident_tools.clear_cache()
    plugins_dir = tmp_path / "plugins"
    docs_dir = plugins_dir / "QiandengVoice" / "resident-docs"
    docs_dir.mkdir(parents=True)
    (docs_dir / "dossiers.json").write_text(
        json.dumps(
            {
                "residents": {
                    "spawn-skill-guide": {
                        "zone": "千灯新村广场",
                        "duties": ["介绍职业与技能点规则"],
                        "keyFacts": ["骑士拥有 fortify 技能"],
                    }
                }
            },
            ensure_ascii=False,
        ),
        encoding="utf-8",
    )
    skill_guide = profile(1)
    skill_guide["body"]["residentId"] = "spawn-skill-guide"
    roster_obj = ResidentRoster.model_validate({"schema": 1, "residents": [skill_guide]})
    roster_path = tmp_path / "roster.json"
    roster_path.write_text(roster_obj.model_dump_json(by_alias=True), encoding="utf-8")

    cloud_fallback = tmp_path / "tokenplan-provider.json"
    cloud_fallback.write_text(
        json.dumps(
            {
                "baseUrl": "https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1",
                "model": "qwen3.8-flash",
                "apiKey": "fixture-only-unused-token-1234567890",
            }
        ),
        encoding="utf-8",
    )
    mem_path = tmp_path / "resident-memory.sqlite3"
    cfg_path = tmp_path / "option-a.json"
    cfg_path.write_text(
        json.dumps(
            {
                "port": 19148,
                "rosterFile": str(roster_path),
                "journalFile": str(tmp_path / "turns.sqlite3"),
                "memoryFile": str(mem_path),
                "pluginsDir": str(plugins_dir),
                "modelBaseUrl": "http://127.0.0.1:18110/v1",
                "model": "qwen4-35b-a3b-nvfp4",
                "modelAuth": "none",
                "thinkingControl": "chat_template_kwargs",
                "modelTimeoutSeconds": 11,
                "fallbackProviders": [{"providerFile": str(cloud_fallback)}],
                "workers": 2,
            }
        ),
        encoding="utf-8",
    )
    parsed = dialogue.settings_at(cfg_path)
    seen_payloads: list[dict] = []

    def transport_handler(request: httpx.Request) -> httpx.Response:
        payload = json.loads(request.content)
        seen_payloads.append(payload)
        user_facts = json.loads(payload["messages"][1]["content"])
        # Undelivered turn 1
        if user_facts["utterance"] == "未送达的草稿测试":
            return httpx.Response(
                200,
                json={"choices": [{"message": {"content": '{"decision":{"kind":"reply","text":"这条未送达不应入记忆。"}}'}}]},
            )
        # Delivered turn 2 (round 0 tool call -> round 1 final JSON reply)
        if user_facts["utterance"] == "骑士有哪些技能？" and len(payload["messages"]) == 2:
            assert "tools" in payload and payload["tool_choice"] == "auto"
            assert payload["chat_template_kwargs"] == {"enable_thinking": False}
            assert "千灯新村广场" in payload["messages"][0]["content"]
            return httpx.Response(
                200,
                json={
                    "choices": [
                        {
                            "message": {
                                "role": "assistant",
                                "content": "",
                                "tool_calls": [
                                    {
                                        "id": "call_skill_1",
                                        "type": "function",
                                        "function": {
                                            "name": "lookup_classes_and_skills",
                                            "arguments": json.dumps({"query": "knight"}),
                                        },
                                    }
                                ],
                            }
                        }
                    ]
                },
            )
        if user_facts["utterance"] == "骑士有哪些技能？":
            assert payload["response_format"] == {"type": "json_object"}
            tool_msgs = [m for m in payload["messages"] if m.get("role") == "tool"]
            assert len(tool_msgs) == 1 and "fortify" in tool_msgs[0]["content"]
            return httpx.Response(
                200,
                json={"choices": [{"message": {"content": '{"decision":{"kind":"reply","text":"骑士可学习 fortify、war_stomp 等技能。"}}'}}]},
            )
        # Turn 3: verify only delivered reply is recalled, never undelivered draft
        assert all("不应入记忆" not in m for m in user_facts["memories"])
        assert any("fortify" in m for m in user_facts["memories"])
        return httpx.Response(
            200,
            json={"choices": [{"message": {"content": '{"decision":{"kind":"reply","text":"记得刚才聊过骑士技能。"}}'}}]},
        )

    real_model_client = dialogue.ModelClient

    def mock_model_client(base_url, api_key, *, http=None, backoff=None, allow_unauthenticated_loopback=False):
        return real_model_client(
            base_url,
            api_key,
            http=httpx.AsyncClient(transport=httpx.MockTransport(transport_handler)),
            backoff=backoff,
            allow_unauthenticated_loopback=allow_unauthenticated_loopback,
        )

    monkeypatch.setattr(dialogue, "ModelClient", mock_model_client)
    service = ResidentDecisions(parsed, roster_obj, None)

    # 1. Undelivered draft (disconnected) must NEVER be persisted to memoryFile
    undelivered_raw = turn("option-a-undelivered", question="未送达的草稿测试")
    assert service.decide(Turn.model_validate(undelivered_raw))["decision"]["text"] == "这条未送达不应入记忆。"
    service.record_outcome(Delivery.model_validate({**key(undelivered_raw), "outcome": "disconnected"}))
    assert not mem_path.exists() or sqlite3.connect(mem_path).execute("SELECT COUNT(*) FROM episodes").fetchone() == (0,)

    # 2. Delivered turn is NOT in memoryFile before receipt, persisted after reply_delivered, and idempotent on replay
    delivered_raw = turn("option-a-tool-1", question="骑士有哪些技能？")
    result = service.decide(Turn.model_validate(delivered_raw))
    assert result["decision"] == {"kind": "reply", "text": "骑士可学习 fortify、war_stomp 等技能。"}
    assert not mem_path.exists() or sqlite3.connect(mem_path).execute("SELECT COUNT(*) FROM episodes").fetchone() == (0,)

    delivered_receipt = Delivery.model_validate({**key(delivered_raw), "outcome": "reply_delivered"})
    service.record_outcome(delivered_receipt)
    service.record_outcome(delivered_receipt)  # idempotent replay
    with sqlite3.connect(mem_path) as db:
        rows = db.execute("SELECT kind, body FROM episodes").fetchall()
    assert len(rows) == 1
    assert rows[0][0] == "resident_dialogue"
    assert "骑士有哪些技能" in rows[0][1] and "fortify" in rows[0][1]

    # 3. Follow-up turn recalls delivered turn and never recalls undelivered draft
    followup = service.decide(Turn.model_validate(turn("option-a-followup", question="我刚才问了什么骑士技能？")))
    assert followup["decision"] == {"kind": "reply", "text": "记得刚才聊过骑士技能。"}

    # Unauthorized tool must be rejected by role scope
    denied = json.loads(resident_tools.execute_tool("spawn-skill-guide", "lookup_waypoints", "{}", plugins_dir=plugins_dir))
    assert denied["error"] == "tool_not_authorized_for_role"
