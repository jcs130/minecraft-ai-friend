import asyncio
import json
import sqlite3
import threading
import time

import httpx
import pytest
from pydantic import ValidationError

from agent_mc_harness.npc import ModelClient
from agent_mc_harness.villager_service import (
    DECIDE,
    HEALTH,
    MODEL,
    Observation,
    Profile,
    Reply,
    Server,
    ServiceError,
    Settings,
    VillagerTurnBody,
    choose,
)

RESIDENT = "10000000-0000-0000-0000-000000000018"
SPEAKER = "10000000-0000-0000-0000-000000000019"
KEY = "isolated-service-key-for-villager-qa-only"


def data():
    return {
        "schemaVersion": 1, "residentId": "qinghe", "bodyUuid": RESIDENT, "eventId": "voice:original-event",
        "speakerUuid": SPEAKER, "channel": "voice", "persona": "住在村边的村民。",
        "scene": {"name": "青禾", "profession": "minecraft:farmer", "world": "minecraft:overworld", "observedAt": round(time.time() * 1000),
                  "gameTime": 120, "sleeping": False, "hostilesNearby": 0, "openCommissions": [{"title": "夜巡", "objective": "击败僵尸"}]},
        "utterance": "青禾，还有委托吗？", "conciseMemory": [{"player": "我刚刚回来。", "villager": "欢迎回来。"}],
    }


def worksite_data():
    event = data()
    event["scene"].update(world="qiandengji:folkways_settlement", worksites={
        "farm": [{"plot": 1, "soil": "farmland", "moisture": 7,
                  "crop": {"id": "minecraft:wheat", "age": 3, "maxAge": 7}}],
        "furnace": {"lit": False, "cooking": False},
    })
    event["utterance"] = "农地还用浇水吗？炉里在炼什么？"
    return event


def test_folkways_worksite_observations_reach_the_model_without_invented_activity(monkeypatch):
    event = worksite_data()
    seen = []

    def respond(call):
        payload = json.loads(call.content)
        assert "湿度满值是 7" in payload["messages"][0]["content"]
        assert "lit=false 表示炉已熄灭" in payload["messages"][0]["content"]
        facts = json.loads(payload["messages"][1]["content"])
        assert facts["scene"]["worksites"] == event["scene"]["worksites"]
        seen.append(facts)
        return httpx.Response(200, json={"choices": [{"message": {"content": json.dumps({
            "decision": {"kind": "reply", "text": "这格土是满湿的，炉子此刻熄着。"},
        })}}]})

    async def fixture(_self, profile, request):
        async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as transport:
            client = ModelClient("http://127.0.0.1:4000/v1", KEY, http=transport)
            return await choose(client, profile, request, 2)

    settings = Settings.model_validate({"profiles": [{"residentId": "qinghe", "bodyUuid": RESIDENT}]}).model_copy(update={"port": 0})
    with Server(settings, KEY, KEY) as server:
        monkeypatch.setattr(type(server.decisions), "evaluate", fixture)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            with httpx.Client(base_url=f"http://127.0.0.1:{server.server_port}", trust_env=False) as client:
                response = client.post(DECIDE, headers={"Authorization": "Bearer " + KEY}, json=event)
                assert response.status_code == 200
                assert response.json() == {
                    "schemaVersion": 1, "eventId": event["eventId"],
                    "decision": {"kind": "reply", "text": "这格土是满湿的，炉子此刻熄着。"},
                }
        finally:
            server.shutdown()
            thread.join(timeout=4)
    assert len(seen) == 1


@pytest.mark.parametrize("world,worksites", [
    ("minecraft:overworld", {"furnace": {"lit": False}}),
    ("qiandengji:folkways_settlement", {"farm": [{"plot": 1, "soil": "farmland", "moisture": 8}]}),
    ("qiandengji:folkways_settlement", {"furnace": {"lit": False, "smeltingMaterial": "minecraft:raw_iron"}}),
    ("qiandengji:folkways_settlement", {"furnace": {"lit": True, "cooking": True, "itemCount": 32}}),
    ("qiandengji:folkways_settlement", {"farm": [{"plot": 1, "soil": "other"}, {"plot": 1, "soil": "other"}]}),
])
def test_only_consistent_public_worksite_facts_are_accepted(world, worksites):
    event = data()
    event["scene"].update(world=world, worksites=worksites)
    with pytest.raises(ValidationError):
        Observation.model_validate(event)
    assert Observation.model_validate(data()).scene.worksites is None


@pytest.mark.parametrize("channel", ["voice", "chat", "private"])
def test_runtime_read_observation_and_private_delivery_memory(channel):
    request = Observation.model_validate(data() | {"channel": channel})
    profile = Settings.model_validate({"profiles": [{"residentId": "qinghe", "bodyUuid": RESIDENT, "persona": "只认登记的人设。"}]}).profiles[0]

    def respond(call):
        assert call.url.path == "/v1/chat/completions"
        assert call.headers["Authorization"] == "Bearer " + KEY
        payload = json.loads(call.content)
        assert payload["model"] == MODEL
        assert payload["response_format"] == {"type": "json_object"}
        assert "只认登记的人设" in payload["messages"][0]["content"] and "住在村边" not in payload["messages"][0]["content"]
        context = json.loads(payload["messages"][1]["content"])
        assert context["channel"] == channel
        assert ("正在与你私聊" in payload["messages"][0]["content"]) == (channel == "private")
        assert context["recent"] == data()["conciseMemory"]
        assert context["scene"]["openCommissions"][0]["title"] == "夜巡"
        assert RESIDENT not in call.content.decode() and SPEAKER not in call.content.decode()
        reply = {"decision": {"kind": "reply", "text": "能从我的委托板上接夜巡。"}}
        return httpx.Response(200, json={"choices": [{"message": {"content": json.dumps(reply)}}]})

    async def run():
        async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as transport:
            client = ModelClient("http://127.0.0.1:4000/v1", KEY, http=transport)
            result = await choose(client, profile, request, 2)
            assert result == Reply(kind="reply", text="能从我的委托板上接夜巡。")

    asyncio.run(run())


def test_villager_memory_scope_keeps_character_and_conversation_owner_after_body_rebind():
    original = Profile.model_validate({"residentId": "qinghe", "bodyUuid": RESIDENT, "characterId": RESIDENT})
    new_body = "10000000-0000-0000-0000-000000000020"
    new_listener = "10000000-0000-0000-0000-000000000021"
    rebound = original.model_copy(update={"body_uuid": new_body})

    before = VillagerTurnBody(Observation.model_validate(data()), original).identity()
    after = VillagerTurnBody(Observation.model_validate(data() | {"bodyUuid": new_body}), rebound).identity()
    another_listener = VillagerTurnBody(
        Observation.model_validate(data() | {"bodyUuid": new_body, "speakerUuid": new_listener}), rebound,
    ).identity()

    assert before.body_id != after.body_id and before.group_id() == after.group_id()
    assert another_listener.group_id() != after.group_id()
    with pytest.raises(ServiceError, match="resident_identity_mismatch"):
        VillagerTurnBody(Observation.model_validate(data()), rebound)


def test_completed_commission_memory_survives_body_and_dimension_change_without_storing_chat(tmp_path):
    original = Profile.model_validate({"residentId": "qinghe", "bodyUuid": RESIDENT, "characterId": RESIDENT})
    rebound = original.model_copy(update={"body_uuid": "10000000-0000-0000-0000-000000000020"})
    path = tmp_path / "villager-memory.sqlite"
    asked = []

    def model(request):
        payload = json.loads(request.content)
        asked.append(json.loads(payload["messages"][1]["content"]))
        return httpx.Response(200, json={"choices": [{"message": {"content": '{"decision":{"kind":"continue"}}'}}]})

    async def run():
        async with httpx.AsyncClient(transport=httpx.MockTransport(model)) as transport:
            client = ModelClient("http://127.0.0.1:4000/v1", KEY, http=transport)
            original_observation = data() | {"completedCommissions": ["vq_fixture", "vq_fixture"], "utterance": "我的委托完成了？这句不进档。"}
            await choose(client, original, Observation.model_validate(original_observation), 2, memory_file=str(path))
            await choose(client, original, Observation.model_validate(original_observation), 2, memory_file=str(path))
            new_observation = data() | {"bodyUuid": rebound.body_uuid, "scene": data()["scene"] | {"world": "minecraft:the_nether"}}
            await choose(client, rebound, Observation.model_validate(new_observation), 2, memory_file=str(path))
            private_other = new_observation | {"speakerUuid": "10000000-0000-0000-0000-000000000021"}
            await choose(client, rebound, Observation.model_validate(private_other), 2, memory_file=str(path))

    asyncio.run(run())
    assert "vq_fixture" in asked[0]["memories"][0] and asked[2]["memories"] == asked[0]["memories"]
    assert asked[3]["memories"] == []
    with sqlite3.connect(path) as db:
        rows = db.execute("SELECT kind, body FROM episodes").fetchall()
    assert rows == [("quest_completed", "这名玩家已完成你发布的公会委托 vq_fixture。")]


@pytest.mark.parametrize("reply", [
    '{"decision":{"kind":"reply","text":"/op 玩家"}}',
    '{"decision":{"kind":"reply","text":"你好","command":"/give"}}',
    '{"decision":{"kind":"reward","text":"完成了"}}',
    '{"decision":{"kind":"reply","text":"一","text":"二"}}',
    '{"decision":{"kind":"continue"}}',
])
def test_no_effect_from_untyped_or_unsafe_model_output(reply):
    config = Settings.model_validate({"profiles": [{"residentId": "qinghe", "bodyUuid": RESIDENT}]})

    def respond(_request):
        return httpx.Response(200, json={"choices": [{"message": {"content": reply}}]})

    async def run():
        async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as transport:
            result = await choose(ModelClient("http://127.0.0.1:4000/v1", KEY, http=transport), config.profiles[0],
                                  Observation.model_validate(data()), 2)
            assert result.kind == "continue"

    asyncio.run(run())


def test_actual_http_ingress_identity_freshness_and_replay(monkeypatch):
    calls = []

    async def fixture(_self, profile, request):
        calls.append((profile.body_uuid, request.speaker_uuid))
        return Reply(kind="reply", text="你好。")

    settings = Settings.model_validate({"profiles": [{"residentId": "qinghe", "bodyUuid": RESIDENT}]}).model_copy(update={"port": 0})
    with Server(settings, KEY, KEY) as server:
        monkeypatch.setattr(type(server.decisions), "evaluate", fixture)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            event = data()
            with httpx.Client(base_url=f"http://127.0.0.1:{server.server_port}", trust_env=False) as client:
                assert client.get(HEALTH).status_code == 401
                auth = {"Authorization": "Bearer " + KEY}
                assert client.get(HEALTH, headers=auth).json()["runtime"] == "agent_mc_harness"
                assert client.post(DECIDE, headers=auth, json={**event, "bodyUuid": SPEAKER}).status_code == 403
                assert client.post(DECIDE, headers=auth, json={**event, "commands": ["/op ..."]}).status_code == 422
                stale = {**event, "scene": {**event["scene"], "observedAt": event["scene"]["observedAt"] - 30000}}
                assert client.post(DECIDE, headers=auth, json=stale).status_code == 422
                res = client.post(DECIDE, headers=auth, json=event)
                assert res.json() == {"schemaVersion": 1, "eventId": event["eventId"], "decision": {"kind": "reply", "text": "你好。"}}
                replay = client.post(DECIDE, headers=auth, json=event)
                assert replay.json()["decision"] == {"kind": "continue"}
                assert client.post(DECIDE, headers=auth, json={**event, "utterance": "改变原文"}).status_code == 409
                assert client.post(DECIDE, headers=auth, json={**event, "eventId": "too_soon"}).status_code == 429
                assert calls == [(RESIDENT, SPEAKER)]
        finally:
            server.shutdown()
            thread.join(timeout=4)


def test_villager_settings_custom_model_thinking_control_and_failover(tmp_path, monkeypatch):
    import agent_mc_harness.villager_service as vs

    cfg_path = tmp_path / "villager-config.json"
    cfg_path.write_text(
        json.dumps(
            {
                "profiles": [{"residentId": "qinghe", "bodyUuid": RESIDENT}],
                "modelBaseUrl": "http://127.0.0.1:4000/v1",
                "modelName": "qwen4-35b-a3b-nvfp4",
                "thinkingControl": "chat_template_kwargs",
                "fallbackModels": ["tokenplan/qwen3.8-flash"],
                "modelTimeoutSeconds": 11,
            }
        ),
        encoding="utf-8",
    )
    settings = vs.settings_at(cfg_path)
    assert settings.model == "qwen4-35b-a3b-nvfp4"
    assert settings.fallback_models == ["tokenplan/qwen3.8-flash"]

    seen_payloads: list[dict] = []

    def transport_handler(call: httpx.Request) -> httpx.Response:
        payload = json.loads(call.content)
        seen_payloads.append(payload)
        if payload["model"] == "qwen4-35b-a3b-nvfp4":
            return httpx.Response(429)
        return httpx.Response(
            200,
            json={
                "choices": [
                    {"message": {"content": '```json\n{"decision":{"kind":"reply","text":"委托板就在广场边。"}}\n```'}}
                ]
            },
        )

    real_model_client = vs.ModelClient

    def mock_model_client(base_url, api_key, *, http=None, backoff=None, allow_unauthenticated_loopback=False):
        return real_model_client(
            base_url,
            api_key,
            http=httpx.AsyncClient(transport=httpx.MockTransport(transport_handler)),
            backoff=backoff,
            allow_unauthenticated_loopback=allow_unauthenticated_loopback,
        )

    monkeypatch.setattr(vs, "ModelClient", mock_model_client)
    decisions = vs.Decisions(settings, KEY)
    result = asyncio.run(decisions.evaluate(settings.profiles[0], Observation.model_validate(data())))
    assert result == Reply(kind="reply", text="委托板就在广场边。")
    assert [p["model"] for p in seen_payloads] == ["qwen4-35b-a3b-nvfp4", "tokenplan/qwen3.8-flash"]
    # Primary uses chat_template_kwargs only; fallback does NOT inherit chat_template_kwargs
    assert seen_payloads[0]["chat_template_kwargs"] == {"enable_thinking": False}
    assert "enable_thinking" not in seen_payloads[0]
    assert seen_payloads[1]["enable_thinking"] is False
    assert "chat_template_kwargs" not in seen_payloads[1]


def test_unified_deadline_bounds_hanging_memory_recall_and_preserves_model_budget(monkeypatch):
    import agent_mc_harness.villager_service as vs

    async def hanging_memory(_path, _identity, _request, *, timeout=3.0):
        await asyncio.sleep(5.0)
        return ["should never finish"]

    monkeypatch.setattr(vs, "village_memory", hanging_memory)
    profile = Profile.model_validate({"residentId": "qinghe", "bodyUuid": RESIDENT})
    called = []

    def respond(_call):
        called.append(True)
        return httpx.Response(200, json={"choices": [{"message": {"content": '{"decision":{"kind":"reply","text":"记忆超时后仍按时回复。"}}'}}]})

    async def run():
        async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as transport:
            client = ModelClient("http://127.0.0.1:4000/v1", KEY, http=transport)
            started = time.monotonic()
            result = await choose(client, profile, Observation.model_validate(data()), 1.0)
            return result, time.monotonic() - started

    result, elapsed = asyncio.run(run())
    assert result == Reply(kind="reply", text="记忆超时后仍按时回复。")
    assert called == [True]
    assert elapsed < 1.0


def test_real_sqlite_write_lock_on_village_memory_degrades_within_budget_without_blocking_model(tmp_path, caplog):
    from agent_mc_harness.memory.local import LocalMemory

    mem_path = tmp_path / "locked-memory.sqlite3"
    # Pre-initialize the real episodes table via LocalMemory so the lock hits INSERT/query directly.
    init_mem = LocalMemory(mem_path)
    asyncio.run(init_mem.close())

    lock_acquired = threading.Event()
    release_lock = threading.Event()

    def hold_exclusive_lock():
        with sqlite3.connect(mem_path, isolation_level=None) as locker:
            locker.execute("BEGIN IMMEDIATE")
            lock_acquired.set()
            release_lock.wait(10)
            locker.execute("COMMIT")

    holder = threading.Thread(target=hold_exclusive_lock, daemon=True)
    holder.start()
    assert lock_acquired.wait(4)

    profile = Profile.model_validate({"residentId": "qinghe", "bodyUuid": RESIDENT})
    asked: list[dict] = []

    def respond(call):
        asked.append(json.loads(json.loads(call.content)["messages"][1]["content"]))
        return httpx.Response(200, json={"choices": [{"message": {"content": '{"decision":{"kind":"reply","text":"记忆库锁定时已快速降级回复。"}}'}}]})

    async def run_locked():
        async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as transport:
            client = ModelClient("http://127.0.0.1:4000/v1", KEY, http=transport)
            event = Observation.model_validate(data() | {"completedCommissions": ["vq_lock_check"]})
            return await choose(client, profile, event, 1.0, memory_file=str(mem_path))

    async def run_unlocked():
        async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as transport:
            client = ModelClient("http://127.0.0.1:4000/v1", KEY, http=transport)
            event = Observation.model_validate(
                data() | {"eventId": "voice:after-unlock", "completedCommissions": ["vq_after_unlock"], "utterance": "vq_after_unlock 完成了吗？"}
            )
            return await choose(client, profile, event, 2.0, memory_file=str(mem_path))

    with caplog.at_level("WARNING"):
        started_outer = time.monotonic()
        try:
            locked_result = asyncio.run(run_locked())
        finally:
            release_lock.set()
            holder.join(4)
        elapsed_outer = time.monotonic() - started_outer

        # Subsequent normal memory write/recall after lock release must succeed with zero ProgrammingError.
        unlocked_result = asyncio.run(run_unlocked())

    assert locked_result == Reply(kind="reply", text="记忆库锁定时已快速降级回复。")
    assert unlocked_result == Reply(kind="reply", text="记忆库锁定时已快速降级回复。")
    assert elapsed_outer < 1.0
    assert "ProgrammingError" not in caplog.text
    assert asked[0]["memories"] == []
    assert any("vq_after_unlock" in fact for fact in asked[1]["memories"])


def test_remember_dialogue_turn_is_idempotent_and_degrades_under_lock(tmp_path):
    from agent_mc_harness.memory.local import LocalMemory
    from agent_mc_harness.villager_service import remember_dialogue_turn

    mem_path = tmp_path / "turn-memory.sqlite3"
    init_mem = LocalMemory(mem_path)
    asyncio.run(init_mem.close())
    profile = Profile.model_validate({"residentId": "qinghe", "bodyUuid": RESIDENT})
    obs = Observation.model_validate(data())
    identity = VillagerTurnBody(obs, profile).identity()

    # 1. Idempotent by event_id
    asyncio.run(remember_dialogue_turn(str(mem_path), identity, "evt-1", "有委托吗？", "记得按时来领委托。", obs.scene.observed_at, timeout=1.0))
    asyncio.run(remember_dialogue_turn(str(mem_path), identity, "evt-1", "有委托吗？", "记得按时来领委托。", obs.scene.observed_at, timeout=1.0))
    with sqlite3.connect(mem_path) as db:
        assert db.execute("SELECT COUNT(*) FROM episodes WHERE kind='resident_dialogue'").fetchone() == (1,)

    # 2. Under active write lock, remember_dialogue_turn fails fast within bounded timeout without raising
    lock_acquired = threading.Event()
    release_lock = threading.Event()

    def hold_lock():
        with sqlite3.connect(mem_path, isolation_level=None) as locker:
            locker.execute("BEGIN IMMEDIATE")
            lock_acquired.set()
            release_lock.wait(10)
            locker.execute("COMMIT")

    holder = threading.Thread(target=hold_lock, daemon=True)
    holder.start()
    assert lock_acquired.wait(4)
    started = time.monotonic()
    try:
        asyncio.run(remember_dialogue_turn(str(mem_path), identity, "evt-2", "锁测试", "锁测试回复", obs.scene.observed_at, timeout=0.25))
    finally:
        release_lock.set()
        holder.join(4)
    assert time.monotonic() - started < 0.9


def test_slow_tool_does_not_stall_asyncio_run_and_fallback_re_evaluates_use_tools(monkeypatch):
    import agent_mc_harness.villager_service as vs

    # 1. Slow synchronous tool (5s sleep) must be cancelled by daemon pool without blocking asyncio.run() teardown
    def slow_tool(*_args, **_kwargs):
        time.sleep(5.0)
        return '{"ok":true}'

    monkeypatch.setattr(vs, "execute_tool", slow_tool)
    monkeypatch.setattr(vs, "load_character_dossier_prompt", lambda *a, **kw: "")
    profile = Profile.model_validate({"residentId": "qinghe", "bodyUuid": RESIDENT})
    rounds: list[dict] = []

    def respond_slow_tool(call: httpx.Request) -> httpx.Response:
        payload = json.loads(call.content)
        rounds.append(payload)
        if len(rounds) == 1:
            return httpx.Response(
                200,
                json={
                    "choices": [
                        {
                            "message": {
                                "role": "assistant",
                                "content": "",
                                "tool_calls": [
                                    {"id": "tc_slow", "type": "function", "function": {"name": "lookup_waypoints", "arguments": "{}"}}
                                ],
                            }
                        }
                    ]
                },
            )
        tool_msgs = [m for m in payload["messages"] if m.get("role") == "tool"]
        assert tool_msgs and "tool_unavailable" in tool_msgs[0]["content"]
        return httpx.Response(200, json={"choices": [{"message": {"content": '{"decision":{"kind":"reply","text":"工具超时后已按时答复。"}}'}}]})

    async def run_slow_tool():
        async with httpx.AsyncClient(transport=httpx.MockTransport(respond_slow_tool)) as transport:
            client = ModelClient("http://127.0.0.1:4000/v1", KEY, http=transport)
            return await choose(client, profile, Observation.model_validate(data()), 5.0, enable_tools=True)

    started = time.monotonic()
    res = asyncio.run(run_slow_tool())
    elapsed_outer = time.monotonic() - started
    assert res == Reply(kind="reply", text="工具超时后已按时答复。")
    # Outer asyncio.run() must return immediately after tool_cap (~1.0s), NOT wait 5.0s for the background thread.
    assert elapsed_outer < 2.5

    # 2. When primary stalls and leaves < 4.0s for fallback, fallback attempt must re-evaluate use_tools -> False
    fb_payloads: list[dict] = []

    async def primary_stall(_call: httpx.Request) -> httpx.Response:
        await asyncio.sleep(5.0)
        return httpx.Response(200, json={})

    def fallback_direct(call: httpx.Request) -> httpx.Response:
        payload = json.loads(call.content)
        fb_payloads.append(payload)
        return httpx.Response(200, json={"choices": [{"message": {"content": '{"decision":{"kind":"reply","text":"兜底直出 JSON。"}}'}}]})

    async def run_re_eval():
        p_route = vs.ModelRoute(base_url="http://127.0.0.1:4000/v1", model="primary-m", api_key=KEY, label="primary")
        f_route = vs.ModelRoute(base_url="http://127.0.0.1:4000/v1", model="fallback-m", api_key=KEY, label="fallback-1")
        async with (
            httpx.AsyncClient(transport=httpx.MockTransport(primary_stall)) as t1,
            httpx.AsyncClient(transport=httpx.MockTransport(fallback_direct)) as t2,
        ):
            c1 = ModelClient(p_route.base_url, KEY, http=t1)
            c2 = ModelClient(f_route.base_url, KEY, http=t2)
            # Total timeout 4.5s: primary starts with >=4.0s (tools on, capped at ~2.5s), leaving ~2.0s (<4.0s) for fallback -> tools OFF.
            return await choose(
                c1,
                profile,
                Observation.model_validate(data()),
                4.5,
                enable_tools=True,
                primary_route=p_route,
                fallback_clients=[(f_route, c2)],
            )

    assert asyncio.run(run_re_eval()) == Reply(kind="reply", text="兜底直出 JSON。")
    assert len(fb_payloads) == 1
    assert "tools" not in fb_payloads[0]
    assert fb_payloads[0]["response_format"] == {"type": "json_object"}
