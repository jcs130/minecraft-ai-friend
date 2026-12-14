package org.afuhome.agentfriend;

import com.google.gson.JsonObject;
import java.util.*;
import java.util.concurrent.atomic.AtomicInteger;
import static org.afuhome.agentfriend.ShelterReview.*;

public final class ShelterReviewTest {
    private static int passed;
    private static void expect(Object expected,Object actual){
        if(!Objects.equals(expected,actual))throw new AssertionError("case "+passed+" expected "+expected+" got "+actual);
        passed++;
    }
    private static final List<String> roof=List.of("0,2,0,OAK_PLANKS","1,2,0,OAK_PLANKS","0,2,1,OAK_PLANKS");
    private static final String valid="{\"roof\":true,\"support\":true,\"space\":true,\"bedInside\":true}";
    private static final StarterHouseValidator.Pos foot=new StarterHouseValidator.Pos(5,65,5);
    public static void main(String[] args)throws Exception{
        expect("ready",ShelterVisionModel.parse(valid));
        for(String key:List.of("support","space","bedInside","roof"))
            expect("visual_"+key,ShelterVisionModel.parse(valid.replace(key+"\":true",key+"\":false")));
        for(String bad:List.of("null","{}",valid.replace("true","1"),valid.replaceFirst("true","null"),
                valid.replaceFirst("true","\"true\""),valid+"{}",valid.replace("bedInside","other"),
                valid.replaceFirst("true","true,\"roof\":true"),valid.substring(0,15),valid+"x"," ".repeat(501)))
            expect("review_unclear",ShelterVisionModel.parse(bad));

        UUID owner=UUID.randomUUID(),run=UUID.randomUUID(),world=UUID.randomUUID();
        var a=new Frame(new Key(owner,run,world,foot,"first"),roof);
        var b=new Frame(new Key(owner,run,world,foot,"rebuilt"),roof);
        var jobs=new ArrayDeque<Runnable>();
        var calls=new AtomicInteger();
        long time=1_800_000_000_000L;
        var engine=new ShelterReview((cells,now)->{
            calls.incrementAndGet();
            return new ShelterVisionModel.Decision("ready","b".repeat(64),now);
        },jobs::addLast,STABLE_MS);
        try{
            var lids=new Frame(new Key(owner,run,world,foot,"two"),List.of("0,2,0,STONE","1,2,0,STONE","1,3,0,STONE","0,2,1,TORCH"));
            expect("visual_roof",engine.evaluate(lids,time));
            expect("visual_roof",engine.evaluate(lids,time+STABLE_MS));
            expect(0,jobs.size());
            expect("review_pending",engine.evaluate(a,time));
            expect("review_pending",engine.evaluate(a,time+STABLE_MS-1));
            expect(0,jobs.size());
            time+=STABLE_MS;
            for(int i=0;i<3;i++)expect("review_pending",engine.evaluate(a,time));
            expect(1,jobs.size());
            expect("review_pending",engine.evaluate(b,time));
            jobs.removeFirst().run(); // Late verdict for the old house.
            expect("review_pending",engine.evaluate(b,time+STABLE_MS));
            expect(false,engine.evidence(owner,run,"ready").has("imageSha256"));
            jobs.removeFirst().run();
            time+=STABLE_MS;
            expect("ready",engine.evaluate(b,time));
            expect("rebuilt",engine.evidence(owner,run,"ready").get("sceneSha256").getAsString());
            expect(false,engine.evidence(owner,UUID.randomUUID(),"ready").has("imageSha256"));
            expect("ready",engine.evaluate(b,time+ACCEPT_MS-1));
            expect(2,calls.get());
            expect("review_pending",engine.evaluate(b,time+ACCEPT_MS));
            for(var key:List.of(new Key(UUID.randomUUID(),run,world,foot,"rebuilt"),
                    new Key(owner,run,UUID.randomUUID(),foot,"rebuilt"),new Key(owner,UUID.randomUUID(),world,foot,"rebuilt"),
                    new Key(owner,run,world,foot.at(0,1,0),"rebuilt"))){
                expect("review_pending",engine.evaluate(new Frame(key,roof),time));
            }
            engine.forget(owner);
            expect(false,engine.evidence(owner,run,"ready").has("sceneSha256"));
        }finally{engine.close();}
        var failed=new ShelterReview((cells,now)->new ShelterVisionModel.Decision("review_unavailable","",now),Runnable::run,0);
        try{
            expect("review_unavailable",failed.evaluate(b,time));
            expect("review_unavailable",failed.evaluate(b,time+RETRY_MS-1));
            expect("review_pending",failed.evaluate(b,time+RETRY_MS));
            expect("review_unavailable",failed.evaluate(b,time+RETRY_MS+1));
        }finally{failed.close();}
        var academy=new JsonObject();
        expect(0L,cutoff(academy));
        var old=new JsonObject();
        old.addProperty("submittedAt",100L);old.addProperty("revokedAt",200L);
        academy.add("shelterRecheck",old);
        expect(100L,cutoff(academy));
        var certificates=new JsonObject();var current=new JsonObject();current.addProperty("submittedAt",300L);
        certificates.add("shelter_basic",current);academy.add("certificates",certificates);
        expect(300L,cutoff(academy));
        System.out.println("RESULT passed="+passed+" failed=0");
    }
}
