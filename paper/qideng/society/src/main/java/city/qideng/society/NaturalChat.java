package city.qideng.society;

import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.regex.Pattern;
import net.kyori.adventure.text.serializer.plain.PlainTextComponentSerializer;
import org.bukkit.Bukkit;
import org.bukkit.FluidCollisionMode;
import org.bukkit.entity.*;
import org.bukkit.event.*;
import io.papermc.paper.event.player.ChatEvent;
import static city.qideng.society.Cast.Person;
import static city.qideng.society.Society.Actor;

/** Last local-chat router, after Commons filters and any managed player's seat guard. */
final class NaturalChat implements Listener {
    private static final PlainTextComponentSerializer TEXT=PlainTextComponentSerializer.plainText();
    private static final Pattern ACCOUNT=Pattern.compile("^[＠@][A-Za-z0-9_]");
    private static final Pattern CREDENTIAL=Pattern.compile(
        "(?iu)^(?:authme:)?(?:login|l|register|reg|changepassword|changepass|unregister|登录|注册|改密)(?:[\\s:=：]|$)");
    private final Society city;

    NaturalChat(Society city) { this.city=city; }

    private record Address(Person who,Actor actor,String words) {}

    private List<Address> called(String line) {
        var matches=new ArrayList<Address>();
        for(Person x:city.cast.directory.values()) {
            String words=NameCall.directed(line,x.name());
            if(words!=null) matches.add(new Address(x,city.actors.get(x.id()),words));
        }
        // Distant shops have a derived name, not a second copy of the home-town identity.
        for(Actor a:city.actors.values()) if(a.person().distant()) {
            String words=NameCall.directed(line,a.name());
            if(words!=null) matches.add(new Address(a.person(),a,words));
        }
        return matches;
    }

    private Address choose(Player p,List<Address> matches) {
        if(matches.size()==1) return matches.getFirst();
        // Distant shop names are derived from a finite pool. A duplicate must never
        // borrow a memory or receive words intended for another merchant.
        int longest=matches.stream().mapToInt(a->a.who().name().length()).max().orElseThrow();
        Address one=null;
        for(Address a:matches) {
            if(a.who().name().length()!=longest) continue;
            if(a.who().island() ? city.island!=null && city.island.nearby(p,a.who())!=null :
                    a.actor()!=null && city.visible(p,a.actor().body(),8)) {
                if(one!=null) return null;
                one=a;
            }
        }
        return one;
    }

    private static boolean addressedElsewhere(Player p,String line,List<Entity> around) {
        if(line.startsWith("@") || line.startsWith("＠") || NameCall.directed(line,"伙伴")!=null) return true;
        String folded=line.toLowerCase(Locale.ROOT);
        for(Player other:p.getWorld().getPlayers())
            if(other!=p && p.canSee(other) && NameCall.directed(folded,other.getName().toLowerCase(Locale.ROOT))!=null)
                return true;
        // The partner plugin alone resolves the owner and handles their personal alias.
        for(Entity e:around) {
            if(!(e instanceof Villager) || !e.getScoreboardTags().contains("qd_private_companion")
                    || !p.canSee(e) || e.customName()==null) continue;
            String name=TEXT.serialize(e.customName()).split(" · ",2)[0];
            if(NameCall.directed(line,name)!=null) return true;
        }
        return false;
    }

    private Address facing(Player p,String line,List<Entity> around,boolean alone) {
        var eye=p.getEyeLocation();
        var origin=eye.toVector();
        // Never aim through terrain, a player, an ordinary villager or another nearer body.
        var block=p.rayTraceBlocks(8,FluidCollisionMode.NEVER);
        double best=block==null?64:block.getHitPosition().distanceSquared(origin);
        var direct=p.rayTraceEntities(8);
        Entity entity=null;
        if(direct!=null && direct.getHitPosition().distanceSquared(origin)<best) {
            entity=direct.getHitEntity();
            best=direct.getHitPosition().distanceSquared(origin);
        }
        // Paper may omit non-colliding mannequins from the normal entity trace. Use actual
        // bounding boxes, not a proximity cone. A displayed villager retains its native ID.
        for(Entity e:around) {
            if(!(e instanceof LivingEntity live) || live==p || live==entity || !live.isTrackedBy(p) || !p.canSee(live)) continue;
            var hit=live.getBoundingBox().rayTrace(origin,eye.getDirection(),8);
            if(hit!=null && hit.getHitPosition().distanceSquared(origin)<best) {
                entity=live;
                best=hit.getHitPosition().distanceSquared(origin);
            }
        }
        if(entity instanceof Villager v) {
            Actor a=city.bodies.get(v.getUniqueId());
            if(a!=null && a.body()==v && v.isTrackedBy(p) && p.canSee(v)) return new Address(a.person(),a,line);
        } else if(entity instanceof Mannequin m && city.island!=null) {
            for(Person x:city.cast.directory.values())
                if(x.island() && city.island.tracked(p,x)==m) return new Address(x,null,line);
        }
        if(!alone || entity!=null || !city.ready(p)) return null;
        // An unaddressed local line is private only when there is one unambiguous listener.
        Address close=null;
        for(Entity e:around) {
            if(!(e instanceof LivingEntity body) || !p.canSee(body) || !body.isTrackedBy(p)
                    || p.getLocation().distanceSquared(e.getLocation())>6.25 || !p.hasLineOfSight(body)) continue;
            if(body instanceof Villager v) {
                if(v.getScoreboardTags().contains("qd_private_companion")) continue;
                Actor a=city.bodies.get(v.getUniqueId());
                if(a==null || a.body()!=v || !city.near(p,a)) continue;
                if(close!=null) return null;
                close=new Address(a.person(),a,line);
            } else if(body instanceof Mannequin m && city.island!=null) {
                for(Person x:city.cast.directory.values()) if(x.island() && city.island.tracked(p,x)==m && city.island.nearby(p,x)!=null) {
                    if(close!=null) return null;
                    close=new Address(x,null,line);
                }
            }
        }
        return close;
    }

    @EventHandler(priority=EventPriority.HIGHEST,ignoreCancelled=true)
    public void local(ChatEvent e) {
        if(!Bukkit.isPrimaryThread() || !Bukkit.getPluginManager().isPluginEnabled("QidengCommons")) return;
        Player p=e.getPlayer();
        if(!e.viewers().contains(p) || !p.hasPermission("qideng.chat.local")) return;
        String raw=e.signedMessage().message().strip();
        if(raw.isBlank() || raw.startsWith("!") || raw.startsWith("！") || raw.startsWith("/")
                || raw.startsWith("／") || ACCOUNT.matcher(raw).find()) return;
        if(raw.equals(TEXT.serialize(e.originalMessage()).strip()) && raw.equals(TEXT.serialize(e.message()).strip())
            && !CREDENTIAL.matcher(raw).find() && AskDirections.request(city,p,raw)) {
            e.setCancelled(true);
            e.viewers().clear();
            return;
        }
        var matches=called(raw);
        Address to;
        if(matches.isEmpty()) {
            var around=p.getNearbyEntities(8,8,8);
            if(addressedElsewhere(p,raw,around)) return;
            to=facing(p,raw,around,e.viewers().stream().noneMatch(v->v instanceof Player && v!=p));
            if(to==null) return;
        } else to=choose(p,matches);
        // This is private even when an actor is busy, out of reach or the words are rejected.
        // No cancelled content should be visible to chat renderers or the agents' mailbox.
        e.setCancelled(true);
        e.viewers().clear();
        if(to==null) {
            p.sendMessage("这句话没有发出。同名的居民不止一位，请走近看着对方，直接说你想问的事。");
            return;
        }
        if(!raw.equals(TEXT.serialize(e.originalMessage()).strip()) || !raw.equals(TEXT.serialize(e.message()).strip())
                || !Brain.acceptable(to.words()) || CREDENTIAL.matcher(to.words()).find()) {
            p.sendMessage("这句话没有发出。请说一句八十字以内的话，不要带账号、密码或链接。");
            return;
        }
        if(!city.ready(p)) {
            p.sendMessage("现在还不能和居民交谈。");
            return;
        }
        Person x=to.who();
        if(x.island()) {
            if(city.island==null || city.island.nearby(p,x)==null) {
                p.sendMessage("去浮空岛找到"+x.name()+"，走到对方看得见的八格内再说吧。");
            } else city.island.speak(p,x,to.words());
            return;
        }
        Actor a=to.actor();
        if(a==null || a.body()==null || !a.body().isTrackedBy(p) || !city.near(p,a)) {
            int range=x.shop()?4:x.dock()?6:8;
            p.sendMessage("这句话没有发出。"+x.name()+"在"+x.district()+"，请走到对方看得见的"+range+"格内，等对方有空再说。");
            return;
        }
        city.life.speak(p,a,to.words(),false);
    }
}
