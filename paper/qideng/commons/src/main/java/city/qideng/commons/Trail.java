package city.qideng.commons;

import city.qideng.session.Session;
import city.qideng.commons.Correspondents.StoryGoal;
import java.util.*;
import net.kyori.adventure.bossbar.BossBar;
import net.kyori.adventure.text.Component;
import org.bukkit.*;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.entity.PlayerDeathEvent;
import org.bukkit.event.player.PlayerChangedWorldEvent;
import org.bukkit.event.player.PlayerGameModeChangeEvent;
import org.bukkit.event.player.PlayerQuitEvent;
import org.bukkit.persistence.PersistentDataType;
import org.bukkit.plugin.Plugin;

/** A personal bearing to a public place. Reaching a marker never advances a quest. */
final class Trail implements Listener {
    enum Route {
        VILLAGE("village","云津里驿站","拜访问路使，认识灯河三镇","到站后右键问路使"),
        CHERRY("cherry","杉岚宿驿站","到西边的山宿寻访染织屋","从驿站往西南找千代"),
        PLAINS("plains","白石镇驿站","去东边的白石镇逛甲胄工坊","从驿站往西南找艾妲"),
        YARD("yard","百工渡铜钟","到铜钟旁查看守渡演练条件","右键铜钟查看演练"),
        MENTOR("mentor","木槿步道","带伙伴去云津里找药师木槿","木槿在步道上，靠近后右键伙伴"),
        GUILD("npc_mia","米娅公会","查看今天可选的三张委托","右键米娅核对今日进度"),
        BRIDGE("npc_linxi","南引桥","找林汐打听星泉和公会委托","右键林汐或当面问她有没有委托"),
        STARS("stargaze_altar","观瀑亭","查看四种星运赐福","右键祈愿台，选新赐福会替换旧的"),
        TEA("npc_suli","苏璃茶馆","查看给纱织分享茶点的花费","右键苏璃，选购前先看标价"),
        LIBRARY("npc_vera","星光书阁","向薇拉查阅自己的浮岛档案","右键薇拉查看职业和羁绊"),
        FORGE("npc_barton","云城工坊","找巴顿查看擂台专用配装","右键巴顿，先看解锁费用"),
        COURT("npc_allen","东斗技场","向艾伦了解四守卫挑战","右键艾伦查看挑战规则");

        private final String id,title,objective,hint;
        Route(String id,String title,String objective,String hint) {
            this.id=id; this.title=title; this.objective=objective; this.hint=hint;
        }
        String id() { return id; }
        String title() { return title; }
        String objective() { return objective; }
        String hint() { return hint; }
    }

    private static final List<Route> TOWNS=List.of(Route.VILLAGE,Route.CHERRY,Route.PLAINS,Route.YARD,Route.MENTOR);
    private static final List<Route> ISLAND=List.of(Route.GUILD,Route.STARS,Route.TEA,Route.LIBRARY,Route.FORGE,Route.COURT,Route.BRIDGE);
    private static final NamespacedKey SKY=new NamespacedKey("qideng","sky");
    private static final NamespacedKey PIER=new NamespacedKey("qidengworkshop","pier");
    private static final List<String> BEARINGS=List.of("正前方","右前方","右侧","右后方","正后方","左后方","左侧","左前方");

    private final Commons plugin;
    private final Map<UUID,Guide> guides=new HashMap<>();
    private boolean closed;

    Trail(Commons plugin) { this.plugin=plugin; }

    private boolean eligible(Player p) {
        return !closed && plugin.isEnabled() && p!=null && p.isOnline() && p.isValid()
            && Bukkit.getPlayer(p.getUniqueId())==p && !p.isDead() && !p.hasMetadata("NPC")
            && p.getGameMode()!=GameMode.SPECTATOR && Session.ready(p) && p.hasPermission("qideng.travel");
    }

    private static Plugin enabled(String name) {
        Plugin found=Bukkit.getPluginManager().getPlugin(name);
        return found!=null && found.isEnabled()?found:null;
    }

    private Location target(Player p,Route route) {
        World world=p.getWorld();
        if(world==plugin.world) {
            int town=switch(route) {
                case VILLAGE -> 0;
                case CHERRY -> 1;
                case PLAINS -> 2;
                default -> -1;
            };
            if(town>=0) return new Location(world,Commons.X[town]+.5,Commons.Y[town],.5);
            if(route==Route.YARD && p.hasPermission("qideng.workshop.use") && enabled("QidengWorkshop")!=null
                && "lantern-quay-1".equals(world.getPersistentDataContainer().get(PIER,PersistentDataType.STRING))) {
                // Pier.at(Job.BELL). Only the saved, completed pier is advertised.
                return new Location(world,38.5,72,18.5);
            }
            if(route==Route.MENTOR && p.hasPermission("qideng.agents.partner")) {
                Plugin partners=enabled("QidengAgents"), residents=enabled("QidengResidents");
                if(partners!=null && partners.getConfig().getBoolean("partners",true)
                    && residents!=null && residents.getConfig().getBoolean("town-life",false)) {
                    // TownLife.Walk.of(0): the public path spans Z 5 to 13. Never locate a live body.
                    return new Location(world,4.5,71,9.5);
                }
            }
            return null;
        }
        if(!SKY.equals(world.getKey()) || !ISLAND.contains(route)) return null;
        Plugin sky=enabled("QidengSky");
        if(sky==null) return null;
        var mark=sky.getConfig().getConfigurationSection("landmarks."+route.id());
        if(mark==null || !mark.getBoolean("enabled",false)) return null;
        double x=mark.getDouble("x",Double.NaN),y=mark.getDouble("y",Double.NaN),z=mark.getDouble("z",Double.NaN);
        if(!Double.isFinite(x) || !Double.isFinite(z) || !(y>=world.getMinHeight() && y<world.getMaxHeight())) return null;
        var pos=new Location(world,x,y,z);
        return world.getWorldBorder().isInside(pos)?pos:null;
    }

    private Location target(Player p,Route route,StoryGoal story) {
        Location pos=target(p,route);
        if(pos==null || story==null) return pos;
        if(!story.route().equals(route.id()) || !story.equals(Messenger.chapter(p,story.lead()))) return null;
        if(pos.getWorld()!=plugin.world) return pos;
        if(!TOWNS.contains(route) || Math.abs(story.shiftX())>6 || story.shiftZ()<0 || story.shiftZ()>28) return null;
        return pos.add(story.shiftX(),0,story.shiftZ());
    }

    List<Route> routes(Player p) {
        if(!eligible(p)) return List.of();
        List<Route> options=p.getWorld()==plugin.world?TOWNS:ISLAND;
        return options.stream().filter(r->target(p,r)!=null).toList();
    }

    /** Minecraft yaw zero points toward +Z, with positive yaw turning right toward -X. */
    static String bearing(double dx,double dy,double dz,float yaw) {
        if(Math.hypot(dx,dz)<=4 && Math.abs(dy)>3) return dy>0?"上方":"下方";
        double turn=Math.toDegrees(Math.atan2(-dx,dz))-yaw;
        return BEARINGS.get(Math.floorMod(Math.round(turn/45),8));
    }

    private static final class Guide {
        final Player owner;
        final World world;
        final Route route;
        final StoryGoal story;
        final BossBar bar;
        final double span;
        String label;
        int arrived;

        Guide(Player p,Route route,Location goal,StoryGoal story) {
            this.story=story;
            this.owner=p; this.route=route; this.world=goal.getWorld();
            span=Math.max(12,p.getLocation().distance(goal));
            bar=BossBar.bossBar(Component.empty(),0,BossBar.Color.BLUE,BossBar.Overlay.PROGRESS);
        }

        void display(Location goal) {
            Location here=owner.getLocation();
            double dx=goal.getX()-here.getX(),dy=goal.getY()-here.getY(),dz=goal.getZ()-here.getZ();
            double range=Math.hypot(dx,dz);
            boolean near=range<=4 && Math.abs(dy)<=3;
            arrived=near?arrived+1:0;
            int distance=(int)Math.ceil(Math.hypot(range,dy));
            String title=story==null?route.title():story.title()+" · 找"+story.name();
            String arrival=story==null?"抵达"+title+" · "+route.hint():"附近找"+story.name()+" · 双手空着看向对方，按交换副手键";
            String next=near?arrival:title+" · "+bearing(dx,dy,dz,here.getYaw())+" "+distance+" 格";
            if(next.equals(label)) return;
            label=next;
            bar.name(Component.text(next)).color(near?BossBar.Color.GREEN:BossBar.Color.BLUE)
                .progress(near?1f:(float)Math.max(0,1-distance/span));
        }
    }

    private Guide current(Player p) {
        Guide g=guides.get(p.getUniqueId());
        if(g==null || g.owner!=p) return null;
        if(eligible(p) && g.world==p.getWorld() && target(p,g.route,g.story)!=null) return g;
        stop(p);
        return null;
    }

    String status(Player p) {
        Guide g=current(p);
        return g==null?"未追踪":g.label;
    }

    boolean tracking(Player p,String id) { return tracking(p,id,null); }

    boolean tracking(Player p,String id,StoryGoal story) {
        Guide g=current(p);
        return g!=null && g.route.id().equals(id) && Objects.equals(g.story,story);
    }

    void toggle(Player p,String id) { toggle(p,id,null); }

    void toggle(Player p,String id,StoryGoal story) {
        if(!eligible(p)) { stop(p); return; }
        if(tracking(p,id,story)) { stop(p); return; }
        // Resolve the fixed route again at click time, even if the menu is still on screen.
        for(Route route:Route.values()) if(route.id().equals(id)) {
            Location goal=target(p,route,story);
            if(goal==null) return;
            Guide next=new Guide(p,route,goal,story);
            next.display(goal);
            Guide old=guides.put(p.getUniqueId(),next);
            if(old!=null) old.owner.hideBossBar(old.bar);
            p.showBossBar(next.bar);
            return;
        }
    }

    boolean near(Player p,String id) {
        if(!eligible(p)) return false;
        for(var r:Route.values()) if(r.id().equals(id)) {
            Location at=target(p,r), here=p.getLocation();
            return at!=null && Math.hypot(at.getX()-here.getX(),at.getZ()-here.getZ())<=4
                && Math.abs(at.getY()-here.getY())<=3;
        }
        return false;
    }

    void stop(Player p) {
        if(p==null) return;
        Guide g=guides.get(p.getUniqueId());
        if(g!=null && g.owner==p && guides.remove(p.getUniqueId(),g)) p.hideBossBar(g.bar);
    }

    void tick() {
        for(Guide g:List.copyOf(guides.values())) {
            Player p=g.owner;
            Location goal=eligible(p) && p.getWorld()==g.world?target(p,g.route,g.story):null;
            if(goal==null) { stop(p); continue; }
            g.display(goal);
            if(g.arrived>=6) stop(p);
        }
    }

    @EventHandler(priority=EventPriority.MONITOR) public void quit(PlayerQuitEvent e) { stop(e.getPlayer()); }
    @EventHandler(priority=EventPriority.MONITOR) public void world(PlayerChangedWorldEvent e) { stop(e.getPlayer()); }
    @EventHandler(priority=EventPriority.MONITOR,ignoreCancelled=true)
    public void death(PlayerDeathEvent e) { stop(e.getEntity()); }
    @EventHandler(priority=EventPriority.MONITOR,ignoreCancelled=true)
    public void mode(PlayerGameModeChangeEvent e) {
        if(e.getNewGameMode()==GameMode.SPECTATOR) stop(e.getPlayer());
    }

    void shutdown() {
        closed=true;
        for(Guide g:List.copyOf(guides.values())) stop(g.owner);
    }
}
