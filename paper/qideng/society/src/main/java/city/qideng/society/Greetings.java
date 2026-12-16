package city.qideng.society;

import java.util.*;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.event.ClickEvent;
import static net.kyori.adventure.text.format.NamedTextColor.*;
import org.bukkit.*;
import org.bukkit.entity.*;
import org.bukkit.event.*;
import org.bukkit.event.player.*;
import org.bukkit.inventory.EquipmentSlot;

/** A direct, local greeting. No invented player speech or conversational memory. */
final class Greetings implements Listener {
    private final Society city;
    private final Map<UUID,Tap> last=new HashMap<>();
    private record Tap(UUID body,long tick,int turn) {}
    private final Map<UUID,Stop> stops=new HashMap<>();
    private static final class Stop {
        Society.Actor here,heard;
        int seconds;
        long next;
    }
    Greetings(Society city) {
        this.city=city;
        Bukkit.getScheduler().runTaskTimer(city,this::street,20,20);
    }

    // One line on arrival, never a loop, even when a visitor stays in front of a counter.
    private void street() {
        for(Player p:Bukkit.getOnlinePlayers()) {
            if(!city.ready(p)) continue;
            Stop stop=stops.computeIfAbsent(p.getUniqueId(),id->new Stop());
            var a=city.target(p,false);
            if(a==null || !city.visible(p,a.body(),4) || !a.body().isTrackedBy(p)) {
                stop.here=null; continue;
            }
            if(a!=stop.here) { stop.here=a; stop.seconds=0; continue; }
            if(++stop.seconds!=5 || stop.heard==a || stop.next>System.nanoTime()
                    || city.voice.inConversation(p) || city.life.busyWith(p) || p.isSneaking()
                    || p.getOpenInventory().getTopInventory().getType()!=org.bukkit.event.inventory.InventoryType.CRAFTING) continue;
            String words=aside(a);
            if(city.voice.replyFolk(p,a.body(),a.generation(),a.person().voice(),words)) {
                stop.heard=a;
                stop.next=System.nanoTime()+100_000_000_000L;
                p.sendActionBar(Component.text(a.name()+"　",GOLD).append(Component.text(words,WHITE)));
            }
        }
    }
    private String aside(Society.Actor a) {
        var world=a.body().getWorld();
        if(world.hasStorm()) return "小心脚下，石板淋了雨会打滑。";
        if(!world.isDayTime()) return "夜里风凉，路上慢些。";
        return switch(a.person().key()) {
            case "r01" -> "这把薄荷，香气倒是足。";
            case "r02" -> "过桥慢点，听听水声。";
            case "r03" -> "墨还没干，先别合上。";
            case "r04" -> "新茶刚沏好，来歇歇脚吧。";
            case "r05" -> "这条水路，得等退潮。";
            case "r06" -> "嗯，这缸蓝可以出染了。";
            case "r07" -> "桥栏上还藏着一条鱼呢。";
            case "r08" -> "慢点走，让鞋底也歇歇。";
            case "r09" -> "听，檐下的风铃响了。";
            case "r10" -> "刚出炉的，小心烫。";
            case "r11" -> "这里还得再打个结。";
            case "r12" -> "故事的结尾，还差一句。";
            default -> a.person().shop()?"进来看看吧，慢慢挑。":a.person().clerk()?"路上辛苦了，进来坐吧。":"今天渡口可真热闹。";
        };
    }

    @EventHandler public void quit(PlayerQuitEvent event) { last.remove(event.getPlayer().getUniqueId()); stops.remove(event.getPlayer().getUniqueId()); }
    @EventHandler(priority=EventPriority.HIGHEST,ignoreCancelled=true)
    public void at(PlayerInteractAtEntityEvent event) { interact(event); }
    @EventHandler(priority=EventPriority.HIGHEST,ignoreCancelled=true)
    public void interact(PlayerInteractEntityEvent event) {
        var p=event.getPlayer();
        if(p.isSneaking() || !(event.getRightClicked() instanceof Villager v)) return;
        var a=city.bodies.get(v.getUniqueId());
        if(a==null || a.body()!=v || (!a.person().shop() && !a.person().walker())
            || !v.isTrackedBy(p) || !city.near(p,a) || !city.visible(p,v,4)) return;
        var held=p.getInventory().getItemInMainHand().getType();
        if(held==Material.NAME_TAG || held==Material.VILLAGER_SPAWN_EGG) return;
        // Shopkeepers retain vanilla trading. Emeralds also reach a walker's original offers.
        boolean chat=a.person().walker() && held!=Material.EMERALD;
        if(chat) event.setCancelled(true);
        if(event.getHand()!=EquipmentSlot.HAND) return;
        var id=p.getUniqueId();
        long now=Bukkit.getCurrentTick();
        Tap prior=last.get(id);
        boolean repeat=prior!=null && prior.body.equals(a.uuid());
        if(prior!=null && now-prior.tick < (repeat?20:4)) return;
        var tap=new Tap(a.uuid(),now,repeat?prior.turn+1:0);
        last.put(id,tap);
        stops.computeIfAbsent(id,k->new Stop()).heard=a;
        String line=line(a,tap.turn);
        city.life.said(p,a,line);
        var caption=Component.text(a.name()+"　",GOLD).append(Component.text(line,WHITE));
        p.sendMessage(caption.append(Component.text(" 〔聊聊〕",AQUA)
            .clickEvent(ClickEvent.runCommand("/folk chat "+a.id()))));
        p.sendActionBar(caption);
        if(chat) {
            city.heard(p,a);
            city.residents.attend(a.uuid(),a.nativeGeneration(),p);
            v.lookAt(p);
            if(city.voice.greet(p,v,a.generation())) {
                // The normal pause is shorter than a cold TTS greeting plus the first spoken reply.
                // Refresh it only for this exact, still visible, authenticated conversation.
                new org.bukkit.scheduler.BukkitRunnable() {
                    @Override public void run() {
                        if(last.get(id)!=tap || !city.voice.greeting(p,v,a.generation()) || !city.near(p,a)
                            || !city.residents.attend(a.uuid(),a.nativeGeneration(),p)) cancel();
                    }
                }.runTaskTimer(city,60L,60L);
            }
            city.book.chat(p,a.person(),line);
        }
        city.voice.replyFolk(p,v,a.generation(),a.person().voice(),line);
    }

    private String line(Society.Actor a,int turn) {
        var x=a.person();
        if(turn%3==1) return "我今天想"+city.life.goal(x)+"。";
        if(turn%3==2) return x.story().split("。",2)[0]+"。";
        if(x.distant()) return "路上辛苦了。我是"+x.name()+"，进来歇歇吧。";
        return switch(x.key()) {
            case "r01" -> "闻到薄荷香了吗？我刚从码头回来，正好给你留了一枝。";
            case "r02" -> "水线还低，过桥慢点。你想打听哪一趟船？";
            case "r03" -> "墨还没干呢。你也来查那几页失踪的值夜簿吗？";
            case "r04" -> "风把茶香带到桥上了。坐一会儿，陪我尝口新茶吧。";
            case "r05" -> "地图上这条银线，只有退潮时才走得通。你想到哪儿去？";
            case "r06" -> "这缸蓝像不像雨后的天？我正愁给它起什么名字。";
            case "r07" -> "来，帮我数数桥栏上的鱼。第九条藏着一个秘密。";
            case "r08" -> "听脚步，你走了好远吧？坐下歇歇，让我看看鞋底。";
            case "r09" -> "听，屋檐下的风铃响了。你猜，它原来是哪盏灯的一部分？";
            case "r10" -> "这一炉刚出炉，别烫着手。你喜欢脆皮还是软芯？";
            case "r11" -> "别急着解开那个结。网绳上的每个结都记着一个人。";
            case "r12" -> "来得巧，我有个没结尾的故事。你愿意替我想个结局吗？";
            default -> "欢迎来"+x.district()+"。我是"+x.name()+"，看看今天的货吧。";
        };
    }
}
