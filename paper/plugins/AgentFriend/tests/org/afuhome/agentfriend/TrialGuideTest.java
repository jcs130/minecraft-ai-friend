package org.afuhome.agentfriend;
import java.util.*;
import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
public final class TrialGuideTest {
    static int checks;
    static void check(boolean value,String name){if(!value)throw new AssertionError(name);checks++;}
    static TrialGuide.Facts facts(String state){return new TrialGuide.Facts(!state.equals("unbuilt"),state.startsWith("participant"),state.startsWith("participant")||state.equals("busy"),state.equals("participant_paused"),!state.equals("participant_preparing"),state.equals("participant_cleared"),2,state.equals("participant_outside")?0:2,3,15,state.equals("observer"),!state.equals("dead"),state.equals("downed"),state.equals("site"),!state.startsWith("far"),state.equals("far_unknown")?-1:state.equals("far_low")?0:30,state.equals("cooldown")?3000:0,state.equals("missing")?List.of("头盔"):List.of());}
    public static void main(String[] args){
        Map<String,String> cases=Map.ofEntries(Map.entry("unbuilt","trial_unavailable"),Map.entry("observer","observer"),Map.entry("downed","downed"),Map.entry("participant_paused","waiting_reconnect"),Map.entry("participant_outside","participant_outside_floor"),Map.entry("participant_cleared","wait_next_floor"),Map.entry("participant_preparing","wait_spawn"),Map.entry("participant_fighting","fight_remaining"),Map.entry("site","other_activity"),Map.entry("busy","trial_busy"),Map.entry("cooldown","trial_cooldown"),Map.entry("missing","equipment_warning"),Map.entry("far_unknown","mana_unknown"),Map.entry("far_low","travel_mana_required"),Map.entry("far_ready","reach_trial_entrance"),Map.entry("ready","ready_to_start"));
        for(var row:cases.entrySet()){var result=TrialGuide.next(facts(row.getKey()));check(result.get("reason").equals(row.getValue()),row.getKey());check(Boolean.TRUE.equals(result.get("queryOnly")),"read only "+row.getKey());}
        var ready=TrialGuide.next(facts("ready"));check(ready.get("entryMana").equals(0),"actual normal entry is free");check(ready.get("travelMana").equals(6)&&ready.get("checkpointMana").equals(8),"travel costs distinct");
        check(ready.get("nextCommand").equals("/mycli arena start")&&Boolean.TRUE.equals(ready.get("canStart")),"one exact action");
        check(ready.get("startAvailability").equals("open")&&ready.get("startPolicy").equals("player_initiated"),"an idle tower can be started by players");
        check(ready.get("startDescription").toString().contains("可主动开场"),"readable idle message tells the player how to open a run");
        check(TrialGuide.next(facts("cooldown")).get("startAvailability").equals("cooldown"),"cooldown distinct from a ready idle tower");
        check(TrialGuide.next(facts("unbuilt")).get("startAvailability").equals("unavailable"),"unbuilt tower remains unavailable");
        check(TrialGuide.next(facts("busy")).get("startAvailability").equals("in_progress"),"other teams still hold the live run");
        check(TrialGuide.next(facts("far_ready")).get("startAvailability").equals("open")&&!Boolean.TRUE.equals(TrialGuide.next(facts("far_ready")).get("canStart")),"global opening independent of personal eligibility");
        check(ready.get("groupRule").equals("party_on_platform")&&!ready.containsKey("radius"),"accepted party meets on the full platform");
        check(TrialGuide.route().contains("先点名")&&TrialGuide.route().contains("桥上不计入"),"grouping boundary and rejection feedback explained");
        check(TrialGuide.next(facts("far_ready")).get("nextCommand").equals(TrialGuide.TRAVEL),"no crypt routing");
        check(TrialGuide.next(facts("participant_fighting")).get("requiresWorldAction").equals(true),"query is not fighting");
        check(TrialGuide.next(facts("busy")).get("nextCommand").equals("/mycli dungeon list"),"busy chooses alternative");
        check(TrialGuide.next(facts("dead")).get("reason").equals("actor_unavailable"),"dead cannot be ready");
        check(TrialGuide.route().contains("从第1层")&&!TrialGuide.route().contains("各有8"),"accurate tower route");
        check(ready.get("nextAction").toString().contains("本队从第1层开场"),"ordinary repeats still start on floor one");
        check(TrialGuide.route().contains("普通挑战从第2层继续")&&TrialGuide.route().contains("已解锁第7层驿站"),"beginner continuation distinguished from unlocked rest entry");
        var secondFloorWarning = TrialGuide.next(facts("missing"), false, 2);
        check(secondFloorWarning.get("nextAction").toString().contains("第2层开场")
                && secondFloorWarning.get("nextCommand").equals("/mycli arena start"),"floor two reports warning and ordinary confirmation command");
        check(TrialGuide.firstHuntContinuation(false, false, false, true, false, true), "an actual new practice clear opens continuation");
        check(TrialGuide.firstHuntContinuation(false, true, false, true, false, false), "Act I plus floor one survive a legacy loss overwriting last outcome");
        check(!TrialGuide.firstHuntContinuation(false, false, false, true, false, false), "a regular first-floor clear alone does not change the starting floor");
        check(!TrialGuide.firstHuntContinuation(false, true, false, false, false, true), "a practice outcome alone is not a verified first-floor clear");
        check(!TrialGuide.firstHuntContinuation(false, true, true, true, false, true), "an established adventurer repeats from floor one");
        check(!TrialGuide.firstHuntContinuation(false, true, false, true, true, true), "the floor-two clear ends the introductory continuation");
        check(!TrialGuide.firstHuntContinuation(true, true, false, true, false, true), "a player with first-hunt work still pending stays in practice");
        for(int last:List.of(6,10,15)) {
            var ending=TrialGuide.next(new TrialGuide.Facts(true,true,true,false,true,true,last,last,0,last,false,true,false,false,false,20,0,List.of()));
            check(ending.get("reason").equals("wait_return"),"last floor returns instead of waiting for a nonexistent floor "+last);
            check(ending.get("nextAction").toString().contains("自动返回入口平台"),"automatic return explained "+last);
            check(ending.get("nextCommand").equals(TrialGuide.STATUS)&&!Boolean.TRUE.equals(ending.get("canStart")),"no duplicate start at final settlement "+last);
        }
        check(TrialGuide.route().contains("全部通关自动返回入口平台"),"route explains automatic final exit");
        var practiceFighting = new TrialGuide.Facts(true,true,true,false,true,false,1,1,2,15,false,true,false,false,false,20,0,List.of());
        var practiceCleared = new TrialGuide.Facts(true,true,true,false,true,true,1,1,0,15,false,true,false,false,false,20,0,List.of());
        check(TrialGuide.next(practiceFighting, true).get("nextAction").toString().contains("清层后返回入口平台"),
                "first-hunt practice advice never promises a second floor");
        var practiceExit = TrialGuide.next(practiceCleared, true);
        check(practiceExit.get("reason").equals("wait_return") && practiceExit.get("nextAction").toString().contains("补齐护甲"),
                "cleared practice advises return and gearing");
        check(TrialGuide.next(practiceCleared).get("reason").equals("wait_next_floor"), "standard runs continue after floor one");
        for(var goal:GuildManager.Goal.values())check(TrialGuide.goal(goal)==Set.of("FLOOR","PARTY_FLOOR","FAST_FLOOR","NO_DEATH","LIGHT_FLOOR","STONE_FLOOR","WITCH_KILLS","CLAIMS").contains(goal.name()),"goal "+goal);
        var starter = UUID.randomUUID();
        var member = UUID.randomUUID();
        var visitor = UUID.randomUUID();
        var roster = new JsonObject();
        var names = new JsonArray();
        names.add(member.toString());
        names.add("0-0-0-0-1");
        var pending = new JsonObject();
        pending.addProperty("inviterUuid", visitor.toString());
        roster.add("pendingInvite", pending);
        roster.add("members", names);
        check(TrialGuide.acceptedParty(starter, null).equals(Set.of(starter)), "unavailable party data admits only the starter");
        check(TrialGuide.acceptedParty(starter, roster).equals(Set.of(starter)), "invitation does not opt a visitor in");
        roster.addProperty("inParty", true);
        check(TrialGuide.acceptedParty(starter, roster).equals(Set.of(starter, member)), "only genuinely accepted canonical UUIDs are admitted");
        var accepted=TrialGuide.acceptedParty(starter, roster);
        check(TrialGuide.absent(starter,accepted,List.of(starter,UUID.randomUUID())).equals(Set.of(member)),
                "a bystander cannot replace a missing party member");
        check(TrialGuide.absent(starter,accepted,List.of(starter, member)).isEmpty(), "all accepted members checked in");
        check(!TrialGuide.absent(starter,accepted,List.of(starter)).equals(
                TrialGuide.absent(starter,Set.of(starter, UUID.randomUUID()), List.of(starter))),
                "same-sized substitutions invalidate a solo offer");
        check(TrialGuide.entryCooldown(100, 90, 120) == 20, "failed first hunt has a short private retry deadline");
        check(TrialGuide.entryCooldown(100, 90, 0) == 0, "other parties do not inherit a failed first hunt cooldown");
        check(TrialGuide.entryCooldown(100, 280, 120) == 180, "ordinary global cooldown still applies");
        System.out.println("TrialGuideTest: "+checks+" passed");
    }
}
