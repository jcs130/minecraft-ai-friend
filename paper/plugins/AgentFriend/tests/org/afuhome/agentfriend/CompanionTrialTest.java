package org.afuhome.agentfriend;

import java.util.*;

public final class CompanionTrialTest {
    static int cases;
    static void check(boolean valid) {if(!valid)throw new AssertionError("check "+cases);cases++;}
    public static void main(String[] args){
        var a=new CompanionTrial();
        var player=UUID.randomUUID();var maid=UUID.randomUUID();var other=UUID.randomUUID();
        String key="tower:"+UUID.randomUUID(),room=key+":2";
        String card="db_20261215_team_day";
        check(CompanionTrial.qualification(card,2,2,false,false,50,100,101).equals("companion_in_combat"));
        check(CompanionTrial.qualification(card,2,2,true,false,50,100,101).equals("teammate"));
        check(CompanionTrial.qualification(card,2,1,false,false,50,100,101).isEmpty());
        check(CompanionTrial.qualification(card,2,2,false,false,50,0,101).isEmpty());
        check(CompanionTrial.qualification(card,2,2,false,false,110,100,120).isEmpty());
        check(CompanionTrial.qualification(card,2,2,false,false,0,310,101).isEmpty());
        check(CompanionTrial.qualification("pair_teach",0,2,false,true,50,100,101).isEmpty());
        check(CompanionTrial.qualification("pair_teach",0,2,true,false,50,100,101).isEmpty());
        check(CompanionTrial.qualification("pair_teach",0,2,true,true,50,100,101).equals("novice_teammate"));
        for(String id : List.of("tm_field_team_day", card+"_extra", "db_20261215_other")) {
            check(CompanionTrial.qualification(id,2,2,false,false,0,100,101).isEmpty());
            check(CompanionTrial.qualification(id,2,2,true,false,50,0,101).equals("teammate"));
        }
        a.record(player,player,room,5);
        check(a.witness(player,room)==null);
        a.record(player,maid,room,100);
        check(a.witnessed(player,room,maid)==100);
        check(a.witnessed(other,room,maid)==0);
        check(a.witnessed(player,room,other)==0);
        check(a.witnessed(player,key+":3",maid)==0);
        check(a.witnessed(player,"site:other:2",maid)==0);
        check(a.charge(key));check(!a.charge(key));
        check(!a.spent("tower:other"));
        var b=new CompanionTrial();b.restore(a.save());
        check(b.spent(key));check(!b.charge(key));
        check(b.witness(player,room)==null);
        check(b.charge("site:other"));b.end(key);
        check(b.spent("site:other"));check(!b.spent(key));
        a.end(key);check(a.witness(player,room)==null);
        check(!CompanionTrial.withinWindow(0,120));
        check(!CompanionTrial.withinWindow(1000,999));
        check(CompanionTrial.withinWindow(1000,11000));
        check(CompanionTrial.withinWindow(1000,25999));
        check(!CompanionTrial.withinWindow(1000,26000));
        check(CompanionTrial.phase("ready",false,CompanionTrial.COOP).equals("awaiting_submission"));
        check(CompanionTrial.phase("active",false,CompanionTrial.COOP).equals("awaiting_team_clear"));
        check(CompanionTrial.phase("active",false,CompanionTrial.CLEAR).equals("awaiting_full_run"));
        check(!CompanionTrial.phase("submitted",false,CompanionTrial.COOP).equals("issued"));
        check(CompanionTrial.phase("submitted",true,CompanionTrial.COOP).equals("issued"));
        check(!CompanionTrial.combatExam("shelter_basic"));
        check(CompanionTrial.combatExam("cooperation_basic"));
        String id=UUID.randomUUID().toString();
        var request=DungeonAdvice.parse(("dungeon choose seal "+id+" --json").split(" "));
        check(request.json()&&request.args()[3].equals(id));
        for(String bad:List.of("choose xxx "+id,"choose escort invalid","choose seal "+id+" x","choose seal")){
            try{DungeonAdvice.parse(("dungeon "+bad).split(" "));throw new AssertionError(bad);}
            catch(IllegalArgumentException expected){cases++;}
        }
        var hp=new CompanionTrial();
        var body=UUID.randomUUID();
        var trio=Set.of(player,maid,other);
        hp.attach("trial",player,maid);
        check(hp.seats("trial",trio).equals(Set.of(player,other)));
        check(hp.seats("trial",Set.of(player,maid)).equals(Set.of(player)));
        check(hp.exposed("trial",hp.seats("trial",Set.of(player,maid)).size(),1,true));
        check(!hp.exposed("trial",hp.seats("trial",trio).size(),1,true));
        check(hp.seats("other",trio).equals(trio));
        check(hp.seats("trial",Set.of(maid,other)).size()==2); // independent participant
        check(!hp.exposed("trial",0,0,true));
        check(!hp.exposed("trial",1,0,true));
        check(!hp.exposed("trial",2,1,true));
        check(!hp.exposed("trial",2,2,false));
        check(hp.exposed("trial",1,1,true));
        check(hp.exposed("trial",2,2,true));
        check(!hp.exposed("trial",2,1,true)); // first revival, even before the next tick
        check(!hp.exposed("trial",3,2,true));
        check(hp.hit("trial",body,10,Double.NaN,10)<0);
        check(hp.hit("trial",body,10,-1,10)<0);
        check(hp.hit("trial",body,10,9,10)==1);
        check(hp.hit("trial",body,1,2,19)<0);
        check(!hp.fallen("trial"));
        check(hp.hit("trial",body,1,2,20)==0 && hp.fallen("trial"));
        check(hp.hit("trial",body,1,2,35)<0);
        check(!hp.fallen("another"));
        check(!hp.exposed("trial",1,1,true));
        check(hp.charge("trial"));
        hp.checkpoint("trial");
        check(hp.seats("trial",trio).equals(trio));
        check(!hp.exposed("trial",1,1,true));
        check(!hp.fallen("trial")&&hp.spent("trial")&&!hp.charge("trial"));
        hp.end("trial");
        check(!hp.spent("trial"));
        System.out.println("CompanionTrialTest "+cases+" checks passed");
    }
}
