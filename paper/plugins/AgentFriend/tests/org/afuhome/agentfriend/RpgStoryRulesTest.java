package org.afuhome.agentfriend;

import java.util.*;

public final class RpgStoryRulesTest {
    private static int checks;
    private static void check(boolean ok,String label){checks++;if(!ok)throw new AssertionError(label);}
    private static void rejected(Runnable task){try{task.run();throw new AssertionError("expected invalid content");}catch(IllegalArgumentException expected){checks++;}}
    private static RpgStoryRules.Stage stage(String id,RpgStoryRules.Kind kind,String ref){return new RpgStoryRules.Stage(id,id,kind,ref,"需要真实操作","/mycli world story status");}
    private static RpgStoryRules.Facts facts(boolean trained,String route,Set<String> talks,Set<String> contracts){return new RpgStoryRules.Facts(trained,trained,trained,trained,trained,route,talks,contracts);}
    public static void main(String[] args){
        var arrival=stage("arrival",RpgStoryRules.Kind.TALK_OR_GRADUATE,"yingdeng");
        var register=stage("register",RpgStoryRules.Kind.MEMBER,"");
        var route=stage("route",RpgStoryRules.Kind.ROUTE,"");
        var finish=stage("report",RpgStoryRules.Kind.TALK,"muchen");
        var chapter=new RpgStoryRules.Chapter("first_light","借一盏灯","每个人都能走自己的路。",List.of(),List.of(arrival,register,route,finish));
        var empty=facts(false,"",Set.of(),Set.of());var p=RpgStoryRules.evaluate(chapter,empty);
        check(p.completed()==0&&p.currentId().equals("arrival"),"browsing does not count as talking");
        var talked=facts(false,"",Set.of("arrival@yingdeng"),Set.of());check(RpgStoryRules.evaluate(chapter,talked).completed()==1,"nearby explicit conversation qualifies only its stage");
        var veteran=facts(true,"",Set.of(),Set.of());check(RpgStoryRules.evaluate(chapter,veteran).completed()==2,"existing qualified onboarding is recognized without reset");
        check(!RpgStoryRules.matches(arrival,new RpgStoryRules.Facts(true,true,true,true,false,"",Set.of(),Set.of())),"partial old training does not fake graduation");
        var chose=facts(true,"combat",Set.of(),Set.of());check(RpgStoryRules.evaluate(chapter,chose).currentId().equals("report"),"route selection does not fake an NPC report");
        var done=facts(true,"combat",Set.of("report@muchen"),Set.of());check(RpgStoryRules.evaluate(chapter,done).ready(),"all authoritative conditions can finish chapter");
        check(!RpgStoryRules.matches(finish,facts(true,"combat",Set.of("arrival@muchen"),Set.of())),"a visit at an earlier stage does not pre-complete the return report");
        check(!RpgStoryRules.matches(route,facts(true,"administrator",Set.of(),Set.of())),"unknown route is not a profession or permission grant");
        for(var kind:List.of(RpgStoryRules.Kind.ENROLLED,RpgStoryRules.Kind.CATALOG,RpgStoryRules.Kind.CAST,RpgStoryRules.Kind.COMMISSION)){
            var s=stage("native_proof",kind,"");check(!RpgStoryRules.matches(s,empty),kind+" needs a server proof");check(RpgStoryRules.matches(s,veteran),kind+" retains existing valid proof");
        }
        var contract=stage("camp_report",RpgStoryRules.Kind.CONTRACT,"tm_field_camp");
        check(!RpgStoryRules.matches(contract,done),"chat or combat elsewhere is not a completed commission");
        check(RpgStoryRules.matches(contract,facts(true,"combat",Set.of(),Set.of("tm_field_camp"))),"existing settled contract qualifies its story link");
        var mutable=new HashSet<String>();mutable.add("arrival@yingdeng");var frozen=facts(false,"",mutable,Set.of());mutable.clear();check(frozen.conversations().contains("arrival@yingdeng"),"fact snapshots do not borrow mutable player sets");
        check(chapter.stages().size()==4&&RpgStoryRules.evaluate(chapter,empty).completed()==0,"evaluation is read only and repeatable");
        rejected(()->stage("bad:id",RpgStoryRules.Kind.TALK,"yingdeng"));
        rejected(()->new RpgStoryRules.Chapter("bad","标题","简介",List.of(),List.of(arrival,arrival)));
        rejected(()->new RpgStoryRules.Chapter("bad","标题","简介",List.of(),List.of()));
        rejected(()->new RpgStoryRules.Stage("bad","标题",RpgStoryRules.Kind.TALK,"yingdeng","简介","/op somePlayer"));
        rejected(()->RpgStoryRules.text("line\ncommand",40));
        check(chapter.requires().isEmpty(),"no hidden mandatory farming prerequisite");
        var ready=stage("prepare_combat",RpgStoryRules.Kind.COMBAT_READY,"");
        var roleOnly=new RpgStoryRules.Facts(false,false,false,false,false,"",Set.of(),Set.of(),true,1,Set.of(),false);
        var learnedPrepared=new RpgStoryRules.Facts(false,false,false,false,false,"",Set.of(),Set.of(),true,1,Set.of(),true);
        check(!RpgStoryRules.matches(ready,roleOnly),"choosing a role does not learn or prepare combat skills");
        check(RpgStoryRules.matches(ready,learnedPrepared),"server verified prepared combat skill satisfies training");
        check(!RpgStoryRules.matches(ready,new RpgStoryRules.Facts(false,false,false,false,false,"",Set.of(),Set.of(),false,1,Set.of(),true)),"preparation without active profession cannot pass");
        var conquest=stage("clear_floor",RpgStoryRules.Kind.CONQUEST_CLEAR,"1");
        check(!RpgStoryRules.matches(conquest,learnedPrepared),"preparation and browsing are not floor completion");
        var partner=stage("summon_partner",RpgStoryRules.Kind.HAS_COMPANION,"");
        var hunt=stage("first_hunt",RpgStoryRules.Kind.KILL_HOSTILE,"2");
        var visit=stage("arrive_village",RpgStoryRules.Kind.VISIT_AREA,"world:-543:67:-439:45");
        var trial=stage("trial_warmup",RpgStoryRules.Kind.TRIAL_FLOOR,"1");
        var site=stage("camp_clear",RpgStoryRules.Kind.SITE_CLEAR,"illager_camp");
        check(!RpgStoryRules.matches(partner,empty),"missing companion blocked");
        check(!RpgStoryRules.matches(visit,empty),"unvisited area blocked");
        check(!RpgStoryRules.matches(hunt,empty),"insufficient hostile kills blocked");
        check(!RpgStoryRules.matches(trial,empty),"uncleared trial floor blocked");
        check(!RpgStoryRules.matches(site,empty),"uncleared site blocked");
        var campaignFacts=new RpgStoryRules.Facts(true,true,true,true,true,"combat",Set.of(),Set.of(),true,3,Set.of(1),true,
                true,Set.of("arrive_village"),2,2,Set.of("illager_camp"));
        check(RpgStoryRules.matches(partner,campaignFacts),"confirmed companion passes");
        check(RpgStoryRules.matches(visit,campaignFacts),"visited area passes");
        check(RpgStoryRules.matches(hunt,campaignFacts),"hostile kills pass");
        check(RpgStoryRules.matches(trial,campaignFacts),"trial floor clear passes");
        check(RpgStoryRules.matches(site,campaignFacts),"site clear passes");
        var tgt=new RpgStoryRules.Target("world",-543.5,67,-439.5,"主城");
        var staged=new RpgStoryRules.Stage("t1","标题",RpgStoryRules.Kind.VISIT_AREA,"world:-543:67:-439:45","说明","/mycli goto village",tgt);
        check(staged.target().label().equals("主城"),"optional target preserved");
        var act1DaytimeOrder=new RpgStoryRules.Chapter("act1_first_flame","第一幕","简介",List.of(),List.of(
                partner,stage("meet_dengya",RpgStoryRules.Kind.TALK,"dengya"),
                stage("first_spell",RpgStoryRules.Kind.CAST,""),
                visit,hunt));
        var beforeCast=new RpgStoryRules.Facts(true,true,false,false,false,"",Set.of("meet_dengya@dengya"),Set.of(),false,1,Set.of(),false,true,Set.of(),0,0,Set.of());
        check(RpgStoryRules.evaluate(act1DaytimeOrder,beforeCast).currentId().equals("first_spell"),"act1 guides to first_spell after talking to dengya");
        var afterVisit=new RpgStoryRules.Facts(true,true,true,true,false,"",Set.of("meet_dengya@dengya"),Set.of(),false,1,Set.of(),false,true,Set.of("arrive_village"),1,0,Set.of());
        check(RpgStoryRules.evaluate(act1DaytimeOrder,afterVisit).currentId().equals("first_hunt"),"act1 stays at first_hunt at 1/2 kills after village visit");
        var act1Done=new RpgStoryRules.Facts(true,true,true,true,false,"",Set.of("meet_dengya@dengya"),Set.of(),false,1,Set.of(),false,true,Set.of("arrive_village"),2,0,Set.of());
        check(RpgStoryRules.evaluate(act1DaytimeOrder,act1Done).ready(),"act1 completes immediately on 2nd hostile kill");
        rejected(()->stage("bad_area",RpgStoryRules.Kind.VISIT_AREA,"world:-543:67"));
        var narrated=new RpgStoryRules.Chapter("act6_cloud_horizon","第六章 · 云城远征","简介",List.of(),
                List.of(stage("visit_cloud_citadel",RpgStoryRules.Kind.VISIT_AREA,"cloud_citadel:0:129:10:60"),
                        stage("trial_floor_five",RpgStoryRules.Kind.TRIAL_FLOOR,"5"),
                        stage("clear_sunken_dynasty",RpgStoryRules.Kind.SITE_CLEAR,"sunken_dynasty")),
                List.of(new RpgStoryRules.RewardItem("NETHERITE_SCRAP",2)),"云海序章","云海终章");
        check(narrated.prologue().equals("云海序章")&&narrated.epilogue().equals("云海终章"),"chapter prologue and epilogue preserved");
        rejected(()->new RpgStoryRules.Chapter("bad_nar","第六章","简介",List.of(),List.of(visit),List.of(),"bad\nline",""));
        String camp="tm_field_camp_report", watch="tm_camp_watch_report";
        var blocked=RpgStoryRules.contractGuidance(camp,"","exam_contract_incompatible");
        check(blocked.state().equals("blocked_by_exam")&&blocked.reason().equals("exam_contract_incompatible")
                &&blocked.nextCommand().equals("/mycli guild exam status")&&!blocked.canAccept(),"exam redirects main story to its status");
        var unblocked=RpgStoryRules.contractGuidance(camp,"","available");
        check(unblocked.canAccept()&&unblocked.nextCommand().equals("/mycli guild accept "+camp),"eligibility restores exact contract command");
        check(RpgStoryRules.contractGuidance(camp,watch,"another_contract_active").state().equals("blocked_by_other"),"camp watch is a different contract");
        check(RpgStoryRules.contractGuidance(camp,camp,"another_contract_active").inProgress(),"the original main contract stays in progress");
        check(RpgStoryRules.contractGuidance(camp,"","rank_required").nextCommand().equals("/mycli tasks info "+camp),"rank block only recommends a read");
        check(RpgStoryRules.contractGuidance(camp,"","paused").state().equals("paused"),"paused contract retains its original identity");
        System.out.println("RpgStoryRulesTest: "+checks+" checks passed");
    }
}
