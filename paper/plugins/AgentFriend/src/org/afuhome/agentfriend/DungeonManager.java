package org.afuhome.agentfriend;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.IdentityHashMap;
import java.util.LinkedHashSet;
import java.util.Arrays;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ThreadLocalRandom;
import org.bukkit.Bukkit;
import org.bukkit.ChatColor;
import org.bukkit.GameMode;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.NamespacedKey;
import org.bukkit.World;
import org.bukkit.attribute.Attribute;
import org.bukkit.boss.BarColor;
import org.bukkit.boss.BarStyle;
import org.bukkit.boss.BossBar;
import org.bukkit.block.Block;
import org.bukkit.block.Sign;
import org.bukkit.block.TileState;
import org.bukkit.block.data.type.Switch;
import org.bukkit.command.CommandSender;
import org.bukkit.configuration.InvalidConfigurationException;
import org.bukkit.entity.Entity;
import org.bukkit.entity.EntityType;
import org.bukkit.entity.LivingEntity;
import org.bukkit.entity.MagmaCube;
import org.bukkit.entity.Mob;
import org.bukkit.entity.Monster;
import org.bukkit.entity.Player;
import org.bukkit.entity.Ravager;
import org.bukkit.entity.SmallFireball;
import org.bukkit.entity.Villager;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.block.Action;
import org.bukkit.event.block.BlockBreakEvent;
import org.bukkit.event.block.BlockBurnEvent;
import org.bukkit.event.block.BlockExplodeEvent;
import org.bukkit.event.block.BlockFromToEvent;
import org.bukkit.event.block.BlockIgniteEvent;
import org.bukkit.event.block.BlockPlaceEvent;
import org.bukkit.event.block.BlockSpreadEvent;
import org.bukkit.event.entity.CreatureSpawnEvent;
import org.bukkit.event.entity.EntityChangeBlockEvent;
import org.bukkit.event.entity.EntityDeathEvent;
import org.bukkit.event.entity.EntityDamageByEntityEvent;
import org.bukkit.event.entity.EntityDamageEvent;
import org.bukkit.event.entity.EntityExplodeEvent;
import org.bukkit.event.entity.EntityTargetLivingEntityEvent;
import org.bukkit.event.entity.PotionSplashEvent;
import org.bukkit.event.entity.ProjectileHitEvent;
import org.bukkit.event.entity.ProjectileLaunchEvent;
import org.bukkit.event.entity.PlayerDeathEvent;
import org.bukkit.event.inventory.InventoryClickEvent;
import org.bukkit.event.inventory.InventoryCloseEvent;
import org.bukkit.event.inventory.InventoryDragEvent;
import org.bukkit.event.player.PlayerInteractEvent;
import org.bukkit.event.player.PlayerInteractEntityEvent;
import org.bukkit.event.player.PlayerJoinEvent;
import org.bukkit.event.player.PlayerQuitEvent;
import org.bukkit.event.world.EntitiesLoadEvent;
import org.bukkit.event.player.PlayerRespawnEvent;
import org.bukkit.inventory.EquipmentSlot;
import org.bukkit.inventory.Inventory;
import org.bukkit.inventory.ItemStack;
import org.bukkit.inventory.MerchantRecipe;
import org.bukkit.projectiles.ProjectileSource;
import org.bukkit.entity.Projectile;
import org.bukkit.persistence.PersistentDataType;

/** Vanilla-protocol trial tower with optional deep and challenge wings. */
final class DungeonManager implements Listener {
    private static final int X = -590, Z = -305, WING_X = -510, WING_Z = -305, CHALLENGE_X = -350;
    private static final int LOBBY_Y = 90, RADIUS = 12, BASE_FLOORS = 6, REST_FLOOR = 7,
            BOSS_FLOOR = 10, OLD_MAX_FLOOR = 10, FINAL_FLOOR = 15;
    private static final int BLAZE_FLOOR = 4, LAVA_FLOOR = 13, LAVA_FLOOR_BURN_TICKS = 60;
    private static final int[] Y = {68, 56, 44, 32, 20, 8, -4, -16, -28, -40,
            -40, -28, -16, -4, 8};
    private static final int[] RADII = {12, 12, 12, 12, 12, 12, 16, 18, 18, 20,
            22, 22, 22, 22, 24};
    private static final long COOLDOWN_MS = 180_000L;
    private static final long PRACTICE_RETRY_MS = 20_000L;
    private static final long PRACTICE_ENTRY_GRACE_MS = 6_000L;
    private static final long RUN_TIMEOUT_MS = 3_600_000L;
    private static final long FLOOR_TIMEOUT_MS = 480_000L;
    private static final long NEXT_FLOOR_DELAY_MS = 10_000L;
    private static final long REST_DURATION_MS = 180_000L;
    private static final long REJOIN_GRACE_MS = 600_000L;
    private static final long OUTSIDE_GRACE_MS = 15_000L;
    private static final long RETURN_RETRY_MS = 5_000L;
    private static final long RETURN_DELAY_MS = 30_000L;
    private static final String RUN_STATE = "dungeon-active-run";
    private static final String OWN_OUTCOME = "dungeon-activity-outcomes.";
    private static final String PRACTICE_CLEAR = "dungeon-first-hunt-clears.";
    private static final int TRIAL_SCHEMA_VERSION = 1;
    private static final com.google.gson.Gson JSON = new com.google.gson.Gson();
    private static final String MOB_TAG = "afu_dungeon_mob";
    private static final String FIREBALL_TAG = "afu_trial_fireball";
    private static final String REWARDS = "dungeon-rewards.";
    private static final String BONUS_ITEMS = "dungeon-bonus-items.";
    private static final String STASH = "dungeon-personal-stash.";
    private static final int STASH_SIZE = 54;
    private static final String RARE_MISSES = "dungeon-rare-misses.";
    private static final String RARE_GEAR_MISSES = "dungeon-rare-gear-misses.";
    // Keep the persisted path so players retain their rotation position across this rebalance.
    private static final String EQUIPMENT_INDEX = "dungeon-diamond-set-index.";
    private static final String BOSS_CLEARS = "dungeon-boss-clears.";
    private static final String FINAL_CLEARS = "dungeon-final-clears.";
    private static final String SUMMIT_AWARDS = "dungeon-summit-awards.";
    private static final String DAILY_CLAIMS = "dungeon-daily-claims.";
    private static final String FLOOR_PAYOUTS = "dungeon-floor-payouts.";
    private static final String DIFFICULTY_CHOICE = "dungeon-difficulty.";
    private static final String DEATH_GUIDE = "dungeon-death-guide.";
    private static final int MAX_BONUS_QUEUE = 1024;
    private PagedPersonalStash storage;
    private final Map<UUID,Long> stashOutingAt=new HashMap<>();
    private record SeenInvite(String inviter,long expiresAt) {}
    private final Map<UUID,SeenInvite> stashInviteShown=new HashMap<>();
    private PagedPersonalStash storage() { if(storage==null)storage=new PagedPersonalStash(plugin);return storage; }
    int stashCapacity() { return PagedPersonalStash.CAPACITY; }
    ItemStack stashItem(UUID id,int slot) { return storage().item(id,slot); }
    ItemStack[] stashContents(UUID id) { return storage().contents(id); }
    PagedPersonalStash.Snapshot stashSnapshot(UUID id) {
        return storage == null ? PagedPersonalStash.snapshot(plugin, id, null) : storage.snapshot(id);
    }
    /** Caller owns the main-thread transaction and persists once after staging all pages. */
    void stageStashContents(UUID id,ItemStack[] items) {
        if(items.length!=PagedPersonalStash.CAPACITY)throw new IllegalArgumentException("stash capacity");
        for(int page=0;page<PagedPersonalStash.PAGES;page++) {
            Inventory inv=storage().page(id,page);inv.setContents(java.util.Arrays.copyOfRange(items,page*54,(page+1)*54));storage().write(inv,id);
        }
    }
    boolean storePhoto(UUID id,int image,List<ItemStack> items) { return PhotoRewards.accept(plugin,storage(),id,image,items); }
    void setStashItem(UUID id,int slot,ItemStack item) { storage().set(id,slot,item);storage().write(storage().page(id,slot/54),id); }
    void openStashPages(Player player) { storage().select(player); }
    private static final Material[] REWARD_TYPES = {
            Material.EMERALD, Material.IRON_INGOT, Material.BREAD,
            Material.EXPERIENCE_BOTTLE, Material.GOLDEN_APPLE,
            Material.LAPIS_LAZULI, Material.ARROW, Material.DIAMOND, Material.COPPER_INGOT};
    private record Loot(Material material, int amount) { }
    private record Theme(String name, Material floor, Material wall, Material pillar,
                         EntityType[] mobs, Loot[] rewards) { }
    private enum Difficulty {
        NORMAL("normal", "普通", 1.15, 1.10, 0, 0, 1),
        ADVENTURE("adventure", "冒险", 1.7, 1.4, 0.025, 2, 2),
        APOCALYPSE("apocalypse", "末日", 2.5, 1.85, 0.05, 4, 5);
        final String id, label;
        final double health, damage, speed, armor;
        final int walletBonus;
        Difficulty(String id, String label, double health, double damage,
                double speed, double armor, int walletBonus) {
            this.id = id; this.label = label; this.health = health;
            this.damage = damage; this.speed = speed; this.armor = armor;
            this.walletBonus = walletBonus;
        }
        static Difficulty parse(String raw) {
            for (Difficulty value : values()) if (value.id.equalsIgnoreCase(raw)) return value;
            return null;
        }
    }
    private record RewardScale(int gap, int percent) {
        static RewardScale forRun(Difficulty recommended, Difficulty played, boolean introductory) {
            int gap = TrialRewardPolicy.gap(recommended.ordinal(), played.ordinal(), introductory);
            return new RewardScale(gap, gap == 0 ? 100 : gap == 1 ? 60 : 30);
        }
        int stack(int amount) { return Math.max(1, (amount * percent + 99) / 100); }
        boolean bonusRoll() { return gap == 0 || ThreadLocalRandom.current().nextInt(100) < percent; }
    }
    private static final List<Theme> THEMES = List.of(
            new Theme("苔藓洞穴", Material.MOSS_BLOCK, Material.MOSSY_STONE_BRICKS, Material.OAK_LOG,
                    new EntityType[]{EntityType.ZOMBIE, EntityType.ZOMBIE, EntityType.ZOMBIE},
                    new Loot[]{new Loot(Material.COPPER_INGOT, 2), new Loot(Material.BREAD, 2), new Loot(Material.EXPERIENCE_BOTTLE, 1)}),
            new Theme("沙漠遗迹", Material.SANDSTONE, Material.CHISELED_SANDSTONE, Material.CUT_SANDSTONE,
                    new EntityType[]{EntityType.HUSK, EntityType.HUSK, EntityType.SPIDER, EntityType.SPIDER},
                    new Loot[]{new Loot(Material.EMERALD, 1), new Loot(Material.COPPER_INGOT, 2), new Loot(Material.BREAD, 2), new Loot(Material.EXPERIENCE_BOTTLE, 1)}),
            new Theme("冰雪洞窟", Material.PACKED_ICE, Material.SNOW_BLOCK, Material.BLUE_ICE,
                    new EntityType[]{EntityType.STRAY, EntityType.STRAY, EntityType.ZOMBIE, EntityType.SPIDER},
                    new Loot[]{new Loot(Material.EMERALD, 1), new Loot(Material.IRON_INGOT, 2), new Loot(Material.EXPERIENCE_BOTTLE, 2)}),
            new Theme("赤焰堡垒", Material.NETHER_BRICKS, Material.RED_NETHER_BRICKS, Material.BLACKSTONE,
                    new EntityType[]{EntityType.MAGMA_CUBE, EntityType.MAGMA_CUBE, EntityType.HUSK, EntityType.HUSK, EntityType.BLAZE},
                    new Loot[]{new Loot(Material.EMERALD, 2), new Loot(Material.LAPIS_LAZULI, 3), new Loot(Material.ARROW, 8), new Loot(Material.EXPERIENCE_BOTTLE, 2)}),
            new Theme("海晶遗迹", Material.PRISMARINE_BRICKS, Material.DARK_PRISMARINE, Material.PRISMARINE,
                    new EntityType[]{EntityType.DROWNED, EntityType.DROWNED, EntityType.DROWNED, EntityType.SKELETON, EntityType.SKELETON, EntityType.SPIDER},
                    new Loot[]{new Loot(Material.EMERALD, 2), new Loot(Material.IRON_INGOT, 2), new Loot(Material.GOLDEN_APPLE, 1), new Loot(Material.EXPERIENCE_BOTTLE, 3)}),
            new Theme("深层宝库", Material.DEEPSLATE_BRICKS, Material.POLISHED_BLACKSTONE_BRICKS, Material.CHISELED_DEEPSLATE,
                    new EntityType[]{EntityType.ZOMBIE, EntityType.ZOMBIE, EntityType.HUSK, EntityType.HUSK, EntityType.SKELETON, EntityType.SKELETON, EntityType.WITCH},
                    new Loot[]{new Loot(Material.COPPER_INGOT, 5), new Loot(Material.EMERALD, 3), new Loot(Material.GOLDEN_APPLE, 1), new Loot(Material.EXPERIENCE_BOTTLE, 4)}),
            new Theme("灯火驿站", Material.CHERRY_PLANKS, Material.POLISHED_DEEPSLATE, Material.CHERRY_LOG,
                    new EntityType[]{}, new Loot[]{}),
            new Theme("幽荧矿井", Material.TUFF_BRICKS, Material.DEEPSLATE_TILES, Material.COPPER_BLOCK,
                    new EntityType[]{EntityType.ZOMBIE, EntityType.ZOMBIE, EntityType.SKELETON, EntityType.SKELETON,
                            EntityType.CAVE_SPIDER, EntityType.CAVE_SPIDER, EntityType.HUSK, EntityType.HUSK},
                    new Loot[]{new Loot(Material.EMERALD, 3), new Loot(Material.IRON_INGOT, 3),
                            new Loot(Material.GOLDEN_APPLE, 1), new Loot(Material.EXPERIENCE_BOTTLE, 5)}),
            new Theme("星辉秘殿", Material.AMETHYST_BLOCK, Material.PURPUR_BLOCK, Material.CALCITE,
                    new EntityType[]{EntityType.PILLAGER, EntityType.PILLAGER, EntityType.VINDICATOR,
                            EntityType.SKELETON, EntityType.SKELETON, EntityType.WITCH,
                            EntityType.ZOMBIE, EntityType.ZOMBIE, EntityType.SPIDER},
                    new Loot[]{new Loot(Material.EMERALD, 4), new Loot(Material.COPPER_INGOT, 6),
                            new Loot(Material.GOLDEN_APPLE, 1), new Loot(Material.EXPERIENCE_BOTTLE, 6)}),
            new Theme("深渊守卫之殿", Material.POLISHED_BLACKSTONE_BRICKS, Material.CRYING_OBSIDIAN, Material.GILDED_BLACKSTONE,
                    new EntityType[]{EntityType.RAVAGER, EntityType.PILLAGER, EntityType.PILLAGER,
                            EntityType.ZOMBIE, EntityType.ZOMBIE},
                    new Loot[]{new Loot(Material.EMERALD, 5), new Loot(Material.IRON_INGOT, 4),
                            new Loot(Material.GOLDEN_APPLE, 1), new Loot(Material.EXPERIENCE_BOTTLE, 8)}),
            new Theme("断桥要塞", Material.STONE_BRICKS, Material.MOSSY_STONE_BRICKS, Material.POLISHED_ANDESITE,
                    new EntityType[]{EntityType.PILLAGER, EntityType.PILLAGER, EntityType.VINDICATOR,
                            EntityType.VINDICATOR, EntityType.ZOMBIE, EntityType.ZOMBIE, EntityType.SPIDER},
                    new Loot[]{new Loot(Material.EMERALD, 3), new Loot(Material.IRON_INGOT, 4), new Loot(Material.ARROW, 16)}),
            new Theme("沉潮书库", Material.PRISMARINE_BRICKS, Material.DARK_PRISMARINE, Material.SEA_LANTERN,
                    new EntityType[]{EntityType.DROWNED, EntityType.DROWNED, EntityType.DROWNED,
                            EntityType.SKELETON, EntityType.SKELETON, EntityType.WITCH, EntityType.SPIDER},
                    new Loot[]{new Loot(Material.EMERALD, 4), new Loot(Material.COPPER_INGOT, 5), new Loot(Material.GOLDEN_APPLE, 1)}),
            new Theme("赤铜熔炉", Material.POLISHED_BLACKSTONE, Material.TUFF_BRICKS, Material.COPPER_BLOCK,
                    new EntityType[]{EntityType.BLAZE, EntityType.BLAZE, EntityType.MAGMA_CUBE,
                            EntityType.MAGMA_CUBE, EntityType.VINDICATOR, EntityType.ZOMBIE, EntityType.ZOMBIE},
                    new Loot[]{new Loot(Material.EMERALD, 4), new Loot(Material.IRON_INGOT, 4), new Loot(Material.GOLDEN_APPLE, 1)}),
            new Theme("机关回廊", Material.CHISELED_STONE_BRICKS, Material.DEEPSLATE_TILES, Material.IRON_BLOCK,
                    new EntityType[]{EntityType.PILLAGER, EntityType.PILLAGER, EntityType.STRAY,
                            EntityType.STRAY, EntityType.VINDICATOR, EntityType.VINDICATOR, EntityType.WITCH},
                    new Loot[]{new Loot(Material.EMERALD, 5), new Loot(Material.COPPER_INGOT, 6), new Loot(Material.EXPERIENCE_BOTTLE, 6)}),
            new Theme("星灯主宰之庭", Material.PURPUR_BLOCK, Material.POLISHED_BLACKSTONE_BRICKS, Material.AMETHYST_BLOCK,
                    new EntityType[]{EntityType.RAVAGER, EntityType.WITCH, EntityType.PILLAGER,
                            EntityType.PILLAGER, EntityType.VINDICATOR, EntityType.VINDICATOR},
                    new Loot[]{new Loot(Material.EMERALD, 6), new Loot(Material.DIAMOND, 1),
                            new Loot(Material.GOLDEN_APPLE, 1), new Loot(Material.EXPERIENCE_BOTTLE, 8)}));

    private final AgentFriendPlugin plugin;
    private final NamespacedKey mobKey;
    private final NamespacedKey checkpointKey;
    private final NamespacedKey merchantKey;
    private final TrialPlatformMerchants platformMerchants;
    private final TrialPlatformDesk platformDesk;
    private final Set<UUID> participants = new HashSet<>();
    private final Set<UUID> mobs = new HashSet<>();
    private final Map<Inventory, UUID> stashMenus = new IdentityHashMap<>();
    private final Map<Inventory, UUID> barterMenus = new IdentityHashMap<>();
    private final Map<UUID, Long> gearWarningAt = new HashMap<>();
    private record TrialDefeat(String run, long at) { }
    private static final long TRIAL_DEFEAT_CUE_MS = 30_000L;
    private final Map<UUID, TrialDefeat> recentDefeats = new HashMap<>();
    private final Map<UUID, String> lastMobDamage = new HashMap<>();
    private final Map<UUID, Location> lastMobPosition = new HashMap<>();
    private final Map<UUID, Long> lastMobMovedAt = new HashMap<>();
    private final Map<UUID, Long> lastMobAttackAt = new HashMap<>();
    private final Map<UUID, Long> lastMobProjectileAt = new HashMap<>();
    private final Map<UUID, Long> lastMobHurtAt = new HashMap<>();
    private record WalkAttempt(long at, BoundedMobNavigation.Result result) {}
    private final Map<UUID, WalkAttempt> recoveryWalkAt = new HashMap<>();
    private final Map<UUID, Long> nextOutsideCheck = new HashMap<>();
    private long nextMobRecovery;
    private final ArenaEconomy economy;
    private final DungeonWaveCatalog waveCatalog;
    private List<DungeonWaveCatalog.Enemy> activeWave = List.of();
    private boolean built;
    private boolean expanded;
    private boolean challengeBuilt;
    private boolean active;
    private boolean spawned;
    private boolean cleared;
    private boolean enemyMoves;
    private int floor;
    private Difficulty difficulty = Difficulty.NORMAL;
    private int challengeTier;
    private final Map<UUID, Difficulty> entryRecommendations = new HashMap<>();
    private final Set<UUID> introductoryEntrants = new HashSet<>();
    private UUID tacticalTarget;
    private long runStartedAt;
    private String runId = UUID.randomUUID().toString();
    private record RunCheckpoint(String run, int floor, String difficulty, int challengeTier, boolean paused,
                                 boolean cleared, Set<UUID> participants) { }
    private record LootReceipt(Player recipient, String message) { }
    private RunCheckpoint committedRun;
    private long runRevision;
    private long floorStartedAt;
    private long spawnAt;
    private long advanceAt;
    private long pausedAt;
    private long outsideSince;
    private long lastRun;
    private boolean onboardingPractice;
    private UUID bossId;
    private BossBar bossBar;
    private final Map<UUID, Long> returnAttemptAt = new HashMap<>();

    DungeonManager(AgentFriendPlugin plugin) {
        this.plugin = plugin;
        mobKey = new NamespacedKey(plugin, "dungeon_mob");
        checkpointKey = new NamespacedKey(plugin, "dungeon_rest_unlocked");
        merchantKey = new NamespacedKey(plugin, "dungeon_merchant");
        platformMerchants = new TrialPlatformMerchants(plugin, merchantKey);
        platformDesk = new TrialPlatformDesk(plugin, this);
        economy = new ArenaEconomy(plugin, this);
        waveCatalog = new DungeonWaveCatalog(plugin);
        built = plugin.getConfig().getBoolean("dungeon-built", false);
        expanded = plugin.getConfig().getBoolean("dungeon-expanded", false);
        challengeBuilt = plugin.getConfig().getBoolean("dungeon-challenge-built", false);
        lastRun = plugin.getConfig().getLong("dungeon-last-run", 0L);
        if (plugin.getConfig().getBoolean("dungeon-building", false) && !built)
            plugin.getLogger().severe("Interrupted dungeon construction: inspect or restore the world before retrying.");
        if (plugin.getConfig().getBoolean("dungeon-expansion-building", false) && !expanded)
            plugin.getLogger().severe("Interrupted deep-wing construction: inspect or restore before retrying.");
        if (plugin.getConfig().getBoolean("dungeon-challenge-building", false) && !challengeBuilt)
            plugin.getLogger().severe("Interrupted challenge-wing construction: inspect or restore before retrying.");
        plugin.getServer().getPluginManager().registerEvents(this, plugin);
        if (built) {
            cleanupMobs();
            updateFloorGuides();
            clearFloorFire(BLAZE_FLOOR);
            if (challengeBuilt) clearFloorFire(LAVA_FLOOR);
            if (expanded) ensureMerchants();
            restoreRun();
            if (!active) requestTowerReset();
        }
        Bukkit.getScheduler().runTaskTimer(plugin, this::tick, 20L, 20L);
        plugin.getLogger().info("Dungeon ready; built=" + built + ", floors=" + maxFloor());
    }

    boolean isBuilt() { return built; }
    boolean isParticipant(Player player) { return isParticipant((Entity)player); }
    private boolean isParticipant(Entity player) { return active && participants.contains(player.getUniqueId()); }
    String trialRunId(Player player) { return isParticipant(player) && committedCurrentRun() ? runId : ""; }
    String recentTrialDefeat(Player player) {
        var defeat = recentDefeats.get(player.getUniqueId());
        if (defeat == null || System.currentTimeMillis() - defeat.at() >= TRIAL_DEFEAT_CUE_MS
                || (isParticipant(player) && !runId.equals(defeat.run()))) return "";
        return defeat.run() + ":" + defeat.at();
    }
    String reinforcementProblem(Player actor, LivingEntity target, Location landing) {
        boolean same = isParticipant(target);
        if (isParticipant(actor) && !same) return "[team_leave_trial] 你仍在另一场试炼；先 /mycli arena leave 正常离场，再支援。";
        if (inLobby(landing)) return isParticipant(actor) ? "[team_leave_trial] 你仍在试炼中；先 /mycli arena leave 正常离场，再到入口集合。" : "";
        if (floorAt(landing) == 0) return same ? "[team_trial_target_moved] 队友已离开当前层；重新 /mycli locate list 核对位置。" : "";
        if (!same || !inFloor(landing, floor)) return "[team_trial_not_current] 只能增援参战队友所在的当前层；入口平台可正常集合，/mycli arena status 查看本场。";
        if (!committedCurrentRun()) return "[team_trial_unconfirmed] 本场存档暂未确认，先 /mycli arena status 查询；请勿重复报名。";
        if (plugin.pvpParticipant(actor) || plugin.siteDungeons()!=null && plugin.siteDungeons().isParticipant(actor))
            return "[team_leave_activity] 先正常离开当前活动，再支援试炼；/mycli status 查看离场方法。";
        if (actor.getGameMode()!=GameMode.SURVIVAL && actor.getGameMode()!=GameMode.ADVENTURE || plugin.isObserver(actor))
            return "[team_survival_required] 请使用生存或冒险角色增援。";
        if(!isParticipant(actor)&&plugin.trialRescue()!=null&&plugin.trialRescue().accompanying(actor,participants))
            return "[companion_already_present] 已随同队员参战，无需重复登记。";
        if (!isParticipant(actor) && !DungeonLoadout.missing(actor).isEmpty())
            return "[equipment_required] 增援需补齐："+String.join("、",DungeonLoadout.missing(actor))+"；/mycli shop menu 购买或 /mycli stash 打开个人箱。";
        return "";
    }
    boolean enrollReinforcement(Player actor, LivingEntity target) {
        if (inLobby(actor.getLocation()) || !isParticipant(target)) return !isParticipant(actor);
        if (!reinforcementProblem(actor,target,actor.getLocation()).isEmpty()) return false;
        if (isParticipant(actor)) return true;
        participants.add(actor.getUniqueId());
        boolean newlyRated = snapshotRewardExperience(actor);
        try { persistRun(); } catch (RuntimeException failure) {
            participants.remove(actor.getUniqueId());
            if (newlyRated) forgetRewardExperience(actor.getUniqueId());
            throw failure;
        }
        joinedMessage(actor);
        return committedCurrentRun();
    }
    private void joinedMessage(Player player) {
        discardDefeatFromEarlierRun(player);
        player.sendMessage(ChatColor.GREEN + "已加入第 "+floor+" 层试炼；清层后随队前进。"
                +(cleared?"本层已结算，从下一层开始获得奖励。":"本层通关后可领取个人奖励。"));
        player.sendMessage("MC_DUNGEON_JOIN floor="+floor+" participant=true rewardThisFloor="+!cleared+" nextFloorTogether=true"+attribution(player));
    }

    private void discardDefeatFromEarlierRun(Player player) {
        UUID id = player.getUniqueId();
        var defeat = recentDefeats.get(id);
        if (defeat != null && !runId.equals(defeat.run())) recentDefeats.remove(id);
    }
    boolean isExpanded() { return expanded; }
    private int maxFloor() { return challengeBuilt ? FINAL_FLOOR : expanded ? OLD_MAX_FLOOR : BASE_FLOORS; }
    private int floorX(int number) { return number <= BASE_FLOORS ? X : number <= OLD_MAX_FLOOR ? WING_X : CHALLENGE_X; }
    private int floorZ(int number) { return number <= BASE_FLOORS ? Z : WING_Z; }
    private int radius(int number) { return RADII[number - 1]; }
    private int chestX(int number) { return floorX(number) - radius(number) + 3; }
    private int chestZ(int number) { return floorZ(number) - radius(number) + 3; }
    private int nextX(int number) { return floorX(number) + radius(number) - 3; }
    private int leaveX(int number) { return floorX(number) - radius(number) + 5; }

    void shutdown() {
        if (active) {
            if (pausedAt == 0) pausedAt = System.currentTimeMillis();
            persistRun();
        }
        cleanupMobs();
        for (Map.Entry<Inventory, UUID> entry : stashMenus.entrySet()) saveStash(entry.getKey(), entry.getValue());
        stashMenus.clear();
    }

    private World world() { return Bukkit.getWorld("world"); }
    private boolean sameWorld(Location at) { return at != null && at.getWorld() != null && at.getWorld().equals(world()); }

    private RunCheckpoint checkpoint() {
        return new RunCheckpoint(runId, floor, difficulty.id, challengeTier, pausedAt > 0, cleared, Set.copyOf(participants));
    }

    private boolean committedCurrentRun() {
        return active && runRevision > 0 && checkpoint().equals(committedRun);
    }

    private void commitTrial(Runnable update) {
        var config = plugin.getConfig();
        String before = config.saveToString();
        try {
            update.run();
            plugin.saveConfig();
        } catch (RuntimeException failure) {
            try { config.loadFromString(before); }
            catch (InvalidConfigurationException restore) { failure.addSuppressed(restore); }
            throw failure;
        }
    }

    private void persistRun() {
        persistRun(null);
    }
    private void persistRun(UUID withdrawing) {
        if (!active) return;
        RunCheckpoint checkpoint = checkpoint();
        long revision = committedRun == null || !runId.equals(committedRun.run()) ? 1
                : checkpoint.equals(committedRun) ? runRevision : Math.incrementExact(runRevision);
        commitTrial(() -> {
            var config = plugin.getConfig();
            config.set(RUN_STATE + ".floor", floor);
            config.set(RUN_STATE + ".difficulty", difficulty.id);
            config.set(RUN_STATE + ".challenge-tier", challengeTier);
            Map<String, String> recommendations = new HashMap<>();
            entryRecommendations.forEach((id, rank) -> recommendations.put(id.toString(), rank.id));
            config.set(RUN_STATE + ".entry-recommendations", recommendations);
            config.set(RUN_STATE + ".introductory-entrants", introductoryEntrants.stream().map(UUID::toString).sorted().toList());
            config.set(RUN_STATE + ".wave", activeWave.stream().map(DungeonWaveCatalog.Enemy::saved).toList());
            config.set(RUN_STATE + ".onboarding-practice", onboardingPractice ? true : null);
            config.set(RUN_STATE + ".enemy-moves", enemyMoves ? true : null);
            config.set(RUN_STATE + ".participants", participants.stream().map(UUID::toString).toList());
            config.set(RUN_STATE + ".run-started-at", runStartedAt);
            config.set(RUN_STATE + ".id", runId);
            config.set(RUN_STATE + ".floor-started-at", floorStartedAt);
            config.set(RUN_STATE + ".advance-at", advanceAt);
            config.set(RUN_STATE + ".cleared", cleared);
            config.set(RUN_STATE + ".paused-at", pausedAt);
            config.set(RUN_STATE + ".saved-at", System.currentTimeMillis());
            config.set(RUN_STATE + ".revision", revision);
            if (withdrawing != null)
                recordEnding(withdrawing, revision, "cancelled", "player_left", System.currentTimeMillis(), false, false);
        });
        committedRun = checkpoint;
        runRevision = revision;
    }

    private String attribution(Player player) {
        String name = player.getName();
        String recipient = name.matches("[A-Za-z0-9_.-]+") ? name : JSON.toJson(name);
        return " recipient=" + recipient + (isParticipant(player) && committedCurrentRun()
                ? " run=" + runId + " revision=" + runRevision : "");
    }

    private com.google.gson.JsonObject ownOutcome(Player player) {
        var outcome = plugin.getConfig().getConfigurationSection(OWN_OUTCOME + player.getUniqueId());
        if (outcome == null) return null;
        var result = JSON.toJsonTree(outcome.getValues(false)).getAsJsonObject();
        result.addProperty("recipient", player.getName());
        return result;
    }

    private void restoreRun() {
        if (!plugin.getConfig().isConfigurationSection(RUN_STATE)) return;
        long now = System.currentTimeMillis();
        int savedFloor = plugin.getConfig().getInt(RUN_STATE + ".floor", 0);
        long savedAt = plugin.getConfig().getLong(RUN_STATE + ".saved-at", 0);
        long savedPause = plugin.getConfig().getLong(RUN_STATE + ".paused-at", 0);
        List<String> savedPlayers = plugin.getConfig().getStringList(RUN_STATE + ".participants");
        Set<UUID> savedIds = new HashSet<>();
        try {
            for (String raw : savedPlayers) savedIds.add(UUID.fromString(raw));
        } catch (IllegalArgumentException invalid) {
            savedIds.clear();
        }
        long interruptedAt = savedPause > 0 ? savedPause : savedAt;
        boolean completedFinal = plugin.getConfig().getBoolean(RUN_STATE + ".cleared", false)
                && (savedFloor == maxFloor() || savedFloor == 1
                    && plugin.getConfig().getBoolean(RUN_STATE + ".onboarding-practice", false));
        if (savedFloor < 1 || savedFloor > maxFloor() || savedIds.isEmpty()
                || interruptedAt <= 0 || interruptedAt > now
                || !completedFinal && now - interruptedAt > REJOIN_GRACE_MS) {
            plugin.getLogger().warning("Discarded expired or invalid dungeon run checkpoint.");
            plugin.getConfig().set(RUN_STATE, null);
            lastRun = now;
            plugin.getConfig().set("dungeon-last-run", lastRun);
            plugin.saveConfig();
            return;
        }
        participants.clear();
        participants.addAll(savedIds);
        floor = savedFloor;
        Difficulty savedDifficulty = Difficulty.parse(plugin.getConfig().getString(RUN_STATE + ".difficulty", "normal"));
        difficulty = savedDifficulty == null ? Difficulty.NORMAL : savedDifficulty;
        challengeTier = Math.clamp(plugin.getConfig().getInt(RUN_STATE + ".challenge-tier", 0), 0, difficulty.ordinal());
        var recommendations = plugin.getConfig().getConfigurationSection(RUN_STATE + ".entry-recommendations");
        entryRecommendations.clear();
        introductoryEntrants.clear();
        if (recommendations != null) for (String key : recommendations.getKeys(false)) {
            Difficulty rank = Difficulty.parse(recommendations.getString(key, ""));
            if (rank != null) {
                try { entryRecommendations.put(UUID.fromString(key), rank); }
                catch (IllegalArgumentException invalid) { plugin.getLogger().warning("Ignored an invalid trial entrant UUID."); }
            }
        }
        var savedIntroductory = new HashSet<>(plugin.getConfig().getStringList(RUN_STATE + ".introductory-entrants"));
        for (UUID id : entryRecommendations.keySet())
            if (savedIntroductory.contains(id.toString())) introductoryEntrants.add(id);
        List<?> savedWave = plugin.getConfig().getList(RUN_STATE + ".wave");
        activeWave = savedFloor == REST_FLOOR ? List.of() : difficulty == Difficulty.NORMAL || savedWave == null || savedWave.isEmpty()
                ? waveCatalog.wave(savedFloor, THEMES.get(savedFloor - 1).mobs(), difficulty != Difficulty.NORMAL) : DungeonWaveCatalog.parse(savedWave);
        onboardingPractice = savedFloor == 1 && difficulty == Difficulty.NORMAL
                && plugin.getConfig().getBoolean(RUN_STATE + ".onboarding-practice", false);
        enemyMoves = plugin.getConfig().getBoolean(RUN_STATE + ".enemy-moves", false);
        runStartedAt = plugin.getConfig().getLong(RUN_STATE + ".run-started-at", now);
        runId = plugin.getConfig().getString(RUN_STATE + ".id", Long.toString(runStartedAt));
        floorStartedAt = plugin.getConfig().getLong(RUN_STATE + ".floor-started-at", now);
        advanceAt = plugin.getConfig().getLong(RUN_STATE + ".advance-at", 0);
        cleared = plugin.getConfig().getBoolean(RUN_STATE + ".cleared", false);
        spawned = false; // The old wave was removed at shutdown or startup; retry it once.
        pausedAt = interruptedAt;
        active = true;
        runRevision = plugin.getConfig().getLong(RUN_STATE + ".revision", 0);
        if (runRevision > 0) {
            committedRun = new RunCheckpoint(runId, floor, difficulty.id, challengeTier, savedPause > 0, cleared, Set.copyOf(participants));
        }
        if (!committedCurrentRun()) persistRun();
        plugin.getLogger().info("Dungeon run checkpoint restored: floor=" + floor
                + ", participants=" + participants.size() + ", waiting for reconnect.");
    }

    private void pauseRun(long now) {
        if (pausedAt != 0) return;
        pausedAt = now;
        outsideSince = 0;
        if (!cleared) {
            cleanupMobs();
            spawned = false;
        }
        persistRun();
        plugin.getLogger().info("Dungeon paused for reconnect: floor=" + floor
                + ", participants=" + participants.size() + ", graceSeconds=" + REJOIN_GRACE_MS / 1000);
    }

    private void resumeRun(long now) {
        if (pausedAt == 0) return;
        long pausedFor = Math.max(0, now - pausedAt);
        runStartedAt += pausedFor;
        floorStartedAt += pausedFor;
        if (cleared) advanceAt += pausedFor;
        else spawnAt = now + (onboardingPractice ? PRACTICE_ENTRY_GRACE_MS : 3_000L);
        pausedAt = 0;
        outsideSince = 0;
        persistRun();
        plugin.getLogger().info("Dungeon resumed after reconnect: floor=" + floor
                + ", participants=" + participants.size());
    }
    private boolean inLobby(Location at) {
        return sameWorld(at) && Math.abs(at.getBlockX() - X) <= 11 && Math.abs(at.getBlockZ() - Z) <= 11
                && at.getY() >= LOBBY_Y && at.getY() <= LOBBY_Y + 8;
    }
    private boolean inFloor(Location at, int number) {
        if (!sameWorld(at) || number < 1 || number > maxFloor()) return false;
        int y = Y[number - 1];
        return Math.abs(at.getBlockX() - floorX(number)) < radius(number)
                && Math.abs(at.getBlockZ() - floorZ(number)) < radius(number)
                // Floors 12 and 13 have recessed water/lava one block below the walking surface.
                // A living participant standing in either trench still belongs to this floor.
                && at.getY() >= y && at.getY() <= y + 7;
    }
    private CompanionTravelAccess.HeadCount presentBodies() {
        if (!active || floor < 1 || floor > maxFloor()) return new CompanionTravelAccess.HeadCount(0,0);
        var center=new Location(world(),floorX(floor)+.5,Y[floor-1]+3.5,floorZ(floor)+.5);
        var present=participants.stream().map(ResidentCli::find).filter(p->p!=null && p.isOnline()
            && !p.isDead() && inFloor(p.getLocation(),floor)).map(Player::getUniqueId)
            .collect(java.util.stream.Collectors.toSet());
        return CompanionTravelAccess.countPresent(center,radius(floor),4,participants,present,at->inFloor(at,floor));
    }
    private int floorAt(Location at) {
        for (int n = 1; n <= maxFloor(); n++) if (inFloor(at, n)) return n;
        return 0;
    }
    boolean companionTravelFloor(Location at) {
        return built && !inLobby(at) && floorAt(at) > 0;
    }
    boolean companionTrialArrival(Player player, int stage, Location landing) {
        return isParticipant(player) && pausedAt == 0 && floor == stage && committedCurrentRun()
            && inFloor(player.getLocation(), stage) && inFloor(landing, stage);
    }
    String companionCombatScene(Player player) {
        return companionCombatPosition(player, player.getLocation())
            ? "tower:" + runId + ":" + floor + ":" + floorStartedAt : "";
    }

    boolean companionCombatPosition(Player player, Location position) {
        return active && spawned && !cleared && pausedAt == 0 && committedCurrentRun()
            && validParticipantTarget(player) && inFloor(position, floor);
    }
    boolean enemyOfCompanion(Player player,Entity body,Entity mob) {
        return active && spawned && !cleared && pausedAt==0 && committedCurrentRun() && isParticipant(player)
                && inFloor(player.getLocation(),floor) && inFloor(body.getLocation(),floor)
                && trialMob(mob) && mobs.contains(mob.getUniqueId()) && inFloor(mob.getLocation(),floor);
    }
    boolean companionCombatTarget(Player player, Entity companion, Entity target) {
        return trialMob(target) && mobs.contains(target.getUniqueId())
            && companionCombatPosition(player, companion.getLocation()) && inFloor(target.getLocation(), floor);
    }
    private boolean inBuild(Location at) {
        if (!built || !sameWorld(at)) return false;
        if (at.getY() >= Y[BASE_FLOORS - 1] && at.getY() <= Y[0] + 7
                && Math.abs(at.getBlockX() - X) <= RADIUS && Math.abs(at.getBlockZ() - Z) <= RADIUS) return true;
        if (!expanded) return false;
        for (int number = REST_FLOOR; number <= BOSS_FLOOR; number++)
            if (at.getY() >= Y[number - 1] && at.getY() <= Y[number - 1] + 7
                    && Math.abs(at.getBlockX() - WING_X) <= radius(number)
                    && Math.abs(at.getBlockZ() - WING_Z) <= radius(number)) return true;
        if (challengeBuilt) for (int number = OLD_MAX_FLOOR + 1; number <= FINAL_FLOOR; number++)
            if (at.getY() >= Y[number - 1] && at.getY() <= Y[number - 1] + 7
                    && Math.abs(at.getBlockX() - CHALLENGE_X) <= radius(number)
                    && Math.abs(at.getBlockZ() - WING_Z) <= radius(number)) return true;
        return false;
    }

    ProtectionArea protectionArea(Location at) {
        if (!inBuild(at)) return null;
        if (at.getY() >= Y[BASE_FLOORS - 1] && at.getY() <= Y[0] + 7
                && Math.abs(at.getBlockX() - X) <= RADIUS && Math.abs(at.getBlockZ() - Z) <= RADIUS)
            return ProtectionArea.box("trial_base", "试炼塔基础六层", world(), X - RADIUS, Y[BASE_FLOORS - 1], Z - RADIUS,
                    X + RADIUS, Y[0] + 7, Z + RADIUS);
        for (int n = REST_FLOOR; n <= (challengeBuilt ? FINAL_FLOOR : BOSS_FLOOR); n++) {
            int centerX = n <= BOSS_FLOOR ? WING_X : CHALLENGE_X, r = radius(n);
            ProtectionArea area = ProtectionArea.box("trial_floor_" + n, "试炼塔第" + n + "层", world(),
                    centerX - r, Y[n - 1], WING_Z - r, centerX + r, Y[n - 1] + 7, WING_Z + r);
            if (area.contains(at)) return area;
        }
        return null;
    }
    boolean deniesEdit(Location at) { return inBuild(at); }

    boolean mayUseInteriorContainer(Player player, Location at) {
        if (!active || pausedAt != 0 || !committedCurrentRun() || !isParticipant(player)
                || !inFloor(player.getLocation(), floor) || !inFloor(at, floor)) return false;
        int y = Y[floor - 1], x = at.getBlockX(), z = at.getBlockZ();
        if (at.getBlockY() <= y || at.getBlockY() >= y + 7) return false;
        // The stash and navigation control columns must stay usable throughout a fight.
        return z < chestZ(floor) - 1 || z > chestZ(floor)
                || x != chestX(floor) && x != nextX(floor) && x != leaveX(floor) && x != chestX(floor) + 2;
    }

    boolean mayExtinguishTrialFire(Player caster, Location fire) {
        return built && active && pausedAt == 0 && validParticipantTarget(caster) && inFloor(fire, floor);
    }

    private Location lobbyButton() {
        return new Location(world(), X - 5.5, LOBBY_Y + 2.5, Z - 7.5);
    }

    private boolean onLobbyPlatform(Player player) {
        return player.isOnline() && (inLobby(player.getLocation()) || nearPlatformDesk(player));
    }

    Location gatheringLanding() {
        return new Location(world(), X + .5, LOBBY_Y + 1, Z - 8.5, 90, 0);
    }

    private static boolean isHazardBlock(Material type) {
        return type == Material.LAVA || type == Material.FIRE || type == Material.SOUL_FIRE
                || type == Material.MAGMA_BLOCK || type == Material.CACTUS
                || type == Material.CAMPFIRE || type == Material.SOUL_CAMPFIRE
                || type == Material.SWEET_BERRY_BUSH || type == Material.POWDER_SNOW;
    }

    private static boolean isPassableAir(Material type) {
        return !type.isSolid() && !type.isOccluding() && !isHazardBlock(type)
                && type != Material.WATER && type != Material.LAVA;
    }

    private static boolean isPassableAir(Block block) {
        if (block == null) return false;
        Material type = block.getType();
        if (!isPassableAir(type)) return false;
        try {
            return block.getCollisionShape().getBoundingBoxes().isEmpty();
        } catch (RuntimeException ignored) {
            return true;
        }
    }

    static boolean isSafeStandSpot(Location at) {
        if (at == null || at.getWorld() == null) return false;
        World w = at.getWorld();
        int bx = at.getBlockX(), by = at.getBlockY(), bz = at.getBlockZ();
        w.getChunkAt(bx >> 4, bz >> 4);
        Material below = w.getBlockAt(bx, by - 1, bz).getType();
        if (!below.isSolid() || isHazardBlock(below)) return false;
        return isPassableAir(w.getBlockAt(bx, by, bz))
                && isPassableAir(w.getBlockAt(bx, by + 1, bz));
    }

    Location ensureSafeLocation(Location preferred) {
        if (preferred == null || preferred.getWorld() == null) return safeGatheringLanding();
        if (isSafeStandSpot(preferred)) {
            return new Location(preferred.getWorld(), preferred.getBlockX() + 0.5, preferred.getBlockY(),
                    preferred.getBlockZ() + 0.5, preferred.getYaw(), preferred.getPitch());
        }
        int fl = floorAt(preferred);
        if (fl > 0) return safeFloorLanding(fl, preferred);
        if (inLobby(preferred)) return safeGatheringLanding();
        World w = preferred.getWorld();
        int bx = preferred.getBlockX(), by = preferred.getBlockY(), bz = preferred.getBlockZ();
        for (int dy : new int[]{0, 1, 2, -1, 3}) {
            for (int r = 0; r <= 4; r++) {
                for (int dx = -r; dx <= r; dx++) {
                    for (int dz = -r; dz <= r; dz++) {
                        if (Math.max(Math.abs(dx), Math.abs(dz)) != r) continue;
                        Location cand = new Location(w, bx + dx + 0.5, by + dy, bz + dz + 0.5, preferred.getYaw(), preferred.getPitch());
                        if (isSafeStandSpot(cand)) return cand;
                    }
                }
            }
        }
        return preferred;
    }

    private Location safeGatheringLanding() {
        Location base = gatheringLanding();
        if (isSafeStandSpot(base)) return base;
        World w = world();
        if (w == null) return base;
        for (int dy = 0; dy <= 2; dy++) {
            for (int r = 0; r <= 4; r++) {
                for (int dx = -r; dx <= r; dx++) {
                    for (int dz = -r; dz <= r; dz++) {
                        if (Math.max(Math.abs(dx), Math.abs(dz)) != r) continue;
                        Location cand = new Location(w, base.getBlockX() + dx + 0.5, base.getBlockY() + dy,
                                base.getBlockZ() + dz + 0.5, base.getYaw(), base.getPitch());
                        if (inLobby(cand) && isSafeStandSpot(cand)) return cand;
                    }
                }
            }
        }
        return base;
    }

    private Location safeFloorLanding(int number, Location preferred) {
        Location target = preferred != null && inFloor(preferred, number) ? preferred : center(number);
        if (isSafeStandSpot(target)) {
            return new Location(target.getWorld(), target.getBlockX() + 0.5, target.getBlockY(),
                    target.getBlockZ() + 0.5, target.getYaw(), target.getPitch());
        }
        World w = world();
        if (w == null || number < 1 || number > maxFloor()) return center(number);
        int fx = floorX(number), fz = floorZ(number), fy = Y[number - 1] + 1;
        int maxR = Math.min(8, Math.max(2, radius(number) - 2));
        for (int dy : new int[]{0, 1, 2, -1, 3}) {
            for (int r = 0; r <= maxR; r++) {
                for (int dx = -r; dx <= r; dx++) {
                    for (int dz = -r; dz <= r; dz++) {
                        if (Math.max(Math.abs(dx), Math.abs(dz)) != r) continue;
                        Location cand = new Location(w, fx + dx + 0.5, fy + dy, fz + dz + 0.5, 0, 0);
                        if (inFloor(cand, number) && isSafeStandSpot(cand)) return cand;
                    }
                }
            }
        }
        // Last-resort safeguard: clear an obstructed 3x3 pocket at floor center so players never suffocate.
        Material floorMat = THEMES.get(number - 1).floor();
        for (int dx = -1; dx <= 1; dx++) {
            for (int dz = -1; dz <= 1; dz++) {
                Block support = w.getBlockAt(fx + dx, fy - 1, fz + dz);
                if (!support.getType().isSolid() || isHazardBlock(support.getType())) {
                    support.setType(floorMat, false);
                }
                for (int dy = 0; dy <= 2; dy++) {
                    Block space = w.getBlockAt(fx + dx, fy + dy, fz + dz);
                    if (!isPassableAir(space.getType())) space.setType(Material.AIR, false);
                }
            }
        }
        plugin.getLogger().warning("Repaired obstructed trial floor landing pocket: floor=" + number
                + " center=" + fx + "," + fy + "," + fz);
        return center(number);
    }

    boolean isUnderleveledManual(Player player) {
        if (player == null || !"manual".equals(difficultyMode(player))) return false;
        Difficulty selected = chosenDifficulty(player);
        Difficulty recommended = recommendedDifficulty(player);
        if (selected.ordinal() >= recommended.ordinal()) return false;
        return !(selected == Difficulty.NORMAL && needsFirstHunt(player));
    }

    boolean isGatheringPlatform(Location at) { return inLobby(at); }

    private record Admission(Player player, String reason, String detail, String nextCommand,
                             List<String> missingEquipment, String companion) {
        boolean ready() { return reason.isEmpty(); }
        boolean mayEnter() { return ready() || reason.equals("equipment_missing"); }
    }

    // Freeze the check-in and the absences together. Once the first teleport
    // happens, checking the platform again would report the wrong guests.
    private record PlatformGroup(List<Admission> attendees, Map<UUID,String> pending) {
        Set<UUID> absent() { return pending.keySet(); }
        boolean solo() {
            return TrialAssemblyFeedback.solo(attendees.stream().filter(Admission::mayEnter).count(), attendees.size(), pending.size());
        }
        String warning() {
            return solo() ? "确认后将单人入场，其他队友不会自动加入。" : "";
        }
        String absenceNotice() {
            var names = pending.values().stream().filter(s -> !s.isBlank()).sorted().toList();
            return "还有 " + pending.size() + " 位队友未在平台报到" + (names.isEmpty() ? "" : "（" + String.join("、", names) + "）")
                + "。" + warning() + "可以等队友到台内再开场。";
        }
    }
    private record MemberCheck(UUID id, String reason, List<String> missing) {}
    private record EntryOffer(UUID token, long until, UUID world, int floor, String difficulty, List<MemberCheck> members, Set<UUID> absent) {}
    private final Map<UUID, EntryOffer> entryOffers = new HashMap<>();
    private static final long ENTRY_REVIEW_MS = 45_000;

    private static String entryCommand(int floor) { return "/mycli arena " + (floor == REST_FLOOR ? "rest" : "start"); }
    private static List<MemberCheck> memberChecks(PlatformGroup assembly) {
        return assembly.attendees().stream().map(a -> new MemberCheck(a.player().getUniqueId(), a.reason(), a.missingEquipment())).toList();
    }
    private EntryOffer currentOffer(Player starter, int targetFloor, PlatformGroup assembly) {
        EntryOffer offer = entryOffers.get(starter.getUniqueId());
        return offer != null && offer.until() > System.currentTimeMillis() && offer.floor() == targetFloor
            && offer.world().equals(starter.getWorld().getUID()) && offer.difficulty().equals(entryDifficulty(starter, assembly).id)
            && offer.absent().equals(assembly.absent()) && offer.members().equals(memberChecks(assembly)) ? offer : null;
    }
    String menuOffer(Player player) {
        if (active || !onLobbyPlatform(player)) return null;
        var assembly = platformAssembly(player);
        EntryOffer offer = currentOffer(player, scheduledFirstFloor(player, assembly), assembly);
        return offer == null ? null : offer.token().toString();
    }

    // A preview has no game effects. Confirmation rechecks the whole party on the server thread.
    private List<Player> reviewEntry(Player starter, PlatformGroup assembly, int targetFloor, String confirmation) {
        entryOffers.values().removeIf(o -> o.until() <= System.currentTimeMillis());
        var self = assembly.attendees().stream().filter(a -> a.player().getUniqueId().equals(starter.getUniqueId())).findFirst();
        if (self.isEmpty() || !self.get().mayEnter()) {
            entryOffers.remove(starter.getUniqueId());
            reportAssembly(starter, self.isEmpty() ? new PlatformGroup(List.of(admission(starter)), Map.of()) : assembly, false, targetFloor, false);
            return List.of();
        }
        boolean issues = !assembly.absent().isEmpty() || assembly.attendees().stream().anyMatch(a -> !a.ready());
        Difficulty planned = entryDifficulty(starter, assembly);
        Difficulty recommended = recommendedDifficulty(starter);
        boolean underleveledManual = "manual".equals(difficultyMode(starter))
                && planned.ordinal() < recommended.ordinal()
                && !(targetFloor == 1 && planned == Difficulty.NORMAL && needsFirstHunt(starter));
        EntryOffer offer = currentOffer(starter, targetFloor, assembly);
        boolean accepted = confirmation != null && offer != null &&
            (confirmation.isEmpty() || offer.token().toString().equals(confirmation));
        if (!accepted && (issues || underleveledManual || confirmation != null)) {
            if (offer == null) {
                offer = new EntryOffer(UUID.randomUUID(), System.currentTimeMillis() + ENTRY_REVIEW_MS,
                    starter.getWorld().getUID(), targetFloor, planned.id, memberChecks(assembly), assembly.absent());
                entryOffers.put(starter.getUniqueId(), offer);
                if (confirmation == null) notifyAbsent(starter, offer);
            }
            var receipt = assemblyReceipt(assembly, "confirmation_required", false, targetFloor);
            addOffer(receipt, offer);
            String command = receipt.get("nextCommand").getAsString();
            if (underleveledManual) {
                boolean intro = lowTrialExperience(starter.getUniqueId());
                RewardScale scale = RewardScale.forRun(recommended, planned, intro);
                int estPercent = scale.gap() >= 2 ? 0 : scale.percent();
                String recommendedCmd = entryCommand(targetFloor) + " recommended";
                receipt.addProperty("difficultyMismatch", true);
                receipt.addProperty("selectedDifficulty", planned.id);
                receipt.addProperty("recommendedDifficulty", recommended.id);
                receipt.addProperty("estimatedRewardPercent", estPercent);
                receipt.addProperty("recommendedStartCommand", recommendedCmd);
                starter.sendMessage("§e[难度提示] 你当前手动选择了「" + planned.label + "」难度，低于你的推荐难度「"
                        + recommended.label + "」（本档重复收益 " + estPercent + "%；推荐档可享 100% 奖励与完整装备池）。");
                starter.sendMessage("§a一键切回推荐难度并开场：" + recommendedCmd + "  （或在难度菜单点星标按钮）");
            }
            starter.sendMessage("§e[试炼集结] 尚未传送。请核对" + planned.label + "难度第" + targetFloor + "层的入场名单：");
            if (!assembly.absent().isEmpty()) starter.sendMessage("§e[试炼集结] " + assembly.absenceNotice());
            else if (assembly.solo()) starter.sendMessage("§e[试炼集结] " + assembly.warning());
            starter.sendMessage("§7[试炼集结] " + TrialAssemblyFeedback.RULE);
            for (Admission entry : assembly.attendees()) {
                String message = "[试炼集结] " + entry.player().getName() + "：" + (entry.ready() ? "准备就绪"
                    : entry.detail() + (entry.mayEnter() ? "；确认后可带缺装入场" : "；确认后仍留在原地"));
                starter.sendMessage(message + "。伙伴：" + TrialAssemblyFeedback.companion(entry.companion()).get("detail").getAsString());
                if (!entry.ready() && !entry.player().getUniqueId().equals(starter.getUniqueId())) entry.player().sendMessage(message);
            }
            starter.sendMessage("§e请在 45 秒内点菜单的「确认入场」，或输入 " + command + "。也可以先去补给。");
            starter.sendMessage("MC_TRIAL_ASSEMBLY " + receipt);
            return List.of();
        }
        entryOffers.clear();
        return assembly.attendees().stream().filter(Admission::mayEnter).map(Admission::player).toList();
    }
    private static void addOffer(com.google.gson.JsonObject receipt, EntryOffer offer) {
        receipt.addProperty("requiresConfirmation", true);
        receipt.addProperty("confirmationId", offer.token().toString());
        receipt.addProperty("expiresAt", offer.until());
        receipt.addProperty("nextCommand", entryCommand(offer.floor()) + " confirm " + offer.token());
    }

    private Admission admission(Player player) {
        String reason = "", detail = "", next = "/mycli arena status";
        List<String> missing = List.of();
        if (!player.isOnline() || player.isDead() || plugin.isDowned(player)) {
            reason = "actor_unavailable"; detail = "离线、死亡或倒地，需先恢复行动"; next = "/mycli status";
        } else if (plugin.isObserver(player) || player.hasMetadata("NPC")
                || !Set.of(GameMode.SURVIVAL, GameMode.ADVENTURE).contains(player.getGameMode())) {
            reason = "actor_unavailable"; detail = "需要本人存活的生存／冒险角色，观战与创造模式不能参赛"; next = "/mycli status";
        } else if (plugin.pvpParticipant(player)) {
            reason = "other_activity"; detail = "仍在 PvP 竞技场，需先正常结束或退出"; next = "/mycli status";
        } else if (plugin.siteDungeons() != null && plugin.siteDungeons().isParticipant(player)) {
            reason = "other_activity"; detail = "仍在遗迹场次，需先正常结束或退出"; next = "/mycli dungeon status";
        } else {
            missing = List.copyOf(DungeonLoadout.missing(player));
            if (!missing.isEmpty()) {
                reason = "equipment_missing"; detail = "缺少：" + String.join("、", missing);
                next = DungeonLoadoutRules.SUPPLIES;
            }
        }
        String companion = reason.isEmpty() || reason.equals("equipment_missing")
            ? CompanionTravelAccess.previewTrialCompanion(player) : "owner_unavailable";
        return new Admission(player, reason, detail, next, missing, companion);
    }

    // Accepted party members still have to gather on the platform. Physical
    // companions enter via their admitted partner's existing owner-bound transfer.
    private PlatformGroup platformAssembly(Player starter) {
        var party = plugin.nativeRpg().selected() ? plugin.nativeRpg().party(starter) : null;
        Set<UUID> allowed = TrialGuide.acceptedParty(starter.getUniqueId(), party);
        var checkedIn = ResidentCli.online().stream().filter(this::onLobbyPlatform)
            .filter(p -> allowed.contains(p.getUniqueId()) && !plugin.isObserver(p)
                    && !p.hasMetadata("NPC") && p.getGameMode() != GameMode.SPECTATOR)
            .filter(p -> p.getUniqueId().equals(starter.getUniqueId()) || plugin.trialRescue()==null
                    || !plugin.trialRescue().accompanying(p,Set.of(starter.getUniqueId())))
            .sorted(java.util.Comparator.comparing(Player::getName)).map(this::admission).toList();
        Map<UUID,String> pending = new HashMap<>();
        for (UUID id : TrialGuide.absent(starter.getUniqueId(), allowed,
                checkedIn.stream().map(a -> a.player().getUniqueId()).toList())) {
            Player p = availableTeammate(starter, id);
            pending.put(id, p == null ? "" : p.getName());
        }
        return new PlatformGroup(checkedIn, Map.copyOf(pending));
    }

    private final TrialAssemblyFeedback.Reminders gatheringReminders = new TrialAssemblyFeedback.Reminders();

    // Do not distinguish hidden players from offline ones, or disclose remote locations.
    private Player availableTeammate(Player starter, UUID id) {
        Player p = ResidentCli.find(id);
        if (p == null || !p.isOnline() || p.isDead() || p.hasMetadata("NPC") || plugin.isObserver(p)
                || p.getGameMode() == GameMode.SPECTATOR || onLobbyPlatform(p)) return null;
        Entity member = ResidentCli.actual(p), sender = ResidentCli.actual(starter);
        if (member == null || sender == null || member instanceof LivingEntity m && m.isInvisible()
                || sender instanceof LivingEntity s && s.isInvisible()) return null;
        return starter.canSee(member) && p.canSee(sender) ? p : null;
    }

    private boolean stillTeammates(Player member, UUID starter) {
        return plugin.nativeRpg().selected() && TrialGuide.acceptedParty(member.getUniqueId(),
            plugin.nativeRpg().party(member)).contains(starter);
    }

    private void notifyAbsent(Player starter, EntryOffer offer) {
        if (!onLobbyPlatform(starter)) return;
        long now = System.currentTimeMillis();
        for (UUID id : offer.absent()) {
            Player p = availableTeammate(starter, id);
            if (p == null || !stillTeammates(p, starter.getUniqueId()) || plugin.isDowned(p)
                    || plugin.pvpParticipant(p) || plugin.siteDungeons() != null && plugin.siteDungeons().isParticipant(p)
                    || !gatheringReminders.reserve(id, now, offer.until())) continue;
            p.sendMessage("§b[试炼集结] " + TrialAssemblyFeedback.NOTICE);
            p.sendMessage("MC_PARTY_EVENT " + TrialAssemblyFeedback.reminder(offer.until()));
        }
    }

    // Hosted actors can pull their own pending call through the normal arena status query.
    private com.google.gson.JsonObject pendingAssembly(Player actor) {
        if (active || onLobbyPlatform(actor)) return null;
        long now = System.currentTimeMillis();
        for (var row : entryOffers.entrySet()) {
            EntryOffer offer = row.getValue();
            if (offer.until() <= now || !offer.absent().contains(actor.getUniqueId())) continue;
            Player starter = ResidentCli.find(row.getKey());
            if (starter != null && starter.isOnline() && !starter.isDead() && onLobbyPlatform(starter)
                    && availableTeammate(starter, actor.getUniqueId()) != null && stillTeammates(actor, row.getKey())
                    && stillTeammates(starter, actor.getUniqueId())
                    && currentOffer(starter, offer.floor(), platformAssembly(starter)) == offer)
                return TrialAssemblyFeedback.reminder(offer.until());
        }
        return null;
    }

    private boolean needsFirstHunt(Player starter) {
        var life = plugin.worldLife();
        var stage = life == null || life.story() == null ? null : life.story().currentStage(starter);
        return stage != null && stage.kind() == RpgStoryRules.Kind.KILL_HOSTILE && stage.id().equals("first_hunt");
    }

    private int scheduledFirstFloor(Player starter, PlatformGroup assembly) {
        if (entryDifficulty(starter, assembly) != Difficulty.NORMAL) return 1;
        List<Player> entrants = assembly.attendees().stream().filter(Admission::mayEnter).map(Admission::player).toList();
        return !entrants.isEmpty() && entrants.stream().anyMatch(p -> p.getUniqueId().equals(starter.getUniqueId()))
                && entrants.stream().allMatch(this::mayContinueFirstHunt) ? 2 : 1;
    }

    private boolean mayContinueFirstHunt(Player player) {
        var config = plugin.getConfig();
        UUID id = player.getUniqueId();
        var life = plugin.worldLife();
        var story = life == null ? null : life.story();
        boolean firstChapter = story != null && story.isCompleted(player, "act1_first_flame");
        boolean established = clearedMilestone(player) > 0 || (story != null && story.isCompleted(player, "act2_city_oath"));
        boolean firstFloor = config.contains(DAILY_CLAIMS + id + ".1");
        boolean secondFloor = config.contains(DAILY_CLAIMS + id + ".2");
        boolean explicitPractice = config.contains(PRACTICE_CLEAR + id)
                || "practice_completed".equals(config.getString(OWN_OUTCOME + id + ".outcome"));
        return TrialGuide.firstHuntContinuation(needsFirstHunt(player), firstChapter, established,
                firstFloor, secondFloor, explicitPractice);
    }

    private long entryCooldown(Player starter, long now) {
        long practiceRetryAt = plugin.getConfig().getLong(OWN_OUTCOME + starter.getUniqueId() + ".practiceRetryAt", 0L);
        return TrialGuide.entryCooldown(now, lastRun + COOLDOWN_MS, practiceRetryAt);
    }

    boolean isOnboardingPractice() {
        return active && floor == 1 && onboardingPractice;
    }

    private com.google.gson.JsonObject assemblyReceipt(PlatformGroup assembly, String phase, boolean started, int targetFloor) {
        var out = new com.google.gson.JsonObject();
        out.addProperty("schemaVersion", 1); out.addProperty("phase", phase);
        out.addProperty("groupRule", TrialGuide.GROUP_RULE); out.addProperty("runStarted", started);
        out.addProperty("absentCount", assembly.absent().size());
        out.add("absentMembers", TrialAssemblyFeedback.absentees(assembly.pending()));
        out.addProperty("companionRule", TrialAssemblyFeedback.RULE);
        if (!started && !phase.equals("blocked") && !phase.equals("result")) {
            out.addProperty("wouldEnterAlone", assembly.solo());
            if (assembly.solo()) out.addProperty("soloWarning", assembly.warning());
        }
        out.addProperty("registeredCount", assembly.attendees().size() + assembly.absent().size());
        if (!assembly.absent().isEmpty()) {
            out.addProperty("absenceReason", "party_member_not_checked_in");
            if (!started) out.addProperty("absenceHint", assembly.absenceNotice());
        }
        if (started) out.addProperty("onboardingPractice", isOnboardingPractice());
        out.addProperty("targetFloor", targetFloor); out.addProperty("world", world() == null ? "unknown" : world().getName());
        out.add("bounds", new com.google.gson.Gson().toJsonTree(Map.of("min", List.of(X-11, LOBBY_Y, Z-11),
            "maxBlock", List.of(X+11, LOBBY_Y+8, Z+11))));
        var rows = new com.google.gson.JsonArray(); int ready = 0, admissible = 0, entered = 0;
        for (Admission entry : assembly.attendees()) {
            Player p = entry.player();
            boolean arrived = started && participants.contains(p.getUniqueId()) && inFloor(p.getLocation(), targetFloor);
            boolean reportingTransfer = phase.equals("result") && entry.mayEnter();
            String status = arrived ? "entered" : reportingTransfer ? "transfer_failed" : !entry.mayEnter() ? "rejected"
                : !entry.ready() ? "equipment_warning" : phase.equals("blocked") ? "not_started" : "ready";
            var row = new com.google.gson.JsonObject();
            row.addProperty("name", p.getName()); row.addProperty("uuid", p.getUniqueId().toString());
            row.addProperty("status", status); row.addProperty("reason", arrived ? "" : status.equals("transfer_failed") ? "teleport_failed" : entry.reason());
            if (!entry.missingEquipment().isEmpty()) row.addProperty("warningReason", "equipment_missing");
            row.addProperty("canEnterOnConfirmation", entry.mayEnter());
            row.add("companion", TrialAssemblyFeedback.companion(entry.companion()));
            row.addProperty("detail", status.equals("transfer_failed") ? "传送未成功，未加入本场；请核对落点与传送拦截" : entry.detail());
            row.addProperty("nextCommand", entry.nextCommand());
            row.add("missingEquipment", new com.google.gson.Gson().toJsonTree(entry.missingEquipment())); rows.add(row);
            if (entry.ready()) ready++; if (entry.mayEnter()) admissible++; if (arrived) entered++;
        }
        out.add("members", rows); out.addProperty("eligibleCount", started ? admissible : ready);
        out.addProperty("fullyReadyCount", ready); out.addProperty("admissibleOnConfirmationCount", admissible);
        out.addProperty("enteredCount", entered);
        return out;
    }

    String[] assemblyMenuLore(Player viewer) {
        List<String> lines = new ArrayList<>(List.of("发起人与已接受组队的队友须在围墙内集合", "装备不齐可二次确认入场；观战角色不参赛"));
        var assembly = platformAssembly(viewer);
        if (onLobbyPlatform(viewer)) lines.add("本队从第 " + scheduledFirstFloor(viewer, assembly) + " 层开场");
        if (onLobbyPlatform(viewer) && !assembly.absent().isEmpty()) lines.add("§e" + assembly.absenceNotice());
        else if (onLobbyPlatform(viewer) && assembly.solo()) lines.add("§e" + assembly.warning());
        for (Admission entry : assembly.attendees().stream().limit(8).toList())
            lines.add(entry.player().getName() + "：" + (entry.ready() ? "已就绪" : entry.detail()) + "。伙伴："
                + TrialAssemblyFeedback.companion(entry.companion()).get("detail").getAsString());
        if (assembly.attendees().size() > 8) lines.add("其余 " + (assembly.attendees().size()-8) + " 人见 /mycli arena status --json");
        if (!onLobbyPlatform(viewer)) lines.add("请先进入围墙内集合平台或站在管理员「祁岳」旁；桥上不计入队伍");
        lines.add("点击时重新检查；全队采用你选定的难度");
        return lines.toArray(String[]::new);
    }

    private void reportAssembly(Player starter, PlatformGroup assembly, boolean started, int targetFloor, boolean attempted) {
        var receipt = assemblyReceipt(assembly, attempted ? "result" : "blocked", started, targetFloor);
        starter.sendMessage("§6[试炼集结] " + (started ? "已入场 " + receipt.get("enteredCount").getAsInt() + " 人，从第 " + targetFloor + " 层开场。" : "本场未启动。")
            + "仅发起人与平台上的已组队队友入场。伙伴随行以前置授权及实际到场为准。");
        for (var element : receipt.getAsJsonArray("members")) {
            var row = element.getAsJsonObject(); String status = row.get("status").getAsString();
            String result = status.equals("entered") ? "已入场" : status.equals("not_started") ? "已就绪，本场未启动"
                : row.get("detail").getAsString() + "。下一步：" + row.get("nextCommand").getAsString();
            String message = (status.equals("entered") ? "§a" : "§e") + "[试炼集结] " + row.get("name").getAsString() + "：" + result;
            starter.sendMessage(message);
            Player p = ResidentCli.find(UUID.fromString(row.get("uuid").getAsString()));
            if (p != null && !p.equals(starter) && (status.equals("rejected") || status.equals("transfer_failed"))) p.sendMessage(message);
        }
        starter.sendMessage("MC_TRIAL_ASSEMBLY " + receipt);
        plugin.getLogger().info("Trial assembly " + starter.getName() + " " + receipt);
    }

    private void enrollPlayersOnCurrentFloor() {
        if (!active) return;
        List<Player> joined = new ArrayList<>();
        List<UUID> newlyRated = new ArrayList<>();
        for (Player player : ResidentCli.online()) {
            if (player.isDead() || (player.getGameMode() != GameMode.SURVIVAL
                    && player.getGameMode() != GameMode.ADVENTURE)
                    || plugin.isObserver(player) || !inFloor(player.getLocation(), floor)
                    || plugin.pvpParticipant(player)
                    || (plugin.siteDungeons() != null && plugin.siteDungeons().isParticipant(player))
                    || participants.contains(player.getUniqueId())
                    || (plugin.trialRescue()!=null&&plugin.trialRescue().accompanying(player,participants))
                    || plugin.getConfig().getBoolean(OWN_OUTCOME + player.getUniqueId() + ".returnPending", false)) continue;
            if (!DungeonLoadout.missing(player).isEmpty()) {
                long now = System.currentTimeMillis();
                UUID id = player.getUniqueId();
                if (now - gearWarningAt.getOrDefault(id, 0L) >= 10_000) {
                    gearWarningAt.put(id, now);
                    DungeonLoadout.ready(player);
                }
                continue;
            }
            participants.add(player.getUniqueId());
            if (snapshotRewardExperience(player))
                newlyRated.add(player.getUniqueId());
            gearWarningAt.remove(player.getUniqueId());
            joined.add(player);
        }
        if (joined.isEmpty()) return;
        try { persistRun(); } catch (RuntimeException failure) {
            joined.forEach(p -> participants.remove(p.getUniqueId()));
            newlyRated.forEach(this::forgetRewardExperience);
            throw failure;
        }
        for (Player player : joined) {
            discardDefeatFromEarlierRun(player);
            player.sendMessage(ChatColor.GREEN + "你已加入第 " + floor + " 层试炼队伍；本层清怪后会随队自动进入下一层。"
                    + (cleared ? "本层奖励已结算，从下一层开始获得奖励。" : "本层通关后可领取个人奖励。"));
            player.sendMessage("MC_DUNGEON_JOIN floor=" + floor + " participant=true"
                    + " rewardThisFloor=" + !cleared + " nextFloorTogether=true" + attribution(player));
            plugin.getLogger().info("Dungeon player joined from current floor: floor=" + floor
                    + ", player=" + player.getName() + ", uuid=" + player.getUniqueId()
                    + ", rewardThisFloor=" + !cleared);
        }
    }

    com.google.gson.JsonObject guidance(Player player){
        double mana=-1;
        if(plugin.nativeRpg().selected()){
            var value=plugin.nativeRpg().mana(player);
            if(value.isJsonObject()&&value.getAsJsonObject().has("current"))mana=value.getAsJsonObject().get("current").getAsDouble();
        }else{
            var user=dev.aurelium.auraskills.api.AuraSkillsApi.get().getUser(player.getUniqueId());
            if(user!=null&&user.isLoaded())mana=user.getMana();
        }
        int remaining=0;for(UUID id:mobs){Entity e=Bukkit.getEntity(id);if(e instanceof LivingEntity living&&e.isValid()&&!living.isDead())remaining++;}
        long cooldown = active ? 0 : entryCooldown(player, System.currentTimeMillis());
        var facts=new TrialGuide.Facts(built,isParticipant(player),active,pausedAt>0,spawned,cleared,floor,floorAt(player.getLocation()),
            remaining,maxFloor(),plugin.isObserver(player),plugin.nativeRpgMayAct(player),plugin.isDowned(player),plugin.pvpParticipant(player)
            ||plugin.siteDungeons()!=null&&plugin.siteDungeons().isParticipant(player),world()!=null&&onLobbyPlatform(player),mana,cooldown,DungeonLoadout.missing(player));
        var roster = onLobbyPlatform(player) ? platformAssembly(player) : null;
        int targetFloor = roster == null ? 1 : scheduledFirstFloor(player, roster);
        var out=new com.google.gson.Gson().toJsonTree(TrialGuide.next(facts,isOnboardingPractice(),targetFloor)).getAsJsonObject();
        Location at = player.getLocation();
        boolean onEntranceBridge=sameWorld(at) && Math.abs(at.getBlockX()-X)<=2 && at.getBlockZ()>=Z-23 && at.getBlockZ()<=Z-12
                && at.getY()>=LOBBY_Y && at.getY()<=LOBBY_Y+5;
        var gathering = pendingAssembly(player);
        if (gathering != null) out.add("assemblyReminder", gathering);
        if(onEntranceBridge)out.add("walkTarget",JSON.toJsonTree(Map.of("world","world","x",X,"y",LOBBY_Y+1,"z",Z-9)));
        if (onEntranceBridge && Set.of("reach_trial_entrance", "travel_mana_required", "mana_unknown").contains(out.get("reason").getAsString())) {
            out.addProperty("reason", "enter_gathering_platform");
            out.addProperty("nextAction", "已到入口桥，不用再次传送。沿桥直走穿过宽门洞，到围墙内集合平台（主世界 world -590,91,-314），再点开始或 /mycli arena start；路人不会自动入队");
            out.addProperty("nextCommand", TrialGuide.STATUS);
            out.addProperty("requiresWorldAction", true);
        }
        out.addProperty("schemaVersion", TRIAL_SCHEMA_VERSION);
        boolean participant = isParticipant(player);
        out.addProperty("activityType","trial_tower");out.addProperty("participant",participant);out.addProperty("active",active);
        out.addProperty("recipient", player.getName());
        out.addProperty("lifecycle", participant ? "active" : "none");
        if (participant && committedCurrentRun()) {
            out.addProperty("run", runId);
            out.addProperty("revision", runRevision);
            out.addProperty("runDifficulty", difficulty.id);
            out.addProperty("challengeTier", challengeTier);
            var count=presentBodies();
            out.addProperty("presentCount",count.total());
            out.addProperty("presentPlayers",count.players());
            CompanionFields.present(out,count.maids());
            TrialChallenge.Tactic tactic = currentTactic();
            if (tactic != TrialChallenge.Tactic.NONE) {
                out.add("tacticalObjective", JSON.toJsonTree(Map.of("type", tactic.name().toLowerCase(Locale.ROOT),
                        "targetUuid", tacticalTarget.toString(), "name", tactic.name, "hint", tactic.hint)));
            }
            if(enemyMoves){var moves=plugin.dungeonEnemyMoves().hazards(player);if(!moves.isEmpty())out.add("enemyMoves",JSON.toJsonTree(moves));}
        }
        var outcome = ownOutcome(player);
        if (outcome != null) out.add("lastOutcome", outcome);
        if (!participant && outcome != null && outcome.has("returnPending")
                && outcome.get("returnPending").getAsBoolean() && floorAt(player.getLocation()) > 0) {
            out.addProperty("reason", "return_pending");
            out.addProperty("nextAction", "本场已结束，正在自动返回入口；若长时间未到达，请联系服主检查落点，不要重新开场");
            out.addProperty("nextCommand", "/mycli arena leave");
            out.addProperty("canStart", false);
        }
        out.addProperty("floor",active?floor:0);out.addProperty("selfFloor",floorAt(player.getLocation()));out.addProperty("maxFloor",maxFloor());
        out.addProperty("remainingMobs",remaining);out.addProperty("selectedDifficulty",chosenDifficulty(player).id);
        out.addProperty("recommendedDifficulty",recommendedDifficulty(player).id);
        out.addProperty("difficultyMode",difficultyMode(player));
        if (participant && cleared && floor < maxFloor() && advanceAt > System.currentTimeMillis()) {
            out.addProperty("intermission", true);
            out.addProperty("nextFloor", floor + 1);
            out.addProperty("advanceAtMs", advanceAt);
            out.addProperty("waitSeconds", Math.max(0, (advanceAt - System.currentTimeMillis() + 999) / 1000));
        }
        out.addProperty("world",world()==null?"unknown":world().getName());
        if(world()!=null){out.addProperty("worldKey",world().getKey().toString());out.addProperty("worldUuid",world().getUID().toString());}
        out.add("entrance",new com.google.gson.Gson().toJsonTree(Map.of("x",-596,"y",92,"z",-313)));
        if (roster != null) {
            var receipt = assemblyReceipt(roster, "preview", false, targetFloor);
            receipt.addProperty("difficulty", entryDifficulty(player, roster).id);
            var offer = currentOffer(player, targetFloor, roster);
            if (!active && !roster.absent().isEmpty()) out.addProperty("partyWarning", roster.absenceNotice());
            if (!active && offer != null) {
                addOffer(receipt, offer);
                out.addProperty("nextCommand", receipt.get("nextCommand").getAsString());
                out.addProperty("nextAction", !roster.absent().isEmpty() ? roster.absenceNotice()
                        : roster.solo() ? roster.warning() : "核对点名名单，确认后缺装队员可一起进入第 " + targetFloor + " 层。");
            }
            out.add("assembly", receipt);
        }
        return out;
    }
    private void showGuidance(Player player){var guide=guidance(player);player.sendMessage("§e[试炼下一步] "+guide.get("nextAction").getAsString()+"。命令："+guide.get("nextCommand").getAsString());}

    private com.google.gson.JsonObject outing(Player p,boolean stash) {
        var out=new com.google.gson.JsonObject();
        if(!p.isOnline() || p.isDead() || p.getGameMode()!=org.bukkit.GameMode.SURVIVAL || plugin.isObserver(p)
                || plugin.isDowned(p) || isParticipant(p) || plugin.pvpParticipant(p)
                || plugin.siteDungeons()==null || plugin.siteDungeons().isParticipant(p))return out;
        UUID id=p.getUniqueId();
        long now=System.currentTimeMillis();
        var party=plugin.nativeRpg().selected()?plugin.nativeRpg().party(p):null;
        var pending=party==null?null:party.get("pendingInvite");
        if(pending!=null && pending.isJsonObject() && pending.getAsJsonObject().has("inviterUuid")
                && pending.getAsJsonObject().has("expiresInSeconds")){
            var invite=pending.getAsJsonObject();
            long remaining=invite.get("expiresInSeconds").getAsLong();
            String inviter=invite.get("inviterUuid").getAsString();
            var previous=stashInviteShown.get(id);
            long expires=now+remaining*1000;
            boolean newInvite=previous==null || !inviter.equals(previous.inviter()) || Math.abs(expires-previous.expiresAt())>2000;
            if(remaining>0 && (!stash || newInvite)){
                out.add("partyInvite",invite.deepCopy());
                if(stash)stashInviteShown.put(id,new SeenInvite(inviter,expires));
            }
        }else if(stash)stashInviteShown.remove(id);
        if(onLobbyPlatform(p) && (!stash || now-stashOutingAt.getOrDefault(id,0L)>=300_000)){
            var ruin=plugin.siteDungeons().lobbyOuting(p);
            if(!ruin.isEmpty()){
                out.add("ruin",JSON.toJsonTree(ruin));
                if(stash)stashOutingAt.put(id,now);
            }
        }
        return out;
    }

    private void showOuting(Player player,com.google.gson.JsonObject options){
        if(options.isEmpty())return;
        if(plugin.isRegisteredAgent(player)){
            player.sendMessage("MC_ADVENTURE_OPTIONS "+options);
            return;
        }
        if(options.has("partyInvite")){
            var invite=options.getAsJsonObject("partyInvite");
            player.sendMessage("§b[组队] "+invite.get("inviter").getAsString()+" 邀请你同行，剩余 "+invite.get("expiresInSeconds").getAsLong()+" 秒；接受 "+invite.get("acceptCommand").getAsString()+"，拒绝 "+invite.get("declineCommand").getAsString());
        }
        if(options.has("ruin")){
            var ruin=options.getAsJsonObject("ruin");
            var link=net.kyori.adventure.text.Component.text("[查看路线]",net.kyori.adventure.text.format.NamedTextColor.YELLOW)
                .clickEvent(net.kyori.adventure.text.event.ClickEvent.runCommand(ruin.get("infoCommand").getAsString()));
            player.sendMessage(net.kyori.adventure.text.Component.text("[遗迹远征] "+ruin.get("name").getAsString()
                +" · 建议Lv."+ruin.get("recommendedLevel").getAsInt()+" · "+ruin.get("tactic").getAsString()+" ")
                .append(link));
        }
    }
    void command(Player player, String[] args) {
        String sub = args.length > 1 ? args[1].toLowerCase(Locale.ROOT) : "status";
        if(Set.of("next","leave").contains(sub)&&args.length!=2){player.sendMessage("§e[invalid_argument] 本次未执行；用法：/mycli arena "+sub+"。查询：/mycli arena status");return;}
        if(sub.equals("status")||sub.equals("entrance")){
            if(java.util.Arrays.stream(args).skip(2).anyMatch(a->!Set.of("--json","--verbose").contains(a))){player.sendMessage("§e[invalid_argument] 此查询只接受 --json 或 --verbose；未执行。命令：/mycli arena "+sub);return;}
        }
        if(sub.equals("status")&&!java.util.Arrays.asList(args).contains("--json")&&!java.util.Arrays.asList(args).contains("--verbose")){
            var guide=guidance(player);
            if(isParticipant(player)&&isOnboardingPractice())
                player.sendMessage("§6[试炼塔] 本人正在进行首战练习。清层后自动返回入口，奖励到个人箱。详情可用 --json 或 --verbose。");
            else
                player.sendMessage("§6[试炼塔] "+(isParticipant(player)?"本人参赛中，第"+floor+"/"+maxFloor()+"层":active?"本人未参赛；已有队伍挑战":guide.get("startDescription").getAsString())+"。清层自动下楼，全部通关自动返回入口，奖励到个人箱。详情可用 --json 或 --verbose。");
            if(guide.has("presentCount"))player.sendMessage("§7本层在场 "+guide.get("presentCount").getAsInt()
                +" 位，其中伙伴 "+guide.get("presentCompanions").getAsInt()+" 位。");
            showGuidance(player);showOuting(player,outing(player,false));return;
        }
        switch (sub) {
            case "status" -> {
                var guide = guidance(player);
                var options=outing(player,false);
                if(!options.isEmpty())guide.add("outing",options);
                player.sendMessage("MC_TRIAL_STATE "+guide);
                boolean participant = active && participants.contains(player.getUniqueId());
                int selfFloor = floorAt(player.getLocation());
                int remaining = 0, missing = 0, outside = 0;
                if (active && spawned && !cleared) for (UUID id : mobs) {
                    Entity entity = Bukkit.getEntity(id);
                    if (!(entity instanceof LivingEntity living) || !entity.isValid() || living.isDead()) missing++;
                    else {
                        remaining++;
                        if (!inFloor(entity.getLocation(), floor)) outside++;
                    }
                }
                String anomaly = !active ? "none" : participant && selfFloor != floor
                        ? "participant_outside_floor" : outside > 0 ? "mob_outside_floor"
                        : missing > 0 ? "missing_mob_entity" : "none";
                String searchAdvice = !active ? "stop_no_active_run" : !participant ? "not_participating"
                        : selfFloor != floor ? "return_to_floor" : cleared ? "wait_next_floor"
                        : pausedAt > 0 ? "wait_reconnect" : !spawned ? "wait_spawn"
                        : remaining == 0 ? "wait_clear" : "search_remaining_mobs";
                String globalState = !active ? "idle" : pausedAt > 0 ? "waiting_reconnect"
                        : cleared ? "cleared" : spawned ? "fighting" : "preparing";
                String globalDescription = !active ? guide.get("startDescription").getAsString() : "第 " + floor + "/" + maxFloor()
                        + " 层 · " + THEMES.get(floor - 1).name()
                        + (pausedAt > 0 ? "，队伍暂离，等待重连"
                            : cleared ? "，约 " + Math.max(0, (advanceAt - System.currentTimeMillis() + 999) / 1000)
                                + " 秒后自动下楼" : spawned ? "，战斗中" : "，准备刷怪");
                player.sendMessage(ChatColor.GOLD + "本人试炼：" + (participant ? "参赛中" : "未参赛")
                        + "；全服试炼：" + globalDescription + (active ? "〔" + difficulty.label + "〕" : "") + "。"
                        + (participant ? "奖励存进你的个人箱子，不自动进入背包。" : "只有参赛者获得本轮奖励。")
                        + (!active ? "本人下一步：" + guide.get("nextAction").getAsString() + "。建议命令：" + guide.get("nextCommand").getAsString() + "。"
                            : participant && spawned && !cleared ? "本层剩余 " + remaining + " 只怪物。" : ""));
                player.sendMessage("MC_DUNGEON status participant=" + participant
                        + " selfState=" + (participant ? "participating" : "not_participating")
                        + " globalActive=" + active + " globalState=" + globalState
                        + " startAvailability=" + guide.get("startAvailability").getAsString()
                        + " canStart=" + guide.get("canStart").getAsBoolean()
                        + " activityType=trial_tower activityLabel=试炼塔"
                        + " globalDifficulty=" + (active ? difficulty.id : "none")
                        + " challengeTier=" + (active ? challengeTier : 0)
                        + " selectedDifficulty=" + chosenDifficulty(player).id
                        + " difficultyMode=" + difficultyMode(player)
                        + " recommendedDifficulty=" + recommendedDifficulty(player).id
                        + " adventurerRank=" + plugin.adventurerRank(player)
                        + " globalFloor=" + (active ? floor : 0) + " maxFloor=" + maxFloor()
                        + " selfFloor=" + selfFloor + " remainingMobs=" + remaining
                        + " trackedMobs=" + (active && spawned && !cleared ? mobs.size() : 0)
                        + " missingMobs=" + missing + " outsideMobs=" + outside
                        + " downed=" + plugin.isDowned(player)
                        + " anomaly=" + anomaly + " searchAdvice=" + (plugin.isDowned(player) ? "wait_rescue_or_clear" : searchAdvice)
                        + " lastOutcome=" + plugin.getConfig().getString("dungeon-last-outcome", "none")
                        + " lastFloor=" + plugin.getConfig().getInt("dungeon-last-finish-floor", 0)
                        + " lastReason=" + plugin.getConfig().getString("dungeon-last-finish-reason", "none")
                        + " lastRunParticipant=" + plugin.getConfig().getStringList("dungeon-last-participants")
                                .contains(player.getUniqueId().toString()) + attribution(player));
                if (plugin.trialRescue() != null) plugin.trialRescue().report(player);
                player.sendMessage("MC_DUNGEON entrance " + LocationOutput.fields(lobbyButton())
                        + " chestX=-594 chestY=91 chestZ=-313 scope=public participant=" + participant);
                if (active) player.sendMessage("MC_DUNGEON floor=" + floor + " "
                        + LocationOutput.fields(new Location(world(), floorX(floor), Y[floor - 1] + 1, floorZ(floor)))
                        + " chestX=" + chestX(floor) + " chestY=" + (Y[floor - 1] + 1)
                        + " chestZ=" + chestZ(floor) + " scope=global participant=" + participant);
            }
            case "start" -> requestEntry(player, args, 1);
            case "entrance" -> {plugin.trialButtons().describe(player,java.util.Arrays.asList(args).contains("--json"));showGuidance(player);}
            case "difficulty", "难度" -> chooseDifficulty(player, args);
            case "rest", "checkpoint", "驿站" -> requestEntry(player, args, REST_FLOOR);
            case "next" -> next(player);
            case "shop", "商人" -> {
                if (args.length == 2) openShop(player);
                else if (args.length == 3 && args[2].equalsIgnoreCase("merchant")) openLegacyMerchant(player);
                else economy.shop(player, args);
            }
            case "recycle" -> economy.recycle(player, args);
            case "wallet" -> economy.wallet(player);
            case "loot" -> {
                boolean json = args.length == 3 && args[2].equals("--json");
                if (args.length != 2 && !json) {
                    player.sendMessage("§e[invalid_argument] 只读查询用法：/mycli arena loot [--json]");
                    return;
                }
                lootProgress(player, json);
            }
            case "layout" -> layout(player);
            case "rewards", "reward", "箱子" -> rewardCommand(player, args);
            case "stash", "储物" -> stashCommand(player, args);
            case "leave" -> leave(player);
            default -> player.sendMessage(ChatColor.RED + "用法：/mycli arena difficulty normal|adventure|apocalypse；arena start|rest|status|rewards|stash|leave");
        }
    }

    private Difficulty recommendedDifficulty(Player player) {
        return Difficulty.values()[TrialChallenge.recommended(plugin.adventurerRank(player), clearedMilestone(player))];
    }

    private Difficulty rewardReference(Player player) {
        if (!isParticipant(player)) return recommendedDifficulty(player);
        Difficulty entry = entryRecommendations.get(player.getUniqueId());
        // Checkpoints from before adaptive matchmaking used only the guild rank.
        return entry != null ? entry : Difficulty.values()[TrialChallenge.recommended(plugin.adventurerRank(player), 0)];
    }

    private boolean lowTrialExperience(UUID id) {
        var config = plugin.getConfig();
        return TrialRewardPolicy.introductory(config.getInt(BOSS_CLEARS + id), config.getInt(FINAL_CLEARS + id))
                && !config.contains(DAILY_CLAIMS + id + "." + FINAL_FLOOR);
    }

    private boolean snapshotRewardExperience(Player player) {
        UUID id = player.getUniqueId();
        if (entryRecommendations.containsKey(id)) return false;
        entryRecommendations.put(id, recommendedDifficulty(player));
        if (lowTrialExperience(id)) introductoryEntrants.add(id);
        return true;
    }

    private void forgetRewardExperience(UUID id) {
        entryRecommendations.remove(id);
        introductoryEntrants.remove(id);
    }

    private boolean hasUnclaimedIntroductoryCoins(UUID id, int layer) {
        return !plugin.getConfig().getBoolean(FLOOR_PAYOUTS + id + "." + layer + ".introductory-coins-issued");
    }

    private int clearedMilestone(Player player) {
        UUID id = player.getUniqueId();
        var config = plugin.getConfig();
        if (config.contains(DAILY_CLAIMS + id + "." + FINAL_FLOOR) || config.getInt(FINAL_CLEARS + id) > 0) return FINAL_FLOOR;
        if (config.contains(DAILY_CLAIMS + id + "." + BOSS_FLOOR) || config.getInt(BOSS_CLEARS + id) > 0) return BOSS_FLOOR;
        return config.contains(DAILY_CLAIMS + id + "." + BASE_FLOORS)
                || player.getPersistentDataContainer().has(checkpointKey, PersistentDataType.BYTE) ? BASE_FLOORS : 0;
    }

    private Difficulty partyDifficulty(Player starter, List<Player> entrants) {
        Difficulty manual = Difficulty.parse(plugin.getConfig().getString(DIFFICULTY_CHOICE + starter.getUniqueId(), "auto"));
        return manual != null ? manual : entrants.stream().map(this::recommendedDifficulty)
                .min(Difficulty::compareTo).orElse(Difficulty.NORMAL);
    }

    String summitAchievement(Player player) {
        return TrialRewardPolicy.summitAchievement(
                plugin.getConfig().getInt(SUMMIT_AWARDS + player.getUniqueId(), -1), clearedMilestone(player));
    }

    private Difficulty entryDifficulty(Player starter, PlatformGroup assembly) {
        return partyDifficulty(starter, assembly.attendees().stream().filter(Admission::mayEnter).map(Admission::player).toList());
    }
    String recommendedDifficultyLabel(Player player) { return recommendedDifficulty(player).label; }
    String selectedDifficultyLabel(Player player) {
        return onLobbyPlatform(player) ? entryDifficulty(player, platformAssembly(player)).label : chosenDifficulty(player).label;
    }
    String selectedDifficultyMode(Player player) { return difficultyMode(player); }
    boolean hasActiveRun() { return active; }
    void waveConfig(CommandSender sender, boolean reload) {
        String result = reload ? active ? "active_run" : waveCatalog.reload() : "audit";
        sender.sendMessage("MC_TRIAL_WAVES status=" + result + " configuredFloors=" + waveCatalog.configuredFloors() + " maxMobsPerFloor=12 activeRun=" + active);
    }
    String activeDifficultyLabel() { return active ? difficulty.label : "无"; }

    private String difficultyMode(Player player) {
        String saved = plugin.getConfig().getString(DIFFICULTY_CHOICE + player.getUniqueId(), "auto");
        return Difficulty.parse(saved) == null ? "auto" : "manual";
    }

    private Difficulty chosenDifficulty(Player player) {
        Difficulty choice = Difficulty.parse(plugin.getConfig().getString(DIFFICULTY_CHOICE + player.getUniqueId(), "auto"));
        return choice == null ? recommendedDifficulty(player) : choice;
    }

    private void chooseDifficulty(Player player, String[] args) {
        if (args.length == 2 || args.length == 3 && args[2].equalsIgnoreCase("list")) {
            player.sendMessage(ChatColor.GOLD + "试炼难度：普通（生命 ×1.15 / 伤害 ×1.10）、冒险（生命 ×1.7 / 伤害 ×1.4）、末日（生命 ×2.5 / 伤害 ×1.85）。"
                    + "自动档看公会等级和历史通关层数，按队伍最低推荐匹配；全员通关过第10/15层可开启强化。"
                    + "北京时间每日每层至多一份物资，同档第二次只发半额金币（取整），升档可补差。发起者也可手动指定整场难度。"
                    + "你的等级：" + plugin.adventurerRankName(player) + "；推荐：" + recommendedDifficulty(player).label
                    + "；当前选择：" + chosenDifficulty(player).label + "（" + difficultyMode(player) + "）。");
            player.sendMessage("MC_DUNGEON_DIFFICULTY selected=" + chosenDifficulty(player).id
                    + " mode=" + difficultyMode(player)
                    + " recommended=" + recommendedDifficulty(player).id
                    + " adventurerRank=" + plugin.adventurerRank(player)
                    + " available=auto,normal,adventure,apocalypse active=" + active
                    + " runDifficulty=" + (active ? difficulty.id : "none")
                    + " dailyItemAwardsPerFloor=1 dailyCoinClearsPerFloor=2 rewardZone=Asia/Shanghai");
            return;
        }
        boolean auto = args.length == 3 && args[2].equalsIgnoreCase("auto");
        Difficulty choice = args.length == 3 ? Difficulty.parse(args[2]) : null;
        if (!auto && choice == null) {
            player.sendMessage(ChatColor.RED + "用法：/mycli arena difficulty auto|normal|adventure|apocalypse");
            return;
        }
        plugin.getConfig().set(DIFFICULTY_CHOICE + player.getUniqueId(), auto ? "auto" : choice.id);
        plugin.saveConfig();
        player.sendMessage(ChatColor.GREEN + (auto ? "已启用自动匹配；当前推荐" + recommendedDifficulty(player).label
                + "。开场时按入场队员的最低推荐匹配。"
                : "已选择" + choice.label + "难度；你发起下一场试炼时全队采用该难度。"));
        if (!auto && choice.ordinal() < recommendedDifficulty(player).ordinal()) {
            player.sendMessage(ChatColor.YELLOW + "推荐挑战" + recommendedDifficulty(player).label
                    + "。本层历史首通保留解锁与物资；之后低一档只发六折金币，低两档只记通关。");
        }
        player.sendMessage("MC_DUNGEON_DIFFICULTY selected=" + chosenDifficulty(player).id
                + " mode=" + difficultyMode(player) + " recommended=" + recommendedDifficulty(player).id
                + " adventurerRank=" + plugin.adventurerRank(player) + " changed=true active=" + active
                + " runDifficulty=" + (active ? difficulty.id : "none"));
    }

    boolean handleInteract(PlayerInteractEvent event) {
        if (!built || event.getHand() != EquipmentSlot.HAND || event.getAction() != Action.RIGHT_CLICK_BLOCK) return false;
        Block block = event.getClickedBlock();
        if (block == null || !sameWorld(block.getLocation())) return false;
        int n = floorAt(block.getLocation());
        boolean lobbyChest = block.getX() == X - 4 && block.getY() == LOBBY_Y + 1 && block.getZ() == Z - 8;
        if ((lobbyChest || (n > 0 && block.getX() == chestX(n) && block.getY() == Y[n - 1] + 1
                && block.getZ() == chestZ(n))) && block.getType() == Material.CHEST) {
            event.setCancelled(true);
            openStashPages(event.getPlayer());
            return true;
        }
        if (plugin.trialButtons().handleInteract(event)) return true;
        if (n > 0 && block.getX() == nextX(n) && block.getY() == Y[n - 1] + 1
                && block.getZ() == chestZ(n) && block.getType() == Material.STONE_BUTTON) {
            event.setCancelled(true);
            next(event.getPlayer());
            return true;
        }
        if (n > 0 && block.getX() == leaveX(n) && block.getY() == Y[n - 1] + 1
                && block.getZ() == chestZ(n) && block.getType() == Material.OAK_BUTTON) {
            event.setCancelled(true);
            leave(event.getPlayer());
            return true;
        }
        return false;
    }

    private void requestEntry(Player player, String[] args, int targetFloor) {
        String confirmation = null;
        if (args.length > 2) {
            if (args.length == 3 && (args[2].equalsIgnoreCase("auto") || args[2].equalsIgnoreCase("recommended"))) {
                plugin.getConfig().set(DIFFICULTY_CHOICE + player.getUniqueId(), "auto");
                plugin.saveConfig();
                entryOffers.remove(player.getUniqueId());
                player.sendMessage(ChatColor.GREEN + "已自动切换为推荐难度（" + recommendedDifficulty(player).label + "），正在开启试炼…");
                if (targetFloor == 1) start(player, null); else startAtRest(player, null);
                return;
            }
            if (args.length > 4 || !args[2].equalsIgnoreCase("confirm") ||
                    args.length == 4 && !args[3].matches("[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}")) {
                player.sendMessage("§e[invalid_argument] 用法：" + entryCommand(targetFloor) + " [recommended|confirm [确认编号]]"); return;
            }
            confirmation = args.length == 4 ? args[3] : "";
        }
        if (targetFloor == 1) start(player, confirmation); else startAtRest(player, confirmation);
    }
    private void start(Player starter, String confirmation) {
        if (!onLobbyPlatform(starter)) {
            showGuidance(starter);return;
        }
        if (active) { starter.sendMessage(ChatColor.YELLOW + "已有队伍在挑战试炼塔；/mycli arena status 查看，等本场结束后再开场，或 dungeon list 选择别处。"); return; }
        if (!towerResetReady(starter)) return;
        long now = System.currentTimeMillis();
        long remainingCooldown = entryCooldown(starter, now);
        if (remainingCooldown > 0) {
            starter.sendMessage(ChatColor.YELLOW + "试炼暂不可开场，还需 " + ((remainingCooldown + 999) / 1000) + " 秒。");
            return;
        }
        PlatformGroup assembly = platformAssembly(starter);
        int targetFloor = scheduledFirstFloor(starter, assembly);
        List<Player> group = reviewEntry(starter, assembly, targetFloor, confirmation);
        if (group.isEmpty()) return;
        participants.clear(); mobs.clear();
        if (enterFloor(targetFloor, group, starter) == 0) {
            reportAssembly(starter, assembly, false, targetFloor, true);
            starter.sendMessage(ChatColor.RED + "【试炼塔】入口传送失败，本场未启动；/mycli status 查魔力，/mycli arena status 核对入口；站在安全处再试，持续失败联系服主。"); return;
        }
        active = true;
        runStartedAt = now;
        runId = UUID.randomUUID().toString();
        enemyMoves = plugin.dungeonEnemyMoves().enabled();
        persistRun();
        reportAssembly(starter, assembly, true, targetFloor, true);
        for (UUID id : participants) {
            Player player = ResidentCli.find(id);
            if (player == null || !player.isOnline()) continue;
            player.sendTitle(ChatColor.GOLD + (onboardingPractice ? "首战练习" : difficulty.label + "试炼"),
                    ChatColor.YELLOW + "由 " + starter.getName() + " 发起 · " + participants.size() + " 人同队",
                    10, 65, 15);
            sendStart(player, starter);
        }
        if (onboardingPractice) {
            announce("§e首战练习：约 6 秒后出现 3 只未持武器的练习僵尸。拿好武器和盾牌逐只应对，清层后返回入口整备。");
        } else {
            announce(ChatColor.GOLD + "" + maxFloor() + " 层" + difficulty.label + "试炼从第 " + targetFloor + " 层开始！集合平台内 " + participants.size()
                    + " 人已组队进入。每层清怪立刻恢复生命、魔力并清除负面状态，10 秒后自动下楼；奖励留在个人箱子。");
        }
    }

    private void startAtRest(Player starter, String confirmation) {
        if (plugin.siteDungeons() != null && plugin.siteDungeons().isParticipant(starter)) {
            starter.sendMessage(ChatColor.RED + "你正在遗迹地下城中；先完成或 dungeon leave。"); return;
        }
        if (!expanded) { starter.sendMessage(ChatColor.YELLOW + "深层驿站尚未开放；/mycli arena status 查看基础挑战，或联系服主确认开放安排。"); return; }
        if (starter.getGameMode() == GameMode.SPECTATOR || starter.isDead()) {
            starter.sendMessage(ChatColor.RED + "旁观者或倒地玩家不能进入驿站；请使用存活的生存角色，倒地者等队友靠近救援或清层后再行动。"); return;
        }
        if (!starter.getPersistentDataContainer().has(checkpointKey, PersistentDataType.BYTE)) {
            starter.sendMessage(ChatColor.YELLOW + "先通关第六层，即可解锁深层驿站直达。"); return;
        }
        if (active) { starter.sendMessage(ChatColor.YELLOW + "已有队伍在挑战试炼塔，稍后再来。"); return; }
        if (!towerResetReady(starter)) return;
        long now = System.currentTimeMillis();
        long remainingCooldown = entryCooldown(starter, now);
        if (remainingCooldown > 0) {
            starter.sendMessage(ChatColor.YELLOW + "试炼暂不可开场，还需 " + ((remainingCooldown + 999) / 1000) + " 秒。");
            return;
        }
        PlatformGroup assembly = onLobbyPlatform(starter) ? platformAssembly(starter) : new PlatformGroup(List.of(admission(starter)), Map.of());
        List<Player> group = reviewEntry(starter, assembly, REST_FLOOR, confirmation);
        if (group.isEmpty()) return;
        participants.clear(); mobs.clear();
        if (enterFloor(REST_FLOOR, group, starter) == 0) {
            reportAssembly(starter, assembly, false, REST_FLOOR, true);
            starter.sendMessage(ChatColor.RED + "驿站传送失败，挑战未启动；/mycli status 查魔力与状态，/mycli arena status 查驿站条件；持续失败联系服主。"); return;
        }
        active = true;
        runStartedAt = now;
        runId = UUID.randomUUID().toString();
        enemyMoves = plugin.dungeonEnemyMoves().enabled();
        persistRun();
        reportAssembly(starter, assembly, true, REST_FLOOR, true);
        for (UUID id : participants) {
            Player player = ResidentCli.find(id);
            if (player != null && player.isOnline()) sendStart(player, starter);
        }
        announce(ChatColor.GOLD + "已从检查点直达第七层驿站〔" + difficulty.label + "〕；队伍可补给，再继续深入。");
    }

    private boolean requestTowerReset() {
        var journal = plugin.dungeonEdits();
        if (!journal.ready("tower")) return false;
        if (!journal.dirty("tower")) return true;
        Set<ProtectionArea> rooms = new LinkedHashSet<>();
        for (Location at : journal.editedLocations("tower")) {
            if (!at.isWorldLoaded()) return false;
            int n = floorAt(at);
            if (n == 0) return false;
            int x = floorX(n), z = floorZ(n), r = radius(n);
            rooms.add(ProtectionArea.box("trial_floor_" + n, "试炼塔第" + n + "层", world(),
                x-r, Y[n-1], z-r, x+r, Y[n-1]+7, z+r));
        }
        List<ProtectionArea> affected = List.copyOf(rooms);
        return journal.restore("tower", () -> WildRuinResets.empty(affected));
    }

    private boolean towerResetReady(Player starter) {
        if (requestTowerReset()) return true;
        starter.sendMessage(ChatColor.YELLOW + (plugin.dungeonEdits().failed("tower")
            ? "试炼塔的场地恢复记录需要服主检查，请先选择其他遗迹。"
            : "试炼塔正在还原上一轮的地形。请在入口等待恢复，再开始新一轮。"));
        return false;
    }

    private void sendStart(Player player, Player starter) {
        player.sendMessage("MC_DUNGEON_START difficulty=" + difficulty.id
                + " starter=" + starter.getName() + " partySize=" + participants.size()
                + " floor=" + floor + " challengeTier=" + challengeTier + attribution(player));
    }

    private int enterFloor(int number, List<Player> group, Player starter) {
        if ((number == BLAZE_FLOOR || number == LAVA_FLOOR) && !group.isEmpty()) clearFloorFire(number);
        Set<UUID> arrived = new HashSet<>();
        Set<UUID> disconnected = new HashSet<>();
        if (active) for (UUID id : participants)
            if (ResidentCli.find(id) == null) disconnected.add(id);
        Location destination = center(number);
        int[][] offsets = {{0,0},{2,0},{-2,0},{0,2},{0,-2},{2,2},{-2,2},{2,-2}};
        int position = 0;
        for (Player player : group) {
            int[] offset = offsets[position++ % offsets.length];
            Location landing = destination.clone().add(offset[0], 0, offset[1]);
            if (player.isOnline() && !player.isDead() && sendToFloor(player, landing, number)) {
                arrived.add(player.getUniqueId());
                if (!active) {
                    double maxHealth = player.getMaxHealth();
                    if (maxHealth > 0 && player.getHealth() < maxHealth) player.setHealth(maxHealth);
                    player.setFireTicks(0);
                }
                if (number == LAVA_FLOOR) {
                    player.sendMessage(ChatColor.GOLD + "第 13 层岩浆仍会伤人；走中央石桥，离开火源后灼烧会更快消退。");
                    player.sendMessage("MC_DUNGEON_HAZARD floor=13 type=minecraft:lava autoFireResistance=false");
                }
                if (number == BLAZE_FLOOR || number == LAVA_FLOOR) {
                    player.sendMessage(ChatColor.AQUA + "着火或遇到明火时，/mycli cast frostnova 可以灭火；技能说明 /mycli skills info frostnova。");
                }
            } else player.sendMessage(ChatColor.RED + "传送未成功，你没有进入本层队伍；/mycli arena status 核对场次，不要隔层追怪；把楼层和时间告知服主检查落点。");
        }
        if (arrived.isEmpty()) return 0;
        if (starter != null) {
            List<Player> entrants = group.stream().filter(p -> arrived.contains(p.getUniqueId())).toList();
            for (Player entrant : entrants) recentDefeats.remove(entrant.getUniqueId());
            entryRecommendations.clear();
            introductoryEntrants.clear();
            entrants.forEach(this::snapshotRewardExperience);
            difficulty = partyDifficulty(starter, entrants);
            onboardingPractice = number == 1 && difficulty == Difficulty.NORMAL && needsFirstHunt(starter);
            int weakestClear = entrants.stream().mapToInt(this::clearedMilestone).min().orElse(0);
            challengeTier = TrialChallenge.tier(difficulty.ordinal(), weakestClear);
            for (Player player : entrants) player.sendMessage(ChatColor.GOLD + "本场锁定" + difficulty.label
                    + "难度，熟练强化 " + challengeTier + "/2。中途入队和下楼沿用本场难度。");
        }
        if (number != 1) onboardingPractice = false;
        tacticalTarget = null;
        for (UUID id : participants) {
            Player player = ResidentCli.find(id);
            if (!arrived.contains(id) && player != null && player.isOnline() && !player.isDead()
                    && inFloor(player.getLocation(), floor))
                player.sendMessage(ChatColor.YELLOW + "队友已下楼，但你的传送未成功；请用 /mycli arena status 查看当前层并联系服主。");
        }
        participants.clear();
        participants.addAll(arrived);
        participants.addAll(disconnected);
        floor = number;
        activeWave = number == REST_FLOOR ? List.of() : waveCatalog.wave(number,
                number == 1 && difficulty == Difficulty.NORMAL
                        ? new EntityType[] { EntityType.ZOMBIE, EntityType.ZOMBIE }
                        : THEMES.get(number - 1).mobs(),
                difficulty != Difficulty.NORMAL);
        outsideSince = 0;
        spawned = false;
        cleared = number == REST_FLOOR;
        floorStartedAt = System.currentTimeMillis();
        spawnAt = cleared ? 0 : floorStartedAt + (onboardingPractice ? PRACTICE_ENTRY_GRACE_MS : 3_000L);
        advanceAt = cleared ? floorStartedAt + REST_DURATION_MS : 0;
        announce(ChatColor.AQUA + "已传送 " + arrived.size() + " 位登记参赛者进入第 " + number + "/" + maxFloor() + " 层："
                + THEMES.get(number - 1).name() + "。");
        if (cleared) announce(ChatColor.GOLD + "这里可使用工作台与商人，领取个人箱奖励。"
                + "三分钟后自动下楼，或按绿色按钮／输入 /mycli arena next 提前出发。");
        persistRun();
        if(number==REST_FLOOR && starter==null && plugin.guild()!=null)
            for(Player player:group)if(arrived.contains(player.getUniqueId()))plugin.guild().onRestStationArrival(player);
        return arrived.size();
    }
    private boolean sendToFloor(Player player, Location landing, int number) {
        Location from=player.getLocation();
        Location safe = safeFloorLanding(number, landing);
        boolean arrived = number == REST_FLOOR && !active
            ? plugin.travelMagic().teleport(player, safe, "arena:rest", "深层驿站传送术", TravelMagic.DISTANT_MANA)
            : player.teleport(safe);
        if (arrived && inFloor(player.getLocation(), number)) CompanionTravelAccess.followTrialTransfer(player, from, number);
        return arrived && inFloor(player.getLocation(), number);
    }

    private Location center(int number) {
        return new Location(world(), floorX(number) + 0.5, Y[number - 1] + 1,
                floorZ(number) + 0.5, 0, 0);
    }

    private void next(Player player) {
        if (!active || floorAt(player.getLocation()) != floor) {
            player.sendMessage(ChatColor.YELLOW + "当前无需操作下一层按钮。"); return;
        }
        if (isOnboardingPractice()) {
            player.sendMessage("§e首战练习只打一层，清完会自动返回入口。");
            return;
        }
        if (floor == REST_FLOOR && cleared) {
            long now = System.currentTimeMillis();
            if (advanceAt - now > NEXT_FLOOR_DELAY_MS) {
                advanceAt = now + NEXT_FLOOR_DELAY_MS;
                persistRun();
                announce(ChatColor.GOLD + "驿站出发！10 秒后全队进入第八层。");
            } else player.sendMessage(ChatColor.AQUA + "队伍已准备出发，请稍候。");
        } else if (!cleared) player.sendMessage(ChatColor.YELLOW + "打败本层怪物后会自动下楼，不用按绿色按钮。");
        else player.sendMessage(ChatColor.AQUA + "约 "
                + Math.max(0, (advanceAt - System.currentTimeMillis() + 999) / 1000)
                + " 秒后自动下楼；奖励留在个人箱子里。");
    }

    private void leave(Player player) {
        if (!inLobby(player.getLocation()) && floorAt(player.getLocation()) == 0) {
            player.sendMessage(ChatColor.RED + "你目前不在试炼场内；/mycli arena status 核对所在场次，要挑战可 /mycli goto arena 前往入口。"); return;
        }
        Location landing = safeGatheringLanding();
        if (!isSafeStandSpot(landing)) {
            player.sendMessage(ChatColor.RED + "地面入口受阻，返回已取消；停止重复传送，/mycli arena status 记录楼层并联系服主清理落点，不拆保护建筑。"); return;
        }
        if (player.teleport(landing)) {
            if (bossBar != null && !ResidentCli.isResident(player.getUniqueId())) bossBar.removePlayer(player);
            UUID id = player.getUniqueId();
            if (active && participants.contains(id)) {
                if (participants.size() == 1) {
                    // Finish while the recipient is still registered. The tick loop
                    // must never interpret an empty roster as a party wipe.
                    finish(false, "player_left", "你已主动离场，已结算的奖励保留。");
                } else {
                    participants.remove(id);
                    try { persistRun(id); }
                    catch (RuntimeException failure) { participants.add(id); throw failure; }
                    sendEnding(player);
                }
            }
            player.sendMessage(ChatColor.GREEN + "已返回地面，已结算的奖励保留。");
        }
    }

    private void tick() {
        long cutoff = System.currentTimeMillis() - TRIAL_DEFEAT_CUE_MS;
        recentDefeats.values().removeIf(defeat -> defeat.at() <= cutoff);
        if (expanded) {
            platformMerchants.parkRecycler();
            Villager manager = platformMerchants.manager();
            if (manager != null) {
                platformMerchants.updateManagerName(manager);
                if (sameWorld(manager.getLocation())) platformDesk.greetNearby(manager);
            }
        }
        for (Player player : ResidentCli.online()) returnWinner(player);
        if (!active) return;
        if(plugin.trialRescue()!=null&&plugin.trialRescue().fallen(rescueKey())){
            finish(false,"party_defeated","伙伴生命耗尽，挑战结束。已赢得的奖励保留。");return;
        }
        // Durable clear evidence survives a crash before the final return receipt.
        if (cleared && committedCurrentRun()) {
            if (isOnboardingPractice()) {
                finishPractice();
                return;
            }
            if (floor == maxFloor()) {
                finish(true, "cleared", maxFloor() + " 层完成！正在自动返回入口平台。");
                return;
            }
        }
        long now = System.currentTimeMillis();
        enrollPlayersOnCurrentFloor();
        pruneBossBarAudience();
        if (pausedAt > 0) {
            if(participants.stream().map(ResidentCli::find).anyMatch(p->p!=null&&p.isOnline()&&!p.isDead()&&!plugin.isDowned(p)&&inFloor(p.getLocation(),floor)))resumeRun(now);
            else{
            if (now - pausedAt > REJOIN_GRACE_MS)
                finish(false, "reconnect_timeout", "断线重连等待已满 10 分钟；已赢得的奖励保存在个人箱子里。");
            return;
            }
        }
        if (waveCleared() && plugin.trialRescue() != null) plugin.trialRescue().reviveTeam(rescueKey(), "room_cleared");
        boolean anyone = false;
        var standingSeats=rescueSeats();
        for (UUID id : standingSeats) {
            Player p = ResidentCli.find(id);
            if (p != null && p.isOnline() && !p.isDead() && !plugin.isDowned(p) && inFloor(p.getLocation(), floor)) {
                anyone = true;
                if (floor != LAVA_FLOOR) break;
                // Vanilla lava can refresh the burn timer while a player is already on fire.
                if (p.getFireTicks() > LAVA_FLOOR_BURN_TICKS) p.setFireTicks(LAVA_FLOOR_BURN_TICKS);
            }
        }
        if (!anyone) {
            if (standingSeats.stream().anyMatch(id -> ResidentCli.find(id) == null)) pauseRun(now);
            else if (standingSeats.stream().anyMatch(id -> {
                Player player = ResidentCli.find(id);
                return player != null && player.isOnline() && !player.isDead() && !plugin.isDowned(player);
            })) {
                if (outsideSince == 0) {
                    outsideSince = now;
                    for (UUID id : participants) {
                        Player player = ResidentCli.find(id);
                        if (player != null && player.isOnline()) player.sendMessage(ChatColor.YELLOW
                                + "已离开本层范围；15 秒内返回，否则试炼结束。可用 /mycli arena status 查看状态。");
                    }
                    plugin.getLogger().warning("Dungeon participant outside floor: floor=" + floor
                            + ", participants=" + participants);
                } else if (now - outsideSince >= OUTSIDE_GRACE_MS)
                    finish(false, "party_outside_floor", "队伍离开本层超过 15 秒；已赢得的奖励保存在个人箱子里。");
            } else if (plugin.trialRescue() == null || !plugin.trialRescue().hasPendingCompanionRescue(rescueKey())) {
                finish(false, "party_defeated", "队伍全部倒下；已赢得的奖励保存在个人箱子里。");
            }
            return;
        }
        outsideSince = 0;
        if (now - runStartedAt > RUN_TIMEOUT_MS || now - floorStartedAt > FLOOR_TIMEOUT_MS) {
            finish(false, "timeout", "试炼超时；已赢得的奖励保存在个人箱子里。"); return;
        }
        if (cleared) {
            if (!isOnboardingPractice() && floor < maxFloor() && now >= advanceAt) {
                List<Player> group = participants.stream().map(ResidentCli::find)
                        .filter(p -> p != null && p.isOnline() && !p.isDead()
                                && inFloor(p.getLocation(), floor)).toList();
                if (enterFloor(floor + 1, group, null) == 0)
                    finish(false, "advance_failed", "自动下楼失败；已赢得的奖励保存在个人箱子里。");
            }
            return;
        }
        if (!spawned && now >= spawnAt) spawn();
        if (!spawned) return;
        updateBossBar();
        mobs.removeIf(id -> {
            Entity e = Bukkit.getEntity(id);
            if (!(e instanceof LivingEntity living) || living.isDead() || !e.isValid()) {
                lastMobPosition.remove(id);
                lastMobMovedAt.remove(id);
                lastMobAttackAt.remove(id);
                lastMobProjectileAt.remove(id);
                lastMobHurtAt.remove(id);
                recoveryWalkAt.remove(id);
                nextOutsideCheck.remove(id);
                plugin.getLogger().info("Dungeon mob removed from count: floor=" + floor
                        + ", id=" + id + ", state=" + (e == null ? "missing" : e.isDead() ? "dead" : "invalid")
                        + ", lastDamage=" + lastMobDamage.getOrDefault(id, "none"));
                return true;
            }
            if (!inFloor(e.getLocation(), floor)) {
                if (living instanceof Mob mob) recoverOutsideMob(mob, now);
                return false; // keep the original entity and objective on a failed or delayed return
            }
            if (living instanceof Mob mob) {
                Player nearest = nearestParticipant(mob.getLocation());
                if (nearest != null && !validParticipantTarget(mob.getTarget())) mob.setTarget(ResidentCli.living(nearest));
                Player target=validParticipantTarget(mob.getTarget()) ? ResidentCli.fromEntity(mob.getTarget()) : nearest;
                recoverStuckMob(mob, target, now);
            }
            return false;
        });
        if (!mobs.isEmpty()) return;
        cleared = true;
        advanceAt = floor < maxFloor() ? now + NEXT_FLOOR_DELAY_MS : 0;
        if (plugin.trialRescue() != null) plugin.trialRescue().reviveTeam(rescueKey(), "room_cleared");
        var settlement = rewardFloor();
        DungeonRecovery.apply(plugin, participants.stream().map(ResidentCli::find)
            .filter(p -> p != null && inFloor(p.getLocation(), floor)).toList(), "trial_tower", floor);
        if(plugin.lifeChallenges()!=null)plugin.lifeChallenges().roomCleared(rescueKey()+":"+floor,
                participants.stream().map(ResidentCli::find).filter(p->p!=null&&p.isOnline()&&!p.isDead()&&inFloor(p.getLocation(),floor)).map(Player::getUniqueId).collect(java.util.stream.Collectors.toSet()));
        if (isOnboardingPractice()) {
            finishPractice();
            return;
        }
        announce(ChatColor.GREEN + settlement.announcement(floor, maxFloor()));
        if (floor == maxFloor()) finish(true, "cleared", maxFloor() + " 层完成！正在自动返回入口平台。");
        else {
            announce(ChatColor.YELLOW + "10 秒后全队自动进入下一层。");
            announce("MC_DUNGEON_INTERMISSION floor=" + floor + " nextFloor=" + (floor + 1)
                    + " waitSeconds=" + (NEXT_FLOOR_DELAY_MS / 1000) + " advanceAtMs=" + advanceAt
                    + " action=wait_for_transfer");
        }
    }

    private void finishPractice() {
        finish(true, "practice_cleared", "首战练习完成！返回入口穿好护甲，下一场普通挑战可从第二层继续。");
    }

    @EventHandler public void onParticipantQuit(PlayerQuitEvent event) {
        UUID leaving = event.getPlayer().getUniqueId();
        entryOffers.values().removeIf(o -> o.members().stream().anyMatch(m -> m.id().equals(leaving)));
        stashOutingAt.remove(event.getPlayer().getUniqueId());
        stashInviteShown.remove(event.getPlayer().getUniqueId());
        Player player = event.getPlayer();
        returnAttemptAt.remove(player.getUniqueId());
        gearWarningAt.remove(player.getUniqueId());
        if (bossBar != null && !ResidentCli.isResident(player.getUniqueId())) bossBar.removePlayer(player);
        if (!active || !participants.contains(player.getUniqueId())) return;
        if (player.isDead() || !inFloor(player.getLocation(), floor)) {
            participants.remove(player.getUniqueId());
            persistRun();
        }
    }

    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true) public void onParticipantDeath(PlayerDeathEvent event) {
        Player player = event.getEntity();
        if (bossBar != null && !ResidentCli.isResident(player.getUniqueId())) bossBar.removePlayer(player);
        if (!active || !participants.contains(player.getUniqueId())
                || !inFloor(player.getLocation(), floor)) return;
        UUID id = player.getUniqueId();
        if (committedCurrentRun()) recentDefeats.put(id, new TrialDefeat(runId, System.currentTimeMillis()));
        plugin.getConfig().set(DEATH_GUIDE + id, true);
        plugin.saveConfig(); // Retain the guidance if the player disconnects before respawning.
        sendDeathGuide(player);
        // Vanilla can respawn a solo player before the next one-second trial tick.
        // Finish only the original encounter. Never teleport a dead or already respawned player.
        if (participants.size() == 1 && committedCurrentRun()) {
            String endedRun = runId;
            Bukkit.getScheduler().runTask(plugin, () -> {
                if (!active || !endedRun.equals(runId) || !committedCurrentRun() || cleared
                        || participants.size()!=1 || !participants.contains(id)) return;
                if (plugin.trialRescue()!=null && plugin.trialRescue().hasPendingCompanionRescue(rescueKey())) return;
                finish(false, "party_defeated", "本场唯一参赛者阵亡，已通关的楼层奖励保留。");
            });
        }
    }

    @EventHandler public void onParticipantRespawn(PlayerRespawnEvent event) {
        scheduleDeathGuide(event.getPlayer().getUniqueId(), 10L);
    }

    private void scheduleDeathGuide(UUID id, long delayTicks) {
        if (!plugin.getConfig().getBoolean(DEATH_GUIDE + id, false)) return;
        Bukkit.getScheduler().runTaskLater(plugin, () -> {
            Player player = ResidentCli.find(id);
            if (player == null || !player.isOnline() || player.isDead()
                    || !plugin.getConfig().getBoolean(DEATH_GUIDE + id, false)) return;
            sendDeathGuide(player);
            player.sendTitle(ChatColor.GOLD + "试炼奖励在入口",
                    ChatColor.YELLOW + "随身物品请核对死亡结果", 5, 70, 15);
            plugin.getConfig().set(DEATH_GUIDE + id, null);
            plugin.saveConfig();
        }, delayTicks);
    }

    private void sendDeathGuide(Player player) {
        UUID id = player.getUniqueId();
        player.sendMessage(ChatColor.GOLD + "[试炼指引] " + ChatColor.YELLOW
                + "试炼奖励只在楼层通关后存入个人奖励箱，不会掉在死亡地点。");
        player.sendMessage(hasPersonalChestContents(id)
                ? ChatColor.GREEN + "[试炼指引] 个人箱里的物品和待入箱奖励不会因死亡清空。"
                : ChatColor.YELLOW + "[试炼指引] 当前个人箱没有物品或待入箱奖励；未通关的楼层不结算奖励。");
        player.sendMessage(ChatColor.AQUA + "[试炼指引] 去试炼场地面入口奖励箱 "
                + LocationOutput.fields(new Location(world(), -594, 91, -313)) + " 领取；"
                + "或用 /mycli arena rewards 花 2 魔力远程开启同一个个人箱。");
    }

    private boolean hasPendingRewards(UUID id) {
        for (Material material : REWARD_TYPES) if (pending(id, material) > 0) return true;
        return !bonusItems(id).isEmpty();
    }
    int queuedRewardEntries(UUID id) {
        int queued = bonusItems(id).size() + PhotoRewards.pending(plugin,id);
        for (Material material : REWARD_TYPES) if (pending(id,material)>0) queued++;
        return queued;
    }
    private boolean hasPersonalChestContents(UUID id) {
        if (hasPendingRewards(id)) return true;
        for (int slot = 0; slot < PagedPersonalStash.CAPACITY; slot++)
            if (plugin.getConfig().getItemStack(stashPath(id, slot)) != null) return true;
        return false;
    }

    @EventHandler public void onParticipantJoin(PlayerJoinEvent event) {
        UUID id = event.getPlayer().getUniqueId();
        Bukkit.getScheduler().runTaskLater(plugin, () -> {
            Player player = ResidentCli.find(id);
            if (player != null && player.isOnline()) economy.deliverTrialCoins(player);
        }, 30L);
        scheduleDeathGuide(id, 30L);
        if (!active || !participants.contains(id)) {
            Bukkit.getScheduler().runTaskLater(plugin, () -> {
                Player player = ResidentCli.find(id);
                if (player == null || !player.isOnline() || player.isDead() || plugin.isObserver(player)
                        || player.getGameMode() == GameMode.SPECTATOR) return;
                Location at = player.getLocation();
                int stuckFloor = floorAt(at);
                if (stuckFloor > 0 && (!active || !participants.contains(id))) {
                    Location exit = safeGatheringLanding();
                    if (isSafeStandSpot(exit) && player.teleport(exit)) {
                        player.setNoDamageTicks(60);
                        player.sendMessage(ChatColor.YELLOW + "上次试炼已结束，已为你安全送回入口平台。");
                    }
                } else if (inBuild(at) && !isSafeStandSpot(at)) {
                    Location safe = stuckFloor > 0 ? safeFloorLanding(stuckFloor, at) : safeGatheringLanding();
                    if (player.teleport(safe)) {
                        player.setNoDamageTicks(60);
                        player.sendMessage(ChatColor.YELLOW + "检测到落点方块阻挡，已为你调整至安全地面。");
                    }
                }
            }, 1L);
            return;
        }
        Bukkit.getScheduler().runTaskLater(plugin, () -> {
            Player player = ResidentCli.find(id);
            if (!active || !participants.contains(id) || player == null || !player.isOnline()
                    || player.isDead()) return;
            if (pausedAt > 0 && System.currentTimeMillis() - pausedAt > REJOIN_GRACE_MS) return;
            Location at = player.getLocation();
            boolean needSafeMove = !inFloor(at, floor) || !isSafeStandSpot(at);
            if (needSafeMove) {
                Location safe = safeFloorLanding(floor, inFloor(at, floor) ? at : center(floor));
                if (!player.teleport(safe)) {
                    player.sendMessage(ChatColor.RED + "【试炼塔】重连传送失败；请联系服主，本场仍保留到宽限期结束。");
                    return;
                }
                if (inFloor(at, floor)) {
                    plugin.getLogger().warning("Rescued rejoining trial participant from obstructed spot: player="
                            + player.getName() + " floor=" + floor + " from=" + LocationOutput.fields(at)
                            + " to=" + LocationOutput.fields(safe));
                }
            }
            player.setNoDamageTicks(60);
            if (pausedAt > 0) resumeRun(System.currentTimeMillis());
            player.sendMessage(ChatColor.GREEN + "已恢复第 " + floor + "/" + maxFloor() + " 层试炼。"
                    + (cleared ? "自动下楼倒计时继续。" : "当前层怪物会重新出现；已领取的奖励不会重复结算。"));
        }, 1L);
    }

    private void spawn() {
        // A chunk can be visible before its saved entities arrive on hybrid servers.
        sweepStaleMobs(world(), floor);
        spawned = true;
        lastMobPosition.clear();
        lastMobMovedAt.clear();
        lastMobAttackAt.clear();
        lastMobProjectileAt.clear();
        lastMobHurtAt.clear();
        recoveryWalkAt.clear();
        nextOutsideCheck.clear();
        nextMobRecovery=0;
        Theme theme = THEMES.get(floor - 1);
        int[][] spots = floor == BOSS_FLOOR
                ? new int[][]{{0,10},{-9,-7},{9,-7},{-9,7},{9,7}}
                : floor == FINAL_FLOOR
                    ? new int[][]{{0,12},{-13,-11},{13,-11},{-13,11},{13,11},{0,-14}}
                : floor >= 8
                    ? new int[][]{{-12,-10},{12,-10},{-12,10},{12,10},{0,13},{0,-13},
                            {-14,0},{14,0},{-9,13},{9,13},{-9,-13},{9,-13}}
                    : new int[][]{{-6,-5},{6,-5},{-6,5},{6,5},{0,7},{0,-7},
                            {-8,0},{8,0},{-10,-8},{10,-8},{-10,8},{10,8}};
        if (activeWave.isEmpty()) activeWave = waveCatalog.wave(floor, theme.mobs(), difficulty != Difficulty.NORMAL);
        TrialChallenge.Tactic tactic = TrialChallenge.tactic(floor, challengeTier);
        tacticalTarget = null;
        for (int i = 0; i < activeWave.size(); i++) {
            int[] spot = spots[i % spots.length];
            Location at = center(floor).add(spot[0], 0, spot[1]);
            // Raised platforms are deliberate terrain; spawn atop their surface.
            while (at.getBlock().getType().isSolid() && at.getY() < Y[floor - 1] + 5)
                at.add(0, 1, 0);
            DungeonWaveCatalog.Enemy configured = activeWave.get(i);
            Entity e = world().spawnEntity(at, configured.type());
            e.addScoreboardTag(MOB_TAG);
            e.getPersistentDataContainer().set(mobKey, PersistentDataType.BYTE, (byte) 1);
            if (e instanceof MagmaCube cube) cube.setSize(1); // No untagged split children after a clear.
            if (e instanceof LivingEntity living) {
                living.setRemoveWhenFarAway(false);
                if (living instanceof Mob mob) {
                    mob.setAI(true);
                    Material weapon = switch (e.getType()) {
                        case SKELETON, STRAY -> Material.BOW;
                        case PILLAGER -> Material.CROSSBOW;
                        case VINDICATOR -> Material.IRON_AXE;
                        case ZOMBIE -> (onboardingPractice || floor == 1 && difficulty == Difficulty.NORMAL)
                                ? Material.AIR : i % 2 == 0 ? Material.STONE_SWORD : Material.STONE_AXE;
                        case HUSK -> Material.IRON_SHOVEL;
                        case DROWNED -> Material.STONE_SWORD;
                        default -> Material.AIR;
                    };
                    if (mob.getEquipment() != null) {
                        mob.getEquipment().setItemInMainHand(weapon == Material.AIR ? null : new ItemStack(weapon));
                        mob.getEquipment().setItemInMainHandDropChance(0);
                    }
                    Player nearest = nearestParticipant(mob.getLocation());
                    if (nearest != null) mob.setTarget(ResidentCli.living(nearest));
                    if (floor >= 11 && !(mob instanceof Ravager) && i < 2) {
                        double baseHealth = mob.getAttribute(Attribute.GENERIC_MAX_HEALTH) == null ? 20
                                : mob.getAttribute(Attribute.GENERIC_MAX_HEALTH).getBaseValue();
                        if (mob.getAttribute(Attribute.GENERIC_MAX_HEALTH) != null) {
                            mob.getAttribute(Attribute.GENERIC_MAX_HEALTH).setBaseValue(baseHealth + 12 + floor - 11);
                            mob.setHealth(baseHealth + 12 + floor - 11);
                        }
                        mob.setCustomName(ChatColor.GOLD + "精英 · " + mob.getType().name().toLowerCase(Locale.ROOT));
                        mob.setCustomNameVisible(true);
                    }
                }
            }
            if (e instanceof Ravager ravager) {
                bossId = ravager.getUniqueId();
                String bossName = !configured.name().isEmpty() ? configured.name()
                        : floor == FINAL_FLOOR ? "星灯主宰" : "深渊守卫";
                ravager.setCustomName(ChatColor.DARK_PURPLE + bossName);
                ravager.setCustomNameVisible(true);
                if (ravager.getAttribute(Attribute.GENERIC_MAX_HEALTH) != null) {
                    double health = floor == FINAL_FLOOR ? 150 : 90;
                    ravager.getAttribute(Attribute.GENERIC_MAX_HEALTH).setBaseValue(health);
                    ravager.setHealth(health);
                }
                if (ravager.getAttribute(Attribute.GENERIC_ATTACK_DAMAGE) != null)
                    ravager.getAttribute(Attribute.GENERIC_ATTACK_DAMAGE).setBaseValue(floor == FINAL_FLOOR ? 7 : 5);
                bossBar = Bukkit.createBossBar(ChatColor.DARK_PURPLE + bossName,
                        BarColor.PURPLE, BarStyle.SOLID);
                for (UUID id : participants) {
                    Player player = ResidentCli.find(id);
                    if (isBossBarViewer(player)) bossBar.addPlayer(player);
                }
            }
            if (e instanceof Mob mob) {
                if (onboardingPractice) {
                    var maxHealth = mob.getAttribute(Attribute.GENERIC_MAX_HEALTH);
                    if (maxHealth != null) {
                        maxHealth.setBaseValue(8);
                        mob.setHealth(maxHealth.getValue());
                    }
                    var attack = mob.getAttribute(Attribute.GENERIC_ATTACK_DAMAGE);
                    if (attack != null) attack.setBaseValue(2);
                    var gear = mob.getEquipment();
                    if (gear != null) gear.setArmorContents(new ItemStack[4]);
                } else {
                    if (difficulty != Difficulty.NORMAL) configured.equip(mob, 1);
                    applyDifficulty(mob);
                }
                if (tacticalTarget == null && activeWave.size() > 1 && tacticalRole(tactic, mob.getType())) {
                    tacticalTarget = mob.getUniqueId();
                    String name = mob.getCustomName();
                    mob.setCustomName(ChatColor.GOLD + tactic.name + (name == null ? "" : " · " + name));
                    mob.setCustomNameVisible(true);
                }
            }
            mobs.add(e.getUniqueId());
            if(enemyMoves&&floor==3&&difficulty!=Difficulty.NORMAL&&e instanceof Mob mob
                    &&configured.type()==EntityType.VINDICATOR&&configured.name().equals("霜墓执斧者"))registerFrostLine(mob);
            lastMobPosition.put(e.getUniqueId(), e.getLocation().clone());
            lastMobMovedAt.put(e.getUniqueId(), System.currentTimeMillis());
            plugin.getLogger().info("Dungeon mob spawned: floor=" + floor + ", id=" + e.getUniqueId()
                    + ", type=" + e.getType() + ", at=" + LocationOutput.fields(e.getLocation()));
        }
        announce(ChatColor.RED + "第 " + floor + "/" + maxFloor() + " 层〔" + difficulty.label + "〕：" + theme.name()
                + "，" + activeWave.size() + " 只怪物！" + (tacticalTarget == null ? "" : tactic.hint));
    }

    private static boolean tacticalRole(TrialChallenge.Tactic tactic, EntityType type) {
        return switch (tactic) {
            case WARD -> type == EntityType.HUSK || type == EntityType.ZOMBIE || type == EntityType.VINDICATOR
                    || type == EntityType.WITHER_SKELETON;
            case RALLY -> type == EntityType.STRAY || type == EntityType.SKELETON || type == EntityType.PILLAGER;
            case NONE -> false;
        };
    }

    private TrialChallenge.Tactic currentTactic() {
        if (!active || !spawned || cleared || pausedAt > 0 || tacticalTarget == null || !mobs.contains(tacticalTarget))
            return TrialChallenge.Tactic.NONE;
        Entity target = Bukkit.getEntity(tacticalTarget);
        return target != null && target.isValid() && !target.isDead() && inFloor(target.getLocation(), floor)
                ? TrialChallenge.tactic(floor, challengeTier) : TrialChallenge.Tactic.NONE;
    }

    private void registerFrostLine(Mob mob){
        String registeredRun=runId;
        int registeredFloor=floor;
        var scope=new DungeonEnemyMoves.Scope(
            ()->active&&spawned&&!cleared&&pausedAt==0&&runId.equals(registeredRun)&&floor==registeredFloor
                &&mobs.contains(mob.getUniqueId())&&committedCurrentRun(),
            ()->participants.stream().map(ResidentCli::find).filter(this::validParticipantTarget).toList(),
            location->inFloor(location,registeredFloor));
        plugin.dungeonEnemyMoves().register(mob,DungeonEnemyMoves.Move.FROST_LINE,scope);
    }

    private void applyDifficulty(Mob mob) {
        if (mob.getAttribute(Attribute.GENERIC_MAX_HEALTH) != null) {
            double deepFloor = 1.0 + Math.max(0, floor - 7) * 0.04;
            double max = mob.getAttribute(Attribute.GENERIC_MAX_HEALTH).getBaseValue()
                    * difficulty.health * deepFloor * (1.0 + 0.12 * challengeTier);
            mob.getAttribute(Attribute.GENERIC_MAX_HEALTH).setBaseValue(max);
            mob.setHealth(mob.getAttribute(Attribute.GENERIC_MAX_HEALTH).getValue());
        }
        if (mob.getAttribute(Attribute.GENERIC_MOVEMENT_SPEED) != null)
            mob.getAttribute(Attribute.GENERIC_MOVEMENT_SPEED).setBaseValue(
                    mob.getAttribute(Attribute.GENERIC_MOVEMENT_SPEED).getBaseValue() + difficulty.speed);
        if (mob.getAttribute(Attribute.GENERIC_ARMOR) != null)
            mob.getAttribute(Attribute.GENERIC_ARMOR).setBaseValue(
                    mob.getAttribute(Attribute.GENERIC_ARMOR).getBaseValue() + difficulty.armor);
    }

    // Floor centre is also the arrival point of players. An escaped enemy must
    // never use it as an unconditional fallback, even if every landing is busy.
    private void recoverOutsideMob(Mob mob, long now) {
        UUID id = mob.getUniqueId();
        if (now < nextMobRecovery || now < nextOutsideCheck.getOrDefault(id, 0L)
                || mob.isInsideVehicle() || !mob.getPassengers().isEmpty()) return;
        Location origin = mob.getLocation(), centre = center(floor);
        Player target = nearestParticipant(centre);
        if (target == null || !sameWorld(origin)) return;
        nextOutsideCheck.put(id, now + 5_000);
        nextMobRecovery = now + 750;
        Location at = target.getLocation();
        Location base = new Location(centre.getWorld(), at.getBlockX() + .5, centre.getY(), at.getBlockZ() + .5);
        boolean rescued = false;
        for (int i = 0; i < TrialMobRecovery.size(); i++) {
            int[] offset = TrialMobRecovery.offset(id, i);
            Location candidate = base.clone().add(offset[0], 0, offset[1]);
            if (!recoverySpot(mob, target, candidate)) continue;
            if (mob.teleport(candidate) && inFloor(mob.getLocation(), floor)) {
                mob.setTarget(ResidentCli.living(target));
                lastMobPosition.put(id, mob.getLocation());
                lastMobMovedAt.put(id, now);
                recoveryWalkAt.remove(id);
                nextOutsideCheck.remove(id);
                rescued = true;
            }
            break;
        }
        plugin.getLogger().warning("Dungeon mob outside floor: floor=" + floor + ", id=" + id
                + ", type=" + mob.getType() + ", at=" + LocationOutput.fields(origin)
                + ", rescued=" + rescued + (rescued ? ", to=" + LocationOutput.fields(mob.getLocation()) : ""));
    }

    private void recoverStuckMob(Mob mob, Player target, long now) {
        if (target==null || !mob.hasAI() || mob.isInsideVehicle() || !mob.getPassengers().isEmpty()) return;
        UUID id=mob.getUniqueId();
        Location current=mob.getLocation(), at=target.getLocation();
        if (current.getWorld()!=at.getWorld() || !inFloor(current,floor)) return;
        // Compare against the last point of meaningful progress, not the preceding tick.
        Location prior=lastMobPosition.get(id);
        if (prior==null || prior.getWorld()!=current.getWorld() || prior.distanceSquared(current)>.25) {
            lastMobPosition.put(id,current);
            lastMobMovedAt.put(id,now);
            recoveryWalkAt.remove(id);
            return;
        }
        long moved=lastMobMovedAt.getOrDefault(id,now);
        if (now<nextMobRecovery || now-moved<12_000 || current.distanceSquared(at)<=36) return;
        Long shot=lastMobProjectileAt.get(id);
        WalkAttempt attempted = recoveryWalkAt.get(id);
        var step=TrialMobRecovery.step(now,moved,lastMobAttackAt.get(id),lastMobHurtAt.get(id),
                shot,attempted==null?null:attempted.at(),current.distanceSquared(at),shot!=null && now-shot<8_000
                        && mob.hasLineOfSight(ResidentCli.living(target)));
        if (step==TrialMobRecovery.Step.WAIT) return;
        nextMobRecovery=now+750; // never flood the pathfinder with a whole stalled wave
        boolean walk=step==TrialMobRecovery.Step.WALK;
        if (walk) recoveryWalkAt.put(id,new WalkAttempt(now, BoundedMobNavigation.Result.NO_LANDING));
        else {
            recoveryWalkAt.remove(id);
            lastMobMovedAt.put(id,now); // includes cancelled teleports and no valid landing
        }
        for (int i=0;i<TrialMobRecovery.size();i++) {
            int[] offset=TrialMobRecovery.offset(id,i);
            Location candidate=at.getBlock().getLocation().add(offset[0]+.5,0,offset[1]+.5);
            if (!recoverySpot(mob,target,candidate)) continue;
            if (walk) {
                var result=BoundedMobNavigation.walk(mob,candidate,p->inFloor(p,floor));
                recoveryWalkAt.put(id,new WalkAttempt(now,result));
                plugin.getLogger().info("Dungeon mob recovery path: floor="+floor+", id="+id
                        +", type="+mob.getType()+", result="+result);
                return; // one path request at most, including disjoint or invalid paths
            }
            if (mob.teleport(candidate)) {
                mob.setTarget(ResidentCli.living(target));
                Location reached=mob.getLocation();
                lastMobPosition.put(id,reached);
                plugin.getLogger().warning("Dungeon stationary mob repositioned: floor="+floor
                        +", id="+id+", type="+mob.getType()+", from="+LocationOutput.fields(current)
                        +", to="+LocationOutput.fields(reached)+", priorPath="+attempted.result());
            }
            return;
        }
    }

    private boolean recoverySpot(Mob mob, Player target, Location point) {
        if (!inFloor(point,floor)) return false;
        World world=point.getWorld();
        int x=point.getBlockX(),z=point.getBlockZ();
        double margin=Math.max(1.25,mob.getWidth()/2+.5);
        int pad=(int)Math.ceil(margin);
        for(int i=(x-pad)>>4; i<=(x+pad)>>4; i++)for(int j=(z-pad)>>4; j<=(z+pad)>>4; j++)
            if(!world.isChunkLoaded(i,j))return false;
        Block beneath=point.getBlock().getRelative(0,-1,0);
        if (!beneath.getType().isSolid() || isHazardBlock(beneath.getType()) || beneath.isLiquid()) return false;
        for(int y=0;y<Math.ceil(mob.getHeight());y++){
            Block part=point.getBlock().getRelative(0,y,0);
            if (part.isLiquid() || !isPassableAir(part.getType()) || !part.isPassable()) return false;
        }
        if(mob.collidesAt(point) || !ResidentCli.living(target).hasLineOfSight(point.clone().add(0,mob.getEyeHeight(),0)))
            return false;
        // Reject occupied landings even for non-colliding NPCs and teammates.
        return world.getNearbyEntities(point,margin,Math.max(2.0,mob.getHeight()),margin,
                entity->entity instanceof LivingEntity && !entity.getUniqueId().equals(mob.getUniqueId())
                        && entity.isValid() && !entity.isDead()).isEmpty();
    }

    private boolean validParticipantTarget(LivingEntity target) {
        Player player=ResidentCli.fromEntity(target);
        return player!=null && participants.contains(player.getUniqueId())
                && player.isOnline() && !player.isDead() && !plugin.isDowned(player) && inFloor(player.getLocation(), floor);
    }

    private Player nearestParticipant(Location at) {
        Player nearest = null;
        double distance = Double.MAX_VALUE;
        for (UUID id : participants) {
            Player player = ResidentCli.find(id);
            if (!validParticipantTarget(player)) continue;
            double candidate = player.getLocation().distanceSquared(at);
            if (candidate < distance) { nearest = player; distance = candidate; }
        }
        return nearest;
    }

    private boolean trialMob(Entity entity) {
        return entity != null && entity.getScoreboardTags().contains(MOB_TAG)
                && entity.getPersistentDataContainer().has(mobKey, PersistentDataType.BYTE);
    }

    private Entity attacker(Entity damager) {
        if (damager instanceof Projectile projectile) {
            ProjectileSource source = projectile.getShooter();
            return source instanceof Entity entity ? entity : null;
        }
        return damager;
    }

    @EventHandler(priority = EventPriority.HIGHEST, ignoreCancelled = true)
    public void onTrialTarget(EntityTargetLivingEntityEvent event) {
        if (trialMob(event.getEntity()) && event.getTarget() != null
                && !validParticipantTarget(event.getTarget())
                && !(plugin.trialRescue()!=null&&plugin.trialRescue().mayTakeHit(event.getTarget(),event.getEntity())))event.setCancelled(true);
    }

    @EventHandler(priority = EventPriority.HIGHEST, ignoreCancelled = true)
    public void onTrialFriendlyDamage(EntityDamageByEntityEvent event) {
        if (trialMob(event.getEntity()) && trialMob(attacker(event.getDamager()))) {
            event.setCancelled(true);
            lastMobDamage.put(event.getEntity().getUniqueId(), "blocked_friendly_" + event.getCause());
        } else if (mobs.contains(event.getEntity().getUniqueId()) && !event.getEntity().getUniqueId().equals(tacticalTarget)
                && currentTactic() == TrialChallenge.Tactic.WARD) {
            event.setDamage(event.getDamage() * 0.70);
        }
    }

    @EventHandler(priority = EventPriority.HIGHEST, ignoreCancelled = true)
    public void onTrialOutgoingDamage(EntityDamageByEntityEvent event) {
        Entity source = attacker(event.getDamager());
        if (!trialMob(source)
                || !validParticipantTarget(event.getEntity() instanceof LivingEntity living ? living : null)) return;
        if (onboardingPractice) {
            event.setDamage(Math.min(2.0, event.getDamage()));
            return;
        }
        boolean rallied = mobs.contains(source.getUniqueId()) && !source.getUniqueId().equals(tacticalTarget)
                && currentTactic() == TrialChallenge.Tactic.RALLY;
        event.setDamage(event.getDamage() * difficulty.damage
                * (1.0 + Math.max(0, floor - 7) * 0.025) * (1.0 + 0.05 * challengeTier) * (rallied ? 1.20 : 1.0));
    }

    @EventHandler(priority = EventPriority.HIGHEST, ignoreCancelled = true)
    public void onTrialPotion(PotionSplashEvent event) {
        if (!trialMob(attacker(event.getPotion()))) return;
        for (LivingEntity affected : event.getAffectedEntities())
            if (trialMob(affected)) event.setIntensity(affected, 0);
    }

    @EventHandler(priority = EventPriority.HIGHEST, ignoreCancelled = true)
    public void onTrialProjectileLaunch(ProjectileLaunchEvent event) {
        Entity source = attacker(event.getEntity());
        if (!trialMob(source)) return;
        if (event.getEntity() instanceof SmallFireball fireball) {
            fireball.setIsIncendiary(false);
            fireball.addScoreboardTag(FIREBALL_TAG);
        }
        lastMobProjectileAt.put(source.getUniqueId(), System.currentTimeMillis());
    }

    @EventHandler(priority = EventPriority.MONITOR)
    public void onTrialFireballHit(ProjectileHitEvent event) {
        if (!(event.getEntity() instanceof SmallFireball fireball)
                || event.getHitBlock() == null || event.getHitBlockFace() == null) return;
        if (!fireball.getScoreboardTags().contains(FIREBALL_TAG) && !trialMob(attacker(fireball))) return;
        Block landing = event.getHitBlock().getRelative(event.getHitBlockFace());
        World world = landing.getWorld();
        int chunkX = landing.getX() >> 4, chunkZ = landing.getZ() >> 4;
        if (!inBuild(landing.getLocation()) || !world.isChunkLoaded(chunkX, chunkZ)) return;
        Material before = landing.getType();
        if (!before.isAir()) return;
        // Youer's NeoForge fireball can place fire after this event without a Bukkit ignite event.
        Bukkit.getScheduler().runTask(plugin, () -> {
            if (world.isChunkLoaded(chunkX, chunkZ) && isFire(landing.getType())) landing.setType(before, false);
        });
    }

    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void onTrialDamageAudit(EntityDamageEvent event) {
        if (!trialMob(event.getEntity())) return;
        String source = event.getCause().name();
        if (event instanceof EntityDamageByEntityEvent attack) {
            Entity actor = attacker(attack.getDamager());
            source += actor == null ? ":unknown" : ":" + actor.getType().name();
            if (actor instanceof LivingEntity && !trialMob(actor) && event.getFinalDamage()>0
                    && mobs.contains(event.getEntity().getUniqueId()) && inFloor(actor.getLocation(),floor))
                lastMobHurtAt.put(event.getEntity().getUniqueId(),System.currentTimeMillis());
        }
        lastMobDamage.put(event.getEntity().getUniqueId(), source);
    }

    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void onTrialAttackAudit(EntityDamageByEntityEvent event) {
        Entity source = attacker(event.getDamager());
        if (trialMob(source) && event.getEntity() instanceof LivingEntity living
                && validParticipantTarget(living))
            lastMobAttackAt.put(source.getUniqueId(), System.currentTimeMillis());
    }

    void audit(CommandSender sender) {
        sender.sendMessage("MC_DUNGEON_AUDIT floor=" + floor + " active="
                + (active || plugin.siteDungeons() != null && plugin.siteDungeons().hasActiveRuns())
                + " spawned=" + spawned + " towerActive=" + active);
        int count = 0;
        for (UUID id : mobs) {
            Entity entity = Bukkit.getEntity(id);
            if (!(entity instanceof Mob mob) || !entity.isValid() || mob.isDead()) continue;
            ItemStack hand = mob.getEquipment() == null ? null : mob.getEquipment().getItemInMainHand();
            LivingEntity target = mob.getTarget();
            sender.sendMessage("MC_DUNGEON_MOB floor=" + floor + " id=" + id + " type=" + mob.getType()
                    + " " + LocationOutput.fields(mob.getLocation()) + " inFloor=" + inFloor(mob.getLocation(), floor)
                    + " hand=" + (hand == null ? Material.AIR : hand.getType()) + " ai=" + mob.hasAI()
                    + " target=" + (target == null ? "none" : target.getType() + ":" + target.getUniqueId())
                    + " health=" + String.format(Locale.ROOT, "%.2f", mob.getHealth())
                    + " lastDamage=" + lastMobDamage.getOrDefault(id, "none")
                    + " lastProjectileMs=" + ageMs(lastMobProjectileAt.get(id))
                    + " lastDirectHitMs=" + ageMs(lastMobAttackAt.get(id)));
            count++;
        }
        sender.sendMessage("MC_DUNGEON_AUDIT_END floor=" + floor + " count=" + count);
    }

    private String ageMs(Long timestamp) {
        return timestamp == null ? "never" : Long.toString(Math.max(0L, System.currentTimeMillis() - timestamp));
    }

    void pruneChestDuplicates(Player player, boolean apply, CommandSender sender) {
        economy.pruneChestDuplicates(player, apply, sender);
    }

    void pruneBagDuplicates(Player player, boolean apply, CommandSender sender) {
        economy.pruneBagDuplicates(player, apply, sender);
    }

    private boolean isBossBarViewer(Player player) {
        return player != null && !ResidentCli.isResident(player.getUniqueId()) && player.isOnline() && !player.isDead()
                && player.getGameMode() != GameMode.SPECTATOR && participants.contains(player.getUniqueId())
                && inFloor(player.getLocation(), floor);
    }

    private void pruneBossBarAudience() {
        if (bossBar == null) return;
        for (Player viewer : bossBar.getPlayers()) {
            if (!isBossBarViewer(viewer)) bossBar.removePlayer(viewer);
        }
    }

    private void finishBossBar() {
        if (bossBar == null) return;
        bossBar.setProgress(0);
        clearBossBar();
    }

    private void updateBossBar() {
        if (bossBar == null || bossId == null) return;
        Entity entity = Bukkit.getEntity(bossId);
        if (!(entity instanceof Ravager ravager) || !ravager.isValid() || ravager.isDead()) {
            finishBossBar();
            return;
        }
        for (UUID id : participants) {
            Player player = ResidentCli.find(id);
            if (isBossBarViewer(player)) bossBar.addPlayer(player);
        }
        bossBar.setProgress(Math.max(0, Math.min(1, ravager.getHealth() / ravager.getMaxHealth())));
    }

    private static boolean bossRelic(ItemStack item) {
        return item != null && item.hasItemMeta() && item.getItemMeta().hasDisplayName()
                && "深渊裁决".equals(ChatColor.stripColor(item.getItemMeta().getDisplayName()));
    }

    private boolean hasBossRelic(UUID id, Player player) {
        for (ItemStack item : bonusItems(id)) if (bossRelic(item)) return true;
        for (ItemStack item : player.getInventory().getContents()) if (bossRelic(item)) return true;
        for (int slot = 0; slot < PagedPersonalStash.CAPACITY; slot++)
            if (bossRelic(plugin.getConfig().getItemStack(stashPath(id, slot)))) return true;
        return false;
    }

    private int rareGearMisses(UUID id, Difficulty played) {
        int previous = plugin.getConfig().getInt(RARE_MISSES + id, 0);
        int current = plugin.getConfig().getInt(RARE_GEAR_MISSES + id + "." + played.id, previous);
        return Math.clamp(current, 0, TrialRewardPolicy.pityAfter(played.ordinal()));
    }

    private void lootProgress(Player player, boolean json) {
        UUID id = player.getUniqueId();
        int index = Math.max(0, plugin.getConfig().getInt(EQUIPMENT_INDEX + id, 0));
        int clears = Math.max(0, plugin.getConfig().getInt(BOSS_CLEARS + id, 0));
        DungeonLoot.Bonus next = DungeonLoot.equipmentPreview(index);
        String nextName = ChatColor.stripColor(next.item().getItemMeta().getDisplayName());
        long gameDay = world().getFullTime() / 24000L;
        String date = java.time.LocalDate.now(DailyShop.ZONE).toString();
        List<String> claimedFloors = new ArrayList<>();
        for (int n = 1; n <= maxFloor(); n++)
            if (dailyPayout(id, n, date, gameDay).clears() > 0)
                claimedFloors.add(Integer.toString(n));
        int[] available = new int[DungeonLoot.EQUIPMENT_CYCLE];
        int[] stored = new int[DungeonLoot.EQUIPMENT_CYCLE];
        int[] pending = new int[DungeonLoot.EQUIPMENT_CYCLE];
        countTrialEquipment(available, Arrays.asList(player.getInventory().getContents()));
        countTrialEquipment(stored, Arrays.asList(stashSnapshot(id).items()));
        countTrialEquipment(pending, bonusItems(id));
        int owned = 0;
        var collection = json ? new com.google.gson.JsonObject() : null;
        for (int piece = 0; piece < DungeonLoot.EQUIPMENT_CYCLE; piece++) {
            if (available[piece] + stored[piece] + pending[piece] > 0) owned++;
            if (collection == null) continue;
            var counts = new com.google.gson.JsonObject();
            counts.addProperty("carried", available[piece]);
            counts.addProperty("stash", stored[piece]);
            counts.addProperty("pending", pending[piece]);
            collection.add(DungeonLoot.equipmentId(piece), counts);
        }
        Difficulty preview = isParticipant(player) ? difficulty : chosenDifficulty(player);
        boolean introductory = isParticipant(player) ? introductoryEntrants.contains(id) : lowTrialExperience(id);
        RewardScale previewScale = RewardScale.forRun(rewardReference(player), preview, introductory);
        player.sendMessage(ChatColor.GOLD + "试炼轮换装备已查到 " + owned + "/" + DungeonLoot.EQUIPMENT_CYCLE
                + " 种（随身、个人箱十页及待入箱）。下一件轮换预览：" + nextName
                + "。第 6、10 层的首通会推进轮换，冒险及末日符合领奖条件时可继续收集。");
        player.sendMessage(ChatColor.AQUA + "普通档匹配本人难度时可领当日补给和材料；冒险及末日从第 4 层起有装备奖池，第 8 层起可能出卓越，"
                + "末日第 12 层起可能出传奇。北京时间每日零点刷新，每人每层至多一份物资；同档第二次只发半额金币（取整），之后只记通关。升档可补金币差额。");
        if (introductory) player.sendMessage(ChatColor.AQUA + "你有初训保护，按本场实际难度领取补给及奖池，每层首次领取还多得一笔金币。");
        player.sendMessage(ChatColor.AQUA + "当前按" + preview.label + "预览。"
                + lootChanceSummary(4, preview) + lootChanceSummary(8, preview) + lootChanceSummary(15, preview)
                + "几率为难度折扣及保底前。逐层查询：/mycli arena loot --json。");
        player.sendMessage(ChatColor.GRAY + "已领取 " + claimedFloors.size() + " 层；装备位置用 /mycli arena stash list <1–10>，待入箱用 /mycli arena rewards list。");
        int summitGrade = plugin.getConfig().getInt(SUMMIT_AWARDS + id, -1);
        boolean summitReady = maxFloor() == FINAL_FLOOR && TrialRewardPolicy.summitUpgrade(
                FINAL_FLOOR, preview.ordinal(), summitGrade,
                previewScale.gap() == 0 || !plugin.getConfig().contains(DAILY_CLAIMS + id + "." + FINAL_FLOOR));
        if (maxFloor() == FINAL_FLOOR)
            player.sendMessage(ChatColor.GOLD + "第15层登顶保底 · " + preview.label + "：「"
                    + DungeonLoot.summitCache(preview.ordinal()).label() + "」"
                    + (summitReady ? "，符合条件登顶后发放。" : "，本档暂无可领的登顶保底，详情看推荐难度。"));
        if (json) {
            var detail = new com.google.gson.JsonObject();
            detail.addProperty("schemaVersion", 2);
            detail.addProperty("difficulty", preview.id);
            detail.addProperty("rewardDate", date);
            detail.addProperty("rewardZone", DailyShop.ZONE.getId());
            detail.addProperty("rewardPercent", previewScale.percent());
            detail.addProperty("introductoryProtection", introductory);
            if (preview != Difficulty.NORMAL) {
                detail.addProperty("rareMisses", rareGearMisses(id, preview));
                detail.addProperty("rarePityAfterMisses", TrialRewardPolicy.pityAfter(preview.ordinal()));
            }
            detail.addProperty("rotationPiecesFound", owned);
            detail.addProperty("rotationPiecesTotal", DungeonLoot.EQUIPMENT_CYCLE);
            detail.add("rotation", collection);
            if (maxFloor() == FINAL_FLOOR) {
                var summit = new com.google.gson.JsonObject();
                summit.addProperty("eligible", summitReady);
                summit.addProperty("rewardName", DungeonLoot.summitCache(preview.ordinal()).label());
                summit.addProperty("achievement", summitAchievement(player));
                summit.addProperty("highestRewardedDifficulty", summitGrade < 0 || summitGrade >= Difficulty.values().length
                        ? "" : Difficulty.values()[summitGrade].id);
                detail.add("summit", summit);
            }
            var rates = new java.util.LinkedHashMap<Integer, TrialRewardPolicy.Rates>();
            var nextPayouts = new com.google.gson.JsonObject();
            int previewTier = isParticipant(player) ? challengeTier : TrialChallenge.tier(preview.ordinal(), clearedMilestone(player));
            for (int n = 1; n <= maxFloor(); n++) {
                if (n == REST_FLOOR) continue;
                rates.put(n, TrialRewardPolicy.rates(n, preview.ordinal()));
                var payout = TrialRewardPolicy.payout(dailyPayout(id, n, date, gameDay),
                        !plugin.getConfig().contains(DAILY_CLAIMS + id + "." + n), previewScale.gap(),
                        fullFloorCoins(n, preview, previewTier), introductory && hasUnclaimedIntroductoryCoins(id, n));
                var row = new com.google.gson.JsonObject();
                row.addProperty("coins", payout.coins());
                row.addProperty("introductoryCoins", payout.introductoryCoins());
                row.addProperty("itemsEligible", payout.items());
                row.addProperty("reason", payout.reason());
                nextPayouts.add(Integer.toString(n), row);
            }
            detail.addProperty("previewParty", isParticipant(player) ? "current_run" : "solo");
            detail.add("nextPayoutByFloor", nextPayouts);
            detail.add("baseRatesPercent", JSON.toJsonTree(rates));
            player.sendMessage("MC_TRIAL_LOOT " + detail);
        }
        player.sendMessage("MC_DUNGEON_SET schemaVersion=2 equipmentIndex=" + index
                + " next=minecraft:" + next.item().getType().name().toLowerCase(Locale.ROOT)
                + " nextName=" + DungeonLoot.equipmentId(index)
                + " bossClears=" + clears
                + " pendingItems=" + queuedItems(id) + " gameDay=" + gameDay
                + " claimedFloors=" + String.join(",", claimedFloors) + " rewardDate=" + date
                + " dailyItemAwardsPerFloor=1 dailyCoinClearsPerFloor=2 enchantments=random_on_reward enchantmentSchemaVersion=1 rewardProfile=village_training_v5 normalRepeatEquipment=false normalLegendary=false");
    }

    private String lootChanceSummary(int floor, Difficulty preview) {
        if (floor > maxFloor()) return "";
        var rates = TrialRewardPolicy.rates(floor, preview.ordinal());
        return "第 " + floor + " 层装备 " + rates.gear() + "%（其中卓越 " + rates.excellent()
                + "%、传奇 " + rates.legendary() + "%）。";
    }

    private static void countTrialEquipment(int[] counts, Iterable<ItemStack> items) {
        for (ItemStack item : items) {
            int index = DungeonLoot.equipmentIndex(item);
            if (index >= 0) counts[index] += item.getAmount();
        }
    }

    private void layout(Player player) {
        boolean participant = active && participants.contains(player.getUniqueId());
        int room = participant ? floorAt(player.getLocation()) : 0;
        if (room == 0 || room != floor) {
            player.sendMessage("MC_DUNGEON_LAYOUT participant=false reason=not_in_active_room");
            player.sendMessage("§e你不在本人活动房间；/mycli arena status 查参赛和楼层，未开场请从入口启动，不要跨层找怪。");
            return;
        }
        String hazard = switch (room) {
            case 12 -> "shallow_water";
            case 13 -> "contained_lava";
            case 14 -> "magma_and_pressure_lamps";
            default -> room >= 11 ? "cover_and_raised_platforms" : "none";
        };
        player.sendMessage("MC_DUNGEON_LAYOUT participant=true floor=" + room
                + " theme=" + THEMES.get(room - 1).name() + " dimension=minecraft:overworld"
                + " centerX=" + floorX(room) + " floorY=" + Y[room - 1] + " centerZ=" + floorZ(room)
                + " radius=" + radius(room) + " hazard=" + hazard
                + " centerLaneX=" + floorX(room) + " chestX=" + chestX(room)
                + " chestY=" + (Y[room - 1] + 1) + " chestZ=" + chestZ(room));
    }

    private static int fullFloorCoins(int floor, Difficulty difficulty, int tier) {
        return (difficulty.walletBonus + tier) * (floor >= 11 ? 2 : 1);
    }

    private TrialRewardPolicy.Daily dailyPayout(UUID owner, int layer, String date, long gameDay) {
        String path = FLOOR_PAYOUTS + owner + "." + layer;
        var config = plugin.getConfig();
        if (date.equals(config.getString(path + ".date")))
            return new TrialRewardPolicy.Daily(config.getInt(path + ".clears"),
                    config.getInt(path + ".peakCoins"), config.getBoolean(path + ".itemsIssued"), config.getBoolean(path + ".legacyPaid"));
        if (!config.contains(path) && config.getLong(DAILY_CLAIMS + owner + "." + layer, Long.MIN_VALUE) == gameDay)
            return TrialRewardPolicy.Daily.LEGACY_PAID;
        return TrialRewardPolicy.Daily.EMPTY;
    }

    private TrialRewardPolicy.FloorSettlement rewardFloor() {
        List<LootReceipt> receipts = new ArrayList<>();
        String date = java.time.LocalDate.now(DailyShop.ZONE).toString();
        long gameDay = world().getFullTime() / 24000L;
        int credited = 0;
        int itemRecipients = 0, coinRecipients = 0, pendingCoins = 0;
        boolean replayed = false;
        // Use the same actual, de-duplicated, present seats for proof and awards.
        // A stand-in for a maid, a spectator or an absent teammate cannot be a second participant.
        var finishers = new ArrayList<Player>();
        for (UUID id : rescueSeats()) {
            Player p = ResidentCli.find(id);
            if (p == null || !p.isOnline() || p.isDead() || plugin.isDowned(p) || plugin.isObserver(p)
                    || (p.getGameMode() != GameMode.SURVIVAL && p.getGameMode() != GameMode.ADVENTURE)
                    || !inFloor(p.getLocation(), floor)) continue;
            finishers.add(p);
        }
        var team = List.copyOf(finishers);
        for (Player p : team) {
            UUID id = p.getUniqueId();
            String path = FLOOR_PAYOUTS + id + "." + floor;
            if (runId.equals(plugin.getConfig().getString(path + ".run"))) {
                economy.deliverTrialCoins(p);
                replayed = true;
                continue;
            }
            // Practice still counts for exploration and accepted contracts.
            long companionHit = team.size() < 2 && plugin.trialRescue() != null
                    ? plugin.trialRescue().companionClear(p, rescueKey()+":"+floor, at->inFloor(at,floor)) : 0L;
            plugin.guildFloorCleared(p, floor, team, companionHit, runId);
            String claimPath = DAILY_CLAIMS + id + "." + floor;
            boolean firstClear = !plugin.getConfig().contains(claimPath);
            Difficulty recommended = rewardReference(p);
            boolean introductory = introductoryEntrants.contains(id);
            RewardScale scale = RewardScale.forRun(recommended, difficulty, introductory);
            var prior = dailyPayout(id, floor, date, gameDay);
            int baseCoins = fullFloorCoins(floor, difficulty, challengeTier);
            var payout = TrialRewardPolicy.payout(prior, firstClear, scale.gap(), baseCoins,
                    introductory && hasUnclaimedIntroductoryCoins(id, floor));
            if (prior == TrialRewardPolicy.Daily.LEGACY_PAID)
                p.sendMessage(ChatColor.YELLOW + "本层已有旧版当日领奖记录。北京时间次日零点恢复完整奖励。");
            receipts.add(new LootReceipt(p, "MC_DUNGEON_LOOT floor=" + floor + " category=level_scaling"
                    + " adventurerRank=" + plugin.adventurerRank(p)
                    + " recommendedDifficulty=" + recommended.id
                    + " runDifficulty=" + difficulty.id + " rewardPercent=" + (!firstClear && scale.gap() >= 2 ? 0 : scale.percent())
                    + " firstClear=" + firstClear + " introductoryProtection=" + introductory
                    + " repeatedGear=" + (payout.items() && scale.gap() == 0
                            && TrialRewardPolicy.milestone(floor, difficulty.ordinal(), false))));
            if (payout.items()) grantFloorItems(p, firstClear, scale, receipts);
            boolean summit = TrialRewardPolicy.summitUpgrade(floor, difficulty.ordinal(),
                    plugin.getConfig().getInt(SUMMIT_AWARDS + id, -1), scale.gap() == 0 || firstClear);
            if (summit) {
                storeBossCache(p, DungeonLoot.summitCache(difficulty.ordinal()), "summit", receipts);
                plugin.getConfig().set(SUMMIT_AWARDS + id, difficulty.ordinal());
            }
            if (floor == 3) plugin.teachArenaSkills(p);
            if (floor == BASE_FLOORS && expanded && !p.getPersistentDataContainer().has(checkpointKey, PersistentDataType.BYTE)) {
                p.getPersistentDataContainer().set(checkpointKey, PersistentDataType.BYTE, (byte) 1);
                p.saveData();
                p.sendMessage(ChatColor.GOLD + "已解锁第七层灯火驿站直达；今后可在罗盘或 /mycli arena rest 进入。");
            }
            plugin.getConfig().set(claimPath, gameDay);
            plugin.getConfig().set(path + ".date", date);
            plugin.getConfig().set(path + ".run", runId);
            plugin.getConfig().set(path + ".clears", payout.next().clears());
            plugin.getConfig().set(path + ".peakCoins", payout.next().peakCoins());
            plugin.getConfig().set(path + ".itemsIssued", payout.next().itemsIssued());
            plugin.getConfig().set(path + ".legacyPaid", payout.next().legacyPaid() ? true : null);
            if (payout.introductoryCoins() > 0) plugin.getConfig().set(path + ".introductory-coins-issued", true);
            String coinRequest = economy.recordTrialCoins(id, runId, floor, payout.coins());
            plugin.saveConfig(); // Commit items, entitlement and the stable coin request together.
            boolean coinsPaid = economy.deliverTrialCoins(p).contains(coinRequest);
            boolean itemsQueued = payout.items() || summit;
            boolean rewarded = coinsPaid || itemsQueued;
            if (itemsQueued) itemRecipients++;
            if (coinsPaid) coinRecipients++;
            else if (payout.coins() > 0) pendingCoins++;
            receipts.add(new LootReceipt(p, "MC_DUNGEON_LOOT floor=" + floor + " category=" + payout.reason()
                    + " rewardDate=" + date + " runId=" + runId + " challengeTier=" + challengeTier
                    + " coinsDue=" + payout.coins() + " introductoryCoins=" + payout.introductoryCoins()
                    + " itemsEligible=" + payout.items() + " summitAward=" + summit + " credited=" + rewarded
                    + " coinsConfirmed=" + coinsPaid));
            String coinSummary = coinsPaid ? "金币 +" + payout.coins() : payout.coins() > 0 ? "金币待结算" : "";
            String summary = summit ? difficulty.label + "登顶宝藏已登记，优先入个人箱" + (coinSummary.isEmpty() ? "" : "，" + coinSummary)
                    : payout.items() ? "物品奖励已登记，打开个人箱时入箱" + (coinSummary.isEmpty() ? "" : "，" + coinSummary)
                    : coinsPaid ? "本层" + coinSummary
                    : payout.coins() > 0 ? "本层金币待结算，原凭据已保存"
                    : payout.reason().equals("practice") ? "本层练习，推荐挑战" + recommended.label + "或其他遗迹" : "本层今日奖励已领，可挑战其他遗迹";
            p.sendTitle(ChatColor.GOLD + (summit ? "解锁称号 · " + summitAchievement(p) : "第 " + floor + " 层过关"),
                    ChatColor.YELLOW + summary, 5, summit ? 95 : 55, 10);
            p.sendMessage(ChatColor.GOLD + summary + (payout.items() || summit ? "。免费查余量、武器及补给：" + PersonalStashOverview.COMMAND : "。"));
            if (rewarded) credited++;
        }
        persistRun();
        for (LootReceipt receipt : receipts) receipt.recipient().sendMessage(receipt.message() + attribution(receipt.recipient()));
        plugin.getLogger().info("Dungeon floor reward: floor=" + floor + ", difficulty=" + difficulty.id
                + ", credited=" + credited + ", itemsQueued=" + itemRecipients + ", coinsConfirmed=" + coinRecipients
                + ", coinsPending=" + pendingCoins + ", replayed=" + replayed);
        return new TrialRewardPolicy.FloorSettlement(itemRecipients, coinRecipients, pendingCoins, replayed);
    }

    private void grantFloorItems(Player p, boolean firstClear, RewardScale scale, List<LootReceipt> receipts) {
        UUID id = p.getUniqueId();
        for (Loot loot : THEMES.get(floor - 1).rewards()) {
            String path = rewardPath(id, loot.material());
            plugin.getConfig().set(path, plugin.getConfig().getInt(path, 0)
                    + scale.stack(loot.amount()));
        }
        if (scale.bonusRoll()) {
            int misses = rareGearMisses(id, difficulty);
            DungeonLoot.Bonus bonus = DungeonLoot.roll(floor, misses, difficulty.ordinal());
            if (TrialRewardPolicy.rates(floor, difficulty.ordinal()).rare() > 0) {
                String pityPath = RARE_GEAR_MISSES + id + "." + difficulty.id;
                plugin.getConfig().set(pityPath,
                        bonus != null && bonus.rare() ? 0
                                : Math.min(TrialRewardPolicy.pityAfter(difficulty.ordinal()), misses + 1));
                // The old counter was shared. Carry it over once to the
                // first difficulty that actually rolls for rare gear.
                if (plugin.getConfig().getInt(RARE_MISSES + id, 0) != 0)
                    plugin.getConfig().set(RARE_MISSES + id, 0);
            }
            if (bonus != null) storeBonus(p, plugin.engraveTrialReward(p, bonus, floor), receipts);
        } else {
            receipts.add(new LootReceipt(p, "MC_DUNGEON_LOOT floor=" + floor
                    + " category=bonus_skipped reason=below_recommended_difficulty"));
        }
        List<DungeonLoot.Bonus> supplies = firstClear ? DungeonLoot.supplies(floor) : List.of();
        if (!supplies.isEmpty()) {
            List<ItemStack> guaranteed = bonusItems(id);
            for (DungeonLoot.Bonus supply : supplies) {
                ItemStack item = supply.item().clone();
                item.setAmount(scale.stack(item.getAmount()));
                guaranteed.add(item);
                p.sendMessage(ChatColor.GREEN + "本层补给：" + supply.label()
                        + (item.getAmount() == supply.item().getAmount() ? "" : "（按等级调整为 ×" + item.getAmount() + "）")
                        + "，已登记待入个人箱。");
                receipts.add(new LootReceipt(p, "MC_DUNGEON_LOOT floor=" + floor + " category=supply item=minecraft:"
                        + item.getType().name().toLowerCase(Locale.ROOT)
                        + " count=" + item.getAmount()));
            }
            plugin.getConfig().set(BONUS_ITEMS + id, guaranteed);
        }
        int setIndex = Math.max(0, plugin.getConfig().getInt(EQUIPMENT_INDEX + id, 0));
        DungeonLoot.Bonus milestone = TrialRewardPolicy.milestone(floor, difficulty.ordinal(), firstClear)
                && (scale.gap() == 0 || firstClear)
                ? DungeonLoot.milestone(floor, setIndex,difficulty.ordinal()) : null;
        if (milestone != null) {
            List<ItemStack> guaranteed = bonusItems(id);
            guaranteed.add(milestone.item());
            plugin.getConfig().set(BONUS_ITEMS + id, guaranteed);
            if (floor == 6 || floor == BOSS_FLOOR)
                plugin.getConfig().set(EQUIPMENT_INDEX + id, setIndex + 1);
            p.sendMessage((milestone.rare() ? ChatColor.LIGHT_PURPLE : ChatColor.GREEN)
                    + "本层保底装备：" + milestone.label() + "，已登记待入个人箱。"
                    + (floor == 6 || floor == BOSS_FLOOR ? " /mycli arena loot 可查套装进度。" : ""));
            receipts.add(new LootReceipt(p, "MC_DUNGEON_LOOT floor=" + floor + " category=milestone item=minecraft:"
                    + milestone.item().getType().name().toLowerCase(Locale.ROOT)
                        + " equipmentIndex=" + (floor == 6 || floor == BOSS_FLOOR ? setIndex : -1)
                        + DungeonLoot.enchantmentFields(milestone.item())));
        }
        if (floor == BOSS_FLOOR && (scale.gap() == 0 || firstClear)) {
            int clears = plugin.getConfig().getInt(BOSS_CLEARS + id, -1);
            if (clears < 0) clears = hasBossRelic(id, p) ? 1 : 0;
            plugin.getConfig().set(BOSS_CLEARS + id, clears + 1);
            if (clears == 0) storeBossCache(p, DungeonLoot.bossCache(0, difficulty.ordinal()), "boss", receipts);
        }
        if (floor == FINAL_FLOOR && (scale.gap() == 0 || firstClear)) {
            int clears = plugin.getConfig().getInt(FINAL_CLEARS + id, 0);
            plugin.getConfig().set(FINAL_CLEARS + id, clears + 1);
        }
    }

    private void storeBonus(Player player, DungeonLoot.Bonus bonus, List<LootReceipt> receipts) {
        UUID id = player.getUniqueId();
        List<ItemStack> queue = bonusItems(id);
        if (queue.size() >= MAX_BONUS_QUEUE && !bonus.rare()) {
            String path = rewardPath(id, Material.EMERALD);
            plugin.getConfig().set(path, plugin.getConfig().getInt(path, 0) + 1);
            player.sendMessage(ChatColor.YELLOW + "普通奖励队列已满，额外战利品折成绿宝石 ×1；稀有装备继续保留在队列。");
            receipts.add(new LootReceipt(player, "MC_DUNGEON_LOOT floor=" + floor
                    + " category=converted item=minecraft:emerald"));
            return;
        }
        queue.add(bonus.item());
        plugin.getConfig().set(BONUS_ITEMS + id, queue);
        player.sendMessage((bonus.rare() ? ChatColor.LIGHT_PURPLE : ChatColor.AQUA)
                + "本层额外战利品：" + bonus.label() + "，已登记待入个人箱。");
        receipts.add(new LootReceipt(player, "MC_DUNGEON_LOOT floor=" + floor + " category="
                + (bonus.rare() ? "rare" : "extra") + " tier=" + bonus.tier()
                + " item=minecraft:" + bonus.item().getType().name().toLowerCase(Locale.ROOT)
                + " count=" + bonus.item().getAmount() + DungeonLoot.enchantmentFields(bonus.item())
                + plugin.weaponRewardFields(bonus.item())));
    }

    private void storeBossCache(Player player, DungeonLoot.Bonus cache, String category, List<LootReceipt> receipts) {
        UUID id = player.getUniqueId();
        List<ItemStack> queue = bonusItems(id);
        queue.addFirst(cache.item());
        plugin.getConfig().set(BONUS_ITEMS + id, queue);
        player.sendMessage(ChatColor.LIGHT_PURPLE + "首领宝藏：" + cache.label() + "，已登记待入个人箱。");
        receipts.add(new LootReceipt(player, "MC_DUNGEON_LOOT floor=" + floor + " category=" + category
                + " item=minecraft:" + cache.item().getType().name().toLowerCase(Locale.ROOT)
                + " clear=1" + DungeonLoot.enchantmentFields(cache.item())));
    }

    private void recordEnding(UUID id, long revision, String outcome, String reason,
                              long endedAt, boolean won, boolean returnPending) {
        var config = plugin.getConfig();
        config.set(OWN_OUTCOME + id, null);
        config.createSection(OWN_OUTCOME + id, Map.of(
                "run", runId, "revision", revision, "floor", floor, "outcome", outcome,
                "status", won ? "completed" : "cancelled", "reason", reason, "endedAt", endedAt,
                "returnPending", returnPending));
    }

    private void sendEnding(Player player) {
        var receipt = ownOutcome(player);
        receipt.addProperty("schemaVersion", TRIAL_SCHEMA_VERSION);
        receipt.addProperty("activityType", "trial_tower");
        player.sendMessage("MC_TRIAL_RESULT " + receipt);
    }

    private void finish(boolean won, String reason, String message) {
        if (!active) return;
        Set<UUID> endedParticipants = Set.copyOf(participants);
        long endedAt = System.currentTimeMillis();
        long revision = committedRun != null && runId.equals(committedRun.run())
                ? Math.incrementExact(runRevision) : 1;
        boolean practiceCompleted = won && isOnboardingPractice();
        String outcome = practiceCompleted ? "practice_completed" : won ? "won"
                : "player_left".equals(reason) ? "cancelled" : "failed";
        boolean practiceFailure = isOnboardingPractice() && !won && reason.equals("party_defeated");
        boolean updateGlobalCooldown = !practiceCompleted && !practiceFailure;
        boolean escortOut = !won && reason.equals("party_defeated")
                && plugin.trialRescue()!=null && plugin.trialRescue().fallen(rescueKey());
        commitTrial(() -> {
            var config = plugin.getConfig();
            config.set("dungeon-last-outcome", outcome);
            config.set("dungeon-last-finish-floor", floor);
            config.set("dungeon-last-finish-reason", reason);
            config.set("dungeon-last-participants", endedParticipants.stream().map(UUID::toString).toList());
            for (UUID id : endedParticipants) {
                recordEnding(id, revision, outcome, reason, endedAt, won, won || escortOut);
                if (practiceCompleted && runId.equals(config.getString(FLOOR_PAYOUTS + id + ".1.run")))
                    config.set(PRACTICE_CLEAR + id, runId);
                if (practiceFailure) config.set(OWN_OUTCOME + id + ".practiceRetryAt", endedAt + PRACTICE_RETRY_MS);
            }
            if (updateGlobalCooldown) config.set("dungeon-last-run", endedAt);
            config.set(RUN_STATE, null);
        });
        if (plugin.trialRescue() != null) plugin.trialRescue().releaseTeam(rescueKey(), rescueExit());
        plugin.getLogger().info("Dungeon finished: won=" + won + ", floor=" + floor
                + ", reason=" + reason + ", remaining=" + mobs.size() + ", message=" + message);
        cleanupMobs();
        active = false;
        requestTowerReset();
        advanceAt = 0;
        pausedAt = 0;
        outsideSince = 0;
        participants.clear();
        if (updateGlobalCooldown) lastRun = endedAt;
        onboardingPractice = false;
        for (UUID id : endedParticipants) {
            Player player = ResidentCli.find(id);
            if (player == null || !player.isOnline()) continue;
            player.sendMessage((won ? ChatColor.GREEN : ChatColor.YELLOW) + "【试炼塔·结算】" + message);
            if (practiceFailure) player.sendMessage("§e首战练习可在 20 秒后再试，已经获得的主线击杀进度保留。");
            sendEnding(player);
            if (won) {
                player.sendMessage(practiceCompleted
                        ? "§a现在自动返回地面试炼平台，奖励已经登记。"
                        : "§a30 秒后自动返回地面试炼平台，奖励已经登记。");
                plugin.agentCoach().rememberAdventure(player, practiceCompleted ? "首战练习已经完成" : "本场试炼塔已经通关");
            }
        }
        if (won || escortOut) for (UUID id : endedParticipants) {
            Player player = ResidentCli.find(id);
            if (player != null) returnWinner(player);
        }
    }

    /** The terminal receipt also owns return delivery, including a fallen companion. Never grant rewards here. */
    private void returnWinner(Player player) {
        UUID id = player.getUniqueId();
        String path = OWN_OUTCOME + id;
        var config = plugin.getConfig();
        String outcome = config.getString(path + ".outcome", "");
        boolean practiceCompleted = "practice_completed".equals(outcome);
        boolean escortOut = "failed".equals(outcome) && "party_defeated".equals(config.getString(path+".reason"));
        if (!config.getBoolean(path + ".returnPending", false)
                || !("won".equals(outcome) || practiceCompleted || escortOut)) return;
        if (!player.isOnline() || player.isDead() || plugin.isDowned(player)
                || plugin.isObserver(player) || !plugin.nativeRpgMayAct(player) || isParticipant(player)) return;
        long now = System.currentTimeMillis();
        long remaining = config.getLong(path + ".endedAt", 0)
                + (practiceCompleted || escortOut ? 0 : RETURN_DELAY_MS) - now;
        if (remaining > 0) {
            if (floorAt(player.getLocation()) > 0)
                player.sendActionBar(net.kyori.adventure.text.Component.text("试炼塔已通关 · " + ((remaining + 999) / 1000) + " 秒后返回地面"));
            return;
        }
        Long previous = returnAttemptAt.get(id);
        if (previous != null && now - previous < RETURN_RETRY_MS) return;
        returnAttemptAt.put(id, now);
        try {
            Location landing = rescueExit();
            boolean arrived = sameWorld(player.getLocation()) && player.getLocation().distanceSquared(landing) < 4;
            if (floorAt(player.getLocation()) > 0) {
                // Respect protection/teleport cancellation; do not put players inside blocks.
                Material support = landing.clone().subtract(0, 1, 0).getBlock().getType();
                if (landing.getBlock().getType() != Material.AIR
                        || landing.clone().add(0, 1, 0).getBlock().getType() != Material.AIR
                        || !support.isSolid() || support == Material.MAGMA_BLOCK
                        || support == Material.CAMPFIRE || support == Material.SOUL_CAMPFIRE) {
                    if (previous == null) player.sendMessage(ChatColor.YELLOW + "【试炼塔·返程待处理】入口平台落点受阻，服务器会自动重试。请联系服主清理入口，不要拆保护建筑。");
                    return;
                }
                arrived = player.teleport(landing) && sameWorld(player.getLocation())
                        && player.getLocation().distanceSquared(landing) < 4;
                if (!arrived) {
                    if (previous == null) player.sendMessage(ChatColor.YELLOW + "【试炼塔·返程待处理】本次传送未到达，服务器会自动重试。也可 /mycli arena leave 返回入口。");
                    return;
                }
            }
            // Save the position before consuming the return marker. A restart may retry
            // a pending return, but must not lose the only durable way out of the tower.
            player.saveData();
            String status = arrived ? "arrived" : "left_independently";
            commitTrial(() -> {
                config.set(path + ".returnPending", false);
                config.set(path + ".returnStatus", status);
            });
            returnAttemptAt.remove(id);
            if (bossBar != null && !ResidentCli.isResident(player.getUniqueId())) bossBar.removePlayer(player);
            if (arrived && escortOut) player.sendMessage("§e本场战败，已返回试炼平台。");
            else if (arrived) player.sendMessage(ChatColor.GREEN + "【试炼塔·返程完成】已自动返回入口平台；奖励保存在个人箱子，可用 /mycli arena stash 查看。");
            var receipt = ownOutcome(player);
            receipt.addProperty("schemaVersion", TRIAL_SCHEMA_VERSION);
            receipt.addProperty("activityType", "trial_tower");
            player.sendMessage("MC_TRIAL_RETURN " + receipt);
        } catch (RuntimeException failure) {
            if (previous == null) {
                plugin.getLogger().warning("Trial return remains pending for " + id + ": " + failure.getClass().getSimpleName());
                player.sendMessage(ChatColor.YELLOW + "【试炼塔·返程待确认】奖励和返程记录已保留，服务器会自动核对重试；无需重新挑战。");
            }
            return;
        }
        if (onLobbyPlatform(player)) showOuting(player,outing(player,true));
    }

    private String rescueKey() { return "tower:" + runId; }
    String challengeContext(UUID id) { return active&&participants.contains(id)?rescueKey()+":"+floor:""; }
    boolean circleRoom(Player player, Location ground) {
        return isParticipant(player) && pausedAt == 0 && spawned && !cleared
            && floorAt(player.getLocation()) == floor && floorAt(ground) == floor;
    }
    boolean activeCircleRoom(Location ground) { return active && floorAt(ground) == floor; }
    private boolean waveCleared() {
        return cleared || spawned && mobs.stream().noneMatch(uuid -> {
            Entity e = Bukkit.getEntity(uuid); return e instanceof LivingEntity l && e.isValid() && !l.isDead();
        });
    }
    private Location rescueExit() { return safeGatheringLanding(); }
    private Set<UUID> rescueSeats(){
        var rescue=plugin.trialRescue();
        return rescue==null?Set.copyOf(participants):rescue.seats(rescueKey(),participants);
    }
    TrialRescueManager.Team rescueTeam(UUID id) {
        if (!active || !participants.contains(id)) return null;
        return new TrialRescueManager.Team(rescueKey(), rescueSeats(), at -> inFloor(at, floor), pausedAt > 0,
                this::waveCleared,
                () -> finish(false, "party_defeated", "全队已倒下，本次试炼失败并撤回入口；已赢得的奖励保留在个人箱。"), rescueExit());
    }

    private void announce(String message) {
        for (UUID id : participants) {
            Player p = ResidentCli.find(id);
            if (p != null && p.isOnline()) p.sendMessage("§6【试炼塔·第" + floor + "层】§r " + message);
        }
    }

    private String rewardPath(UUID id, Material material) {
        return REWARDS + id + "." + material.name().toLowerCase(Locale.ROOT);
    }

    private List<ItemStack> bonusItems(UUID id) {
        List<ItemStack> result = new ArrayList<>();
        List<?> saved = plugin.getConfig().getList(BONUS_ITEMS + id);
        if (saved != null) for (Object entry : saved) {
            if (entry instanceof ItemStack item) result.add(item.clone());
            else plugin.getLogger().warning("Ignored invalid personal dungeon item: player=" + id);
        }
        return result;
    }
    boolean queueGuildRewards(UUID id, int emeralds, Material bonus, int bonusCount) {
        if (emeralds <= 0 || bonus == null || !bonus.isItem() || bonusCount <= 0 || bonusCount > 64) return false;
        long emeraldTotal = (long) pending(id, Material.EMERALD) + emeralds;
        boolean standardBonus = List.of(REWARD_TYPES).contains(bonus);
        long bonusTotal = standardBonus ? (long) pending(id, bonus) + bonusCount : 0;
        if (bonus == Material.EMERALD) emeraldTotal += bonusCount;
        if (emeraldTotal < 0 || bonusTotal < 0
                || emeraldTotal > Integer.MAX_VALUE || bonusTotal > Integer.MAX_VALUE) return false;
        List<ItemStack> extra = null;
        if (!standardBonus) {
            extra = bonusItems(id);
            if (extra.size() >= MAX_BONUS_QUEUE) return false;
            extra.add(new ItemStack(bonus, bonusCount));
        }
        plugin.getConfig().set(rewardPath(id, Material.EMERALD), (int) emeraldTotal);
        if (standardBonus && bonus != Material.EMERALD)
            plugin.getConfig().set(rewardPath(id, bonus), (int) bonusTotal);
        if (extra != null) plugin.getConfig().set(BONUS_ITEMS + id, extra);
        return true;
    }
    private int pending(UUID id, Material material) {
        return plugin.getConfig().getInt(rewardPath(id, material), 0);
    }
    boolean queuePurchased(UUID id, ItemStack item) {
        List<ItemStack> queue = bonusItems(id);
        if (queue.size() >= MAX_BONUS_QUEUE) return false;
        queue.add(item.clone());
        plugin.getConfig().set(BONUS_ITEMS + id, queue);
        return true;
    }
    private static String storyRewardReceipt(UUID owner, String chapter) {
        return "story-reward-receipts." + owner + "." + RpgStoryRules.id(chapter);
    }
    private boolean storyRewardCommitUnknown() {
        return Boolean.TRUE.equals(DurableConfigStore.audit(plugin).get("commitUnknown"));
    }
    StoryRewardDelivery.Receipt storyRewardStatus(UUID owner, String chapter, List<String> intent) {
        return StoryRewardDelivery.observe(plugin.getConfig(), storyRewardReceipt(owner, chapter), intent,
                storyRewardCommitUnknown());
    }
    StoryRewardDelivery.Receipt queueStoryRewards(UUID owner, String chapter, List<String> intent) {
        var status=storyRewardStatus(owner,chapter,intent);
        if(!status.state().equals("pending"))return status;
        List<ItemStack> items=new ArrayList<>();
        for(String entry:intent) {
            int separator=entry.indexOf('=');
            Material material=Material.matchMaterial(entry.substring(0,separator));
            if(material==null||material.isAir()||!material.isItem())return new StoryRewardDelivery.Receipt("invalid_intent");
            int remaining=Integer.parseInt(entry.substring(separator+1));
            while(remaining>0) {
                int amount=Math.min(remaining,material.getMaxStackSize());
                items.add(new ItemStack(material,amount));
                remaining-=amount;
            }
        }
        return StoryRewardDelivery.append(plugin.getConfig(),BONUS_ITEMS + owner,storyRewardReceipt(owner,chapter),
                intent,items,MAX_BONUS_QUEUE,System.currentTimeMillis(),this::storyRewardCommitUnknown,
                () -> DurableConfigStore.persist(plugin));
    }
    int queuedItems(UUID id) { return bonusItems(id).size(); }
    private void rewardCommand(Player player, String[] args) {
        if (args.length == 2) { openStash(player); return; }
        if (args[2].equalsIgnoreCase("list") && (args.length == 3 || args.length == 4)) {
            UUID id = player.getUniqueId();
            String filter = args.length == 4 ? args[3].toLowerCase(Locale.ROOT) : "";
            if (!filter.isEmpty() && !Set.of("head", "chest", "legs", "feet", "ammo").contains(filter)) {
                player.sendMessage("用法：/mycli arena rewards list [head|chest|legs|feet|ammo]"); return;
            }
            int entries = 0;
            for (int slot = 0; slot < REWARD_TYPES.length; slot++) {
                if (!filter.isEmpty() && !rewardFits(filter, REWARD_TYPES[slot])) continue;
                int count = pending(id, REWARD_TYPES[slot]);
                if (count <= 0) continue;
                player.sendMessage("MC_REWARD slot=" + slot + itemFields(new ItemStack(REWARD_TYPES[slot], count)));
                entries++;
            }
            List<ItemStack> bonus = bonusItems(id);
            for (int index = 0; index < (filter.isEmpty() ? Math.min(9, bonus.size()) : bonus.size()); index++) {
                ItemStack item = bonus.get(index);
                if (!filter.isEmpty() && !rewardFits(filter, item.getType())) continue;
                player.sendMessage("MC_REWARD slot=" + (index + 9) + itemFields(item)
                        + (filter.isEmpty() ? "" : " ref=" + DurableConfigFiles.sha(item.serializeAsBytes())));
                entries++;
                if (!filter.isEmpty()) break;
            }
            player.sendMessage("MC_REWARD_SUMMARY visible=" + entries + " queuedBonus=" + bonus.size()+" queuedPhotos="+PhotoRewards.pending(plugin,id)
                    + (filter.isEmpty() ? "" : " filter=" + filter));
            if(PhotoRewards.pending(plugin,id)>0)player.sendMessage("照片已安全存入个人奖励箱待入箱队列；腾出箱格后重新开箱会自动放入，不必重拍。");
            player.sendMessage("这些是箱满后尚未装入的奖励；清出箱格并重新开箱，或用 /mycli arena rewards take <槽位|all>。");
            return;
        }
        if (args[2].equalsIgnoreCase("take") && (args.length == 4 || args.length == 5)) {
            UUID id = player.getUniqueId();
            if (!remoteStashReady(player)) return;
            boolean delivered = false;
            if (args.length == 4 && args[3].equalsIgnoreCase("all")) {
                for (Material material : REWARD_TYPES) {
                    for (int stack = 0; stack < 128 && pending(id, material) > 0; stack++)
                        if (claimStandard(player, id, material)) delivered = true;
                        else break;
                }
                for (int index = 0; index < MAX_BONUS_QUEUE && !bonusItems(id).isEmpty(); index++)
                    if (claimBonus(player, id, 0)) delivered = true;
                    else break;
                if (delivered) chargeRemoteStash(player);
                return;
            }
            try {
                int slot = Integer.parseInt(args[3]);
                if (args.length == 5) {
                    List<ItemStack> bonus = bonusItems(id);
                    int index = slot - 9;
                    if (slot < 9 || index >= bonus.size() || !args[4].matches("[0-9a-f]{64}")
                            || !args[4].equals(DurableConfigFiles.sha(bonus.get(index).serializeAsBytes()))) {
                        player.sendMessage("奖励槽位内容已变化，请重新查询本人奖励。"); return;
                    }
                    delivered = claimBonus(player, id, index);
                }
                else if (slot >= 0 && slot < REWARD_TYPES.length) delivered = claimStandard(player, id, REWARD_TYPES[slot]);
                else if (slot >= 9 && slot < 18) delivered = claimBonus(player, id, slot - 9);
                else player.sendMessage("奖励槽位为 0–17；先用 /mycli arena rewards list 查看。");
                if (delivered) chargeRemoteStash(player);
            } catch (NumberFormatException invalid) {
                player.sendMessage("用法：/mycli arena rewards take <槽位|all>");
            }
            return;
        }
        player.sendMessage("用法：/mycli arena rewards [list|take <槽位|all>]；/mycli arena stash 管理私人储物。");
    }
    private static boolean rewardFits(String filter, Material material) {
        return switch (filter) {
            case "head" -> material.name().endsWith("_HELMET");
            case "chest" -> material.name().endsWith("_CHESTPLATE");
            case "legs" -> material.name().endsWith("_LEGGINGS");
            case "feet" -> material.name().endsWith("_BOOTS");
            case "ammo" -> material == Material.ARROW || material == Material.TIPPED_ARROW || material == Material.SPECTRAL_ARROW;
            default -> false;
        };
    }
    private String stashPath(UUID id, int slot) { return STASH + id + "." + slot; }
    private String itemFields(ItemStack item) {
        String name = item.hasItemMeta() && item.getItemMeta().hasDisplayName()
                ? ChatColor.stripColor(item.getItemMeta().getDisplayName()).replace(' ', '_') : "-";
        String enchants = String.join(",", item.getEnchantments().entrySet().stream()
                .map(entry -> entry.getKey().getKey().getKey() + ":" + entry.getValue()).sorted().toList());
        String tier = DungeonLoot.equipmentTier(item);
        return " id=minecraft:" + item.getType().name().toLowerCase(Locale.ROOT)
                + " count=" + item.getAmount() + " name=" + name
                + " enchants=" + (enchants.isEmpty() ? "-" : enchants)
                + (tier == null ? "" : " tier=" + tier);
    }
    Inventory liveStash(UUID id) { return storage().page(id,0); }
    void saveStash(Inventory inv, UUID id) { storage().write(inv,id);plugin.saveConfig(); }

    private static final Set<Material> PLAIN_GUILD_DONATIONS = Set.of(
            Material.ARROW, Material.BOW, Material.CROSSBOW, Material.SHIELD,
            Material.IRON_SWORD, Material.IRON_AXE, Material.IRON_HELMET,
            Material.IRON_CHESTPLATE, Material.IRON_LEGGINGS, Material.IRON_BOOTS,
            Material.IRON_PICKAXE, Material.TRIDENT,
            Material.BREAD, Material.COOKED_BEEF, Material.GOLDEN_APPLE,
            Material.HONEY_BOTTLE, Material.GLISTERING_MELON_SLICE,
            Material.EXPERIENCE_BOTTLE, Material.ENDER_PEARL, Material.TORCH,
            Material.IRON_INGOT, Material.COPPER_INGOT, Material.DIAMOND,
            Material.EMERALD, Material.LAPIS_LAZULI, Material.SPRUCE_PLANKS,
            Material.ROTTEN_FLESH, Material.STRING, Material.PUFFERFISH,
            Material.SPIDER_EYE, Material.BONE, Material.MAGMA_CREAM,
            Material.MAP, Material.ITEM_FRAME, Material.GLOW_ITEM_FRAME);

    static boolean plainGuildDonation(Material type) { return PLAIN_GUILD_DONATIONS.contains(type); }
    int guildDonationCategory(Material type) {
        if (type == Material.BOW || type == Material.CROSSBOW || type == Material.SHIELD
                || type == Material.IRON_SWORD || type == Material.IRON_AXE || type == Material.TRIDENT)
            return 0;
        if (type == Material.IRON_HELMET || type == Material.IRON_CHESTPLATE
                || type == Material.IRON_LEGGINGS || type == Material.IRON_BOOTS) return 1;
        if (type == Material.ARROW || type == Material.BREAD || type == Material.COOKED_BEEF
                || type == Material.GOLDEN_APPLE || type == Material.HONEY_BOTTLE
                || type == Material.GLISTERING_MELON_SLICE || type == Material.EXPERIENCE_BOTTLE
                || type == Material.ENDER_PEARL || type == Material.TORCH) return 2;
        return 3;
    }

    private record GuildDonation(int slot, int category, ItemStack item) { }

    /** Console-only, previewable transfer of ordinary personal-stash surplus to the public guild chests. */
    void donatePlainStash(Player target, GuildHallManager hall, boolean apply, CommandSender sender) {
        Inventory source = liveStash(target.getUniqueId());
        List<List<Inventory>> shared = new ArrayList<>(), simulated = new ArrayList<>();
        for (int category = 0; category < 4; category++) {
            List<Inventory> pool = plugin.guildShared().inventories(category);
            if (pool == null) {
                sender.sendMessage("MC_STASH_SHARE ok=false reason=shared_chest_unavailable category=" + category);
                sender.sendMessage("正确做法：先 mycli admin guildstorageaudit 与 guild shared 核对同类公共箱体/权限，修复后重新预览捐赠，不改用公会私产箱。");
                return;
            }
            shared.add(pool); List<Inventory> simulation = new ArrayList<>();
            for (Inventory physical : pool) {
                Inventory copy = Bukkit.createInventory(null, 54);
                ItemStack[] contents = physical.getContents();
                for (int slot = 0; slot < contents.length; slot++)
                    if (contents[slot] != null) contents[slot] = contents[slot].clone();
                copy.setContents(contents); simulation.add(copy);
            }
            simulated.add(simulation);
        }
        List<GuildDonation> plan = new ArrayList<>();
        int[] groups = new int[4];
        int skippedFull = 0, kept = 0;
        for (int slot = 0; slot < source.getSize(); slot++) {
            ItemStack item = source.getItem(slot);
            if (item == null || item.getType().isAir()) continue;
            if (!PLAIN_GUILD_DONATIONS.contains(item.getType()) || item.hasItemMeta()
                    || plugin.isSoulbound(item) || BackpackShortcutMigration.isShortcut(item)) {
                kept++;
                continue;
            }
            int category = guildDonationCategory(item.getType());
            if (GuildSharedStorage.place(simulated.get(category), item.clone()) == null) {
                skippedFull++;
                continue;
            }
            plan.add(new GuildDonation(slot, category, item.clone()));
            groups[category]++;
        }
        sender.sendMessage("MC_STASH_SHARE target=" + target.getName() + " mode=" + (apply ? "apply" : "preview")
                + " planned=" + plan.size() + " kept=" + kept + " skippedFull=" + skippedFull
                + " weapons=" + groups[0] + " armor=" + groups[1]
                + " supplies=" + groups[2] + " misc=" + groups[3]);
        if (!apply || plan.isEmpty()) return;
        List<GuildSharedStorage.Receipt> changes = new ArrayList<>();
        for (GuildDonation move : plan) {
            GuildSharedStorage.Receipt receipt = GuildSharedStorage.place(shared.get(move.category()), move.item().clone());
            if (receipt == null) {
                for (int i = changes.size() - 1; i >= 0; i--) changes.get(i).rollback();
                sender.sendMessage("MC_STASH_SHARE ok=false reason=destination_changed rollback=true");
                sender.sendMessage("正确做法：目标公共箱已变化，转移已回退；暂停同时取放箱子，重新预览后再确认捐赠。");
                return;
            }
            changes.add(receipt);
        }
        for (GuildDonation move : plan) {
            source.setItem(move.slot(), null);
            plugin.getLogger().info("Guild donation " + target.getName() + " stashSlot=" + (move.slot() + 1)
                    + " chest=" + move.category() + " item=" + move.item().getType()
                    + " count=" + move.item().getAmount());
        }
        saveStash(source, target.getUniqueId());
        sender.sendMessage("MC_STASH_SHARE ok=true moved=" + plan.size() + " target=" + target.getName());
    }
    /** Make one inventory slot available without discarding a player's belongings. */
    boolean storeItemForBackpackRecovery(Player player) {
        Inventory stash = liveStash(player.getUniqueId());
        int free = stash.firstEmpty();
        for(int i=1;free<0&&i<PagedPersonalStash.PAGES;i++){stash=storage().page(player.getUniqueId(),i);free=stash.firstEmpty();}
        if (free < 0) return false;
        int chosen = -1;
        for (int slot = 0; slot < ResidentCli.storageSize(player); slot++) {
            ItemStack item = player.getInventory().getItem(slot);
            if (item != null && item.getType() == Material.ROTTEN_FLESH) { chosen = slot; break; }
        }
        if (chosen < 0) {
            for (int slot = 35; slot >= 0; slot--) {
                ItemStack item = player.getInventory().getItem(slot);
                if (item != null && !item.getType().isAir() && !BackpackShortcutMigration.isShortcut(item)) {
                    chosen = slot; break;
                }
            }
        }
        if (chosen < 0) return false;
        ItemStack item = player.getInventory().getItem(chosen);
        stash.setItem(free, item.clone());
        saveStash(stash, player.getUniqueId());
        player.getInventory().setItem(chosen, null);
        player.sendMessage(ChatColor.YELLOW + "随身物品栏已满；一组 " + item.getType().name().toLowerCase(Locale.ROOT)
                + " 已安全转存到个人试炼箱，以补回大背包快捷物品。");
        return true;
    }
    /** Move ledger rewards into the real chest before opening it. Keep overflow in the ledger. */
    private boolean materializeRewards(Inventory inv, UUID id) {
        boolean moved = PhotoRewards.materialize(plugin,storage(),inv,id);
        List<ItemStack> bonus = bonusItems(id);
        if (!bonus.isEmpty()) {
            List<ItemStack> overflow = new ArrayList<>();
            for (ItemStack saved : bonus) {
                ItemStack item = saved.clone();
                int amount = item.getAmount();
                int remaining = inv.addItem(item).values().stream().mapToInt(ItemStack::getAmount).sum();
                if (remaining < amount) moved = true;
                if (remaining > 0) {
                    ItemStack leftover = saved.clone();
                    leftover.setAmount(remaining);
                    overflow.add(leftover);
                }
            }
            if (moved) plugin.getConfig().set(BONUS_ITEMS + id, overflow);
        }
        for (Material material : REWARD_TYPES) {
            int remaining = pending(id, material);
            while (remaining > 0) {
                int amount = Math.min(remaining, material.getMaxStackSize());
                int leftover = inv.addItem(new ItemStack(material, amount)).values().stream()
                        .mapToInt(ItemStack::getAmount).sum();
                int added = amount - leftover;
                if (added == 0) break;
                remaining -= added;
                moved = true;
                if (leftover > 0) break;
            }
            if (remaining != pending(id, material)) plugin.getConfig().set(rewardPath(id, material), remaining);
        }
        if (moved) storage().write(inv,id);
        return moved;
    }
    void openStash(Player player) { openStash(player,0); }
    int openStashPage(Player player) {
        Inventory inventory = player.getOpenInventory().getTopInventory();
        return player.getUniqueId().equals(stashMenus.get(inventory)) ? storage().offset(inventory) / PagedPersonalStash.PAGE_SIZE + 1 : 0;
    }
    void openStash(Player player,int page) {
        UUID id = player.getUniqueId();
        if(page<0||page>=PagedPersonalStash.PAGES||player.getGameMode()==GameMode.SPECTATOR)return;
        Inventory inv = storage().page(id,page);
        if (player.getOpenInventory().getTopInventory() == inv && stashMenus.containsKey(inv)) return;
        if (!remoteStashReady(player)) {
            player.closeInventory();
            if (!plugin.inventoryTidy().stashWritesBlocked(id)) {
                player.sendMessage(ChatColor.YELLOW + "魔力不足 2，无法远程打开个人箱；请走近试炼台或待魔力恢复后再试。");
            }
            return;
        }
        boolean moved=false;
        for(int i=0;i<PagedPersonalStash.PAGES;i++)moved|=materializeRewards(storage().page(id,i),id);
        if(moved)plugin.saveConfig();
        plugin.inventoryTidy().onStashOpen(player);
        if (plugin.inventoryTidy().stashWritesBlocked(id)) {
            player.closeInventory();
            return;
        }
        player.sendMessage("§e个人仓库第"+(page+1)+"/10页，共540格；本页54格不是全部库存。罗盘→背包与仓库→个人仓库可选任意页。");
        var navigation=net.kyori.adventure.text.Component.text("[打开10页目录] ")
            .clickEvent(net.kyori.adventure.text.event.ClickEvent.runCommand("/mycli arena stash pages"));
        if(page>0)navigation=navigation.append(net.kyori.adventure.text.Component.text(" [上一页] ")
            .clickEvent(net.kyori.adventure.text.event.ClickEvent.runCommand("/mycli arena stash page "+page)));
        if(page+1<PagedPersonalStash.PAGES)navigation=navigation.append(net.kyori.adventure.text.Component.text(" [下一页] ")
            .clickEvent(net.kyori.adventure.text.event.ClickEvent.runCommand("/mycli arena stash page "+(page+2))));
        player.sendMessage(navigation);
        stashMenus.put(inv, id);
        player.openInventory(inv);
        if (player.getOpenInventory().getTopInventory() == inv) chargeRemoteStash(player);
        if (hasPendingRewards(id)) player.sendMessage(ChatColor.YELLOW
                + "个人箱已满，部分奖励仍待入箱；腾出格子后重新打开即可。");
    }
    private void stashCommand(Player player, String[] args) {
        if (args.length == 2) { openStash(player); return; }
        UUID id = player.getUniqueId();
        String action = args[2].toLowerCase(Locale.ROOT);
        if(action.equals("collect")&&args.length==3){player.sendMessage("MC_STASH_COLLECT "+collectRewards(player));return;}
        if (action.equals("summary")) {
            stashOverview(player, args);
            return;
        }
        Inventory inv = liveStash(id);
        if (action.equals("inventory") && args.length == 3) {
            for (int slot = 0; slot < ResidentCli.storageSize(player); slot++) {
                ItemStack item = player.getInventory().getItem(slot);
                if (item != null && !item.getType().isAir())
                    player.sendMessage("MC_INVENTORY slot=" + slot + itemFields(item));
            }
            player.sendMessage("MC_INVENTORY_SUMMARY slots=0-35");
            return;
        }
        if(action.equals("pages")&&args.length==3){openStashPages(player);return;}
        if(action.equals("page")&&args.length==4){try{int page=Integer.parseInt(args[3]);if(page<1||page>10)throw new NumberFormatException();openStash(player,page-1);}catch(NumberFormatException e){player.sendMessage("页码为1–10");}return;}
        if (action.equals("list") && (args.length == 3||args.length==4)) {
            int page=1;try{if(args.length==4)page=Integer.parseInt(args[3]);if(page<1||page>10)throw new NumberFormatException();}catch(NumberFormatException e){player.sendMessage("页码为1–10");return;}
            showOuting(player,outing(player,true));
            inv=storage().page(id,page-1);
            int entries = 0;
            for (int slot = 0; slot < inv.getSize(); slot++) {
                ItemStack item = inv.getItem(slot);
                if (item == null || item.getType().isAir()) continue;
                player.sendMessage("MC_STASH slot=" + (storage().offset(inv)+slot + 1) + itemFields(item));
                entries++;
            }
            player.sendMessage("MC_STASH_SUMMARY occupied=" + entries + "/" + STASH_SIZE + " page="+page+" pages=10 capacity=540");
            // Listing is read-only. Ledger rewards are materialized on opening,
            // so an empty stored page must not imply that a new reward was lost.
            int queued=queuedRewardEntries(id);
            if(queued>0)player.sendMessage("另有 "+queued+" 项待入箱奖励已保存，打开个人箱后装入；命令：/mycli arena stash（远程开箱 2 魔力）。");
            return;
        }
        if (action.equals("putslot") && args.length == 5) {
            int slot, wanted;
            try { slot = Integer.parseInt(args[3]); }
            catch (NumberFormatException invalid) { slot = -1; }
            wanted = positiveCount(args[4]);
            if (slot < 0 || slot >= ResidentCli.storageSize(player) || wanted < 1) {
                player.sendMessage("用法：/mycli arena stash putslot <背包槽位 0–35> <1–64>"); return;
            }
            ItemStack source = player.getInventory().getItem(slot);
            if (source == null || source.getType().isAir()) {
                player.sendMessage("MC_STASH_PUT slot=" + slot + " moved=0 reason=empty");
                player.sendMessage("§e此背包槽为空；先核对本人背包0–35槽，选有物品的槽再 stash putslot。未移动物品。"); return;
            }
            if (plugin.isSoulbound(source)) {
                player.sendMessage("MC_STASH_PUT slot=" + slot + " moved=0 reason=soulbound");
                player.sendMessage("§e此物品已绑定，不能存入个人奖励箱；请保留在本人背包或装备栏，改选普通物品存入。未移动物品。"); return;
            }
            if (!remoteStashReady(player)) return;
            Material material = source.getType();
            ItemStack part = source.clone();
            part.setAmount(Math.min(source.getAmount(), wanted));
            int attempted = part.getAmount();
            int left = storage().add(id,part);
            int moved = attempted - left;
            if (moved > 0) {
                source.setAmount(source.getAmount() - moved);
                player.getInventory().setItem(slot, source.getAmount() > 0 ? source : null);
                saveStash(inv, id);
                player.saveData();
                chargeRemoteStash(player);
            }
            player.sendMessage("MC_STASH_PUT slot=" + slot + " id=minecraft:"
                    + material.name().toLowerCase(Locale.ROOT) + " moved=" + moved
                    + " requested="+attempted+" reason="+(moved==0?"stash_full":moved<attempted?"partial":"ok")
                    + " retrySameAction=false"+(moved<attempted?" nextCommand=\""+InventoryTidy.STASH_PREVIEW+"\"":""));
            if(moved<attempted)explainStashFull(player,attempted-moved);
            return;
        }
        if (action.equals("put") && args.length == 5) {
            Material material = Material.matchMaterial(args[3]);
            int wanted = positiveCount(args[4]);
            if (material == null || !material.isItem() || wanted < 1) {
                player.sendMessage("用法：/mycli arena stash put <英文物品ID> <1–64>"); return;
            }
            if (!remoteStashReady(player)) return;
            int moved = 0;boolean capacityBlocked=false;
            for (int slot = 0; slot < ResidentCli.storageSize(player) && moved < wanted; slot++) {
                ItemStack source = player.getInventory().getItem(slot);
                if (source == null || source.getType() != material || plugin.isSoulbound(source)) continue;
                ItemStack part = source.clone();
                part.setAmount(Math.min(source.getAmount(), wanted - moved));
                int attempted = part.getAmount();
                int left = storage().add(id,part);
                int deposited = attempted - left;
                if(left>0)capacityBlocked=true;
                if (deposited <= 0) continue;
                source.setAmount(source.getAmount() - deposited);
                player.getInventory().setItem(slot, source.getAmount() > 0 ? source : null);
                moved += deposited;
            }
            if (moved > 0) { saveStash(inv, id); player.saveData(); chargeRemoteStash(player); }
            player.sendMessage("MC_STASH_PUT id=minecraft:" + material.name().toLowerCase(Locale.ROOT)
                    + " moved=" + moved + " requested=" + wanted
                    + " reason="+(moved==wanted?"ok":capacityBlocked?(moved==0?"stash_full":"partial"):moved==0?"no_matching_item":"insufficient_items")
                    + " retrySameAction=false");
            if(moved<wanted&&capacityBlocked)explainStashFull(player,wanted-moved);
            else if(moved<wanted)player.sendMessage("§e随身没有足够的可存入同类物品；先 /mycli inventory 核对槽位和数量，绑定物品不能存箱。已存入的物品不会重复发放。");
            return;
        }
        if (action.equals("take") && (args.length == 4 || args.length == 5)) {
            int slot, wanted;
            try { slot = Integer.parseInt(args[3]) - 1; }
            catch (NumberFormatException invalid) { slot = -1; }
            wanted = args.length == 5 ? positiveCount(args[4]) : 64;
            if (slot < 0 || slot >= PagedPersonalStash.CAPACITY || wanted < 1) {
                player.sendMessage("用法：/mycli arena stash take <1–540 槽位> [1–64 数量]"); return;
            }
            inv=storage().page(id,slot/54);
            ItemStack source = inv.getItem(slot%54);
            if (source == null || source.getType().isAir()) {
                player.sendMessage("MC_STASH_TAKE slot=" + (slot + 1) + " moved=0 reason=empty");
                player.sendMessage("§e此个人箱槽为空；/mycli arena stash list " + (slot / PagedPersonalStash.PAGE_SIZE + 1)
                        + " 查该页实际槽号，或 " + PersonalStashOverview.COMMAND + " 查其他有货页面。"); return;
            }
            if (!remoteStashReady(player)) return;
            ItemStack part = source.clone();
            part.setAmount(Math.min(wanted, source.getAmount()));
            int attempted = part.getAmount();
            int left = player.getInventory().addItem(part).values().stream().mapToInt(ItemStack::getAmount).sum();
            int moved = attempted - left;
            if (moved > 0) {
                source.setAmount(source.getAmount() - moved);
                inv.setItem(slot%54, source.getAmount() > 0 ? source : null);
                saveStash(inv, id);
                player.saveData();
                plugin.guildRewardClaimed(player);
                chargeRemoteStash(player);
            }
            player.sendMessage("MC_STASH_TAKE slot=" + (slot + 1) + " id=minecraft:"
                    + part.getType().name().toLowerCase(Locale.ROOT) + " moved=" + moved);
            return;
        }
        player.sendMessage("§e用 /mycli arena stash --help 查看完整用法；免费查十页库存：" + PersonalStashOverview.COMMAND);
    }
    PersonalStashOverview stashOverview(UUID owner, PagedPersonalStash.Snapshot snapshot) {
        return new PersonalStashOverview(snapshot, queuedRewardEntries(owner));
    }
    com.google.gson.JsonObject collectRewards(Player player) {
        UUID id=player.getUniqueId();var result=new com.google.gson.JsonObject();
        result.addProperty("schemaVersion",1);result.addProperty("actorId",id.toString());
        result.addProperty("queuedBefore",queuedRewardEntries(id));
        if(!remoteStashReady(player)){result.addProperty("success",false);result.addProperty("reason","storage_conditions_not_met");return result;}
        boolean moved=false;for(int page=0;page<PagedPersonalStash.PAGES;page++)moved|=materializeRewards(storage().page(id,page),id);
        if(moved){plugin.saveConfig();chargeRemoteStash(player);}
        result.addProperty("success",true);result.addProperty("changed",moved);result.addProperty("queuedRemaining",queuedRewardEntries(id));
        result.addProperty("goalCompleted",queuedRewardEntries(id)==0);result.addProperty("reason",queuedRewardEntries(id)==0?"queue_collected":"stash_full_rewards_retained");
        result.addProperty("nextSafeRead","arena stash summary");return result;
    }
    void stashOverview(Player player, String[] args) {
        boolean json = args.length == 4 && (args[0].equals("--json") || args[3].equals("--json"));
        if (args.length != 3 && !json) {
            plugin.communication().error(player, "INVALID_ARGUMENT", "只读查询用法：" + PersonalStashOverview.QUERY,
                    false, PersonalStashOverview.QUERY);
            return;
        }
        if (plugin.isObserver(player)) {
            plugin.communication().error(player, "OBSERVER_NOT_OWNER", "请用本人游玩账号查询个人箱。",
                    false, PersonalStashOverview.QUERY);
            return;
        }
        UUID owner = player.getUniqueId();
        var result = stashOverview(owner, stashSnapshot(owner));
        if (json) player.sendMessage("MC_STASH_OVERVIEW " + result.json());
        else player.sendMessage("§b【远程个人箱】" + result.text() + " 下一步 " + result.nextCommand());
    }
    boolean nearStash(Player player) {
        Location at = player.getLocation();
        if (!sameWorld(at)) return false;
        if (nearPlatformDesk(player)) return true;
        Location lobby = new Location(world(), X - 3.5, LOBBY_Y + 1.5, Z - 7.5);
        if (at.distanceSquared(lobby) <= 25
                && world().getBlockAt(X - 4, LOBBY_Y + 1, Z - 8).getType() == Material.CHEST) return true;
        int number = floorAt(at);
        return number > 0 && at.distanceSquared(new Location(world(), chestX(number) + .5,
                Y[number - 1] + 1.5, chestZ(number) + .5)) <= 25
                && world().getBlockAt(chestX(number), Y[number - 1] + 1, chestZ(number)).getType() == Material.CHEST;
    }
    boolean stashAnchor(Location at) {
        if (!sameWorld(at)) return false;
        int n = floorAt(at);
        return n > 0 && at.getBlockX() == chestX(n) && at.getBlockY() == Y[n-1] + 1 && at.getBlockZ() == chestZ(n);
    }
    private void explainStashFull(Player player,int remaining) {
        int used=stashSnapshot(player.getUniqueId()).occupied();
        player.sendMessage("§e[stash_full] 个人箱已用 "+used+"/540格，无法再接收这件物品；尚有 "+remaining+" 件留在背包，未为这些物品扣魔力。不要重复同一存入命令。");
        player.sendMessage("先预览全箱整理和普通杂物清单："+InventoryTidy.STASH_PREVIEW+"。装备可用 /mycli trade recycle list --json 查报价。");
        player.sendMessage("MC_STASH_BLOCKED reason=stash_full occupied="+used+" capacity=540 remaining="+remaining+" nextCommand=\""+InventoryTidy.STASH_PREVIEW+"\" retrySameAction=false");
    }
    boolean remoteStashReady(Player player) {
        if (plugin.inventoryTidy().stashWritesBlocked(player.getUniqueId())) {
            player.sendMessage("§e[save_unverified] 个人箱整理存盘待核对。请联系服主，现可用 /mycli arena stash list 查询。");
            return false;
        }
        return nearStash(player) || plugin.professions().basicAllowed(player,"travel") && plugin.hasMana(player, 2);
    }
    void chargeRemoteStash(Player player) {
        if (nearStash(player)) return;
        if (plugin.spendMana(player, 2)) {
            player.sendMessage(ChatColor.LIGHT_PURPLE + "远程个人箱操作消耗 2 魔力；到试炼场实体箱旁操作则无需施法。");
            player.sendMessage("MC_STORAGE_MAGIC id=personal_stash mana=2");
            plugin.presentSpell(player, "storage");
            plugin.publishSkill(player, "storage", "远程个人箱已生效，消耗 2 魔力", player.getLocation());
        }
    }
    private int positiveCount(String raw) {
        try { int count = Integer.parseInt(raw); return count >= 1 && count <= 64 ? count : -1; }
        catch (NumberFormatException invalid) { return -1; }
    }
    private boolean claimStandard(Player p, UUID owner, Material material) {
        int count = Math.min(64, pending(owner, material));
        if (count <= 0) return false;
        Map<Integer, ItemStack> leftover = p.getInventory().addItem(new ItemStack(material, count));
        int unclaimed = leftover.values().stream().mapToInt(ItemStack::getAmount).sum();
        int delivered = count - unclaimed;
        if (delivered <= 0) { p.sendMessage(ChatColor.YELLOW + "背包已满，奖励仍在箱子里。"); return false; }
        String path = rewardPath(owner, material);
        plugin.getConfig().set(path, pending(owner, material) - delivered);
        plugin.saveConfig();
        p.saveData();
        plugin.guildRewardClaimed(p);
        p.sendMessage(ChatColor.GREEN + "从奖励箱领取了 " + delivered + " × " + rewardName(material) + "。"
                + (unclaimed > 0 ? "剩余物品仍在箱中。" : ""));
        plugin.getLogger().info("Dungeon reward claimed: player=" + owner + ", item=" + material + ", count=" + delivered);
        return true;
    }

    private boolean claimBonus(Player player, UUID owner, int index) {
        List<ItemStack> queue = bonusItems(owner);
        if (index >= queue.size()) return false;
        ItemStack item = queue.get(index).clone();
        Map<Integer, ItemStack> leftover = player.getInventory().addItem(item.clone());
        int remaining = leftover.values().stream().mapToInt(ItemStack::getAmount).sum();
        int delivered = item.getAmount() - remaining;
        if (delivered <= 0) {
            player.sendMessage(ChatColor.YELLOW + "背包已满，随机战利品仍在箱子里。"); return false;
        }
        if (remaining == 0) queue.remove(index);
        else {
            item.setAmount(remaining);
            queue.set(index, item);
        }
        plugin.getConfig().set(BONUS_ITEMS + owner, queue);
        plugin.saveConfig();
        player.saveData();
        plugin.guildRewardClaimed(player);
        player.sendMessage(ChatColor.GREEN + "从个人箱子领取了随机战利品 " + delivered + " 件。");
        plugin.getLogger().info("Dungeon bonus claimed: player=" + owner + ", item="
                + item.getType() + ", count=" + delivered);
        return true;
    }
    private String rewardName(Material material) {
        return switch (material) {
            case EMERALD -> "绿宝石";
            case IRON_INGOT -> "铁锭";
            case BREAD -> "面包";
            case EXPERIENCE_BOTTLE -> "附魔之瓶";
            case GOLDEN_APPLE -> "金苹果";
            case LAPIS_LAZULI -> "青金石";
            case ARROW -> "箭";
            case DIAMOND -> "钻石";
            default -> material.name();
        };
    }
    private int itemCount(Inventory inv) {
        int count = 0;
        for (ItemStack item : inv.getContents())
            if (item != null && !item.getType().isAir()) count += item.getAmount();
        return count;
    }
    @EventHandler(priority = EventPriority.MONITOR) public void onStashClick(InventoryClickEvent event) {
        Inventory inv = event.getView().getTopInventory();
        UUID owner = stashMenus.get(inv);
        if (owner == null) return;
        if (!event.getWhoClicked().getUniqueId().equals(owner)) { event.setCancelled(true); return; }
        int before = itemCount(inv);
        boolean fromChest = event.getRawSlot() >= 0 && event.getRawSlot() < inv.getSize();
        if (!event.isCancelled()) Bukkit.getScheduler().runTask(plugin, () -> {
            if (stashMenus.containsKey(inv)) saveStash(inv, owner);
            if (fromChest && itemCount(inv) < before && event.getWhoClicked() instanceof Player player)
                plugin.guildRewardClaimed(player);
        });
    }
    @EventHandler(priority = EventPriority.MONITOR) public void onStashDrag(InventoryDragEvent event) {
        Inventory inv = event.getView().getTopInventory();
        UUID owner = stashMenus.get(inv);
        if (owner != null && !event.isCancelled()) Bukkit.getScheduler().runTask(plugin, () -> {
            if (stashMenus.containsKey(inv)) saveStash(inv, owner);
        });
    }
    @EventHandler(priority = EventPriority.HIGH) public void onBarterClick(InventoryClickEvent event) {
        Inventory inv = event.getView().getTopInventory();
        UUID owner = barterMenus.get(inv);
        if (owner == null) return;
        event.setCancelled(true);
        if (!(event.getWhoClicked() instanceof Player player) || !player.getUniqueId().equals(owner)) return;
        int slot = event.getRawSlot();
        if (slot < 0 || slot >= inv.getSize()) return;
        if (slot == 22) { Bukkit.getScheduler().runTask(plugin, () -> player.closeInventory()); return; }
        List<MerchantRecipe> recipes = merchantRecipes();
        int idx = -1;
        int[] tradeSlots = {10, 11, 12, 13, 14, 15};
        for (int i = 0; i < tradeSlots.length; i++) if (tradeSlots[i] == slot) { idx = i; break; }
        if (idx < 0 || idx >= recipes.size()) return;
        MerchantRecipe recipe = recipes.get(idx);
        ItemStack cost = recipe.getIngredients().isEmpty() ? null : recipe.getIngredients().getFirst();
        if (cost == null || !player.getInventory().containsAtLeast(cost, cost.getAmount())) {
            player.sendMessage(ChatColor.YELLOW + "绿宝石不足：需要 " + (cost == null ? 0 : cost.getAmount()) + " 颗绿宝石。");
            return;
        }
        ItemStack gain = recipe.getResult().clone();
        if (player.getInventory().firstEmpty() < 0) {
            player.sendMessage(ChatColor.YELLOW + "背包已满，请先整理出一个空位再兑换。");
            return;
        }
        player.getInventory().removeItem(cost.clone());
        player.getInventory().addItem(gain);
        player.sendMessage(ChatColor.GREEN + "已用 " + cost.getAmount() + " 颗绿宝石兑换 " + gain.getAmount() + " 件物品。");
    }
    @EventHandler public void onRewardClose(InventoryCloseEvent event) {
        barterMenus.remove(event.getInventory());
        UUID owner = stashMenus.remove(event.getInventory());
        if (owner != null) saveStash(event.getInventory(), owner);
    }

    private void clearBossBar() {
        if (bossBar != null) {
            bossBar.removeAll();
            bossBar = null;
        }
    }

    private void cleanupMobs() {
        clearBossBar();
        bossId = null;
        for (UUID id : mobs) {
            Entity e = Bukkit.getEntity(id);
            if (e instanceof Mob && trialMob(e)) e.remove();
        }
        mobs.clear();
        lastMobDamage.clear();
        lastMobPosition.clear();
        lastMobMovedAt.clear();
        lastMobAttackAt.clear();
        lastMobProjectileAt.clear();
        lastMobHurtAt.clear();
        recoveryWalkAt.clear();
        nextOutsideCheck.clear();
        nextMobRecovery=0;
        World w = world();
        if (w == null || !built) return;
        // Never force terrain loads to look for a past encounter. Late entity batches
        // are reconciled on arrival. The current wave is the only owner of live IDs.
        for (int number = 1; number <= maxFloor(); number++) sweepStaleMobs(w, number);
    }

    private void sweepStaleMobs(World w, int number) {
        if (w == null) return;
        int reach = radius(number) + 2;
        for (Entity entity : w.getNearbyEntities(new Location(w, floorX(number)+0.5, Y[number-1]+4,
                floorZ(number)+0.5), reach, 8, reach)) retireOldMob(entity, "floor");
    }

    private void retireOldMob(Entity entity, String source) {
        if (!(entity instanceof Mob) || !trialMob(entity) || mobs.contains(entity.getUniqueId())
                || !Byte.valueOf((byte)1).equals(entity.getPersistentDataContainer().get(mobKey, PersistentDataType.BYTE)))
            return;
        plugin.getLogger().info("Retiring untracked trial mob: id=" + entity.getUniqueId() + ", source=" + source);
        entity.remove();
    }

    @EventHandler public void onTrialEntitiesLoad(EntitiesLoadEvent event) {
        if (!built || !event.getWorld().equals(world())) return;
        for (Entity entity : event.getEntities()) {
            if (!(entity instanceof Mob) || !trialMob(entity)) continue;
            // The load callback may occur inside the native entity manager. Re-read
            // the actual entity and the current wave after that transaction finishes.
            UUID id = entity.getUniqueId();
            Bukkit.getScheduler().runTask(plugin, () -> {
                Entity current = Bukkit.getEntity(id);
                if (current != null && current.getWorld().equals(world())) retireOldMob(current, "load");
            });
        }
    }

    @EventHandler public void onDungeonMobDeath(EntityDeathEvent event) {
        if (!active || !mobs.contains(event.getEntity().getUniqueId())
                || !event.getEntity().getPersistentDataContainer().has(mobKey, PersistentDataType.BYTE)) return;
        if (event.getEntity().getUniqueId().equals(tacticalTarget)) {
            tacticalTarget = null;
            announce(ChatColor.GREEN + TrialChallenge.tactic(floor, challengeTier).name + "已击破，其余敌人的阵型效果已解除。");
        }
        if (event.getEntity().getUniqueId().equals(bossId)) {
            pruneBossBarAudience();
            finishBossBar();
        }
        plugin.getLogger().info("Dungeon mob died: floor=" + floor + ", id=" + event.getEntity().getUniqueId()
                + ", type=" + event.getEntity().getType() + ", at=" + LocationOutput.fields(event.getEntity().getLocation())
                + ", lastDamage=" + lastMobDamage.getOrDefault(event.getEntity().getUniqueId(), "none"));
        if (floorAt(event.getEntity().getLocation()) != floor) return;
        for (UUID id : participants) {
            Player player = ResidentCli.find(id);
            if (player != null && !player.isDead() && inFloor(player.getLocation(), floor))
                plugin.guildMobDefeated(player, event.getEntity().getType());
        }
    }

    void build(CommandSender sender) {
        if (built) { sender.sendMessage("六层基础试炼已经建成；拒绝重复覆盖。请停止重建，先核对建成/施工标记、原保护快照和世界现状；中断施工须按维护流程备份现场再恢复，不清标记绕过保护。"); return; }
        if (!plugin.getConfig().getBoolean("arena-built", false)) { sender.sendMessage("请先建原有地面试炼场。"); return; }
        if (plugin.getConfig().getBoolean("dungeon-building", false)) {
            sender.sendMessage("上次施工中断；必须检查世界或从备份恢复，不可重试覆盖。"); return;
        }
        World w = world();
        if (w == null) { sender.sendMessage("主世界尚未加载；请服主检查世界启动日志并恢复加载，再重试，不重新生成原世界。"); return; }
        for (Player p : ResidentCli.online()) if (p.getGameMode() != GameMode.SPECTATOR
                && sameWorld(p.getLocation()) && Math.abs(p.getLocation().getBlockX() - X) <= RADIUS
                && Math.abs(p.getLocation().getBlockZ() - Z) <= RADIUS
                && p.getLocation().getY() >= Y[BASE_FLOORS - 1] && p.getLocation().getY() <= LOBBY_Y + 8) {
            sender.sendMessage("施工范围内有人：" + p.getName()); return;
        }
        for (int number = 1; number <= BASE_FLOORS; number++) for (int dx = -RADIUS; dx <= RADIUS; dx++)
            for (int dz = -RADIUS; dz <= RADIUS; dz++)
            for (int dy = 0; dy <= 7; dy++) {
                Block b = w.getBlockAt(X + dx, Y[number - 1] + dy, Z + dz);
                if (b.getState() instanceof TileState || suspicious(b.getType())) {
                    sender.sendMessage("地下发现建筑或容器，未施工：" + b.getLocation() + " " + b.getType()); return;
                }
            }
        for (int[] pos : new int[][]{{X - 4, LOBBY_Y + 1, Z - 8},{X - 4, LOBBY_Y + 1, Z - 9}})
            if (w.getBlockAt(pos[0], pos[1], pos[2]).getType() != Material.AIR) {
                sender.sendMessage("地面大厅奖励箱位置不是空气，未施工。"); return;
            }
        plugin.getConfig().set("dungeon-building", true);
        plugin.saveConfig();
        for (int i = 0; i < BASE_FLOORS; i++) buildFloor(w, i + 1);
        w.getBlockAt(X - 4, LOBBY_Y, Z - 8).setType(Material.GOLD_BLOCK, false);
        w.getBlockAt(X - 4, LOBBY_Y + 1, Z - 8).setType(Material.CHEST, false);
        placeSign(w.getBlockAt(X - 4, LOBBY_Y + 1, Z - 9), "奖励箱", "每人独立", "手动领取");
        built = true;
        plugin.getConfig().set("dungeon-built", true);
        plugin.getConfig().set("dungeon-building", false);
        plugin.saveConfig();
        sender.sendMessage("六层试炼已建于原试炼场地下；入口仍使用原石按钮。");
        plugin.getLogger().info("Dungeon built at " + X + "," + Z + " floors=6, y=68..8");
    }

    private boolean suspicious(Material material) {
        String name = material.name();
        return material == Material.BEDROCK || name.contains("CHEST") || name.contains("BARREL")
                || name.contains("PLANKS") || name.contains("BRICKS") || name.contains("DOOR")
                || name.contains("SIGN") || name.contains("BED") || name.contains("LECTERN")
                || name.contains("SPAWNER") || name.contains("RAIL") || name.contains("TORCH")
                || name.contains("FURNACE") || name.contains("GLASS") || name.contains("WOOL")
                || name.contains("BANNER") || name.contains("FENCE") || name.contains("TRAPDOOR")
                || name.contains("LADDER") || name.contains("BOOKSHELF") || name.contains("LANTERN")
                || name.contains("HOPPER") || name.contains("DISPENSER") || name.contains("DROPPER")
                || name.endsWith("_CHAIN") || material == Material.CHAIN;
    }

    void surveyExpansion(CommandSender sender) { surveyExpansionSite(sender); }

    private boolean surveyExpansionSite(CommandSender sender) {
        if (!built || !plugin.getConfig().getBoolean("dungeon-built", false)) {
            sender.sendMessage("六层基础试炼未建成；先 mycli admin dungeonaudit 查建造状态，核对完整备份和场地，再按维护流程建基础层。"); return false;
        }
        if (expanded) { sender.sendMessage("深层分区已经建成，拒绝重复覆盖。请停止重建，先核对建成/施工标记、原保护快照和世界现状；中断施工须按维护流程备份现场再恢复，不清标记绕过保护。"); return false; }
        if (active || plugin.getConfig().isConfigurationSection(RUN_STATE)) {
            sender.sendMessage("有活动试炼或重连检查点，未施工；mycli admin dungeonaudit 核对，等玩家正常完成/离场和检查点结束，再备份施工。"); return false;
        }
        if (plugin.getConfig().getBoolean("dungeon-expansion-building", false)) {
            sender.sendMessage("上次深层施工中断；先核查并从施工前备份恢复。"); return false;
        }
        World w = world();
        if (w == null || Y[BOSS_FLOOR - 1] < w.getMinHeight() + 4) {
            sender.sendMessage("主世界未加载或深度不足；核对世界 min-height 和启动日志，保持旧场地，请服主另选符合高度的方案后再施工。"); return false;
        }
        for (Player player : ResidentCli.online()) {
            if (player.getGameMode() == GameMode.SPECTATOR || !sameWorld(player.getLocation())) continue;
            Location at = player.getLocation();
            if (Math.abs(at.getBlockX() - WING_X) <= radius(BOSS_FLOOR)
                    && Math.abs(at.getBlockZ() - WING_Z) <= radius(BOSS_FLOOR)
                    && at.getY() >= Y[BOSS_FLOOR - 1] && at.getY() <= Y[REST_FLOOR - 1] + 7) {
                sender.sendMessage("施工区域里有玩家：" + player.getName()); return false;
            }
        }
        for (int number = REST_FLOOR; number <= BOSS_FLOOR; number++) {
            int radius = radius(number), y = Y[number - 1];
            for (int dx = -radius; dx <= radius; dx++) for (int dz = -radius; dz <= radius; dz++)
                for (int dy = 0; dy <= 7; dy++) {
                    Block block = w.getBlockAt(WING_X + dx, y + dy, WING_Z + dz);
                    if (block.getState() instanceof TileState || suspicious(block.getType())) {
                        sender.sendMessage("深层发现容器或结构，拒绝施工：" + block.getLocation()
                                + " " + block.getType() + "；保留该容器/结构，调整施工方案后重新 survey，不直接挖除覆盖。"); return false;
                    }
                }
        }
        sender.sendMessage("深层勘察通过：四层位于 " + WING_X + "," + WING_Z
                + "，Y=-4..-40；未发现容器、人工结构或在场玩家。");
        return true;
    }

    void buildExpansion(CommandSender sender) {
        if (!surveyExpansionSite(sender)) return;
        World w = world();
        plugin.getConfig().set("dungeon-expansion-building", true);
        plugin.saveConfig();
        for (int number = REST_FLOOR; number <= BOSS_FLOOR; number++) buildFloor(w, number);
        expanded = true;
        plugin.getConfig().set("dungeon-expanded", true);
        plugin.getConfig().set("dungeon-expansion-building", false);
        plugin.saveConfig();
        ensureMerchants();
        updateFloorGuides();
        sender.sendMessage("深层四层已建成：第七层驿站、第八九层大房间和第十层首领殿。");
        plugin.getLogger().info("Deep dungeon wing built at " + WING_X + "," + WING_Z + ", y=-40..3");
    }

    void surveyChallenge(CommandSender sender) { surveyChallengeSite(sender, CHALLENGE_X, WING_Z); }

    void scanChallengeCandidate(CommandSender sender, int x, int z) {
        if (Math.abs(x - WING_X) < 65 || Math.abs(x - X) < 65) {
            sender.sendMessage("候选侧翼距现有试炼建筑太近。"); return;
        }
        surveyChallengeSite(sender, x, z);
    }

    private boolean surveyChallengeSite(CommandSender sender, int centerX, int centerZ) {
        if (!built || !expanded || !plugin.getConfig().getBoolean("dungeon-expanded", false)) {
            sender.sendMessage("十层试炼尚未建成；先 mycli admin dungeonaudit 核对基础和深层状态，完成正常建造验收后再申请侧翼。"); return false;
        }
        if (challengeBuilt || plugin.getConfig().getBoolean("dungeon-challenge-built", false)) {
            sender.sendMessage("挑战侧翼已经建成，拒绝重复覆盖。请停止重建，先核对建成/施工标记、原保护快照和世界现状；中断施工须按维护流程备份现场再恢复，不清标记绕过保护。"); return false;
        }
        if (active || plugin.getConfig().isConfigurationSection(RUN_STATE)) {
            sender.sendMessage("有活动试炼或重连检查点，未施工；mycli admin dungeonaudit 核对，等场次和重连宽限正常结束，再备份施工。"); return false;
        }
        if (plugin.getConfig().getBoolean("dungeon-challenge-building", false)) {
            sender.sendMessage("施工中断标记仍在；先检查并恢复施工前快照。"); return false;
        }
        World w = world();
        if (w == null || Y[10] < w.getMinHeight() + 4 || Y[14] + 7 >= w.getMaxHeight()) {
            sender.sendMessage("主世界未加载或高度不足；核对世界 min-height/max-height 和启动日志，请服主另选符合高度的方案，不修改原世界凑条件。"); return false;
        }
        for (Player player : ResidentCli.online()) {
            if (player.getGameMode() == GameMode.SPECTATOR || !sameWorld(player.getLocation())) continue;
            Location at = player.getLocation();
            if (Math.abs(at.getBlockX() - centerX) <= 25
                    && Math.abs(at.getBlockZ() - centerZ) <= 25
                    && at.getY() >= Y[10] && at.getY() <= Y[14] + 7) {
                sender.sendMessage("施工区域里有玩家：" + player.getName()); return false;
            }
        }
        for (int number = OLD_MAX_FLOOR + 1; number <= FINAL_FLOOR; number++) {
            int r = radius(number), y = Y[number - 1];
            for (int dx = -r; dx <= r; dx++) for (int dz = -r; dz <= r; dz++)
                for (int dy = 0; dy <= 7; dy++) {
                    Block block = w.getBlockAt(centerX + dx, y + dy, centerZ + dz);
                    if (block.getState() instanceof TileState || suspicious(block.getType())) {
                        sender.sendMessage("挑战侧翼发现容器或结构，拒绝施工：" + block.getLocation()
                                + " " + block.getType() + "；保留该容器/结构，调整施工方案后重新 survey，不直接挖除覆盖。"); return false;
                    }
                }
        }
        sender.sendMessage("挑战侧翼勘察通过：第 11–15 层，中心 X=" + centerX
                + " Z=" + centerZ + "，Y=-40..15，无容器/人工结构/在场玩家。");
        return true;
    }

    void buildChallenge(CommandSender sender) {
        if (!surveyChallengeSite(sender, CHALLENGE_X, WING_Z)) return;
        plugin.getConfig().set("dungeon-challenge-building", true);
        plugin.saveConfig();
        for (int number = OLD_MAX_FLOOR + 1; number <= FINAL_FLOOR; number++) buildFloor(world(), number);
        challengeBuilt = true;
        plugin.getConfig().set("dungeon-challenge-built", true);
        plugin.getConfig().set("dungeon-challenge-building", false);
        plugin.saveConfig();
        ensureMerchants();
        updateFloorGuides();
        sender.sendMessage("第 11–15 层已建成；第 10 层现为中途首领，第 15 层为终点。");
    }

    void repairChallenge(CommandSender sender) {
        if (!built || !expanded || !plugin.getConfig().getBoolean("dungeon-expanded", false)) {
            sender.sendMessage("十层试炼尚未建成，无法修复挑战侧翼。"); return;
        }
        if (active || plugin.getConfig().isConfigurationSection(RUN_STATE)) {
            sender.sendMessage("当前仍有活动试炼或重连检查点，请等待结束后再修复第 11–15 层。"); return;
        }
        World w = world();
        if (w == null || Y[10] < w.getMinHeight() + 4 || Y[14] + 7 >= w.getMaxHeight()) {
            sender.sendMessage("主世界未加载或高度不足。"); return;
        }
        for (Player player : ResidentCli.online()) {
            if (player.getGameMode() == GameMode.SPECTATOR || !sameWorld(player.getLocation())) continue;
            Location at = player.getLocation();
            if (Math.abs(at.getBlockX() - CHALLENGE_X) <= 26
                    && Math.abs(at.getBlockZ() - WING_Z) <= 26
                    && at.getY() >= Y[10] - 2 && at.getY() <= Y[14] + 9) {
                sender.sendMessage("挑战侧翼内仍有玩家，暂停施工：" + player.getName()); return;
            }
        }
        for (int number = OLD_MAX_FLOOR + 1; number <= FINAL_FLOOR; number++) buildFloor(w, number);
        challengeBuilt = true;
        plugin.getConfig().set("dungeon-challenge-built", true);
        plugin.getConfig().set("dungeon-challenge-building", false);
        plugin.saveConfig();
        ensureMerchants();
        updateFloorGuides();
        sender.sendMessage("挑战侧翼第 11–15 层已修复重筑完成（X=" + CHALLENGE_X + ", Z=" + WING_Z + ", Y=" + Y[10] + ".." + (Y[14] + 7) + "）。");
        plugin.getLogger().info("Repaired trial challenge wing floors 11-15 at " + CHALLENGE_X + "," + WING_Z);
    }

    private void buildRestWorkstations(World w) {
        int y = Y[REST_FLOOR - 1] + 1;
        int[][] positions = {{-5,0},{-5,2},{-5,-2},{-2,-5},{0,-5},{2,-5},{5,0},{5,2}};
        Material[] blocks = {Material.CRAFTING_TABLE, Material.FURNACE, Material.BLAST_FURNACE,
                Material.ANVIL, Material.SMITHING_TABLE, Material.GRINDSTONE,
                Material.ENCHANTING_TABLE, Material.STONECUTTER};
        for (int i = 0; i < blocks.length; i++)
            w.getBlockAt(WING_X + positions[i][0], y, WING_Z + positions[i][1]).setType(blocks[i], false);
        for (int dx = -3; dx <= 3; dx++)
            w.getBlockAt(WING_X + dx, y, WING_Z + 7).setType(Material.CHERRY_SLAB, false);
        placeSign(w.getBlockAt(WING_X + 8, y, WING_Z - 5),
                "灯火驿站", "商人和工位", "物品请带走");
    }

    List<MerchantRecipe> merchantRecipes() {
        List<MerchantRecipe> recipes = new ArrayList<>();
        for (Object[] offer : new Object[][]{
                {Material.TORCH, 16, 1}, {Material.ARROW, 16, 2},
                {Material.COOKED_BEEF, 8, 2}, {Material.SHIELD, 1, 4},
                {Material.IRON_SWORD, 1, 5}, {Material.GOLDEN_APPLE, 1, 8}}) {
            MerchantRecipe recipe = new MerchantRecipe(new ItemStack((Material) offer[0], (int) offer[1]), 100000);
            recipe.addIngredient(new ItemStack(Material.EMERALD, (int) offer[2]));
            recipes.add(recipe);
        }
        return recipes;
    }

    private void ensureMerchants() {
        for (byte kind = 1; kind <= 4; kind++) ensureMerchant(kind);
    }

    private Villager ensureMerchant(byte kind) {
        if (!expanded || world() == null) return null;
        if (platformMerchants.configured(kind)) {
            if (kind == TrialPlatformMerchants.RETIRED_KIND) platformMerchants.parkRecycler();
            return platformMerchants.body(kind);
        }
        Location at = switch (kind) {
            case 1 -> new Location(world(), WING_X + 7.5, Y[REST_FLOOR - 1] + 1, WING_Z - 4.5);
            case 2 -> new Location(world(), WING_X + 10.5, Y[REST_FLOOR - 1] + 1, WING_Z - 4.5);
            case 3 -> new Location(world(), X + 2.5, LOBBY_Y + 1, Z - 5.5);
            default -> new Location(world(), X + 5.5, LOBBY_Y + 1, Z - 5.5);
        };
        if (!plugin.npcEntityReadiness().ready("dungeon:" + kind, at, () -> ensureMerchant(kind))) return null;
        Villager merchant = null;
        for (Entity entity : world().getNearbyEntities(at, 1.5, 2, 1.5)) {
            if (!(entity instanceof Villager villager)
                    || !Byte.valueOf(kind).equals(villager.getPersistentDataContainer()
                            .get(merchantKey, PersistentDataType.BYTE))) continue;
            if (merchant == null) merchant = villager;
            else villager.remove();
        }
        if (merchant == null) {
            merchant = world().spawn(at, Villager.class);
            merchant.getPersistentDataContainer().set(merchantKey, PersistentDataType.BYTE, kind);
        }
        merchant.setProfession(kind % 2 == 0 ? Villager.Profession.ARMORER : Villager.Profession.WEAPONSMITH);
        merchant.setVillagerLevel(5);
        merchant.setCustomName(ChatColor.GOLD + (kind >= 3 ? "入口" : "驿站")
                + (kind % 2 == 0 ? "装备回收商" : "武备补给商"));
        merchant.setCustomNameVisible(true);
        merchant.setAI(false);
        merchant.setSilent(true);
        merchant.setInvulnerable(true);
        merchant.setRemoveWhenFarAway(false);
        merchant.setRecipes(merchantRecipes());
        if (kind == TrialPlatformMerchants.RETIRED_KIND) platformMerchants.restoreLegacyVisibility(merchant);
        return merchant;
    }

    Location platformMerchantPost(String service, UUID actor) {
        byte kind = TrialPlatformMerchants.kind(service);
        if (!expanded || !TrialPlatformMerchants.managerRole(service) || !platformMerchants.matches(kind, actor)) return null;
        World w = world();
        return w == null ? null : new Location(w, X + (kind == 3 ? 2.5 : 5.5), LOBBY_Y + 1, Z - 5.5);
    }

    Location trialManagerLocation() {
        Villager manager = platformMerchants.manager();
        return manager == null ? null : manager.getLocation();
    }

    boolean restorePlatformMerchant(String service, Villager body) {
        return expanded && TrialPlatformMerchants.managerRole(service) && platformMerchants.restore(TrialPlatformMerchants.kind(service), body);
    }

    @EventHandler public void onTrialPlatformEntitiesLoad(EntitiesLoadEvent event) {
        if (!expanded || !platformMerchants.configured(TrialPlatformMerchants.RETIRED_KIND)
                || !"world".equals(event.getWorld().getName())) return;
        for (Entity entity : event.getEntities()) if (entity instanceof Villager villager) platformMerchants.parkRecycler(villager);
    }

    boolean nearPlatformDesk(Player player) {
        if (player == null || !player.isOnline()) return false;
        Villager manager = platformMerchants.manager();
        return expanded && manager != null && manager.isValid()
                && player.getWorld() == manager.getWorld()
                && (ResidentCli.isResident(player.getUniqueId()) || player.canSee(manager))
                && player.getLocation().distanceSquared(manager.getLocation()) <= 36
                && player.hasLineOfSight(manager);
    }

    boolean canGreetAtPlatform(Player player) {
        return (onLobbyPlatform(player) || nearPlatformDesk(player)) && !plugin.isDowned(player) && !isParticipant(player);
    }

    String playerTrialProgress(Player player) {
        if (isParticipant(player) && committedCurrentRun())
            return isOnboardingPractice() ? "首战练习 · 第一层" : "本次试炼 · 第 " + floor + " / " + maxFloor() + " 层";
        var outcome = ownOutcome(player);
        if (outcome == null || !outcome.has("floor") || !outcome.has("outcome")) {
            int milestone = clearedMilestone(player);
            return milestone == 0 ? "暂无已记录的试炼成绩" : "已记录的最高里程碑 · 第 " + milestone + " 层";
        }
        String result = switch (outcome.get("outcome").getAsString()) {
            case "won" -> "已通关";
            case "practice_completed" -> "首战练习已完成";
            case "failed" -> "已结束";
            case "cancelled" -> "已主动离场";
            default -> "已有记录";
        };
        return "最近一场 · 第 " + outcome.get("floor").getAsInt() + " 层 · " + result;
    }

    void openPlatformShop(Player player) { economy.openShopMenu(player); }

    void openPlatformRecycle(Player player) { economy.openRecycleMenu(player); }

    private boolean nearMerchant(Player player) {
        return expanded && (inLobby(player.getLocation()) || nearPlatformDesk(player)
                || active && floor == REST_FLOOR && participants.contains(player.getUniqueId())
                    && inFloor(player.getLocation(), REST_FLOOR)
                || plugin.guildHall() != null && plugin.guildHall().nearTrader(player));
    }

    void openGuildShop(Player player) {
        if (plugin.guildHall() == null || !plugin.guildHall().nearTrader(player)) {
            player.closeInventory();
            player.sendMessage(ChatColor.YELLOW + "请到冒险者公会门口与接待员交易。"); return;
        }
        economy.openShopMenu(player);
    }

    void openGuildRecycle(Player player) {
        if (plugin.guildHall() == null || !plugin.guildHall().nearTrader(player)) {
            player.closeInventory();
            player.sendMessage(ChatColor.YELLOW + "请到冒险者公会门口与接待员交易。"); return;
        }
        economy.openRecycleMenu(player);
    }

    private void openShop(Player player) {
        if (!nearMerchant(player)) {
            player.sendMessage(ChatColor.YELLOW + "前往冒险者公会、试炼场入口或第七层驿站与商人交易。"); return;
        }
        economy.openShopMenu(player);
    }

    void openLegacyMerchant(Player player) {
        boolean atPlatformDesk = nearPlatformDesk(player);
        if (!atPlatformDesk && !nearMerchant(player)) {
            player.closeInventory();
            player.sendMessage(ChatColor.YELLOW + "前往冒险者公会、试炼场入口或第七层驿站与商人交易。"); return;
        }
        Villager merchant = atPlatformDesk ? platformMerchants.manager() : plugin.guildHall() != null && plugin.guildHall().nearTrader(player)
                ? plugin.guildHall().receptionist()
                : ensureMerchant((byte) (inLobby(player.getLocation()) ? 3 : 1));
        if (merchant == null) {
            player.closeInventory();
            player.sendMessage(ChatColor.RED + "驿站商人暂时不在，请联系服主。");
            return;
        }
        if (!plugin.isHumanPlayer(player)) {
            Inventory inv = Bukkit.createInventory(null, 27, "以物易物 · 绿宝石兑换");
            int[] tradeSlots = {10, 11, 12, 13, 14, 15};
            List<MerchantRecipe> recipes = merchantRecipes();
            for (int i = 0; i < Math.min(tradeSlots.length, recipes.size()); i++) {
                MerchantRecipe recipe = recipes.get(i);
                ItemStack icon = recipe.getResult().clone();
                var meta = icon.getItemMeta();
                int emeralds = recipe.getIngredients().isEmpty() ? 0 : recipe.getIngredients().getFirst().getAmount();
                meta.setLore(List.of(ChatColor.YELLOW + "兑换价格：" + emeralds + " × 绿宝石", ChatColor.GRAY + "点击用背包绿宝石兑换（如用金币请选金币商城）"));
                icon.setItemMeta(meta);
                inv.setItem(tradeSlots[i], icon);
            }
            var closeIcon = new ItemStack(Material.BARRIER);
            var cm = closeIcon.getItemMeta();
            cm.setDisplayName(ChatColor.RED + "关闭");
            closeIcon.setItemMeta(cm);
            inv.setItem(22, closeIcon);
            barterMenus.put(inv, player.getUniqueId());
            player.openInventory(inv);
            return;
        }
        player.openMerchant(merchant, true);
    }

    @EventHandler public void onRestMerchant(PlayerInteractEntityEvent event) {
        if (event.getHand() != EquipmentSlot.HAND || !expanded) return;
        Byte kind = event.getRightClicked().getPersistentDataContainer().get(merchantKey, PersistentDataType.BYTE);
        if (kind == null || kind < 1 || kind > 4) return;
        event.setCancelled(true);
        Player player = event.getPlayer();
        if (platformMerchants.configured(kind)) {
            if (kind != TrialPlatformMerchants.RETIRED_KIND
                    && platformMerchants.matches(kind, event.getRightClicked().getUniqueId()) && nearPlatformDesk(player))
                platformDesk.open(player);
            return;
        } else if (!nearMerchant(player)) {
            event.getPlayer().sendMessage(ChatColor.YELLOW + "需要在入口或驿站使用商人。"); return;
        }
        if (kind % 2 == 0) economy.openRecycleMenu(player);
        else economy.openShopMenu(player);
    }

    private void buildFloor(World w, int number) {
        Theme theme = THEMES.get(number - 1);
        int y = Y[number - 1], r = radius(number), fx = floorX(number), fz = floorZ(number);
        for (int dx = -r; dx <= r; dx++) for (int dz = -r; dz <= r; dz++)
            for (int dy = 0; dy <= 7; dy++) {
                Material material = dy == 0 ? theme.floor() : dy == 7 ? theme.wall()
                        : Math.abs(dx) == r || Math.abs(dz) == r ? theme.wall() : Material.AIR;
                Block b = w.getBlockAt(fx + dx, y + dy, fz + dz);
                if (b.getType() != material) b.setType(material, false);
            }
        int pillar = r - 4;
        for (int dx : new int[]{-pillar, pillar}) for (int dz : new int[]{-pillar, pillar}) {
            for (int dy = 1; dy <= 2; dy++) w.getBlockAt(fx + dx, y + dy, fz + dz).setType(theme.pillar(), false);
            w.getBlockAt(fx + dx, y + 6, fz + dz).setType(Material.SEA_LANTERN, false);
        }
        w.getBlockAt(chestX(number), y, chestZ(number)).setType(Material.GOLD_BLOCK, false);
        w.getBlockAt(chestX(number), y + 1, chestZ(number)).setType(Material.CHEST, false);
        w.getBlockAt(nextX(number), y, chestZ(number)).setType(Material.EMERALD_BLOCK, false);
        placeButton(w.getBlockAt(nextX(number), y + 1, chestZ(number)), Material.STONE_BUTTON);
        w.getBlockAt(leaveX(number), y, chestZ(number)).setType(Material.REDSTONE_BLOCK, false);
        placeButton(w.getBlockAt(leaveX(number), y + 1, chestZ(number)), Material.OAK_BUTTON);
        placeSign(w.getBlockAt(chestX(number), y + 1, chestZ(number) - 1), "奖励箱", "每人独立", "手动领取");
        placeSign(w.getBlockAt(nextX(number), y + 1, chestZ(number) - 1), "下一层", "绿色按钮", "自动下楼");
        placeSign(w.getBlockAt(leaveX(number), y + 1, chestZ(number) - 1), "回地面", "红色按钮", "奖励保留");
        if (number == REST_FLOOR) buildRestWorkstations(w);
        if (number == BOSS_FLOOR) {
            for (int dx = -5; dx <= 5; dx++) for (int dz = 8; dz <= 12; dz++)
                w.getBlockAt(fx + dx, y, fz + dz).setType(Material.GILDED_BLACKSTONE, false);
        }
        if (number > OLD_MAX_FLOOR) buildChallengeTerrain(w, number);
    }

    private void clearFloorFire(int number) {
        World w = world();
        if (w == null) return;
        int y = Y[number - 1], r = radius(number);
        int fx = floorX(number), fz = floorZ(number), clearedFires = 0;
        for (int dx = 1 - r; dx < r; dx++) for (int dz = 1 - r; dz < r; dz++) {
            for (int dy = 0; dy < 7; dy++) {
                Block block = w.getBlockAt(fx + dx, y + dy, fz + dz);
                if (isFire(block.getType())) {
                    block.setType(Material.AIR, false);
                    clearedFires++;
                }
            }
        }
        if (clearedFires > 0) plugin.getLogger().info("Trial floor " + number + " residual fires cleared: " + clearedFires);
    }

    private static boolean isFire(Material material) {
        return material == Material.FIRE || material == Material.SOUL_FIRE;
    }

    private void buildChallengeTerrain(World w, int number) {
        int fx = floorX(number), fz = floorZ(number), y = Y[number - 1];
        Material cover = THEMES.get(number - 1).pillar();
        // Low, spaced cover remains walkable for Mineflayer; central lane stays clear.
        for (int dx : new int[]{-9, 9}) for (int dz : new int[]{-7, 7}) {
            for (int x = dx - 1; x <= dx + 1; x++)
                w.getBlockAt(fx + x, y + 1, fz + dz).setType(cover, false);
        }
        for (int dx : new int[]{-6, 6}) for (int dz : new int[]{-12, 12}) {
            for (int x = dx - 2; x <= dx + 2; x++) for (int z = dz - 2; z <= dz + 2; z++)
                w.getBlockAt(fx + x, y + 1, fz + z).setType(THEMES.get(number - 1).floor(), false);
            for (int z = dz - 2; z <= dz + 2; z++)
                w.getBlockAt(fx + dx, y + 2, fz + z).setType(THEMES.get(number - 1).floor(), false);
        }
        if (number == 12) {
            // Shallow flooded shelves, with dry crossings at z = -4, 0, +4.
            for (int dx : new int[]{-4, 4}) for (int dz = -15; dz <= 15; dz++) {
                if (dz == -4 || dz == 0 || dz == 4) continue;
                w.getBlockAt(fx + dx, y, fz + dz).setType(Material.WATER, false);
                w.getBlockAt(fx + dx, y - 1, fz + dz).setType(Material.PRISMARINE_BRICKS, false);
            }
        }
        if (number == 13) {
            // Contained, visible lava strips; three broad stone bridges remain.
            for (int dx : new int[]{-5, 5}) for (int dz = -14; dz <= 14; dz++) {
                if (Math.abs(dz) <= 2 || Math.abs(dz) >= 10 && Math.abs(dz) <= 12) continue;
                w.getBlockAt(fx + dx, y, fz + dz).setType(Material.LAVA, false);
                w.getBlockAt(fx + dx, y - 1, fz + dz).setType(Material.POLISHED_BLACKSTONE, false);
            }
        }
        if (number == 14) {
            // Magma/pressure-plate hazard lanes can be read from ordinary block state.
            for (int dx : new int[]{-5, 5}) for (int dz = -13; dz <= 13; dz++) {
                if (Math.abs(dz) <= 2 || dz % 7 == 0) continue;
                boolean pad = dz % 4 == 0;
                w.getBlockAt(fx + dx, y, fz + dz).setType(
                        pad ? Material.REDSTONE_LAMP : Material.MAGMA_BLOCK, false);
                if (pad) w.getBlockAt(fx + dx, y + 1, fz + dz).setType(Material.STONE_PRESSURE_PLATE, false);
            }
        }
        if (number == 15) for (int dx = -3; dx <= 3; dx++) for (int dz = 9; dz <= 15; dz++)
            w.getBlockAt(fx + dx, y + 1, fz + dz).setType(Material.PURPUR_BLOCK, false);
        placeSign(w.getBlockAt(chestX(number) + 2, y + 1, chestZ(number) - 1),
                number == 12 ? "浅水与干桥" : number == 13 ? "熔炉与石桥" : number == 14 ? "踏板与热砖" : "利用掩体",
                "中央可通行", "留意高低差");
    }
    private void placeButton(Block block, Material material) {
        Switch data = (Switch) Bukkit.createBlockData(material);
        data.setAttachedFace(Switch.AttachedFace.FLOOR);
        block.setBlockData(data, false);
    }
    private void placeSign(Block block, String a, String b, String c) {
        block.setType(Material.OAK_SIGN, false);
        if (block.getState() instanceof Sign sign) {
            sign.setLine(0, a);
            sign.setLine(1, b);
            sign.setLine(2, c);
            sign.update(true, false);
        }
    }

    private void updateFloorGuides() {
        World w = world();
        if (w == null) return;
        for (int number = 1; number <= maxFloor(); number++) {
            Block block = w.getBlockAt(nextX(number), Y[number - 1] + 1, chestZ(number) - 1);
            if (!(block.getState() instanceof Sign sign)) continue;
            if (number == maxFloor()) {
                sign.setLine(0, "最终宝库");
                sign.setLine(1, "清怪后完成");
                sign.setLine(2, "领取奖励");
                sign.setLine(3, "红钮离开");
            } else if (number == REST_FLOOR) {
                sign.setLine(0, "灯火驿站");
                sign.setLine(1, "休息补给");
                sign.setLine(2, "绿钮提前出发");
                sign.setLine(3, "三分钟自动下楼");
            } else {
                sign.setLine(0, "自动下楼");
                sign.setLine(1, "清怪后等待");
                sign.setLine(2, "10秒");
                sign.setLine(3, "无需按键");
            }
            sign.update(true, false);
        }
    }

    @EventHandler public void onNaturalSpawn(CreatureSpawnEvent event) {
        if (built && event.getEntity() instanceof Monster && floorAt(event.getLocation()) > 0
                && event.getSpawnReason() != CreatureSpawnEvent.SpawnReason.CUSTOM) event.setCancelled(true);
    }
    @EventHandler public void onChange(EntityChangeBlockEvent event) { if (inBuild(event.getBlock().getLocation())) event.setCancelled(true); }
    @EventHandler public void onBurn(BlockBurnEvent event) { if (inBuild(event.getBlock().getLocation())) event.setCancelled(true); }
    @EventHandler public void onIgnite(BlockIgniteEvent event) { if (inBuild(event.getBlock().getLocation())) event.setCancelled(true); }
    @EventHandler public void onFireSpread(BlockSpreadEvent event) {
        if (isFire(event.getNewState().getType()) && inBuild(event.getBlock().getLocation())) {
            event.setCancelled(true);
        }
    }
    @EventHandler public void onFlow(BlockFromToEvent event) { if (inBuild(event.getToBlock().getLocation())) event.setCancelled(true); }
    @EventHandler public void onExplosion(EntityExplodeEvent event) { if (built) event.blockList().removeIf(b -> inBuild(b.getLocation())); }
    @EventHandler public void onBlockExplosion(BlockExplodeEvent event) { if (built) event.blockList().removeIf(b -> inBuild(b.getLocation())); }
}
