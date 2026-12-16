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
import org.bukkit.event.player.PlayerChangedWorldEvent;
import org.bukkit.event.player.PlayerInteractEntityEvent;
import org.bukkit.event.player.PlayerInteractEvent;
import org.bukkit.event.player.PlayerItemDamageEvent;
import org.bukkit.event.player.PlayerQuitEvent;
import org.bukkit.event.player.PlayerTeleportEvent;
import org.bukkit.inventory.EquipmentSlot;
import org.bukkit.inventory.Inventory;
import org.bukkit.inventory.InventoryHolder;
import org.bukkit.inventory.ItemFlag;
import org.bukkit.inventory.ItemStack;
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
 * Private action combat on the east court and NW Spire with Mannequin guardians, 4 weapon styles,
 * native shield parry, 8-way directional dodge, 8 tactical runes, 3D VFX sequences, training dummy DPS,
 * and Glaze/Paper Dialog encounter selection.
 */
final class SkyCourt implements Listener {
    private static final int LIMIT = 90, SPIRE_LIMIT = 180, MAX_POPUPS_PER_PLAYER = 6;
    private static final double CX = 50.5, CZ = 4.5;
    private static final double SPIRE_CX = -65.5, SPIRE_CZ = -69.5, SPIRE_Y = 110.0;
    private static final double SPIRE_BOUNDARY_RADIUS = 9.2;
    private static final double SPIRE_MIN_X = -69.5, SPIRE_MAX_X = -61.5, SPIRE_MIN_Z = -74.5, SPIRE_MAX_Z = -70.5;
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
    private static final NamespacedKey SPIRE_WIN_DAY_KEY = new NamespacedKey("qideng", "sky_win_spire_act1");
    private static final Pattern PAT_GUARDIAN = Pattern.compile("\"guardian\":\"([^\"]+)\"");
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

    private enum Guardian {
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

    private enum SpireWave {
        W1("星环哨卫", Guardian.HEAVY, "zuri", false, Material.IRON_SWORD, Material.IRON_CHESTPLATE, null, 180, 15, 24, 1.0),
        W2("星轨游影", Guardian.STAR, "ari", true, Material.BREEZE_ROD, Material.LEATHER_CHESTPLATE, 0x7c5cd8, 210, 25, 22, 1.0),
        W3("星环镇塔使", Guardian.SHADOW, "noor", false, Material.NETHERITE_SWORD, Material.DIAMOND_CHESTPLATE, null, 260, 35, 26, 1.20);

        final String name, skin;
        final Guardian behavior;
        final boolean slim;
        final Material hand, armor;
        final Integer armorDye;
        final int hp, arm, hitDamage;
        final double scale;

        SpireWave(String name, Guardian behavior, String skin, boolean slim, Material hand, Material armor,
                  Integer armorDye, int hp, int arm, int hitDamage, double scale) {
            this.name = name;
            this.behavior = behavior;
            this.skin = skin;
            this.slim = slim;
            this.hand = hand;
            this.armor = armor;
            this.armorDye = armorDye;
            this.hp = hp;
            this.arm = arm;
            this.hitDamage = hitDamage;
            this.scale = scale;
        }
    }

    private record HitSample(long atMs, int damage) {}
    private record DamageRoll(int damage, boolean crit) {}

    private static final class Match {
        final Player player;
        Mannequin body;
        Guardian opponent;
        final SkyMenus.ArenaStats stats;
        final String archetype;
        final int maxHp;
        final boolean spire;
        String enemyName;
        int enemyMaxHp, enemyArm, enemyHitDamage, spireWave;
        boolean awaitingBlessing;
        long blessingDeadlineMs;
        double spireDmgBonus;
        int spireArmBonus;
        double spireCdScale = 1.0;
        final BossBar bar = BossBar.bossBar(Component.empty(), 1, BossBar.Color.GREEN, BossBar.Overlay.PROGRESS);
        final long started = System.nanoTime();
        int hp, enemyHp, hits, age, nextAttack = 30, impact, brokenUntil, dodgeUntil;
        long nextHitMs, ironBarkUntilMs, frostUntilMs, nextVampMs, bulwarkUntilMs, pierceUntilMs;
        int bulwarkShield, bulwarkHitsLeft, emberStacks, pierceStacks;
        boolean second, needsFtueTraining, usedVitalDew, usedIronBark, manaSurgeReady;
        double markX, markZ, radius;

        Match(Player player, Mannequin body, Guardian opponent, SkyMenus.ArenaStats stats,
              boolean needsFtueTraining, boolean spire, String enemyName,
              int enemyMaxHp, int enemyArm, int enemyHitDamage, int spireWave) {
            this.player = player;
            this.body = body;
            this.opponent = opponent;
            this.stats = stats;
            this.archetype = stats.weapon().archetype();
            this.maxHp = stats.maxHp();
            this.hp = this.maxHp;
            this.spire = spire;
            this.enemyName = enemyName;
            this.enemyMaxHp = enemyMaxHp;
            this.enemyArm = enemyArm;
            this.enemyHitDamage = enemyHitDamage;
            this.spireWave = spireWave;
            this.enemyHp = enemyMaxHp;
            this.needsFtueTraining = needsFtueTraining;
            if ("rune_bulwark_start".equals(runeId(stats))) {
                this.bulwarkShield = Math.max(1, (int) Math.round(maxHp * 0.18));
                this.bulwarkUntilMs = System.currentTimeMillis() + 4_000L;
                this.bulwarkHitsLeft = 2;
            }
        }

        int effectiveArm() {
            return stats.arm() + spireArmBonus + (System.currentTimeMillis() < ironBarkUntilMs ? 20 : 0);
        }

        int seconds() { return (int) ((System.nanoTime() - started) / 1_000_000_000L); }
        boolean blocking() { return !spire && opponent == Guardian.IRON && age >= brokenUntil; }
    }

    private static final class DummySession {
        final Player player;
        final Mannequin body;
        SkyMenus.ArenaStats stats;
        String archetype;
        final BossBar bar = BossBar.bossBar(Component.empty(), 1, BossBar.Color.BLUE, BossBar.Overlay.PROGRESS);
        final Deque<HitSample> samples = new ArrayDeque<>();
        int armor, totalDamage, peakHit, hits, age, emberStacks, pierceStacks;
        long nextHitMs, suppressUseUntilMs, frostUntilMs, pierceUntilMs;
        boolean manaSurgeReady;

        DummySession(Player player, Mannequin body, SkyMenus.ArenaStats stats, int armor) {
            this.player = player;
            this.body = body;
            this.stats = stats;
            this.archetype = stats.weapon().archetype();
            this.armor = armor;
        }

        void resetRuneState() {
            frostUntilMs = 0L;
            pierceUntilMs = 0L;
            emberStacks = 0;
            pierceStacks = 0;
            manaSurgeReady = false;
        }
    }

    static final class Menu implements InventoryHolder {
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
        gear.bindCourt(this);
        this.timer = Bukkit.getScheduler().runTaskTimer(plugin, this::tick, 2L, 2L);
    }

    private boolean ready(Player p) {
        return !closed && p.getWorld() == sky && p.isOnline() && !p.isDead() && p.isValid() && Session.ready(p) && !plugin.returning(p);
    }

    private boolean eligible(Player p) {
        return ready(p) && (p.getGameMode() == GameMode.SURVIVAL || p.getGameMode() == GameMode.ADVENTURE)
            && !p.isInsideVehicle() && !p.isFlying() && !p.isGliding() && p.getItemOnCursor().isEmpty();
    }

    private boolean inside(Location loc) {
        return loc != null && loc.getWorld() == sky && loc.getX() >= 40 && loc.getX() < 61
            && loc.getZ() >= -6 && loc.getZ() < 15 && loc.getY() >= 95 && loc.getY() < 116;
    }

    private boolean insideSpire(Location loc) {
        return loc != null && loc.getWorld() == sky && loc.getY() >= 108.5 && loc.getY() < 125.0
            && Math.hypot(loc.getX() - SPIRE_CX, loc.getZ() - SPIRE_CZ) <= SPIRE_BOUNDARY_RADIUS;
    }

    private boolean insideFor(Match m, Location loc) {
        return m.spire ? insideSpire(loc) : inside(loc);
    }

    private static String runeId(SkyMenus.ArenaStats stats) {
        return stats.rune() != null ? stats.rune().id() : "";
    }

    private static ItemStack icon(Material material, String name, String... lines) {
        ItemStack item = ItemStack.of(material);
        item.editMeta(meta -> {
            meta.displayName(Component.text(name, NamedTextColor.GOLD));
            meta.lore(java.util.Arrays.stream(lines)
                .map(line -> (Component) Component.text(line, NamedTextColor.GRAY)).toList());
            meta.addItemFlags(ItemFlag.HIDE_ATTRIBUTES);
        });
        return item;
    }

    private static NamespacedKey winDayKey(Guardian g) {
        return WIN_DAY_KEYS.get(g);
    }

    private String energyDay(Player p) {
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
        if (!ready(p)) return;
        UUID id = p.getUniqueId();
        UUID token = UUID.randomUUID();
        dialogTokens.put(id, token);
        SkyMenus.ArenaStats stats = SkyMenus.computeStats(p, catalog, store);
        var comp = store.getCompanion(id);
        int elo = comp == null ? 1000 : comp.elo();
        String today = energyDay(p);

        List<ActionButton> buttons = new java.util.ArrayList<>();
        for (var g : Guardian.values()) {
            String clearedTag = wonToday(p, g, today) ? " [今日已胜]" : "";
            buttons.add(dialogButton(id, token, g.name + " (" + g.hp + " HP / ARM " + g.arm + ")" + clearedTag, () -> start(p, g)));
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
                .body(SkyUiCards.glazedOrNative(p, "东斗技场 · 艾伦首席裁判", Material.SHIELD, summary))
                .build())
            .type(DialogType.multiAction(buttons, null, 2))));
    }

    void openSpireDialog(Player p) {
        if (!ready(p)) return;
        UUID id = p.getUniqueId();
        UUID token = UUID.randomUUID();
        dialogTokens.put(id, token);
        SkyMenus.ArenaStats stats = SkyMenus.computeStats(p, catalog, store);
        String today = energyDay(p);
        boolean clearedToday = !today.isEmpty()
            && today.equals(p.getPersistentDataContainer().get(SPIRE_WIN_DAY_KEY, PersistentDataType.STRING));
        Double bestSec = null;
        for (HubStore.CodexEntry entry : store.getCodexEntries(id, "spire_speedrun")) {
            if ("act1_solo".equals(entry.entryId())) {
                bestSec = Math.max(0.1, 1000.0 - entry.bestValue());
                break;
            }
        }
        String bestLabel = bestSec != null ? String.format(Locale.ROOT, "%.1fs", bestSec) : "尚未通关";
        String rewardLabel = clearedToday ? "今日首通奖励已领（可继续冲榜刷新最佳耗时）" : "今日首通可领：50 灯币 + 10 星徽 + 积分 +20";

        String summary = "第 1 幕 · 3 波次单人速通挑战（限时 " + SPIRE_LIMIT + " 秒，塔内实装实时生效）。\n"
            + "当前配装：[" + stats.weapon().archetype() + "] " + stats.weaponDisplayName()
            + "  |  护甲：" + stats.armorDisplayName() + "\n"
            + "个人最佳记录：" + bestLabel + "  |  " + rewardLabel
            + "\n\n清除第 1、2 波后可选择星芒锐锋 / 圣塔壁垒 / 星辉疾奏临时赐福迎战后续首领。";

        List<ActionButton> buttons = List.of(
            dialogButton(id, token, "开始 3 波速通", () -> startSpire(p)),
            dialogButton(id, token, "流派换装", () -> plugin.openMenu(p, "forge_dialog")),
            dialogButton(id, token, "擂台战报", () -> openReport(p)),
            dialogButton(id, token, "稍后再来", () -> {}));
        p.showDialog(Dialog.create(factory -> factory.empty()
            .base(DialogBase.builder(Component.text("西北星环圣塔 · 极速试炼", NamedTextColor.LIGHT_PURPLE))
                .pause(false).canCloseWithEscape(true)
                .body(SkyUiCards.glazedOrNative(p, "西北星环圣塔 · 极速试炼", Material.AMETHYST_SHARD, summary))
                .build())
            .type(DialogType.multiAction(buttons, null, 2))));
    }

    private void openSpireBlessDialog(Match m) {
        Player p = m.player;
        if (!ready(p) || players.get(p.getUniqueId()) != m || !m.awaitingBlessing) return;
        UUID id = p.getUniqueId();
        UUID token = UUID.randomUUID();
        dialogTokens.put(id, token);
        int nextWave = m.spireWave + 1;
        String summary = "第 " + m.spireWave + "/3 波已清除！请选择一项临时星塔赐福以迎战第 " + nextWave + " 波：\n\n"
            + "· 星芒锐锋：本场圣塔全伤害 +18%\n"
            + "· 圣塔壁垒：护甲 ARM +25 并恢复 30% 体力\n"
            + "· 星辉疾奏：主动战技冷却缩短 25%";
        List<ActionButton> buttons = List.of(
            dialogButton(id, token, "星芒锐锋 (+18% 伤害)", () -> {
                if (players.get(id) == m && m.awaitingBlessing) applySpireBlessing(m, "edge");
            }),
            dialogButton(id, token, "圣塔壁垒 (+25 ARM & 回血)", () -> {
                if (players.get(id) == m && m.awaitingBlessing) applySpireBlessing(m, "aegis");
            }),
            dialogButton(id, token, "星辉疾奏 (-25% 战技CD)", () -> {
                if (players.get(id) == m && m.awaitingBlessing) applySpireBlessing(m, "haste");
            }));
        p.showDialog(Dialog.create(factory -> factory.empty()
            .base(DialogBase.builder(Component.text("西北星环圣塔 · 波次赐福", NamedTextColor.LIGHT_PURPLE))
                .pause(false).canCloseWithEscape(true)
                .body(SkyUiCards.glazedOrNative(p, "西北星环圣塔 · 波次赐福", Material.AMETHYST_SHARD, summary))
                .build())
            .type(DialogType.multiAction(buttons, null, 1))));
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
                dialogButton(id, token, "保底强化", () -> plugin.openMenu(p, "enhance")),
                dialogButton(id, token, "个人档案", () -> plugin.openMenu(p, "profile")),
                dialogButton(id, token, "关闭", () -> {}));
        p.showDialog(Dialog.create(factory -> factory.empty()
            .base(DialogBase.builder(Component.text("东斗技场 · 艾伦战报簿", NamedTextColor.GOLD))
                .pause(false).canCloseWithEscape(true)
                .body(List.of(
                    DialogBody.item(ItemStack.of(Material.WRITABLE_BOOK), null, false, false, 24, 24),
                    DialogBody.plainMessage(Component.text(sb.toString()), 300)))
                .build())
            .type(DialogType.multiAction(buttons, null, 2))));
    }

    private static String formatMatchLine(HubStore.ArenaMatchRecord rec) {
        String outcome = "ATTACKER".equals(rec.winner()) ? "胜" : "退";
        String gId = extractJsonString(PAT_GUARDIAN, rec.replayJson(), "guardian");
        String gName = "spire_act1".equals(gId) ? "西北星环圣塔" : gId;
        for (Guardian g : Guardian.values()) {
            if (g.id.equals(gId)) {
                gName = g.name;
                break;
            }
        }
        int sec = extractJsonInt(PAT_DUR, rec.replayJson(), 0);
        int hits = extractJsonInt(PAT_HITS, rec.replayJson(), 0);
        String eloTxt = rec.eloDelta() >= 0 ? ("+" + rec.eloDelta() + "分") : (rec.eloDelta() + "分");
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

    private ActionButton dialogButton(UUID id, UUID token, String label, Runnable action) {
        return ActionButton.create(Component.text(label), null, 140, customClickAction(id, token, action));
    }

    @EventHandler(ignoreCancelled = true)
    public void click(InventoryClickEvent e) {
        if (!(e.getView().getTopInventory().getHolder() instanceof Menu menu)) return;
        e.setCancelled(true);
        int slot = e.getRawSlot();
        if (menu.selected || menu.owner != e.getWhoClicked() || !ready(menu.owner)
                || !e.isLeftClick() || e.isShiftClick()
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
        if (e.getView().getTopInventory().getHolder() instanceof Menu) e.setCancelled(true);
    }

    private boolean clear(int x, int y, int z) {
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

    boolean refreshDummyLoadout(Player p) {
        DummySession d = dummies.get(p.getUniqueId());
        if (d == null || !validDummy(d)) return false;
        d.stats = SkyMenus.computeStats(p, catalog, store);
        d.archetype = d.stats.weapon().archetype();
        d.hits = 0;
        d.nextHitMs = 0L;
        d.samples.clear();
        d.totalDamage = 0;
        d.peakHit = 0;
        d.resetRuneState();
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

    private void removeMannequinBody(Mannequin body) {
        if (body == null) return;
        Team team = collisionTeam(false);
        if (team != null) team.removeEntity(body);
        if (body.isValid() && !body.isDead()) body.remove();
    }

    private Mannequin spawnMannequinBody(Location loc, String skinIdKey, String skinName, boolean slim,
                                         Material hand, Material offHand, Material chest, Integer chestDye,
                                         boolean immovable, String tag) {
        return spawnMannequinBody(loc, skinIdKey, skinName, slim, hand, offHand, chest, chestDye, immovable, tag, 1.0);
    }

    private Mannequin spawnMannequinBody(Location loc, String skinIdKey, String skinName, boolean slim,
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

    private Mannequin spawnSpireWaveBody(SpireWave wave) {
        return spawnMannequinBody(
            new Location(sky, -63.5, SPIRE_Y, -73.5, 90f, 0f),
            "spire_" + wave.name().toLowerCase(Locale.ROOT),
            wave.skin, wave.slim, wave.hand, null, wave.armor, wave.armorDye,
            false, "qd_sky_guardian", wave.scale);
    }

    void startSpire(Player p) {
        var profile = store.getProfile(p.getUniqueId());
        if (!eligible(p) || sky.getDifficulty() == Difficulty.PEACEFUL || profile == null) {
            p.sendMessage("请以生存或冒险模式步行入场，和平难度暂停试炼。");
            return;
        }
        sky.getChunkAt(-69 >> 4, -74 >> 4);
        sky.getChunkAt(-64 >> 4, -74 >> 4);
        if (!clear(-69, 110, -74) || !clear(-64, 110, -74)) {
            p.sendMessage("西北星环圣塔尚未就绪，请靠近晶柱后重试。");
            return;
        }
        DummySession oldDummy = dummies.get(p.getUniqueId());
        if (oldDummy != null) stopDummy(oldDummy, null);
        Match oldMatch = players.get(p.getUniqueId());
        if (oldMatch != null) stop(oldMatch, null);

        Location startLoc = new Location(sky, -68.5, SPIRE_Y, -73.5, -90f, 0f);
        if (!p.teleport(startLoc) || !eligible(p) || !insideSpire(p.getLocation())) return;

        SpireWave wave = SpireWave.W1;
        Mannequin body = spawnSpireWaveBody(wave);
        if (!body.isValid() || !eligible(p)) {
            removeMannequinBody(body);
            p.sendMessage("圣塔守卫未能入场，本次试炼已取消。");
            return;
        }
        SkyMenus.ArenaStats stats = SkyMenus.computeStats(p, catalog, store);
        var m = new Match(p, body, wave.behavior, stats, false, true, wave.name, wave.hp, wave.arm, wave.hitDamage, 1);
        players.put(p.getUniqueId(), m);
        guardians.put(body.getUniqueId(), m);
        gear.equipArenaLoadout(p, stats);
        label(m);
        p.showEntity(plugin, body);
        p.showBossBar(m.bar);
        p.playSound(p, Sound.BLOCK_AMETHYST_BLOCK_RESONATE, 0.8f, 1.15f);
        p.sendMessage(Component.text("西北星环圣塔 · 第 1/3 波「" + wave.name + "」入场！", NamedTextColor.LIGHT_PURPLE));
        p.sendMessage("已配发隔离试炼武装（[" + stats.weapon().archetype() + "] " + stats.shortSummary() + "），离开圣塔大厅自动退出并归还背包。");
    }

    private void onEnemyDefeated(Match m) {
        if (!m.spire) {
            finish(m, true);
            return;
        }
        if (m.spireWave < 3) {
            advanceSpireWave(m);
        } else {
            finishSpire(m, true);
        }
    }

    private void advanceSpireWave(Match m) {
        if (players.get(m.player.getUniqueId()) != m) return;
        if (m.body != null) {
            guardians.remove(m.body.getUniqueId(), m);
            removeMannequinBody(m.body);
            m.body = null;
        }
        m.impact = 0;
        m.second = false;
        m.frostUntilMs = 0L;
        m.pierceUntilMs = 0L;
        m.pierceStacks = 0;
        int waveHeal = Math.max(1, (int) Math.round(m.maxHp * 0.25));
        m.hp = Math.min(m.maxHp, m.hp + waveHeal);
        m.awaitingBlessing = true;
        m.blessingDeadlineMs = System.currentTimeMillis() + 15_000L;
        Player p = m.player;
        p.playSound(p, Sound.BLOCK_AMETHYST_CLUSTER_BREAK, 0.8f, 1.3f);
        p.spawnParticle(Particle.END_ROD, p.getLocation().add(0, 1.2, 0), 16, 0.5, 0.4, 0.5, 0.03);
        p.sendMessage(Component.text(
                "✦ 第 " + m.spireWave + "/3 波清除！体力 +" + waveHeal + "，请选择波次赐福（15 秒后默认星芒锐锋）。",
                NamedTextColor.LIGHT_PURPLE)
            .append(Component.text(" 〔星芒锐锋〕", NamedTextColor.GOLD).clickEvent(ClickEvent.runCommand("/sky spire bless edge")))
            .append(Component.text(" 〔圣塔壁垒〕", NamedTextColor.AQUA).clickEvent(ClickEvent.runCommand("/sky spire bless aegis")))
            .append(Component.text(" 〔星辉疾奏〕", NamedTextColor.GREEN).clickEvent(ClickEvent.runCommand("/sky spire bless haste"))));
        openSpireBlessDialog(m);
    }

    void chooseSpireBlessing(Player p, String rawChoice) {
        Match m = players.get(p.getUniqueId());
        if (m == null || !m.spire || !m.awaitingBlessing || !ready(p)) {
            p.sendMessage("当前不在圣塔波次赐福选择阶段。");
            return;
        }
        String choice = rawChoice == null ? "" : rawChoice.toLowerCase(Locale.ROOT);
        if (!choice.equals("edge") && !choice.equals("aegis") && !choice.equals("haste")) {
            p.sendMessage("可选赐福：edge（星芒锐锋）、aegis（圣塔壁垒）、haste（星辉疾奏）。");
            return;
        }
        applySpireBlessing(m, choice);
    }

    private void applySpireBlessing(Match m, String choice) {
        if (players.get(m.player.getUniqueId()) != m || !m.awaitingBlessing) return;
        Player p = m.player;
        if (!valid(m)) {
            stop(m, "离开西北星环圣塔，试炼已结束。");
            return;
        }
        String blessName;
        switch (choice) {
            case "aegis" -> {
                m.spireArmBonus += 25;
                int extraHeal = Math.max(1, (int) Math.round(m.maxHp * 0.30));
                m.hp = Math.min(m.maxHp, m.hp + extraHeal);
                blessName = "圣塔壁垒 (ARM +25, 体力 +" + extraHeal + ")";
            }
            case "haste" -> {
                m.spireCdScale *= 0.75;
                blessName = "星辉疾奏 (战技 CD -25%)";
            }
            default -> {
                m.spireDmgBonus += 0.18;
                blessName = "星芒锐锋 (全伤害 +18%)";
            }
        }
        m.spireWave++;
        SpireWave wave = SpireWave.values()[m.spireWave - 1];
        Mannequin nextBody = spawnSpireWaveBody(wave);
        if (!nextBody.isValid()) {
            removeMannequinBody(nextBody);
            stop(m, "下一波圣塔守卫未能入场，试炼已安全结束。");
            return;
        }
        m.body = nextBody;
        m.opponent = wave.behavior;
        m.enemyName = wave.name;
        m.enemyMaxHp = wave.hp;
        m.enemyHp = wave.hp;
        m.enemyArm = wave.arm;
        m.enemyHitDamage = wave.hitDamage;
        m.awaitingBlessing = false;
        m.impact = 0;
        m.second = false;
        m.nextAttack = m.age + 24;
        guardians.put(nextBody.getUniqueId(), m);
        label(m);
        p.showEntity(plugin, nextBody);
        p.playSound(p, Sound.BLOCK_BEACON_ACTIVATE, 0.75f, 1.25f);
        p.sendMessage(Component.text("✦ 已激活赐福「" + blessName + "」· 第 " + m.spireWave + "/3 波「" + wave.name + "」入场！",
            NamedTextColor.GOLD));
    }

    void startDummy(Player p, boolean heavyArmor) {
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
        d.resetRuneState();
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
        int limit = m.spire ? SPIRE_LIMIT : LIMIT;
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

    private static long attackIntervalMs(String archetype) {
        return switch (archetype) {
            case "SPEAR" -> 680L;
            case "CROSSBOW" -> 780L;
            case "STAFF" -> 830L;
            default -> 1050L;
        };
    }

    private static DamageRoll calcHitDamage(SkyMenus.ArenaStats stats, int targetArm, double multiplier, boolean allowCrit) {
        return calcHitDamage(stats, targetArm, multiplier, allowCrit, 0.0);
    }

    private static DamageRoll calcHitDamage(SkyMenus.ArenaStats stats, int targetArm, double multiplier, boolean allowCrit,
                                            double flatOffenseBonus) {
        double panel = stats.primaryOffense() + flatOffenseBonus;
        boolean crit = allowCrit && ThreadLocalRandom.current().nextInt(100) < stats.critPct();
        double mitigated = panel * multiplier * (100.0 / (100.0 + Math.max(0, targetArm)));
        if (crit) mitigated *= 1.5;
        return new DamageRoll(Math.max(1, (int) Math.round(mitigated)), crit);
    }

    private static int effectiveTargetArm(int baseArm, long pierceUntilMs, long now) {
        return now < pierceUntilMs ? (int) Math.round(baseArm * 0.75) : baseArm;
    }

    private static int applyPlayerIncomingDamage(Match m, int rawCost) {
        if (m.bulwarkHitsLeft > 0) {
            rawCost = Math.max(1, (int) Math.round(rawCost * 0.80));
            m.bulwarkHitsLeft--;
        }
        if (System.currentTimeMillis() < m.bulwarkUntilMs && m.bulwarkShield > 0) {
            int absorbed = Math.min(m.bulwarkShield, rawCost);
            m.bulwarkShield -= absorbed;
            rawCost -= absorbed;
        }
        return rawCost;
    }

    private static void applyFrostMark(Player p, LivingEntity target) {
        p.spawnParticle(Particle.SNOWFLAKE, target.getLocation().add(0, 1.1, 0), 8, 0.35, 0.35, 0.35, 0.02);
    }

    private int mitigateIncoming(int rawDamage, int playerArm) {
        return Math.max(1, (int) Math.round(rawDamage * (100.0 / (100.0 + Math.max(0, playerArm)))));
    }

    private static boolean checkPrimaryTarget(Player p, LivingEntity target, String archetype, boolean rangedCheck) {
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

    private static void spawnRangedTrail(Player p, Location eye, Location hitLoc, String archetype, boolean arcaneBolt) {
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

    private boolean performMatchPrimary(Match m, boolean rangedCheck) {
        Player p = m.player;
        long now = System.currentTimeMillis();
        if (now < m.nextHitMs || m.awaitingBlessing || m.body == null || !valid(m)
                || !checkPrimaryTarget(p, m.body, m.archetype, rangedCheck)) return false;
        m.nextHitMs = now + attackIntervalMs(m.archetype);
        m.hits++;
        String rId = runeId(m.stats);
        double mult = m.hits % 3 == 0 ? 1.35 : 1.0;
        boolean brokeShield = m.blocking() && p.isSneaking();
        boolean blockedCounter = m.blocking() && !p.isSneaking();
        boolean frostBonus = !blockedCounter && "rune_frost_edge".equals(rId) && now < m.frostUntilMs;
        if (frostBonus) {
            m.frostUntilMs = 0L;
            mult *= 1.15;
        }
        boolean surgeBonus = !blockedCounter && m.manaSurgeReady;
        double flatBonus = 0.0;
        if (surgeBonus) {
            m.manaSurgeReady = false;
            flatBonus = m.stats.sp() * 0.20;
        }
        boolean arcaneBolt = !blockedCounter && consumeArcaneBolt(p, m.archetype, m);
        double spireMult = m.spire ? (1.0 + m.spireDmgBonus) : 1.0;
        double effectiveMult = (arcaneBolt ? mult * 1.10 : mult) * spireMult;
        int enemyArm = effectiveTargetArm(m.enemyArm, m.pierceUntilMs, now);
        DamageRoll roll = blockedCounter
            ? calcHitDamage(m.stats, enemyArm, 0.25, false)
            : calcHitDamage(m.stats, enemyArm, effectiveMult, true, flatBonus);
        int reflect = blockedCounter ? applyPlayerIncomingDamage(m, mitigateIncoming(10, m.effectiveArm())) : 0;
        Location hitLoc = m.body.getLocation().add(0, 1.1, 0);
        if (rangedCheck) spawnRangedTrail(p, p.getEyeLocation(), hitLoc, m.archetype, arcaneBolt);
        HitKind kind = brokeShield ? HitKind.SHIELD_BREAK
            : blockedCounter ? HitKind.BLOCKED
            : (m.hits % 3 == 0) ? HitKind.FINISHER : HitKind.NORMAL;
        if (!blockedCounter && m.hits % 3 == 0 && "rune_frost_edge".equals(rId)) {
            m.frostUntilMs = now + 2_000L;
            applyFrostMark(p, m.body);
        }
        Mannequin bodyRef = m.body;
        int dealt = applyStrikeToMatch(m, roll, kind, reflect);
        playCombatVfx(p, bodyRef.getLocation(), m.archetype, false, m.hits % 3 == 0);
        if (players.get(p.getUniqueId()) == m) {
            String extraTags = (arcaneBolt ? " ✦星矢" : "") + (frostBonus ? " ❄霜息" : "")
                + (surgeBonus ? " ✦过载" : "") + (roll.crit() ? " ★暴击" : "");
            if (brokeShield) {
                p.playSound(p, Sound.ITEM_SHIELD_BREAK, 0.75f, 1.0f);
                p.sendActionBar(Component.text("破盾成功！连击" + extraTags + " -" + dealt, NamedTextColor.GOLD));
            } else if (blockedCounter) {
                p.playSound(p, Sound.ITEM_SHIELD_BLOCK, 0.75f, 0.9f);
                p.sendActionBar(Component.text("守卫举盾反击！体力 -" + reflect + "（潜行/战技破盾）", NamedTextColor.RED));
            } else if (m.hits % 3 == 0) {
                p.sendActionBar(Component.text("三段重击！" + extraTags + " -" + dealt, NamedTextColor.GOLD));
            } else {
                p.sendActionBar(Component.text("连击 " + (m.hits % 3) + "/3" + extraTags + " · -" + dealt, NamedTextColor.WHITE));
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
        String rId = runeId(d.stats);
        double mult = d.hits % 3 == 0 ? 1.35 : 1.0;
        boolean frostBonus = "rune_frost_edge".equals(rId) && now < d.frostUntilMs;
        if (frostBonus) {
            d.frostUntilMs = 0L;
            mult *= 1.15;
        }
        boolean surgeBonus = d.manaSurgeReady;
        double flatBonus = 0.0;
        if (surgeBonus) {
            d.manaSurgeReady = false;
            flatBonus = d.stats.sp() * 0.20;
        }
        boolean arcaneBolt = consumeArcaneBolt(p, d.archetype, null);
        if (arcaneBolt) mult *= 1.10;
        int enemyArm = effectiveTargetArm(d.armor, d.pierceUntilMs, now);
        DamageRoll roll = calcHitDamage(d.stats, enemyArm, mult, true, flatBonus);
        Location hitLoc = d.body.getLocation().add(0, 1.1, 0);
        if (rangedCheck) spawnRangedTrail(p, p.getEyeLocation(), hitLoc, d.archetype, arcaneBolt);
        HitKind kind = (d.hits % 3 == 0) ? HitKind.FINISHER : HitKind.NORMAL;
        if (d.hits % 3 == 0 && "rune_frost_edge".equals(rId)) {
            d.frostUntilMs = now + 2_000L;
            applyFrostMark(p, d.body);
        }
        int dealt = applyStrikeToDummy(d, roll, kind);
        playCombatVfx(p, d.body.getLocation(), d.archetype, false, d.hits % 3 == 0);
        String suffix = (d.hits % 3 == 0 ? "（三段重击）" : "") + (arcaneBolt ? " ✦星矢" : "")
            + (frostBonus ? " ❄霜息" : "") + (surgeBonus ? " ✦过载" : "") + (roll.crit() ? " ★暴击" : "");
        p.sendActionBar(Component.text("命中木桩" + suffix + " -" + dealt + "（ARM " + enemyArm + "）",
            roll.crit() ? NamedTextColor.GOLD : NamedTextColor.AQUA));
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

        SkyMenus.ArenaStats stats = m != null ? m.stats : d.stats;
        String rId = runeId(stats);
        if ("rune_mana_surge".equals(rId)) {
            if (m != null) m.manaSurgeReady = true;
            else d.manaSurgeReady = true;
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
            long now = System.currentTimeMillis();
            double skillMult = switch (archetype) {
                case "GREATSWORD" -> 1.75;
                case "SPEAR" -> 1.45;
                case "STAFF" -> 1.65;
                case "CROSSBOW" -> 1.55;
                default -> 1.50;
            };
            if (arcaneBolt) skillMult *= 1.10;
            boolean frostBonus = false;
            if ("rune_frost_edge".equals(rId)) {
                long fUntil = m != null ? m.frostUntilMs : d.frostUntilMs;
                if (now < fUntil) {
                    frostBonus = true;
                    skillMult *= 1.15;
                    if (m != null) m.frostUntilMs = 0L;
                    else d.frostUntilMs = 0L;
                }
            }
            if (m != null && m.spire) skillMult *= (1.0 + m.spireDmgBonus);
            int baseArm = m != null ? m.enemyArm : d.armor;
            long pUntil = m != null ? m.pierceUntilMs : d.pierceUntilMs;
            int targetArm = effectiveTargetArm(baseArm, pUntil, now);
            DamageRoll roll = calcHitDamage(stats, targetArm, skillMult, true);
            boolean breaksShield = "GREATSWORD".equals(archetype) || "SPEAR".equals(archetype) || "STAFF".equals(archetype);
            boolean brokeShield = m != null && m.blocking() && breaksShield;
            HitKind kind = brokeShield ? HitKind.SHIELD_BREAK : HitKind.SKILL;
            if ("rune_frost_edge".equals(rId)) {
                if (m != null) m.frostUntilMs = now + 2_000L;
                else d.frostUntilMs = now + 2_000L;
                applyFrostMark(p, target);
            }
            int dealt;
            if (m != null) {
                m.hits++;
                dealt = applyStrikeToMatch(m, roll, kind, 0);
            } else {
                d.hits++;
                dealt = applyStrikeToDummy(d, roll, kind);
            }
            if (m == null || players.get(p.getUniqueId()) == m) {
                String extraTags = (arcaneBolt ? " ✦星矢" : "") + (frostBonus ? " ❄霜息" : "") + (roll.crit() ? " ★暴击" : "");
                if (brokeShield) {
                    p.playSound(p, Sound.ITEM_SHIELD_BREAK, 0.75f, 1.0f);
                    p.sendActionBar(Component.text("破盾成功！战技命中 -" + dealt + extraTags, NamedTextColor.GOLD));
                } else {
                    p.sendActionBar(Component.text("释放战技！命中 -" + dealt + extraTags, NamedTextColor.GOLD));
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
        boolean galeStep = "rune_gale_step".equals(runeId(m != null ? m.stats : d.stats));
        p.setCooldown(SkyGear.CD_DODGE, galeStep ? 34 : 50);
        if (m != null) m.dodgeUntil = m.age + 12;

        Location at = p.getLocation().add(0, 0.9, 0);
        if (plugin.pack.active(p)) {
            plugin.pack.playSequence(p, at, p.getLocation().getYaw(), 0f, 1.3f, VFX_DODGE, 6);
        } else {
            p.spawnParticle(Particle.CLOUD, at, 10, 0.3, 0.2, 0.3, 0.04);
        }
        p.playSound(p, Sound.ENTITY_BREEZE_WIND_BURST, 0.55f, 1.25f);
        p.sendActionBar(Component.text("轻风翻滚！", NamedTextColor.AQUA));
    }

    private void spawnDamagePopup(Player p, Location targetBase, String text, NamedTextColor color, boolean big) {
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

    private void playHitFeedback(Player p, Mannequin body, int dealt, DamageRoll roll, HitKind kind, int comboStep, boolean heavyArmor) {
        body.playHurtAnimation(0f);
        p.spawnParticle(Particle.CRIT, body.getLocation().add(0, 1.3, 0),
            (kind == HitKind.SKILL || kind == HitKind.SHIELD_BREAK || roll.crit()) ? 14 : 8, .25, .25, .25, .05);
        float pitch = kind == HitKind.BLOCKED ? 0.55f : heavyArmor ? 0.75f : switch (comboStep) {
            case 1 -> 0.95f;
            case 2 -> 1.10f;
            default -> 1.30f;
        };
        p.playSound(p, Sound.ENTITY_PLAYER_ATTACK_CRIT, 0.55f, pitch);
        if (kind == HitKind.FINISHER || kind == HitKind.SKILL || kind == HitKind.SHIELD_BREAK) {
            p.playSound(p, Sound.ENTITY_PLAYER_ATTACK_STRONG, 0.45f, 1.1f);
        }
        if (roll.crit()) {
            p.playSound(p, Sound.BLOCK_AMETHYST_BLOCK_CHIME, 0.45f, 1.65f);
        }
        String text;
        NamedTextColor color;
        boolean big;
        if (roll.crit()) {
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

    private void triggerEmberVfx(Player p, LivingEntity target, int burnDamage) {
        p.spawnParticle(Particle.FLAME, target.getLocation().add(0, 1.2, 0), 14, 0.35, 0.35, 0.35, 0.03);
        p.playSound(p, Sound.ITEM_FIRECHARGE_USE, 0.65f, 1.2f);
        spawnDamagePopup(p, target.getLocation(), "🔥 -" + burnDamage, NamedTextColor.RED, true);
    }

    private void triggerPierceVfx(Player p, LivingEntity target) {
        p.playSound(p, Sound.BLOCK_ANVIL_LAND, 0.35f, 1.6f);
        p.spawnParticle(Particle.ENCHANTED_HIT, target.getLocation().add(0, 1.2, 0), 12, 0.3, 0.3, 0.3, 0.04);
        spawnDamagePopup(p, target.getLocation(), "破甲 -25%ARM", NamedTextColor.YELLOW, false);
    }

    private int applyStrikeToMatch(Match m, DamageRoll roll, HitKind kind, int counterSelfCost) {
        Player p = m.player;
        long now = System.currentTimeMillis();
        String rId = runeId(m.stats);
        boolean breaksShield = kind == HitKind.SHIELD_BREAK || kind == HitKind.PARRY;
        if (m.blocking() && breaksShield) {
            m.brokenUntil = m.age + 40;
        }
        int dealt = Math.min(m.enemyHp, roll.damage());
        m.enemyHp -= dealt;
        if (counterSelfCost > 0) {
            m.hp = Math.max(0, m.hp - counterSelfCost);
        }
        if (kind != HitKind.BLOCKED && dealt > 0) {
            if ("rune_vampiric_dew".equals(rId) && m.hp > 0 && m.enemyHp > 0 && now >= m.nextVampMs && m.hp < m.maxHp) {
                int heal = Math.min(10, Math.max(1, (int) Math.round(dealt * 0.08)));
                m.hp = Math.min(m.maxHp, m.hp + heal);
                m.nextVampMs = now + 1_000L;
                p.spawnParticle(Particle.HEART, p.getLocation().add(0, 1.4, 0), 3, 0.2, 0.2, 0.2, 0.0);
            }
            if ("rune_ember_spark".equals(rId) && m.enemyHp > 0
                    && (roll.crit() || kind == HitKind.FINISHER || kind == HitKind.SKILL)) {
                m.emberStacks++;
                if (m.emberStacks >= 3) {
                    m.emberStacks = 0;
                    int burn = Math.min(m.enemyHp, Math.max(1, (int) Math.round(m.stats.primaryOffense() * 0.35)));
                    m.enemyHp -= burn;
                    triggerEmberVfx(p, m.body, burn);
                    progress(p, burn);
                }
            }
            if ("rune_pierce_mark".equals(rId) && m.enemyHp > 0 && now >= m.pierceUntilMs) {
                m.pierceStacks++;
                if (m.pierceStacks >= 4) {
                    m.pierceStacks = 0;
                    m.pierceUntilMs = now + 4_000L;
                    triggerPierceVfx(p, m.body);
                }
            }
        }
        label(m);
        playHitFeedback(p, m.body, dealt, roll, kind, (m.hits - 1) % 3 + 1, false);
        if (!m.spire && m.needsFtueTraining && m.hits >= 3) {
            m.needsFtueTraining = false;
            var profile = store.getProfile(p.getUniqueId());
            if (profile != null && profile.ftueStep() == 1) {
                store.setFtueStep(p.getUniqueId(), 2);
                p.sendMessage("艾伦 · 三次命中！已完成擂台入门训练。");
            }
        }
        progress(p, dealt);
        if (m.hp == 0) {
            if (m.spire) finishSpire(m, false); else finish(m, false);
        } else if (m.enemyHp == 0) {
            onEnemyDefeated(m);
        }
        return dealt;
    }

    private int applyStrikeToDummy(DummySession d, DamageRoll roll, HitKind kind) {
        Player p = d.player;
        long now = System.currentTimeMillis();
        String rId = runeId(d.stats);
        int dealt = roll.damage();
        d.totalDamage += dealt;
        d.peakHit = Math.max(d.peakHit, dealt);
        d.samples.addLast(new HitSample(now, dealt));
        if ("rune_ember_spark".equals(rId) && (roll.crit() || kind == HitKind.FINISHER || kind == HitKind.SKILL)) {
            d.emberStacks++;
            if (d.emberStacks >= 3) {
                d.emberStacks = 0;
                int burn = Math.max(1, (int) Math.round(d.stats.primaryOffense() * 0.35));
                d.totalDamage += burn;
                d.peakHit = Math.max(d.peakHit, burn);
                d.samples.addLast(new HitSample(now, burn));
                triggerEmberVfx(p, d.body, burn);
                progress(p, burn);
            }
        }
        if ("rune_pierce_mark".equals(rId) && now >= d.pierceUntilMs) {
            d.pierceStacks++;
            if (d.pierceStacks >= 4) {
                d.pierceStacks = 0;
                d.pierceUntilMs = now + 4_000L;
                triggerPierceVfx(p, d.body);
            }
        }
        updateDummyHud(d);
        playHitFeedback(p, d.body, dealt, roll, kind, (d.hits - 1) % 3 + 1, d.armor == 100);
        progress(p, dealt);
        return dealt;
    }

    private void playCombatVfx(Player p, Location targetLoc, String archetype, boolean isSkill, boolean accent) {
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
            int limit = m.spire ? SPIRE_LIMIT : LIMIT;
            if (!valid(m)) {
                stop(m, m.seconds() >= limit
                    ? (limit + " 秒已到，" + (m.spire ? "圣塔试炼结束。" : "切磋结束。"))
                    : (m.spire ? "已离开西北星环圣塔，试炼结束。" : "已离开东斗技场，切磋结束。"));
                continue;
            }
            m.age += 2;
            if (m.spire && m.awaitingBlessing) {
                if (now >= m.blessingDeadlineMs) {
                    applySpireBlessing(m, "edge");
                    continue;
                }
                long waitSec = Math.max(1L, (m.blessingDeadlineMs - now + 999L) / 1_000L);
                m.bar.name(Component.text("西北星环圣塔 W" + m.spireWave + "/3 · 已清除！请选波次赐福（" + waitSec + "s 后默认锐锋）· /sky spire bless edge|aegis|haste"));
                m.bar.progress(Math.clamp((float) m.hp / m.maxHp, 0f, 1f));
                m.bar.color(BossBar.Color.YELLOW);
                continue;
            }
            if (m.impact == 0) approach(m);
            if (m.impact != 0) resolve(m);
            if (m.hp == 0) { if (m.spire) finishSpire(m, false); else finish(m, false); continue; }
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
            boolean shieldOn = now < m.bulwarkUntilMs && m.bulwarkShield > 0;
            String shieldTag = shieldOn ? ("+盾" + m.bulwarkShield) : "";
            String areaTag = m.spire ? ("西北星环圣塔 W" + m.spireWave + "/3 · ") : "东斗技场 · ";
            m.bar.name(Component.text(areaTag + (limit - m.seconds()) + "s · 我方 "
                + m.hp + "/" + m.maxHp + " (ARM " + m.effectiveArm() + (barkOn ? "+抗" : "") + shieldTag + ") | "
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
        double chill = System.currentTimeMillis() < m.frostUntilMs ? 0.80 : 1.0;
        double vx = ((dx * forward - dz * side) / distance) * chill;
        double vz = ((dz * forward + dx * side) / distance) * chill;
        if (Math.abs(vx) < 1e-4 && Math.abs(vz) < 1e-4) {
            m.body.setRotation(yaw, 0);
            return;
        }
        double nx = a.getX() + vx;
        double nz = a.getZ() + vz;
        double floorY = m.spire ? SPIRE_Y : 96.0;
        if (m.spire) {
            nx = Math.clamp(nx, SPIRE_MIN_X, SPIRE_MAX_X);
            nz = Math.clamp(nz, SPIRE_MIN_Z, SPIRE_MAX_Z);
        } else {
            nx = Math.clamp(nx, CX - 9.0, CX + 9.0);
            nz = Math.clamp(nz, CZ - 9.0, CZ + 9.0);
        }
        m.body.teleport(new Location(sky, nx, floorY, nz, yaw, 0f));
    }

    private void resolve(Match m) {
        if (m.body == null) return;
        Player p = m.player;
        double floorY = m.spire ? SPIRE_Y : 96.0;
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
                for (int i = 0; i < 24; i++) {
                    p.spawnParticle(Particle.DUST, m.markX + OUTER_COS[i] * m.radius, floorY + 0.15,
                        m.markZ + OUTER_SIN[i] * m.radius, 1, 0, 0, 0, 0, dust);
                }
                if (m.impact - m.age <= 6) {
                    double innerR = m.radius * 0.5;
                    for (int i = 0; i < 12; i++) {
                        p.spawnParticle(Particle.DUST, m.markX + INNER_COS[i] * innerR, floorY + 0.2,
                            m.markZ + INNER_SIN[i] * innerR, 1, 0, 0, 0, 0, dust);
                    }
                }
            }
            return;
        }
        m.body.swingMainHand();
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
            int enemyArm = effectiveTargetArm(m.enemyArm, m.pierceUntilMs, System.currentTimeMillis());
            double parryMult = 0.85 * (m.spire ? 1.0 + m.spireDmgBonus : 1.0);
            DamageRoll parryRoll = calcHitDamage(m.stats, enemyArm, parryMult, true);
            int dealt = applyStrikeToMatch(m, parryRoll, HitKind.PARRY, 0);
            if (players.get(p.getUniqueId()) == m) {
                String critTag = parryRoll.crit() ? " ★暴击" : "";
                p.sendActionBar(Component.text("星盾弹反！反击 -" + dealt + critTag, NamedTextColor.GOLD));
            }
        } else if (!sneakBlock && inCircle) {
            int activeArm = m.effectiveArm();
            int rawCost = mitigateIncoming(m.enemyHitDamage, activeArm);
            int cost = applyPlayerIncomingDamage(m, rawCost);
            if (cost == 0) {
                p.playSound(p, Sound.ITEM_SHIELD_BLOCK, 0.65f, 1.2f);
                p.sendActionBar(Component.text("磐石初幕吸收伤害！", NamedTextColor.AQUA));
            } else {
                m.hp = Math.max(0, m.hp - cost);
                String armTag = activeArm > 0 ? "（护甲减伤）" : "";
                p.sendActionBar(Component.text((m.spire ? "圣塔体力 -" : "擂台体力 -") + cost + armTag, NamedTextColor.RED));
                p.playSound(p, Sound.ENTITY_PLAYER_ATTACK_STRONG, .65f, .8f);
            }
        } else {
            p.sendActionBar(Component.text(sneakBlock ? "成功格挡" : "成功闪避", NamedTextColor.AQUA));
        }

        if (players.get(p.getUniqueId()) == m && inCircle && (parried || sneakBlock)
                && m.enemyHp > 0 && "rune_guard_revenge".equals(runeId(m.stats))) {
            int trueDmg = Math.max(1, (int) Math.round(m.stats.primaryOffense() * 0.25 + m.effectiveArm() * 0.15));
            int dealtRev = Math.min(m.enemyHp, trueDmg);
            m.enemyHp -= dealtRev;
            label(m);
            p.playSound(p, Sound.ENCHANT_THORNS_HIT, 0.7f, 1.15f);
            spawnDamagePopup(p, m.body.getLocation(), "⚡反震 -" + dealtRev, NamedTextColor.LIGHT_PURPLE, true);
            progress(p, dealtRev);
            if (m.enemyHp == 0) onEnemyDefeated(m);
        }

        if (players.get(p.getUniqueId()) != m) return;
        if (m.opponent == Guardian.SHADOW && !m.second) {
            m.second = true;
            m.impact = m.age + 8;
        } else {
            m.impact = 0;
            m.second = false;
            m.nextAttack = m.age + 24;
        }
    }

    private void finishSpire(Match m, boolean won) {
        if (!valid(m) || players.get(m.player.getUniqueId()) != m) { stop(m, "圣塔试炼已结束。"); return; }
        double elapsedSec = Math.max(0.1, (System.nanoTime() - m.started) / 1_000_000_000.0);
        int sec = Math.max(1, (int) Math.round(elapsedSec));
        stop(m, null);
        Player p = m.player;
        UUID id = p.getUniqueId();
        UUID spireRival = UUID.nameUUIDFromBytes("spire:act1".getBytes(StandardCharsets.UTF_8));
        int delta = -8;
        try {
            String bestTag = "";
            if (won) {
                Double prevBestSec = null;
                for (HubStore.CodexEntry entry : store.getCodexEntries(id, "spire_speedrun")) {
                    if ("act1_solo".equals(entry.entryId())) {
                        prevBestSec = Math.max(0.1, 1000.0 - entry.bestValue());
                        break;
                    }
                }
                double codexScore = Math.max(1.0, 1000.0 - elapsedSec);
                store.upsertCodexBest(id, "spire_speedrun", "act1_solo", codexScore);
                boolean newRecord = prevBestSec == null || elapsedSec < prevBestSec - 0.05;
                double displayBest = (prevBestSec == null || elapsedSec < prevBestSec) ? elapsedSec : prevBestSec;
                bestTag = (newRecord ? "★新纪录 " : "最佳 ") + String.format(Locale.ROOT, "%.1fs", displayBest);

                var profile = store.getProfile(id);
                String day = profile.lastEnergyDay();
                p.getPersistentDataContainer().set(SPIRE_WIN_DAY_KEY, PersistentDataType.STRING, day);
                String key = "spire:first:" + day + ":" + id + ":act1";
                var payment = store.applyCurrencyDeltaAtomic(id, 50, 10, "spire_clear:act1", key);
                if (payment == HubStore.CurrencyTxStatus.INSUFFICIENT_FUNDS)
                    throw new IllegalStateException("spire payment unavailable");
                delta = payment == HubStore.CurrencyTxStatus.SUCCESS ? 20 : 0;
                progress(p, 80);
            }
            if (delta != 0) store.applyArenaOutcome(id, delta, won ? 15 : 0);
            String result = won ? "WIN" : "SAFE_STOP";
            String replay = "{\"guardian\":\"spire_act1\",\"strategy\":\"SPIRE_3WAVE\",\"durationSec\":" + sec
                + ",\"hits\":" + m.hits + ",\"wave\":" + m.spireWave + ",\"result\":\"" + result + "\"}";
            store.recordArenaMatch(id, spireRival, "SPIRE_SOLO", won ? "ATTACKER" : "DEFENDER", delta, replay);
            String message = !won
                ? "第 " + m.spireWave + "/3 波体力耗尽，安全撤出圣塔。积分 -8。"
                : (delta == 0
                    ? String.format(Locale.ROOT, "再次通关（%.1fs · %s）。今日已领首通奖励。", elapsedSec, bestTag)
                    : String.format(Locale.ROOT, "首通达成（%.1fs · %s）！+50 灯币，+10 星徽，积分 +%d。", elapsedSec, bestTag, delta));
            p.sendMessage(Component.text("西北星环圣塔通关 · " + message, won ? NamedTextColor.LIGHT_PURPLE : NamedTextColor.RED)
                .append(Component.text(" 〔再战星塔〕", NamedTextColor.AQUA).clickEvent(ClickEvent.runCommand("/sky spire")))
                .append(Component.text(" 〔战报〕", NamedTextColor.GOLD).clickEvent(ClickEvent.runCommand("/sky report"))));
            var times = Title.Times.times(Duration.ofMillis(200), Duration.ofMillis(1800), Duration.ofMillis(400));
            p.showTitle(Title.title(
                Component.text(won ? "圣塔速通达成！" : "安全撤离圣塔", won ? NamedTextColor.LIGHT_PURPLE : NamedTextColor.RED),
                Component.text(message, NamedTextColor.WHITE),
                times));
            if (won) {
                p.playSound(p, Sound.UI_TOAST_CHALLENGE_COMPLETE, 0.8f, 1.15f);
                p.spawnParticle(Particle.END_ROD, p.getLocation().add(0, 1.2, 0), 28, 0.6, 0.7, 0.6, 0.05);
            } else {
                p.playSound(p, Sound.BLOCK_NOTE_BLOCK_BASS, 0.7f, 0.7f);
            }
        } catch (RuntimeException ex) {
            plugin.getLogger().log(Level.SEVERE, "Spire settlement needs review", ex);
            p.sendMessage("圣塔试炼结算未能确认，请联系管理员核对。");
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
