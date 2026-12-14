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
        return inspect(player,records,false);
    }
    static Result inspect(Player player,List<String> records,boolean simple) {
        World world=player.getWorld();Map<Pos,Material> placed=new LinkedHashMap<>();
        for(String record:records) try {
            String[] split=record.split("\\|",2),parts=split[0].split(":");
            if(parts.length!=4 || !parts[0].equals(world.getUID().toString()))continue;
            placed.put(new Pos(Integer.parseInt(parts[1]),Integer.parseInt(parts[2]),Integer.parseInt(parts[3])),Material.valueOf(split[1]));
        }catch(RuntimeException ignored) { }
        Map<Pos,Kind> cache=new HashMap<>();
        Map<Pos,Pos> unreadBedHalves=new HashMap<>(), bedHeads=new HashMap<>();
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
                    if(bed.getPart()==Bed.Part.FOOT)bedHeads.put(q,new Pos(x,q.y(),z));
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
            public int maxHeight(){return world.getMaxHeight();}
            public Pos bedHead(Pos foot) {return bedHeads.get(foot);}
            public Pos unreadPosition(Pos p) {return unreadBedHalves.getOrDefault(p,p);}
            public boolean placed(Pos p) {Material m=placed.get(p);return m!=null && world.isChunkLoaded(p.x()>>4,p.z()>>4) && world.getBlockAt(p.x(),p.y(),p.z()).getType()==m;}
        };
        Result best=null;int scanned=0;
        Set<Pos> candidates=new HashSet<>();
        Pos unread=null;
        for(Map.Entry<Pos,Material> entry:placed.entrySet()) if(entry.getValue().name().endsWith("_BED")) {
            Pos seed=entry.getKey();if(Math.abs(seed.x()-player.getLocation().getBlockX())>24 || Math.abs(seed.z()-player.getLocation().getBlockZ())>24 || Math.abs(seed.y()-player.getLocation().getBlockY())>12)continue;
            Kind kind=grid.kind(seed);
            if(kind==Kind.UNLOADED && unread==null)unread=grid.unreadPosition(seed);
            if(kind==Kind.BED_HEAD) {
                Block b=world.getBlockAt(seed.x(),seed.y(),seed.z());Bed bed=(Bed)b.getBlockData();
                Block foot=b.getRelative(bed.getFacing().getOppositeFace());seed=new Pos(foot.getX(),foot.getY(),foot.getZ());
            }else if(kind!=Kind.BED && kind!=Kind.INCOMPLETE_BED)continue;
            if(!candidates.add(seed))continue;
            Result r=simple?shelter(grid,seed):StarterHouseValidator.inspect(grid,seed);if(r.ready())return r;
            if(better(r,best))best=r;
            if(++scanned>=4)break;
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
                Result r=simple?shelter(grid,seed):StarterHouseValidator.inspect(grid,seed);if(r.ready())return r;
                if(better(r,best))best=r;
                if(kind==Kind.BED && ++scanned>=4)break search;
            }
        }
        if(best!=null)return best;
        if(simple)return unread==null?shelter(grid,null):directFailure("nearby_chunk_not_loaded",new Issue("bed_search",unread,Kind.UNLOADED));
        if(unread!=null)return incomplete(false,0,"nearby_chunk_not_loaded",new Issue("bed_search",unread,Kind.UNLOADED));
        return StarterHouseValidator.inspect(grid,null);
    }
    private static boolean better(Result candidate,Result other) {
        if(other==null)return true;
        if(candidate.shelter()!=null)return candidate.progress()>other.progress()
                || candidate.progress()==other.progress() && candidate.roof()&&!other.roof();
        // A stray outside bed must not displace the player's enclosed work in progress.
        boolean room=candidate.floor()&&candidate.roof(), earlierRoom=other.floor()&&other.roof();
        if(room!=earlierRoom)return room;
        return candidate.progress()>other.progress();
    }
    static JsonObject json(Result r) {
        JsonObject out=new JsonObject();out.addProperty("ready",r.ready());out.addProperty("reason",r.reason());
        if(r.shelter()!=null)return shelterJson(out,r);
        out.addProperty("interiorCells",r.interior());out.addProperty("newStructuralBlocks",r.newBlocks());out.addProperty("structuralBlocks",r.structuralBlocks());
        JsonObject c=new JsonObject();String[] ids={"floor","walls","roof","window","door","bed","construction"};
        boolean[] flags={r.floor(),r.walls(),r.roof(),r.window(),r.door(),r.bed(),r.construction()};
        JsonArray missing=new JsonArray(), unchecked=new JsonArray();
        boolean known=!Set.of("nearby_chunk_not_loaded","housing_storage_unavailable").contains(r.reason());
        // Older clients require seven boolean keys. Do not claim unchecked work is missing.
        for(int i=0;i<ids.length;i++){
            c.addProperty(ids[i],flags[i]);
            if(!known || (r.credit()==null && !ids[i].equals("bed") && !r.reason().equals("room_open_or_over_225_cells")))
                unchecked.add(ids[i]);
            else if(!flags[i])missing.add(ids[i]);
        }
        out.add("checks",c);
        out.add("unchecked",unchecked);
        Credit proof=r.credit();
        if(known && proof!=null) {
            JsonObject placed=new JsonObject();
            placed.addProperty("bed",proof.bed());placed.addProperty("window",proof.window());placed.addProperty("door",proof.door());
            out.add("placementProofs",placed);
            out.addProperty("requiredStructuralBlocks",proof.required());
            out.addProperty("remainingStructuralBlocks",Math.max(0,proof.required()-r.newBlocks()));
            out.add("bedFoot",position(proof.bedFoot()));
            if(r.walls()&&r.floor()&&r.roof()) {
                if(proof.windowSite()!=null)out.add("windowCandidate",position(proof.windowSite()));
                if(proof.doorSite()!=null)out.add("doorCandidate",position(proof.doorSite()));
            }
        }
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
    private static JsonObject shelterJson(JsonObject out,Result r) {
        Shelter s=r.shelter();
        out.addProperty("policy",ShelterVisionModel.POLICY);
        boolean known=!Set.of("nearby_chunk_not_loaded","housing_storage_unavailable").contains(r.reason());
        out.addProperty("available",known);
        JsonObject checks=new JsonObject();checks.addProperty("bed",r.bed());checks.addProperty("roof",r.roof());
        out.add("checks",checks);
        JsonArray missing=new JsonArray(),unchecked=new JsonArray();
        if(!known){missing.add("structure_unknown");unchecked.add("bed");unchecked.add("roof");}
        else {
            if(!r.bed())missing.add("bed");
            if(s.foot()==null)unchecked.add("roof");
            else if(!r.roof())missing.add("roof");
            if(s.foot()!=null&&!s.ownBed())missing.add("bed_placement");
            if(r.roof()&&!s.ownRoof())missing.add("roof_placement");
        }
        if(r.reason().startsWith("visual_"))missing.add(r.reason());
        if(r.reason().startsWith("review_"))unchecked.add("visualReview");
        out.add("missingProofs",missing);out.add("unchecked",unchecked);
        if(s.foot()!=null) {
            out.add("bedFoot",position(s.foot()));out.add("bedHead",position(s.head()));
            if(s.footCover()!=null)out.add("footCover",position(s.footCover()));
            if(s.headCover()!=null)out.add("headCover",position(s.headCover()));
            JsonObject proof=new JsonObject();proof.addProperty("bed",s.ownBed());proof.addProperty("roof",s.ownRoof());
            out.add("placementProofs",proof);
        }
        if(r.issue()!=null){
            JsonObject cell=position(r.issue().position());cell.addProperty("check",r.issue().check());
            cell.addProperty("observed",r.issue().observed().name().toLowerCase(Locale.ROOT));out.add("issue",cell);
        }
        out.addProperty("nextAction",examHint(r));return out;
    }
    private static JsonObject position(Pos p) {
        JsonObject cell=new JsonObject();
        cell.addProperty("x",p.x());cell.addProperty("y",p.y());cell.addProperty("z",p.z());
        return cell;
    }
    private static String site(Result r,boolean door) {
        if(r.credit()==null)return "";
        Pos p=door?r.credit().doorSite():r.credit().windowSite();
        return p==null?"":"可先核对 "+p.x()+","+p.y()+","+p.z()+"。";
    }
    private static String constructionHint(Result r) {
        Credit c=r.credit();
        if(c==null)return "靠近屋内的床再验房。";
        List<String> missing=new ArrayList<>();
        if(!c.bed())missing.add("床脚");
        if(!c.window())missing.add("外窗");
        if(!c.door())missing.add("门下半");
        return "已核实本人施工 "+r.newBlocks()+"/"+r.structuralBlocks()+" 格，至少需 "+c.required()+" 格。"
                +(missing.isEmpty()?"":"缺少"+String.join("、",missing)+"的本人放置记录。")
                +"只计算房间地板、两格高外墙和屋顶，院内堆料不计。";
    }
    static String examHint(Result r) {
        if(r.shelter()!=null) {
            String cell=r.issue()==null?"":"("+r.issue().position().x()+", "+r.issue().position().y()+", "+r.issue().position().z()+")";
            return switch(r.reason()) {
                case "ready"->"女神已核过小屋四视图。保持原样，到考试菜单点验收并交卷。";
                case "review_pending"->"女神正在复核小屋四视图，稍候再看状态。不要反复交卷。";
                case "review_unavailable","review_unclear"->"女神暂未判定，保留房屋和考试进度，稍后会自动复核。";
                case "visual_roof"->"床上只有零散遮盖。把屋顶连成一片，盖住床和旁边的起居空间。";
                case "visual_support"->"屋顶需要有支撑。用柱子或墙体把屋顶和地面连起来。";
                case "visual_space"->"请给床旁留出活动空间和能走进来的入口，不限门窗样式。";
                case "visual_bedInside"->"把整张床放在屋内，让屋顶盖住床头、床脚和床边。";
                case "cover_bed"->"请在"+cell+"或同列更高处补屋顶，遮住床头和床脚。可用木板、楼梯、台阶或玻璃块。";
                case "bed_clearance"->"请移开床上方 "+cell+" 的障碍，让床头与床脚上方各留一格空气。";
                case "bed_placement_unverified"->"这张床缺少本人放置记录。请在自己的屋顶下亲手放一张床。";
                case "roof_placement_unverified"->"床上方 "+cell+" 的遮盖缺少本人记录。只需核对床上方两列，无需重建整屋。";
                default->hint(r).replace("/mycli life status","/mycli guild exam status");
            };
        }
        if(r.ready())return "房屋七项现场通过；保持结构完整，/mycli guild exam submit 一次交卷，无需另接建屋委托。";
        return hint(r).replace("接单后","开考后").replace("/mycli life status","/mycli guild exam status").replace("再 life status","再 guild exam status");
    }
    static String hint(Result r) {String guidance=switch(r.reason()) {
        case "ready"->"房屋七项通过；保持结构完整，用 /mycli life claim 交付。";
        case "place_complete_bed"->"附近未定位到床，房屋其余部分还没验。请站到屋内床边再 /mycli life status，无床时在室内亲手放床。";
        case "complete_bed"->"请核对床头和床脚是否齐全，两格床上方都要留空，再 /mycli life status。";
        case "nearby_chunk_not_loaded"->"靠近房屋让相关区块加载，再 /mycli life status；不要拆已有建筑。";
        case "housing_storage_unavailable"->"施工记录保存未确认，先核对原存储回执或联系服主；不要拆房、重复施工或交付。";
        case "room_open_or_over_225_cells","close_two_block_high_walls"->"补齐两格高墙体、门的上下半和玻璃窗，不能留通向室外的缺口；单间室内不超过225格，再 life status。";
        case "need_3x3_supported_room"->"至少留3×3室内地面，两格通行净空；地板用完整实心方块，床周围留走路位置，再 life status。";
        case "cover_every_room_column"->"把全部室内上方盖住，屋顶在室内地面上方2至8格；木板、玻璃、台阶或楼梯屋顶均可，再 life status。";
        case "add_glass_window"->"在外侧无遮挡的墙上装玻璃或玻璃板。栅栏和贴墙的玻璃不算。"+site(r,false);
        case "add_complete_accessible_door"->"外墙要有完整两格门，门内外留两格净空，门外要有实心落脚点。"+site(r,true);
        case "build_your_own_structure"->constructionHint(r);
        default->"接单后亲手放床、外墙窗和门；至少12个现存结构方块且至少一半房屋结构由你建，不能借用旧村屋摆几块木板，再 life status。";
    };
        Issue issue=r.issue();
        if(issue==null)return guidance;
        if("bed_clearance".equals(issue.check())&&issue.observed()!=Kind.UNLOADED) {
            Pos above=issue.position();
            return "床上方 "+above.x()+","+above.y()+","+above.z()+" 被挡住。请留空床头和床脚上方，外窗应装在墙上。";
        }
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
