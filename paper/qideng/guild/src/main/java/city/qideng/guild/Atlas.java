package city.qideng.guild;

import city.qideng.frontier.Frontier;
import java.io.*;
import java.nio.file.*;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.*;
import java.util.zip.GZIPInputStream;
import java.util.concurrent.CompletableFuture;
import org.bukkit.*;
import org.bukkit.block.Block;
import org.bukkit.block.data.BlockData;
import org.bukkit.scheduler.BukkitRunnable;
import org.bukkit.persistence.PersistentDataType;

/** The old world never enters the game process. Only validated, bounded, vanilla block states do. */
final class Atlas {
    static final String FILE="districts.qba";
    private final Guild guild;
    private final World world;
    final String digest;
    final List<Zone> zones=new ArrayList<>();
    record Plaque(String id,int x,int y,int z) {}
    final Map<Long,Set<Plaque>> plaques=new HashMap<>();
    Set<Plaque> signs(int x,int z) { return plaques.getOrDefault(key(x,z),Set.of()); }
    private final Map<Long,List<Zone>> chunks=new LinkedHashMap<>();
    private final BlockData[] palette;
    private final NamespacedKey installed;
    private final Path permit;
    private final Path stepsPermit,stepsLog;
    boolean eastReady;
    private final Path log;
    private final String identity;
    record Zone(String id,int[] q,short[] data) {
        boolean inside(int x,int y,int z) {
            return x>=q[0] && x<=q[3] && y>=q[1] && y<=q[4] && z>=q[2] && z<=q[5];
        }
        int index(int x,int y,int z) {
            return ((y-q[1])*(q[5]-q[2]+1)+z-q[2])*(q[3]-q[0]+1)+x-q[0];
        }
    }
    private static int number(DataInputStream in,int lo,int hi) throws IOException {
        int x=in.readInt();
        if(x<lo || x>hi) throw new IOException("invalid atlas field "+x);
        return x;
    }
    private static String text(DataInputStream in,int limit) throws IOException {
        return new String(in.readNBytes(number(in,1,limit)),StandardCharsets.US_ASCII);
    }
    private static long key(int cx,int cz) { return ((long)cx<<32) | (cz & 0xffffffffL); }
    Atlas(Guild guild,Frontier frontier,Path folder,byte[] rules) throws Exception {
        this.guild=guild;
        this.world=guild.world;
        installed=new NamespacedKey(guild,"atlas");
        permit=folder.resolve("install.once");
        stepsPermit=folder.resolve("east-steps.once");
        stepsLog=folder.resolve("east-steps.installed");
        log=folder.resolve("districts.installed");
        Path archive=folder.resolve(FILE);
        if(Files.size(archive)>4_000_000) throw new IOException("site atlas too large");
        byte[] bytes=Files.readAllBytes(archive);
        MessageDigest hash=MessageDigest.getInstance("SHA-256");
        digest=HexFormat.of().formatHex(hash.digest(bytes));
        identity=world.getUID()+" "+digest;
        try(var in=new DataInputStream(new BufferedInputStream(new GZIPInputStream(new ByteArrayInputStream(bytes))))) {
            if(in.readInt()!=0x51444732 || !Arrays.equals(in.readNBytes(32),hash.digest(rules)))
                throw new IOException("map and encounter catalogue do not match");
            palette=new BlockData[number(in,1,4095)];
            for(int i=0;i<palette.length;i++) {
                String name=text(in,520);
                if(!name.matches("[a-z0-9_]+(?:\\[[a-z0-9_=,]+\\])?") ||
                    name.matches(".*(command_block|spawner|jigsaw|structure_block|portal|end_gateway|sculk_shrieker|tnt|respawn_anchor).*"))
                    throw new IOException("invalid state "+name);
                try { palette[i]=Bukkit.createBlockData("minecraft:"+name); }
                catch(IllegalArgumentException ex) { throw new IOException("unsupported state "+name,ex); }
            }
            BitSet signs=new BitSet();
            for(int i=0;i<palette.length;i++) if(Tag.ALL_SIGNS.isTagged(palette[i].getMaterial())) signs.set(i);
            int regions=number(in,1,320),total=0;
            for(int i=0;i<regions;i++) {
                String id=text(in,48);
                var site=guild.routes.find(id);
                if(site==null && !id.equals("guild")) throw new IOException("unknown district");
                int[] q=new int[6];
                for(int j=0;j<6;j++) q[j]=j%3==1?number(in,-64,319):number(in,-1650,1650);
                int n=1;
                for(int j=0;j<3;j++) {
                    int size=q[j+3]-q[j]+1;
                    if(size<1 || size>144) throw new IOException("region span");
                    n*=size;
                }
                if((total+=n)>3_000_000) throw new IOException("excessive volume");
                var data=new short[n];
                for(int j=0;j<n;j++) {
                    int value=in.readUnsignedShort();
                    if(value!=65535 && value>=palette.length) throw new IOException("palette index");
                    data[j]=(short)value;
                    if(signs.get(value)) {
                        int dx=q[3]+1-q[0],dz=q[5]+1-q[2];
                        int x=q[0]+j%dx,z=q[2]+j/dx%dz,y=q[1]+j/dx/dz;
                        plaques.computeIfAbsent(key(x>>4,z>>4),k->new LinkedHashSet<>()).add(new Plaque(id,x,y,z));
                    }
                }
                var zone=new Zone(id,q,data);
                zones.add(zone);
                for(int cx=q[0]>>4;cx<=q[3]>>4;cx++) for(int cz=q[2]>>4;cz<=q[5]>>4;cz++)
                    chunks.computeIfAbsent(key(cx,cz),ignored->new ArrayList<>()).add(zone);
            }
            if(in.read()!=-1) throw new IOException("trailing byte");
        }
        for(var site:guild.routes.sites()) {
            for(var room:site.rooms()) {
                int[] p=room.center();
                if(!site.id().equals(at(p[0],p[1],p[2]))) throw new IOException("unprotected room "+room.name());
            }
        }
        for(Zone z:zones) {
            var site=guild.routes.find(z.id);
            frontier.registerEstate(world,site==null?"冒险者公会":site.shortName(),z.q,site==null?Expeditions.HALL:site.gate());
        }
        guild.getLogger().info("ATLAS states="+palette.length+" regions="+zones.size()+" chunks="+chunks.size());
    }

    String at(int x,int y,int z) {
        var near=chunks.get(key(x>>4,z>>4));
        if(near!=null) for(var zone:near) if(zone.inside(x,y,z)) return zone.id;
        return null;
    }
    String at(Location l) {
        return l.getWorld()==world?at(l.getBlockX(),l.getBlockY(),l.getBlockZ()):null;
    }
    private void steps() throws IOException {
        if(!world.isChunkGenerated(-2,-1) || !world.isChunkGenerated(-4,-4)) throw new IOException("missing west street chunk");
        Chunk c=world.getChunkAt(-2,-1);
        Chunk landing=world.getChunkAt(-4,-4);
        if(!digest.equals(EastSteps.MAP) || !digest.equals(c.getPersistentDataContainer().get(installed,PersistentDataType.STRING))
            || !digest.equals(landing.getPersistentDataContainer().get(installed,PersistentDataType.STRING)))
            throw new IOException("wrong east steps map or chunk");
        int changed=EastSteps.fit(c,landing);
        world.save();
        if(!Files.exists(stepsLog)) Files.writeString(stepsLog,identity+"\n",StandardOpenOption.CREATE_NEW);
        eastReady=true;
        guild.getLogger().info("WEST steps=4 lanes=4 changed="+changed);
    }
    void start() throws Exception {
        if(Files.exists(log)) {
            if(!Files.readString(log).strip().equals(identity)) throw new IOException("different map or world, review manually");
            eastReady=Files.isRegularFile(stepsLog) && Files.readString(stepsLog).strip().equals(identity);
            if(Files.exists(stepsLog) && (!eastReady || !digest.equals(EastSteps.MAP))) throw new IOException("unexpected east steps receipt");
            if(Files.exists(stepsPermit)) {
                if(eastReady || !Files.readString(stepsPermit).strip().equals(identity) || !digest.equals(EastSteps.MAP))
                    throw new IOException("missing or redundant east steps approval");
                Bukkit.getScheduler().runTask(guild,()->{
                    try {
                        steps();
                        Files.delete(stepsPermit);
                        guild.ready();
                    } catch(Exception ex) { guild.failure(ex); }
                });
                return;
            }
            guild.ready();
            return;
        }
        if(Files.exists(stepsPermit) || (Files.exists(stepsLog) &&
            (!digest.equals(EastSteps.MAP) || !Files.readString(stepsLog).strip().equals(identity)))) throw new IOException("unexpected east steps files");
        String approval=Files.isRegularFile(permit)?Files.readString(permit).strip():"";
        if(!identity.equals(approval) && !(guild.lab && approval.equals("lab "+digest)))
            throw new IOException("missing installation approval for this map and world");
        if(!Bukkit.getOnlinePlayers().isEmpty()) throw new IOException("map build requires empty world");
        new Installer(identity.equals(approval)).runTaskTimer(guild,2,1);
    }

    // Keep a small number of requests in flight and mutate only a loaded, ticketed chunk.
    // Each completion flag is persisted with the very same chunk as the changed blocks.
    private final class Installer extends BukkitRunnable {
        final Queue<Long> pending=new ArrayDeque<>(chunks.keySet());
        final Queue<CompletableFuture<Chunk>> waiting=new ArrayDeque<>();
        final short[] plan=new short[384*256];
        // Freeze the pre-existing set before the first asynchronous request. A neighbouring
        // structure generated by this import is not a pre-existing player container.
        final Set<Long> existing=new HashSet<>();
        Installer(boolean strict) {
            if(strict) for(long pos:chunks.keySet())
                if(world.isChunkGenerated((int)(pos>>32),(int)pos)) existing.add(pos);
        }
        int done,changed,index,cellCount,ticks;
        boolean ended;
        final Set<Long> held=new HashSet<>();
        void cleanup() {
            ended=true;
            for(long pos:held) world.removePluginChunkTicket((int)(pos>>32),(int)pos,guild);
            held.clear();
        }
        final int[] cells=new int[384*256];
        Chunk current;
        void fillQueue() {
            while(!pending.isEmpty() && waiting.size()<6) {
                long pos=pending.remove();
                int cx=(int)(pos>>32),cz=(int)pos;
                waiting.add(world.getChunkAtAsync(cx,cz,true).thenApply(c->{
                    if(!Bukkit.isPrimaryThread()) throw new IllegalStateException("async callback");
                    if(!ended) {
                        if(!world.addPluginChunkTicket(cx,cz,guild)) throw new IllegalStateException("ticket busy");
                        held.add(pos);
                    }
                    return c;
                }));
            }
        }
        void plan(Chunk chunk) throws IOException {
            int X=chunk.getX()*16,Z=chunk.getZ()*16;
            long pos=key(X>>4,Z>>4);
            Arrays.fill(plan,(short)-1);
            index=0;
            cellCount=0;
            for(var zone:chunks.get(pos)) {
                int[] q=zone.q;
                for(int y=q[1];y<=q[4];y++) for(int z=Math.max(Z,q[2]);z<=Math.min(Z+15,q[5]);z++)
                    for(int x=Math.max(X,q[0]);x<=Math.min(X+15,q[3]);x++) {
                        short data=zone.data[zone.index(x,y,z)];
                        if(data!=-1) plan[((y+64)<<8) | ((z-Z)<<4) | (x-X)]=data;
                    }
            }
            for(int i=0;i<plan.length;i++) if(plan[i]!=-1) cells[cellCount++]=i;
            if(existing.contains(pos)) {
                for(var tile:chunk.getTileEntities(false)) {
                    int cell=((tile.getY()+64)<<8)|((tile.getZ()&15)<<4)|(tile.getX()&15);
                    if(cell>=0 && cell<plan.length && plan[cell]!=-1 && tile instanceof org.bukkit.block.Container)
                        throw new IOException("pre-existing container at "+tile.getX()+" "+tile.getY()+" "+tile.getZ());
                }
            }
        }
        void release() {
            if(current!=null) {
                held.remove(key(current.getX(),current.getZ()));
                world.removePluginChunkTicket(current.getX(),current.getZ(),guild);
                current=null;
            }
        }
        @Override public void run() {
            try {
                if(!Bukkit.getOnlinePlayers().isEmpty()) throw new IOException("visitor during installation");
                if(++ticks>10_800) throw new IOException("district build time limit");
                if(ticks%400==0) guild.getLogger().info("ATLAS progress="+done+" queue="+waiting.size()+" tickets="+held.size());
                fillQueue();
                if(current==null) {
                    if(waiting.isEmpty()) {
                        if(done!=chunks.size()) throw new IOException("missing chunk");
                        if(digest.equals(EastSteps.MAP)) steps();
                        else world.save();
                        Files.writeString(log,identity+"\n",StandardOpenOption.CREATE_NEW);
                        Files.delete(permit);
                        cancel();
                        guild.getLogger().info("ATLAS installed="+done+" changed="+changed);
                        guild.ready();
                        return;
                    }
                    if(!waiting.peek().isDone()) return;
                    current=waiting.remove().join();
                    if(!current.isLoaded()) throw new IOException("lost ticket");
                    String prior=current.getPersistentDataContainer().get(installed,PersistentDataType.STRING);
                    if(prior!=null) {
                        if(!digest.equals(prior)) throw new IOException("refusing different edition");
                        release(); ++done;
                        return;
                    }
                    plan(current);
                }
                long deadline=System.nanoTime()+12_000_000;
                int steps=0;
                while(index<cellCount) {
                    int cell=cells[index++];
                    Block b=current.getBlock(cell&15,(cell>>8)-64,(cell>>4)&15);
                    var state=palette[plan[cell]];
                    if(!b.getBlockData().equals(state)) { b.setBlockData(state,false); ++changed; }
                    if((++steps&127)==0 && System.nanoTime()>deadline) return;
                }
                current.getPersistentDataContainer().set(installed,PersistentDataType.STRING,digest);
                release();
                if(++done%25==0) guild.getLogger().info("ATLAS progress="+done+"/"+chunks.size());
            } catch(Exception ex) {
                cleanup();
                cancel();
                guild.failure(ex);
            }
        }
    }
}
