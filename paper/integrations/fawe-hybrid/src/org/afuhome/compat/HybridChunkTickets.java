package org.afuhome.compat;

import java.lang.reflect.Field;
import net.minecraft.server.level.TicketType;
import net.minecraft.util.Unit;

/**
 * Resolves Moonrise's UNLOAD_COOLDOWN ticket on Paper and falls back to a
 * standard TicketType on hybrid servers such as Youer 1.21.1.
 */
public final class HybridChunkTickets {
    private static final TicketType<Unit> UNLOAD_COOLDOWN = resolveUnloadCooldown();

    private HybridChunkTickets() { }

    public static TicketType<Unit> unloadCooldown() {
        return UNLOAD_COOLDOWN;
    }

    @SuppressWarnings("unchecked")
    private static TicketType<Unit> resolveUnloadCooldown() {
        try {
            Class<?> holderManager = Class.forName(
                "ca.spottedleaf.moonrise.patches.chunk_system.scheduling.ChunkHolderManager");
            Field field = holderManager.getField("UNLOAD_COOLDOWN");
            Object value = field.get(null);
            if (value instanceof TicketType<?> ticket) {
                return (TicketType<Unit>) ticket;
            }
        } catch (ReflectiveOperationException | LinkageError ignored) {
            // Hybrid servers without Moonrise use a standard TicketType instance.
        }
        return TicketType.create("fawe_unload_cooldown", (a, b) -> 0, 100);
    }
}
