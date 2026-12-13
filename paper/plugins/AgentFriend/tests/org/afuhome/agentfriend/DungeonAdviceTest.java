package org.afuhome.agentfriend;
import java.util.*;
import com.google.gson.*;

public final class DungeonAdviceTest {
    static int checks;
    static void check(boolean ok,String name){if(!ok)throw new AssertionError(name);checks++;}
    static Map<String,Object> facts(Object... pairs){Map<String,Object> out=new HashMap<>();out.put("configured",true);out.put("firstRoom","world 1,2,3");for(int n=0;n<pairs.length;n+=2)out.put(pairs[n].toString(),pairs[n+1]);return out;}
    static Map<String,Object> advice(Object... pairs){return DungeonAdvice.evaluate("undead_crypt","亡灵墓穴",facts(pairs));}
    static Map<String,Object> run(Object... pairs){
        var out=new LinkedHashMap<String,Object>();
        DungeonAdvice.runStep(out,"undead_crypt",facts(pairs));
        return out;
    }
    static Map<?,?> step(Map<String,Object> out){return (Map<?,?>)out.get("nextStep");}
    static void state(String expected,Object... pairs){var out=advice(pairs);check(expected.equals(out.get("state")),expected);check(!(boolean)out.get("waitAtEntrance"),"no endless entrance waiting");}
    static void invalid(String... args){try{DungeonAdvice.parse(args);throw new AssertionError("accepted invalid args "+Arrays.toString(args));}catch(IllegalArgumentException expected){checks++;}}
    public static void main(String[] args){
        var mine=new DungeonAdvice.Outing("deep_mineworks",9,true,100);
        var frost=new DungeonAdvice.Outing("frost_keep",13,false,0);
        var forge=new DungeonAdvice.Outing("ember_foundry",14,false,0);
        check(List.of(mine,frost,forge).stream().min(DungeonAdvice.Outing.orderFor(5)).orElseThrow()==mine,"new adventurer gets reachable route first");
        check(List.of(mine,frost,forge).stream().min(DungeonAdvice.Outing.orderFor(17)).orElseThrow()==forge,"veteran gets new level-appropriate route");
        var untriedMine=new DungeonAdvice.Outing("deep_mineworks",9,false,0);
        check(List.of(new DungeonAdvice.Outing("old",10,true,80),untriedMine).stream().min(DungeonAdvice.Outing.orderFor(10)).orElseThrow()==untriedMine,"unclaimed expedition before a replay");
        check(DungeonAdvice.preparation("ember_foundry",1).party().contains("侧后方"),"forge boss response");
        check(DungeonAdvice.preparation("frost_keep",1).party().contains("横移"),"frost boss response");
        check(DungeonAdvice.preparation("void_citadel",20).recommendedLevel()>=20,"recommendation honors configured minimum");
        state("travel");state("ready","atFirstRoom",true);state("approach","atSite",true);
        state("approach","nearApproach",true);
        check(advice("nearApproach",true).get("nextCommand").equals("/mycli dungeon info undead_crypt"),"nearby discovery never asks for repeated paid travel");
        check(advice("nearApproach",true).get("nextAction").toString().contains("首室坐标不是入口"),"nearby is not entrance or first room");
        state("ready","atFirstRoom",true,"nearApproach",true);
        state("approach","loadoutReady",false,"nearApproach",true,"missingLoadout","靴子");
        check(advice("loadoutReady",false,"atFirstRoom",true,"missingLoadout","靴子").get("nextAction").toString().contains("确认缺装风险"),"equipment warning offers a way to enter");
        String token=java.util.UUID.randomUUID().toString();
        var confirmed=DungeonAdvice.parse(new String[]{"dungeon","enter","void_citadel","--confirm",token,"--json"});
        check(confirmed.confirmation().equals(token)&&confirmed.args().length==3&&confirmed.json(),"confirmation leaves the dungeon action and parsing intact");
        check(advice("atFirstRoom",true).get("nextCommand").equals("/mycli dungeon start undead_crypt normal"),"idle false never interpreted as closed");
        state("unavailable","configured",false);state("cooldown","cooldownMs",12001L);
        check(advice("cooldownMs",12001L).get("retryAfterMs").equals(12001L),"actual cooldown not an invented fixed wait");
        state("occupied","occupied",true);state("joinable","occupied",true,"joinable",true,"atFirstRoom",true);
        state("blocked","otherActivity",true);
        state("requirements","admissionReason","COMBAT_LEVEL_REQUIRED","admissionHint","练级","admissionCommand","/mycli rpg status");
        state("fault_paused","participant",true,"phase","fighting","faulted",true);
        check(!advice("participant",true,"faulted",true).get("nextCommand").toString().contains("start"),"fault never recommends new start");
        state("paused","participant",true,"paused",true);state("muster","participant",true,"phase","muster");
        check(DungeonAdvice.label("paused").equals("原场次已暂停，进度保留"),"paused run label");
        state("moving","participant",true,"phase","moving","target","world 4,5,6");
        state("fighting","participant",true,"phase","fighting","remainingMobs",3,"target","world 4,5,6");
        state("returning","participant",true,"phase","returning");state("claimable","pendingReward",true);
        var bounds=Map.of("min",List.of(1,2,3),"max",List.of(6,7,8));
        var room=run("participant",true,"phase","fighting","world","aincrad","sameWorld",true,"combatBounds",bounds);
        check(step(room).get("kind").equals("reach_room")&&step(room).get("bounds").equals(bounds),"walk into current room region, then fight");
        check(room.get("nextCommand").equals("")&&room.get("statusCommand").equals("/mycli dungeon status undead_crypt --json"),"status polling is not the next action");
        var westTurn = new BeaconExpedition.Point(789, 69, -1209);
        var hall = new BeaconRoute(List.of(new BeaconExpedition.Point(808, 69, -1210),
                new BeaconExpedition.Point(798, 69, -1210), westTurn, new BeaconExpedition.Point(785, 69, -1203)));
        var firstPoint = hall.next(806.5, 69, -1209.5).orElseThrow();
        check(firstPoint.x()==798, "the prior checkpoint must lead west along the corridor");
        check(hall.next(799.0, 69, -1209.5).orElseThrow().equals(westTurn), "reaching a waypoint leads to the next turn");
        check(hall.next(795.5, 69, -1223.5).isEmpty(), "the unsupported detour is too far from the verified corridor");
        check(hall.next(795.5, 78, -1209.5).isEmpty(), "a floor above the route does not get its waypoints");
        var guided = run("participant",true,"phase","moving","world","aincrad","sameWorld",true,"atSite",true,
                "runId","old-run","waypoint",firstPoint.coordinates(),"combatBounds",bounds);
        check(firstPoint.coordinates().equals(step(guided).get("waypoint"))
                && "old-run".equals(step(guided).get("runId")) && bounds.equals(step(guided).get("bounds")),
                "walking guidance stays on the original run and preserves arrival bounds");
        check(!step(run("participant",true,"phase","moving","world","aincrad","sameWorld",false,
                "waypoint",firstPoint.coordinates())).containsKey("waypoint"), "no waypoints in another dimension");
        check(step(run("participant",true,"phase","fighting","insideCombatArea",true)).get("kind").equals("defeat_enemies"),"don't send an in-room fighter walking again");
        check(step(run("participant",true,"phase","moving","insideCombatArea",true,"objective","调查北廊印记")).get("kind").equals("room_objective"),"in-room objective takes priority over polling");
        var paused=run("participant",true,"paused",true,"playable",true,"sameWorld",false,"world","aincrad","returnBy",1234L,"checkpoint",List.of(4,5,6));
        check(step(paused).get("kind").equals("return_to_run")&&step(paused).get("returnBy").equals(1234L)&&step(paused).get("near").equals(List.of(4,5,6)),"preserve the original checkpoint return deadline");
        check(paused.get("nextAction").toString().contains("正常维度通道")&&paused.get("nextCommand").equals(""),"no invalid travel for enrolled party, no coordinate-only cross-world walk");
        check(step(run("participant",true,"paused",true,"playable",true,"atSite",true)).get("kind").equals("await_unpause"),"arrival resumes the same run automatically");
        String firstRun="12345678-1234-1234-1234-123456789abc";
        String partnerId="00000000-0000-4000-8000-000000000002";
        var exactJoin=DungeonAdvice.parse(new String[]{"dungeon","join","undead_crypt",firstRun,partnerId,"--json"});
        check(exactJoin.json()&&exactJoin.args()[3].equals(firstRun)&&exactJoin.args()[4].equals(partnerId),"companion join retains exact run and partner");
        check(DungeonAdvice.parse(new String[]{"dungeon","join","undead_crypt"}).args().length==3,"ordinary join remains unchanged");
        invalid("dungeon","join","undead_crypt",firstRun);
        invalid("dungeon","join","undead_crypt",firstRun,"latest");
        String command="/mycli dungeon rejoin undead_crypt "+firstRun;
        var returnStep=run("participant",true,"phase","moving","returnAllowed",true,"runId",firstRun,
                "returnBy",1234L,"world","aincrad","checkpoint",List.of(4,5,6));
        check(step(returnStep).get("kind").equals("return_to_run")&&step(returnStep).get("command").equals(command)
                &&step(returnStep).get("runId").equals(firstRun),"late original member can rejoin the resumed run before the original deadline");
        check(returnStep.get("nextCommand").equals(command),"return command replaces normal room walking when cross-dimension return is available");
        check(run("participant",false,"returnAllowed",true).isEmpty(),"foreign caller has no saved checkpoint guidance");
        var parsedReturn=DungeonAdvice.parse(new String[]{"dungeon","rejoin","undead_crypt",firstRun,"--json"});
        check(parsedReturn.json()&&parsedReturn.args()[3].equals(firstRun),"rejoin parser preserves exact original run identity");
        invalid("dungeon","rejoin","undead_crypt");
        invalid("dungeon","rejoin","undead_crypt","latest");
        invalid("dungeon","rejoin","undead_crypt",firstRun,"normal");
        UUID first=UUID.randomUUID(),second=UUID.randomUUID(),visitor=UUID.randomUUID();
        var window=new DungeonReturnWindow(1234L,Set.of(first,second));
        var once=window.without(first);
        check(window.allows(first,1233)&&!once.allows(first,1233),"performed return revokes only the one member");
        check(once.allows(second,1233)&&!once.allows(visitor,1),"second original member stays eligible, outsider is denied");
        check(!once.allows(second,1234)&&once.deadline()==window.deadline(),"first arrival and exact expiry cannot extend the window");
        check(DungeonReturnWindow.deadline(950L,100L,50L,300L,1000L)==1150L,"global run timeout bounds return window");
        check(DungeonReturnWindow.deadline(0L,100L,0L,300L,1000L)==0L,"running without prior pause cannot create a permit");

        check(step(run("participant",true,"paused",true,"downed",true)).get("kind").equals("await_rescue"),"downed member stays behind rescue rules");
        var recovery=run("participant",true,"faulted",true,"paused",true);
        check(step(recovery).get("kind").equals("recover_fault")&&recovery.get("nextCommand").equals("/mycli dungeon resume"),"fault still needs explicit resume");
        check(step(run("participant",true,"phase","returning")).get("kind").equals("await_settlement"),"returning never sends the player to a prior room");
        check(run("participant",false,"phase","fighting","combatBounds",bounds).isEmpty(),"no own-run guidance for a nonparticipant");
        check(DungeonAdvice.absenceReason(false,false).equals("all_offline"),"actual offline parties keep the legacy reason");
        check(DungeonAdvice.absenceReason(true,false).equals("no_available_participants"),"dead or spectator online member isn't labeled offline");
        check(DungeonAdvice.absenceReason(true,true).equals("all_outside_site"),"living outside member has a distinct reason");
        check(advice("pendingReward",true).get("nextCommand").equals("/mycli dungeon claim undead_crypt"),"saved reward never requires rerun");
        JsonObject frozen=new JsonObject();frozen.addProperty("ready",false);frozen.addProperty("current",0);frozen.addProperty("target",1);frozen.addProperty("phase","perform_action");
        String before=frozen.toString();JsonObject attached=DungeonAdvice.attach(frozen,advice());
        check(frozen.toString().equals(before),"guidance does not rewrite frozen progress");check(attached.get("current").getAsInt()==0,"no invented clear credit");
        check(attached.get("phase").getAsString().equals("travel"),"task gets actual next step");
        frozen.addProperty("ready",true);check(DungeonAdvice.attach(frozen,advice())==frozen,"finished objective remains submit-ready");
        var request=DungeonAdvice.parse(new String[]{"dungeon","start","undead_crypt","normal","--json"});
        check(request.json()&&request.args().length==4&&request.args()[1].equals("start"),"json is formatting, not a separate query-only action");
        check(DungeonAdvice.parse(new String[]{"dungeon"}).args()[1].equals("list"),"bare dungeon discovers existing group");
        check(DungeonAdvice.parse(new String[]{"dungeon","list","--page","2"}).page()==2,"bounded pagination");
        check(DungeonAdvice.parse(new String[]{"dungeon","info","undead_crypt","--verbose"}).verbose(),"detail opt in");
        for(String action:List.of("start","join","info","travel","claim","leave")){
            var menu=DungeonAdvice.menuArgs(action,"aincrad_01","normal");
            check(DungeonAdvice.parse(menu).args()[1].equals(action),"menu must submit valid arguments for "+action);
            check(menu.length==(action.equals("start")?4:action.equals("leave")?2:3),"only start carries difficulty; leave has no site");
        }
        check(!advice("participant",true,"phase","muster").get("nextAction").toString().contains("主动 join"),"muster describes automatic membership");
        check(advice("occupied",true,"joinable",true).get("nextAction").toString().contains("自动同队"),"mid-run visitors receive the actual join policy");
        invalid("dungeon","start");invalid("dungeon","start","undead_crypt","secret");invalid("dungeon","start","undead_crypt","normal","extra");
        invalid("dungeon","travel","../world");invalid("dungeon","info","undead_crypt","--page","2");invalid("dungeon","list","--page","0");
        invalid("dungeon","list","--json","--json");invalid("dungeon","list","--unknown");invalid("dungeon","list","--page");
        invalid("dungeon","menu","--json");
        for(String id:List.of("undead_crypt","creeping_crypt","bunker","illager_camp","aincrad_01")){
            var p=DungeonAdvice.preparation(id,1);check(p.stars()>=1&&p.stars()<=5&&p.recommendedLevel()>=1,"all live sites get preparation");
            check(p.party().contains("可单人"),"party advice does not invent a minimum team size");
        }
        for(String role:List.of("warrior","mage","priest","tank"))check(DungeonAdvice.skill(role).length()<80,"bounded current profession advice");
        System.out.println("Dungeon advice: "+checks+" checks passed");
    }
}
