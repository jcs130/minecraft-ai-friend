"""Synthetic native observations and model responses; no game or real player is impersonated."""
import asyncio
import hashlib
import json
from datetime import timedelta
from uuid import UUID, uuid4

import httpx
import pytest
from simbody import SimBody

from agent_mc_harness.guide_roles import parse_guide_roster
from agent_mc_harness.journal import ActionJournal
from agent_mc_harness.models import ActionReceipt, ActionSupport, BodyAction, BodySnapshot, Capabilities, LifecycleCaps, NativeAction
from agent_mc_harness.npc import (
    DANGER_GOAL,
    IDLE_GOAL,
    ModelClient,
    NpcHost,
    NpcPlanner,
    canonical_guide_speech,
    companion_check_in,
    guide_fairy_opportunity,
    recent_companion_result,
)
from agent_mc_harness.resident_protocol import speech_receipt
from agent_mc_harness.runtime import Intent, PlanContext


def guide_context():
    owner, maid = uuid4(), uuid4()
    row = {'ownerId': str(owner), 'maidId': str(maid), 'name': '测试伙伴', 'confirmed': True}
    role = next(iter(parse_guide_roster({'protocol': 'qiandengji-maid-body/v1', 'guides': [row]},
                                     'synthetic-server', {'model': 'fixture'}).values()))
    raw = {'nativeGuardDelegated': True, 'canMove': True, 'passenger': False, 'sitting': False,
           'homeMode': False, 'taskId': 'touhou_little_maid:idle', 'ownerDistance': 3,
           'companion': {'enabled': False, 'state': 'disabled'},
           'follow': {'active': True, 'temporaryWait': False},
           'guideCompanion': {'source': 'native_player_guide', 'ownerId': str(owner), 'maidId': str(maid),
                              'ready': True, 'following': True, 'guardDelegated': True, 'state': 'following_ready'}}
    caps = Capabilities(kind='maid', transport='fixture', actions={'chat': ActionSupport(native='speak')},
                        perception='poll', lifecycle=LifecycleCaps(spawn='attach', reconnect=True, destroy='detach'),
                        native_actions=[NativeAction(name='guard')])
    context = PlanContext(capabilities=caps, snapshot=BodySnapshot(life_state='alive', position={'x': 0, 'y': 70, 'z': 0},
                                                                 dimension='minecraft:overworld', raw=raw))
    return role, context


def test_bound_guide_can_check_in_without_pretending_original_brain_is_enabled():
    role, context = guide_context()
    assert 'conversation' not in context.snapshot.raw
    assert companion_check_in(role, context) == ('minecraft:overworld', (0, 70, 0))
    assert context.snapshot.raw['companion'] == {'enabled': False, 'state': 'disabled'}


@pytest.mark.parametrize(('field', 'value'), [('ownerId', str(uuid4())), ('maidId', str(uuid4())),
                                             ('source', 'world_text'), ('ready', False), ('following', False),
                                             ('guardDelegated', False)])
def test_guide_identity_and_native_state_remain_required(field, value):
    role, context = guide_context()
    context.snapshot.raw['guideCompanion'][field] = value
    assert companion_check_in(role, context) is None


@pytest.mark.parametrize('field', ['passenger', 'sitting', 'homeMode'])
def test_guide_check_in_does_not_override_posture(field):
    role, context = guide_context()
    context.snapshot.raw[field] = True
    assert companion_check_in(role, context) is None


def test_old_or_distant_guide_observation_does_not_grant_speech():
    role, context = guide_context()
    context.snapshot.sampled_at -= timedelta(seconds=6)
    assert companion_check_in(role, context) is None
    role, context = guide_context()
    context.snapshot.raw['ownerDistance'] = 8.1
    assert companion_check_in(role, context) is None


def model(answer):
    def respond(request):
        payload = json.loads(request.content)
        facts = json.loads(payload['messages'][1]['content'])
        result = answer(payload, facts)
        return httpx.Response(200, json={'choices': [{'message': {'content': json.dumps(result, ensure_ascii=False)}}]})
    return ModelClient('http://127.0.0.1:4000/v1', 'synthetic-only',
                       http=httpx.AsyncClient(transport=httpx.MockTransport(respond)))


def caption(intent, context, *, request='synthetic-caption', status='completed', recipients=1, terminal=True):
    intent.action_receipts[request] = {'verb': 'chat', 'status': status, 'terminal': terminal}
    intent.state = 'completed' if terminal else 'paused'
    context.communication_receipts = [{'requestId': request, 'status': status, 'captionRecipients': recipients}]


def test_empty_inference_does_not_consume_opportunity_and_exact_caption_commits_it():
    async def run():
        role, context = guide_context()
        answers = iter([{'steps': []}, {'steps': [{'tool': 'body:chat', 'args': {'text': '这边的路牌可以先看看。'}}]}])
        client = model(lambda payload, facts: next(answers))
        planner = NpcPlanner(role, client)
        planner.next_companion_check_in = 0
        try:
            first = Intent(id='empty', agent=role.id, goal=IDLE_GOAL)
            assert await planner(first, context) == []
            assert planner.companion_anchor is None and planner.pending_companion_check_in is None
            assert planner.next_companion_check_in == 0
            planner.next_companion_attempt = 0
            second = Intent(id='candidate', agent=role.id, goal=IDLE_GOAL)
            assert (await planner(second, context))[0].tool == 'body:chat'
            assert planner.companion_anchor is None  # A plan is not delivery.
            caption(second, context, status='unknown', recipients=0, terminal=False)
            planner._settle_companion_check_in(context, 100)
            assert planner.companion_anchor is None and planner.pending_companion_check_in is not None
            caption(second, context)
            context.communication_receipts[0]['requestId'] = 'unrelated'
            planner._settle_companion_check_in(context, 100)
            assert planner.companion_anchor is None
            caption(second, context)
            planner._settle_companion_check_in(context, 100)
            assert planner.companion_anchor == ('minecraft:overworld', (0, 70, 0))
            assert planner.next_companion_check_in == 280
            assert planner.pending_companion_check_in is None
        finally:
            await client.close()
    asyncio.run(run())


@pytest.mark.parametrize(('status', 'recipients'), [('failed', 0), ('completed', 0)])
def test_failed_or_zero_recipient_caption_is_not_committed_or_replayed(status, recipients):
    async def run():
        role, context = guide_context()
        text = '路口有个路牌，我们可以先看看。'
        client = model(lambda payload, facts: {'steps': [{'tool': 'body:chat', 'args': {'text': text}}]})
        planner = NpcPlanner(role, client)
        planner.next_companion_check_in = 0
        try:
            intent = Intent(id='original-plan', agent=role.id, goal=IDLE_GOAL)
            assert await planner(intent, context)
            caption(intent, context, status=status, recipients=recipients)
            planner._settle_companion_check_in(context, 100)
            assert planner.companion_anchor is None
            planner.next_companion_attempt = 0
            assert await planner(Intent(id='fresh-review', agent=role.id, goal=IDLE_GOAL), context) == []
            assert len(intent.action_receipts) == 1  # No second body write or forged success.
        finally:
            await client.close()
    asyncio.run(run())


def test_model_failure_keeps_unconsumed_opportunity_with_bounded_retry():
    async def run():
        role, context = guide_context()
        def fail(request):
            raise httpx.ReadTimeout('synthetic inference timeout', request=request)
        client = ModelClient('http://127.0.0.1:4000/v1', 'synthetic-only',
                             http=httpx.AsyncClient(transport=httpx.MockTransport(fail)))
        planner = NpcPlanner(role, client)
        planner.next_companion_check_in = 0
        try:
            with pytest.raises(httpx.ReadTimeout):
                await planner(Intent(id='timeout', agent=role.id, goal=IDLE_GOAL), context)
            assert planner.companion_anchor is None and planner.pending_companion_check_in is None
            assert planner.next_companion_check_in == 0 and planner.next_companion_attempt > 0
        finally:
            await client.close()
    asyncio.run(run())


def visible_listener(context):
    context.snapshot.raw.pop('guideCompanion')
    context.snapshot.raw['nearbyPlayers'] = [{'name': 'SyntheticVisitor', 'uuid': str(uuid4()),
                                             'dimension': 'minecraft:overworld', 'position': {'x': 2, 'y': 70, 'z': 0}}]
    # These are native eligibility observations, not a fabricated real-player chat event.


def test_ordinary_provider_can_offer_fresh_nearby_caption_without_voice_listener():
    async def run():
        role, context = guide_context()
        visible_listener(context)
        context.snapshot.raw['speech'] = {'state': 'skipped', 'reason': 'no_connected_voice_listener'}
        client = model(lambda payload, facts: {'steps': [{'tool': 'body:chat', 'args': {'text': '这边的路口挺开阔。'}}]})
        try:
            planner = NpcPlanner(role, client)
            assert planner.resident_turns is None
            assert (await planner(Intent(id='nearby', agent=role.id, goal=IDLE_GOAL), context))[0].tool == 'body:chat'
            assert context.recheck_nearby_speech is True
            assert context.recent_companion_speech == []  # An attempt is not a claimed delivery.
            assert await planner(Intent(id='same-optional-caption-not-replayed', agent=role.id, goal=IDLE_GOAL), context) == []
            context.recent_companion_speech = ['这边的路口挺开阔！']
            assert await planner(Intent(id='duplicate', agent=role.id, goal=IDLE_GOAL), context) == []
            context.recent_companion_speech = []
            context.snapshot.raw['nearbyPlayers'] = []
            assert await planner(Intent(id='no-eligible-listener', agent=role.id, goal=IDLE_GOAL), context) == []
        finally:
            await client.close()
    asyncio.run(run())


@pytest.mark.parametrize('field', ['sitting', 'passenger', 'homeMode'])
def test_new_ordinary_provider_greeting_preserves_manual_posture(field):
    async def run():
        role, context = guide_context()
        visible_listener(context)
        context.snapshot.raw[field] = True
        client = model(lambda payload, facts: {'steps': [{'tool': 'body:chat', 'args': {'text': '先看看路口。'}}]})
        try:
            assert await NpcPlanner(role, client)(Intent(id='paused', agent=role.id, goal=IDLE_GOAL), context) == []
        finally:
            await client.close()
    asyncio.run(run())


@pytest.mark.parametrize(('field', 'value'), [('sitting', True), ('passenger', True), ('homeMode', True),
                                             ('canMove', False), ('taskId', 'touhou_little_maid:fishing'),
                                             ('nativeGuardDelegated', False), (None, None)])
def test_ordinary_provider_rechecks_native_posture_after_inference(field, value, tmp_path):
    async def run():
        role, context = guide_context()
        visible_listener(context)
        raw = dict(context.snapshot.raw)

        class Maid(SimBody):
            async def snapshot(self):
                snapshot = await super().snapshot()
                snapshot.position = dict(context.snapshot.position)
                snapshot.raw = dict(raw)
                return snapshot

        body = Maid(body_id=str(role.body_id))
        await body.spawn()
        calls = []
        def answer(payload, facts):
            calls.append(facts)
            if field is not None:
                raw[field] = value  # Synthetic state changes while the model is deciding.
            return {'steps': [{'tool': 'body:chat', 'args': {'text': '这边的路口很开阔。'}}]}
        client = model(answer)
        journal = ActionJournal(tmp_path / 'synthetic-posture.sqlite3')
        host = NpcHost(role, body, NpcPlanner(role, client), None, journal)
        try:
            intent = Intent(id='fresh-nearby-caption', agent=role.id, goal=IDLE_GOAL, state='active')
            steps = await host._plan(intent, context)
            assert len(calls) == 1  # The ordinary provider's decision really ran.
            assert [step.tool for step in steps] == (['body:chat'] if field is None else [])
            assert body.acts == []  # A discarded caption is never sent and never replayed.
        finally:
            await host.close()
            await client.close()
    asyncio.run(run())


@pytest.mark.parametrize(('status', 'terminal', 'stamp'), [('unknown', False, True), ('accepted', False, True),
                                                         ('completed', False, True), ('completed', True, False)])
def test_unconfirmed_or_untimestamped_action_does_not_become_a_result_notice(status, terminal, stamp):
    _, context = guide_context()
    row = {'action': 'craft', 'requestId': 'original-work', 'status': status, 'terminal': terminal}
    if stamp:
        row['observedAt'] = context.snapshot.sampled_at.isoformat()
    context.body_results = [row]
    assert recent_companion_result(context, []) is None


def test_action_result_is_a_safe_speech_turn_and_is_not_consumed_before_delivery():
    async def run():
        role, context = guide_context()
        row = {'action': 'craft', 'requestId': 'original-work', 'status': 'completed', 'terminal': True,
               'observedAt': context.snapshot.sampled_at.isoformat(),
               'native': {'goalCompleted': True, 'observation': {'effectsApplied': True}}}
        context.body_results = [row]
        context.agenda = {'current': {'goal': '继续陪伴'}, 'upcoming': []}
        requests = []
        def answer(payload, facts):
            requests.append(facts)
            if facts.get('companionOpportunity') == 'action_result':
                assert facts['companionActionResult'] == row
                assert 'Do not retry it' in facts['goal']
            return {'steps': [{'tool': 'body:chat', 'args': {'text': '刚才的火把已经做好了。'}}]}
        client = model(answer)
        planner = NpcPlanner(role, client)
        planner.next_companion_check_in = 0
        try:
            original = Intent(id='result-note', agent=role.id, goal=IDLE_GOAL)
            assert (await planner(original, context))[0].tool == 'body:chat'
            assert requests[0]['companionOpportunity'] == 'action_result'
            assert planner.reported_companion_results == []
            caption(original, context)
            planner._settle_companion_check_in(context, 100)
            assert planner.reported_companion_results == [('original-work', 'completed')]
            assert recent_companion_result(context, planner.reported_companion_results) is None
            assert context.agenda['current']['goal'] == '继续陪伴'
            assert original.action_receipts.keys() == {'synthetic-caption'}  # Only one new speech, not the old craft.
        finally:
            await client.close()
    asyncio.run(run())


def test_old_receipts_and_mode_settings_do_not_trigger_completion_broadcasts():
    _, context = guide_context()
    past = context.snapshot.sampled_at - timedelta(minutes=16)
    for action, stamp in [('cast', past), ('guard', context.snapshot.sampled_at), ('follow', context.snapshot.sampled_at)]:
        context.body_results = [{'action': action, 'requestId': 'old-or-mode', 'status': 'completed', 'terminal': True,
                                 'observedAt': stamp.isoformat()}]
        assert recent_companion_result(context, []) is None


def test_unreviewed_tasks_are_not_advertised_as_executable():
    async def run():
        role, context = guide_context()
        context.snapshot.raw['guideCompanion']['ready'] = False
        context.capabilities.native_actions += [NativeAction(name='task'), NativeAction(name='tasks', read_only=True)]
        def answer(payload, facts):
            policy = payload['messages'][0]['content'].split('Only these tools: ', 1)[1]
            tools, _ = json.JSONDecoder().raw_decode(policy)
            assert 'body:native:task' not in tools and 'body:native:tasks' in tools
            return {'steps': []}
        client = model(answer)
        try:
            assert role.native_tasks == []
            assert await NpcPlanner(role, client)(Intent(id='catalogue', agent=role.id, goal=IDLE_GOAL), context) == []
        finally:
            await client.close()
    asyncio.run(run())


def test_native_first_guide_fairy_bypasses_routine_defer_and_speaks_once_per_stage():
    async def run():
        owner, maid = uuid4(), uuid4()
        row = {'ownerId': str(owner), 'maidId': str(maid), 'name': '小灯', 'confirmed': True}
        role = next(iter(parse_guide_roster(
            {'protocol': 'qiandengji-maid-body/v1', 'guides': [row]},
            'synthetic-server', {'model': 'fixture', 'autonomyMode': 'native_first', 'intervalSeconds': 30}).values()))
        raw = {'nativeGuardDelegated': True, 'canMove': True, 'passenger': False, 'sitting': False,
               'homeMode': False, 'taskId': 'touhou_little_maid:idle', 'ownerDistance': 3,
               'schedule': 'ALL', 'activity': 'idle', 'taskEnabled': True,
               'companion': {'enabled': False, 'state': 'disabled'},
               'follow': {'active': True, 'temporaryWait': False},
               'guideCompanion': {'source': 'native_player_guide', 'ownerId': str(owner), 'maidId': str(maid),
                                  'ready': True, 'following': True, 'guardDelegated': True, 'state': 'following_ready'},
               'ownerOnboarding': {'guideSignal': {'key': 'stage:first_hunt:0/2', 'priority': 'guide',
                                                   'summary': '当前主线初战试锋，去村庄练习塔击败2只怪'}}}
        caps = Capabilities(kind='maid', transport='fixture', actions={'chat': ActionSupport(native='speak')},
                            perception='poll', lifecycle=LifecycleCaps(spawn='attach', reconnect=True, destroy='detach'),
                            native_actions=[NativeAction(name='guard')])
        context = PlanContext(capabilities=caps,
                              snapshot=BodySnapshot(life_state='alive', position={'x': 0, 'y': 70, 'z': 0},
                                                    dimension='minecraft:overworld', raw=raw),
                              agenda={'current': {'goal': '陪主人冒险', 'startsAt': 100, 'endsAt': 9999999999}, 'upcoming': []},
                              companion_adventure={'state': 'idle', 'activeWithPartner': False, 'lastActivityEndedAt': 0,
                                                   'choices': [{'name': '练习塔', 'readCommand': '/mycli arena status'}]})
        seen_facts = []
        def answer(payload, facts):
            seen_facts.append(facts)
            return {'steps': [{'tool': 'body:chat', 'args': {'text': '前面的练习塔白天也能刷怪，我们一起去吧。'}}]}
        client = model(answer)
        planner = NpcPlanner(role, client)
        try:
            # First turn: native_first + active agenda + companionAdventure still fires guide_stage!
            first = Intent(id='stage-1', agent=role.id, goal=IDLE_GOAL)
            steps = await planner(first, context)
            assert [s.tool for s in steps] == ['body:chat']
            assert seen_facts[0]['companionOpportunity'] == 'guide_stage'
            assert seen_facts[0]['guideFairySignal']['key'] == 'stage:first_hunt:0/2'
            assert 'Guide Fairy' in seen_facts[0]['goal']
            assert planner.pending_guide_signal_key == 'stage:first_hunt:0/2'

            # Deliver caption receipt -> commits last_guide_signal_key and stays quiet on same signal
            caption(first, context, request='req-guide-1')
            planner._settle_companion_check_in(context, 200.0)
            assert planner.last_guide_signal_key == 'stage:first_hunt:0/2'
            assert planner.pending_guide_signal_key is None

            planner.next_companion_attempt = 0.0
            repeat = await planner(Intent(id='same-stage', agent=role.id, goal=IDLE_GOAL), context)
            assert repeat == []
            calls_after_first_review = len(seen_facts)
            repeat_deferred = await planner(Intent(id='same-stage-2', agent=role.id, goal=IDLE_GOAL), context)
            assert repeat_deferred == [] and len(seen_facts) == calls_after_first_review

            # Advance guideSignal to urgent low health -> bypasses 900s routine defer & speaks again
            raw['ownerOnboarding']['guideSignal'] = {'key': 'urgent:low_health', 'priority': 'urgent',
                                                     'summary': '生命值偏低，提醒吃背包食物或施放圣愈术'}
            planner.last_guide_signal_at = 0.0
            urgent_intent = Intent(id='urgent-1', agent=role.id, goal=IDLE_GOAL)
            urgent_steps = await planner(urgent_intent, context)
            assert [s.tool for s in urgent_steps] == ['body:chat']
            assert len(seen_facts) == calls_after_first_review + 1
            assert seen_facts[-1]['companionOpportunity'] == 'guide_urgent'
            assert seen_facts[-1]['guideFairySignal']['key'] == 'urgent:low_health'
        finally:
            await client.close()
    asyncio.run(run())


def test_guide_fairy_urgent_fires_in_combat_and_within_24_blocks():
    async def run():
        role, context = guide_context()
        role = role.model_copy(update={'autonomy_mode': 'native_first', 'interval_seconds': 30})
        raw = context.snapshot.raw
        raw['ownerDistance'] = 20
        raw['guideCompanion']['ready'] = False
        raw['resident'] = {'combat': {'targetId': 'mob-1'}}
        raw['ownerOnboarding'] = {'guideSignal': {'key': 'urgent:low_health', 'priority': 'urgent',
                                                  'summary': '生命值偏低，提醒先拉开距离回复'}}
        context.snapshot = context.snapshot.model_copy(update={
            'health': 20.0,
            'max_health': 20.0,
            'entities': [{'id': 'mob-1', 'hostile': True, 'distance': 3}],
        })
        assert guide_fairy_opportunity(role, context, urgent=False) is None
        assert guide_fairy_opportunity(role, context, urgent=True) == ('minecraft:overworld', (0, 70, 0))

        seen_facts = []
        client = model(lambda payload, facts: (seen_facts.append(facts),
                                              {'steps': [{'tool': 'body:chat', 'args': {'text': '血量危险啦，先拉开距离吃面包回血！'}}]})[1])
        planner = NpcPlanner(role, client)
        try:
            steps = await planner(Intent(id='combat-urgent', agent=role.id, goal=DANGER_GOAL), context)
            assert [s.tool for s in steps] == ['body:chat']
            assert seen_facts[0]['companionOpportunity'] == 'guide_urgent'
            assert seen_facts[0]['guideFairySignal']['key'] == 'urgent:low_health'
        finally:
            await client.close()
    asyncio.run(run())


def test_guide_fairy_owner_caption_required_and_bystander_only_does_not_consume():
    async def run():
        role, context = guide_context()
        owner_id = str(role.native_owner_id)
        bystander_id = str(uuid4())
        raw = context.snapshot.raw
        raw['ownerOnboarding'] = {'guideSignal': {'key': 'stage:act1:first_hunt', 'priority': 'guide',
                                                  'summary': '去练习塔击败2只怪'}}
        replies = iter([
            '前面练习塔白天就能挑战，我们一起去吧。',
            '主城东北方向就是练习塔，过去打两只怪！',
        ])
        client = model(lambda payload, facts: {'steps': [{'tool': 'body:chat', 'args': {'text': next(replies)}}]})
        planner = NpcPlanner(role, client)
        try:
            first = Intent(id='stage-bystander', agent=role.id, goal=IDLE_GOAL)
            steps = await planner(first, context)
            assert [s.tool for s in steps] == ['body:chat']
            assert planner.pending_guide_signal_key == 'stage:act1:first_hunt'

            first.action_receipts['req-bystander'] = {'verb': 'chat', 'status': 'completed', 'terminal': True}
            first.state = 'completed'
            receipt_obj = ActionReceipt(
                request_id='req-bystander',
                verb='chat',
                status='completed',
                terminal=True,
                data={'reply': {'data': {'operationId': 'req-bystander', 'observation': {
                    'deliveredPlayers': 1,
                    'deliveredPlayerUuids': [bystander_id],
                    'ownerCaptionDelivered': False,
                    'voice': {'state': 'skipped', 'reason': 'no_connected_voice_listener'},
                }}}},
            )
            parsed = speech_receipt(receipt_obj)
            assert parsed['hearingVerified'] is False
            assert parsed['ownerCaptionDelivered'] is False
            assert parsed['voice']['state'] == 'skipped'
            context.communication_receipts = [parsed]
            planner._settle_companion_check_in(context, 100.0)
            assert planner.last_guide_signal_key is None
            assert planner.pending_guide_signal_key is None

            planner.next_companion_attempt = 0.0
            retry = Intent(id='stage-owner', agent=role.id, goal=IDLE_GOAL)
            steps2 = await planner(retry, context)
            assert [s.tool for s in steps2] == ['body:chat']
            retry.action_receipts['req-owner'] = {'verb': 'chat', 'status': 'completed', 'terminal': True}
            retry.state = 'completed'
            expected_voice_id = 'r_' + str(UUID(bytes=hashlib.md5(b'req-owner').digest(), version=3))
            owner_receipt = speech_receipt(ActionReceipt(
                request_id='req-owner',
                verb='chat',
                status='completed',
                terminal=True,
                data={'reply': {'data': {'operationId': 'req-owner', 'observation': {
                    'deliveredPlayers': 1,
                    'deliveredPlayerUuids': [owner_id],
                    'ownerCaptionDelivered': True,
                    'voice': {'requestId': expected_voice_id, 'state': 'sent', 'reason': 'hearing_unverified'},
                }}}},
            ))
            context.communication_receipts = [owner_receipt]
            planner._settle_companion_check_in(context, 110.0)
            assert planner.last_guide_signal_key == 'stage:act1:first_hunt'
        finally:
            await client.close()
    asyncio.run(run())


def test_guide_fairy_recheck_drops_stale_health_prompt_after_recovery(tmp_path):
    async def run():
        role, context = guide_context()
        role = role.model_copy(update={'interval_seconds': 30})
        raw = json.loads(json.dumps(context.snapshot.raw))
        raw['ownerOnboarding'] = {'guideSignal': {'key': 'urgent:low_health', 'priority': 'urgent',
                                                  'summary': '生命值偏低'}}
        context.snapshot.raw = json.loads(json.dumps(raw))

        class _HealedBody(SimBody):
            async def snapshot(self):
                snap = await super().snapshot()
                snap.position = dict(context.snapshot.position)
                snap.raw = json.loads(json.dumps(raw))
                return snap

        body = _HealedBody(body_id=str(role.body_id))
        await body.spawn()
        def answer(payload, facts):
            # Owner heals while LLM inference is running -> stage signal replaces low_health
            raw['ownerOnboarding'] = {'guideSignal': {'key': 'stage:act1:first_hunt', 'priority': 'guide',
                                                      'summary': '去练习塔'}}
            return {'steps': [{'tool': 'body:chat', 'args': {'text': '血量危险啦，快吃面包回血！'}}]}

        client = model(answer)
        journal = ActionJournal(tmp_path / 'stale.db')
        host = NpcHost(role, body, NpcPlanner(role, client), None, journal)
        try:
            intent = Intent(id='stale-1', agent=role.id, goal=IDLE_GOAL, state='active')
            steps = await host._plan(intent, context)
            assert steps == []
            assert host.planner.pending_companion_check_in is None
            assert host.planner.last_guide_signal_key is None
            assert journal.guide_signal_state(str(role.body_id), 'urgent:low_health') is None
        finally:
            await client.close()
            journal.close()
    asyncio.run(run())


def test_guide_fairy_episode_persistence_recover_recur_and_escalation(tmp_path):
    async def run():
        role, context = guide_context()
        journal = ActionJournal(tmp_path / 'guide.db')
        body_id = str(role.body_id)
        try:
            raw = context.snapshot.raw
            raw['ownerOnboarding'] = {'guideSignal': {'key': 'urgent:low_health', 'priority': 'urgent', 'summary': '残血'}}
            client = model(lambda payload, facts: {'steps': [{'tool': 'body:chat', 'args': {'text': '血量偏低啦，先拉开距离补给！'}}]})

            # Deliver once -> persistent ledger remembers episode_active = 1 across planner restart
            p1 = NpcPlanner(role, client)
            i1 = Intent(id='u1', agent=role.id, goal=IDLE_GOAL)
            s1 = await p1(i1, context)
            assert len(s1) == 1
            caption(i1, context, request='req-u1')
            p1._settle_companion_check_in(context, 100.0)
            journal.mark_guide_signal_delivered(body_id, 'urgent:low_health', 'urgent', 1000.0)

            # New planner instance after restart while still low_health -> stays silent
            p2 = NpcPlanner(role, client)
            ctx_active = context.model_copy(update={'guide_signal_state': journal.guide_signal_state(body_id, 'urgent:low_health')})
            assert await p2(Intent(id='u2', agent=role.id, goal=IDLE_GOAL), ctx_active) == []

            # Escalation to downed -> new key, triggers immediately even without waiting
            raw['ownerOnboarding'] = {'guideSignal': {'key': 'urgent:downed', 'priority': 'urgent', 'summary': '倒地救援'}}
            ctx_down = context.model_copy(update={'guide_signal_state': journal.guide_signal_state(body_id, 'urgent:downed')})
            d1 = Intent(id='d1', agent=role.id, goal=IDLE_GOAL)
            assert len(await p2(d1, ctx_down)) == 1
            caption(d1, context, request='req-d1')
            p2._settle_companion_check_in(context, 110.0)

            # Recovery clears urgent episode -> later recurrence after cooldown triggers again
            journal.observe_guide_signal(body_id, 'stage:act1:first_hunt')
            journal.db.execute("UPDATE npc_guide_signals SET delivered_at=? WHERE body=? AND signal_key=?",
                               (10.0, body_id, 'urgent:low_health'))
            journal.db.commit()
            raw['ownerOnboarding'] = {'guideSignal': {'key': 'urgent:low_health', 'priority': 'urgent', 'summary': '再次残血'}}
            ctx_recur = context.model_copy(update={'guide_signal_state': journal.guide_signal_state(body_id, 'urgent:low_health')})
            p2.next_companion_attempt = 0.0
            assert len(await p2(Intent(id='u3', agent=role.id, goal=IDLE_GOAL), ctx_recur)) == 1
            await client.close()
        finally:
            journal.close()
    asyncio.run(run())


def test_guide_fairy_canonical_speech_sanitizes_jargon_and_truncation():
    clean = canonical_guide_speech('主人先 /mycli goto arena 再打开菜单', ('guide:starter_kit', 'guide', '去灯芽'))
    assert '/mycli' not in clean and len(clean) <= 40
    short = canonical_guide_speech('血量危险啦，先拉开距离，再吃背包里的面包或者回村找向导灯芽补给一下再回来战斗吧。')
    assert len(short) <= 40 and short.endswith(('。', '！', '？', '…'))


def test_guide_fairy_host_wakes_immediately_on_signal_edge_without_waiting_life_delay(tmp_path):
    async def run():
        role, context = guide_context()
        role = role.model_copy(update={'autonomy_mode': 'native_first', 'interval_seconds': 30})
        raw = json.loads(json.dumps(context.snapshot.raw))
        raw['ownerOnboarding'] = {'guideSignal': {'key': 'stage:act1:first_hunt', 'priority': 'guide', 'summary': '去练习塔'}}

        class _WakeBody(SimBody):
            async def snapshot(self):
                snap = await super().snapshot()
                snap.position = dict(context.snapshot.position)
                snap.raw = json.loads(json.dumps(raw))
                return snap

            def capabilities(self):
                return context.capabilities

            async def act(self, action):
                return ActionReceipt(
                    request_id=action.request_id,
                    verb=action.verb,
                    status='completed',
                    terminal=True,
                    data={'reply': {'data': {'operationId': action.request_id, 'observation': {
                        'deliveredPlayers': 1, 'ownerCaptionDelivered': True,
                    }}}},
                )

        body = _WakeBody(body_id=str(role.body_id))
        await body.spawn()
        orig_id = body.identity()
        body.identity = lambda: orig_id.model_copy(update={
            'owner_id': str(role.native_owner_id),
            'scope': orig_id.scope.model_copy(update={'character': str(role.character_id)}),
        })
        journal = ActionJournal(tmp_path / 'wake.db')
        seen_calls = []
        client = model(lambda payload, facts: (seen_calls.append(facts),
                                              {'steps': [{'tool': 'body:chat', 'args': {'text': '前面的练习塔白天也能刷怪，走吧！'}}]})[1])
        planner = NpcPlanner(role, client)
        host = NpcHost(role, body, planner, None, journal)
        host.runtime.start()
        host.next_plan = 9999999999.0  # Simulate 90-300s life_loop delay still far in the future
        try:
            task = asyncio.create_task(host._actor_loop(body.identity()))
            for _ in range(70):
                if seen_calls and journal.guide_signal_state(str(role.body_id), 'stage:act1:first_hunt') is not None:
                    break
                await asyncio.sleep(0.05)
            persisted = journal.guide_signal_state(str(role.body_id), 'stage:act1:first_hunt')
            await host.close()
            await asyncio.wait_for(task, timeout=2.0)
            assert len(seen_calls) == 1
            assert seen_calls[0]['companionOpportunity'] == 'guide_stage'
            assert persisted is not None
        finally:
            await client.close()
    asyncio.run(run())



def test_guide_current_answers_use_height_hazards_and_local_supply():
    from agent_mc_harness.guide_feedback import question_line, signal_line

    state = {
        'hasStarterKit': True,
        'campaignStageTitle': '初战试锋：击败 2 只敌对怪物',
        'campaignDirection': '东北方向约 58 格、上方约 23 格（需向上层或找阶梯/入口）',
        'campaignProgressCurrent': 1,
        'campaignProgressTarget': 2,
        'ownerState': {'period': '夜晚', 'armorPieces': 0, 'hasFoodInBag': False},
        'scene': {'areaName': '千灯主城', 'supplyHint': '找主城的补给商', 'nearestHostile': '僵尸(3格)'},
    }
    assert question_line(state, '伙伴，往哪走？') == '目标在东北约58格、上方约23格，跟光粒找路。'
    assert question_line({**state, 'campaignTargetLabel': '灯芽'}, '练习塔怎么走？') is None
    assert question_line({**state, 'campaignTargetLabel': '村庄练习塔入口'}, '练习塔怎么走？') == '目标在东北约58格、上方约23格，跟光粒找路。'
    assert '1/2' in question_line(state, '我现在该干嘛？')
    assert '僵尸(3格)' in question_line(state, '附近有什么怪？')
    assert '已经领过' in question_line(state, '新兵包在哪领？')
    assert signal_line(state, 'guide:starter_kit') is None
    assert '主城的补给商' in signal_line(state, 'urgent:hungry_no_food')
    assert '圣愈术' not in signal_line(state, 'urgent:low_health')
    assert '圣愈术' in signal_line({**state, 'ownerState': {'canCastSelfHeal': True}}, 'urgent:low_health')


def test_guide_uses_local_supply_and_real_guide_bearing_without_offering_items():
    from agent_mc_harness.guide_feedback import ground_model_reply, question_line

    state = {
        'hasStarterKit': True,
        'ownerState': {'hasFoodInBag': True},
        'scene': {'areaName': '村庄练习塔', 'supplyHint': '到试炼塔入口的共享补给箱',
                  'dengyaDirection': '西偏北方向约 10 格', 'dengyaLoaded': False},
        'campaignDirection': '东北方向约 400 格',
    }
    for question in ('伙伴，哪里能补给？', '到哪里可以补给？', '附近有补给吗？', '补给点在哪儿？'):
        assert question_line(state, question) == '要补给的话，到试炼塔入口的共享补给箱。'
    assert question_line(state, '能给我点面包吗？') == '我暂时不能分发物资。要补给的话，到试炼塔入口的共享补给箱。'
    assert question_line(state, '怎么找灯芽？') == '灯芽的登记位置在西偏北约10格。'
    assert ground_model_reply(state, '去找阿晴，我这有面包也能分你。') == '我暂时不能分发物资。要补给的话，到试炼塔入口的共享补给箱。'
    assert ground_model_reply(state, '我给你指路，先跟着光粒走。') == '我给你指路，先跟着光粒走。'


def test_guide_folkways_location_and_city_cart_do_not_reuse_the_old_spawn_scene():
    from agent_mc_harness.guide_feedback import ground_model_reply, question_line

    stale_scene = {
        "scene": {"areaName": "千灯新村"},
        "ownerState": {"worldKey": "qiandengji:folkways_settlement"},
        "campaignDirection": "西南方向约 80 格",
    }
    for question in ("伙伴，这里是什么地方？", "我们现在在哪儿？", "这是哪里？"):
        assert question_line(stale_scene, question) == "我们现在在青穗里。"
    legacy = {"ownerState": {"world": "folkways_settlement"}}
    assert question_line(legacy, "这里是哪？") == "我们现在在青穗里。"
    assert question_line({}, "这里是什么地方？") == "我还没确认区域名称，可以先看罗盘上的当前位置。"
    cart = "打开罗盘的主线页乘免费马车去千灯主城，乘车免登记。"
    for question in ("伙伴，怎么去主城？", "进城之前要找书衡登记吗？", "免费马车在哪？"):
        assert question_line(stale_scene, question) == cart
    assert question_line(stale_scene, "主城里的公会怎么登记？") is None
    assert question_line(stale_scene, "主城的书衡在哪？") is None
    false_scene = "这里是千灯纪的新村广场，夜里挺安全的；先找书衡登记再进城。"
    assert ground_model_reply(stale_scene, false_scene) == "我们现在在青穗里。"
    assert ground_model_reply({}, "去主城得先找书衡登记，登记完才能坐马车。") == cart
    assert ground_model_reply(stale_scene, "可以回新村广场补给。") == "可以回新村广场补给。"


def test_guide_recent_speech_budget_and_current_encounter_wording():
    from agent_mc_harness.guide_feedback import signal_line
    from agent_mc_harness.npc import guide_speech_gap

    assert guide_speech_gap(('urgent:low_health', 'urgent', '残血')) < 5
    assert guide_speech_gap(('urgent:trial_defeat:abc', 'urgent', '战败复活')) < 5
    assert guide_speech_gap(('urgent:night_no_armor', 'urgent', '入夜')) < 12
    assert signal_line({'ownerState': {'armorPieces': 0}}, 'guide:in_dungeon:formal') == '这场还没穿护甲，先拉开距离，打不过就后撤。'
    assert '护甲' in signal_line({}, 'urgent:trial_defeat:abc')
    village = signal_line({'scene': {'areaName': '千灯新村'}}, 'urgent:night_no_armor')
    tower = signal_line({'scene': {'areaName': '村庄练习塔'}}, 'urgent:night_no_armor')
    assert village != tower
    assert '天色暗下来' in signal_line({'ownerState': {'period': '黄昏'}}, 'urgent:night_no_armor')


def test_guide_rearms_for_new_trial_and_only_uses_confirmed_post_respawn_defeat():
    from agent_mc_harness.npc import extract_guide_signal, guide_signal_actionable

    def signal(owner_state, key="guide:in_dungeon", priority="guide"):
        return extract_guide_signal({"ownerOnboarding": {"ownerState": owner_state,
                                     "guideSignal": {"key": key, "priority": priority, "summary": "试炼提示"}}})

    first = signal({"inTrialTower": True, "trialRunId": "practice"})
    second = signal({"inTrialTower": True, "trialRunId": "normal", "recentTrialDefeat": "old", "dead": False})
    assert first[0] != second[0] == "guide:in_dungeon:normal"
    assert not guide_signal_actionable(first, state=(10, 1), last_delivered_at=10, wall_now=20)
    assert guide_signal_actionable(second, state=None, last_delivered_at=10, wall_now=20)
    after = {"dead": False, "inTrialTower": False, "recentTrialDefeat": "normal"}
    assert signal({**after, "dead": True})[0] == "guide:in_dungeon"
    assert signal(after, "urgent:low_health", "urgent")[0] == "urgent:low_health"
    recovered = signal(after)
    assert recovered == ("urgent:trial_defeat:normal", "urgent", "主角刚从试炼失败后复活，提醒先整备再挑战")
    assert not guide_signal_actionable(recovered, state=(10, 0), last_delivered_at=10, wall_now=80)


def test_guide_host_answers_original_owner_from_latest_snapshot_without_model(tmp_path):
    from agent_mc_harness.models import BodyEvent, utcnow
    from agent_mc_harness.npc import DIALOGUE_GOAL

    async def run():
        role, context = guide_context()
        initial = {**context.snapshot.raw, 'ownerOnboarding': {'hasStarterKit': False}}
        latest = {**context.snapshot.raw, 'ownerOnboarding': {'hasStarterKit': True}}
        context.snapshot.raw = initial

        class GuideBody(SimBody):
            async def snapshot(self):
                snap = await super().snapshot()
                snap.raw = latest
                return snap

        def no_model(*_):
            pytest.fail('Known factual guide questions should not use a model')

        client = model(no_model)
        journal = ActionJournal(tmp_path / 'guide-answer.db')
        body = GuideBody(body_id=str(role.body_id))
        host = NpcHost(role, body, NpcPlanner(role, client), None, journal)
        try:
            event = BodyEvent(kind='dialogue', body_id=str(role.body_id), body_kind='maid',
                              text='新兵包在哪领？',
                              data={'eventId': 'original-nearby-question', 'serverAttributed': True,
                                    'speakerId': str(role.native_owner_id), 'maidId': str(role.body_id),
                                    'recipientId': str(role.body_id), 'deliveryScope': 'addressed',
                                    'channel': 'chat', 'receivedAt': utcnow().isoformat()})
            host._event(event)
            intent = Intent(id='guide-question', agent=role.id, goal=DIALOGUE_GOAL,
                            state='active', source_events=['original-nearby-question'])
            steps = await host._plan(intent, context)
            assert [step.tool for step in steps] == ['body:chat', 'body:native:ack']
            assert '已经领过' in steps[0].args['text']
            assert steps[1].args == {'eventId': 'original-nearby-question'}
            intent = intent.model_copy(update={'id': 'guide-question-too-late', 'source_events': ['expired-question']})
            event.data.update(eventId='expired-question', receivedAt=(utcnow()-timedelta(seconds=16)).isoformat())
            host._event(event)
            steps = await host._plan(intent, context)
            assert [step.tool for step in steps] == ['body:native:ack']
            assert journal.handled(str(role.body_id), 'expired-question')
        finally:
            await client.close()
            journal.close()
    asyncio.run(run())


@pytest.mark.parametrize("commission", [False, True])
@pytest.mark.parametrize("scene_changed", [False, True])
def test_guide_party_rules_bypass_the_model_but_recheck_the_scene(tmp_path, scene_changed, commission):
    from agent_mc_harness.guide_feedback import companion_trial_answer
    from agent_mc_harness.models import BodyEvent, utcnow
    from agent_mc_harness.npc import DIALOGUE_GOAL
    from agent_mc_harness.guide_feedback import trial_party_answer

    async def run():
        role, context = guide_context()
        context.snapshot.raw["ownerOnboarding"] = {"campaignStageTitle": "测试阶段"}

        class GuideBody(SimBody):
            async def snapshot(self):
                snap = await super().snapshot()
                snap.raw = {**context.snapshot.raw, "ownerOnboarding": {"campaignStageTitle": "新阶段"}}
                if scene_changed:
                    snap.dimension = "minecraft:the_nether"
                return snap

        def fail_model(*_):
            pytest.fail("A single grounded rules question must bypass model inference")

        client = model(fail_model)
        journal = ActionJournal(tmp_path / "guide-party.db")
        body = GuideBody(body_id=str(role.body_id))
        planner = NpcPlanner(role, client)
        host = NpcHost(role, body, planner, None, journal)
        text = f"{role.name}，结伴练习怎么做？" if commission else f"{role.name}，试炼塔能组队吗？"
        answer = companion_trial_answer if commission else trial_party_answer
        expected = answer(text, names=(role.name,), limit=role.max_speech_chars)
        assert expected and len(expected) <= role.max_speech_chars
        try:
            event = BodyEvent(kind="dialogue", body_id=str(role.body_id), body_kind="maid", text=text,
                              data={"eventId": "party-rules", "serverAttributed": True,
                                    "speakerId": str(role.native_owner_id), "maidId": str(role.body_id),
                                    "recipientId": str(role.body_id), "deliveryScope": "addressed",
                                    "channel": "chat", "receivedAt": utcnow().isoformat()})
            host._event(event)
            intent = Intent(id="party-rules", agent=role.id, goal=DIALOGUE_GOAL,
                            state="active", source_events=["party-rules"])
            steps = await host._plan(intent, context)
            assert steps[-1].args == {"eventId": "party-rules"}
            if scene_changed:
                assert [step.tool for step in steps] == ["body:native:ack"]
                assert journal.handled(str(role.body_id), "party-rules")
            else:
                assert [step.tool for step in steps] == ["body:chat", "body:native:ack"]
                assert steps[0].args["text"] == expected
                assert planner.last_route["reason"] == "guide_trial_party_answer"
        finally:
            await client.close()
            journal.close()

    asyncio.run(run())


@pytest.mark.parametrize("limited", [False, True])
def test_guide_model_failure_uses_grounded_answers_and_suppresses_repetition(tmp_path, limited):
    from agent_mc_harness.npc import GUIDE_LIMITED
    from agent_mc_harness.qwenpaw_decisions import RateLimitDecisionError
    from agent_mc_harness.models import BodyEvent, utcnow
    from agent_mc_harness.npc import DIALOGUE_GOAL, GUIDE_NO_ANSWER

    async def run():
        role, context = guide_context()
        context.snapshot.raw["ownerOnboarding"] = {}

        class GuideBody(SimBody):
            async def snapshot(self):
                snap = await super().snapshot()
                snap.raw = context.snapshot.raw
                return snap

        def fail_model(*_):
            if limited:
                raise RateLimitDecisionError("provider_cooling_down")
            raise RuntimeError("synthetic provider failure")

        client = model(fail_model)
        journal = ActionJournal(tmp_path / "guide-fallback.db")
        body = GuideBody(body_id=str(role.body_id))
        host = NpcHost(role, body, NpcPlanner(role, client), None, journal)
        try:
            async def ask(number, text):
                event_id = f"fallback-{number}"
                host._event(BodyEvent(kind="dialogue", body_id=str(role.body_id), body_kind="maid", text=text,
                                      data={"eventId": event_id, "serverAttributed": True,
                                            "speakerId": str(role.native_owner_id), "maidId": str(role.body_id),
                                            "recipientId": str(role.body_id), "deliveryScope": "addressed",
                                            "channel": "chat", "receivedAt": utcnow().isoformat()}))
                intent = Intent(id=event_id, agent=role.id, goal=DIALOGUE_GOAL,
                                state="active", source_events=[event_id])
                steps = await host._plan(intent, context)
                assert steps[-1].args == {"eventId": event_id}
                return [step.args["text"] for step in steps if step.tool == "body:chat"]

            assert await ask(1, "附近有补给吗？") == ["要补给的话，先回最近的安全区找补给。"]
            assert host._last_guide_failure_at is None
            assert await ask(2, "那件事能帮我看看吗？") == [GUIDE_LIMITED if limited else GUIDE_NO_ANSWER]
            assert host.planner.last_route["errorCode"] == ("rate_limited" if limited else "decision_failed")
            assert host._guide_notice_until - host._last_guide_failure_at == pytest.approx(300 if limited else 90)
            admitted = host._last_guide_failure_at
            assert admitted is not None
            assert await ask(3, "附近有补给吗？") == ["要补给的话，先回最近的安全区找补给。"]
            assert host._last_guide_failure_at == admitted
            assert await ask(4, "能帮我查查吗？") == []
            assert host._last_guide_failure_at == admitted
        finally:
            await client.close()
            journal.close()

    asyncio.run(run())


def test_current_guide_stage_skips_native_idle_and_model_queue():
    async def run():
        role, context = guide_context()
        raw = context.snapshot.raw
        raw['ownerOnboarding'] = {
            'hasStarterKit': True,
            'campaignStageTitle': '前往练习塔',
            'campaignDirection': '东南方向约 8 格、上方约 8 格',
            'guideSignal': {'key': 'stage:act1:first_hunt', 'priority': 'guide', 'summary': '前往练习塔'},
        }
        def no_model(*_):
            pytest.fail('Current server guide signal used a model')
        client = model(no_model)
        planner = NpcPlanner(role, client)
        try:
            planner.next_companion_attempt = float('inf')
            intent = Intent(id='native-guide-stage', agent=role.id, goal=IDLE_GOAL, state='active')
            steps = await planner(intent, context)
            assert len(steps) == 1
            assert steps[0].args['text'] == '下一步是前往练习塔，目标在东南约8格、上方约8格，跟光粒找路。'
            assert planner.pending_guide_signal_key == 'stage:act1:first_hunt'
            assert planner.last_route['reason'] == 'guide_verified_signal'
        finally:
            await client.close()
    asyncio.run(run())



def test_guide_routine_budget_releases_the_queue_for_new_dialogue(monkeypatch):
    import agent_mc_harness.npc as npc

    async def run():
        role, context = guide_context()
        cancelled = asyncio.Event()

        async def long_inference(*_):
            try:
                await asyncio.sleep(10)
            finally:
                cancelled.set()

        planner = NpcPlanner(role, None)
        monkeypatch.setattr(planner, '_plan_decision', long_inference)
        monkeypatch.setattr(npc, 'GUIDE_FAIRY_MODEL_TIMEOUT_SECONDS', .01)
        intent = Intent(id='guide-speculation', agent=role.id, goal=IDLE_GOAL, state='active')
        assert await planner(intent, context) == []
        assert cancelled.is_set()
        assert planner.last_route['reason'] == 'guide_routine_budget'

    asyncio.run(run())
