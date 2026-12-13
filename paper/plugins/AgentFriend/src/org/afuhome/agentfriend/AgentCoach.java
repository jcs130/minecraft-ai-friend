package org.afuhome.agentfriend;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import java.util.HashMap;
import java.util.Map;
import java.util.UUID;
import org.bukkit.Bukkit;
import org.bukkit.GameMode;
import org.bukkit.NamespacedKey;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.entity.PlayerDeathEvent;
import org.bukkit.event.entity.EntityDamageEvent;
import org.bukkit.event.entity.EntityDamageByEntityEvent;
import org.bukkit.event.inventory.InventoryClickEvent;
import org.bukkit.event.player.PlayerCommandPreprocessEvent;
import org.bukkit.event.player.PlayerInteractEvent;
import org.bukkit.event.player.PlayerJoinEvent;
import org.bukkit.event.player.PlayerMoveEvent;
import org.bukkit.event.player.PlayerQuitEvent;
import org.bukkit.event.player.PlayerRespawnEvent;
import org.bukkit.persistence.PersistentDataType;
import org.bukkit.scheduler.BukkitTask;

/** Personal, low-frequency hints. No movement, inventory or skill action is performed. */
final class AgentCoach implements Listener {
    private static final long ADVENTURE_POLL_MS = 60_000L;
    private static final long ACTIVE_WINDOW_MS = 120_000L;
    private static final long MEMORY_WINDOW_MS = 5 * 60_000L;
    private static final long MEMORY_DELAY_MS = 15_000L;

    private static final class Session {
        final long joinedAt;
        long lastActivity;
        long lastMycli;
        boolean idleSent;
        boolean unusedSent;
        long quietUntil;
        long nextAdventureCheck;
        long adventureFinishedAt;
        String adventureOccasion;
        Session(long now) { joinedAt = now; lastActivity = now; lastMycli = now; }
    }

    private final AgentFriendPlugin plugin;
    private final Map<UUID, Session> sessions = new HashMap<>();
    private final Map<UUID, org.bukkit.Location> lastDeathLocations = new HashMap<>();
    private final NamespacedKey enabledKey;
    private final NamespacedKey deathStartKey;
    private final NamespacedKey deathCountKey;
    private final NamespacedKey pendingDeathKey;
    private final NamespacedKey lastHintKey;
    private final NamespacedKey adventureIndexKey;
    private final NamespacedKey lastAdventureKey;
    private BukkitTask timer;
    private final OnboardingGuide onboarding;

    AgentCoach(AgentFriendPlugin plugin) {
        this.plugin = plugin;
        enabledKey = new NamespacedKey(plugin, "coach_enabled");
        deathStartKey = new NamespacedKey(plugin, "coach_death_start");
        deathCountKey = new NamespacedKey(plugin, "coach_death_count");
        pendingDeathKey = new NamespacedKey(plugin, "coach_pending_death");
        lastHintKey = new NamespacedKey(plugin, "coach_last_hint");
        adventureIndexKey = new NamespacedKey(plugin, "coach_adventure_index");
        lastAdventureKey = new NamespacedKey(plugin, "coach_last_adventure");
        onboarding = new OnboardingGuide(plugin);
    }

    JsonObject releaseNotice() { return onboarding.releaseNotice(); }

    void start() {
        Bukkit.getPluginManager().registerEvents(this, plugin);
        long now = System.currentTimeMillis();
        for (Player player : Bukkit.getOnlinePlayers()) { sessions.put(player.getUniqueId(), new Session(now)); onboarding.joined(player); }
        timer = Bukkit.getScheduler().runTaskTimer(plugin, this::tick, 20L, 20L);
    }

    void stop() {
        if (timer != null) timer.cancel();
        sessions.clear();
        onboarding.stop();
    }

    private long seconds(String key, long fallback) {
        return Math.max(1L, plugin.getConfig().getLong("coach." + key, fallback)) * 1000L;
    }

    private int deathThreshold() {
        return Math.max(2, plugin.getConfig().getInt("coach.death-threshold", 3));
    }

    private Session session(Player player) {
        return sessions.computeIfAbsent(player.getUniqueId(), unused -> new Session(System.currentTimeMillis()));
    }

    private boolean enabled(Player player) {
        if (plugin.isObserver(player) || !plugin.getConfig().getBoolean("coach.enabled", true))
            return false;
        Byte choice = player.getPersistentDataContainer().get(enabledKey, PersistentDataType.BYTE);
        if (choice != null) return choice != 0;
        boolean bedrock = Bukkit.getPluginManager().isPluginEnabled("floodgate")
                && plugin.floodgatePlayer(player.getUniqueId());
        return plugin.getConfig().getBoolean(bedrock ? "coach.default-bedrock" : "coach.default-java", !bedrock);
    }

    private void activity(Player player) {
        Session state = session(player);
        state.lastActivity = System.currentTimeMillis();
        state.idleSent = false;
    }

    void mycliUsed(Player player) {
        activity(player);
        Session state = session(player);
        state.lastMycli = System.currentTimeMillis();
        state.unusedSent = false;
    }

    void command(Player player, String[] args) {
        if (args.length == 3 && args[2].equals("--json") && java.util.Set.of("next", "guide").contains(args[1])) {
            onboarding.jsonGuide(player, args[1].equals("guide")); return;
        }
        if(args.length==3 && args[1].equalsIgnoreCase("practice") && args[2].equalsIgnoreCase("status")) {
            if(!plugin.featureTutorials().enrolled(player)) {commandError(player,"NOT_ENROLLED");return;}
            // This explicit practice action retains its historical MC_STATUS receipt.
            plugin.communication().state(player,true);plugin.featureTutorials().note(player,"cli_status");return;
        }
        if (args.length > 2) { commandError(player, "INVALID_ARGUMENT"); return; }
        String action = args.length > 1 ? args[1].toLowerCase(java.util.Locale.ROOT) : "status";
        switch (action) {
            case "status" -> status(player);
            case "next" -> onboarding.guide(player, false);
            case "guide" -> onboarding.guide(player, true);
            case "lessons" -> plugin.featureTutorials().show(player);
            case "enroll" -> plugin.featureTutorials().enroll(player);
            case "cancel" -> plugin.featureTutorials().cancel(player);
            case "menu" -> onboarding.menu(player);
            case "later" -> { onboarding.pause(player); status(player); }
            case "on", "off" -> {
                boolean on = action.equals("on");
                if (on && plugin.isObserver(player)) {
                    commandError(player, "SPECTATOR"); return;
                }
                player.getPersistentDataContainer().set(enabledKey, PersistentDataType.BYTE, (byte) (on ? 1 : 0));
                if (on) onboarding.resume(player);
                player.getPersistentDataContainer().remove(pendingDeathKey);
                player.getPersistentDataContainer().remove(deathCountKey);
                player.getPersistentDataContainer().remove(deathStartKey);
                Session state = session(player);
                state.lastActivity = System.currentTimeMillis();
                state.lastMycli = state.lastActivity;
                state.idleSent = false;
                state.unusedSent = false;
                status(player);
            }
            default -> commandError(player, "UNKNOWN_ACTION");
        }
    }

    private void commandError(Player player, String code) {
        JsonObject error = new JsonObject();
        error.addProperty("schemaVersion", 1);
        error.addProperty("code", code);
        error.addProperty("usage", "/mycli coach status|next|guide|lessons|enroll|cancel|menu|later|on|off；/mycli coach practice status");
        error.addProperty("nextCommand",code.equals("NOT_ENROLLED")?"/mycli coach enroll":"/mycli help coach");
        error.addProperty("retryable",false);error.addProperty("errorCode",code);
        player.sendMessage("MC_COACH_ERROR " + error);
    }

    private void status(Player player) {
        JsonObject result = new JsonObject();
        result.addProperty("schemaVersion", 1);
        result.addProperty("type", "status");
        result.addProperty("enabled", enabled(player));
        result.addProperty("deathThreshold", deathThreshold());
        result.addProperty("deathWindowSeconds", seconds("death-window-seconds", 1800) / 1000);
        result.addProperty("idleSeconds", seconds("idle-seconds", 900) / 1000);
        result.addProperty("unusedSeconds", seconds("unused-seconds", 2700) / 1000);
        result.addProperty("cooldownSeconds", seconds("cooldown-seconds", 1800) / 1000);
        result.add("onboarding", onboarding.state(player));
        player.sendMessage("MC_COACH " + result);
    }

    private int deaths(Player player, long now) {
        Long start = player.getPersistentDataContainer().get(deathStartKey, PersistentDataType.LONG);
        if (start == null || now - start > seconds("death-window-seconds", 1800)) return 0;
        return player.getPersistentDataContainer().getOrDefault(deathCountKey, PersistentDataType.INTEGER, 0);
    }

    @EventHandler public void onJoin(PlayerJoinEvent event) {
        sessions.put(event.getPlayer().getUniqueId(), new Session(System.currentTimeMillis()));
        onboarding.joined(event.getPlayer());
    }

    @EventHandler public void onQuit(PlayerQuitEvent event) {
        sessions.remove(event.getPlayer().getUniqueId());
        onboarding.forget(event.getPlayer());
    }
    void guide(Player p, boolean full) { onboarding.guide(p, full); }
    JsonObject entryState(Player p) { return onboarding.state(p); }
    void menu(Player p) { onboarding.menu(p); }
    void admin(org.bukkit.command.CommandSender sender, String[] args) { onboarding.admin(sender, args); }
    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void onDamage(EntityDamageEvent event) {
        long until = System.currentTimeMillis() + onboarding.quietMillis();
        if (event.getEntity() instanceof Player p) session(p).quietUntil = until;
        if (event instanceof EntityDamageByEntityEvent attack) {
            if (attack.getDamager() instanceof Player p) session(p).quietUntil = until;
            else if (attack.getDamager() instanceof org.bukkit.entity.Projectile shot && shot.getShooter() instanceof Player p) session(p).quietUntil = until;
        }
    }

    @EventHandler(priority = EventPriority.MONITOR) public void onDeath(PlayerDeathEvent event) {
        Player player = event.getEntity();
        if (!plugin.isObserver(player) && player.getLocation().getWorld() != null) {
            lastDeathLocations.put(player.getUniqueId(), player.getLocation().clone());
        }
        if (!enabled(player)) return;
        long now = System.currentTimeMillis();
        int count = deaths(player, now);
        if (count == 0) player.getPersistentDataContainer().set(deathStartKey, PersistentDataType.LONG, now);
        count++;
        player.getPersistentDataContainer().set(deathCountKey, PersistentDataType.INTEGER, count);
        if (count >= deathThreshold())
            player.getPersistentDataContainer().set(pendingDeathKey, PersistentDataType.BYTE, (byte) 1);
    }

    @EventHandler public void onRespawn(PlayerRespawnEvent event) {
        Player player = event.getPlayer();
        boolean deathRespawn = event.getRespawnReason() == PlayerRespawnEvent.RespawnReason.DEATH
                && !plugin.isObserver(player) && !plugin.isDowned(player);
        boolean bedOrAnchor = event.isBedSpawn() || event.isAnchorSpawn();
        org.bukkit.Location deathLoc = deathRespawn ? lastDeathLocations.remove(player.getUniqueId()) : null;
        Bukkit.getScheduler().runTaskLater(plugin, () -> {
            if (!player.isOnline()) return;
            activity(player);
            if (!deathRespawn || player.getWorld() == null) return;
            org.bukkit.Location at = player.getLocation();
            boolean farFromCity = "world".equals(at.getWorld().getName())
                    && (Math.pow(at.getX() + 543.5, 2) + Math.pow(at.getZ() + 439.5, 2) > 150.0 * 150.0);
            boolean farFromDeath = deathLoc != null && (deathLoc.getWorld() == null
                    || !deathLoc.getWorld().equals(at.getWorld())
                    || deathLoc.distanceSquared(at) > 120.0 * 120.0);
            if (farFromCity || farFromDeath) {
                String where = bedOrAnchor ? "重生点" : "千灯新村营地";
                String deathNote = "";
                if (deathLoc != null && deathLoc.getWorld() != null) {
                    int dist = deathLoc.getWorld().equals(at.getWorld()) ? (int) Math.round(deathLoc.distance(at)) : -1;
                    deathNote = dist > 0
                            ? "（距阵亡点约 " + dist + " 格，背包与装备已保留）"
                            : "（跨世界阵亡，背包与装备已保留）";
                }
                player.sendMessage("§e[回城指引] 你已在" + where + "重生" + deathNote
                        + "。快速返回：千灯主城 /mycli goto village、试炼塔 /mycli goto arena、归乡 /mycli cast home，或使用广场公共传送牌。");
            }
        }, 20L);
    }

    @EventHandler(ignoreCancelled = true) public void onMove(PlayerMoveEvent event) {
        if (event.getTo() == null || event.getFrom().getBlockX() == event.getTo().getBlockX()
                && event.getFrom().getBlockY() == event.getTo().getBlockY()
                && event.getFrom().getBlockZ() == event.getTo().getBlockZ()
                && event.getFrom().getWorld() == event.getTo().getWorld()) return;
        activity(event.getPlayer());
    }

    @EventHandler(ignoreCancelled = true) public void onInteract(PlayerInteractEvent event) {
        activity(event.getPlayer());
    }

    @EventHandler(ignoreCancelled = true) public void onInventory(InventoryClickEvent event) {
        if (event.getWhoClicked() instanceof Player player) activity(player);
    }

    @EventHandler(ignoreCancelled = true) public void onOtherCommand(PlayerCommandPreprocessEvent event) {
        activity(event.getPlayer());
    }

    private void tick() {
        long now = System.currentTimeMillis();
        for (Player player : Bukkit.getOnlinePlayers()) {
            if (!player.isOnline() || player.isDead() || plugin.isDowned(player)) continue;
            Session state = session(player);
            // One private persisted release notice is independent of optional idle coaching.
            if(onboarding.pollRelease(player,now,state.quietUntil))continue;
            if(!enabled(player))continue;
            if (now < state.quietUntil || onboarding.paused(player, now)
                    || plugin.dungeonParticipant(player) || plugin.pvpParticipant(player)) continue;
            if (player.getPersistentDataContainer().has(pendingDeathKey, PersistentDataType.BYTE)) {
                if (deaths(player, now) == 0) player.getPersistentDataContainer().remove(pendingDeathKey);
                else if (send(player, now, "deaths", deaths(player, now),
                        "连续死亡后先检查状态和可用技能；必要时回出生村整理装备。",
                        "/mycli status", plugin.nativeRpg().selected()?"/mycli skills list":"/mycli spells explain selfheal", "/mycli goto village")) {
                    player.getPersistentDataContainer().remove(pendingDeathKey);
                    state.idleSent = true;
                    state.unusedSent = true;
                }
                continue;
            }
            if (onboarding.poll(player, now, state.quietUntil)) continue;
            if (pollGathering(player, state, now)) continue;
            if (pollAdventure(player, state, now)) continue;
            if (!state.idleSent && now - state.lastActivity >= seconds("idle-seconds", 900)) {
                if (send(player, now, "idle", 0,
                        "停留较久，可以查看世界能力和下一步路线。",
                        "/mycli list", "/mycli guide start", "/mycli waypoint"))
                    state.idleSent = true;
                continue;
            }
            if (!state.idleSent && !state.unusedSent
                    && now - state.lastMycli >= seconds("unused-seconds", 2700)
                    && now - state.lastActivity < Math.min(seconds("idle-seconds", 900), 120_000L)) {
                if (send(player, now, "mycli_unused", 0,
                        "已游玩一段时间；可先列出命令和法术，再查看单项用法。",
                        "/mycli list", "/mycli spells list", "/mycli spells explain <ID>"))
                    state.unusedSent = true;
            }
        }
    }

    private boolean send(Player player, long now, String reason, int count, String message, String... commands) {
        if (!hintGapReady(player, now)) return false;
        if (plugin.isHumanPlayer(player)) {
            player.sendMessage("§6[千灯指引] §f" + message);
            player.sendMessage(net.kyori.adventure.text.Component.text("[打开冒险大厅]", net.kyori.adventure.text.format.NamedTextColor.GOLD)
                    .clickEvent(net.kyori.adventure.text.event.ClickEvent.runCommand("/mycli menu")));
            hintDelivered(player, now);
            return true;
        }
        JsonObject result = new JsonObject();
        result.addProperty("schemaVersion", 1);
        result.addProperty("type", "reminder");
        result.addProperty("reason", reason);
        if (count > 0) result.addProperty("deaths", count);
        result.addProperty("message", message);
        JsonArray options = new JsonArray();
        for (String command : commands) options.add(command);
        result.add("commands", options);
        player.sendMessage("MC_COACH " + result);
        hintDelivered(player, now);
        return true;
    }

    private boolean hintGapReady(Player player, long now) {
        long last = player.getPersistentDataContainer().getOrDefault(lastHintKey, PersistentDataType.LONG, 0L);
        return now - last >= seconds("cooldown-seconds", 1800) && onboarding.gapReady(player, now);
    }

    private void hintDelivered(Player player, long now) {
        player.getPersistentDataContainer().set(lastHintKey, PersistentDataType.LONG, now);
        onboarding.delivered(player, now);
    }

    void rememberAdventure(Player player, String occasion) {
        if (!plugin.isRegisteredAgent(player) || !enabled(player)) return;
        Session state = session(player);
        state.adventureOccasion = occasion;
        state.adventureFinishedAt = System.currentTimeMillis();
        state.nextAdventureCheck = state.adventureFinishedAt + MEMORY_DELAY_MS;
    }

    private boolean pollAdventure(Player player, Session state, long now) {
        if (!plugin.getConfig().getBoolean("coach.adventure-enabled", true)
                || now - state.lastActivity > ACTIVE_WINDOW_MS || !plugin.isRegisteredAgent(player)
                || player.getGameMode() != GameMode.SURVIVAL || !onboarding.safe(player, now, state.quietUntil)
                || !hintGapReady(player, now)) return false;
        if (state.adventureOccasion != null && now - state.adventureFinishedAt > MEMORY_WINDOW_MS)
            state.adventureOccasion = null;
        boolean recentAdventure = state.adventureOccasion != null;
        if (!recentAdventure && now - state.joinedAt < seconds("adventure-first-seconds", 1200)) return false;
        if (now < state.nextAdventureCheck) return false;
        state.nextAdventureCheck = now + ADVENTURE_POLL_MS;
        if (plugin.skillAssessments().busy(player)) return false;
        var data = player.getPersistentDataContainer();
        if (recentAdventure) {
            if (!plugin.photoCamera().readyForReminder(player, now)) return false;
            sendAdventure(player, now, GuildAdventureGuide.photo(state.adventureOccasion));
            state.adventureOccasion = null;
            return true;
        }
        if (now - data.getOrDefault(lastAdventureKey, PersistentDataType.LONG, 0L)
                < seconds("adventure-interval-seconds", 3600)) return false;
        var rotation = GuildAdventureGuide.next(
                data.getOrDefault(adventureIndexKey, PersistentDataType.INTEGER, 0),
                plugin.guild().hasJoined(player), plugin.skillAssessments().promotionsEnabled(),
                plugin.siteDungeons().hasOpenSite(), plugin.photoCamera().readyForReminder(player, now),
                plugin.guild().hasActiveContract(player),
                id -> plugin.taskMarket().availableOffer(player, id));
        sendAdventure(player, now, rotation.hint());
        data.set(adventureIndexKey, PersistentDataType.INTEGER, rotation.nextIndex());
        return true;
    }

    private boolean pollGathering(Player player, Session session, long now) {
        if (!plugin.getConfig().getBoolean("coach.adventure-enabled", true)
                || !plugin.isRegisteredAgent(player) || !onboarding.safe(player, now, session.quietUntil)
                || !onboarding.gapReady(player, now) || plugin.skillAssessments().busy(player)) return false;
        var data = player.getPersistentDataContainer();
        for (var event : plugin.worldLife().gatherings(now)) {
            if (event.remainingSeconds(now) < 30) continue;
            var key = new NamespacedKey(plugin, "coach_gathering_" + event.id().replace('-', '_'));
            if (event.endsAt() <= data.getOrDefault(key, PersistentDataType.LONG, 0L)) continue;
            JsonObject notice = plugin.worldLife().eventState(player, event, now);
            notice.addProperty("type", "adventure_gathering");
            notice.addProperty("recipient", player.getUniqueId().toString());
            notice.addProperty("requiresDecision", true);
            player.sendMessage("§a[当前集结] " + event.name() + " · 剩" + event.remainingSeconds(now)
                    + "秒。自愿参加。 " + WorldLifeManager.eventDetail(notice));
            player.sendMessage("MC_COACH " + notice);
            data.set(key, PersistentDataType.LONG, event.endsAt());
            onboarding.delivered(player, now);
            return true;
        }
        return false;
    }

    private void sendAdventure(Player player, long now, GuildAdventureGuide.Hint hint) {
        player.sendMessage("§a[公会旅途] " + hint.message() + " " + hint.command());
        JsonObject event=new JsonObject();event.addProperty("type","adventure_hint");event.addProperty("eventId",UUID.randomUUID().toString());
        event.addProperty("at",now);event.addProperty("recipient",player.getUniqueId().toString());
        event.addProperty("command",hint.command());event.addProperty("requiresDecision",true);
        player.sendMessage("MC_COACH "+event); // A suggestion receipt, never a photo decision/execution.
        player.getPersistentDataContainer().set(lastAdventureKey, PersistentDataType.LONG, now);
        hintDelivered(player, now);
    }
}
