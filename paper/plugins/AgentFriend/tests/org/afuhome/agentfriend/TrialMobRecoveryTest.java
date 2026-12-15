package org.afuhome.agentfriend;

import java.util.*;
import static org.afuhome.agentfriend.TrialMobRecovery.Step.*;

public final class TrialMobRecoveryTest {
    private static int count;
    private static void check(boolean pass) {
        if (!pass) throw new AssertionError("recovery check "+count);
        count++;
    }
    private static TrialMobRecovery.Step step(long idle, Long hit, Long hurt, Long shot, Long tried, boolean visible) {
        return TrialMobRecovery.step(100_000,100_000-idle,hit,hurt,shot,tried,49,visible);
    }
    public static void main(String[] args) {
        check(step(11_999,null,null,null,null,true)==WAIT);
        check(step(12_000,null,null,null,null,true)==WALK);
        check(step(12_000,null,null,99_000L,null,true)==WAIT);
        check(step(23_999,null,null,99_000L,null,true)==WAIT);
        check(step(24_000,null,null,99_000L,null,true)==WALK);
        check(step(12_000,null,null,99_000L,null,false)==WALK);
        check(step(70_000,95_000L,null,null,null,true)==WAIT);
        check(step(70_000,null,93_000L,null,65_000L,true)==WAIT);
        check(step(70_000,null,85_000L,null,65_000L,true)==WALK);
        check(step(45_000,null,null,null,94_001L,false)==WAIT);
        check(step(45_000,null,null,null,94_000L,false)==RELOCATE);
        check(step(45_000,null,null,99_900L,94_000L,true)==RELOCATE);
        check(step(5_000,null,null,null,94_000L,true)==WAIT);
        check(step(20_000,null,null,null,73_000L,false)==WALK);
        check(TrialMobRecovery.step(100_000,20_000,null,null,null,85_000L,36,true)==WAIT);
        // A real 4th-floor failure put a blaze and a magma cube on the same +X tile.
        // Simulate a full sector including a blocked cell, a noncolliding player and ten mobs.
        Set<String> occupied=new HashSet<>(List.of("5,0","-5,0","0,5","0,-5"));
        for(int unit=0;unit<10;unit++) {
            UUID id=new UUID(unit,unit); // intentionally colliding hashcodes
            Set<String> ring=new HashSet<>();
            String first=null;
            for(int i=0;i<TrialMobRecovery.size();i++) {
                var o=TrialMobRecovery.offset(id,i);
                double d=Math.hypot(o[0],o[1]);
                check(d>=5&&d<6);
                String key=o[0]+","+o[1];
                check(ring.add(key));
                if(first==null&&!occupied.contains(key))first=key;
                int was=o[0]; o[0]=0;
                check(TrialMobRecovery.offset(id,i)[0]==was);
            }
            check(first!=null&&occupied.add(first));
        }
        System.out.println("PASS "+count+" trial recovery checks");
    }
}
