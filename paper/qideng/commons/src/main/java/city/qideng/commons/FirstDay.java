package city.qideng.commons;

import java.util.*;
import net.kyori.adventure.bossbar.BossBar;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.NamedTextColor;
import org.bukkit.*;
import org.bukkit.entity.Player;
import org.bukkit.event.entity.EntityDamageEvent;

import static city.qideng.commons.Titles.*;

/** Private, evidence-driven lessons. No forced popups, chat logs, or automatic job acceptance. */
final class FirstDay {
    private final Homesteads homes;
    private final Map<UUID,Display> visible=new HashMap<>();
    private final Set<UUID> introduced=new HashSet<>();
    private final Map<UUID,Long> joined=new HashMap<>(),damage=new HashMap<>(),combat=new HashMap<>();
    private static final NamespacedKey MET=new NamespacedKey("qidengcommons","first_greeting");
    boolean met(Player p) {
        return p.getPersistentDataContainer().has(MET,org.bukkit.persistence.PersistentDataType.BYTE);
    }
    private Location greeter(Player p) {
        var place=p.getLocation();
        return p.getNearbyEntities(30,9,30).stream()
            .filter(e->e instanceof org.bukkit.entity.Villager && e.getScoreboardTags().contains("qd_resident")
                    && e.isValid() && !e.isDead() && p.canSee(e) && e.isTrackedBy(p))
            .map(e->e.getLocation().add(0,.5,0))
            .min(Comparator.comparingDouble(place::distanceSquared))
            .orElseGet(()->new Location(homes.plugin.world,4.5,71.3,9.5));
    }
    private void introduction(Player p,Card c,long start,long now) {
        if(!Commons.inTown(p,0) || p.getWorld()!=homes.plugin.world || !homes.plugin.freeToGuide(p)
                || now-start>150_000) { hide(p); return; }
        boolean met=met(p);
        Location to=met?null:greeter(p);
        String hint=met?"初到云津里   ·   选一处家园    空手按 F → 家园":
            "新手任务   ·   向一位街坊问好    "+bearing(p,to);
        if(introduced.add(p.getUniqueId())) {
            if(!met) p.sendMessage(Component.text("〔初到云津里〕跟着光点找街坊，看着对方说或打字「你好」。",NamedTextColor.GOLD)
                .append(Homesteads.link("开始安家")));
            else p.sendMessage(Homesteads.link("去樱渡里选院子").append(Component.text("  小屋的门廊有床、工具和种子。")));
            if(c.reminded()==0) homes.book.update(c.reminded(now));
        }
        var bar=visible.computeIfAbsent(p.getUniqueId(),id->{
            var b=BossBar.bossBar(Component.text(hint),0,BossBar.Color.YELLOW,BossBar.Overlay.PROGRESS);
            p.showBossBar(b);return new Display(p,b);
        }).bar;
        bar.name(Component.text(hint)).progress(met?1/7f:0);
        if(to!=null) lights(p,to);
    }
    private record Display(Player viewer,BossBar bar) {}
    FirstDay(Homesteads homes) { this.homes=homes; }
    static String title(int step) {
        return switch(step) {
            case OWNER -> "选一处院子";
            case OPEN -> "打开门廊木桶";
            case LIGHT -> "点亮院子";
            case PLANT -> "种下第一粒麦子";
            case TOWN -> "回云津里";
            case HELLO -> "和居民打招呼";
            case BOARD -> "看一眼公会委托";
            default -> "樱渡里住户";
        };
    }
    static String instruction(int step) {
        return switch(step) {
            case OWNER -> "选一座小屋，或留一方空庭自己盖。每个账号一块地。";
            case OPEN -> "面向院子，打开门廊左手的木桶，取出火把和小麦种子。";
            case LIGHT -> "往前走进院子，把一支火把插在小径上。院内其他地方也行。";
            case PLANT -> "左前方是菜畦。拿小麦种子对准深色耕地使用。也可以自己锄地种菜。";
            case TOWN -> "点「回云津里」或输入 /回城。等车时别走动。";
            case HELLO -> "到驿站南面的步道，靠近说「木槿你好」。也可以看着别的居民问好，等他回应。";
            case BOARD -> "打开 /家园 再点「翻开委托」，看看公会的推荐。不必接单。";
            default -> "回家添张床，或去西街接第一份委托。手册里还有好友、伙伴和世界任务。";
        };
    }
    private Location target(Card c) {
        var d=c.site();
        if(d==null) return null;
        return switch(c.next()) {
            case OPEN -> new Location(homes.world,d.x()-1.5,66.12,d.z()+20.5);
            case LIGHT -> new Location(homes.world,d.x()+.5,65.16,d.z()+18.5);
            case PLANT -> new Location(homes.world,d.x()-2.5,65.16,d.z()+18.5);
            case HELLO -> new Location(homes.plugin.world,4.5,71.3,9.5);
            default -> null;
        };
    }
    String detail(Player p,Card card) {
        int step=card.next();
        if(step==0 || step==OWNER) return instruction(step);
        if((step& (OPEN|LIGHT|PLANT))!=0 && !atHome(p,card))
            return "先点「回家」或用 /回家 到门廊。"+instruction(step);
        if((step==HELLO || step==BOARD) && p.getWorld()!=homes.plugin.world)
            return "先到云津里。"+instruction(step);
        return instruction(step);
    }
    String where(Card c) {
        var at=target(c);
        if(at==null) return "";
        return (at.getWorld()==homes.world?"樱渡里":"云津里")+"　X "+at.getBlockX()+"　Y "+
            (at.getBlockY()-(c.next()==OPEN?1:0))+"　Z "+at.getBlockZ();
    }
    private boolean atHome(Player p,Card c) {
        var place=p.getLocation();
        return c.site()!=null && p.getWorld()==homes.world && Parcel.sector(place.getBlockX(),place.getBlockZ())==c.site().slot();
    }
    void arrive(Player p) {
        if(!homes.present(p)) return;
        Card c=homes.card(p);
        if(!atHome(p,c)) return;
        if(!c.has(ARRIVED) && !homes.book.update(c.advance(ARRIVED))) return;
        homes.letter(c.site());
        p.sendMessage(Component.text("点门廊吊牌或用 /家园 翻地契。回城可用 /回城。",NamedTextColor.AQUA));
        if(c.active()) prompt(p,homes.card(p));
    }
    void prove(Player p,int mark) {
        if(!homes.ready(p)) return;
        var old=homes.card(p);
        if(old.site()==null) {
            if(mark==HELLO && !met(p)) {
                p.getPersistentDataContainer().set(MET,org.bukkit.persistence.PersistentDataType.BYTE,(byte)1);
                if(!old.quiet()) p.sendMessage(Component.text("✓ 问候街坊   下一步，去樱渡里看看你的家。",NamedTextColor.GOLD)
                    .append(Homesteads.link("选院子")));
            }
            return;
        }
        if(old.has(mark)) return;
        var c=old.advance(mark);
        if(!homes.book.update(c) || c.quiet()) return;
        hide(p);
        p.sendMessage(Component.text("安家  "+c.count()+" / 7　"+title(mark)+"  ·  完成",NamedTextColor.GOLD));
        if(c.finished()) {
            p.sendMessage(Component.text("从今天起，樱渡里有一盏灯是你的了。",NamedTextColor.YELLOW)
                .append(Homesteads.link("接下来去哪儿")));
        } else if(c.next()!=old.next()) prompt(p,c);
    }
    private void prompt(Player p,Card c) {
        p.sendMessage(Homesteads.link(title(c.next())).append(Component.text(detail(p,c),NamedTextColor.WHITE)));
    }
    void hurt(Player p,EntityDamageEvent e) {
        var id=p.getUniqueId();
        long now=System.currentTimeMillis();
        damage.put(id,now+30_000);
        if(e instanceof org.bukkit.event.entity.EntityDamageByEntityEvent) combat.put(id,now+15_000);
        hide(p);
    }
    boolean inCombat(Player p) { return combat.getOrDefault(p.getUniqueId(),0L)>System.currentTimeMillis(); }
    void hide(Player p) {
        var d=visible.remove(p.getUniqueId());
        if(d!=null) d.viewer.hideBossBar(d.bar);
    }
    void leave(Player p) {
        hide(p);UUID id=p.getUniqueId();introduced.remove(id);joined.remove(id);damage.remove(id);combat.remove(id);
    }
    void clear() {
        for(var d:visible.values()) d.viewer.hideBossBar(d.bar);
        visible.clear();introduced.clear();joined.clear();damage.clear();combat.clear();
    }
    private static final String[] DIR={"前方","右前","右边","右后","后方","左后","左边","左前"};
    private String bearing(Player p,Location t) {
        var here=p.getLocation();
        double dx=t.getX()-here.getX(),dz=t.getZ()-here.getZ();
        double angle=Math.toDegrees(Math.atan2(-dx,dz))-here.getYaw();
        int n=(int)Math.round(Math.hypot(dx,dz));
        return n<=1?"就在身旁":DIR[Math.floorMod((int)Math.round(angle/45),8)]+" "+n+" 格";
    }
    private void lights(Player p,Location goal) {
        Location here=p.getLocation();
        if(here.distanceSquared(goal)>40*40) return;
        if(here.distanceSquared(goal)>25) {
            var hop=goal.toVector().subtract(here.toVector()).normalize();
            for(int i=1;i<=4;i++) {
                var at=here.clone().add(hop.clone().multiply(i)).add(0,.25,0);
                p.spawnParticle(Particle.END_ROD,at,1,0,0,0,0);
            }
        }
        p.spawnParticle(Particle.WAX_ON,goal,6,.16,.12,.16,.04);
    }
    void tick(Player p,Card c) {
        long now=System.currentTimeMillis();
        UUID id=p.getUniqueId();
        long start=joined.computeIfAbsent(id,unused->now);
        if(c.site()!=null && p.getWorld()==homes.world && !c.has(ARRIVED)
            && p.getLocation().distanceSquared(GardenWorld.gate(homes.world,c.site()))<25) {
            arrive(p);return;
        }
        if(c.has(ARRIVED) && !c.has(TOWN) && p.getWorld()==homes.plugin.world
            && p.getLocation().distanceSquared(new Location(homes.plugin.world,.5,71,.5))<=100) {
            prove(p,TOWN);return;
        }
        if(c.quiet() || c.finished() || now-start<3000 || damage.getOrDefault(id,0L)>now) { hide(p);return; }
        if(c.site()==null) {
            introduction(p,c,start,now);
            return;
        }
        if(!c.has(HELLO) && met(p)) { prove(p,HELLO);return; }
        var t=target(c);
        if(p.getWorld()!=homes.world && !(p.getWorld()==homes.plugin.world && c.next()>=TOWN
                && Commons.inTown(p,0)) || !homes.plugin.freeToGuide(p)) { hide(p);return; }
        boolean nearby=t!=null && t.getWorld()==p.getWorld() && t.distanceSquared(p.getLocation())<=40*40;
        String hint=nearby?bearing(p,t):switch(c.next()) {
            case OPEN,LIGHT,PLANT -> "/回家";
            case TOWN -> p.getWorld()==homes.world?"/回城":"到驿站";
            case HELLO -> p.getWorld()==homes.world?"/回城":"找一位居民";
            default -> "/家园";
        };
        String label="安家  "+c.count()+"/7  ·  "+title(c.next())+"   "+hint;
        var d=visible.computeIfAbsent(id,k->{
            var bar=BossBar.bossBar(Component.text(label),c.count()/7f,BossBar.Color.GREEN,BossBar.Overlay.PROGRESS);
            p.showBossBar(bar);return new Display(p,bar);
        });
        d.bar.name(Component.text(label)).progress(c.count()/7f);
        if(nearby) lights(p,t);
    }
}
