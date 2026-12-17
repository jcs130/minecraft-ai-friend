package org.qiandengji.hudpilot;

import city.qideng.session.Session;
import java.time.Duration;
import java.util.*;
import java.util.logging.Level;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.event.ClickEvent;
import net.kyori.adventure.text.format.NamedTextColor;
import net.kyori.adventure.title.Title;
import org.bukkit.*;
import org.bukkit.command.*;
import org.bukkit.entity.*;
import org.bukkit.event.*;
import org.bukkit.event.player.*;
import org.bukkit.event.server.ServerLoadEvent;
import org.bukkit.persistence.PersistentDataType;
import org.bukkit.plugin.java.JavaPlugin;
import org.bukkit.util.Vector;

/** The only entry point for the Paper 26.3 port. Never adopt a fallback hub. */
public final class SkyCity extends JavaPlugin implements Listener {
    static final NamespacedKey KEY = new NamespacedKey("qideng","sky");
    private static final Set<Material> HAZARDOUS_FLOOR = Set.of(
            Material.MAGMA_BLOCK, Material.CACTUS, Material.CAMPFIRE,
            Material.SOUL_CAMPFIRE, Material.POINTED_DRIPSTONE);
    private static final List<String> ACTIONS = List.of("warp","plaza","back","arena","court","spire","duel","report","dummy","glide","tea","commissions",
            "stargaze","forge","enhance","alchemy","recycle","build","board","profile","status","talk","pack");
    final SkyPack pack=new SkyPack(this);
    private final NamespacedKey origin = new NamespacedKey("qideng","sky_origin");
    private final Map<UUID,UUID> returning = new HashMap<>();
    private World sky;
    private Location plaza, bridge;
    private HubStore store;
    private SkyGear gear;
    private SkyCourt court;
    private SkyDuel duel;
    private SkyRecycle recycle;
    private SkyMenus menus;
    private SkySocial social;
    private SkyLandmarks landmarks;
    private SkyAgents agents;
    private PlayerSkins skins;
    private boolean ready;

    @Override public void onEnable() {
        saveDefaultConfig();
        register(this);
        register(pack);
        register(new IslandGuard());
        skins=new PlayerSkins(this);
        register(skins);
        getCommand("skin").setExecutor(skins);
    }

    private void register(Listener listener) {
        getServer().getPluginManager().registerEvents(listener,this);
    }

    @EventHandler public void loaded(ServerLoadEvent e) {
        if (ready || e.getType()!=ServerLoadEvent.LoadType.STARTUP) return;
        try {
            sky=SkyGenerator.open(this);
            if (!KEY.equals(sky.getKey()) || sky!=Bukkit.getWorld(KEY) || sky==Bukkit.getWorlds().getFirst())
                throw new IllegalStateException("Unexpected dimension");
            bridge=new Location(sky,.5,97,104.5,180,0);
            plaza=new Location(sky,.5,97,10.5,180,0);
            if (!safe(bridge) || !safe(plaza)) throw new IllegalStateException("Sky landing obstructed");
            var content=new ContentRegistry(this);
            store=new HubStore(getDataFolder().toPath().resolve("sky.db"));
            gear=new SkyGear(this,sky,store,content);
            court=new SkyCourt(this,sky,store,content,gear);
            duel=new SkyDuel(this,sky,store,content,gear,court);
            gear.bindDuel(duel);
            recycle=new SkyRecycle(this,sky,store,gear);
            landmarks=new SkyLandmarks(this,sky);
            menus=new SkyMenus(this,sky,store,content,court,landmarks,gear,recycle);
            social=new SkySocial(this,sky,store,menus);
            register(gear);
            register(court);
            register(duel);
            register(recycle);
            register(menus);
            register(social);
            register(landmarks);
            landmarks.spawn(menus);
            agents=new SkyAgents(this,landmarks,store,menus);
            landmarks.agents=agents;
            landmarks.gear=gear;
            register(agents);
            Bukkit.getScheduler().runTaskTimer(this,this::rescue,5,5);
            ready=true;
            getLogger().info(status()+" "+content.summaryCounts());
        } catch(Exception | LinkageError error) {
            getLogger().log(Level.SEVERE,"Sky unavailable, no fallback world",error);
        }
    }

    String status() {
        return "SKY ready="+ready+" key="+(sky==null?"none":sky.getKey())+
                (landmarks==null?"":" "+landmarks.status())+" agents="+(ready?landmarks.cast.size():0)+" brain=local pack=optional"+(landmarks==null?"":landmarks.patrolStatus());
    }

    @Override public void onDisable() {
        ready=false;
        returning.clear();
        pack.close();
        if(skins!=null) skins.close();
        if(duel!=null) duel.close();
        if(court!=null) court.close();
        if(gear!=null) gear.close();
        if(landmarks!=null) landmarks.close();
        if(store!=null) store.flushAndClose();
    }

    static boolean safe(Location at) {
        var feet=at.getBlock();
        var below=feet.getRelative(0,-1,0);
        return at.getWorld().getWorldBorder().isInside(at) && feet.isEmpty()
            && feet.getRelative(0,1,0).isEmpty() && below.getType().isSolid()
            && !HAZARDOUS_FLOOR.contains(below.getType());
    }

    private boolean move(Player p,Location at) {
        if (!safe(at) || !p.teleport(at)) {
            p.sendMessage("目的地暂时无法安全落脚，请用 /spawn 返回云津里。");
            return false;
        }
        p.setFallDistance(0);
        p.setVelocity(new Vector());
        return true;
    }

    private void rescue() {
        for (var p : sky.getPlayers()) {
            if (!Session.ready(p) || p.isDead() || returning(p)) continue;
            if (p.getY()<20) {
                if (gear!=null) gear.stopGlide(p);
                if (move(p,plaza)) {
                    var profile=store.loadOrCreate(p.getUniqueId(),p.getName());
                    if(store.recordCommissionProgress(p.getUniqueId(),"m1_skydive",1)
                            && SkyMenus.active(profile,"FEATHER")) store.addProfessionExp(p.getUniqueId(),"botany",1);
                    p.playSound(p,Sound.ENTITY_BREEZE_WIND_BURST,0.6f,1.1f);
                    p.spawnParticle(Particle.CLOUD,plaza.clone().add(0,0.5,0),16,0.5,0.25,0.5,0.04);
                    p.sendActionBar(Component.text("星风托举 · 已安全返回星泉广场",NamedTextColor.AQUA));
                    p.sendMessage("星风把你送回了广场。跃空演练完成！");
                }
            }
        }
    }

    private void remember(Player p,Location loc) {
        String s=loc.getWorld().getUID()+" "+loc.getX()+" "+loc.getY()+" "+loc.getZ()+
            " "+loc.getYaw()+" "+loc.getPitch();
        p.getPersistentDataContainer().set(origin,PersistentDataType.STRING,s);
    }

    @EventHandler(priority=EventPriority.MONITOR,ignoreCancelled=true)
    public void travel(PlayerTeleportEvent event) {
        if (!ready || event.getTo().getWorld()!=sky || event.getFrom().getWorld()==sky) return;
        Player p=event.getPlayer();
        if (Session.ready(p)) remember(p,event.getFrom());
    }

    boolean returning(Player p) { return returning.containsKey(p.getUniqueId()); }
    void refreshPackItems(Player p) {
        if (gear != null && gear.inMode(p, "arena")) {
            gear.equipArenaLoadout(p);
        }
    }
    private void back(Player p) {
        String s=p.getPersistentDataContainer().get(origin,PersistentDataType.STRING);
        if (s==null) {
            p.sendMessage("没有登岛前的落点。请用 /spawn 返回云津里。");
            return;
        }
        String[] fields=s.split(" ");
        World target=Bukkit.getWorld(UUID.fromString(fields[0]));
        if(target==null || target==sky) {
            p.sendMessage("原维度不可用，请用 /spawn 返回云津里。");
            return;
        }
        Location at=new Location(target,Double.parseDouble(fields[1]),Double.parseDouble(fields[2]),
                Double.parseDouble(fields[3]),Float.parseFloat(fields[4]),Float.parseFloat(fields[5]));
        UUID id=p.getUniqueId();
        UUID trip=UUID.randomUUID();
        if (returning.putIfAbsent(id,trip)!=null) return;
        agents.depart(p);
        p.closeInventory();
        if (court != null) court.cleanupPlayer(p, null);
        if (duel != null) duel.cleanupPlayer(p, "LEAVE");
        if (gear != null) gear.exitSession(p);
        if (recycle != null) recycle.clear(p);
        if (menus != null) menus.clearDialog(p);
        if (social != null) social.clearDialog(p);
        target.getChunkAtAsync(at,false).whenComplete((chunk,err)->{
            if(!isEnabled()) return;
            Bukkit.getScheduler().runTask(this,()->{
                if(!returning.remove(id,trip) || Bukkit.getPlayer(id)!=p || !Session.ready(p) || p.getWorld()!=sky || p.isDead()
                    || p.isInsideVehicle() || !p.hasPermission("qideng.travel")) return;
                if(err!=null || chunk==null || !chunk.isLoaded()) {
                    p.sendMessage("原落点暂时不可用，请用 /spawn 回城。");
                    return;
                }
                if(move(p,at)) p.sendMessage("已返回登岛前的位置。");
            });
        });
    }

    @EventHandler public void join(PlayerJoinEvent e) {
        if (!ready || store == null) return;
        UUID id = e.getPlayer().getUniqueId();
        String name = e.getPlayer().getName();
        Bukkit.getScheduler().runTaskAsynchronously(this, () -> {
            if (isEnabled() && ready) store.loadOrCreate(id, name);
        });
    }
    @EventHandler public void quit(PlayerQuitEvent e) { returning.remove(e.getPlayer().getUniqueId()); }
    @EventHandler public void change(PlayerChangedWorldEvent e) {
        if (e.getFrom()==sky) returning.remove(e.getPlayer().getUniqueId());
    }

    @Override public boolean onCommand(CommandSender sender,Command command,String label,String[] args) {
        if (sender==Bukkit.getConsoleSender()) { sender.sendMessage(status()); return true; }
        if (!(sender instanceof Player p) || !Session.ready(p)) return true;
        if (!ready || !p.hasPermission("qideng.travel") || p.isDead() || p.isInsideVehicle()) {
            p.sendMessage("浮空岛暂不可用，请稍后再试。");
            return true;
        }
        if (returning(p)) {
            p.sendMessage("正在返回登岛前的位置，请稍候。");
            return true;
        }
        String action=args.length==0?"":args[0].toLowerCase(Locale.ROOT);
        if(action.equals("pack") && args.length<=2 && p.getWorld()==sky) {
            pack.command(p,args.length==1?"":args[1]);
        } else if(action.equals("talk") && p.getWorld()==sky) {
            agents.command(p,args);
        } else if(action.equals("dummy") && args.length==2 && args[1].equalsIgnoreCase("armor") && p.getWorld()==sky) {
            court.toggleDummyArmor(p);
        } else if(action.equals("forge") && args.length==2 && args[1].equalsIgnoreCase("dialog") && p.getWorld()==sky) {
            menus.open(p,"forge_dialog");
        } else if(action.equals("enhance") && args.length<=2 && p.getWorld()==sky) {
            if(args.length==1) menus.open(p,"enhance");
            else {
                String slot=args[1].toLowerCase(Locale.ROOT);
                if(slot.equals("weapon") || slot.equals("armor")) menus.enhance(p,slot);
                else p.sendMessage("用法：/sky enhance [weapon|armor]");
            }
        } else if(action.equals("recycle") && p.getWorld()==sky) {
            recycle.command(p,args);
        } else if(action.equals("build") && p.getWorld()==sky) {
            social.commandBuild(p,args);
        } else if(action.equals("board") && args.length<=2 && p.getWorld()==sky) {
            social.openBoard(p,args.length==2?args[1]:"elo");
        } else if(action.equals("duel") && p.getWorld()==sky) {
            duel.command(p,args);
        } else if(action.equals("spire") && p.getWorld()==sky) {
            if(args.length==1) court.openSpireDialog(p);
            else if(args.length==2 && args[1].equalsIgnoreCase("start")) court.startSpire(p,1);
            else if(args.length==2 && args[1].equalsIgnoreCase("act2")) court.startSpire(p,2);
            else if(args.length==3 && args[1].equalsIgnoreCase("start") && (args[2].equalsIgnoreCase("act1") || args[2].equals("1"))) court.startSpire(p,1);
            else if(args.length==3 && args[1].equalsIgnoreCase("start") && (args[2].equalsIgnoreCase("act2") || args[2].equals("2"))) court.startSpire(p,2);
            else if(args.length==3 && args[1].equalsIgnoreCase("bless")) court.chooseSpireBlessing(p,args[2]);
            else p.sendMessage("用法：/sky spire [start [act1|act2] | act2 | bless <edge|aegis|haste>]");
        } else if(args.length>1 || (!action.isEmpty() && !ACTIONS.contains(action))) {
            p.sendMessage("用 /sky 登岛，/sky warp 查看地标，/sky back 返回。");
        } else if(p.getWorld()!=sky) {
            if(!action.isEmpty()) { p.sendMessage("先输入 /sky 前往浮空岛。"); return true; }
            var profile=store.loadOrCreate(p.getUniqueId(),p.getName());
            boolean first=profile.ftueStep()==0;
            if (move(p,first?bridge:plaza)) {
                if(first) store.setFtueStep(p.getUniqueId(),1);
                p.playSound(p,Sound.BLOCK_AMETHYST_BLOCK_CHIME,0.6f,1.15f);
                p.showTitle(Title.title(
                    Component.text("栖灯云城",NamedTextColor.GOLD),
                    Component.text(first?"南引桥 · 沿桥找林汐":"星泉广场 · 欢迎回到云城",NamedTextColor.AQUA),
                    Title.Times.times(Duration.ofMillis(200),Duration.ofMillis(1200),Duration.ofMillis(300))));
                p.sendMessage(Component.text(first?"浮空岛 · 南引桥　沿桥找林汐":"浮空岛 · 星泉广场",NamedTextColor.GOLD)
                    .append(Component.text(" 〔地标〕",NamedTextColor.AQUA).clickEvent(ClickEvent.runCommand("/sky warp")))
                    .append(Component.text(" 〔返回〕",NamedTextColor.AQUA).clickEvent(ClickEvent.runCommand("/sky back"))));
            }
        } else if (action.equals("back")) back(p);
        else if (action.equals("plaza")) {
            if (move(p,plaza)) {
                p.sendActionBar(Component.text("已抵达星泉广场",NamedTextColor.AQUA));
                p.playSound(p,Sound.ENTITY_ENDERMAN_TELEPORT,0.35f,1.4f);
            }
        }
        else menus.open(p,action);
        return true;
    }

    /** Existing landmark owners only. Signs, displays and unaffiliated entities never qualify. */
    public record StageRole(String key,String name,Mannequin body) {}
    public List<SkyDialogue.Portrait> portraits() {
        return Arrays.stream(SkyRole.values()).map(SkyRole::portrait).toList();
    }
    /** Resident book input. Identity, sight, travel rights and story selection still belong to SkyAgents. */
    public boolean converse(Player p,StageRole person,String words,boolean dialog) {
        if(!Bukkit.isPrimaryThread() || !ready || !isEnabled() || person==null
                || !visibleCast(p).contains(person)) return false;
        return agents.fromBook(p,person,words,dialog);
    }
    public void forgetService(Player p,String key) {
        if(Bukkit.isPrimaryThread() && ready && isEnabled() && p!=null && p.isOnline()
                && p==Bukkit.getPlayer(p.getUniqueId()) && Session.ready(p)) agents.forgetService(p,key);
    }
    public boolean hasTemporaryLoadout(Player p) {
        return ready && gear != null && gear.hasActiveSession(p);
    }

    public List<StageRole> visibleCast(Player p) {
        if(!Bukkit.isPrimaryThread() || !ready || !isEnabled() || p==null || !p.isOnline()
                || p.getWorld()!=sky || p.isDead() || !Session.ready(p) || !p.hasPermission("qideng.travel")
                || p.getGameMode()==GameMode.SPECTATOR) return List.of();
        var roles=new ArrayList<StageRole>();
        for(var entry:landmarks.cast.entrySet()) {
            var m=entry.getValue();
            if(!m.isValid() || m.getWorld()!=sky || !m.isTrackedBy(p) || !p.canSee(m)) continue;
            roles.add(new StageRole(entry.getKey().id,entry.getKey().name,m));
        }
        return List.copyOf(roles);
    }
    public LivingEntity nearestActor(Player p) {
        return ready?agents.nearest(p):null;
    }
    public void hear(Player p,LivingEntity speaker,String words) {
        if(speaker instanceof Mannequin npc && voiceTarget(p,npc)) agents.talk(p,npc,words,false,true);
    }
    boolean voiceTarget(Player p, LivingEntity speaker) {
        if(!Bukkit.isPrimaryThread() || !ready || !isEnabled() || !speaker.isValid()
                || visibleCast(p).stream().noneMatch(r->r.body()==speaker)) return false;
        var reg=Bukkit.getServicesManager().getRegistration(SkyNarrator.class);
        return reg!=null && reg.getPlugin()==Bukkit.getPluginManager().getPlugin("QidengSkyVoice")
            && reg.getPlugin().isEnabled() && reg.getProvider().addressed(p,speaker);
    }
    void say(Player p,LivingEntity speaker,String role,String words) {
        var service=Bukkit.getServicesManager().load(SkyNarrator.class);
        if(service!=null) service.say(p,speaker,role,words);
    }
    void narrate(Player p,LivingEntity speaker,String role,String words) {
        var service=Bukkit.getServicesManager().load(SkyNarrator.class);
        if(service!=null) service.converse(p,speaker,role,words);
    }

    boolean isInDuel(Player p) {
        return ready && duel != null && duel.isInDuel(p);
    }

    void openMenu(Player p,String action) {
        if(ready && menus!=null) menus.open(p,action);
    }

    void openBoard(Player p,String tab) {
        if(ready && social!=null) social.openBoard(p,tab);
    }

    void openBuild(Player p) {
        if(ready && social!=null) social.openBuildDialog(p);
    }

    @Override public List<String> onTabComplete(CommandSender s,Command c,String label,String[] args) {
        if(args.length==2 && args[0].equalsIgnoreCase("talk"))
            return Arrays.stream(SkyRole.values()).map(r->r.name).filter(n->n.startsWith(args[1])).toList();
        if(args.length==2 && args[0].equalsIgnoreCase("pack")) return List.of("preview","off");
        if(args.length==2 && args[0].equalsIgnoreCase("dummy")) return List.of("armor");
        if(args.length==2 && args[0].equalsIgnoreCase("forge")) return List.of("dialog");
        if(args.length==2 && args[0].equalsIgnoreCase("enhance")) return List.of("weapon","armor");
        if(args.length==2 && args[0].equalsIgnoreCase("recycle")) return List.of("confirm","cancel");
        if(args.length==2 && args[0].equalsIgnoreCase("build")) return List.of("share","import");
        if(args.length==2 && args[0].equalsIgnoreCase("board")) return List.of("elo","act1","act2");
        if(args.length==2 && args[0].equalsIgnoreCase("duel")) {
            List<String> opts=new ArrayList<>(List.of("accept","decline","leave"));
            if(ready && sky!=null) {
                for(Player on:sky.getPlayers()) {
                    if(!on.equals(s) && on.getName().toLowerCase(Locale.ROOT).startsWith(args[1].toLowerCase(Locale.ROOT))) {
                        opts.add(on.getName());
                    }
                }
            }
            return opts.stream().filter(o->o.toLowerCase(Locale.ROOT).startsWith(args[1].toLowerCase(Locale.ROOT))).toList();
        }
        if(args.length==2 && args[0].equalsIgnoreCase("spire")) return List.of("start","act2","bless");
        if(args.length==3 && args[0].equalsIgnoreCase("spire") && args[1].equalsIgnoreCase("start")) return List.of("act1","act2");
        if(args.length==3 && args[0].equalsIgnoreCase("spire") && args[1].equalsIgnoreCase("bless")) return List.of("edge","aegis","haste");
        return args.length==1 ? ACTIONS.stream().filter(a->a.startsWith(args[0])).toList() : List.of();
    }
}
