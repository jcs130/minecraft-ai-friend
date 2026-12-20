package org.qiandengji.hudpilot;

import com.github.retrooper.packetevents.PacketEvents;
import com.github.retrooper.packetevents.event.PacketListenerAbstract;
import com.github.retrooper.packetevents.event.PacketListenerCommon;
import com.github.retrooper.packetevents.event.PacketListenerPriority;
import com.github.retrooper.packetevents.event.PacketSendEvent;
import com.github.retrooper.packetevents.protocol.particle.Particle;
import com.github.retrooper.packetevents.protocol.particle.type.ParticleTypes;
import com.github.retrooper.packetevents.protocol.packettype.PacketType;
import com.github.retrooper.packetevents.wrapper.play.server.WrapperPlayServerParticle;
import com.github.retrooper.packetevents.wrapper.play.server.WrapperPlayServerSpawnEntity;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import org.bukkit.Bukkit;
import org.bukkit.plugin.Plugin;

/**
 * Optional PacketEvents bridge replacing legacy Fire-and-Sword packet hacks:
 * 1. Cancels vanilla dark DAMAGE_INDICATOR heart particles on PacketPlayOutWorldParticles.
 * 2. Suppresses entity spawn packets for Arcane Staff particle projectiles.
 */
public final class PacketBridge {
    private static final long HIDE_TTL_MS = 4000L;

    private final Map<Integer, Long> hiddenEntityIds = new ConcurrentHashMap<>();
    private final Plugin plugin;
    private PacketListenerCommon listener;
    private boolean active;

    public PacketBridge(Plugin plugin) {
        this.plugin = plugin;
    }

    public void register() {
        if (!Bukkit.getPluginManager().isPluginEnabled("packetevents")) {
            plugin.getLogger().info("PacketEvents not enabled; running combat VFX without packet suppression.");
            return;
        }
        try {
            listener = new PeHandler(hiddenEntityIds).attach();
            active = (listener != null);
            if (active) {
                plugin.getLogger().info("PacketBridge hooked PacketEvents (DAMAGE_INDICATOR & Staff bolt spawn suppression active).");
            }
        } catch (Throwable err) {
            plugin.getLogger().warning("PacketBridge failed to attach to PacketEvents: " + err.getMessage());
            active = false;
        }
    }

    public void unregister() {
        if (listener != null) {
            try {
                PeHandler.detach(listener);
            } catch (Throwable ignored) {}
            listener = null;
        }
        hiddenEntityIds.clear();
        active = false;
    }

    public void hideNextEntitySpawn(int entityId) {
        if (!active) return;
        long now = System.currentTimeMillis();
        hiddenEntityIds.entrySet().removeIf(e -> now - e.getValue() > HIDE_TTL_MS);
        hiddenEntityIds.put(entityId, now);
    }

    public boolean isActive() {
        return active;
    }

    private static final class PeHandler {
        private final Map<Integer, Long> hiddenEntityIds;

        private PeHandler(Map<Integer, Long> hiddenEntityIds) {
            this.hiddenEntityIds = hiddenEntityIds;
        }

        private PacketListenerCommon attach() {
            PacketListenerAbstract adapter = new PacketListenerAbstract(PacketListenerPriority.NORMAL) {
                @Override
                public void onPacketSend(PacketSendEvent event) {
                    if (event.getPacketType() == PacketType.Play.Server.PARTICLE) {
                        WrapperPlayServerParticle wrapper = new WrapperPlayServerParticle(event);
                        Particle<?> particle = wrapper.getParticle();
                        if (particle != null && particle.getType() == ParticleTypes.DAMAGE_INDICATOR) {
                            event.setCancelled(true);
                        }
                    } else if (event.getPacketType() == PacketType.Play.Server.SPAWN_ENTITY) {
                        WrapperPlayServerSpawnEntity wrapper = new WrapperPlayServerSpawnEntity(event);
                        if (hiddenEntityIds.remove(wrapper.getEntityId()) != null) {
                            event.setCancelled(true);
                        }
                    }
                }
            };
            return PacketEvents.getAPI().getEventManager().registerListener(adapter);
        }

        private static void detach(PacketListenerCommon handle) {
            PacketEvents.getAPI().getEventManager().unregisterListener(handle);
        }
    }
}
