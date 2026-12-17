package city.qideng.guild;

import java.util.*;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.event.ClickEvent;
import static net.kyori.adventure.text.format.NamedTextColor.*;
import org.bukkit.*;
import org.bukkit.block.Block;
import org.bukkit.entity.*;
import static city.qideng.guild.Expeditions.Site;

/** Label existing mechanisms. Never load a chunk or replace an occupied block. */
final class CampGuide {
    private final Guild g;
    private boolean edgeChecked;
    private long edgeNext;
    private final Map<UUID,String> visits=new HashMap<>();
    private final Map<String,List<TextDisplay>> signs=new HashMap<>();
    CampGuide(Guild g) { this.g=g; }

    private int[] relicPoint(Site s) {
        int[] a=s.rooms().getFirst().center();
        return s.id().equals("sunken_dynasty")?new int[]{a[0]-4,a[1],a[2]-2}:new int[]{a[0],a[1],a[2]+2};
    }
    boolean relic(Site s,Block b) {
        if(s.tower() || s.id().equals("illager_camp") || b.getType()!=Material.STONE_BUTTON) return false;
        int[] at=relicPoint(s);
        return b.getX()==at[0] && b.getY()==at[1] && b.getZ()==at[2] && switch(b.getRelative(0,-1,0).getType()) {
            case OCHRE_FROGLIGHT, PEARLESCENT_FROGLIGHT, VERDANT_FROGLIGHT, SHROOMLIGHT, SEA_LANTERN -> true;
            default -> false;
        };
    }
    boolean atRelic(Player p,Site s) {
        if(s.tower() || !s.id().equals(g.atlas.at(p.getLocation()))) return false;
        int[] at=relicPoint(s);
        return g.near(p,at,5) && g.world.isChunkLoaded(at[0]>>4,at[2]>>4)
            && relic(s,g.world.getBlockAt(at[0],at[1],at[2]));
    }
    static boolean publicBox(Site s,Block b) {
        int[] pt=s.gate();
        return !s.tower() && b.getType()==Material.CHEST && b.getY()==pt[1] && b.getX()==pt[0]-5
            && (b.getZ()==pt[2]-1 || b.getZ()==pt[2]);
    }
    static boolean furnace(Site s,Block b) {
        int[] pt=s.gate();
        return !s.tower() && b.getType()==Material.FURNACE && b.getY()==pt[1]
            && b.getX()==pt[0]+5 && b.getZ()==pt[2]-1;
    }
    void hint(Player p,Site s,boolean box) {
        if(!g.playing(p)) return;
        var run=g.runs.of(p);
        if(run!=null) {
            p.sendActionBar(Component.text("远征中 · 完成挑战后自动结算，无需开箱。",AQUA));
            return;
        }
        int[] pt=s.button();
        var line=Component.text((box?"这是场景陈设。":"已到")+s.shortName()+" · "+s.rooms().size()+" 室",GOLD)
            .append(Component.text("　入口 "+Guild.xyz(pt),AQUA));
        if(g.near(p,s.gate(),8))
            line=line.append(Component.text("　〔选择独行或组队〕",YELLOW)
                .clickEvent(ClickEvent.runCommand("/qdguild "+s.id())));
        else g.bearing(p,s.shortName()+"入口",pt);
        p.sendMessage(line);
    }
    void arrive(Player p,Site s) {
        visits.put(p.getUniqueId(),s.id());
        hint(p,s,false);
    }
    void leave(UUID id) { visits.remove(id); }
    private void label(List<TextDisplay> list,int x,int y,int z,double height,Component message) {
        if(!g.world.isChunkLoaded(x>>4,z>>4)) return;
        list.add(g.world.spawn(new Location(g.world,x+.5,y+height,z+.5),TextDisplay.class,false,d->{
            d.setPersistent(false);
            d.setGravity(false);
            d.setInvulnerable(true);
            d.addScoreboardTag("qd_camp_guide");
            d.setBillboard(Display.Billboard.CENTER);
            d.setBackgroundColor(Color.fromARGB(174,13,32,43));
            d.setBrightness(new Display.Brightness(15,15));
            d.setShadowed(true);
            d.setSeeThrough(false);
            d.setViewRange(.28f);
            d.text(message);
        }));
    }
    private void show(Site s) {
        var a=s.button();
        if(!g.world.isChunkLoaded(a[0]>>4,a[2]>>4)) return;
        if(!Tag.BUTTONS.isTagged(g.world.getBlockAt(a[0],a[1],a[2]).getType())) return;
        List<TextDisplay> list=new ArrayList<>();
        signs.put(s.id(),list);
        for(int i=0;i<(s.tower()?3:1);i++) {
            int z=a[2]+3*i;
            if(!g.world.isChunkLoaded(a[0]>>4,z>>4)
                    || !Tag.BUTTONS.isTagged(g.world.getBlockAt(a[0],a[1],z).getType())) continue;
            String title=s.tower()?"试炼塔 · "+Runs.MODES[i]:s.shortName()+" · "+s.rooms().size()+" 室";
            label(list,a[0],a[1],z,.64,Component.text(title+"\n",GOLD)
                .append(Component.text("▼  右键报名",AQUA)));
        }
        if(!s.tower()) {
            var t=s.gate();
            int x=t[0]-5;
            if(g.world.isChunkLoaded(x>>4,t[2]>>4) && publicBox(s,g.world.getBlockAt(x,t[1],t[2])))
                label(list,x,t[1],t[2],1.12,Component.text("共用箱 · 所有人可取",YELLOW));
        }
    }
    void tick() {
        Set<String> occupied=new HashSet<>();
        for(Player p:g.world.getPlayers()) {
            boolean here=false;
            if(g.playing(p)) {
                Site where=g.routes.find(g.atlas.at(p.getLocation()));
                if(where!=null && !where.tower()) {
                    if(!edgeChecked && where.id().equals("illager_camp") && System.nanoTime()>=edgeNext) {
                        edgeNext=System.nanoTime()+5_000_000_000L;
                        edgeChecked=CampEdges.fit(g);
                    }
                    Block target=p.getTargetBlockExact(4,FluidCollisionMode.NEVER);
                    if(target!=null && Tag.BUTTONS.isTagged(target.getType())) {
                        int[] a=where.button();
                        if(relic(where,target))
                            p.sendActionBar(Component.text(g.runs.of(p)==null?"旧入口 · 回地面集合点":"挑战进行中，无需按旧入口",AQUA));
                        else if(target.getX()!=a[0] || target.getY()!=a[1] || target.getZ()!=a[2])
                            p.sendActionBar(Component.text("场景装饰 · 报名处 "+Guild.xyz(a),GRAY));
                    }
                }
            }
            if(g.playing(p)) for(Site s:g.routes.sites()) {
                if(!g.near(p,s.button(),18)) continue;
                occupied.add(s.id());
                if(!s.tower() && g.near(p,s.gate(),8)) {
                    here=true;
                    if(!s.id().equals(visits.put(p.getUniqueId(),s.id())) && g.runs.of(p)==null)
                        hint(p,s,false);
                }
            }
            if(!here) leave(p.getUniqueId());
        }
        signs.entrySet().removeIf(e->{
            if(occupied.contains(e.getKey()) && e.getValue().stream().allMatch(Entity::isValid)) return false;
            e.getValue().forEach(Entity::remove);
            return true;
        });
        for(String name:occupied) if(!signs.containsKey(name)) show(g.routes.find(name));
    }
    void close() {
        signs.values().forEach(rows->rows.forEach(Entity::remove));
        signs.clear();
        visits.clear();
    }
}
