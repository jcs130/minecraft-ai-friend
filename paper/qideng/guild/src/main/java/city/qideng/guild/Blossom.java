package city.qideng.guild;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.*;
import org.bukkit.*;
import org.bukkit.block.*;
import org.bukkit.block.data.BlockData;
import org.bukkit.persistence.PersistentDataType;

/** Permit and both digests are checked before this plan is decoded. No building on chunk load. */
final class Blossom {
    static final String HASH="784a6d73cc0569481ef7d09be798f24d9f6838efa88533810b7ef616a2d87e35";
    private record Edit(Block b,BlockData before,BlockData after) {}
    private final List<Edit> edits=new ArrayList<>();
    private final Set<Block> occupied=new HashSet<>();
    private final Guild g;
    private final Map<Long,Chunk> held=new LinkedHashMap<>();
    Blossom(Guild g) { this.g=g; }

    void keep(int x,int z) throws IOException {
        int a=x>>4,b=z>>4;
        long key=Chunk.getChunkKey(a,b);
        if(held.containsKey(key)) return;
        if(!g.world.isChunkGenerated(a,b)) throw new IOException("missing courtyard chunk "+a+","+b);
        Chunk c=g.world.getChunkAt(a,b);
        if(!c.addPluginChunkTicket(g)) throw new IOException("unexpected held chunk");
        held.put(key,c);
    }
    void release() {
        for(Chunk c:held.values()) c.removePluginChunkTicket(g);
        held.clear();
    }
    void verifyBase() throws IOException {
        if(!Bukkit.isPrimaryThread() || !Bukkit.getOnlinePlayers().isEmpty() || !g.atlas.eastReady ||
            !EastSteps.MAP.equals(g.atlas.digest)) throw new IOException("courtyard requires installed empty district");
        var key=new NamespacedKey(g,"atlas");
        for(int[] p:new int[][]{{-46,-16},{-47,-17},{-40,-9},{-31,-13}}) {
            keep(p[0],p[1]);
            String marker=g.world.getChunkAt(p[0]>>4,p[1]>>4).getPersistentDataContainer().get(key,PersistentDataType.STRING);
            if(!EastSteps.MAP.equals(marker)) throw new IOException("different gallery chunk");
        }
    }
    void prepare(byte[] raw) throws IOException {
        var states=new HashMap<String,BlockData>();
        String[] lines=new String(raw,StandardCharsets.US_ASCII).split("\n");
        if(!lines[0].equals("QDG1") || lines.length<400 || lines.length>5500) throw new IOException("bad garden");
        for(int i=1;i<lines.length;i++) {
            String[] r=lines[i].split("\t");
            int x=Integer.parseInt(r[0]),y=Integer.parseInt(r[1]),z=Integer.parseInt(r[2]);
            if(r.length!=5 || x< -59 || x> -24 || y<69 || y>95 || z< -34 || z>15) throw new IOException("bad garden extent");
            keep(x,z);
            Block b=g.world.getBlockAt(x,y,z);
            var old=states.computeIfAbsent(r[3],s->Bukkit.createBlockData("minecraft:"+s));
            var next=states.computeIfAbsent(r[4],s->Bukkit.createBlockData("minecraft:"+s));
            if(!occupied.add(b) || b.getState(false) instanceof Container || b.getState(false) instanceof Sign ||
                b.getState(false) instanceof Banner flag && flag.numberOfPatterns()!=0) throw new IOException("occupied garden site");
            var current=b.getBlockData();
            if(!current.equals(old) && !current.equals(next))
                throw new IOException("courtyard changed "+x+","+y+","+z+" expected "+old+" actual "+current);
            if(!current.equals(next)) edits.add(new Edit(b,old,next));
        }
    }
    int apply() throws IOException {
        if(!Bukkit.getOnlinePlayers().isEmpty()) throw new IOException("empty city required");
        for(var e:edits) if(!e.b.getBlockData().equals(e.before)) throw new IOException("courtyard changed while preparing");
        for(var e:edits) e.b.setBlockData(e.after,false);
        for(var e:edits) if(!e.b.getBlockData().equals(e.after)) throw new IOException("garden write failed at "+e.b.getLocation());
        return edits.size();
    }
}
