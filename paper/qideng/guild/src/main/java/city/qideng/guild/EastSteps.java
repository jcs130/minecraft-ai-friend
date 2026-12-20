package city.qideng.guild;

import java.io.IOException;
import java.util.LinkedHashMap;
import java.util.Map;
import org.bukkit.Bukkit;
import org.bukkit.Chunk;
import org.bukkit.Material;
import org.bukkit.block.Block;
import org.bukkit.block.data.BlockData;

/** Clear the two approaches in the known qd18 district. Preflight both before any write. */
final class EastSteps {
    static final String MAP="7f6fa999d4162179b4485569f67089e67e3d66dea9c74b3feea1462968854534";
    private record Change(BlockData before,BlockData after) {}

    static int fit(Chunk chunk,Chunk landing) throws IOException {
        if(!Bukkit.isPrimaryThread() || !Bukkit.getOnlinePlayers().isEmpty() ||
                chunk.getX()!=-2 || chunk.getZ()!=-1 || landing.getX()!=-4 || landing.getZ()!=-4 ||
                landing.getWorld()!=chunk.getWorld()) throw new IOException("east steps require empty city");
        var west=Bukkit.createBlockData("minecraft:stone_brick_stairs[facing=west,half=bottom,shape=straight,waterlogged=false]");
        var brick=Material.STONE_BRICKS.createBlockData();
        var air=Material.AIR.createBlockData();
        Map<Block,Change> plan=new LinkedHashMap<>();
        for(int z=-8;z<=-5;z++) {
            // Check the approach on the old road without changing it.
            Material road=z==-8 || z==-5?Material.STONE:Material.POLISHED_ANDESITE;
            if(chunk.getBlock(-23&15,70,z&15).getType()!=road) throw new IOException("missing east approach");
            for(int y=71;y<=74;y++) if(!chunk.getBlock(-23&15,y,z&15).isEmpty())
                throw new IOException("blocked east approach");
            for(int i=0;i<4;i++) {
                int x=(-24-i)&15, y=71+i;
                var floor=switch(z) {
                    case -7 -> Material.SMOOTH_SANDSTONE;
                    case -6 -> Material.POLISHED_ANDESITE;
                    default -> Material.POLISHED_TUFF;
                };
                if(i<3) plan.put(chunk.getBlock(x,y+1,z&15),new Change(west,air));
                plan.put(chunk.getBlock(x,y,z&15),new Change(i<3?brick:floor.createBlockData(),west));
                for(int h=i==3?1:2;h<=3;h++) if(!chunk.getBlock(x,y+h,z&15).isEmpty())
                    throw new IOException("blocked east stairway");
            }
        }
        if(plan.size()!=28) throw new IOException("bad east stair plan");
        // A plain crafting table, no inventories or block entities. Preserve the wall sign.
        if(landing.getBlock(-49&15,90,-51&15).getType()!=Material.POLISHED_ANDESITE ||
           landing.getBlock(-52&15,90,-52&15).getType()!=Material.STONE_BRICKS ||
           !landing.getBlock(-49&15,92,-51&15).isEmpty() ||
           !landing.getBlock(-52&15,92,-52&15).isEmpty() ||
           landing.getBlock(-49&15,93,-51&15).getType()!=Material.SPRUCE_WALL_SIGN)
            throw new IOException("changed tower landing");
        BlockData table=Material.CRAFTING_TABLE.createBlockData();
        plan.put(landing.getBlock(-49&15,91,-51&15),new Change(table,air));
        plan.put(landing.getBlock(-52&15,91,-52&15),new Change(air,table));
        // Allow an interrupted final save to be checked again. No mixing of layouts,
        // no repair on every boot, and no container, player block or road replacement.
        if(plan.entrySet().stream().allMatch(e->e.getKey().getBlockData().equals(e.getValue().after()))) return 0;
        for(var e:plan.entrySet()) if(!e.getKey().getBlockData().equals(e.getValue().before())) {
            Block b=e.getKey();
            throw new IOException("unexpected stair at "+b.getX()+" "+b.getY()+" "+b.getZ());
        }
        plan.forEach((b,change)->b.setBlockData(change.after(),false));
        for(var e:plan.entrySet()) if(!e.getKey().getBlockData().equals(e.getValue().after()))
            throw new IOException("could not verify east step");
        return plan.size();
    }
}
