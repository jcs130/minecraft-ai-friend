package org.afuhome.worldvariety;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import com.olencounters.OlEncountersPlugin;
import com.olencounters.api.event.MeteorPreStartEvent;
import com.olencounters.event.MeteorType;
import com.olencounters.event.MeteorStartResult;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.Executor;
import java.io.File;
import java.nio.file.Files;
import java.nio.file.StandardCopyOption;
import java.util.*;
import java.util.concurrent.ThreadLocalRandom;
import net.citizensnpcs.api.CitizensAPI;
import net.citizensnpcs.api.npc.NPC;
import org.bukkit.*;
import org.bukkit.command.*;
import org.bukkit.configuration.file.YamlConfiguration;
import org.bukkit.entity.*;
import org.bukkit.event.*;
import org.bukkit.event.inventory.InventoryClickEvent;
import org.bukkit.event.entity.*;
import org.bukkit.plugin.java.JavaPlugin;
import org.mcmonkey.sentinel.SentinelTrait;

/** Integrates public encounter gameplay with AgentFriend protection checks. */
public final class WorldVarietyPlugin extends JavaPlugin implements Listener {
    private CommandExecutor previous, wrapper;
    private PluginCommand mycli;
    private YamlConfiguration state;
    private File stateFile;
    private EncounterTiming clock;
    private PatrolSession patrol;
    private PatrolSites hints;
    private NativePatrolSearch search;
    private boolean invalidHints;
    private final Executor main = task -> { if (isEnabled()) Bukkit.getScheduler().runTask(this, task); };

    @Override public void onEnable() {
        saveDefaultConfig();
        File catalogue = new File(getDataFolder(),"patrol-sites.yml");
        if (catalogue.exists()) {
            try {
                hints = PatrolSites.read(catalogue);
                getLogger().info("Patrol search hints loaded: " + hints.sites().size());
            } catch (Exception invalid) {
                invalidHints = true;
                getLogger().warning("Invalid patrol hints; automatic patrols paused");
            }
        }
        stateFile = new File(getDataFolder(), "state.yml");
        state = YamlConfiguration.loadConfiguration(stateFile);
        long now = System.currentTimeMillis();
        clock = new EncounterTiming(now, state.getLong("next-attempt", now+interval()),
                state.getInt("encounter-failures", 0));
        Bukkit.getPluginManager().registerEvents(this, this);
        mycli = Bukkit.getPluginCommand("mycli");
        if (mycli != null) {
            previous = mycli.getExecutor();
            wrapper = (sender, command, label, args) -> {
                if(sender instanceof Player player && args.length==2 && args[0].equalsIgnoreCase("world") && args[1].equalsIgnoreCase("npcs")) {
                    boolean result=previous.onCommand(sender,command,label,args);residents(player);return result;
                }
                if (sender instanceof Player player && args.length >= 2
                        && args[0].equalsIgnoreCase("world") && args[1].equalsIgnoreCase("events")) {
                    boolean json = args[args.length-1].equalsIgnoreCase("--json");
                    String action = args.length == 2 || (args.length == 3 && json) ? "status" : args[2].toLowerCase(Locale.ROOT);
                    if (action.equals("join") || action.equals("leave")) {
                        int length=args.length-(json?1:0);
                        String issue;
                        if (length<3 || length>4) issue="invalid_arguments";
                        else if (patrol==null) issue="no_encounter";
                        else if (length==4 && !patrol.id.equals(args[3])) issue="encounter_changed";
                        else if (player.getGameMode()==GameMode.SPECTATOR) issue="requires_live_player";
                        else if (action.equals("join")) issue=patrol.joinIssue(player);
                        else issue=patrol.member(player)?null:"not_joined";
                        if (issue==null && !(action.equals("join") ? patrol.join(player) : patrol.leave(player)))
                            issue="state_changed";
                        if (issue==null) player.sendMessage("§a"+(action.equals("join") ?
                                "已登记，靠近至 64 格迎战并造成伤害，清场时留在现场。" : "已退出野外遭遇。"));
                        else player.sendMessage("§e"+switch(issue) {
                            case "already_joined" -> "已经报名，靠近至 64 格迎战。";
                            case "outside_join_radius" -> "未到报名范围，先靠近到 "+patrol.joinRadius()+" 格以内。";
                            case "requires_live_player" -> "请让存活的生存角色到场参加。";
                            case "other_world" -> "遭遇在另一个世界，请先查看路线。";
                            case "not_joined" -> "你没有报名本场巡逻。";
                            default -> "这场巡逻不可用，请重新查看当前野外遭遇。";
                        });
                        if(json || player.getName().toLowerCase(Locale.ROOT).startsWith("ag_")) {
                            JsonObject receipt=new JsonObject();
                            receipt.addProperty("type","encounter_result");
                            receipt.addProperty("action",action);
                            receipt.addProperty("status",issue==null?"success":"denied");
                            if (issue!=null) receipt.addProperty("reason",issue);
                            if (patrol!=null) {
                                receipt.addProperty("id",patrol.id);
                                receipt.addProperty("joined",patrol.member(player));
                            }
                            receipt.addProperty("nextCommand","/mycli world events status");
                            player.sendMessage("MC_WORLD "+receipt);
                        }
                        return true;
                    }
                    if (Set.of("status", "list", "--help").contains(action)) {
                        // Bare events still includes village festivals. Explicit status
                        // and JSON requests receive exactly one MC_WORLD response.
                        if (args.length == 2) previous.onCommand(sender, command, label, args);
                        status(player, json); return true;
                    }
                }
                return previous.onCommand(sender, command, label, args);
            };
            mycli.setExecutor(wrapper);
        }
        Bukkit.getScheduler().runTaskLater(this, () -> {
            Bukkit.dispatchCommand(Bukkit.getConsoleSender(), "villagerlife recalculate");
            if (getConfig().getBoolean("guards.enabled")) ensureGuards();
        }, 200L);
        Bukkit.getScheduler().runTaskTimer(this, this::automatic, 1200L, 1200L);
        Bukkit.getScheduler().runTaskTimer(this, this::patrolTick, 20L, 20L);
    }

    private void residents(Player player) {
        JsonObject output=new JsonObject();output.addProperty("type","residents");output.addProperty("readOnly",true);
        JsonArray rows=new JsonArray();
        player.getWorld().getNearbyEntities(player.getLocation(),24,12,24).stream()
                .filter(e->e instanceof Villager v && v.hasAI() && !v.isInsideVehicle() && !v.hasMetadata("NPC") && !v.hasMetadata("shopkeeper"))
                .sorted(Comparator.comparingDouble(e->e.getLocation().distanceSquared(player.getLocation())))
                .limit(3).forEach(entity->{
                    Location at=entity.getLocation();JsonObject row=new JsonObject();row.addProperty("uuid",entity.getUniqueId().toString());row.addProperty("entityId",entity.getEntityId());
                    String name=entity.getCustomName()==null?"居民":entity.getCustomName();row.addProperty("name",name);row.addProperty("x",at.getX());row.addProperty("y",at.getY());row.addProperty("z",at.getZ());rows.add(row);
                    player.sendMessage("§a附近居民："+name+" §7("+at.getBlockX()+", "+at.getBlockY()+", "+at.getBlockZ()+")");
                });
        output.add("residents",rows);output.addProperty("interaction","空手潜行右键居民；收到问候后聊天输入。说再见结束。普通右键交易。");
        player.sendMessage("§e普通居民：空手普通右键交易；空手潜行右键聊天，可问近况、消息或方向，说再见结束。");
        if(player.getName().toLowerCase(Locale.ROOT).startsWith("ag_"))player.sendMessage("MC_WORLD "+output);
    }

    private OlEncountersPlugin ol() { return OlEncountersPlugin.getInstance(); }
    private long interval() { return Math.max(30, getConfig().getLong("automatic-encounters.interval-minutes", 50))*60_000L; }
    private void persist() throws Exception {
        getDataFolder().mkdirs();
        File tmp = new File(getDataFolder(), "state.yml.tmp"); state.save(tmp);
        Files.move(tmp.toPath(), stateFile.toPath(), StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE);
    }

    private boolean available(World world) {
        return isEnabled() && !invalidHints && patrol == null && world != null
                && Bukkit.getWorld(world.getUID()) == world && (hints==null || hints.applies(world))
                && getConfig().getBoolean("automatic-encounters.enabled")
                && world.getName().equals(getConfig().getString("automatic-encounters.world","world"))
                && world.getPlayers().stream().anyMatch(WorldVarietyPlugin::participant)
                && Bukkit.getTPS()[0] >= getConfig().getDouble("automatic-encounters.minimum-tps", 18)
                && (!ol().getConfigManager().isTpsGuardEnabled()
                || Bukkit.getTPS()[0] >= ol().getConfigManager().getMinimumAutoTps())
                && ol().getMeteorEventManager().getActiveEvents().isEmpty();
    }

    private static boolean participant(Player p) {
        return p.isOnline() && !p.isDead() && !p.hasMetadata("NPC") && p.getGameMode() == GameMode.SURVIVAL;
    }

    private void saveClock() throws Exception {
        state.set("next-attempt", clock.next());
        state.set("encounter-failures", clock.failures());
        persist();
    }

    private void automatic() {
        long now = System.currentTimeMillis();
        if (!clock.ready(now)) return;
        World w = Bukkit.getWorld(getConfig().getString("automatic-encounters.world","world"));
        if (!available(w)) return;
        List<String> profiles = getConfig().getStringList("automatic-encounters.profiles");
        if (profiles.isEmpty()) return;
        String profile = profiles.get(ThreadLocalRandom.current().nextInt(profiles.size()));
        long ticket = clock.begin(now, interval());
        if (ticket == 0) return;
        try { saveClock(); } catch (Exception error) {
            clock.finish(ticket, now, interval(), false);
            getLogger().warning("Encounter search skipped: cannot persist reservation");
            return;
        }
        try {
            if (!EncounterSite.reviewed(ol(), profile) || EncounterSite.history() == null) {
                finish(ticket, profile, "profile_or_protection_unavailable", null);
                return;
            }
            final List<PatrolSites.Site> candidates;
            if (hints!=null) {
                search = new NativePatrolSearch(ol(),w);
                var viewers = w.getPlayers().stream().filter(WorldVarietyPlugin::participant)
                        .map(Player::getLocation).toList();
                candidates = hints.ranked(viewers,ThreadLocalRandom.current()).stream()
                        .filter(search::inBounds).filter(s -> s.readyToProbe(w)).limit(search.limit).toList();
            } else candidates = List.of();
            attempt(ticket,w,profile,candidates,0)
                    .whenCompleteAsync((result,error) -> finish(ticket,profile,String.valueOf(result),error),main);
        } catch (ReflectiveOperationException | RuntimeException | LinkageError error) {
            finish(ticket, profile, "failed", error);
        }
    }

    private boolean stillReady(long ticket, World world, String profile) {
        return clock.owns(ticket) && (search == null || search.current())
                && available(world) && EncounterSite.reviewed(ol(),profile);
    }

    private CompletableFuture<MeteorStartResult> attempt(long ticket, World w, String profile,
                                                          List<PatrolSites.Site> points, int next) {
        if (!stillReady(ticket,w,profile)) return rejected("state_changed");
        if (search != null && next >= points.size())
            return CompletableFuture.completedFuture(MeteorStartResult.LOCATION_NOT_FOUND);
        var hint = search==null ? null : points.get(next);
        CompletableFuture<Optional<Location>> lookup;
        try {
            // On other servers without a local catalogue keep the public native finder.
            lookup = search==null ? ol().getLocationFinder().findSuitableLocationAsync(w,MeteorType.SMALL)
                    : search.test(hint,next+1).orTimeout(16,java.util.concurrent.TimeUnit.SECONDS);
        } catch (ReflectiveOperationException ex) {
            return CompletableFuture.failedFuture(ex);
        }
        return lookup.thenComposeAsync(pos -> {
            if (!stillReady(ticket,w,profile)) return rejected("state_changed");
            if (pos.isEmpty()) return CompletableFuture.completedFuture(MeteorStartResult.LOCATION_NOT_FOUND);
            Location point = pos.get().clone();
            if (point.getWorld()!=w || (hint!=null && (!search.inBounds(hint) || point.getBlockX()!=hint.x()
                    || point.getBlockZ()!=hint.z() || Math.abs(point.getBlockY()-hint.y())>1)))
                return rejected("surface_changed");
            String footprint = EncounterSite.generated(point);
            if (!EncounterSite.CLEAR.equals(footprint)) return rejected(footprint);
            var ledger = EncounterSite.history();
            return CompletableFuture.supplyAsync(() -> EncounterSite.placements(ledger,point),
                    task -> Bukkit.getScheduler().runTaskAsynchronously(this,task))
                    .thenComposeAsync(reason -> {
                        if (!stillReady(ticket,w,profile) || ledger==null || ledger!=EncounterSite.history())
                            return rejected("state_changed");
                        if (!EncounterSite.CLEAR.equals(reason)) return rejected(reason);
                        java.util.function.BooleanSupplier verify = () -> {
                            if (!stillReady(ticket,w,profile) || ledger!=EncounterSite.history()) return false;
                            try {
                                String live = EncounterSite.check(point,true);
                                if (!EncounterSite.CLEAR.equals(live)) { deny(live); return false; }
                                var definition = ol().getEncounterRegistry().get(profile);
                                if (!EncounterSite.eligible(definition,point)) { deny("profile_conditions"); return false; }
                                var offer = new PatrolSession(definition,point,System.currentTimeMillis());
                                ol().getLocationFinder().recordImpact(point);
                                patrol = offer;
                                offer.announce();
                                return true;
                            } catch (ReflectiveOperationException failure) {
                                deny("protection_unavailable"); return false;
                            }
                        };
                        var confirmed = hint==null ? CompletableFuture.completedFuture(verify.getAsBoolean())
                                : search.confirm(new NativePatrolSearch.SiteCheck(hint,verify));
                        return confirmed.thenApply(ok -> ok ? MeteorStartResult.STARTED : MeteorStartResult.CANCELLED);
                    },main);
        },main).thenComposeAsync(result -> {
            if (result==MeteorStartResult.STARTED || next+1>=points.size() || !stillReady(ticket,w,profile) || !search.mayTryNext())
                return CompletableFuture.completedFuture(result);
            getLogger().info("Patrol site rejected; checking candidate " + (next+2) + "/" + points.size());
            var delay = new CompletableFuture<Void>();
            Bukkit.getScheduler().runTaskLater(this,()->delay.complete(null),search.delayTicks);
            return delay.thenComposeAsync(v->attempt(ticket,w,profile,points,next+1),main);
        },main);
    }

    private MeteorStartResult deny(String reason) {
        getLogger().info("Encounter site denied: " + reason);
        return MeteorStartResult.CANCELLED;
    }

    private CompletableFuture<MeteorStartResult> rejected(String reason) {
        return CompletableFuture.completedFuture(deny(reason));
    }

    private void patrolTick() {
        if (patrol == null) return;
        try {
            if (!patrol.tick(System.currentTimeMillis())) patrol = null;
        } catch (Exception | LinkageError failure) {
            getLogger().warning("Patrol aborted: " + failure);
            patrol.close("encounter_unavailable");
            patrol = null;
        }
    }

    @EventHandler public void onQuit(org.bukkit.event.player.PlayerQuitEvent event) {
        if (patrol != null) patrol.leave(event.getPlayer());
    }

    @EventHandler(priority=EventPriority.HIGHEST,ignoreCancelled=true)
    public void target(EntityTargetLivingEntityEvent event) {
        if (patrol != null && patrol.owns(event.getEntity()) && event.getTarget()!=null
                && !patrol.mayFight(event.getTarget())) event.setCancelled(true);
    }

    @EventHandler(priority=EventPriority.HIGHEST,ignoreCancelled=true)
    public void damage(EntityDamageByEntityEvent event) {
        if (patrol == null) return;
        var source=event.getDamageSource().getCausingEntity();
        if (patrol.owns(source) && !patrol.mayFight(event.getEntity())) event.setCancelled(true);
        if (patrol.owns(event.getEntity()) && source instanceof Player && !patrol.mayFight(source)) event.setCancelled(true);
    }

    @EventHandler(priority=EventPriority.MONITOR,ignoreCancelled=true)
    public void fought(EntityDamageByEntityEvent event) {
        if (patrol != null && event.getFinalDamage() > 0)
            patrol.hit(event.getEntity(),event.getDamageSource().getCausingEntity());
    }

    @EventHandler(priority=EventPriority.MONITOR,ignoreCancelled=true)
    public void died(EntityDeathEvent event) {
        if (patrol != null) patrol.died(event.getEntity());
    }

    private void finish(long ticket, String profile, String result, Throwable error) {
        long now = System.currentTimeMillis();
        if (!clock.finish(ticket, now, interval(), patrol!=null || error == null && "STARTED".equals(result))) return;
        if (search!=null) {
            search.close();
            search = null;
        }
        try { saveClock(); } catch (Exception failure) {
            getLogger().warning("Encounter outcome retained in memory; disk still has the crash reservation");
        }
        getLogger().info("Encounter search " + profile + ": " + (error == null ? result : "failed"));
        if (error != null) {
            Throwable cause = error;
            while ((cause instanceof java.util.concurrent.CompletionException
                    || cause instanceof java.lang.reflect.InvocationTargetException) && cause.getCause()!=null)
                cause = cause.getCause();
            getLogger().warning("Encounter search failure: " + cause.getClass().getSimpleName());
        }
        getLogger().info("Next automatic encounter check in " + (clock.next()-now)/1000 + " seconds");
    }

    private void status(Player player, boolean json) {
        JsonObject output = new JsonObject(); output.addProperty("type", "encounters");
        output.addProperty("activityType","world_encounter");output.addProperty("activityLabel","野外遭遇");
        output.addProperty("status", "listed");output.addProperty("readOnly",true); JsonArray events = new JsonArray();
        if (patrol != null) events.add(patrol.describe(player));
        output.add("encounters", events);
        if (events.isEmpty()) output.addProperty("nextCommand","/mycli tasks list");
        else if (events.get(0).getAsJsonObject().get("canJoin").getAsBoolean())
            output.addProperty("nextCommand","/mycli world events join "+patrol.id);
        // An out-of-range player needs movement, not another read or failed join.
        else output.addProperty("nextAction",events.get(0).getAsJsonObject()
                .getAsJsonObject("navigation").get("step").getAsString());
        if (events.isEmpty()) player.sendMessage("§7当前没有野外遭遇。遗迹可单独挑战。");
        else player.sendMessage("§e到场后 /mycli world events join 参加，/mycli world events leave 退出。不会自动传送。");
        EncounterLead.append(player, output, patrol == null ? null : patrol.lead.profile);
        if (json || player.getName().toLowerCase(Locale.ROOT).startsWith("ag_")) player.sendMessage("MC_WORLD "+output);
    }

    @EventHandler(priority=EventPriority.MONITOR)
    public void worldMenu(InventoryClickEvent event) {
        // AgentFriend's world-menu button calls its handler directly, bypassing
        // Bukkit's command executor. Append the same read-only event view once.
        var holder=event.getView().getTopInventory().getHolder();
        if((event.getRawSlot()==11||event.getRawSlot()==12) && holder!=null
                && holder.getClass().getName().equals("org.afuhome.agentfriend.WorldLifeManager$MenuHolder")
                && event.getWhoClicked() instanceof Player player)
            Bukkit.getScheduler().runTask(this,()->{if(event.getRawSlot()==12)status(player,false);else residents(player);});
    }

    @EventHandler(priority=EventPriority.HIGHEST, ignoreCancelled=true)
    public void preStart(MeteorPreStartEvent event) {
        // Ol 1.7.0 and this FAWE adapter cannot safely capture/restore terrain
        // on Youer. Only use its read-only finder and profile registry.
        event.setCancelled(true);
    }

    private void ensureGuards() {
        for (Map<?, ?> entry : getConfig().getMapList("guards.locations")) {
            String id=String.valueOf(entry.get("id"));
            String saved=state.getString("guards."+id);
            if (saved != null) {
                if (CitizensAPI.getNPCRegistry().getByUniqueId(UUID.fromString(saved)) == null)
                    getLogger().warning("Saved guard missing, not duplicated: "+id);
                continue;
            }
            World world=Bukkit.getWorld(String.valueOf(entry.get("world"))); if(world==null) continue;
            Location at=new Location(world, ((Number)entry.get("x")).doubleValue(), ((Number)entry.get("y")).doubleValue(), ((Number)entry.get("z")).doubleValue());
            if (!at.clone().subtract(0,1,0).getBlock().getType().isSolid()
                    || !at.getBlock().isPassable() || !at.clone().add(0,1,0).getBlock().isPassable()
                    || !at.clone().add(0,2,0).getBlock().isPassable()) {
                getLogger().warning("Guard location obstructed, skipped: "+id); continue;
            }
            NPC npc=CitizensAPI.getNPCRegistry().createNPC(EntityType.IRON_GOLEM, String.valueOf(entry.get("name")));
            boolean committed=false;
            try {
            npc.data().setPersistent("world-variety-owner",id);
            SentinelTrait trait=npc.getOrAddTrait(SentinelTrait.class);
            trait.health=100; trait.damage=8; trait.range=16; trait.chaseRange=24;
            trait.fightback=false; trait.invincible=false; trait.protectFromIgnores=true; trait.respawnTime=12000;
            trait.allTargets.targets.add("MONSTERS"); trait.allIgnores.targets.add("PLAYERS"); trait.allIgnores.targets.add("NPCS");
            trait.allTargets.recalculateTargetsCache(); trait.allIgnores.recalculateTargetsCache();
            if (!npc.spawn(at)) continue;
            state.set("guards."+id, npc.getUniqueId().toString());
            persist(); committed=true;
            } catch (Exception | LinkageError error) {
                getLogger().warning("Guard installation stopped for "+id+": "+error.getClass().getSimpleName());
            } finally {
                if(!committed){npc.destroy();state.set("guards."+id,null);}
            }
        }
        Bukkit.dispatchCommand(Bukkit.getConsoleSender(), "citizens save");
    }

    @Override public boolean onCommand(CommandSender sender, Command command, String label, String[] args) {
        if(args.length==1 && args[0].equalsIgnoreCase("reload")){reloadConfig();int profiles=ol().getEncounterRegistry().reload();sender.sendMessage("§a世界内容配置已重新读取（"+profiles+"个遭遇方案）；已进行的遭遇沿用本场规则。");}
        var guards=state.getConfigurationSection("guards");
        sender.sendMessage("世界内容：遭遇="+(patrol==null ? 0 : 1)+"，守卫登记="+(guards==null ? 0 : guards.getKeys(false).size()));
        return true;
    }
    @Override public void onDisable() {
        if (search!=null) search.close();
        if (patrol != null) patrol.close("maintenance");
        if (mycli != null && mycli.getExecutor() == wrapper) mycli.setExecutor(previous);
    }
}
