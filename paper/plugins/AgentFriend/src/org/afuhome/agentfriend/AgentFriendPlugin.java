package org.afuhome.agentfriend;

import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import com.earth2me.essentials.Essentials;
import com.earth2me.essentials.User;
import com.earth2me.essentials.Warps;
import com.nisovin.magicspells.Spell;
import com.nisovin.magicspells.events.SpellCastEvent;
import com.nisovin.magicspells.events.SpellCastedEvent;
import com.nisovin.magicspells.events.SpellTargetLocationEvent;
import com.nisovin.magicspells.util.SpellData;
import com.sk89q.worldedit.bukkit.BukkitAdapter;
import com.sk89q.worldedit.math.BlockVector3;
import com.sk89q.worldguard.WorldGuard;
import com.sk89q.worldguard.protection.regions.ProtectedRegion;
import dev.aurelium.auraskills.api.AuraSkillsApi;
import dev.aurelium.auraskills.api.skill.Skills;
import dev.aurelium.auraskills.api.user.SkillsUser;
import org.bukkit.Bukkit;
import org.bukkit.boss.BarColor;
import org.bukkit.boss.BarStyle;
import org.bukkit.boss.BossBar;
import org.bukkit.ChatColor;
import org.bukkit.GameMode;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.NamespacedKey;
import org.bukkit.Particle;
import org.bukkit.Sound;
import org.bukkit.Statistic;
import org.bukkit.World;
import org.bukkit.block.Block;
import org.bukkit.block.TileState;
import org.bukkit.block.data.type.Switch;
import org.bukkit.command.Command;
import org.bukkit.command.CommandExecutor;
import org.bukkit.command.CommandSender;
import org.bukkit.command.ConsoleCommandSender;
import org.bukkit.command.RemoteConsoleCommandSender;
import org.bukkit.command.TabCompleter;
import org.bukkit.entity.Entity;
import org.bukkit.entity.EntityType;
import org.bukkit.entity.LivingEntity;
import org.bukkit.entity.Monster;
import org.bukkit.entity.Player;
import org.bukkit.entity.Villager;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.block.Action;
import org.bukkit.event.block.BlockBreakEvent;
import org.bukkit.event.block.BlockBurnEvent;
import org.bukkit.event.block.BlockDamageEvent;
import org.bukkit.event.block.BlockExplodeEvent;
import org.bukkit.event.block.BlockFromToEvent;
import org.bukkit.event.block.BlockIgniteEvent;
import org.bukkit.event.block.BlockPlaceEvent;
import org.bukkit.event.entity.CreatureSpawnEvent;
import org.bukkit.event.entity.EntityChangeBlockEvent;
import org.bukkit.event.entity.EntityDamageEvent;
import org.bukkit.event.entity.EntityExplodeEvent;
import org.bukkit.event.entity.EntityTeleportEvent;
import org.bukkit.event.world.EntitiesLoadEvent;
import org.bukkit.event.inventory.InventoryClickEvent;
import org.bukkit.event.inventory.ClickType;
import org.bukkit.event.inventory.InventoryCloseEvent;
import org.bukkit.event.inventory.InventoryDragEvent;
import org.bukkit.event.player.PlayerInteractEvent;
import org.bukkit.event.player.PlayerDropItemEvent;
import org.bukkit.event.player.PlayerJoinEvent;
import org.bukkit.event.player.PlayerLoginEvent;
import org.bukkit.event.player.PlayerMoveEvent;
import org.bukkit.event.player.PlayerQuitEvent;
import org.bukkit.event.player.PlayerCommandPreprocessEvent;
import org.bukkit.event.player.PlayerGameModeChangeEvent;
import org.bukkit.plugin.Plugin;
import org.bukkit.potion.PotionEffect;
import org.bukkit.potion.PotionEffectType;
import org.bukkit.inventory.EquipmentSlot;
import org.bukkit.inventory.Inventory;
import org.bukkit.inventory.ItemStack;
import org.bukkit.inventory.meta.BookMeta;
import org.bukkit.inventory.meta.ItemMeta;
import org.bukkit.persistence.PersistentDataType;
import org.bukkit.plugin.java.JavaPlugin;

/** A vanilla-protocol command/compass bridge and bounded family arena for Paper. */
public final class AgentFriendPlugin extends JavaPlugin implements Listener, CommandExecutor, TabCompleter {
    private static final int X = -590, Z = -305, FLOOR = 90, RADIUS = 12;
    private static final UUID GODDESS_UUID = UUID.fromString("b2f9ceb0-8271-3470-b99f-e1c3ffe4edbd");
    private static final Set<Material> FORBIDDEN_GIFTS = Set.of(
            Material.BEDROCK, Material.BARRIER, Material.COMMAND_BLOCK,
            Material.CHAIN_COMMAND_BLOCK, Material.REPEATING_COMMAND_BLOCK,
            Material.COMMAND_BLOCK_MINECART, Material.STRUCTURE_BLOCK,
            Material.STRUCTURE_VOID, Material.JIGSAW, Material.DEBUG_STICK,
            Material.LIGHT, Material.SPAWNER, Material.END_PORTAL_FRAME);
    private static final long RUN_COOLDOWN_MS = 180_000L;
    private static final long RUN_TIMEOUT_MS = 360_000L;
    static final long TEAM_TELEPORT_COOLDOWN_MS = 20_000L;
    private static final long FIREWORKS_COOLDOWN_MS = 10_000L;
    private static final long STARLIGHT_COOLDOWN_MS = 10_000L;
    private static final long GROUP_HEAL_COOLDOWN_MS = 12_000L;
    private static final long FEATHER_COOLDOWN_MS = 90_000L;
    private static final long NIGHT_COOLDOWN_MS = 180_000L;
    private static final String ARENA_TAG = "afu_agentfriend_arena";
    private static final Set<Material> VILLAGE_WEEDS = Set.of(Material.SHORT_GRASS, Material.TALL_GRASS,
            Material.FERN, Material.LARGE_FERN, Material.DEAD_BUSH);
    private static final Map<String, Double> SPELL_MANA_COSTS = Map.ofEntries(
            Map.entry("blink", 4.0), Map.entry("food", 3.0),
            Map.entry("selfheal", 6.0),
            Map.entry("conjure_bread", 4.0), Map.entry("conjure_torch", 4.0),
            Map.entry("conjure_oak_log", 4.0), Map.entry("conjure_cobblestone", 4.0),
            Map.entry("conjure_crafting_table", 4.0), Map.entry("conjure_chest", 4.0),
            Map.entry("conjure_cake", 4.0), Map.entry("conjure_glass", 4.0));
    // Restrict public travel to this directory. The guild and the story camp use their own fixed public entrances.
    private record PublicPlace(String id, int slot, Material icon, String title, String hint) { }
    private record GiftIdea(String id, Material icon, String title) { }
    private record FocusSpell(String id, int slot, Material icon, String title, String hint) { }
    private static final List<FocusSpell> FOCUS_SPELLS = List.of(
            new FocusSpell("prospect", 10, Material.SPYGLASS, "§d探附近矿脉", "24–40 格；刻印工具再 +8"),
            new FocusSpell("home", 1, Material.RED_BED, "§a回村庄", "安全传送到出生村庄；6 魔力"),
            new FocusSpell("heal", 2, Material.GLISTERING_MELON_SLICE, "§a范围治疗", "治疗 8 格内受伤玩家；6 魔力"),
            new FocusSpell("feather", 3, Material.FEATHER, "§f羽落", "需要先学会"),
            new FocusSpell("fireworks", 4, Material.FIREWORK_ROCKET, "§6烟花术", "原版烟花粒子；1 魔力"),
            new FocusSpell("leap", 6, Material.RABBIT_FOOT, "§b跃空术", "高跳缓降；4 魔力"),
            new FocusSpell("flight", 7, Material.ELYTRA, "§d飞行术", "飞行 15 秒；10 魔力"),
            new FocusSpell("sense", 9, Material.RECOVERY_COMPASS, "§b探敌术", "寻找周围 24 格怪物；3 魔力"),
            new FocusSpell("prospect iron", 11, Material.RAW_IRON, "§f探铁矿", "范围随挖矿等级成长；6 魔力"),
            new FocusSpell("prospect diamond", 12, Material.DIAMOND, "§b探钻石", "范围随挖矿等级成长；6 魔力"),
            new FocusSpell("prospect gems", 13, Material.EMERALD, "§a探宝石", "钻石、绿宝石、青金石"),
            new FocusSpell("prospect coal", 14, Material.COAL, "§8探煤矿", "范围随挖矿等级成长；6 魔力"),
            new FocusSpell("prospect ancient", 15, Material.NETHERITE_SCRAP, "§6探远古残骸", "下界探矿"),
            new FocusSpell("prospect copper", 16, Material.RAW_COPPER, "§6探铜矿", "范围随挖矿等级成长；6 魔力"),
            new FocusSpell("prospect gold", 17, Material.RAW_GOLD, "§e探金矿", "范围随挖矿等级成长；6 魔力"),
            new FocusSpell("prospect redstone", 18, Material.REDSTONE, "§c探红石", "范围随挖矿等级成长；6 魔力"),
            new FocusSpell("starbolt", 19, Material.AMETHYST_SHARD, "§d星芒箭", "自动锁敌；4 魔力"),
            new FocusSpell("frostnova", 20, Material.SNOWBALL, "§b霜环", "近身控场和灭火；7 魔力"),
            new FocusSpell("flamewave", 21, Material.BLAZE_POWDER, "§6焰浪", "前方群攻；8 魔力"),
            new FocusSpell("selfheal", 22, Material.GOLDEN_APPLE, "§a治疗自己", "回复 4 颗心；6 魔力"),
            new FocusSpell("blink", 23, Material.ENDER_PEARL, "§d闪现", "短距离移动；4 魔力"),
            new FocusSpell("food", 24, Material.BREAD, "§e饱食", "恢复饥饿；3 魔力"),
            new FocusSpell("night", 25, Material.LANTERN, "§b夜视", "需要先学会；2 魔力"));
    private static final List<GiftIdea> GIFT_IDEAS = List.of(
            new GiftIdea("cherry_sapling", Material.CHERRY_SAPLING, "樱花树苗"),
            new GiftIdea("oak_boat", Material.OAK_BOAT, "橡木船"),
            new GiftIdea("lantern", Material.LANTERN, "灯笼"),
            new GiftIdea("lead", Material.LEAD, "拴绳"),
            new GiftIdea("name_tag", Material.NAME_TAG, "命名牌"),
            new GiftIdea("saddle", Material.SADDLE, "鞍"),
            new GiftIdea("map", Material.MAP, "地图"),
            new GiftIdea("flower_pot", Material.FLOWER_POT, "花盆"));
    private static final List<PublicPlace> PUBLIC_PLACES = List.of(
            new PublicPlace("yellowstone", 0, Material.CALCITE, "§e黄石奇境", "白色岩石与温泉地貌"),
            new PublicPlace("snow", 1, Material.SNOW_BLOCK, "§b雪原", "冰雪与雪地探险"),
            new PublicPlace("bamboo", 2, Material.BAMBOO, "§a竹林", "高高的竹子与雨林"),
            new PublicPlace("oasis", 3, Material.CACTUS, "§6沙漠绿洲", "沙漠里的水与绿意"),
            new PublicPlace("lavender", 4, Material.LILAC, "§d薰衣草谷", "紫色山谷与树林"),
            new PublicPlace("mushroom", 5, Material.RED_MUSHROOM, "§c蘑菇岛", "巨型蘑菇；留意山坡"),
            new PublicPlace("white_cliffs", 6, Material.QUARTZ_BLOCK, "§f白色峭壁", "白色山崖；留意脚下"),
            new PublicPlace("moonlight", 7, Material.GLOW_BERRIES, "§5月光林", "高地树林与夜色"),
            new PublicPlace("ship", 8, Material.OAK_BOAT, "§9海上大船", "落在甲板，别跳进海里"),
            new PublicPlace("guild", 9, Material.LECTERN, "§6冒险者公会", "村庄大厅；右键任务板接单"),
            new PublicPlace("village", 10, Material.BELL, "§a千灯主城 · 初始村庄", "主城广场和冒险者公会"),
            new PublicPlace(StoryContact.CAMP, 28, Material.SOUL_CAMPFIRE, "§6旅人营地 · 灯芽", "千灯新村，报到和领取新兵包"),
            new PublicPlace("cherry", 11, Material.CHERRY_SAPLING, "§d樱花林", "探索樱花树林"),
            new PublicPlace("plains", 12, Material.MAP, "§e平原村庄", "探索另一座村庄"),
            new PublicPlace("aincrad", 27, Material.ENDER_EYE, "§6艾恩葛朗特", "独立世界的主城与楼层冒险；不是出生村试炼塔"));
    // Additional destinations need BOTH a curated ID and a still-published waypoint
    // at exactly the same location from the warp owner. Never enumerate user warps.
    private static final List<PublicPlace> GUIDE_PLACES = List.of(
            new PublicPlace("homestead", 30, Material.OAK_DOOR, "§a千灯新宅地区", "抵达公共道路；建造前核对自己的宅地"),
            new PublicPlace("castle", 31, Material.STONE_BRICKS, "§6荒野古堡", "前往古堡外围探险"),
            new PublicPlace("flower_town", 32, Material.PEONY, "§d繁花小镇", "花田与小镇"),
            new PublicPlace("oriental_village", 33, Material.CHERRY_DOOR, "§6东方古村", "探访古村"),
            new PublicPlace("sky_palace", 34, Material.QUARTZ_PILLAR, "§b天穹空殿", "高空区域，注意脚下"),
            new PublicPlace("ain_tavern", 35, Material.BARREL, "§e艾因旅馆村", "艾恩葛朗特 · 旅馆村"),
            new PublicPlace("ain_skyvillage", 36, Material.FEATHER, "§b艾因空岛村", "艾恩葛朗特 · 高空村庄"),
            new PublicPlace("ain_jungle_village", 37, Material.JUNGLE_SAPLING, "§2艾因丛林村", "艾恩葛朗特 · 丛林村庄"),
            new PublicPlace("ain_savanna", 38, Material.ACACIA_SAPLING, "§6艾因萨瓦纳", "艾恩葛朗特 · 热带草原"),
            new PublicPlace("nether_fortress", 39, Material.NETHER_BRICKS, "§c下界炎魔堡垒", "下界险地，备好抗火和装备"),
            new PublicPlace("nether_bastion", 40, Material.BLACKSTONE, "§c下界猪灵堡垒", "下界险地，注意猪灵"),
            new PublicPlace("nether_lab", 41, Material.BREWING_STAND, "§c下界禁忌实验室", "下界险地，备好抗火和装备"),
            new PublicPlace("end_city", 42, Material.PURPUR_BLOCK, "§5末地浮空城", "末地高空，留意虚空"),
            new PublicPlace("end_palace", 43, Material.END_STONE_BRICKS, "§5末地水晶宫", "末地高空，留意虚空"));
    private final Map<Inventory, String> menus = new HashMap<>();
    private final Map<UUID, Integer> spellGuidePages = new HashMap<>();
    private record CompassButton(int slot, Material icon, String title, String hint, String action) { }
    private static final List<CompassButton> COMPASS_BUTTONS = List.of(
            new CompassButton(0, Material.WRITTEN_BOOK, "旅途指南", "从这里开始，查看探索、技能与公会指引", "menu:guide"),
            new CompassButton(1, Material.WRITABLE_BOOK, "命格书", "查看本人状态、职业与旅途说明", "book"),
            new CompassButton(2, Material.NAME_TAG, "职业与传承", "选择战法牧与生活方向，查看解锁途径", "profession:roles"),
            new CompassButton(3, Material.EXPERIENCE_BOTTLE, "技能学习与升级", "用技能点学习；只打开页面不会扣点", "profession:learn"),
            new CompassButton(4, Material.ENCHANTED_BOOK, "我的职业技能", "准备已学职业技能，再选择施放", "profession:skills"),
            new CompassButton(5, Material.EXPERIENCE_BOTTLE, "技能成长", "查看战斗、探索与采集熟练度", "menu:mastery"),
            new CompassButton(6, Material.BOOK, "法术图鉴", "分页阅读全部基础与职业技能；查看不施法", "menu:spell_guide"),
            new CompassButton(7, Material.BLAZE_ROD, "灵纹法杖", "绑定技能后手持使用；绑定本身不施法", "menu:focus"),
            new CompassButton(8, Material.CHEST, "个人仓库 · 10页540格", "点击选择任意页；奖励与照片在这里；远程开页2魔力；与54格大背包独立", "stash"),
            new CompassButton(9, Material.LODESTONE, "传送地点", "公共、命名与分享地点；成功传送消耗魔力", "menu:places"),
            new CompassButton(10, Material.PLAYER_HEAD, "找队友", "追踪队友方向，或消耗魔力安全传送", "menu:players"),
            new CompassButton(11, Material.GRASS_BLOCK, "领地与物品归属", "查看领地主人、授权与储物权限", "lands"),
            new CompassButton(12, Material.LECTERN, "冒险者公会", "注册、接委托、交付与查看个人奖励", "menu:guild"),
            new CompassButton(13, Material.WRITABLE_BOOK, "游记与创作", "写书、摄影、建筑、钓鱼与红石", "menu:life"),
            new CompassButton(14, Material.WRITABLE_BOOK, "任务市场", "工程、探索、职业试炼与居民事务", "market"),
            new CompassButton(15, Material.BELL, "居民事务板", "近郊探索、讨伐、照片与遗迹调查", "world:board"),
            new CompassButton(16, Material.OAK_SAPLING, "村庄新生活", "居民聊天、新手实习、商店与世界活动", "world:menu"),
            new CompassButton(17, Material.SPYGLASS, "女神相机 · 拍照", "点击选择第一人称、第三人称、俯视或清晰海报；成片自动进入个人奖励箱", "photo"),
            new CompassButton(18, Material.BLAZE_POWDER, "通用战斗与生存", "星芒箭、霜环、治疗；职业技能在角色成长中查看", "menu:combat"),
            new CompassButton(19, Material.RABBIT_FOOT, "探索与传送", "跃空、闪现、传送点与队友支援", "menu:utility"),
            new CompassButton(20, Material.SPYGLASS, "探矿术", "选择矿种，成功扫描才消耗魔力", "menu:prospect"),
            new CompassButton(21, Material.CRAFTING_TABLE, "造物术", "固定生活物资；成功造物消耗魔力", "menu:conjure"),
            new CompassButton(22, Material.FIREWORK_ROCKET, "观赏法术", "烟花与星尘；均有魔力与冷却要求", "menu:cosmetic"),
            new CompassButton(23, Material.IRON_SWORD, "试炼塔 · 按层挑战", "地面入口选难度；逐层自动下楼；arena 命令；入口传送6魔力", "arena"),
            new CompassButton(24, Material.WITHER_SKELETON_SKULL, "遗迹地下城 · 逐室探索", "各地遗迹步行探索；末室清怪后返回首室结算；dungeon 命令", "dungeons"),
            new CompassButton(25, Material.DIAMOND_SWORD, "PvP竞技场", "双方自愿匹配，同款装备对战", "menu:pvp"),
            new CompassButton(26, Material.LEATHER_CHESTPLATE, "换装皮肤", "打开皮肤画廊，手柄可直接选择", "skins"));
    // The entire final row is casting. Keep close/navigation outside these nine slots.
    private static final List<String> COMPASS_QUICK = List.of(
            "night", "selfheal", "blink", "flight", "heal", "feather", "food", "sense", "home");
    private static final int GUIDE_PAGE_SIZE = 36;
    private record TeammatePage(int index, Map<Integer, UUID> slots) {}
    private final Map<Inventory, TeammatePage> playerMenuTargets = new HashMap<>();
    private final Map<UUID, UUID> trackedPlayers = new HashMap<>();
    private final Map<UUID, BossBar> trackingBars = new HashMap<>();
    private final Map<UUID, Location> savedCompassTargets = new HashMap<>();
    private final Map<UUID, UUID> automaticCompassTargets = new HashMap<>();
    private final Set<UUID> compassAutoPaused = new HashSet<>();
    private final Map<UUID, Long> teamTeleportAt = new HashMap<>();
    private final Map<UUID, Long> focusUseAt = new HashMap<>();
    private final Map<UUID, Long> voidRescueAt = new HashMap<>();
    private final Set<UUID> participants = new HashSet<>();
    private final Set<UUID> mobs = new HashSet<>();
    private final Map<UUID, Long> fireworksCooldown = new HashMap<>();
    private final Map<String, Long> goddessCooldown = new HashMap<>();
    private GoddessGifts goddessGifts;
    private NamespacedKey compassKey;
    private NamespacedKey focusKey;
    private NamespacedKey focusSpellKey;
    private NamespacedKey imprintSpellKey;
    private WeaponEngravings weaponEngravings;
    private ShieldRunes shieldRunes;
    private NamespacedKey statusBookKey;
    private NamespacedKey guideSeenKey;
    private NamespacedKey mobKey;
    private NamespacedKey featherKey;
    private NamespacedKey nightKey;
    private boolean arenaBuilt;
    private boolean active;
    private int wave;
    private long startedAt;
    private long nextWaveAt;
    private long lastRun;
    private DungeonManager dungeon;
    private DungeonEditJournal dungeonEdits;
    DungeonEditJournal dungeonEdits() { return dungeonEdits; }
    private DungeonEnemyMoves dungeonEnemyMoves;
    private TrialEntranceControls trialButtons;
    private GuildManager guild;
    private DailyBoardManager dailyBoard;
    private TaskMarketManager taskMarket;
    private LifeGuildManager lifeGuild;
    private LifeGuildBuildings lifeBuildings;
    private VillageWatchManager villageWatch;
    private GuildHallManager guildHall;
    private GuildSharedStorage guildShared;
    private GuildStorageOwnership guildStorage;
    private TrialSharedSupplies trialSharedSupplies;
    TrialSharedSupplies trialSharedSupplies(){return trialSharedSupplies;}
    private PvpArenaManager pvpArena;
    private TrialRoadManager trialRoad;
    private CombatSpells combatSpells;
    private ProspectingSpell prospectingSpell;
    private TargetGuideParticles targetGuides;

    TargetGuideParticles targetGuides() { return targetGuides; }
    private UtilitySpells utilitySpells;
    private FlightLeases flightLeases;
    private SkillAssessments skillAssessments;
    private LifeChallenges lifeChallenges;
    private SpellMastery spellMastery;
    private ProfessionManager professions;
    private NativeRpg nativeRpg;
    private LegacyPointTransfers legacyPointTransfers;
    private AgentCliRecoveryService cliRecovery;
    AgentCliRecoveryService cliRecovery(){return cliRecovery;}
    private NpcEntityReadiness npcEntityReadiness;
    NpcEntityReadiness npcEntityReadiness(){
        if(npcEntityReadiness==null)npcEntityReadiness=new NpcEntityReadiness(this);
        return npcEntityReadiness;
    }
    /** Read-only rejection callback from the actual Vortex validator; never re-dispatches the request. */
    public void commandAdvice(Player player,String[] args){
        if(!Bukkit.isPrimaryThread())throw new IllegalStateException("advice requires primary thread");
        if(cliRecovery!=null)cliRecovery.reject(player,args,"UNKNOWN_SKILL","该技能ID不在当前Vortex配置中，请核对相近用法");
    }
    NativeRpg nativeRpg(){return nativeRpg;}
    LegacyPointTransfers legacyPointTransfers(){return legacyPointTransfers;}
    DungeonEnemyMoves dungeonEnemyMoves(){return dungeonEnemyMoves;}
    void inventoryBatch(Player p,String[] args){inventoryFeedback.command(p,args);}
    InventoryTidy inventoryTidy(){return inventoryFeedback.tidy();}
    /** Only typed, server-owned buttons reach here; existing commands keep their own authority. */
    void executePlayerMenuAction(Player p,AdventureMenuModel.Action action,String payload){
        switch(action){
            case BOOK_READ -> p.openBook(statusBook(p));
            case CLASS_MENU -> nativeRpg.delegate(p,"profession","menu");
            case SKILL_MENU -> nativeRpg.delegate(p,"skills","menu");
            case SPELLBOOK_MENU -> playerMenuCommand(p,"vortexrpg:spell menu");
            case TALENT_MENU -> {
                var state=nativeRpg.state(p);
                String profession=state.has("combat")?state.get("combat").getAsString():"";
                if(profession.isBlank()||profession.equals("none")){
                    p.sendMessage("§e天赋随职业开放。请先在职业菜单查看并自行选择；现在只是打开菜单，没有替你选职。");
                    nativeRpg.delegate(p,"profession","menu");
                }else playerMenuCommand(p,"vortexrpg:talent");
            }
            case QUEST_MENU -> playerMenuCommand(p,"vortexrpg:quest");
            case TRAINING_MENU -> openDungeonDifficultyMenu(p);
            case CONQUEST_MENU -> siteDungeons.command(p,new String[]{"dungeon","menu","aincrad_01"});
            case DUNGEON_MENU -> siteDungeons.command(p,new String[]{"dungeon","menu"});
            case GUILD_MENU -> openGuildMenu(p);
            case CONTRACT_MENU -> taskMarket.openMenu(p);
            case PLACES_MENU -> openPlacesMenu(p);
            case TRAVEL_APPLY -> confirmCompassTravel(p,payload);
            case BACKPACK -> {
                if(!p.hasPermission("backpack.use")){
                    p.sendMessage("§e随身大背包权限未开放，本次未打开。可先使用远程个人箱；请服主核对普通玩家的 backpack.use 权限。");
                    playerAdventureMenus.open(p,AdventureMenuModel.Page.STORAGE,"");
                }else playerMenuCommand(p,"minepacks:backpack open");
            }
            case STASH -> dungeon.openStashPages(p);
            case TIDY_BAG_CONFIRM -> playerMenuCommand(p,"mycli inventory tidy");
            case TIDY_STASH_CONFIRM -> playerMenuCommand(p,"mycli inventory tidy stash");
            case SHOP_MENU -> playerMenuCommand(p,"mycli trade shop menu");
            case RECYCLE_MENU -> playerMenuCommand(p,"mycli trade recycle menu");
            case AUCTION_MENU -> playerMenuCommand(p,"mycli trade auction menu");
            case PARTY_MENU -> {
                var state=nativeRpg.party(p);
                if(state.has("inParty")&&state.get("inParty").getAsBoolean())nativeRpg.route(p,new String[]{"guild","party","menu"});
                else playerAdventureMenus.open(p,AdventureMenuModel.Page.PARTY,"");
            }
            case PARTY_APPLY -> {
                var state=nativeRpg.party(p);
                boolean available=state.has("available")&&state.get("available").getAsBoolean();
                boolean inParty=state.has("inParty")&&state.get("inParty").getAsBoolean();
                boolean invited=state.has("pendingInvite")&&state.get("pendingInvite").isJsonObject();
                String inviter=invited?state.getAsJsonObject("pendingInvite").get("inviterUuid").getAsString():null;
                String chosen=AdventureMenuModel.partyAction(payload,available,inParty,inviter);
                if(chosen!=null)nativeRpg.route(p,new String[]{"guild","party",chosen});
                else p.sendMessage("§e队伍或邀请状态已变化，本次没有再次创建、接受或拒绝。请核对当前状态。");
                playerAdventureMenus.open(p,AdventureMenuModel.Page.PARTY,"");
            }
            case PLAYERS_MENU -> openMenu(p,"players");
            case WAYPOINTS_MENU -> waypoints.open(p,"own",1);
            case PHOTO_MENU -> photoCamera.menu(p);
            case ARCHIVE_MENU -> archives.command(p,new String[]{"archive","menu"});
            case SKIN_MENU -> playerMenuCommand(p,"skins");
            case LEGACY_SHORTCUTS -> openMenu(p,"skills");
            case CHAT_RULES -> communication.chatPolicy(p,false);
            case ONBOARDING_DETAILS -> agentCoach.menu(p);
            case STORY_MENU -> {
                if (worldLife != null && worldLife.story() != null) worldLife.story().openJournal(p);
            }
            case STORY_CHAPTER -> {
                if (worldLife != null && worldLife.story() != null && payload != null && !payload.isBlank()) {
                    worldLife.story().openChapter(p, payload);
                } else if (worldLife != null && worldLife.story() != null) {
                    worldLife.story().openJournal(p);
                }
            }
            case SUMMON_COMPANION -> {
                trySummonGuideCompanion(p, true);
                playerAdventureMenus.open(p, AdventureMenuModel.Page.GUIDE_COMPANION, "");
            }
            case CLAIM_STARTER_KIT -> {
                claimStarterKit(p);
                playerAdventureMenus.open(p, AdventureMenuModel.Page.ONBOARDING, "");
            }
            case EXPRESS_VILLAGE -> expressTravelToVillage(p);
            case STORY_STEP_ACTION -> {
                var story = worldLife != null ? worldLife.story() : null;
                if (payload != null && payload.startsWith("travel:")) {
                    previewCompassTravel(p, payload.substring("travel:".length()));
                } else if (payload != null && payload.startsWith("site:") && siteDungeons != null) {
                    siteDungeons.command(p, new String[]{"dungeon", "menu", payload.substring("site:".length())});
                } else if (payload != null && payload.startsWith("story_contract:") && story != null) {
                    story.executeContractAction(p,payload.substring("story_contract:".length()));
                } else if (payload != null && payload.startsWith("tm_") && taskMarket != null) {
                    taskMarket.routes().detailMenu(p, payload, "", 1);
                } else if (story != null) {
                    story.triggerTargetGuide(p);
                }
            }
            case ONBOARDING_NEXT -> {
                var entry=agentCoach.entryState(p);
                if(!entry.get("eligible").getAsBoolean()||!entry.get("step").getAsString().equals(payload)){
                    playerAdventureMenus.open(p,AdventureMenuModel.Page.ONBOARDING,"");
                    return;
                }
                switch(payload){
                    case "register" -> guild.command(p,new String[]{"guild","join"});
                    case "guide_start" -> worldLife.command(p,new String[]{"world","guide","start"});
                    case "route_choose", "life_accept" -> taskMarket.routes().open(p,"",1);
                    case "life_progress", "life_claim" -> openLifeGuildMenu(p);
                    default -> throw new IllegalArgumentException("unknown_onboarding_step");
                }
                if(payload.equals("register")||payload.equals("guide_start"))
                    playerAdventureMenus.open(p,AdventureMenuModel.Page.ONBOARDING,"");
            }
            case WHEEL_CAST -> {
                if (!payload.matches("[a-z0-9_]{1,48}")) throw new IllegalArgumentException("invalid_menu_skill");
                cast(p, payload);
            }
            case COMMON_USE -> {
                if(!NativeRpg.COMMON.contains(payload))throw new IllegalArgumentException("unknown_common_menu_skill");
                switch(payload){
                    case "travel" -> waypoints.open(p,"own",1);
                    case "team" -> openMenu(p,"players");
                    case "give" -> openMenu(p,"conjure");
                    case "prospect" -> openMenu(p,"prospect");
                    default -> cast(p,payload);
                }
            }
            default -> throw new IllegalArgumentException("not_an_external_menu_action");
        }
    }
    private void playerMenuCommand(Player p,String command){
        if(!p.performCommand(command))p.sendMessage("§e这个入口暂未就绪，未确认完成。请关闭后右键罗盘返回大厅；将时间和入口名称告知服主，交易或领取不要连续重试。");
    }
    public boolean nativeRpgSelected(){return nativeRpg!=null&&nativeRpg.selected();}
    /** Main-thread read-only HUD ABI shared by Java Eye and account-free web observation. */
    public String nativeViewerState(Player p){return viewerStatePublisher.snapshot(p);}
    public int nativeViewerStashPage(Player player) {return dungeon == null ? 0 : dungeon.openStashPage(player);}
    public boolean nativeRpgMayAct(Player p){return p.isOnline()&&!p.isDead()&&!isDowned(p)&&!isObserver(p)
        &&Set.of(GameMode.SURVIVAL,GameMode.ADVENTURE).contains(p.getGameMode())&&!pvpParticipant(p);}
    /** Existing travel authority reused by the two city gates; never an OP warp. */
    public boolean nativeCityTravel(Player p,String warp){
        if(!Set.of("aincrad","village").contains(warp)||isDowned(p)||dungeonParticipant(p)||pvpParticipant(p)
                ||siteDungeons!=null&&siteDungeons.isParticipant(p)||p.isInsideVehicle()){
            p.sendMessage("§e当前不能使用城门；先结束战斗、离开载具或完成救援。查询：/mycli status");return false;
        }
        try{
            var essentials=(com.earth2me.essentials.Essentials)Bukkit.getPluginManager().getPlugin("Essentials");
            Location target=essentials.getWarps().getWarp(warp);
            return travelMagic.command(p,"warp "+warp,target,"travel","双城传送门",TravelMagic.LOCAL_MANA);
        }catch(Exception unavailable){p.sendMessage("§e城门目标尚未就绪，本次不传送；可查询 /mycli waypoint。");return false;}
    }
    private TrialRescueManager trialRescue;
    private CombatRpg combatRpg;
    private boolean conquestWorldReady;
    private PlayerContracts playerContracts;
    private SocialActivityFeed socialFeed;
    private SocialBoardManager socialBoard;
    private SocialPartyCoordinator socialParty;
    SocialActivityFeed socialFeed() { return socialFeed; }
    SocialBoardManager socialBoard() { return socialBoard; }
    SocialPartyCoordinator socialParty() { return socialParty; }
    private VillageStructureProtection villageStructureProtection;
    private VillageTrades villageTrades;
    private TradeDirectory tradeDirectory;
    private ViewerStatePublisher viewerStatePublisher;
    private AgentStatePublisher agentStatePublisher;
    private SkillEventPublisher skillEventPublisher;
    private ProtectionAdvisor protectionAdvisor;
    private final PublicFarm publicFarm = new PublicFarm();
    PublicFarm publicFarm() { return publicFarm; }
    private BlockAccessPolicy blockAccess;
    BlockAccessPolicy encounterBlockAccess() { return blockAccess; }
    private HousingPolicy housing;
    private GoddessObservation goddessObservation;
    private AgentCoach agentCoach;
    private AgentEntry agentEntry;
    private AgentCommunication communication;
    private AppearanceGuide appearanceGuide;
    private PlayerNameTags playerNameTags;
    private TextBubbleManager textBubbles;
    private PhotoCameraManager photoCamera;
    private PublicArchives archives;
    PublicArchives archives(){return archives;}
    private InventoryFeedback inventoryFeedback;
    private PlayerAdventureMenus playerAdventureMenus;
    private ItemAppearances itemAppearances;
    private SoulboundGear soulboundGear;
    private DungeonGearAura dungeonGearAura;
    private TravelMagic travelMagic;
    private WaypointManager waypoints;
    private TravelMarkers travelMarkers;
    private LandmarkManager landmarks;
    private LandManager lands;

    boolean isSoulbound(ItemStack item) {
        return soulboundGear != null && soulboundGear.owner(item) != null;
    }
    private SkillVisuals skillVisuals;
    private GeneratedStructureProtection generatedStructures;
    private NativeTraversalPractice traversalPractice;
    private static final NamespacedKey LEGACY_NAMED_VILLAGER_KEY = new NamespacedKey("named-villagers", "namedvillager");
    private final Set<UUID> protectedResidentUuids = new HashSet<>();
    private final SpellPresentation spellPresentation = new SpellPresentation(this);
    private PrivateChatNames privateChatNames;

    @Override public void onEnable() {
        saveDefaultConfig();
        DurableConfigStore.onEnable(this);
        nativeRpg=new NativeRpg(this);
        worldLife = new WorldLifeManager(this);
        featureTutorials = new FeatureTutorials(this);
        traversalPractice = new NativeTraversalPractice(this);
        goddessGifts = new GoddessGifts(this);
        arenaBuilt = getConfig().getBoolean("arena-built", false);
        lastRun = getConfig().getLong("last-run", 0L);
        compassKey = new NamespacedKey(this, "skill_compass");
        focusKey = new NamespacedKey(this, "spell_focus");
        focusSpellKey = new NamespacedKey(this, "focus_spell");
        imprintSpellKey = new NamespacedKey(this, "imprint_spell");
        statusBookKey = new NamespacedKey(this, "status_book");
        guideSeenKey = new NamespacedKey(this, "guide_seen");
        mobKey = new NamespacedKey(this, "arena_mob");
        featherKey = new NamespacedKey(this, "learned_feather");
        nightKey = new NamespacedKey(this, "learned_night");
        getServer().getPluginManager().registerEvents(this, this);
        privateChatNames = new PrivateChatNames(this);
        travelMagic = new TravelMagic(this);
        getServer().getPluginManager().registerEvents(travelMagic, this);
        getCommand("mycli").setExecutor(this);
        getCommand("mycli").setTabCompleter(this);
        weaponEngravings = new WeaponEngravings(this, imprintSpellKey);
        shieldRunes = new ShieldRunes(this);
        shieldRunes.start();
        dungeonEdits = new DungeonEditJournal(this);
        dungeonEnemyMoves = new DungeonEnemyMoves(this);
        dungeon = new DungeonManager(this);
        trialSharedSupplies = new TrialSharedSupplies(this);
        trialButtons = new TrialEntranceControls(this);
        guild = new GuildManager(this, dungeon);
        lifeGuild = new LifeGuildManager(this, dungeon);
        villageWatch = new VillageWatchManager(this, dungeon);
        guildHall = new GuildHallManager(this);
        pvpArena = new PvpArenaManager(this);
        trialRoad = new TrialRoadManager(this);
        spellMastery = new SpellMastery(this);
        combatSpells = new CombatSpells(this);
        targetGuides = new TargetGuideParticles(this);
        prospectingSpell = new ProspectingSpell(this);
        flightLeases = new FlightLeases(this);
        utilitySpells = new UtilitySpells(this);
        professions = new ProfessionManager(this);
        skillAssessments = new SkillAssessments(this);
        skillVisuals = new SkillVisuals(this);
        blockAccess = new BlockAccessPolicy(this);
        villageStructureProtection = new VillageStructureProtection(this);
        lifeBuildings = new LifeGuildBuildings(this, lifeGuild);
        protectionAdvisor = new ProtectionAdvisor(this);
        lands = new LandManager(this);
        housing = new HousingPolicy(this);
        generatedStructures = new GeneratedStructureProtection(this);
        guildShared = new GuildSharedStorage(this);
        guildStorage = new GuildStorageOwnership(this);
        waypoints = new WaypointManager(this);
        travelMarkers = new TravelMarkers(this);
        landmarks = new LandmarkManager(this);
        agentEntry = new AgentEntry(this);
        agentCoach = new AgentCoach(this);
        communication = new AgentCommunication(this);
        appearanceGuide = new AppearanceGuide(this);
        archives = new PublicArchives(this);
        agentCoach.start();
        playerNameTags = new PlayerNameTags(this);
        playerNameTags.start();
        new WindowLifecycle(this);
        itemAppearances = new ItemAppearances(this);
        inventoryFeedback = new InventoryFeedback(this);
        textBubbles = new TextBubbleManager(this);
        photoCamera = new PhotoCameraManager(this);
        dailyBoard = new DailyBoardManager(this);
        taskMarket = new TaskMarketManager(this);
        playerContracts = new PlayerContracts(this);
        socialFeed = new SocialActivityFeed(this);
        socialBoard = new SocialBoardManager(this);
        socialParty = new SocialPartyCoordinator(this);
        try { conquestWorldReady=ConquestWorld.load(this); }
        catch (Exception failure) { getLogger().log(java.util.logging.Level.SEVERE,"Formal conquest unavailable; other activities retained",failure); }
        siteDungeons = new SiteDungeonManager(this);
        wildResets = new WildRuinResets(this);
        dungeonBuildPolicy = new DungeonBuildPolicy(this);
        getServer().getPluginManager().registerEvents(dungeonBuildPolicy, this);
        cliRecovery = new AgentCliRecoveryService(this);
        new WorldLifeActions(this);
        legacyPointTransfers = new LegacyPointTransfers(this);
        legacyPointTransfers.start();
        soulboundGear = new SoulboundGear(this);
        getServer().getPluginManager().registerEvents(soulboundGear, this);
        dungeonGearAura = new DungeonGearAura(this);
        dungeonGearAura.start();
        villageTrades = new VillageTrades(this);
        tradeDirectory = new TradeDirectory(this);
        trialRescue = new TrialRescueManager(this);
        lifeChallenges = new LifeChallenges(this);
        try { if (nativeRpg.selected() || CombatRpgRules.activate(getConfig().getBoolean("combat-rpg.enabled",false),
                getServer().getPluginManager().isPluginEnabled("VortexRPG"))) combatRpg = new CombatRpg(this); }
        catch (Exception failure) { getLogger().log(java.util.logging.Level.SEVERE, "Combat RPG unavailable; original progression retained", failure); }
        viewerStatePublisher = new ViewerStatePublisher(this, combatSpells, prospectingSpell, utilitySpells);
        viewerStatePublisher.start();
        playerAdventureMenus = new PlayerAdventureMenus(this);
        getServer().getPluginManager().registerEvents(new SpawnGuideMenu(this), this);
        agentStatePublisher = new AgentStatePublisher(this, combatSpells, prospectingSpell, utilitySpells);
        agentStatePublisher.start();
        skillEventPublisher = new SkillEventPublisher(this);
        skillEventPublisher.start();
        new MobDeathPublisher(this);
        if (arenaBuilt) cleanupMobs();
        Bukkit.getScheduler().runTaskTimer(this, this::tickArena, 20L, 20L);
        Bukkit.getScheduler().runTaskTimer(this, this::tickPlayerTracking, 10L, 10L);
        Bukkit.getScheduler().runTaskTimer(this, publicFarm::discardChangedCells, 20L, 20L);
        Bukkit.getScheduler().runTaskTimer(this, () -> {
            for (Player player : Bukkit.getOnlinePlayers()) {
                if (player.getGameMode() != GameMode.SPECTATOR)
                    BackpackShortcutMigration.restoreMissing(player, dungeon);
            }
        }, 1200L, 1200L);
        loadProtectedResidentUuids();
        if (getServer().getPluginManager().getPlugin("NamedVillagers") == null && !protectedResidentUuids.isEmpty()) {
            for (World world : Bukkit.getWorlds()) {
                for (Entity entity : world.getEntities()) cleanLegacyNamedEntity(entity);
            }
        }
        getLogger().info("Ready; arena-built=" + arenaBuilt + ", Paper " + getServer().getBukkitVersion() + " vanilla protocol");
    }

    @Override public void onDisable() {
        if (legacyPointTransfers != null) legacyPointTransfers.shutdown();
        if (shieldRunes != null) shieldRunes.stop();
        if (dungeonEnemyMoves != null) dungeonEnemyMoves.shutdown();
        if(npcEntityReadiness!=null)npcEntityReadiness.close();
        if(cliRecovery!=null)cliRecovery.close();
        if (combatRpg != null) combatRpg.close();
        if (lifeChallenges != null) lifeChallenges.shutdown();
        if (privateChatNames != null) privateChatNames.stop();
        if (itemAppearances != null) itemAppearances.stop();
        if (tradeDirectory != null) tradeDirectory.shutdown();
        if (targetGuides != null) targetGuides.stop();
        if (photoCamera != null) photoCamera.stop();
        if (siteDungeons != null) siteDungeons.shutdown();
        if (playerContracts != null) playerContracts.shutdown();
        if (skillVisuals != null) skillVisuals.stop();
        if (skillAssessments != null) skillAssessments.shutdown();
        if (professions != null) professions.shutdown();
        if (lands != null) lands.stop();
        if (waypoints != null) waypoints.shutdown();
        if (landmarks != null) landmarks.shutdown();
        if (taskMarket != null) taskMarket.shutdown();
        if (pvpArena != null) pvpArena.shutdown();
        if (dungeonGearAura != null) dungeonGearAura.stop();
        if (agentCoach != null) agentCoach.stop();
        if (playerNameTags != null) playerNameTags.stop();
        if (textBubbles != null) textBubbles.stop();
        if (dungeon != null) dungeon.shutdown();
        if (archives != null) archives.shutdown();
        if (trialRescue != null) trialRescue.shutdown();
        if (active) {
            lastRun = System.currentTimeMillis();
            getConfig().set("last-run", lastRun);
            saveConfig();
        }
        cleanupMobs();
        if(playerAdventureMenus!=null)playerAdventureMenus.shutdown();
        menus.clear();
        playerMenuTargets.clear();
        trackedPlayers.clear();
        trackingBars.values().forEach(BossBar::removeAll);
        trackingBars.clear();
        for (UUID id : new HashSet<>(savedCompassTargets.keySet())) {
            Player player = Bukkit.getPlayer(id);
            if (player != null) restoreCompass(player);
        }
        savedCompassTargets.clear();
        automaticCompassTargets.clear();
        compassAutoPaused.clear();
        teamTeleportAt.clear();
        focusUseAt.clear();
        if (viewerStatePublisher != null) viewerStatePublisher.stop();
        if (agentStatePublisher != null) agentStatePublisher.stop();
        if (skillEventPublisher != null) skillEventPublisher.stop();
        if (spellMastery != null) spellMastery.shutdown();
        if (protectionAdvisor != null) protectionAdvisor.stop();
        if (combatSpells != null) combatSpells.clear();
        if (prospectingSpell != null) prospectingSpell.clear();
        if (utilitySpells != null) utilitySpells.clear();
        if (flightLeases != null) flightLeases.shutdown();
        DurableConfigStore.close(this);
    }

    @Override public void saveConfig() { DurableConfigStore.save(this); }
    @Override public void reloadConfig() {
        String image=DurableConfigStore.beforeReload(this);
        super.reloadConfig();
        DurableConfigStore.afterReload(this,image);
    }

    private World world() { return Bukkit.getWorld("world"); }
    VillageStructureProtection villageProtection() { return villageStructureProtection; }
    GuildHallManager guildHall() { return guildHall; }

    /** Checks a loaded service body without creating, moving or reconfiguring it. */
    public boolean isManagedVoiceServiceBody(String service, UUID actor) {
        return "guild-receptionist".equals(service) && guildHall != null && guildHall.isReceptionistVoiceBody(actor);
    }

    public boolean isTrialPlatformVoiceServiceBody(String service, UUID actor) {
        return trialResidentServicePost(service, actor) != null;
    }

    /** Fixed service counter anchor for the authoritative resident body. */
    public Location trialResidentServicePost(String service, UUID actor) {
        return Bukkit.isPrimaryThread() && isEnabled() && dungeon != null ? dungeon.platformMerchantPost(service, actor) : null;
    }

    /** Reapply the original service role before the resident lifecycle admits a confirmed return. */
    public boolean restoreTrialResidentServiceBody(String service, org.bukkit.entity.Villager actor) {
        return Bukkit.isPrimaryThread() && isEnabled() && dungeon != null && dungeon.restorePlatformMerchant(service, actor);
    }
    GuildSharedStorage guildShared() { return guildShared; }
    GuildStorageOwnership guildStorage() { return guildStorage; }
    ProtectionAdvisor protectionAdvisor() { return protectionAdvisor; }
    /** Read-only native NPC bridge: identical land/structure rules, no OP or owner impersonation. */
    public String residentProtection(org.bukkit.entity.Player principal, String action, int x, int y, int z) {
        if (!org.bukkit.Bukkit.isPrimaryThread() || principal == null || principal.isOp()
                || !java.util.Set.of("break", "place", "container", "use").contains(action))
            throw new IllegalArgumentException("Invalid resident protection query");
        return protectionAdvisor.observe(principal, action, x, y, z).toString();
    }
    boolean bypassBlockProtection(Player player, Location at) {
        return blockAccess != null && blockAccess.allows(player, at);
    }
    private DungeonBuildPolicy dungeonBuildPolicy;
    DungeonBuildPolicy dungeonBuildPolicy() { return dungeonBuildPolicy; }
    boolean editableDungeon(Player player, Location at) {
        return dungeonBuildPolicy != null && dungeonBuildPolicy.editable(player, at);
    }
    boolean trustedBlockEditor(Player player) { return blockAccess!=null&&blockAccess.trustedEditor(player); }
    GeneratedStructureProtection generatedStructures() { return generatedStructures; }
    NativeTraversalPractice traversalPractice() { return traversalPractice; }
    LandManager lands() { return lands; }
    HousingPolicy housing() { return housing; }
    WaypointManager waypoints() { return waypoints; }
    LandmarkManager landmarks() { return landmarks; }
    DailyBoardManager dailyBoard() { return dailyBoard; }
    TaskMarketManager taskMarket() { return taskMarket; }
    /**
     * Server-internal projection for the authenticated role bridge. The bridge resolves and
     * authorizes the original UUID before invoking this method on the game thread.
     */
    public String originalRoleAssets(UUID originalPlayerUuid) {
        if (!Bukkit.isPrimaryThread() || !isEnabled() || originalPlayerUuid == null
                || dungeon == null || guild == null || professions == null || nativeRpg == null)
            throw new IllegalStateException("Original role assets unavailable");
        var summary = new com.google.gson.JsonObject();
        var stash = dungeon.stashOverview(originalPlayerUuid, dungeon.stashSnapshot(originalPlayerUuid)).json();
        // Player CLI directions would incorrectly imply that a native entity can withdraw these items.
        stash.remove("nextCommand");
        summary.add("personalStash", stash);
        summary.add("guild", guild.originalRoleProgress(originalPlayerUuid));
        summary.add("rpg", nativeRpg.selected() ? nativeRpg.originalRoleProgress(originalPlayerUuid)
                : professions.originalRoleProgress(originalPlayerUuid));
        return summary.toString();
    }

    GuildManager guild() { return guild; }
    ProfessionManager professions() { return professions; }
    FlightLeases flightLeases() { return flightLeases; }
    SkillAssessments skillAssessments() { return skillAssessments; }
    LifeChallenges lifeChallenges() { return lifeChallenges; }
    AgentEntry agentEntry() { return agentEntry; }
    AgentCommunication communication() { return communication; }
    AgentCoach agentCoach() { return agentCoach; }
    /** Owner progress and live situational scene used by that player's own Guide Fairy companion. */
    public String playerGuideHints(Player player) {
        var state=agentCoach.entryState(player);
        var safe=new com.google.gson.JsonObject();
        for(String key:List.of("step","title","completed","checklist")){
            if(state.has(key))safe.add(key,state.get(key));
        }
        var next=state.has("step")?AdventureMenuModel.onboardingNext(state.get("step").getAsString()):null;
        if(next!=null)safe.addProperty("menuAction",next.title());
        String chapterId="",chapterTitle="",stageId="",stageTitle="",stageDescription="",directionHint="";
        int progressCurrent=-1,progressTarget=-1;
        Location pLoc=player.getLocation();
        World pWorld=pLoc.getWorld();
        String worldName=pWorld!=null?pWorld.getName():"world";
        String worldKey=pWorld!=null?pWorld.getKey().toString():worldName;
        var story=worldLife!=null?worldLife.story():null;
        if(story!=null){
            var ch=story.activeChapter(player);
            var stage=story.currentStage(player);
            var stState=story.state(player);
            if(ch!=null){chapterId=ch.id();chapterTitle=ch.title();safe.addProperty("campaignChapterId",chapterId);safe.addProperty("campaignChapterTitle",chapterTitle);}
            if(stage!=null){
                stageId=stage.id();stageTitle=stage.title();stageDescription=stage.description();
                if(stState.has("blockedReason")&&stState.has("advice"))
                    stageDescription=stState.get("advice").getAsString();
                safe.addProperty("campaignStageId",stageId);
                safe.addProperty("campaignStageTitle",stageTitle);
                safe.addProperty("campaignDescription",stageDescription);
            }
            if(stState.has("progressCurrent")&&stState.has("progressTarget")){
                progressCurrent=stState.get("progressCurrent").getAsInt();
                progressTarget=stState.get("progressTarget").getAsInt();
                safe.addProperty("campaignProgressCurrent",progressCurrent);
                safe.addProperty("campaignProgressTarget",progressTarget);
            }
            Location target=story.activeTargetLocation(player);
            if(target!=null&&target.getWorld()!=null){
                var tgt=new com.google.gson.JsonObject();
                tgt.addProperty("world",target.getWorld().getName());
                tgt.addProperty("x",Math.round(target.getX()));
                tgt.addProperty("y",Math.round(target.getY()));
                tgt.addProperty("z",Math.round(target.getZ()));
                if(stage!=null&&stage.target()!=null&&!stage.target().label().isEmpty()){
                    tgt.addProperty("label",stage.target().label());
                    safe.addProperty("campaignTargetLabel",stage.target().label());
                }
                double arrivalRadius = 6.0;
                if (stage != null) {
                    if (stage.kind() == RpgStoryRules.Kind.VISIT_AREA) {
                        arrivalRadius = RpgStoryRules.parseArea(stage.reference()).radius();
                    } else if (stage.kind() == RpgStoryRules.Kind.TALK || stage.kind() == RpgStoryRules.Kind.TALK_OR_GRADUATE) {
                        arrivalRadius = 8.0;
                    }
                }
                if (target.getWorld().equals(pWorld))
                    tgt.addProperty("distance", Math.round(target.distance(pLoc)));
                directionHint = GuideFairySignals.directionHint(worldName, pLoc.getX(), pLoc.getY(), pLoc.getZ(),
                        target.getWorld().getName(), target.getX(), target.getY(), target.getZ(), arrivalRadius);
                safe.addProperty("campaignDirection", directionHint);
                safe.add("campaignTarget",tgt);
            }
        }
        if(guild!=null&&guild.hasActiveContract(player)){
            var gs=guild.progressState(player);
            if(gs.has("title"))safe.addProperty("activeContractTitle",gs.get("title").getAsString());
        }
        if(nativeRpg.selected()){
            var ns=nativeRpg.state(player);
            if(ns.has("className"))safe.addProperty("profession",ns.get("className").getAsString());
            if(ns.has("level"))safe.addProperty("level",ns.get("level").getAsInt());
        }
        boolean hasStarterKit=player.getPersistentDataContainer().has(new NamespacedKey(this,"qd_starter_kit_v1"),PersistentDataType.BYTE);
        safe.addProperty("hasStarterKit",hasStarterKit);

        double maxHp=player.getAttribute(org.bukkit.attribute.Attribute.GENERIC_MAX_HEALTH)!=null
                ?player.getAttribute(org.bukkit.attribute.Attribute.GENERIC_MAX_HEALTH).getValue():20.0;
        double hp=player.getHealth();
        boolean dead=player.isDead();
        boolean lowHealth=!dead&&hp>0&&hp<=Math.max(6.0,maxHp*0.4);
        int food=player.getFoodLevel();
        boolean hungry=food<=10;
        boolean inTrial=dungeon!=null&&dungeon.isParticipant(player),inSite=siteDungeons!=null&&siteDungeons.isParticipant(player),inPvp=pvpParticipant(player),downed=isDowned(player);
        int armorPieces=0;
        for(ItemStack piece:player.getInventory().getArmorContents())if(piece!=null&&!piece.getType().isAir())armorPieces++;
        boolean hasMelee=false,hasFoodInBag=false,hasCompass=false;
        for(ItemStack item:player.getInventory().getContents()){
            if(item==null||item.getType().isAir())continue;
            Material t=item.getType();
            if(DungeonLoadoutRules.melee(t.name()))hasMelee=true;
            if(t.isEdible()&&!UNSAFE_FOOD.contains(t))hasFoodInBag=true;
            if(t==Material.COMPASS)hasCompass=true;
        }
        long dayTime=pWorld!=null?pWorld.getTime()%24000L:0L;
        String period=dayTime<12000L?"白天":dayTime<13500L?"黄昏":"夜晚";
        boolean armorWarning=pWorld!=null&&pWorld.getEnvironment()==World.Environment.NORMAL
                &&GuideFairySignals.armorWarningTime(dayTime);
        var ownerState=new com.google.gson.JsonObject();
        ownerState.addProperty("health",Math.round(hp));
        ownerState.addProperty("maxHealth",Math.round(maxHp));
        ownerState.addProperty("lowHealth",lowHealth);
        ownerState.addProperty("dead",dead);
        ownerState.addProperty("food",food);
        ownerState.addProperty("hungry",hungry);
        ownerState.addProperty("world",worldName);
        ownerState.addProperty("worldKey",worldKey);
        if(pWorld!=null)ownerState.addProperty("biome",pWorld.getBiome(pLoc).getKey().toString());
        ownerState.addProperty("period",period);
        ownerState.addProperty("weather",pWorld!=null&&pWorld.hasStorm()?"降水":"晴");
        ownerState.addProperty("inTrialTower",inTrial);
        if(dungeon!=null){
            String trialRun=dungeon.trialRunId(player);
            if(!trialRun.isBlank())ownerState.addProperty("trialRunId",trialRun);
            String recentTrialDefeat=dead?"":dungeon.recentTrialDefeat(player);
            if(!recentTrialDefeat.isBlank())ownerState.addProperty("recentTrialDefeat",recentTrialDefeat);
        }
        ownerState.addProperty("inSiteDungeon",inSite);
        ownerState.addProperty("inPvp",inPvp);
        ownerState.addProperty("downed",downed);
        ownerState.addProperty("armorPieces",armorPieces);
        ownerState.addProperty("hasMeleeWeapon",hasMelee);
        ownerState.addProperty("hasFoodInBag",hasFoodInBag);
        ownerState.addProperty("hasCompass",hasCompass);
        double currentMana = -1.0;
        if(nativeRpg.selected()){
            var manaJson=nativeRpg.mana(player);
            if(manaJson.isJsonObject()&&manaJson.getAsJsonObject().has("current")){
                var curElem=manaJson.getAsJsonObject().get("current");
                ownerState.add("mana",curElem);
                if(curElem.isJsonPrimitive()&&curElem.getAsJsonPrimitive().isNumber())currentMana=curElem.getAsDouble();
                if(manaJson.getAsJsonObject().has("max"))ownerState.add("maxMana",manaJson.getAsJsonObject().get("max"));
            }
        } else {
            SkillsUser user = skillsUser(player);
            if (user != null) currentMana = user.getMana();
        }
        Long healCd = readBasicCooldown(player, "selfheal");
        boolean canCastSelfHeal = hasLearnedSkill(player, "selfheal") && currentMana >= 6.0 && healCd != null && healCd == 0L;
        ownerState.addProperty("canCastSelfHeal", canCastSelfHeal);
        safe.add("ownerState",ownerState);

        String areaName=GuideFairySignals.areaName(worldKey,pLoc.getX(),pLoc.getZ());
        var scene=new com.google.gson.JsonObject();
        scene.addProperty("areaName",areaName);
        scene.addProperty("supplyHint",GuideFairySignals.supplyHint(areaName,inTrial||inSite||inPvp));
        String dengyaHint = "";
        boolean dengyaNearby = false;
        if(story!=null){
            var nearbyGuides=new com.google.gson.JsonArray();
            var registeredSites=new com.google.gson.JsonArray();
            var guideMatches=new ArrayList<Map.Entry<Integer,String>>();
            var siteMatches=new ArrayList<Map.Entry<Integer,String>>();
            for(var elem:story.places()){
                var row=elem.getAsJsonObject();
                String gid=row.has("id")?row.get("id").getAsString():"";
                String w=row.has("world")?row.get("world").getAsString():"";
                if(!w.equals(worldName)&&(pWorld==null||!w.equals(pWorld.getKey().toString())))continue;
                if(!row.has("x")||!row.has("y")||!row.has("z"))continue;
                double gx=row.get("x").getAsDouble(),gy=row.get("y").getAsDouble(),gz=row.get("z").getAsDouble();
                double d3=Math.sqrt(Math.pow(gx-pLoc.getX(),2)+Math.pow(gy-pLoc.getY(),2)+Math.pow(gz-pLoc.getZ(),2));
                boolean isLoaded=row.has("loaded")&&row.get("loaded").getAsBoolean();
                String posSource=row.has("positionSource")?row.get("positionSource").getAsString():"";
                if("dengya".equals(gid)){
                    dengyaHint=GuideFairySignals.guideDirectionHint(worldName,pLoc.getX(),pLoc.getY(),pLoc.getZ(),w,gx,gy,gz);
                    boolean liveGuide=isLoaded&&"live_entity".equals(posSource);
                    dengyaNearby=liveGuide&&d3<=8.0;
                    if(!dengyaHint.isBlank())scene.addProperty("dengyaDirection",dengyaHint);
                    scene.addProperty("dengyaLoaded",liveGuide);
                }
                if(d3<=20.0){
                    String n=row.has("name")?row.get("name").getAsString():"向导";
                    double dy=gy-pLoc.getY();
                    String vert=Math.abs(dy)>=5.0?(dy>0?"·上方"+Math.round(dy)+"格":"·下方"+Math.round(-dy)+"格"):"";
                    if(isLoaded&&"live_entity".equals(posSource)){
                        guideMatches.add(Map.entry((int)Math.round(d3),n+"("+Math.round(d3)+"格"+vert+(d3<=8.0?"·可交谈":"")+")"));
                    }else{
                        siteMatches.add(Map.entry((int)Math.round(d3),n+"(未加载·登记位置 "+Math.round(d3)+"格"+vert+")"));
                    }
                }
            }
            guideMatches.sort(Map.Entry.comparingByKey());
            siteMatches.sort(Map.Entry.comparingByKey());
            for(int i=0;i<Math.min(4,guideMatches.size());i++)nearbyGuides.add(guideMatches.get(i).getValue());
            for(int i=0;i<Math.min(4,siteMatches.size());i++)registeredSites.add(siteMatches.get(i).getValue());
            scene.add("nearbyGuides",nearbyGuides);
            if(registeredSites.size()>0)scene.add("registeredGuideSites",registeredSites);
        }
        int hostiles=0;double nearestDist=Double.MAX_VALUE;String nearestHostile="";
        for(Entity e:player.getNearbyEntities(14,14,14)){
            if(!(e instanceof org.bukkit.entity.Enemy||e instanceof org.bukkit.entity.Monster)||!e.isValid()||e.isDead()||e.hasMetadata("NPC"))continue;
            double dSq=e.getLocation().distanceSquared(pLoc);
            if(dSq>196.0)continue;
            if(dSq>16.0&&!player.hasLineOfSight(e))continue;
            hostiles++;
            double d=Math.sqrt(dSq);
            if(d<nearestDist){nearestDist=d;nearestHostile=friendlyHostileLabel(e.getType())+"("+Math.round(d)+"格)";}
        }
        scene.addProperty("nearbyHostilesCount",hostiles);
        if(!nearestHostile.isEmpty())scene.addProperty("nearestHostile",nearestHostile);
        safe.add("scene",scene);

        var signal=GuideFairySignals.selectSignal(downed,lowHealth,hp,maxHp,hungry,hasFoodInBag,canCastSelfHeal,
                inTrial||inSite,armorWarning&&!inPvp,armorPieces,hasStarterKit,areaName,dengyaHint,dengyaNearby,
                chapterTitle,chapterId,stageId,stageTitle,stageDescription,directionHint,progressCurrent,progressTarget);
        if(signal!=null){
            var sigObj=new com.google.gson.JsonObject();
            sigObj.addProperty("key",signal.key());
            sigObj.addProperty("priority",signal.priority());
            sigObj.addProperty("summary",signal.summary());
            safe.add("guideSignal",sigObj);
        }
        return safe.toString();
    }
    private static String friendlyHostileLabel(org.bukkit.entity.EntityType type){
        return switch(type){
            case ZOMBIE,ZOMBIE_VILLAGER->"僵尸";case HUSK->"尸壳";case DROWNED->"溺尸";
            case SKELETON->"骷髅";case STRAY->"流浪者";case SPIDER->"蜘蛛";case CAVE_SPIDER->"洞穴蜘蛛";
            case CREEPER->"苦力怕";case WITCH->"女巫";case PILLAGER->"掠夺者";case VINDICATOR->"卫道士";
            case ENDERMAN->"末影人";case BLAZE->"烈焰人";default->type.name().toLowerCase(Locale.ROOT);
        };
    }
    void openAdventurePage(Player p, AdventureMenuModel.Page page, String detail) {
        if (playerAdventureMenus != null) playerAdventureMenus.open(p, page, detail);
    }
    private com.google.gson.JsonObject readGuideBridgeStatus(Player p) {
        try {
            var bridge = Bukkit.getPluginManager().getPlugin("QiandengjiMaidBridge");
            if (bridge == null || !bridge.isEnabled()) return null;
            String raw = (String) bridge.getClass().getMethod("playerGuideStatus", Player.class).invoke(bridge, p);
            return com.google.gson.JsonParser.parseString(raw).getAsJsonObject();
        } catch (Exception ignored) { return null; }
    }
    boolean hasGuideCompanion(Player p) {
        var st = readGuideBridgeStatus(p);
        return st != null && st.has("guide") && st.getAsJsonObject("guide").has("confirmed")
                && st.getAsJsonObject("guide").get("confirmed").getAsBoolean();
    }
    String guideCompanionSummary(Player p) {
        var st = readGuideBridgeStatus(p);
        if (st == null || !st.has("enabled") || !st.get("enabled").getAsBoolean()) return "暂未开放";
        if (!st.has("guide")) return "罗盘可召唤";
        var guide = st.getAsJsonObject("guide");
        String name = guide.has("name") ? guide.get("name").getAsString() : "伙伴";
        return (guideWithinReach(p, st) ? "同行 · " : "待召回 · ") + name;
    }

    private boolean guideWithinReach(Player owner, com.google.gson.JsonObject status) {
        if (!status.has("loaded") || !status.get("loaded").getAsBoolean()) return false;
        var guideId = CompanionFields.bodyId(status.getAsJsonObject("guide"));
        if (guideId == null) return false;
        try {
            var body = Bukkit.getEntity(guideId);
            return body instanceof LivingEntity && body.isValid() && !body.isDead() && owner.canSee(body)
                    && body.getWorld().equals(owner.getWorld())
                    && body.getLocation().distanceSquared(owner.getLocation()) <= 24 * 24;
        } catch (IllegalArgumentException invalidIdentity) { return false; }
    }

    com.google.gson.JsonObject trySummonGuideCompanion(Player p, boolean announce) {
        return trySummonGuideCompanion(p, announce, false);
    }
    private com.google.gson.JsonObject trySummonGuideCompanion(Player p, boolean announce, boolean isRetry) {
        if (!canUsePlayerGuide(p)) {
            if (announce && p.isOnline()) p.sendMessage("§e[我的伙伴] §f请用普通玩家在生存或冒险模式召唤伙伴。");
            return null;
        }
        var st = readGuideBridgeStatus(p);
        if (st == null || !st.has("enabled") || !st.get("enabled").getAsBoolean()) {
            if (announce) p.sendMessage("§e[我的伙伴] §f伙伴服务暂不可用，请稍后从罗盘查看状态。");
            return st;
        }
        if (st.has("guide")) {
            if (!guideWithinReach(p, st)) {
                boolean confirmed = st.getAsJsonObject("guide").has("confirmed")
                        && st.getAsJsonObject("guide").get("confirmed").getAsBoolean();
                String name = st.getAsJsonObject("guide").has("name")
                        ? st.getAsJsonObject("guide").get("name").getAsString() : "你的伙伴";
                if (confirmed && !isRetry) {
                    try {
                        var bridge = Bukkit.getPluginManager().getPlugin("QiandengjiMaidBridge");
                        if (bridge != null && bridge.isEnabled()) {
                            String res = (String) bridge.getClass()
                                    .getMethod("playerGuideAction", Player.class, String.class, String.class)
                                    .invoke(bridge, p, "recall", "");
                            var after = com.google.gson.JsonParser.parseString(res).getAsJsonObject();
                            if (guideWithinReach(p, after)) return after;
                            Bukkit.getScheduler().runTaskLater(this, () -> trySummonGuideCompanion(p, announce, true), 45L);
                            return after;
                        }
                    } catch (Exception ignored) { /* Fall back to manual compass recall hint below. */ }
                }
                if (announce) {
                    p.sendMessage("§e[我的伙伴] §f专属伙伴「" + name + "」目前不在身边，可打开罗盘 → 我的伙伴 召回。");
                }
            }
            return st;
        }
        try {
            var bridge = Bukkit.getPluginManager().getPlugin("QiandengjiMaidBridge");
            if (bridge == null || !bridge.isEnabled()) return st;
            String res = (String) bridge.getClass().getMethod("playerGuideAction", Player.class, String.class, String.class)
                    .invoke(bridge, p, "claim", "");
            var after = com.google.gson.JsonParser.parseString(res).getAsJsonObject();
            boolean hasGuide = after.has("guide") && after.getAsJsonObject("guide").has("confirmed")
                    && after.getAsJsonObject("guide").get("confirmed").getAsBoolean();
            boolean loaded = after.has("loaded") && after.get("loaded").getAsBoolean();
            if (hasGuide && !loaded) {
                var refreshed = readGuideBridgeStatus(p);
                if (refreshed != null) {
                    after = refreshed;
                    hasGuide = after.has("guide") && after.getAsJsonObject("guide").has("confirmed")
                            && after.getAsJsonObject("guide").get("confirmed").getAsBoolean();
                    loaded = after.has("loaded") && after.get("loaded").getAsBoolean();
                }
            }
            String maidName = after.has("guide") && after.getAsJsonObject("guide").has("name")
                    ? after.getAsJsonObject("guide").get("name").getAsString() : (p.getName() + "的伙伴");
            if (hasGuide && guideWithinReach(p, after)) {
                p.playSound(p.getLocation(), Sound.ENTITY_PLAYER_LEVELUP, 0.7f, 1.3f);
                p.playSound(p.getLocation(), Sound.BLOCK_AMETHYST_BLOCK_CHIME, 0.9f, 1.2f);
                p.getWorld().spawnParticle(Particle.END_ROD, p.getLocation().add(0, 1.2, 0), 18, 0.7, 0.5, 0.7, 0.03);
                p.getWorld().spawnParticle(Particle.HEART, p.getLocation().add(0, 1.8, 0), 6, 0.4, 0.3, 0.4, 0.01);
                if (announce) {
                    p.sendTitle("§6✦ 专属伙伴到来", "§e" + maidName + " 已来到你身边", 10, 65, 15);
                    p.sendMessage("§6[千灯纪 · 伙伴] §e「" + maidName + "」§f作为你的专属伙伴来到身边！看着她开麦或打字叫「伙伴」即可直接对话，她会根据你的状态与现场随时用语音和文字为你引路。");
                }
                if (worldLife != null && worldLife.story() != null) worldLife.story().refreshNow(p);
            } else if (hasGuide) {
                if (!isRetry) {
                    Bukkit.getScheduler().runTaskLater(this, () -> trySummonGuideCompanion(p, announce, true), 40L);
                } else if (announce) {
                    p.sendMessage("§e[千灯纪 · 伙伴] §f你的专属伙伴「" + maidName + "」暂未加载到身边，可打开罗盘「我的伙伴」一键召回。");
                    p.sendMessage(net.kyori.adventure.text.Component.text(" [打开我的伙伴] ", net.kyori.adventure.text.format.NamedTextColor.AQUA)
                            .clickEvent(net.kyori.adventure.text.event.ClickEvent.runCommand("/mycli menu")));
                }
            }
            return after;
        } catch (Exception ex) {
            Throwable cause = ex instanceof java.lang.reflect.InvocationTargetException ? ex.getCause() : ex;
            String msg = cause != null ? String.valueOf(cause.getMessage()) : "";
            if (!isRetry && cause != null && cause.getClass().getSimpleName().equals("CompatibilityException") && msg.contains("实心地面")) {
                Bukkit.getScheduler().runTaskLater(this, () -> trySummonGuideCompanion(p, announce, true), 100L);
            } else {
                getLogger().info("Auto-summon guide companion deferred for " + p.getName() + ": " + msg);
                if (announce) {
                    p.sendMessage("§e[千灯纪 · 伙伴] §f专属伙伴暂未现身（" + (msg.isBlank() ? "请站到开阔的实心地面" : msg) + "），站稳后打开罗盘「我的伙伴」即可召唤。");
                    p.sendMessage(net.kyori.adventure.text.Component.text(" [打开伙伴召唤] ", net.kyori.adventure.text.format.NamedTextColor.AQUA)
                            .clickEvent(net.kyori.adventure.text.event.ClickEvent.runCommand("/mycli menu")));
                }
            }
            return st;
        }
    }
    boolean claimStarterKit(Player p) {
        return claimStarterKit(p, false);
    }
    boolean claimStarterKit(Player p, boolean silentIfClaimed) {
        if (p == null || !p.isOnline() || isObserver(p)) return false;
        NamespacedKey kitKey = new NamespacedKey(this, "qd_starter_kit_v1");
        if (guild != null) guild.ensureJoined(p);
        if (worldLife != null) worldLife.ensureGuideStarted(p);
        if (p.getPersistentDataContainer().has(kitKey, PersistentDataType.BYTE)) {
            if (!silentIfClaimed) {
                p.sendMessage("§e[新兵启程包] §f你已经领过启程装备啦；主线需要补给可去广场西北旅人互助仓或主城。");
            }
            if (worldLife != null && worldLife.story() != null) {
                worldLife.story().recordNpcTalk(p, "dengya");
                worldLife.story().refreshNow(p);
            }
            return false;
        }
        p.getPersistentDataContainer().set(kitKey, PersistentDataType.BYTE, (byte) 1);
        ItemStack sword = new ItemStack(Material.STONE_SWORD);
        var sm = sword.getItemMeta();
        if (sm != null) { sm.setDisplayName("§e千灯新兵剑"); sword.setItemMeta(sm); }
        List<ItemStack> items = List.of(sword, new ItemStack(Material.SHIELD), new ItemStack(Material.BREAD, 12), new ItemStack(Material.TORCH, 16));
        for (ItemStack item : items) {
            var left = p.getInventory().addItem(item);
            left.values().forEach(extra -> p.getWorld().dropItemNaturally(p.getLocation(), extra));
        }
        p.playSound(p.getLocation(), Sound.ITEM_ARMOR_EQUIP_IRON, 0.8f, 1.15f);
        p.sendMessage("§a[千灯启程] §f已领取「千灯新兵剑、盾牌、面包×12、火把×16」（已放入背包），并自动完成冒险者登记！");
        if (worldLife != null && worldLife.story() != null) {
            worldLife.story().recordNpcTalk(p, "dengya");
            worldLife.story().refreshNow(p);
        }
        return true;
    }
    Location villageCarriageArrival() {
        Location dest = null;
        try {
            var ess = (Essentials) Bukkit.getPluginManager().getPlugin("Essentials");
            if (ess != null && ess.getWarps() != null) dest = ess.getWarps().getWarp("village");
        } catch (Exception ignored) { }
        if (dest == null) {
            World w = Bukkit.getWorld("world");
            if (w != null) dest = new Location(w, -543.5, 67.0, -439.5, 0f, 0f);
        }
        return dest;
    }
    boolean expressTravelToVillage(Player p) {
        if (p == null || !p.isOnline() || isObserver(p)) return false;
        if (isDowned(p) || dungeonParticipant(p) || pvpParticipant(p) || (siteDungeons != null && siteDungeons.isParticipant(p))) {
            p.sendMessage("§e请先结束当前战斗或副本，再乘马车前往主城。");
            return false;
        }
        if (p.isInsideVehicle()) p.leaveVehicle();
        Location dest = villageCarriageArrival();
        if (dest == null || dest.getWorld() == null) {
            p.sendMessage("§e主城坐标暂未就绪，请稍后再试。");
            return false;
        }
        if (p.teleport(dest)) {
            p.playSound(dest, Sound.ENTITY_ENDERMAN_TELEPORT, 0.7f, 1.1f);
            p.sendTitle("§6✦ 千灯主城", "§e欢迎抵达冒险者集市与公会中心", 10, 50, 15);
            p.sendMessage("§a[新手马车] §f已免费抵达千灯主城！身边就是补给集市、冒险者公会与艾恩葛朗特城门。");
            if (worldLife != null && worldLife.story() != null) worldLife.story().refreshNow(p);
            return true;
        }
        return false;
    }
    WorldLifeManager worldLife() { return worldLife; }
    TradeDirectory tradeDirectory() { return tradeDirectory; }
    PhotoCameraManager photoCamera() { return photoCamera; }
    void npcSpeech(String id, org.bukkit.entity.LivingEntity npc, Player player, String text) {
        if (textBubbles != null) textBubbles.npc(id, npc, player, text);
    }

    /** The active bubble manager can follow a registered resident's visible avatar. */
    public boolean residentAvatarBubblesReady() {
        return textBubbles != null;
    }

    /** Public, recipient-scoped bubble entry for the registered native villager body bridge. */
    public boolean managedNpcSpeech(String residentId, org.bukkit.entity.LivingEntity npc, Player player, String text) {
        if (!Bukkit.isPrimaryThread() || textBubbles == null || !(npc instanceof org.bukkit.entity.Villager villager)) return false;
        String registered = villager.getPersistentDataContainer().get(
                org.bukkit.NamespacedKey.fromString("qiandeng-villager-quests:resident-id"), org.bukkit.persistence.PersistentDataType.STRING);
        return residentId != null && residentId.equals(registered) && textBubbles.managedNpc(residentId, npc, player, text);
    }
    public boolean hostedNpcSpeech(org.bukkit.plugin.Plugin caller, UUID bodyId, UUID ownerId, Player recipient, String text) {
        if (!Bukkit.isPrimaryThread() || textBubbles == null || caller == null || !caller.isEnabled()
                || Bukkit.getPluginManager().getPlugin("QiandengVoice") != caller) return false;
        Player body = Bukkit.getPlayer(bodyId);
        return body != null && ownerId != null && ownerId.equals(TextBubbleManager.hostedNpcOwner(body))
                && textBubbles.managedNpc("hosted-numen", body, recipient, text);
    }

    /** Use the original native Folkways entity and the revalidated recipient of a voice turn. */
    public boolean folkwaysNpcSpeech(org.bukkit.plugin.Plugin caller, UUID bodyId, Player recipient, String text) {
        if (!Bukkit.isPrimaryThread() || textBubbles == null || caller == null || !caller.isEnabled()
                || Bukkit.getPluginManager().getPlugin("QiandengVoice") != caller
                || bodyId == null || !(Bukkit.getEntity(bodyId) instanceof org.bukkit.entity.LivingEntity body)) return false;
        try {
            Object handle = body.getClass().getMethod("getHandle").invoke(body);
            return handle != null && handle.getClass().getName().equals("io.github.izakyl.folkways.vanilla.person.ResidentEntity")
                    && textBubbles.managedNpc("folkways", body, recipient, text);
        } catch (ReflectiveOperationException | LinkageError unavailable) {
            return false;
        }
    }

    /** Recipient-scoped caption on the original entity in the unified resident registry. */
    public boolean residentNpcSpeech(org.bukkit.plugin.Plugin caller, UUID bodyId, Player recipient, String text) {
        if (!Bukkit.isPrimaryThread() || textBubbles == null || worldLife == null || caller == null || !caller.isEnabled()
                || Bukkit.getPluginManager().getPlugin("QiandengVoice") != caller
                || bodyId == null || recipient == null || !(Bukkit.getEntity(bodyId) instanceof org.bukkit.entity.LivingEntity body)) return false;
        String id = worldLife.registeredResidentId(bodyId, recipient);
        return id != null && textBubbles.managedNpc(id, body, recipient, text);
    }

    LifeGuildManager lifeGuild() { return lifeGuild; }
    TrialRescueManager trialRescue() { return trialRescue; }
    CombatRpg combatRpg() { return combatRpg; }
    boolean conquestWorldReady() { return conquestWorldReady; }
    boolean isDowned(Player p) { return trialRescue != null && trialRescue.downed(p); }
    PlayerContracts playerContracts() { return playerContracts; }
    PvpArenaManager pvp() { return pvpArena; }
    VillageWatchManager villageWatch() { return villageWatch; }
    LifeGuildBuildings lifeBuildings() { return lifeBuildings; }
    TrialRoadManager trialRoad() { return trialRoad; }
    DungeonManager dungeon() { return dungeon; }
    TrialEntranceControls trialButtons() { return trialButtons; }
    boolean isRegisteredAgent(Player player) {
        return playerNameTags != null && playerNameTags.isAgent(player);
    }
    private boolean isPlayerControlledBody(Player player) {
        return player != null && !isObserver(player)
                && !ResidentCli.isResident(player.getUniqueId())
                && TextBubbleManager.hostedNpcOwner(player) == null
                && !isSyntheticPlayer(player);
    }

    boolean isHumanPlayer(Player player) {
        return isPlayerControlledBody(player) && !isRegisteredAgent(player)
                && !player.getName().toLowerCase(java.util.Locale.ROOT).startsWith("ag_");
    }

    boolean canUsePlayerGuide(Player player) {
        return isPlayerControlledBody(player) && player.isOnline() && !player.isDead()
                && (player.getGameMode() == GameMode.SURVIVAL || player.getGameMode() == GameMode.ADVENTURE);
    }
    /** Detects Numen / hosted / custody-enrolled AI bodies regardless of owner UUID or team tag. */
    static boolean isSyntheticPlayer(Player player) {
        if (player == null) return false;
        try {
            Object handle = player.getClass().getMethod("getHandle").invoke(player);
            if (handle == null) return false;
            for (Class<?> c = handle.getClass(); c != null; c = c.getSuperclass()) {
                String name = c.getName();
                String simple = c.getSimpleName();
                if ("com.dwinovo.numen.hosted.api.entity.NumenPlayer".equals(name)
                        || "com.dwinovo.numen.api.entity.NumenPlayer".equals(name)
                        || simple.contains("Numen")
                        || simple.contains("FakePlayer")) {
                    return true;
                }
            }
            Object profile = handle.getClass().getMethod("getGameProfile").invoke(handle);
            if (profile != null) {
                Class<?> custody = Class.forName("local.hosting.NativePlayerCustody");
                for (var m : custody.getMethods()) {
                    if ("enrolled".equals(m.getName()) && m.getParameterCount() == 1) {
                        if (Boolean.TRUE.equals(m.invoke(null, profile))) return true;
                        break;
                    }
                }
            }
        } catch (ReflectiveOperationException | RuntimeException | LinkageError ignored) {
            return false;
        }
        return false;
    }
    boolean isObserver(Player player) {
        return player.getGameMode() == GameMode.SPECTATOR || player.getName().equalsIgnoreCase("Goddess")
                || playerNameTags != null && playerNameTags.isObserver(player);
    }
    java.util.List<Player> attachedEyes(Player player) {
        return playerNameTags == null ? java.util.List.of() : playerNameTags.attachedEyes(player);
    }
    Player observedPlayer(Player player) {
        return playerNameTags == null ? null : playerNameTags.observedPlayer(player);
    }
    Player attachedEye(Player player) {
        return playerNameTags == null ? null : playerNameTags.attachedEye(player);
    }
    private SiteDungeonManager siteDungeons;
    private WildRuinResets wildResets;
    WildRuinResets wildResets() { return wildResets; }
    SiteDungeonManager siteDungeons() { return siteDungeons; }
    boolean dungeonParticipant(Player player) { return dungeon != null && dungeon.isParticipant(player)
            || siteDungeons != null && siteDungeons.isParticipant(player); }
    boolean pvpParticipant(Player player) { return pvpArena != null && (pvpArena.inMatch(player) || pvpArena.isRecovering(player)); }
    boolean namedTravelBlocked(Player player) {
        return dungeonParticipant(player) || pvpArena != null && pvpArena.blocksNamedTravel(player);
    }
    boolean namedTravelActivityArea(Location at) {
        return namedTravelActivityArea(at, "");
    }
    boolean namedTravelActivityArea(Location at, String destination) {
        // Only the official destination may cross the trial platform's protection boundary.
        // Personal bookmarks, combat rooms, PvP and other encounters retain admission checks.
        boolean publicEntrance = "arena".equals(destination) && arenaPublicLanding(at);
        return arenaBuilt && inBuild(at) && !publicEntrance || pvpArena != null && pvpArena.namedTravelArea(at)
                || siteDungeons != null && siteDungeons.activityArea(at);
    }
    Location arenaEntrance() {
        return dungeon != null && dungeon.isBuilt() ? dungeon.gatheringLanding()
                : new Location(world(), X + .5, FLOOR + 1, Z - 16.5);
    }
    private boolean arenaPublicLanding(Location at) {
        if (!sameWorld(at)) return false;
        Location anchor = arenaEntrance();
        return Math.pow(at.getX() - anchor.getX(), 2) + Math.pow(at.getZ() - anchor.getZ(), 2)
                    <= HomeLanding.RADIUS * HomeLanding.RADIUS
                && Math.abs(at.getY() - anchor.getY()) <= HomeLanding.VERTICAL
                && (dungeon == null || !dungeon.isBuilt() || dungeon.isGatheringPlatform(at));
    }
    void refreshAgentState(Player player) { if (agentStatePublisher != null) agentStatePublisher.afterCast(player); }
    void openPvpMenu(Player player) { openMenu(player, "pvp"); }
    void openPlacesMenu(Player player) { openMenu(player, "places"); }
    void openDungeonDifficultyMenu(Player player) {
        if (dungeon != null && dungeon.isBuilt()) openMenu(player, "arena_difficulty");
        else player.sendMessage(ChatColor.RED + "试炼塔尚未建成；请联系服主检查场地，或 /mycli dungeon list 选择已开放的地下城。");
    }
    ProtectionArea arenaProtectionArea(Location at) {
        if (!arenaBuilt || !inBuild(at)) return null;
        if (Math.abs(at.getBlockX() - X) <= 13 && Math.abs(at.getBlockZ() - Z) <= 13)
            return ProtectionArea.box("trial_lobby", "试炼场大厅", world(), X - 13, 75, Z - 13, X + 13, 100, Z + 13);
        return ProtectionArea.box("trial_entrance", "试炼场入口通道", world(), X - 3, 75, Z - 23, X + 3, 100, Z - 13);
    }
    ProtectionArea pvpProtectionArea(Location at) { return pvpArena.protectionArea(at); }
    boolean deniesArenaEdit(Block block) { return arenaBuilt && inBuild(block.getLocation()); }
    void guildMobDefeated(Player player, org.bukkit.entity.EntityType type) { if (guild != null) guild.onDungeonMobDefeated(player, type); }
    void guildFloorCleared(Player player, int floor, java.util.List<Player> team, long companionHit, String run) {
        if(team.size()>=2&&skillAssessments!=null)skillAssessments.proof(player,"party_clear","trial_floor:"+run+":"+floor);
        if (guild != null) guild.onDungeonFloorCleared(player, floor, team, companionHit, run);
        if (dailyBoard != null) dailyBoard.onFloorCleared(player, floor);
        if (worldLife != null && worldLife.story() != null) worldLife.story().refreshNow(player);
    }
    void guildRewardClaimed(Player player) { if (guild != null) guild.onDungeonRewardClaimed(player); }
    int adventurerRank(Player player) { return guild == null ? 0 : guild.adventurerRank(player); }
    String adventurerRankName(Player player) { return guild == null ? "青铜" : guild.adventurerRankName(player); }
    boolean guildMember(Player player) { return guild != null && guild.hasJoined(player); }
    void openGuildMenu(Player player) { openMenu(player, "guild"); }
    void openLifeGuildMenu(Player player) { openMenu(player, "life"); }
    void guildHallTeleport(Player player) { guildHall.teleport(player); }
    private boolean sameWorld(Location at) { return at != null && at.getWorld() != null && at.getWorld().equals(world()); }
    private boolean inVillage(Location at) {
        return sameWorld(at) && at.getBlockX() >= -630 && at.getBlockX() <= -470
                && at.getBlockZ() >= -530 && at.getBlockZ() <= -380;
    }
    private boolean inside(Location at) {
        return sameWorld(at) && Math.abs(at.getBlockX() - X) <= 11 && Math.abs(at.getBlockZ() - Z) <= 11
                && at.getY() >= FLOOR && at.getY() <= FLOOR + 8;
    }
    private boolean inBuild(Location at) {
        if (!sameWorld(at) || at.getY() < 75 || at.getY() > 100) return false;
        int dx = Math.abs(at.getBlockX() - X), dz = at.getBlockZ() - Z;
        return (dx <= 13 && Math.abs(dz) <= 13) || (dx <= 3 && dz >= -23 && dz < -12);
    }
    private boolean button(Block b) {
        return b != null && sameWorld(b.getLocation()) && b.getX() == X - 6
                && b.getY() == FLOOR + 2 && b.getZ() == Z - 8 && b.getType() == Material.STONE_BUTTON;
    }

    private SkillsUser skillsUser(Player p) {
        SkillsUser user = AuraSkillsApi.get().getUser(p.getUniqueId());
        return user != null && user.isLoaded() ? user : null;
    }

    int miningLevel(Player player) {
        if(nativeRpg.selected())return nativeRpg.level(player);
        SkillsUser user = skillsUser(player);
        return user == null ? 0 : user.getSkillLevel(Skills.MINING);
    }

    boolean hasImprintedProspectTool(ItemStack item) {
        String id = imprintedSpell(item);
        return id != null && (id.equals("prospect") || id.startsWith("prospect "));
    }

    void residentPhoto(Player p,String[] args){photoCamera.command(p,args);}
    boolean hasMana(Player p, double amount) {
        if(ResidentCli.isResident(p.getUniqueId()))return ResidentCli.mana(p,amount,false);
        if(nativeRpg.selected())return nativeRpg.hasMana(p,amount);
        SkillsUser user = skillsUser(p);
        if (user == null) { p.sendMessage(ChatColor.RED + "魔力数据还没加载；等几秒后 /mycli status 确认已加载再施法，持续异常请联系服主。"); return false; }
        if (user.getMana() + 0.0001 < amount) {
            p.sendMessage(ChatColor.RED + "魔力不足：当前 " + Math.round(user.getMana()) + "/"
                    + Math.round(user.getMaxMana()) + "，需要 " + Math.round(amount) + "。先停止耗魔、等待自然恢复；/mycli status 查魔力，足够后再施放一次。");
            return false;
        }
        return true;
    }

    Double travelManaBalance(Player player) {
        if (ResidentCli.isResident(player.getUniqueId())) return null;
        if (nativeRpg.selected()) {
            var mana = nativeRpg.mana(player);
            if (!mana.isJsonObject() || !mana.getAsJsonObject().has("current")) return null;
            var balance = mana.getAsJsonObject().get("current");
            if (!balance.isJsonPrimitive() || !balance.getAsJsonPrimitive().isNumber()) return null;
            double current = balance.getAsDouble();
            return Double.isFinite(current) ? current : null;
        }
        SkillsUser user = skillsUser(player);
        return user == null ? null : user.getMana();
    }

    boolean spendMana(Player p, double amount) {
        if(ResidentCli.isResident(p.getUniqueId()))return ResidentCli.mana(p,amount,true);
        if(nativeRpg.selected())return nativeRpg.spend(p,amount);
        if (!hasMana(p, amount)) return false;
        SkillsUser user = skillsUser(p);
        boolean consumed = user.consumeMana(amount);
        if (consumed && agentStatePublisher != null) agentStatePublisher.afterCast(p);
        return consumed;
    }

    void presentSpell(Player player, String spell) {
        spellPresentation.show(player, spell);
    }

    TravelMagic travelMagic() { return travelMagic; }

    void publishSkill(Player player, String spell, String body, Location position) {
        if (skillAssessments != null) skillAssessments.cast(player, spell);
        if (skillVisuals != null) skillVisuals.play(player, spell, position);
        if (skillEventPublisher != null) skillEventPublisher.publish(player, spell, body, position);
        recordWorldLesson(player, "cast");
        if (featureTutorials != null) featureTutorials.cast(player, spell);
        if (taskMarket != null) taskMarket.worldAction(player, GuildManager.Goal.SKILL_CAST,
                spell, "cast:" + java.util.UUID.randomUUID(), System.currentTimeMillis());
    }
    public void nativeCastConfirmed(Player p,String id) {
        if(!nativeRpg.selected()||!p.isOnline()||!id.matches("[a-z0-9_]{1,48}"))return;
        recordWorldLesson(p,"cast");
        if(skillAssessments!=null)skillAssessments.proof(p,"native_cast","vortex:"+id);
        if(featureTutorials!=null)featureTutorials.cast(p,id);
        if(taskMarket!=null)taskMarket.worldAction(p,GuildManager.Goal.SKILL_CAST,id,"vortex:"+java.util.UUID.randomUUID(),System.currentTimeMillis());
    }
    public void nativeKillConfirmed(Player p) {
        if(nativeRpg.selected()&&skillAssessments!=null)skillAssessments.proof(p,"native_kill","vortex_hostile_kill");
        if(worldLife!=null&&worldLife.story()!=null)worldLife.story().recordNativeHostileKill(p);
    }
    void nativeSiteCompleted(Player p,String site,String run) {
        if(!nativeRpg.selected())return;
        // Reward replay/claim is not fresh examination evidence. The live
        // completion boundary records it separately, before reward limits.
        nativeRpg.siteCompleted(p,site,run);
        if (worldLife != null && worldLife.story() != null) worldLife.story().refreshNow(p);
    }

    private WorldLifeManager worldLife;
    private FeatureTutorials featureTutorials;
    FeatureTutorials featureTutorials() { return featureTutorials; }
    void recordWorldLesson(Player player, String lesson) {
        if (worldLife != null) worldLife.note(player, lesson);
        if (worldLife != null && worldLife.story() != null) worldLife.story().refreshNow(player);
    }

    long totalBuiltinCooldownMs(String spell) {
        return switch (spell) {
            case "home" -> 0L;
            case "fireworks" -> FIREWORKS_COOLDOWN_MS;
            
            case "heal" -> GROUP_HEAL_COOLDOWN_MS;
            case "feather" -> FEATHER_COOLDOWN_MS;
            case "night" -> NIGHT_COOLDOWN_MS;
            default -> throw new IllegalArgumentException("Unknown built-in spell " + spell);
        };
    }

    long remainingBuiltinCooldownMs(Player player, String spell) {
        long until = spell.equals("fireworks")
                ? fireworksCooldown.getOrDefault(player.getUniqueId(), 0L)
                : goddessCooldown.getOrDefault(player.getUniqueId() + ":" + spell, 0L);
        return Math.max(0L, until - System.currentTimeMillis());
    }

    /** Read existing cooldown owners; do not cast, spend resources or manufacture zero for unknown data. */
    Long readBasicCooldown(Player player, String id) {
        return switch (id) {
            case "home", "travel" -> 0L;
            case "team" -> Math.max(0L,teamTeleportAt.getOrDefault(player.getUniqueId(),0L)+TEAM_TELEPORT_COOLDOWN_MS-System.currentTimeMillis());
            case "fireworks", "heal", "feather", "night" -> remainingBuiltinCooldownMs(player,id);
            case "leap", "flight", "sense" -> utilitySpells.remainingCooldownMs(player,id);
            case "starbolt", "frostnova", "flamewave" -> combatSpells.remainingCooldownMs(player,id);
            case "prospect" -> prospectingSpell.remainingCooldownMs(player);
            case "support" -> villageWatch.remainingSupportCooldownMs(player);
            case "blink", "food", "selfheal" -> {
                var spell=com.nisovin.magicspells.MagicSpells.getSpellByName(id);
                yield spell==null?null:Math.max(0L,(long)Math.ceil(spell.getCooldown(player)*1000));
            }
            default -> null; // e.g. give needs a concrete recipe, whose cooldown is separate.
        };
    }

    boolean hasLearnedSkill(Player player, String spell) {
        if(nativeRpg.selected())return NativeRpg.COMMON.contains(spell);
        NamespacedKey key = skillKey(spell);
        return key != null && learned(player, key);
    }

    SpellMastery mastery() { return spellMastery; }

    int auraLevel(Player player, Skills skill) {
        if(nativeRpg.selected())return nativeRpg.level(player);
        SkillsUser user = skillsUser(player);
        return user == null ? 0 : user.getSkillLevel(skill);
    }

    private static final Set<String> RESTRICTED_TELEPORT_SPELLS = Set.of("blink", "gate", "mark", "recall");

    boolean protectedHostile(Entity entity) {
        if (entity == null) return false;
        if (mobs.contains(entity.getUniqueId()) || entity.getScoreboardTags().contains(ARENA_TAG)) return true;
        if (siteDungeons != null && siteDungeons.activityArea(entity.getLocation())) return true;
        if (entity.hasMetadata("MythicMob") || entity instanceof org.bukkit.entity.Boss
                || entity instanceof org.bukkit.entity.Warden) return true;
        for (String tag : entity.getScoreboardTags()) {
            if (tag.startsWith("qd_") || tag.contains("boss") || tag.contains("dungeon") || tag.contains("Mythic")) return true;
        }
        String custom = entity.getCustomName();
        return custom != null && (custom.contains("领主") || custom.contains("守门人")
                || custom.contains("守陵人") || custom.contains("祭司") || custom.contains("头目"));
    }

    private String protectedTeleportZone(Location at) {
        if (at == null || at.getWorld() == null) return null;
        if (arenaBuilt && inBuild(at)) return "试炼场";
        if (pvpArena != null && pvpArena.protectionArea(at) != null) return "决斗场";
        if (inVillage(at)) return "千灯主城";
        try {
            var manager = WorldGuard.getInstance().getPlatform().getRegionContainer().get(BukkitAdapter.adapt(at.getWorld()));
            if (manager == null) return null;
            for (ProtectedRegion region : manager.getApplicableRegions(
                    BlockVector3.at(at.getBlockX(), at.getBlockY(), at.getBlockZ()))) {
                String label = switch (region.getId()) {
                    case "afu_village" -> "千灯主城";
                    case "qd_wayfarer_ground" -> "千灯新村";
                    case "qd_trial_facility_ground", "arena" -> "试炼场";
                    case "qd_pvp" -> "决斗场";
                    case "qd_cloud_citadel" -> "千灯云城";
                    case "qd_aincrad_city_safe" -> "起始之城";
                    default -> null;
                };
                if (label != null) return label;
            }
        } catch (RuntimeException | LinkageError ignored) { }
        return null;
    }

    @EventHandler(priority = EventPriority.HIGHEST, ignoreCancelled = true)
    public void onSpellPreCast(SpellCastEvent event) {
        if (!(event.getCaster() instanceof Player p)) return;
        if (isDowned(p)) { event.setCancelled(true); return; }
        String spellKey = event.getSpell().getInternalName().toLowerCase(Locale.ROOT);
        if (RESTRICTED_TELEPORT_SPELLS.contains(spellKey)) {
            String zone = protectedTeleportZone(p.getLocation());
            if (zone != null) {
                event.setCancelled(true);
                p.sendMessage(ChatColor.YELLOW + zone + "保护区内禁止使用闪现与空间传送类法术；请走到保护区外再施放（未耗魔、未进入冷却）。");
                return;
            }
        }
        if (professions != null && professions.skill(event.getSpell().getInternalName()) != null) {
            // Also gates programmatic MagicSpells casts if an operator adds a wrapper with this ID.
            event.setCancelled(true);
            if (event.getSpellCastState() == Spell.SpellCastState.NORMAL)
                professions.cast(p, event.getSpell().getInternalName());
            return;
        }
        String basic = event.getSpell().getInternalName().toLowerCase(Locale.ROOT);
        if (basic.startsWith("conjure_")) basic = "give";
        if (!professions.basicAllowed(p,basic)) { event.setCancelled(true); return; }
        if (event.getSpell().getInternalName().equalsIgnoreCase("heal")
                && event.getSpellCastState() == Spell.SpellCastState.NORMAL) {
            event.setCancelled(true);
            Bukkit.getScheduler().runTask(this, () -> {
                if (p.isOnline()) groupHeal(p);
            });
            return;
        }
        Double cost = SPELL_MANA_COSTS.get(event.getSpell().getInternalName());
        if (cost == null || event.getSpellCastState() != Spell.SpellCastState.NORMAL) return;
        if (p.getGameMode() == GameMode.SPECTATOR) {
            event.setCancelled(true);
            p.sendMessage(ChatColor.RED + "旁观者不能施法；请使用对应的生存角色行动，/mycli status 查看当前状态。");
            return;
        }
        // FoodSpell always HANDLE_NORMALLY even at food 20; refuse before mana/CD like heal-when-full.
        if (event.getSpell().getInternalName().equalsIgnoreCase("food") && p.getFoodLevel() >= 20) {
            event.setCancelled(true);
            p.sendMessage(ChatColor.YELLOW + "饥饿已满，无需饱食术；未耗魔或冷却。");
            return;
        }
        if (!hasMana(p,cost)) {
            event.setCancelled(true);
            p.sendMessage(ChatColor.RED + "魔力不足：需要 " + Math.round(cost) + "。用 /mycli status 或命格书查看；停止耗魔等自然恢复，足够后再施放一次。");
        } else if (event.getSpell().getInternalName().equalsIgnoreCase("blink") && travelMagic != null)
            travelMagic.exemptBlink(p);
    }

    @EventHandler(priority = EventPriority.HIGHEST, ignoreCancelled = true)
    public void onSpellTargetLocation(SpellTargetLocationEvent event) {
        if (!(event.getCaster() instanceof Player p)) return;
        String spellKey = event.getSpell().getInternalName().toLowerCase(Locale.ROOT);
        if (!RESTRICTED_TELEPORT_SPELLS.contains(spellKey)) return;
        String zone = protectedTeleportZone(event.getTargetLocation());
        if (zone != null) {
            event.setCancelled(true);
            p.sendMessage(ChatColor.YELLOW + "落点位于" + zone + "保护区内，禁止使用闪现与空间传送类法术。");
        }
    }

    @EventHandler(priority = EventPriority.MONITOR)
    public void onSpellCasted(SpellCastedEvent event) {
        if (!(event.getCaster() instanceof Player p)) return;
        Double cost = SPELL_MANA_COSTS.get(event.getSpell().getInternalName());
        if (cost == null || event.getSpellCastState() != Spell.SpellCastState.NORMAL
                || event.getPostCastAction() != Spell.PostCastAction.HANDLE_NORMALLY) return;
        if (!spendMana(p,cost)) {
            getLogger().severe("Successful spell was not charged in the selected mana backend: "
                    + event.getSpell().getInternalName() + " caster=" + p.getUniqueId());
        }
        if (agentStatePublisher != null) agentStatePublisher.afterCast(p);
        presentSpell(p, event.getSpell().getInternalName());
        String spellId = event.getSpell().getInternalName();
        SpellData data = event.getSpellData();
        Location effectPosition = data == null ? null : data.location();
        if (data != null && data.target() != null) effectPosition = data.target().getLocation();
        else if (data != null && data.recipient() != null) effectPosition = data.recipient().getLocation();
        Location capturedPosition = effectPosition == null ? null : effectPosition.clone();
        Bukkit.getScheduler().runTask(this, () -> {
            if (!p.isOnline()) return;
            Location position = spellId.equals("blink") || capturedPosition == null
                    ? p.getLocation() : capturedPosition;
            publishSkill(p, spellId, "生效", position);
        });
    }

    boolean isLandAdministrator(Player player) {
        return player.hasPermission("agentfriend.land.admin")
                || player.getUniqueId().equals(GODDESS_UUID) && player.isOp()
                && player.getGameMode() == GameMode.SPECTATOR;
    }

    Player goddessLandAdministrator() {
        Player player = Bukkit.getPlayer(GODDESS_UUID);
        return player != null && player.isOnline() && player.isOp()
                && player.getGameMode() == GameMode.SPECTATOR ? player : null;
    }

    boolean floodgatePlayer(UUID uuid) {
        Plugin floodgate = Bukkit.getPluginManager().getPlugin("floodgate");
        if (floodgate == null || !floodgate.isEnabled()) return true; // fail closed for reserved OP identity
        try {
            Class<?> apiClass = floodgate.getClass().getClassLoader().loadClass("org.geysermc.floodgate.api.FloodgateApi");
            Object api = apiClass.getMethod("getInstance").invoke(null);
            return (boolean) apiClass.getMethod("isFloodgatePlayer", UUID.class).invoke(api, uuid);
        } catch (ReflectiveOperationException | RuntimeException error) {
            getLogger().warning("Floodgate identity check unavailable for reserved Goddess login: " + error);
            return true;
        }
    }

    @EventHandler(priority = EventPriority.HIGHEST) public void onGoddessLogin(PlayerLoginEvent event) {
        if (!event.getPlayer().getName().equalsIgnoreCase("Goddess")) return;
        if (!event.getPlayer().getName().equals("Goddess")
                || !event.getAddress().isLoopbackAddress()
                || !event.getPlayer().getUniqueId().equals(GODDESS_UUID)
                || floodgatePlayer(event.getPlayer().getUniqueId())) {
            event.disallow(PlayerLoginEvent.Result.KICK_OTHER, "Goddess is a reserved local server account.");
            getLogger().warning("Rejected reserved Goddess login from " + event.getAddress());
        }
    }

    @EventHandler public void onGoddessJoin(PlayerJoinEvent event) {
        Player player = event.getPlayer();
        if (!player.getName().equals("Goddess")) return;
        Bukkit.getScheduler().runTask(this, () -> {
            if (!player.isOnline()) return;
            player.setGameMode(GameMode.SPECTATOR);
            player.setCollidable(false);
            player.setInvulnerable(true);
            getLogger().info("Goddess joined as protected spectator " + player.getUniqueId());
        });
    }

    @EventHandler public void onStarterJoin(PlayerJoinEvent event) {
        Player player = event.getPlayer();
        communication.joined(player);
        appearanceGuide.joined(player);
        Bukkit.getScheduler().runTaskLater(this, () -> {
            if (!player.isOnline()) return;
            int backpackChanges = BackpackShortcutMigration.migrate(player);
            if (backpackChanges > 0) getLogger().info("Updated Minepacks shortcut for "
                    + player.getUniqueId() + "; slots=" + backpackChanges);
            if (isObserver(player)) return;
            if (!communication.compact(player)) SpellGuide.discoveryHint(player);
            soulboundGear.bindMengmengKit(player);
            BackpackShortcutMigration.restoreMissing(player, dungeon);
            if (!hasCompass(player)) giveCompass(player);
            if (!hasStatusBook(player)) giveStatusBook(player);
            if (!hasFocus(player)) giveFocus(player);
            boolean human = isHumanPlayer(player);
            if (human) {
                Bukkit.getScheduler().runTaskLater(this, () -> {
                    if (player.isOnline() && isHumanPlayer(player) && worldLife != null && worldLife.story() != null) {
                        worldLife.story().ensureAutoEnrolled(player);
                    }
                }, 10L);
            }
            if (canUsePlayerGuide(player)) {
                Bukkit.getScheduler().runTaskLater(this, () -> {
                    if (canUsePlayerGuide(player)) trySummonGuideCompanion(player, true);
                }, 30L);
            }
            if (!player.getPersistentDataContainer().has(guideSeenKey, PersistentDataType.BYTE)) {
                player.getPersistentDataContainer().set(guideSeenKey, PersistentDataType.BYTE, (byte) 1);
                if (!communication.compact(player)) {
                    if (human) {
                        player.playSound(player.getLocation(), Sound.BLOCK_NOTE_BLOCK_CHIME, 0.8f, 1.15f);
                        player.sendMessage(ChatColor.GOLD + "✦ 欢迎来到千灯纪！右侧栏与脚下光粒会一直为你引路，系统也会在安全地面为你唤醒专属伙伴伙伴。");
                        player.sendMessage(ChatColor.AQUA + "营地引路人「阿晴」可打开入门指南。手持指南针右键，在主线页领新兵装备或乘免费马车；潜行右键打开施法轮盘。");
                        player.sendMessage(net.kyori.adventure.text.Component.text(" [打开冒险大厅] ", net.kyori.adventure.text.format.NamedTextColor.GOLD)
                                .clickEvent(net.kyori.adventure.text.event.ClickEvent.runCommand("/mycli menu"))
                                .append(net.kyori.adventure.text.Component.text("  [主线目标] ", net.kyori.adventure.text.format.NamedTextColor.GREEN)
                                .clickEvent(net.kyori.adventure.text.event.ClickEvent.runCommand("/mycli coach next"))));
                    } else {
                        player.sendMessage(ChatColor.GOLD + "欢迎来到千灯纪！使用罗盘打开冒险大厅，潜行时使用罗盘直接打开施法轮盘。大厅左下可看本人下一步。");
                        player.sendMessage(ChatColor.AQUA + "Agent：/mycli intro 查看入门，/mycli rules 规则，/mycli progress 本人进度；coach lessons 只读查看，coach enroll 自愿报名。黄色大背包54格，/minepacks:backpack open 普通存取，区别于任务袋和奖励箱。");
                    }
                }
            }
        }, 40L);
    }

    @EventHandler public void onPlayerQuit(PlayerQuitEvent event) {
        communication.forget(event.getPlayer());
        if(cliRecovery!=null)cliRecovery.forget(event.getPlayer());
        targetGuides.remove(event.getPlayer().getUniqueId());
        if (tradeDirectory != null) tradeDirectory.stop(event.getPlayer(), false);
        if (protectionAdvisor != null) protectionAdvisor.forget(event.getPlayer());
        UUID id = event.getPlayer().getUniqueId();
        trackedPlayers.remove(id);
        automaticCompassTargets.remove(id);
        compassAutoPaused.remove(id);
        savedCompassTargets.remove(id);
        teamTeleportAt.remove(id);
        focusUseAt.remove(id);
        voidRescueAt.remove(id);
        spellGuidePages.remove(id);
        removeTrackingBar(id);
    }

    @EventHandler public void onGoddessMode(PlayerGameModeChangeEvent event) {
        if (event.getPlayer().getName().equals("Goddess") && event.getNewGameMode() != GameMode.SPECTATOR)
            event.setCancelled(true);
    }

    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void onNativeSpellHelp(PlayerCommandPreprocessEvent event) {
        String[] words = event.getMessage().trim().split("\\s+");
        if (words.length > 2 || !(words[0].equalsIgnoreCase("/cast") || words[0].equalsIgnoreCase("/magicspells:cast"))) return;
        if (!com.nisovin.magicspells.MagicSpells.isLoaded()) return;
        if (words.length == 2 && com.nisovin.magicspells.MagicSpells.getSpellByName(words[1].replace("\"", "").replace("'", "")) != null) return;
        // MagicSpells hardcodes this command error. Keep its original handling,
        // then append a private recovery step without changing or casting it.
        Player player = event.getPlayer();
        Bukkit.getScheduler().runTask(this, () -> {
            if (player.isOnline()) player.sendMessage("§a【正确做法】未找到技能或缺少ID；/mycli skills list 查准确ID，/mycli skills info <ID> 查条件，再 /mycli cast <ID>。");
        });
    }

    @Override public boolean onCommand(CommandSender sender, Command command, String label, String[] args) {
        try {
            return dispatchCommand(sender, command, label, args);
        } catch (Throwable error) {
            String cmdText = "/" + label + (args == null || args.length == 0 ? "" : " " + String.join(" ", args));
            getLogger().log(java.util.logging.Level.SEVERE,
                    "Unhandled exception in " + cmdText + " for " + sender.getName(), error);
            boolean json = args != null && java.util.Arrays.asList(args).contains("--json");
            String summary = error.getClass().getSimpleName()
                    + (error.getMessage() == null || error.getMessage().isBlank() ? "" : ": " + error.getMessage());
            if (sender instanceof Player player) {
                if (json && communication != null) {
                    communication.error(player, "INTERNAL_ERROR",
                            "指令执行异常（" + summary + "），已记录服务端日志；请勿连续重放，稍后查状态核实。",
                            true, "/mycli status");
                } else {
                    player.sendMessage("§c[千灯纪] 指令执行异常（" + summary + "），已记录服务端日志；请稍后重试或用 /mycli status 核实状态。");
                }
            } else {
                sender.sendMessage("Command error (" + cmdText + "): " + summary);
            }
            return true;
        }
    }

    private boolean dispatchCommand(CommandSender sender, Command command, String label, String[] args) {
        if (sender instanceof Player player && TaskJournal.matches(args)) {
            agentEntry.journal(player,args);
            return true;
        }
        if (sender instanceof Player player && (PersonalStashOverview.matchesCommand(args)
                || PersonalStashFind.matchesCommand(args))) {
            if (java.util.Arrays.stream(args).anyMatch(s -> s.equals("--help") || s.equals("-h"))) {
                AgentCliCatalog.commandHelp(player, args);
            } else if (PersonalStashFind.matchesCommand(args)) {
                dungeon.stashFind(player, args);
            } else {
                dungeon.stashOverview(player, args);
            }
            return true;
        }
        if (sender instanceof Player p && cliRecovery != null) {
            cliRecovery.observe(p);
            if (args.length >= 2 && args[0].equalsIgnoreCase("help") && args[1].equalsIgnoreCase("find")) {
                if (args.length == 2 || args.length == 3 && args[2].equals("--json")
                        || java.util.Arrays.stream(args).anyMatch(s -> s.equals("--help") || s.equals("-h")))
                    AgentCliCatalog.commandHelp(p, java.util.Arrays.asList(args).contains("--json")
                            ? new String[]{"help.find", "--json"} : new String[]{"help.find"});
                else cliRecovery.search(p, java.util.Arrays.copyOfRange(args, 2, args.length));
                return true;
            }
        }
        if (sender instanceof Player p && WaypointManager.isTrackedResult(args)) {
            if (java.util.Arrays.asList(args).contains("--help") || java.util.Arrays.asList(args).contains("-h")) {
                AgentCliCatalog.commandHelp(p, args);
            } else {
                waypoints.trackedCommand(p, args, (target, reply) -> gotoTracked(p, target, reply));
            }
            return true;
        }
        if(sender instanceof Player p&&nativeRpg.selected()){
            if(trialRescue!=null&&trialRescue.blockCommand(p,args))return true;
            if(nativeRpg.route(p,args))return true;
        }
        if(sender instanceof Player p&&args.length>0&&(args[0].equalsIgnoreCase("archive")||args[0].equals("档案"))){
            // Preserve the archive's literal body after --, including examples
            // containing --help/--json. Other legacy command parsing is unchanged.
            String[] canonical=args.clone();canonical[0]="archive";
            int literal=java.util.Arrays.asList(canonical).indexOf("--");
            boolean help=false;for(int n=1;n<(literal<0?canonical.length:literal);n++)if(canonical[n].equals("--help")||canonical[n].equals("-h"))help=true;
            if(help)AgentCliCatalog.commandHelp(p,canonical);else archives.command(p,canonical);return true;
        }
        if(sender instanceof Player p && java.util.Arrays.stream(args).anyMatch(s->s.equals("--help")||s.equals("-h"))) {
            AgentCliCatalog.commandHelp(p,args);return true;
        }
        if (sender instanceof Player p && args.length >= 1 && (args[0].equalsIgnoreCase("help") || args[0].equals("帮助"))) {
            String[] forwarded = args.clone();
            forwarded[0] = "--help";
            AgentCliCatalog.commandHelp(p, forwarded);
            return true;
        }
        if(args.length>=2&&args[0].equalsIgnoreCase("admin")&&args[1].equalsIgnoreCase("inventorytidy")){
            if(!(sender instanceof ConsoleCommandSender)&&!(sender instanceof RemoteConsoleCommandSender)){sender.sendMessage("仅服务器控制台可代本人维护物品；本人用 /mycli inventory tidy。");return true;}
            inventoryFeedback.adminTidy(sender,args);return true;
        }
        if(sender instanceof Player p&&args.length>=2&&(args[0].equalsIgnoreCase("inventory")||args[0].equals("背包"))&&(args[1].equalsIgnoreCase("tidy")||InventoryBatch.ACTIONS.contains(args[1].toLowerCase(java.util.Locale.ROOT)))){
            inventoryFeedback.command(p,args);return true;
        }
        if (args.length > 1 && args[0].equalsIgnoreCase("admin") && args[1].equalsIgnoreCase("blockaccess")) {
            if (!(sender instanceof ConsoleCommandSender) && !(sender instanceof RemoteConsoleCommandSender)) {
                sender.sendMessage("仅控制台可维护拆建范围；玩家用 /mycli protect break|place 查询本人权限。"); return true;
            }
            if (!(args.length == 3 || args.length == 4 && args[3].equalsIgnoreCase("--json"))
                    || !Set.of("reload", "status", "audit").contains(args[2].toLowerCase(Locale.ROOT))) {
                sender.sendMessage("用法：mycli admin blockaccess status|reload [--json]；查询只读，编辑 block-access.yml 后 reload。"); return true;
            }
            blockAccess.admin(sender, args[2].toLowerCase(Locale.ROOT)); return true;
        }
        if (args.length >= 2 && args[0].equalsIgnoreCase("admin") && args[1].equalsIgnoreCase("schemplace")) {
            if (!(sender instanceof ConsoleCommandSender) && !(sender instanceof RemoteConsoleCommandSender)) {
                sender.sendMessage("仅控制台可执行建筑导入。"); return true;
            }
            SchematicBatchPaster.command(this, sender, args); return true;
        }
        if (sender instanceof Player p && args.length > 0 && (args[0].equalsIgnoreCase("locate") || args[0].equals("找队友"))
                && args[args.length-1].equals("--json")) {
            locateStructured(p, java.util.Arrays.copyOf(args, args.length-1));
            return true;
        }
        if (sender instanceof Player p && WaypointManager.isTrackedCommand(args)) {
            if (trialRescue != null && trialRescue.blockCommand(p, args)) return true;
            if (agentCoach != null) agentCoach.mycliUsed(p);
            waypoints.trackedCommand(p, args, (target, reply) -> gotoTracked(p, target, reply));
            return true;
        }
        if (sender instanceof Player p && WaypointManager.isDirectoryRead(args)) {
            if (trialRescue != null && trialRescue.blockCommand(p,args)) return true;
            waypoint(p, java.util.Arrays.copyOf(args, args.length - 1));
            return true;
        }
        if(sender instanceof Player p && java.util.Arrays.asList(args).contains("--json")) {
            communication.jsonCommand(p,args);return true;
        }
        if(args.length>=2&&args[0].equalsIgnoreCase("admin")&&args[1].equalsIgnoreCase("observe")) {
            if(!(sender instanceof ConsoleCommandSender)&&!(sender instanceof RemoteConsoleCommandSender)){sender.sendMessage("地形观测仅供女神的只读服务使用；玩家可用 /mycli protect 查询身边权限、/mycli waypoint 查看公开地点。");return true;}
            if(goddessObservation==null)goddessObservation=new GoddessObservation(this);
            goddessObservation.command(sender,args);return true;
        }
        if (args.length >= 2 && args[0].equalsIgnoreCase("admin") && args[1].equalsIgnoreCase("bubbles")) {
            if (!(sender instanceof ConsoleCommandSender) && !(sender instanceof RemoteConsoleCommandSender)) {
                sender.sendMessage("只允许服务器控制台维护气泡；/mycli bubbles 可查看状态，公开聊天或 /mycli say <话> 即可使用。"); return true;
            }
            textBubbles.admin(sender, args); return true;
        }
        if (args.length >= 2 && args[0].equalsIgnoreCase("admin") && args[1].equalsIgnoreCase("photo")) {
            if (!(sender instanceof ConsoleCommandSender) && !(sender instanceof RemoteConsoleCommandSender)) {
                sender.sendMessage("只允许服务器控制台维护相机；玩家用 /mycli photo status 查询。"); return true;
            }
            photoCamera.admin(sender, args); return true;
        }
        if (args.length >= 2 && args[0].equalsIgnoreCase("admin") && args[1].equalsIgnoreCase("visuals")) {
            if (!(sender instanceof ConsoleCommandSender) && !(sender instanceof RemoteConsoleCommandSender)) {
                sender.sendMessage("只允许服务器控制台维护特效；/mycli visuals 可查看当前配置与限流状态。"); return true;
            }
            skillVisuals.admin(sender, args); return true;
        }
        if (args.length >= 2 && args[0].equalsIgnoreCase("admin") && args[1].equalsIgnoreCase("coach")) {
            if (!(sender instanceof ConsoleCommandSender) && !(sender instanceof RemoteConsoleCommandSender)) {
                sender.sendMessage("只允许服务器控制台维护迎新指引。"); return true;
            }
            agentCoach.admin(sender, args); return true;
        }
        if(args.length>=2&&args[0].equalsIgnoreCase("admin")&&args[1].equalsIgnoreCase("assessments")) {
            if(!(sender instanceof ConsoleCommandSender)&&!(sender instanceof RemoteConsoleCommandSender)){sender.sendMessage("只允许控制台维护考试场地与题库。");return true;}
            skillAssessments.admin(sender,args);return true;
        }
        if(args.length>=2&&args[0].equalsIgnoreCase("admin")&&args[1].equalsIgnoreCase("challenges")) {
            if(!(sender instanceof ConsoleCommandSender)&&!(sender instanceof RemoteConsoleCommandSender)){sender.sendMessage("只允许控制台维护生活挑战题库；玩家用 /mycli challenge list 查询。");return true;}
            lifeChallenges.admin(sender,args);return true;
        }
        if (args.length >= 2 && args[0].equalsIgnoreCase("admin") && args[1].equalsIgnoreCase("professions")) {
            if (!(sender instanceof ConsoleCommandSender) && !(sender instanceof RemoteConsoleCommandSender)) {
                sender.sendMessage("只允许服务器控制台维护职业账本。"); return true;
            }
            professions.admin(sender, args); return true;
        }
        if (args.length >= 2 && args[0].equalsIgnoreCase("admin")
                && (args[1].equalsIgnoreCase("market") || args[1].equalsIgnoreCase("engineering"))) {
            boolean console = sender instanceof ConsoleCommandSender || sender instanceof RemoteConsoleCommandSender;
            boolean goddess = sender instanceof Player player && player.getUniqueId().equals(GODDESS_UUID)
                    && player.isOp() && player.getGameMode() == GameMode.SPECTATOR;
            if (!console && !goddess) { sender.sendMessage("只允许控制台或女神观战账号维护任务市场。"); return true; }
            taskMarket.admin(sender, args); return true;
        }
        if (args.length >= 2 && args[0].equalsIgnoreCase("admin") && args[1].equalsIgnoreCase("board")) {
            boolean console = sender instanceof ConsoleCommandSender || sender instanceof RemoteConsoleCommandSender;
            boolean goddess = sender instanceof Player player && player.getUniqueId().equals(GODDESS_UUID)
                    && player.isOp() && player.getGameMode() == GameMode.SPECTATOR;
            if (!console && !goddess) { sender.sendMessage("只允许控制台或女神观战账号维护今日看板。"); return true; }
            dailyBoard.command(sender, args);
            return true;
        }
        if (args.length >= 2 && args[0].equalsIgnoreCase("admin")
                && args[1].equalsIgnoreCase("lootaudit")) {
            if (!(sender instanceof ConsoleCommandSender) && !(sender instanceof RemoteConsoleCommandSender)) {
                sender.sendMessage("只允许服务器控制台抽样奖池。"); return true;
            }
            if (args.length != 5) {
                sender.sendMessage("用法：/mycli admin lootaudit <楼层1–15> <难度0–2> <抽样次数100–10000>"); return true;
            }
            try {
                int floor = Integer.parseInt(args[2]), difficulty = Integer.parseInt(args[3]);
                int draws = Integer.parseInt(args[4]);
                if (floor < 1 || floor > 15 || difficulty < 0 || difficulty > 2
                        || draws < 100 || draws > 10000) throw new NumberFormatException();
                Map<String, Integer> tiers = new HashMap<>();
                int tomes = 0, enchantedBooks = 0, pearls = 0, paintings = 0;
                for (int i = 0; i < draws; i++) {
                    DungeonLoot.Bonus bonus = DungeonLoot.roll(floor, 0, difficulty);
                    if (bonus == null) {
                        tiers.merge("none", 1, Integer::sum);
                        continue;
                    }
                    tiers.merge(bonus.tier(), 1, Integer::sum);
                    if (SkillTome.isTome(bonus.item())) tomes++;
                    if (bonus.item().getType() == Material.ENCHANTED_BOOK) enchantedBooks++;
                    if (bonus.item().getType() == Material.ENDER_PEARL) pearls++;
                    if (bonus.item().getType() == Material.PAINTING) paintings++;
                }
                sender.sendMessage("MC_LOOT_AUDIT floor=" + floor + " difficulty=" + difficulty
                        + " draws=" + draws + " common=" + tiers.getOrDefault("common", 0)
                        + " none=" + tiers.getOrDefault("none", 0)
                        + " uncommon=" + tiers.getOrDefault("uncommon", 0)
                        + " rare=" + tiers.getOrDefault("rare", 0)
                        + " excellent=" + tiers.getOrDefault("excellent", 0)
                        + " legendary=" + tiers.getOrDefault("legendary", 0)
                        + " skillTomes=" + tomes + " enchantedBooks=" + enchantedBooks
                        + " enderPearls=" + pearls + " paintings=" + paintings);
            } catch (NumberFormatException bad) { sender.sendMessage("楼层、难度或次数超出允许范围。"); }
            return true;
        }
        if (args.length >= 2 && args[0].equalsIgnoreCase("admin")
                && args[1].equalsIgnoreCase("givetome")) {
            if (!(sender instanceof ConsoleCommandSender) && !(sender instanceof RemoteConsoleCommandSender)) {
                sender.sendMessage("只允许服务器控制台发研习书。 "); return true;
            }
            if (args.length != 5) {
                sender.sendMessage("用法：/mycli admin givetome <在线玩家> <技能ID> <4|8>"); return true;
            }
            Player target = Bukkit.getPlayerExact(args[2]);
            if (target == null) { sender.sendMessage("目标玩家必须在线。"); return true; }
            try {
                int practice = Integer.parseInt(args[4]);
                ItemStack tome = SkillTome.create(args[3].toLowerCase(Locale.ROOT), practice);
                if (!target.getInventory().addItem(tome).isEmpty()) {
                    sender.sendMessage("目标背包已满，未发放。"); return true;
                }
                sender.sendMessage("研习书发放成功：" + target.getUniqueId() + " " + args[3] + " +" + practice);
                getLogger().info("Console granted skill tome " + args[3] + " +" + practice
                        + " to " + target.getUniqueId());
            } catch (IllegalArgumentException bad) { sender.sendMessage("技能ID无效或熟练度只允许4|8；先 /mycli skills list 复制合法基础技能ID，再按原命令使用4或8的整数值。"); }
            return true;
        }
        if ((args.length == 4 || args.length == 5) && args[0].equalsIgnoreCase("admin")
                && args[1].equalsIgnoreCase("bindgear")) {
            if (!(sender instanceof ConsoleCommandSender) && !(sender instanceof RemoteConsoleCommandSender)) {
                sender.sendMessage("只允许服务器控制台绑定专属装备。"); return true;
            }
            if (args.length == 5 && !args[4].equalsIgnoreCase("apply")) {
                sender.sendMessage("用法：/mycli admin bindgear <在线玩家> <背包槽位0–40> [apply]"); return true;
            }
            Player target = Bukkit.getPlayerExact(args[2]);
            if (target == null) { sender.sendMessage("目标玩家必须在线。"); return true; }
            soulboundGear.adminBind(sender, target, args[3], args.length == 5);
            return true;
        }
        if (args.length == 3 && args[0].equalsIgnoreCase("admin")
                && args[1].equalsIgnoreCase("protectchannel")) {
            if (!(sender instanceof ConsoleCommandSender) && !(sender instanceof RemoteConsoleCommandSender)) {
                sender.sendMessage("只允许服务器控制台检查频道。"); return true;
            }
            Player target = Bukkit.getPlayerExact(args[2]);
            if (target == null) { sender.sendMessage("玩家不在线。"); return true; }
            sender.sendMessage("Protection channel " + target.getName() + " registered="
                    + target.getListeningPluginChannels().contains(ProtectionAdvisor.CHANNEL));
            return true;
        }
        if (args.length > 1 && args[0].equalsIgnoreCase("admin") && args[1].equalsIgnoreCase("villagers")) {
            if (!(sender instanceof ConsoleCommandSender) && !(sender instanceof RemoteConsoleCommandSender)) {
                sender.sendMessage("只允许服务器控制台检查村民交易。"); return true;
            }
            villageTrades.report(sender);
            return true;
        }
        if (args.length == 2 && args[0].equalsIgnoreCase("admin") && args[1].equalsIgnoreCase("villageaudit")) {
            if (!(sender instanceof ConsoleCommandSender) && !(sender instanceof RemoteConsoleCommandSender)) {
                sender.sendMessage("只允许服务器控制台检查村庄警报。"); return true;
            }
            villageWatch.audit(sender); return true;
        }
        if (args.length == 2 && args[0].equalsIgnoreCase("admin") && args[1].equalsIgnoreCase("guildstorageaudit")) {
            if (!(sender instanceof ConsoleCommandSender) && !(sender instanceof RemoteConsoleCommandSender)) {
                sender.sendMessage("只允许服务器控制台审计公会物品归属。"); return true;
            }
            guildStorage.audit(sender); return true;
        }
        if(args.length==3&&args[0].equalsIgnoreCase("admin")&&args[1].equalsIgnoreCase("trialsupplies")){
            if(sender instanceof ConsoleCommandSender||sender instanceof RemoteConsoleCommandSender)trialSharedSupplies.admin(sender,args[2]);
            else sender.sendMessage("共享箱由服主统一安装；玩家使用 /mycli guild shared 查看位置。");
            return true;
        }
        if (args.length > 1 && args[0].equalsIgnoreCase("admin") && args[1].equalsIgnoreCase("sharedstorage")) {
            if (!(sender instanceof ConsoleCommandSender) && !(sender instanceof RemoteConsoleCommandSender)) {
                sender.sendMessage("只允许服务器控制台管理公共仓库；玩家使用 /mycli guild shared 查询。"); return true;
            }
            if (args.length == 3 && args[2].equalsIgnoreCase("reload")) guildShared.reload(sender);
            else if (args.length == 3 && args[2].equalsIgnoreCase("audit")) guildShared.audit(sender);
            else sender.sendMessage("mycli admin sharedstorage reload|audit；编辑 guild-shared-chests.yml 后重载。");
            return true;
        }
        if (args.length > 1 && args[0].equalsIgnoreCase("admin") && args[1].equalsIgnoreCase("housing")) {
            if (!(sender instanceof ConsoleCommandSender) && !(sender instanceof RemoteConsoleCommandSender)) {
                sender.sendMessage("§e宅地由服主席配置；请用 /mycli housing status 核对本人分配。");
            } else if (args.length == 3 && args[2].equalsIgnoreCase("reload")) housing.reload(sender);
            else sender.sendMessage("mycli admin housing reload");
            return true;
        }
        if (args.length > 1 && args[0].equalsIgnoreCase("admin") && args[1].equalsIgnoreCase("land")) {
            if (!(sender instanceof ConsoleCommandSender) && !(sender instanceof RemoteConsoleCommandSender)) {
                sender.sendMessage("只允许服务器控制台更改领地配置；主人或领地超管用 /mycli land trust|untrust <ID> <玩家名或UUID> 管理协作者。"); return true;
            }
            if (lands.access().adminCommand(sender, args)) return true;
            if (args.length == 3 && args[2].equalsIgnoreCase("reload")) lands.reload(sender);
            else if (args.length == 3 && args[2].equalsIgnoreCase("audit")) lands.audit(sender);
            else if (args.length == 3 && args[2].equalsIgnoreCase("homes")) lands.homes(sender);
            else if (args.length == 3 && args[2].equalsIgnoreCase("boards")) lands.access().auditBoards(sender);
            else sender.sendMessage("mycli admin land reload|audit|homes；编辑 plugins/AgentFriend/lands.yml 后重载。");
            return true;
        }
        if (args.length > 1 && args[0].equalsIgnoreCase("admin") && args[1].equalsIgnoreCase("gift")) {
            goddessGift(sender, args);
            return true;
        }
        if (args.length > 1 && args[0].equalsIgnoreCase("admin") && args[1].equalsIgnoreCase("giftcatalog")) {
            goddessGifts.catalog(sender, args); return true;
        }
        if (args.length > 1 && args[0].equalsIgnoreCase("admin") && args[1].equalsIgnoreCase("giftstatus")) {
            goddessGifts.status(sender, args); return true;
        }
        if (args.length == 4 && args[0].equalsIgnoreCase("admin") && args[1].equalsIgnoreCase("teach")) {
            if (!(sender instanceof ConsoleCommandSender) && !(sender instanceof RemoteConsoleCommandSender)) {
                sender.sendMessage("只允许服务器控制台授课。"); return true;
            }
            Player target = Bukkit.getPlayerExact(args[2]);
            NamespacedKey key = skillKey(args[3].toLowerCase(Locale.ROOT));
            if (target == null || key == null) { sender.sendMessage("玩家必须在线；技能仅 feather|night。"); return true; }
            if (learned(target, key)) { sender.sendMessage("已学会，未重复授课。"); return true; }
            target.getPersistentDataContainer().set(key, PersistentDataType.BYTE, (byte) 1);
            target.sendMessage(ChatColor.LIGHT_PURPLE + "女神传授了 " + args[3] + "；/mycli spells 查看技能。");
            sender.sendMessage("授课成功：" + target.getUniqueId() + " " + args[3]);
            getLogger().info("Console taught " + args[3] + " to " + target.getUniqueId());
            return true;
        }
        if (args.length > 1 && args[0].equalsIgnoreCase("admin") && args[1].equalsIgnoreCase("trialbuttons")) {
            if (!(sender instanceof ConsoleCommandSender) && !(sender instanceof RemoteConsoleCommandSender)) {
                sender.sendMessage("只允许服务器控制台维护试炼入口；玩家用 /mycli arena entrance 查看三个难度按钮。"); return true;
            }
            trialButtons.admin(sender, args.length == 3 ? args[2].toLowerCase(Locale.ROOT) : "");
            return true;
        }
        if (args.length > 1 && args[0].equalsIgnoreCase("admin") && args[1].equalsIgnoreCase("buildarena")) {
            if (!(sender instanceof ConsoleCommandSender) && !(sender instanceof RemoteConsoleCommandSender)) {
                sender.sendMessage("只允许服务器控制台安装试炼场。"); return true;
            }
            buildArena(sender);
            return true;
        }
        if (args.length > 1 && args[0].equalsIgnoreCase("admin") && args[1].equalsIgnoreCase("builddungeon")) {
            if (!(sender instanceof ConsoleCommandSender) && !(sender instanceof RemoteConsoleCommandSender)) {
                sender.sendMessage("只允许服务器控制台安装多层试炼场。"); return true;
            }
            dungeon.build(sender);
            return true;
        }
        if (args.length == 2 && args[0].equalsIgnoreCase("admin")
                && (args[1].equalsIgnoreCase("surveypvp") || args[1].equalsIgnoreCase("buildpvp"))) {
            if (!(sender instanceof ConsoleCommandSender) && !(sender instanceof RemoteConsoleCommandSender)) {
                sender.sendMessage("只允许服务器控制台勘察或建造 PvP 竞技场。"); return true;
            }
            if (args[1].equalsIgnoreCase("surveypvp")) pvpArena.survey(sender);
            else pvpArena.build(sender);
            return true;
        }
        if (args.length == 3 && args[0].equalsIgnoreCase("admin")
                && Set.of("dungeons", "trialwaves", "worldlife", "structures").contains(args[1].toLowerCase(Locale.ROOT))) {
            if (!(sender instanceof ConsoleCommandSender) && !(sender instanceof RemoteConsoleCommandSender)) {
                sender.sendMessage("只允许服务器控制台审计或热更新世界内容配置；玩家请用 /mycli world list 查看玩法。"); return true;
            }
            if (!Set.of("reload", "audit").contains(args[2].toLowerCase(Locale.ROOT))) {
                sender.sendMessage("用法：mycli admin dungeons|trialwaves|worldlife|structures reload|audit"); return true;
            }
            if (args[1].equalsIgnoreCase("dungeons")) siteDungeons.admin(sender, args[2].toLowerCase(Locale.ROOT));
            else if (args[1].equalsIgnoreCase("worldlife")) sender.sendMessage("World life content: " + worldLife.reload());
            else if (args[1].equalsIgnoreCase("structures")) generatedStructures.admin(sender, args[2].toLowerCase(Locale.ROOT));
            else dungeon.waveConfig(sender, args[2].equalsIgnoreCase("reload"));
            return true;
        }
        if (args.length == 2 && args[0].equalsIgnoreCase("admin") && args[1].equalsIgnoreCase("dungeonaudit")) {
            if (!(sender instanceof ConsoleCommandSender) && !(sender instanceof RemoteConsoleCommandSender)) {
                sender.sendMessage("只允许服务器控制台检查试炼怪物。"); return true;
            }
            dungeon.audit(sender);
            siteDungeons.audit(sender);
            return true;
        }
        if ((args.length == 3 || args.length == 4) && args[0].equalsIgnoreCase("admin")
                && args[1].equalsIgnoreCase("prunetrial")) {
            if (!(sender instanceof ConsoleCommandSender) && !(sender instanceof RemoteConsoleCommandSender)) {
                sender.sendMessage("只允许服务器控制台整理试炼箱。"); return true;
            }
            Player target = Bukkit.getPlayerExact(args[2]);
            if (target == null) { sender.sendMessage("目标玩家必须在线。"); return true; }
            if (args.length == 4 && !args[3].equalsIgnoreCase("apply")) {
                sender.sendMessage("用法：mycli admin prunetrial <玩家> [apply]"); return true;
            }
            dungeon.pruneChestDuplicates(target, args.length == 4, sender);
            return true;
        }
        if ((args.length == 3 || args.length == 4) && args[0].equalsIgnoreCase("admin")
                && args[1].equalsIgnoreCase("prunetrialbag")) {
            if (!(sender instanceof ConsoleCommandSender) && !(sender instanceof RemoteConsoleCommandSender)) {
                sender.sendMessage("只允许服务器控制台整理试炼装备。"); return true;
            }
            Player target = Bukkit.getPlayerExact(args[2]);
            if (target == null) { sender.sendMessage("目标玩家必须在线。"); return true; }
            if (args.length == 4 && !args[3].equalsIgnoreCase("apply")) {
                sender.sendMessage("用法：mycli admin prunetrialbag <玩家> [apply]"); return true;
            }
            dungeon.pruneBagDuplicates(target, args.length == 4, sender);
            return true;
        }
        if ((args.length == 3 || args.length == 4) && args[0].equalsIgnoreCase("admin")
                && args[1].equalsIgnoreCase("sharetrial")) {
            if (!(sender instanceof ConsoleCommandSender) && !(sender instanceof RemoteConsoleCommandSender)) {
                sender.sendMessage("只允许服务器控制台预览或转移个人试炼箱普通物资。"); return true;
            }
            if (args.length == 4 && !args[3].equalsIgnoreCase("apply")) {
                sender.sendMessage("用法：mycli admin sharetrial <在线玩家> [apply]"); return true;
            }
            Player target = Bukkit.getPlayerExact(args[2]);
            if (target == null) { sender.sendMessage("目标玩家必须在线。"); return true; }
            dungeon.donatePlainStash(target, guildHall, args.length == 4, sender);
            return true;
        }
        if (args.length == 2 && args[0].equalsIgnoreCase("admin")
                && (args[1].equalsIgnoreCase("surveydeep") || args[1].equalsIgnoreCase("builddeep"))) {
            if (!(sender instanceof ConsoleCommandSender) && !(sender instanceof RemoteConsoleCommandSender)) {
                sender.sendMessage("只允许服务器控制台勘察或扩建试炼塔深层分区。"); return true;
            }
            if (args[1].equalsIgnoreCase("surveydeep")) dungeon.surveyExpansion(sender);
            else dungeon.buildExpansion(sender);
            return true;
        }
        if (args.length == 2 && args[0].equalsIgnoreCase("admin")
                && (args[1].equalsIgnoreCase("surveychallenge") || args[1].equalsIgnoreCase("buildchallenge") || args[1].equalsIgnoreCase("repairchallenge"))) {
            if (!(sender instanceof ConsoleCommandSender) && !(sender instanceof RemoteConsoleCommandSender)) {
                sender.sendMessage("只允许服务器控制台勘察、建造或修复挑战侧翼。"); return true;
            }
            if (args[1].equalsIgnoreCase("surveychallenge")) dungeon.surveyChallenge(sender);
            else if (args[1].equalsIgnoreCase("repairchallenge")) dungeon.repairChallenge(sender);
            else dungeon.buildChallenge(sender);
            return true;
        }
        if (args.length == 4 && args[0].equalsIgnoreCase("admin")
                && args[1].equalsIgnoreCase("scanchallenge")) {
            if (!(sender instanceof ConsoleCommandSender) && !(sender instanceof RemoteConsoleCommandSender)) {
                sender.sendMessage("只允许控制台勘察候选区。"); return true;
            }
            try { dungeon.scanChallengeCandidate(sender, Integer.parseInt(args[2]), Integer.parseInt(args[3])); }
            catch (NumberFormatException bad) { sender.sendMessage("x 和 z 必须是整数。"); }
            return true;
        }
        if (args.length >= 2 && args[0].equalsIgnoreCase("admin")
                && (args[1].equalsIgnoreCase("surveyguild") || args[1].equalsIgnoreCase("buildguild"))) {
            if (!(sender instanceof ConsoleCommandSender) && !(sender instanceof RemoteConsoleCommandSender)) {
                sender.sendMessage("只允许服务器控制台勘察或建造公会大厅。"); return true;
            }
            if (args.length != 4) { sender.sendMessage("用法：/mycli admin surveyguild|buildguild <x> <z>"); return true; }
            try {
                int gx = Integer.parseInt(args[2]), gz = Integer.parseInt(args[3]);
                if (args[1].equalsIgnoreCase("surveyguild")) guildHall.survey(sender, gx, gz);
                else guildHall.build(sender, gx, gz);
            } catch (NumberFormatException error) { sender.sendMessage("x、z 必须是整数。"); }
            return true;
        }
        if (args.length == 2 && args[0].equalsIgnoreCase("admin")
                && (args[1].equalsIgnoreCase("surveyservices") || args[1].equalsIgnoreCase("buildservices"))) {
            if (!(sender instanceof ConsoleCommandSender) && !(sender instanceof RemoteConsoleCommandSender)) {
                sender.sendMessage("只允许服务器控制台勘察或建造公会服务区。"); return true;
            }
            if (args[1].equalsIgnoreCase("surveyservices")) guildHall.surveyServices(sender);
            else guildHall.buildServices(sender);
            return true;
        }
        if (args.length >= 2 && args[0].equalsIgnoreCase("admin")
                && (args[1].equalsIgnoreCase("surveylife") || args[1].equalsIgnoreCase("buildlife"))) {
            if (!(sender instanceof ConsoleCommandSender) && !(sender instanceof RemoteConsoleCommandSender)) {
                sender.sendMessage("只允许服务器控制台勘察或建造生活公会。"); return true;
            }
            if (args.length != 5) {
                sender.sendMessage("用法：/mycli admin surveylife|buildlife <harvest|harbor|workshop|library> <x> <z>");
                return true;
            }
            try {
                int bx = Integer.parseInt(args[3]), bz = Integer.parseInt(args[4]);
                if (args[1].equalsIgnoreCase("surveylife")) lifeBuildings.survey(sender, args[2], bx, bz);
                else lifeBuildings.build(sender, args[2], bx, bz);
            } catch (NumberFormatException error) { sender.sendMessage("x、z 必须是整数。"); }
            return true;
        }
        if (args.length == 3 && args[0].equalsIgnoreCase("admin") && args[1].equalsIgnoreCase("scanliferow")) {
            if (!(sender instanceof ConsoleCommandSender) && !(sender instanceof RemoteConsoleCommandSender)) {
                sender.sendMessage("只允许服务器控制台扫描生活公会候选地。"); return true;
            }
            try { lifeBuildings.scanRow(sender, Integer.parseInt(args[2])); }
            catch (NumberFormatException error) { sender.sendMessage("z 必须是整数。"); }
            return true;
        }
        if (args.length == 2 && args[0].equalsIgnoreCase("admin")
                && (args[1].equalsIgnoreCase("surveyroad") || args[1].equalsIgnoreCase("buildroad"))) {
            if (!(sender instanceof ConsoleCommandSender) && !(sender instanceof RemoteConsoleCommandSender)) {
                sender.sendMessage("只允许服务器控制台勘察或建造道路。"); return true;
            }
            if (args[1].equalsIgnoreCase("surveyroad")) trialRoad.survey(sender);
            else trialRoad.build(sender);
            return true;
        }
        if (!(sender instanceof Player player)) {
            sender.sendMessage("玩家子命令需要玩家身份；控制台可用 /mycli admin surveydeep|builddeep|builddungeon|surveyguild|buildguild|surveyroad|buildroad。");
            return true;
        }
        if (agentCoach != null) agentCoach.mycliUsed(player);
        if (trialRescue != null && trialRescue.blockCommand(player, args)) return true;
        if(nativeRpg.selected()&&nativeRpg.route(player,args))return true;
        if (args.length == 0) { help(player); return true; }
        if (args[0].equalsIgnoreCase("help")) {
            if (args.length == 1) help(player);
            else if(args.length==2&&args[1].equalsIgnoreCase("full")) helpFull(player);
            else AgentCliCatalog.commandHelp(player,java.util.Arrays.copyOfRange(args,1,args.length));
            return true;
        }
        if(nativeRpg.route(player,args))return true;
        String action = args[0].toLowerCase(Locale.ROOT);
        switch (action) {
            case "intro", "入门状态" -> agentEntry.intro(player);
            case "rules", "规则" -> agentEntry.rules(player,args);
            case "progress", "进度" -> agentEntry.progress(player,args);
            case "challenge", "挑战记录" -> lifeChallenges.command(player,args);
            case "tasks", "任务路线" -> taskMarket.routes().command(player,args);
            case "page", "续读" -> communication.pageCommand(player,args);
            case "capabilities", "能力目录" -> agentEntry.capabilities(player,args);
            case "list" -> AgentCliCatalog.list(player, args);
            case "explain" -> AgentCliCatalog.explain(player, args, 1);
            case "coach" -> agentCoach.command(player, args);
            case "inventory", "背包" -> inventoryFeedback.command(player, args);
            case "menu", "compassmenu", "罗盘" -> {
                if(args.length==1)playerAdventureMenus.open(player);
                else if(args.length==2&&args[1].equalsIgnoreCase("quick"))openMenu(player,"skills");
                else if(args.length==2&&args[1].equalsIgnoreCase("places"))openPlacesMenu(player);
                else if(args.length==2&&args[1].equalsIgnoreCase("wheel"))openSpellWheel(player);
                else if(args.length==2&&args[1].equalsIgnoreCase("companion"))
                    playerAdventureMenus.open(player,AdventureMenuModel.Page.GUIDE_COMPANION,"");
                else player.sendMessage("§e冒险大厅 /mycli menu；快捷栏 /mycli menu quick；施法轮盘 /mycli menu wheel；伙伴 /mycli menu companion。");
            }
            case "compass", "指南针" -> giveCompass(player);
            case "focus", "法杖" -> focusCommand(player, args);
            case "imprint", "刻印" -> imprintCommand(player, args);
            case "guide", "指引", "指南" -> guide(player, args);
            case "book", "命格书" -> giveStatusBook(player);
            case "kit", "入门" -> { giveCompass(player); giveStatusBook(player); }
            case "spells", "skills", "技能" -> {
                if (args.length > 1 && args[1].equalsIgnoreCase("wheel")) {
                    if (args.length == 2) openSpellWheel(player);
                    else player.sendMessage("§e用法：/mycli skills wheel");
                } else if (args.length > 1 && args[1].equalsIgnoreCase("status")) communication.skills(player,args);
                else if (args.length > 1 && Set.of("mine", "prepare", "unprepare", "menu", "learnmenu", "points", "learn", "upgrade", "info", "respec").contains(args[1].toLowerCase(Locale.ROOT)))
                    professions.command(player, args);
                else SpellGuide.command(player, args);
            }
            case "visuals", "特效" -> skillVisuals.audit(player);
            case "bubbles", "气泡" -> textBubbles.audit(player);
            case "say", "说话" -> textBubbles.say(player, tail(args, 1));
            case "photo", "拍照" -> photoCamera.command(player, args);
            case "archive", "档案" -> archives.command(player,args);
            case "profession", "职业" -> professions.command(player, args);
            case "mastery", "熟练度" -> spellMastery.report(player);
            case "skillbook", "技能书" -> SkillTome.command(player, args, spellMastery);
            case "status", "状态" -> {
                if (args.length == 1) communication.state(player);
                else if (args.length == 2 && args[1].equalsIgnoreCase("full")) status(player);
                else communication.error(player,"INVALID_ARGUMENT","用 /mycli status 查看本人当前状态；status full 保留旧版详细输出与实练记录。",false,"/mycli status");
            }
            case "protect", "保护" -> protectionAdvisor.command(player, args);
            case "land", "领地" -> lands.command(player, args);
            case "cast", "咏唱", "施法" -> cast(player, tail(args, 1));
            case "goto", "传送" -> gotoPlace(player, tail(args, 1));
            case "waypoint", "传送点" -> waypoint(player, args);
            case "landmark", "地标" -> landmarks.command(player, args);
            case "locate", "找队友" -> locate(player, args);
            case "arena", "试炼" -> {
                if (dungeon.isBuilt()) dungeon.command(player, args);
                else arenaCommand(player, args);
            }
            case "pvp", "duel", "决斗" -> pvpArena.command(player, args);
            case "dungeon", "地下城" -> siteDungeons.command(player, args);
            case "guild", "公会", "工会" -> guild.command(player, args);
            case "commission", "commissions", "玩家委托" -> playerContracts.command(player,args);
            case "social", "社交" -> socialCommand(player, args);
            case "housing" -> housing.command(player, args);
            case "life", "生活" -> lifeGuild.command(player, args);
            case "world", "世界生活" -> worldLife.command(player, args);
            case "story", "主线", "剧情" -> {
                String[] forwarded = new String[args.length + 1];
                forwarded[0] = "world";
                forwarded[1] = "story";
                System.arraycopy(args, 1, forwarded, 2, args.length - 1);
                worldLife.command(player, forwarded);
            }
            case "trade", "交易", "商旅" -> tradeDirectory.command(player, args);
            case "village", "村庄" -> villageWatch.command(player, args);
            case "goddess", "女神" -> goddess(player, args);
            default -> cliRecovery.reject(player,args,"UNKNOWN_COMMAND","未找到该命令，下面只给出当前服务器的用法建议");
        }
        return true;
    }

    void socialCommand(Player player, String[] raw) {
        boolean json = java.util.Arrays.asList(raw).contains("--json");
        String[] args = java.util.Arrays.stream(raw).filter(s -> !s.equals("--json")).toArray(String[]::new);
        String sub = args.length > 1 ? args[1].toLowerCase(Locale.ROOT) : "board";
        switch (sub) {
            case "board", "留言板" -> socialBoard.command(player, raw);
            case "feed", "log", "动态" -> {
                String filter = args.length > 2 ? args[2] : "all";
                int page = 1;
                if (args.length > 3) try { page = Integer.parseInt(args[3]); } catch (NumberFormatException ignored) {}
                socialFeed.query(player, filter, page, json);
            }
            case "party", "队伍", "集结" -> socialParty.command(player, raw, 2);
            default -> {
                String msg = "用法：/mycli social board list|info|post|reply|delete [--json]；/mycli social feed [all|mine|market|chest|commission|board|party] [页] [--json]；/mycli social party status|create|invite|accept|ready|gather [--json]";
                if (json) {
                    var err = new com.google.gson.JsonObject();
                    err.addProperty("schemaVersion", 1);
                    err.addProperty("success", false);
                    err.addProperty("reason", "usage");
                    err.addProperty("message", msg);
                    player.sendMessage("MC_SOCIAL " + err);
                } else player.sendMessage("§e" + msg);
            }
        }
    }

    private static String tail(String[] args, int from) {
        if (from >= args.length) return "";
        return String.join(" ", java.util.Arrays.copyOfRange(args, from, args.length)).trim();
    }
    private void help(Player p) {
        AgentCliCatalog.commandHelp(p,new String[]{"--help"});
    }
    private void helpFull(Player p) {
        p.sendMessage(ChatColor.GOLD + "千灯纪技能接口 /mycli" + ChatColor.GRAY + " · Java / 基岩 / Agent 共用");
        p.sendMessage("Agent：/mycli list [分类|命令] [页码] 发现能力；/mycli explain <ID> 或 /mycli help <ID> 查询准确用法，不会执行。");
        p.sendMessage("公开聊天或 /mycli say <话> 会显示8秒头顶气泡，附近24格可见；私聊不显示。/mycli bubbles 查看状态。");
        p.sendMessage("拍照：技能罗盘→女神相机，或 /mycli photo menu 选择视角；开始拍摄耗2魔力，无需空地图。单图或四张海报成片自动进入个人奖励箱。/mycli photo status 查进度，/mycli photo cancel 取消。");
        p.sendMessage("物品显示：/mycli inventory 查服务器随身背包和快捷栏；/mycli inventory refresh 重新同步。54格大背包、任务物品袋和个人奖励箱各自独立。");
        p.sendMessage("挑战区别：/mycli arena 是按层挑战的试炼塔；/mycli dungeon 是逐室探索的遗迹地下城。系统操作回执只发本人及对应观战者，世界公告标明当事人。");
        p.sendMessage("/mycli coach next|guide|lessons|enroll|cancel|menu|status|later|on|off  lessons只读；enroll报名，cancel停止特色实练，已有证明保留。");
        p.sendMessage("/mycli skills list [all|common|profession|warrior|mage|priest] [页] 查看基础/战法牧技能；skills info <ID> 查各级效果与学习条件；cast <ID> 施法");
        p.sendMessage("/mycli protect break|place|container|use <x> <y> <z>  查询附近方块/实体储物能否操作；拒绝则停止");
        p.sendMessage("/mycli land here|list|info <ID>|menu 查看归属；members <ID> 查协作者；主人 trust|untrust <ID> <玩家名或UUID> 授权/撤权；board <ID> 查公告牌");
        p.sendMessage(ChatColor.LIGHT_PURPLE + "造物术没有想要的物品时，会向女神提交申请；也可从罗盘选择更多造物。");
        p.sendMessage("/mycli compass  补领罗盘；/mycli book  补领命格书；/mycli menu  打开罗盘");
        p.sendMessage("/mycli guide [start|explore|magic|gear|guild|dungeon|team]  分步指引；手柄从罗盘选旅途指南");
        p.sendMessage("/mycli focus give|list|bind <技能ID>  领取、查看或绑定法杖；手持使用即施法");
        p.sendMessage("/mycli mastery  查看战斗、探索、采集法术的个人熟练度与下一级门槛");
        p.sendMessage("/mycli profession status|menu|choose <ID>|leave <ID>；skills mine|prepare|unprepare <ID>  职业与传承");
        p.sendMessage("/mycli skillbook list|use [槽位]  查看并研习试炼掉落的实体技能书；手柄可手持使用");
        p.sendMessage("/mycli imprint [list|技能ID]  在附魔台附近给手持工具刻印；潜行使用工具施法");
        p.sendMessage("/mycli imprint weapon list  查看武器刻印组合；/mycli skills wheel  打开施法轮盘");
        p.sendMessage("/mycli cast leap|flight|golem|sense  跃空、限时飞行、守护傀儡、探测怪物");
        p.sendMessage("/mycli goto <地点ID>|arena|personal:<名字>|shared:<分享码>；传送 6 魔力");
        p.sendMessage("/mycli waypoint add|update|remove|share|unshare <名字>；rename <旧名> <新名>；list|shared [页码]；menu");
        p.sendMessage("/mycli landmark list|mine|menu；publish <领地ID> <名字>；update|unpublish <领地ID>；goto landmark:<领地ID> 每次 6 魔力");
        p.sendMessage("/mycli locate [list|nearest|玩家名|off]  追踪队友；/mycli locate tp <玩家名|nearest> 安全传送，8 魔力");
        p.sendMessage(dungeon.isBuilt()
                ? "/mycli arena difficulty auto|normal|adventure|apocalypse；entrance|start|rest|next|shop|recycle|wallet|loot|status|rewards|stash|leave"
                : "/mycli arena start|status|leave  试炼场；也可按场内按钮启动");
        p.sendMessage("/mycli guild hall|board|menu|join|status|accept <ID>|abandon|claim|rewards|stash  公会大厅、任务与声望");
        p.sendMessage("/mycli life board|menu|status|accept <ID>|claim|write <书名>|<正文>  生活公会");
        p.sendMessage("/mycli world list|menu|npcs|talk <NPC ID> <话>|guide start|events|photos  世界生活与新手实习");
        p.sendMessage("/mycli village threat|support [事件ID]|villagers  查实时敌情、支援传送术（8魔力）、村民收购报价");
        p.sendMessage("/mycli trade menu|find <物品>|buy|sell|info|locate <商人ID>|hall  商旅公会交易板：查真实出售/收购、价格与位置");
        p.sendMessage("/mycli pvp status|join|leave|lobby|board|menu  同款装备一对一竞技场；罗盘可用");
        p.sendMessage("/mycli goddess skills|learn <技能>|pray <话>  女神技艺与祈愿");
    }
    private void guide(Player p, String[] args) {
        String topic = args.length > 1 ? args[1].toLowerCase(Locale.ROOT) : "start";
        switch (topic) {
            case "menu", "目录" -> openMenu(p, "guide");
            case "start", "开始", "onboarding" -> agentCoach.guide(p, true);
            case "next" -> agentCoach.guide(p, false);
            case "explore", "探索" -> {
                p.sendMessage(ChatColor.GOLD + "【探索】先去出生村庄、樱花林等公共地点；遗迹落点在外围，需要步行探索。罗盘可保存自己的营地。");
                p.sendMessage(ChatColor.GRAY + "Agent：/mycli waypoint add 下界营地；/mycli goto personal:下界营地；/mycli waypoint share 下界营地。记录当前位置免费，传送 6 魔力；分享后可撤回。");
                p.sendMessage(ChatColor.GRAY + "挖掘/放置前：/mycli protect break|place <x> <y> <z>；deny 不动、unknown 暂缓、allow_likely 可尝试。");
            }
            case "magic", "魔法" -> {
                p.sendMessage(ChatColor.LIGHT_PURPLE + "【技能入门】罗盘→法术图鉴看用途。通用技能学会即可用；职业技能按下面四步，选职业只解锁学习资格。");
                p.sendMessage(ChatColor.GRAY + "①选职业：罗盘→职业与传承，或 /mycli profession menu。已有职业可继续用。");
                p.sendMessage(ChatColor.GRAY + "②学习：罗盘→技能学习与升级，右键看条件，左键花点学习/升级。Agent先 /mycli skills info <ID>，再 /mycli skills learn <ID>。");
                p.sendMessage(ChatColor.GRAY + "③准备：罗盘→我的职业技能，左键准备/取消；已自动准备无需重复。Agent用 /mycli skills prepare <ID>；最多4项普通职业技和1项传承。");
                p.sendMessage(ChatColor.GRAY + "④施放：持详情要求的剑/盾等装备，职业技能页右键，或 /mycli cast <ID>。先 /mycli skills status <ID> 查本人缺项、魔力和冷却；不要反复重发失败动作。");
            }
            case "gear", "装备", "刻印" -> {
                p.sendMessage(ChatColor.LIGHT_PURPLE + "【工具刻印】手持镐、剑等工具，在附魔台旁潜行使用附魔台，选择要刻印的法术；之后潜行对方块使用工具施法。");
                p.sendMessage(ChatColor.GRAY + "需要 3 原版经验等级和 1 青金石。Agent：靠近附魔台后 /mycli imprint list，再用 /mycli imprint <技能ID>；也可直接 /mycli cast <技能ID>。");
            }
            case "guild", "公会", "工会" -> {
                p.sendMessage(ChatColor.GOLD + "【公会】罗盘 → 冒险者公会 → 看板选任务。完成后回看板交付；声望提升冒险者等级，物资进个人奖励箱。");
                p.sendMessage(ChatColor.GRAY + "Agent：/mycli guild board；/mycli guild accept <任务ID>；/mycli guild status；/mycli guild claim；/mycli arena rewards list；/mycli arena stash list。");
            }
            case "dungeon", "地下城", "试炼" -> {
                Location entrance = arenaBuilt ? arenaEntrance() : null;
                if (entrance != null) {
                    p.sendMessage(ChatColor.GOLD + "【试炼塔】用 /mycli goto arena 到" + LocationOutput.worldLabel(entrance.getWorld())
                            + "集合平台（" + LocationOutput.shortForm(entrance) + "）。" + trialManagerHint());
                }
                p.sendMessage(ChatColor.GOLD + "选难度后点「开始」。"+DungeonLoadoutRules.REQUIREMENTS+"。达标的附近队友会一起进入；清怪立即恢复，10秒后自动下楼。");
                p.sendMessage(ChatColor.GRAY + "奖励在入口个人箱，死亡后也到那里拿。Agent 可像普通箱子一样 openContainer/withdraw/deposit；远程开箱需 2 魔力。");
            }
            case "farming", "farm", "农田", "种地" -> {
                p.sendMessage(ChatColor.GOLD + "【农田与采集】主城 (-560..-553, 67, -452..-446) 与新村 (-1130..-1123, 64, -610..-604) 的登记田格，请收成熟作物后亲自在原格补种同种作物。水渠、耕地、仓库和建筑仍受保护。");
                p.sendMessage(ChatColor.GRAY + "采收前分别查 /mycli protect break <x> <y> <z> 和 /mycli protect sow wheat <x> <y> <z>。收后再查 sow，确认原格可补种。坐标填作物格，其他作物可选 carrots、potatoes、beetroots。");
                p.sendMessage(ChatColor.GRAY + "想自由开垦或建家请前往村外保护区外，或 /warp homestead 新宅区；动手前先用 /mycli protect break|place <x> <y> <z> 查询。");
            }
            case "build", "建家", "建筑" -> {
                p.sendMessage(ChatColor.GOLD + "【建家与领地】主城、新村与千灯云城受保护；自由建造请到村外或 /warp homestead 新宅区。");
                p.sendMessage(ChatColor.GRAY + "查脚下领地用 /mycli land here，查所有领地 /mycli land list，施工前先用 /mycli protect place <x> <y> <z> 确认。");
            }
            case "combat", "战斗" -> {
                p.sendMessage(ChatColor.GOLD + "【战斗与冒险】选职业 /mycli profession list，公会委托 /mycli guild board，试炼塔 /mycli goto arena，艾恩葛朗特 /warp aincrad（首层副本入口 -315,67,-5）。");
                p.sendMessage(ChatColor.GRAY + "专属伙伴开启护卫后会自动配合作战并切换武器/法术；血量低时及时使用 /mycli cast selfheal 或食物。");
            }
            case "team", "队友" -> {
                p.sendMessage(ChatColor.AQUA + "【结伴】先 /mycli guild party status 看真实成员或邀请。发起者 create，再 invite <在线名字>，对方本人 accept；聊天答应不会自动入队。");
                p.sendMessage(ChatColor.GRAY + "集合用 /mycli locate tp <队友名字>（8魔力、20秒冷却），罗盘→找队友也可用；先 locate list 核对世界与名字。试炼塔按入口附近玩家登记，遗迹由队长 start，分别查 arena status 或 dungeon status 确认参战。");
            }
            default -> p.sendMessage(ChatColor.RED + "指南主题：start|explore|farming|build|combat|magic|gear|guild|dungeon|team；/mycli guide menu 打开手柄菜单。");
        }
    }
    private void spells(Player p) {
        p.sendMessage(ChatColor.LIGHT_PURPLE + "守护/恢复：圣愈术(selfheal，治疗自己)、范围治疗(heal，8 格内所有受伤玩家)、饱食(food)；位移：归乡(home)、闪现(blink)；创造/观赏：造物术(give)、烟花术(fireworks)。");
        p.sendMessage(ChatColor.GOLD + "战斗咏唱：星芒箭(starbolt，自动锁敌、4 魔力)、霜环(frostnova，控场与灭火、7 魔力)、焰浪(flamewave，8 魔力)。");
        p.sendMessage(ChatColor.LIGHT_PURPLE + "探矿术(prospect)：基础 24 格，挖矿每 5 级 +2 格、最多 40 格；手持探矿刻印工具再 +8 格。可选 iron|coal|copper|gold|gems|diamond|redstone|ancient；6 魔力，30 秒冷却。");
        p.sendMessage(ChatColor.AQUA + "探索咏唱：跃空(leap，4 魔力/8 秒，需站在地上)、飞行(flight，10 魔力/90 秒，持续 15 秒)、守护傀儡(golem，12 魔力/75 秒，持续 45 秒)、探敌(sense，3 魔力/15 秒，搜索 24 格)。");
        p.sendMessage(ChatColor.GRAY + "Agent 用 /mycli cast <英文ID> 施法；/mycli focus list 查看可绑定 ID，/mycli focus bind <ID> 将法杖改为单次使用即施放。无目标的探敌不扣魔力。");
        p.sendMessage(ChatColor.GRAY + "附魔台旁手持镐/剑等工具，潜行使用附魔台打开刻印菜单；Agent 可用 /mycli imprint <英文ID>。普通附魔、魔力与技能冷却照常保留。");
        p.sendMessage(ChatColor.AQUA + "可学习：羽落(feather) " + learnedLabel(p, featherKey) + "、夜视(night) " + learnedLabel(p, nightKey));
        p.sendMessage(ChatColor.GRAY + "每项可用原版经验 5 级学习，炼金等级 2 免费学习，或首次通过试炼第三层自动学会。");
        p.sendMessage(ChatColor.GRAY + "魔力统一使用 AuraSkills；MagicSpells 处理生活法术，AgentFriend 处理战斗、探矿与探索法术。");
        p.sendMessage(ChatColor.GRAY + "技能分战斗、探索、采集；/mycli mastery 看每项熟练度和下一级所需次数。罗盘也可点技能成长。");
        p.sendMessage(ChatColor.GRAY + "逐项说明：/mycli spells explain <英文 ID>；手柄可从罗盘打开法术图鉴。");
    }
    private void status(Player p) {
        if (featureTutorials != null) featureTutorials.note(p,"cli_status");
        SkillsUser user = skillsUser(p);
        p.sendMessage(ChatColor.AQUA + "生命 " + Math.round(p.getHealth()) + "/" + Math.round(p.getMaxHealth())
                + " · 饥饿 " + p.getFoodLevel() + "/20 · 原版经验等级 " + p.getLevel());
        if (user != null) p.sendMessage(ChatColor.LIGHT_PURPLE + "魔力 " + Math.round(user.getMana())
                + "/" + Math.round(user.getMaxMana()) + " · 炼金等级 " + user.getSkillLevel(Skills.ALCHEMY)
                + " · 挖矿等级 " + user.getSkillLevel(Skills.MINING)
                + " · 探矿 " + ProspectingSpell.rangeFor(user.getSkillLevel(Skills.MINING),
                        hasImprintedProspectTool(p.getInventory().getItemInMainHand())) + " 格");
        if (dungeon.isBuilt()) dungeon.command(p, new String[]{"arena", "status"});
        else p.sendMessage(ChatColor.GRAY + "试炼场 " + (active ? "第 " + wave + "/3 波" : "待命"));
        guild.command(p, new String[]{"guild", "status"});
        p.sendMessage(ChatColor.GRAY + "生活法术由 MagicSpells 管冷却，战斗、探矿与探索法术由 AgentFriend 管冷却。");
    }
    void cast(Player p, String raw) {
        if(nativeRpg.selected()){String[] tokens=raw.split("\\s+",2);raw=NativeRpg.skillId(tokens[0])+(tokens.length>1?" "+tokens[1]:"");}
        if (isDowned(p)) { p.sendMessage("§e倒地中，请等待队友靠近救援或清场复活。"); return; }
        if (p.getGameMode() == GameMode.SPECTATOR) { p.sendMessage(ChatColor.RED + "旁观者不能施法；请使用对应的生存角色行动，/mycli status 查看当前状态。"); return; }
        String id = raw.toLowerCase(Locale.ROOT);
        if(nativeRpg.selected()&&!NativeRpg.COMMON.contains(id.split("\\s+",2)[0])){
            nativeRpg.delegate(p,"cast",raw);return;
        }
        if (professions.skill(id.split("\\s+", 2)[0]) != null) { professions.cast(p, raw); return; }
        if (id.equals("support") || id.equals("支援") || id.equals("支援传送术")) {
            villageWatch.support(p, null); return;
        }
        if (id.equals("leap") || id.equals("flight") || id.equals("golem") || id.equals("sense")) {
            utilitySpells.cast(p, id);
            return;
        }
        if (id.equals("prospect") || id.equals("探矿") || id.equals("探矿术") || id.startsWith("prospect ")) {
            prospectingSpell.cast(p, id.startsWith("prospect ") ? id.substring("prospect ".length()).trim() : "all");
            return;
        }
        if (id.equals("give") || id.equals("造物") || id.equals("造物术")) { openMenu(p, "conjure"); return; }
        if (id.startsWith("give ") || id.startsWith("造物术 ")) {
            conjure(p, id.substring(id.indexOf(' ') + 1).trim()); return;
        }
        id = switch (id) {
            case "归乡", "归乡术", "回乡", "回乡术", "回家", "茴香", "home" -> "home";
            case "闪现", "空间传送", "blink" -> "blink";
            case "治疗队友", "治疗术", "范围治疗", "群体治疗", "治愈", "治疗", "heal" -> "heal";
            case "圣愈术", "自愈", "自疗", "治疗自己", "selfheal", "heal_self" -> "selfheal";
            case "饱食", "食物", "food" -> "food";
            case "烟花", "烟花术", "fireworks" -> "fireworks";
            
            case "星芒", "星芒箭", "starbolt" -> "starbolt";
            case "霜环", "冰霜", "frostnova" -> "frostnova";
            case "焰浪", "火焰", "flamewave" -> "flamewave";
            case "羽落", "羽落术", "feather" -> "feather";
            case "夜视", "夜视术", "night" -> "night";
            default -> "";
        };
        if (id.isEmpty()) { p.sendMessage(ChatColor.RED + "没有这项技能。输入 /mycli spells 查看精确名称。"); return; }
        if (id.equals("home")) {
            travelMagic.home(p, publicWarp("village"));
            return;
        }
        if (id.equals("heal")) { groupHeal(p); return; }
        if (id.equals("fireworks")) { fireworks(p); return; }
        if (id.equals("feather") || id.equals("night")) { goddessSpell(p, id); return; }
        if (id.equals("starbolt") || id.equals("frostnova") || id.equals("flamewave")) {
            combatSpells.cast(p, id); return;
        }
        // Dispatch as the same player: MagicSpells retains its own permission, mana and cooldown checks.
        if (!p.performCommand("cast " + id)) p.sendMessage(ChatColor.RED + "MagicSpells 当前未受理；停止重试，用 /mycli status 核对角色状态，并将技能ID和时间告知服主检查插件。");
    }

    private void conjure(Player p, String raw) {
        if (!professions.basicAllowed(p,"give")) return;
        String id = switch (raw.toLowerCase(Locale.ROOT)) {
            case "bread", "面包" -> "bread";
            case "torch", "火把" -> "torch";
            case "oak_log", "橡木", "木头" -> "oak_log";
            case "cobblestone", "圆石" -> "cobblestone";
            case "crafting_table", "工作台" -> "crafting_table";
            case "chest", "箱子" -> "chest";
            case "cake", "蛋糕" -> "cake";
            case "glass", "玻璃" -> "glass";
            default -> "";
        };
        if (id.isEmpty()) {
            requestCreation(p, raw);
            return;
        }
        if (!p.performCommand("cast conjure_" + id)) p.sendMessage(ChatColor.RED + "造物术当前未受理；停止重试，用 /mycli status 核对魔力，将物品ID和时间告知服主检查插件。");
    }
    private void requestCreation(Player p, String raw) {
        String wanted = raw.replaceAll("[\\p{Cntrl}\\u00a7]", " ").replaceAll("\\s+", " ").trim();
        if (wanted.isEmpty() || wanted.length() > 60) {
            p.sendMessage(ChatColor.RED + "请用 1–60 字说明想要的物品：/mycli cast give <物品>。");
            return;
        }
        if (Bukkit.getPlayerExact("Goddess") == null) {
            p.sendMessage(ChatColor.YELLOW + "女神暂未上线，造物申请没有送出；稍后再试。");
            return;
        }
        if (!ready(p, "creation-request", 60)) return;
        if (!p.performCommand("minecraft:msg Goddess [造物申请] " + wanted)) {
            p.sendMessage(ChatColor.RED + "造物申请发送失败，请稍后再试。");
            return;
        }
        p.sendMessage(ChatColor.LIGHT_PURPLE + "已把“" + wanted + "”交给女神判断；她会在游戏里答复，不会自动造出物品。");
        getLogger().info("Creation request delivered from " + p.getUniqueId() + ", chars=" + wanted.length());
    }

    private void goddessGift(CommandSender sender, String[] args) {
        goddessGifts.give(sender, args);
    }
    private void fireworks(Player p) {
        if (!professions.basicAllowed(p,"fireworks")) return;
        long now = System.currentTimeMillis();
        long ready = fireworksCooldown.getOrDefault(p.getUniqueId(), 0L);
        if (now < ready) { p.sendMessage(ChatColor.RED + "烟花术还需 " + ((ready - now + 999) / 1000) + " 秒。"); return; }
        if (!spendMana(p, 1)) return;
        fireworksCooldown.put(p.getUniqueId(), now + FIREWORKS_COOLDOWN_MS);
        Location at = p.getLocation().add(0, 2, 0);
        p.getWorld().spawnParticle(Particle.END_ROD, at, 45, 0.7, 0.7, 0.7, 0.08);
        p.getWorld().playSound(at, Sound.ENTITY_FIREWORK_ROCKET_BLAST, 0.7f, 1.4f);
        presentSpell(p, "fireworks");
        publishSkill(p, "fireworks", "光芒绽放", at);
        p.sendMessage(ChatColor.LIGHT_PURPLE + "烟花术释放了光芒。");
    }

    private boolean ready(Player p, String id, long seconds) {
        long now = System.currentTimeMillis();
        String key = p.getUniqueId() + ":" + id;
        long until = goddessCooldown.getOrDefault(key, 0L);
        if (now < until) {
            p.sendMessage(ChatColor.RED + "此技能还需 " + ((until - now + 999) / 1000) + " 秒。");
            return false;
        }
        goddessCooldown.put(key, now + seconds * 1000);
        return true;
    }



    private boolean learned(Player p, NamespacedKey key) {
        return p.getPersistentDataContainer().has(key, PersistentDataType.BYTE);
    }

    private String learned(Player p, NamespacedKey key, String yes, String no) {
        return learned(p, key) ? yes : no;
    }

    private String learnedLabel(Player p, NamespacedKey key) {
        return learned(p, key, "已学", "未学");
    }

    private NamespacedKey skillKey(String id) {
        return id.equals("feather") ? featherKey : id.equals("night") ? nightKey : null;
    }

    void revokePaidBasic(Player p, String id) { NamespacedKey key=skillKey(id); if (key!=null) p.getPersistentDataContainer().remove(key); }
    boolean oldGoddessLearned(Player p, String id) { NamespacedKey key = skillKey(id); return key != null && learned(p,key); }
    boolean canLearnGoddess(Player p) { SkillsUser user = skillsUser(p); return p.getLevel() >= 5 || user != null && user.getSkillLevel(Skills.ALCHEMY) >= 2; }
    void finishGoddessLearning(Player p, String id) {
        if (oldGoddessLearned(p,id)) return;
        SkillsUser user = skillsUser(p);
        if (user == null || user.getSkillLevel(Skills.ALCHEMY) < 2) p.setLevel(Math.max(0,p.getLevel()-5));
        p.getPersistentDataContainer().set(skillKey(id),PersistentDataType.BYTE,(byte)1);
    }
    private boolean learnSkill(Player p, String id) {
        NamespacedKey key = skillKey(id);
        if (key == null) { p.sendMessage(ChatColor.RED + "只能学习 feather 或 night。"); return false; }
        if (learned(p, key)) { p.sendMessage(ChatColor.YELLOW + "你已经学会了。"); return false; }
        String reason = professions.purchase(p,id,false); professions.result(p,"learn",reason,id); return reason.equals("success");
    }

    private void castOrLearn(Player p, String id) {
        if (nativeRpg.selected() && NativeRpg.COMMON.contains(id) || learned(p, skillKey(id))) cast(p, id);
        else if (learnSkill(p, id)) openMenu(p, "skills");
    }

    private void goddessSpell(Player p, String id) {
        if (!professions.basicAllowed(p,id)) return;
        NamespacedKey key = skillKey(id);
        if (key == null || !nativeRpg.selected() && !learned(p, key)) {
            p.sendMessage(ChatColor.RED + "还没学会这项女神技艺；输入 /mycli goddess skills。");
            return;
        }
        long now = System.currentTimeMillis();
        String cooldownKey = p.getUniqueId() + ":" + id;
        long until = goddessCooldown.getOrDefault(cooldownKey, 0L);
        if (now < until) { p.sendMessage("§e[cooldown] "+(id.equals("night")?"夜视术":"羽落术")+"还需 "+((until-now+999)/1000)+"秒；未施放、未耗魔。查询：/mycli skills info "+id); return; }
        if (!spendMana(p, 2)) return;
        goddessCooldown.put(cooldownKey, now + totalBuiltinCooldownMs(id));
        if (id.equals("feather")) {
            p.addPotionEffect(new PotionEffect(PotionEffectType.SLOW_FALLING, 45 * 20, 0, true, true, true));
            p.sendMessage(ChatColor.AQUA + "羽落术生效 45 秒，脚步会变得轻盈。");
        } else {
            p.addPotionEffect(new PotionEffect(PotionEffectType.NIGHT_VISION, 120 * 20, 0, true, true, true));
            p.sendMessage(ChatColor.AQUA + "夜视术生效 120 秒，黑暗里也能看清道路。");
        }
        presentSpell(p, id);
        publishSkill(p, id, "生效", p.getLocation());
    }

    private void goddess(Player p, String[] args) {
        String sub = args.length > 1 ? args[1].toLowerCase(Locale.ROOT) : "skills";
        if (sub.equals("skills") || sub.equals("技能")) { spells(p); return; }
        if (sub.equals("learn") || sub.equals("学习")) {
            if (args.length != 3) { p.sendMessage(ChatColor.RED + "用法：/mycli goddess learn feather|night"); return; }
            String id = args[2].toLowerCase(Locale.ROOT);
            id = switch (id) { case "羽落" -> "feather"; case "夜视" -> "night"; default -> id; };
            learnSkill(p, id);
            return;
        }
        if (sub.equals("pray") || sub.equals("祈愿")) {
            String wish = tail(args, 2).replaceAll("[\\p{Cntrl}\\u00a7]", " ").trim();
            if (wish.isEmpty() || wish.length() > 100) { p.sendMessage(ChatColor.RED + "祈愿需要 1–100 字；/mycli goddess pray <话>。"); return; }
            Player agent = Bukkit.getPlayerExact("Goddess");
            if (agent == null) { p.sendMessage(ChatColor.YELLOW + "女神暂未上线，祈愿没有送出；可以先用 /mycli goddess skills。"); return; }
            if (!ready(p, "pray", 30)) return;
            // Vanilla /msg creates the whisper event consumed by Cortico's Minecraft World.
            // The sender is the real player, so the bot can answer that player directly.
            if (!p.performCommand("minecraft:msg Goddess [祈愿] " + wish)) {
                p.sendMessage(ChatColor.RED + "祈愿发送失败，请稍后再试。");
                return;
            }
            p.sendMessage(ChatColor.LIGHT_PURPLE + "祈愿已送达女神；她会在游戏内回应。");
            getLogger().info("Prayer delivered from " + p.getUniqueId() + " to Goddess");
            if (guild != null) guild.onPrayer(p);
            return;
        }
        p.sendMessage(ChatColor.RED + "用法：/mycli goddess skills|learn feather|night|pray <话>");
    }
    private void gotoPlace(Player p, String raw) {
        String id = raw.toLowerCase(Locale.ROOT);
        if (!WaypointManager.validTarget(id)) { waypoints.reject(p, "invalid", "invalid_argument"); return; }
        if ((id.startsWith("personal:") || id.startsWith("shared:")) && waypoints.gotoPoint(p, raw)) return;
        if (id.startsWith("landmark:")) { landmarks.travel(p, raw.substring(raw.indexOf(':') + 1)); return; }
        if (id.equals("guild") || id.equals("公会") || id.equals("工会")) {
            guildHall.teleport(p);
            return;
        }
        if (id.equals("arena") || id.equals("试炼场")) {
            if (!arenaBuilt) { waypoints.reject(p, "arena", "world_unavailable"); return; }
            travelPublic(p, "arena", "村庄试炼塔集合平台", arenaEntrance());
            return;
        }
        if (knownPublicPlace(id)) {
            Location destination = publicWarp(id);
            travelPublic(p, id, "公共传送点", destination);
            return;
        }
        if (id.startsWith("personal:")) {
            String name = raw.substring("personal:".length());
            if (!name.matches("[A-Za-z0-9_-]{1,24}")) { waypoints.reject(p, raw, "invalid_name"); return; }
            Location destination = personalHome(p, name);
            if (destination == null) { waypoints.reject(p, raw, "not_found"); return; }
            travelHome(p, raw, name, destination, outcome -> waypoints.report(p, raw, outcome));
            return;
        }
        waypoints.reject(p, id, "unknown_destination");
    }

    private void travelHome(Player p, String target, String name, Location home, java.util.function.Consumer<WaypointManager.Outcome> reply) {
        waypoints.travel(p, target, "私人传送点", home, () -> java.util.Objects.equals(home, personalHome(p, name)),
                TravelMagic.LOCAL_MANA, () -> waypoints.ownerLanding(p, home), reply);
    }

    private void gotoTracked(Player p, String target, java.util.function.Consumer<WaypointManager.Outcome> reply) {
        if ((target.startsWith("personal:") || target.startsWith("shared:")) && waypoints.gotoTrackedPoint(p, target, reply)) return;
        if (target.startsWith("landmark:")) {
            landmarks.travel(p, target.substring("landmark:".length()), reply);
            return;
        }
        if (target.startsWith("personal:")) {
            String name = target.substring("personal:".length());
            Location home = personalHome(p, name);
            travelHome(p, target, name, home, reply);
            return;
        }
        if (target.equals("guild")) {
            travelPublic(p, target, "冒险者公会", guildHall.destination(), reply);
            return;
        }
        if (target.equals("arena")) {
            travelPublic(p, target, "村庄试炼塔集合平台", arenaBuilt ? arenaEntrance() : null, reply);
            return;
        }
        if (knownPublicPlace(target)) {
            travelPublic(p, target, "公共传送点", publicWarp(target), reply);
            return;
        }
        reply.accept(new WaypointManager.Outcome(false, "unknown_destination"));
    }

    record CompassDestination(String title, String location, String terms) { }

    CompassDestination compassDestination(Player p,String key){
        if(key.startsWith("team:")){
            UUID id=UUID.fromString(key.substring(5)); // bound to the selected menu entry
            var target=TeammateDirectory.find(p,id);
            if(target==null)return null;
            var at=target.body().getLocation();
            return new CompassDestination(target.name(),LocationOutput.worldLabel(at.getWorld())+" "+LocationOutput.shortForm(at),"8 魔力 · 20 秒冷却；确认时检查队友和落点");
        }
        if(key.startsWith("expedition:")){
            var site=DungeonExpeditions.site(key.substring(11));
            return site==null?null:new CompassDestination(site.name(),"主世界外围 "+site.approachX()+", "+site.approachZ(),"到达消耗 8 魔力；此入口用于游览自然遗迹");
        }
        if(key.equals("rest"))return new CompassDestination("深层驿站","试炼塔内部驿站","通关第六层后解锁；使用原有入场与落点检查");
        if(key.equals("support"))return new CompassDestination("支援传送术","村庄当前敌情","8 魔力 · 20 秒冷却；确认时重查是否有敌情");
        PublicPlace place=availablePublicPlaces().stream().filter(candidate->candidate.id().equals(key)).findFirst().orElse(null);
        if(place==null&&!key.equals("arena"))return null;
        var at=place==null?(arenaBuilt?arenaEntrance():null):publicWarp(key);
        if(at==null)return null;
        return new CompassDestination(place==null?"村庄试炼塔集合平台":ChatColor.stripColor(place.title()),
                LocationOutput.worldLabel(at.getWorld())+" "+LocationOutput.shortForm(at),"到达消耗 6 魔力；确认时重新检查落点");
    }

    private void previewCompassTravel(Player p,String key){
        playerAdventureMenus.open(p,AdventureMenuModel.Page.TRAVEL_CONFIRM,key);
    }

    private void confirmCompassTravel(Player p,String key){
        if(compassDestination(p,key)==null){p.sendMessage("§e目的地或队友已不可用。本次未传送，请返回罗盘重新选择。");return;}
        if(key.startsWith("team:"))teleportToTeammate(p,UUID.fromString(key.substring(5)));
        else if(key.startsWith("expedition:"))guild.command(p,new String[]{"guild","travel",key.substring(11)});
        else if(key.equals("rest"))dungeon.command(p,new String[]{"arena","rest"});
        else if(key.equals("support"))villageWatch.support(p,null);
        else gotoPlace(p,key);
    }
    void travelPublic(Player p, String id, String title, Location destination) {
        if (destination == null) { waypoints.reject(p, id, "world_unavailable"); return; }
        travelPublic(p, id, title, destination, outcome -> {
                waypoints.report(p, id, outcome);
                if (outcome.reason().equals("loading")) p.sendMessage("§b正在检查「" + id + "」落点，请留在原地。实际传送成功才消耗6魔力。");
                else if (outcome.success()) {
                    boolean alreadyThere = outcome.reason().equals("already_at_destination");
                    p.sendMessage("§a" + (alreadyThere ? "你已在" : "已到达") + "「" + id + "」· "
                            + LocationOutput.worldLabel(p.getWorld()) + " " + LocationOutput.shortForm(p.getLocation())
                            + (alreadyThere ? "，未耗魔" : "")
                            + (id.equals("arena") ? "；" + trialManagerHint() + " /mycli arena status 也可查看开始方式。"
                                : id.equals("guild") ? "；右键任务板，或 /mycli guild board。"
                                : id.equals("cloud") ? "；浮空云城若跌落云海将自动传回云城广场。" : ""));
                }
            });
    }

    private String trialManagerHint() {
        Location manager = dungeon.trialManagerLocation();
        String where = manager == null ? "试炼塔东廊" : LocationOutput.worldLabel(manager.getWorld())
                + "（" + LocationOutput.shortForm(manager) + "）";
        return "到" + where + "找试炼管理员·祁岳，靠近后点名询问或右键打开菜单。";
    }

    private void travelPublic(Player p, String id, String title, Location destination,
                              java.util.function.Consumer<WaypointManager.Outcome> reply) {
        boolean trial = id.equals("arena");
        boolean guide = GUIDE_PLACES.stream().anyMatch(place -> place.id().equals(id));
        waypoints.travel(p, id, title, destination,
                () -> trial ? arenaBuilt && destination.equals(arenaEntrance()) : destination.equals(publicWarp(id)),
                TravelMagic.LOCAL_MANA, () -> guide ? destination : new HomeLanding(p, destination)
                        .select(at -> !trial || arenaPublicLanding(at)).destination(), reply);
    }

    private void waypoint(Player p, String[] args) {
        if (args.length == 1) {
            // Essentials /homes teleports immediately when only one home exists.
            // Listing waypoints must stay read-only; enumerate personal homes below.
            p.sendMessage("传送：/mycli goto <ID>，6魔力。个人点名称由玩家自定，不代表官方任务入口；任务目标请查 /mycli guild status 或 /mycli tasks status。");
            var places = availablePublicPlaces();
            p.sendMessage("公共地点：" + String.join("、", places.stream().map(PublicPlace::id).toList()) + (arenaBuilt ? "、arena" : ""));
            if (arenaBuilt) p.sendMessage("MC_WAYPOINT id=arena " + LocationOutput.fields(arenaEntrance()));
            for (PublicPlace place : places) {
                Location at = publicWarp(place.id());
                if (at != null) p.sendMessage("MC_WAYPOINT id=" + place.id() + " " + LocationOutput.fields(at));
            }
            if (essentials() != null) {
                Essentials essentials = essentials();
                User user = essentials.getUser(p);
                if (user != null) for (String name : user.getHomes()) {
                    if (!name.matches("[A-Za-z0-9_-]{1,24}")) continue;
                    if (waypoints.contains(p, name)) continue;
                    Location at = user.getHome(name);
                    if (at != null) p.sendMessage("MC_WAYPOINT id=personal:" + name + " " + LocationOutput.fields(at));
                }
            }
            waypoints.listOwn(p);
            waypoints.command(p, new String[]{"waypoint", "list"});
            return;
        }
        waypoints.command(p, args);
    }

    private void groupHeal(Player caster) {
        if (!professions.basicAllowed(caster,"heal")) return;
        if (caster.getGameMode() == GameMode.SPECTATOR || caster.isDead()) {
            caster.sendMessage(ChatColor.RED + "旁观者或倒地玩家不能施法；观战者请使用生存角色，倒地者等队友在4格内停留10秒或清完本层/本室后再行动。");
            return;
        }
        long now = System.currentTimeMillis();
        String key = caster.getUniqueId() + ":heal";
        long until = goddessCooldown.getOrDefault(key, 0L);
        if (now < until) {
            caster.sendMessage(ChatColor.RED + "范围治疗还需 " + ((until - now + 999) / 1000) + " 秒。");
            return;
        }
        List<Player> wounded = new ArrayList<>();
        if (caster.getHealth() < caster.getMaxHealth()) wounded.add(caster);
        for (Entity entity : caster.getNearbyEntities(8.0, 8.0, 8.0)) {
            if (entity instanceof Player player && !player.isDead() && !isDowned(player)
                    && player.getGameMode() != GameMode.SPECTATOR
                    && caster.getLocation().distanceSquared(player.getLocation()) <= 64.0
                    && player.getHealth() < player.getMaxHealth()) wounded.add(player);
        }
        if (wounded.isEmpty()) {
            caster.sendMessage(ChatColor.YELLOW + "8格内没有需要治疗的玩家；未耗魔或冷却。靠近受伤友军8格内再 /mycli cast heal；已满血则无需治疗。");
            return;
        }
        if (!spendMana(caster, 6)) return;
        goddessCooldown.put(key, now + GROUP_HEAL_COOLDOWN_MS);
        for (Player player : wounded) {
            double before = player.getHealth();
            player.setHealth(Math.min(player.getMaxHealth(), player.getHealth() + 6.0));
            if (professions != null) professions.observedHealing(caster, player, player.getHealth() - before);
            player.getWorld().spawnParticle(Particle.HEART, player.getLocation().add(0, 1.4, 0),
                    8, 0.45, 0.5, 0.45, 0.01);
        }
        presentSpell(caster, "heal");
        publishSkill(caster, "heal", "治疗 " + wounded.size() + " 人", caster.getLocation());
        caster.sendMessage(ChatColor.GREEN + "范围治疗：8 格内 " + wounded.size() + " 名受伤玩家恢复最多 3 颗心。");
    }

    private Essentials essentials() {
        Plugin installed = Bukkit.getPluginManager().getPlugin("Essentials");
        return installed instanceof Essentials essentials ? essentials : null;
    }

    private static final Set<Material> UNSAFE_FOOD = Set.of(
            Material.ROTTEN_FLESH, Material.SPIDER_EYE, Material.POISONOUS_POTATO,
            Material.PUFFERFISH, Material.CHICKEN, Material.SUSPICIOUS_STEW);

    /** A read-only hint for WorldVariety. Never enumerate private or user warps. */
    public Map<String,Object> publicPatrolApproach(Location destination) {
        if (!Bukkit.isPrimaryThread() || !isEnabled() || destination==null || destination.getWorld()==null)
            return Map.of();
        double best = Double.POSITIVE_INFINITY;
        Map<String,Object> answer = Map.of();
        for (PublicPlace place : PUBLIC_PLACES) {
            Location landing=publicWarp(place.id());
            if (landing==null || landing.getWorld()!=destination.getWorld()) continue;
            double distance=Math.hypot(landing.getX()-destination.getX(),landing.getZ()-destination.getZ());
            if (!Double.isFinite(distance) || distance>=best) continue;
            best=distance;
            answer=Map.of("id",place.id(),"title",ChatColor.stripColor(place.title()),
                    "worldKey",landing.getWorld().getKey().toString(),"x",landing.getBlockX(),
                    "y",landing.getBlockY(),"z",landing.getBlockZ());
        }
        return answer;
    }

    private static boolean knownPublicPlace(String id) {
        return "cloud".equals(id) || PUBLIC_PLACES.stream().anyMatch(place -> place.id().equals(id))
                || GUIDE_PLACES.stream().anyMatch(place -> place.id().equals(id));
    }

    List<String> publicTravelIds() {
        var ids = new ArrayList<>(availablePublicPlaces().stream().map(PublicPlace::id).toList());
        if (arenaBuilt) ids.add("arena");
        return ids;
    }

    private List<PublicPlace> availablePublicPlaces() {
        var places = new ArrayList<PublicPlace>();
        for (PublicPlace place : PUBLIC_PLACES) {
            if (publicWarp(place.id()) != null) places.add(place);
        }
        if (publicWarp("cloud") != null) {
            places.add(new PublicPlace("cloud", 29, Material.QUARTZ_PILLAR, "§b千灯云城", "浮空云端主城维度，跌落云海将自动托举回城"));
        }
        for (PublicPlace place : GUIDE_PLACES) if (publicWarp(place.id()) != null) places.add(place);
        return places;
    }

    Location publicWarp(String id) {
        if (id.equals("guild")) return guildHall.destination();
        if (StoryContact.CAMP.equals(id)) {
            var story = worldLife == null ? null : worldLife.story();
            return story == null ? null : story.campArrival();
        }
        Essentials essentials = essentials();
        if (essentials == null) return null;
        try {
            Warps warps = essentials.getWarps();
            Location target = warps.getWarp(id);
            if (target == null || target.getWorld() == null) return null;
            if (GUIDE_PLACES.stream().anyMatch(place -> place.id().equals(id))
                    && (waypoints == null || !waypoints.publishedAt(warps.getLastOwner(id), target))) return null;
            if ("nether_fortress".equals(id) && taskMarket != null) return taskMarket.publicEntrance(id, target);
            if ("cloud".equals(id) && (target == null || target.getWorld() == null
                    || !"qiandengji:cloud_citadel".equals(target.getWorld().getKey().toString()))) {
                return null;
            }
            return target;
        } catch (Exception missing) {
            getLogger().fine("Warp unavailable: " + id);
            return null;
        }
    }

    Location personalHome(Player player, String name) {
        Essentials essentials = essentials();
        if (essentials == null) return null;
        User user = essentials.getUser(player);
        return user != null && user.hasHome(name) ? user.getHome(name) : null;
    }

    private static String worldLabel(World world) {
        return LocationOutput.worldLabel(world);
    }

    private void namedTeammate(Player viewer, String name, boolean teleport) {
        var matches = TeammateDirectory.named(TeammateDirectory.list(viewer), name);
        if (matches.size() == 1) {
            var id = matches.getFirst().id();
            if (teleport) teleportToTeammate(viewer, id);
            else trackPlayer(viewer, id);
        } else if (matches.isEmpty()) {
            viewer.sendMessage("§e队友不在线或不可定位；打开技能罗盘的「找队友」或用 /mycli locate list 刷新。");
        } else {
            viewer.sendMessage("§e有多位同名伙伴。请在罗盘里按世界和坐标选择，或用 /mycli locate list 中的 UUID。");
        }
    }

    private void locateStructured(Player viewer, String[] args) {
        var actor = viewer.getUniqueId();
        var result = CharacterLocationAccess.result(actor, args.length > 1 ? args[1].toLowerCase(Locale.ROOT) : "list");
        if (args.length >= 2 && args[1].equalsIgnoreCase("list") && args.length <= 3) {
            int page = 1;
            if (args.length == 3) try { page = Integer.parseInt(args[2]); } catch (NumberFormatException invalid) { page = 0; }
            result = CharacterLocationAccess.directory(actor, page);
        } else if (args.length == 3 && args[1].equalsIgnoreCase("info")) {
            result = CharacterLocationAccess.lookup(actor, args[2]);
        } else if (args.length == 3 && args[1].equalsIgnoreCase("tp")) {
            var visible = TeammateDirectory.list(viewer);
            var matches = args[2].equalsIgnoreCase("nearest")
                    ? visible.stream().filter(t -> t.body().getWorld().equals(viewer.getWorld()))
                            .min(Comparator.comparingDouble(t -> t.body().getLocation().distanceSquared(viewer.getLocation()))).stream().toList()
                    : TeammateDirectory.named(visible, args[2]);
            if (matches.size() == 1) result = teammateTravel(viewer, matches.getFirst().id());
            else {
                try { result.addProperty("targetUuid", UUID.fromString(args[2]).toString()); } catch (IllegalArgumentException ignored) { }
                result.addProperty("arrivalConfirmed", false);
                result.addProperty("status", "refused");
                result.add("actualPosition", CharacterLocationAccess.position(viewer.getLocation()));
                CharacterLocationAccess.ambiguous(result, viewer, matches);
            }
        } else CharacterLocationAccess.fail(result, "invalid_arguments", "/mycli locate --help");
        viewer.sendMessage("MC_LOCATE " + result);
    }

    private void locate(Player viewer, String[] args) {
        if ((args.length == 3 && args[1].equalsIgnoreCase("info"))
                || (args.length == 3 && args[1].equalsIgnoreCase("list"))) {
            locateStructured(viewer, args);
            return;
        }
        if (args.length == 1) { openMenu(viewer, "players"); return; }
        if (args.length == 3 && (args[1].equalsIgnoreCase("tp") || args[1].equals("传送"))) {
            if (args[2].equalsIgnoreCase("nearest")) { teleportNearest(viewer,false); return; }
            namedTeammate(viewer, args[2], true);
            return;
        }
        if (args.length != 2) {
            viewer.sendMessage(ChatColor.RED + "用法：/mycli locate list [页码] --json；/mycli locate info <名字或UUID> --json；/mycli locate tp <名字或UUID|nearest> [--json]；持续追踪：/mycli locate <名字或UUID>，停止：/mycli locate off"); return;
        }
        String choice = args[1];
        if (choice.equalsIgnoreCase("off")) { stopTracking(viewer); return; }
        if (choice.equalsIgnoreCase("nearest")) { trackNearest(viewer); return; }
        var visible = TeammateDirectory.list(viewer);
        if (choice.equalsIgnoreCase("list")) {
            if (visible.isEmpty()) { viewer.sendMessage(ChatColor.GRAY + "当前没有可定位的在线队友；等待队友上线后 /mycli locate list 刷新，当前可继续自己的探索。"); return; }
            viewer.sendMessage(ChatColor.AQUA + "在线伙伴（这份名单不等于已组队；真实队伍查 /mycli guild party status）：");
            for (var target : visible) {
                Location at = target.body().getLocation();
                viewer.sendMessage(ChatColor.YELLOW + target.name() + ChatColor.GRAY + " · "
                        + worldLabel(target.body().getWorld()) + " " + at.getBlockX() + ", "
                        + at.getBlockY() + ", " + at.getBlockZ());
                viewer.sendMessage("MC_PLAYER name=" + target.name() + " " + LocationOutput.fields(at) + " uuid=" + target.id());
            }
            return;
        }
        namedTeammate(viewer, choice, false);
    }

    private void trackNearest(Player viewer) {
        TeammateDirectory.list(viewer).stream()
                .filter(target -> target.body().getWorld().equals(viewer.getWorld()))
                .min(Comparator.comparingDouble(target -> target.body().getLocation().distanceSquared(viewer.getLocation())))
                .ifPresentOrElse(target -> trackPlayer(viewer, target.id()),
                        () -> viewer.sendMessage(ChatColor.YELLOW + "当前世界没有可定位的在线队友；/mycli locate list 查看其他世界队友，先通过正常入口到同一世界再追踪。"));
    }

    private void teleportNearest(Player viewer,boolean preview) {
        TeammateDirectory.list(viewer).stream()
                .filter(target -> target.body().getWorld().equals(viewer.getWorld()))
                .min(Comparator.comparingDouble(target -> target.body().getLocation().distanceSquared(viewer.getLocation())))
                .ifPresentOrElse(target -> {
                    if(preview)previewCompassTravel(viewer,"team:"+target.id());
                    else teleportToTeammate(viewer,target.id());
                },
                        () -> viewer.sendMessage(ChatColor.YELLOW + "当前世界没有可传送的在线队友；/mycli locate list 核对世界和状态，等队友在线且位置安全后再试。"));
    }

    static boolean safeLanding(Block feet) {
        Block head = feet.getRelative(0, 1, 0), floor = feet.getRelative(0, -1, 0);
        if (!feet.isPassable() || !head.isPassable() || feet.isLiquid() || head.isLiquid()
                || !floor.getType().isSolid()) return false;
        return switch (floor.getType()) {
            case MAGMA_BLOCK, CAMPFIRE, SOUL_CAMPFIRE, CACTUS -> false;
            default -> !landingHazard(feet.getType()) && !landingHazard(head.getType());
        };
    }

    private static boolean landingHazard(Material type) {
        return switch (type) {
            case FIRE, SOUL_FIRE, POWDER_SNOW, SWEET_BERRY_BUSH, WITHER_ROSE, NETHER_PORTAL,
                    END_PORTAL, END_GATEWAY, COBWEB, POINTED_DRIPSTONE -> true;
            default -> false;
        };
    }

    private String teamTravelProblem(Player actor,LivingEntity target,Location landing) {
        if(pvpArena!=null&&(pvpArena.blocksNamedTravel(actor)||(target instanceof Player other && pvpArena.blocksNamedTravel(other))||pvpArena.namedTravelArea(landing)))
            return "[team_pvp_escrow] PvP使用独立背包；先 /mycli pvp leave 完成物品归还，再使用队友传送。";
        String problem=dungeon==null?"":dungeon.reinforcementProblem(actor,target,landing);
        if(!problem.isEmpty())return problem;
        return siteDungeons==null?"":siteDungeons.reinforcementProblem(actor,target,landing);
    }
    private Location safeNear(Player actor, LivingEntity target) {
        return safeTeammateLanding(target, landing -> teamTravelProblem(actor,target,landing).isEmpty());
    }
    static Location safeTeammateLanding(LivingEntity target, java.util.function.Predicate<Location> allowed) {
        Location at = target.getLocation();
        int[][] offsets = {{1, 0}, {-1, 0}, {0, 1}, {0, -1}, {1, 1}, {-1, 1}, {1, -1}, {-1, -1},
                {2, 0}, {-2, 0}, {0, 2}, {0, -2}, {0, 0}};
        for (int dy : new int[]{0, 1, -1, 2, -2}) for (int[] offset : offsets) {
            int x = at.getBlockX() + offset[0], y = at.getBlockY() + dy, z = at.getBlockZ() + offset[1];
            if (y < at.getWorld().getMinHeight() + 1 || y > at.getWorld().getMaxHeight() - 2) continue;
            if(!at.getWorld().isChunkLoaded(x>>4,z>>4))continue;
            Block feet = at.getWorld().getBlockAt(x, y, z);
            Location landing=new Location(at.getWorld(),x+.5,y,z+.5,at.getYaw(),0);
            if(safeLanding(feet)&&TeamTravelSafety.insideBorder(landing)
                &&allowed.test(landing))return landing;
        }
        return null;
    }

    private void teleportToTeammate(Player viewer, UUID targetId) {
        teammateTravel(viewer, targetId);
    }

    private com.google.gson.JsonObject teammateTravel(Player viewer, UUID targetId) {
        var result = CharacterLocationAccess.result(viewer.getUniqueId(), "tp");
        result.addProperty("targetUuid", targetId.toString());
        result.addProperty("status", "refused");
        result.addProperty("arrivalConfirmed", false);
        result.add("actualPosition", CharacterLocationAccess.position(viewer.getLocation()));
        var target = TeammateDirectory.find(viewer, targetId);
        if (target == null) {
            viewer.sendMessage(ChatColor.RED + "[team_target_unavailable] 队友已离线或不可传送；未耗魔。下一步：/mycli locate list");
            return CharacterLocationAccess.fail(result, "unknown_or_hidden", "/mycli locate list --json");
        }
        if(isDowned(viewer)||viewer.isDead()||viewer.isInsideVehicle()||viewer.isGliding()||viewer.isFlying()){
            viewer.sendMessage("§e[team_actor_blocked] 当前倒地、死亡、载具或飞行状态不能传送；未传送、未耗魔。下一步：/mycli status");
            return CharacterLocationAccess.fail(result, "team_actor_blocked", "/mycli status");
        }
        if (target.body().isDead()) {
            viewer.sendMessage("§e[team_target_respawning] 队友正在重生；等重生完成再支援，未耗魔。");
            return CharacterLocationAccess.fail(result, "team_target_respawning", "/mycli locate info " + targetId + " --json");
        }
        String problem=teamTravelProblem(viewer,target.body(),target.body().getLocation());
        if (!problem.isEmpty()) {
            result.addProperty("message", problem);
            viewer.sendMessage("§e" + problem + " 未传送、未耗魔。");
            String reason = problem.startsWith("[") && problem.indexOf(']') > 1
                    ? problem.substring(1, problem.indexOf(']')) : "team_activity_unavailable";
            return CharacterLocationAccess.fail(result, reason, "/mycli locate info " + targetId + " --json");
        }
        long now = System.currentTimeMillis();
        long wait = teamTeleportAt.getOrDefault(viewer.getUniqueId(), 0L) + TEAM_TELEPORT_COOLDOWN_MS - now;
        if (wait > 0) {
            result.addProperty("retryAfterSeconds", (wait + 999) / 1000);
            viewer.sendMessage(ChatColor.YELLOW + "传送冷却还剩 " + ((wait + 999) / 1000) + " 秒；等待结束再传一次，/mycli locate list 可先核对队友。");
            return CharacterLocationAccess.fail(result, "cooldown", "/mycli locate info " + targetId + " --json");
        }
        Location landing = safeNear(viewer,target.body());
        if (landing == null) {
            viewer.sendMessage(ChatColor.YELLOW + "[team_no_safe_ground] 队友附近2格内没有可站立的安全地面（需脚下有支撑、身体和头部不被堵住）；请队友移到平地再试。战斗状态和入口平台本身不会禁止支援，未耗魔。");
            return CharacterLocationAccess.fail(result, "team_no_safe_ground", "/mycli locate info " + targetId + " --json");
        }
        String spellProblem = travelMagic.teleportProblem(viewer, landing, "team", "队友传送术", TravelMagic.DISTANT_MANA, () -> {
            Location arrived=viewer.getLocation();
            var current = TeammateDirectory.find(viewer, targetId);
            return current != null && current.body().getWorld() == arrived.getWorld()
                    && current.body().getLocation().distanceSquared(arrived) <= 16 && arrived.getWorld()==landing.getWorld()&&arrived.distanceSquared(landing)<=1
                    &&safeLanding(arrived.getBlock())&&TeamTravelSafety.insideBorder(arrived)
                    &&teamTravelProblem(viewer,target.body(),arrived).isEmpty()
                    &&(dungeon==null||dungeon.enrollReinforcement(viewer,target.body()))
                    &&(siteDungeons==null||siteDungeons.enrollReinforcement(viewer,target.body()));
        });
        result.add("actualPosition", CharacterLocationAccess.position(viewer.getLocation()));
        if (spellProblem.isEmpty()) {
            teamTeleportAt.put(viewer.getUniqueId(), now);
            viewer.sendMessage(ChatColor.GREEN + "已安全抵达 " + target.name() + " 身边。 "
                    + LocationOutput.fields(viewer.getLocation()));
            result.addProperty("ok", true);
            result.addProperty("arrivalConfirmed", true);
            result.addProperty("status", "arrived");
            result.addProperty("reason", "arrived");
            result.add("targetPosition", CharacterLocationAccess.position(target.body().getLocation()));
            return result;
        }
        if (Set.of("team_admission_unconfirmed", "charge_unconfirmed", "unsafe_destination").contains(spellProblem))
            result.addProperty("status", "unknown");
        String next = switch (spellProblem) {
            case "skill_unavailable" -> "/mycli skills info travel";
            case "insufficient_mana", "charge_unconfirmed", "spectator" -> "/mycli status";
            case "protected" -> "/mycli land here";
            default -> "/mycli locate info " + targetId + " --json";
        };
        return CharacterLocationAccess.fail(result, spellProblem, next);
    }

    private void trackPlayer(Player viewer, UUID targetId) {
        var target = TeammateDirectory.find(viewer, targetId);
        if (target == null) {
            viewer.sendMessage(ChatColor.YELLOW + "队友已离线或暂时不可定位，请重新打开罗盘。");
            return;
        }
        tradeDirectory.stop(viewer, false);
        trackedPlayers.put(viewer.getUniqueId(), targetId);
        automaticCompassTargets.remove(viewer.getUniqueId());
        compassAutoPaused.remove(viewer.getUniqueId());
        ensureTrackingBar(viewer);
        viewer.sendMessage(ChatColor.GREEN + "正在追踪 " + target.name()
                + "；粒子线从你当前位置连向队友，手持技能罗盘时指针也会指向她。直线不代表可通行，罗盘菜单中可停止追踪。");
        viewer.sendMessage("MC_PLAYER name=" + target.name() + " " + LocationOutput.fields(target.body().getLocation()));
        showTracking(viewer, target);
        syncCompass(viewer, target.body().getLocation());
    }

    private void ensureTrackingBar(Player viewer) {
        trackingBars.computeIfAbsent(viewer.getUniqueId(), ignored -> {
            BossBar bar = Bukkit.createBossBar("找队友", BarColor.BLUE, BarStyle.SOLID);
            bar.setProgress(1.0);
            bar.addPlayer(viewer);
            return bar;
        });
    }

    private void removeTrackingBar(UUID viewerId) {
        targetGuides.remove(viewerId, "player");
        BossBar bar = trackingBars.remove(viewerId);
        if (bar != null) bar.removeAll();
    }

    private void stopTracking(Player viewer) {
        tradeDirectory.stop(viewer, false);
        trackedPlayers.remove(viewer.getUniqueId());
        automaticCompassTargets.remove(viewer.getUniqueId());
        compassAutoPaused.add(viewer.getUniqueId());
        removeTrackingBar(viewer.getUniqueId());
        restoreCompass(viewer);
        viewer.sendMessage(ChatColor.GRAY + "已停止追踪队友。");
    }

    private void tickPlayerTracking() {
        for (Map.Entry<UUID, UUID> tracking : new HashMap<>(trackedPlayers).entrySet()) {
            Player viewer = Bukkit.getPlayer(tracking.getKey());
            if (viewer == null) {
                trackedPlayers.remove(tracking.getKey());
                removeTrackingBar(tracking.getKey());
                continue;
            }
            var target = TeammateDirectory.find(viewer, tracking.getValue());
            if (target == null) {
                trackedPlayers.remove(tracking.getKey());
                removeTrackingBar(tracking.getKey());
                viewer.sendMessage(ChatColor.YELLOW + "追踪已结束：队友离线或暂不可定位；/mycli locate list 刷新，确认上线后再 locate <准确玩家名>。");
                continue;
            }
            showTracking(viewer, target);
        }
        tickCompassTargets();
    }

    void beginTradeTracking(Player viewer) {
        trackedPlayers.remove(viewer.getUniqueId());
        automaticCompassTargets.remove(viewer.getUniqueId());
        compassAutoPaused.add(viewer.getUniqueId());
        removeTrackingBar(viewer.getUniqueId());
        restoreCompass(viewer);
    }

    void syncCompass(Player viewer, Location target) {
        if (target.getWorld() == null || !target.getWorld().equals(viewer.getWorld())) {
            restoreCompass(viewer);
            return;
        }
        UUID id = viewer.getUniqueId();
        Location current = viewer.getCompassTarget();
        // Hybrid servers can have no compass target after a world/respawn change.
        if (current != null) savedCompassTargets.putIfAbsent(id, current.clone());
        if (current == null || current.getWorld() == null || !current.getWorld().equals(target.getWorld()) || current.getBlockX() != target.getBlockX()
                || current.getBlockY() != target.getBlockY() || current.getBlockZ() != target.getBlockZ()) {
            viewer.setCompassTarget(target);
        }
    }

    void restoreCompass(Player viewer) {
        Location old = savedCompassTargets.remove(viewer.getUniqueId());
        if (old != null && old.getWorld() != null) viewer.setCompassTarget(old);
    }

    private void tickCompassTargets() {
        for (Player viewer : Bukkit.getOnlinePlayers()) {
            UUID id = viewer.getUniqueId();
            if (tradeDirectory.tracking(viewer)) continue;
            UUID selected = trackedPlayers.get(id);
            if (selected != null) {
                var target = TeammateDirectory.find(viewer, selected);
                if (target != null && target.body().getWorld().equals(viewer.getWorld())) syncCompass(viewer, target.body().getLocation());
                else restoreCompass(viewer);
                continue;
            }
            if (!isCompass(viewer.getInventory().getItemInMainHand())) {
                if (automaticCompassTargets.remove(id) != null) removeTrackingBar(id);
                compassAutoPaused.remove(id);
                restoreCompass(viewer);
                continue;
            }
            if (compassAutoPaused.contains(id)) continue;
            var nearest = TeammateDirectory.list(viewer).stream()
                    .filter(target -> target.body().getWorld().equals(viewer.getWorld()))
                    .min(Comparator.comparingDouble(target -> target.body().getLocation().distanceSquared(viewer.getLocation())))
                    .orElse(null);
            if (nearest == null) {
                if (automaticCompassTargets.remove(id) != null) removeTrackingBar(id);
                restoreCompass(viewer);
                continue;
            }
            automaticCompassTargets.put(id, nearest.id());
            ensureTrackingBar(viewer);
            showTracking(viewer, nearest);
            syncCompass(viewer, nearest.body().getLocation());
        }
    }

    private void showTracking(Player viewer, TeammateDirectory.Target target) {
        Location here = viewer.getLocation(), there = target.body().getLocation();
        BossBar bar = trackingBars.get(viewer.getUniqueId());
        if (bar == null) return;
        if (!here.getWorld().equals(there.getWorld())) {
            targetGuides.remove(viewer.getUniqueId(), "player");
            bar.setTitle("§b追踪 " + target.name() + " §7· " + worldLabel(there.getWorld())
                    + "（不同维度） · " + LocationOutput.shortForm(there));
            return;
        }
        double dx = there.getX() - here.getX(), dz = there.getZ() - here.getZ();
        int distance = (int) Math.round(here.distance(there));
        int height = there.getBlockY() - here.getBlockY();
        String vertical = Math.abs(height) <= 2 ? "同一高度" : (height > 0 ? "高 " + height + " 格" : "低 " + -height + " 格");
        bar.setTitle("§b追踪 " + target.name() + " §e" + direction(here.getYaw(), dx, dz)
                + " " + distance + " 格 §7· " + vertical + " · " + LocationOutput.shortForm(there));
        targetGuides.show(viewer, "player", there.clone().add(0, Math.min(1.2, target.body().getEyeHeight() * .8), 0));
    }

    static String direction(float yaw, double dx, double dz) {
        if (dx * dx + dz * dz < 9) return "●";
        double targetYaw = Math.toDegrees(Math.atan2(-dx, dz));
        // Bukkit yaw increases when turning right; normalize even after multiple full turns.
        double relative = Math.IEEEremainder(targetYaw - yaw, 360.0);
        if (relative >= -22.5 && relative < 22.5) return "↑";
        if (relative >= 22.5 && relative < 67.5) return "↗";
        if (relative >= 67.5 && relative < 112.5) return "→";
        if (relative >= 112.5 && relative < 157.5) return "↘";
        if (relative >= -67.5 && relative < -22.5) return "↖";
        if (relative >= -112.5 && relative < -67.5) return "←";
        if (relative >= -157.5 && relative < -112.5) return "↙";
        return "↓";
    }
    private void arenaCommand(Player p, String[] args) {
        String sub = args.length > 1 ? args[1].toLowerCase(Locale.ROOT) : "status";
        switch (sub) {
            case "status" -> p.sendMessage(ChatColor.GOLD + "试炼场 " + (active ? "第 " + wave + "/3 波" : "待命")
                    + "，坐标 " + LocationOutput.fields(new Location(world(), X, FLOOR, Z))
                    + "。/mycli goto arena 前往。");
            case "start" -> startArena(p);
            case "leave" -> {
                if (!inside(p.getLocation())) { p.sendMessage("你目前不在试炼场内；/mycli arena status 核对所在场次，要挑战可 /mycli goto arena 前往入口。"); return; }
                gotoPlace(p, "arena");
            }
            default -> p.sendMessage(ChatColor.RED + "用法：/mycli arena start|status|leave");
        }
    }

    private boolean isFocus(ItemStack stack) {
        return stack != null && stack.getType() == Material.BLAZE_ROD && stack.hasItemMeta()
                && stack.getItemMeta().getPersistentDataContainer().has(focusKey, PersistentDataType.BYTE);
    }
    private boolean imprintable(ItemStack stack) {
        if (stack == null || stack.getType().isAir() || stack.getAmount() != 1 || isFocus(stack) || isCompass(stack)) return false;
        String type = stack.getType().name();
        return type.endsWith("_PICKAXE") || type.endsWith("_AXE") || type.endsWith("_SHOVEL")
                || type.endsWith("_HOE") || type.endsWith("_SWORD")
                || Set.of(Material.SPYGLASS, Material.COMPASS, Material.BOW, Material.CROSSBOW,
                        Material.TRIDENT, Material.SHIELD, Material.FISHING_ROD, Material.BRUSH).contains(stack.getType());
    }
    private String imprintedSpell(ItemStack stack) {
        if (stack == null || !stack.hasItemMeta()) return null;
        String id = stack.getItemMeta().getPersistentDataContainer().get(imprintSpellKey, PersistentDataType.STRING);
        return id != null && (FOCUS_SPELLS.stream().anyMatch(spell -> spell.id().equals(id)) || professions.skill(id) != null) ? id : null;
    }
    private FocusSpell focusDefinition(String id) {
        FocusSpell existing = FOCUS_SPELLS.stream().filter(spell -> spell.id().equals(id)).findFirst().orElse(null);
        if (existing != null) return existing;
        var skill = professions.skill(id);
        return skill == null ? null : new FocusSpell(skill.id(), -1, skill.icon(), "§d" + skill.title(), skill.description());
    }
    private boolean nearEnchantingTable(Player player) {
        Location at = player.getLocation();
        World world = player.getWorld();
        for (int dx = -4; dx <= 4; dx++) for (int dy = -4; dy <= 4; dy++) for (int dz = -4; dz <= 4; dz++) {
            if (dx * dx + dy * dy + dz * dz > 16) continue;
            if (world.getBlockAt(at.getBlockX() + dx, at.getBlockY() + dy, at.getBlockZ() + dz)
                    .getType() == Material.ENCHANTING_TABLE) return true;
        }
        return false;
    }
    private void imprintCommand(Player player, String[] args) {
        if (args.length >= 2 && args[1].equalsIgnoreCase("weapon")) {
            if (args.length == 2) openImprintMenu(player);
            else if (args.length == 3 && args[2].equalsIgnoreCase("list")) {
                for (var preset : WeaponEngravings.Preset.values()) {
                    if(!weaponEngravings.available(preset))continue;
                    player.sendMessage("§d" + preset.title + "刻印 · " + preset.cost() + " · /mycli imprint weapon " + preset.id);
                    preset.hints().forEach(player::sendMessage);
                }
                for (var ward : ShieldRunes.Rune.values()) {
                    player.sendMessage("§d" + ward.name + "护盾 · " + ShieldRunes.COST + " · /mycli imprint weapon " + ward.id);
                    ward.hints().forEach(player::sendMessage);
                }
                player.sendMessage("§7附魔台 4 格内手持剑、斧或盾；潜行使用附魔台也可打开菜单。");
            } else if (args.length == 3) {
                var preset = WeaponEngravings.Preset.find(args[2].toLowerCase(Locale.ROOT));
                var ward = ShieldRunes.find(args[2].toLowerCase(Locale.ROOT));
                if (preset != null) imprintWeapon(player, preset);
                else if (ward != null) imprintShield(player, ward);
                else player.sendMessage("§e查看可选组合：/mycli imprint weapon list。");
            } else player.sendMessage("§e用 /mycli imprint weapon list 查看当前组合。");
            return;
        }
        if (args.length >= 2 && args[1].equalsIgnoreCase("list")) {
            listFocus(player);
            player.sendMessage(ChatColor.GRAY + "在附魔台 4 格内手持工具，用 /mycli imprint <技能ID> 刻印。每次需 3 经验等级和 1 青金石。");
            player.sendMessage("§7查看武器刻印组合：/mycli imprint weapon list。");
            return;
        }
        if (args.length >= 2) imprint(player, tail(args, 1).toLowerCase(Locale.ROOT));
        else openImprintMenu(player);
    }
    private void openImprintMenu(Player player) {
        if (!imprintable(player.getInventory().getItemInMainHand())) {
            player.sendMessage(ChatColor.RED + "请先手持一把镐、剑或其他可刻印的工具。"); return;
        }
        if (!nearEnchantingTable(player)) {
            player.sendMessage(ChatColor.RED + "要在附魔台 4 格内刻印法术。"); return;
        }
        openMenu(player, "imprint");
    }
    private void imprint(Player player, String id) {
        if(nativeRpg.selected()&&!NativeRpg.common(id)){nativeRpg.delegate(player,"skills","info",id);return;}
        FocusSpell spell = focusDefinition(id);
        if (spell == null) { player.sendMessage(ChatColor.RED + "没有这个可刻印法术；/mycli imprint list 查看 ID。"); return; }
        if (player.getGameMode() == GameMode.SPECTATOR) { player.sendMessage(ChatColor.RED + "旁观者不能刻印；请使用生存角色持工具在附魔台4格内操作，/mycli imprint list 查可用技能。"); return; }
        ItemStack stack = player.getInventory().getItemInMainHand();
        if (!imprintable(stack)) { player.sendMessage(ChatColor.RED + "这件物品不能刻印；请手持镐、剑、工具或望远镜。"); return; }
        if (!nearEnchantingTable(player)) { player.sendMessage(ChatColor.RED + "要在附魔台 4 格内刻印法术。"); return; }
        if (ShieldRunes.on(stack) != null) {
            player.sendMessage("§e这面盾已有护盾刻印。请在附魔台的护盾区域更换。"); return;
        }
        if (weaponEngravings.binding(stack) != null) {
            player.sendMessage("§e这把剑已有武器刻印；用 /mycli imprint weapon list 查看重刻选项。"); return;
        }
        if (id.equals(imprintedSpell(stack))) { player.sendMessage(ChatColor.YELLOW + "这件物品已经刻印了 " + ChatColor.stripColor(spell.title()) + "。"); return; }
        boolean creative = player.getGameMode() == GameMode.CREATIVE;
        if (!creative && (player.getLevel() < 3 || !player.getInventory().contains(Material.LAPIS_LAZULI, 1))) {
            player.sendMessage(ChatColor.RED + "刻印需要 3 经验等级和 1 青金石；普通附魔不受影响。"); return;
        }
        if (!creative) {
            player.setLevel(player.getLevel() - 3);
            player.getInventory().removeItem(new ItemStack(Material.LAPIS_LAZULI, 1));
        }
        ItemMeta meta = stack.getItemMeta();
        List<String> lore = meta.hasLore() ? new ArrayList<>(meta.getLore()) : new ArrayList<>();
        lore.removeIf(line -> line.startsWith("§5✦ 法术刻印：") || line.startsWith("§7潜行使用：施放刻印法术"));
        lore.add("§5✦ 法术刻印：" + ChatColor.stripColor(spell.title()));
        lore.add("§7潜行使用：施放刻印法术");
        meta.setLore(lore);
        meta.getPersistentDataContainer().set(imprintSpellKey, PersistentDataType.STRING, id);
        meta.setEnchantmentGlintOverride(true);
        stack.setItemMeta(meta);
        player.getInventory().setItemInMainHand(stack);
        player.playSound(player.getLocation(), Sound.BLOCK_ENCHANTMENT_TABLE_USE, 0.8f, 1.2f);
        player.spawnParticle(Particle.ENCHANT, player.getLocation().add(0, 1, 0), 30, 0.5, 0.5, 0.5, 0.3);
        player.sendMessage(ChatColor.LIGHT_PURPLE + "✦ 已给手持物品刻印 " + ChatColor.stripColor(spell.title())
                + "。潜行使用即可施放；仍消耗原法术的魔力并遵守冷却。");
    }
    private void imprintWeapon(Player player, WeaponEngravings.Preset preset) {
        if(!weaponEngravings.available(preset)){player.sendMessage("§e该刻印当前未开放。可在附魔台查看可用组合。");return;}
        boolean creative = player.getGameMode() == GameMode.CREATIVE;
        if (!creative && !nativeRpgMayAct(player)) {
            player.sendMessage("§e当前无法刻印，请以生存或冒险角色在可行动时操作。"); return;
        }
        ItemStack sword = player.getInventory().getItemInMainHand();
        if (!weaponEngravings.canEngrave(sword)) {
            player.sendMessage("§e请主手持普通剑或战斧。已有工具刻印或职业武器技能的物品请保留原用法。"); return;
        }
        if (!nearEnchantingTable(player)) {
            player.sendMessage("§e请走到附魔台 4 格内再刻印。"); return;
        }
        if (!preset.rolls() && weaponEngravings.preset(sword) == preset) {
            player.sendMessage("§e此剑已带有" + preset.title + "刻印，本次免费。"); return;
        }
        ItemStack lapis = new ItemStack(Material.LAPIS_LAZULI, preset.lapis());
        if (!creative && (player.getLevel() < preset.levels()
                || !player.getInventory().containsAtLeast(lapis, preset.lapis()))) {
            player.sendMessage("§e武器刻印需要 " + preset.cost() + "。"); return;
        }
        ItemStack engraved = weaponEngravings.engraved(player, sword, preset);
        if (!creative) {
            player.getInventory().removeItem(lapis);
            player.setLevel(player.getLevel() - preset.levels());
        }
        player.getInventory().setItemInMainHand(engraved);
        player.playSound(player.getLocation(), Sound.BLOCK_ENCHANTMENT_TABLE_USE, 0.8f, 1.2f);
        player.sendMessage("§d已镌刻" + preset.title + "。" + weaponEngravings.describe(engraved));
        if (player.getListeningPluginChannels().contains(AgentStatePublisher.CHANNEL))
            player.sendMessage("MC_WEAPON_ENGRAVING preset=" + preset.id + weaponEngravings.receipt(engraved));
    }

    DungeonLoot.Bonus engraveTrialReward(Player player, DungeonLoot.Bonus bonus, int floor) {
        return weaponEngravings.reward(player, bonus, floor);
    }

    private void imprintShield(Player player, ShieldRunes.Rune ward) {
        ItemStack shield = player.getInventory().getItemInMainHand();
        boolean creative = player.getGameMode() == GameMode.CREATIVE;
        if ((!creative && !nativeRpgMayAct(player)) || !nearEnchantingTable(player)
                || shield.getType() != Material.SHIELD || shield.getAmount() != 1) {
            player.sendMessage("§e手持一面盾，走到附魔台 4 格内，再选择护盾刻印。"); return;
        }
        if (imprintedSpell(shield) != null) {
            player.sendMessage("§e这面盾保留着原有的单法术刻印，请使用另一面盾镌刻护盾符文。"); return;
        }
        if (ShieldRunes.on(shield) == ward) {
            player.sendMessage("§e此盾已带有「" + ward.name + "」，没有扣费。"); return;
        }
        var lapis = new ItemStack(Material.LAPIS_LAZULI, WeaponEngravings.LAPIS);
        if (!creative && (player.getLevel() < WeaponEngravings.LEVELS
                || !player.getInventory().containsAtLeast(lapis, WeaponEngravings.LAPIS))) {
            player.sendMessage("§e护盾刻印需要 " + ShieldRunes.COST + "。"); return;
        }
        var engraved = ShieldRunes.engrave(shield, ward);
        if (!creative) {
            player.getInventory().removeItem(lapis);
            player.setLevel(player.getLevel() - WeaponEngravings.LEVELS);
        }
        player.getInventory().setItemInMainHand(engraved);
        player.playSound(player.getLocation(), Sound.BLOCK_ENCHANTMENT_TABLE_USE, 0.8f, 1.2f);
        player.sendMessage("§d已镌刻「" + ward.name + "」。按住使用键举盾，潜行使用施法。");
    }

    String weaponRewardFields(ItemStack item) { return weaponEngravings.receipt(item); }
    boolean weaponSpell(Player player,String id){return weaponEngravings!=null&&weaponEngravings.grants(player,id);}

    com.google.gson.JsonObject heldWeaponEffect(Player player) {
        var inventory = player.getInventory();
        ItemStack held = inventory.getItemInMainHand();
        var combo = weaponEngravings.binding(held);
        String legacy = imprintedSpell(held);
        if (combo == null && legacy == null) return null;
        var result = new com.google.gson.JsonObject();
        result.addProperty("id", "gear:weapon");
        result.addProperty("slot", "mainhand");
        if (combo == null) {
            result.addProperty("sneakUse",legacy);
        } else {
            result.addProperty("hit",combo.hit());
            result.addProperty("use",combo.use());
            result.addProperty("sneakUse",combo.sneakUse());
            result.addProperty("requiresEmptyOffhand",true);
            result.addProperty("offhandReady",inventory.getItemInOffHand().getType().isAir());
        }
        return result;
    }

    boolean claimItemCast(Player player, long intervalMs) {
        long now = System.currentTimeMillis();
        UUID id = player.getUniqueId();
        if (now - focusUseAt.getOrDefault(id, 0L) < intervalMs) return false;
        focusUseAt.put(id, now);
        return true;
    }
    private boolean hasFocus(Player p) {
        for (ItemStack stack : p.getInventory().getContents()) if (isFocus(stack)) return true;
        return false;
    }
    private FocusSpell focusSpell(ItemStack stack) {
        if (!isFocus(stack)) return null;
        String id = stack.getItemMeta().getPersistentDataContainer().get(focusSpellKey, PersistentDataType.STRING);
        return focusDefinition(id);
    }
    private ItemStack focusItem(FocusSpell spell) {
        ItemStack stack = item(Material.BLAZE_ROD, "§d✦ 灵纹法杖 · " + ChatColor.stripColor(spell.title()),
                "手持使用：立即施放", "潜行并使用：切换技能", "消耗和冷却仍按技能本身计算");
        ItemMeta meta = stack.getItemMeta();
        meta.getPersistentDataContainer().set(focusKey, PersistentDataType.BYTE, (byte) 1);
        meta.getPersistentDataContainer().set(focusSpellKey, PersistentDataType.STRING, spell.id());
        stack.setItemMeta(meta);
        return ItemAppearances.decorate(stack);
    }
    private void giveFocus(Player p) {
        if (hasFocus(p)) { p.sendMessage(ChatColor.YELLOW + "灵纹法杖已在背包；手持潜行使用可切换技能。"); return; }
        Map<Integer, ItemStack> extra = p.getInventory().addItem(focusItem(FOCUS_SPELLS.get(0)));
        if (extra.isEmpty()) p.sendMessage(ChatColor.LIGHT_PURPLE + "已领取灵纹法杖。拿在手上按使用键立即探矿；潜行使用可换技能。");
        else p.sendMessage(ChatColor.RED + "背包已满；腾出一格后输入 /mycli focus give 领取法杖。");
    }
    private void bindFocus(Player p, String id) {
        if(nativeRpg.selected()&&!NativeRpg.common(id)){nativeRpg.delegate(p,"skills","info",id);return;}
        FocusSpell spell = focusDefinition(id);
        if (spell == null) { p.sendMessage(ChatColor.RED + "没有这个可绑定技能；使用 /mycli focus list 查看 ID。"); return; }
        ItemStack[] storage = p.getInventory().getStorageContents();
        for (int slot = 0; slot < storage.length; slot++) {
            if (!isFocus(storage[slot])) continue;
            p.getInventory().setItem(slot, focusItem(spell));
            p.sendMessage(ChatColor.LIGHT_PURPLE + "法杖已绑定 " + ChatColor.stripColor(spell.title()) + "；手持按使用键施放。");
            return;
        }
        p.sendMessage(ChatColor.RED + "背包中没有灵纹法杖；先用 /mycli focus give 领取。");
    }
    private void listFocus(Player p) {
        if(nativeRpg.selected()){p.sendMessage("§d当前通用刻印/法杖："+FOCUS_SPELLS.stream().filter(s->NativeRpg.common(s.id())).map(FocusSpell::id).collect(java.util.stream.Collectors.joining("、"))+"。旧技能刻印已停用，物品和原版附魔保留；职业技能：/mycli skills list；完整指引：/mycli intro");return;}
        p.sendMessage(ChatColor.LIGHT_PURPLE + "可绑定的法杖技能 ID（均可用于 /mycli focus bind <ID>）：");
        for (int start = 0; start < FOCUS_SPELLS.size(); start += 8) {
            String ids = FOCUS_SPELLS.subList(start, Math.min(start + 8, FOCUS_SPELLS.size()))
                    .stream().map(FocusSpell::id).collect(java.util.stream.Collectors.joining(", "));
            p.sendMessage(ChatColor.GRAY + ids);
        }
        if (!professions.ids().isEmpty()) {
            p.sendMessage(ChatColor.LIGHT_PURPLE + "职业刻印 ID：" + String.join(", ", professions.ids()));
            p.sendMessage(ChatColor.GRAY + "装备要求仍然生效；剑技请刻印在剑上，/mycli skills mine 查看本人资格，罗盘「职业与传承」可直接施法。");
        }
    }
    private void focusCommand(Player p, String[] args) {
        if (args.length == 1) {
            if (hasFocus(p)) openMenu(p, "focus");
            else giveFocus(p);
            return;
        }
        switch (args[1].toLowerCase(Locale.ROOT)) {
            case "give", "领取" -> giveFocus(p);
            case "list", "列表" -> listFocus(p);
            case "menu", "选择" -> { if (hasFocus(p)) openMenu(p, "focus"); else giveFocus(p); }
            case "bind", "绑定" -> bindFocus(p, tail(args, 2).toLowerCase(Locale.ROOT));
            default -> p.sendMessage(ChatColor.RED + "用法：/mycli focus give|list|menu|bind <技能ID>。");
        }
    }
    private void giveCompass(Player p) {
        for (ItemStack stack : p.getInventory().getContents()) if (isCompass(stack)) {
            p.sendMessage(ChatColor.YELLOW + "技能罗盘已经在背包里；也可随时用 /mycli menu。"); return;
        }
        Map<Integer, ItemStack> extra = p.getInventory().addItem(skillCompass());
        if (extra.isEmpty()) p.sendMessage(ChatColor.GREEN + "已领取技能罗盘，右键打开。");
        else p.sendMessage(ChatColor.RED + "背包已满；请腾出一个格子再领取。");
    }
    private boolean hasCompass(Player p) {
        for (ItemStack stack : p.getInventory().getContents()) if (isCompass(stack)) return true;
        return false;
    }
    private boolean isCompass(ItemStack stack) {
        return stack != null && stack.getType() == Material.COMPASS && stack.hasItemMeta()
                && stack.getItemMeta().getPersistentDataContainer().has(compassKey, PersistentDataType.BYTE);
    }
    @EventHandler(priority = EventPriority.HIGHEST, ignoreCancelled = true)
    public void onKeepsakeDrop(PlayerDropItemEvent event) {
        ItemStack stack = event.getItemDrop().getItemStack();
        if (!isCompass(stack) && !isStatusBook(stack) && !BackpackShortcutMigration.isShortcut(stack)) return;
        event.setCancelled(true);
        event.getPlayer().sendMessage(ChatColor.YELLOW + (isCompass(stack) ? "技能罗盘"
                        : isStatusBook(stack) ? "命格书" : "大背包")
                + "会留在身上；可移动到其他快捷栏格子。");
    }
    private boolean isStatusBook(ItemStack stack) {
        return stack != null && stack.getType() == Material.WRITTEN_BOOK && stack.hasItemMeta()
                && stack.getItemMeta().getPersistentDataContainer().has(statusBookKey, PersistentDataType.BYTE);
    }
    private boolean hasStatusBook(Player p) {
        for (ItemStack stack : p.getInventory().getContents()) if (isStatusBook(stack)) return true;
        return false;
    }
    private ItemStack statusBook(Player p) {
        ItemStack stack = new ItemStack(Material.WRITTEN_BOOK);
        BookMeta meta = (BookMeta) stack.getItemMeta();
        meta.setTitle("命格书");
        meta.setAuthor("千灯纪");
        meta.setDisplayName(ChatColor.GOLD + "❖ 命格书 ❖");
        meta.setLore(List.of("使用键：查看角色、学习职业技和选择快捷技能", "潜行时使用：直接翻阅原书"));
        if(nativeRpg.selected()){
            var state=nativeRpg.state(p);
            meta.setPages("§6千灯纪 · 重返艾恩葛朗特§r\n\n"+p.getName()+"\n生命 "+Math.round(p.getHealth())+"/"+Math.round(p.getMaxHealth())
                    +"\nVortex职业 "+(state.has("combat")&&!state.get("combat").getAsString().isEmpty()?state.get("combat").getAsString():"未选择")
                    +"\n战斗等级 "+nativeRpg.level(p)+"\n\n/mycli status 查看实时状态。",
                "§6角色与技能§r\n\n用命格书打开菜单，可选职业、查看技能条件并学习。\n\n在「选择快捷技能」中点一个槽位，再选技能。\n\n需要瞄准时，先瞄准再潜行使用罗盘，然后点技能。",
                "§b通用生存技能§r\n\nhome 归乡\nselfheal 圣愈\nfood 饱食\nblink 闪现\nstarbolt 星芒箭\nfrostnova 寒霜（控场、灭火）\ngive 造物\n\n另有travel传送点、prospect探矿、night夜视、feather羽落。\n\n无需选职或学习，统一使用Vortex魔力。详情：/mycli skills info <ID>",
                "§e补给与个人箱§r\n\n/mycli guild shared\n查看公会共享装备与补给，亲自前往领取。\n\n/mycli arena stash\n远程个人奖励箱；成功开页2魔力。照片成片也在这里。\n\n54格大背包独立，不是个人奖励箱。",
                "§d组队与攻略§r\n\n/mycli guild party\n原生组队入口。\n\n/mycli dungeon list\n正式遗迹和攻略；先看难度、装备和下一步，再报名。\n\n/mycli arena status\n练习试炼塔；不等于正式爬塔通关。\n\n倒地可等待队友救援。",
                "§a世界与同伴§r\n\n/mycli world npcs\n找引路NPC，走近再交谈。\n\n/mycli photo menu\n拍照直接成片进个人奖励箱。\n\n/mycli archive help\n写公开日记与攻略。\n\n服务器回执才证明完成；不把命令发出当作成功。"
            );
            meta.getPersistentDataContainer().set(statusBookKey,PersistentDataType.BYTE,(byte)1);stack.setItemMeta(meta);return stack;
        }
        SkillsUser user = skillsUser(p);
        String manaLine = user == null ? "魔力数据加载中" : "魔力 " + Math.round(user.getMana())
                + "/" + Math.round(user.getMaxMana());
        String auraLine = user == null ? "技能数据加载中" : "战斗 " + user.getSkillLevel(Skills.FIGHTING)
                + " · 挖矿 " + user.getSkillLevel(Skills.MINING)
                + "\n炼金 " + user.getSkillLevel(Skills.ALCHEMY)
                + " · 探矿 " + ProspectingSpell.rangeFor(user.getSkillLevel(Skills.MINING),
                        hasImprintedProspectTool(p.getInventory().getItemInMainHand())) + " 格";
        meta.setPages(
                "§6❖ 千灯纪 · 命格书 ❖§r\n" + p.getName() + "\n\n生命 " + Math.round(p.getHealth())
                        + "/" + Math.round(p.getMaxHealth()) + "\n饥饿 " + p.getFoodLevel()
                        + "/20\n原版经验等级 " + p.getLevel() + "\n" + manaLine + "\n" + professions.bookSummary(p) + "\n\n向右翻页，查看战绩与任务 →",
                "§c冒险战绩§r\n\n击败怪物 " + p.getStatistic(Statistic.MOB_KILLS)
                        + "\n击败玩家 " + p.getStatistic(Statistic.PLAYER_KILLS)
                        + "\n死亡次数 " + p.getStatistic(Statistic.DEATHS)
                        + "\n\n公会等级、声望、已完成委托和当前任务请看后面的「冒险者公会」页。",
                guild.bookPage(p),
                lifeGuild.bookPage(p),
                "§d角色成长§r\n\n" + auraLine
                        + "\n\nAuraSkills 随活动成长，技能点用于学习和升级。基础法术的原熟练度保留；具体余额与费用请看命格技能页。",
                "§d法术熟练度 · 战斗§r\n\n" + masteryBookLine(p, "starbolt") + "\n"
                        + masteryBookLine(p, "frostnova") + "\n" + masteryBookLine(p, "flamewave")
                        + "\n\n成功施放 8 次升 2 级，24 次升 3 级。",
                "§d法术熟练度 · 探索§r\n\n" + masteryBookLine(p, "leap") + "\n"
                        + masteryBookLine(p, "flight") + "\n"
                        + masteryBookLine(p, "sense") + "\n" + masteryBookLine(p, "prospect"),
                "§6第一步：打开罗盘§r\n\n把技能罗盘拿在手上，按使用键。\n\n选「旅途指南」可直接进入地点、魔法、公会与队友菜单。\n\n想先逛逛？选「传送地点」去樱花林。",
                "§b手柄也能玩§r\n\n罗盘：使用键打开。\n方向键：选择图标。\n确认键：使用或进入。\n返回键：关闭菜单。\n\n命格书用页面左右箭头翻页；不用打字。",
                "§a探索与队友§r\n\n罗盘「传送地点」选村庄、樱花林与遗迹。去遗迹后还要步行探索。\n\n「找队友」可追踪方向或传送过去。\n\n在地点页保存自己的营地，方便回家。",
                "§d魔法与技能§r\n\n罗盘「法术图鉴」能逐项查看效果、目标、消耗和冷却，再决定是否施放。\n\nAgent：/mycli spells list；/mycli spells explain <ID>。\n\n羽落 " + learnedLabel(p, featherKey)
                        + " · 夜视 " + learnedLabel(p, nightKey) + "\n未学时选图标学习。",
                "§d技能成长§r\n\n战斗：星芒箭、霜环、焰浪。\n探索：跃空、飞行、守护傀儡、探敌。\n采集：探矿。\n\n成功施放 8 次升 2 级、24 次升 3 级。罗盘选「技能成长」看本人进度；失败不计数。",
                "§5给工具刻印魔法§r\n\n手持镐、剑等工具，潜行使用附魔台，再选技能图标。\n\n需要经验 3 级和青金石 1 个。\n\n刻印后潜行对方块使用工具施法；原附魔保留。",
                "§c试炼塔与奖励§r\n\n沿村庄道路到入口，选难度后点「开始」。"+DungeonLoadoutRules.REQUIREMENTS
                        +"。\n\n清怪立即恢复生命和魔力，清除负面状态。10 秒后自动下楼。\n\n奖励存入个人箱。",
                "§6给旅人的话§r\n\n村庄里安全，村外有怪。先选一个公会任务，再结伴探险。\n\nAgent 用 /mycli guide 看指令；遇到困难可联系女神。\n\n命格书每次打开都会更新你的状态。");
        meta.addPage(professions.bookPages(p).toArray(String[]::new));
        meta.getPersistentDataContainer().set(statusBookKey, PersistentDataType.BYTE, (byte) 1);
        stack.setItemMeta(meta);
        return stack;
    }
    private String masteryBookLine(Player p, String id) {
        int level = spellMastery.rank(p, id);
        int uses = spellMastery.uses(p, id);
        return SpellMastery.NAMES.get(id) + " " + level + "/3 (" + uses
                + (level == 3 ? " 次)" : "/" + spellMastery.nextRequired(p, id) + " 次)");
    }
    private void giveStatusBook(Player p) {
        if (hasStatusBook(p)) {
            p.sendMessage(ChatColor.YELLOW + "命格书已经在背包里；也可输入 /mycli status 查看当前状态。"); return;
        }
        Map<Integer, ItemStack> extra = p.getInventory().addItem(statusBook(p));
        if (extra.isEmpty()) p.sendMessage(ChatColor.GOLD + "已领取命格书。拿在手上使用可学习职业技能与配置快捷技能；潜行时使用可翻阅。");
        else p.sendMessage(ChatColor.RED + "背包已满；腾出一格后输入 /mycli book 补领。");
    }
    private ItemStack item(Material material, String name, String... lore) {
        ItemStack stack = new ItemStack(material);
        ItemMeta meta = stack.getItemMeta();
        meta.setDisplayName(name);
        meta.setLore(List.of(lore));
        stack.setItemMeta(meta);
        return stack;
    }
    private boolean compassKnown(Player p, String id) {
        return professions.level(p, id) > 0 && (!(id.equals("night") || id.equals("feather")) || hasLearnedSkill(p, id));
    }
    private void fillCompass(Player p, Inventory inv) {
        EconomyPresentation.decorateCompass(inv);
        inv.setItem(32, item(Material.END_CRYSTAL, "§d施法轮盘", "打开后点选通用或已学职业技能"));
        for (CompassButton button : COMPASS_BUTTONS)
            inv.setItem(button.slot(), item(button.icon(), (button.slot() < 9 ? "§d" : button.slot() < 18 ? "§a" : "§b")
                    + button.title(), button.hint(), button.action().equals("arena") ? "点击查看落点；确认后才传送"
                    : button.action().equals("stash") ? "只打开本人奖励箱；照片成片也存这里；选择页码不扣魔力" : "点击查看；打开页面不会施法"));
        if(nativeRpg.selected()){
            var common=List.of("home","travel","prospect","night","feather");
            for(int i=0;i<9;i++){
                String id=i<common.size()?common.get(i):null;
                inv.setItem(36+i,id==null?item(Material.GRAY_STAINED_GLASS_PANE,"§7职业技能在技能书中查看"):item(SpellGuide.find(id).icon(),"§e"+SpellGuide.find(id).name(),SpellGuide.find(id).costLine(),"左键使用，右键查看说明"));
            }return;
        }
        for (int slot = 27; slot < 36; slot++) {
            if (slot == 32) continue;
            inv.setItem(slot, item(Material.GRAY_STAINED_GLASS_PANE, "§7↓ 底排常用技能 · 点击施法",
                    "未学技能先打开学习页，不会自动扣技能点", "技能的魔力、冷却、范围与安全规则保持"));
        }
        for (int i = 0; i < COMPASS_QUICK.size(); i++) {
            String id = COMPASS_QUICK.get(i); SpellGuide.Entry entry = SpellGuide.find(id);
            boolean known = compassKnown(p, id);
            inv.setItem(36 + i, item(entry.icon(), (known ? "§e" : "§8") + entry.name() + (known ? " · 施放" : " · 未学习"),
                    entry.costLine(), known ? "左键使用，右键查看说明" : "左键打开学习，右键查看说明",
                    entry.command()));
        }
    }
    private void compassClick(Player p, int slot, boolean rightClick) {
        if (slot == 32) { openSpellWheel(p); return; }
        if(EconomyPresentation.compassClick(p,slot))return;
        if(nativeRpg.selected()&&slot>=36&&slot<45){
            var common=List.of("home","travel","prospect","night","feather");
            if(slot-36<common.size()){
                String id=common.get(slot-36);
                if(rightClick)playerAdventureMenus.open(p,AdventureMenuModel.Page.COMMON_DETAIL,id);
                else cast(p,id);
            }else nativeRpg.delegate(p,"skills","menu");
            return;
        }
        if (slot >= 36 && slot < 45) {
            String id = COMPASS_QUICK.get(slot - 36);
            if (rightClick) openMenu(p,"spell_info:"+id);
            else if (compassKnown(p, id)) cast(p, id);
            else {
                p.sendMessage("§d尚未学会" + SpellGuide.find(id).name() + "；先在学习页确认，快捷栏不会自动扣技能点。");
                professions.open(p, "learn");
            }
            return;
        }
        CompassButton button = COMPASS_BUTTONS.stream().filter(b -> b.slot() == slot).findFirst().orElse(null);
        if (button == null) return;
        String action = button.action();
        if (action.startsWith("menu:")) openMenu(p, action.substring(5));
        else if (action.startsWith("profession:")) professions.open(p, action.substring(11));
        else if (action.startsWith("world:")) worldLife.command(p, new String[]{"world", action.substring(6), "menu"});
        else switch (action) {
            case "stash" -> dungeon.openStashPages(p);
            case "photo" -> photoCamera.menu(p);
            case "book" -> playerAdventureMenus.open(p,AdventureMenuModel.Page.BOOK,"");
            case "lands" -> lands.open(p, 1);
            case "market" -> taskMarket.openMenu(p);
            case "arena" -> previewCompassTravel(p, "arena");
            case "dungeons" -> siteDungeons.command(p, new String[]{"dungeon", "menu"});
            case "skins" -> { if (!p.performCommand("skins")) p.sendMessage("§c皮肤画廊暂不可用；稍后 /mycli world list 查看服务，持续异常请把时间与 skins 命令告知服主。"); }
            default -> { }
        }
    }
    private void openSpellWheel(Player p) { playerAdventureMenus.open(p, AdventureMenuModel.Page.WHEEL, ""); }
    void equipHealingCircle(Player p) { playerAdventureMenus.equipHealingCircle(p); }
    private boolean isSpellGuidePage(String page) { return page.equals("spell_guide") || page.startsWith("spell_guide:"); }
    private int spellGuidePage(String page) {
        int requested = page.equals("spell_guide") ? 0 : Integer.parseInt(page.substring("spell_guide:".length()));
        return Math.max(0, Math.min(requested, Math.max(0, (SpellGuide.entries().size() - 1) / GUIDE_PAGE_SIZE)));
    }
    private int menuCloseSlot(String page, int size) { return page.equals("skills") ? 35 : size - 1; }
    private void openMenu(Player p, String page) { openMenu(p, page, 0); }

    private void openMenu(Player p, String page, int teamPage) {
        if(nativeRpg.selected()&&(isSpellGuidePage(page)||Set.of("combat","utility").contains(page))){
            playerAdventureMenus.open(p,AdventureMenuModel.Page.COMMON,"");return;
        }
        if(nativeRpg.selected()&&page.equals("mastery")){
            playerAdventureMenus.open(p,AdventureMenuModel.Page.CHARACTER,"");return;
        }
        if (isSpellGuidePage(page)) {
            int requested = page.equals("spell_guide") ? spellGuidePages.getOrDefault(p.getUniqueId(), 0) : spellGuidePage(page);
            page = "spell_guide:" + spellGuidePage("spell_guide:" + requested);
            spellGuidePages.put(p.getUniqueId(), spellGuidePage(page));
        }
        String title = switch (page) {
            case "skills" -> "§5✦ 技能罗盘";
            case "spell_guide" -> "§d✦ 法术图鉴";
            case "mastery" -> "§d✦ 技能成长";
            case "guide" -> "§6✦ 旅途指南";
            case "places" -> "§b✦ 传送罗盘";
            case "expeditions" -> "§6✦ 遗迹远征";
            case "players" -> "§b✦ 找队友";
            case "combat" -> "§c✦ 战斗法术";
            case "cosmetic" -> "§e✦ 观赏法术";
            case "prospect" -> "§d✦ 探矿术";
            case "focus" -> "§d✦ 灵纹法杖绑定";
            case "imprint" -> "§5✦ 附魔台法术刻印";
            case "utility" -> "§b✦ 探索法术";
            case "creation" -> "§d✦ 向女神申请";
            case "guild" -> "§6✦ 冒险者公会";
            case "life" -> "§a✦ 生活公会";
            case "life_sites" -> "§a✦ 生活公会地图";
            case "pvp" -> "§c✦ PvP竞技场";
            case "arena_difficulty" -> "§6✦ 试炼难度与开场";
            default -> isSpellGuidePage(page) ? "§d✦ 法术图鉴 · " + (spellGuidePage(page) + 1) + "/" + Math.max(1, (SpellGuide.entries().size() + GUIDE_PAGE_SIZE - 1) / GUIDE_PAGE_SIZE)
                    : page.startsWith("spell_info:")
                    ? "§d✦ " + SpellGuide.find(page.substring("spell_info:".length())).name()
                    : "§6✦ 造物术";
        };
        Inventory inv = Bukkit.createInventory(null, page.equals("skills") ? 45 : page.equals("places") ? 45
                : page.equals("guild") || page.equals("imprint") || isSpellGuidePage(page) ? 54 : 27, title);
        if (page.equals("skills")) {
            fillCompass(p, inv);
        } else if (isSpellGuidePage(page)) {
            List<SpellGuide.Entry> entries = SpellGuide.entries(); int current = spellGuidePage(page);
            int start = current * GUIDE_PAGE_SIZE, end = Math.min(entries.size(), start + GUIDE_PAGE_SIZE);
            for (int i = start; i < end; i++) {
                SpellGuide.Entry entry = entries.get(i);
                inv.setItem(9 + i - start, item(entry.icon(), "§d" + entry.name(), SpellGuide.preview(entry)));
            }
            inv.setItem(4, item(Material.BOOK, "§d全部法术 · 第" + (current + 1) + "页", "基础与职业合计 " + entries.size() + " 项", "点击技能先看说明；每页最多36项"));
            if (current > 0) inv.setItem(45, item(Material.ARROW, "§e上一页"));
            inv.setItem(47, item(Material.EXPERIENCE_BOTTLE, "§d技能学习与升级", "打开学习页，不会自动扣技能点"));
            inv.setItem(49, item(Material.COMPASS, "§7返回技能罗盘", "底排是九项常用快捷技能"));
            if (end < entries.size()) inv.setItem(52, item(Material.ARROW, "§e下一页"));
        } else if (page.startsWith("spell_info:")) {
            SpellGuide.Entry entry = SpellGuide.find(page.substring("spell_info:".length()));
            inv.setItem(4, item(Material.WRITTEN_BOOK, "§d" + entry.name(), entry.command()));
            inv.setItem(10, item(entry.icon(), "§a效果", SpellGuide.menuLines(entry.effect())));
            inv.setItem(12, item(Material.COMPASS, "§b目标与时机", SpellGuide.menuLines(entry.target(), entry.tip())));
            inv.setItem(14, item(Material.AMETHYST_SHARD, "§d消耗与冷却", entry.costLine()));
            inv.setItem(16, item(Material.PAPER, "§e使用前提与失败", SpellGuide.menuLines(entry.requires(), entry.failure())));
            inv.setItem(18, item(Material.EXPERIENCE_BOTTLE, "§6成长", SpellGuide.menuLines(entry.scaling())));
            inv.setItem(22, item(Material.ARROW, "§7返回图鉴", "继续查看其他技能"));
            inv.setItem(24, item(Material.BLAZE_ROD, "§d施放 / 学习", entry.command(), "点击才执行；只查看说明不会消耗魔力"));
        } else if (page.equals("mastery")) {
            String[] ids = {"starbolt", "frostnova", "flamewave", "leap", "flight", "sense", "prospect"};
            Material[] icons = {Material.AMETHYST_SHARD, Material.SNOWBALL, Material.BLAZE_POWDER,
                    Material.RABBIT_FOOT, Material.ELYTRA,
                    Material.RECOVERY_COMPASS, Material.SPYGLASS};
            int[] slots = {9, 10, 11, 13, 14, 16, 17, 19};
            for (int i = 0; i < ids.length; i++) {
                String id = ids[i];
                int uses = spellMastery.uses(p, id);
                inv.setItem(slots[i], item(icons[i], "§d" + SpellMastery.NAMES.get(id)
                        + " §e" + spellMastery.rank(p, id) + "/3",
                        "成功施放 " + uses + "/" + spellMastery.nextRequired(p, id) + " 次",
                        "类别 " + switch (spellMastery.category(id)) {
                            case "combat" -> "战斗"; case "gathering" -> "采集"; default -> "探索";
                        } + "；点击查看文字说明"));
            }
            inv.setItem(4, item(Material.WRITTEN_BOOK, "§6成长规则", "8 次升 2 级；24 次升 3 级", "AuraSkills 属性和公会声望另算"));
            inv.setItem(22, item(Material.ARROW, "§7返回技能", "打开技能罗盘"));
        } else if (page.equals("guide")) {
            inv.setItem(10, item(Material.COMPASS, "§a① 先去探索", "打开地点页；选村庄、樱花林或遗迹", "营地也能保存在地点页"));
            inv.setItem(11, item(Material.BLAZE_ROD, "§d② 学会魔法", "打开技能罗盘；选图标直接施法", "法杖可绑定喜欢的技能"));
            inv.setItem(12, item(Material.ENCHANTING_TABLE, "§5③ 给工具刻印", "拿着镐或剑到附魔台旁", "潜行使用附魔台，选要刻印的技能"));
            inv.setItem(13, item(Material.LECTERN, "§6④ 自选委托路线", "战斗、制造、探索、后勤、工程或生活", "先查看再接单，不必先种田"));
            inv.setItem(14, item(Material.IRON_SWORD, "§c⑤ 结伴打试炼塔", "入口有普通／冒险／末日三个按钮", "按按钮选难度后确认开始；附近队友一起进入"));
            inv.setItem(15, item(Material.PLAYER_HEAD, "§b⑥ 找队友", "追踪方向，或安全传送到队友身边"));
            inv.setItem(16, item(Material.WRITTEN_BOOK, "§e翻开命格书", "查看本人状态与全部旅途指引", "页面箭头可用手柄选择"));
            inv.setItem(17, item(Material.SUNFLOWER, "§a⑦ 生活公会", "钓鱼、种田、烹饪、建筑、写书与红石机关", "每日小委托；不必打怪也能成长"));
            inv.setItem(18, item(Material.NAME_TAG, "§b新手入门与下一步", "本人进度：登记、实习、真实施法与委托", "点击打开入门页；不会自动学习或接单"));
            inv.setItem(19, item(Material.OAK_SAPLING, "§a⑧ 村庄新生活", "新手实操、村民对话、世界活动与照片展示", "原版菜单；Agent 可用 /mycli world list"));
            inv.setItem(20, item(Material.BOOKSHELF,"§6公共档案馆","阅读大家的日记、公告与旅行记录","写书、恢复副本：/mycli archive --help"));
            inv.setItem(22, item(Material.ARROW, "§7返回技能罗盘", "回到技能罗盘"));
        } else if (page.equals("combat")) {
            inv.setItem(11, item(Material.AMETHYST_SHARD, "§d星芒箭·自动锁敌", "优先准星 18 格；否则锁定 12 格内最近怪物", "瞬发；伤害 5；4 魔力；3 秒冷却"));
            inv.setItem(13, item(Material.SNOWBALL, "§b霜环", "身边最多 4 只怪物；伤害 2 并减速；7 魔力；14 秒冷却"));
            inv.setItem(15, item(Material.BLAZE_POWDER, "§6焰浪", "前方最多 4 只怪物；伤害 4 并燃烧；8 魔力；10 秒冷却"));
            inv.setItem(22, item(Material.ARROW, "§7返回技能", "打开技能罗盘"));
        } else if (page.equals("cosmetic")) {
            SpellGuide.Entry fireworks = SpellGuide.find("fireworks");
            inv.setItem(11, item(fireworks.icon(), "§e" + fireworks.name(), fireworks.costLine(), "点击施放；原有资格与冷却照常"));
            inv.setItem(22, item(Material.ARROW, "§7返回技能罗盘"));
        } else if (page.equals("utility")) {
            inv.setItem(10, item(Material.RABBIT_FOOT, "§b跃空术", "高高跳起并缓降；4 魔力；8 秒冷却"));
            inv.setItem(12, item(Material.ELYTRA, "§d飞行术", "自由飞行 15 秒；10 魔力；90 秒冷却"));
            inv.setItem(14, item(Material.IRON_BLOCK, "§6守护傀儡", "铁傀儡协战 45 秒；12 魔力；75 秒冷却"));
            inv.setItem(16, item(Material.RECOVERY_COMPASS, "§b探敌术", "探测 24 格内怪物；3 魔力；15 秒冷却"));
            inv.setItem(20, item(Material.BELL, "§b支援传送术", "直达仍有效敌情附近的安全落点", "8 魔力；20 秒冷却；到场再确认敌人"));
            inv.setItem(22, item(Material.ARROW, "§7返回技能", "打开技能罗盘"));
        } else if (page.equals("prospect")) {
            inv.setItem(10, item(Material.RAW_IRON, "§f探铁矿", "范围随挖矿等级成长；6 魔力；30 秒冷却"));
            inv.setItem(11, item(Material.COAL, "§8探煤矿", "范围随挖矿等级成长；6 魔力；30 秒冷却"));
            inv.setItem(12, item(Material.RAW_COPPER, "§6探铜矿", "范围随挖矿等级成长；6 魔力；30 秒冷却"));
            inv.setItem(13, item(Material.RAW_GOLD, "§e探金矿", "范围随挖矿等级成长；6 魔力；30 秒冷却"));
            inv.setItem(14, item(Material.DIAMOND, "§b探宝石", "钻石、绿宝石、青金石"));
            inv.setItem(15, item(Material.REDSTONE, "§c探红石", "范围随挖矿等级成长；6 魔力；30 秒冷却"));
            inv.setItem(16, item(Material.AMETHYST_SHARD, "§d探附近矿脉", "寻找最近的任意矿物"));
            inv.setItem(22, item(Material.ARROW, "§7返回技能", "打开技能罗盘"));
        } else if (page.equals("focus")) {
            for (FocusSpell spell : FOCUS_SPELLS){
                boolean retired=nativeRpg.selected()&&!NativeRpg.common(spell.id());
                inv.setItem(spell.slot(), retired?item(Material.BARRIER,"§8[已停用] "+ChatColor.stripColor(spell.title()),"旧技能已归档，不再绑定或扣费","当前职业技能：/mycli skills list"):item(spell.icon(), spell.title(), spell.hint(),
                        SpellGuide.costLine(spell.id()), "点击绑定；之后手持法杖一按即施放"));}
            inv.setItem(0, item(Material.ARROW, "§7返回技能", "打开技能罗盘"));
        } else if (page.equals("imprint")) {
            for (int i = 0; i < FOCUS_SPELLS.size(); i++) {
                FocusSpell spell = FOCUS_SPELLS.get(i);
                boolean retired=nativeRpg.selected()&&!NativeRpg.common(spell.id());
                inv.setItem(i,retired?item(Material.BARRIER,"§8[已停用] "+ChatColor.stripColor(spell.title()),"不会扣经验、青金石或改装备","当前职业技能：/mycli skills list"):item(spell.icon(), spell.title(), spell.hint(), SpellGuide.costLine(spell.id()),
                        "点击刻印手中工具；3 经验等级 + 1 青金石"));
            }
            inv.setItem(45, item(Material.ENCHANTING_TABLE, "§5刻印说明",
                    "手持工具潜行使用附魔台打开此页", "刻印后潜行使用工具施法；普通附魔保留"));
            ItemStack held = p.getInventory().getItemInMainHand();
            if (held.getType() == Material.SHIELD && imprintedSpell(held) == null) {
                var current = ShieldRunes.on(held);
                for (var ward : ShieldRunes.Rune.values()) {
                    var lore = new ArrayList<>(ward.hints());
                    lore.add(current == ward ? "已镌刻此符文" : "镌刻 · " + ShieldRunes.COST);
                    inv.setItem(ward.slot, item(Material.SHIELD, "§d" + ward.name + "护盾", lore.toArray(String[]::new)));
                }
            }
            if (weaponEngravings.canEngrave(held)) {
                var current = weaponEngravings.preset(held);
                for (var preset : WeaponEngravings.Preset.values()) {
                    if(!weaponEngravings.available(preset))continue;
                    var lore = new ArrayList<>(preset.hints());
                    lore.add(preset == current && preset.binding != null ? "已镌刻此组合"
                            : (current == null ? "点击刻印 · " : "点击更换组合 · ") + preset.cost());
                    inv.setItem(preset.slot, item(preset.icon, "§d" + preset.title + "刻印", lore.toArray(String[]::new)));
                }
            }
        } else if (page.equals("places")) {
            for (PublicPlace place : availablePublicPlaces()) {
                inv.setItem(place.slot(), item(place.icon(), place.title(), place.hint(), publicWarp(place.id()) == null ? "地点未就绪" : LocationOutput.worldLabel(publicWarp(place.id()).getWorld()) + " " + LocationOutput.shortForm(publicWarp(place.id())), "先查看，确认后传送；到达消耗 6 魔力"));
            }
            if (arenaBuilt) inv.setItem(13, item(Material.IRON_SWORD, "§6试炼场", dungeon.isBuilt() ? "入口传送6魔力；三个按钮选难度，再确认组队" : "传送 6 魔力；按钮启动三波战斗"));
            inv.setItem(14, item(Material.NAME_TAG, "§b新建传送点", "记录当前位置，在聊天框起名字", "支持中文；默认私有；记录免费"));
            inv.setItem(15, item(Material.ENDER_EYE, "§b我的传送点", "查看、传送、改名和分享；传送 6 魔力"));
            inv.setItem(16, item(Material.FILLED_MAP, "§e自然遗迹游览", "用于探险图、考察和自然宝藏", "想开战请选右下角「遗迹地下城」"));
            inv.setItem(23, item(Material.BELL, "§b支援传送术", "重查村庄敌情，直达活敌人附近", "8 魔力；20 秒冷却"));
            inv.setItem(24, item(Material.MAP, "§b大家分享的传送点", "探索者主动分享的地点；传送 6 魔力"));
            inv.setItem(25, item(Material.LODESTONE, "§6公共地标与建筑", "查看建造者管理的公共建筑；传送 6 魔力", "主人可登记安全落点，免费公开或撤回"));
            inv.setItem(26, item(Material.WITHER_SKELETON_SKULL, "§6遗迹地下城", "择一处传送，看现场入口指引并选择难度", "穿齐四甲，带近战与远程；通关奖励进个人箱"));
            if (dungeon.isExpanded()) inv.setItem(17, item(Material.CAMPFIRE, "§6深层驿站", "通关第六层后解锁直达；8 魔力", "工作台、商人和深层首领战"));
            if (dungeon.isBuilt()) {
                inv.setItem(18, item(Material.WOODEN_SWORD, "§a普通试炼", "适合第一次挑战；到入口按按钮确认并开始"));
                inv.setItem(19, item(Material.IRON_SWORD, "§6冒险试炼", "怪物更强；稀有战利品概率和余额提高"));
                inv.setItem(20, item(Material.DIAMOND_SWORD, "§5末日试炼", "高强度挑战；更好的战利品和余额"));
                inv.setItem(21, item(Material.COMPASS, "§b自动匹配难度",
                        "你的公会等级：" + adventurerRankName(p) + "；推荐：" + dungeon.recommendedDifficultyLabel(p),
                        "自动档照顾队内新手；高档通关可得更多金币"));
            }
            inv.setItem(22, item(Material.ARROW, "§7返回技能", "打开技能罗盘"));
        } else if (page.equals("expeditions")) {
            for (int i = 0; i < DungeonExpeditions.SITES.size(); i++) {
                DungeonExpeditions.Site site = DungeonExpeditions.SITES.get(i);
                inv.setItem(10 + i, item(site.icon(), "§e" + site.name(), site.hint(),
                        "传送消耗 8 魔力；落脚后步行约 70 格"));
            }
            inv.setItem(22, item(Material.ARROW, "§7返回地点", "打开传送罗盘"));
        } else if (page.equals("players")) {
            inv.setItem(0, item(Material.ARROW, "§7返回技能", "打开技能罗盘"));
            inv.setItem(4, item(Material.COMPASS, "§a追踪最近队友", "同一世界；罗盘指针跟随她"));
            inv.setItem(6, item(Material.BARRIER, "§c停止追踪", "关闭画面上的队友方向提示"));
            inv.setItem(8, item(Material.ENDER_PEARL, "§d传送到最近队友", "安全落脚；8 魔力；20 秒冷却"));
            int[] headSlots = {10, 11, 12, 13, 14, 15, 16};
            Map<Integer, UUID> targets = new HashMap<>();
            var visible = TeammateDirectory.list(p);
            int last = Math.max(0, (visible.size()-1) / headSlots.length);
            int index = Math.clamp(teamPage, 0, last);
            if (index > 0) inv.setItem(2, item(Material.ARROW, "§e上一页", "更多伙伴"));
            if (index < last) inv.setItem(7, item(Material.ARROW, "§e下一页", "更多伙伴"));
            int start = index * headSlots.length;
            for (int i = 0; i < Math.min(headSlots.length, visible.size()-start); i++) {
                var target = visible.get(start+i);
                Location at = target.body().getLocation();
                String where = target.body().getWorld().equals(p.getWorld())
                        ? "距离约 " + Math.round(p.getLocation().distance(at)) + " 格"
                        : "在另一维度";
                inv.setItem(headSlots[i], item(Material.PLAYER_HEAD, "§b追踪 " + target.name(),
                        worldLabel(target.body().getWorld()) + "  " + at.getBlockX() + ", " + at.getBlockY() + ", " + at.getBlockZ(),
                        where + "；罗盘指针跟随"));
                inv.setItem(headSlots[i] + 9, item(Material.ENDER_PEARL, "§d传送至 " + target.name(),
                        "在队友附近安全落脚；8 魔力；20 秒冷却"));
                targets.put(headSlots[i], target.id());
                targets.put(headSlots[i] + 9, target.id());
            }
            if (visible.isEmpty()) inv.setItem(13, item(Material.BARRIER, "§7暂时没有其他在线玩家", "女神旁观者不会显示在这里"));
            playerMenuTargets.put(inv, new TeammatePage(index, Map.copyOf(targets)));
        } else if (page.equals("pvp")) {
            inv.setItem(10, item(Material.IRON_SWORD, "§a加入匹配", "传送入场 6 魔力；第二人加入后自动开战"));
            inv.setItem(11, item(Material.BARRIER, "§c退出匹配/认输", "排队时退出；战斗中认输"));
            inv.setItem(12, item(Material.COMPASS, "§b前往观众平台", "传送 6 魔力；可看比赛"));
            inv.setItem(14, item(Material.WRITTEN_BOOK, "§e本人战绩", "胜负、积分与对局状态"));
            inv.setItem(16, item(Material.GOLD_INGOT, "§6排行榜", "同款装备 1v1 的积分"));
            inv.setItem(22, item(Material.ARROW, "§7返回技能罗盘"));
        } else if (page.equals("arena_difficulty")) {
            String mode = dungeon.selectedDifficultyMode(p);
            String selected = dungeon.selectedDifficultyLabel(p);
            String current = "当前选择：" + selected + (mode.equals("auto") ? "（自动）" : "（手动）");
            inv.setItem(10, item(Material.COMPASS, "§b自动匹配" + (mode.equals("auto") ? " §a✔" : ""),
                    "你的公会等级：" + adventurerRankName(p),
                    "个人推荐：" + dungeon.recommendedDifficultyLabel(p), "自动档按入场队员最低推荐匹配"));
            inv.setItem(11, item(Material.WOODEN_SWORD, "§a普通" + (mode.equals("manual") && selected.equals("普通") ? " §a✔" : ""),
                    "首次挑战适用；生命 ×1.15，伤害 ×1.10", "登顶保底 · " + DungeonLoot.summitCache(0).label()));
            inv.setItem(12, item(Material.IRON_SWORD, "§6冒险" + (mode.equals("manual") && selected.equals("冒险") ? " §a✔" : ""),
                    "更强的怪物；生命 ×1.7，伤害 ×1.4", "登顶保底 · " + DungeonLoot.summitCache(1).label()));
            inv.setItem(13, item(Material.DIAMOND_SWORD, "§5末日" + (mode.equals("manual") && selected.equals("末日") ? " §a✔" : ""),
                    "高强度挑战；生命 ×2.5，伤害 ×1.85", "登顶保底 · " + DungeonLoot.summitCache(2).label()));
            String summitTitle = dungeon.summitAchievement(p);
            inv.setItem(14, summitTitle.isEmpty()
                    ? item(Material.PAPER, "§7登顶成就", "打过第15层解锁「试炼登顶者」")
                    : item(Material.NAME_TAG, "§6" + summitTitle, "已获得的试炼成就"));
            inv.setItem(15, item(Material.WRITTEN_BOOK, "§e" + current,
                    "推荐：" + dungeon.recommendedDifficultyLabel(p),
                    "全员通关过第10/15层可开启强化", "冒险最多强化一级，末日最多两级"));
            inv.setItem(16, dungeon.hasActiveRun()
                    ? item(Material.BARRIER, "§c已有队伍在挑战", "当前：" + dungeon.activeDifficultyLabel() + "；请等本轮结束")
                    : item(Material.LIME_CONCRETE, "§a开始" + selected + "试炼",
                            dungeon.assemblyMenuLore(p)));
            String offer = dungeon.menuOffer(p);
            if (offer != null) {
                var confirm = item(Material.ORANGE_CONCRETE, "§e确认入场 · " + selected, dungeon.assemblyMenuLore(p));
                var meta = confirm.getItemMeta();
                meta.getPersistentDataContainer().set(new org.bukkit.NamespacedKey(this, "trial_entry_offer"),
                    org.bukkit.persistence.PersistentDataType.STRING, offer);
                confirm.setItemMeta(meta);
                inv.setItem(16, confirm);
            }
            if (!dungeon.hasActiveRun() && dungeon.isUnderleveledManual(p)) {
                inv.setItem(17, item(Material.NETHER_STAR,
                        "§a一键切换推荐难度（" + dungeon.recommendedDifficultyLabel(p) + "）并开场",
                        "你当前手动选了较低难度，重复奖励可能为 0%",
                        "点击立刻切回自动推荐难度并直接开场"));
            }
            inv.setItem(22, item(Material.ARROW, "§7返回传送罗盘"));
        } else if (page.equals("guild")) {
            guild.fillBoard(p, inv);
        } else if (page.equals("life")) {
            lifeGuild.fillMenu(p, inv);
        } else if (page.equals("life_sites")) {
            lifeBuildings.fillMap(inv);
        } else if (page.equals("creation")) {
            for (int i = 0; i < GIFT_IDEAS.size(); i++) {
                GiftIdea idea = GIFT_IDEAS.get(i);
                inv.setItem(10 + i, item(idea.icon(), "§d申请 " + idea.title(), "由女神判断能否赠送；不会自动发放"));
            }
            inv.setItem(21, item(Material.WRITABLE_BOOK, "§e其他物品", "可输入 /mycli cast give <物品> 向女神申请"));
            inv.setItem(22, item(Material.ARROW, "§7返回造物术", "查看固定生活物资"));
        } else {
            inv.setItem(10, item(Material.BREAD, "§e面包 ×4", "消耗 4 魔力"));
            inv.setItem(11, item(Material.TORCH, "§e火把 ×4", "消耗 4 魔力"));
            inv.setItem(12, item(Material.OAK_LOG, "§e橡木 ×8", "消耗 4 魔力"));
            inv.setItem(13, item(Material.COBBLESTONE, "§e圆石 ×16", "消耗 4 魔力"));
            inv.setItem(14, item(Material.CRAFTING_TABLE, "§e工作台 ×1", "消耗 4 魔力"));
            inv.setItem(15, item(Material.CHEST, "§e箱子 ×1", "消耗 4 魔力"));
            inv.setItem(16, item(Material.CAKE, "§e蛋糕 ×1", "消耗 4 魔力"));
            inv.setItem(17, item(Material.GLASS, "§e玻璃 ×8", "消耗 4 魔力"));
            inv.setItem(20, item(Material.AMETHYST_SHARD, "§d申请更多物品", "由女神判断；手柄可选择常见愿望"));
            inv.setItem(22, item(Material.ARROW, "§7返回技能", "打开技能罗盘"));
        }
        inv.setItem(menuCloseSlot(page, inv.getSize()), item(Material.BARRIER, "§c关闭", "关闭菜单"));
        menus.put(inv, page);
        p.openInventory(inv);
    }

    private ItemStack skillCompass() {
        ItemStack stack = item(Material.COMPASS, ChatColor.LIGHT_PURPLE + "✦ 技能罗盘", "按使用键打开冒险大厅", "潜行使用打开施法轮盘；地点先查看再确认");
        ItemMeta meta = stack.getItemMeta();
        meta.getPersistentDataContainer().set(compassKey, PersistentDataType.BYTE, (byte) 1);
        stack.setItemMeta(meta);
        return stack;
    }

    Map<String,ItemStack> companionKeepsakes(String name) {
        ItemStack book = new ItemStack(Material.WRITTEN_BOOK);
        BookMeta meta = (BookMeta) book.getItemMeta();
        meta.setTitle("命格书");
        meta.setAuthor("千灯纪");
        meta.setDisplayName(ChatColor.GOLD + "❖ 命格书 ❖");
        meta.setPages("§6千灯纪 · 命格书§r\n\n" + name
            + "\n\n职业、等级、魔力和技能点以自己的 RPG 档案为准。",
            "§d职业与法术§r\n\n查看现有装备和技能后，选择当前身体支持的动作。学徒法杖需要法师职业。以动作实际完成的回执为准。");
        meta.getPersistentDataContainer().set(statusBookKey,PersistentDataType.BYTE,(byte)1);
        book.setItemMeta(meta);
        return Map.of("skill_compass",skillCompass(),"status_book",book);
    }

    @EventHandler public void onInteract(PlayerInteractEvent event) {
        if (event.getHand() != EquipmentSlot.HAND) return;
        if (guildStorage != null && guildStorage.handleInteract(event)) return;
        if (event.getAction() != Action.RIGHT_CLICK_AIR && event.getAction() != Action.RIGHT_CLICK_BLOCK) return;
        if (SkillTome.isTome(event.getItem())) {
            event.setCancelled(true);
            if(nativeRpg.selected()){event.getPlayer().sendMessage("§e[旧技能书] 旧版学习已停用，书本保留、不消耗。职业技能与学习点：/mycli skills list；攻略入门：/mycli intro");return;}
            SkillTome.use(event.getPlayer(), event.getPlayer().getInventory().getHeldItemSlot(), spellMastery);
            return;
        }
        if (guildHall != null && guildHall.handleInteract(event)) return;
        if (siteDungeons != null && siteDungeons.handleCampRescue(event)) return;
        if (dungeon != null && dungeon.handleInteract(event)) return;
        if (event.getClickedBlock() != null && button(event.getClickedBlock())) {
            startArena(event.getPlayer()); return;
        }
        Player player = event.getPlayer();
        if (isCompass(event.getItem())) {
            event.setCancelled(true);
            if(player.isSneaking())openSpellWheel(player);
            else playerAdventureMenus.open(player);
            return;
        }
        if (player.isSneaking() && event.getAction() == Action.RIGHT_CLICK_BLOCK
                && event.getClickedBlock().getType() == Material.ENCHANTING_TABLE
                && imprintable(event.getItem())) {
            event.setCancelled(true);
            openImprintMenu(player);
            return;
        }
        String imprinted = imprintedSpell(event.getItem());
        if (player.isSneaking() && imprinted != null) {
            event.setCancelled(true);
            if (claimItemCast(player, 300L)) cast(player, imprinted);
            return;
        }
        if (isFocus(event.getItem())) {
            event.setCancelled(true);
            if (player.isSneaking()) { openMenu(player, "focus"); return; }
            if (!claimItemCast(player, 300L)) return;
            FocusSpell spell = focusSpell(event.getItem());
            if (spell == null) player.sendMessage(ChatColor.RED + "法杖绑定已失效；潜行使用重新选择技能。");
            else cast(player, spell.id());
        } else if (isStatusBook(event.getItem())) {
            event.setCancelled(true);
            if (player.isSneaking()) player.openBook(statusBook(player));
            else playerAdventureMenus.open(player,AdventureMenuModel.Page.BOOK,"");
        }
    }
    @EventHandler public void onMenuClick(InventoryClickEvent event) {
        Inventory top = event.getView().getTopInventory();
        String page = menus.get(top);
        if (page == null) return;
        TeammatePage targets = playerMenuTargets.get(top);
        event.setCancelled(true);
        if (!(event.getWhoClicked() instanceof Player p)) return;
        int slot = event.getRawSlot();
        if (slot < 0 || slot >= top.getSize() || event.getClick() != ClickType.LEFT && event.getClick() != ClickType.RIGHT) return;
        if (page.equals("skills") && slot >= 27 && slot < 35 && slot != 30 && slot != 32) return;
        if (isSpellGuidePage(page) && slot < 9) return;
        var weaponPreset = page.equals("imprint") ? WeaponEngravings.Preset.at(slot) : null;
        var shieldRune = page.equals("imprint") ? ShieldRunes.at(slot) : null;
        ItemStack previewedEquipment = null;
        if (weaponPreset != null || shieldRune != null) {
            ItemStack cursor = event.getCursor(), held = p.getInventory().getItemInMainHand();
            if (event.getClick() != ClickType.LEFT && event.getClick() != ClickType.RIGHT
                    || cursor != null && !cursor.getType().isAir()
                    || top.getItem(slot) == null) return;
            if (shieldRune == null ? !weaponEngravings.canEngrave(held) : held.getType() != Material.SHIELD) return;
            previewedEquipment = held.clone();
        }
        ItemStack equipmentAtClick = previewedEquipment;
        menus.remove(top); // A second click packet cannot cast from this menu.
        if (page.equals("guild") && guild.isTaskButton(event.getCurrentItem())) {
            if (event.isLeftClick() || event.isRightClick()) {
                ItemStack button = event.getCurrentItem();
                Bukkit.getScheduler().runTask(this, () -> {
                    if (!p.isOnline() || p.getOpenInventory().getTopInventory() != top) return;
                    guild.clickTaskButton(p, button, () -> {
                        if (p.isOnline() && p.getOpenInventory().getTopInventory() == top) openGuildMenu(p);
                    });
                });
            }
            return;
        }
        p.closeInventory();
        Bukkit.getScheduler().runTask(this, () -> {
            if (!p.isOnline()) return;
            if (slot == menuCloseSlot(page, top.getSize())) return;
            if (page.equals("skills")) {
                compassClick(p, slot, event.isRightClick());
            } else if (isSpellGuidePage(page)) {
                int current = spellGuidePage(page), start = current * GUIDE_PAGE_SIZE;
                if (slot == 49) openMenu(p, "skills");
                else if (slot == 47) professions.open(p, "learn");
                else if (slot == 45 && current > 0) openMenu(p, "spell_guide:" + (current - 1));
                else if (slot == 52 && start + GUIDE_PAGE_SIZE < SpellGuide.entries().size()) openMenu(p, "spell_guide:" + (current + 1));
                else if (slot >= 9 && slot < 9 + GUIDE_PAGE_SIZE && start + slot - 9 < SpellGuide.entries().size())
                    openMenu(p, "spell_info:" + SpellGuide.entries().get(start + slot - 9).id());
            } else if (page.startsWith("spell_info:")) {
                String id = page.substring("spell_info:".length());
                if (slot == 22) openMenu(p, "spell_guide");
                else if (slot == 24) {
                    if (id.equals("feather") || id.equals("night")) castOrLearn(p, id);
                    else if (id.equals("travel")) waypoints.open(p, "own", 1);
                    else cast(p, id);
                }
            } else if (page.equals("mastery")) {
                if (slot == 22) openMenu(p, "skills");
                else spellMastery.report(p);
            } else if (page.equals("guide")) {
                switch (slot) {
                    case 10 -> openMenu(p, "places");
                    case 11 -> openMenu(p, "skills");
                    case 12 -> {
                        if (imprintable(p.getInventory().getItemInMainHand()) && nearEnchantingTable(p))
                            openImprintMenu(p);
                        else guide(p, new String[]{"guide", "gear"});
                    }
                    case 13 -> taskMarket.routes().open(p, "", 1);
                    case 14 -> { guide(p, new String[]{"guide", "dungeon"}); openMenu(p, "places"); }
                    case 15 -> openMenu(p, "players");
                    case 16 -> p.openBook(statusBook(p));
                    case 17 -> openMenu(p, "life");
                    case 18 -> agentCoach.menu(p);
                    case 19 -> worldLife.command(p, new String[]{"world", "menu"});
                    case 20 -> archives.command(p,new String[]{"archive","menu"});
                    case 22 -> openMenu(p, "skills");
                    default -> { }
                }
            } else if (page.equals("combat")) {
                switch (slot) {
                    case 11 -> cast(p, "starbolt");
                    case 13 -> cast(p, "frostnova");
                    case 15 -> cast(p, "flamewave");
                    case 22 -> openMenu(p, "skills");
                    default -> { }
                }
            } else if (page.equals("cosmetic")) {
                if (slot == 11) cast(p, "fireworks");
                else if (slot == 22) openMenu(p, "skills");
            } else if (page.equals("utility")) {
                switch (slot) {
                    case 10 -> cast(p, "leap"); case 12 -> cast(p, "flight");
                    case 16 -> cast(p, "sense");
                    case 20 -> villageWatch.support(p, null);
                    case 22 -> openMenu(p, "skills"); default -> { }
                }
            } else if (page.equals("prospect")) {
                switch (slot) {
                    case 10 -> cast(p, "prospect iron"); case 11 -> cast(p, "prospect coal");
                    case 12 -> cast(p, "prospect copper"); case 13 -> cast(p, "prospect gold");
                    case 14 -> cast(p, "prospect gems"); case 15 -> cast(p, "prospect redstone");
                    case 16 -> cast(p, "prospect"); case 22 -> openMenu(p, "skills");
                    default -> { }
                }
            } else if (page.equals("focus")) {
                if (slot == 0) openMenu(p, "skills");
                else FOCUS_SPELLS.stream().filter(spell -> spell.slot() == slot).findFirst()
                        .ifPresent(spell -> bindFocus(p, spell.id()));
            } else if (page.equals("imprint")) {
                if (slot >= 0 && slot < FOCUS_SPELLS.size()) imprint(p, FOCUS_SPELLS.get(slot).id());
                else if (weaponPreset != null || shieldRune != null) {
                    if (!equipmentAtClick.equals(p.getInventory().getItemInMainHand())) {
                        p.sendMessage("§e主手装备已变化，重新打开附魔台菜单。");
                    } else if (shieldRune != null) imprintShield(p, shieldRune);
                    else imprintWeapon(p, weaponPreset);
                }
            } else if (page.equals("places")) {
                switch (slot) {
                    case 13 -> previewCompassTravel(p, "arena");
                    case 14 -> waypoints.beginCreate(p);
                    case 15 -> waypoints.open(p, "own", 1);
                    case 16 -> openMenu(p, "expeditions");
                    case 17 -> { if (dungeon.isExpanded()) previewCompassTravel(p, "rest"); }
                    case 18 -> { if (dungeon.isBuilt()) dungeon.command(p, new String[]{"arena", "difficulty", "normal"}); }
                    case 19 -> { if (dungeon.isBuilt()) dungeon.command(p, new String[]{"arena", "difficulty", "adventure"}); }
                    case 20 -> { if (dungeon.isBuilt()) dungeon.command(p, new String[]{"arena", "difficulty", "apocalypse"}); }
                    case 21 -> { if (dungeon.isBuilt()) dungeon.command(p, new String[]{"arena", "difficulty", "auto"}); }
                    case 23 -> previewCompassTravel(p, "support");
                    case 24 -> waypoints.open(p, "shared", 1);
                    case 25 -> landmarks.open(p, false, 1);
                    case 26 -> siteDungeons.command(p, new String[]{"dungeon", "menu"});
                    case 22 -> openMenu(p, "skills");
                    default -> availablePublicPlaces().stream().filter(place -> place.slot() == slot).findFirst()
                            .ifPresent(place -> previewCompassTravel(p, place.id()));
                }
            } else if (page.equals("expeditions")) {
                if (slot == 22) openMenu(p, "places");
                else if (slot >= 10 && slot < 10 + DungeonExpeditions.SITES.size())
                    previewCompassTravel(p,"expedition:"+DungeonExpeditions.SITES.get(slot-10).id());
            } else if (page.equals("players")) {
                if (slot == 0) openMenu(p, "skills");
                else if (slot == 4) trackNearest(p);
                else if (slot == 6) stopTracking(p);
                else if (slot == 8) teleportNearest(p,true);
                else if ((slot == 2 || slot == 7) && targets != null && top.getItem(slot) != null)
                    openMenu(p, "players", targets.index() + (slot == 2 ? -1 : 1));
                else if (targets != null && targets.slots().containsKey(slot)) {
                    if (slot >= 19) previewCompassTravel(p,"team:"+targets.slots().get(slot));
                    else trackPlayer(p, targets.slots().get(slot));
                }
            } else if (page.equals("pvp")) {
                switch (slot) {
                    case 10 -> pvpArena.command(p, new String[]{"pvp", "join"});
                    case 11 -> pvpArena.command(p, new String[]{"pvp", "leave"});
                    case 12 -> pvpArena.command(p, new String[]{"pvp", "lobby"});
                    case 14 -> pvpArena.command(p, new String[]{"pvp", "status"});
                    case 16 -> pvpArena.command(p, new String[]{"pvp", "board"});
                    case 22 -> openMenu(p, "skills");
                    default -> { }
                }
            } else if (page.equals("arena_difficulty")) {
                switch (slot) {
                    case 10 -> { dungeon.command(p, new String[]{"arena", "difficulty", "auto"}); openMenu(p, page); }
                    case 11 -> { dungeon.command(p, new String[]{"arena", "difficulty", "normal"}); openMenu(p, page); }
                    case 12 -> { dungeon.command(p, new String[]{"arena", "difficulty", "adventure"}); openMenu(p, page); }
                    case 13 -> { dungeon.command(p, new String[]{"arena", "difficulty", "apocalypse"}); openMenu(p, page); }
                    case 15 -> { dungeon.command(p, new String[]{"arena", "difficulty", "list"}); openMenu(p, page); }
                    case 16 -> {
                        if (dungeon.hasActiveRun()) break;
                        var clicked = event.getCurrentItem();
                        String offer = clicked == null || !clicked.hasItemMeta() ? null : clicked.getItemMeta()
                            .getPersistentDataContainer().get(new org.bukkit.NamespacedKey(this, "trial_entry_offer"),
                                org.bukkit.persistence.PersistentDataType.STRING);
                        dungeon.command(p, offer == null ? new String[]{"arena","start"} : new String[]{"arena","start","confirm",offer});
                        if (dungeon.menuOffer(p) != null) openMenu(p, page);
                    }
                    case 17 -> {
                        if (dungeon.hasActiveRun() || !dungeon.isUnderleveledManual(p)) break;
                        dungeon.command(p, new String[]{"arena", "start", "recommended"});
                        if (dungeon.menuOffer(p) != null) openMenu(p, page);
                    }
                    case 22 -> openMenu(p, "places");
                    default -> { }
                }
            } else if (page.equals("guild")) {
                if(slot==50&&event.isRightClick()){dungeon.openStashPages(p);return;}
                if(slot==53){taskMarket.routes().open(p,"",1);return;}
                if (slot == 51) previewCompassTravel(p, "arena");
                else if (slot == 52) openMenu(p, "skills");
                else if (slot == 47) openMenu(p, "life");
                else {
                    guild.click(p, slot);
                    if (slot == 0 || (slot >= 1 && slot <= 5)
                            || (slot >= 10 && slot < 10 + GuildManager.contractCount()) || slot == 48 || slot == 49)
                        openMenu(p, "guild");
                }
            } else if (page.equals("life")) {
                if (slot == 22) openMenu(p, "skills");
                else if (slot == 24) openMenu(p, "life_sites");
                else {
                    lifeGuild.click(p, slot);
                    if (slot != 21) openMenu(p, "life");
                }
            } else if (page.equals("life_sites")) {
                if (slot == 22) openMenu(p, "life");
                else if (slot == 24) {
                    lifeBuildings.locations(p);
                    openMenu(p, "life_sites");
                } else lifeBuildings.visitSlot(p, slot);
            } else if (page.equals("creation")) {
                if (slot >= 10 && slot < 10 + GIFT_IDEAS.size()) requestCreation(p, GIFT_IDEAS.get(slot - 10).id());
                else if (slot == 21) p.sendMessage(ChatColor.LIGHT_PURPLE + "其他物品请用 /mycli cast give <物品>，女神会判断能否赠送。");
                else if (slot == 22) openMenu(p, "conjure");
            } else {
                switch (slot) {
                    case 10 -> conjure(p, "bread"); case 11 -> conjure(p, "torch");
                    case 12 -> conjure(p, "oak_log"); case 13 -> conjure(p, "cobblestone");
                    case 14 -> conjure(p, "crafting_table"); case 15 -> conjure(p, "chest");
                    case 16 -> conjure(p, "cake"); case 17 -> conjure(p, "glass");
                    case 20 -> openMenu(p, "creation"); case 22 -> openMenu(p, "skills"); default -> { }
                }
            }
        });
    }
    @EventHandler public void onMenuDrag(InventoryDragEvent event) {
        if (menus.containsKey(event.getView().getTopInventory())) event.setCancelled(true);
    }
    @EventHandler public void onMenuClose(InventoryCloseEvent event) {
        menus.remove(event.getInventory());
        playerMenuTargets.remove(event.getInventory());
    }

    private void buildArena(CommandSender sender) {
        World w = world();
        if (w == null) { sender.sendMessage("主世界尚未加载；请服主检查世界启动日志并恢复加载，再重试，不重新生成原世界。"); return; }
        if (arenaBuilt) { sender.sendMessage("试炼场已登记。拒绝重复覆盖；先审查并手动维护。"); return; }
        // Refuse unexpected buildings or tall terrain before touching any block.
        for (int dx = -RADIUS; dx <= RADIUS; dx++) for (int dz = -RADIUS; dz <= RADIUS; dz++) {
            int bx = X + dx, bz = Z + dz;
            if (w.getHighestBlockYAt(bx, bz) >= FLOOR) { sender.sendMessage("场地过高：" + bx + "," + bz); return; }
            for (int y = 78; y <= 95; y++) {
                Block b = w.getBlockAt(bx, y, bz);
                if (b.getState() instanceof TileState || suspicious(b.getType())) {
                    sender.sendMessage("场地有人工建筑：" + bx + "," + y + "," + bz + " " + b.getType()); return;
                }
            }
        }
        for (int dz = -23; dz < -12; dz++) for (int dx = -2; dx <= 2; dx++) {
            if (w.getHighestBlockYAt(X + dx, Z + dz) >= FLOOR) {
                sender.sendMessage("入口地形过高，未施工。"); return;
            }
        }
        for (int dx = -RADIUS; dx <= RADIUS; dx++) for (int dz = -RADIUS; dz <= RADIUS; dz++) {
            int bx = X + dx, bz = Z + dz;
            int ground = w.getHighestBlockYAt(bx, bz);
            for (int y = Math.max(ground + 1, 78); y <= FLOOR; y++) w.getBlockAt(bx, y, bz).setType(Material.STONE_BRICKS, false);
            for (int y = FLOOR + 1; y <= FLOOR + 7; y++) w.getBlockAt(bx, y, bz).setType(Material.AIR, false);
            if (Math.abs(dx) == RADIUS || Math.abs(dz) == RADIUS) {
                for (int y = FLOOR + 1; y <= FLOOR + 4; y++) {
                    Material mat = (y == FLOOR + 2 && (dx + dz) % 3 == 0) ? Material.IRON_BARS : Material.STONE_BRICKS;
                    w.getBlockAt(bx, y, bz).setType(mat, false);
                }
            } else if (dx * dx + dz * dz <= 25) w.getBlockAt(bx, FLOOR, bz).setType(Material.POLISHED_ANDESITE, false);
        }
        // Open-air gate, bridge and safe lighting. The player operates the button inside.
        for (int y = FLOOR + 1; y <= FLOOR + 3; y++) w.getBlockAt(X, y, Z - RADIUS).setType(Material.AIR, false);
        w.getBlockAt(X, FLOOR + 1, Z - RADIUS).setType(Material.OAK_FENCE_GATE, false);
        for (int dz = -23; dz < -12; dz++) for (int dx = -2; dx <= 2; dx++) {
            int bx = X + dx, bz = Z + dz;
            int ground = w.getHighestBlockYAt(bx, bz);
            for (int y = Math.max(ground + 1, 78); y <= FLOOR; y++) w.getBlockAt(bx, y, bz).setType(Material.STONE_BRICKS, false);
            for (int y = FLOOR + 1; y <= FLOOR + 3; y++) w.getBlockAt(bx, y, bz).setType(Material.AIR, false);
            if (Math.abs(dx) == 2) w.getBlockAt(bx, FLOOR + 1, bz).setType(Material.OAK_FENCE, false);
        }
        for (int dx : new int[]{-9, 9}) for (int dz : new int[]{-9, 9})
            w.getBlockAt(X + dx, FLOOR, Z + dz).setType(Material.SEA_LANTERN, false);
        w.getBlockAt(X - 6, FLOOR + 1, Z - 8).setType(Material.CHISELED_STONE_BRICKS, false);
        Block startButton = w.getBlockAt(X - 6, FLOOR + 2, Z - 8);
        Switch data = (Switch) Bukkit.createBlockData(Material.STONE_BUTTON);
        data.setAttachedFace(Switch.AttachedFace.FLOOR);
        startButton.setBlockData(data, false);
        arenaBuilt = true;
        getConfig().set("arena-built", true);
        saveConfig();
        sender.sendMessage("试炼场已建于 " + X + "," + FLOOR + "," + Z + "；按钮 " + startButton.getLocation());
        getLogger().info("Arena built by console at " + X + "," + FLOOR + "," + Z);
    }
    private boolean suspicious(Material type) {
        String name = type.name();
        return name.contains("CHEST") || name.contains("BARREL") || name.contains("PLANKS")
                || name.contains("BRICKS") || name.contains("DOOR") || name.contains("SIGN")
                || name.contains("BED") || name.contains("LECTERN") || name.contains("SPAWNER");
    }

    private void startArena(Player starter) {
        if (!arenaBuilt) { starter.sendMessage(ChatColor.RED + "试炼场尚未建成；请联系服主检查场地，或 /mycli guild board 选择其他委托。"); return; }
        if (!inside(starter.getLocation())) { starter.sendMessage(ChatColor.RED + "请站在试炼场内启动。"); return; }
        if (starter.getGameMode() == GameMode.SPECTATOR) { starter.sendMessage(ChatColor.RED + "旁观者不能启动挑战；请使用生存角色，/mycli arena status 查看入口和规则。"); return; }
        if (active) { starter.sendMessage(ChatColor.YELLOW + "当前试炼还在进行。"); return; }
        long now = System.currentTimeMillis();
        if (now - lastRun < RUN_COOLDOWN_MS) {
            starter.sendMessage(ChatColor.YELLOW + "试炼场休息中，还需 " + ((RUN_COOLDOWN_MS - (now - lastRun) + 999) / 1000) + " 秒。");
            return;
        }
        participants.clear(); mobs.clear();
        for (Player p : Bukkit.getOnlinePlayers()) if (inside(p.getLocation()) && p.getGameMode() != GameMode.SPECTATOR)
            participants.add(p.getUniqueId());
        if (participants.isEmpty()) return;
        active = true; wave = 0; startedAt = now; nextWaveAt = now + 3000L;
        announce(ChatColor.GOLD + "试炼开始！每打完一波立即领取该波奖励；倒下也能保留已获得的奖励。");
    }
    private void tickArena() {
        if (!active) return;
        long now = System.currentTimeMillis();
        if (now - startedAt > RUN_TIMEOUT_MS) { finish(false, "试炼超时，怪物已清理。"); return; }
        mobs.removeIf(id -> {
            Entity e = Bukkit.getEntity(id);
            if (!(e instanceof LivingEntity living) || living.isDead() || !e.isValid()) return true;
            if (!inside(e.getLocation())) e.teleport(new Location(world(), X + 0.5, FLOOR + 1, Z + 0.5));
            return false;
        });
        if (mobs.isEmpty() && wave > 0 && nextWaveAt == 0L) {
            // Pay at the clear, rather than only after the whole run. A child who
            // falls in wave three keeps the rewards earned in waves one and two.
            rewardWave(wave);
            if (wave >= 3) { finish(true, "三波完成，全部奖励已发放！"); return; }
            nextWaveAt = now + 4000L;
            announce(ChatColor.GREEN + "这一波结束，下一波即将开始。");
        }
        boolean anyone = false;
        for (UUID id : participants) {
            Player p = Bukkit.getPlayer(id);
            if (p != null && !p.isDead() && inside(p.getLocation())) { anyone = true; break; }
        }
        if (!anyone) { finish(false, "队伍已离开或倒下，试炼结束；已领的波次奖励会保留。"); return; }
        if (mobs.isEmpty() && nextWaveAt != 0L && now >= nextWaveAt) spawnWave();
    }
    private void spawnWave() {
        wave++; nextWaveAt = 0L;
        EntityType[] types = switch (wave) {
            case 1 -> new EntityType[]{EntityType.ZOMBIE, EntityType.ZOMBIE, EntityType.ZOMBIE};
            case 2 -> new EntityType[]{EntityType.ZOMBIE, EntityType.ZOMBIE, EntityType.SPIDER, EntityType.SPIDER};
            default -> new EntityType[]{EntityType.ZOMBIE, EntityType.HUSK, EntityType.HUSK, EntityType.SPIDER, EntityType.SKELETON};
        };
        int[][] spots = {{-7, -5}, {7, -5}, {-7, 6}, {7, 6}, {0, 7}};
        for (int i = 0; i < types.length; i++) {
            Location at = new Location(world(), X + spots[i][0] + 0.5, FLOOR + 1, Z + spots[i][1] + 0.5);
            Entity e = world().spawnEntity(at, types[i]);
            e.addScoreboardTag(ARENA_TAG);
            e.getPersistentDataContainer().set(mobKey, PersistentDataType.BYTE, (byte) 1);
            if (e instanceof LivingEntity living) living.setRemoveWhenFarAway(false);
            mobs.add(e.getUniqueId());
        }
        announce(ChatColor.RED + "第 " + wave + "/3 波：" + types.length + " 只怪物！");
    }
    private void announce(String message) {
        for (Player p : Bukkit.getOnlinePlayers()) if (inside(p.getLocation())) p.sendMessage(message);
    }
    private void rewardWave(int clearedWave) {
        ItemStack[] rewards = switch (clearedWave) {
            case 1 -> new ItemStack[]{new ItemStack(Material.IRON_INGOT), new ItemStack(Material.BREAD, 2)};
            case 2 -> new ItemStack[]{new ItemStack(Material.EMERALD), new ItemStack(Material.IRON_INGOT), new ItemStack(Material.BREAD, 2)};
            case 3 -> new ItemStack[]{new ItemStack(Material.EMERALD, 2)};
            default -> throw new IllegalArgumentException("Unexpected arena wave: " + clearedWave);
        };
        int experience = clearedWave == 3 ? 10 : 5;
        String items = switch (clearedWave) {
            case 1 -> "1 铁锭、2 面包";
            case 2 -> "1 绿宝石、1 铁锭、2 面包";
            case 3 -> "2 绿宝石";
            default -> throw new IllegalArgumentException("Unexpected arena wave: " + clearedWave);
        };
        int paid = 0;
        for (UUID id : participants) {
            Player p = Bukkit.getPlayer(id);
            if (p == null || p.isDead() || !inside(p.getLocation())) continue;
            ItemStack[] copies = new ItemStack[rewards.length];
            for (int i = 0; i < rewards.length; i++) copies[i] = rewards[i].clone();
            Map<Integer, ItemStack> leftover = p.getInventory().addItem(copies);
            for (ItemStack item : leftover.values()) p.getWorld().dropItemNaturally(p.getLocation(), item);
            p.giveExp(experience);
            p.sendMessage(ChatColor.GOLD + "第 " + clearedWave + "/3 波奖励：" + items + "、" + experience + " 经验，已入背包！"
                    + (leftover.isEmpty() ? "" : "背包已满，剩余物品掉在脚边。"));
            p.sendTitle(ChatColor.GOLD + "第 " + clearedWave + " 波过关", ChatColor.YELLOW + "奖励已领取", 5, 45, 10);
            p.saveData();
            paid++;
        }
        getLogger().info("Arena wave reward: wave=" + clearedWave + ", recipients=" + paid);
    }
    private void finish(boolean won, String message) {
        if (!active) return;
        StringBuilder positions = new StringBuilder();
        for (UUID id : participants) {
            Player p = Bukkit.getPlayer(id);
            positions.append(id).append('=').append(p == null ? "offline" : p.getLocation().toVector()).append(';');
        }
        getLogger().info("Arena finished: won=" + won + ", wave=" + wave + ", reason=" + message + ", players=" + positions);
        if (won) for (UUID id : participants) {
            Player p = Bukkit.getPlayer(id);
            if (p == null || p.isDead() || !inside(p.getLocation())) continue;
            teachArenaSkills(p);
        }
        cleanupMobs();
        announce((won ? ChatColor.GREEN : ChatColor.YELLOW) + message);
        active = false; wave = 0; nextWaveAt = 0L;
        participants.clear();
        lastRun = System.currentTimeMillis();
        getConfig().set("last-run", lastRun);
        saveConfig();
    }
    void teachArenaSkills(Player p) {
        boolean taught = false;
        for (NamespacedKey key : new NamespacedKey[]{featherKey, nightKey}) if (!learned(p, key)) {
            p.getPersistentDataContainer().set(key, PersistentDataType.BYTE, (byte) 1);
            taught = true;
        }
        if (taught) {
            p.sendMessage(ChatColor.LIGHT_PURPLE + "女神传授了羽落与夜视；输入 /mycli goddess skills 查看。");
            p.saveData();
        }
    }
    private void cleanupMobs() {
        for (UUID id : mobs) {
            Entity e = Bukkit.getEntity(id);
            if (e != null) e.remove();
        }
        mobs.clear();
        World w = world();
        if (w != null && arenaBuilt) {
            for (Entity e : w.getNearbyEntities(new Location(w, X + 0.5, FLOOR + 1, Z + 0.5), 20, 12, 20))
                if (e.getScoreboardTags().contains(ARENA_TAG)) e.remove();
        }
    }
    private static boolean inEndPalaceSafeZone(Location at) {
        if (at == null || at.getWorld() == null || !"world_the_end".equals(at.getWorld().getName())) return false;
        return Math.abs(at.getX() - 1256.5) <= 18.0 && Math.abs(at.getZ() + 291.5) <= 18.0
                && at.getY() >= 100.0 && at.getY() <= 118.0;
    }
    private static boolean inAincrad01SafeZone(Location at) {
        if (at == null || at.getWorld() == null || !"aincrad".equals(at.getWorld().getName())) return false;
        return at.getX() >= -351.0 && at.getX() <= -279.0 && at.getZ() >= -41.0 && at.getZ() <= 31.0
                && at.getY() >= 49.0 && at.getY() <= 107.0;
    }
    @EventHandler public void onNaturalSpawn(CreatureSpawnEvent event) {
        if (Boolean.TRUE.equals(DungeonWaveCatalog.SPAWNING.get())) return;
        if (arenaBuilt && event.getEntity() instanceof Monster && inside(event.getLocation())
                && event.getSpawnReason() != CreatureSpawnEvent.SpawnReason.CUSTOM) event.setCancelled(true);
        if (event.getEntity() instanceof org.bukkit.entity.Enemy && inEndPalaceSafeZone(event.getLocation())
                && event.getSpawnReason() != CreatureSpawnEvent.SpawnReason.CUSTOM) {
            event.setCancelled(true);
        }
        if (event.getEntity() instanceof org.bukkit.entity.Enemy && inAincrad01SafeZone(event.getLocation())
                && event.getSpawnReason() != CreatureSpawnEvent.SpawnReason.CUSTOM) {
            event.setCancelled(true);
        }
    }
    @EventHandler(priority = org.bukkit.event.EventPriority.HIGHEST)
    public void protectDungeonMobSpawn(CreatureSpawnEvent event) {
        if (Boolean.TRUE.equals(DungeonWaveCatalog.SPAWNING.get())) {
            event.setCancelled(false);
        }
    }
    @EventHandler(ignoreCancelled = true) public void onEndermanTeleport(EntityTeleportEvent event) {
        if (event.getEntity() instanceof org.bukkit.entity.Enderman && inEndPalaceSafeZone(event.getTo())) {
            event.setCancelled(true);
        }
    }
    @EventHandler public void onEntitiesLoad(EntitiesLoadEvent event) {
        if (protectedResidentUuids.isEmpty() || getServer().getPluginManager().getPlugin("NamedVillagers") != null) return;
        for (Entity entity : event.getEntities()) cleanLegacyNamedEntity(entity);
    }
    private void loadProtectedResidentUuids() {
        protectedResidentUuids.clear();
        java.io.File pluginsDir = getDataFolder().getParentFile();
        if (pluginsDir == null) return;
        java.io.File rosterFile = new java.io.File(pluginsDir, "QiandengVoice/resident-roster.json");
        if (rosterFile.isFile()) {
            try (var reader = java.nio.file.Files.newBufferedReader(rosterFile.toPath(), java.nio.charset.StandardCharsets.UTF_8)) {
                var root = com.google.gson.JsonParser.parseReader(reader).getAsJsonObject();
                var residents = root.has("residents") && root.get("residents").isJsonArray()
                        ? root.getAsJsonArray("residents") : new com.google.gson.JsonArray();
                for (var element : residents) {
                    if (!element.isJsonObject()) continue;
                    var row = element.getAsJsonObject();
                    for (String field : List.of("bodyUuid", "bodyId", "characterId", "uuid")) {
                        if (row.has(field) && row.get(field).isJsonPrimitive()) {
                            try { protectedResidentUuids.add(UUID.fromString(row.get(field).getAsString())); }
                            catch (IllegalArgumentException ignored) { }
                        }
                    }
                    if (row.has("body") && row.get("body").isJsonObject()) {
                        var body = row.getAsJsonObject("body");
                        for (String field : List.of("uuid", "bodyUuid", "bodyId")) {
                            if (body.has(field) && body.get(field).isJsonPrimitive()) {
                                try { protectedResidentUuids.add(UUID.fromString(body.get(field).getAsString())); }
                                catch (IllegalArgumentException ignored) { }
                            }
                        }
                    }
                }
            } catch (Exception ignored) { }
        }
        java.io.File questsConfig = new java.io.File(pluginsDir, "qiandeng-villager-quests/config.yml");
        if (questsConfig.isFile()) {
            try {
                var yaml = org.bukkit.configuration.file.YamlConfiguration.loadConfiguration(questsConfig);
                var villagers = yaml.getConfigurationSection("villagers");
                if (villagers != null) {
                    for (String key : villagers.getKeys(false)) {
                        String rawUuid = villagers.getString(key + ".entityUuid", "");
                        if (!rawUuid.isEmpty()) {
                            try { protectedResidentUuids.add(UUID.fromString(rawUuid)); }
                            catch (IllegalArgumentException ignored) { }
                        }
                    }
                }
            } catch (Exception ignored) { }
        }
    }
    private void cleanLegacyNamedEntity(Entity entity) {
        if (!(entity instanceof LivingEntity living)) return;
        if (living instanceof Player || living instanceof org.bukkit.entity.Tameable) return;
        if (living.hasMetadata("NPC") || living.hasMetadata("shopkeeper")) return;
        if (protectedResidentUuids.contains(living.getUniqueId())) return;
        String currentName = living.getCustomName();
        if (currentName != null && (currentName.contains("·") || currentName.contains("§"))) return;
        var pdc = living.getPersistentDataContainer();
        if (!pdc.has(LEGACY_NAMED_VILLAGER_KEY)) return;
        living.setCustomName(null);
        living.setCustomNameVisible(false);
        pdc.remove(LEGACY_NAMED_VILLAGER_KEY);
    }
    @EventHandler(priority = EventPriority.LOWEST) public void onWeedStart(BlockDamageEvent event) {
        if (housing != null && housing.enforce(event.getPlayer(), "break", event.getBlock().getLocation())) {
            event.setCancelled(true);
            return;
        }
        if (bypassBlockProtection(event.getPlayer(), event.getBlock().getLocation())) return;
        Block block = event.getBlock();
        // Never call breakNaturally before the dungeon damage guard sees a protected cell.
        if (dungeonBuildPolicy != null && DungeonBuildPolicy.fixedArena(dungeonBuildPolicy.domain(block.getLocation()))) return;
        if (event.getPlayer().getGameMode() != GameMode.SURVIVAL
                || !inVillage(block.getLocation()) || !VILLAGE_WEEDS.contains(block.getType())) return;
        if (guildStorage.deniesEdit(event.getPlayer(), block)) {
            event.setCancelled(true); guildStorage.denied(event.getPlayer(), "break", block.getLocation()); return;
        }
        if (lands.denyIfNeeded(event.getPlayer(), "break", block.getLocation())) { event.setCancelled(true); return; }
        event.setCancelled(true);
        block.breakNaturally(event.getPlayer().getInventory().getItemInMainHand());
    }
    @EventHandler(priority = EventPriority.HIGHEST) public void onBreak(BlockBreakEvent event) {
        if (housing != null && housing.enforce(event.getPlayer(), "break", event.getBlock().getLocation())) {
            event.setCancelled(true);
            return;
        }
        if (bypassBlockProtection(event.getPlayer(), event.getBlock().getLocation())) return;
        if (arenaBuilt && inBuild(event.getBlock().getLocation())) {
            event.setCancelled(true);
            protectionAdvisor.denied(event.getPlayer(), "break", event.getBlock().getLocation(), "arena", arenaProtectionArea(event.getBlock().getLocation()));
        }
    }
    private static boolean isCloudCitadelWorld(World world) {
        if (world == null) return false;
        return "qiandengji:cloud_citadel".equals(world.getKey().toString())
                || "cloud_citadel".equals(world.getName());
    }

    private void rescueFromCloudVoid(Player player) {
        if (player == null || !player.isOnline()) return;
        if (player.getGameMode() == GameMode.SPECTATOR || player.getGameMode() == GameMode.CREATIVE) return;
        World world = player.getWorld();
        if (!isCloudCitadelWorld(world)) return;
        long now = System.currentTimeMillis();
        if (now - voidRescueAt.getOrDefault(player.getUniqueId(), 0L) < 1500L) return;
        voidRescueAt.put(player.getUniqueId(), now);
        Location anchor = publicWarp("cloud");
        if (anchor == null || !isCloudCitadelWorld(anchor.getWorld())) {
            anchor = world.getSpawnLocation().clone().add(0.5, 0.2, 0.5);
        }
        Location target = anchor;
        try {
            var selected = new HomeLanding(player, anchor).select(at -> true);
            if (selected.found() && selected.destination() != null) target = selected.destination();
        } catch (RuntimeException ignored) { }
        final Location rescue = target;
        Bukkit.getScheduler().runTask(this, () -> {
            if (!player.isOnline()) return;
            player.setFallDistance(0f);
            player.setVelocity(new org.bukkit.util.Vector(0, 0, 0));
            player.setNoDamageTicks(Math.max(player.getNoDamageTicks(), 60));
            if (travelMagic != null) travelMagic.exemptSystemTeleport(player);
            player.teleport(rescue, org.bukkit.event.player.PlayerTeleportEvent.TeleportCause.PLUGIN);
            player.setFallDistance(0f);
            player.sendMessage(ChatColor.AQUA + "✦ 云海托举：你已安全回到千灯云城广场。");
        });
    }

    @EventHandler(priority = EventPriority.HIGHEST, ignoreCancelled = true)
    public void onCloudVoidMove(PlayerMoveEvent event) {
        if (event.getTo() == null || event.getTo().getY() >= 35.0) return;
        if (isCloudCitadelWorld(event.getTo().getWorld())) {
            rescueFromCloudVoid(event.getPlayer());
        }
    }

    @EventHandler(priority = EventPriority.HIGHEST) public void onVillagerDamage(EntityDamageEvent event) {
        if (event.getEntity() instanceof Player player
                && event.getCause() == EntityDamageEvent.DamageCause.VOID
                && isCloudCitadelWorld(player.getWorld())) {
            event.setCancelled(true);
            rescueFromCloudVoid(player);
            return;
        }
        if (event.getEntity() instanceof Villager && inVillage(event.getEntity().getLocation()))
            event.setCancelled(true);
    }
    @EventHandler public void onPlace(BlockPlaceEvent event) {
        if (housing != null) {
            var affected = event instanceof org.bukkit.event.block.BlockMultiPlaceEvent multi
                    ? multi.getReplacedBlockStates() : List.of(event.getBlockReplacedState());
            for (var block : affected) {
                if (housing.enforce(event.getPlayer(), "place", block.getLocation(), publicFarm.permits(event))) {
                    event.setCancelled(true);
                    return;
                }
            }
        }
        if (bypassBlockProtection(event.getPlayer(), event.getBlock().getLocation())) return;
        if (arenaBuilt && inBuild(event.getBlock().getLocation())) {
            event.setCancelled(true);
            protectionAdvisor.denied(event.getPlayer(), "place", event.getBlock().getLocation(), "arena", arenaProtectionArea(event.getBlock().getLocation()));
        }
    }
    @EventHandler public void onHousingBucketEmpty(org.bukkit.event.player.PlayerBucketEmptyEvent event) {
        if (housing != null && housing.enforce(event.getPlayer(), "bucket", event.getBlock().getLocation()))
            event.setCancelled(true);
    }
    @EventHandler public void onEntityChange(EntityChangeBlockEvent event) {
        if (arenaBuilt && inBuild(event.getBlock().getLocation())) event.setCancelled(true);
    }
    @EventHandler public void onBurn(BlockBurnEvent event) {
        if (arenaBuilt && inBuild(event.getBlock().getLocation())) event.setCancelled(true);
    }
    @EventHandler public void onIgnite(BlockIgniteEvent event) {
        if (arenaBuilt && inBuild(event.getBlock().getLocation())) event.setCancelled(true);
    }
    @EventHandler public void onFlow(BlockFromToEvent event) {
        if (arenaBuilt && inBuild(event.getToBlock().getLocation())) event.setCancelled(true);
    }
    @EventHandler public void onExplosion(EntityExplodeEvent event) {
        if (arenaBuilt) event.blockList().removeIf(b -> inBuild(b.getLocation()));
    }
    @EventHandler public void onBlockExplosion(BlockExplodeEvent event) {
        if (arenaBuilt) event.blockList().removeIf(b -> inBuild(b.getLocation()));
    }
    @Override public List<String> onTabComplete(CommandSender sender, Command command, String alias, String[] args) {
        List<String> economy=EconomyPresentation.complete(args);if(economy!=null)return economy;
        if (args.length == 2 && args[0].equalsIgnoreCase("inventory")) return List.of("status", "refresh", "item", "tidy", "clean", "store", "donate");
        if (args.length >= 3 && args[0].equalsIgnoreCase("inventory") && args[1].equalsIgnoreCase("store")
                && args[args.length - 1].startsWith("--")) {
            return List.of("--keep", "--include-hotbar", "--dry-run", "--json").stream().filter(option -> option.startsWith(args[args.length - 1])).toList();
        }
        if (args.length == 2 && args[0].equalsIgnoreCase("dungeon")) return List.of("list", "info", "travel", "start", "join", "status", "resume", "leave", "claim", "menu", "choose");
        if (args.length == 3 && args[0].equalsIgnoreCase("dungeon")) return siteDungeons.ids();
        if (args.length == 4 && args[0].equalsIgnoreCase("dungeon") && args[1].equalsIgnoreCase("start")) return List.of("normal", "adventure", "apocalypse");
        if (args.length == 2 && args[0].equalsIgnoreCase("profession")) return List.of("status", "list", "menu", "choose", "leave");
        if (args.length == 3 && args[0].equalsIgnoreCase("profession") && Set.of("choose", "leave").contains(args[1]))
            return professions.roleIds();
        if (args.length == 2 && args[0].equalsIgnoreCase("status")) return List.of("full");
        if (args.length == 2 && args[0].equalsIgnoreCase("skills")) return List.of("status", "list", "explain", "mine", "menu", "wheel", "learnmenu", "points", "learn", "upgrade", "prepare", "unprepare", "respec", "info");
        if (args.length == 2 && args[0].equalsIgnoreCase("menu")) return List.of("quick", "places", "wheel");
        if (args.length == 3 && args[0].equalsIgnoreCase("skills") && args[1].equalsIgnoreCase("status")) {
            List<String> choices=new ArrayList<>(List.of("mine","all"));choices.addAll(SpellGuide.entries().stream().map(SpellGuide.Entry::id).toList());return choices;
        }
        if (args.length == 3 && args[0].equalsIgnoreCase("skills")) return SpellGuide.entries().stream().map(SpellGuide.Entry::id).toList();
        if (args.length == 2 && args[0].equalsIgnoreCase("land")) return List.of("here", "list", "info", "menu", "members", "trust", "untrust", "manage", "board");
        if (args.length == 3 && args[0].equalsIgnoreCase("land") && List.of("info", "members", "trust", "untrust", "manage", "board").contains(args[1].toLowerCase(Locale.ROOT))) return lands.ids();
        if (args.length == 4 && args[0].equalsIgnoreCase("land") && args[1].equalsIgnoreCase("trust")) return Bukkit.getOnlinePlayers().stream().map(Player::getName).toList();
        if (args.length == 1) return AgentCliCatalog.roots();
        if (args.length == 2 && args[0].equalsIgnoreCase("list")) return AgentCliCatalog.filters();
        if (args.length == 2 && args[0].equalsIgnoreCase("spells")) return List.of("list", "explain");
        if (args.length == 3 && args[0].equalsIgnoreCase("spells") && args[1].equalsIgnoreCase("explain"))
            return SpellGuide.entries().stream().map(SpellGuide.Entry::id).toList();
        if (args.length == 2 && args[0].equalsIgnoreCase("coach")) return List.of("status", "next", "guide", "lessons", "enroll", "cancel", "menu", "later", "on", "off");
        if (args.length == 2 && args[0].equalsIgnoreCase("progress")) return List.of("all", "main", "training", "guild", "challenge");
        if (args.length == 2 && args[0].equalsIgnoreCase("challenge")) return List.of("list", "info", "menu", "create", "start", "join", "status", "result", "history", "cancel", "--help");
        if (args.length == 2 && args[0].equalsIgnoreCase("capabilities")) return List.of("list", "info");
        if (args.length == 3 && args[0].equalsIgnoreCase("capabilities") && args[1].equalsIgnoreCase("info")) return AgentCliCatalog.ids();
        if (args.length == 2 && args[0].equalsIgnoreCase("pvp"))
            return List.of("status", "join", "leave", "lobby", "board", "menu");
        if (args.length == 2 && args[0].equalsIgnoreCase("skillbook")) return List.of("list", "use");
        if (args.length == 2 && (args[0].equalsIgnoreCase("explain") || args[0].equalsIgnoreCase("help")))
            return AgentCliCatalog.ids();
        if (args.length == 2 && args[0].equalsIgnoreCase("protect")) return List.of("break", "place", "sow", "container", "use", "batch", "--help");
        if (args.length == 3 && args[0].equalsIgnoreCase("protect") && args[1].equalsIgnoreCase("sow")) return List.of("wheat", "carrots", "potatoes", "beetroots");
        if (args.length == 3 && args[0].equalsIgnoreCase("protect") && args[1].equalsIgnoreCase("batch")) return List.of("break", "place", "container", "use");
        if (args.length == 4 && args[0].equalsIgnoreCase("protect") && args[1].equalsIgnoreCase("batch")) return List.of("--box");
        if (args.length == 2 && args[0].equalsIgnoreCase("guide"))
            return List.of("start", "next", "onboarding", "explore", "farming", "build", "combat", "magic", "gear", "guild", "dungeon", "team", "menu");
        if (args.length == 2 && args[0].equalsIgnoreCase("imprint")) {
            List<String> choices = new ArrayList<>(List.of("list", "weapon"));
            choices.addAll(FOCUS_SPELLS.stream().map(FocusSpell::id).filter(id -> !id.contains(" ")).toList());
            choices.addAll(professions.ids());
            return choices;
        }
        if (args.length == 3 && args[0].equalsIgnoreCase("imprint") && args[1].equalsIgnoreCase("weapon"))
            return List.of("list", "random", "guard", "skirmish");
        if (args.length == 3 && args[0].equalsIgnoreCase("imprint") && args[1].equalsIgnoreCase("prospect"))
            return FOCUS_SPELLS.stream().map(FocusSpell::id).filter(id -> id.startsWith("prospect "))
                    .map(id -> id.substring("prospect ".length())).toList();
        if (args.length == 2 && args[0].equalsIgnoreCase("focus")) return List.of("give", "list", "menu", "bind");
        if (args.length == 3 && args[0].equalsIgnoreCase("focus") && args[1].equalsIgnoreCase("bind")) {
            List<String> choices = new ArrayList<>(FOCUS_SPELLS.stream().map(FocusSpell::id).filter(id -> !id.contains(" ")).toList());
            choices.addAll(professions.ids()); return choices;
        }
        if (args.length == 4 && args[0].equalsIgnoreCase("focus") && args[1].equalsIgnoreCase("bind")
                && args[2].equalsIgnoreCase("prospect"))
            return FOCUS_SPELLS.stream().map(FocusSpell::id).filter(id -> id.startsWith("prospect "))
                    .map(id -> id.substring("prospect ".length())).toList();
        if (args.length == 2 && args[0].equalsIgnoreCase("locate")) {
            List<String> choices = new ArrayList<>(List.of("list", "nearest", "off", "tp"));
            if (sender instanceof Player viewer) TeammateDirectory.list(viewer).forEach(target -> choices.add(target.name()));
            return choices;
        }
        if (args.length == 3 && args[0].equalsIgnoreCase("locate") && args[1].equalsIgnoreCase("tp")) {
            List<String> choices = new ArrayList<>(List.of("nearest"));
            if (sender instanceof Player viewer) TeammateDirectory.list(viewer).forEach(target -> choices.add(target.name()));
            return choices;
        }
        if (args.length == 2 && args[0].equalsIgnoreCase("cast")) {
            List<String> choices = new ArrayList<>(List.of("home", "support", "blink", "selfheal", "heal", "food", "give", "fireworks", "starbolt", "frostnova", "flamewave", "prospect", "leap", "flight", "sense", "feather", "night"));
            choices.addAll(professions.ids()); return choices;
        }
        if (args.length == 3 && args[0].equalsIgnoreCase("cast") && args[1].equalsIgnoreCase("prospect")) return List.of("all", "coal", "iron", "copper", "gold", "gems", "diamond", "redstone", "ancient");
        if (args.length == 3 && args[0].equalsIgnoreCase("cast") && args[1].equalsIgnoreCase("give")) return List.of("bread", "torch", "oak_log", "cobblestone", "crafting_table", "chest", "cake", "glass");
        if (args.length == 2 && args[0].equalsIgnoreCase("goddess")) return List.of("skills", "learn", "pray");
        if (args.length == 3 && args[0].equalsIgnoreCase("goddess") && args[1].equalsIgnoreCase("learn")) return List.of("feather", "night");
        if (args.length == 2 && args[0].equalsIgnoreCase("goto")) {
            List<String> places = publicTravelIds();
            places.add("personal:"); places.add("shared:");
            places.addAll(landmarks.targets());
            if (sender instanceof Player player) places.addAll(waypoints.names(player).stream().map(name -> "personal:" + name).toList());
            return places;
        }
        if (args.length == 2 && args[0].equalsIgnoreCase("arena"))
            return dungeon != null && dungeon.isBuilt()
                    ? List.of("difficulty", "entrance", "start", "rest", "status", "next", "shop", "rewards", "stash", "leave") : List.of("start", "status", "leave");
        if (args.length == 3 && args[0].equalsIgnoreCase("arena") && args[1].equalsIgnoreCase("difficulty"))
            return List.of("auto", "normal", "adventure", "apocalypse");
        if (args.length == 3 && args[0].equalsIgnoreCase("arena") && args[1].equalsIgnoreCase("stash"))
            return List.of("summary", "list", "inventory", "pages", "page", "putslot", "put", "take");
        if (args.length == 2 && args[0].equalsIgnoreCase("guild"))
            return List.of("hall", "board", "menu", "join", "status", "accept", "abandon", "claim", "rewards");
        if (args.length == 2 && args[0].equalsIgnoreCase("life"))
            return List.of("board", "menu", "status", "locations", "visit", "accept", "claim", "abandon", "write");
        if (args.length == 3 && args[0].equalsIgnoreCase("life") && args[1].equalsIgnoreCase("visit"))
            return List.of("harvest", "harbor", "workshop", "library");
        if (args.length == 2 && args[0].equalsIgnoreCase("village"))
            return List.of("threat", "support", "villagers");
        if (args.length == 2 && args[0].equalsIgnoreCase("trade"))
            return List.of("menu", "list", "find", "buy", "sell", "info", "locate", "stop", "hall");
        if (args.length == 3 && args[0].equalsIgnoreCase("life") && args[1].equalsIgnoreCase("accept"))
            return List.of("gourmet_bread", "angler_catch", "builder_home", "author_story", "tinkerer_light", "trader_supply");
        if (args.length == 3 && args[0].equalsIgnoreCase("guild") && args[1].equalsIgnoreCase("accept"))
            return List.of("first_step", "pest_control", "deep_explorer", "treasure_vault");
        if (args.length == 2 && args[0].equalsIgnoreCase("waypoint"))
            return List.of("add", "update", "remove", "rename", "share", "unshare", "list", "shared", "menu", "cancel");
        if (args.length == 2 && args[0].equalsIgnoreCase("landmark"))
            return List.of("list", "mine", "info", "menu", "publish", "update", "unpublish", "cancel");
        if (args.length == 3 && args[0].equalsIgnoreCase("landmark") && sender instanceof Player player)
            return args[1].equalsIgnoreCase("info") ? lands.ids() : lands.landmarkLands(player);
        if (args.length == 3 && args[0].equalsIgnoreCase("waypoint")
                && List.of("update", "remove", "rename", "share", "unshare").contains(args[1].toLowerCase(Locale.ROOT))
                && sender instanceof Player player) return waypoints.names(player);
        return new ArrayList<>();
    }
}
