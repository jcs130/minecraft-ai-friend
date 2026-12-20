package org.afuhome.agentfriend;

import java.lang.reflect.Method;
import java.util.function.Consumer;
import java.util.logging.Level;
import org.bukkit.Bukkit;
import org.bukkit.entity.Mob;
import org.bukkit.entity.Player;

/**
 * Youer can report a lower Bukkit final damage than the health actually
 * deducted with Resistance. Observe the real native death decision after
 * vanilla totems, before loot or any Bukkit death objectives are processed.
 * Do not recompute damage, fire a second damage event or emulate a totem.
 */
final class EncounterDeathGuard {
    private EncounterDeathGuard() {}

    static Runnable attach(AgentFriendPlugin plugin, TrialRescueManager rescue) {
        Class<?> forge;
        try {
            forge=Class.forName("net.neoforged.neoforge.common.NeoForge");
        } catch(ClassNotFoundException paper) {
            return ()->{};
        }
        try {
            Class<?> type=Class.forName("net.neoforged.neoforge.event.entity.living.LivingDeathEvent");
            Class<?> priority=Class.forName("net.neoforged.bus.api.EventPriority");
            Class<?> api=Class.forName("net.neoforged.bus.api.IEventBus");
            Object bus=forge.getField("EVENT_BUS").get(null);
            Class<?> serverPlayer=Class.forName("net.minecraft.server.level.ServerPlayer");
            Method bukkit=Class.forName("net.minecraft.world.entity.Entity").getMethod("getBukkitEntity");
            Method attacker=Class.forName("net.minecraft.world.damagesource.DamageSource").getMethod("getEntity");
            Method victim=type.getMethod("getEntity");
            Method source=type.getMethod("getSource");
            Method cancelled=type.getMethod("isCanceled");
            Method cancel=type.getMethod("setCanceled",boolean.class);
            Method unregister=api.getMethod("unregister",Object.class);
            Consumer<Object> listener=event->{
                if(!Bukkit.isPrimaryThread()||!plugin.isEnabled())return;
                try {
                    Object nativePlayer=victim.invoke(event);
                    if(!serverPlayer.isInstance(nativePlayer)||Boolean.TRUE.equals(cancelled.invoke(event)))return;
                    Object mob=attacker.invoke(source.invoke(event));
                    if(mob==null||!(bukkit.invoke(mob) instanceof Mob enemy)
                            ||!(bukkit.invoke(nativePlayer) instanceof Player player))return;
                    rescue.fieldDeath(player,enemy,()->{
                        try { cancel.invoke(event,true); }
                        catch(ReflectiveOperationException failure){ throw new IllegalStateException(failure); }
                    });
                } catch(ReflectiveOperationException|RuntimeException|LinkageError failure) {
                    plugin.getLogger().log(Level.WARNING,"Field rescue could not process native death",failure);
                }
            };
            api.getMethod("addListener",priority,boolean.class,Class.class,Consumer.class)
                    .invoke(bus,priority.getField("LOWEST").get(null),false,type,listener);
            plugin.getLogger().info("Field encounter native death guard active");
            return ()->{
                try { unregister.invoke(bus,listener); }
                catch(ReflectiveOperationException failure) {
                    plugin.getLogger().warning("Unable to detach field rescue: "+failure);
                }
            };
        } catch(ReflectiveOperationException|RuntimeException|LinkageError failure) {
            plugin.getLogger().log(Level.WARNING,"Native field rescue unavailable",failure);
            return ()->{};
        }
    }
}
