"""Finite real-world checks against an already prepared synthetic loopback fixture.

Requires NativeBodyProbe and RecruitmentProbe test mods. Refuses production worlds.
Fixture JSON contains lab, endpoint, tokenFile, ownerId, maidId and synthetic=true;
credentials are read privately, never included in the report.
"""
from pathlib import Path
import argparse
import json
import math
import socket
import struct
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid

parser=argparse.ArgumentParser(description=__doc__)
parser.add_argument('--fixture',type=Path,required=True)
parser.add_argument('--output',type=Path,required=True)
parser.add_argument('--expiry-only',action='store_true')
parser.add_argument('--residence-retention',action='store_true',help='Check a registered original in its synthetic offline residence')
parser.add_argument('--walk-guidance',action='store_true',help='Check native blocked-walk guidance and the original receipt')
parser.add_argument('--hosted-respawn-ring',action='store_true',help='Check pending offline respawn beside water on the synthetic hosted-respawn map')
parser.add_argument('--rendezvous-players',type=Path,help='Online synthetic Mineflayer UUIDs for the non-owner follow test (MaidOwnerQA, MaidSocialOne, MaidSocialTwo)')
args=parser.parse_args()
fixture=json.loads(args.fixture.read_bytes());lab=Path(fixture['lab'])
assert fixture['synthetic'] is True and (lab/'.native-body-qa').read_text()=='SYNTHETIC_NATIVE_BODY_ONLY'
assert (lab/'.resident-hybrid-qa').read_text()=='SYNTHETIC_RESIDENT_HYBRID_ONLY'
props=dict(x.split('=',1)for x in (lab/'server.properties').read_text().splitlines()if'='in x)
assert props['server-ip']=='127.0.0.1'
url=urllib.parse.urlsplit(fixture['endpoint']);assert url.scheme=='http' and url.hostname=='127.0.0.1' and url.path=='/maid-body'
assert fixture['maidId'].startswith('10000000-')
if args.rendezvous_players:
    assert fixture['ownerId']=='9364ecc2-efa1-370f-ae98-c3f1861d47ce'  # OfflinePlayer:MaidOwnerQA
else:
    assert fixture['ownerId'].startswith('20000000-')
token=Path(fixture['tokenFile']).read_text().strip()
report={'synthetic':True,'productionChanged':False,'startedAt':time.time(),'checks':[],'observations':{}}
args.output.parent.mkdir(parents=True,exist_ok=True)
def check(name,condition,**data):
    report['checks'].append({'name':name,'passed':bool(condition),**data})
    args.output.write_text(json.dumps(report,ensure_ascii=False,indent=2),encoding='utf-8')
    print(json.dumps({'check':name,'passed':bool(condition)},ensure_ascii=False),flush=True)
    assert condition,name
def command(text):
    def exact(s,n):
        b=b''
        while len(b)<n:
            c=s.recv(n-len(b))
            if not c:raise ConnectionError('RCON closed')
            b+=c
        return b
    def packet(s,i,t,text):
        b=struct.pack('<ii',i,t)+text.encode()+b'\0\0';s.sendall(struct.pack('<i',len(b))+b)
        n=struct.unpack('<i',exact(s,4))[0];b=exact(s,n);return struct.unpack('<ii',b[:8]),b[8:-2].decode()
    with socket.create_connection(('127.0.0.1',int(props['rcon.port'])),timeout=10)as s:
        code,_=packet(s,11,3,props['rcon.password']);assert code[0]==11
        _,answer=packet(s,12,2,text);return answer
def probe(verb,extra=''):
    return json.loads(command(f"bodyportqa {verb} {fixture['maidId']} {extra}".strip()))
def native():return json.loads(command('companiontest body '+fixture['maidId']))
def http(data,auth=token):
    raw=json.dumps(data).encode() if not isinstance(data,bytes) else data
    q=urllib.request.Request(fixture['endpoint'],data=raw,headers={'Authorization':'Bearer '+auth,'Content-Type':'application/json'})
    try:
        with urllib.request.urlopen(q,timeout=12)as r:return r.status,json.load(r)
    except urllib.error.HTTPError as e:return e.code,json.load(e)
class Client:
    def __init__(self):self.env={k:fixture[k] for k in ['ownerId','maidId']};self.env['controllerId']=str(uuid.uuid4())
    def bind(self):
        code,data=http({'operation':'bind',**{k:v for k,v in self.env.items()if k!='generation'}})
        assert code==200,(code,data);self.env['generation']=data['generation'];return data
    def raw(self,action,**kw):
        data={'operation':'call',**self.env,'name':'mc_maids','arguments':{'action':action,**kw}}
        if 'requestId'in kw:data['requestId']=kw['requestId']
        return http(data)
    def call(self,action,**kw):
        code,data=self.raw(action,**kw);assert code==200,(code,data)
        return json.loads(data['result']['content'][0]['text'])
    def release(self):return http({'operation':'release',**self.env})
run=uuid.uuid4().hex[:10]
c=Client();bound=False
def write(action,**fields):return c.call(action,requestId=f'qa-{run}-{action}-{uuid.uuid4().hex[:5]}',**fields)
def settle(request):
    until=time.monotonic()+33
    while True:
        receipt=c.call('receipt',operationId=request)['data']
        if receipt['status'] not in ['running','accepted'] or time.monotonic()>until:return receipt
        time.sleep(.15)
def await_residence(condition, seconds=8):
    end=time.monotonic()+seconds
    while True:
        state=probe('residence-inspect')
        if condition(state) or time.monotonic()>end:
            return state
        time.sleep(.25)
try:
    if args.hosted_respawn_ring:
        assert props['level-name']=='synthetic_qa_autonomy_20261123'
        assert fixture['maidId']=='10000000-0000-0000-0000-000000000011'
        maid=fixture['maidId']
        def field(key):
            return command(f'minecraft:data get entity {maid} {key}')
        def place(y,prior_no_ai=False):
            command(f'minecraft:tp {maid} 201.5 {y} 93.5')
            event=str(uuid.uuid4())
            flags='1b' if prior_no_ai else '0b'
            command(f'minecraft:data merge entity {maid} {{NoAI:1b,NoGravity:1b,Invulnerable:1b,Health:1.0f,'
                    'NeoForgeData:{qiandengji_companion_respawn:{readyAt:1L,invulnerable:0b,'
                    f'noAI:{flags},eventId:"{event}"}}}}}}')
            return event
        def pending(event):
            return event in field('NeoForgeData.qiandengji_companion_respawn')
        def wait_for_recovery(event):
            end=time.monotonic()+4
            while pending(event) and time.monotonic()<end:
                time.sleep(.25)
            return not pending(event)
        command('minecraft:forceload add 201 93')
        time.sleep(1)
        owner_values=struct.unpack('>4i',uuid.UUID(fixture['ownerId']).bytes)
        check('original_offline_hosted_maid_loaded',', '.join(str(value) for value in owner_values) in field('Owner'))
        check('no_player_online_for_hosted_recovery',json.loads(command('companiontest player-count'))['onlinePlayers']==0)
        command('minecraft:fill 198 80 90 204 86 96 minecraft:stone')
        command('minecraft:fill 201 81 93 201 86 93 minecraft:water')
        command('minecraft:setblock 203 82 94 minecraft:tuff')
        command('minecraft:fill 203 83 94 203 86 94 minecraft:air')
        command(f'minecraft:data merge entity {maid} {{HandItems:[{{id:"minecraft:stick",count:2}},{{}}]}}')
        owner,items=field('Owner'),field('HandItems')
        episode=place(81)
        check('same_chunk_bank_at_radius_two_recovers_original',wait_for_recovery(episode),position=field('Pos'))
        check('recovery_uses_only_dry_two_block_landing','203.5d, 83.0d, 94.5d' in field('Pos'))
        check('recovery_restores_pre_episode_ai_and_keeps_owner_equipment',
            '1b' not in field('NoAI') and owner==field('Owner') and items==field('HandItems'))
        logged=(lab/'logs/latest.log').read_text(encoding='utf-8',errors='replace').splitlines()
        check('bank_recovery_reports_same_episode_once',sum(episode in row and 'Companion respawn completed:' in row for row in logged)==1)
        episode=place(81,prior_no_ai=True)
        check('existing_operator_no_ai_is_restored',wait_for_recovery(episode) and '1b' in field('NoAI'))
        episode=place(150)
        time.sleep(1.5)
        check('absent_ground_preserves_episode_and_protection',pending(episode) and '1b' in field('NoAI') and '1b' in field('Invulnerable'))
    elif args.walk_guidance:
        assert props['level-name']=='world' and fixture['maidId']=='10000000-0000-0000-0000-000000000011'
        c.bind();bound=True
        command(f"companiontest position {fixture['maidId']} 180.5 81 100.5")
        time.sleep(.25)
        original=native()['position']
        command('minecraft:setblock 186 82 100 minecraft:oak_leaves[persistent=true]')
        requested={'x':186.5,'y':81,'z':100.5}
        rid='blocked-roof-'+run
        blocked=c.call('walk',requestId=rid,**requested)
        observation=blocked['data']['observation']
        check('roof_rejection_identifies_obstruction_and_preserves_actual_position',
              blocked['status']=='rejected' and observation['reason']=='path_blocked'
              and observation.get('destinationDiagnosis')=='occupied_head_block'
              and observation.get('requestedBlock')=={'x':186,'y':81,'z':100}
              and not observation['effectsApplied'] and math.dist(original,native()['position'])<.1,
              observation=observation)
        waypoint=observation.get('suggestedWaypoint')
        check('obstruction_offers_distinct_loaded_waypoint',
              waypoint and waypoint['dimension']=='minecraft:overworld'
              and (waypoint['x'],waypoint['y'],waypoint['z'])!=(186.5,81,100.5))
        follow_id='follow-hint-'+run
        row=c.call('walk',requestId=follow_id,**waypoint)
        check('distinct_waypoint_requires_explicit_new_walk',row['status']=='running')
        reached=settle(follow_id)
        check('suggested_waypoint_reaches_real_blocks',reached['status']=='completed' and reached['goalCompleted']
              and math.dist(native()['position'],[waypoint[k] for k in 'xyz'])<=.91, receipt=reached)
        command('minecraft:setblock 186 82 100 minecraft:air')
        replay=c.call('walk',requestId=rid,**requested)['data']
        check('original_rejection_stays_final_after_the_roof_changes',replay['observation']==observation)
        command(f"companiontest position {fixture['maidId']} 180.5 81 100.5")
        time.sleep(.25)
        command('minecraft:fill 186 81 100 186 83 100 minecraft:stone')
        feet=write('walk',**requested)
        check('feet_obstruction_is_distinguished_from_headroom',feet['status']=='rejected'
              and feet['data']['observation'].get('destinationDiagnosis')=='occupied_feet_block',receipt=feet['data'])
        command('minecraft:fill 186 81 100 186 83 100 minecraft:air')
        command('minecraft:setblock 186 82 100 minecraft:oak_leaves[persistent=true]')
        for x,z in ((181,100),(179,100),(180,101),(180,99)):
            command(f'minecraft:setblock {x} 80 {z} minecraft:magma_block')
        risky=write('walk',**requested)
        advice=risky['data']['observation']
        check('native_danger_types_exclude_magma_local_lanes',risky['status']=='rejected'
              and 'suggestedWaypoint' not in advice,observation=advice)
        for x,z in ((181,100),(179,100),(180,101),(180,99)):
            command(f'minecraft:setblock {x} 80 {z} minecraft:stone')
        command('minecraft:setblock 186 82 100 minecraft:air')
        timeout_id='guidance-timeout-'+run
        check('valid_landing_still_admits_before_forced_timeout',
              c.call('walk',requestId=timeout_id,x=185.5,y=81,z=100.5)['status']=='running')
        probe('noai','true')
        try:
            timeout=settle(timeout_id)
        finally:
            probe('noai','false')
        detail=timeout['observation']
        check('timeout_reports_actual_stop_and_does_not_guess_new_route',
              timeout['status']=='failed' and detail['reason']=='walk_timeout' and not timeout['goalCompleted']
              and detail['remainingDistance']>.9 and isinstance(detail.get('actualPosition'),dict)
              and 'shorter' in detail.get('nextStep','') and 'suggestedWaypoint' not in detail)
    elif args.residence_retention:
        assert fixture['maidId']=='10000000-0000-0000-0000-000000000011'
        assert props['level-name']=='world'
        c.bind();bound=True
        check('residence_original_owner_offline',json.loads(command('companiontest player-count'))['onlinePlayers']==0)
        maid=fixture['maidId']
        command(f'minecraft:item replace entity {maid} weapon.mainhand with minecraft:iron_hoe')
        task=write('task',taskId='touhou_little_maid:farm')
        check('residence_normal_native_work_selected',task['status']=='applied',reason=task.get('reason'))
        state=await_residence(lambda s:s['residence']['holdingResidenceChunk'])
        check('working_at_home_keeps_only_original_chunk_without_delegating_patrol',
              state['residence']['holdingResidenceChunk'] and state['bridgeTickets']==[[11,6]]
              and state['residence'].get('nativeResidenceMovementAllowed') is False,
              observed=state)
        check('residence_retention_does_not_change_work_task',native()['task']=='touhou_little_maid:farm')
        check('sit_is_an_explicit_native_choice',write('sit')['status']=='applied' and native()['sitting'])
        state=await_residence(lambda s:s['residence']['state']=='external_controller')
        check('seated_original_retains_home_without_patrol',state['bridgeTickets']==[[11,6]]
              and state['residence']['patrolVisitsThisRun']==0)
        original_position=native()['position']
        rid='residence-walk-'+run
        row=c.call('walk',requestId=rid,x=186.5,y=81,z=100.5)
        check('in_home_walk_dispatches_under_original_lease',row['status']=='running' and not row['data']['goalCompleted'])
        done=settle(rid)
        check('in_home_walk_reaches_the_physical_target',done['status']=='completed' and done['goalCompleted']
              and math.dist(original_position,native()['position'])>=1
              and math.dist(native()['position'],[186.5,81,100.5])<=.91)
        check('completed_walk_leaves_home_held',probe('residence-inspect')['bridgeTickets']==[[11,6]])
        timeout_id='residence-timeout-'+run
        row=c.call('walk',requestId=timeout_id,x=178.5,y=81,z=100.5)
        check('timeout_walk_initially_admitted',row['status']=='running')
        probe('noai','true')
        try:
            timeout=settle(timeout_id)
        finally:
            probe('noai','false')
        check('timed_out_walk_retains_home_and_original_terminal',timeout['status']=='failed'
              and timeout['observation']['reason']=='walk_timeout' and not timeout['goalCompleted']
              and probe('residence-inspect')['bridgeTickets']==[[11,6]])
        check('pause_for_offline_rehydration',write('sit')['status']=='applied' and native()['sitting'])
        prior=native()['position']
        eviction=probe('residence-evict')
        unloaded=await_residence(lambda s:not s['bodyLoaded'] and not s['homeLoaded'])
        check('synthetic_original_really_unloaded',not unloaded['bodyLoaded'] and not unloaded['homeLoaded'],
              eviction=eviction,observed=unloaded)
        probe('residence-allow-recovery')
        recovered=await_residence(lambda s:s['bodyLoaded'] and s['residence']['holdingResidenceChunk'])
        check('same_original_home_reloads_under_still_valid_lease',recovered['bodyLoaded'] and recovered['bridgeTickets']==[[11,6]]
              and c.call('context')['data']['maidId']==maid and math.dist(prior,native()['position'])<.2
              and native()['sitting'], observed=recovered)
        check('unload_recovery_does_not_dispatch_patrol',recovered['residence']['patrolVisitsThisRun']==0
              and recovered['residence']['nativeResidenceMovementAllowed'] is False)
        old=c
        code,result=old.release()
        check('same_body_original_controller_releases',code==200 and result['released'])
        c=Client();c.bind()
        reread=c.call('receipt',operationId=timeout_id)['data']
        check('lease_transfer_neither_drops_home_nor_allows_old_generation',
              old.raw('context')[0]==409 and probe('residence-inspect')['bridgeTickets']==[[11,6]]
              and all(reread[k]==timeout[k] for k in ('status','observation','observedAt','goalCompleted')))
        virgin=probe('residence-ungenerated')
        check('unloaded_ungenerated_chunk_never_created',virgin['generatedBefore'] is False
              and virgin['ticketed'] is False and virgin['generatedAfter'] is False)

        # Only this synthetic fixture gains the additional terrain ticket and level walking surface.
        command('minecraft:forceload add 180 100')
        command('minecraft:forceload add 195 100')
        command('minecraft:fill 179 80 97 198 80 104 minecraft:stone')
        command('minecraft:fill 179 81 97 198 83 104 minecraft:air')
        leaving='residence-leave-'+run
        row=c.call('walk',requestId=leaving,x=195.5,y=81,z=100.5)
        check('leave_home_is_admitted_by_active_controller',row['status']=='running')
        left=settle(leaving)
        state=await_residence(lambda s:not s['bridgeTickets'])
        check('leaving_home_releases_only_the_residence_ticket',left['status']=='completed'
              and native()['position'][0]//16==12 and not state['bridgeTickets']
              and state['residence']['patrolVisitsThisRun']==0,observed=state)
        returning='residence-return-'+run
        row=c.call('walk',requestId=returning,x=184.5,y=81,z=100.5)
        check('original_controller_can_explicitly_walk_back',row['status']=='running'
              and settle(returning)['status']=='completed')
        state=await_residence(lambda s:s['bridgeTickets']==[[11,6]])
        check('original_return_to_home_restores_only_the_registered_ticket',state['bridgeTickets']==[[11,6]])
        probe('owner','20000000-0000-0000-0000-000000000099')
        try:
            state=await_residence(lambda s:not s['bridgeTickets'])
            check('incorrect_live_owner_releases_residence',not state['bridgeTickets'])
        finally:
            if probe('residence-inspect')['bodyLoaded']:
                probe('owner',fixture['ownerId'])
        state=await_residence(lambda s:s['bridgeTickets']==[[11,6]])
        check('matching_original_restores_eligibility',state['bridgeTickets']==[[11,6]])
        check('controlled_pause_before_missing_fixture',write('sit')['status']=='applied')
        missing=probe('residence-discard')
        check('last_alive_is_not_current_entity_proof',not missing['bodyLoaded'])
        state=await_residence(lambda s:not s['bridgeTickets'],seconds=17)
        check('last_alive_can_not_pin_or_recreate_a_missing_original',not state['bodyLoaded'] and not state['bridgeTickets']
              and c.call('context')['data']['maidId']==maid and c.call('context')['data']['loaded'] is False,
              observed=state)
    elif args.rendezvous_players:
        from rendezvous_stage import verify
        verify(fixture,json.loads(args.rendezvous_players.read_bytes()),c,command,check)
    elif args.expiry_only:
        c.bind();bound=True;write('stop');epoch=probe('controller')['epoch']
        time.sleep(122)
        check('real_idle_lease_expires_and_stops_body',not probe('controller')['active'] and native()['sitting'])
        code,error=c.raw('context');check('expired_generation_refused_without_rebind',code==409 and error['code']=='CONTROL_CHANGED')
        check('expiry_invalidates_delayed_callback_epoch',probe('controller')['epoch']>epoch)
    else:
        code,error=http({'operation':'bind',**c.env},'wrong');check('wrong_bearer_rejected',code==401)
        code,error=http(b'\xff');check('malformed_utf8_rejected',code==400 and error['code']=='INVALID_JSON')
        code,error=http(b'x'*16385);check('request_byte_limit_enforced',code==413)
        foreign={**c.env,'ownerId':str(uuid.uuid4())};code,error=http({'operation':'bind',**foreign});check('foreign_owner_cannot_bind',code==403)
        c.bind();bound=True;check('original_owner_offline',json.loads(command('companiontest player-count'))['onlinePlayers']==0)
        original_generation=c.env['generation'];check('same_controller_bind_is_idempotent',c.bind()['generation']==original_generation)
        second=Client();code,error=http({'operation':'bind',**second.env});check('second_controller_busy',code==409 and error['code']=='CONTROL_BUSY')
        write('stop');command(f"companiontest position {fixture['maidId']} 180.5 81 100.5")
        context=c.call('context')['data'];check('brain_projection_consistent',context['physicalController']=='native_body' and context['brain']['physicalController']=='native_body' and context['brain']['readOnly'])
        check('offline_people_are_not_social_targets',context['nearbyPlayers']==[])
        check('stationed_maid_does_not_offer_social_walk',context['socialWalkAvailable'] is False)
        rid='busy-ui-'+run
        probe('gui','true')
        row=c.call('task',requestId=rid,taskId='touhou_little_maid:idle')
        observation=row['data']['observation']
        check('occupied_inventory_explains_task_rejection',row['reason']=='maid_busy' and row['status']=='rejected'
            and observation.get('busyCause')=='inventory_open' and observation.get('nextAction')=='context'
            and not observation['effectsApplied'])
        check('stationed_maid_explains_social_block',context['socialWalkBlock']['busyCause']=='seated')
        probe('gui','false')
        c.call('task',requestId=rid,taskId='touhou_little_maid:idle')
        check('busy_receipt_remains_unchanged_after_inventory_closes',
            c.call('receipt',operationId=rid)['data']['observation']==observation and native()['sitting'])
        row=write('task',taskId='touhou_little_maid:idle')
        check('sitting_alone_does_not_block_task',row['status']=='applied' and not native()['sitting'])
        write('stop')
        check('equipment_help_does_not_promise_transfer','transfer put' not in c.call('inventory')['data']['nextStep'])
        code,error=c.raw('brain',choice='native');check('brain_query_cannot_mutate_choice',code==400 and error['code']=='UNEXPECTED_FIELD')
        code,error=c.raw('walk',requestId='bad-'+run,x=181,z=100);check('missing_coordinate_diagnosed',code==400 and error['code']=='INVALID_y')
        code,error=c.raw('walk',requestId='alias-'+run,to={'x':181,'y':81,'z':100});check('ambiguous_coordinate_alias_not_guessed',code==400 and error['code']=='UNEXPECTED_FIELD')
        row=write('walk',x=380,y=81,z=100);check('out_of_range_rejection_is_durable',row['status']=='rejected' and row['data']['observation']['reason']=='walk_out_of_range' and not row['data']['goalCompleted'])
        old='legacy-'+run;probe('legacy',old);row=c.call('receipt',operationId=old)['data'];check('legacy_unknown_stays_in_original_namespace',row['namespace']=='legacy' and row['status']=='unknown')
        code,error=c.raw('stop',requestId=old);check('legacy_action_id_not_redispatched',code==409 and error['code']=='REQUEST_CONFLICT_LEGACY_QUERY_ORIGINAL')
        first='pickup-'+run;c.call('pickup',requestId=first,enabled=True);write('pickup',enabled=False);c.call('pickup',requestId=first,enabled=True)
        check('duplicate_write_does_not_restore_old_setting',c.call('context')['data']['pickup'] is False)
        target={'x':186.5,'y':81,'z':100.5};rid='walk-'+run
        row=c.call('walk',requestId=rid,**target);check('walk_admission_does_not_claim_arrival',row['status']=='running' and not row['data']['goalCompleted'])
        busy=write('task',taskId='touhou_little_maid:idle')
        observation=busy['data']['observation']
        check('active_walk_explains_task_rejection',busy['reason']=='maid_busy' and busy['status']=='rejected'
            and observation['busyCause']=='walk_in_progress' and observation['nextAction']=='receipt'
            and observation['activeOperationId']==rid and not observation['effectsApplied'])
        check('inflight_navigation_keeps_social_walk_busy',c.call('context')['data']['socialWalkAvailable'] is False)
        done=settle(rid);actual=native()['position'];check('native_walk_reaches_real_world_target',done['status']=='completed' and done['goalCompleted'] and math.dist(actual,[target['x'],target['y'],target['z']])<=.91,actual=actual)
        c.call('walk',requestId=rid,x=186.5,y=81.0,z=100.5);write('stop');check('equivalent_numeric_duplicate_returns_original_result',c.call('receipt',operationId=rid)['data']['observedAt']==done['observedAt'])
        report['observations']['walk']=done
        code,error=c.raw('walk',requestId=rid,x=187.5,y=81,z=100.5);check('changed_target_same_id_refused',code==409 and error['code']=='REQUEST_CONFLICT')
        x,y,z=native()['position'];rid='cancel-'+run;c.call('walk',requestId=rid,x=x+16,y=y,z=z);write('stop');row=c.call('receipt',operationId=rid)['data']
        check('stop_cancels_active_walk_without_claiming_goal',row['status']=='cancelled' and not row['goalCompleted'] and native()['sitting'])
        probe('noai','true')
        busy=write('task',taskId='touhou_little_maid:idle')
        check('disabled_ai_explains_task_rejection',busy['reason']=='maid_busy' and busy['status']=='rejected'
            and busy['data']['observation']['busyCause']=='ai_disabled')
        row=write('stop');probe('noai','false');check('stop_not_blocked_by_no_ai',row['status']=='applied')
        command(f"companiontest item-fixture {fixture['maidId']} 0 minecraft:iron_sword 1")
        row=write('equip',hand='main',slot=0);check('equip_moves_real_native_stack',row['status']=='applied' and 'iron_sword'in native()['mainhand'])
        command(f"item replace entity {fixture['maidId']} armor.head with minecraft:iron_helmet[minecraft:enchantments={{levels:{{\"minecraft:binding_curse\":1}}}}]")
        row=write('equip',hand='head',slot=1);check('binding_curse_not_bypassed_without_player',row['status']=='rejected' and row['data']['observation']['reason']=='binding_curse' and 'iron_helmet'in native()['armor'][0])
        original=c.call('context')['data'];probe('owner','20000000-0000-0000-0000-000000000099')
        code,error=c.raw('context');check('actual_owner_change_blocks_state',code==409 and error['code']=='owner_mismatch')
        code,error=c.raw('pickup',requestId='foreign-'+run,enabled=True);check('actual_owner_change_blocks_mutation',code==409 and error['code']=='owner_mismatch')
        probe('owner',fixture['ownerId'])
        check('ownership_rejection_did_not_change_setting',c.call('context')['data']['pickup'] is False)
        probe('takeover','20000000-0000-0000-0000-000000000099');check('foreign_player_cannot_take_control',probe('controller')['active'])
        epoch=probe('controller')['epoch'];probe('takeover',fixture['ownerId']);code,error=c.raw('context')
        check('owner_takeover_invalidates_controller',code==409 and error['code']=='CONTROL_CHANGED' and not probe('controller')['active'] and probe('controller')['epoch']>epoch)
        c=Client();c.bind();check('new_controller_attaches_same_body',c.call('context')['data']['maidId']==fixture['maidId'])
        row=c.call('receipt',operationId=rid)['data'];check('cancelled_result_survives_controller_replacement',row['status']=='cancelled')
finally:
    if bound and not args.expiry_only and (not args.residence_retention or probe('residence-inspect')['bodyLoaded']):
        probe('owner',fixture['ownerId']);probe('noai','false');probe('gui','false')
    if bound:c.release()
    report['finishedAt']=time.time();args.output.write_text(json.dumps(report,ensure_ascii=False,indent=2),encoding='utf-8')
