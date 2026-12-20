package city.qideng.guild;

import java.nio.file.*;
import java.util.*;

import static city.qideng.guild.Ledger.*;

public final class HarborCases {
    private static void check(boolean pass,String message) { if(!pass) throw new AssertionError(message); }
    private static void refused(Runnable callback) {
        try { callback.run();throw new AssertionError("stale order was accepted"); }
        catch(Ledger.Refused expected) { }
    }
    static void advance(Ledger db,int phase,long today) {
        if(phase!=db.town().harbor.built+1 || phase<1 || phase>5 || db.town().harbor.building!=-1)
            throw new IllegalStateException("wrong stage");
        if(phase>1) {
            check(!db.town().harbor.ready(today-1),"early work");
            db.update(null,"simulation advances a day",(u,c)->c.harbor.nextBuild=today);
        }
        int seq=0;
        for(var lot:Tide.PLANS.get(phase-1).needs()) {
            int left=lot.cases();
            while(left>0) {
                int count=Math.min(Tide.LIMIT,left);
                UUID who=new UUID(0x22AA11L+phase,++seq);
                db.update(who,"synthetic supplies",(u,c)->{
                    if(phase==1) Tide.vote(u,c,true);
                    u.give(lot.kind(),count*lot.count());
                    Tide.donate(u,c,phase,lot,count,today);
                    check(u.count(lot.kind())==0 && u.harbor.credit==(1<<(phase-1)),"incorrect deposit");
                });
                left-=count;
            }
        }
        check(db.town().harbor.ready(today),"project not fully funded");
    }
    private static void test(Path tmp) throws Exception {
        if(Files.exists(tmp)) throw new IllegalArgumentException();
        try(var db=new Ledger(tmp)) {
            long today=today();
            db.update(null,"new day",(u,c)->c.day=today);
            for(int phase=1;phase<=5;phase++) {
                advance(db,phase,today);
                int n=phase;
                var id=new UUID(0x22AA11L+phase,1L);
                var need=Tide.PLANS.get(phase-1).needs().getFirst();
                refused(()->db.update(id,"over",(u,c)->Tide.donate(u,c,n,need,1,today)));
                refused(()->db.update(id,"early reward",Tide::claim));
                db.apply(null,"tide:begin:"+n,"start",(u,c)->Tide.start(c,n,today));
                db.apply(null,"tide:finish:"+n,"finish",(u,c)->Tide.finish(c,n,today));
                check(!db.apply(null,"tide:finish:"+n,"replay",(u,c)->{throw new AssertionError();}),"replayed lot");
                db.update(id,"claim",Tide::claim);
                refused(()->db.update(id,"overclaim",Tide::claim));
                check(db.page(id).count("EMERALD")==5 && db.town().harbor.nextBuild==today+1,"shares");
                refused(()->db.update(id,"vote again",(u,c)->Tide.vote(u,c,false)));
            }
            check(db.town().harbor.done() && db.town().harbor.vermilion(),"not completed");
            UUID helper=UUID.randomUUID(),sailor=UUID.randomUUID();
            for(int round=1;round<=8;round++) {
                int n=round;
                db.update(helper,"supply",(u,c)->{
                    for(int i=0;i<3;i++) Tide.mark(u,c,n,i);
                    int need=c.harbor.rationNeed();
                    u.give("BREAD",need*3);
                    for(int i=0;i<need;i++) Tide.supplies(u,c,n);
                    Tide.awaken(c,n,4);
                });
                refused(()->db.update(helper,"duplicate",(u,c)->Tide.awaken(c,n,4)));
                db.update(sailor,"encounter",(u,c)->{
                    Tide.assist(u,c,n);
                    while(c.harbor.health>0) Tide.hit(u,c,n,18,today+n);
                });
                refused(()->db.update(sailor,"stale",(u,c)->Tide.hit(u,c,n,1,today)));
                refused(()->db.update(sailor,"too early",(u,c)->Tide.next(c,today+n)));
                db.update(null,"next",(u,c)->Tide.next(c,today+n+1));
                refused(()->db.update(helper,"stale lantern",(u,c)->Tide.mark(u,c,n,0)));
            }
            for(UUID id:List.of(helper,sailor)) {
                check(db.page(id).harbor.owed(db.town().harbor)==8,"lost a tide");
                db.update(id,"claim",Tide::claim);
                check(db.page(id).count("EMERALD")==24 && db.page(id).count("PRISMARINE_SHARD")==16,"wrong sum");
                refused(()->db.update(id,"duplicate",Tide::claim));
            }
        }
        try(var db=new Ledger(tmp)) {
            check(db.town().harbor.built==5 && db.town().harbor.defeated==8,"failed to persist");
            System.out.println("PASS 5 project stages, 8 tides, overnight, replay, duplicate vote, offline awards and restart");
        }
    }
    public static void main(String[] args) throws Exception {
        if(args.length==1) { test(Path.of(args[0]));return; }
        // The only persistent use is on our stopped synthetic localhost fixture.
        Path path=Path.of(args[0]).toRealPath();
        var props=Files.readAllLines(path.resolve("server.properties"));
        if(!path.getFileName().toString().startsWith("qd-") ||
           !props.containsAll(List.of("server-ip=127.0.0.1","level-name=lab")) ||
           !Files.isRegularFile(path.resolve("synthetic.quay"))) throw new IllegalArgumentException("test copy required");
        try(var db=new Ledger(path.resolve("plugins/QidengGuild/guild.sqlite"))) {
            advance(db,Integer.parseInt(args[1]),today());
        }
    }
}
