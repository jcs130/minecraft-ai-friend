package city.qideng.guild;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.util.*;
import java.util.concurrent.*;
import org.bukkit.*;
import org.bukkit.block.data.BlockData;
import org.bukkit.entity.*;
import org.bukkit.util.BoundingBox;
import static city.qideng.guild.Boatyard.*;

/** Receipt-bound, additive construction. Validate the entire plot before spending a permit.
 * New chunks may be generated only in a disposable lab, never in the running city. */
final class Quay {
    private final Guild g;
    private final Boatyard blue=new Boatyard(false),red=new Boatyard(true);
    private final Map<String,BlockData> states=new HashMap<>();
    private final List<Chunk> tickets=new ArrayList<>();
    private final ArrayDeque<Pos> jobs=new ArrayDeque<>();
    private final Set<Long> loads=new LinkedHashSet<>();
    private String identity;
    private boolean blocked,running,loading,closed;
    private long retry;
    private int phase,changed;
    Quay(Guild g) { this.g=g; }
    static boolean requested(Path base) { return Files.exists(base.resolve("tideline.once")) || Files.exists(base.resolve("tideline.installed")); }
    private Tide.Harbor town() { return g.db.town().harbor; }
    private Boatyard plan() { return town().vermilion()?red:blue; }
    private static void verify(boolean ok,String message) throws IOException {
        if(!ok) throw new IOException(message);
    }
    private static long key(int x,int z) { return (long)x<<32 | (z&0xffffffffL); }
    private String bind() throws Exception {
        var body=new StringBuilder();
        for(var a:LOTS) body.append(a).append('\n');
        for(var at:blue.cells.keySet()) {
            var b=blue.cells.get(at);
            var r=red.cells.get(at);
            for(var kind:List.of(b.block(),r.block()))
                states.computeIfAbsent(kind,k->Bukkit.createBlockData("minecraft:"+k));
            body.append(at).append('\t').append(b).append('\t').append(r).append('\n');
        }
        return g.world.getUID()+" "+g.atlas.digest+" "+Heritage.sha(body.toString().getBytes(StandardCharsets.UTF_8));
    }
    private void take(Chunk c) throws IOException {
        verify(c!=null && c.isLoaded() && c.getWorld()==g.world && c.addPluginChunkTicket(g),"missing or occupied sea chunk");
        tickets.add(c);
    }
    private void release() {
        for(var c:tickets) c.removePluginChunkTicket(g);
        tickets.clear(); loads.clear(); jobs.clear(); running=false; loading=false;
    }
    // Work starts at y=63. Plants can naturally grow into the water below a reserved
    // cell between days. Never remove them, or mistake a waterlogged build for the sea.
    private boolean seaAt(int x,int z) {
        return switch(g.world.getBlockAt(x,62,z).getType()) {
            case WATER,KELP,KELP_PLANT,SEAGRASS,TALL_SEAGRASS -> true;
            default -> false;
        };
    }
    private void inspect() throws IOException {
        Set<Long> chunks=new LinkedHashSet<>();
        for(var a:LOTS) for(int x=a.x()>>4;x<=a.endX()>>4;x++) for(int z=a.z()>>4;z<=a.endZ()>>4;z++)
            chunks.add(key(x,z));
        for(long packed:chunks) {
            int x=(int)(packed>>32),z=(int)packed;
            verify(g.lab || g.world.isChunkGenerated(x,z),"unvisited sea");
            take(g.world.getChunkAt(x,z));
        }
        for(var a:LOTS) {
            for(int x=a.x();x<=a.endX();x++) for(int z=a.z();z<=a.endZ();z++) {
                verify(seaAt(x,z),"occupied water at "+x+","+z);
                verify(g.frontier.outsideEstate(new Location(g.world,x,63,z)),"overlapping district at "+x+","+z);
                for(int y=63;y<=a.height();y++) {
                    var b=g.world.getBlockAt(x,y,z);
                    if(!b.getType().isAir() || !g.world.getWorldBorder().isInside(b.getLocation()))
                        throw new IOException("retained land at "+x+","+y+","+z);
                }
            }
            var box=new BoundingBox(a.x(),62,a.z(),a.endX()+1,a.height()+1,a.endZ()+1);
            verify(g.world.getNearbyEntities(box,e->e instanceof Hanging || e instanceof Vehicle || e instanceof Display ||
                e instanceof ArmorStand || e instanceof Player || e instanceof Tameable pet && pet.isTamed()).isEmpty(),"occupied sea lot");
        }
    }
    private void start(int n) {
        boolean moved=g.db.apply(null,"tide:begin:"+n,"start waterfront lot",(u,c)->Tide.start(c,n,Ledger.today()));
        if(!moved || town().building!=n) throw new IllegalStateException("unexpected build receipt");
    }
    private void finish(int n) {
        boolean ok=g.db.apply(null,"tide:finish:"+n,"complete waterfront lot",(u,c)->Tide.finish(c,n,Ledger.today()));
        if(!ok || town().built!=n) throw new IllegalStateException("unexpected completion receipt");
        g.getLogger().info("TIDELINE phase="+n+" blocks="+changed);
        if(n>0) for(Player p:Bukkit.getOnlinePlayers()) if(g.allowed(p))
            p.sendMessage(net.kyori.adventure.text.Component.text("南岸传讯    ·    "+Tide.PLANS.get(n-1).title()+
                "已经落成。打开「世界任务」查看新景或领取谢礼。",Desk.GOLDEN));
    }
    void enable() throws Exception {
        verify(Bukkit.getOnlinePlayers().isEmpty() && g.gallery!=null && g.atlas.eastReady,"empty installed guild required");
        Path base=g.getDataFolder().toPath();
        var once=base.resolve("tideline.once");
        var receipt=base.resolve("tideline.installed");
        identity=bind();
        boolean fresh=!Files.exists(receipt,LinkOption.NOFOLLOW_LINKS);
        try {
            if(fresh) {
                verify(Files.isRegularFile(once,LinkOption.NOFOLLOW_LINKS) && Files.size(once)<256,"missing quay permit");
                String grant=Files.readString(once).strip();
                verify(grant.equals(identity) || g.lab && grant.equals("lab new waters"),"quay edition mismatch");
                verify(town().built==0 && town().building==-1,"quay has existing ledger");
                inspect();
                start(0);
                // Reserve this exact, already empty plot before making the first edit.
                Files.writeString(once,identity+"\n",StandardOpenOption.TRUNCATE_EXISTING);
                Files.move(once,receipt,StandardCopyOption.ATOMIC_MOVE);
                stage(0,false);
                while(!jobs.isEmpty()) write(jobs.removeFirst());
                g.world.save();
                finish(0);
            } else {
                verify(!Files.exists(once) && Files.isRegularFile(receipt,LinkOption.NOFOLLOW_LINKS)
                    && Files.size(receipt)<256 && Files.readString(receipt).strip().equals(identity),"different quay or extra permit");
                verify(town().built>=0 && town().built<=FINAL && (town().building<0 ||
                    town().building==0 && town().built==0 || town().building==town().built+1),"invalid quay progress");
                checkExisting();
            }
            for(Area a:LOTS) g.frontier.registerEstate(g.world,a.name(),a.bounds(),a.name().startsWith("雾礁")?RETREAT:LANDING);
            Bukkit.getScheduler().runTaskTimer(g,this::tick,10,1);
            g.getLogger().info("TIDELINE ready=true fresh="+fresh+" plan="+identity.substring(identity.lastIndexOf(' ')+1)+
                " phase="+town().built+" cells="+blue.cells.size());
        } finally { release(); }
    }
    private void checkExisting() throws IOException {
        int building=town().building;
        var cells=plan().cells;
        var required=new LinkedHashSet<Long>();
        for(var e:cells.entrySet()) {
            var p=e.getKey();
            if(e.getValue().phase()<=town().built || e.getValue().phase()==building) required.add(key(p.x()>>4,p.z()>>4));
        }
        for(long pack:required) {
            int x=(int)(pack>>32),z=(int)pack;
            verify(g.world.isChunkGenerated(x,z),"lost coast chunk");
            take(g.world.getChunkAt(x,z));
        }
        for(var e:cells.entrySet()) {
            var spec=e.getValue();
            if(spec.phase()>town().built || spec.phase()==building) continue;
            var at=e.getKey();
            var b=g.world.getBlockAt(at.x(),at.y(),at.z());
            verify(b.getType()==states.get(spec.block()).getMaterial(),"restored coastline requires inspection "+at);
        }
        if(building==0) {
            stage(0,true);
            while(!jobs.isEmpty()) write(jobs.removeFirst());
            g.world.save();
            finish(0);
        }
    }
    private void stage(int n,boolean resume) throws IOException {
        changed=0;phase=n;
        var cells=plan().cells;
        for(var e:cells.entrySet()) if(e.getValue().phase()==n) {
            var at=e.getKey();
            var b=g.world.getBlockAt(at.x(),at.y(),at.z());
            verify(seaAt(at.x(),at.z()),"occupied water at "+at.x()+","+at.z());
            if(resume && b.getType()==states.get(e.getValue().block()).getMaterial()) continue;
            verify(b.getType().isAir(),"occupied construction cell "+at);
            jobs.addLast(at);
        }
        var sorted=new ArrayList<>(jobs);
        sorted.sort(Comparator.comparingInt((Pos p)->{
            var s=cells.get(p).block();
            return s.startsWith("potted_") || s.contains("lantern") || s.contains("carpet") || s.startsWith("bell")?1:0;
        }).thenComparingInt(Pos::y));
        jobs.clear(); jobs.addAll(sorted);
    }
    private void write(Pos at) throws IOException {
        var block=g.world.getBlockAt(at.x(),at.y(),at.z());
        verify(block.getType().isAir() && seaAt(at.x(),at.z()),"nonempty build step "+at);
        var data=states.get(plan().cells.get(at).block());
        block.setBlockData(data,false);
        verify(block.getType()==data.getMaterial(),"refused construction "+at);
        ++changed;
    }
    private void fail(Exception failure) {
        blocked=true;
        g.getLogger().severe("TIDELINE held for review, no further edits: "+failure.getClass().getSimpleName()+" "+failure.getMessage());
        release();
    }
    private void loadOne() throws IOException {
        if(loading) return;
        if(loads.isEmpty()) {
            var h=town();
            if(!h.ready(Ledger.today()) || h.built+1!=phase) { release();return; }
            stage(phase,h.building==phase);
            if(h.building==-1) start(phase);
            running=true;
            return;
        }
        long packed=loads.iterator().next();
        loads.remove(packed);
        loading=true;
        int x=(int)(packed>>32),z=(int)packed;
        g.world.getChunkAtAsync(x,z,false).whenComplete((c,error)->{
            if(!g.isEnabled() || closed) return;
            Bukkit.getScheduler().runTask(g,()->{
                if(closed) return;
                loading=false;
                try {
                    if(error!=null) throw new IOException("load interrupted");
                    take(c);
                } catch(Exception ex) { fail(ex); }
            });
        });
    }
    private boolean unsafe(Pos p) {
        var box=new BoundingBox(p.x(),p.y(),p.z(),p.x()+1,p.y()+1,p.z()+1);
        return !g.world.getNearbyEntities(box,e->e instanceof LivingEntity || e instanceof Hanging ||
            e instanceof Vehicle || e instanceof Display).isEmpty();
    }
    private void tick() {
        if(closed || blocked || !g.active || g.db.failed() || loading) return;
        try {
            if(!running) {
                if(tickets.isEmpty() && loads.isEmpty()) {
                    if(Bukkit.getCurrentTick()%20!=0 || retry>System.currentTimeMillis() || !town().ready(Ledger.today())) return;
                    phase=town().built+1;
                    plan().cells.forEach((at,s)->{ if(s.phase()==phase) loads.add(key(at.x()>>4,at.z()>>4)); });
                }
                loadOne();
                return;
            }
            long end=System.nanoTime()+2_500_000L;
            for(int n=0;n<45 && !jobs.isEmpty();n++) {
                var at=jobs.getFirst();
                if(unsafe(at)) {
                    retry=System.currentTimeMillis()+6000;
                    release();
                    return;
                }
                write(at);
                jobs.removeFirst();
                if(System.nanoTime()>end) break;
            }
            if(jobs.isEmpty()) {
                // Publish rewards only after requesting a save while the whole lot is still pinned.
                // An interruption before finish keeps the authorized phase resumable. A mismatch
                // in a previously credited lot, including after a storage fault, fails closed.
                g.world.save();
                finish(phase);
                release();
            }
        } catch(Exception ex) { fail(ex); }
    }
    boolean held() { return blocked; }
    void stop() { closed=true;release(); }
}
