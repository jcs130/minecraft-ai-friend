package local.tlmcompat.hybrid;

import com.github.tartaricacid.touhoulittlemaid.entity.passive.EntityMaid;
import java.util.LinkedHashMap;
import java.util.UUID;
import net.minecraft.world.damagesource.DamageSource;
import net.minecraft.world.damagesource.DamageTypes;
import net.minecraft.world.entity.projectile.Projectile;
import org.bukkit.Bukkit;
import org.bukkit.Location;
import org.bukkit.entity.Entity;
import org.bukkit.entity.LivingEntity;
import org.bukkit.entity.Player;

import static local.tlmcompat.hybrid.CompanionCombatFrame.*;

/** A cosmetic side effect. No game writes, chat fallback, viewer permissions or retries. */
final class CompanionCombatEvents {
    private final HybridMaidPlugin host;
    private final LinkedHashMap<UUID, Window> windows = new LinkedHashMap<>();
    private boolean enabled, warned;
    private record Window(int start, int count) {}
    private EntityMaid applying;

    CompanionCombatEvents(HybridMaidPlugin host) {
        this.host = host;
        try {
            host.getServer().getMessenger().registerOutgoingPluginChannel(host, CHANNEL);
            enabled = true;
        } catch (RuntimeException | LinkageError e) { warn(e); }
    }

    void close() {
        enabled = false;
        windows.clear();
        try { host.getServer().getMessenger().unregisterOutgoingPluginChannel(host, CHANNEL); }
        catch (RuntimeException | LinkageError e) { warn(e); }
    }

    private void warn(Throwable e) {
        if (!warned) {
            warned = true;
            host.getLogger().warning("Companion observer event unavailable: " + e.getClass().getSimpleName());
        }
    }

    // The damage callback is synchronous. Do not turn the staff's real damage into a second melee hit.
    void staffDamage(EntityMaid maid, LivingEntity target, double amount, LivingEntity caster) {
        EntityMaid previous = applying;
        applying = maid;
        try { target.damage(amount, caster); }
        finally { applying = previous; }
    }

    void hit(EntityMaid maid, Entity victim, DamageSource source, float amount) {
        if (applying == maid || !Float.isFinite(amount) || amount <= 0) return;
        try {
            var direct = source.getDirectEntity();
            if (direct instanceof Projectile) emit(maid, victim, Action.RANGED, Effect.HIT, null);
            else if (direct == maid && source.is(DamageTypes.MOB_ATTACK))
                emit(maid, victim, Action.MELEE, Effect.HIT, null);
        } catch (RuntimeException | LinkageError e) { warn(e); }
    }

    void staffCast(EntityMaid maid, Entity impact, boolean damaging, String spell) {
        emit(maid, impact, Action.CAST, damaging ? Effect.HIT : Effect.HEAL, spell);
    }

    // Vortex reports success on a Player facade, but gives no measured impact.
    // Resolve the real native body on the server thread. No inference from an aim or command.
    void residentCast(Player facade, String spell) {
        try {
            if (!enabled || !host.isEnabled() || facade == null) return;
            if (!Bukkit.isPrimaryThread()) {
                Bukkit.getScheduler().runTask(host, () -> residentCast(facade, spell));
                return;
            }
            Entity body = Bukkit.getEntity(facade.getUniqueId());
            if (body == null || body instanceof Player) return;
            EntityMaid maid = HybridMaidPlugin.nativeMaid(body);
            if (maid != null && maid.getUUID().equals(facade.getUniqueId()))
                emit(maid, null, Action.CAST, Effect.CAST_ONLY, spell);
        } catch (RuntimeException | LinkageError e) { warn(e); }
    }

    private boolean admit(UUID key, int tick) {
        var w = windows.get(key);
        if (w == null || tick - w.start() >= 20 || tick - w.start() < 0) w = new Window(tick, 0);
        if (w.count() >= 24) return false;
        windows.put(key, new Window(w.start(), w.count() + 1));
        if (windows.size() > 512) windows.pollFirstEntry();
        return true;
    }

    private static Point point(Location p) { return new Point(p.getX(), p.getY(), p.getZ()); }

    private static Body visible(Player viewer, Entity subject, Point eye) {
        if (subject == null || subject.getWorld() != viewer.getWorld()) return null;
        var at = point(subject.getLocation());
        if (!eye.near(at)) return null;
        if (subject != viewer && (!subject.getTrackedBy().contains(viewer) || !viewer.canSee(subject)
                || subject instanceof LivingEntity living && living.isInvisible()
                || !viewer.hasLineOfSight(subject))) return null;
        return new Body(subject.getUniqueId(), subject.getEntityId(), at);
    }

    private Body actor(Player viewer, EntityMaid maid, Point eye) {
        // The voice bridge already handles native/TLM versus the per-viewer Citizens appearance.
        var p = host.trackedVoiceProjection(viewer, maid);
        if (p == null || p.uuid() == null || p.entityId() == null) return null;
        Entity body = p.uuid().equals(maid.getUUID()) ? maid.getBukkitEntity() : Bukkit.getEntity(p.uuid());
        if (body == null || body.getEntityId() != p.entityId() || !p.uuid().equals(body.getUniqueId())) return null;
        return visible(viewer, body, eye);
    }

    private void emit(EntityMaid maid, Entity target, Action action, Effect effect, String spell) {
        try {
            if (!enabled || !host.isEnabled() || !Bukkit.isPrimaryThread() || maid == null
                    || !host.configuredCompanionIdentity(maid) || !maid.isAlive() || maid.isInvisible()
                    || !admit(maid.getUUID(), Bukkit.getCurrentTick())) return;
            var world = maid.getBukkitEntity().getWorld();
            Event event = new Event(UUID.randomUUID(), System.currentTimeMillis(), maid.getUUID(),
                    world.getKey().toString(), action, effect, spell);
            for (Player viewer : world.getPlayers()) {
                try {
                    if (!viewer.isOnline() || viewer.getWorld() != world
                            || !viewer.getListeningPluginChannels().contains(CHANNEL)) continue;
                    Point eye = point(viewer.getLocation());
                    Body actor = actor(viewer, maid, eye);
                    if (actor == null) continue;
                    byte[] bytes = event.encode(eye, actor, visible(viewer, target, eye));
                    if (bytes != null) viewer.sendPluginMessage(host, CHANNEL, bytes);
                } catch (RuntimeException | LinkageError e) { warn(e); }
            }
        } catch (RuntimeException | LinkageError e) { warn(e); }
    }
}
