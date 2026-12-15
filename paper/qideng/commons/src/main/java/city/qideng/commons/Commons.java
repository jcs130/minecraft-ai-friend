package city.qideng.commons;

import city.qideng.session.Session;
import java.util.*;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.event.ClickEvent;
import net.kyori.adventure.text.format.NamedTextColor;
import org.bukkit.*;
import org.bukkit.command.*;
import org.bukkit.entity.*;
import org.bukkit.event.*;
import org.bukkit.event.entity.EntityDamageEvent;
import org.bukkit.event.player.*;
import org.bukkit.persistence.PersistentDataType;
import org.bukkit.plugin.java.JavaPlugin;

/** Public services for the initial three Frontier towns only. */
public final class Commons extends JavaPlugin implements Listener {
    static final String[] TOWNS={"云津里","杉岚宿","白石镇"};
    static final int[] X={0,-112,112}, Y={71,85,78};
    private static final List<String> KEYS=List.of("village","cherry","plains");
    private final Set<UUID> greeted=new HashSet<>();
    private final Map<UUID,Location> pending=new HashMap<>();
    private Ranks ranks;
    private Packs packs;
    private Chat chat;
    private Trail trail;
    private Friends friends;
    private Handbook book;
    private Posts posts;
    World world;

    @Override public void onEnable() {
        world=Bukkit.getWorlds().getFirst();
        if (!world.getPersistentDataContainer().has(new NamespacedKey("qidengfrontier","landing"))
            || world.getSeed()!=2603277L) throw new IllegalStateException("Expected original Frontier world");
        ranks=new Ranks(this);
        packs=new Packs(this);
        chat=new Chat(this);
        posts=new Posts(this);
        trail=new Trail(this);
        friends=new Friends(this);
        book=new Handbook(this,trail,friends);
        for (Listener handler : List.of(this,ranks,posts,packs,chat,trail,friends,book))
            Bukkit.getPluginManager().registerEvents(handler,this);
        getCommand("backpack").setExecutor(packs);
        getCommand("shout").setExecutor(chat);
        Bukkit.getScheduler().runTaskTimer(this,this::tick,20,20);
    }

    @Override public void onDisable() {
        if (book!=null) book.shutdown();
        if (trail!=null) trail.shutdown();
        if (friends!=null) friends.shutdown();
        if (packs!=null) packs.shutdown();
        if (chat!=null) chat.shutdown();
        pending.clear();
        greeted.clear();
    }

    static boolean inTown(Player p,int index) {
        Location pos=p.getLocation();
        return Math.abs(pos.getBlockX()-X[index])<=25 && Math.abs(pos.getBlockY()-Y[index])<=9
            && pos.getBlockZ()>=-24 && pos.getBlockZ()<=53;
    }

    private void tick() {
        trail.tick();
        book.tick();
        boolean[] nearby=new boolean[3];
        for (Player p:Bukkit.getOnlinePlayers()) {
            if (!Session.ready(p) || p.isDead() || p.getGameMode()==GameMode.SPECTATOR) continue;
            if (greeted.add(p.getUniqueId())) {
                p.sendMessage(link("【栖灯手册】","menu").append(link("  〔任务指引〕","menu journey"))
                    .append(link("  〔好友〕","menu friends")).append(link("  〔聊天〕","menu chat"))
                    .append(link("  〔城务与回家〕","menu tools")));
                p.sendMessage(Component.text("双手空着时，按 ",NamedTextColor.GRAY)
                    .append(Component.keybind("key.swapOffhand").color(NamedTextColor.AQUA))
                    .append(Component.text(" 打开手册。对准金色 ! 或青色 ? 可直接听故事。")));
                if (Bukkit.getPluginManager().isPluginEnabled("QidengSociety")) {
                    p.sendMessage(link("【灯河百相】","folk").append(Component.text(" 看着居民打字，或叫名字问好。　",NamedTextColor.YELLOW))
                        .append(link("〔启用图绘与衣装〕","folk pack")));
                    p.sendMessage(Component.text("双手空着时，按 ",NamedTextColor.GRAY)
                        .append(Component.keybind("key.sneak").color(NamedTextColor.AQUA))
                        .append(Component.text(" + "))
                        .append(Component.keybind("key.swapOffhand").color(NamedTextColor.AQUA))
                        .append(Component.text(" 打开")).append(link("〔居民簿〕","folk"))
                        .hoverEvent(Component.text("潜行时按交换副手键，也可以直接点这里。"))
                        .clickEvent(ClickEvent.runCommand("/folk")));
                }
            }
            ranks.scan(p);
            if (p.getWorld()==world) for(int i=0;i<3;i++) nearby[i]|=inTown(p,i);
        }
        for(int i=0;i<3;i++) if(nearby[i]) posts.visit(i);
    }

    private static Component link(String name,String cmd) {
        return Component.text(name,NamedTextColor.AQUA).clickEvent(ClickEvent.runCommand("/"+cmd));
    }
    private static Component fill(String label,String prefix,String hint) {
        return Component.text("〔"+label+"〕",NamedTextColor.AQUA)
            .hoverEvent(Component.text(hint,NamedTextColor.YELLOW))
            .clickEvent(ClickEvent.suggestCommand(prefix));
    }
    void handbook(Player p) { book.open(p,new String[0]); }
    static boolean guild() {
        return Bukkit.getPluginManager().isPluginEnabled("QidengGuild")
            && Bukkit.getWorlds().stream().anyMatch(w->w.hasMetadata("qideng-guild"));
    }
    static void menu(Player p) {
        p.sendMessage(Component.text("栖灯城务手册　·　轻点青色文字",NamedTextColor.GOLD));
        if (Bukkit.getPluginManager().isPluginEnabled("QidengSociety"))
            p.sendMessage(link("〔灯河百相〕","folk").append(link(" 〔眼前的人〕","folk near"))
                .append(link(" 〔居民衣装〕","folk pack")).append(link(" 〔我的往来〕","folk memory")));
        else if (Bukkit.getPluginManager().isPluginEnabled("QidengResidents"))
            p.sendMessage(link("〔居民〕","residents"));
        if(guild()) p.sendMessage(link("〔冒险者公会〕","qidengguild:qdguild")
            .append(link(" 〔试炼与远征〕","qidengguild:qdguild trial"))
            .append(link(" 〔个人箱〕","qidengguild:qdguild box")));
        Component social=Component.empty();
        if (Bukkit.getPluginManager().isPluginEnabled("QidengAgents"))
            social=social.append(link("〔邀请伙伴〕","partner"));
        if (Bukkit.getPluginManager().isPluginEnabled("QidengVoice"))
            social=social.append(link("〔语音设置〕","qdvoice panel"));
        p.sendMessage(social.append(fill("私聊","/msg ","补上玩家名、空格和消息，只发给此人"))
            .append(fill("全服喊话","!","补上要对全服说的话，普通近聊限同世界 48 格")));
        if (workshop())
            p.sendMessage(link("〔百工渡〕","workshop go").append(link(" 〔七行工坊簿〕","workshop"))
                .append(Component.text("  潜行右键定工，敲钟看演练",NamedTextColor.YELLOW)));
        if (Bukkit.getPluginManager().isPluginEnabled("QidengSky"))
            p.sendMessage(link("〔浮空岛〕","sky").append(link(" 〔岛上地标〕","sky warp"))
                .append(link(" 〔离岛返程〕","sky back")));
        p.sendMessage(link("〔杉岚宿〕","warp cherry").append(link(" 〔云津里〕","warp village"))
            .append(link(" 〔白石镇〕","warp plains")).append(link(" 〔回城〕","spawn")));
        p.sendMessage(link("〔我的家〕","homelist").append(fill("设家","/sethome ","给这个新家取个名字"))
            .append(fill("回家","/home ","补上家的名字")).append(fill("删除家","/delhome ","补上要移除的家名，确认后再发送")));
        p.sendMessage(fill("申请传送","/tpa ","补上要去拜访的玩家名")
            .append(fill("邀请过来","/tpahere ","补上要邀请的玩家名"))
            .append(fill("同意","/tpaccept","确认传送请求来自认识的玩家，再发送"))
            .append(fill("拒绝","/tpdeny","发送后拒绝待处理的传送请求")));
        p.sendMessage(link("〔背包〕","bp").append(link("〔身份〕","rank")).append(link("〔坐下〕","sit"))
            .append(link("〔驿路〕","trail")).append(link("〔遗迹入口〕","trail entrance")));
        p.sendMessage(Component.text("三镇保护范围　X -146 至 146，Z -88 至 57。城外矿洞、地堡可挖。",NamedTextColor.GRAY));
    }

    @Override public boolean onCommand(CommandSender sender, Command cmd, String label, String[] args) {
        if (cmd.getName().equals("commonscheck")) {
            if (sender==Bukkit.getConsoleSender()) {
                int verified=0, unsafe=0, basic=0;
                for (Player p:Bukkit.getOnlinePlayers()) if(Session.ready(p)) {
                    verified++;
                    if (List.of("qideng.admin","qideng.frontier.build","qideng.residents.admin",
                        "qideng.commons.admin","minecraft.command.teleport","minecraft.command.give",
                        "huskhomes.command.tp","huskhomes.command.home.other","luckperms.user.permission.set")
                        .stream().anyMatch(p::hasPermission)) unsafe++;
                    if (List.of("minecraft.command.msg","huskhomes.command.tpa","huskhomes.command.home",
                        "qideng.pack.use","qideng.chat.local","qideng.travel","voicechat.speak",
                        "voicechat.listen").stream().allMatch(p::hasPermission)) basic++;
                }
                sender.sendMessage("COMMONS ready="+ranks.ready()+" verified="+verified+" basic="+basic
                    +" unsafe="+unsafe+" "+posts.status());
            }
            return true;
        }
        if (!(sender instanceof Player p) || !Session.ready(p)) return true;
        switch(cmd.getName()) {
            case "rank" -> ranks.show(p);
            case "spawn" -> {
                if (args.length==0) travel(p,0);
                else p.sendMessage("用法 /spawn");
            }
            case "warp" -> {
                if (args.length==1 && workshop() && (args[0].equalsIgnoreCase("yard") || args[0].equals("百工渡"))) {
                    travel(p,3);
                    return true;
                }
                int i=args.length==1?KEYS.indexOf(args[0].toLowerCase(Locale.ROOT)):-1;
                if (i<0 && args.length==1) i=Arrays.asList(TOWNS).indexOf(args[0]);
                if (i<0) menu(p);
                else travel(p,i);
            }
            default -> {
                if (label.equalsIgnoreCase("mycli") && args.length>0 && args[0].equalsIgnoreCase("guild") && guild()) {
                    if(args.length==2 && args[1].matches("trial|box|leave|status|board|quests|jobs"))
                        p.performCommand("qidengguild:qdguild "+args[1]);
                    else p.performCommand("qidengguild:qdguild");
                }
                else if (Arrays.equals(args,new String[]{"status"})) ranks.show(p);
                else if (label.equalsIgnoreCase("mycli") || Arrays.equals(args,new String[]{"tools"})) menu(p);
                else book.open(p,args);
            }
        }
        return true;
    }

    @Override public List<String> onTabComplete(CommandSender s,Command c,String alias,String[] args) {
        if(!c.getName().equals("warp") || args.length!=1) return List.of();
        return workshop()?List.of("village","cherry","plains","yard"):KEYS;
    }

    private static boolean workshop() {
        return Bukkit.getPluginManager().isPluginEnabled("QidengWorkshop");
    }

    @EventHandler(priority=EventPriority.HIGH,ignoreCancelled=true)
    public void request(PlayerCommandPreprocessEvent e) {
        String[] words=e.getMessage().strip().split("\\s+");
        if (words.length<2 || !words[0].matches("(?i)/(?:huskhomes:)?(?:tpa|tpahere|tpask|tpyes|tpaccept)")) return;
        Player target=Bukkit.getPlayerExact(words[1]);
        if (target!=null && !Session.ready(target)) {
            e.setCancelled(true);
            e.getPlayer().sendMessage("对方暂时无法接收传送请求。");
        }
    }

    private void travel(Player p,int i) {
        if (!p.hasPermission("qideng.travel") || p.isDead() || p.isInsideVehicle()) {
            p.sendMessage("当前无法使用驿站。"); return;
        }
        Location origin=p.getLocation();
        if (pending.putIfAbsent(p.getUniqueId(),origin)!=null) return;
        String destination=i==3?"百工渡":TOWNS[i];
        p.sendMessage("驿站出发 · "+destination+"，请原地等候 3 秒。");
        Bukkit.getScheduler().runTaskLater(this,()-> {
            if (pending.get(p.getUniqueId())!=origin) return;
            Location to=i==3?new Location(world,37.5,72,3.5,0,0):new Location(world,X[i]+.5,Y[i],.5,0,0);
            world.getChunkAtAsync(to,true).whenComplete((chunk,error)-> {
                if(!isEnabled()) return;
                Bukkit.getScheduler().runTask(this,()->{
                    if (pending.get(p.getUniqueId())!=origin) return;
                    pending.remove(p.getUniqueId());
                    if (!p.isOnline() || !Session.ready(p) || !p.hasPermission("qideng.travel")) return;
                    if(error!=null || chunk==null || !chunk.isLoaded() || p.isInsideVehicle() || p.isDead()
                        || !to.getBlock().isEmpty() || !to.getBlock().getRelative(0,1,0).isEmpty()
                        || !to.getBlock().getRelative(0,-1,0).getType().isSolid() || !p.teleport(to)) {
                        p.sendMessage("驿站落点暂不可用。"); return;
                    }
                    p.sendMessage("驿站抵达 · "+destination);
                });
            });
        },60);
    }

    private void cancel(Player p) {
        if (pending.remove(p.getUniqueId())!=null) p.sendMessage("驿站行程已取消。");
    }
    @EventHandler(ignoreCancelled=true) public void moved(PlayerMoveEvent e) {
        Location origin=pending.get(e.getPlayer().getUniqueId());
        if (origin!=null && (origin.getWorld()!=e.getTo().getWorld() || origin.distanceSquared(e.getTo())>.04))
            cancel(e.getPlayer());
    }
    @EventHandler(ignoreCancelled=true) public void teleported(PlayerTeleportEvent e) { cancel(e.getPlayer()); }
    @EventHandler(ignoreCancelled=true) public void hurt(EntityDamageEvent e) {
        if(e.getEntity() instanceof Player p) cancel(p);
    }
    @EventHandler public void quit(PlayerQuitEvent e) {
        pending.remove(e.getPlayer().getUniqueId());
        greeted.remove(e.getPlayer().getUniqueId());
    }
}
