package org.afuhome.agentfriend;

import com.google.gson.*;
import java.util.*;
import org.bukkit.*;
import org.bukkit.block.Block;
import org.bukkit.block.data.Bisected;
import org.bukkit.block.data.type.Bed;
import org.bukkit.block.data.type.Door;
import org.bukkit.block.data.type.Slab;
import org.bukkit.block.data.type.Stairs;
import org.bukkit.entity.Player;
import static org.afuhome.agentfriend.StarterHouseValidator.*;

final class StarterHouseInspection {
    static String key(Block b) { return b.getWorld().getUID()+":"+b.getX()+":"+b.getY()+":"+b.getZ(); }
    static String record(Block b) { return key(b)+"|"+b.getType().name(); }
    static Result inspect(Player player,List<String> records) {
        World world=player.getWorld();Map<Pos,Material> placed=new LinkedHashMap<>();
        for(String record:records) try {
            String[] split=record.split("\\|",2),parts=split[0].split(":");
            if(parts.length!=4 || !parts[0].equals(world.getUID().toString()))continue;
            placed.put(new Pos(Integer.parseInt(parts[1]),Integer.parseInt(parts[2]),Integer.parseInt(parts[3])),Material.valueOf(split[1]));
        }catch(RuntimeException ignored) { }
        Map<Pos,Kind> cache=new HashMap<>();
        Map<Pos,Pos> unreadBedHalves=new HashMap<>();
        Grid grid=new Grid() {
            public Kind kind(Pos p) {return cache.computeIfAbsent(p,q->{
                if(q.y()<world.getMinHeight() || q.y()>=world.getMaxHeight())return Kind.OBSTACLE;
                if(!world.isChunkLoaded(q.x()>>4,q.z()>>4))return Kind.UNLOADED;
                Block b=world.getBlockAt(q.x(),q.y(),q.z());Material m=b.getType();
                if(b.getBlockData() instanceof Bed bed) {
                    var direction=bed.getPart()==Bed.Part.FOOT?bed.getFacing():bed.getFacing().getOppositeFace();
                    int x=q.x()+direction.getModX(),z=q.z()+direction.getModZ();
                    if(!world.isChunkLoaded(x>>4,z>>4)){
                        unreadBedHalves.put(q,new Pos(x,q.y(),z));
                        return Kind.UNLOADED;
                    }
                    Block other=world.getBlockAt(x,q.y(),z);
                    if(other.getType()!=m || !(other.getBlockData() instanceof Bed pair) || pair.getPart()==bed.getPart() || pair.getFacing()!=bed.getFacing())return Kind.INCOMPLETE_BED;
                    return bed.getPart()==Bed.Part.FOOT?Kind.BED:Kind.BED_HEAD;
                }
                if(b.getBlockData() instanceof Door door) {
                    int dy=door.getHalf()==Bisected.Half.BOTTOM?1:-1;
                    if(q.y()+dy<world.getMinHeight() || q.y()+dy>=world.getMaxHeight())return Kind.INCOMPLETE_DOOR;
                    Block other=b.getRelative(0,dy,0);
                    if(other.getType()!=m || !(other.getBlockData() instanceof Door pair) || pair.getHalf()==door.getHalf() || pair.getFacing()!=door.getFacing())return Kind.INCOMPLETE_DOOR;
                    return dy==1?Kind.DOOR:Kind.DOOR_TOP;
                }
                if(m==Material.GLASS || m==Material.TINTED_GLASS || m.name().endsWith("_STAINED_GLASS"))return Kind.GLASS;
                if(m==Material.GLASS_PANE || m.name().endsWith("_STAINED_GLASS_PANE"))return Kind.PANE;
                if(java.util.Set.of(Material.CHEST,Material.TRAPPED_CHEST,Material.BARREL,Material.CRAFTING_TABLE,
                        Material.FURNACE,Material.BLAST_FURNACE,Material.SMOKER,Material.SMITHING_TABLE,
                        Material.CARTOGRAPHY_TABLE,Material.FLETCHING_TABLE,Material.LOOM).contains(m))return Kind.FURNITURE;
                if(m.isOccluding())return Kind.SOLID;
                if(b.getBlockData() instanceof Slab || b.getBlockData() instanceof Stairs)return Kind.ROOF;
                if(b.isLiquid())return Kind.LIQUID;
                return b.isPassable()?Kind.AIR:Kind.OBSTACLE;
            });}
            public Pos unreadPosition(Pos p) {return unreadBedHalves.getOrDefault(p,p);}
            public boolean placed(Pos p) {Material m=placed.get(p);return m!=null && world.isChunkLoaded(p.x()>>4,p.z()>>4) && world.getBlockAt(p.x(),p.y(),p.z()).getType()==m;}
        };
        Result best=null;int scanned=0;
        Pos unread=null;
        for(Map.Entry<Pos,Material> entry:placed.entrySet()) if(entry.getValue().name().endsWith("_BED")) {
            Pos seed=entry.getKey();if(Math.abs(seed.x()-player.getLocation().getBlockX())>24 || Math.abs(seed.z()-player.getLocation().getBlockZ())>24 || Math.abs(seed.y()-player.getLocation().getBlockY())>12)continue;
            Kind kind=grid.kind(seed);
            if(kind==Kind.UNLOADED && unread==null)unread=grid.unreadPosition(seed);
            if(kind==Kind.BED_HEAD) {
                Block b=world.getBlockAt(seed.x(),seed.y(),seed.z());Bed bed=(Bed)b.getBlockData();
                Block foot=b.getRelative(bed.getFacing().getOppositeFace());seed=new Pos(foot.getX(),foot.getY(),foot.getZ());
            }else if(kind!=Kind.BED && kind!=Kind.INCOMPLETE_BED)continue;
            Result r=StarterHouseValidator.inspect(grid,seed);if(r.ready())return r;if(best==null||r.progress()>best.progress())best=r;
            if(kind!=Kind.INCOMPLETE_BED && ++scanned>=4)break;
        }
        // Inspect a nearby existing bed too: structural checks are facts, while
        // construction remains bound exclusively to the supplied actor's records.
        if(scanned==0) {
            Location at=player.getLocation();
            search: for(int y=-3;y<=3;y++)for(int x=-6;x<=6;x++)for(int z=-6;z<=6;z++) {
                Pos seed=new Pos(at.getBlockX()+x,at.getBlockY()+y,at.getBlockZ()+z);
                Kind kind=grid.kind(seed);
                if(kind==Kind.UNLOADED && unread==null)unread=grid.unreadPosition(seed);
                if(kind!=Kind.BED && kind!=Kind.INCOMPLETE_BED)continue;
                Result r=StarterHouseValidator.inspect(grid,seed);if(r.ready())return r;if(best==null||r.progress()>best.progress())best=r;
                if(kind==Kind.BED && ++scanned>=4)break search;
            }
        }
        if(best!=null)return best;
        if(unread!=null)return incomplete(false,0,"nearby_chunk_not_loaded",new Issue("bed_search",unread,Kind.UNLOADED));
        return StarterHouseValidator.inspect(grid,null);
    }
    static JsonObject json(Result r) {
        JsonObject out=new JsonObject();out.addProperty("ready",r.ready());out.addProperty("reason",r.reason());
        out.addProperty("interiorCells",r.interior());out.addProperty("newStructuralBlocks",r.newBlocks());out.addProperty("structuralBlocks",r.structuralBlocks());
        JsonObject c=new JsonObject();String[] ids={"floor","walls","roof","window","door","bed","construction"};
        boolean[] flags={r.floor(),r.walls(),r.roof(),r.window(),r.door(),r.bed(),r.construction()};
        JsonArray missing=new JsonArray();
        for(int i=0;i<ids.length;i++){c.addProperty(ids[i],flags[i]);if(!flags[i])missing.add(ids[i]);}out.add("checks",c);
        boolean known=!Set.of("nearby_chunk_not_loaded","housing_storage_unavailable").contains(r.reason());
        if(!known)missing.add("structure_unknown");
        if(r.issue()!=null) {
            Issue issue=r.issue();Pos p=issue.position();
            JsonObject cell=new JsonObject();cell.addProperty("check",issue.check());
            cell.addProperty("x",p.x());cell.addProperty("y",p.y());cell.addProperty("z",p.z());
            cell.addProperty("observed",issue.observed().name().toLowerCase(Locale.ROOT));
            out.add("issue",cell);
        }
        out.addProperty("available",known);out.add("missingProofs",missing);
        out.addProperty("nextAction",hint(r));return out;
    }
    static String examHint(Result r) {
        if(r.ready())return "房屋七项现场通过；保持结构完整，/mycli guild exam submit 一次交卷，无需另接建屋委托。";
        return hint(r).replace("接单后","开考后").replace("/mycli life status","/mycli guild exam status").replace("再 life status","再 guild exam status");
    }
    static String hint(Result r) {String guidance=switch(r.reason()) {
        case "ready"->"房屋七项通过；保持结构完整，用 /mycli life claim 交付。";
        case "place_complete_bed","complete_bed"->"在你接单后建的小屋内亲手放一张完整床，站到24格内再 /mycli life status 验房。";
        case "nearby_chunk_not_loaded"->"靠近房屋让相关区块加载，再 /mycli life status；不要拆已有建筑。";
        case "housing_storage_unavailable"->"施工记录保存未确认，先核对原存储回执或联系服主；不要拆房、重复施工或交付。";
        case "room_open_or_over_225_cells","close_two_block_high_walls"->"补齐两格高墙体、门的上下半和玻璃窗，不能留通向室外的缺口；单间室内不超过225格，再 life status。";
        case "need_3x3_supported_room"->"至少留3×3室内地面，两格通行净空；地板用完整实心方块，床周围留走路位置，再 life status。";
        case "cover_every_room_column"->"把全部室内上方盖住，屋顶在室内地面上方2至8格；木板、玻璃、台阶或楼梯屋顶均可，再 life status。";
        case "add_glass_window"->"在外墙安至少一格玻璃或玻璃板窗，不能把玻璃随便铺在地上，再 life status。";
        case "add_complete_accessible_door"->"亲手在外墙放完整的两格门，门内外留两格净空和落脚地面，再 life status。";
        default->"接单后亲手放床、外墙窗和门；至少12个现存结构方块且至少一半房屋结构由你建，不能借用旧村屋摆几块木板，再 life status。";
    };
        Issue issue=r.issue();
        if(issue==null)return guidance;
        Pos p=issue.position();
        String cell="("+p.x()+", "+p.y()+", "+p.z()+")";
        return switch(issue.observed()) {
            case UNLOADED -> "检查用到的坐标 "+cell+" 尚未加载。"+guidance;
            case LIQUID -> cell+" 有水或岩浆。先清除液体并按该处用途补地板、墙或门外落脚点。"+guidance;
            case OBSTACLE, FURNITURE -> cell+" 有障碍。检查这格的净空或使用符合要求的结构方块。"+guidance;
            default -> "检查坐标 "+cell+"。"+guidance;
        };
    }
}
