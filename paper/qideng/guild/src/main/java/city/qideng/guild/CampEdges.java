package city.qideng.guild;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.LinkedHashMap;
import org.bukkit.Bukkit;
import org.bukkit.Material;
import org.bukkit.NamespacedKey;
import org.bukkit.block.Block;
import org.bukkit.block.data.BlockData;
import org.bukkit.persistence.PersistentDataType;
import org.bukkit.util.BoundingBox;

/** Add timber and masonry at two clipped edges of the single outdoor camp.
 * Only the operator-approved, installed qd18 atlas uses palette index zero for air. */
final class CampEdges {
    private CampEdges() {}
    private static final int[] CAMP={-814,65,-792,-768,105,-752};
    private static final int[][] CHUNKS={{-50,-50},{-49,-50},{-50,-47},{-49,-47},{-49,-48}};

    /** False means defer until the next local visit. A changed build is left alone. */
    static boolean fit(Guild g) {
        if(!Bukkit.isPrimaryThread() || !g.active) return false;
        if(!EastSteps.MAP.equals(g.atlas.digest)) return true;
        Atlas.Zone camp=null;
        for(var zone:g.atlas.zones)
            if(zone.id().equals("illager_camp") && Arrays.equals(zone.q(),CAMP)) camp=zone;
        if(camp==null) return true;
        var stamp=new NamespacedKey(g,"atlas");
        for(var pos:CHUNKS) {
            if(!g.world.isChunkLoaded(pos[0],pos[1])) return false;
            var chunk=g.world.getChunkAt(pos[0],pos[1]);
            if(!chunk.isEntitiesLoaded()) return false;
            if(!g.atlas.digest.equals(chunk.getPersistentDataContainer().get(stamp,PersistentDataType.STRING))) return true;
        }
        var patch=new LinkedHashMap<Block,BlockData>();
        int anchors=0;
        try(var stream=g.getResource("camp_edges.tsv")) {
            if(stream==null) throw new IOException("missing camp_edges.tsv");
            for(String line:new String(stream.readAllBytes(),StandardCharsets.US_ASCII).split("\\R")) {
                if(line.isBlank() || line.startsWith("#")) continue;
                String[] row=line.split("\t");
                int x0=Integer.parseInt(row[0]), x1=Integer.parseInt(row[1]);
                int y0=Integer.parseInt(row[2]), y1=Integer.parseInt(row[3]);
                int z=Integer.parseInt(row[4]), original=Integer.parseInt(row[5]);
                var data=Bukkit.createBlockData("minecraft:"+row[6]);
                if(x0>x1 || y0>y1 || !camp.inside(x0,y0,z) || !camp.inside(x1,y1,z)
                        || x0< -796 || x1> -778 || (z!=-792 && z!=-752 && z!=-753)
                        || (z==-792 && (x1> -784 || y0<75 || y1>76))
                        || (z==-753 && (x0< -781 || original==0))
                        || (z==-752 && original==0 && y1>71))
                    throw new IOException("camp limits");
                for(int x=x0;x<=x1;x++) for(int y=y0;y<=y1;y++) {
                    if(camp.data()[camp.index(x,y,z)]!=original) throw new IOException("camp source");
                    var block=g.world.getBlockAt(x,y,z);
                    if(original!=0) {
                        if(!block.getBlockData().equals(data)) return true;
                        anchors++;
                    } else if(patch.put(block,data)!=null) throw new IOException("duplicate camp cell");
                }
            }
            if(anchors!=31 || patch.size()!=79) throw new IOException("incomplete camp table");
        } catch(IOException | RuntimeException e) {
            g.getLogger().warning("CAMP edges skipped, invalid repair table");
            return true;
        }
        // Validate the whole patch before touching either edge. A completed patch,
        // a partial save and even one player-placed block are all left untouched.
        for(var b:patch.keySet()) if(b.getType()!=Material.AIR) return true;
        for(var b:patch.keySet()) if(!g.world.getNearbyEntities(BoundingBox.of(b)).isEmpty()) return false;
        patch.forEach((b,data)->b.setBlockData(data,false));
        g.getLogger().info("CAMP edges north=13 south=66");
        return true;
    }
}
