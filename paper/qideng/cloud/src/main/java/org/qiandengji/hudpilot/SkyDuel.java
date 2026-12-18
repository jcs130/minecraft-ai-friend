package org.qiandengji.hudpilot;

import java.time.Duration;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ThreadLocalRandom;
import java.util.logging.Level;
import net.kyori.adventure.bossbar.BossBar;
import net.kyori.adventure.key.Key;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.event.ClickEvent;
import net.kyori.adventure.text.format.NamedTextColor;
import net.kyori.adventure.title.Title;
import org.bukkit.Bukkit;
import org.bukkit.Input;
import org.bukkit.Location;
import org.bukkit.NamespacedKey;
import org.bukkit.Particle;
import org.bukkit.Sound;
import org.bukkit.World;
import org.bukkit.entity.Player;
import org.bukkit.event.Event;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.block.Action;
import org.bukkit.event.entity.EntityDamageByEntityEvent;
import org.bukkit.event.entity.EntityDamageEvent;
import org.bukkit.event.player.PlayerChangedWorldEvent;
import org.bukkit.event.player.PlayerInteractEvent;
import org.bukkit.event.player.PlayerQuitEvent;
import org.bukkit.event.player.PlayerTeleportEvent;
import org.bukkit.inventory.EquipmentSlot;
import org.bukkit.inventory.ItemStack;
import org.bukkit.persistence.PersistentDataType;
import org.bukkit.scheduler.BukkitTask;
import org.bukkit.util.Vector;

/**
 * Fair East Arena 1v1 PvP duels (/sky duel) with temporary loadout isolation,
 * anti-win-trade daily ELO gating, and shared SkyCombatRules evaluation.
 */
final class SkyDuel implements Listener {
    static final int LIMIT = 90;
    private static final long INVITE_TTL_MS = 30_000L;
    private static final double PVP_DAMAGE_SCALE = 0.70;
    private static final List<String> VFX_DODGE = List.of("sr_ribbon");

    private record Invite(UUID challengerId, String challengerName, String id, long expiresAtMs) {}

    private static final class Fighter {
        final Player player;
        final UUID uuid;
        final String name;
        final SkyMenus.ArenaStats stats;
        final SkyCombatRules.CombatProfile combatProfile;
        final SkyCombatRules.CombatState combat = new SkyCombatRules.CombatState();
        final String archetype;
        final int maxHp;
        final BossBar bar = BossBar.bossBar(Component.empty(), 1, BossBar.Color.PURPLE, BossBar.Overlay.PROGRESS);
        int hp, hits, dodgeUntil;
        long nextHitMs, ironBarkUntilMs;
        boolean usedVitalDew, usedIronBark, cloakBoostActive;

        Fighter(Player player, SkyMenus.ArenaStats stats, long nowMs) {
            this.player = player;
            this.uuid = player.getUniqueId();
            this.name = player.getName();
            this.stats = stats;
            this.combatProfile = SkyCombatRules.CombatProfile.from(stats);
            this.archetype = stats.weapon().archetype();
            this.maxHp = stats.maxHp();
            this.hp = this.maxHp;
            this.combat.initForMatch(this.combatProfile, nowMs);
        }

        int effectiveArm(long nowMs) {
            return stats.arm() + (nowMs < ironBarkUntilMs ? 20 : 0);
        }
    }

    private static final class DuelSession {
        final Fighter a, b;
        final long started = System.nanoTime();
        int age;
        boolean finished;

        DuelSession(Fighter a, Fighter b) {
            this.a = a;
            this.b = b;
        }

        Fighter fighterOf(UUID id) {
            return id.equals(a.uuid) ? a : id.equals(b.uuid) ? b : null;
        }

        Fighter opponentOf(UUID id) {
            return id.equals(a.uuid) ? b : id.equals(b.uuid) ? a : null;
        }

        int seconds() {
            return (int) ((System.nanoTime() - started) / 1_000_000_000L);
        }
    }

    private final SkyCity plugin;
    private final World sky;
    private final HubStore store;
    private final ContentRegistry catalog;
    private final SkyGear gear;
    private final SkyCourt court;
    private final Map<UUID, Invite> pendingByTarget = new HashMap<>();
    private final Map<UUID, DuelSession> activeByPlayer = new HashMap<>();
    private final Set<String> dailyRankedPairs = new HashSet<>();
    private final NamespacedKey winDayKey;
    private final BukkitTask timer;
    private boolean closed;

    SkyDuel(SkyCity plugin, World sky, HubStore store, ContentRegistry catalog, SkyGear gear, SkyCourt court) {
        this.plugin = plugin;
        this.sky = sky;
        this.store = store;
        this.catalog = catalog;
        this.gear = gear;
        this.court = court;
        this.winDayKey = new NamespacedKey("qideng", "sky_win_duel");
        this.timer = Bukkit.getScheduler().runTaskTimer(plugin, this::tick, 2L, 2L);
    }

    boolean isInDuel(Player p) {
        return p != null && activeByPlayer.containsKey(p.getUniqueId());
    }

    static int decideTimeoutWinner(int hpA, int maxHpA, int hpB, int maxHpB) {
        if (maxHpA <= 0 || maxHpB <= 0) {
            return Integer.compare(hpA, hpB);
        }
        long lhs = (long) hpA * maxHpB;
        long rhs = (long) hpB * maxHpA;
        return Long.compare(lhs, rhs);
    }

    static String rankedPairKey(String day, UUID winner, UUID loser) {
        return (day == null ? "" : day) + ":" + winner + ":" + loser;
    }

    static String formatDuelReplayJson(String opponentName, int durationSec, int hits, String result) {
        String safeOpp = opponentName == null ? "" : opponentName.replaceAll("[\"\\\\]", "");
        return "{\"guardian\":\"pvp_duel\",\"opponent\":\"" + safeOpp
                + "\",\"durationSec\":" + Math.max(0, durationSec)
                + ",\"hits\":" + Math.max(0, hits)
                + ",\"result\":\"" + (result == null ? "KO" : result) + "\"}";
    }

    void command(Player p, String[] args) {
        if (!court.isReadyPlayer(p)) {
            p.sendMessage("请先在浮空岛以正常状态再发起或响应 1v1 约战。");
            return;
        }
        if (args.length <= 1) {
            p.sendMessage("用法：/sky duel <玩家名> | accept <邀请编号> | decline <邀请编号> | leave");
            return;
        }
        String sub = args[1];
        if ("leave".equalsIgnoreCase(sub)) {
            DuelSession s = activeByPlayer.get(p.getUniqueId());
            if (s == null) {
                p.sendMessage("你当前不在 1v1 约战中。");
                return;
            }
            Fighter me = s.fighterOf(p.getUniqueId());
            Fighter opp = s.opponentOf(p.getUniqueId());
            finish(s, opp, me, "FORFEIT");
            return;
        }
        if ("decline".equalsIgnoreCase(sub) || "accept".equalsIgnoreCase(sub)) {
            UUID target = p.getUniqueId();
            long now = System.currentTimeMillis();
            Invite inv = pendingByTarget.get(target);
            if (inv == null || now >= inv.expiresAtMs()) {
                pendingByTarget.remove(target);
                p.sendMessage("这份约战邀请已失效。");
                return;
            }
            // Old chat buttons have no ID. They may show the current offer, never answer it.
            if (args.length == 2) {
                p.sendMessage("尚未应答，请核对当前对手后再选择。");
                showInvite(p, inv);
                return;
            }
            if (args.length != 3 || !inv.id().equals(args[2])) {
                p.sendMessage("这份约战邀请已失效，请使用最新邀请上的按钮。");
                return;
            }
            pendingByTarget.remove(target);
            if ("accept".equalsIgnoreCase(sub)) acceptInvite(p, inv, now);
            else declineInvite(p, inv);
            return;
        }
        if (args.length != 2) {
            p.sendMessage("用法：/sky duel <玩家名> | accept <邀请编号> | decline <邀请编号> | leave");
            return;
        }
        sendInvite(p, sub);
    }

    private void sendInvite(Player p, String targetName) {
        if (!court.isEligiblePlayer(p) || court.isBusy(p) || isInDuel(p)) {
            p.sendMessage("请先结束当前擂台/木桩/约战或恢复步行状态后再发起约战。");
            return;
        }
        Player target = Bukkit.getPlayerExact(targetName);
        if (target == null || !target.isOnline()) {
            p.sendMessage("玩家 [" + targetName + "] 当前不在线。");
            return;
        }
        if (target.getUniqueId().equals(p.getUniqueId())) {
            p.sendMessage("不能向自己发起约战。");
            return;
        }
        if (!court.isEligiblePlayer(target) || court.isBusy(target) || isInDuel(target)) {
            p.sendMessage("对方当前不在浮空岛或正在忙碌，无法接收约战。");
            return;
        }
        long exp = System.currentTimeMillis() + INVITE_TTL_MS;
        Invite inv = new Invite(p.getUniqueId(), p.getName(), UUID.randomUUID().toString().substring(24), exp);
        pendingByTarget.put(target.getUniqueId(), inv);
        p.sendMessage(Component.text("已向 " + target.getName() + " 发出东斗技场 1v1 约战邀请（30 秒内有效）。", NamedTextColor.GOLD));
        showInvite(target, inv);
        target.playSound(target, Sound.BLOCK_NOTE_BLOCK_CHIME, 0.7f, 1.3f);
    }

    private static void showInvite(Player target, Invite inv) {
        target.sendMessage(Component.text(inv.challengerName() + " 向你发起东斗技场 1v1 切磋约战！", NamedTextColor.GOLD)
                .append(Component.text(" 〔接受约战〕", NamedTextColor.GREEN).clickEvent(ClickEvent.runCommand("/sky duel accept " + inv.id())))
                .append(Component.text(" 〔婉拒〕", NamedTextColor.RED).clickEvent(ClickEvent.runCommand("/sky duel decline " + inv.id())))
                .append(Component.text(" 邀请编号 " + inv.id(), NamedTextColor.GRAY)));
    }

    private void declineInvite(Player p, Invite inv) {
        p.sendMessage("已婉拒 " + inv.challengerName() + " 的约战邀请。");
        Player chall = Bukkit.getPlayer(inv.challengerId());
        if (chall != null && chall.isOnline()) {
            chall.sendMessage(p.getName() + " 婉拒了你的 1v1 约战邀请。");
        }
    }

    private void acceptInvite(Player p, Invite inv, long now) {
        Player chall = Bukkit.getPlayer(inv.challengerId());
        if (chall == null || !court.isEligiblePlayer(chall) || court.isBusy(chall) || isInDuel(chall)) {
            p.sendMessage("发起方当前已无法入场，约战取消。");
            return;
        }
        if (!court.isEligiblePlayer(p) || court.isBusy(p) || isInDuel(p)) {
            p.sendMessage("请先退出当前试炼或恢复步行状态再接受约战。");
            return;
        }
        if (store.getProfile(chall.getUniqueId()) == null || store.getProfile(p.getUniqueId()) == null) {
            p.sendMessage("浮岛档案尚未就绪，请稍后再试。");
            return;
        }
        if (!court.clear(45, 96, 4) || !court.clear(55, 96, 4)) {
            p.sendMessage("东斗技场当前地面未就绪，请靠近广场再试。");
            return;
        }
        Location spotA = new Location(sky, 45.5, 96.0, 4.5, -90f, 0f);
        Location spotB = new Location(sky, 55.5, 96.0, 4.5, 90f, 0f);
        if (!chall.teleport(spotA) || !p.teleport(spotB)
                || !court.isEligiblePlayer(chall) || !court.isEligiblePlayer(p)
                || !court.inside(chall.getLocation()) || !court.inside(p.getLocation())) {
            p.sendMessage("未能安全进入东斗技场，1v1 约战取消。");
            return;
        }

        SkyMenus.ArenaStats statsA = SkyMenus.computeStats(chall, catalog, store);
        SkyMenus.ArenaStats statsB = SkyMenus.computeStats(p, catalog, store);
        Fighter fa = new Fighter(chall, statsA, now);
        Fighter fb = new Fighter(p, statsB, now);
        DuelSession s = new DuelSession(fa, fb);
        clearInvites(fa.uuid);
        clearInvites(fb.uuid);
        activeByPlayer.put(fa.uuid, s);
        activeByPlayer.put(fb.uuid, s);
        gear.equipArenaLoadout(chall, statsA);
        gear.equipArenaLoadout(p, statsB);
        chall.showBossBar(fa.bar);
        p.showBossBar(fb.bar);
        updateBars(s, now);

        String banner = "东斗技场 1v1 约战开始！" + chall.getName() + " vs " + p.getName() + "（限时 " + LIMIT + " 秒，体验装全隔离）";
        chall.sendMessage(Component.text(banner, NamedTextColor.GOLD));
        p.sendMessage(Component.text(banner, NamedTextColor.GOLD));
        chall.playSound(chall, Sound.BLOCK_ANVIL_USE, 0.55f, 1.2f);
        p.playSound(p, Sound.BLOCK_ANVIL_USE, 0.55f, 1.2f);
    }

    @EventHandler(priority = EventPriority.NORMAL, ignoreCancelled = true)
    public void hit(EntityDamageByEntityEvent e) {
        if (!(e.getEntity() instanceof Player defPlayer) || !(e.getDamager() instanceof Player atkPlayer)) return;
        DuelSession s = activeByPlayer.get(atkPlayer.getUniqueId());
        if (s == null || s != activeByPlayer.get(defPlayer.getUniqueId()) || atkPlayer == defPlayer) return;
        e.setCancelled(true);
        if (e.getCause() != EntityDamageEvent.DamageCause.ENTITY_ATTACK) return;
        Fighter atk = s.fighterOf(atkPlayer.getUniqueId());
        Fighter def = s.fighterOf(defPlayer.getUniqueId());
        if (atk != null && def != null) {
            performPrimary(s, atk, def, false);
        }
    }

    @EventHandler(priority = EventPriority.NORMAL)
    public void interactUse(PlayerInteractEvent e) {
        if (e.useItemInHand() == Event.Result.DENY || e.getHand() != EquipmentSlot.HAND) return;
        Player p = e.getPlayer();
        DuelSession s = activeByPlayer.get(p.getUniqueId());
        if (s == null || !court.isReadyPlayer(p) || !gear.inMode(p, "arena")) return;
        ItemStack held = e.getItem();
        if (!SkyGear.isTempItem(held)) return;
        String role = SkyGear.tempRole(held);
        Action act = e.getAction();
        Fighter me = s.fighterOf(p.getUniqueId());
        Fighter opp = s.opponentOf(p.getUniqueId());
        if (me == null || opp == null) return;

        if (act == Action.LEFT_CLICK_AIR || act == Action.LEFT_CLICK_BLOCK) {
            if ("arena_weapon".equals(role) && ("STAFF".equals(me.archetype) || "CROSSBOW".equals(me.archetype))) {
                e.setUseItemInHand(Event.Result.DENY);
                performPrimary(s, me, opp, true);
            }
            return;
        }
        if (act != Action.RIGHT_CLICK_AIR && act != Action.RIGHT_CLICK_BLOCK) return;
        if ("arena_dodge".equals(role)) {
            e.setUseItemInHand(Event.Result.DENY);
            triggerDodge(p);
            return;
        }
        if ("arena_potion_dew".equals(role) || "arena_potion_bark".equals(role)) {
            e.setUseItemInHand(Event.Result.DENY);
            usePotion(me, role);
            return;
        }
        if ("arena_skill".equals(role) || ("arena_weapon".equals(role) && !"GREATSWORD".equals(me.archetype))) {
            e.setUseItemInHand(Event.Result.DENY);
            executeSkill(s, me, opp);
        }
    }

    private void usePotion(Fighter f, String role) {
        Player p = f.player;
        if (p.getCooldown(SkyGear.CD_POTION) > 0) return;
        if ("arena_potion_dew".equals(role)) {
            if (f.usedVitalDew || !SkyMenus.consumeAlchemyStock(p, "potion_vital_dew")) return;
            f.usedVitalDew = true;
            int heal = Math.max(1, (int) Math.round(f.maxHp * 0.38));
            f.hp = Math.min(f.maxHp, f.hp + heal);
            p.setCooldown(SkyGear.CD_POTION, 30);
            gear.syncArenaAlchemySlots(p, f.archetype, f.usedVitalDew, f.usedIronBark);
            p.playSound(p, Sound.ENTITY_GENERIC_DRINK, 0.7f, 1.15f);
            p.spawnParticle(Particle.HEART, p.getLocation().add(0, 1.5, 0), 8, 0.3, 0.25, 0.3, 0.0);
            p.sendActionBar(Component.text("活力星露生效！体力 +" + heal + " (" + f.hp + "/" + f.maxHp + ")", NamedTextColor.GREEN));
            return;
        }
        if (f.usedIronBark || !SkyMenus.consumeAlchemyStock(p, "potion_iron_bark")) return;
        f.usedIronBark = true;
        f.ironBarkUntilMs = System.currentTimeMillis() + 60_000L;
        p.setCooldown(SkyGear.CD_POTION, 30);
        gear.syncArenaAlchemySlots(p, f.archetype, f.usedVitalDew, f.usedIronBark);
        p.playSound(p, Sound.ITEM_ARMOR_EQUIP_IRON, 0.7f, 0.9f);
        p.spawnParticle(Particle.ENCHANT, p.getLocation().add(0, 1.2, 0), 14, 0.35, 0.35, 0.35, 0.2);
        p.sendActionBar(Component.text("坚壁抗性生效！60 秒内 ARM +20", NamedTextColor.AQUA));
    }

    private boolean consumeArcaneBolt(Fighter f) {
        if (!"CROSSBOW".equals(f.archetype) || !SkyMenus.consumeAlchemyStock(f.player, "ammo_arcane_bolt")) {
            return false;
        }
        gear.syncArenaAlchemySlots(f.player, f.archetype, f.usedVitalDew, f.usedIronBark);
        return true;
    }

    private void performPrimary(DuelSession s, Fighter atk, Fighter def, boolean rangedCheck) {
        long now = System.currentTimeMillis();
        if (s.finished || now < atk.nextHitMs
                || !SkyCourt.checkPrimaryTarget(atk.player, def.player, atk.archetype, rangedCheck)) {
            return;
        }
        atk.nextHitMs = now + SkyCourt.attackIntervalMs(atk.archetype);
        atk.hits++;
        boolean finisher = atk.hits % 3 == 0;
        double mult = finisher ? 1.35 : 1.0;
        boolean arcaneBolt = consumeArcaneBolt(atk);
        double extraMult = (arcaneBolt ? 1.10 : 1.0) * PVP_DAMAGE_SCALE;
        SkyCombatRules.StrikeResult res = SkyCombatRules.resolveOffensiveStrike(
                atk.combatProfile, atk.combat, def.effectiveArm(now), mult, true, finisher, false, false,
                atk.hp < atk.maxHp, extraMult, now, ThreadLocalRandom.current().nextDouble());
        if (rangedCheck) {
            SkyCourt.spawnRangedTrail(atk.player, atk.player.getEyeLocation(),
                    def.player.getLocation().add(0, 1.1, 0), atk.archetype, arcaneBolt);
        }
        applyPvpStrike(s, atk, def, res, false, finisher, arcaneBolt, now);
    }

    private void executeSkill(DuelSession s, Fighter atk, Fighter def) {
        Player p = atk.player;
        Key cdKey = SkyGear.cooldownKey(atk.archetype);
        int rem = p.getCooldown(cdKey);
        if (rem > 0) {
            p.sendActionBar(Component.text("战技冷却中 · 剩余 " + String.format(Locale.ROOT, "%.1fs", rem / 20.0), NamedTextColor.GRAY));
            p.playSound(p, Sound.UI_BUTTON_CLICK, 0.3f, 0.7f);
            return;
        }
        int cdTicks = switch (atk.archetype) {
            case "SPEAR" -> 80;
            case "STAFF" -> 90;
            case "CROSSBOW" -> 60;
            default -> 100;
        };
        double maxDist = switch (atk.archetype) {
            case "CROSSBOW" -> 14.5;
            case "STAFF" -> 12.5;
            case "SPEAR" -> 6.5;
            default -> 4.8;
        };
        double minDot = switch (atk.archetype) {
            case "CROSSBOW" -> 0.72;
            case "STAFF" -> 0.68;
            case "SPEAR" -> 0.45;
            default -> 0.25;
        };
        p.setCooldown(cdKey, cdTicks);
        p.swingMainHand();
        long now = System.currentTimeMillis();
        if (SkyCombatRules.onSkillCast(atk.combatProfile, atk.combat, now)) {
            p.spawnParticle(Particle.ENCHANT, p.getLocation().add(0, 1.2, 0), 14, 0.35, 0.35, 0.35, 0.15);
            p.playSound(p, Sound.BLOCK_ENCHANTMENT_TABLE_USE, 0.6f, 1.3f);
        }
        if ("SPEAR".equals(atk.archetype)) {
            Vector forward = p.getLocation().getDirection().setY(0);
            if (forward.lengthSquared() > 1e-4) {
                p.setVelocity(forward.normalize().multiply(0.85).setY(0.10));
            }
        }
        Location eye = p.getEyeLocation();
        Vector toTarget = def.player.getLocation().add(0, 1.0, 0).subtract(eye).toVector();
        double dist = toTarget.length();
        double dot = dist > 1e-4 ? eye.getDirection().normalize().dot(toTarget.clone().normalize()) : 1.0;
        boolean arcaneBolt = consumeArcaneBolt(atk);
        if (arcaneBolt) {
            SkyCourt.spawnRangedTrail(p, eye, def.player.getLocation().add(0, 1.1, 0), atk.archetype, true);
        }
        court.playCombatVfx(p, def.player.getLocation(), atk.archetype, true, true);
        if (dist <= maxDist && dot >= minDot && p.hasLineOfSight(def.player)) {
            double skillMult = switch (atk.archetype) {
                case "GREATSWORD" -> 1.75;
                case "SPEAR" -> 1.45;
                case "STAFF" -> 1.65;
                case "CROSSBOW" -> 1.55;
                default -> 1.50;
            };
            SkyCombatRules.StrikeResult res = SkyCombatRules.resolveOffensiveStrike(
                    atk.combatProfile, atk.combat, def.effectiveArm(now), skillMult, false, false, true, false,
                    atk.hp < atk.maxHp, (arcaneBolt ? 1.10 : 1.0) * PVP_DAMAGE_SCALE, now,
                    ThreadLocalRandom.current().nextDouble());
            atk.hits++;
            applyPvpStrike(s, atk, def, res, true, false, arcaneBolt, now);
        } else {
            p.playSound(p, Sound.ENTITY_PLAYER_ATTACK_SWEEP, 0.5f, 1.3f);
            p.sendActionBar(Component.text("战技挥空", NamedTextColor.GRAY));
        }
    }

    private void applyPvpStrike(
            DuelSession s, Fighter atk, Fighter def, SkyCombatRules.StrikeResult res,
            boolean isSkill, boolean isFinisher, boolean arcaneBolt, long now) {
        if (s.age <= def.dodgeUntil) {
            atk.player.sendActionBar(Component.text("对手轻风闪避！", NamedTextColor.GRAY));
            def.player.sendActionBar(Component.text("轻风闪避！", NamedTextColor.AQUA));
            def.player.playSound(def.player, Sound.ENTITY_BREEZE_WIND_BURST, 0.45f, 1.3f);
            return;
        }
        boolean parried = def.player.isBlocking() || (def.player.isHandRaised() && "GREATSWORD".equals(def.archetype));
        int totalRaw = res.mainDamage() + res.extraDamageTotal();
        if (parried) {
            totalRaw = Math.max(1, (int) Math.round(totalRaw * 0.25));
            def.player.playSound(def.player, Sound.ITEM_SHIELD_BLOCK, 0.75f, 1.25f);
            atk.player.playSound(atk.player, Sound.ITEM_SHIELD_BLOCK, 0.65f, 1.1f);
            SkyCombatRules.DefensiveProc defProc = SkyCombatRules.onGuardOrParry(
                    def.combatProfile, def.combat, def.effectiveArm(now), now);
            if (defProc.aegisHaloActivated()) court.playAegisHaloFeedback(def.player);
            if (defProc.revengeTrueDamage() > 0 && atk.hp > 0) {
                int rev = Math.min(atk.hp, defProc.revengeTrueDamage());
                atk.hp -= rev;
                atk.player.playSound(atk.player, Sound.ENCHANT_THORNS_HIT, 0.7f, 1.15f);
                court.spawnDamagePopup(def.player, atk.player.getLocation(), "⚡反震 -" + rev, NamedTextColor.LIGHT_PURPLE, true);
            }
        }
        SkyCombatRules.IncomingResult in = SkyCombatRules.resolveIncomingDamage(
                def.combatProfile, def.combat, def.hp, totalRaw, now, ThreadLocalRandom.current().nextDouble());
        if (in.dodgedByCloak()) {
            atk.player.sendActionBar(Component.text("对手遁影闪避！", NamedTextColor.LIGHT_PURPLE));
            def.player.sendActionBar(Component.text("遁影闪避！", NamedTextColor.LIGHT_PURPLE));
            def.player.playSound(def.player, Sound.ENTITY_ENDERMAN_TELEPORT, 0.55f, 1.6f);
            def.player.spawnParticle(Particle.SMOKE, def.player.getLocation().add(0, 1.0, 0), 10, 0.25, 0.4, 0.25, 0.03);
            return;
        }
        if (in.veilBroke()) {
            def.player.playSound(def.player, Sound.BLOCK_GLASS_BREAK, 0.65f, 1.4f);
            def.player.spawnParticle(Particle.END_ROD, def.player.getLocation().add(0, 1.1, 0), 16, 0.45, 0.4, 0.45, 0.06);
            court.spawnAccentDust(def.player, def.player.getLocation().add(0, 1.1, 0), SkyCombatRules.COLOR_STAR_VIOLET, 1.35f, 8, 0.5);
            if (in.veilBurstDamage() > 0 && atk.hp > 0) {
                int burst = Math.min(atk.hp, in.veilBurstDamage());
                atk.hp -= burst;
                court.spawnDamagePopup(def.player, atk.player.getLocation(), "✦星幕 -" + burst, NamedTextColor.AQUA, true);
            }
        }
        int dealt = Math.min(def.hp, in.finalHpLoss());
        def.hp = Math.max(0, def.hp - dealt);
        if (!parried && dealt > 0 && res.vampHeal() > 0 && atk.hp > 0 && def.hp > 0 && atk.hp < atk.maxHp) {
            atk.hp = Math.min(atk.maxHp, atk.hp + res.vampHeal());
            atk.player.spawnParticle(Particle.HEART, atk.player.getLocation().add(0, 1.4, 0), 3, 0.2, 0.2, 0.2, 0.0);
            court.spawnAccentDust(atk.player, atk.player.getLocation().add(0, 1.3, 0), SkyCombatRules.COLOR_STAR_CYAN, 1.1f, 6, 0.32);
        }
        if (in.cloakTriggered() && def.hp > 0) {
            def.cloakBoostActive = true;
            gear.applyArenaSpeed(def.player, def.stats.spdPct() + 25);
            def.player.playSound(def.player, Sound.ENTITY_PHANTOM_FLAP, 0.65f, 1.4f);
            def.player.spawnParticle(Particle.SMOKE, def.player.getLocation().add(0, 1.0, 0), 14, 0.35, 0.45, 0.35, 0.04);
            def.player.sendMessage(Component.text("遁影披风触发：+25% 移速与 35% 闪避（2.5 秒）", NamedTextColor.LIGHT_PURPLE));
        }
        def.player.playHurtAnimation(0f);
        atk.player.playSound(atk.player, Sound.ENTITY_PLAYER_ATTACK_CRIT, 0.55f, isSkill ? 1.15f : 1.0f);
        def.player.playSound(def.player, Sound.ENTITY_PLAYER_ATTACK_STRONG, 0.5f, 0.85f);
        court.playCombatVfx(atk.player, def.player.getLocation(), atk.archetype, isSkill, isSkill || isFinisher);
        court.spawnDamagePopup(atk.player, def.player.getLocation(),
                (res.crit() ? "★ -" : "-") + dealt + (parried ? " (格挡)" : ""),
                res.crit() ? NamedTextColor.GOLD : parried ? NamedTextColor.GRAY : NamedTextColor.WHITE,
                res.crit() || isSkill);
        if (!parried) {
            court.triggerStrikeExtrasVfx(atk.player, def.player, res, res.emberBurn(), res.quakeDamage(),
                    res.starChainDamage(), res.orbitEchoDamage(), def.hp > 0);
        }
        String tags = SkyCourt.strikeTags(arcaneBolt, res);
        atk.player.sendActionBar(Component.text(
                (isSkill ? "战技命中 " : "命中 ") + def.name + tags + " · -" + dealt + " (" + def.hp + "/" + def.maxHp + ")",
                res.crit() ? NamedTextColor.GOLD : NamedTextColor.AQUA));
        def.player.sendActionBar(Component.text(
                (parried ? "格挡减少受击 -" : "受到攻击 -") + dealt + "（剩余 " + def.hp + "/" + def.maxHp + "）",
                parried ? NamedTextColor.AQUA : NamedTextColor.RED));
        updateBars(s, now);
        if (def.hp <= 0) {
            finish(s, atk, def, "KO");
        } else if (atk.hp <= 0) {
            finish(s, def, atk, "KO");
        }
    }

    void triggerDodge(Player p) {
        DuelSession s = activeByPlayer.get(p.getUniqueId());
        if (s == null || !court.isReadyPlayer(p) || !gear.inMode(p, "arena")) return;
        Fighter f = s.fighterOf(p.getUniqueId());
        if (f == null) return;
        int rem = p.getCooldown(SkyGear.CD_DODGE);
        if (rem > 0) {
            p.sendActionBar(Component.text("翻滚冷却中 · 剩余 " + String.format(Locale.ROOT, "%.1fs", rem / 20.0), NamedTextColor.GRAY));
            p.playSound(p, Sound.UI_BUTTON_CLICK, 0.25f, 0.7f);
            return;
        }
        Input input = p.getCurrentInput();
        int fwd = (input.isForward() ? 1 : 0) - (input.isBackward() ? 1 : 0);
        int strafe = (input.isRight() ? 1 : 0) - (input.isLeft() ? 1 : 0);
        if (fwd == 0 && strafe == 0) fwd = -1;
        double rad = Math.toRadians(p.getLocation().getYaw());
        double fx = -Math.sin(rad), fz = Math.cos(rad);
        double rx = -Math.cos(rad), rz = -Math.sin(rad);
        double vx = fwd * fx + strafe * rx;
        double vz = fwd * fz + strafe * rz;
        double len = Math.hypot(vx, vz);
        if (len > 1e-4) {
            vx = (vx / len) * 0.78;
            vz = (vz / len) * 0.78;
        }
        p.setVelocity(new Vector(vx, 0.12, vz));
        p.setCooldown(SkyGear.CD_DODGE, SkyCombatRules.dodgeCooldownTicks(f.combatProfile));
        f.dodgeUntil = s.age + 12;
        Location at = p.getLocation().add(0, 0.9, 0);
        court.playDodgeAccent(p, f.combatProfile, at);
        p.playSound(p, Sound.ENTITY_BREEZE_WIND_BURST, 0.55f, 1.25f);
        p.sendActionBar(Component.text("轻风翻滚！", NamedTextColor.AQUA));
    }

    private void tick() {
        if (closed || activeByPlayer.isEmpty()) return;
        long now = System.currentTimeMillis();
        Set<DuelSession> seen = new HashSet<>();
        for (DuelSession s : List.copyOf(activeByPlayer.values())) {
            if (!seen.add(s) || s.finished) continue;
            boolean okA = court.isEligiblePlayer(s.a.player) && court.inside(s.a.player.getLocation());
            boolean okB = court.isEligiblePlayer(s.b.player) && court.inside(s.b.player.getLocation());
            if (!okA && !okB) {
                finish(s, null, null, "DRAW");
                continue;
            }
            if (!okA) {
                finish(s, s.b, s.a, "LEAVE");
                continue;
            }
            if (!okB) {
                finish(s, s.a, s.b, "LEAVE");
                continue;
            }
            if (s.seconds() >= LIMIT) {
                int cmp = decideTimeoutWinner(s.a.hp, s.a.maxHp, s.b.hp, s.b.maxHp);
                if (cmp > 0) finish(s, s.a, s.b, "TIMEOUT");
                else if (cmp < 0) finish(s, s.b, s.a, "TIMEOUT");
                else finish(s, null, null, "DRAW");
                continue;
            }
            s.age += 2;
            for (Fighter f : new Fighter[]{s.a, s.b}) {
                if (f.cloakBoostActive && now >= f.combat.cloakUntilMs) {
                    f.cloakBoostActive = false;
                    gear.applyArenaSpeed(f.player, f.stats.spdPct());
                }
                int hot = SkyCombatRules.tickRegen(f.combatProfile, f.combat, f.hp, now);
                if (hot > 0) {
                    f.hp = Math.min(f.maxHp, f.hp + hot);
                    f.player.spawnParticle(Particle.HEART, f.player.getLocation().add(0, 1.4, 0), 2, 0.2, 0.2, 0.2, 0.0);
                }
            }
            updateBars(s, now);
        }
    }

    private void updateBars(DuelSession s, long now) {
        int rem = Math.max(0, LIMIT - s.seconds());
        formatBar(s.a, s.b, rem, now);
        formatBar(s.b, s.a, rem, now);
    }

    private static void formatBar(Fighter self, Fighter opp, int remSec, long now) {
        int sh = SkyCombatRules.activeShield(self.combat, now);
        String defTag = " (ARM " + self.effectiveArm(now) + (sh > 0 ? "+盾" + sh : "") + ")";
        self.bar.name(Component.text("东斗技场 1v1 · " + remSec + "s · 我方 "
                + self.hp + "/" + self.maxHp + defTag + " vs " + opp.name + " " + opp.hp + "/" + opp.maxHp));
        self.bar.progress(Math.clamp((float) self.hp / self.maxHp, 0f, 1f));
        self.bar.color(self.hp * 3 <= self.maxHp ? BossBar.Color.RED : BossBar.Color.PURPLE);
    }

    private void finish(DuelSession s, Fighter winner, Fighter loser, String result) {
        if (s.finished) return;
        s.finished = true;
        int sec = Math.max(1, s.seconds());
        activeByPlayer.remove(s.a.uuid, s);
        activeByPlayer.remove(s.b.uuid, s);
        for (Fighter f : new Fighter[]{s.a, s.b}) {
            if (f.player.isOnline()) f.player.hideBossBar(f.bar);
            gear.exitSession(f.player);
        }
        if (winner == null || loser == null) {
            String msg = "东斗技场 1v1 约战平局结束（双方装备与背包已还原）。";
            if (s.a.player.isOnline()) s.a.player.sendMessage(msg);
            if (s.b.player.isOnline()) s.b.player.sendMessage(msg);
            return;
        }
        Player wp = winner.player, lp = loser.player;
        int coins = 0, tokens = 0, winElo = 0, loseElo = 0;
        try {
            var wProfile = store.getProfile(winner.uuid);
            String day = wProfile != null ? wProfile.lastEnergyDay() : "";
            if (!day.isEmpty()) {
                if (wp.isOnline()) wp.getPersistentDataContainer().set(winDayKey, PersistentDataType.STRING, day);
                String firstKey = "duel:first:" + day + ":" + winner.uuid;
                var payment = store.applyCurrencyDeltaAtomic(winner.uuid, 30, 5, "pvp_duel_win", firstKey);
                if (payment == HubStore.CurrencyTxStatus.SUCCESS) {
                    coins = 30;
                    tokens = 5;
                }
            }
            if (dailyRankedPairs.add(rankedPairKey(day, winner.uuid, loser.uuid))) {
                winElo = 15;
                loseElo = -8;
                store.applyArenaOutcome(winner.uuid, winElo, 10);
                store.applyArenaOutcome(loser.uuid, loseElo, 0);
            }
            store.recordArenaMatch(winner.uuid, loser.uuid, "PVP_DUEL", "ATTACKER", winElo,
                    formatDuelReplayJson(loser.name, sec, winner.hits, result));
            court.progressCommission(wp, 60);
        } catch (RuntimeException ex) {
            plugin.getLogger().log(Level.SEVERE, "PvP duel settlement failed", ex);
        }
        if (wp.isOnline()) {
            String rewardText = coins > 0
                    ? String.format(Locale.ROOT, "击败 %s（%ds）！+%d 灯币，+%d 星徽，积分 +%d。", loser.name, sec, coins, tokens, winElo)
                    : String.format(Locale.ROOT, "击败 %s（%ds）！%s", loser.name, sec, winElo > 0 ? ("积分 +" + winElo + "。") : "今日首胜与积分已计。");
            wp.sendMessage(Component.text("1v1 约战获胜 · " + rewardText, NamedTextColor.GOLD)
                    .append(Component.text(" 〔战报〕", NamedTextColor.AQUA).clickEvent(ClickEvent.runCommand("/sky report"))));
            wp.showTitle(Title.title(
                    Component.text("1v1 约战获胜！", NamedTextColor.GOLD),
                    Component.text(rewardText, NamedTextColor.WHITE),
                    Title.Times.times(Duration.ofMillis(200), Duration.ofMillis(1600), Duration.ofMillis(400))));
            wp.playSound(wp, Sound.UI_TOAST_CHALLENGE_COMPLETE, 0.8f, 1.15f);
        }
        if (lp.isOnline()) {
            String loseText = "与 " + winner.name + " 的 1v1 约战结束（" + sec + "s" + (loseElo < 0 ? ("，积分 " + loseElo) : "") + "），体验装已回收。";
            lp.sendMessage(Component.text("1v1 约战结束 · " + loseText, NamedTextColor.GRAY));
            lp.playSound(lp, Sound.BLOCK_NOTE_BLOCK_BASS, 0.65f, 0.75f);
        }
    }

    private void clearInvites(UUID id) {
        pendingByTarget.remove(id);
        pendingByTarget.values().removeIf(inv -> inv.challengerId().equals(id));
    }

    void cleanupPlayer(Player p, String reason) {
        if (p == null) return;
        UUID id = p.getUniqueId();
        clearInvites(id);
        DuelSession s = activeByPlayer.get(id);
        if (s != null) {
            finish(s, s.opponentOf(id), s.fighterOf(id), reason != null ? reason : "LEAVE");
        }
    }

    @EventHandler public void quit(PlayerQuitEvent e) { cleanupPlayer(e.getPlayer(), "QUIT"); }
    @EventHandler public void world(PlayerChangedWorldEvent e) { cleanupPlayer(e.getPlayer(), "WORLD"); }

    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void travel(PlayerTeleportEvent e) {
        DuelSession s = activeByPlayer.get(e.getPlayer().getUniqueId());
        if (s != null && !court.inside(e.getTo())) {
            cleanupPlayer(e.getPlayer(), "LEAVE");
        }
    }

    void close() {
        closed = true;
        timer.cancel();
        Set<DuelSession> seen = new HashSet<>(activeByPlayer.values());
        for (DuelSession s : seen) {
            finish(s, null, null, "SHUTDOWN");
        }
        pendingByTarget.clear();
    }

    private static void require(boolean cond, String msg) {
        if (!cond) throw new AssertionError(msg);
    }

    public static void main(String[] args) {
        require(decideTimeoutWinner(80, 100, 120, 200) == 1, "80/100 > 120/200");
        require(decideTimeoutWinner(50, 100, 120, 200) == -1, "50/100 < 120/200");
        require(decideTimeoutWinner(50, 100, 100, 200) == 0, "equal HP percentage -> draw");

        UUID u1 = UUID.randomUUID(), u2 = UUID.randomUUID();
        String k12 = rankedPairKey("2026-12-16", u1, u2);
        String k21 = rankedPairKey("2026-12-16", u2, u1);
        require(!k12.equals(k21), "ranked pair key is directional");

        String json = formatDuelReplayJson("Qd\"Other\\", 14, 7, "KO");
        require(json.contains("\"guardian\":\"pvp_duel\"")
                && json.contains("\"opponent\":\"QdOther\"")
                && json.contains("\"durationSec\":14")
                && json.contains("\"hits\":7"),
                "duel replay JSON sanitation: " + json);
        System.out.println("SKY_DUEL_TESTS_PASSED");
    }
}
