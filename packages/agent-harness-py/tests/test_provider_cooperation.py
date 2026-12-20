import asyncio
import json
from types import SimpleNamespace
from uuid import uuid4

import httpx
import pytest

from agent_mc_harness.body import adventure
from agent_mc_harness.guide_feedback import companion_trial_answer, merchant_supply_answer
from agent_mc_harness.npc import ModelClient
from agent_mc_harness.qwenpaw_decisions import PawDecisions, ProviderBackoff, RateLimitDecisionError, retry_delay
from agent_mc_harness.resident_dialogue import ResidentDecisions, ResidentRoster, Settings, Turn
from agent_mc_harness.resident_protocol import social_receipt
from test_resident_dialogue import profile, turn
from test_qwenpaw_decisions import config, completed_reset, completed_plan, MESSAGES
from test_server_npc import role


def test_provider_retry_after_shared_single_probe_and_recovery():
    async def run():
        clock, calls = [0], []
        gate = ProviderBackoff(lambda: clock[0])
        def handler(req):
            calls.append(req.url.path)
            if len(calls) == 1:
                return httpx.Response(429, headers={"Retry-After": "90"})
            return httpx.Response(200, json={"ok": True})
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as http:
            def client():
                return ModelClient("https://example.test", "fake", http=http, backoff=gate)
            with pytest.raises(httpx.HTTPStatusError):
                await client().request("/chat/completions", {}, 1)
            clock[0] = 89
            with pytest.raises(RateLimitDecisionError):
                await client().request("/chat/completions", {}, 1)
            assert len(calls) == 1
            clock[0] = 90
            assert gate.enter()
            with pytest.raises(RateLimitDecisionError):
                gate.enter()
            gate.finish(True)  # cancelled probe
            clock[0] = 120
            assert (await client().request("/chat/completions", {}, 1))["ok"]
            assert gate.failures == 0 and len(calls) == 2
    asyncio.run(run())


def test_quota_window_ignores_late_success_and_caps_exponential_delay():
    gate = ProviderBackoff(lambda: 10)
    gate.finish(False, limited=True)
    gate.finish(False, success=True)
    assert gate.until == 40
    for _ in range(1100):
        gate.finish(False, limited=True)
    assert gate.until == 310
    assert retry_delay("not-a-date") == 0
    assert retry_delay("Sun, 06 Nov 1994 08:49:37 GMT") == 0


@pytest.mark.parametrize("stream_error", [True, False])
def test_paw_throttling_skips_even_clear_then_recovers(tmp_path, stream_error):
    async def run():
        actor = role(body_kind="maid", character_id=uuid4())
        now, calls = [0], []
        def handle(req):
            prompt = json.loads(req.content)["input"][0]["content"][0]["text"]
            calls.append(prompt == "/clear")
            if len(calls) == 2:
                if stream_error:
                    return httpx.Response(200, text='data: {"type":"error","error":"allocated quota exceeded"}\n')
                return httpx.Response(429, headers={"Retry-After":"120"})
            return httpx.Response(200, text=completed_reset() if prompt == "/clear" else completed_plan())
        async with httpx.AsyncClient(transport=httpx.MockTransport(handle)) as http:
            paw = PawDecisions(config(tmp_path,[actor]), "test", http=http, clock=lambda: now[0])
            for _ in range(2):
                with pytest.raises(RuntimeError) as failure:
                    await paw.request(actor, MESSAGES, 1)
                assert isinstance(failure.value.__cause__, RateLimitDecisionError)
            assert calls == [True,False]
            assert paw.retry_after_seconds() == (30 if stream_error else 120)
            now[0] = 121
            assert (await paw.request(actor, MESSAGES, 1))["choices"]
            assert paw.consecutive_rate_limits == 0
    asyncio.run(run())


@pytest.mark.parametrize("text", ["向导，结伴练习怎么做？", "结伴练习要两人同过第2层，我从第1层开场，先集合。", "结伴练习要几个人"])
def test_commission_advice_does_not_claim_an_invite(text):
    result = companion_trial_answer(text, ("向导",))
    assert "两位" in result and "第2层" in result and "个人试炼奖励箱" in result and "等队友确认" in result
    assert "已邀请" not in result


@pytest.mark.parametrize("text", ["别人，结伴练习怎么做", "结伴练习你愿意组队吗", "结伴练习帮我开场", "结伴练习完成了吗", "取消组队"])
def test_commission_never_takes_partner_consent_or_progress(text):
    assert companion_trial_answer(text) is None


@pytest.mark.parametrize("text", ["补给商，我身上口粮没了，有面包或熟肉可以买一份吗？", "请问，卖面包吗？", "熟肉多少钱"])
def test_supply_merchant_explains_actual_trade_without_model(tmp_path, monkeypatch, text):
    import agent_mc_harness.resident_dialogue as dialogue
    monkeypatch.setattr(dialogue, "ModelClient", lambda *a, **kw: pytest.fail("no model needed"))
    data = profile(1)
    data["body"]["residentId"] = "village_supply_merchant"
    settings = Settings(rosterFile=str(tmp_path/"roster.json"), journalFile=str(tmp_path/"turns.sqlite"), workers=2, port=19148)
    roster = ResidentRoster.model_validate({"schema":1, "residents":[data]})
    decisions = ResidentDecisions(settings, roster, "test")
    request = Turn.model_validate(turn("food-check",question=text))
    reply = decisions.decide(request)["decision"]
    assert reply["kind"] == "reply" and "交易界面" in reply["text"] and "核对" in reply["text"]
    assert "已购买" not in reply["text"] and "有货" not in reply["text"]
    assert merchant_supply_answer("another",text) is None


@pytest.mark.parametrize("text", ["帮我付款买面包", "我买到面包了吗？", "给我面包然后帮我开场", "取消交易", "补给商在哪"])
def test_no_inferred_trade(text):
    assert merchant_supply_answer("village_supply_merchant", text) is None


@pytest.mark.parametrize("state", ["submitted","unavailable","not_registered","connection_changed", None, "invented"])
def test_private_receipt_requires_original_request_and_never_implies_client_ack(state):
    req = dict(id=str(uuid4()), channel="private", speakerId=str(uuid4()), maidId=str(uuid4()))
    msg = "qd:npc-private-reply:" + req["id"]
    result = dict(req, status="answered", replyMode="text", messageId=msg, captionRecipients=1,
                  privatePacket=state, hearingVerified=True, text="must not leak")
    out = social_receipt(req, result)
    assert out["privatePacket"] == ("unknown" if state in (None,"invented") else state)
    assert out["clientReceipt"] == "unverified" and not out["hearingVerified"] and "text" not in out
    assert not social_receipt(req, dict(result, speakerId=str(uuid4())))
    for delta in [dict(messageId=msg+"x"), dict(captionRecipients=0), dict(replyMode="speech"), dict(status="failed")]:
        assert "privatePacket" not in social_receipt(req, dict(result, **delta))


def test_no_inferred_cooperation_from_stale_roster_or_misleading_caption(monkeypatch):
    monkeypatch.setattr(adventure,"time",lambda:500)
    def record(data,at,**extra):
        return dict(at=at,records=[dict(type="MC_RPG",value=data)],**extra)
    roster=record(dict(phase="awaiting_teammates",inParty=True,memberCount=1,selfUuid="A",leaderUuid="A"),490)
    invite=record(dict(type="party",success=True,message="已向 Peer 发送邀请，"),480,peer="Peer",effect="confirmed")
    def check(roster, invite):
        return adventure.public_outing(roster, invite, {}, {}, {}, "Peer", SimpleNamespace(life_state="alive",position={"x":5}))
    out=check(roster,invite)
    assert out["partnerAttendance"] == "unconfirmed"
    assert out["invitationEvidence"] == dict(dispatch="confirmed",sentAt=480,rosterAt=490,partnerResponse="unverified")
    assert check(dict(roster,at=472),invite) is None
    assert check(roster,dict(invite,peer="Other")) is None
    assert check(roster,dict(invite,effect="dispatched")) is None


@pytest.mark.parametrize("matched", [True, False])
def test_partner_message_needs_current_party_and_does_not_imply_acceptance(tmp_path, monkeypatch, matched):
    import time
    from agent_mc_harness.journal import ActionJournal
    from agent_mc_harness.npc import NpcHost
    from agent_mc_harness.runtime import PlanContext
    from simbody import SimBody

    actor = role(adventure_partner="Peer", allowed_tools=["body:native:adventure_query", "body:native:adventure_action", "body:native:survey"])
    journal = ActionJournal(tmp_path / "party.sqlite")
    body = SimBody()
    host = NpcHost(actor, body, None, None, journal)
    now = time.time()
    own = str(actor.body_id)
    roster = {"at": now, "records": [{"type": "MC_RPG", "value": {
        "type": "party", "partyId": "current", "inParty": True, "phase":"active",
        "members": [{"name":"Peer", "online":True}]}}]}
    monkeypatch.setattr(journal, "last_adventure", lambda uid, kind: roster if kind == "party" else {})
    notice = {"at": int(now*1000), "eventId":"e1", "partyId":"current" if matched else "old", "text":"请稍等"}
    body.party_message = notice
    host.checked_party_event = notice["eventId"]
    host.next_roster_check = time.monotonic()+60
    context = PlanContext()
    try:
        observed, _, action = host._party_turn(own, context)
        assert action is None
        evidence = context.party_context["partnerEvidence"]
        assert evidence["membership"] == "observed" and evidence["rosterAt"] == now
        assert evidence["partyMessage"] == ("observed" if matched else "unverified")
        assert ("message" in context.party_context) is matched
        assert (observed is not None) is matched
        assert "text" not in evidence and "accepted" not in evidence
    finally:
        host.unsubscribe()
        journal.close()


@pytest.mark.parametrize("limit", [10, 20, 40, 90])
def test_guide_uses_whole_sentences_within_voice_budget(limit):
    text = companion_trial_answer("结伴练习怎么做", limit=limit)
    assert len(text) <= limit and text.endswith("。") and "第2层" in text
    if limit >= 40:
        assert "队友确认" in text and "个人试炼奖励箱" in text
