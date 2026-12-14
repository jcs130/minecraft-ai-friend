package org.qiandengji.hudpilot;

import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Collection;
import java.util.Deque;
import java.util.EnumMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ThreadLocalRandom;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.NamedTextColor;
import net.kyori.adventure.text.serializer.plain.PlainTextComponentSerializer;
import net.kyori.adventure.title.Title;
import java.time.Duration;
import org.bukkit.Bukkit;
import org.bukkit.Color;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.NamespacedKey;
import org.bukkit.Particle;
import org.bukkit.Sound;
import org.bukkit.World;
import org.bukkit.attribute.Attribute;
import org.bukkit.command.Command;
import org.bukkit.command.CommandExecutor;
import org.bukkit.command.CommandSender;
import org.bukkit.command.TabCompleter;
import org.bukkit.entity.AbstractArrow;
import org.bukkit.entity.ArmorStand;
import org.bukkit.entity.Arrow;
import org.bukkit.entity.Display;
import org.bukkit.entity.Entity;
import org.bukkit.entity.IronGolem;
import org.bukkit.entity.LivingEntity;
import org.bukkit.entity.Player;
import org.bukkit.entity.Snowball;
import org.bukkit.entity.TextDisplay;
import org.bukkit.entity.Trident;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.block.Action;
import org.bukkit.event.entity.EntityDamageByEntityEvent;
import org.bukkit.event.entity.EntityDamageEvent;
import org.bukkit.event.entity.EntityShootBowEvent;
import org.bukkit.event.entity.ProjectileHitEvent;
import org.bukkit.event.entity.ProjectileLaunchEvent;
import org.bukkit.event.player.PlayerInteractEvent;
import org.bukkit.event.player.PlayerQuitEvent;
import org.bukkit.event.player.PlayerSwapHandItemsEvent;
import org.bukkit.event.player.PlayerToggleSneakEvent;
import org.bukkit.inventory.EquipmentSlot;
import org.bukkit.inventory.ItemStack;
import org.bukkit.inventory.meta.CrossbowMeta;
import org.bukkit.inventory.meta.ItemMeta;
import org.bukkit.persistence.PersistentDataType;
import org.bukkit.plugin.Plugin;
import org.bukkit.potion.PotionEffect;
import org.bukkit.potion.PotionEffectType;
import org.bukkit.util.Transformation;
import org.bukkit.util.Vector;
import org.joml.AxisAngle4f;
import org.joml.Vector3f;

/**
 * Modular Fire-and-Sword inspired Paper 1.21.1 Combat Engine synchronized with Qiandeng HUD:
 * - 4 weapon archetypes (Greatsword, Spear, Arcane Staff, Crossbow)
 * - LMB 3-hit combos, RMB active skills with 3D TextDisplay/ItemDisplay VFX
 * - Crouch shield block & 0.35s Perfect Parry with counter-strike & emerald aura
 * - F-key / Feather Dodge Roll with 0.3s i-frames & combat stamina
 * - Floating TextDisplay damage numbers, East Arena 0/100 ARM training dummies & MythicMobs sparring
 */
public final class CombatEngine implements Listener, CommandExecutor, TabCompleter {
    public enum VfxMode { SERENE, FULL, COMPACT, OFF }

    @FunctionalInterface
    public interface DamageHook {
        void onPlayerDamageDealt(Player attacker, double damage, boolean isDummy);
    }

    public record TargetSnapshot(
            String asciiName,
            String displayName,
            int hp,
            int maxHp,
            int armor,
            double dps,
            boolean isDummy) {}

    private enum HitKind {
        NORMAL, SPELL, CRIT, BACKSTAB, PARRY, TRAIT, HEAL
    }

    private static final class HitSample {
        final long atMs;
        final double dmg;
        final boolean crit;
        final boolean special;

        HitSample(long atMs, double dmg, boolean crit, boolean special) {
            this.atMs = atMs;
            this.dmg = dmg;
            this.crit = crit;
            this.special = special;
        }
    }

    private static final class DummyRecord {
        final ArmorStand stand;
        final TextDisplay board;
        final int armor;
        final Deque<HitSample> samples = new ArrayDeque<>();
        long lastHitMs;
        double peakCrit;
        int specialCount;

        DummyRecord(ArmorStand stand, TextDisplay board, int armor) {
            this.stand = stand;
            this.board = board;
            this.armor = armor;
        }
    }

    private static final class RapidTracker {
        long windowStartMs;
        int hits;
    }

    public static final class CombatPlayerState {
        double combatStamina = 100.0;
        long lastStaminaTickMs = System.currentTimeMillis();
        long lastCombatMs = 0L;
        int comboStep = 0;
        long lastComboHitMs = 0L;
        final Map<WeaponArchetype, Long> skillCooldowns = new EnumMap<>(WeaponArchetype.class);
        long dodgeCooldownUntilMs = 0L;
        long invulnerableUntilMs = 0L;
        long sneakBlockStartMs = 0L;
        long parryBuffUntilMs = 0L;
        long dodgeRollMsgUntilMs = 0L;
        boolean crossbowBurstArmed = false;
        long crossbowBurstCooldownUntilMs = 0L;
        VfxMode vfxMode = VfxMode.SERENE;
        final Map<UUID, RapidTracker> spearTrackers = new LinkedHashMap<>();
        final Map<UUID, RapidTracker> boltTrackers = new LinkedHashMap<>();
        UUID lastTargetId = null;
        String lastTargetAscii = "";
        String lastTargetDisplay = "";
        int lastTargetArmor = 0;
        boolean lastTargetDummy = false;
        long lastTargetHitMs = 0L;
        final Deque<HitSample> targetSamples = new ArrayDeque<>();
        int hitWearCounter = 0;
        int armorWearCounter = 0;
        long lastDurWarnMs = 0L;
    }

    private final Plugin plugin;
    private final PacketBridge packetBridge;
    private final VfxDirector vfx;
    private final Runnable hudRefreshCallback;
    private ContentRegistry contentRegistry;
    private DamageHook damageHook;
    private final Map<UUID, CombatPlayerState> playerStates = new LinkedHashMap<>();
    private final Map<UUID, DummyRecord> dummies = new LinkedHashMap<>();
    private final List<Entity> managedEntities = new ArrayList<>();
    private final List<Entity> transientVfx = new ArrayList<>();

    private final NamespacedKey keyDummyArmor;
    private final NamespacedKey keyBoltShooter;
    private final NamespacedKey keyBoltAtk;
    private final NamespacedKey keyBoltBurst;

    public CombatEngine(Plugin plugin, PacketBridge packetBridge, Runnable hudRefreshCallback) {
        this.plugin = plugin;
        this.packetBridge = packetBridge;
        this.vfx = new VfxDirector(plugin);
        this.hudRefreshCallback = hudRefreshCallback;
        this.keyDummyArmor = WeaponArchetype.key(plugin, "dummy_armor");
        this.keyBoltShooter = WeaponArchetype.key(plugin, "bolt_shooter");
        this.keyBoltAtk = WeaponArchetype.key(plugin, "bolt_atk");
        this.keyBoltBurst = WeaponArchetype.key(plugin, "bolt_burst");
    }

    public void setDamageHook(DamageHook hook) {
        this.damageHook = hook;
    }

    public void setContentRegistry(ContentRegistry registry) {
        this.contentRegistry = registry;
    }

    public CombatPlayerState state(Player player) {
        return playerStates.computeIfAbsent(player.getUniqueId(), k -> new CombatPlayerState());
    }

    public void cleanupPlayer(Player player) {
        playerStates.remove(player.getUniqueId());
    }

    public void cleanupAll() {
        for (DummyRecord rec : dummies.values()) {
            if (rec.board != null && rec.board.isValid()) rec.board.remove();
            if (rec.stand != null && rec.stand.isValid()) rec.stand.remove();
        }
        dummies.clear();
        for (Entity e : managedEntities) {
            if (e != null && e.isValid()) e.remove();
        }
        managedEntities.clear();
        for (Entity e : transientVfx) {
            if (e != null && e.isValid()) e.remove();
        }
        transientVfx.clear();
        playerStates.clear();
    }

    public void tickPlayer(Player player) {
        CombatPlayerState st = state(player);
        long now = System.currentTimeMillis();
        double dtSec = Math.max(0.0, Math.min(1.0, (now - st.lastStaminaTickMs) / 1000.0));
        st.lastStaminaTickMs = now;
        double rate = (now - st.lastCombatMs < 5000L) ? 12.0 : 25.0;
        if (st.combatStamina < 100.0) {
            st.combatStamina = Math.min(100.0, st.combatStamina + dtSec * rate);
        }

        // Refresh idle dummy scoreboards after 6 seconds of inactivity
        if (!dummies.isEmpty()) {
            for (DummyRecord rec : dummies.values()) {
                if (rec.samples.isEmpty()) continue;
                if (now - rec.lastHitMs > 6000L) {
                    rec.samples.clear();
                    rec.peakCrit = 0.0;
                    rec.specialCount = 0;
                    updateDummyBoard(rec, now);
                }
            }
        }
    }

    public int getStaminaPercent(Player player) {
        return (int) Math.round(Math.max(0.0, Math.min(100.0, state(player).combatStamina)));
    }

    public int getComboStep(Player player) {
        CombatPlayerState st = state(player);
        if (System.currentTimeMillis() - st.lastComboHitMs > 1200L) return 0;
        return st.comboStep;
    }

    public long getSkillCooldownRemainingMs(Player player, WeaponArchetype arch) {
        if (arch == WeaponArchetype.CROSSBOW) {
            return Math.max(0L, state(player).crossbowBurstCooldownUntilMs - System.currentTimeMillis());
        }
        long until = state(player).skillCooldowns.getOrDefault(arch, 0L);
        return Math.max(0L, until - System.currentTimeMillis());
    }

    public long getDodgeCooldownRemainingMs(Player player) {
        return Math.max(0L, state(player).dodgeCooldownUntilMs - System.currentTimeMillis());
    }

    public boolean isCrossbowBurstArmed(Player player) {
        return state(player).crossbowBurstArmed;
    }

    public boolean isParryBuffActive(Player player) {
        return System.currentTimeMillis() < state(player).parryBuffUntilMs;
    }

    public VfxMode getVfxMode(Player player) {
        return state(player).vfxMode;
    }

    public void setVfxMode(Player player, VfxMode mode) {
        state(player).vfxMode = mode;
    }

    public VfxMode cycleVfxMode(Player player) {
        CombatPlayerState st = state(player);
        VfxMode[] vals = VfxMode.values();
        st.vfxMode = vals[(st.vfxMode.ordinal() + 1) % vals.length];
        return st.vfxMode;
    }

    public boolean isInCombat(Player player) {
        return (System.currentTimeMillis() - state(player).lastCombatMs) < 6000L;
    }

    public TargetSnapshot getActiveTarget(Player player) {
        CombatPlayerState st = state(player);
        long now = System.currentTimeMillis();
        if (st.lastTargetId == null || (now - st.lastTargetHitMs) > 6000L) {
            st.lastTargetId = null;
            st.targetSamples.clear();
            return null;
        }
        double dps = computeWindowDps(st.targetSamples, now);
        if (st.lastTargetDummy) {
            DummyRecord rec = dummies.get(st.lastTargetId);
            if (rec == null || !rec.stand.isValid()) {
                st.lastTargetId = null;
                return null;
            }
            double recDps = rec.samples.isEmpty() ? dps : computeWindowDps(rec.samples, now);
            double recentTotal = 0.0;
            for (HitSample s : st.targetSamples) recentTotal += s.dmg;
            int maxHp = 500;
            int hp = Math.max(0, maxHp - (int) Math.round(Math.min(maxHp, recentTotal)));
            return new TargetSnapshot(st.lastTargetAscii, st.lastTargetDisplay, hp, maxHp, st.lastTargetArmor, recDps, true);
        }
        Entity ent = Bukkit.getEntity(st.lastTargetId);
        if (!(ent instanceof LivingEntity le) || !le.isValid()) {
            st.lastTargetId = null;
            return null;
        }
        var maxAttr = le.getAttribute(Attribute.GENERIC_MAX_HEALTH);
        double maxD = (maxAttr != null && maxAttr.getValue() > 0.0) ? maxAttr.getValue() : 20.0;
        int maxHp = Math.max(1, (int) Math.round(maxD));
        int hp = Math.max(0, Math.min(maxHp, (int) Math.round(le.getHealth())));
        return new TargetSnapshot(st.lastTargetAscii, st.lastTargetDisplay, hp, maxHp, st.lastTargetArmor, dps, false);
    }

    private static double computeWindowDps(Deque<HitSample> samples, long now) {
        while (!samples.isEmpty() && now - samples.peekFirst().atMs > 5000L) {
            samples.removeFirst();
        }
        if (samples.isEmpty()) return 0.0;
        double total = 0.0;
        for (HitSample s : samples) total += s.dmg;
        double windowSec = Math.max(1.0, Math.min(5.0, (now - samples.peekFirst().atMs + 400L) / 1000.0));
        return total / windowSec;
    }

    // ==================== Command Handling (/combat) ====================

    @Override
    public boolean onCommand(CommandSender sender, Command command, String label, String[] args) {
        if (!"combat".equalsIgnoreCase(command.getName())) return false;
        if (args.length == 0) {
            sender.sendMessage(Component.text(
                    "用法: /combat kit [玩家] | /combat equip <gs|sp|st|cb> [玩家] | /combat dummy [0|100|both|here] [玩家] | /combat cast [gs|sp|st|cb] [玩家] | /combat combo [gs|sp] [玩家] | /combat dodge [玩家] | /combat parrydemo [玩家] | /combat spar [玩家] | /combat showcase [玩家] | /combat serenedemo [玩家] | /combat vfx <serene|full|compact|off> [玩家] | /combat clear",
                    NamedTextColor.AQUA));
            return true;
        }
        String sub = args[0].toLowerCase(Locale.ROOT);
        if ("vfx".equals(sub)) {
            if (!sender.hasPermission("qiandeng.vfx")) {
                sender.sendMessage(Component.text("§c缺少权限: qiandeng.vfx", NamedTextColor.RED));
                return true;
            }
        } else if (sender instanceof Player && isAdminSubcommand(sub) && !sender.hasPermission("qiandeng.admin")) {
            sender.sendMessage(Component.text("§c缺少管理员权限: qiandeng.admin", NamedTextColor.RED));
            return true;
        }
        switch (sub) {
            case "kit" -> {
                Player p = resolveTarget(sender, args, 1);
                if (p == null) return true;
                WeaponArchetype.equipShowcaseKit(plugin, p);
                if (plugin instanceof QiandengHudPlugin hudPlugin) {
                    hudPlugin.setLiveMode(p, true);
                }
                refreshHud();
                p.sendMessage(Component.text("✦ 已装配全套 T3 四系试挥武器 + 星辉圣盾铠 + 轻风羽符（HUD 已切至实时模式）！", NamedTextColor.GOLD));
            }
            case "equip" -> {
                String archArg = args.length >= 2 ? args[1].toLowerCase(Locale.ROOT) : "gs";
                Player p = resolveTarget(sender, args, 2);
                if (p == null) return true;
                int slot = slotForCode(archArg);
                p.getInventory().setHeldItemSlot(slot);
                refreshHud();
            }
            case "dummy" -> {
                String mode = args.length >= 2 ? args[1].toLowerCase(Locale.ROOT) : "both";
                Player p = resolveTarget(sender, args, args.length >= 2 ? 2 : 1);
                if (p == null) return true;
                spawnDummies(p, mode);
            }
            case "cast" -> {
                boolean hasArch = args.length >= 2 && isArchCode(args[1]);
                Player p = resolveTarget(sender, args, hasArch ? 2 : 1);
                if (p == null) return true;
                if (hasArch) {
                    p.getInventory().setHeldItemSlot(slotForCode(args[1].toLowerCase(Locale.ROOT)));
                }
                WeaponArchetype arch = heldArchetypeOrDefault(p);
                if (arch == WeaponArchetype.CROSSBOW) {
                    armOrFireCrossbowShowcase(p);
                } else {
                    triggerActiveSkill(p, arch);
                }
                refreshHud();
            }
            case "dodge" -> {
                Player p = resolveTarget(sender, args, 1);
                if (p == null) return true;
                triggerDodgeRoll(p);
                refreshHud();
            }
            case "parrydemo" -> {
                Player p = resolveTarget(sender, args, 1);
                if (p == null) return true;
                triggerParryShowcase(p);
                refreshHud();
            }
            case "spar" -> {
                Player p = resolveTarget(sender, args, 1);
                if (p == null) return true;
                spawnSparringMob(p);
            }
            case "showcase" -> {
                Player p = resolveTarget(sender, args, 1);
                if (p == null) return true;
                vfx.playAngledShowcase(p, transientVfx);
            }
            case "serenedemo" -> {
                Player p = resolveTarget(sender, args, 1);
                if (p == null) return true;
                p.getInventory().setHeldItemSlot(0);
                vfx.playSereneDemoReel(p, transientVfx, () -> triggerSereneDummyGlints(p));
                refreshHud();
            }
            case "combo" -> {
                boolean hasArch = args.length >= 2 && isArchCode(args[1]);
                Player p = resolveTarget(sender, args, hasArch ? 2 : 1);
                if (p == null) return true;
                if (hasArch) {
                    p.getInventory().setHeldItemSlot(slotForCode(args[1].toLowerCase(Locale.ROOT)));
                }
                WeaponArchetype arch = heldArchetypeOrDefault(p);
                if (arch != WeaponArchetype.GREATSWORD && arch != WeaponArchetype.SPEAR) {
                    arch = WeaponArchetype.GREATSWORD;
                    p.getInventory().setHeldItemSlot(0);
                }
                CombatPlayerState cst = state(p);
                cst.comboStep = 3;
                cst.lastComboHitMs = System.currentTimeMillis();
                cst.lastCombatMs = cst.lastComboHitMs;
                vfx.playMeleeComboSlash(p, 3, arch, cst.vfxMode, transientVfx);

                Location eye = p.getEyeLocation();
                Vector dir = eye.getDirection().normalize();
                WeaponArchetype.StatSnapshot stats = WeaponArchetype.computeStats(plugin, p);
                if (arch == WeaponArchetype.GREATSWORD) {
                    Vector3f horiz = new Vector3f((float) dir.getX(), 0f, (float) dir.getZ());
                    if (horiz.lengthSquared() < 1e-4f) horiz.set(0f, 0f, -1f);
                    horiz.normalize();
                    for (LivingEntity le : collectConeTargets(p, horiz, 4.6, 125.0)) {
                        applyQiandengDamage(p, le, stats.attack() * 1.35, false, 100, false, HitKind.CRIT, "LMB3");
                    }
                    sendSubtitle(p, "§c✦ 震荡重锋 · 第三段重击 ✦");
                } else {
                    LivingEntity hit = findNearestDummy(eye.clone().add(dir.clone().multiply(3.2)), 3.2);
                    if (hit != null) {
                        applyQiandengDamage(p, hit, stats.attack() * 1.35, false, 100, false, HitKind.CRIT, "LMB3");
                    }
                    sendSubtitle(p, "§b✦ 疾风连刺 · 第三段重击 ✦");
                }
                refreshHud();
            }
            case "vfx" -> {
                String vfxStr = args.length >= 2 ? args[1].toUpperCase(Locale.ROOT) : "SERENE";
                Player p = resolveTarget(sender, args, 2);
                if (p == null) return true;
                try {
                    VfxMode chosen = VfxMode.valueOf(vfxStr);
                    state(p).vfxMode = chosen;
                    String modeLabel = switch (chosen) {
                        case SERENE -> "SERENE (星穹清辉 · 清透默认)";
                        case COMPACT -> "COMPACT (团战极简清透)";
                        case FULL -> "FULL (经典重磅演出)";
                        case OFF -> "OFF (关闭视觉特效)";
                    };
                    sender.sendMessage(Component.text("已切换战斗特效密度 -> " + modeLabel, NamedTextColor.AQUA));
                } catch (IllegalArgumentException ex) {
                    sender.sendMessage(Component.text("可选值: serene | full | compact | off", NamedTextColor.RED));
                }
            }
            case "clear" -> {
                cleanupAll();
                sender.sendMessage(Component.text("已清理所有测伤木桩、演武首领与残留特效实体。", NamedTextColor.GRAY));
            }
            default -> sender.sendMessage(Component.text("未知子指令: " + sub, NamedTextColor.RED));
        }
        return true;
    }

    @Override
    public List<String> onTabComplete(CommandSender sender, Command command, String alias, String[] args) {
        if (args.length == 1) {
            return List.of("kit", "equip", "dummy", "cast", "combo", "dodge", "parrydemo", "spar", "showcase", "serenedemo", "vfx", "clear");
        }
        if (args.length == 2) {
            return switch (args[0].toLowerCase(Locale.ROOT)) {
                case "equip", "cast" -> List.of("gs", "sp", "st", "cb");
                case "combo" -> List.of("gs", "sp");
                case "dummy" -> List.of("both", "0", "100", "here");
                case "vfx" -> List.of("serene", "full", "compact", "off");
                default -> List.of();
            };
        }
        return List.of();
    }

    private static boolean isAdminSubcommand(String sub) {
        return switch (sub) {
            case "kit", "spar", "dummy", "showcase", "serenedemo", "clear" -> true;
            default -> false;
        };
    }

    private static boolean isArchCode(String s) {
        return switch (s.toLowerCase(Locale.ROOT)) {
            case "gs", "greatsword", "sp", "spear", "st", "staff", "cb", "crossbow" -> true;
            default -> false;
        };
    }

    private static int slotForCode(String code) {
        return switch (code) {
            case "sp", "spear", "1" -> 1;
            case "st", "staff", "2" -> 2;
            case "cb", "crossbow", "3" -> 3;
            default -> 0;
        };
    }

    private Player resolveTarget(CommandSender sender, String[] args, int nameIdx) {
        if (args.length > nameIdx) {
            if (sender instanceof Player p && !p.getName().equalsIgnoreCase(args[nameIdx])
                    && !sender.hasPermission("qiandeng.admin")) {
                sender.sendMessage(Component.text("§c缺少代操作他人权限: qiandeng.admin", NamedTextColor.RED));
                return null;
            }
            Player exact = Bukkit.getPlayerExact(args[nameIdx]);
            if (exact == null) {
                sender.sendMessage(Component.text("未找到在线玩家: " + args[nameIdx], NamedTextColor.RED));
            }
            return exact;
        }
        if (sender instanceof Player p) return p;
        for (Player online : Bukkit.getOnlinePlayers()) return online;
        sender.sendMessage(Component.text("当前无在线玩家。", NamedTextColor.RED));
        return null;
    }

    private WeaponArchetype heldArchetypeOrDefault(Player player) {
        WeaponArchetype found = WeaponArchetype.identify(plugin, player.getInventory().getItemInMainHand());
        return found != null ? found : WeaponArchetype.GREATSWORD;
    }

    // ==================== Event Listeners ====================

    @EventHandler
    public void onQuit(PlayerQuitEvent event) {
        cleanupPlayer(event.getPlayer());
    }

    @EventHandler
    public void onToggleSneak(PlayerToggleSneakEvent event) {
        Player player = event.getPlayer();
        if (event.isSneaking()) {
            state(player).sneakBlockStartMs = System.currentTimeMillis();
        }
    }

    @EventHandler
    public void onSwapHands(PlayerSwapHandItemsEvent event) {
        Player player = event.getPlayer();
        WeaponArchetype arch = WeaponArchetype.identify(plugin, player.getInventory().getItemInMainHand());
        boolean hasOffShield = player.getInventory().getItemInOffHand().getType() == Material.SHIELD;
        if (arch == null && !hasOffShield) return;

        event.setCancelled(true);
        if (arch == WeaponArchetype.CROSSBOW) {
            toggleCrossbowBurst(player);
        } else {
            triggerDodgeRoll(player);
        }
        refreshHud();
    }

    @EventHandler(priority = EventPriority.HIGH)
    public void onPlayerInteract(PlayerInteractEvent event) {
        if (event.getHand() != EquipmentSlot.HAND) return;
        Player player = event.getPlayer();
        ItemStack item = event.getItem();
        Action action = event.getAction();

        // Feather fallback for dodge roll (Bedrock / Mouse shortcut)
        if ((action == Action.RIGHT_CLICK_AIR || action == Action.RIGHT_CLICK_BLOCK)
                && WeaponArchetype.isCustomItem(plugin, item, "dodge_feather")) {
            event.setCancelled(true);
            triggerDodgeRoll(player);
            refreshHud();
            return;
        }

        WeaponArchetype arch = WeaponArchetype.identify(plugin, item);
        if (arch == null) return;

        // LMB with Arcane Staff: fire packet-hidden gravity-free tracking spell bolt
        if (arch == WeaponArchetype.STAFF
                && (action == Action.LEFT_CLICK_AIR || action == Action.LEFT_CLICK_BLOCK)) {
            fireStaffMagicBolt(player);
            return;
        }

        if (action != Action.RIGHT_CLICK_AIR && action != Action.RIGHT_CLICK_BLOCK) return;
        if (arch == WeaponArchetype.CROSSBOW) return;

        // Prevent vanilla Trident charge/throw on Spear while allowing active skill
        if (arch == WeaponArchetype.SPEAR) {
            event.setCancelled(true);
        }
        triggerActiveSkill(player, arch);
        refreshHud();
    }

    @EventHandler
    public void onProjectileLaunch(ProjectileLaunchEvent event) {
        if (event.getEntity() instanceof Trident trident && trident.getShooter() instanceof Player player) {
            if (WeaponArchetype.identify(plugin, player.getInventory().getItemInMainHand()) == WeaponArchetype.SPEAR) {
                event.setCancelled(true);
            }
        }
    }

    @EventHandler
    public void onShootBow(EntityShootBowEvent event) {
        if (!(event.getEntity() instanceof Player player)) return;
        ItemStack bow = event.getBow();
        if (WeaponArchetype.identify(plugin, bow) != WeaponArchetype.CROSSBOW) return;
        if (!(event.getProjectile() instanceof Arrow primary)) return;

        WeaponArchetype.StatSnapshot stats = WeaponArchetype.computeStats(plugin, player);
        boolean burst = state(player).crossbowBurstArmed;
        state(player).crossbowBurstArmed = false;

        boolean hasArcaneBolt = hasArcaneAmmo(player);
        double mult = burst ? 0.75 : (hasArcaneBolt ? 1.10 : 1.00);
        tagBolt(primary, player, stats.attack() * mult, burst);
        vfx.playCrossbowMuzzleAndBolt(player, primary, burst, true, state(player).vfxMode, transientVfx);

        if (burst) {
            Location eye = player.getEyeLocation();
            Vector dir = eye.getDirection().normalize();
            for (double angleDeg : new double[]{-6.5, 6.5}) {
                Vector spreadDir = rotateYaw(dir, Math.toRadians(angleDeg));
                Arrow extra = player.launchProjectile(Arrow.class, spreadDir.multiply(primary.getVelocity().length()));
                extra.setPickupStatus(AbstractArrow.PickupStatus.DISALLOWED);
                tagBolt(extra, player, stats.attack() * 0.75, true);
                vfx.playCrossbowMuzzleAndBolt(player, extra, true, false, state(player).vfxMode, transientVfx);
            }
            sendSubtitle(player, "§a✦ 三连齐射 ✦");
        }

        // Fire-and-Sword authentic Crossbow iron-golem mechanical reload SFX
        player.playSound(player.getLocation(), Sound.ENTITY_IRON_GOLEM_ATTACK, 0.9f, 1.35f);
        Bukkit.getScheduler().runTaskLater(plugin, () -> {
            if (player.isOnline()) {
                player.playSound(player.getLocation(), Sound.ENTITY_IRON_GOLEM_HURT, 0.55f, 0.75f);
            }
        }, 8L);

        // Auto-rechamber showcase crossbow cleanly if arrows are carried
        Bukkit.getScheduler().runTaskLater(plugin, () -> {
            if (!player.isOnline()) return;
            ItemStack main = player.getInventory().getItemInMainHand();
            if (WeaponArchetype.identify(plugin, main) == WeaponArchetype.CROSSBOW
                    && main.getItemMeta() instanceof CrossbowMeta cm
                    && !cm.hasChargedProjectiles()) {
                cm.addChargedProjectile(new ItemStack(Material.ARROW));
                main.setItemMeta(cm);
            }
        }, 2L);
        refreshHud();
    }

    @EventHandler
    public void onProjectileHit(ProjectileHitEvent event) {
        if (!(event.getEntity() instanceof Arrow arrow)) return;
        String shooterStr = arrow.getPersistentDataContainer().get(keyBoltShooter, PersistentDataType.STRING);
        if (shooterStr == null) return;

        Player shooter = Bukkit.getPlayer(UUID.fromString(shooterStr));
        Double baseAtk = arrow.getPersistentDataContainer().get(keyBoltAtk, PersistentDataType.DOUBLE);
        boolean isBurst = Integer.valueOf(1).equals(arrow.getPersistentDataContainer().get(keyBoltBurst, PersistentDataType.INTEGER));
        if (shooter == null || !shooter.isOnline() || baseAtk == null) return;

        LivingEntity hit = null;
        if (event.getHitEntity() instanceof LivingEntity le && le != shooter) {
            hit = le;
        } else {
            hit = findNearestDummy(arrow.getLocation(), 1.35);
        }
        if (hit == null) return;

        if (hit instanceof ArmorStand) {
            arrow.remove();
        }
        WeaponArchetype.StatSnapshot stats = WeaponArchetype.computeStats(plugin, shooter);
        CombatPlayerState st = state(shooter);
        HitResult hr = applyQiandengDamage(shooter, hit, baseAtk, false, stats.critChancePct(), false, HitKind.NORMAL, "弩矢");
        if (isBurst && hr.dealt() > 0 && recordRapidHit(st.boltTrackers, hit.getUniqueId(), 1200L) == 3) {
            double bonus = applyQiandengDamage(shooter, hit, stats.attack() * 0.40, false, 0, true, HitKind.TRAIT, "星芒连星").dealt();
            spawnStarBurstParticles(hit.getLocation().add(0, 1.0, 0), Color.fromRGB(0xA855F7), st.vfxMode);
            sendSubtitle(shooter, "§d✦ 星芒连星 +" + Math.round(bonus) + " ✦");
        }
    }

    @EventHandler(priority = EventPriority.HIGH, ignoreCancelled = true)
    public void onEntityDamage(EntityDamageEvent event) {
        if (event.getEntity() instanceof Player victim) {
            if (System.currentTimeMillis() < state(victim).invulnerableUntilMs) {
                event.setCancelled(true);
            }
        }
    }

    @EventHandler(priority = EventPriority.HIGH, ignoreCancelled = true)
    public void onDamageByEntity(EntityDamageByEntityEvent event) {
        // Ignore re-entrant synthetic damage calls or custom crossbow arrow vanilla damage
        if (event.getDamager() instanceof Arrow arrow
                && arrow.getPersistentDataContainer().has(keyBoltShooter, PersistentDataType.STRING)) {
            event.setDamage(0.0);
            if (event.getEntity() instanceof ArmorStand) {
                event.setCancelled(true);
            }
            return;
        }

        Entity victimEnt = event.getEntity();
        long now = System.currentTimeMillis();

        // 1. Check player defense: dodge i-frames or Crouch Shield Block / 0.35s Perfect Parry
        if (victimEnt instanceof Player victim) {
            CombatPlayerState vst = state(victim);
            vst.lastCombatMs = now;
            if (now < vst.invulnerableUntilMs) {
                event.setCancelled(true);
                sendSubtitle(victim, "§b» 完美闪避 «");
                victim.playSound(victim.getLocation(), Sound.ENTITY_BREEZE_JUMP, 0.7f, 1.45f);
                return;
            }
            if (victim.isSneaking() && victim.getInventory().getItemInOffHand().getType() == Material.SHIELD) {
                boolean perfect = (now - vst.sneakBlockStartMs) <= 350L;
                double rawDamage = event.getDamage();
                double mitigated = rawDamage * (perfect ? 0.10 : 0.30);
                event.setDamage(mitigated);
                vst.parryBuffUntilMs = now + 3000L;

                LivingEntity attacker = (event.getDamager() instanceof LivingEntity le) ? le : null;
                if (attacker != null) {
                    Vector push = attacker.getLocation().toVector().subtract(victim.getLocation().toVector()).setY(0);
                    if (push.lengthSquared() < 1e-4) push = victim.getLocation().getDirection().setY(0);
                    push.normalize().multiply(perfect ? 0.75 : 0.45).setY(perfect ? 0.25 : 0.12);
                    attacker.setVelocity(push);
                    attacker.addPotionEffect(new PotionEffect(PotionEffectType.SLOWNESS, perfect ? 22 : 12, 6, false, false));
                    attacker.addPotionEffect(new PotionEffect(PotionEffectType.WEAKNESS, perfect ? 22 : 12, 1, false, false));
                }

                vfx.playParryAegis(victim, perfect, vst.vfxMode, transientVfx);
                if (perfect) {
                    sendSubtitle(victim, "§6✦ 完美盾反 · 护壁生辉 ✦");
                    if (attacker != null) {
                        WeaponArchetype.StatSnapshot vStats = WeaponArchetype.computeStats(plugin, victim);
                        applyQiandengDamage(victim, attacker, vStats.attack() * 0.40, false, 0, false, HitKind.PARRY, "盾反");
                    }
                } else {
                    sendSubtitle(victim, "§a盾牌格挡 · 护壁生辉");
                }
                refreshHud();
            } else if (now < vst.parryBuffUntilMs) {
                event.setDamage(event.getDamage() * 0.85);
            }

            if (event.getDamager() instanceof LivingEntity && !event.isCancelled() && contentRegistry != null) {
                vst.armorWearCounter++;
                if ((vst.armorWearCounter % 2) == 0) {
                    ItemStack[] armors = victim.getInventory().getArmorContents();
                    for (int i = 0; i < armors.length; i++) {
                        ItemStack piece = armors[(vst.armorWearCounter / 2 + i) % armors.length];
                        if (EquipmentEngine.degradeSoftDurability(plugin, contentRegistry, piece, 1)) {
                            victim.getInventory().setArmorContents(armors);
                            break;
                        }
                    }
                }
            }
        }

        // 2. Check player LMB melee attack with Qiandeng weapon
        if (event.getDamager() instanceof Player attacker && victimEnt instanceof LivingEntity victim) {
            WeaponArchetype arch = WeaponArchetype.identify(plugin, attacker.getInventory().getItemInMainHand());
            if (arch == null) return;

            CombatPlayerState ast = state(attacker);
            ast.lastCombatMs = now;
            if (now - ast.lastComboHitMs > 1200L) {
                ast.comboStep = 0;
            }
            ast.comboStep = (ast.comboStep % 3) + 1;
            ast.lastComboHitMs = now;

            double comboMult = (ast.comboStep == 3) ? 1.35 : 1.00;
            WeaponArchetype.StatSnapshot stats = WeaponArchetype.computeStats(plugin, attacker);
            double panel = arch.isMagicWeapon() ? (stats.spellPower() * 0.65) : stats.attack();

            if (victim instanceof ArmorStand) {
                event.setCancelled(true);
            } else {
                event.setDamage(0.0);
            }

            boolean backstab = isBackstab(attacker, victim);
            HitResult res = applyQiandengDamage(attacker, victim, panel * comboMult,
                    arch.isMagicWeapon(), stats.critChancePct(), backstab,
                    backstab ? HitKind.BACKSTAB : HitKind.NORMAL,
                    "LMB" + ast.comboStep);

            float pitch = 0.90f + (ast.comboStep - 1) * 0.16f;
            attacker.playSound(attacker.getLocation(), Sound.ENTITY_PLAYER_ATTACK_SWEEP, 0.7f, pitch);
            if (arch == WeaponArchetype.GREATSWORD || arch == WeaponArchetype.SPEAR) {
                vfx.playMeleeComboSlash(attacker, ast.comboStep, arch, ast.vfxMode, transientVfx);
            }
            if (ast.comboStep == 3) {
                if (arch == WeaponArchetype.GREATSWORD) {
                    victim.addPotionEffect(new PotionEffect(PotionEffectType.SLOWNESS, 30, 1, false, false));
                    sendSubtitle(attacker, "§c✦ 震荡重锋 · 第三段重击 ✦");
                }
            }
            if (arch == WeaponArchetype.SPEAR && res.dealt() > 0) {
                if (recordRapidHit(ast.spearTrackers, victim.getUniqueId(), 4000L) == 3) {
                    double bonus = applyQiandengDamage(attacker, victim, stats.attack() * 0.45, false, 0, false, HitKind.TRAIT, "星芒连星").dealt();
                    spawnStarBurstParticles(victim.getLocation().add(0, 1.0, 0), Color.fromRGB(0xA855F7), ast.vfxMode);
                    sendSubtitle(attacker, "§d✦ 星芒连星 +" + Math.round(bonus) + " ✦");
                }
            }
            refreshHud();
        }
    }

    // ==================== Active Weapon Skills ====================

    private void triggerActiveSkill(Player player, WeaponArchetype arch) {
        CombatPlayerState st = state(player);
        long now = System.currentTimeMillis();
        long cdUntil = st.skillCooldowns.getOrDefault(arch, 0L);
        if (now < cdUntil) {
            long sec = Math.max(1L, (cdUntil - now + 999L) / 1000L);
            player.playSound(player.getLocation(), Sound.BLOCK_NOTE_BLOCK_BASS, 0.45f, 0.85f);
            sendSubtitle(player, "§7" + arch.skillName + " 冷却中 (" + sec + "s)");
            return;
        }
        st.skillCooldowns.put(arch, now + arch.cooldownMs);
        st.lastCombatMs = now;
        player.setCooldown(arch.material, (int) (arch.cooldownMs / 50L));

        switch (arch) {
            case GREATSWORD -> castGreatswordArcSlash(player, st);
            case SPEAR -> castSpearWindThrust(player, st);
            case STAFF -> castStaffStarBurst(player, st);
            case CROSSBOW -> toggleCrossbowBurst(player);
        }
    }

    private void castGreatswordArcSlash(Player player, CombatPlayerState st) {
        WeaponArchetype.StatSnapshot stats = WeaponArchetype.computeStats(plugin, player);
        Location origin = player.getEyeLocation().clone();
        Vector3f fwd = origin.getDirection().toVector3f();
        if (fwd.lengthSquared() < 1e-4f) fwd.set(0f, 0f, -1f);
        fwd.normalize();
        Vector3f horiz = new Vector3f(fwd.x, 0f, fwd.z);
        if (horiz.lengthSquared() < 1e-4f) horiz.set(0f, 0f, -1f);
        horiz.normalize();

        // Choreographed 3D curved crescent slash + "震荡重锋" ground shockwave crown
        vfx.playGreatswordSlash(player, origin, horiz, st.vfxMode, transientVfx);

        // Hit cone (150 deg, 4.6m range)
        int hits = 0;
        for (LivingEntity target : collectConeTargets(player, horiz, 4.6, 150.0)) {
            hits++;
            applyQiandengDamage(player, target, stats.attack() * WeaponArchetype.GREATSWORD.skillMultiplier,
                    false, stats.critChancePct(), isBackstab(player, target), HitKind.NORMAL, "裂地弧斩");
            if (!(target instanceof ArmorStand)) {
                target.setVelocity(new Vector(horiz.x * 0.55, 0.22, horiz.z * 0.55));
                target.addPotionEffect(new PotionEffect(PotionEffectType.SLOWNESS, 30, 1, false, false));
            }
        }
        sendSubtitle(player, "§6✦ 裂地弧斩" + (hits > 0 ? " (命中 " + hits + ")" : "") + " ✦");
    }

    private void castSpearWindThrust(Player player, CombatPlayerState st) {
        WeaponArchetype.StatSnapshot stats = WeaponArchetype.computeStats(plugin, player);
        Location origin = player.getEyeLocation().clone();
        Vector dir = origin.getDirection().normalize();
        Vector horiz = dir.clone().setY(0);
        if (horiz.lengthSquared() < 1e-4) horiz = new Vector(0, 0, -1);
        horiz.normalize();

        // Forward dash impulse
        player.setVelocity(horiz.clone().multiply(1.05).setY(0.14));

        // 3D crossed-fin supersonic lance + 3 Mach wind rings (clear of near-eye camera)
        vfx.playSpearThrust(player, origin, dir, st.vfxMode, transientVfx);

        // Piercing line hitbox (4.8m length, 1.55m corridor radius)
        int hits = 0;
        for (LivingEntity target : collectLineTargets(player, origin, dir, 4.8, 1.55)) {
            hits++;
            boolean back = isBackstab(player, target);
            HitResult hr = applyQiandengDamage(player, target,
                    stats.attack() * WeaponArchetype.SPEAR.skillMultiplier,
                    false, stats.critChancePct(), back, back ? HitKind.BACKSTAB : HitKind.NORMAL, "疾风突刺");
            if (hr.dealt() > 0 && recordRapidHit(st.spearTrackers, target.getUniqueId(), 4000L) == 3) {
                applyQiandengDamage(player, target, stats.attack() * 0.45, false, 0, false, HitKind.TRAIT, "星芒连星");
                spawnStarBurstParticles(target.getLocation().add(0, 1.0, 0), Color.fromRGB(0xA855F7), st.vfxMode);
            }
        }
        sendSubtitle(player, "§b✦ 疾风突刺" + (hits > 0 ? " (贯通 " + hits + ")" : "") + " ✦");
    }

    private void fireStaffMagicBolt(Player player) {
        CombatPlayerState st = state(player);
        long now = System.currentTimeMillis();
        if (now - st.lastComboHitMs < 350L) return;
        st.lastCombatMs = now;
        if (now - st.lastComboHitMs > 1200L) st.comboStep = 0;
        st.comboStep = (st.comboStep % 3) + 1;
        st.lastComboHitMs = now;

        WeaponArchetype.StatSnapshot stats = WeaponArchetype.computeStats(plugin, player);
        double mult = (st.comboStep == 3) ? 1.35 : 1.00;
        Location eye = player.getEyeLocation().clone();
        Vector dir = eye.getDirection().normalize();

        // Spawn invisible packet-suppressed snowball tracker (no gravity, 12m beam)
        Snowball bolt = player.getWorld().spawn(eye.clone().add(dir.clone().multiply(0.6)), Snowball.class, sb -> {
            sb.setGravity(false);
            sb.setShooter(player);
            sb.setVelocity(dir.clone().multiply(1.35));
            sb.setPersistent(false);
        });
        packetBridge.hideNextEntitySpawn(bolt.getEntityId());
        player.playSound(player.getLocation(), Sound.ENTITY_BLAZE_SHOOT, 0.55f, 1.35f + st.comboStep * 0.1f);

        boolean sereneStyle = (st.vfxMode == VfxMode.SERENE || st.vfxMode == VfxMode.COMPACT);
        Particle.DustOptions spellCyan = new Particle.DustOptions(
                Color.fromRGB(sereneStyle ? 0xBAE6FD : 0x38BDF8), sereneStyle ? 0.30f : 0.72f);
        Particle.DustOptions spellViolet = new Particle.DustOptions(
                Color.fromRGB(sereneStyle ? 0xFDE68A : 0xA855F7), sereneStyle ? 0.28f : 0.75f);
        final int[] tick = {0};
        final boolean[] hitDone = {false};

        Bukkit.getScheduler().runTaskTimer(plugin, task -> {
            tick[0]++;
            if (!bolt.isValid() || tick[0] > 14 || hitDone[0] || !player.isOnline()) {
                if (bolt.isValid()) bolt.remove();
                task.cancel();
                return;
            }
            Location loc = bolt.getLocation();
            if (st.vfxMode != VfxMode.OFF) {
                if (!sereneStyle) {
                    loc.getWorld().spawnParticle(Particle.DUST, loc, 1, 0.03, 0.03, 0.03,
                            (tick[0] % 2 == 0) ? spellViolet : spellCyan);
                    if (tick[0] % 2 == 0) {
                        loc.getWorld().spawnParticle(Particle.END_ROD, loc, 1, 0.02, 0.02, 0.02, 0.0);
                    }
                } else if (st.vfxMode == VfxMode.SERENE || (tick[0] & 1) == 0) {
                    loc.getWorld().spawnParticle(Particle.DUST, loc, 1, 0.02, 0.02, 0.02,
                            (tick[0] % 2 == 0) ? spellViolet : spellCyan);
                }
            }
            for (Entity near : loc.getWorld().getNearbyEntities(loc, 0.95, 1.25, 0.95)) {
                if (!(near instanceof LivingEntity le) || near == player) continue;
                if (!isValidCombatTarget(player, le)) continue;
                hitDone[0] = true;
                bolt.remove();
                task.cancel();
                applyQiandengDamage(player, le, stats.spellPower() * mult, true,
                        stats.critChancePct(), false, HitKind.SPELL, "星光法球");
                if (st.vfxMode != VfxMode.OFF) {
                    if (sereneStyle) {
                        vfx.playSerenePinpointHit(loc, transientVfx);
                    } else {
                        loc.getWorld().spawnParticle(Particle.WITCH, loc, 6, 0.2, 0.2, 0.2, 0.05);
                    }
                }
                return;
            }
        }, 1L, 1L);
        refreshHud();
    }

    private void castStaffStarBurst(Player player, CombatPlayerState st) {
        WeaponArchetype.StatSnapshot stats = WeaponArchetype.computeStats(plugin, player);
        Location targetCenter = resolveStaffAimLocation(player, 14.0);
        World world = targetCenter.getWorld();

        vfx.playStaffStarBurst(player, targetCenter, st.vfxMode, transientVfx, followTarget -> {
            if (followTarget != null) {
                applyQiandengDamage(player, followTarget, stats.spellPower() * 0.35,
                        true, 0, false, HitKind.TRAIT, "星轨回响");
                return null;
            }
            LivingEntity primaryTarget = null;
            int hits = 0;
            for (Entity near : world.getNearbyEntities(targetCenter, 3.2, 2.5, 3.2)) {
                if (!(near instanceof LivingEntity le) || !isValidCombatTarget(player, le)) continue;
                hits++;
                if (primaryTarget == null) primaryTarget = le;
                applyQiandengDamage(player, le,
                        stats.spellPower() * WeaponArchetype.STAFF.skillMultiplier,
                        true, stats.critChancePct(), false, HitKind.SPELL, "星环爆裂");
                if (!(le instanceof ArmorStand)) {
                    le.addPotionEffect(new PotionEffect(PotionEffectType.SLOWNESS, 40, 1, false, false));
                }
            }
            sendSubtitle(player, "§d✦ 星环爆裂" + (hits > 0 ? " (命中 " + hits + ")" : "") + " ✦");
            return primaryTarget;
        });
    }

    private void toggleCrossbowBurst(Player player) {
        CombatPlayerState st = state(player);
        long now = System.currentTimeMillis();
        if (st.crossbowBurstArmed) {
            st.crossbowBurstArmed = false;
            sendSubtitle(player, "§7已取消三连齐射蓄能");
            return;
        }
        if (now < st.crossbowBurstCooldownUntilMs) {
            long sec = Math.max(1L, (st.crossbowBurstCooldownUntilMs - now + 999L) / 1000L);
            player.playSound(player.getLocation(), Sound.BLOCK_NOTE_BLOCK_BASS, 0.45f, 0.85f);
            sendSubtitle(player, "§7三连齐射 冷却中 (" + sec + "s)");
            return;
        }
        st.crossbowBurstArmed = true;
        st.crossbowBurstCooldownUntilMs = now + WeaponArchetype.CROSSBOW.cooldownMs;
        player.playSound(player.getLocation(), Sound.ITEM_CROSSBOW_LOADING_END, 0.85f, 1.35f);
        sendSubtitle(player, "§a✦ 三连齐射已装填 · 右键发射 ✦");
    }

    private void armOrFireCrossbowShowcase(Player player) {
        CombatPlayerState st = state(player);
        st.crossbowBurstArmed = true;
        st.crossbowBurstCooldownUntilMs = System.currentTimeMillis() + WeaponArchetype.CROSSBOW.cooldownMs;
        Location eye = player.getEyeLocation();
        Vector dir = eye.getDirection().normalize();
        WeaponArchetype.StatSnapshot stats = WeaponArchetype.computeStats(plugin, player);
        double[] angles = {-6.5, 0.0, 6.5};
        for (int i = 0; i < angles.length; i++) {
            Vector spreadDir = rotateYaw(dir, Math.toRadians(angles[i]));
            Arrow arrow = player.launchProjectile(Arrow.class, spreadDir.multiply(2.8));
            arrow.setPickupStatus(AbstractArrow.PickupStatus.DISALLOWED);
            tagBolt(arrow, player, stats.attack() * 0.75, true);
            vfx.playCrossbowMuzzleAndBolt(player, arrow, true, i == 0, st.vfxMode, transientVfx);
        }
        st.crossbowBurstArmed = false;
        player.playSound(player.getLocation(), Sound.ENTITY_IRON_GOLEM_ATTACK, 0.9f, 1.35f);
        sendSubtitle(player, "§a✦ 三连齐射 ✦");
    }

    private void triggerDodgeRoll(Player player) {
        CombatPlayerState st = state(player);
        long now = System.currentTimeMillis();
        if (now < st.dodgeCooldownUntilMs) {
            long sec = Math.max(1L, (st.dodgeCooldownUntilMs - now + 999L) / 1000L);
            if (now > st.dodgeRollMsgUntilMs) {
                st.dodgeRollMsgUntilMs = now + 500L;
                sendSubtitle(player, "§7闪避翻滚冷却 (" + sec + "s)");
            }
            return;
        }
        if (st.combatStamina < 15.0) {
            sendSubtitle(player, "§c体力不足 (需 15)");
            return;
        }

        st.combatStamina -= 15.0;
        st.dodgeCooldownUntilMs = now + 4000L;
        st.invulnerableUntilMs = now + 350L;
        st.lastCombatMs = now;

        Vector dash = player.getLocation().getDirection().setY(0);
        if (dash.lengthSquared() < 1e-4) dash = new Vector(0, 0, -1);
        dash.normalize().multiply(0.95).setY(0.22);
        player.setVelocity(dash);

        player.playSound(player.getLocation(), Sound.ENTITY_BREEZE_SHOOT, 0.85f, 1.35f);
        if (st.vfxMode == VfxMode.SERENE || st.vfxMode == VfxMode.COMPACT) {
            vfx.playSereneHollowBloom(player.getLocation(), transientVfx);
            if (st.vfxMode == VfxMode.SERENE) {
                spawnRingDust(player.getLocation().add(0, 0.2, 0), 1.15, Color.fromRGB(0xBAE6FD), 10, st.vfxMode);
            }
        } else if (st.vfxMode == VfxMode.FULL) {
            Location fx = player.getLocation().add(0, 0.4, 0);
            player.getWorld().spawnParticle(Particle.GUST_EMITTER_SMALL, fx, 1, 0.05, 0.05, 0.05, 0.01);
            spawnRingDust(fx, 1.2, Color.fromRGB(0x38BDF8), 16, st.vfxMode);
        }
        sendSubtitle(player, "§b» 闪避翻滚 (0.3s 无敌) «");
    }

    private void triggerParryShowcase(Player player) {
        CombatPlayerState st = state(player);
        long now = System.currentTimeMillis();
        st.sneakBlockStartMs = now;
        st.parryBuffUntilMs = now + 3000L;
        st.lastCombatMs = now;

        vfx.playParryAegis(player, true, st.vfxMode, transientVfx);
        sendSubtitle(player, "§6✦ 完美盾反 · 护壁生辉 ✦");

        LivingEntity nearest = null;
        double bestDist = 36.0;
        for (Entity e : player.getNearbyEntities(6.0, 3.0, 6.0)) {
            if (e instanceof LivingEntity le && isValidCombatTarget(player, le)) {
                double d = le.getLocation().distanceSquared(player.getLocation());
                if (d < bestDist) {
                    bestDist = d;
                    nearest = le;
                }
            }
        }
        if (nearest != null) {
            WeaponArchetype.StatSnapshot stats = WeaponArchetype.computeStats(plugin, player);
            applyQiandengDamage(player, nearest, stats.attack() * 0.40, false, 0, false, HitKind.PARRY, "盾反");
        }
    }

    // ==================== Damage, Dummy & MythicMobs Helpers ====================

    private record HitResult(double dealt, boolean crit, boolean backstab) {}

    private HitResult applyQiandengDamage(Player attacker, LivingEntity target, double basePower,
            boolean isSpell, int critChancePct, boolean backstab, HitKind defaultKind, String label) {
        int targetArmor = resolveArmor(target);
        boolean crit = critChancePct > 0 && ThreadLocalRandom.current().nextInt(100) < critChancePct;
        double armorMitigation = 1.0 - (targetArmor / (targetArmor + 100.0));
        double dmg = basePower * armorMitigation;
        if (crit) dmg *= WeaponArchetype.CRIT_MULTIPLIER;
        if (backstab) dmg *= 1.25;
        if (target.hasPotionEffect(PotionEffectType.SLOWNESS)) dmg *= 1.15; // Rune synergy: 霜息之印

        HitKind kind = crit ? HitKind.CRIT : defaultKind;
        if (defaultKind == HitKind.PARRY || defaultKind == HitKind.TRAIT || defaultKind == HitKind.BACKSTAB) {
            kind = defaultKind;
        }

        if (target instanceof ArmorStand stand) {
            DummyRecord rec = dummies.get(stand.getUniqueId());
            if (rec != null) {
                long now = System.currentTimeMillis();
                rec.samples.addLast(new HitSample(now, dmg, crit, kind != HitKind.NORMAL && kind != HitKind.SPELL));
                rec.lastHitMs = now;
                if (dmg > rec.peakCrit && (crit || dmg > rec.peakCrit)) rec.peakCrit = dmg;
                if (kind != HitKind.NORMAL && kind != HitKind.SPELL) rec.specialCount++;
                updateDummyBoard(rec, now);
            }
        } else {
            double nextHp = Math.max(0.0, target.getHealth() - dmg);
            target.setHealth(nextHp);
            target.playHurtAnimation(0f);
            if (nextHp <= 0.0) {
                target.setKiller(attacker);
            }
        }

        Location popLoc = target.getLocation().add(
                ThreadLocalRandom.current().nextDouble(-0.45, 0.45),
                target.getHeight() * 0.85 + 0.35,
                ThreadLocalRandom.current().nextDouble(-0.45, 0.45));
        spawnFloatingNumber(popLoc, dmg, kind, label);
        vfx.playHitSpark(target.getLocation().add(0, target.getHeight() * 0.62, 0),
                crit || kind == HitKind.PARRY || kind == HitKind.TRAIT || kind == HitKind.BACKSTAB,
                state(attacker).vfxMode, transientVfx);

        CombatPlayerState ast = state(attacker);
        long hitNow = System.currentTimeMillis();
        if (!target.getUniqueId().equals(ast.lastTargetId)) {
            ast.targetSamples.clear();
        }
        ast.lastTargetId = target.getUniqueId();
        ast.lastTargetHitMs = hitNow;
        ast.lastCombatMs = hitNow;
        ast.lastTargetArmor = targetArmor;
        ast.lastTargetDummy = (target instanceof ArmorStand) && dummies.containsKey(target.getUniqueId());
        ast.targetSamples.addLast(new HitSample(hitNow, dmg, crit, kind != HitKind.NORMAL && kind != HitKind.SPELL));
        if (ast.lastTargetDummy) {
            ast.lastTargetAscii = "DUMMY-" + targetArmor;
            ast.lastTargetDisplay = "测伤木桩 (ARM " + targetArmor + ")";
        } else {
            Component custom = target.customName();
            String raw = custom != null
                    ? PlainTextComponentSerializer.plainText().serialize(custom).replaceAll("§.", "").trim()
                    : "";
            if (raw.isEmpty()) raw = target.getType().name();
            ast.lastTargetDisplay = raw;
            ast.lastTargetAscii = toHudAscii(raw, target.getType().name());
        }
        if (damageHook != null) {
            damageHook.onPlayerDamageDealt(attacker, dmg, ast.lastTargetDummy);
        }
        if (!(target instanceof ArmorStand) && contentRegistry != null) {
            ast.hitWearCounter++;
            if ((ast.hitWearCounter % 2) == 0) {
                ItemStack held = attacker.getInventory().getItemInMainHand();
                if (EquipmentEngine.degradeSoftDurability(plugin, contentRegistry, held, 1)) {
                    ItemMeta heldMeta = held.getItemMeta();
                    if (heldMeta != null) {
                        Integer remDur = heldMeta.getPersistentDataContainer().get(
                                WeaponArchetype.key(plugin, "soft_durability"), PersistentDataType.INTEGER);
                        if (remDur != null && remDur <= 20 && (hitNow - ast.lastDurWarnMs) >= 15_000L) {
                            ast.lastDurWarnMs = hitNow;
                            attacker.sendMessage(Component.text(
                                    "✦ 主手武器软耐久已降至 " + remDur + "/100（归零后词条按 70% 生效），可前往西商铺找「巴顿」或输入 /hub repair 维修。",
                                    NamedTextColor.YELLOW));
                        }
                    }
                }
            }
        }
        refreshHud();
        return new HitResult(dmg, crit, backstab);
    }

    private static String toHudAscii(String display, String typeName) {
        if (display.contains("矿傀")) return "MINE-GOLEM";
        StringBuilder sb = new StringBuilder();
        String src = display.toUpperCase(Locale.ROOT);
        for (int i = 0; i < src.length() && sb.length() < 12; i++) {
            char ch = src.charAt(i);
            if ((ch >= 'A' && ch <= 'Z') || (ch >= '0' && ch <= '9') || ch == '-' || ch == '.') {
                sb.append(ch);
            } else if (ch == '_' || ch == ' ') {
                if (sb.length() > 0 && sb.charAt(sb.length() - 1) != '-') sb.append('-');
            }
        }
        if (sb.length() >= 3) return sb.toString();
        String fb = typeName.replace('_', '-').toUpperCase(Locale.ROOT);
        return fb.length() > 12 ? fb.substring(0, 12) : fb;
    }

    private int resolveArmor(LivingEntity target) {
        Integer pdcArm = target.getPersistentDataContainer().get(keyDummyArmor, PersistentDataType.INTEGER);
        if (pdcArm != null) return pdcArm;
        if (target instanceof Player p) {
            return WeaponArchetype.computeStats(plugin, p).armor();
        }
        return 15;
    }

    private static boolean isBackstab(Player attacker, LivingEntity victim) {
        Vector atkDir = attacker.getLocation().getDirection().setY(0);
        Vector vicDir = victim.getLocation().getDirection().setY(0);
        if (atkDir.lengthSquared() < 1e-4 || vicDir.lengthSquared() < 1e-4) return false;
        return atkDir.normalize().dot(vicDir.normalize()) > 0.45;
    }

    private void spawnFloatingNumber(Location loc, double dmg, HitKind kind, String tag) {
        int val = Math.max(1, (int) Math.round(dmg));
        String txt = switch (kind) {
            case CRIT -> "§6✦ 暴击 " + val + "!";
            case BACKSTAB -> "§c🗡 背刺 " + val;
            case PARRY -> "§e🛡 盾反 " + val;
            case TRAIT -> "§d★ " + tag + " " + val;
            case SPELL -> "§b✧ " + val;
            case HEAL -> "§a+" + val;
            default -> "§f-" + val;
        };
        TextDisplay td = loc.getWorld().spawn(loc, TextDisplay.class, entity -> {
            entity.setBillboard(Display.Billboard.CENTER);
            entity.setBackgroundColor(Color.fromARGB(135, 10, 18, 34));
            entity.setShadowed(true);
            entity.setBrightness(new Display.Brightness(15, 15));
            entity.setInterpolationDuration(0);
            entity.setInterpolationDelay(0);
            entity.text(Component.text(txt));
            float sc = (kind == HitKind.CRIT || kind == HitKind.TRAIT || kind == HitKind.PARRY) ? 0.86f : 0.72f;
            entity.setTransformation(new Transformation(
                    new Vector3f(0f, 0f, 0f),
                    new AxisAngle4f(0f, 0f, 0f, 1f),
                    new Vector3f(sc, sc, sc),
                    new AxisAngle4f(0f, 0f, 0f, 1f)));
            entity.setPersistent(false);
        });
        transientVfx.add(td);

        Bukkit.getScheduler().runTaskLater(plugin, () -> {
            if (!td.isValid()) return;
            td.setInterpolationDelay(0);
            td.setInterpolationDuration(14);
            float sc = td.getTransformation().getScale().x * 0.92f;
            td.setTransformation(new Transformation(
                    new Vector3f(0f, 0.52f, 0f),
                    new AxisAngle4f(0f, 0f, 0f, 1f),
                    new Vector3f(sc, sc, sc),
                    new AxisAngle4f(0f, 0f, 0f, 1f)));
        }, 1L);
        Bukkit.getScheduler().runTaskLater(plugin, () -> {
            if (td.isValid()) td.remove();
            transientVfx.remove(td);
        }, 20L);
    }

    public void spawnArenaDummies(World world) {
        spawnArenaDummies(world, new Location(world, 50.5, 97.0, 2.0, 90f, 0f),
                new Location(world, 50.5, 97.0, 7.0, 90f, 0f));
    }

    public void spawnArenaDummies(World world, Location arm0Approx, Location arm100Approx) {
        if (world == null) return;
        clearDummies();
        Location loc0 = snapToSurface(arm0Approx);
        Location loc100 = snapToSurface(arm100Approx);
        spawnSingleDummyAt(world, loc0, 0);
        spawnSingleDummyAt(world, loc100, 100);
    }

    public void spawnArenaSparringMob(Player player) {
        spawnSparringMob(player);
    }

    private void clearDummies() {
        for (DummyRecord old : new ArrayList<>(dummies.values())) {
            if (old.board != null && old.board.isValid()) old.board.remove();
            if (old.stand != null && old.stand.isValid()) old.stand.remove();
        }
        dummies.clear();
    }

    private void spawnDummies(Player refPlayer, String mode) {
        clearDummies();

        World world = refPlayer.getWorld();
        if ("here".equals(mode)) {
            Location base = refPlayer.getLocation().clone();
            Vector horiz = base.getDirection().setY(0).normalize();
            Vector right = new Vector(-horiz.getZ(), 0, horiz.getX());
            Location l0 = snapToSurface(base.clone().add(horiz.clone().multiply(3.8)).add(right.clone().multiply(-1.5)));
            Location l1 = snapToSurface(base.clone().add(horiz.clone().multiply(3.8)).add(right.clone().multiply(1.5)));
            spawnSingleDummy(world, l0, 0, refPlayer);
            spawnSingleDummy(world, l1, 100, refPlayer);
            refPlayer.sendMessage(Component.text("已在前方生成 0 ARM 与 100 ARM 双测伤木桩！", NamedTextColor.AQUA));
            return;
        }

        if ("0".equals(mode) || "both".equals(mode)) {
            Location loc0 = snapToSurface(new Location(world, 50.5, 97.0, 2.0));
            spawnSingleDummy(world, loc0, 0, refPlayer);
        }
        if ("100".equals(mode) || "both".equals(mode)) {
            Location loc100 = snapToSurface(new Location(world, 50.5, 97.0, 7.0));
            spawnSingleDummy(world, loc100, 100, refPlayer);
        }
        refPlayer.sendMessage(Component.text("✦ 已在东斗技场就位测伤木桩 (ARM 0 & ARM 100)！", NamedTextColor.GOLD));
    }

    private void spawnSingleDummy(World world, Location loc, int armor, Player faceTarget) {
        float yaw = (float) Math.toDegrees(
                Math.atan2(-(faceTarget.getX() - loc.getX()), faceTarget.getZ() - loc.getZ()));
        loc.setYaw(yaw);
        loc.setPitch(0f);
        spawnSingleDummyAt(world, loc, armor);
    }

    private void spawnSingleDummyAt(World world, Location loc, int armor) {
        ArmorStand stand = world.spawn(loc, ArmorStand.class, as -> {
            as.setArms(true);
            as.setBasePlate(true);
            as.setGravity(false);
            as.setCustomNameVisible(false);
            as.getEquipment().setHelmet(new ItemStack(armor >= 100 ? Material.NETHERITE_HELMET : Material.CARVED_PUMPKIN));
            if (armor >= 100) {
                as.getEquipment().setChestplate(new ItemStack(Material.IRON_CHESTPLATE));
                as.getEquipment().setLeggings(new ItemStack(Material.IRON_LEGGINGS));
                as.getEquipment().setBoots(new ItemStack(Material.IRON_BOOTS));
                as.getEquipment().setItemInOffHand(new ItemStack(Material.SHIELD));
            } else {
                as.getEquipment().setChestplate(new ItemStack(Material.LEATHER_CHESTPLATE));
            }
            as.getPersistentDataContainer().set(keyDummyArmor, PersistentDataType.INTEGER, armor);
            as.setPersistent(false);
        });

        Location boardLoc = loc.clone().add(0, 2.25, 0);
        TextDisplay board = world.spawn(boardLoc, TextDisplay.class, td -> {
            td.setBillboard(Display.Billboard.CENTER);
            td.setBackgroundColor(Color.fromARGB(175, 10, 18, 34));
            td.setShadowed(true);
            td.setLineWidth(240);
            td.setBrightness(new Display.Brightness(15, 15));
            td.setTransformation(new Transformation(
                    new Vector3f(0f, 0f, 0f),
                    new AxisAngle4f(0f, 0f, 0f, 1f),
                    new Vector3f(0.46f, 0.46f, 0.46f),
                    new AxisAngle4f(0f, 0f, 0f, 1f)));
            td.setPersistent(false);
        });

        DummyRecord rec = new DummyRecord(stand, board, armor);
        dummies.put(stand.getUniqueId(), rec);
        updateDummyBoard(rec, System.currentTimeMillis());
    }

    private void updateDummyBoard(DummyRecord rec, long now) {
        if (!rec.board.isValid()) return;
        double dps = computeWindowDps(rec.samples, now);
        double total = 0.0;
        for (HitSample s : rec.samples) total += s.dmg;
        double mit = rec.armor / (rec.armor + 100.0) * 100.0;

        String titleColor = rec.armor >= 100 ? "§b" : "§a";
        String line1 = titleColor + "§l[测伤木桩 · ARM " + rec.armor + " / 减伤 " + Math.round(mit) + "%]";
        String line2 = rec.samples.isEmpty()
                ? "§7使用 4 类武器攻击或释放战技"
                : String.format(Locale.ROOT, "§6DPS: §e%.1f  §7|  §f5s总伤: §b%d", dps, Math.round(total));
        String line3 = rec.samples.isEmpty()
                ? "§8公式: ATK/SP × 倍率 × (1 - ARM/(ARM+100))"
                : String.format(Locale.ROOT, "§e峰值单击: §6%d  §7|  §d特质/特殊: %d", Math.round(rec.peakCrit), rec.specialCount);

        rec.board.text(Component.text(line1 + "\n" + line2 + "\n" + line3));
    }

    private void spawnSparringMob(Player player) {
        World world = player.getWorld();
        Location base = player.getLocation().clone();
        Vector horiz = base.getDirection().setY(0).normalize();
        Location spawnLoc = snapToSurface(base.add(horiz.multiply(4.2)));

        boolean mmEnabled = Bukkit.getPluginManager().isPluginEnabled("MythicMobs");
        if (mmEnabled) {
            String cmd = String.format(Locale.ROOT,
                    "mm mobs spawn QiandengMineGolem 1 %s,%.2f,%.2f,%.2f",
                    world.getName(), spawnLoc.getX(), spawnLoc.getY(), spawnLoc.getZ());
            Bukkit.dispatchCommand(Bukkit.getConsoleSender(), cmd);
            for (Entity near : world.getNearbyEntities(spawnLoc, 2.5, 2.5, 2.5)) {
                if (near instanceof LivingEntity && !(near instanceof Player) && !dummies.containsKey(near.getUniqueId())) {
                    near.setPersistent(false);
                    managedEntities.add(near);
                }
            }
            spawnRingDust(spawnLoc.clone().add(0, 0.2, 0), 4.5, Color.fromRGB(0xEF4444), 36, state(player).vfxMode);
            player.sendMessage(Component.text("✦ 已召唤 MythicMobs 失控矿傀 (带红圈震地猛击前摇)！", NamedTextColor.GOLD));
            return;
        }

        IronGolem golem = world.spawn(spawnLoc, IronGolem.class, ig -> {
            ig.customName(Component.text("§b[晶矿谷] 失控矿傀"));
            ig.setCustomNameVisible(true);
            ig.setPersistent(false);
        });
        managedEntities.add(golem);
        spawnRingDust(spawnLoc.clone().add(0, 0.2, 0), 4.5, Color.fromRGB(0xEF4444), 36, state(player).vfxMode);
    }

    // ==================== Targeting & Visual Geometry Helpers ====================

    private Location resolveStaffAimLocation(Player player, double maxRange) {
        Location eye = player.getEyeLocation();
        Vector dir = eye.getDirection().normalize();
        for (double d = 1.5; d <= maxRange; d += 0.6) {
            Location probe = eye.clone().add(dir.clone().multiply(d));
            for (Entity e : player.getWorld().getNearbyEntities(probe, 1.3, 1.5, 1.3)) {
                if (e instanceof LivingEntity le && isValidCombatTarget(player, le)) {
                    return snapToSurface(le.getLocation());
                }
            }
            if (probe.getBlock().getType().isSolid()) {
                return snapToSurface(probe);
            }
        }
        return snapToSurface(eye.clone().add(dir.clone().multiply(Math.min(maxRange, 6.5))));
    }

    private List<LivingEntity> collectConeTargets(Player player, Vector3f horiz, double range, double coneDeg) {
        List<LivingEntity> out = new ArrayList<>();
        double cosMin = Math.cos(Math.toRadians(coneDeg * 0.5));
        Location pLoc = player.getLocation();
        for (Entity e : player.getNearbyEntities(range, 3.0, range)) {
            if (!(e instanceof LivingEntity le) || !isValidCombatTarget(player, le)) continue;
            Vector delta = le.getLocation().toVector().subtract(pLoc.toVector()).setY(0);
            double len = delta.length();
            if (len > range) continue;
            if (len < 0.8 || (delta.getX() * horiz.x + delta.getZ() * horiz.z) / len >= cosMin) {
                out.add(le);
            }
        }
        return out;
    }

    private List<LivingEntity> collectLineTargets(Player player, Location origin, Vector dir, double length, double radius) {
        List<LivingEntity> out = new ArrayList<>();
        for (Entity e : player.getNearbyEntities(length + radius, 3.5, length + radius)) {
            if (!(e instanceof LivingEntity le) || !isValidCombatTarget(player, le)) continue;
            Vector toTarget = le.getLocation().add(0, le.getHeight() * 0.5, 0).toVector().subtract(origin.toVector());
            double along = toTarget.dot(dir);
            if (along < -0.5 || along > length) continue;
            Vector perp = toTarget.subtract(dir.clone().multiply(along));
            if (perp.lengthSquared() <= radius * radius) {
                out.add(le);
            }
        }
        return out;
    }

    private LivingEntity findNearestDummy(Location loc, double radius) {
        LivingEntity best = null;
        double bestDist = radius * radius;
        for (DummyRecord rec : dummies.values()) {
            if (!rec.stand.isValid()) continue;
            double d = rec.stand.getLocation().add(0, 1.0, 0).distanceSquared(loc);
            if (d < bestDist) {
                bestDist = d;
                best = rec.stand;
            }
        }
        return best;
    }

    private boolean isValidCombatTarget(Player attacker, LivingEntity le) {
        if (le == attacker || le.isDead()) return false;
        if (le instanceof ArmorStand stand) {
            return dummies.containsKey(stand.getUniqueId());
        }
        return !(le instanceof Display);
    }

    private int recordRapidHit(Map<UUID, RapidTracker> map, UUID targetId, long windowMs) {
        long now = System.currentTimeMillis();
        RapidTracker tr = map.computeIfAbsent(targetId, k -> new RapidTracker());
        if (now - tr.windowStartMs > windowMs) {
            tr.windowStartMs = now;
            tr.hits = 1;
        } else {
            tr.hits++;
        }
        return tr.hits;
    }

    private boolean hasArcaneAmmo(Player player) {
        for (ItemStack item : player.getInventory().getContents()) {
            if (WeaponArchetype.isCustomItem(plugin, item, "arcane_bolt")) return true;
        }
        return false;
    }

    private void tagBolt(Arrow arrow, Player shooter, double atkPanel, boolean burst) {
        arrow.getPersistentDataContainer().set(keyBoltShooter, PersistentDataType.STRING, shooter.getUniqueId().toString());
        arrow.getPersistentDataContainer().set(keyBoltAtk, PersistentDataType.DOUBLE, atkPanel);
        arrow.getPersistentDataContainer().set(keyBoltBurst, PersistentDataType.INTEGER, burst ? 1 : 0);
        arrow.setDamage(0.1);
    }

    private static Location snapToSurface(Location loc) {
        World w = loc.getWorld();
        int bx = loc.getBlockX();
        int bz = loc.getBlockZ();
        int startY = Math.min(w.getMaxHeight() - 2, loc.getBlockY() + 4);
        int endY = Math.max(w.getMinHeight() + 1, loc.getBlockY() - 8);
        for (int y = startY; y >= endY; y--) {
            if (w.getBlockAt(bx, y, bz).getType().isSolid() && w.getBlockAt(bx, y + 1, bz).isPassable()) {
                Location snapped = loc.clone();
                snapped.setY(y + 1.0);
                return snapped;
            }
        }
        return loc.clone();
    }

    private static void spawnRingDust(Location center, double radius, Color color, int points, VfxMode mode) {
        if (mode == VfxMode.OFF) return;
        int actualPts = (mode == VfxMode.COMPACT)
                ? Math.max(8, points / 2)
                : (mode == VfxMode.SERENE ? Math.max(10, (points * 2) / 3) : points);
        float size = (mode == VfxMode.COMPACT) ? 0.34f : (mode == VfxMode.SERENE ? 0.42f : 0.85f);
        Particle.DustOptions dust = new Particle.DustOptions(color, size);
        for (int i = 0; i < actualPts; i++) {
            double ang = (2.0 * Math.PI * i) / actualPts;
            center.getWorld().spawnParticle(Particle.DUST,
                    center.getX() + radius * Math.cos(ang),
                    center.getY(),
                    center.getZ() + radius * Math.sin(ang),
                    1, 0.02, 0.02, 0.02, dust);
        }
    }

    private void spawnStarBurstParticles(Location center, Color color, VfxMode mode) {
        if (mode == VfxMode.OFF) return;
        if (mode == VfxMode.SERENE || mode == VfxMode.COMPACT) {
            vfx.playSereneHollowBloom(center.clone().add(0, -0.85, 0), transientVfx);
            vfx.playSerenePinpointHit(center, transientVfx);
            return;
        }
        spawnRingDust(center, 2.2, color, 20, mode);
        center.getWorld().spawnParticle(Particle.END_ROD, center, 10, 0.65, 0.45, 0.65, 0.06);
        center.getWorld().spawnParticle(Particle.WITCH, center, 10, 0.7, 0.4, 0.7, 0.05);
    }

    private static void sendSubtitle(Player player, String sub) {
        player.showTitle(Title.title(
                Component.empty(),
                Component.text(sub),
                Title.Times.times(Duration.ofMillis(50), Duration.ofMillis(900), Duration.ofMillis(250))));
    }

    private void triggerSereneDummyGlints(Player player) {
        for (DummyRecord rec : dummies.values()) {
            if (!rec.stand.isValid()) continue;
            Location hitLoc = rec.stand.getLocation().add(0, 1.15, 0);
            vfx.playSerenePinpointHit(hitLoc, transientVfx);
            double dmg = rec.armor >= 100 ? 34.0 : 68.0;
            spawnFloatingNumber(hitLoc.clone().add(0, 0.75, 0), dmg, HitKind.SPELL, "清辉");
        }
    }

    private void refreshHud() {
        if (hudRefreshCallback != null) {
            hudRefreshCallback.run();
        }
    }

    private static Vector rotateYaw(Vector v, double rad) {
        double cos = Math.cos(rad);
        double sin = Math.sin(rad);
        return new Vector(v.getX() * cos - v.getZ() * sin, v.getY(), v.getX() * sin + v.getZ() * cos);
    }
}
