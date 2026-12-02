import asyncio
import json
import sqlite3
from contextlib import closing
from threading import Event
from uuid import uuid4

import pytest

from agent_mc_harness import npc_service
from agent_mc_harness.models import ActionReceipt, BodyAction
from test_server_npc import role


@pytest.mark.parametrize("outcome", ["completed", "unknown"])
def test_shutdown_publishes_final_actor_and_original_receipt_state(tmp_path, monkeypatch, run, outcome):
    body = uuid4()
    resident = role(id="resident", body_kind="maid", character_id=body, body_id=body,
                    allowed_tools=["body:observe"])
    request = "shutdown_original_request"
    state = tmp_path / "state"
    pause = tmp_path / "pause"
    roles = tmp_path / "roles.json"
    roles.write_text(json.dumps({"schema": 1, "roles": [resident.model_dump(mode="json")]}), encoding="utf-8")
    token = tmp_path / "token"
    token.write_text("offline", encoding="utf-8")
    provider = tmp_path / "provider.json"
    provider.write_text('{"baseUrl":"http://127.0.0.1:1/v1","apiKey":"offline"}', encoding="utf-8")
    config = tmp_path / "service.json"
    config.write_text(json.dumps({
        "schema": 1, "serverId": "synthetic-stop",
        "stateDirectory": str(state), "rolesFile": str(roles), "pauseFile": str(pause),
        "providers": {"tokenplan": str(provider)},
        "bodies": {"resident": {"controllerId": str(uuid4()), "endpoint": "http://127.0.0.1:1/maid-body",
                                "tokenFile": str(token)}},
    }), encoding="utf-8")

    async def scenario():
        started, finish = asyncio.Event(), asyncio.Event()
        actor_done = Event()
        loop = asyncio.get_running_loop()
        original_publish = npc_service.StatusFile.publish
        stale_samples = []
        journals = []

        async def actor(host):
            journals.append(host.journal)
            # Real body teardown below is local because this synthetic actor never opened its bridge.
            host.body._set_state("ready", "synthetic actor running")
            host.journal.begin(str(body), BodyAction(verb="move", request_id=request))
            asyncio.current_task().add_done_callback(lambda task: actor_done.set())
            started.set()
            await finish.wait()
            host.journal.settle(str(body), ActionReceipt(
                request_id=request, verb="move", status=outcome, terminal=outcome == "completed",
            ))

        def publish(status_file, sample):
            if sample["pausing"] and sample["roles"][0]["running"]:
                stale_samples.append(sample["roles"][0]["unknownRequests"])
                loop.call_soon_threadsafe(finish.set)
                assert actor_done.wait(5), "the original actor must finish inside the publication"
            return original_publish(status_file, sample)

        monkeypatch.setattr(npc_service.NpcHost, "run", actor)
        monkeypatch.setattr(npc_service.StatusFile, "publish", publish)
        service = asyncio.create_task(npc_service.serve(config))
        try:
            await asyncio.wait_for(started.wait(), 5)
            pause.touch()
            await asyncio.wait_for(service, 10)
        finally:
            service.cancel()
            await asyncio.gather(service, return_exceptions=True)

        assert stale_samples == [1]
        assert journals[0].closed
        final = json.loads((state / "health.json").read_text(encoding="utf-8"))
        assert final["pausing"] is True
        row = final["roles"][0]
        assert row["bodyId"] == str(body) and row["running"] is False
        assert row["health"]["lifecycle"] == "destroyed" and row["health"]["connected"] is False
        assert row["unknownRequests"] == (1 if outcome == "unknown" else 0)
        database = (state / resident.id / "actions.sqlite3").as_uri()
        with closing(sqlite3.connect(database + "?mode=ro", uri=True)) as journal:
            persisted = journal.execute("SELECT id, receipt FROM dispatch").fetchall()
        assert len(persisted) == 1 and persisted[0][0] == request
        receipt = ActionReceipt.model_validate_json(persisted[0][1])
        assert receipt.status == outcome and receipt.retry_allowed is False

    run(scenario())


@pytest.mark.parametrize("close_mode", ["slow", "raises"])
def test_failed_resident_retirement_keeps_other_residents_and_health_running(tmp_path, monkeypatch, run, close_mode):
    identities = []
    for name in ("first", "second", "third"):
        identity = uuid4()
        identities.append(role(id=name, name=name, body_kind="maid", character_id=identity,
                               body_id=identity, allowed_tools=["body:observe"]))

    def write(name, data):
        target = tmp_path / name
        target.write_text(json.dumps(data), encoding="utf-8")
        return str(target)

    token = tmp_path / "token"
    token.write_text("offline", encoding="utf-8")
    path = write("service.json", {
        "schema": 1, "serverId": "isolated-shutdown",
        "stateDirectory": str(tmp_path / "state"),
        "rolesFile": write("roles.json", {"schema": 1, "roles": [r.model_dump(mode="json") for r in identities]}),
        "providers": {"tokenplan": write("provider.json", {"baseUrl": "http://127.0.0.1:1/v1", "apiKey": "offline"})},
        "bodies": {r.id: {"controllerId": str(uuid4()), "endpoint": "http://127.0.0.1:1/maid-body",
                          "tokenFile": str(token)} for r in identities},
    })

    async def scenario():
        close_started, allow_close = asyncio.Event(), asyncio.Event()
        completed_initial_step = asyncio.Event()
        started = []
        healthy_steps = {"second": 0, "third": 0}
        original_close = npc_service.NpcHost.close
        original_sleep = asyncio.sleep

        async def faster_sleep(seconds):
            await original_sleep(.003 if seconds == 2 else seconds)

        async def actor(host):
            started.append(host.role.id)
            if host.role.id == "first":
                await completed_initial_step.wait()
                raise ConnectionError("fixture_actor_disconnect")
            while True:
                healthy_steps[host.role.id] += 1
                await original_sleep(.001)

        async def close(host):
            if host.role.id == "first":
                close_started.set()
                if close_mode == "raises":
                    raise OSError("fixture_cleanup_error")
                await allow_close.wait()
            await original_close(host)

        def publish_health(self, status):
            states.append({r["id"]: r for r in status["roles"]})

        states = []
        monkeypatch.setattr(asyncio, "sleep", faster_sleep)
        monkeypatch.setattr(npc_service.NpcHost, "run", actor)
        monkeypatch.setattr(npc_service.NpcHost, "close", close)
        monkeypatch.setattr(npc_service.StatusFile, "publish", publish_health)
        service = asyncio.create_task(npc_service.serve(path))
        try:
            async with asyncio.timeout(4):
                while len(started) != 3 or not states:
                    if service.done():
                        service.result()
                    await original_sleep(.005)
                completed_initial_step.set()
                await close_started.wait()
                before = len(states)
                steps_before = dict(healthy_steps)
                while len(states) <= before + 2:
                    assert not service.done(), "cleanup of one resident stopped the other two"
                    await original_sleep(.005)
            status = states[-1]
            assert status["second"]["running"] and status["third"]["running"]
            assert not status["first"]["running"]
            assert status["first"]["unknownRequests"] == 0
            assert all(healthy_steps[actor_id] > count for actor_id, count in steps_before.items())
            if close_mode == "raises":
                assert status["first"]["error"] == "close_OSError"
                assert status["first"]["controlMode"] == "close_failed"
            else:
                assert status["first"]["controlMode"] == "closing"
            assert started.count("first") == 1
        finally:
            allow_close.set()
            service.cancel()
            await asyncio.gather(service, return_exceptions=True)

    run(scenario())
