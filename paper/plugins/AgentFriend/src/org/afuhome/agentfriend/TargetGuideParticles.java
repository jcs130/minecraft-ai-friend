package org.afuhome.agentfriend;

import com.comphenix.protocol.ProtocolLibrary;
import com.comphenix.protocol.events.PacketContainer;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import net.minecraft.network.protocol.game.ClientboundLevelParticlesPacket;
import org.bukkit.Bukkit;
import org.bukkit.Color;
import org.bukkit.GameMode;
import org.bukkit.Location;
import org.bukkit.Particle;
import org.bukkit.craftbukkit.CraftParticle;
import org.bukkit.entity.Player;
import org.bukkit.scheduler.BukkitTask;

/** Private subtle guide breadcrumbs near feet height, clear of the player's camera. */
final class TargetGuideParticles {
    private static final int MAX_GUIDES = 128, MAX_VIEWERS = 4;
    private static final int FRAME_INTERVAL = 10, HEARTBEAT_TTL = 32;
    private static final int PACKETS_PER_TICK = 256, PACKETS_PER_VIEWER = 128;
    private static final double TRAIL_START_OFFSET = 2.5, TRAIL_MAX_LENGTH = 16.0, TRAIL_STEP = 1.6;
    private static final Particle.DustOptions QUEST_DUST = new Particle.DustOptions(Color.fromRGB(255, 205, 90), 0.60f);
    private static final Particle.DustOptions QUEST_TARGET_DUST = new Particle.DustOptions(Color.fromRGB(255, 225, 130), 0.85f);
    private static final Particle.DustOptions TEAM_DUST = new Particle.DustOptions(Color.fromRGB(115, 220, 255), 0.60f);
    private static final Particle.DustOptions TEAM_TARGET_DUST = new Particle.DustOptions(Color.fromRGB(160, 235, 255), 0.85f);
    private record Key(UUID caster, String kind) { }
    private static final class Guide {
        Location target;
        int expires, rendered, phase;
        Guide(Location target, int now, int ttl) { this.target = target; expires = now + ttl; rendered = now - FRAME_INTERVAL; }
    }
    private final AgentFriendPlugin plugin;
    private final Map<Key, Guide> active = new LinkedHashMap<>();
    private final BukkitTask task;
    private int cursor;

    TargetGuideParticles(AgentFriendPlugin plugin) {
        this.plugin = plugin;
        task = Bukkit.getScheduler().runTaskTimer(plugin, this::tick, 1, 1);
    }

    void show(Player caster, String kind, Location target) { show(caster, kind, target, HEARTBEAT_TTL); }
    void show(Player caster, String kind, Location target, int ttl) {
        ttl = Math.max(HEARTBEAT_TTL, Math.min(64, ttl));
        if (target == null || target.getWorld() != caster.getWorld()) { remove(caster.getUniqueId(), kind); return; }
        Key key = new Key(caster.getUniqueId(), kind);
        Guide guide = active.get(key);
        int now = Bukkit.getCurrentTick();
        if (guide == null) {
            if (active.size() >= MAX_GUIDES) return;
            active.put(key, new Guide(target.clone(), now, ttl));
        } else { guide.target = target.clone(); guide.expires = now + ttl; }
    }

    void quest(Player player, String kind, com.google.gson.JsonObject guide) {
        Location at = player.getEyeLocation();
        var target = QuestParticleTarget.resolve(guide, at.getWorld().getUID().toString(), at.getWorld().getKey().toString(),
                at.getWorld().getName(), at.getX(), at.getY(), at.getZ());
        if (target == null) remove(player.getUniqueId(), kind);
        else show(player, kind, new Location(at.getWorld(), target.x(), target.y(), target.z()), 64);
    }

    void remove(UUID caster, String kind) { active.remove(new Key(caster, kind)); }
    void remove(UUID caster) { active.keySet().removeIf(key -> key.caster.equals(caster)); }
    void stop() { task.cancel(); active.clear(); }

    private void tick() {
        int now = Bukkit.getCurrentTick();
        active.entrySet().removeIf(entry -> {
            Player caster = Bukkit.getPlayer(entry.getKey().caster);
            return now >= entry.getValue().expires || caster == null || !caster.isOnline() || caster.isDead()
                    || caster.getGameMode() == GameMode.SPECTATOR || caster.getWorld() != entry.getValue().target.getWorld();
        });
        if (active.isEmpty()) return;
        List<Map.Entry<Key, Guide>> entries = new ArrayList<>(active.entrySet());
        Map<UUID, Integer> used = new HashMap<>();
        int budget = PACKETS_PER_TICK, first = Math.floorMod(cursor++, entries.size());
        for (int i = 0; i < entries.size(); i++) {
            var entry = entries.get((first + i) % entries.size());
            // An explicitly selected player/trader takes priority over passive task guidance.
            if (entry.getKey().kind.startsWith("quest:") && (active.containsKey(new Key(entry.getKey().caster, "player"))
                    || active.containsKey(new Key(entry.getKey().caster, "trade")))) continue;
            Guide guide = entry.getValue();
            if (now - guide.rendered < FRAME_INTERVAL) continue;
            Player caster = Bukkit.getPlayer(entry.getKey().caster);
            if (caster == null) continue;
            // Render low knee-height breadcrumbs starting outside the player's camera FOV.
            Location feet = caster.getLocation();
            double sx = feet.getX(), sy = feet.getY() + 0.35, sz = feet.getZ();
            double tx = guide.target.getX(), tz = guide.target.getZ();
            double rawTy = guide.target.getY() + 0.45;
            double dx = tx - sx, dz = tz - sz;
            double horiz = Math.hypot(dx, dz);
            double dy = rawTy - sy;
            double totalDist = Math.hypot(horiz, dy);
            if (!Double.isFinite(totalDist)) { active.remove(entry.getKey()); continue; }

            boolean isQuest = entry.getKey().kind.startsWith("quest:") || entry.getKey().kind.equals("prospect");
            Particle.DustOptions trailDust = isQuest ? QUEST_DUST : TEAM_DUST;
            Particle.DustOptions accentDust = isQuest ? QUEST_TARGET_DUST : TEAM_TARGET_DUST;

            List<GuideLine.Point> points = new ArrayList<>();
            boolean hasAccent = false;
            if (totalDist >= 2.8 && horiz > 0.05) {
                double maxLen = Math.min(totalDist - 0.6, TRAIL_MAX_LENGTH);
                double startDist = Math.min(TRAIL_START_OFFSET, maxLen * 0.45);
                double ux = dx / totalDist, uy = dy / totalDist, uz = dz / totalDist;
                double phaseOffset = ((guide.phase++) % 4) * (TRAIL_STEP * 0.25);
                for (double d = startDist + phaseOffset; d <= maxLen && points.size() < 12; d += TRAIL_STEP) {
                    double px = sx + ux * d;
                    double pz = sz + uz * d;
                    // Keep breadcrumbs comfortably below eye height unless the target itself is right overhead.
                    double py = sy + uy * d;
                    if (totalDist > 12.0) py = Math.min(py, sy + 1.15);
                    points.add(new GuideLine.Point(px, py, pz));
                }
            }
            if (totalDist <= 28.0) {
                points.add(new GuideLine.Point(tx, rawTy + 0.45, tz));
                hasAccent = true;
            }
            if (points.isEmpty()) { guide.rendered = now; continue; }

            List<Player> viewers = new ArrayList<>(); viewers.add(caster);
            for (Player eye : plugin.attachedEyes(caster)) {
                if (viewers.size() >= MAX_VIEWERS) break;
                if (eye.isOnline() && eye.getWorld() == caster.getWorld() && eye.canSee(caster) && !viewers.contains(eye)) viewers.add(eye);
            }
            int cost = points.size() * viewers.size();
            if (cost > budget || viewers.stream().anyMatch(viewer -> used.getOrDefault(viewer.getUniqueId(), 0) + points.size() > PACKETS_PER_VIEWER)) continue;
            for (int pi = 0; pi < points.size(); pi++) {
                GuideLine.Point point = points.get(pi);
                Particle.DustOptions dust = (hasAccent && pi == points.size() - 1) ? accentDust : trailDust;
                PacketContainer packet = PacketContainer.fromPacket(new ClientboundLevelParticlesPacket(
                        CraftParticle.createParticleParam(Particle.DUST, dust), true,
                        point.x(), point.y(), point.z(), 0, 0, 0, 0, 1));
                for (Player viewer : viewers) {
                    ProtocolLibrary.getProtocolManager().sendServerPacket(viewer, packet, false);
                }
            }
            for (Player viewer : viewers) used.merge(viewer.getUniqueId(), points.size(), Integer::sum);
            budget -= cost;
            guide.rendered = now;
        }
    }
}
