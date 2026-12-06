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
            policy = payload['messages'][0]['content'].split('Only these tools: ', 1)[1].split('. Never invent', 1)[0]
            tools = json.loads(policy)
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

