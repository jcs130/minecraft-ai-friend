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
    private static final NamespacedKey GUIDE=new NamespacedKey("qidengcommons","first_guide");
    private static final NamespacedKey FRIEND=new NamespacedKey("qidengcommons","first_neighbor");
    private static final List<String> HOSTS=List.of("r01","r02","r03","r04");
    private final Map<UUID,String> lightIds=new HashMap<>();

    String greeterId(Player p) {
        var data=p.getPersistentDataContainer();
        String remembered=data.get(GUIDE,org.bukkit.persistence.PersistentDataType.STRING);
        if(remembered!=null && HOSTS.contains(remembered))return remembered;
        // Pick one actual listener once. A passing worker must not steal the first walk.
        var origin=p.getLocation();
        var pick=HOSTS.stream().map(id->homes.plugin.trail.resolve(p,id)).filter(Objects::nonNull)
                .filter(Trail.Meeting::visible).min(Comparator.comparingDouble(m->origin.distanceSquared(m.goal())))
                .map(m->m.district().role()).orElse(null);
        if(pick!=null)data.set(GUIDE,org.bukkit.persistence.PersistentDataType.STRING,pick);
        return pick==null?"r01":pick;
    }
    String neighbor(Player p){
        var id=p.getPersistentDataContainer().get(FRIEND,org.bukkit.persistence.PersistentDataType.STRING);
        var roster=Messenger.provider(false);
        var card=id==null || roster==null?null:roster.find(p,id);
        return card==null?"街坊":card.name();
    }
    void heard(Player p,String role) {
        if(!homes.ready(p) || homes.plugin.world!=p.getWorld())return;
        var data=p.getPersistentDataContainer();
        if(!data.has(FRIEND) && !met(p) && !homes.card(p).has(HELLO))
            data.set(FRIEND,org.bukkit.persistence.PersistentDataType.STRING,role);
        prove(p,HELLO);
    }
    private void clearLights(Player p){
        String id=lightIds.remove(p.getUniqueId());
        if(id!=null)homes.plugin.lights.cancel(p,id);
    }
    private String light(Player p,Location to,Trail.Meeting meet){
        String id="lesson/"+(meet!=null?meet.token():homes.card(p).next()==OPEN?"barrel":"home");
        lightIds.put(p.getUniqueId(),id);
        homes.plugin.lights.offer(p,id,to,meet!=null,meet==null||meet.visible(),meet==null?"":meet.district().role(),
                meet==null?title(homes.card(p).next()):"向"+meet.district().name()+"问好");
        int n=(int)Math.ceil(p.getLocation().distance(to));
        if(meet!=null && meet.near())return "说「你好」或右键";
        if(meet!=null && !meet.visible() && n<=4)return "在这条街找找，也能问好其他街坊";
        if(n<=1)return "就在身旁";
        return homes.plugin.lights.bearing(p,id,to)+" "+n+" 格";
    }
    private void introduction(Player p,Card c,long now) {
        if(!Commons.inTown(p,0) || p.getWorld()!=homes.plugin.world || !homes.plugin.freeToGuide(p)) {hide(p);return;}
        boolean met=met(p);
        var greet=met?null:homes.plugin.trail.resolve(p,greeterId(p));
        String who=greet==null?"街坊":greet.district().name();
        String hint;
        if(met){
            clearLights(p);
            hint="初到云津里   ·   选一处家园    空手按 F → 家园";
        }else if(greet!=null){
            hint="新手任务   ·   "+(greet.visible()?"向"+who+"问好":"沿步道找"+who)+"   "+light(p,greet.goal(),greet);
        }else{
            clearLights(p);
            hint="新手任务   ·   找街坊说「你好」   ·   空手按 F 看引导";
        }
        if(introduced.add(p.getUniqueId())) {
            if(!met) {
                p.sendMessage(Component.text("〔初到云津里〕沿金色光点找"+who+"，打声招呼或右键。也可以先安家。",NamedTextColor.GOLD));
                p.sendMessage(Component.text("空手按 F 打开手册。启程礼放在背包后排。  ",NamedTextColor.WHITE)
                    .append(Component.text("〔新手引导〕",NamedTextColor.AQUA)
                        .clickEvent(net.kyori.adventure.text.event.ClickEvent.runCommand("/qidengcommons:menu garden guide")))
                    .append(Homesteads.link("开始安家")));
            }else p.sendMessage(Component.text(neighbor(p)+"已经认识你了。",NamedTextColor.GOLD)
                .append(Homesteads.link("去樱渡里选院子")));
            if(c.reminded()==0)homes.book.update(c.reminded(now));
        }
        var bar=visible.computeIfAbsent(p.getUniqueId(),id->{
            var b=BossBar.bossBar(Component.text(hint),0,BossBar.Color.YELLOW,BossBar.Overlay.PROGRESS);
            p.showBossBar(b);return new Display(p,b);
        }).bar;
        bar.name(Component.text(hint)).progress(met?1/7f:0);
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
            case HELLO -> "跟着金色光点，走近街坊说「你好」或右键，等对方回答。";
            case BOARD -> "空手按 F，打开家园里的「翻开委托」。先认识公会，不必接单。";
            default -> "回家添张床，或去西街接第一份委托。手册里还有好友、伙伴和世界任务。";
        };
    }
    private Location target(Card c) {
        var d=c.site();
        if(d==null) return null;
        return switch(c.next()) {
            case OPEN -> new Location(homes.world,d.x()-1.5,65.12,d.z()+20.5);
            case LIGHT -> new Location(homes.world,d.x()+.5,65.16,d.z()+18.5);
            case PLANT -> new Location(homes.world,d.x()-2.5,65.16,d.z()+18.5);
            case HELLO -> null;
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
            at.getBlockY()+"　Z "+at.getBlockZ();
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
                hide(p);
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
        clearLights(p);
        var d=visible.remove(p.getUniqueId());
        if(d!=null) d.viewer.hideBossBar(d.bar);
    }
    void leave(Player p) {
        hide(p);UUID id=p.getUniqueId();introduced.remove(id);joined.remove(id);damage.remove(id);combat.remove(id);
    }
    void clear() {
        for(var d:visible.values()) d.viewer.hideBossBar(d.bar);
        lightIds.clear();visible.clear();introduced.clear();joined.clear();damage.clear();combat.clear();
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
            introduction(p,c,now);
            return;
        }
        if(!c.has(HELLO) && met(p)) { prove(p,HELLO);return; }
        var meeting=c.next()==HELLO && p.getWorld()==homes.plugin.world?homes.plugin.trail.resolve(p,greeterId(p)):null;
        var t=meeting!=null?meeting.goal():target(c);
        if(p.getWorld()!=homes.world && !(p.getWorld()==homes.plugin.world && c.next()>=TOWN
                && Commons.inTown(p,0)) || !homes.plugin.freeToGuide(p)) { hide(p);return; }
        boolean nearby=t!=null && t.getWorld()==p.getWorld() && t.distanceSquared(p.getLocation())<=40*40;
        if(!nearby)clearLights(p);
        String hint=nearby?light(p,t,meeting):switch(c.next()) {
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
    }
}
