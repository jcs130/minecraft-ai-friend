package org.afuhome.agentfriend;

import com.google.gson.JsonObject;
import java.nio.charset.StandardCharsets;
import java.util.*;
import java.util.concurrent.*;
import java.util.function.BiFunction;
import org.bukkit.World;
import org.bukkit.entity.Player;
import static org.afuhome.agentfriend.StarterHouseValidator.*;

/**
 * A decision belongs to one player, run, real world, land assignment, bed and block snapshot.
 * Only immutable coordinate-relative, content-free block kinds enter the vision worker.
 * All world reads and mutation of exam state happen on the original game thread.
 */
final class ShelterReview {
    static final long STABLE_MS=4000, ACCEPT_MS=300_000, RETRY_MS=45_000;
    record Key(UUID owner, UUID run, UUID world, Pos foot, String digest) {}
    record Frame(Key key, List<String> cells) {}
    private static final class Entry {
        final Key key;final long since;
        CompletableFuture<ShelterVisionModel.Decision> request;
        ShelterVisionModel.Decision decision;
        Entry(Key key,long now){this.key=key;since=now;}
    }
    private final Map<UUID,Entry> entries=new LinkedHashMap<>();
    private final ThreadPoolExecutor worker=new ThreadPoolExecutor(1,1,30,TimeUnit.SECONDS,
            new ArrayBlockingQueue<>(8),r->{var t=new Thread(r,"Goddess-shelter-review");t.setDaemon(true);return t;});
    private final Executor executor;
    private final long stableMillis;
    private final BiFunction<List<String>,Long,ShelterVisionModel.Decision> reviewer;
    ShelterReview(){this((cells,now)->ShelterVisionModel.evaluate(cells));}
    ShelterReview(BiFunction<List<String>,Long,ShelterVisionModel.Decision> reviewer){
        this(reviewer,null,STABLE_MS);
    }
    ShelterReview(BiFunction<List<String>,Long,ShelterVisionModel.Decision> reviewer,Executor scheduler,long stabilization){
        this.reviewer=reviewer;
        this.executor=scheduler==null?worker:scheduler;
        this.stableMillis=stabilization;
        worker.allowCoreThreadTimeOut(true);
    }
    void close(){entries.clear();worker.shutdownNow();}
    void forget(UUID owner){entries.remove(owner);}
    static long cutoff(JsonObject academy){
        long min=0;
        if(academy.has("shelterRecheck")){
            var retired=academy.getAsJsonObject("shelterRecheck");
            min=retired.get("submittedAt").getAsLong();
            if(min<=0)throw new IllegalStateException("invalid housing retirement");
        }
        if(academy.has("certificates")&&academy.getAsJsonObject("certificates").has("shelter_basic")){
            long last=academy.getAsJsonObject("certificates").getAsJsonObject("shelter_basic").get("submittedAt").getAsLong();
            if(last<=0)throw new IllegalStateException("invalid housing certificate");
            min=Math.max(min,last);
        }
        return min;
    }
    static Frame capture(UUID owner,UUID run,World world,HouseEvidence.Plot plot,Result result,List<String> records){
        Shelter s=result.shelter();Pos f=s.foot();
        if(plot!=null&&!plot.world().equals(world.getUID()))return null;
        Set<String> owned=new HashSet<>(records);
        List<String> cells=new ArrayList<>();
        StringBuilder digest=new StringBuilder().append(plot).append('|').append(s).append('|');
        for(int z=-7;z<=7;z++)for(int x=-7;x<=7;x++){
            int wx=f.x()+x,wz=f.z()+z;
            if(plot!=null&&(wx<plot.x0()||wx>plot.x1()||wz<plot.z0()||wz>plot.z1()))continue;
            if(!world.isChunkLoaded(wx>>4,wz>>4))return null;
            for(int y=-1;y<=10;y++){
                int wy=f.y()+y;
                if(wy<world.getMinHeight()||wy>=world.getMaxHeight()||plot!=null&&(wy<plot.y0()||wy>plot.y1()))continue;
                var block=world.getBlockAt(wx,wy,wz);
                var material=block.getType();if(material==org.bukkit.Material.AIR||material==org.bukkit.Material.CAVE_AIR||material==org.bukkit.Material.VOID_AIR)continue;
                String kind=material.name();
                boolean ours=owned.contains(world.getUID()+":"+wx+":"+wy+":"+wz+"|"+kind);
                // Outside an assigned plot only the examinee's work is rendered. No neighbours.
                if(plot==null&&!ours&&!(y==-1&&Set.of("GRASS_BLOCK","DIRT","STONE","SAND","GRAVEL").contains(kind)))continue;
                Pos at=f.at(x,y,z);
                if(at.equals(f))kind="BED_FOOT";
                else if(at.equals(s.head()))kind="BED_HEAD";
                String cell=x+","+y+","+z+","+kind;
                cells.add(cell);
                digest.append(cell).append(ours?'*':'-').append(block.getBlockData().getAsString()).append('\n');
            }
        }
        // Extra placements alone do not award credit. Two isolated lids can never pass a hallucinated approval.
        return new Frame(new Key(owner,run,world.getUID(),f,ShelterVisionModel.sha(digest.toString().getBytes(StandardCharsets.UTF_8))),List.copyOf(cells));
    }
    static boolean spansBed(List<String> cells){
        Set<Integer> columns=new HashSet<>();
        for(var cell:cells){
            String[] p=cell.split(",",4);
            int x=Integer.parseInt(p[0]),y=Integer.parseInt(p[1]),z=Integer.parseInt(p[2]);
            if(y<2||Math.abs(x)>2||Math.abs(z)>2||p[3].endsWith("TORCH")||p[3].endsWith("LANTERN"))continue;
            columns.add((x+2)+5*(z+2));
            if(columns.size()>2)return true;
        }
        return false;
    }
    String evaluate(Frame frame,long now){
        var k=frame.key();var e=entries.get(k.owner());
        if(e==null||!e.key.equals(k)){
            if(e==null&&entries.size()>=128)entries.remove(entries.keySet().iterator().next());
            e=new Entry(k,now);entries.put(k.owner(),e);
        }
        if(!spansBed(frame.cells()))return "visual_roof";
        if(e.request==null&&e.decision==null&&now>=e.since+stableMillis){
            List<String> cells=frame.cells();
            try{e.request=CompletableFuture.supplyAsync(()->reviewer.apply(cells,now),executor);}
            catch(RejectedExecutionException busy){return "review_pending";}
        }
        if(e.request!=null&&e.request.isDone()){
            try{e.decision=e.request.join();}
            catch(CompletionException|CancellationException bad){e.decision=new ShelterVisionModel.Decision("review_unavailable","",now);}
            e.request=null;
        }
        if(e.decision!=null){
            String why=e.decision.reason();
            long age=now-e.decision.reviewedAt();
            if(age>=0&&age<(why.startsWith("review_")?RETRY_MS:ACCEPT_MS))return why;
            e.decision=null;
        }
        return "review_pending";
    }
    Result inspect(Player p,UUID run,Result result,HouseEvidence.Plot plot,List<String> records){
        if(!result.ready()){forget(p.getUniqueId());return result;}
        Frame frame=capture(p.getUniqueId(),run,p.getWorld(),plot,result,records);
        if(frame==null){forget(p.getUniqueId());return verdict(result,"nearby_chunk_not_loaded");}
        return verdict(result,evaluate(frame,System.currentTimeMillis()));
    }
    static Result verdict(Result result,String reason){
        if("ready".equals(reason))return result;
        return new Result(false,false,result.roof(),false,false,result.bed(),result.construction(),0,0,0,
                reason,null,null,result.shelter());
    }
    JsonObject evidence(UUID owner,UUID run,String status){
        JsonObject info=new JsonObject();info.addProperty("status",status);info.addProperty("policy",ShelterVisionModel.POLICY);
        var e=entries.get(owner);
        if(e!=null&&run.equals(e.key.run())){
            info.addProperty("sceneSha256",e.key.digest());info.addProperty("worldUuid",e.key.world().toString());
            if(e.decision!=null&&e.decision.reason().equals(status)){
                info.addProperty("model",ShelterVisionModel.MODEL);
                info.addProperty("imageSha256",e.decision.imageSha());
                info.addProperty("reviewedAt",e.decision.reviewedAt());
            }
        }
        return info;
    }
}
