package org.afuhome.agentvision;

import com.dwinovo.numen.api.entity.NumenPlayer;
import com.dwinovo.numen.scan.NearbyEntities;
import io.papermc.paper.event.player.PlayerTrackEntityEvent;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.logging.Level;
import org.afuhome.agentfriend.AgentVisionBridge;
import org.bukkit.Bukkit;
import org.bukkit.command.Command;
import org.bukkit.command.CommandSender;
import org.bukkit.craftbukkit.entity.CraftEntity;
import org.bukkit.craftbukkit.entity.CraftPlayer;
import org.bukkit.entity.Enemy;
import org.bukkit.entity.Entity;
import org.bukkit.entity.Item;
import org.bukkit.entity.LivingEntity;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.player.PlayerChangedWorldEvent;
import org.bukkit.event.player.PlayerGameModeChangeEvent;
import org.bukkit.event.player.PlayerJoinEvent;
import org.bukkit.event.player.PlayerQuitEvent;
import org.bukkit.plugin.ServicePriority;
import org.bukkit.plugin.java.JavaPlugin;
import org.bukkit.scheduler.BukkitTask;

/** Only world-entity visibility is filtered; the server retains normal gameplay and tab-list identity. */
public final class AgentVisionPlugin extends JavaPlugin implements Listener, AgentVisionBridge.Reveals {
    private static final double NEARBY_ENEMY_RANGE_SQUARED = 32 * 32;

    private static final class Target {
        final Entity entity;
        final OcclusionGrace occlusion;
        boolean hidden;
        long nextCheck;
        long revealUntil;
        Target(Entity entity) {
            this.entity = entity;
            occlusion = entity instanceof Enemy ? new OcclusionGrace() : null;
        }

        void clearOcclusion() {
            if (occlusion != null) occlusion.clear();
        }
    }

    private static final class Viewer {
        final Player player;
        final Map<UUID, Target> targets = new HashMap<>();
        final ArrayDeque<Target> pending = new ArrayDeque<>();
        Target approvedSpawn;
        int remainingVisits;
        Viewer(Player player) { this.player = player; }
        Target target(Entity entity) {
            Target target = targets.get(entity.getUniqueId());
            if (target == null || target.entity != entity) {
                target = new Target(entity);
                targets.put(entity.getUniqueId(), target);
                pending.addLast(target);
            }
            return target;
        }
    }

    private final Map<UUID, Viewer> viewers = new LinkedHashMap<>();
    private final ArrayDeque<Viewer> roundRobin = new ArrayDeque<>();
    private boolean running;
    private NativeTracking tracking;
    private BukkitTask tickTask;
    private double radiusSquared;
    private boolean nativeLivingTracking;
    private int interval, maxChecks, maxVisits;
    private long budgetNanos;
    private int budgetTick = Integer.MIN_VALUE, tickChecks, peakChecks;
    private long tickWorkNanos, totalWorkNanos, checks, hides, shows, deferrals, maxTickNanos, totalVisits;
    private int lastVisits, peakVisits;

    @Override public void onEnable() {
        saveDefaultConfig();
        nativeLivingTracking = getConfig().getBoolean("native-living-tracking", true);
        double radius = getConfig().getDouble("radius", 64);
        interval = getConfig().getInt("check-interval-ticks", 4);
        maxChecks = getConfig().getInt("max-checks-per-tick", 128);
        maxVisits = getConfig().getInt("max-visits-per-tick", 512);
        long micros = getConfig().getLong("time-budget-micros", 2000);
        if (radius < 16 || radius > 128 || interval < 1 || interval > 20 || maxChecks < 1
                || maxChecks > 1024 || maxVisits < maxChecks || maxVisits > 4096 || micros < 100 || micros > 10000)
            throw new IllegalArgumentException("AgentVision budget configuration outside documented bounds");
        radiusSquared = radius * radius;
        budgetNanos = micros * 1000;
        // Fail before installing any filter if the shared Numen implementation is incompatible.
        NearbyEntities.work();
        tracking = new NativeTracking();
        running = true;
        Bukkit.getPluginManager().registerEvents(this, this);
        Bukkit.getServicesManager().register(AgentVisionBridge.Reveals.class, this, this, ServicePriority.Normal);
        tickTask = Bukkit.getScheduler().runTaskTimer(this, this::tickSafely, 1, 1);
        Bukkit.getOnlinePlayers().forEach(this::ensureViewer);
        Command command = new Command("agentvision") {
            @Override public boolean execute(CommandSender sender, String label, String[] args) {
                if (!sender.hasPermission("agentvision.admin")) {
                    sender.sendMessage("[提示] 此项为管理员诊断。玩法帮助：/mycli --help");
                    return true;
                }
                if (args.length != 1 || !args[0].equals("status")) {
                    sender.sendMessage("[提示] 查询可见性预算与计数。命令：/agentvision status");
                    return true;
                }
                var work = NearbyEntities.work();
                long targets = viewers.values().stream().mapToLong(v -> v.targets.size()).sum();
                sender.sendMessage("MC_VISION {\"enabled\":" + running + ",\"viewers\":" + viewers.size()
                        + ",\"nativeLivingTracking\":" + nativeLivingTracking
                        + ",\"platform\":\"" + tracking.platform() + "\",\"queuedViewers\":" + roundRobin.size()
                        + ",\"targets\":" + targets + ",\"checks\":" + checks + ",\"hides\":" + hides
                        + ",\"shows\":" + shows + ",\"deferred\":" + deferrals
                        + ",\"maxTickMicros\":" + maxTickNanos / 1000 + ",\"maxChecks\":" + maxChecks
                        + ",\"peakChecks\":" + peakChecks
                        + ",\"tick\":" + Bukkit.getCurrentTick() + ",\"visits\":" + totalVisits
                        + ",\"lastVisits\":" + lastVisits + ",\"peakVisits\":" + peakVisits
                        + ",\"workNanos\":" + totalWorkNanos
                        + ",\"budgetMicros\":" + budgetNanos / 1000 + ",\"nativeQueries\":" + work.queries()
                        + ",\"worldRays\":" + work.worldRays() + ",\"shapeSkips\":" + work.shapeSkips()
                        + ",\"hintHits\":" + work.hintHits() + ",\"hintReads\":" + work.hintReads()
                        + ",\"hintEntries\":" + work.hintEntries() + "}");
                return true;
            }
        };
        command.setPermission("agentvision.admin");
        if (!getServer().getCommandMap().register("qiandengji", command))
            throw new IllegalStateException("agentvision command already registered");
        getLogger().info("Shared ordinary vision enabled; radius=" + radius + ", budget=" + micros + "us/tick");
    }

    private boolean managed(Player player) {
        // Server-side Numen bodies use this same predicate internally and have no network client to filter.
        return running && player.isOnline() && !(((CraftPlayer) player).getHandle() instanceof NumenPlayer)
                && AgentVisionBridge.managed(player);
    }

    private Viewer ensureViewer(Player player) {
        if (!managed(player)) return null;
        return viewers.computeIfAbsent(player.getUniqueId(), id -> {
            Viewer viewer = new Viewer(player);
            roundRobin.addLast(viewer);
            return viewer;
        });
    }

    private static boolean ordinary(Entity target) {
        // Private displays, particles and skill guide markers retain the publishing plugin's visibility.
        return target.isVisibleByDefault() && (target instanceof LivingEntity || target instanceof Item);
    }

    // Bukkit player facades include Citizens avatars. Use the underlying Mob type
    // for modded bodies whose CraftBukkit wrapper may only expose LivingEntity.
    private boolean nativeLiving(Entity target) {
        return nativeLivingTracking && (target instanceof Player
                || ((CraftEntity) target).getHandle() instanceof net.minecraft.world.entity.Mob);
    }

    @EventHandler(priority = EventPriority.HIGHEST, ignoreCancelled = true)
    public void onTrack(PlayerTrackEntityEvent event) {
        Viewer viewer = ensureViewer(event.getPlayer());
        Entity entity = event.getEntity();
        if (viewer == null || entity == viewer.player || !ordinary(entity)) return;
        Target target = viewer.target(entity);
        if (viewer.approvedSpawn == target) return; // Same synchronous result, no duplicate ray work on showEntity.
        // A native re-pairing is a new delivery. An old visible decision must
        // not let a now-occluded enemy spawn after leaving native tracking.
        boolean checkNewPair = target.occlusion != null && target.occlusion.seen();
        target.clearOcclusion();
        // A rejected spatial pairing can be retried by Paper every tick. Reuse
        // this filter's current decision instead of treating budget deferral as
        // a new hide of an already-visible player.
        // No ray is needed for a native pair. A spent ray budget must not
        // manufacture a hide, or let an earlier visible decision mask invisibility.
        boolean direct = nativeLiving(entity);
        if (!direct && !checkNewPair && target.nextCheck > Bukkit.getCurrentTick()) {
            if (target.hidden) { event.setCancelled(true); forgetCancelledPair(viewer, target); }
            return;
        }
        boolean visible;
        if (target.revealUntil > System.currentTimeMillis()) visible = true;
        else if (direct || reserve()) visible = visible(viewer, target, false);
        else { deferrals++; visible = false; }
        target.nextCheck = Bukkit.getCurrentTick() + interval;
        if (!visible) {
            event.setCancelled(true);
            forgetCancelledPair(viewer, target);
            hide(viewer, target);
        }
    }

    private void forgetCancelledPair(Viewer viewer, Target target) {
        if (!(target.entity instanceof Player)) return;
        // Paper 1.21.1 adds seenBy BEFORE firing the cancellable track event,
        // and does not roll it back after cancellation. No spawn was sent for
        // this pairing: remove only that bookkeeping entry, without a destroy
        // or tab-list packet. Otherwise a later reveal cannot pair the player.
        tracking.forgetCancelledPair(viewer.player, target.entity);
    }

    private boolean visible(Viewer viewer, Target target, boolean allowRetention) {
        long start = System.nanoTime();
        try {
            var observer = ((CraftPlayer) viewer.player).getHandle();
            var entity = ((CraftEntity) target.entity).getHandle();
            double distance = observer.distanceToSqr(entity);
            if (entity.level() != observer.level() || distance > radiusSquared) {
                target.clearOcclusion();
                return false;
            }
            if (nativeLiving(target.entity)) {
                // Pairing, range, world, private entities and other plugins'
                // visibility still apply. Only the terrain ray is omitted.
                return !entity.isSpectator() && !entity.isInvisible() && !entity.isInvisibleTo(observer);
            }
            boolean sight = NearbyEntities.visibleTo(observer, entity);
            if (target.occlusion == null) return sight;

            // Keep the shared sight test, including eye and partial-body
            // samples. Only its short-lived geometric failure can be delayed.
            boolean nearby = distance <= NEARBY_ENEMY_RANGE_SQUARED && entity.isAlive() && observer.isAlive()
                    && !entity.isInvisible() && !entity.isInvisibleTo(observer);
            if (sight) {
                target.occlusion.markVisible(nearby);
                return true;
            }
            if (allowRetention && nearby && !target.hidden && target.occlusion.seen()
                    && viewer.player.canSee(target.entity) && tracking.paired(viewer.player, target.entity)) {
                return target.occlusion.retain(System.nanoTime());
            }
            target.clearOcclusion();
            return false;
        } finally {
            long duration = System.nanoTime() - start;
            tickWorkNanos += duration;
            totalWorkNanos += duration;
        }
    }

    private boolean reserve() {
        int tick = Bukkit.getCurrentTick();
        if (budgetTick != tick) {
            budgetTick = tick;
            tickChecks = 0;
            tickWorkNanos = 0;
        }
        if (tickChecks >= maxChecks || (tickChecks > 0 && tickWorkNanos >= budgetNanos)) return false;
        tickChecks++;
        peakChecks = Math.max(peakChecks, tickChecks);
        checks++;
        return true;
    }

    private void tickSafely() {
        try { tick(); }
        catch (RuntimeException | LinkageError failure) {
            running = false;
            if (tickTask != null) tickTask.cancel();
            getLogger().log(Level.SEVERE, "Entity visibility update stopped; existing decisions retained. Repair AgentVision before resuming.", failure);
        }
    }

    private void tick() {
        long start = System.nanoTime();
        int visits = 0;
        int remaining = 0, idle = 0;
        for (Viewer viewer : viewers.values()) {
            viewer.remainingVisits = viewer.pending.size();
            remaining += viewer.remainingVisits;
        }
        // Snapshot one pass. A small, not-yet-due queue must not spin all 512 visit slots every tick.
        while (remaining > 0 && !roundRobin.isEmpty() && visits < maxVisits) {
            Viewer viewer = roundRobin.removeFirst();
            if (viewers.get(viewer.player.getUniqueId()) != viewer) continue;
            if (!managed(viewer.player)) {
                remaining -= viewer.remainingVisits;
                removeViewer(viewer, true);
                continue;
            }
            roundRobin.addLast(viewer);
            // Paper temporarily detaches the chunk loader during death/respawn
            // and world transfer while Bukkit still reports the player online.
            // Keep the queue and visibility decisions until the stream resumes;
            // CraftPlayer.isChunkSent dereferences this nullable loader.
            if (!tracking.streamReady(viewer.player)) {
                remaining -= viewer.remainingVisits;
                viewer.remainingVisits = 0;
                deferrals++;
                continue;
            }
            if (viewer.remainingVisits == 0 || viewer.pending.isEmpty()) {
                if (++idle >= roundRobin.size()) break;
                continue;
            }
            idle = 0;
            viewer.remainingVisits--;
            remaining--;
            visits++;
            Target target = viewer.pending.removeFirst();
            if (viewer.targets.get(target.entity.getUniqueId()) != target) continue;
            if (!target.entity.isValid() || !ordinary(target.entity)
                    || target.entity.getWorld() != viewer.player.getWorld()
                    || !tracking.chunkSent(viewer.player, target.entity)) {
                viewer.targets.remove(target.entity.getUniqueId());
                restore(viewer, target);
                continue;
            }
            viewer.pending.addLast(target);
            if (Bukkit.getCurrentTick() < target.nextCheck) continue;
            if (!reserve()) { deferrals++; break; }
            boolean visible = target.revealUntil > System.currentTimeMillis();
            if (visible) target.clearOcclusion(); // A paid outline is separate visibility evidence.
            else visible = visible(viewer, target, true);
            boolean checkingOcclusion = target.occlusion != null && target.occlusion.pending();
            target.nextCheck = Bukkit.getCurrentTick() + (checkingOcclusion ? 1 : interval);
            if (visible) restore(viewer, target); else hide(viewer, target);
        }
        lastVisits = visits;
        totalVisits += visits;
        peakVisits = Math.max(peakVisits, visits);
        maxTickNanos = Math.max(maxTickNanos, System.nanoTime() - start);
    }

    private void hide(Viewer viewer, Target target) {
        if (target.hidden) return;
        target.hidden = true;
        if (!viewer.player.isOnline() || target.entity == null || !target.entity.isValid() || target.entity.isDead()) return;
        try {
            if (target.entity instanceof Player) {
                // CraftPlayer.hideEntity also removes a player from the tab list.
                // Spatial visibility must only remove the entity pairing; onTrack
                // prevents Paper from pairing it again while the target is hidden.
                tracking.hidePlayer(viewer.player, (Player) target.entity);
            } else viewer.player.hideEntity(this, target.entity);
            hides++;
        } catch (RuntimeException ignored) { }
    }

    private void restore(Viewer viewer, Target target) {
        if (!target.hidden) return;
        target.hidden = false;
        if (!viewer.player.isOnline() || target.entity == null || !target.entity.isValid() || target.entity.isDead()) return;
        if (viewer.player.getWorld() != target.entity.getWorld()) return;
        viewer.approvedSpawn = target;
        try {
            if (target.entity instanceof Player other) {
                tracking.restorePlayer(viewer.player, other);
            } else viewer.player.showEntity(this, target.entity);
            shows++;
        } catch (RuntimeException ignored) { }
        finally { viewer.approvedSpawn = null; }
    }

    private void removeViewer(Viewer viewer, boolean restore) {
        viewers.remove(viewer.player.getUniqueId());
        roundRobin.remove(viewer); // Empty queues no longer spin, so release disconnected viewers here.
        if (restore) for (Target target : viewer.targets.values()) restore(viewer, target);
        viewer.targets.clear();
        viewer.pending.clear();
    }

    @Override public void senseOutline(Player player, Entity entity, boolean active) {
        Viewer viewer = ensureViewer(player);
        if (viewer == null || !ordinary(entity) || player.getWorld() != entity.getWorld()) return;
        Target target = viewer.target(entity);
        // Only a server-side paid spell invokes this service. Renewed every 10 ticks, revoked on spell end.
        target.clearOcclusion();
        target.revealUntil = active ? System.currentTimeMillis() + 1500 : 0;
        if (active) restore(viewer, target);
        else target.nextCheck = 0; // Recheck under the shared budget; ending 64 outlines must not run 64 extra rays here.
    }

    @EventHandler public void onJoin(PlayerJoinEvent event) { ensureViewer(event.getPlayer()); }
    @EventHandler public void onMode(PlayerGameModeChangeEvent event) {
        Bukkit.getScheduler().runTask(this, () -> refreshViewer(event.getPlayer()));
    }
    @EventHandler public void onWorld(PlayerChangedWorldEvent event) { refreshViewer(event.getPlayer()); }
    private void refreshViewer(Player player) {
        Viewer viewer = viewers.get(player.getUniqueId());
        if (viewer != null) removeViewer(viewer, true);
        ensureViewer(player);
    }
    @EventHandler public void onQuit(PlayerQuitEvent event) {
        Player player = event.getPlayer();
        Viewer leaving = viewers.get(player.getUniqueId());
        if (leaving != null) removeViewer(leaving, false);
        for (Viewer viewer : new ArrayList<>(viewers.values())) {
            // Player spatial hiding never sets Bukkit's hidden-UUID state.
            // Nothing needs restoring on genuine exit; spawning it again here
            // would briefly expose an occluded player just before logout.
            viewer.targets.remove(player.getUniqueId());
        }
    }

    @Override public void onDisable() {
        running = false;
        if (tickTask != null) tickTask.cancel();
        Bukkit.getServicesManager().unregisterAll(this);
        for (Viewer viewer : new ArrayList<>(viewers.values())) removeViewer(viewer, true);
        roundRobin.clear();
    }
}
