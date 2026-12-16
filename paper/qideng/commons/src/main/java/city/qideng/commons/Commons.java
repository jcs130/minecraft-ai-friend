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
    Trail trail;
    LanternPath lights;
    private Friends friends;
    private Handbook book;
    Homesteads homes;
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
        lights=new LanternPath(this);
        trail=new Trail(this);
        Bukkit.getServicesManager().register(Correspondents.Guidance.class,trail,this,org.bukkit.plugin.ServicePriority.Normal);
        Bukkit.getMessenger().registerOutgoingPluginChannel(this,Waypoints.CHANNEL);
        friends=new Friends(this);
        book=new Handbook(this,trail,friends);
        for (Listener handler : List.of(this,ranks,posts,packs,chat,trail,friends,book))
            Bukkit.getPluginManager().registerEvents(handler,this);
        homes=new Homesteads(this,book);
        homes.start();
        getCommand("backpack").setExecutor(packs);
        getCommand("shout").setExecutor(chat);
        Bukkit.getScheduler().runTaskTimer(this,lights::tick,1,1);
        Bukkit.getScheduler().runTaskTimer(this,this::tick,20,20);
    }

    @Override public void onDisable() {
        if(homes!=null) homes.close();
        if (book!=null) book.shutdown();
        if (trail!=null) trail.shutdown();
        if (lights!=null) lights.clear();
        Bukkit.getServicesManager().unregisterAll(this);
        Bukkit.getMessenger().unregisterOutgoingPluginChannel(this,Waypoints.CHANNEL);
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
        homes.tick();
        boolean[] nearby=new boolean[3];
        for (Player p:Bukkit.getOnlinePlayers()) {
            if (!Session.ready(p) || p.isDead() || p.getGameMode()==GameMode.SPECTATOR) continue;
            if (greeted.add(p.getUniqueId())) {
                StarterKit.offer(this,p);
                p.sendMessage(link("【栖灯手册】","menu")
                    .append(Component.text(" 空手按 ",NamedTextColor.GRAY))
                    .append(Component.keybind("key.swapOffhand").color(NamedTextColor.AQUA))
                    .append(Component.text(" 翻阅。走近看着对方，直接说话或打字。",NamedTextColor.GRAY)));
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
            social=social.append(link("〔我的伙伴〕","partner"));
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
        p.sendMessage(Homesteads.link("家园与新手引导").append(link("〔已存传送点〕","homelist")).append(fill("设家","/sethome ","给这个新家取个名字"))
            .append(fill("前往传送点","/home ","补上传送点的名字")).append(fill("删除家","/delhome ","补上要移除的家名，确认后再发送")));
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
                    +" unsafe="+unsafe+" "+posts.status()+" "+homes.status()+" "+lights.counts());
            }
            return true;
        }
        if (!(sender instanceof Player p) || !Session.ready(p)) return true;
        switch(cmd.getName()) {
            case "rank" -> ranks.show(p);
            case "house" -> {
                String op=args.length==0?"":args.length==1?args[0].toLowerCase(Locale.ROOT):"?";
                switch(op) {
                    case "" -> book.open(p,new String[]{"garden"});
                    case "go","回家" -> homes.travel(p);
                    case "guide","引导" -> book.open(p,new String[]{"garden","guide"});
                    case "cancel","取消" -> {
                        if(pending.containsKey(p.getUniqueId())) cancel(p);
                        else p.sendMessage("当前没有待出发的行程。");
                    }
                    default -> p.sendMessage("家园面板 /家园   回宅地 /回家   回云津里 /回城");
                }
            }
            case "backhome" -> {
                if(args.length==0) homes.travel(p);
                else p.sendMessage("用 /回家 返回自己的宅地。已存的传送点请用 /home 名称。");
            }
            case "spawn" -> {
                if (args.length==0) travel(p,0);
                else p.sendMessage("用 /回城 或 /spawn 返回云津里。");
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
        if(c.getName().equals("house") && args.length==1 && s instanceof Player p && Session.ready(p))
            return (alias.endsWith("家园")?List.of("回家","引导","取消"):List.of("go","guide","cancel")).stream().filter(k->k.startsWith(args[0].toLowerCase(Locale.ROOT))).toList();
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

    public void residentAnswered(Player p) {
        if(Bukkit.isPrimaryThread() && homes!=null && homes.ready(p) && p.getWorld()==world)
            homes.tutorial.prove(p,Titles.HELLO);
    }
    public void visitedJobBoard(Player p) {
        if(Bukkit.isPrimaryThread() && homes!=null && homes.ready(p) && p.getWorld()==world && world.hasMetadata("qideng-guild"))
            homes.tutorial.prove(p,Titles.BOARD);
    }
    public boolean askHousing(Player p,String words) {
        if(!Bukkit.isPrimaryThread() || homes==null || !homes.ready(p) || !p.hasPermission("qideng.chat.local")) return false;
        if(words.matches("(?:我想|我要|请问|怎么|如何|带我|帮我)?(?:安家|领宅地|申请宅地|看家园|建家|开新手引导|新手引导)[。？！!?]?")) {
            homes.open(p);return true;
        }
        return false;
    }
    boolean freeToGuide(Player p) { return trail.status(p).equals("未追踪"); }
    void travel(Player p,int i) {
        var to=i==3?new Location(world,37.5,72,3.5,0,0):new Location(world,X[i]+.5,Y[i],.5,0,0);
        ride(p,to,i==3?"百工渡":TOWNS[i],()->true,()->{});
    }
    private boolean canRide(Player p) {
        return p.hasPermission("qideng.travel") && !p.isDead() && !p.isInsideVehicle() && !p.isSleeping()
                && !p.isGliding() && !homes.tutorial.inCombat(p);
    }
    void ride(Player p,Location to,String destination,java.util.function.BooleanSupplier valid,Runnable arrived) {
        if (!canRide(p)) {
            p.sendMessage("当前无法使用驿站。请先下车、离床或结束滑翔。战斗后需等 15 秒。"); return;
        }
        Location origin=p.getLocation();
        if (pending.putIfAbsent(p.getUniqueId(),origin)!=null) { p.sendMessage("驿站正在备车，请站稳稍候。");return; }
        p.sendMessage(Component.text("驿站出发 · "+destination+"，原地等候 3 秒。",NamedTextColor.YELLOW)
            .append(link("〔取消〕","qidengcommons:house cancel")));
        for(int n=0;n<3;n++) {
            int seconds=3-n;
            Bukkit.getScheduler().runTaskLater(this,()->{
                if(pending.get(p.getUniqueId())==origin && p.isOnline() && Session.ready(p))
                    p.sendActionBar(Component.text(destination+"    "+seconds+" 秒后出发    移动可取消",NamedTextColor.GOLD));
            },20L*n+1);
        }
        Bukkit.getScheduler().runTaskLater(this,()->loadStop(p,origin,to,destination,valid,arrived,2),60);
        Bukkit.getScheduler().runTaskLater(this,()->{
            if(pending.get(p.getUniqueId())==origin) failRide(p,"前方路段还在准备，未出发。");
        },460);
    }
    private void loadStop(Player p,Location origin,Location to,String destination,java.util.function.BooleanSupplier valid,
                          Runnable arrived,int retries) {
        if(pending.get(p.getUniqueId())!=origin) return;
        to.getWorld().getChunkAtAsync(to,true).whenComplete((chunk,error)->{
            if(!isEnabled()) return;
            Runnable finish=()->{
                if(pending.get(p.getUniqueId())!=origin) return;
                if(!p.isOnline() || !Session.ready(p) || !p.hasPermission("qideng.travel")) {
                    pending.remove(p.getUniqueId());return;
                }
                if(error!=null || chunk==null || !chunk.isLoaded()) {
                    if(retries>0) Bukkit.getScheduler().runTaskLater(this,
                        ()->loadStop(p,origin,to,destination,valid,arrived,retries-1),5);
                    else failRide(p,"驿站路段没有加载完成。");
                    return;
                }
                if(!canRide(p) || origin.getWorld()!=p.getWorld()
                        || origin.distanceSquared(p.getLocation())>.04) { cancel(p);return; }
                if(!valid.getAsBoolean() || !to.getBlock().isEmpty() || !to.getBlock().getRelative(0,1,0).isEmpty()
                        || !to.getBlock().getRelative(0,-1,0).getType().isSolid()) {
                    failRide(p,"驿站落点暂不可用。");return;
                }
                pending.remove(p.getUniqueId());
                if(!p.teleport(to) || p.getWorld()!=to.getWorld() || p.getLocation().distanceSquared(to)>1) {
                    failRide(p,"驿站行程未能抵达。");return;
                }
                p.sendMessage("驿站抵达 · "+destination);
                arrived.run();
            };
            // Paper releases its transient chunk ticket after completion. Do not lose it to an extra tick.
            if(Bukkit.isPrimaryThread()) finish.run();
            else Bukkit.getScheduler().runTask(this,finish);
        });
    }
    private void failRide(Player p,String reason) {
        pending.remove(p.getUniqueId());
        if(!p.isOnline() || !Session.ready(p)) return;
        var message=Component.text(reason,NamedTextColor.YELLOW);
        if(homes.ready(p) && homes.card(p).site()!=null)
            message=message.append(Homesteads.link("地契还在，重新选目的地"));
        p.sendMessage(message);
    }
    private void cancel(Player p) {
        if(pending.containsKey(p.getUniqueId())) failRide(p,"驿站行程已取消。");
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
