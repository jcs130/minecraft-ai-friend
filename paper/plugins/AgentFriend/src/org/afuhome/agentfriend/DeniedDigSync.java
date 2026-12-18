package org.afuhome.agentfriend;

import com.comphenix.protocol.PacketType;
import com.comphenix.protocol.ProtocolLibrary;
import com.comphenix.protocol.events.ListenerPriority;
import com.comphenix.protocol.events.PacketAdapter;
import com.comphenix.protocol.events.PacketEvent;
import com.comphenix.protocol.wrappers.EnumWrappers;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import org.bukkit.Bukkit;
import org.bukkit.Location;
import org.bukkit.entity.Player;

/**
 * A client may predict AIR at STOP even though the server already denied START.
 * Echo the current block only to that connection after its matching STOP. This is
 * not authorization. No world read on the packet thread and no loading chunks.
 */
final class DeniedDigSync {
    private final ConcurrentHashMap<UUID, Attempt> attempts = new ConcurrentHashMap<>();
    private final AgentFriendPlugin plugin;
    private final PacketAdapter listener;
    private record Attempt(Player connection, UUID world, int x, int y, int z) {}

    DeniedDigSync(AgentFriendPlugin plugin) {
        this.plugin = plugin;
        listener = new PacketAdapter(plugin, ListenerPriority.MONITOR, PacketType.Play.Client.BLOCK_DIG) {
            @Override public void onPacketReceiving(PacketEvent event) {
                if (attempts.isEmpty()) return;
                Player player = event.getPlayer();
                Attempt dig = attempts.get(player.getUniqueId());
                if (dig == null || player != dig.connection()) return;
                var action = event.getPacket().getPlayerDigTypes().readSafely(0);
                // Track one denied attempt per connection, not an arbitrary time window.
                // A survival client can spend well over 30 s on one obsidian block.
                if (action == EnumWrappers.PlayerDigType.START_DESTROY_BLOCK) {
                    attempts.remove(player.getUniqueId(), dig);
                    return;
                }
                if (action != EnumWrappers.PlayerDigType.STOP_DESTROY_BLOCK
                        && action != EnumWrappers.PlayerDigType.ABORT_DESTROY_BLOCK) return;
                var p = event.getPacket().getBlockPositionModifier().readSafely(0);
                if (p == null || p.getX() != dig.x() || p.getY() != dig.y() || p.getZ() != dig.z()) return;
                if (!attempts.remove(player.getUniqueId(), dig)) return;
                if (action == EnumWrappers.PlayerDigType.STOP_DESTROY_BLOCK && plugin.isEnabled())
                    Bukkit.getScheduler().runTask(plugin, () -> correct(dig));
            }
        };
        ProtocolLibrary.getProtocolManager().addPacketListener(listener);
    }

    void remember(Player player, Location block) {
        Attempt dig = new Attempt(player, block.getWorld().getUID(), block.getBlockX(), block.getBlockY(),
                block.getBlockZ());
        attempts.put(player.getUniqueId(), dig);
        // Zero-duration breaks may already have completed before Bukkit reported denial.
        Bukkit.getScheduler().runTask(plugin, () -> {
            if (attempts.get(player.getUniqueId()) == dig) correct(dig);
        });
    }

    private void correct(Attempt dig) {
        Player player = dig.connection();
        if (!player.isOnline() || player.isDead() || Bukkit.getPlayer(player.getUniqueId()) != player) return;
        var world = player.getWorld();
        if (!world.getUID().equals(dig.world()) || !world.isChunkLoaded(dig.x() >> 4, dig.z() >> 4)) return;
        Location at = new Location(world, dig.x(), dig.y(), dig.z());
        if (player.getEyeLocation().distanceSquared(at.clone().add(0.5,0.5,0.5)) > 49) return;
        var policy = plugin.dungeonBuildPolicy();
        if (policy == null || !DungeonBuildPolicy.fixedArena(policy.domain(at))) return;
        player.sendBlockChange(at, at.getBlock().getBlockData());
    }

    void forget(Player player) {
        attempts.computeIfPresent(player.getUniqueId(), (id, dig) -> dig.connection() == player ? null : dig);
    }
    void close() {
        ProtocolLibrary.getProtocolManager().removePacketListener(listener);
        attempts.clear();
    }
}
