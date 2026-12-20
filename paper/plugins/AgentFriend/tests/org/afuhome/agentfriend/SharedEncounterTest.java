package org.afuhome.agentfriend;

import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;

public final class SharedEncounterTest {
    private static int checks;
    private static void check(boolean condition,String why) {
        if(!condition)throw new AssertionError(why);
        checks++;
    }
    public static void main(String[] args) {
        var a = new UUID(0,1);
        var b = new UUID(0,2);
        var encounter = new SharedEncounter();
        encounter.retain(Set.of());
        check(encounter.observe(List.of(),100)==null, "empty room stays quiet");
        check(encounter.announce(a,"arming")&&!encounter.announce(a,"arming"),"one warning per visit");
        check(encounter.announce(b,"arming"),"newcomer hears warning");
        var first = encounter.observe(List.of(a),200);
        check(first.starter().equals(a)&&first.firstNotice()&&first.remainingMs()==6000,"six second warning");
        encounter.retain(Set.of(a,b));
        var next = encounter.observe(List.of(b,a),3200);
        check(!next.firstNotice()&&next.starter().equals(a)&&next.remainingMs()==3000,"newcomer cannot restart countdown");
        check(encounter.observe(List.of(a,b),6199).remainingMs()==1,"no early opening");
        check(encounter.observe(List.of(a,b),6200).remainingMs()==0,"fires on deadline");
        encounter.retain(Set.of(b));
        var replacement = encounter.observe(List.of(b),6300);
        check(replacement.firstNotice()&&replacement.starter().equals(b)&&replacement.remainingMs()==6000,"absent leader not reused");
        encounter.retain(Set.of());
        check(encounter.remaining(6400)==0&&encounter.announce(a,"arming"),"departure cancels warning");
        check(encounter.observe(List.of(a),7000).remainingMs()==6000,"fresh visit");
        check(encounter.observe(List.of(),8000)==null&&encounter.remaining(8000)==0,"lost eligibility");
        encounter.failed();
        encounter.retain(Set.of(a,b));
        check(encounter.blocked()&&encounter.observe(List.of(a,b),20000)==null,"no repeating failed start");
        encounter.retain(Set.of(b));
        check(encounter.blocked(),"no retry when only one visitor leaves");
        encounter.retain(Set.of());
        check(!encounter.blocked()&&encounter.observe(List.of(b),30000).firstNotice(),"new visit can try again");

        long won=500_000L, left=won+SharedEncounter.RETURN_MS;
        check(SharedEncounter.remainingCooldown(0,won)==0,"no prior run");
        check(SharedEncounter.remainingCooldown(left,won)==150_000,"return plus rest");
        check(SharedEncounter.remainingCooldown(left,left)==120_000,"rest begins after evacuation");
        check(SharedEncounter.remainingCooldown(left,left+119999)==1,"still locked");
        check(SharedEncounter.remainingCooldown(left,left+120000)==0,"deadline opens");
        check(SharedEncounter.remainingCooldown(won,won)==120_000,"no evacuation penalty for failed run");
        check(SharedEncounter.open(true,0,false,true),"ordinary ruin");
        check(!SharedEncounter.open(false,0,false,true),"unknown layout");
        check(!SharedEncounter.open(true,1,false,true),"formal floor");
        check(!SharedEncounter.open(true,0,true,true),"chapter");
        check(!SharedEncounter.open(true,0,false,false),"no known safe exit");
        var camp=List.of(-1645,65,-2547);
        var tomb=List.of(-259,63,386);
        check(SharedEncounter.surveyedExit("illager_camp","world",camp).equals(List.of(-1673,68,-2528)),"trail");
        check(SharedEncounter.surveyedExit("sunken_dynasty","aincrad",tomb).equals(List.of(-275,64,489)),"shore");
        check(SharedEncounter.surveyedExit("illager_camp","aincrad",camp).isEmpty(),"wrong world");
        check(SharedEncounter.surveyedExit("illager_camp","world",List.of(-1644,65,-2547)).isEmpty(),"moved entrance");
        check(SharedEncounter.surveyedExit("other","aincrad",tomb).isEmpty(),"wrong site");
        var wave=Map.of("wave",2,"totalWaves",3);
        var lifecycle=Map.of("startPolicy","walk_in","requiresQuest",false);
        var merged=SharedEncounter.details(wave,lifecycle);
        check(merged.entrySet().containsAll(wave.entrySet()) && merged.entrySet().containsAll(lifecycle.entrySet()),"preserve wave detail");
        check(SharedEncounter.details(null,lifecycle).equals(lifecycle),"ordinary room");
        System.out.println("SharedEncounterTest: "+checks+" checks passed");
    }
}
