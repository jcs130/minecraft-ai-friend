package city.qideng.growth;

import city.qideng.session.Session;
import java.sql.SQLException;
import java.util.*;
import org.bukkit.Bukkit;
import org.bukkit.Material;
import org.bukkit.NamespacedKey;
import org.bukkit.attribute.Attribute;
import org.bukkit.entity.*;
import org.bukkit.event.*;
import org.bukkit.event.entity.EntityRegainHealthEvent;
import org.bukkit.event.entity.EntityRegainHealthEvent.RegainReason;
import org.bukkit.event.entity.EntityRemoveEvent;
import org.bukkit.event.entity.EntityTeleportEvent;
import org.bukkit.event.player.PlayerQuitEvent;
import org.bukkit.event.player.PlayerChangedWorldEvent;
import org.bukkit.inventory.*;
import org.bukkit.persistence.PersistentDataType;

/**
 * Synchronous server API for trusted companion controllers. A lease is a snapshot,
 * never an authorization token accepted from chat or a model.
 */
public final class GrowthService implements Listener {
    public record Lease(String actor, UUID body, long generation) {}
    public record Profile(Lease lease, boolean learned, int mana, long readyAt, int xp) {}
    public record Permit(Lease lease, UUID target, UUID token) {}
    private record Pair(String actor, UUID target) {}
    static final int COST = 8;
    private static final NamespacedKey ITEM = Objects.requireNonNull(NamespacedKey.fromString("qidenggrowth:garment"));

    private final Book book;
    private final Map<Pair, Permit> permissions = new HashMap<>();
    private final Set<UUID> treated = new HashSet<>();
    private int lastTick;
    private Attempt active;
    private boolean closed;

    private static final class Attempt {
        final Permit permit;
        final Mob caster;
        int events;
        boolean cancelled;
        double amount;
        Attempt(Permit permit, Mob caster) {
            this.permit = permit;
            this.caster = caster;
        }
    }

    GrowthService(Book book) { this.book = book; }

    private void check() {
        if (closed || !Bukkit.isPrimaryThread()) throw new IllegalStateException("growth service unavailable");
    }

    public Profile profile(String actor) throws SQLException {
        check();
        return book.profile(actor);
    }

    /** Only the owning role controller calls this on a real handoff. */
    public Lease bind(String actor, Mob body) throws SQLException {
        check();
        if (active != null || !(body instanceof Villager || body instanceof Horse)
                || !actor.matches("[a-zA-Z0-9_-]{1,48}") || !valid(body))
            throw new IllegalArgumentException("no eligible body");
        var prior = profile(actor);
        var lease = book.bind(actor, body.getUniqueId());
        if (prior != null) forget(prior.lease.body);
        forget(lease.body);
        permissions.keySet().removeIf(key -> key.actor.equals(actor));
        return lease;
    }

    private static boolean valid(LivingEntity entity) {
        return entity != null && entity.isValid() && !entity.isDead() && entity.getHealth() > 0
            && (!(entity instanceof Player p) || Session.ready(p));
    }

    private static boolean available(Mob body) {
        return valid(body) && !body.isSleeping() && body.getFireTicks() <= 0
            && body.getFreezeTicks() == 0 && body.getTarget() == null
            && !(body instanceof Villager v && v.isTrading());
    }

    private static boolean near(Mob body, LivingEntity ally, int blocks) {
        return available(body) && valid(ally) && !body.equals(ally)
            && body.getWorld().equals(ally.getWorld())
            && body.getLocation().distanceSquared(ally.getLocation()) <= blocks * blocks
            && body.hasLineOfSight(ally);
    }

    private static Mob body(Lease lease) {
        return Bukkit.getEntity(lease.body) instanceof Mob mob ? mob : null;
    }

    private boolean current(Lease lease) throws SQLException {
        var p = profile(lease.actor);
        return p != null && lease.equals(p.lease);
    }

    /** NPC controller or the recipient's own player command after explicit consent. */
    public Permit consent(Lease lease, LivingEntity target) throws SQLException {
        check();
        if (!current(lease) || !near(body(lease), target, 6)) return null;
        var permit = new Permit(lease, target.getUniqueId(), UUID.randomUUID());
        permissions.put(new Pair(lease.actor, permit.target), permit);
        return permit;
    }

    public Permit authorization(String actor, UUID target) {
        check();
        Player player = Bukkit.getPlayer(target);
        if (player != null && !Session.ready(player)) return null;
        return permissions.get(new Pair(actor, target));
    }

    public void revoke(String actor, UUID target) {
        check();
        permissions.remove(new Pair(actor, target));
    }

    private void forget(UUID id) {
        permissions.values().removeIf(p -> p.target.equals(id) || p.lease.body.equals(id));
    }

    @EventHandler public void quit(PlayerQuitEvent e) { forget(e.getPlayer().getUniqueId()); }
    @EventHandler public void world(PlayerChangedWorldEvent e) { forget(e.getPlayer().getUniqueId()); }
    @EventHandler public void remove(EntityRemoveEvent e) {
        if (!permissions.isEmpty() && e.getEntity() instanceof LivingEntity) forget(e.getEntity().getUniqueId());
    }
    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void teleport(EntityTeleportEvent e) {
        if (e.getTo() != null && !e.getFrom().getWorld().equals(e.getTo().getWorld()))
            forget(e.getEntity().getUniqueId());
    }

    /** Clinic practice with an available cleric, within three blocks and in view. */
    public String study(Lease lease, String request, Villager teacher) throws SQLException {
        check();
        String fp = lease + "/care-1/" + teacher.getUniqueId();
        String old = book.lookup(lease.actor, request, fp);
        if (old != null) return old;
        if (!current(lease)) return "STALE";
        if (active != null || book.held(lease.actor, teacher.getUniqueId())) return "BUSY";
        if (profile(lease.actor).learned) return "ALREADY_LEARNED";
        if (!available(teacher) || teacher.getProfession() != Villager.Profession.CLERIC
                || !near(body(lease), teacher, 3)) return "NO_LESSON";
        book.learn(lease.actor, request, fp, teacher.getUniqueId(),
            "care-1/clinic/" + teacher.getLocation().toBlockLocation());
        return "LEARNED";
    }

    private static Material garment(Mob mob) {
        return mob instanceof Horse ? Material.LEATHER_HORSE_ARMOR : Material.LEATHER_CHESTPLATE;
    }

    private static boolean accessible(Inventory source) {
        return !(source.getHolder() instanceof Player p) || Session.ready(p);
    }

    /** Trusted controller attests ownership of an existing item before offering it. */
    public UUID registerGarment(Lease lease, Inventory source, int index) throws SQLException {
        check();
        if (!current(lease) || active != null || !available(body(lease))
                || index < 0 || index >= source.getSize() || !accessible(source)) return null;
        ItemStack sourceItem = source.getItem(index);
        if (sourceItem == null || sourceItem.getType() != garment(body(lease))
                || sourceItem.getAmount() != 1 || sourceItem.getPersistentDataContainer().has(ITEM)) return null;
        UUID instance = UUID.randomUUID();
        var stamped = sourceItem.clone();
        if (!stamped.editPersistentDataContainer(tags ->
                tags.set(ITEM, PersistentDataType.STRING, lease.actor + "/" + instance))) return null;
        source.setItem(index, stamped);
        return stamped.equals(source.getItem(index)) ? instance : null;
    }

    /** Move one authorized garment. Never recreate an item from a template. */
    public String equip(Lease lease, String request, Inventory source, int index, UUID instance)
            throws SQLException {
        check();
        String fp = lease + "/equip/" + index + "/" + instance;
        String old = book.lookup(lease.actor, request, fp);
        if (old != null) return old;
        if (!current(lease)) return "STALE";
        if (active != null || book.held(lease.actor, lease.body)) return "BUSY";
        Mob mob = body(lease);
        if (!available(mob) || index < 0 || index >= source.getSize() || !accessible(source)) return "UNAVAILABLE";
        var eq = mob.getEquipment();
        var slot = mob instanceof Horse ? EquipmentSlot.BODY : EquipmentSlot.CHEST;
        var material = garment(mob);
        var original = source.getItem(index);
        if (original == null || original.getAmount() != 1 || original.getType() != material
                || !(lease.actor + "/" + instance).equals(original.getPersistentDataContainer()
                    .get(ITEM, PersistentDataType.STRING))
                || !mob.canUseEquipmentSlot(slot) || !eq.getItem(slot).getType().isAir()) return "UNAVAILABLE";
        var item = original.clone();
        if (!book.reserveItem(lease.actor, request, fp, lease.body, instance,
                "source=1 slot=" + slot + " material=" + material)) return "ALREADY_MOVED";
        source.setItem(index, null);
        eq.setItem(slot, item, true);
        String state = source.getItem(index) == null && eq.getItem(slot).equals(item) ? "EQUIPPED" : "RECONCILE";
        book.finish(lease.actor, request, state, " checked=" + state);
        return state;
    }

    private boolean allowed(Permit p, Mob actor, LivingEntity target) {
        return !closed && p.equals(permissions.get(new Pair(p.lease.actor, p.target)))
            && near(actor, target, 6);
    }

    /**
     * A trained villager offers care at 60% HP, a horse at 40%. The recipient
     * opts in per actor, never globally. A new body needs a fresh grant.
     */
    public String care(Permit permit, String request) throws SQLException {
        check();
        Lease lease = permit.lease;
        String fp = lease + "/care/" + permit.target + "/" + permit.token;
        String old = book.lookup(lease.actor, request, fp);
        if (old != null) return old;
        if (active != null || book.held(lease.actor, permit.target)) return "BUSY";
        var profile = profile(lease.actor);
        if (profile == null || !lease.equals(profile.lease)) return "STALE";
        if (!profile.learned) return "UNLEARNED";
        var caster = body(lease);
        if (!(Bukkit.getEntity(permit.target) instanceof LivingEntity ally) || !allowed(permit, caster, ally))
            return "DENIED";
        if (profile.mana < COST) return "MANA";
        if (profile.readyAt > System.currentTimeMillis()) return "COOLDOWN";
        int tick = Bukkit.getCurrentTick();
        if (lastTick != tick) {
            lastTick = tick;
            treated.clear();
        }
        if (treated.contains(permit.target)) return "COMPETING";
        double before = ally.getHealth();
        double max = ally.getAttribute(Attribute.MAX_HEALTH).getValue();
        if (before > max * (caster instanceof Horse ? 0.4 : 0.6)) return "WAIT";
        double amount = Math.min(4.0, max - before);
        var attempt = new Attempt(permit, caster);
        book.begin(lease.actor, request, fp, permit.target, COST, "before=" + before);
        active = attempt;
        treated.add(permit.target);
        try {
            ally.heal(amount, RegainReason.CUSTOM);  // Paper returns void, may be vetoed.
            double gain = ally.getHealth() - before;
            String result = "RECONCILE";
            if (attempt.events == 1) {
                if (attempt.cancelled && gain == 0) result = "CANCELLED";
                if (!attempt.cancelled && attempt.amount == amount && Math.abs(gain - amount) < 1e-5
                        && allowed(permit, caster, ally)) result = "APPLIED";
            }
            book.finish(lease.actor, request, result, " api=void events=" + attempt.events
                + " cancelled=" + attempt.cancelled + " amount=" + attempt.amount + " gain=" + gain);
            return result;
        } finally {
            active = null;
        }
    }

    private boolean matches(EntityRegainHealthEvent e) {
        return active != null && active.permit.target.equals(e.getEntity().getUniqueId())
            && e.getRegainReason() == RegainReason.CUSTOM;
    }

    @EventHandler(priority = EventPriority.HIGHEST)
    public void guard(EntityRegainHealthEvent e) {
        if (matches(e) && !allowed(active.permit, active.caster, (LivingEntity)e.getEntity()))
            e.setCancelled(true);
    }

    @EventHandler(priority = EventPriority.MONITOR)
    public void observe(EntityRegainHealthEvent e) {
        if (!matches(e)) return;
        active.events++;
        active.cancelled = e.isCancelled();
        active.amount = e.getAmount();
    }

    void close() {
        closed = true;
        permissions.clear();
        treated.clear();
    }
}
