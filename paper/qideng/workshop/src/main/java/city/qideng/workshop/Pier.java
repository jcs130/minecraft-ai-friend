package city.qideng.workshop;

import java.util.*;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.NamedTextColor;
import org.bukkit.*;
import org.bukkit.block.*;
import org.bukkit.block.data.BlockData;
import org.bukkit.block.sign.Side;
import org.bukkit.persistence.PersistentDataType;
import static org.bukkit.Material.*;

/** A single new pier on the existing Frontier bridge. No terrain reset or remote block queries. */
final class Pier {
    static final int X=38,Y=72,Z=18;
    static final NamespacedKey STAMP=new NamespacedKey("qidengworkshop","pier");
    static final NamespacedKey STATION=new NamespacedKey("qidengworkshop","station");
    static final String VERSION="lantern-quay-1";
    static final int RANGE=26;
    final World world;
    private final Map<Spot,String[]> signs=new LinkedHashMap<>();
    private record Cell(int x,int y,int z) {}
    private final Map<Cell,BlockData> plan=new LinkedHashMap<>();
    private final Map<String,BlockData> palette=new HashMap<>();

    Pier(World world) { this.world=world; }
    boolean loaded() { return world.isChunkLoaded(2,0) && world.isChunkLoaded(2,1); }
    Location at(Spot p) { return new Location(world,X+p.x()+.5,Y,Z+p.z()+.5); }
    Block block(Spot p) { return world.getBlockAt(X+p.x(),Y,Z+p.z()); }
    boolean footprint(Location at) {
        return at!=null && at.getWorld()==world && at.getBlockX()>=32 && at.getBlockX()<=44
            && at.getBlockZ()>=6 && at.getBlockZ()<=31 && at.getBlockY()>=71 && at.getBlockY()<=80;
    }
    boolean region(Location at) {
        return at.getWorld()==world && Math.abs(at.getY()-Y)<=5
            && at.distanceSquared(at(Job.BELL))<=14*14;
    }
    boolean station(Job job) {
        return loaded() && block(job.desk).getType()==job.block;
    }
    boolean matched(Job job,Barrel barrel) {
        return barrel.getWorld()==world && barrel.getX()==X+job.barrel.x() && barrel.getZ()==Z+job.barrel.z()
            && barrel.getY()==Y && job.id.equals(barrel.getPersistentDataContainer().get(STATION,PersistentDataType.STRING));
    }
    Job bin(Block block) {
        if (block.getWorld()!=world || block.getY()!=Y) return null;
        for (Job job:Job.values()) if (block.getX()==X+job.barrel.x() && block.getZ()==Z+job.barrel.z()) return job;
        return null;
    }
    private void put(int x,int y,int z,String name) {
        if (x< -6 || x>6 || z< -13 || z>13 || y< -10 || y>9) throw new IllegalArgumentException("outside dock");
        plan.put(new Cell(x,y,z),palette.computeIfAbsent(name,t->Bukkit.createBlockData("minecraft:"+t)));
    }
    private void at(Spot p,String name) { put(p.x(),0,p.z(),name); }
    private void fence(int x,int z,String connections) {
        put(x,0,z,"spruce_fence["+connections+"]");
    }
    private void pillar(int x,int z,int top) {
        for(int y=0;y<=top;y++) put(x,y,z,"stripped_dark_oak_log");
    }
    private void sign(int x,int z,String direction,String... lines) {
        put(x,1,z,"birch_wall_sign[facing="+direction+"]");
        signs.put(new Spot(x,z),lines);
    }

    private void draft() {
        // A three-wide walk through exactly three existing fence positions. Keep both bridge lamp posts.
        for(int x=-2;x<=0;x++) {
            put(x,0,-13,"air");
            for(int z=-12;z< -10;z++) put(x,-1,z,"spruce_planks");
        }
        for(int z=-12;z< -9;z++) for(int x:new int[]{-3,1}) {
            if (x==1 && z==-12) continue; // existing bridge rail
            put(x,-1,z,"dark_oak_log");
            fence(x,z,"north=true,south=true");
        }
        for(int z=-10;z<=13;z++) for(int x=-6;x<=6;x++) {
            boolean edge=Math.abs(x)==6 || z==13;
            boolean strip=Math.abs(x)==2;
            String floor=edge?"dark_oak_log":strip?"stripped_spruce_log[axis=z]":
                Math.abs(x)<2 ? ((z%5==0 && x==0)?"chiseled_tuff_bricks":"bamboo_mosaic") :
                ((z+10)%6==0?"stripped_spruce_log[axis=x]":"spruce_planks");
            if (x>=-5 && x<=-2 && z>=5 && z<=10) floor="grass_block";
            put(x,-1,z,floor);
            if (Math.abs(x)==6) fence(x,z,"north=true,south=true");
            if (z==13 || z==-10 && (x< -3 || x>1)) fence(x,z,"east=true,west=true");
        }
        for(int x:new int[]{-5,5}) for(int z:new int[]{-9,-2,5,12}) {
            for(int y=-10;y< -1;y++) put(x,y,z,y< -7?"tuff_bricks":"stripped_spruce_log");
            for(int a=-6;a<=6;a++) put(a,-2,z,"dark_oak_log[axis=x]");
        }
        // Two long open arcades. The centre lane stays open to the sky.
        for(int s:new int[]{-1,1}) {
            for(int z:new int[]{-9,-2,5}) {
                for(int a:new int[]{3,6}) pillar(a*s,z,3);
                for(int a=3;a<=6;a++) put(a*s,3,z,"stripped_mangrove_log[axis=x]");
                put(s*3,2,z+1,"lantern[hanging=true]");
                put(s*3,3,z+1,"dark_oak_planks");
                put(s*3,-1,z+1,"ochre_froglight");
            }
            for(int z=-10;z<=6;z++) {
                boolean end=z==-10 || z==6;
                put(6*s,3,z,"dark_oak_log[axis=z]");
                put(3*s,3,z,"dark_oak_log[axis=z]");
                for(int a=2;a<=6;a++) {
                    int h=6-Math.abs(a-4);
                    String facing=(a<4)==(s>0)?"east":"west";
                    if (a==4) put(a*s,h,z,end?"chiseled_deepslate":"dark_prismarine_slab");
                    else put(a*s,h,z,(end?"deepslate_tile":"dark_prismarine")+"_stairs[facing="+facing+"]");
                    if(end && h>=5) put(a*s,h-1,z,"mangrove_planks");
                }
            }
            for (int z:new int[]{-10,6}) {
                put(s*2,5,z,"polished_deepslate_slab");
                put(s*6,5,z,"polished_deepslate_slab");
                put(s*4,7,z,"weathered_copper_bulb[lit=true]");
            }
            for(int z:new int[]{-6,1}) {
                put(s*6,1,z,"mangrove_fence");
                put(s*6,2,z,"lantern[hanging=true]");
            }
        }
        // Moon gate. No low ceiling over the bridge entrance.
        for(int x:new int[]{-3,1}) {
            pillar(x,-10,3);
            put(x,4,-10,"chiseled_tuff_bricks");
            put(x,5,-10,"lantern");
        }
        for(int x=-2;x<=0;x++) {
            put(x,3,-10,"stripped_mangrove_log[axis=x]");
            put(x,4,-10,"dark_prismarine_slab");
        }
        put(-1,2,-10,"lantern[hanging=true]");
        sign(-3,-11,"north","✦ 灯河驿路 ✦","百 工 渡","进门看七行","/workshop");
        // Grass run beside the training court, separate from the worker lane.
        for(int z=5;z<=11;z++) fence(-1,z,"north=true,south=true");
        for(int x=-5;x< -1;x++) fence(x,11,"east=true,west=true");
        for(int x:new int[]{-5,-2}) put(x,0,10,"hay_block");
        for(int x:new int[]{-6,-1,6}) {
            pillar(x,13,1);
            put(x,2,13,"lantern");
        }
        for(int z:new int[]{7,11}) {
            pillar(6,z,1);
            put(6,2,z,"lantern");
        }
        for(int z=6;z<13;z++) for(int x=0;x<=5;x++) {
            if(z==6 || z==12 || x==0 || x==5) put(x,-1,z,(x+z)%3==0?"ochre_froglight":"waxed_cut_copper");
            else put(x,-1,z,"smooth_sandstone");
        }
        put(2,0,12,"target");
        put(3,0,12,"target");
        for (Job job:Job.values()) {
            String face=job.desk.x()<0?"east":"west";
            String type=job.block.getKey().getKey();
            if (job==Job.SMITH || job==Job.ARMOR || job==Job.WARD || job==Job.SHEEP)
                type+="[facing="+face+"]";
            at(job.desk,type);
            at(job.barrel,"barrel[facing="+face+"]");
            put(job.desk.x(),1,job.desk.z(),"birch_wall_sign[facing="+face+"]");
            put(Integer.signum(job.desk.x())*6,1,job.desk.z(),"stripped_spruce_log");
            signs.put(job.desk,new String[]{"「"+job.title+"」",job.name,"潜行右键配置","邻桶看用料"});
        }
        at(Job.BELL,"bell[facing=north]");
        at(Job.VAT,"water_cauldron[level=3]");
        put(5,0,3,"crafting_table");
        at(Job.POLE,"white_banner[rotation=4]");
        put(3,0,-1,"flowering_azalea_leaves[persistent=true]");
        put(3,0,0,"flowering_azalea_leaves[persistent=true]");
        put(-3,0,-1,"mangrove_leaves[persistent=true]");
        put(-3,0,1,"mangrove_leaves[persistent=true]");
    }

    private Block cell(Cell c) { return world.getBlockAt(X+c.x,Y+c.y,Z+c.z); }

    /** Called once with both existing chunks available, on the server thread. */
    int install() {
        if(!loaded()) throw new IllegalStateException("pier chunks not loaded");
        var tag=world.getPersistentDataContainer();
        if(tag.has(STAMP)) {
            if(!VERSION.equals(tag.get(STAMP,PersistentDataType.STRING))) throw new IllegalStateException("unknown stamp");
            for(Job j:Job.values()) {
                if(!(block(j.barrel).getState() instanceof Barrel b) || !matched(j,b))
                    throw new IllegalStateException("missing stockroom "+j.id);
            }
            return 0;
        }
        draft();
        for (Cell c:plan.keySet()) {
            Material before=cell(c).getType();
            if (c.z==-13) {
                if (before==SPRUCE_FENCE && cell(c).getRelative(BlockFace.DOWN).getType()==DARK_OAK_LOG) continue;
            } else if(before.isAir() || c.y==-10 && before==WATER) continue;
            throw new IllegalStateException("reserved plot occupied "+c+" "+before);
        }
        if(world.getNearbyEntities(new org.bukkit.util.BoundingBox(32,62,5,45,81,32)).stream()
                .anyMatch(e->e instanceof org.bukkit.entity.Hanging
                    || e instanceof org.bukkit.entity.ArmorStand || e instanceof org.bukkit.entity.Vehicle))
            throw new IllegalStateException("decoration on plot");
        // Reserve first. An interrupted build is never treated as a request for more supplies.
        tag.set(STAMP,PersistentDataType.STRING,"building");
        for(var entry:plan.entrySet()) if (entry.getKey().z!=-13)
            cell(entry.getKey()).setBlockData(entry.getValue(),false);
        for(var entry:signs.entrySet()) {
            Sign sign=(Sign)block(entry.getKey()).getRelative(BlockFace.UP).getState();
            var face=sign.getSide(Side.FRONT);
            for(int line=0;line<entry.getValue().length;line++)
                face.line(line,Component.text(entry.getValue()[line],line==0?NamedTextColor.DARK_RED:NamedTextColor.DARK_GRAY));
            sign.setWaxed(true);
            if(!sign.update(false,false)) throw new IllegalStateException("invalid sign");
        }
        for(Job j:Job.values()) {
            Barrel barrel=(Barrel)block(j.barrel).getState();
            barrel.getPersistentDataContainer().set(STATION,PersistentDataType.STRING,j.id);
            barrel.customName(Component.text("百工渡 · "+j.title+"公仓",NamedTextColor.DARK_AQUA));
            Stock.seed(j,barrel);
            if(!barrel.update(false,false)) throw new IllegalStateException("stockroom not created");
        }
        for(Cell c:plan.keySet()) if(c.z==-13) cell(c).setType(AIR,false);
        tag.set(STAMP,PersistentDataType.STRING,VERSION);
        int size=plan.size();
        plan.clear(); palette.clear(); signs.clear();
        return size;
    }
}
