package city.qideng.commons;

import java.util.*;
import org.bukkit.*;
import org.bukkit.block.Block;
import org.bukkit.block.data.*;
import org.bukkit.block.data.type.*;
import org.bukkit.entity.Player;
import static city.qideng.commons.Footpath.Step;

/** Main thread only. No chunk tickets, block edits, entity spawning or teleporting. */
final class WalkingGround implements Footpath.Ground {
    private final World world;
    private final Player owner;
    private record Shape(int lo,int hi) {}
    private static final Shape AIR=new Shape(0,0), SOLID=new Shape(0,16), STOP=new Shape(-64,64);
    private final Map<Long,Shape> cells=new HashMap<>();
    WalkingGround(Player p){owner=p;world=p.getWorld();}
    static boolean sent(Player p,World w,int x,int z){
        return w==p.getWorld() && w.isChunkLoaded(x>>4,z>>4) && p.isChunkSent(Chunk.getChunkKey(x>>4,z>>4));
    }
    private Shape sample(int x,int y,int z) {
        if(y<world.getMinHeight() || y>=world.getMaxHeight())return STOP;
        long k=Block.getBlockKey(x,y,z);
        Shape cached=cells.get(k);
        if(cached!=null)return cached;
        if(!sent(owner,world,x,z)||!world.getWorldBorder().isInside(new Location(world,x+.5,y,z+.5)))return STOP;
        var s=classify(world.getBlockAt(x,y,z));
        cells.put(k,s);
        return s;
    }
    private static Shape classify(Block b) {
        var type=b.getType();
        if(type.isAir())return AIR;
        if(b.isLiquid()||switch(type) {
            case LAVA, WATER, FIRE, SOUL_FIRE, MAGMA_BLOCK, POWDER_SNOW, CACTUS, SWEET_BERRY_BUSH, WITHER_ROSE,
                 COBWEB, CAMPFIRE, SOUL_CAMPFIRE, POINTED_DRIPSTONE, END_PORTAL, END_GATEWAY, NETHER_PORTAL,
                 BUBBLE_COLUMN, TRIPWIRE, SCAFFOLDING, LAVA_CAULDRON, HONEY_BLOCK, SLIME_BLOCK -> true;
            default -> false;
        })return STOP;
        if(type.isOccluding() && type.isSolid())return SOLID;
        var data=b.getBlockData();
        if(data instanceof Waterlogged wet && wet.isWaterlogged() || type.name().endsWith("_PRESSURE_PLATE")
                || data instanceof Fence || data instanceof Wall || data instanceof GlassPane
                || data instanceof TrapDoor trap && trap.isOpen())return STOP;
        if(data instanceof Door || data instanceof Gate)return ((Openable)data).isOpen()?AIR:STOP;
        if(b.isPassable())return AIR;
        double lo=1,hi=0;
        for(var box:b.getCollisionShape().getBoundingBoxes()) {
            // A centered player is .6 blocks wide.
            if(box.getMaxX()<=.19 || box.getMinX()>=.81 || box.getMaxZ()<=.19 || box.getMinZ()>=.81)continue;
            lo=Math.min(lo,box.getMinY());hi=Math.max(hi,box.getMaxY());
        }
        if(hi>1 || lo<0)return STOP;
        return hi>lo?new Shape((int)Math.floor(16*lo),(int)Math.ceil(16*hi)):AIR;
    }
    private boolean clear(int x,int feet,int z,int height) {
        for(int y=Math.floorDiv(feet,16);y<=Math.floorDiv(feet+height-1,16);y++) {
            var cell=sample(x,y,z);
            if(cell==STOP||cell!=AIR && y*16+cell.hi>feet && y*16+cell.lo<feet+height)return false;
        }
        return true;
    }
    @Override public Step landing(int x,int feet,int z) {
        // Maximum descent is one block. Reject narrow cavities and high, partial barriers.
        for(int y=Math.floorDiv(feet+15,16);y>=Math.floorDiv(feet-17,16);y--) {
            var cell=sample(x,y,z);
            if(cell==STOP)return null;
            if(cell==AIR)continue;
            int top=16*y+cell.hi;
            return Math.abs(top-feet)<=16 && clear(x,top,z,30)?new Step(x,top,z):null;
        }
        return null;
    }
    @Override public boolean connects(Step from,Step to) {
        if(from.feet()==to.feet())return true;
        Step low=from.feet()<to.feet()?from:to;
        int rise=Math.abs(from.feet()-to.feet());
        return rise<=16 && clear(low.x(),low.feet(),low.z(),30+(rise<=9?rise:20));
    }
}