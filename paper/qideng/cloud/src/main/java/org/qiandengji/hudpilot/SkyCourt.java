package org.qiandengji.hudpilot;

import city.qideng.session.Session;
import city.qideng.ui.Painted;
import io.papermc.paper.datacomponent.item.ResolvableProfile;
import io.papermc.paper.dialog.Dialog;
import io.papermc.paper.registry.data.dialog.ActionButton;
import io.papermc.paper.registry.data.dialog.DialogBase;
import io.papermc.paper.registry.data.dialog.action.DialogAction;
import io.papermc.paper.registry.data.dialog.body.DialogBody;
import io.papermc.paper.registry.data.dialog.type.DialogType;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.ArrayDeque;
import java.util.Deque;
import java.util.EnumMap;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ThreadLocalRandom;
import java.util.logging.Level;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import net.kyori.adventure.bossbar.BossBar;
import net.kyori.adventure.key.Key;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.event.ClickCallback;
import net.kyori.adventure.text.event.ClickEvent;
import net.kyori.adventure.text.format.NamedTextColor;
import net.kyori.adventure.title.Title;
import org.bukkit.Bukkit;
import org.bukkit.Color;
import org.bukkit.Difficulty;
import org.bukkit.GameMode;
import org.bukkit.Input;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.NamespacedKey;
import org.bukkit.Particle;
import org.bukkit.Sound;
import org.bukkit.World;
import org.bukkit.attribute.Attribute;
import org.bukkit.entity.Display;
import org.bukkit.entity.LivingEntity;
import org.bukkit.entity.Mannequin;
import org.bukkit.entity.Player;
import org.bukkit.entity.TextDisplay;
import org.bukkit.event.Event;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.block.Action;
import org.bukkit.event.entity.EntityDamageByEntityEvent;
import org.bukkit.event.entity.EntityDamageEvent;
import org.bukkit.event.entity.EntityDeathEvent;
import org.bukkit.event.entity.EntityMountEvent;
import org.bukkit.event.entity.EntityTargetLivingEntityEvent;
import org.bukkit.event.entity.EntityTransformEvent;
import org.bukkit.event.inventory.InventoryClickEvent;
import org.bukkit.event.inventory.InventoryDragEvent;
import org.bukkit.event.player.*;
import org.bukkit.inventory.*;
import org.bukkit.inventory.meta.LeatherArmorMeta;
import org.bukkit.persistence.PersistentDataType;
import org.bukkit.profile.PlayerTextures;
import org.bukkit.scheduler.BukkitTask;
import org.bukkit.scoreboard.Scoreboard;
import org.bukkit.scoreboard.Team;
import org.bukkit.util.Transformation;
import org.bukkit.util.Vector;
import org.joml.Quaternionf;
import org.joml.Vector3f;

/**
 * Private action combat on the east court with Mannequin guardians, 4 weapon styles,
 * native shield parry, 8-way directional dodge, 3D VFX sequences, training dummy DPS,
 * and Glaze/Paper Dialog encounter selection. Delegates combat rules to {@link SkyCombatRules}
 * and NW Spire speedruns to {@link SkySpire}.
 */
final class SkyCourt implements Listener {
    private static final int LIMIT = 90, MAX_POPUPS_PER_PLAYER = 6;
    private static final double CX = 50.5, CZ = 4.5;
    private static final long DPS_WINDOW_MS = 5_000L;
    private static final String TRAINING = "m1_arena_dummy";
    private static final String NO_COLLIDE_TEAM = "qd_sky_court";
    private static final Particle.DustOptions DUST_RED = new Particle.DustOptions(Color.RED, 1.3f);
    private static final Particle.DustOptions DUST_AQUA = new Particle.DustOptions(Color.AQUA, 1.3f);
    private static final Particle.DustOptions DUST_FUCHSIA = new Particle.DustOptions(Color.FUCHSIA, 1.3f);
    private static final double[] OUTER_COS = new double[24], OUTER_SIN = new double[24];
    private static final double[] INNER_COS = new double[12], INNER_SIN = new double[12];
    private static final List<String> VFX_SK_SPEAR = List.of("sp_lance_f0", "sp_lance_f1", "sp_lance_f2", "sp_lance_f3", "sp_lance_f4", "sr_hit");
    private static final List<String> VFX_SK_STAFF = List.of("st_pillar", "st_nova_f0", "st_nova_f1", "st_nova_f2", "st_nova_f3");
    private static final List<String> VFX_SK_CB_MUZZLE = List.of("cb_muzzle", "cb_bolt");
    private static final List<String> VFX_SK_CB_HIT = List.of("sr_dart", "sr_hit");
    private static final List<String> VFX_SK_GS = List.of("gs_shock_f0", "gs_shock_f1", "gs_shock_f2", "sr_hit");
    private static final List<String> VFX_AA_SPEAR = List.of("sp_lance_f0", "sp_lance_f2", "fx_hit");
    private static final List<String> VFX_AA_STAFF = List.of("st_crystal", "sr_seal");
    private static final List<String> VFX_AA_CB = List.of("cb_bolt", "fx_hit");
    private static final List<String> VFX_AA_GS_FIN = List.of("gs_slash_f0", "gs_slash_f2", "gs_slash_f4", "sr_hit");
    private static final List<String> VFX_AA_GS = List.of("sr_slash_f0", "sr_slash_f1", "sr_slash_f2");
    private static final List<String> VFX_DODGE = List.of("sr_ribbon");
    private static final EnumMap<Guardian, NamespacedKey> WIN_DAY_KEYS = new EnumMap<>(Guardian.class);
    private static final Pattern PAT_GUARDIAN = Pattern.compile("\"guardian\":\"([^\"]+)\"");
    private static final Pattern PAT_OPP = Pattern.compile("\"opponent\":\"([^\"]+)\"");
    private static final Pattern PAT_DUR = Pattern.compile("\"durationSec\":(\\d+)");
    private static final Pattern PAT_HITS = Pattern.compile("\"hits\":(\\d+)");
    static {
        for (int i = 0; i < 24; i++) {
            double a = i * Math.PI / 12.0;
            OUTER_COS[i] = Math.cos(a);
            OUTER_SIN[i] = Math.sin(a);
        }
        for (int i = 0; i < 12; i++) {
            double a = i * Math.PI / 6.0;
            INNER_COS[i] = Math.cos(a);
            INNER_SIN[i] = Math.sin(a);
        }
        for (Guardian g : Guardian.values()) {
            WIN_DAY_KEYS.put(g, new NamespacedKey("qideng", "sky_win_" + g.id));
        }
    }

    private enum HitKind { NORMAL, FINISHER, BLOCKED, SKILL, SHIELD_BREAK, PARRY }

    enum Guardian {
        HEAVY("heavy_greatsword", "重剑猛攻傀儡", "AGGRESSIVE_CHASE", "zuri", false,
            Material.NETHERITE_SWORD, Material.IRON_CHESTPLATE, null, Material.NETHERITE_SWORD,
            240, 20, 32, 14, "重击前会停步蓄力，右键举剑弹反或退出红圈"),
        IRON("iron_counter", "盾反铁壁傀儡", "GUARD_COUNTER", "noor", false,
            Material.SHIELD, Material.DIAMOND_CHESTPLATE, null, Material.IRON_SPEAR,
            320, 60, 26, 16, "举盾时会反击，潜行命中或重击战技可破盾两秒"),
        STAR("star_kite", "星法风筝傀儡", "KITE_RANGED", "ari", true,
            Material.BLAZE_ROD, Material.LEATHER_CHESTPLATE, 0x4f78d8, Material.BREEZE_ROD,
            250, 30, 24, 14, "星印锁定脚下，离开蓝圈后用远程或突刺反制"),
        SHADOW("shadow_flank", "暗影背刺傀儡", "FLANK_BURST", "kai", false,
            Material.CROSSBOW, Material.LEATHER_CHESTPLATE, 0x54b8a6, Material.CROSSBOW,
            280, 35, 18, 18, "绕侧突袭，紫圈会有两连冲击，注意 F 键闪避");

        final String id, name, strategy, skin, hint;
        final boolean slim;
        final Material icon, armor, hand;
        final Integer armorDye;
        final int hp, arm, hitDamage, elo;

        Guardian(String id, String name, String strategy, String skin, boolean slim,
                 Material icon, Material armor, Integer armorDye, Material hand,
                 int hp, int arm, int hitDamage, int elo, String hint) {
            this.id = id;
            this.name = name;
            this.strategy = strategy;
            this.skin = skin;
            this.slim = slim;
            this.icon = icon;
            this.armor = armor;
            this.armorDye = armorDye;
            this.hand = hand;
            this.hp = hp;
            this.arm = arm;
            this.hitDamage = hitDamage;
            this.elo = elo;
            this.hint = hint;
        }
    }

    private record HitSample(long atMs, int damage) {}

    static final class Match {
        final Player player;
        Mannequin body;
        Guardian opponent;
        final SkyMenus.ArenaStats stats;
        final SkyCombatRules.CombatProfile combatProfile;
        final SkyCombatRules.CombatState combat = new SkyCombatRules.CombatState();
        final String archetype;
        final int maxHp;
        final boolean spire;
        final int spireAct;
        String enemyName, spireAffix, spireAffixLabel;
        int enemyMaxHp, enemyArm, enemyHitDamage, spireWave;
        boolean awaitingBlessing;
        long blessingDeadlineMs;
        double spireDmgBonus;
        int spireArmBonus;
        double spireCdScale = 1.0;
        final BossBar bar = BossBar.bossBar(Component.empty(), 1, BossBar.Color.GREEN, BossBar.Overlay.PROGRESS);
        final long started = System.nanoTime();
        int hp, enemyHp, hits, age, nextAttack = 30, impact, brokenUntil, dodgeUntil;
        long nextHitMs, ironBarkUntilMs;
        boolean second, needsFtueTraining, usedVitalDew, usedIronBark, cloakBoostActive;
        double markX, markZ, radius;

        Match(Player player, Mannequin body, Guardian opponent, SkyMenus.ArenaStats stats,
              boolean needsFtueTraining, boolean spire, String enemyName,
              int enemyMaxHp, int enemyArm, int enemyHitDamage, int spireWave) {
            this(player, body, opponent, stats, needsFtueTraining, spire, spire ? 1 : 0,
                    enemyName, enemyMaxHp, enemyArm, enemyHitDamage, spireWave, "", "");
        }

        Match(Player player, Mannequin body, Guardian opponent, SkyMenus.ArenaStats stats,
              boolean needsFtueTraining, boolean spire, int spireAct, String enemyName,
              int enemyMaxHp, int enemyArm, int enemyHitDamage, int spireWave,
              String spireAffix, String spireAffixLabel) {
            this.player = player;
            this.body = body;
            this.opponent = opponent;
            this.stats = stats;
            this.combatProfile = SkyCombatRules.CombatProfile.from(stats);
            this.archetype = stats.weapon().archetype();
            this.maxHp = stats.maxHp();
            this.hp = this.maxHp;
            this.spire = spire;
            this.spireAct = spireAct;
            this.enemyName = enemyName;
            this.spireAffix = spireAffix == null ? "" : spireAffix;
            this.spireAffixLabel = spireAffixLabel == null ? "" : spireAffixLabel;
            this.enemyMaxHp = enemyMaxHp;
            this.enemyArm = enemyArm;
            this.enemyHitDamage = enemyHitDamage;
            this.spireWave = spireWave;
            this.enemyHp = enemyMaxHp;
            this.needsFtueTraining = needsFtueTraining;
            this.combat.initForMatch(this.combatProfile, System.currentTimeMillis());
        }

        int effectiveArm() {
            return stats.arm() + spireArmBonus + (System.currentTimeMillis() < ironBarkUntilMs ? 20 : 0);
        }

        int seconds() { return (int) ((System.nanoTime() - started) / 1_000_000_000L); }
        boolean blocking() { return (!spire || "BULWARK".equals(spireAffix)) && opponent == Guardian.IRON && age >= brokenUntil; }
    }

    private static final class DummySession {
        final Player player;
        final Mannequin body;
        SkyMenus.ArenaStats stats;
        SkyCombatRules.CombatProfile combatProfile;
        final SkyCombatRules.CombatState combat = new SkyCombatRules.CombatState();
        String archetype;
        final BossBar bar = BossBar.bossBar(Component.empty(), 1, BossBar.Color.BLUE, BossBar.Overlay.PROGRESS);
        final Deque<HitSample> samples = new ArrayDeque<>();
        int armor, totalDamage, peakHit, hits, age;
        long nextHitMs, suppressUseUntilMs;

        DummySession(Player player, Mannequin body, SkyMenus.ArenaStats stats, int armor) {
            this.player = player;
            this.body = body;
            this.stats = stats;
            this.combatProfile = SkyCombatRules.CombatProfile.from(stats);
            this.archetype = stats.weapon().archetype();
            this.armor = armor;
        }
    }

    static final class Menu extends SkyMenus.FixedMenu {
        final Player owner;
        final Inventory inventory;
        boolean selected;

        Menu(Player owner) {
            this.owner = owner;
            inventory = Bukkit.createInventory(this, 27, Component.text("东斗技场 · 四守卫挑战", NamedTextColor.DARK_RED));
        }

        @Override public Inventory getInventory() { return inventory; }
    }

    private final SkyCity plugin;
    private final World sky;
    private final HubStore store;
    private final ContentRegistry catalog;
    private final SkyGear gear;
    private final SkySpire spire;
    private final Map<UUID, Match> players = new HashMap<>(), guardians = new HashMap<>();
    private final Map<UUID, DummySession> dummies = new HashMap<>(), dummyBodies = new HashMap<>();
    private final Map<UUID, UUID> dialogTokens = new HashMap<>();
    private final Map<UUID, Deque<TextDisplay>> popups = new HashMap<>();
    private final BukkitTask timer;
    private boolean closed;

    SkyCourt(SkyCity plugin, World sky, HubStore store, ContentRegistry catalog, SkyGear gear) {
        this.plugin = plugin;
        this.sky = sky;
        this.store = store;
        this.catalog = catalog;
        this.gear = gear;
        this.spire = new SkySpire(this, plugin, sky, store, catalog, gear);
        gear.bindCourt(this);
        this.timer = Bukkit.getScheduler().runTaskTimer(plugin, this::tick, 2L, 2L);
    }

    boolean isReadyPlayer(Player p) { return ready(p); }
    boolean isEligiblePlayer(Player p) { return eligible(p); }
    boolean isValidMatch(Match m) { return valid(m); }
    UUID registerDialogToken(UUID id) { UUID token = UUID.randomUUID(); dialogTokens.put(id, token); return token; }
    Match getActiveMatch(UUID id) { return players.get(id); }
    DummySession getActiveDummy(UUID id) { return dummies.get(id); }
    void stopMatch(Match m, String message) { stop(m, message); }
    void stopDummySession(DummySession d, String message) { stopDummy(d, message); }
    void putMatch(UUID id, Match m) { players.put(id, m); }
    void registerGuardian(Mannequin body, Match m) { guardians.put(body.getUniqueId(), m); }
    void unregisterGuardian(Mannequin body, Match m) { guardians.remove(body.getUniqueId(), m); }
    void labelMatch(Match m) { label(m); }
    void progressCommission(Player p, int damage) { progress(p, damage); }
    void playAegisHaloFeedback(Player p) {
        p.spawnParticle(Particle.HAPPY_VILLAGER, p.getLocation().add(0, 1.1, 0), 12, 0.45, 0.5, 0.45, 0.02);
        spawnAccentDust(p, p.getLocation().add(0, 1.15, 0), SkyCombatRules.COLOR_BRASS_GOLD, 1.25f, 7, 0.42);
        p.playSound(p, Sound.BLOCK_BEACON_POWER_SELECT, 0.4f, 1.4f);
    }

    void spawnAccentDust(Player viewer, Location at, int rgb, float size, int count, double spread) {
        if (viewer == null || at == null || at.getWorld() != sky || count <= 0) return;
        int clamped = Math.min(8, count);
        viewer.spawnParticle(
                Particle.DUST,
                at,
                clamped,
                spread,
                spread * 0.7,
                spread,
                0.0,
                new Particle.DustOptions(Color.fromRGB(rgb), size));
    }

    void playDodgeAccent(Player p, SkyCombatRules.CombatProfile prof, Location at) {
        if (plugin.pack.active(p)) {
            plugin.pack.playSequence(p, at, p.getLocation().getYaw(), 0f, 1.3f, VFX_DODGE, 6);
        } else {
            p.spawnParticle(Particle.CLOUD, at, 10, 0.3, 0.2, 0.3, 0.04);
        }
        if (prof != null && "rune_gale_step".equals(prof.runeId())) {
            spawnAccentDust(p, at, SkyCombatRules.COLOR_STAR_CYAN, 1.2f, 7, 0.42);
        }
    }

    private boolean ready(Player p) {
        return !closed && p.getWorld() == sky && p.isOnline() && !p.isDead() && p.isValid() && Session.ready(p) && !plugin.returning(p);
    }

    private boolean eligible(Player p) {
        return ready(p) && (p.getGameMode() == GameMode.SURVIVAL || p.getGameMode() == GameMode.ADVENTURE)
            && !p.isInsideVehicle() && !p.isFlying() && !p.isGliding() && p.getItemOnCursor().isEmpty();
    }

    boolean inside(Location loc) {
        return loc != null && loc.getWorld() == sky && loc.getX() >= 40 && loc.getX() < 61
            && loc.getZ() >= -6 && loc.getZ() < 15 && loc.getY() >= 95 && loc.getY() < 116;
    }

    private boolean insideFor(Match m, Location loc) {
        return m.spire ? SkySpire.inside(sky, loc) : inside(loc);
    }

    private static ItemStack icon(Material material, String name, String... lines) {
        return SkyMenus.icon(material, name, NamedTextColor.GRAY, lines);
    }

    private static NamespacedKey winDayKey(Guardian g) {
        return WIN_DAY_KEYS.get(g);
    }

    String energyDay(Player p) {
        var profile = store.getProfile(p.getUniqueId());
        return profile == null ? "" : profile.lastEnergyDay();
    }

    private static boolean wonToday(Player p, Guardian g, String today) {
        if (today.isEmpty()) return false;
        String recorded = p.getPersistentDataContainer().get(winDayKey(g), PersistentDataType.STRING);
        return today.equals(recorded);
    }

    void open(Player p) {
        if (!ready(p)) return;
        String today = energyDay(p);
        var menu = new Menu(p);
        int slot = 10;
        for (var g : Guardian.values()) {
            boolean cleared = wonToday(p, g, today);
            menu.inventory.setItem(slot++, icon(g.icon, g.name + " · " + g.hp + " 体力 · ARM " + g.arm,
                g.hint,
                cleared ? "✔ 今日首胜已领（可继续无压力练习）" : "★ 今日首胜可领：35 灯币 + 5 星徽",
                "积分 +" + g.elo + (cleared ? "，今日首胜奖励已领取" : "，同日再胜仅作练习")));
        }
        menu.inventory.setItem(14, icon(Material.ARMOR_STAND, "测伤木桩 · ARM 0 / 100",
            "无伤练招并显示 5 秒滑动 DPS", "潜行右键木桩切换 ARM 0 / ARM 100", "退出或离开擂台自动收回试玩装备"));
        var companion = store.getCompanion(p.getUniqueId());
        menu.inventory.setItem(15, icon(Material.NETHER_STAR, "擂台积分 " + (companion == null ? 1000 : companion.elo()),
            "限时 90 秒，按工坊实装真实 HP/ARM 参战，败北积分 -8", "进场自动派发 26.3 原生战技装备，离场收回", "走出擂台即可退出，不领取奖励"));
        menu.inventory.setItem(16, icon(Material.WRITABLE_BOOK, "原生弹窗选关 · 配装总览",
            "打开 Paper Dialog 查看当前流派与快速挑战", "可用 /sky forge dialog 切换武器"));
        boolean activeAny = players.containsKey(p.getUniqueId()) || dummies.containsKey(p.getUniqueId());
        menu.inventory.setItem(22, icon(Material.BARRIER, activeAny ? "退出切磋" : "关闭"));
        p.openInventory(menu.inventory);
    }

    void openDialog(Player p) {
        if (!ready(p) || plugin.isInDuel(p)) return;
        UUID id = p.getUniqueId();
        UUID token = UUID.randomUUID();
        dialogTokens.put(id, token);
        SkyMenus.ArenaStats stats = SkyMenus.computeStats(p, catalog, store);
        var comp = store.getCompanion(id);
        int elo = comp == null ? 1000 : comp.elo();
        String today = energyDay(p);

        int winsToday = 0;
        List<Painted.Tab> portraitTabs = new java.util.ArrayList<>();
        List<ActionButton> buttons = new java.util.ArrayList<>();
        for (var g : Guardian.values()) {
            boolean won = wonToday(p, g, today);
            if (won) winsToday++;
            String clearedTag = won ? " [今日已胜]" : "";
            Runnable pick = () -> start(p, g);
            buttons.add(dialogButton(id, token, g.name + " (" + g.hp + " HP / ARM " + g.arm + ")" + clearedTag, pick));
            String shortName = g.name.replace("傀儡", "") + (won ? "[胜]" : "");
            portraitTabs.add(reportTab(id, token, portraitTabs.size(), shortName, g.name + " (" + g.hp + " HP / ARM " + g.arm + ")" + clearedTag, pick));
        }
        if (SkyUiCards.folioLoaded(p)) {
            portraitTabs.add(reportTab(id, token, 4, "测伤木桩", "切换 ARM 0 / 100 测伤", () -> startDummy(p, false)));
            portraitTabs.add(reportTab(id, token, 5, "擂台战报", "查看最近切磋记录", () -> openReport(p)));
            portraitTabs.add(reportTab(id, token, 6, "荣誉双榜", "查看全服 ELO 与圣塔排行", () -> plugin.openBoard(p, "elo")));
            portraitTabs.add(reportTab(id, token, 7, "流派换装", "前往巴顿工坊速配", () -> plugin.openMenu(p, "forge_dialog")));
            List<String> details = List.of(
                    "配装：[" + stats.weapon().archetype() + "] " + stats.weaponDisplayName(),
                    "战甲：" + stats.armorDisplayName(),
                    "面板：HP" + stats.maxHp() + " ATK" + stats.atk() + " SP" + stats.sp() + " ARM" + stats.arm(),
                    "暴击：" + stats.critPct() + "% · 移速 +" + stats.spdPct() + "%",
                    "连招：左键普攻 · 右键/2号格战技",
                    "身法：F/3号格垫步 · 重剑举剑招架");
            SkyUiCards.showPortraitDialog(
                    p, "东斗技场  ·  艾伦擂台", SkyUiCards.ALLEN_PORTRAIT,
                    "艾伦", "东斗技场首席裁判官",
                    "擂台积分 " + elo + " · 今日首胜 " + winsToday + "/4",
                    details, portraitTabs, 2);
            return;
        }
        buttons.add(dialogButton(id, token, "测伤木桩 (ARM 0/100)", () -> startDummy(p, false)));
        buttons.add(dialogButton(id, token, "擂台战报", () -> openReport(p)));
        buttons.add(dialogButton(id, token, "流派换装", () -> plugin.openMenu(p, "forge_dialog")));
        buttons.add(dialogButton(id, token, "稍后再来", () -> {}));

        String summary = "当前配装：[" + stats.weapon().archetype() + "] " + stats.weaponDisplayName()
            + "  |  护甲：" + stats.armorDisplayName()
            + "  |  积分：" + elo
            + "\n真实面板：" + stats.shortSummary()
            + "\n\n操作：左键普攻连击（法杖/手弩可远程）、右键或 2 号格战技、F/3 号格翻滚（重剑可举剑弹反）。";
        p.showDialog(Dialog.create(factory -> factory.empty()
            .base(DialogBase.builder(Component.text("东斗技场 · 艾伦首席裁判", NamedTextColor.GOLD))
                .pause(false).canCloseWithEscape(true)
                .body(SkyUiCards.glazedOrNative(p, plugin.pack.active(p), SkyUiCards.BANNER_COURT,
                        "东斗技场 · 艾伦首席裁判", Material.SHIELD, summary))
                .build())
            .type(DialogType.multiAction(buttons, null, 2))));
    }

    void openSpireDialog(Player p) {
        if (plugin.isInDuel(p)) { p.sendMessage("1v1 约战进行中，请先完成或使用 /sky duel leave 退出。"); return; }
        spire.openDialog(p);
    }

    void startSpire(Player p) {
        startSpire(p, 1);
    }

    void startSpire(Player p, int act) {
        if (plugin.isInDuel(p)) { p.sendMessage("1v1 约战进行中，请先完成或使用 /sky duel leave 退出。"); return; }
        spire.start(p, act);
    }

    void chooseSpireBlessing(Player p, String rawChoice) {
        spire.chooseBlessing(p, rawChoice);
    }

    void openReport(Player p) {
        if (!ready(p)) return;
        UUID id = p.getUniqueId();
        UUID token = UUID.randomUUID();
        dialogTokens.put(id, token);
        SkyMenus.ArenaStats stats = SkyMenus.computeStats(p, catalog, store);
        var comp = store.getCompanion(id);
        int elo = comp == null ? 1000 : comp.elo();
        String today = energyDay(p);
        int winsToday = 0;
        for (Guardian g : Guardian.values()) {
            if (wonToday(p, g, today)) winsToday++;
        }
        List<HubStore.ArenaMatchRecord> recent = store.listRecentArenaMatches(id, 4);
        List<String> lines = new java.util.ArrayList<>(recent.size());
        for (HubStore.ArenaMatchRecord rec : recent) {
            lines.add(formatMatchLine(rec));
        }
        String gearLine = stats.weaponDisplayName() + " / " + stats.armorDisplayName();
        if (SkyUiCards.folioLoaded(p)) {
            var data = new SkyUiCards.ReportCardData(elo, winsToday, gearLine, lines);
            List<Painted.Tab> tabs = List.of(
                    reportTab(id, token, 0, "挑战守卫", "返回东斗技场守卫选关", () -> openDialog(p)),
                    reportTab(id, token, 1, "测伤木桩", "立即切入东斗技场测伤木桩", () -> startDummy(p, false)),
                    reportTab(id, token, 2, "保底强化", "前往巴顿强化台", () -> plugin.openMenu(p, "enhance")),
                    reportTab(id, token, 3, "流派换装", "快速切换武器流派", () -> plugin.openMenu(p, "forge_dialog")),
                    reportTab(id, token, 4, "个人档案", "返回薇拉浮空岛档案卡", () -> plugin.openMenu(p, "profile")),
                    reportTab(id, token, 5, "关闭战报", "关闭当前战报面板", () -> {}));
            SkyUiCards.showCourtReport(p, data, tabs);
            return;
        }
        StringBuilder sb = new StringBuilder();
        sb.append("擂台积分：").append(elo).append("  |  今日首胜：").append(winsToday).append("/4\n");
        sb.append("当前配装：").append(gearLine).append("\n");
        sb.append("面板详情：").append(stats.shortSummary()).append("\n\n");
        if (lines.isEmpty()) {
            sb.append("暂无切磋记录，前往东斗技场挑战四位守卫即可留档。");
        } else {
            sb.append("最近战绩：\n");
            for (String line : lines) {
                sb.append("· ").append(line).append('\n');
            }
        }
        List<ActionButton> buttons = List.of(
                dialogButton(id, token, "挑战守卫", () -> openDialog(p)),
                dialogButton(id, token, "测伤木桩", () -> startDummy(p, false)),
                dialogButton(id, token, "荣誉双榜", () -> plugin.openBoard(p, "elo")),
                dialogButton(id, token, "保底强化", () -> plugin.openMenu(p, "enhance")),
                dialogButton(id, token, "个人档案", () -> plugin.openMenu(p, "profile")),
                dialogButton(id, token, "关闭", () -> {}));
        p.showDialog(Dialog.create(factory -> factory.empty()
            .base(DialogBase.builder(Component.text("东斗技场 · 艾伦战报簿", NamedTextColor.GOLD))
                .pause(false).canCloseWithEscape(true)
                .body(SkyUiCards.withOptionalBanner(plugin.pack.active(p), SkyUiCards.BANNER_COURT, List.of(
                    DialogBody.item(ItemStack.of(Material.WRITABLE_BOOK), null, false, false, 24, 24),
                    DialogBody.plainMessage(Component.text(sb.toString()), 300))))
                .build())
            .type(DialogType.multiAction(buttons, null, 2))));
    }

    private static String formatMatchLine(HubStore.ArenaMatchRecord rec) {
        String outcome = "ATTACKER".equals(rec.winner()) ? "胜" : "退";
        int sec = extractJsonInt(PAT_DUR, rec.replayJson(), 0);
        int hits = extractJsonInt(PAT_HITS, rec.replayJson(), 0);
        String eloTxt = rec.eloDelta() >= 0 ? ("+" + rec.eloDelta() + "分") : (rec.eloDelta() + "分");
        if ("PVP_DUEL".equals(rec.queueType())) {
            String opp = extractJsonString(PAT_OPP, rec.replayJson(), "对手");
            return outcome + " · 约战 " + opp + " · " + sec + "s · " + hits + "击 · " + eloTxt;
        }
        String gId = extractJsonString(PAT_GUARDIAN, rec.replayJson(), "guardian");
        String gName = switch (gId) {
            case "spire_act1" -> "西北星环圣塔";
            case "spire_act2" -> "西北星环圣塔·二幕";
            default -> gId;
        };
        for (Guardian g : Guardian.values()) {
            if (g.id.equals(gId)) {
                gName = g.name;
                break;
            }
        }
        return outcome + " · " + gName + " · " + sec + "s · " + hits + "击 · " + eloTxt;
    }

    private static String extractJsonString(Pattern pat, String json, String fallback) {
        if (json == null) return fallback;
        Matcher m = pat.matcher(json);
        return m.find() ? m.group(1) : fallback;
    }

    private static int extractJsonInt(Pattern pat, String json, int fallback) {
        if (json == null) return fallback;
        Matcher m = pat.matcher(json);
        if (!m.find()) return fallback;
        try {
            return Integer.parseInt(m.group(1));
        } catch (NumberFormatException ignored) {
            return fallback;
        }
    }

    private Painted.Tab reportTab(UUID id, UUID token, int icon, String label, String tip, Runnable action) {
        var click = customClickAction(id, token, action);
        return new Painted.Tab(icon, label, tip, ClickEvent.custom(click.id(), click.additions()));
    }

    private DialogAction.CustomClickAction customClickAction(UUID id, UUID token, Runnable action) {
        return DialogAction.customClick((view, audience) -> {
            if (!(audience instanceof Player player) || !player.getUniqueId().equals(id)) return;
            if (!plugin.isEnabled()) return;
            Bukkit.getScheduler().runTask(plugin, () -> {
                if (!dialogTokens.remove(id, token) || !ready(player)) return;
                action.run();
            });
        }, ClickCallback.Options.builder().uses(1).lifetime(Duration.ofSeconds(90)).build());
    }

    ActionButton dialogButton(UUID id, UUID token, String label, Runnable action) {
        return ActionButton.create(Component.text(label), null, 140, customClickAction(id, token, action));
    }

    @EventHandler
    public void click(InventoryClickEvent e) {
        if (!(e.getView().getTopInventory().getHolder() instanceof Menu menu)) return;
        if (!menu.select(plugin, e)) return;
        int slot = e.getRawSlot();
        if (menu.selected || menu.owner != e.getWhoClicked() || !ready(menu.owner)
                || (slot != 22 && slot != 14 && slot != 16 && (slot < 10 || slot > 13))) return;
        menu.selected = true;
        Bukkit.getScheduler().runTask(plugin, () -> {
            Player p = menu.owner;
            if (!ready(p) || p.getOpenInventory().getTopInventory().getHolder() != menu) return;
            p.closeInventory();
            Match current = players.get(p.getUniqueId());
            DummySession currentDummy = dummies.get(p.getUniqueId());
            if (slot == 22) {
                if (current != null) stop(current, "已退出切磋。");
                if (currentDummy != null) stopDummy(currentDummy, "已收起测伤木桩。");
            } else if (slot == 16) {
                openDialog(p);
            } else if (current != null || currentDummy != null) {
                p.sendMessage("请先结束当前切磋或木桩演练。");
            } else if (slot == 14) {
                startDummy(p, false);
            } else {
                start(p, Guardian.values()[slot - 10]);
            }
        });
    }

    @EventHandler public void drag(InventoryDragEvent e) {
        if (e.getView().getTopInventory().getHolder() instanceof Menu menu) menu.block(plugin, e);
    }

    boolean clear(int x, int y, int z) {
        return sky.isChunkLoaded(x >> 4, z >> 4) && sky.getBlockAt(x, y - 1, z).getType().isSolid()
            && sky.getBlockAt(x, y, z).isEmpty() && sky.getBlockAt(x, y + 1, z).isEmpty()
            && sky.getBlockAt(x, y + 2, z).isEmpty();
    }

    private Location entranceLoc() {
        double x = clear(45, 96, 4) ? 45.5 : 43.5;
        return new Location(sky, x, 96, CZ, -90, 0);
    }

    boolean isInMatch(Player p) {
        return players.containsKey(p.getUniqueId());
    }

    boolean isBusy(Player p) {
        return players.containsKey(p.getUniqueId()) || dummies.containsKey(p.getUniqueId());
    }

    boolean refreshDummyLoadout(Player p) {
        DummySession d = dummies.get(p.getUniqueId());
        if (d == null || !validDummy(d)) return false;
        d.stats = SkyMenus.computeStats(p, catalog, store);
        d.combatProfile = SkyCombatRules.CombatProfile.from(d.stats);
        d.archetype = d.stats.weapon().archetype();
        d.hits = 0;
        d.nextHitMs = 0L;
        d.samples.clear();
        d.totalDamage = 0;
        d.peakHit = 0;
        d.combat.resetAll();
        gear.equipArenaLoadout(p, d.stats);
        updateDummyHud(d);
        p.playSound(p, Sound.ITEM_ARMOR_EQUIP_IRON, 0.65f, 1.1f);
        p.sendMessage("木桩体验武装已实时切换为 [" + d.archetype + "]（" + d.stats.shortSummary() + "）！");
        return true;
    }

    private Team collisionTeam(boolean create) {
        var mgr = Bukkit.getScoreboardManager();
        if (mgr == null) return null;
        Scoreboard sb = mgr.getMainScoreboard();
        Team team = sb.getTeam(NO_COLLIDE_TEAM);
        if (team == null && create) {
            team = sb.registerNewTeam(NO_COLLIDE_TEAM);
        }
        if (team != null) {
            team.setOption(Team.Option.COLLISION_RULE, Team.OptionStatus.NEVER);
        }
        return team;
    }

    void removeMannequinBody(Mannequin body) {
        if (body == null) return;
        Team team = collisionTeam(false);
        if (team != null) team.removeEntity(body);
        if (body.isValid() && !body.isDead()) body.remove();
    }

    Mannequin spawnMannequinBody(Location loc, String skinIdKey, String skinName, boolean slim,
                                 Material hand, Material offHand, Material chest, Integer chestDye,
                                 boolean immovable, String tag) {
        return spawnMannequinBody(loc, skinIdKey, skinName, slim, hand, offHand, chest, chestDye, immovable, tag, 1.0);
    }

    Mannequin spawnMannequinBody(Location loc, String skinIdKey, String skinName, boolean slim,
                                 Material hand, Material offHand, Material chest, Integer chestDye,
                                 boolean immovable, String tag, double scale) {
        Mannequin body = sky.spawn(loc, Mannequin.class, m -> {
            UUID skinId = UUID.nameUUIDFromBytes(("qideng:sky:" + skinIdKey).getBytes(StandardCharsets.UTF_8));
            String profileName = "qd_" + skinIdKey;
            if (profileName.length() > 16) profileName = profileName.substring(0, 16);
            ResolvableProfile profile = ResolvableProfile.resolvableProfile()
                .name(profileName)
                .uuid(skinId)
                .skinPatch(b -> b.body(Key.key("minecraft:entity/player/" + (slim ? "slim/" : "wide/") + skinName))
                    .model(slim ? PlayerTextures.SkinModel.SLIM : PlayerTextures.SkinModel.CLASSIC))
                .build();
            m.setProfile(profile);
            m.setDescription(null);
            m.setImmovable(immovable);
            m.setInvulnerable(false);
            m.setGravity(false);
            m.setSilent(true);
            // Keep collides=true so 26.3 PIERCING_WEAPON/KINETIC_WEAPON raycasts see Mannequin as pickable;
            // entity pushing is disabled separately via the scoreboard collision rule.
            m.setCollidable(true);
            m.setVisibleByDefault(false);
            m.setPersistent(false);
            m.addScoreboardTag(tag);
            m.setCustomNameVisible(true);
            var gearEquip = m.getEquipment();
            gearEquip.clear();
            gearEquip.setHelmet(ItemStack.of(Material.DIAMOND_HELMET));
            ItemStack chestItem = ItemStack.of(chest);
            if (chestDye != null && chestItem.getItemMeta() instanceof LeatherArmorMeta) {
                chestItem.editMeta(LeatherArmorMeta.class, meta -> meta.setColor(Color.fromRGB(chestDye)));
            }
            gearEquip.setChestplate(chestItem);
            gearEquip.setLeggings(ItemStack.of(Material.IRON_LEGGINGS));
            gearEquip.setBoots(ItemStack.of(Material.IRON_BOOTS));
            if (hand != null) gearEquip.setItemInMainHand(ItemStack.of(hand));
            if (offHand != null) gearEquip.setItemInOffHand(ItemStack.of(offHand));
        });
        if (Math.abs(scale - 1.0) > 1e-3) {
            var inst = body.getAttribute(Attribute.SCALE);
            if (inst != null) inst.setBaseValue(scale);
        }
        Team team = collisionTeam(true);
        if (team != null) team.addEntity(body);
        return body;
    }

    private void start(Player p, Guardian g) {
        if (plugin.isInDuel(p)) {
            p.sendMessage("1v1 约战进行中，请先完成或使用 /sky duel leave 退出。");
            return;
        }
        var profile = store.getProfile(p.getUniqueId());
        if (!eligible(p) || sky.getDifficulty() == Difficulty.PEACEFUL || profile == null) {
            p.sendMessage("请以生存或冒险模式步行入场，和平难度暂停切磋。");
            return;
        }
        if (!clear(50, 96, 4) || !clear(43, 96, 4)) {
            p.sendMessage("东斗技场尚未就绪，请靠近裁判艾伦后重试。");
            return;
        }
        DummySession oldDummy = dummies.get(p.getUniqueId());
        if (oldDummy != null) stopDummy(oldDummy, null);
        Match oldMatch = players.get(p.getUniqueId());
        if (oldMatch != null) stop(oldMatch, null);

        Location entrance = entranceLoc();
        if (!p.teleport(entrance) || !eligible(p) || !inside(p.getLocation())) return;

        Mannequin body = spawnMannequinBody(new Location(sky, CX, 96, CZ, 90, 0),
            g.name().toLowerCase(Locale.ROOT), g.skin, g.slim, g.hand, g == Guardian.IRON ? Material.SHIELD : null,
            g.armor, g.armorDye, false, "qd_sky_guardian");
        if (!body.isValid() || !eligible(p)) {
            removeMannequinBody(body);
            p.sendMessage("守卫未能入场，本次挑战已取消。");
            return;
        }
        SkyMenus.ArenaStats stats = SkyMenus.computeStats(p, catalog, store);
        var m = new Match(p, body, g, stats, profile.ftueStep() == 1, false, g.name, g.hp, g.arm, g.hitDamage, 0);
        players.put(p.getUniqueId(), m);
        guardians.put(body.getUniqueId(), m);
        gear.equipArenaLoadout(p, stats);
        label(m);
        p.showEntity(plugin, body);
        p.showBossBar(m.bar);
        p.sendMessage(Component.text("艾伦 · " + g.name + "入场！" + g.hint + "。", NamedTextColor.GOLD));
        p.sendMessage("已配发擂台体验武装（[" + stats.weapon().archetype() + "] " + stats.shortSummary() + "），走出擂台自动退出并归还背包。");
    }

    private void onEnemyDefeated(Match m) {
        if (!m.spire) {
            if (SkyCombatRules.onEnemyDefeated(m.combatProfile, m.combat, System.currentTimeMillis())) {
                playAegisHaloFeedback(m.player);
            }
            finish(m, true);
            return;
        }
        if (m.spireWave < 3) {
            spire.advanceWave(m);
        } else {
            if (SkyCombatRules.onEnemyDefeated(m.combatProfile, m.combat, System.currentTimeMillis())) {
                playAegisHaloFeedback(m.player);
            }
            spire.finish(m, true);
        }
    }

    void startDummy(Player p, boolean heavyArmor) {
        if (plugin.isInDuel(p)) {
            p.sendMessage("1v1 约战进行中，请先完成或使用 /sky duel leave 退出。");
            return;
        }
        if (!eligible(p) || store.getProfile(p.getUniqueId()) == null) {
            p.sendMessage("请以生存或冒险模式进入东斗技场测试木桩。");
            return;
        }
        if (!clear(50, 96, 4) || !clear(43, 96, 4)) {
            p.sendMessage("东斗技场尚未就绪，请靠近裁判艾伦后重试。");
            return;
        }
        Match oldMatch = players.get(p.getUniqueId());
        if (oldMatch != null) stop(oldMatch, null);
        DummySession oldDummy = dummies.get(p.getUniqueId());
        if (oldDummy != null) stopDummy(oldDummy, null);

        Location entrance = entranceLoc();
        if (!p.teleport(entrance) || !eligible(p) || !inside(p.getLocation())) return;

        int armorVal = heavyArmor ? 100 : 0;
        Mannequin body = spawnMannequinBody(new Location(sky, CX, 96, CZ, 90, 0),
            "dummy", "steve", false, null, null,
            heavyArmor ? Material.NETHERITE_CHESTPLATE : Material.LEATHER_CHESTPLATE,
            heavyArmor ? null : 0x8b6a4e, true, "qd_sky_dummy");
        if (!body.isValid() || !eligible(p)) {
            removeMannequinBody(body);
            p.sendMessage("测伤木桩未能就位，请稍后重试。");
            return;
        }
        SkyMenus.ArenaStats stats = SkyMenus.computeStats(p, catalog, store);
        var d = new DummySession(p, body, stats, armorVal);
        dummies.put(p.getUniqueId(), d);
        dummyBodies.put(body.getUniqueId(), d);
        gear.equipArenaLoadout(p, stats);
        updateDummyHud(d);
        p.showEntity(plugin, body);
        p.showBossBar(d.bar);
        p.sendMessage("艾伦 · 测伤木桩已就位（当前 ARM " + armorVal + "）。潜行右键木桩或输入 /sky dummy armor 切换 ARM 0 / ARM 100，走出擂台自动收场。");
    }

    void toggleDummyArmor(Player p) {
        DummySession d = dummies.get(p.getUniqueId());
        if (d == null || !ready(p) || !d.body.isValid()) {
            startDummy(p, true);
            return;
        }
        d.armor = d.armor == 0 ? 100 : 0;
        d.samples.clear();
        d.totalDamage = 0;
        d.peakHit = 0;
        d.combat.resetAll();
        ItemStack chest = ItemStack.of(d.armor == 100 ? Material.NETHERITE_CHESTPLATE : Material.LEATHER_CHESTPLATE);
        if (d.armor == 0) {
            chest.editMeta(LeatherArmorMeta.class, meta -> meta.setColor(Color.fromRGB(0x8b6a4e)));
        }
        d.body.getEquipment().setChestplate(chest);
        updateDummyHud(d);
        p.playSound(p, Sound.BLOCK_ANVIL_USE, 0.45f, d.armor == 100 ? 0.8f : 1.3f);
        p.sendMessage("测伤木桩已切换为 ARM " + d.armor + "，5 秒 DPS 计数已清零。");
    }

    private void updateDummyHud(DummySession d) {
        long nowMs = System.currentTimeMillis();
        while (!d.samples.isEmpty() && nowMs - d.samples.peekFirst().atMs() > DPS_WINDOW_MS) {
            d.samples.removeFirst();
        }
        int windowSum = 0;
        for (HitSample s : d.samples) windowSum += s.damage();
        double dps = windowSum / 5.0;
        String dpsText = String.format(Locale.ROOT, "%.1f", dps);
        d.body.customName(Component.text("测伤木桩 [ARM " + d.armor + "]  累计 " + d.totalDamage, NamedTextColor.AQUA));
        d.bar.name(Component.text("测伤木桩 [ARM " + d.armor + "] · [" + d.stats.weapon().name()
            + "] · 5秒 DPS: " + dpsText + " · 峰值 " + d.peakHit + " · 累计 " + d.totalDamage + " · 潜行右键切甲"));
        d.bar.progress((float) Math.min(1.0, dps / 60.0));
        d.bar.color(d.armor == 100 ? BossBar.Color.PURPLE : BossBar.Color.BLUE);
    }

    private static void label(Match m) {
        if (m.body == null) return;
        m.body.customName(Component.text(m.enemyName + " [ARM " + m.enemyArm + "]  " + m.enemyHp + "/" + m.enemyMaxHp,
            NamedTextColor.RED));
    }

    private boolean valid(Match m) {
        int limit = m.spire ? SkySpire.limitForAct(m.spireAct) : LIMIT;
        if (!eligible(m.player) || m.seconds() >= limit || !insideFor(m, m.player.getLocation())) return false;
        if (m.awaitingBlessing && m.body == null) return true;
        return m.body != null && m.body.isValid() && !m.body.isDead() && insideFor(m, m.body.getLocation());
    }

    private boolean validDummy(DummySession d) {
        return eligible(d.player) && d.body.isValid() && !d.body.isDead()
            && inside(d.player.getLocation()) && inside(d.body.getLocation());
    }

    @EventHandler(priority = EventPriority.NORMAL, ignoreCancelled = true)
    public void sneakDummyInteract(PlayerInteractEntityEvent e) {
        DummySession d = dummyBodies.get(e.getRightClicked().getUniqueId());
        if (d == null) return;
        e.setCancelled(true);
        if (e.getHand() == EquipmentSlot.HAND && e.getPlayer() == d.player && d.player.isSneaking()) {
            d.suppressUseUntilMs = System.currentTimeMillis() + 250L;
            toggleDummyArmor(d.player);
        }
    }

    // Only a direct, uncancelled interaction with this exact Mannequin can score. Ignore real damage.
    @EventHandler(priority = EventPriority.NORMAL, ignoreCancelled = true)
    public void hit(EntityDamageByEntityEvent e) {
        UUID entityId = e.getEntity().getUniqueId();
        Match m = guardians.get(entityId);
        DummySession d = m == null ? dummyBodies.get(entityId) : null;
        if (m == null && d == null) return;
        e.setCancelled(true);
        if (e.getCause() != EntityDamageEvent.DamageCause.ENTITY_ATTACK) return;
        if (m != null) {
            if (e.getDamager() == m.player) performMatchPrimary(m, false);
        } else if (e.getDamager() == d.player) {
            performDummyPrimary(d, false);
        }
    }

    static long attackIntervalMs(String archetype) {
        return switch (archetype) {
            case "SPEAR" -> 680L;
            case "CROSSBOW" -> 780L;
            case "STAFF" -> 830L;
            default -> 1050L;
        };
    }

    static boolean checkPrimaryTarget(Player p, LivingEntity target, String archetype, boolean rangedCheck) {
        if (!p.canSee(target) || !p.hasLineOfSight(target)) return false;
        if (!rangedCheck) {
            double reachSq = "SPEAR".equals(archetype) ? 4.6 * 4.6 : "STAFF".equals(archetype) ? 4.2 * 4.2 : 3.6 * 3.6;
            return p.getLocation().distanceSquared(target.getLocation()) <= reachSq;
        }
        double maxDist = "STAFF".equals(archetype) ? 10.5 : 12.5;
        Location eye = p.getEyeLocation();
        Vector toTarget = target.getLocation().add(0, 1.0, 0).subtract(eye).toVector();
        double dist = toTarget.length();
        double dot = dist > 1e-4 ? eye.getDirection().normalize().dot(toTarget.clone().normalize()) : 1.0;
        return dist <= maxDist && dot >= 0.80;
    }

    static void spawnRangedTrail(Player p, Location eye, Location hitLoc, String archetype, boolean arcaneBolt) {
        Particle ptype = arcaneBolt ? Particle.END_ROD
            : "STAFF".equals(archetype) ? Particle.END_ROD : Particle.CRIT;
        Vector step = hitLoc.toVector().subtract(eye.toVector()).multiply(1.0 / 8.0);
        Location cur = eye.clone();
        for (int i = 0; i < 8; i++) {
            cur.add(step);
            p.spawnParticle(ptype, cur, arcaneBolt ? 2 : 1, 0.02, 0.02, 0.02, 0.01);
        }
        p.playSound(p, "STAFF".equals(archetype) ? Sound.ENTITY_EVOKER_CAST_SPELL : Sound.ITEM_CROSSBOW_SHOOT, 0.6f, 1.3f);
    }

    private boolean consumeArcaneBolt(Player p, String archetype, Match m) {
        if (!"CROSSBOW".equals(archetype) || !SkyMenus.consumeAlchemyStock(p, "ammo_arcane_bolt")) {
            return false;
        }
        gear.syncArenaAlchemySlots(p, archetype, m != null && m.usedVitalDew, m != null && m.usedIronBark);
        return true;
    }

    static String strikeTags(boolean arcaneBolt, SkyCombatRules.StrikeResult res) {
        return (arcaneBolt ? " ✦星矢" : "")
            + (res.frostConsumed() ? " ❄霜息" : "")
            + (res.manaSurgeConsumed() ? " ✦过载" : "")
            + (res.quakeDamage() > 0 ? " ✦震荡" : "")
            + (res.starChainDamage() > 0 ? " ✦连星" : "")
            + (res.orbitEchoDamage() > 0 ? " ✦回响" : "")
            + (res.crit() ? " ★暴击" : "");
    }

    private boolean performMatchPrimary(Match m, boolean rangedCheck) {
        Player p = m.player;
        long now = System.currentTimeMillis();
        if (now < m.nextHitMs || m.awaitingBlessing || m.body == null || !valid(m)
                || !checkPrimaryTarget(p, m.body, m.archetype, rangedCheck)) return false;
        m.nextHitMs = now + attackIntervalMs(m.archetype);
        m.hits++;
        boolean finisher = m.hits % 3 == 0;
        double mult = finisher ? 1.35 : 1.0;
        boolean brokeShield = m.blocking() && p.isSneaking();
        boolean blockedCounter = m.blocking() && !p.isSneaking();
        boolean arcaneBolt = !blockedCounter && consumeArcaneBolt(p, m.archetype, m);
        double spireMult = m.spire ? (1.0 + m.spireDmgBonus) : 1.0;
        double extraMult = (arcaneBolt ? 1.10 : 1.0) * spireMult;
        SkyCombatRules.StrikeResult res = SkyCombatRules.resolveOffensiveStrike(
            m.combatProfile, m.combat, m.enemyArm, mult, true, finisher, false, blockedCounter,
            m.hp < m.maxHp, extraMult, now, ThreadLocalRandom.current().nextDouble());
        int rawReflect = blockedCounter ? SkyCombatRules.mitigateIncoming(10, m.effectiveArm()) : 0;
        Location hitLoc = m.body.getLocation().add(0, 1.1, 0);
        if (rangedCheck) spawnRangedTrail(p, p.getEyeLocation(), hitLoc, m.archetype, arcaneBolt);
        HitKind kind = brokeShield ? HitKind.SHIELD_BREAK
            : blockedCounter ? HitKind.BLOCKED
            : finisher ? HitKind.FINISHER : HitKind.NORMAL;
        Mannequin bodyRef = m.body;
        int shownArm = SkyCombatRules.effectiveTargetArm(m.enemyArm, m.combat, now);
        int dealt = applyStrikeToMatch(m, res, kind, rawReflect, now);
        playCombatVfx(p, bodyRef.getLocation(), m.archetype, false, finisher);
        if (players.get(p.getUniqueId()) == m) {
            String tags = strikeTags(arcaneBolt, res);
            if (brokeShield) {
                p.playSound(p, Sound.ITEM_SHIELD_BREAK, 0.75f, 1.0f);
                p.sendActionBar(Component.text("破盾成功！连击" + tags + " -" + dealt, NamedTextColor.GOLD));
            } else if (blockedCounter) {
                p.playSound(p, Sound.ITEM_SHIELD_BLOCK, 0.75f, 0.9f);
                p.sendActionBar(Component.text("守卫举盾反击！（潜行/战技破盾）", NamedTextColor.RED));
            } else if (finisher) {
                p.sendActionBar(Component.text("三段重击！" + tags + " -" + dealt, NamedTextColor.GOLD));
            } else {
                p.sendActionBar(Component.text("连击 " + (m.hits % 3) + "/3" + tags + " · -" + dealt + " (ARM " + shownArm + ")", NamedTextColor.WHITE));
            }
        }
        return true;
    }

    private boolean performDummyPrimary(DummySession d, boolean rangedCheck) {
        Player p = d.player;
        long now = System.currentTimeMillis();
        if (now < d.nextHitMs || !validDummy(d) || !checkPrimaryTarget(p, d.body, d.archetype, rangedCheck)) return false;
        d.nextHitMs = now + attackIntervalMs(d.archetype);
        d.hits++;
        boolean finisher = d.hits % 3 == 0;
        double mult = finisher ? 1.35 : 1.0;
        boolean arcaneBolt = consumeArcaneBolt(p, d.archetype, null);
        SkyCombatRules.StrikeResult res = SkyCombatRules.resolveOffensiveStrike(
            d.combatProfile, d.combat, d.armor, mult, true, finisher, false, false,
            false, arcaneBolt ? 1.10 : 1.0, now, ThreadLocalRandom.current().nextDouble());
        int effArm = SkyCombatRules.effectiveTargetArm(d.armor, d.combat, now);
        Location hitLoc = d.body.getLocation().add(0, 1.1, 0);
        if (rangedCheck) spawnRangedTrail(p, p.getEyeLocation(), hitLoc, d.archetype, arcaneBolt);
        HitKind kind = finisher ? HitKind.FINISHER : HitKind.NORMAL;
        int dealt = applyStrikeToDummy(d, res, kind, now);
        playCombatVfx(p, d.body.getLocation(), d.archetype, false, finisher);
        String suffix = (finisher ? "（三段重击）" : "") + strikeTags(arcaneBolt, res);
        p.sendActionBar(Component.text("命中木桩" + suffix + " -" + dealt + "（ARM " + effArm + "）",
            res.crit() ? NamedTextColor.GOLD : NamedTextColor.AQUA));
        return true;
    }

    @EventHandler(priority = EventPriority.NORMAL)
    public void interactUse(PlayerInteractEvent e) {
        if (e.useItemInHand() == Event.Result.DENY || e.getHand() != EquipmentSlot.HAND) return;
        Action act = e.getAction();
        Player p = e.getPlayer();
        if (!ready(p) || !gear.inMode(p, "arena")) return;
        ItemStack held = e.getItem();
        if (!SkyGear.isTempItem(held)) return;
        String role = SkyGear.tempRole(held);
        if (act == Action.LEFT_CLICK_AIR || act == Action.LEFT_CLICK_BLOCK) {
            if (!"arena_weapon".equals(role)) return;
            Match m = players.get(p.getUniqueId());
            DummySession d = m == null ? dummies.get(p.getUniqueId()) : null;
            if (m == null && d == null) return;
            String archetype = m != null ? m.archetype : d.archetype;
            if (!"STAFF".equals(archetype) && !"CROSSBOW".equals(archetype)) return;
            e.setUseItemInHand(Event.Result.DENY);
            if (m != null) performMatchPrimary(m, true);
            else performDummyPrimary(d, true);
            return;
        }
        if (act != Action.RIGHT_CLICK_AIR && act != Action.RIGHT_CLICK_BLOCK) return;
        if ("arena_dodge".equals(role)) {
            e.setUseItemInHand(Event.Result.DENY);
            triggerDodge(p);
            return;
        }
        Match m = players.get(p.getUniqueId());
        DummySession d = m == null ? dummies.get(p.getUniqueId()) : null;
        if (m == null && d == null) return;
        if (m != null && (m.awaitingBlessing || m.body == null)) {
            if ("arena_potion_dew".equals(role) || "arena_potion_bark".equals(role) || "arena_skill".equals(role) || "arena_weapon".equals(role)) {
                e.setUseItemInHand(Event.Result.DENY);
                return;
            }
        }
        if (d != null && System.currentTimeMillis() < d.suppressUseUntilMs) {
            e.setUseItemInHand(Event.Result.DENY);
            return;
        }
        if ("arena_potion_dew".equals(role) || "arena_potion_bark".equals(role)) {
            e.setUseItemInHand(Event.Result.DENY);
            useArenaPotion(p, m, role);
            return;
        }
        String archetype = m != null ? m.archetype : d.archetype;
        if ("arena_skill".equals(role) || ("arena_weapon".equals(role) && !"GREATSWORD".equals(archetype))) {
            e.setUseItemInHand(Event.Result.DENY);
            executeSkill(p, m, d, archetype);
        }
    }

    private void useArenaPotion(Player p, Match m, String role) {
        if (m == null) {
            p.sendActionBar(Component.text("炼金药剂仅在挑战守卫时消耗生效", NamedTextColor.GRAY));
            return;
        }
        if (p.getCooldown(SkyGear.CD_POTION) > 0) return;
        if ("arena_potion_dew".equals(role)) {
            if (m.usedVitalDew || !SkyMenus.consumeAlchemyStock(p, "potion_vital_dew")) return;
            m.usedVitalDew = true;
            int heal = Math.max(1, (int) Math.round(m.maxHp * 0.38));
            m.hp = Math.min(m.maxHp, m.hp + heal);
            p.setCooldown(SkyGear.CD_POTION, 30);
            gear.syncArenaAlchemySlots(p, m.archetype, m.usedVitalDew, m.usedIronBark);
            p.playSound(p, Sound.ENTITY_GENERIC_DRINK, 0.7f, 1.15f);
            p.spawnParticle(Particle.HEART, p.getLocation().add(0, 1.5, 0), 8, 0.3, 0.25, 0.3, 0.0);
            p.sendActionBar(Component.text("活力星露 · 体力 +" + heal + "（" + m.hp + "/" + m.maxHp + "）", NamedTextColor.GREEN));
            return;
        }
        if (m.usedIronBark || !SkyMenus.consumeAlchemyStock(p, "potion_iron_bark")) return;
        m.usedIronBark = true;
        m.ironBarkUntilMs = System.currentTimeMillis() + 60_000L;
        p.setCooldown(SkyGear.CD_POTION, 30);
        gear.syncArenaAlchemySlots(p, m.archetype, m.usedVitalDew, m.usedIronBark);
        p.playSound(p, Sound.ITEM_ARMOR_EQUIP_IRON, 0.8f, 1.15f);
        p.spawnParticle(Particle.ENCHANT, p.getLocation().add(0, 1.2, 0), 16, 0.4, 0.4, 0.4, 0.2);
        p.sendActionBar(Component.text("坚壁抗性生效！60 秒内 ARM +20（当前 ARM " + m.effectiveArm() + "）", NamedTextColor.AQUA));
    }

    private void executeSkill(Player p, Match m, DummySession d, String archetype) {
        if (m != null && (m.awaitingBlessing || m.body == null)) return;
        Key cdKey = SkyGear.cooldownKey(archetype);
        int rem = p.getCooldown(cdKey);
        if (rem > 0) {
            p.sendActionBar(Component.text("战技冷却中 · 剩余 " + String.format(Locale.ROOT, "%.1fs", rem / 20.0), NamedTextColor.GRAY));
            p.playSound(p, Sound.UI_BUTTON_CLICK, 0.3f, 0.7f);
            return;
        }

        LivingEntity target = m != null ? m.body : d.body;
        if (!target.isValid() || p.getWorld() != target.getWorld()) return;

        int cdTicks = switch (archetype) {
            case "SPEAR" -> 80;
            case "STAFF" -> 90;
            case "CROSSBOW" -> 60;
            default -> 100;
        };
        if (m != null && m.spire) {
            cdTicks = Math.max(20, (int) Math.round(cdTicks * m.spireCdScale));
        }
        double maxDist = switch (archetype) {
            case "CROSSBOW" -> 14.5;
            case "STAFF" -> 12.5;
            case "SPEAR" -> 6.5;
            default -> 4.8;
        };
        double minDot = switch (archetype) {
            case "CROSSBOW" -> 0.72;
            case "STAFF" -> 0.68;
            case "SPEAR" -> 0.45;
            default -> 0.25;
        };

        p.setCooldown(cdKey, cdTicks);
        p.swingMainHand();

        long now = System.currentTimeMillis();
        SkyCombatRules.CombatProfile cProf = m != null ? m.combatProfile : d.combatProfile;
        SkyCombatRules.CombatState cState = m != null ? m.combat : d.combat;
        if (SkyCombatRules.onSkillCast(cProf, cState, now)) {
            p.spawnParticle(Particle.ENCHANT, p.getLocation().add(0, 1.2, 0), 14, 0.35, 0.35, 0.35, 0.15);
            p.playSound(p, Sound.BLOCK_ENCHANTMENT_TABLE_USE, 0.6f, 1.3f);
        }

        if ("SPEAR".equals(archetype)) {
            Vector forward = p.getLocation().getDirection().setY(0);
            if (forward.lengthSquared() > 1e-4) {
                Vector dash = forward.normalize().multiply(0.85).setY(0.10);
                p.setVelocity(dash);
            }
        }

        Location eye = p.getEyeLocation();
        Vector toTarget = target.getLocation().add(0, 1.0, 0).subtract(eye).toVector();
        double dist = toTarget.length();
        double dot = dist > 1e-4 ? eye.getDirection().normalize().dot(toTarget.clone().normalize()) : 1.0;

        boolean arcaneBolt = consumeArcaneBolt(p, archetype, m);
        if (arcaneBolt) {
            spawnRangedTrail(p, eye, target.getLocation().add(0, 1.1, 0), archetype, true);
        }
        playCombatVfx(p, target.getLocation(), archetype, true, true);
        if (dist <= maxDist && dot >= minDot && p.hasLineOfSight(target)) {
            double skillMult = switch (archetype) {
                case "GREATSWORD" -> 1.75;
                case "SPEAR" -> 1.45;
                case "STAFF" -> 1.65;
                case "CROSSBOW" -> 1.55;
                default -> 1.50;
            };
            double spireMult = m != null && m.spire ? (1.0 + m.spireDmgBonus) : 1.0;
            double extraMult = (arcaneBolt ? 1.10 : 1.0) * spireMult;
            int baseArm = m != null ? m.enemyArm : d.armor;
            boolean canHeal = m != null && m.hp < m.maxHp;
            SkyCombatRules.StrikeResult res = SkyCombatRules.resolveOffensiveStrike(
                cProf, cState, baseArm, skillMult, false, false, true, false,
                canHeal, extraMult, now, ThreadLocalRandom.current().nextDouble());
            boolean breaksShield = "GREATSWORD".equals(archetype) || "SPEAR".equals(archetype) || "STAFF".equals(archetype);
            boolean brokeShield = m != null && m.blocking() && breaksShield;
            HitKind kind = brokeShield ? HitKind.SHIELD_BREAK : HitKind.SKILL;
            int dealt;
            if (m != null) {
                m.hits++;
                dealt = applyStrikeToMatch(m, res, kind, 0, now);
            } else {
                d.hits++;
                dealt = applyStrikeToDummy(d, res, kind, now);
            }
            if (m == null || players.get(p.getUniqueId()) == m) {
                String tags = strikeTags(arcaneBolt, res);
                if (brokeShield) {
                    p.playSound(p, Sound.ITEM_SHIELD_BREAK, 0.75f, 1.0f);
                    p.sendActionBar(Component.text("破盾成功！战技命中 -" + dealt + tags, NamedTextColor.GOLD));
                } else {
                    p.sendActionBar(Component.text("释放战技！命中 -" + dealt + tags, NamedTextColor.GOLD));
                }
            }
        } else {
            p.playSound(p, Sound.ENTITY_PLAYER_ATTACK_SWEEP, 0.5f, 1.3f);
            p.sendActionBar(Component.text("战技挥空", NamedTextColor.GRAY));
        }
    }

    void triggerDodge(Player p) {
        if (!ready(p) || !gear.inMode(p, "arena")) return;
        Match m = players.get(p.getUniqueId());
        DummySession d = m == null ? dummies.get(p.getUniqueId()) : null;
        if (m == null && d == null) return;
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
        p.setCooldown(SkyGear.CD_DODGE, SkyCombatRules.dodgeCooldownTicks(m != null ? m.combatProfile : d.combatProfile));
        if (m != null) m.dodgeUntil = m.age + 12;

        Location at = p.getLocation().add(0, 0.9, 0);
        playDodgeAccent(p, m != null ? m.combatProfile : d.combatProfile, at);
        p.playSound(p, Sound.ENTITY_BREEZE_WIND_BURST, 0.55f, 1.25f);
        p.sendActionBar(Component.text("轻风翻滚！", NamedTextColor.AQUA));
    }

    void spawnDamagePopup(Player p, Location targetBase, String text, NamedTextColor color, boolean big) {
        if (!ready(p) || targetBase == null || targetBase.getWorld() != sky) return;
        Deque<TextDisplay> q = popups.computeIfAbsent(p.getUniqueId(), k -> new ArrayDeque<>());
        while (q.size() >= MAX_POPUPS_PER_PLAYER) {
            TextDisplay old = q.removeFirst();
            if (old != null && old.isValid()) old.remove();
        }
        double ox = (ThreadLocalRandom.current().nextDouble() - 0.5) * 0.7;
        double oz = (ThreadLocalRandom.current().nextDouble() - 0.5) * 0.7;
        Location at = targetBase.clone().add(ox, 1.85, oz);
        float sc = big ? 1.25f : 1.0f;
        TextDisplay td = sky.spawn(at, TextDisplay.class, d -> {
            d.setVisibleByDefault(false);
            d.setPersistent(false);
            d.setInvulnerable(true);
            d.setGravity(false);
            d.setBillboard(Display.Billboard.CENTER);
            d.setShadowed(true);
            d.setSeeThrough(true);
            d.setBackgroundColor(Color.fromARGB(0, 0, 0, 0));
            d.setBrightness(new Display.Brightness(15, 15));
            d.addScoreboardTag("qd_sky_dmg");
            d.setTransformation(new Transformation(new Vector3f(), new Quaternionf(), new Vector3f(sc, sc, sc), new Quaternionf()));
            d.text(Component.text(text, color));
        });
        if (!td.isValid()) return;
        q.addLast(td);
        p.showEntity(plugin, td);
        Bukkit.getScheduler().runTaskLater(plugin, () -> {
            if (closed || !td.isValid()) return;
            td.setInterpolationDelay(0);
            td.setInterpolationDuration(12);
            td.setTransformation(new Transformation(new Vector3f(0f, 0.65f, 0f), new Quaternionf(), new Vector3f(sc, sc, sc), new Quaternionf()));
        }, 1L);
        Bukkit.getScheduler().runTaskLater(plugin, () -> {
            Deque<TextDisplay> cur = popups.get(p.getUniqueId());
            if (cur != null) {
                cur.remove(td);
                if (cur.isEmpty()) popups.remove(p.getUniqueId());
            }
            if (td.isValid()) td.remove();
        }, 14L);
    }

    private void clearPopups(UUID id) {
        Deque<TextDisplay> q = popups.remove(id);
        if (q == null) return;
        for (TextDisplay td : q) {
            if (td != null && td.isValid()) td.remove();
        }
    }

    private void playHitFeedback(Player p, Mannequin body, int dealt, boolean crit, HitKind kind, int comboStep, boolean heavyArmor) {
        body.playHurtAnimation(0f);
        p.spawnParticle(Particle.CRIT, body.getLocation().add(0, 1.3, 0),
            (kind == HitKind.SKILL || kind == HitKind.SHIELD_BREAK || crit) ? 14 : 8, .25, .25, .25, .05);
        float pitch = kind == HitKind.BLOCKED ? 0.55f : heavyArmor ? 0.75f : switch (comboStep) {
            case 1 -> 0.95f;
            case 2 -> 1.10f;
            default -> 1.30f;
        };
        p.playSound(p, Sound.ENTITY_PLAYER_ATTACK_CRIT, 0.55f, pitch);
        if (kind == HitKind.FINISHER || kind == HitKind.SKILL || kind == HitKind.SHIELD_BREAK) {
            p.playSound(p, Sound.ENTITY_PLAYER_ATTACK_STRONG, 0.45f, 1.1f);
        }
        if (crit) {
            p.playSound(p, Sound.BLOCK_AMETHYST_BLOCK_CHIME, 0.45f, 1.65f);
        }
        String text;
        NamedTextColor color;
        boolean big;
        if (crit) {
            text = "★ -" + dealt + "!";
            color = NamedTextColor.GOLD;
            big = true;
        } else {
            switch (kind) {
                case SHIELD_BREAK -> { text = "破盾! -" + dealt; color = NamedTextColor.AQUA; big = true; }
                case PARRY -> { text = "弹反! -" + dealt; color = NamedTextColor.GOLD; big = true; }
                case SKILL -> { text = "⚡ -" + dealt; color = NamedTextColor.LIGHT_PURPLE; big = true; }
                case FINISHER -> { text = "-" + dealt + " ✦"; color = NamedTextColor.GOLD; big = false; }
                case BLOCKED -> { text = "格挡 -" + dealt; color = NamedTextColor.GRAY; big = false; }
                default -> { text = "-" + dealt; color = NamedTextColor.WHITE; big = false; }
            }
        }
        spawnDamagePopup(p, body.getLocation(), text, color, big);
    }

    void triggerStrikeExtrasVfx(
            Player p, LivingEntity target, SkyCombatRules.StrikeResult res,
            int emberShown, int quakeShown, int starShown, int orbitShown, boolean targetAlive) {
        Location base = target.getLocation();
        if (res.frostConsumed()) {
            spawnAccentDust(p, base.clone().add(0, 1.15, 0), SkyCombatRules.COLOR_FROST_ICE, 1.25f, 8, 0.42);
        }
        if (emberShown > 0) {
            p.spawnParticle(Particle.FLAME, base.clone().add(0, 1.2, 0), 14, 0.35, 0.35, 0.35, 0.03);
            spawnAccentDust(p, base.clone().add(0, 1.15, 0), SkyCombatRules.COLOR_EMBER_RED, 1.3f, 8, 0.4);
            p.playSound(p, Sound.ITEM_FIRECHARGE_USE, 0.65f, 1.2f);
            spawnDamagePopup(p, base, "🔥 -" + emberShown, NamedTextColor.RED, true);
        }
        if (targetAlive && res.pierceProcced()) {
            p.playSound(p, Sound.BLOCK_ANVIL_LAND, 0.35f, 1.6f);
            p.spawnParticle(Particle.ENCHANTED_HIT, base.clone().add(0, 1.2, 0), 12, 0.3, 0.3, 0.3, 0.04);
            spawnAccentDust(p, base.clone().add(0, 1.2, 0), SkyCombatRules.COLOR_STAR_VIOLET, 1.2f, 7, 0.35);
            spawnDamagePopup(p, base, "破甲 -25%ARM", NamedTextColor.YELLOW, false);
        }
        if (quakeShown > 0) {
            p.playSound(p, Sound.ENTITY_GENERIC_EXPLODE, 0.35f, res.quakePlus() ? 1.25f : 1.5f);
            p.spawnParticle(Particle.SWEEP_ATTACK, base.clone().add(0, 1.0, 0), 4, 0.4, 0.2, 0.4, 0.0);
            spawnAccentDust(p, base.clone().add(0, 0.7, 0), SkyCombatRules.COLOR_BRASS_GOLD, 1.45f, 8, 0.55);
            spawnDamagePopup(p, base, "✦震荡 -" + quakeShown, NamedTextColor.GOLD, true);
        }
        if (starShown > 0) {
            p.playSound(p, Sound.ENTITY_ARROW_HIT_PLAYER, 0.55f, 1.45f);
            p.spawnParticle(Particle.ELECTRIC_SPARK, base.clone().add(0, 1.2, 0), 12, 0.3, 0.3, 0.3, 0.04);
            spawnAccentDust(p, base.clone().add(0, 1.2, 0),
                    res.starChainPierce() ? SkyCombatRules.COLOR_STAR_VIOLET : SkyCombatRules.COLOR_STAR_CYAN,
                    1.2f, 7, 0.35);
            spawnDamagePopup(p, base, (res.starChainPierce() ? "✦连星破甲 -" : "✦连星 -") + starShown, NamedTextColor.AQUA, true);
        }
        if (res.starChainCdRefund()) {
            int rem = p.getCooldown(SkyGear.CD_CROSSBOW);
            if (rem > 0) p.setCooldown(SkyGear.CD_CROSSBOW, Math.max(0, rem - 20));
        }
        if (orbitShown > 0) {
            p.playSound(p, Sound.BLOCK_AMETHYST_CLUSTER_HIT, 0.55f, 1.35f);
            p.spawnParticle(Particle.ENCHANT, base.clone().add(0, 1.2, 0),
                10 * Math.max(1, res.orbitEchoHits()), 0.35, 0.35, 0.35, 0.08);
            spawnAccentDust(p, base.clone().add(0, 1.2, 0), SkyCombatRules.COLOR_STAR_VIOLET, 1.25f, 8, 0.45);
            String hitsTag = res.orbitEchoHits() > 1 ? "x" + res.orbitEchoHits() : "";
            spawnDamagePopup(p, base, "✦回响" + hitsTag + " -" + orbitShown, NamedTextColor.LIGHT_PURPLE, true);
        }
    }

    private int applyStrikeToMatch(Match m, SkyCombatRules.StrikeResult res, HitKind kind, int counterSelfCost, long now) {
        Player p = m.player;
        boolean breaksShield = kind == HitKind.SHIELD_BREAK || kind == HitKind.PARRY;
        if (m.blocking() && breaksShield) {
            m.brokenUntil = m.age + 40;
        }
        int dealt = Math.min(m.enemyHp, res.mainDamage());
        m.enemyHp -= dealt;
        if (counterSelfCost > 0) {
            m.hp = Math.max(0, m.hp - counterSelfCost);
        }
        int extraDamage = 0;
        int emberShown = 0, quakeShown = 0, starShown = 0, orbitShown = 0;
        if (kind != HitKind.BLOCKED && dealt > 0) {
            if (res.vampHeal() > 0 && m.hp > 0 && m.enemyHp > 0 && m.hp < m.maxHp) {
                m.hp = Math.min(m.maxHp, m.hp + res.vampHeal());
                p.spawnParticle(Particle.HEART, p.getLocation().add(0, 1.4, 0), 3, 0.2, 0.2, 0.2, 0.0);
                spawnAccentDust(p, p.getLocation().add(0, 1.3, 0), SkyCombatRules.COLOR_STAR_CYAN, 1.1f, 6, 0.32);
            }
            if (res.emberBurn() > 0 && m.enemyHp > 0) {
                emberShown = Math.min(m.enemyHp, res.emberBurn());
                m.enemyHp -= emberShown;
                extraDamage += emberShown;
            }
            if (res.quakeDamage() > 0 && m.enemyHp > 0) {
                quakeShown = Math.min(m.enemyHp, res.quakeDamage());
                m.enemyHp -= quakeShown;
                extraDamage += quakeShown;
            }
            if (res.starChainDamage() > 0 && m.enemyHp > 0) {
                starShown = Math.min(m.enemyHp, res.starChainDamage());
                m.enemyHp -= starShown;
                extraDamage += starShown;
            }
            if (res.orbitEchoDamage() > 0 && m.enemyHp > 0) {
                orbitShown = Math.min(m.enemyHp, res.orbitEchoDamage());
                m.enemyHp -= orbitShown;
                extraDamage += orbitShown;
            }
            triggerStrikeExtrasVfx(p, m.body, res, emberShown, quakeShown, starShown, orbitShown, m.enemyHp > 0);
        }
        label(m);
        playHitFeedback(p, m.body, dealt, res.crit(), kind, (m.hits - 1) % 3 + 1, false);
        if (!m.spire && m.needsFtueTraining && m.hits >= 3) {
            m.needsFtueTraining = false;
            var profile = store.getProfile(p.getUniqueId());
            if (profile != null && profile.ftueStep() == 1) {
                store.setFtueStep(p.getUniqueId(), 2);
                p.sendMessage("艾伦 · 三次命中！已完成擂台入门训练。");
            }
        }
        progress(p, dealt + extraDamage);
        if (m.hp == 0) {
            if (m.spire) spire.finish(m, false); else finish(m, false);
        } else if (m.enemyHp == 0) {
            onEnemyDefeated(m);
        }
        return dealt + extraDamage;
    }

    private void recordDummyExtra(DummySession d, int amount, long now) {
        d.totalDamage += amount;
        d.peakHit = Math.max(d.peakHit, amount);
        d.samples.addLast(new HitSample(now, amount));
    }

    private int applyStrikeToDummy(DummySession d, SkyCombatRules.StrikeResult res, HitKind kind, long now) {
        Player p = d.player;
        int dealt = res.mainDamage();
        recordDummyExtra(d, dealt, now);
        int extraDamage = 0;
        if (res.emberBurn() > 0) {
            recordDummyExtra(d, res.emberBurn(), now);
            extraDamage += res.emberBurn();
        }
        if (res.quakeDamage() > 0) {
            recordDummyExtra(d, res.quakeDamage(), now);
            extraDamage += res.quakeDamage();
        }
        if (res.starChainDamage() > 0) {
            recordDummyExtra(d, res.starChainDamage(), now);
            extraDamage += res.starChainDamage();
        }
        if (res.orbitEchoDamage() > 0) {
            recordDummyExtra(d, res.orbitEchoDamage(), now);
            extraDamage += res.orbitEchoDamage();
        }
        triggerStrikeExtrasVfx(p, d.body, res, res.emberBurn(), res.quakeDamage(),
            res.starChainDamage(), res.orbitEchoDamage(), true);
        updateDummyHud(d);
        playHitFeedback(p, d.body, dealt, res.crit(), kind, (d.hits - 1) % 3 + 1, d.armor == 100);
        progress(p, dealt + extraDamage);
        return dealt + extraDamage;
    }

    void playCombatVfx(Player p, Location targetLoc, String archetype, boolean isSkill, boolean accent) {
        Location eye = p.getEyeLocation();
        float yaw = eye.getYaw();
        float pitch = eye.getPitch();
        Location mid = eye.clone().add(eye.getDirection().multiply(1.4));
        Location hitLoc = targetLoc.clone().add(0, 1.2, 0);
        if (plugin.pack.active(p)) {
            if (isSkill) {
                switch (archetype) {
                    case "SPEAR" -> plugin.pack.playSequence(p, mid, yaw, pitch, 1.6f, VFX_SK_SPEAR, 2);
                    case "STAFF" -> plugin.pack.playSequence(p, hitLoc, yaw, 0f, 1.5f, VFX_SK_STAFF, 2);
                    case "CROSSBOW" -> {
                        plugin.pack.playSequence(p, mid, yaw, pitch, 1.3f, VFX_SK_CB_MUZZLE, 2);
                        plugin.pack.playSequence(p, hitLoc, yaw, pitch, 1.4f, VFX_SK_CB_HIT, 2);
                    }
                    default -> plugin.pack.playSequence(p, hitLoc, yaw, 0f, 1.7f, VFX_SK_GS, 2);
                }
            } else {
                switch (archetype) {
                    case "SPEAR" -> plugin.pack.playSequence(p, mid, yaw, pitch, 1.4f, VFX_AA_SPEAR, 2);
                    case "STAFF" -> plugin.pack.playSequence(p, hitLoc, yaw, 0f, 1.3f, VFX_AA_STAFF, 2);
                    case "CROSSBOW" -> plugin.pack.playSequence(p, hitLoc, yaw, pitch, 1.2f, VFX_AA_CB, 2);
                    default -> plugin.pack.playSequence(p, mid, yaw, pitch, 1.5f, accent ? VFX_AA_GS_FIN : VFX_AA_GS, 2);
                }
            }
            return;
        }
        Particle burst = switch (archetype) {
            case "STAFF" -> Particle.END_ROD;
            case "CROSSBOW" -> Particle.ENCHANTED_HIT;
            case "SPEAR" -> Particle.CRIT;
            default -> Particle.SWEEP_ATTACK;
        };
        p.spawnParticle(burst, isSkill ? hitLoc : mid, isSkill ? 14 : 6, 0.35, 0.3, 0.35, 0.04);
    }

    private void progress(Player p, int damage) {
        if (store.recordCommissionProgress(p.getUniqueId(), TRAINING, damage)) {
            p.sendMessage("每日试刀校验已达成，可向米娅交单。");
        }
    }

    private void tick() {
        if (players.isEmpty() && dummies.isEmpty()) return;
        long now = System.currentTimeMillis();
        for (Match m : List.copyOf(players.values())) {
            int limit = m.spire ? SkySpire.limitForAct(m.spireAct) : LIMIT;
            if (!valid(m)) {
                stop(m, m.seconds() >= limit
                    ? (limit + " 秒已到，" + (m.spire ? "圣塔试炼结束。" : "切磋结束。"))
                    : (m.spire ? "已离开西北星环圣塔，试炼结束。" : "已离开东斗技场，切磋结束。"));
                continue;
            }
            m.age += 2;
            if (m.cloakBoostActive && now >= m.combat.cloakUntilMs) {
                m.cloakBoostActive = false;
                gear.applyArenaSpeed(m.player, m.stats.spdPct());
            }
            if (m.spire && m.awaitingBlessing) {
                if (now >= m.blessingDeadlineMs) {
                    spire.applyBlessing(m, "edge");
                    continue;
                }
                long waitSec = Math.max(1L, (m.blessingDeadlineMs - now + 999L) / 1_000L);
                String clearPrefix = m.spireAct == 2 ? "西北星环圣塔·星冕 W" : "西北星环圣塔 W";
                m.bar.name(Component.text(clearPrefix + m.spireWave + "/3 · 已清除！请选波次赐福（" + waitSec + "s 后默认锐锋）· /sky spire bless edge|aegis|haste"));
                m.bar.progress(Math.clamp((float) m.hp / m.maxHp, 0f, 1f));
                m.bar.color(BossBar.Color.YELLOW);
                continue;
            }
            int hot = SkyCombatRules.tickRegen(m.combatProfile, m.combat, m.hp, now);
            if (hot > 0) {
                m.hp = Math.min(m.maxHp, m.hp + hot);
                m.player.spawnParticle(Particle.HEART, m.player.getLocation().add(0, 1.4, 0), 2, 0.2, 0.2, 0.2, 0.0);
            }
            if (m.impact == 0) approach(m);
            if (m.impact != 0) resolve(m);
            if (m.hp == 0) { if (m.spire) spire.finish(m, false); else finish(m, false); continue; }
            if (players.get(m.player.getUniqueId()) != m) continue;
            String cue;
            if (m.impact != 0) {
                double remSec = Math.max(0.1, (m.impact - m.age) / 20.0);
                cue = "⚠ 蓄力 " + String.format(Locale.ROOT, "%.1fs", remSec) + " · "
                    + ("GREATSWORD".equals(m.archetype) ? "右键弹反/闪避" : "F 键闪避/出圈");
            } else {
                cue = m.blocking() ? "潜行/战技破盾" : "近战/战技试招";
            }
            boolean barkOn = now < m.ironBarkUntilMs;
            boolean haloOn = now < m.combat.aegisHaloUntilMs;
            int activeShield = SkyCombatRules.activeShield(m.combat, now);
            String shieldTag = activeShield > 0 ? ("+盾" + activeShield) : "";
            String areaTag = !m.spire ? "东斗技场 · "
                : m.spireAct == 2
                    ? ("西北星环圣塔·星冕[" + m.spireAffixLabel + "] W" + m.spireWave + "/3 · ")
                    : ("西北星环圣塔 W" + m.spireWave + "/3 · ");
            m.bar.name(Component.text(areaTag + (limit - m.seconds()) + "s · 我方 "
                + m.hp + "/" + m.maxHp + " (ARM " + m.effectiveArm() + (barkOn ? "+抗" : "") + (haloOn ? "+辉" : "") + shieldTag + ") | "
                + m.enemyName + " " + m.enemyHp + "/" + m.enemyMaxHp + " · " + cue));
            m.bar.progress(Math.clamp((float) m.hp / m.maxHp, 0f, 1f));
            m.bar.color(m.impact != 0 ? BossBar.Color.RED : BossBar.Color.GREEN);
        }
        for (DummySession d : List.copyOf(dummies.values())) {
            if (!validDummy(d)) {
                stopDummy(d, "已离开东斗技场，木桩已收起。");
                continue;
            }
            d.age += 2;
            if (d.age % 4 == 0) updateDummyHud(d);
        }
    }

    private void approach(Match m) {
        if (m.body == null) return;
        var g = m.opponent;
        Location a = m.body.getLocation(), b = m.player.getLocation();
        double dx = b.getX() - a.getX(), dz = b.getZ() - a.getZ();
        double distance = Math.hypot(dx, dz);
        float yaw = (float) Math.toDegrees(Math.atan2(-dx, dz));
        if (m.age >= m.nextAttack && (g == Guardian.STAR || distance <= 3.2) && m.body.hasLineOfSight(m.player)) {
            boolean follow = g == Guardian.STAR || g == Guardian.SHADOW;
            m.markX = follow ? b.getX() : a.getX();
            m.markZ = follow ? b.getZ() : a.getZ();
            m.radius = follow ? 2.25 : 3.5;
            m.impact = m.age + (g == Guardian.HEAVY ? 22 : 16);
            m.body.setRotation(yaw, 0);
            m.player.playSound(m.player, Sound.BLOCK_NOTE_BLOCK_CHIME, .7f, 1.5f);
            String warn = "GREATSWORD".equals(m.archetype)
                ? "⚠ 守卫蓄力！右键举剑弹反或 F 键撤离"
                : "⚠ 危险光圈！F 键翻滚或撤出光圈";
            m.player.sendActionBar(Component.text(warn, NamedTextColor.YELLOW));
            return;
        }
        if (distance < .05) {
            m.body.setRotation(yaw, 0);
            return;
        }
        double forward = distance > 1.65 ? .22 : 0;
        double side = 0;
        int sign = (m.age / 48) % 2 == 0 ? 1 : -1;
        if (g == Guardian.STAR) {
            forward = distance < 5 ? -.16 : distance > 8 ? .16 : 0;
            side = sign * .10;
        } else if (g == Guardian.SHADOW) {
            side = sign * .24;
        }
        double chill = SkyCombatRules.enemyMoveFactor(m.combat, System.currentTimeMillis());
        double vx = ((dx * forward - dz * side) / distance) * chill;
        double vz = ((dz * forward + dx * side) / distance) * chill;
        if (Math.abs(vx) < 1e-4 && Math.abs(vz) < 1e-4) {
            m.body.setRotation(yaw, 0);
            return;
        }
        double nx = a.getX() + vx;
        double nz = a.getZ() + vz;
        double floorY = m.spire ? SkySpire.Y : 96.0;
        if (m.spire) {
            nx = SkySpire.clampX(nx);
            nz = SkySpire.clampZ(nz);
        } else {
            nx = Math.clamp(nx, CX - 9.0, CX + 9.0);
            nz = Math.clamp(nz, CZ - 9.0, CZ + 9.0);
        }
        m.body.teleport(new Location(sky, nx, floorY, nz, yaw, 0f));
    }

    private static void spawnDustRing(
            Player p, double cx, double y, double cz, double radius,
            Particle.DustOptions dust, double[] cos, double[] sin) {
        for (int i = 0; i < cos.length; i++) {
            p.spawnParticle(Particle.DUST, cx + cos[i] * radius, y, cz + sin[i] * radius, 1, 0, 0, 0, 0, dust);
        }
    }

    private void applyShieldAndCloakIncoming(Match m, long now) {
        Player p = m.player;
        int activeArm = m.effectiveArm();
        int rawHit = m.spire
            ? SkyCombatRules.spireWaveHitDamage(m.enemyHitDamage, m.spireAffix, m.enemyHp, m.enemyMaxHp)
            : m.enemyHitDamage;
        int rawMitigated = SkyCombatRules.mitigateIncoming(rawHit, activeArm);
        SkyCombatRules.IncomingResult in = SkyCombatRules.resolveIncomingDamage(
            m.combatProfile, m.combat, m.hp, rawMitigated, now, ThreadLocalRandom.current().nextDouble());
        if (in.dodgedByCloak()) {
            p.playSound(p, Sound.ENTITY_ENDERMAN_TELEPORT, 0.55f, 1.6f);
            p.spawnParticle(Particle.SMOKE, p.getLocation().add(0, 1.0, 0), 10, 0.25, 0.4, 0.25, 0.03);
            p.sendActionBar(Component.text("遁影闪避！", NamedTextColor.LIGHT_PURPLE));
            return;
        }
        if (in.veilBroke()) {
            p.playSound(p, Sound.BLOCK_GLASS_BREAK, 0.65f, 1.4f);
            p.spawnParticle(Particle.END_ROD, p.getLocation().add(0, 1.1, 0), 16, 0.45, 0.4, 0.45, 0.06);
            spawnAccentDust(p, p.getLocation().add(0, 1.1, 0), SkyCombatRules.COLOR_STAR_VIOLET, 1.35f, 8, 0.5);
            if (in.veilBurstDamage() > 0 && m.enemyHp > 0 && m.body != null) {
                int burst = Math.min(m.enemyHp, in.veilBurstDamage());
                m.enemyHp -= burst;
                label(m);
                spawnDamagePopup(p, m.body.getLocation(), "✦星幕 -" + burst, NamedTextColor.AQUA, true);
                progress(p, burst);
                if (m.enemyHp == 0) {
                    onEnemyDefeated(m);
                    if (players.get(p.getUniqueId()) != m) return;
                }
            }
        }
        if (in.finalHpLoss() == 0) {
            p.playSound(p, Sound.ITEM_SHIELD_BLOCK, 0.65f, 1.2f);
            p.sendActionBar(Component.text("护盾吸收伤害！", NamedTextColor.AQUA));
        } else {
            m.hp = Math.max(0, m.hp - in.finalHpLoss());
            String armTag = activeArm > 0 ? "（护甲减伤）" : "";
            p.sendActionBar(Component.text((m.spire ? "圣塔体力 -" : "擂台体力 -") + in.finalHpLoss() + armTag, NamedTextColor.RED));
            p.playSound(p, Sound.ENTITY_PLAYER_ATTACK_STRONG, .65f, .8f);
        }
        if (in.cloakTriggered() && m.hp > 0 && players.get(p.getUniqueId()) == m) {
            m.cloakBoostActive = true;
            gear.applyArenaSpeed(p, m.stats.spdPct() + 25);
            p.playSound(p, Sound.ENTITY_PHANTOM_FLAP, 0.65f, 1.4f);
            p.spawnParticle(Particle.SMOKE, p.getLocation().add(0, 1.0, 0), 14, 0.35, 0.45, 0.35, 0.04);
            p.sendMessage(Component.text("遁影披风触发：+25% 移速与 35% 闪避（2.5 秒）", NamedTextColor.LIGHT_PURPLE));
        }
    }

    private void resolve(Match m) {
        if (m.body == null) return;
        Player p = m.player;
        double floorY = m.spire ? SkySpire.Y : 96.0;
        if (m.age < m.impact) {
            if (m.impact - m.age == 6) {
                p.playSound(p, Sound.BLOCK_NOTE_BLOCK_BELL, 0.7f, 1.9f);
            }
            if (m.age % 4 == 0) {
                Particle.DustOptions dust = switch (m.opponent) {
                    case STAR -> DUST_AQUA;
                    case SHADOW -> DUST_FUCHSIA;
                    default -> DUST_RED;
                };
                spawnDustRing(p, m.markX, floorY + 0.15, m.markZ, m.radius, dust, OUTER_COS, OUTER_SIN);
                if (m.impact - m.age <= 6) {
                    spawnDustRing(p, m.markX, floorY + 0.2, m.markZ, m.radius * 0.5, dust, INNER_COS, INNER_SIN);
                }
            }
            return;
        }
        m.body.swingMainHand();
        long now = System.currentTimeMillis();
        var loc = p.getLocation();
        boolean inCircle = Math.hypot(loc.getX() - m.markX, loc.getZ() - m.markZ) <= m.radius;
        boolean dodged = m.age <= m.dodgeUntil;
        boolean parried = !dodged && (p.isBlocking() || (p.isHandRaised() && "GREATSWORD".equals(m.archetype)));
        boolean sneakBlock = !dodged && !parried && p.isSneaking() && m.opponent == Guardian.HEAVY;

        if (dodged) {
            p.sendActionBar(Component.text("轻风闪避！", NamedTextColor.AQUA));
        } else if (parried && inCircle) {
            m.brokenUntil = Math.max(m.brokenUntil, m.age + 50);
            p.playSound(p, Sound.ITEM_SHIELD_BLOCK, 0.75f, 1.25f);
            if (plugin.pack.active(p)) {
                plugin.pack.playSequence(p, p.getEyeLocation().add(p.getEyeLocation().getDirection().multiply(1.1)),
                    p.getLocation().getYaw(), 0f, 1.4f, List.of("fx_aegis", "sr_aegis"), 3);
            } else {
                p.spawnParticle(Particle.END_ROD, p.getEyeLocation(), 12, 0.35, 0.35, 0.35, 0.04);
            }
            double parryMult = 0.85 * (m.spire ? 1.0 + m.spireDmgBonus : 1.0);
            SkyCombatRules.StrikeResult parryRes = SkyCombatRules.resolveOffensiveStrike(
                m.combatProfile, m.combat, m.enemyArm, parryMult, false, false, false, false,
                m.hp < m.maxHp, 1.0, now, ThreadLocalRandom.current().nextDouble());
            int dealt = applyStrikeToMatch(m, parryRes, HitKind.PARRY, 0, now);
            if (players.get(p.getUniqueId()) == m) {
                String critTag = parryRes.crit() ? " ★暴击" : "";
                p.sendActionBar(Component.text("星盾弹反！反击 -" + dealt + critTag, NamedTextColor.GOLD));
            }
        } else if (!sneakBlock && inCircle) {
            applyShieldAndCloakIncoming(m, now);
        } else {
            p.sendActionBar(Component.text(sneakBlock ? "成功格挡" : "成功闪避", NamedTextColor.AQUA));
        }

        if (players.get(p.getUniqueId()) == m && inCircle && (parried || sneakBlock) && m.enemyHp > 0) {
            SkyCombatRules.DefensiveProc defProc = SkyCombatRules.onGuardOrParry(
                m.combatProfile, m.combat, m.effectiveArm(), now);
            if (defProc.aegisHaloActivated()) {
                playAegisHaloFeedback(p);
            }
            if (defProc.revengeTrueDamage() > 0 && m.enemyHp > 0) {
                int dealtRev = Math.min(m.enemyHp, defProc.revengeTrueDamage());
                m.enemyHp -= dealtRev;
                label(m);
                p.playSound(p, Sound.ENCHANT_THORNS_HIT, 0.7f, 1.15f);
                spawnDamagePopup(p, m.body.getLocation(), "⚡反震 -" + dealtRev, NamedTextColor.LIGHT_PURPLE, true);
                progress(p, dealtRev);
                if (m.enemyHp == 0) {
                    onEnemyDefeated(m);
                    if (players.get(p.getUniqueId()) != m) return;
                }
            }
        }

        if (players.get(p.getUniqueId()) != m) return;
        if (m.opponent == Guardian.SHADOW && !m.second) {
            m.second = true;
            m.impact = m.age + 8;
        } else {
            m.impact = 0;
            m.second = false;
            m.nextAttack = m.age + (m.spire
                ? SkyCombatRules.spireNextAttackTicks(m.spireAffix, m.enemyHp, m.enemyMaxHp)
                : 24);
        }
    }

    private void finish(Match m, boolean won) {
        if (!valid(m) || players.get(m.player.getUniqueId()) != m) { stop(m, "切磋已结束。"); return; }
        stop(m, null);
        Player p = m.player;
        UUID id = p.getUniqueId();
        Guardian g = m.opponent;
        UUID rival = UUID.nameUUIDFromBytes(("guardian:" + g.id).getBytes(StandardCharsets.UTF_8));
        int delta = -8;
        try {
            if (won) {
                var profile = store.getProfile(id);
                String day = profile.lastEnergyDay();
                p.getPersistentDataContainer().set(winDayKey(g), PersistentDataType.STRING, day);
                String key = "arena:first:" + day + ":" + id + ":" + g.id;
                var payment = store.applyCurrencyDeltaAtomic(id, 35, 5, "arena_win:" + g.id, key);
                if (payment == HubStore.CurrencyTxStatus.INSUFFICIENT_FUNDS)
                    throw new IllegalStateException("arena payment unavailable");
                delta = payment == HubStore.CurrencyTxStatus.SUCCESS ? g.elo : 0;
                progress(p, 60);
            }
            if (delta != 0) store.applyArenaOutcome(id, delta, won ? 10 : 0);
            String result = won ? "WIN" : "SAFE_STOP";
            String replay = "{\"guardian\":\"" + g.id + "\",\"strategy\":\"" + g.strategy
                + "\",\"durationSec\":" + m.seconds() + ",\"hits\":" + m.hits + ",\"result\":\"" + result + "\"}";
            store.recordArenaMatch(id, rival, "GUARDIAN_1V1", won ? "ATTACKER" : "DEFENDER", delta, replay);
            String message = !won ? "体力耗尽，安全退场。积分 -8。" : delta == 0 ? "再次胜出。今日已领取该守卫首胜奖励。"
                : "首胜！灯币 +35，星徽 +5，积分 +" + delta + "。";
            p.sendMessage(Component.text("艾伦 · " + g.name + " · " + message, NamedTextColor.GOLD)
                .append(Component.text(" 〔再战一局〕", NamedTextColor.AQUA).clickEvent(ClickEvent.runCommand("/sky court")))
                .append(Component.text(" 〔战报〕", NamedTextColor.LIGHT_PURPLE).clickEvent(ClickEvent.runCommand("/sky report")))
                .append(Component.text(" 〔流派换装〕", NamedTextColor.GREEN).clickEvent(ClickEvent.runCommand("/sky forge dialog"))));
            var times = Title.Times.times(Duration.ofMillis(200), Duration.ofMillis(1800), Duration.ofMillis(400));
            p.showTitle(Title.title(
                Component.text(won ? "切磋胜出！" : "安全退场", won ? NamedTextColor.GOLD : NamedTextColor.RED),
                Component.text(g.name + " · " + message, NamedTextColor.WHITE),
                times));
            if (won) {
                p.playSound(p, Sound.UI_TOAST_CHALLENGE_COMPLETE, 0.7f, 1.0f);
                p.spawnParticle(Particle.END_ROD, p.getLocation().add(0, 1.2, 0), 20, 0.5, 0.6, 0.5, 0.04);
            } else {
                p.playSound(p, Sound.BLOCK_NOTE_BLOCK_BASS, 0.7f, 0.7f);
            }
        } catch (RuntimeException ex) {
            plugin.getLogger().log(Level.SEVERE, "Arena settlement needs review", ex);
            p.sendMessage("擂台结算未能确认，请联系管理员核对。");
        }
    }

    private void stop(Match m, String message) {
        if (m == null || !players.remove(m.player.getUniqueId(), m)) return;
        if (m.body != null) {
            guardians.remove(m.body.getUniqueId(), m);
            removeMannequinBody(m.body);
            m.body = null;
        }
        clearPopups(m.player.getUniqueId());
        m.player.hideBossBar(m.bar);
        gear.exitSession(m.player);
        if (message != null && ready(m.player)) m.player.sendMessage(message);
    }

    private void stopDummy(DummySession d, String message) {
        if (d == null || !dummies.remove(d.player.getUniqueId(), d)) return;
        dummyBodies.remove(d.body.getUniqueId(), d);
        clearPopups(d.player.getUniqueId());
        d.player.hideBossBar(d.bar);
        removeMannequinBody(d.body);
        gear.exitSession(d.player);
        if (message != null && ready(d.player)) d.player.sendMessage(message);
    }

    void cleanupPlayer(Player p, String reason) {
        Match m = players.get(p.getUniqueId());
        if (m != null) stop(m, reason);
        DummySession d = dummies.get(p.getUniqueId());
        if (d != null) stopDummy(d, reason);
        clearPopups(p.getUniqueId());
        dialogTokens.remove(p.getUniqueId());
    }

    @EventHandler public void quit(PlayerQuitEvent e) { cleanupPlayer(e.getPlayer(), null); }
    @EventHandler public void world(PlayerChangedWorldEvent e) { cleanupPlayer(e.getPlayer(), null); }

    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void travel(PlayerTeleportEvent e) {
        Match m = players.get(e.getPlayer().getUniqueId());
        if (m != null && !insideFor(m, e.getTo())) {
            stop(m, m.spire ? "离开西北星环圣塔，试炼已结束。" : "离开擂台，已结束切磋。");
        }
        if (!inside(e.getTo())) {
            DummySession d = dummies.get(e.getPlayer().getUniqueId());
            if (d != null) stopDummy(d, "离开擂台，木桩已收起。");
        }
    }

    @EventHandler(ignoreCancelled = true)
    public void damage(EntityDamageEvent e) {
        UUID id = e.getEntity().getUniqueId();
        if ((guardians.containsKey(id) || dummyBodies.containsKey(id)) && !(e instanceof EntityDamageByEntityEvent))
            e.setCancelled(true);
    }

    @EventHandler(ignoreCancelled = true)
    public void durability(PlayerItemDamageEvent e) {
        UUID id = e.getPlayer().getUniqueId();
        if (e.getPlayer().getWorld() == sky && (players.containsKey(id) || dummies.containsKey(id))) e.setCancelled(true);
    }

    @EventHandler(ignoreCancelled = true) public void mount(EntityMountEvent e) {
        UUID id = e.getEntity().getUniqueId();
        if (guardians.containsKey(id) || dummyBodies.containsKey(id)) e.setCancelled(true);
    }

    @EventHandler(ignoreCancelled = true) public void transform(EntityTransformEvent e) {
        UUID id = e.getEntity().getUniqueId();
        if (guardians.containsKey(id) || dummyBodies.containsKey(id)) e.setCancelled(true);
    }

    @EventHandler(ignoreCancelled = true) public void target(EntityTargetLivingEntityEvent e) {
        UUID id = e.getEntity().getUniqueId();
        if (guardians.containsKey(id) || dummyBodies.containsKey(id)) e.setCancelled(true);
    }

    @EventHandler(priority = EventPriority.HIGHEST)
    public void death(EntityDeathEvent e) {
        UUID id = e.getEntity().getUniqueId();
        Match m = guardians.get(id);
        if (m != null) {
            e.getDrops().clear();
            e.setDroppedExp(0);
            stop(m, "守卫意外离场，切磋已取消。");
            return;
        }
        DummySession d = dummyBodies.get(id);
        if (d != null) {
            e.getDrops().clear();
            e.setDroppedExp(0);
            stopDummy(d, "测伤木桩已重置。");
        }
    }

    void close() {
        closed = true;
        timer.cancel();
        for (var m : List.copyOf(players.values())) stop(m, null);
        for (var d : List.copyOf(dummies.values())) stopDummy(d, null);
        for (UUID uid : List.copyOf(popups.keySet())) clearPopups(uid);
        dialogTokens.clear();
        Team team = collisionTeam(false);
        if (team != null) team.unregister();
    }
}
