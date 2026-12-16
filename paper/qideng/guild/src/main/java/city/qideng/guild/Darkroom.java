package city.qideng.guild;

import java.awt.image.BufferedImage;
import java.io.*;
import java.util.*;
import java.nio.file.*;
import java.util.function.BiConsumer;
import javax.imageio.stream.MemoryCacheImageInputStream;
import java.util.concurrent.*;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.function.Consumer;
import javax.imageio.ImageIO;
import org.bukkit.Bukkit;
import org.bukkit.Chunk;
import org.bukkit.ChunkSnapshot;
import org.bukkit.Location;
import org.bukkit.World;
import org.bukkit.block.data.BlockData;
import org.bukkit.entity.LivingEntity;
import org.bukkit.entity.Player;
import org.bukkit.util.Vector;
import static city.qideng.guild.Ledger.check;
import static city.qideng.guild.Lens.*;

/** Only admission and immutable snapshots are taken on the main thread.
 * Never reads a player's private maps, inventories, books, signs, chats or client files. */
final class Darkroom implements AutoCloseable {
    record Roll(byte[] original,byte[][] prints,int visible,long nanos) {}
    record Subject(LivingEntity body,String skin,long generation) {}
    private record Shot(Player who,Subject subject,boolean self,View view,Location feet,Location other,
                        Frozen field,UUID job,Consumer<Roll> deliver,Deque<int[]> todo) {}
    private final ThreadPoolExecutor worker=new ThreadPoolExecutor(1,1,0L,TimeUnit.SECONDS,
        new ArrayBlockingQueue<>(3),Thread.ofPlatform().daemon(true).name("qideng-darkroom-",0).factory());
    private final Guild g;
    private final int[] palette;
    private final ArrayDeque<Shot> queue=new ArrayDeque<>();
    private final Map<UUID,UUID> jobs=new HashMap<>();
    private final Map<UUID,Long> pause=new HashMap<>();
    private final AtomicBoolean stopping=new AtomicBoolean();
    private final LensKit kit;
    private static final String STALE="快门已取消。请在原位站一会儿，等身边的景物出现。";
    Darkroom(Guild g) throws IOException {
        this.g=g;
        palette=g.gallery.palette;
        kit=new LensKit(g.getDataFolder().toPath().resolve("lens.paths"));
        Bukkit.getScheduler().runTaskTimer(g,this::freeze,1L,1L);
    }
    boolean detailed() { return kit.detailed(); }
    private static V vec(Vector p) { return new V(p.getX(),p.getY(),p.getZ()); }
    private static int floor(double v) { return (int)Math.floor(v); }
    private static double yaw(V v) { return Math.toDegrees(Math.atan2(-v.x(),v.z())); }
    private static boolean sent(Player p,int cx,int cz) {
        return p.getWorld().isChunkLoaded(cx,cz) && p.isChunkSent(Chunk.getChunkKey(cx,cz));
    }
    private static boolean clear(Player p,V start,V end) {
        V delta=end.minus(start);
        int samples=(int)Math.ceil(Math.sqrt(delta.dot(delta))*12);
        for(int i=0;i<=samples;i++) {
            V point=start.add(delta.mul(i/(double)Math.max(1,samples)));
            int x=floor(point.x()),y=floor(point.y()),z=floor(point.z());
            World w=p.getWorld();
            if(!sent(p,x>>4,z>>4) || y<w.getMinHeight() || y>=w.getMaxHeight()) return false;
            var b=w.getBlockAt(x,y,z);
            if(!b.isPassable() || b.isLiquid()) return false;
        }
        return true;
    }
    boolean present(Player p,Subject subject) {
        if(!g.allowed(p) || p.isGliding() || p.isSwimming() || p.isInsideVehicle() || p.isSleeping() || p.isInvisible()) return false;
        if(subject==null) return true;
        var body=subject.body;
        if(!body.isValid() || body.isDead() || p==body || p.getWorld()!=body.getWorld() ||
            p.getLocation().distanceSquared(body.getLocation())>3.6*3.6 || !p.canSee(body) || !p.hasLineOfSight(body) ||
            body.isInvisible() || !body.isTrackedBy(p)) return false;
        if(body instanceof Player other) return subject.skin.isEmpty() && g.allowed(other) && other.canSee(p) &&
            !other.isSleeping() && !other.isInsideVehicle() && !other.isGliding() && !other.isSwimming() && other.hasLineOfSight(p);
        var tag=g.society.present(p,subject.skin);
        return tag!=null && tag.generation()==subject.generation && tag.body().equals(body.getUniqueId());
    }
    private View compose(Player p,boolean selfie,Subject subject) {
        var w=p.getWorld();
        var at=p.getEyeLocation();
        V eye=vec(at.toVector()),dir=vec(at.getDirection());
        check(clear(p,eye,eye),"先到空气流通的地方，让镜头离开水面和墙壁。");
        long time=w.getTime();
        boolean rain=w.hasStorm() && w.getEnvironment()==World.Environment.NORMAL;
        if(!selfie) return new View(eye,dir,at.getYaw(),70,time,rain,List.of());
        V base=vec(p.getLocation().toVector()),other=subject==null?base:vec(subject.body.getLocation().toVector());
        double azimuth=Math.toRadians(at.getYaw());
        V out=new V(-Math.sin(azimuth),0,Math.cos(azimuth));
        double distance=2.75;
        if(subject!=null) {
            V delta=other.minus(base);
            double gap=Math.hypot(delta.x(),delta.z());
            check(gap>=.62 && gap<=3.6 && Math.abs(delta.y())<=1.1,"站到同一层，留半格到三格半的间距。");
            V side=new V(delta.z(),0,-delta.x()).unit();
            out=side.dot(out)<0?side.mul(-1):side;
            distance=Math.max(distance,(gap+.9)*1.17);
        }
        V middle=base.add(other).mul(.5);
        V camera=middle.add(out.mul(distance)).plus(0,1.58,0);
        check(clear(p,eye,camera) && clear(p,base.plus(0,.89,0),camera)
            && (subject==null || clear(p,vec(subject.body.getEyeLocation().toVector()),camera)
            && clear(p,other.plus(0,.89,0),camera)),"镜头和人之间有遮挡。面对开阔处，身后留好想拍的景。");
        var list=new ArrayList<Seat>();
        list.add(new Seat(p.getUniqueId(),"",base,yaw(camera.minus(base))));
        if(subject!=null) list.add(new Seat(subject.body.getUniqueId(),subject.skin,other,yaw(camera.minus(other))));
        V look=middle.plus(0,1.07,0).minus(camera).unit();
        return new View(camera,look,yaw(look),53,time,rain,List.copyOf(list));
    }
    private static Deque<int[]> visible(Player p,View view) {
        var area=new ArrayDeque<int[]>();
        int ox=floor(view.eye().x())>>4,oz=floor(view.eye().z())>>4;
        for(int r=0;r<=3;r++) for(int z=-r;z<=r;z++) for(int x=-r;x<=r;x++) {
            if(Math.max(Math.abs(x),Math.abs(z))!=r || !sent(p,ox+x,oz+z)) continue;
            double dx=16*(ox+x)+8-view.eye().x(),dz=16*(oz+z)+8-view.eye().z();
            if(Math.abs(view.forward().y())<.63 && view.forward().x()*dx+view.forward().z()*dz < -19) continue;
            area.addLast(new int[]{ox+x,oz+z});
        }
        return area;
    }
    void available(Player p) {
        var id=p.getUniqueId();
        check(!jobs.containsKey(id),"上一张还在冲洗。");
        long ms=pause.getOrDefault(id,0L)-System.currentTimeMillis();
        check(ms<=0,"暗房正在换相纸。再等 "+((ms+999)/1000)+" 秒。");
    }
    void take(Player p,boolean selfie,Subject subject,Consumer<Roll> deliver) {
        check(Bukkit.isPrimaryThread() && present(p,subject) && (selfie || subject==null),"请站稳，让入镜的人都在身边。");
        UUID who=p.getUniqueId(),token=UUID.randomUUID();
        available(p);
        check(queue.size()+worker.getQueue().size()+worker.getActiveCount()<3,"暗房有三卷相片在等，稍后再来。");
        long now=System.currentTimeMillis();
        View view=compose(p,selfie,subject);
        var area=visible(p,view);
        check(!area.isEmpty(),"等眼前的区块出现再拍。");
        Location other=subject==null?null:subject.body.getLocation();
        var job=new Shot(p,subject,selfie,view,p.getLocation(),other,new Frozen(view,p.getWorld()),token,deliver,area);
        jobs.put(who,token);
        if(subject!=null && subject.body instanceof Player b) {
            if(jobs.putIfAbsent(b.getUniqueId(),token)!=null) {
                jobs.remove(who,token);
                throw new Ledger.Refused("对方正在冲洗另一张照片。");
            }
        }
        queue.addLast(job);
        pause.put(who,now+8000L);
        p.sendActionBar(net.kyori.adventure.text.Component.text("咔嚓    ·    稍等片刻，正在冲洗"));
    }
    private boolean current(Shot job) {
        var p=job.who;
        if(!job.job.equals(jobs.get(p.getUniqueId())) || !g.allowed(p) || p.getWorld()!=job.feet.getWorld()) return false;
        if(job.subject!=null && job.subject.body instanceof Player b)
            return job.job.equals(jobs.get(b.getUniqueId())) && g.allowed(b) && b.getWorld()==p.getWorld();
        return true;
    }
    private void done(Shot job) {
        jobs.remove(job.who.getUniqueId(),job.job);
        if(job.subject!=null) jobs.remove(job.subject.body.getUniqueId(),job.job);
    }
    void leave(UUID who) {
        jobs.remove(who);
        pause.remove(who);
    }
    private void abort(Shot job,String why) {
        done(job);
        if(g.allowed(job.who)) job.who.sendMessage(why);
    }
    private void freeze() {
        Shot job=queue.pollFirst();
        if(job==null) return;
        var p=job.who;
        try {
            if(!current(job) || !present(p,job.subject) || job.feet.distanceSquared(p.getLocation())>.49
               || job.other!=null && job.other.distanceSquared(job.subject.body.getLocation())>.64) {
                abort(job,STALE);
                return;
            }
            long end=System.nanoTime()+3_500_000L;
            for(int i=0;i<6 && !job.todo.isEmpty();i++) {
                int[] c=job.todo.removeFirst();
                if(sent(p,c[0],c[1])) job.field.store(p.getWorld().getChunkAt(c[0],c[1]).getChunkSnapshot(false,false,false,true));
                if(System.nanoTime()>end) break;
            }
            if(!job.todo.isEmpty()) { queue.addFirst(job);return; }
            worker.execute(()->develop(job));
        } catch(RuntimeException ex) {
            abort(job,STALE);
            g.getLogger().warning("Snapshot refused "+ex.getClass().getSimpleName());
        }
    }
    private static Roll print(BufferedImage frame,int[] palette,int seen,long start) throws IOException {
        var stream=new ByteArrayOutputStream();
        if(!ImageIO.write(frame,"PNG",stream) || stream.size()>2_300_000) throw new IOException("frame size");
        return new Roll(stream.toByteArray(),PaperPrint.print(frame,2,palette),seen,System.nanoTime()-start);
    }
    void collect(Player p,BiConsumer<String,Roll> reply) {
        var who=p.getUniqueId();
        long now=System.currentTimeMillis();
        check(g.allowed(p) && !jobs.containsKey(who) && pause.getOrDefault(who,0L)<=now,"等上一卷相片冲洗完再来。");
        check(queue.size()+worker.getQueue().size()+worker.getActiveCount()<3,"暗房正在忙碌。");
        var dir=g.getDataFolder().toPath().resolve("inbox");
        Path path=dir.resolve(who+".png");
        UUID nonce=UUID.randomUUID();
        jobs.put(who,nonce);
        pause.put(who,now+8000L);
        worker.execute(()->{
            try {
                long start=System.nanoTime();
                if(!Files.isDirectory(dir,LinkOption.NOFOLLOW_LINKS) || !Files.isRegularFile(path,LinkOption.NOFOLLOW_LINKS)
                    || Files.size(path)>4_000_000L) throw new IOException();
                byte[] data;
                try(var in=Files.newInputStream(path,LinkOption.NOFOLLOW_LINKS)) { data=in.readNBytes(4_000_001); }
                if(data.length>4_000_000 || data.length<45 || java.nio.ByteBuffer.wrap(data).getLong()!=0x89504E470D0A1A0AL)
                    throw new IOException();
                var original=ImageIO.getImageReadersByFormatName("png").next();
                BufferedImage frame=new BufferedImage(768,768,BufferedImage.TYPE_INT_RGB);
                try(var stream=new MemoryCacheImageInputStream(new ByteArrayInputStream(data))) {
                    original.setInput(stream,true,true);
                    int w=original.getWidth(0),h=original.getHeight(0);
                    if(w<1 || h<1 || w>4096 || h>4096 || (long)w*h>8_000_000) throw new IOException();
                    double ratio=768d/Math.max(w,h);
                    int x=Math.max(1,(int)Math.round(w*ratio)),y=Math.max(1,(int)Math.round(h*ratio));
                    var art=original.read(0);
                    var graphics=frame.createGraphics();
                    try {
                        graphics.setColor(new java.awt.Color(0x233041));
                        graphics.fillRect(0,0,768,768);
                        graphics.setRenderingHint(java.awt.RenderingHints.KEY_INTERPOLATION,
                            java.awt.RenderingHints.VALUE_INTERPOLATION_BICUBIC);
                        graphics.drawImage(art,(768-x)/2,(768-y)/2,x,y,null);
                    } finally { graphics.dispose(); }
                } finally { original.dispose(); }
                String token=Heritage.sha(data);
                var roll=print(frame,palette,0,start);
                if(!stopping.get()) Bukkit.getScheduler().runTask(g,()->{
                    if(jobs.remove(who,nonce)) g.desk.action(p,()->reply.accept(token,roll));
                });
            } catch(Exception ex) {
                if(!stopping.get()) Bukkit.getScheduler().runTask(g,()->{
                    if(jobs.remove(who,nonce) && g.allowed(p)) p.sendMessage("没有可收取的图画。请核实账号与 PNG 尺寸。");
                });
            }
        });
    }
    private void develop(Shot job) {
        try {
            long start=System.nanoTime();
            job.field.kit=kit;
            var lens=new Lens(job.field,job.view,kit);
            var frame=lens.expose(768);
            if(lens.visible()==0) throw new IllegalArgumentException("empty");
            var paper=print(frame,palette,lens.visible(),start);
            if(stopping.get()) return;
            Bukkit.getScheduler().runTask(g,()->{
                boolean yes=current(job);
                done(job);
                if(!yes) return;
                if(g.lab) g.getLogger().info("CONTACT visible="+paper.visible+" ms="+paper.nanos/1_000_000+
                    " detailed="+kit.detailed()+" sitters="+job.view.sitters().size());
                g.desk.action(job.who,()->job.deliver.accept(paper));
            });
        } catch(Exception failure) {
            if(!stopping.get()) Bukkit.getScheduler().runTask(g,()->{
                abort(job,"没有冲洗成功。把镜头稍微移低，等眼前的景物清晰后再试。");
                if(g.lab) g.getLogger().log(java.util.logging.Level.WARNING,"Lab exposure failed",failure);
                else g.getLogger().warning("Exposure refused "+failure.getClass().getSimpleName());
            });
        }
    }
    @Override public void close() {
        stopping.set(true);
        queue.clear();
        worker.shutdownNow();
        try {
            if(worker.awaitTermination(3,TimeUnit.SECONDS)) kit.close();
        } catch(IOException ex) { g.getLogger().warning("Darkroom archive close"); }
          catch(InterruptedException ex) { Thread.currentThread().interrupt(); }
    }
    private static final class Frozen implements Lens.Field {
        private static final int W=112;
        final ChunkSnapshot[] snapshots=new ChunkSnapshot[49];
        final int x0,z0,y0,low,high;
        private Model[] cache;
        private final Map<BlockData,Model> kinds=new HashMap<>();
        LensKit kit;
        Frozen(View v,World w) {
            x0=((floor(v.eye().x())>>4)-3)<<4;
            z0=((floor(v.eye().z())>>4)-3)<<4;
            y0=floor(v.eye().y())-56;
            low=w.getMinHeight();
            high=w.getMaxHeight();
        }
        void store(ChunkSnapshot c) {
            snapshots[(c.getZ()-(z0>>4))*7+c.getX()-(x0>>4)]=c;
        }
        private ChunkSnapshot sample(int x,int y,int z) {
            if(x<0 || z<0 || x>=W || z>=W || y<low || y>=high || y<y0 || y>=y0+W) return null;
            return snapshots[(z>>4)*7+(x>>4)];
        }
        @Override public Model at(int x,int y,int z) {
            x-=x0;z-=z0;
            var c=sample(x,y,z);
            if(c==null) return null;
            if(cache==null) cache=new Model[W*W*W];
            int k=((y-y0)*W+z)*W+x;
            Model m=cache[k];
            if(m!=null) return m;
            if(c.getBlockType(x&15,y,z&15).isAir()) return cache[k]=AIR;
            var data=c.getBlockData(x&15,y,z&15);
            return cache[k]=kinds.computeIfAbsent(data,kind->kit.material(kind.getAsString()));
        }
        @Override public int light(int x,int y,int z) {
            x-=x0;z-=z0;
            var c=sample(x,y,z);
            return c==null?0:(c.getBlockSkyLight(x&15,y,z&15)<<4)|c.getBlockEmittedLight(x&15,y,z&15);
        }
    }
}
