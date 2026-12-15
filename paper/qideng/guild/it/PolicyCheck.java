package city.qideng.guild;

import java.util.*;
import java.nio.file.*;
import static city.qideng.guild.TrialRewardPolicy.*;

/** Test both sides of the player-save boundary with three distinct SQLite opens. */
public final class PolicyCheck {
    public static void main(String[] args) throws Exception {
        Path file=Path.of(args[0]).resolve("test.sqlite");
        UUID first=UUID.randomUUID(),second=UUID.randomUUID();
        String stamp;
        try(var db=new Ledger(file)) {
            assert db.apply(first,"event-1","test",(p,c)->{p.give("BREAD",6);c.put("TORCH",4);});
            assert !db.apply(first,"event-1","test",(p,c)->{throw new AssertionError();});
            try {
                db.update(first,"overdraw",(p,c)->{c.put("TORCH",6);p.take("BREAD",7);});
                throw new AssertionError();
            } catch(Ledger.Refused expected) {}
            assert db.town().stock("TORCH")==4 && db.page(first).count("BREAD")==6;
            stamp=db.prepare(first,"BREAD",-3).stamp();
            db.prepare(second,"BREAD",5);
        }
        try(var db=new Ledger(file)) {
            db.reconcile(first,stamp);
            db.reconcile(first,stamp);
            assert db.page(first).count("BREAD")==3;
            db.reconcile(second,null);
            assert db.page(second).count("BREAD")==0;
            stamp=db.prepare(second,"TORCH",4).stamp();
        }
        try(var db=new Ledger(file)) {
            db.reconcile(second,stamp);
            assert db.page(second).count("TORCH")==4;
            assert db.pending(first)==null && db.pending(second)==null;
            assert db.page(first).count("BREAD")==3;
        }
        var one=payout(Daily.EMPTY,true,0,2);
        assert one.items() && one.coins()==2;
        var two=payout(one.next(),false,0,2);
        assert !two.items() && two.coins()==1;
        assert payout(two.next(),false,0,2).coins()==0;
        assert payout(two.next(),false,0,5).coins()==3;
        assert payout(Daily.EMPTY,false,2,5).coins()==0;
        for(int d=0;d<3;d++) for(int i=1;i<=15;i++) {
            var r=rates(i,d);
            assert r.gear()+r.common()<=100;
            assert (i==7)==(r.gear()+r.common()==0);
        }
        assert TrialChallenge.recommended(4,1)==2 && TrialChallenge.recommended(1,6)==1;
        assert TrialChallenge.tier(2,9)==0 && TrialChallenge.tier(2,15)==2;
        var groups=List.of(List.of("a","b"),List.of("a"));
        assert !Charter.qualifies(groups,0,Set.of("a"),new HashSet<>());
        assert Charter.qualifies(groups,0,Set.of("b","a"),new HashSet<>());
        System.out.println("PASS atomic stock and pocket, duplicate receipt, interrupted transfer with/without stamp, daily caps, rank evidence");
    }
}
