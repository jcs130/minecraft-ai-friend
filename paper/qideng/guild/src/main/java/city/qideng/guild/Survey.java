package city.qideng.guild;

import java.util.*;
import city.qideng.guild.Charter.Goal;
import io.papermc.paper.datacomponent.DataComponentTypes;
import org.bukkit.*;
import org.bukkit.entity.Player;
import org.bukkit.event.*;
import org.bukkit.event.player.*;
import org.bukkit.event.world.LootGenerateEvent;
import org.bukkit.generator.structure.GeneratedStructure;
import org.bukkit.inventory.meta.MapMeta;
import org.bukkit.map.MapCursor;
import org.bukkit.util.BoundingBox;
import static city.qideng.guild.Ledger.*;
import static city.qideng.guild.Desk.*;

/** Follow one signed route. No locate, teleport, chunk tickets or scanning nearby containers. */
final class Survey implements Listener {
    private final Jobs jobs;
    private final Guild g;
    static final Map<MapCursor.Type,String> MARKS=Map.of(
        MapCursor.Type.MANSION,"mansion",MapCursor.Type.MONUMENT,"monument",
        MapCursor.Type.RED_X,"buried_treasure",MapCursor.Type.TRIAL_CHAMBERS,"trial_chambers");
    private static final class Walk {
        Location prev;
        long last,lastRidge;
        String key;
        SurveyMovement record=new SurveyMovement();
        int cx=Integer.MIN_VALUE,cz;
        List<GeneratedStructure> structures=List.of();
    }
    private final Map<UUID,Walk> walking=new HashMap<>();
    Survey(Jobs owner) {
        jobs=owner; g=jobs.g;
        Bukkit.getScheduler().runTaskTimer(g,this::sample,8,8);
    }
    void forget(UUID id) { walking.remove(id); }
    @EventHandler(priority=EventPriority.MONITOR,ignoreCancelled=true)
    public void teleport(PlayerTeleportEvent e) {
        forget(e.getPlayer().getUniqueId());
        if(e.getFrom().getWorld()!=e.getTo().getWorld() || e.getFrom().distanceSquared(e.getTo())>0.25)
            Footpath.interrupt(jobs,e.getPlayer());
    }
    @EventHandler public void respawn(PlayerRespawnEvent e) { forget(e.getPlayer().getUniqueId()); }
    static boolean nativeWorld(World at,World home,String realm) {
        if(realm==null || realm.equals("overworld")) return at==home;
        return switch(realm) {
            case "nether" -> at.getKey().asString().equals("minecraft:the_nether");
            case "end" -> at.getKey().asString().equals("minecraft:the_end");
            default -> false;
        };
    }
    static boolean isSurvey(Goal s) { return Set.of("structure","map_hunt","biome","dimension").contains(s.goal()); }
    static String explain(Goal s) {
        int size=s.zone_size()>0?s.zone_size():4;
        String way=switch(s.goal()) {
            case "structure" -> "走进同一座天然结构的部件内";
            case "biome" -> "在指定森林里穿行";
            case "map_hunt" -> "签约时手持带标记的探险图。随身带着原图在目标内走查，藏宝图另须亲开新宝箱。最后回签约地 16 格内";
            default -> s.dimension().equals("end")?"踏查末地岛屿":"走查下界";
        };
        return way+"。"+s.target()+" 个 "+size+" 格分区 · 新路 "+s.min_distance()+" 格 · 行进 "+s.min_seconds()+" 秒"+
            (s.min_sections()>1?" · "+s.min_sections()+" 处部件":"")+
            (s.min_height_span()>0?" · 高差 "+s.min_height_span():"")+(s.min_biomes()>1?" · "+s.min_biomes()+" 种群系":"")+"。";
    }
    static void bindMap(Field f,Player p,World w) {
        var hand=p.getInventory().getItemInMainHand();
        check(hand.getType()==Material.FILLED_MAP && hand.getItemMeta() instanceof MapMeta,"请把探险地图拿在主手。");
        var view=((MapMeta)hand.getItemMeta()).getMapView();
        var markers=hand.getData(DataComponentTypes.MAP_DECORATIONS);
        check(view!=null && view.getWorld()==w && markers!=null,"需要主世界带目的地标记的原版探险图。");
        var list=markers.decorations().values().stream().filter(m->MARKS.containsKey(m.type())).toList();
        check(list.size()==1,"支持单一标记的藏宝图、林地府邸、海底神殿或试炼密室探险图。");
        var m=list.getFirst();
        check(Double.isFinite(m.x()) && Double.isFinite(m.z()) && Math.abs(m.x())<30_000_000 && Math.abs(m.z())<30_000_000,
            "地图上的标记不在可用范围。");
        f.mapped=true;
        f.mapId=view.getId();
        f.anchorX=(int)Math.floor(m.x()); f.anchorZ=(int)Math.floor(m.z());
        f.realm="minecraft:"+MARKS.get(m.type()); f.route=f.realm+"/"+f.anchorX+"/"+f.anchorZ;
        f.returnX=p.getLocation().getBlockX(); f.returnZ=p.getLocation().getBlockZ();
    }
    private static boolean original(Player p,Field f) {
        return p.getInventory().contains(Material.FILLED_MAP) && Arrays.stream(p.getInventory().getContents())
            .anyMatch(item->item!=null && item.getType()==Material.FILLED_MAP && item.getItemMeta() instanceof MapMeta m
                && m.hasMapId() && m.getMapId()==f.mapId);
    }
    private static boolean treasure(Field f) { return f.realm.equals("minecraft:buried_treasure"); }
    private static boolean nearMark(Field f,Location at,int radius) {
        return Math.hypot(at.getBlockX()-f.anchorX,at.getBlockZ()-f.anchorZ)<=radius;
    }
    @EventHandler(priority=EventPriority.MONITOR,ignoreCancelled=true)
    public void treasure(LootGenerateEvent e) {
        if(e.isPlugin() || e.getWorld()!=g.world || !(e.getEntity() instanceof Player p)
            || !e.getLootTable().getKey().asString().equals("minecraft:chests/buried_treasure")
            || !(e.getInventoryHolder() instanceof org.bukkit.block.Chest chest) || e.getLoot().isEmpty()) return;
        Field f=jobs.matches(p,"map_hunt");
        if(f==null || !treasure(f) || !original(p,f) || !nearMark(f,chest.getLocation(),8)
            || p.getLocation().distanceSquared(chest.getLocation())>49) return;
        jobs.draft(p,f).opened=true;
        p.sendMessage("✦ 这口藏宝箱的初次开封已记入手帖。");
    }
    static boolean measured(Field f,Goal s) {
        return f.cells.size()>=s.target() && f.stride>=s.min_distance() && f.millis>=s.min_seconds()*1000
            && f.sections.size()>=s.min_sections() && f.biomes.size()>=s.min_biomes()
            && f.high-f.low>=s.min_height_span() && (!treasure(f) || f.opened);
    }
    static boolean arrived(Field f,Goal s,Player p,World home) {
        Location at=p.getLocation();
        return f.mapped && measured(f,s) && at.getWorld()==home &&
            Math.hypot(at.getBlockX()-f.returnX,at.getBlockZ()-f.returnZ)<=s.return_radius() && original(p,f);
    }
    private record Place(String instance,List<String> parts) {}
    private Place at(Walk walk,Field f,Goal s,Location pos) {
        if(f.mapped && treasure(f)) return nearMark(f,pos,s.treasure_radius())?new Place(f.route,List.of("mark")):null;
        if(!s.goal().equals("structure") && !f.mapped) return new Place(pos.getWorld().getKey().asString(),List.of());
        int x=pos.getBlockX()>>4,z=pos.getBlockZ()>>4;
        // Paper resolves native references, including pieces crossing the current chunk boundary.
        if(walk.cx!=x || walk.cz!=z) {
            walk.structures=pos.getWorld().getStructures(x,z).stream().filter(gen->{
                String id=Registry.STRUCTURE.getKeyOrThrow(gen.getStructure()).asString();
                return f.mapped?f.realm.equals(id):s.structures().contains(id);
            }).limit(16).toList();
            walk.cx=x; walk.cz=z;
        }
        for(var gen:walk.structures) {
            var box=gen.getBoundingBox();
            if(!box.contains(pos.toVector())) continue;
            if(f.mapped && (f.anchorX<box.getMinX()-8 || f.anchorX>box.getMaxX()+8 ||
                f.anchorZ<box.getMinZ()-8 || f.anchorZ>box.getMaxZ()+8)) continue;
            String token=Registry.STRUCTURE.getKeyOrThrow(gen.getStructure())+"@"+coords(box);
            if(!f.survey.isEmpty() && !f.survey.equals(token)) continue;
            List<String> parts=new ArrayList<>();
            for(var unit:gen.getPieces()) {
                var b=unit.getBoundingBox();
                if(b.contains(pos.toVector())) parts.add(coords(b));
            }
            if(!parts.isEmpty()) return new Place(token,parts);
        }
        return null;
    }
    private static String coords(BoundingBox b) {
        return (int)b.getMinX()+","+(int)b.getMinY()+","+(int)b.getMinZ()+"/"+(int)b.getMaxX()+","+(int)b.getMaxY()+","+(int)b.getMaxZ();
    }
    private void sample() {
        if(!g.active || g.db.failed()) return;
        for(Player p:Bukkit.getOnlinePlayers()) {
            if(!jobs.eligible(p)) { forget(p.getUniqueId()); continue; }
            Field f=jobs.field(p); Goal s=jobs.step(f);
            boolean foot=s!=null && Footpath.WALKS.contains(s.goal());
            boolean mounted=p.isFlying() || p.isInsideVehicle() || p.isGliding();
            if(foot && (mounted || p.getWorld()!=g.world)) Footpath.interrupt(jobs,p);
            if(s==null || !(foot || isSurvey(s) || s.goal().equals("peak")) || mounted
                || !nativeWorld(p.getWorld(),g.world,s.dimension()) || f.mapped && !original(p,f)) {
                forget(p.getUniqueId()); continue;
            }
            Location here=p.getLocation();
            if(!here.isChunkLoaded()) { forget(p.getUniqueId()); continue; }
            Walk w=walking.computeIfAbsent(p.getUniqueId(),id->new Walk());
            if(!f.key().equals(w.key)) { w.key=f.key(); w.prev=null; w.record=new SurveyMovement(); w.cx=Integer.MIN_VALUE; }
            long now=System.nanoTime()/1_000_000;
            Location prev=w.prev;
            long duration=now-w.last;
            w.last=now; w.prev=here;
            if(prev==null || prev.getWorld()!=here.getWorld() || duration>1500 || duration<50) continue;
            double moved=prev.distance(here);
            if(moved>duration*0.024+2) { if(foot) Footpath.interrupt(jobs,p); continue; }
            if(foot) { Footpath.walk(jobs,p,f,s,prev,here); continue; }
            if(moved<0.2) continue;
            if(s.goal().equals("peak")) {
                if(here.getBlockY()>=120 && prev.getBlockY()>=120 &&
                   (prev.getBlockX()!=here.getBlockX() || prev.getBlockZ()!=here.getBlockZ()) &&
                   (p.isOnGround() || p.isInWater())) {
                    if(f.job.equals("high_peak")) {
                        if(!p.isOnGround() || now-w.lastRidge<1500) continue;
                        w.lastRidge=now;
                        if(!Footpath.ridge(here)) continue;
                    }
                    jobs.credit(p,f.key(),1);
                }
                continue;
            }
            if(f.mapped && measured(f,s)) continue;
            String biome=here.getBlock().getBiome().getKey().asString();
            if(s.biome()!=null && !s.biome().equals(biome)) { w.prev=null; continue; }
            Place place=at(w,f,s,here);
            if(place==null || !f.survey.isEmpty() && !place.instance().equals(f.survey)) { w.prev=null; continue; }
            int x=here.getBlockX(),y=here.getBlockY(),z=here.getBlockZ(),n=s.zone_size()==0?4:s.zone_size();
            String cell=Math.floorDiv(x,n)+"/"+(s.goal().equals("structure")?Math.floorDiv(y,n):0)+"/"+Math.floorDiv(z,n);
            String pixel=x+"/"+y+"/"+z;
            boolean fresh=f.path.size()<2048 && !f.path.contains(pixel);
            var delta=w.record.sample(pixel,fresh,moved,duration);
            if(!fresh && delta.distance()<=0) continue;
            Field d=jobs.draft(p,f);
            if(fresh) d.path.add(pixel);
            if(d.cells.size()<256) d.cells.add(cell);
            if(d.biomes.size()<64) d.biomes.add(biome);
            for(String part:place.parts()) if(d.sections.size()<128) d.sections.add(part);
            d.survey=place.instance();
            d.low=Math.min(d.low,y); d.high=Math.max(d.high,y);
            d.stride+=delta.distance(); d.millis+=delta.milliseconds();
            d.seconds=(int)(d.millis/1000); d.metres=(int)d.stride;
            d.points=Math.min(s.target(),d.cells.size());
            if(!measured(d,s)) continue;
            if(d.mapped) p.sendMessage("✦ 见闻齐了。带上原图回签约地 "+d.returnX+" / "+d.returnZ+"。");
            else jobs.credit(p,d.key(),s.target());
        }
    }
    void controls(Desk.Panel b,Player p,Field f,Goal s) {
        b.line("分区 "+f.cells.size()+"/"+s.target()+"   "+f.metres+" 格   "+f.seconds+" 秒"+
            (s.min_sections()>1?"   部件 "+f.sections.size():"")+(s.min_biomes()>1?"   群系 "+f.biomes.size():"")+
            (s.min_height_span()>0?"   高差 "+Math.max(0,f.high-f.low):""),TEAL);
        if(f.mapped) b.line("签约地 "+f.returnX+" / "+f.returnZ+"   "+(measured(f,s)?"可以回程":
            treasure(f)?(f.opened?"已开封":"尚未开封"):"随身携带原图。"),GOLDEN);
        else if(s.goal().equals("structure") && !f.survey.isEmpty()) {
            String key=f.key();
            b.line("已锁定本次遗迹。要换一座，请重新选址。",MUTED);
            b.key("重新选址…",q->{
                var ask=g.desk.new Panel(q);
                ask.line("将清掉本步骤的路线、高差与行进记录。保留之前的阶段。",ROSE);
                ask.key("保留进度",a->jobs.notices.show(a,g.charter.find(f.job)));
                ask.key("清掉本次路线",a->{
                    Field original=jobs.validate(a,key);
                    Field d=jobs.draft(a,original);
                    d.path.clear(); d.cells.clear(); d.biomes.clear(); d.sections.clear();
                    d.stride=d.millis=0; d.metres=d.seconds=d.points=0; d.low=999; d.high=-999; d.survey="";
                    forget(a.getUniqueId());
                    jobs.notices.show(a,g.charter.find(d.job));
                }).open("重新选址");
            });
        }
        b.key("刷新见闻",q->jobs.notices.show(q,g.charter.find(f.job)));
    }
}
