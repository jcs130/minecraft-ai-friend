package city.qideng.society;

import java.util.*;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.TextColor;
import net.kyori.adventure.text.format.TextDecoration;
import org.bukkit.*;
import org.bukkit.entity.*;
import org.bukkit.event.*;
import org.bukkit.event.player.PlayerSwapHandItemsEvent;
import org.bukkit.persistence.PersistentDataType;
import static city.qideng.society.Cast.Person;

/** Ephemeral, explicitly revealed to one visitor. Never touches NPC metadata, teams or chunks. */
final class StoryMarks implements Listener {
    private record Marker(UUID actor,TextDisplay text,boolean open) {}
    private record Goal(Chapter chapter,Person person,LivingEntity body,boolean open) {}
    private final Map<UUID,Map<String,Marker>> shown=new HashMap<>();
    private final Society city;
    private final Stories stories;
    private final NamespacedKey hidden;

    StoryMarks(Society city,Stories stories) {
        this.city=city; this.stories=stories;
        hidden=new NamespacedKey(city,"hide_story_markers");
        Bukkit.getPluginManager().registerEvents(this,city);
        Bukkit.getScheduler().runTaskTimer(city,this::update,10,6);
    }
    boolean hidden(Player p) { return p.getPersistentDataContainer().has(hidden,PersistentDataType.BYTE); }
    private final NamespacedKey discovery=new NamespacedKey("qideng","show_new_stories");
    boolean exploring(Player p) { return p.getPersistentDataContainer().has(discovery,PersistentDataType.BYTE); }
    void discover(Player p) {
        if(exploring(p)) p.getPersistentDataContainer().remove(discovery);
        else p.getPersistentDataContainer().set(discovery,PersistentDataType.BYTE,(byte)1);
        leave(p);
    }
    void toggle(Player p) {
        if(hidden(p)) {
            p.getPersistentDataContainer().remove(hidden);
        }
        else { p.getPersistentDataContainer().set(hidden,PersistentDataType.BYTE,(byte)1); leave(p); }
    }
    void leave(Player p) {
        var marks=shown.remove(p.getUniqueId());
        if(marks!=null) for(var m:marks.values()) m.text.remove();
    }
    void close() {
        for(var list:shown.values()) for(var m:list.values()) m.text.remove();
        shown.clear();
    }
    private Goal goal(Player p,Chapter chapter,boolean open) {
        String id=open || stories.state(p,chapter)>2?chapter.lead():chapter.witness();
        return goal(p,id,chapter,open);
    }
    private Goal goal(Player p,String id,Chapter chapter,boolean open) {
        var x=city.cast.directory.get(id);
        if(x==null) return null;
        LivingEntity body;
        if(x.island()) body=city.island==null?null:city.island.tracked(p,x);
        else {
            var a=city.actors.get(id);
            body=a==null?null:a.body();
        }
        if(body==null || p.getWorld()!=body.getWorld() || !body.isValid() || body.isDead()
                || p.getLocation().distanceSquared(body.getLocation())>16*16 || !p.canSee(body)
                || !p.hasLineOfSight(body)) return null;
        return new Goal(chapter,x,body,open);
    }
    private List<Goal> local(Player p) {
        var door=city.guild();
        String next=door==null?null:door.nextResident(p);
        if(next!=null) {
            var dest=goal(p,next,null,false);
            if(dest!=null) return List.of(dest);
        }
        var active=stories.active(p);
        if(active!=null) {
            var dest=goal(p,active,false);
            return dest==null?List.of():List.of(dest);
        }
        if(!p.getPersistentDataContainer().has(discovery,PersistentDataType.BYTE)) return List.of();
        var goals=new ArrayList<Goal>();
        for(Chapter c:Chapter.ALL) if(stories.state(p,c)==0) {
            var g=goal(p,c,true);
            if(g!=null) goals.add(g);
        }
        if(door!=null) for(var id:door.newLetters(p)) {
            if(goals.size()>=3 || goals.stream().anyMatch(row->row.person.id().equals(id))) continue;
            var where=goal(p,id,null,true);
            if(where!=null) goals.add(where);
        }
        return goals;
    }
    private static Location above(LivingEntity entity) {
        return entity.getLocation().add(0,entity.getHeight()+(entity instanceof Mannequin?1.2:.62),0);
    }
    private Marker create(Player p,Goal goal) {
        var body=goal.body;
        Location place=above(body);
        if(!place.isChunkLoaded()) return null;
        var display=body.getWorld().spawn(place,TextDisplay.class,false,d->{
            d.setVisibleByDefault(false);
            d.setPersistent(false); d.setGravity(false); d.setInvulnerable(true);
            d.setBillboard(Display.Billboard.CENTER); d.setBrightness(new Display.Brightness(15,15));
            d.setShadowed(true); d.setSeeThrough(false); d.setTeleportDuration(5);
            d.setBackgroundColor(Color.fromARGB(165,15,30,41));
            var transform=d.getTransformation();
            transform.getScale().set(1.55f);
            d.setTransformation(transform);
            d.text(Component.text(goal.open?" ! ":" ? ",TextColor.color(goal.open?0xffcf53:0x80ffe2))
                .decorate(TextDecoration.BOLD));
        });
        if(!display.isValid()) return null;
        p.showEntity(city,display);
        return new Marker(body.getUniqueId(),display,goal.open);
    }
    private void update() {
        for(Player p:Bukkit.getOnlinePlayers()) {
            if(!city.ready(p) || hidden(p)) { leave(p); continue; }
            var goals=local(p);
            if(goals.isEmpty()) { leave(p); continue; }
            var marks=shown.computeIfAbsent(p.getUniqueId(),k->new HashMap<>());
            marks.entrySet().removeIf(e->{
                Marker m=e.getValue();
                if(m.text.isValid() && m.text.getWorld()==p.getWorld() && goals.stream().anyMatch(g->
                    g.person.id().equals(e.getKey()) && g.body.getUniqueId().equals(m.actor) && g.open==m.open)) return false;
                m.text.remove();
                return true;
            });
            for(Goal g:goals) {
                var m=marks.computeIfAbsent(g.person.id(),k->create(p,g));
                if(m==null) continue;
                Location at=above(g.body);
                if(at.isChunkLoaded() && m.text.getLocation().distanceSquared(at)>.01) m.text.teleport(at);
            }
        }
    }
    @EventHandler(ignoreCancelled=true,priority=EventPriority.NORMAL)
    public void open(PlayerSwapHandItemsEvent e) {
        Player p=e.getPlayer();
        if(!city.ready(p) || hidden(p) || p.isSneaking() || !p.getInventory().getItemInMainHand().getType().isAir()
            || !p.getInventory().getItemInOffHand().getType().isAir()) return;
        var eye=p.getEyeLocation();
        Goal closest=null;
        double best=.946;
        for(var g:local(p)) {
            if(stories.seen(p,g.person)!=g.body) continue;
            for(var pos:List.of(g.body.getEyeLocation(),above(g.body))) {
                var vector=pos.toVector().subtract(eye.toVector());
                if(vector.lengthSquared()<.01) continue;
                double score=vector.normalize().dot(eye.getDirection());
                if(score>best) { best=score; closest=g; }
            }
        }
        if(closest!=null) {
            e.setCancelled(true);
            if(closest.chapter!=null) stories.open(p,closest.chapter);
            else if(city.guild()!=null) {
                if(closest.open) city.guild().open(p,closest.person.id());
                else city.guild().resume(p,closest.person.id());
            }
        }
    }
}
