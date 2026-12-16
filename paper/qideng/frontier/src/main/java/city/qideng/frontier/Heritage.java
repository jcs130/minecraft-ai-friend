package city.qideng.frontier;

import java.util.*;
import org.bukkit.*;
import org.bukkit.block.Block;
import org.bukkit.block.data.Bisected;
import org.bukkit.block.data.type.Door;
import org.bukkit.entity.Player;
import org.bukkit.util.BoundingBox;

/** Main-thread, per-chunk index. No retained Bukkit structure, chunk or entity references. */
final class Heritage {
    private static final Map<UUID,Map<Long,List<Part>>> CACHE=new HashMap<>();
    // Unknown or newly introduced structures stay open. In particular, never protect an
    // entire namespace or a column above a cave, mine, bunker or buried stronghold.
    private static final Set<String> VANILLA=Set.of("mansion","monument","desert_pyramid","jungle_pyramid","end_city");
    private static final Set<String> NOVA=Set.of("catacomb","creeping_crypt","small_creeping_crypt",
        "undead_crypt","small_undead_crypt","sealing_halls","toxic_lair","trial_dungeon",
        "trident_trial_monument","end_castle","end_lighthouse","illager_manor","witch_villa",
        "lone_citadel","dappled_townhall","ruin_town","pale_residence","nether_port");
    static boolean selected(NamespacedKey key) {
        String id=key.getKey();
        return switch(key.getNamespace()) {
            case "minecraft" -> VANILLA.contains(id);
            case "nova_structures" -> NOVA.contains(id) || id.startsWith("shrine_")
                || id.startsWith("tavern_") || id.startsWith("firewatch_tower_")
                || id.startsWith("surface_dungeon_") || id.startsWith("surface_trial_dungeon_");
            case "terralith" -> id.equals("mage_complex") || id.equals("valley_lodge")
                || id.equals("mage_tower") || id.startsWith("mage_tower_");
            default -> false;
        };
    }
    private static final Map<String,String> LABEL=Map.ofEntries(
        Map.entry("mansion","林地府邸"),Map.entry("monument","海底神殿"),
        Map.entry("desert_pyramid","沙漠神殿"),Map.entry("jungle_pyramid","丛林神庙"),
        Map.entry("end_city","末地城"),Map.entry("end_castle","末地城堡"),Map.entry("end_lighthouse","末地灯塔"),
        Map.entry("mage_complex","法师庭院"),Map.entry("valley_lodge","山谷旅舍"),
        Map.entry("illager_manor","灾厄庄园"),Map.entry("ruin_town","荒镇遗迹"),
        Map.entry("trident_trial_monument","三叉戟试炼神殿"),Map.entry("witch_villa","女巫别馆"),
        Map.entry("lone_citadel","孤城"),Map.entry("dappled_townhall","斑斓市政厅"),
        Map.entry("pale_residence","苍白宅邸"),Map.entry("nether_port","下界港口"),
        Map.entry("catacomb","地下墓窟"),Map.entry("trial_dungeon","试炼地宫"),
        Map.entry("creeping_crypt","蔓生墓穴"),
        Map.entry("small_creeping_crypt","蔓生墓穴"),Map.entry("undead_crypt","亡灵墓穴"),
        Map.entry("small_undead_crypt","亡灵墓穴"),Map.entry("sealing_halls","封印殿堂"),
        Map.entry("toxic_lair","毒沼巢穴"));

    private static String label(String id) {
        if (id.startsWith("tavern_")) return "荒野酒馆";
        if (id.startsWith("surface_trial_dungeon")) return "地表试炼地宫";
        if (id.startsWith("surface_dungeon")) return "地表地宫";
        if (id.startsWith("shrine_")) return "荒野神龛";
        if (id.startsWith("firewatch_tower")) return "瞭望塔";
        if (id.startsWith("mage_tower")) return "法师塔";
        return LABEL.getOrDefault(id,"遗迹 "+id);
    }

    record Part(String id,int x0,int y0,int z0,int x1,int y1,int z1) {
        // CraftStructurePiece in #277 passes through the inclusive integer maxima.
        Part(String id,BoundingBox box) {
            this(id,(int)box.getMinX(),(int)box.getMinY(),(int)box.getMinZ(),
                (int)box.getMaxX(),(int)box.getMaxY(),(int)box.getMaxZ());
        }
        boolean contains(int x,int y,int z) {
            return x>=x0 && x<=x1 && y>=y0 && y<=y1 && z>=z0 && z<=z1;
        }
        boolean overlaps(int cx,int cz) {
            return (x0>>4)<=cx && (x1>>4)>=cx && (z0>>4)<=cz && (z1>>4)>=cz;
        }
    }

    static void unload(Chunk chunk) {
        var cache=CACHE.get(chunk.getWorld().getUID());
        if(cache!=null) cache.remove(chunk.getChunkKey());
    }
    static void clear() { CACHE.clear(); }

    private static List<Part> read(World w,int cx,int cz) {
        List<Part> parts=new ArrayList<>();
        // Only ask for the currently loaded target. Paper resolves its existing
        // structure-start references, including parts originating in another chunk.
        for (var structure : w.getStructures(cx,cz)) {
            var key=Registry.STRUCTURE.getKeyOrThrow(structure.getStructure());
            if (!selected(key)) continue;
            for (var piece : structure.getPieces()) {
                Part part=new Part(key.getKey(),piece.getBoundingBox());
                if (part.overlaps(cx,cz)) parts.add(part);
            }
        }
        return List.copyOf(parts);
    }

    static Part at(World w,int x,int y,int z) {
        int cx=x>>4, cz=z>>4;
        if (!Frontier.scoped(w) || !w.isChunkLoaded(cx,cz)) return null;
        var cache=CACHE.computeIfAbsent(w.getUID(), k->new HashMap<>());
        long key=Chunk.getChunkKey(cx,cz);
        List<Part> parts=cache.get(key);
        if (parts==null) {
            // Avoid computeIfAbsent across calls into Paper, which can dispatch other events.
            parts=read(w,cx,cz);
            cache.put(key,parts);
        }
        for (Part part:parts) if (part.contains(x,y,z)) return part;
        return null;
    }

    static boolean protectedAt(World w,int x,int y,int z) {
        if (!Frontier.scoped(w)) return false;
        if (Frontier.managed(w) && (TownGuard.inside(x,y,z) || Estates.at(x,y,z)!=null || Landmark.at(w.getSeed(),x,y,z)!=null)) return true;
        return at(w,x,y,z)!=null;
    }

    static String direction(Location from,int x,int y,int z) {
        int dx=x-from.getBlockX(), dz=z-from.getBlockZ(), dy=y-from.getBlockY();
        int distance=(int)Math.round(Math.hypot(dx,dz));
        String way=distance==0?"就在此处":(dx>0?"东":dx<0?"西":"")+(dz>0?"南":dz<0?"北":"")+" "+distance+" 格";
        if(Math.abs(dy)>1) way+=(dy>0?" · 向上 ":" · 向下 ")+Math.abs(dy)+" 格";
        return way;
    }
    static String entrance(Location from,Landmark a) {
        return a.name()+" · 遗迹保护｜入口 "+a.doorX()+" "+a.doorY()+" "+a.doorZ()+" · "+
            direction(from,a.doorX(),a.doorY(),a.doorZ());
    }

    private record Point(int x,int y,int z,boolean door) {}
    private static boolean stand(World w,int x,int y,int z) {
        if(!w.isChunkLoaded(x>>4,z>>4) || y<=w.getMinHeight() || y+1>=w.getMaxHeight()) return false;
        Material floor=w.getBlockAt(x,y-1,z).getType();
        return floor.isSolid() && floor!=Material.MAGMA_BLOCK && floor!=Material.CACTUS
            && w.getBlockAt(x,y,z).isEmpty() && w.getBlockAt(x,y+1,z).isEmpty();
    }

    // Search just the four nearby faces of this piece, capped in both axes. The result
    // is a local passage, never a promise of a route all the way through a dungeon.
    private static Point opening(Part a,Location from) {
        World w=from.getWorld();
        int px=from.getBlockX(), py=from.getBlockY(), pz=from.getBlockZ();
        double best=Double.MAX_VALUE;
        Point result=null;
        for (int side=0;side<4;side++) {
            boolean alongX=side<2;
            int fixed=switch(side) { case 0->a.z0; case 1->a.z1; case 2->a.x0; default->a.x1; };
            if (Math.abs(fixed-(alongX?pz:px))>24) continue;
            int lo=Math.max((alongX?px:pz)-18,alongX?a.x0:a.z0);
            int hi=Math.min((alongX?px:pz)+18,alongX?a.x1:a.z1);
            for(int t=lo;t<=hi;t++) {
                int x=alongX?t:fixed, z=alongX?fixed:t, dx=alongX?0:1, dz=alongX?1:0;
                if (!w.isChunkLoaded(x>>4,z>>4)) continue;
                for(int y=Math.max(a.y0,py-5);y<=Math.min(a.y1-1,py+5);y++) {
                    Block b=w.getBlockAt(x,y,z);
                    boolean door=Tag.DOORS.isTagged(b.getType()) && b.getType()!=Material.IRON_DOOR &&
                        b.getBlockData() instanceof Door d && d.getHalf()==Bisected.Half.BOTTOM;
                    if (!door && (!b.isEmpty() || !stand(w,x,y,z) ||
                            y+2>=w.getMaxHeight() || !w.getBlockAt(x,y+2,z).getType().isSolid())) continue;
                    if (!stand(w,x-dx,y,z-dz) || !stand(w,x+dx,y,z+dz)) continue;
                    double score=(x-px)*(x-px)+(z-pz)*(z-pz)+4*(y-py)*(y-py)+(door?0:2000);
                    if(score<best) { best=score; result=new Point(x,y,z,door); }
                }
            }
        }
        return result;
    }

    static String hint(Player p,Block target) {
        World w=target.getWorld();
        int x=target.getX(),y=target.getY(),z=target.getZ();
        Location from=p.getLocation();
        if(Frontier.managed(w)) {
            var area=Estates.at(x,y,z);
            if(area!=null) return area.title()+" · 入口 "+area.i()+" "+area.j()+" "+area.k()+
                " · "+direction(from,area.i(),area.j(),area.k());
            Landmark a=Landmark.at(w.getSeed(),x,y,z);
            if(a!=null) return entrance(from,a);
        }
        Part a=at(w,x,y,z);
        if(a==null) return null;
        Point point=opening(a,from);
        String title=label(a.id)+" · 遗迹保护｜";
        if(point!=null) return title+(point.door?"附近门口 ":"附近通道 ")+point.x+" "+point.y+" "+point.z+
            " · "+direction(from,point.x,point.y,point.z);
        return title+"此处未确认入口，沿外围寻找 · X "+a.x0+"~"+a.x1+" Z "+a.z0+"~"+a.z1;
    }
}
