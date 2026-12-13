package org.afuhome.agentfriend;

import java.util.UUID;
import java.util.HashMap;
import java.util.Map;
import io.papermc.paper.event.player.PrePlayerAttackEntityEvent;
import org.bukkit.Bukkit;
import org.bukkit.GameMode;
import org.bukkit.NamespacedKey;
import org.bukkit.entity.Player;
import org.bukkit.entity.Projectile;
import org.bukkit.entity.Trident;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.entity.EntityDamageByEntityEvent;
import org.bukkit.event.entity.EntityDeathEvent;
import org.bukkit.event.entity.EntityShootBowEvent;
import org.bukkit.event.entity.ProjectileLaunchEvent;
import org.bukkit.event.entity.EntityDamageEvent.DamageCause;
import org.bukkit.event.player.PlayerQuitEvent;
import org.bukkit.persistence.PersistentDataType;

/** No mob scans/timers. Projectile evidence travels with the real projectile, including saved chunks. */
final class CombatObjectiveEvents implements Listener {
    private final AgentFriendPlugin plugin;
    private final NamespacedKey ownerKey, weaponKey, tokenKey, shotKey, hitOwnerKey, hitWeaponKey, hitTokenKey, hitTimeKey;
    private final NamespacedKey compOwnerKey, compTimeKey;
    private static final long COMPANION_ASSIST_WINDOW_MS = 15_000L;
    private static final double COMPANION_CREDIT_RANGE_SQ = 24.0 * 24.0;
    private record Attack(UUID target, String weapon, String token, int tick) { }
    private record CompanionCredit(String weapon, String attack) { }
    private final Map<UUID, Attack> attacks = new HashMap<>();
    CombatObjectiveEvents(AgentFriendPlugin plugin) {
        this.plugin = plugin;
        ownerKey = key("contract_shot_owner"); weaponKey = key("contract_shot_weapon");
        tokenKey = key("contract_shot_step"); shotKey = key("contract_shot_time");
        hitOwnerKey = key("contract_hit_owner"); hitWeaponKey = key("contract_hit_weapon"); hitTokenKey = key("contract_hit_step");
        hitTimeKey = key("contract_hit_time");
        compOwnerKey = key("contract_comp_owner"); compTimeKey = key("contract_comp_time");
    }
    private NamespacedKey key(String name) { return new NamespacedKey(plugin, name); }
    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void attack(PrePlayerAttackEntityEvent event) {
        Player p = event.getPlayer(); attacks.remove(p.getUniqueId());
        if (!event.willAttack() || p.getGameMode() != GameMode.SURVIVAL || plugin.taskMarket().combat(p) == null) return;
        attacks.put(p.getUniqueId(), new Attack(event.getAttacked().getUniqueId(),
                p.getInventory().getItemInMainHand().getType().name(), plugin.taskMarket().stepToken(p), Bukkit.getCurrentTick()));
    }
    @EventHandler public void quit(PlayerQuitEvent event) { attacks.remove(event.getPlayer().getUniqueId()); }
    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void bow(EntityShootBowEvent event) {
        if (!(event.getEntity() instanceof Player p) || event.getBow() == null) return;
        shot(p, event.getProjectile(), event.getBow().getType().name());
    }
    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void trident(ProjectileLaunchEvent event) {
        if (event.getEntity() instanceof Trident t && t.getShooter() instanceof Player p)
            shot(p, t, t.getItemStack().getType().name());
    }
    private void shot(Player p, org.bukkit.entity.Entity projectile, String weapon) {
        if (p.getGameMode() != GameMode.SURVIVAL || plugin.taskMarket().combat(p) == null) return;
        var data = projectile.getPersistentDataContainer();
        data.set(ownerKey, PersistentDataType.STRING, p.getUniqueId().toString());
        data.set(weaponKey, PersistentDataType.STRING, weapon);
        data.set(tokenKey, PersistentDataType.STRING, plugin.taskMarket().stepToken(p));
        data.set(shotKey, PersistentDataType.LONG, System.currentTimeMillis());
    }
    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void hit(EntityDamageByEntityEvent event) {
        if (event.getFinalDamage() <= 0) return;
        if (!(event.getDamager() instanceof Player p)) {
            UUID compOwner = companionOwner(event.getDamager());
            if (compOwner != null) {
                var data = event.getEntity().getPersistentDataContainer();
                data.set(compOwnerKey, PersistentDataType.STRING, compOwner.toString());
                data.set(compTimeKey, PersistentDataType.LONG, System.currentTimeMillis());
            }
            return;
        }
        // Record the weapon at damage time. EntityDeath can run after other listeners have
        // changed the held slot. A player switching to a sword afterwards proves nothing.
        var data = event.getEntity().getPersistentDataContainer();
        data.remove(hitOwnerKey); data.remove(hitWeaponKey); data.remove(hitTokenKey); data.remove(hitTimeKey);
        if (p.getGameMode() != GameMode.SURVIVAL || plugin.taskMarket().combat(p) == null) return;
        Attack attack = attacks.get(p.getUniqueId());
        if (attack == null || attack.tick != Bukkit.getCurrentTick() || !attack.token.equals(plugin.taskMarket().stepToken(p))
                || !(event.getCause() == DamageCause.ENTITY_ATTACK && attack.target.equals(event.getEntity().getUniqueId())
                || event.getCause() == DamageCause.ENTITY_SWEEP_ATTACK)) return;
        data.set(hitOwnerKey, PersistentDataType.STRING, p.getUniqueId().toString());
        data.set(hitWeaponKey, PersistentDataType.STRING, attack.weapon);
        data.set(hitTokenKey, PersistentDataType.STRING, plugin.taskMarket().stepToken(p));
        data.set(hitTimeKey, PersistentDataType.LONG, System.currentTimeMillis());
    }
    private static org.bukkit.entity.Entity unwrapDamager(org.bukkit.entity.Entity damager) {
        if (damager instanceof Projectile proj && proj.getShooter() instanceof org.bukkit.entity.Entity shooter) {
            return shooter;
        }
        if (damager instanceof org.bukkit.entity.AreaEffectCloud cloud && cloud.getSource() instanceof org.bukkit.entity.Entity src) {
            return src;
        }
        return damager;
    }
    static UUID companionOwner(org.bukkit.entity.Entity damager) {
        damager = unwrapDamager(damager);
        if (damager == null || damager instanceof Player) return null;
        if (damager instanceof org.bukkit.entity.Tameable tame && tame.isTamed() && tame.getOwner() != null) {
            return tame.getOwner().getUniqueId();
        }
        try {
            Object handle = damager.getClass().getMethod("getHandle").invoke(damager);
            if (handle != null) {
                Object owner = handle.getClass().getMethod("getOwnerUUID").invoke(handle);
                if (owner instanceof UUID uid) return uid;
            }
        } catch (ReflectiveOperationException ignored) { /* Non-companion entity. */ }
        return null;
    }

    private CompanionCredit resolveCompanionCredit(Player owner, org.bukkit.entity.Entity enemy,
                                                   org.bukkit.entity.Entity lethalDamager,
                                                   CombatObjectives.Spec spec, String token) {
        if (owner == null || !owner.isOnline() || owner.isDead() || owner.getGameMode() != GameMode.SURVIVAL) return null;
        if (spec == null || token == null || token.isEmpty()) return null;
        String mob = enemy.getType().name();
        var data = enemy.getPersistentDataContainer();
        long hitAt = data.getOrDefault(hitTimeKey, PersistentDataType.LONG, 0L);
        String hitWeapon = data.get(hitWeaponKey, PersistentDataType.STRING);
        if (owner.getUniqueId().toString().equals(data.get(hitOwnerKey, PersistentDataType.STRING))
                && token.equals(data.get(hitTokenKey, PersistentDataType.STRING))
                && System.currentTimeMillis() - hitAt <= COMPANION_ASSIST_WINDOW_MS
                && hitWeapon != null && spec.matches(mob, hitWeapon, "melee")) {
            return new CompanionCredit(hitWeapon, "melee");
        }
        // Companion kills count directly when the owner is fighting alongside within 24 blocks
        // and either the owner or the companion carries a matching weapon for the commission.
        if (!owner.getWorld().equals(enemy.getWorld())
                || owner.getLocation().distanceSquared(enemy.getLocation()) > COMPANION_CREDIT_RANGE_SQ) {
            return null;
        }
        String preferredAttack = "projectile".equals(spec.attack()) ? "projectile" : "melee";
        String held = owner.getInventory().getItemInMainHand().getType().name();
        if (spec.matches(mob, held, preferredAttack)) return new CompanionCredit(held, preferredAttack);
        org.bukkit.entity.Entity actor = unwrapDamager(lethalDamager);
        if (actor instanceof org.bukkit.entity.LivingEntity living && living.getEquipment() != null) {
            var compItem = living.getEquipment().getItemInMainHand();
            if (compItem != null) {
                String compWeapon = compItem.getType().name();
                if (spec.matches(mob, compWeapon, preferredAttack)) return new CompanionCredit(compWeapon, preferredAttack);
            }
        }
        for (var item : owner.getInventory().getStorageContents()) {
            if (item == null || item.getType().isAir()) continue;
            String candidate = item.getType().name();
            if (spec.matches(mob, candidate, preferredAttack)) return new CompanionCredit(candidate, preferredAttack);
        }
        return null;
    }

    @EventHandler(priority = EventPriority.MONITOR)
    public void death(EntityDeathEvent event) {
        var enemy = event.getEntity(); Player killer = enemy.getKiller();
        if (killer == null) {
            org.bukkit.entity.Entity lethalDamager = enemy.getLastDamageCause() instanceof EntityDamageByEntityEvent lethalComp
                    ? lethalComp.getDamager() : null;
            UUID compOwner = companionOwner(lethalDamager);
            if (compOwner == null) {
                var data = enemy.getPersistentDataContainer();
                long compAt = data.getOrDefault(compTimeKey, PersistentDataType.LONG, 0L);
                String savedOwner = data.get(compOwnerKey, PersistentDataType.STRING);
                if (savedOwner != null && System.currentTimeMillis() - compAt <= COMPANION_ASSIST_WINDOW_MS) {
                    try { compOwner = UUID.fromString(savedOwner); } catch (IllegalArgumentException ignored) { }
                }
            }
            if (compOwner != null) {
                Player owner = Bukkit.getPlayer(compOwner);
                if (owner != null) {
                    CombatObjectives.Spec spec = plugin.taskMarket().combat(owner);
                    String token = plugin.taskMarket().stepToken(owner);
                    CompanionCredit credit = resolveCompanionCredit(owner, enemy, lethalDamager, spec, token);
                    if (credit != null) {
                        plugin.taskMarket().combatKill(owner, enemy.getUniqueId(), enemy.getType().name(),
                                credit.weapon(), credit.attack(), token);
                    }
                }
            }
            return;
        }
        if (killer.isDead() || killer.getGameMode() != GameMode.SURVIVAL) return;
        CombatObjectives.Spec spec = plugin.taskMarket().combat(killer);
        if (spec == null) return;
        if (!(enemy.getLastDamageCause() instanceof EntityDamageByEntityEvent lethal)) {
            var data = enemy.getPersistentDataContainer();
            long compAt = data.getOrDefault(compTimeKey, PersistentDataType.LONG, 0L);
            if (killer.getUniqueId().toString().equals(data.get(compOwnerKey, PersistentDataType.STRING))
                    && System.currentTimeMillis() - compAt <= COMPANION_ASSIST_WINDOW_MS) {
                String token = plugin.taskMarket().stepToken(killer);
                CompanionCredit credit = resolveCompanionCredit(killer, enemy, null, spec, token);
                if (credit != null) {
                    plugin.taskMarket().combatKill(killer, enemy.getUniqueId(), enemy.getType().name(),
                            credit.weapon(), credit.attack(), token);
                    return;
                }
            }
            plugin.taskMarket().combatRejected(killer, enemy.getType().name(), null, "environment", "ATTACK_METHOD_MISMATCH"); return;
        }
        String token = plugin.taskMarket().stepToken(killer), weapon, attack;
        if (lethal.getDamager() == killer) {
            var data = enemy.getPersistentDataContainer();
            if (!killer.getUniqueId().toString().equals(data.get(hitOwnerKey, PersistentDataType.STRING))
                    || !token.equals(data.get(hitTokenKey, PersistentDataType.STRING))) {
                plugin.taskMarket().combatRejected(killer, enemy.getType().name(), null, lethal.getCause().name(), "MELEE_EVIDENCE_MISSING"); return;
            }
            weapon = data.get(hitWeaponKey, PersistentDataType.STRING); attack = "melee";
        } else if (lethal.getDamager() instanceof Projectile arrow && arrow.getShooter() instanceof Player shooter
                && shooter.getUniqueId().equals(killer.getUniqueId())) {
            var data = arrow.getPersistentDataContainer();
            if (!killer.getUniqueId().toString().equals(data.get(ownerKey, PersistentDataType.STRING))
                    || !token.equals(data.get(tokenKey, PersistentDataType.STRING))
                    || data.getOrDefault(shotKey, PersistentDataType.LONG, 0L) < plugin.taskMarket().stepStarted(killer)) {
                plugin.taskMarket().combatRejected(killer, enemy.getType().name(), null, "projectile", "PROJECTILE_EVIDENCE_MISSING"); return;
            }
            weapon = data.get(weaponKey, PersistentDataType.STRING); attack = "projectile";
        } else if (killer.getUniqueId().equals(companionOwner(lethal.getDamager()))) {
            CompanionCredit credit = resolveCompanionCredit(killer, enemy, lethal.getDamager(), spec, token);
            if (credit == null) {
                plugin.taskMarket().combatRejected(killer, enemy.getType().name(), null, "companion", "WEAPON_MISMATCH"); return;
            }
            weapon = credit.weapon(); attack = credit.attack();
        } else {
            // The gameplay action may succeed while this commission receives no proof.
            plugin.taskMarket().combatRejected(killer, enemy.getType().name(), null, lethal.getCause().name(), "ATTACK_METHOD_MISMATCH"); return;
        }
        if (spec.matches(enemy.getType().name(), weapon, attack))
            plugin.taskMarket().combatKill(killer, enemy.getUniqueId(), enemy.getType().name(), weapon, attack, token);
        else plugin.taskMarket().combatRejected(killer, enemy.getType().name(), weapon, attack,
                spec.mismatch(enemy.getType().name(), weapon, attack));
    }
}
