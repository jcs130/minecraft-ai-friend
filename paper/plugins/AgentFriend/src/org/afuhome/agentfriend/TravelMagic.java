package org.afuhome.agentfriend;

import java.util.HashMap;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.function.Predicate;
import org.bukkit.Bukkit;
import org.bukkit.ChatColor;
import org.bukkit.GameMode;
import org.bukkit.Location;
import org.bukkit.Particle;
import org.bukkit.Sound;
import org.bukkit.command.ConsoleCommandSender;
import org.bukkit.command.RemoteConsoleCommandSender;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.server.RemoteServerCommandEvent;
import org.bukkit.event.server.ServerCommandEvent;
import org.bukkit.event.player.PlayerCommandPreprocessEvent;
import org.bukkit.event.player.PlayerQuitEvent;
import org.bukkit.event.player.PlayerTeleportEvent;

/** Charges voluntary, non-vanilla travel only after an accepted teleport. */
final class TravelMagic implements Listener {
    static final int LOCAL_MANA = 6;
    static final int DISTANT_MANA = 8;
    private static final long COMMAND_WINDOW_MS = 15_000L;
    private static final Set<String> TELEPORT_COMMANDS = Set.of(
            "warp", "home", "back", "spawn", "tp", "teleport", "tpaccept", "tpyes", "tpaaccept",
            "ewarp", "ehome", "eback", "espawn", "etp", "eteleport", "etpaccept");

    private record Pending(String id, String name, int mana, Location expected, long expiresAt) {
        boolean matches(Location to) {
            return System.currentTimeMillis() <= expiresAt && (expected == null || to != null
                    && expected.getWorld() == to.getWorld() && expected.distanceSquared(to) <= 16);
        }
    }

    private final AgentFriendPlugin plugin;
    private final Map<UUID, Pending> pending = new HashMap<>();
    private final Map<UUID, Long> adminTeleports = new HashMap<>();
    private final Map<UUID, Long> spellTeleports = new HashMap<>();
    private final Set<UUID> internal = new java.util.HashSet<>();
    private final Set<UUID> publicWarpCommands = new java.util.HashSet<>();
    private record CheckedLanding(Location anchor, Predicate<Location> permitted) {
        boolean accepts(Player player, Location actual) {
            return actual != null && permitted.test(actual) && HomeLanding.accepts(player, anchor, actual);
        }
    }
    private final Map<UUID, CheckedLanding> homeLandings = new HashMap<>();

    TravelMagic(AgentFriendPlugin plugin) { this.plugin = plugin; }

    void exemptBlink(Player player) {
        spellTeleports.put(player.getUniqueId(), System.currentTimeMillis() + 2000L);
    }

    void exemptSystemTeleport(Player player) {
        adminTeleports.put(player.getUniqueId(), System.currentTimeMillis() + 5000L);
    }

    String teleportCheckedProblem(Player player, Location destination, String id, String name, int mana) {
        // The waypoint resolver has already selected and authorized one landing.
        // Keep a detached copy in case a teleport listener mutates an event Location in place.
        Location approved = destination.clone();
        return teleportCheckedProblem(player, approved, destination, at -> sameWaypoint(approved, at), id, name, mana);
    }

    static boolean sameWaypoint(Location approved, Location actual) {
        return actual != null && approved.getWorld() != null && approved.getWorld() == actual.getWorld()
                && approved.getBlockX() == actual.getBlockX() && approved.getBlockY() == actual.getBlockY()
                && approved.getBlockZ() == actual.getBlockZ()
                && Math.abs(approved.getX() - actual.getX()) <= 1.0e-6
                && Math.abs(approved.getY() - actual.getY()) <= 1.0e-6
                && Math.abs(approved.getZ() - actual.getZ()) <= 1.0e-6;
    }

    private String teleportCheckedProblem(Player player, Location anchor, Location destination,
                                          Predicate<Location> permitted, String id, String name, int mana) {
        homeLandings.put(player.getUniqueId(), new CheckedLanding(anchor.clone(), permitted));
        try { return teleportProblem(player, destination, id, name, mana, () -> true); }
        finally { homeLandings.remove(player.getUniqueId()); }
    }

    void home(Player player, Location village) {
        if (!plugin.professions().basicAllowed(player, "home")) return;
        Location personal = player.getRespawnLocation();
        LandManager lands = plugin.lands();
        LandManager.Land residence = personal == null ? lands.registeredHome(player.getUniqueId()) : null;
        Location anchor = personal != null ? personal : residence != null ? lands.homeAnchor(residence) : village;
        String target = personal != null ? "respawn" : residence != null ? "residence" : "village";
        String label = personal != null ? "个人重生点" : residence != null ? residence.home().address() : "村庄";
        Predicate<Location> permitted = residence != null ? at -> lands.homeAllows(residence, at, player) : at -> true;
        HomeLanding.Selection landing = new HomeLanding(player, anchor).select(permitted);
        if (!landing.found()) {
            player.sendMessage("§e[unsafe_destination] 归乡失败 · " + label + " · " + landing.originalIssue().description()
                    + "。未传送、未耗魔。");
            return;
        }
        Location dest = landing.destination();
        if (sameLocation(player.getLocation(), dest)) {
            player.sendMessage("§e[already_at_destination] 你已在 " + label + " 附近，未传送、未耗魔。 "
                    + LocationOutput.fields(player.getLocation()));
            return;
        }
        int manaCost = player.getWorld() != null && ("qiandengji:cloud_citadel".equals(player.getWorld().getKey().toString()) || "cloud_citadel".equals(player.getWorld().getName())) ? 0 : LOCAL_MANA;
        if (manaCost > 0 && !plugin.hasMana(player, manaCost)) return;
        if (teleportCheckedProblem(player, anchor, dest, permitted, "home", "归乡术", manaCost).isEmpty()) {
            if (landing.alternate()) player.sendMessage("§e[home_alternate] 原归乡点" + landing.originalIssue().description()
                    + "；已使用附近安全落点。" + LocationOutput.fields(player.getLocation()));
            player.sendMessage("§a归乡 · " + label);
            player.sendMessage("MC_DESTINATION id=" + target + " " + LocationOutput.fields(player.getLocation()));
        }
    }

    private static boolean sameLocation(Location current, Location destination) {
        if (current == null || destination == null || current.getWorld() == null
                || !current.getWorld().equals(destination.getWorld())) return false;
        double dx = current.getX() - destination.getX();
        double dz = current.getZ() - destination.getZ();
        double dy = Math.abs(current.getY() - destination.getY());
        return dx * dx + dz * dz <= 9.0 && dy <= 2.5;
    }

    boolean teleport(Player player, Location destination, String id, String name, int mana) {
        return teleport(player, destination, id, name, mana, () -> true);
    }
    /** Admission is checked after the real teleport event and before charging or reporting success. */
    boolean teleport(Player player, Location destination, String id, String name, int mana, java.util.function.BooleanSupplier admitted) {
        return teleportProblem(player, destination, id, name, mana, admitted).isEmpty();
    }

    String teleportProblem(Player player, Location destination, String id, String name, int mana, java.util.function.BooleanSupplier admitted) {
        if (!plugin.professions().basicAllowed(player,id.equals("home") ? "home" : id.equals("support") ? "support" : "travel")) return "skill_unavailable";
        if (player.getGameMode() == GameMode.SPECTATOR) {
            player.sendMessage(ChatColor.RED + "旁观者不能使用传送术；请使用对应的生存角色，/mycli status 核对状态。"); return "spectator";
        }
        if (!plugin.hasMana(player, mana)) return "insufficient_mana";
        Location departure = player.getLocation().clone();
        internal.add(player.getUniqueId());
        boolean moved;
        try { moved = player.teleport(destination); }
        finally { internal.remove(player.getUniqueId()); }
        if (!moved) {
            player.sendMessage(ChatColor.RED + "传送被保护规则取消；未耗魔。先 /mycli land here 核对权限，再 /mycli waypoint 另选公开安全目标；持续异常联系服主。"); return "protected";
        }
        CheckedLanding homeAnchor = homeLandings.get(player.getUniqueId());
        if (homeAnchor != null && !homeAnchor.accepts(player, player.getLocation())) {
            homeLandings.remove(player.getUniqueId());
            internal.add(player.getUniqueId());
            try { player.teleport(departure); }
            finally { internal.remove(player.getUniqueId()); }
            player.sendMessage("§e[unsafe_destination] 传送目标被其他插件改为不安全位置，已尝试返回出发点；未耗魔。下一步：/mycli waypoint list");
            return "unsafe_destination";
        }
        boolean accepted;
        try { accepted = admitted.getAsBoolean(); }
        catch (RuntimeException failure) { accepted=false;plugin.getLogger().log(java.util.logging.Level.WARNING,"Travel admission not committed",failure); }
        if (!accepted) {
            internal.add(player.getUniqueId());
            boolean returned;
            try { returned=player.teleport(departure); } finally { internal.remove(player.getUniqueId()); }
            player.sendMessage("§e[team_admission_unconfirmed] 参战登记或实际落点未确认，未耗魔；"+(returned?"已返回出发点。":"返回也被取消，请 /mycli status 查询并联系服主。")+"不要重复报名。 ");
            return "team_admission_unconfirmed";
        }
        if (!plugin.spendMana(player, mana)) {
            plugin.getLogger().severe("Accepted travel could not be charged: " + player.getUniqueId());
            homeLandings.remove(player.getUniqueId());
            player.teleport(departure);
            return "charge_unconfirmed";
        }
        succeeded(player, departure, id, name, mana);
        return "";
    }

    boolean command(Player player, String command, Location expected, String id, String name, int mana) {
        if (!plugin.professions().basicAllowed(player,id.equals("home") ? "home" : "travel")) return false;
        if (player.getGameMode() == GameMode.SPECTATOR) {
            player.sendMessage(ChatColor.RED + "旁观者不能使用传送术；请使用对应的生存角色，/mycli status 核对状态。"); return false;
        }
        if (!plugin.hasMana(player, mana)) return false;
        UUID uuid = player.getUniqueId();
        Pending request = new Pending(id, name, mana, expected == null ? null : expected.clone(),
                System.currentTimeMillis() + COMMAND_WINDOW_MS);
        pending.put(uuid, request);
        if (player.performCommand(command)) return true;
        pending.remove(uuid, request);
        player.sendMessage("§e[travel_command_rejected] 目标传送未受理；未传送、未耗魔。下一步：/mycli waypoint");
        return false;
    }

    @EventHandler(priority = EventPriority.LOWEST, ignoreCancelled = true)
    public void onPlayerCommand(PlayerCommandPreprocessEvent event) {
        String line = event.getMessage().stripLeading();
        if (!line.startsWith("/")) return;
        String root = line.substring(1).split("\\s+", 2)[0].toLowerCase(Locale.ROOT);
        root = root.substring(root.lastIndexOf(':') + 1);
        if (!TELEPORT_COMMANDS.contains(root)) return;
        if (!plugin.professions().basicAllowed(event.getPlayer(),"travel")) { event.setCancelled(true); return; }
        String[] parts = line.substring(1).split("\\s+");
        if ((root.equals("warp") || root.equals("ewarp")) && parts.length >= 2) {
            publicWarpCommands.add(event.getPlayer().getUniqueId());
        } else {
            publicWarpCommands.remove(event.getPlayer().getUniqueId());
        }
        pending.put(event.getPlayer().getUniqueId(), new Pending("command", "指令传送", LOCAL_MANA,
                null, System.currentTimeMillis() + COMMAND_WINDOW_MS));
    }

    @EventHandler(priority = EventPriority.LOWEST, ignoreCancelled = true)
    public void onServerCommand(ServerCommandEvent event) {
        trackAdminTeleport(event);
    }

    @EventHandler(priority = EventPriority.LOWEST, ignoreCancelled = true)
    public void onRemoteCommand(RemoteServerCommandEvent event) {
        trackAdminTeleport(event);
    }

    private void trackAdminTeleport(ServerCommandEvent event) {
        if (!(event.getSender() instanceof ConsoleCommandSender)
                && !(event.getSender() instanceof RemoteConsoleCommandSender)) return;
        String[] parts = event.getCommand().stripLeading().split("\\s+", 3);
        if (parts.length < 2) return;
        String root = parts[0].toLowerCase(Locale.ROOT);
        root = root.substring(root.lastIndexOf(':') + 1);
        if (!root.equals("tp") && !root.equals("teleport")) return;
        Player target = Bukkit.getPlayerExact(parts[1]);
        if (target != null) adminTeleports.put(target.getUniqueId(), System.currentTimeMillis() + 5000L);
    }

    private Pending request(PlayerTeleportEvent event) {
        Player player = event.getPlayer();
        if (player.getGameMode() == GameMode.SPECTATOR || internal.contains(player.getUniqueId())) return null;
        if (event.getCause() != PlayerTeleportEvent.TeleportCause.COMMAND
                && event.getCause() != PlayerTeleportEvent.TeleportCause.PLUGIN) return null;
        long now = System.currentTimeMillis();
        if (adminTeleports.getOrDefault(player.getUniqueId(), 0L) >= now
                || spellTeleports.getOrDefault(player.getUniqueId(), 0L) >= now) return null;
        Pending saved = pending.get(player.getUniqueId());
        if (saved != null) {
            if (event.getCause() == PlayerTeleportEvent.TeleportCause.COMMAND
                    && now <= saved.expiresAt()) return saved;
            if (saved.expected() != null && saved.matches(event.getTo())) return saved;
        }
        return event.getCause() == PlayerTeleportEvent.TeleportCause.COMMAND
                ? new Pending("command", "指令传送", LOCAL_MANA, null, now + COMMAND_WINDOW_MS) : null;
    }

    @EventHandler(priority = EventPriority.HIGHEST, ignoreCancelled = true)
    public void onTeleportCheck(PlayerTeleportEvent event) {
        CheckedLanding homeAnchor = homeLandings.get(event.getPlayer().getUniqueId());
        if (homeAnchor != null && !homeAnchor.accepts(event.getPlayer(), event.getTo())) {
            event.setCancelled(true);
            return;
        }
        Pending request = request(event);
        if (request != null && (!plugin.professions().basicAllowed(event.getPlayer(),request.id().equals("home") ? "home" : "travel") || !plugin.hasMana(event.getPlayer(), request.mana()))) {
            event.setCancelled(true);
            pending.remove(event.getPlayer().getUniqueId());
        }
    }

    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void onTeleportAccepted(PlayerTeleportEvent event) {
        UUID id = event.getPlayer().getUniqueId();
        long now = System.currentTimeMillis();
        if ((event.getCause() == PlayerTeleportEvent.TeleportCause.COMMAND
                || event.getCause() == PlayerTeleportEvent.TeleportCause.PLUGIN)
                && (adminTeleports.getOrDefault(id, 0L) >= now
                    || spellTeleports.getOrDefault(id, 0L) >= now)) {
            adminTeleports.remove(id);
            spellTeleports.remove(id);
            return;
        }
        Pending request = request(event);
        if (request == null) return;
        Player player = event.getPlayer();
        pending.remove(player.getUniqueId());
        if (!plugin.spendMana(player, request.mana())) {
            plugin.getLogger().severe("Accepted command travel could not be charged: " + player.getUniqueId());
            return;
        }
        Location departure = event.getFrom().clone();
        succeeded(player, departure, request.id(), request.name(), request.mana());
    }

    private void succeeded(Player player, Location departure, String id, String name, int mana) {
        if (departure.getWorld() != null) {
            departure.getWorld().spawnParticle(Particle.PORTAL, departure.clone().add(0, 1, 0),
                    24, .35, .7, .35, .05);
            departure.getWorld().playSound(departure, Sound.ENTITY_ENDERMAN_TELEPORT, .6f, 1.05f);
        }
        UUID uuid = player.getUniqueId();
        Bukkit.getScheduler().runTask(plugin, () -> {
            Player current = Bukkit.getPlayer(uuid);
            if (current == null || !current.isOnline()) return;
            applySafeWarpProtection(current, id);
            String spell = id.equals("home") ? "home" : "travel";
            plugin.presentSpell(current, spell);
            plugin.publishSkill(current, spell, name + "已生效，消耗 " + mana + " 魔力", current.getLocation());
            current.sendMessage(ChatColor.LIGHT_PURPLE + "✦ " + name + "已生效，消耗 " + mana + " 魔力。 "
                    + LocationOutput.fields(current.getLocation()));
            current.sendMessage("MC_TRAVEL id=" + id + " mana=" + mana + " "
                    + LocationOutput.fields(current.getLocation()));
        });
    }

    private void applySafeWarpProtection(Player current, String id) {
        Location here = current.getLocation();
        if (plugin.namedTravelActivityArea(here, id) || plugin.pvpParticipant(current)) return;
        current.setNoDamageTicks(Math.max(current.getNoDamageTicks(), 100));
        boolean publicWarp = publicWarpCommands.remove(current.getUniqueId());
        if (("command".equals(id) && !publicWarp) || id.regionMatches(true, 0, "personal:", 0, 9)
                || id.regionMatches(true, 0, "shared:", 0, 7)) return;
        clearUnsafeWarpMobs(current);
        UUID uuid = current.getUniqueId();
        org.bukkit.World destWorld = here.getWorld();
        for (long delay : new long[]{12L, 35L, 70L}) {
            Bukkit.getScheduler().runTaskLater(plugin, () -> {
                Player later = Bukkit.getPlayer(uuid);
                if (later == null || !later.isOnline() || !later.getWorld().equals(destWorld)) return;
                if (plugin.namedTravelActivityArea(later.getLocation(), id) || plugin.pvpParticipant(later)) return;
                clearUnsafeWarpMobs(later);
            }, delay);
        }
    }

    private void clearUnsafeWarpMobs(Player player) {
        boolean isEnd = player.getWorld() != null && "world_the_end".equals(player.getWorld().getName());
        double horizontal = isEnd ? 26.0 : 14.0;
        double vertical = isEnd ? 14.0 : 7.0;
        for (org.bukkit.entity.Entity nearby : player.getNearbyEntities(horizontal, vertical, horizontal)) {
            if (nearby instanceof org.bukkit.entity.Enemy && !plugin.protectedHostile(nearby)) {
                nearby.remove();
            }
        }
        if (isEnd) {
            for (org.bukkit.entity.Entity nearby : player.getNearbyEntities(36.0, 16.0, 36.0)) {
                if (nearby instanceof org.bukkit.entity.Mob mob && mob.getTarget() != null
                        && mob.getTarget().getUniqueId().equals(player.getUniqueId())) {
                    mob.setTarget(null);
                }
            }
        }
    }

    @EventHandler public void onQuit(PlayerQuitEvent event) {
        pending.remove(event.getPlayer().getUniqueId());
        adminTeleports.remove(event.getPlayer().getUniqueId());
        spellTeleports.remove(event.getPlayer().getUniqueId());
        homeLandings.remove(event.getPlayer().getUniqueId());
        publicWarpCommands.remove(event.getPlayer().getUniqueId());
    }
}
