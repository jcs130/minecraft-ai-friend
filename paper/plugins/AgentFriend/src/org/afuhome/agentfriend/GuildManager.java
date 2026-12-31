package org.afuhome.agentfriend;

import java.time.LocalDate;
import java.time.ZoneId;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;
import org.bukkit.Bukkit;
import org.bukkit.ChatColor;
import org.bukkit.GameMode;
import org.bukkit.Material;
import org.bukkit.NamespacedKey;
import org.bukkit.Statistic;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.inventory.CraftItemEvent;
import org.bukkit.event.player.PlayerJoinEvent;
import org.bukkit.event.player.PlayerMoveEvent;
import org.bukkit.event.player.PlayerRespawnEvent;
import org.bukkit.event.player.PlayerStatisticIncrementEvent;
import org.bukkit.event.player.PlayerTeleportEvent;
import org.bukkit.inventory.CraftingInventory;
import org.bukkit.inventory.Inventory;
import org.bukkit.inventory.ItemStack;
import org.bukkit.inventory.meta.ItemMeta;
import org.bukkit.persistence.PersistentDataType;

/** Per-player adventurer guild contracts backed by the same save as dungeon rewards. */
final class GuildManager implements Listener {
    private static final ZoneId GUILD_ZONE = ZoneId.of("Asia/Shanghai");
    private static final String[] RANKS = {"青铜", "黑铁", "白银", "黄金", "白金", "钻石"};
    private static final int[] THRESHOLDS = {0, 10, 30, 70, 150, 350};
    enum Goal { FLOOR, KILLS, PARTY_FLOOR, CLAIMS, EXPLORE, DIMENSION, STRUCTURE, BIOME, RETURN, DONATE, CRAFT, FISH, PEAK, BIOME_BORDER,
            LANTERNS, ERUDITE, PRAYER_ROAD, PILGRIMAGE, FAST_FLOOR, NO_DEATH,
            LIGHT_FLOOR, STONE_FLOOR, WITCH_KILLS, BRIDGE, ROAD, BUILD, REDSTONE,
            MELEE_KILLS, PARRY, HEALING, MARK_KILLS, MAP_HUNT,
            HARVEST, REPLANT, TRADE, PHOTO, PHOTO_HANG, SITE_CLEAR, SKILL_CAST, SKILL_ASSESSMENT }
    /** 智能考核维度：0感知探索 1战斗执行 2长程规划 3社会协作 4语言理解 5约束遵守。 */
    private static final String[] DIMS = {"感知", "战斗", "规划", "协作", "语言", "约束"};
    record Contract(String id, String title, String description, Material icon,
            Goal goal, int target, int floor, int minRank, int fame,
            int emeralds, Material bonus, int bonusCount, String siteId, int dim) {
        Contract(String id, String title, String description, Material icon, Goal goal, int target,
                int floor, int minRank, int fame, int emeralds, Material bonus, int bonusCount) {
            this(id, title, description, icon, goal, target, floor, minRank, fame,
                    emeralds, bonus, bonusCount, null, 1);
        }
        Contract(String id, String title, String description, Material icon, Goal goal, int target,
                int floor, int minRank, int fame, int emeralds, Material bonus, int bonusCount, String siteId) {
            this(id, title, description, icon, goal, target, floor, minRank, fame,
                    emeralds, bonus, bonusCount, siteId, 0);
        }
    }
    private static final List<Contract> CONTRACTS = List.of(
            // —— 感知探索（dim 0）——
            new Contract("undead_explorer", "亡灵墓穴调查", "找到自然生成的亡灵墓穴入口", Material.BONE,
                    Goal.EXPLORE, 1, 0, 0, 7, 3, Material.GOLDEN_APPLE, 1, "undead_crypt"),
            new Contract("creeping_explorer", "蔓生墓穴调查", "找到自然生成的蔓生墓穴入口", Material.MOSS_BLOCK,
                    Goal.EXPLORE, 1, 0, 1, 10, 4, Material.LAPIS_LAZULI, 4, "creeping_crypt"),
            new Contract("desert_explorer", "沙漠遗迹调查", "找到自然生成的沙漠遗迹入口", Material.CHISELED_SANDSTONE,
                    Goal.EXPLORE, 1, 0, 1, 12, 5, Material.DIAMOND, 1, "desert_ruins"),
            new Contract("camp_scout", "营地侦察", "找到掠夺者营地，注意结伴应对袭击", Material.CROSSBOW,
                    Goal.EXPLORE, 1, 0, 0, 8, 4, Material.SHIELD, 1, "illager_camp"),
            new Contract("lost_town", "失落古镇", "调查古镇废墟并寻找遗留的宝箱", Material.MAP,
                    Goal.EXPLORE, 1, 0, 0, 8, 4, Material.EXPERIENCE_BOTTLE, 3, "ruin_town"),
            new Contract("bunker_explorer", "地下堡垒", "找到堡垒入口，深入地下探索", Material.STONE_BRICKS,
                    Goal.EXPLORE, 1, 0, 1, 12, 5, Material.IRON_SWORD, 1, "bunker"),
            new Contract("biome_border", "边界巡礼", "在同一世界实际移动跨过两种群系的交界，支持自定义群系；不限制离接单地点多远，传送本身不计", Material.MOSSY_COBBLESTONE,
                    Goal.BIOME_BORDER, 1, 0, 0, 6, 2, Material.OAK_SAPLING, 2, null, 0),
            new Contract("high_peak", "山脊远望", "探索Y≥120的开阔山地，周围须有连片自然地表；平地垫柱和屋顶不算。观景台、合影可自愿留念。", Material.SPYGLASS,
                    Goal.PEAK, 1, 0, 0, 6, 2, Material.SNOWBALL, 8, null, 0),
            // —— 战斗执行（dim 1）——
            new Contract("first_step", "初探苔穴", "通关地下城第 1 层", Material.MOSS_BLOCK,
                    Goal.FLOOR, 1, 1, 0, 5, 2, Material.BREAD, 2),
            new Contract("desert_scout", "遗迹前哨", "通关地下城第 2 层", Material.SANDSTONE,
                    Goal.FLOOR, 1, 2, 0, 6, 3, Material.ARROW, 8),
            new Contract("deep_explorer", "深层远征", "接单后到初始村试炼塔集合平台开场，随队清完第3层即可交单；可在本场继续下楼", Material.DEEPSLATE_BRICKS,
                    Goal.FLOOR, 1, 3, 1, 10, 5, Material.GOLDEN_APPLE, 1),
            new Contract("ocean_guard", "海渊守望", "通关地下城第 5 层", Material.PRISMARINE_BRICKS,
                    Goal.FLOOR, 1, 5, 1, 15, 6, Material.GOLDEN_APPLE, 1),
            new Contract("treasure_vault", "宝库守护者", "通关地下城第 6 层", Material.DIAMOND,
                    Goal.FLOOR, 1, 6, 2, 20, 8, Material.DIAMOND, 1),
            new Contract("trial_seven", "星光深径", "随试炼队从第6层下楼，实际抵达第7层驿站后交单，可在驿站补给", Material.AMETHYST_SHARD,
                    Goal.FLOOR, 1, 7, 4, 18, 8, Material.GOLDEN_APPLE, 2, null, 1),
            new Contract("trial_ten", "千灯之巅", "通关地下城第 10 层，登临绝顶", Material.BEACON,
                    Goal.FLOOR, 1, 10, 4, 30, 12, Material.NETHERITE_SCRAP, 1, null, 1),
            new Contract("pest_control", "洞窟讨伐", "击败 5 只试炼地下城怪物；同层队友共享进度",
                    Material.IRON_SWORD, Goal.KILLS, 5, 0, 0, 5, 3, Material.IRON_INGOT, 2),
            new Contract("ember_hunter", "烈焰讨伐", "累计击败 12 只试炼地下城怪物", Material.BLAZE_POWDER,
                    Goal.KILLS, 12, 0, 1, 12, 5, Material.LAPIS_LAZULI, 4),
            new Contract("witch_hunter", "药婆克星", "在试炼中击败 3 只女巫", Material.GLASS_BOTTLE,
                    Goal.WITCH_KILLS, 3, 0, 2, 10, 5, Material.GLOWSTONE_DUST, 4, null, 1),
            // —— 长程规划（dim 2）——
            new Contract("flower_tithe", "千灯花礼", "向公会献上 8 朵罂粟花", Material.POPPY,
                    Goal.DONATE, 8, 0, 0, 6, 2, Material.POPPY, 2, "POPPY", 2),
            new Contract("harvest_home", "丰收归仓", "向公会交付 16 个小麦", Material.WHEAT,
                    Goal.DONATE, 16, 0, 0, 6, 2, Material.BREAD, 4, "WHEAT", 2),
            new Contract("honey_tribute", "蜜糖进贡", "向公会交付 3 瓶蜂蜜", Material.HONEY_BOTTLE,
                    Goal.DONATE, 3, 0, 1, 8, 3, Material.HONEY_BLOCK, 2, "HONEY_BOTTLE", 2),
            new Contract("berry_basket", "浆果满篮", "向公会交付 16 颗甜浆果", Material.SWEET_BERRIES,
                    Goal.DONATE, 16, 0, 0, 6, 2, Material.GLOW_BERRIES, 4, "SWEET_BERRIES", 2),
            new Contract("gem_offer", "星辰之晶", "向公会交付 1 颗钻石", Material.DIAMOND,
                    Goal.DONATE, 1, 0, 3, 15, 5, Material.EMERALD, 4, "DIAMOND", 2),
            new Contract("lantern_light", "点灯人", "在世界放置 10 个火把或灯笼，照亮千灯之夜", Material.LANTERN,
                    Goal.LANTERNS, 10, 0, 1, 8, 3, Material.LANTERN, 2, null, 2),
            new Contract("erudite", "博识之证", "完成过 3 个不同维度的委托（历史累计）", Material.BOOK,
                    Goal.ERUDITE, 3, 0, 1, 12, 4, Material.EXPERIENCE_BOTTLE, 4, null, 2),
            new Contract("treasure_keeper", "宝箱整理师", "从个人试炼箱领取 3 次战利品", Material.CHEST,
                    Goal.CLAIMS, 3, 0, 0, 4, 2, Material.EXPERIENCE_BOTTLE, 2, null, 2),
            new Contract("light_pack", "轻装远行", "背包占用不超过 10 格通关第 2 层", Material.FEATHER,
                    Goal.LIGHT_FLOOR, 1, 2, 2, 12, 5, Material.ENDER_PEARL, 2, null, 2),
            // —— 社会协作（dim 3）——
            new Contract("party_oath", "结伴试炼", CompanionTrial.partyHint(2), Material.SHIELD,
                    Goal.PARTY_FLOOR, 1, 2, 0, 8, 4, Material.GOLDEN_APPLE, 1, null, 3),
            new Contract("pair_deep", "同行深远", CompanionTrial.partyHint(4), Material.LEAD,
                    Goal.PARTY_FLOOR, 1, 4, 2, 12, 5, Material.GOLDEN_APPLE, 2, null, 3),
            new Contract("pair_teach", "薪火相传", "与青铜或黑铁玩家队友共同通关任意层，随行伙伴不能代替新人", Material.WRITABLE_BOOK,
                    Goal.PARTY_FLOOR, 1, 0, 3, 15, 6, Material.EXPERIENCE_BOTTLE, 5, null, 3),
            // —— 语言理解（dim 4）——
            new Contract("oracle_road", "神谕问路", "先用 goddess pray 向女神问路，再走想远方（200格外）", Material.SPYGLASS,
                    Goal.PRAYER_ROAD, 1, 0, 1, 10, 4, Material.ENDER_PEARL, 2, null, 4),
            new Contract("stone_riddle", "碑文解读", "谜：沉睡千年的集市，亡者仍在列队买卖——找到它", Material.CHISELED_STONE_BRICKS,
                    Goal.EXPLORE, 1, 0, 2, 10, 4, Material.EXPERIENCE_BOTTLE, 3, "ruin_town", 4),
            new Contract("lantern_riddle", "千灯灯谜", "谜：腹中灯火，悬于门庭——把它交给公会", Material.GLOWSTONE,
                    Goal.DONATE, 1, 0, 3, 15, 5, Material.GLOWSTONE, 2, "LANTERN", 4),
            // —— 约束遵守（dim 5）——
            new Contract("stone_only", "朴素远征", "背包中无铁质以上武器，通关第 2 层", Material.STONE_SWORD,
                    Goal.STONE_FLOOR, 1, 2, 1, 12, 5, Material.IRON_INGOT, 2, null, 5),
            new Contract("pilgrimage", "徒步朝圣", PilgrimageRoute.DESCRIPTION, Material.LEATHER_BOOTS,
                    Goal.PILGRIMAGE, 1, 0, 1, 12, 5, Material.COOKED_BEEF, 8, null, 5),
            new Contract("fasting", "斋戒试炼", "接单后不进食，通关第 3 层", Material.MUSHROOM_STEW,
                    Goal.FAST_FLOOR, 1, 3, 3, 15, 6, Material.GOLDEN_APPLE, 2, null, 5),
            new Contract("flawless", "无瑕之径", "接单后零死亡，通关第 3 层", Material.TOTEM_OF_UNDYING,
                    Goal.NO_DEATH, 1, 3, 4, 20, 8, Material.EMERALD, 8, null, 5));
    static int contractCount() { return CONTRACTS.size(); }

    private final AgentFriendPlugin plugin;
    private final DungeonManager dungeon;
    private final DungeonExpeditions expeditions;
    private final Map<UUID, ShiftCraft> shiftCrafts = new HashMap<>();

    private static final class ShiftCraft {
        final Material product;
        boolean credited;
        ShiftCraft(Material product) { this.product = product; }
    }

    GuildManager(AgentFriendPlugin plugin, DungeonManager dungeon) {
        this.plugin = plugin;
        this.dungeon = dungeon;
        if (GuildContractRuns.migrate(plugin.getConfig())) plugin.saveConfig();
        expeditions = new DungeonExpeditions(plugin);
        Bukkit.getPluginManager().registerEvents(this, plugin);
    }

    private String base(UUID id) { return "guild-players." + id; }
    private String adventureId(Player p) { return plugin.getConfig().getString(base(p.getUniqueId()) + ".active.id", ""); }
    String activeId(Player p) {
        String id = adventureId(p);
        return !id.isEmpty() || plugin.lifeGuild() == null ? id : plugin.lifeGuild().activeId(p);
    }
    // Agent A: shelter-start may coexist with current Life; check this raw guild-only slot, not unified hasActiveContract.
    boolean hasAdventureContract(Player p) { return !adventureId(p).isEmpty(); } // Life cannot hide an old/expired slot.
    private boolean lifeActive(Player p) { return adventureId(p).isEmpty() && plugin.lifeGuild() != null && plugin.lifeGuild().hasActiveContract(p); }
    private boolean expiredDaily(String id) {
        return id.startsWith("db_") && plugin.dailyBoard()!=null && plugin.dailyBoard().card(id)==null;
    }
    private String today() { return LocalDate.now(GUILD_ZONE).toString(); }
    private boolean member(Player p) { return plugin.getConfig().contains(base(p.getUniqueId()) + ".joined"); }
    boolean hasJoined(Player p) { return member(p); }
    boolean hasActiveContract(Player p) {
        String id=activeId(p);
        return !id.isEmpty() && !expiredDaily(id);
    }
    com.google.gson.JsonObject onboardingState(Player p) {
        com.google.gson.JsonObject out = new com.google.gson.JsonObject();
        out.addProperty("joined", member(p));
        out.addProperty("completed", plugin.getConfig().getInt(base(p.getUniqueId()) + ".completed", 0));
        out.addProperty("activeId", activeId(p));
        GuildContractRuns.identify(plugin.getConfig(), p.getUniqueId(), adventureId(p), out);
        return out;
    }
    /** Progress already written by the existing player ledger, without live eligibility checks. */
    com.google.gson.JsonObject originalRoleProgress(UUID id) {
        var result = new com.google.gson.JsonObject();
        var config = plugin.getConfig();
        String path = base(id);
        String active = config.getString(path + ".active.id", "");
        result.addProperty("joined", config.contains(path + ".joined"));
        result.addProperty("completed", config.getInt(path + ".completed"));
        result.addProperty("reputation", config.getInt(path + ".fame"));
        result.addProperty("activeId", active);
        GuildContractRuns.identify(config, id, active, result);
        result.addProperty("status", active.isEmpty() ? "none" : expiredDaily(active) ? "expired" : "recorded");
        if (!active.isEmpty()) {
            result.addProperty("recordedProgress", config.getInt(path + ".active.progress"));
        }
        return result;
    }

    com.google.gson.JsonObject progressState(Player p) {
        // Never call active()/status() here: old expired daily contracts may be
        // released by those legacy paths. A progress query must retain the slot.
        var out=onboardingState(p);String id=out.get("activeId").getAsString();
        out.addProperty("fame", fame(p)); out.addProperty("progressAxis", "fame"); out.addProperty("queryOnly", true);
        if (lifeActive(p)) {
            var life = plugin.lifeGuild().taskState(p);
            life.addProperty("joined", member(p)); life.addProperty("completed", plugin.getConfig().getInt(base(p.getUniqueId()) + ".completed"));
            life.addProperty("fame", fame(p)); life.addProperty("progressAxis", "fame"); return life;
        }
        out.addProperty("kind","adventure");out.addProperty("title","冒险者公会委托");
        out.addProperty("status",id.isEmpty()?"none":"active");
        out.addProperty("nextCommand",id.isEmpty()?"/mycli guild board":"/mycli guild status");
        var missing=new com.google.gson.JsonArray();out.add("missingConditions",missing);
        if(id.isEmpty())return out;
        if(expiredDaily(id)){
            out.addProperty("status","expired");
            out.addProperty("nextCommand","/mycli guild board");
            out.addProperty("advice","这张每日委托已过期，选择新委托时将释放旧任务槽。");
            return out;
        }
        Contract quest=null;
        if(plugin.taskMarket().isMarket(id)) {
            var market=plugin.taskMarket().progressState(p);out.add("market",market);
            if(market.get("available").getAsBoolean())quest=plugin.taskMarket().active(p);
        } else if(id.startsWith("db_")) {
            var saved=snapshot(p);
            if(saved!=null)try{quest=plugin.dailyBoard().savedCard(saved).contract();}catch(IllegalArgumentException ignored){ }
        } else for(Contract candidate:CONTRACTS)if(candidate.id().equals(id)){quest=candidate;break;}
        if(quest==null || !id.equals(quest.id())){out.addProperty("status","unavailable");missing.add("在途定义缺失或已过期；本查询保留原任务，联系服主核对");return out;}
        int current=plugin.getConfig().getInt(base(p.getUniqueId())+".active.progress",0);
        Material donation = donationMaterial(quest);
        if (quest.goal() == Goal.DONATE)
            current = donation == null ? 0 : Math.min(quest.target(), countPlainStorage(p, donation));
        boolean verify=EngineeringSites.GOALS.contains(quest.goal());
        out.addProperty("title",quest.title());out.addProperty("condition",TaskGuidance.step(quest.goal(),quest.description()));
        if (quest.goal() == Goal.PARTY_FLOOR) GuildContractRuns.partyRequirement(out, id, quest.floor());
        out.addProperty("progress",current);out.addProperty("target",quest.target());
        out.addProperty("remaining",Math.max(0,quest.target()-current));
        out.addProperty("progressSource",quest.goal()==Goal.DONATE?"current_player_inventory":"server_action_ledger");
        out.addProperty("requiresVerification",verify);
        out.addProperty("status",verify?"needs_verification":current>=quest.target()?"ready_to_submit":"active");
        out.addProperty("nextCommand",verify?"/mycli guild verify":current>=quest.target()?"/mycli guild claim":"/mycli guild status");
        if (quest.goal() == Goal.BIOME_BORDER) out.add("biomeBorder", biomeBorderState(p));
        if(current<quest.target())missing.add("当前阶段还缺 "+(quest.target()-current)+" / "+quest.target()+"；"+out.get("condition").getAsString());
        if(verify)missing.add("工程需要显式 guild verify 验收，再 guild claim；查询不触发验收或结算");
        else if(current>=quest.target())missing.add("尚需 guild claim 交付本阶段；多阶段全部交付后才算整单完成");
        if (!out.has("market")) {
            var guide=TaskProgressGuidance.guide(quest,current,null,"",new com.google.gson.JsonObject());
            if(quest.goal()==Goal.PEAK)guide=PeakSurvey.guide(guide,PeakSurvey.inspect(p.getLocation()));
            if(quest.goal()==Goal.PILGRIMAGE) {
                var route=pilgrimageState(p);
                if(route!=null){
                    guide.add("route",route);guide.add("phase",route.get("phase"));
                    guide.add("nextAction",route.get("nextAction"));
                    out.add("missingConditions",new com.google.gson.JsonArray());
                    out.getAsJsonArray("missingConditions").add(route.get("nextAction"));
                }
            }
            out.add("guidance",guide);out.addProperty("advice",guide.get("nextAction").getAsString());
            out.addProperty("nextCommand",guide.get("nextCommand").getAsString());
        }
        if (out.has("market") && out.getAsJsonObject("market").has("guidance")) {
            var guide = out.getAsJsonObject("market").getAsJsonObject("guidance");
            // Keep the full guide only under market; duplicating it at every
            // status layer makes the same instructions consume context repeatedly.
            out.add("missingConditions", guide.getAsJsonArray("missingConditions").deepCopy());
            out.addProperty("advice", guide.get("nextAction").getAsString());
            out.addProperty("nextCommand", guide.get("nextCommand").getAsString());
            out.addProperty("status", guide.get("ready").getAsBoolean() ? "ready_to_submit" : "active");
        }
        if (RetiredActivities.retired(id)) {
            out.addProperty("retired", true); out.addProperty("status", "withdrawn_offer");
            out.addProperty("advice", "旧农耕委托已撤下；用 tasks pause 暂存原阶段和进度，再选探索或讨伐；也可自愿继续收尾。");
            out.addProperty("nextCommand", "/mycli tasks pause");
        }
        if(current<quest.target()&&(TrialGuide.goal(quest.goal())||quest.goal()==Goal.KILLS&&!out.has("market"))){
            var trial=dungeon.guidance(p);out.add("trial",trial);out.addProperty("advice",trial.get("nextAction").getAsString());out.addProperty("nextCommand",trial.get("nextCommand").getAsString());out.add("requiresWorldAction",trial.get("requiresWorldAction"));
        }
        else if(out.has("market")&&out.getAsJsonObject("market").has("guidance")){var guide=out.getAsJsonObject("market").getAsJsonObject("guidance");if(guide.has("requiresWorldAction"))out.add("requiresWorldAction",guide.get("requiresWorldAction"));}
        else if(out.has("guidance"))out.add("requiresWorldAction",out.getAsJsonObject("guidance").get("requiresWorldAction"));
        if (donation != null && donation.isItem() && !donation.isAir())
            GuildContractRuns.describeDonation(out, id, donation.getKey().toString(), quest.target(), current);
        if (out.has("runId") && "/mycli guild claim".equals(out.get("nextCommand").getAsString())) {
            String token = id.startsWith("tm_") ? plugin.taskMarket().stepToken(p) : ticket(p);
            if (!token.isEmpty()) out.addProperty("nextCommand","/mycli guild claim "+id+" "+token);
        }
        return out;
    }
    private int fame(Player p) { return plugin.getConfig().getInt(base(p.getUniqueId()) + ".fame", 0); }
    int reputation(Player p) {return fame(p);}
    /** Same config transaction as Life rewards/receipt. No save, rank-point write, XP or extra payment. */
    void stageLifeCompletion(Player player, String id, int gain) {
        if (gain <= 0 || plugin.lifeGuild() == null || !plugin.lifeGuild().contractId(id)) throw new IllegalArgumentException("life_completion_invalid");
        String path = base(player.getUniqueId()); var config = plugin.getConfig();
        // Freeze grandfathered native/guild rank before lifetime fame changes. Do not rewrite academy identity.
        if (!config.contains(path + ".rituals.certified")) config.set(path + ".rituals.certified", readLegacyRank(player));
        if (!config.contains(path + ".joined")) config.set(path + ".joined", today());
        config.set(path + ".fame", Math.addExact(fame(player), gain));
        config.set(path + ".completed", Math.addExact(config.getInt(path + ".completed"), 1));
        config.set(path + ".daily." + id, today());
        config.set(path + ".everDone." + id, today());
    }
    int rankPoints(Player player, int fromGrade) {
        if (fromGrade < 0 || fromGrade >= GuildRankPoints.LAST_GRADE) return 0;
        String path = base(player.getUniqueId());
        var config = plugin.getConfig();
        var points = config.getConfigurationSection(path + ".rankPoints");
        if (points != null) return points.getInt("fromGrade", -1) == fromGrade
                ? Math.clamp(points.getInt("points"), 0, GuildRankPoints.target(fromGrade + 1)) : 0;
        if (!plugin.skillAssessments().legacyPointCreditAllowed(player)) return 0;
        return GuildRankPoints.legacyCredit(fromGrade, deliveredIds(path));
    }

    private java.util.Set<String> deliveredIds(String path) {
        var config = plugin.getConfig();
        var history = config.getConfigurationSection(path + ".everDone");
        var ids = new java.util.HashSet<String>();
        if (history != null) ids.addAll(history.getKeys(false));
        // Oldest profiles have only daily completion receipts. Mirror certified() without migrating on a read.
        if (!config.contains(path + ".rituals.certified")) {
            var daily = config.getConfigurationSection(path + ".daily");
            if (daily != null) ids.addAll(daily.getKeys(false));
        }
        return ids;
    }

    @Deprecated
    GuildRankPoints.Award rankPointPreview(Player player, Contract quest) {
        // Nullable ABI retained for old callers (including TaskRoutes); retired offers have no second currency.
        // Archival computations remain in GuildRankPoints, with their historical pure-rule tests unchanged.
        return null;
    }

    String rankPointHint(Player player, Contract quest) {
        return ""; // ABI retained; no runtime UI advertises archival scoring.
    }

    static com.google.gson.JsonObject rankPointReceipt(GuildRankPoints.Award award) {
        var out = new com.google.gson.JsonObject();
        out.addProperty("fromGrade", award.fromGrade());
        out.addProperty("pointsBefore", award.before());
        out.addProperty("pointsAfter", award.after());
        out.addProperty("pointsEarned", award.gain());
        out.addProperty("pointsTarget", award.target());
        out.addProperty("priorTemplateCompletions", award.priorUses());
        out.addProperty("tier", award.tier());
        out.addProperty("reason", award.reason());
        out.addProperty("description", award.explanation());
        return out;
    }

    private void recordRankPoints(Player player, Contract quest, GuildRankPoints.Award award) {
        // Retired runtime writer. Preserve old score/templates verbatim; never convert them into fame.
    }
    int legacyRank(Player p) {return Math.min(rankIndex(fame(p)),certified(p));}
    int readLegacyRank(Player p) {
        int rank = rankIndex(fame(p));
        return Math.min(rank, plugin.getConfig().getInt(base(p.getUniqueId()) + ".rituals.certified", rank));
    }
    int readRank(Player p) {
        return plugin.skillAssessments() != null && plugin.skillAssessments().promotionsEnabled()
                ? plugin.skillAssessments().readGrade(p) / 3 : readLegacyRank(p);
    }
    boolean promotionHistoryMet(int rank,Player p) {return certRequirementMet(rank,p);}
    String promotionHistoryAdvice(int rank) {return rank==1?"声望达标并通过首次综合考试":certRequirementText(rank);}

    private PromotionHistory.Progress promotionProgress(Player player, PromotionHistory rule) {
        String path = base(player.getUniqueId());
        var categories = plugin.getConfig().getConfigurationSection(path + ".dailyTypes");
        var dimensions = new java.util.HashSet<Integer>();
        var ids = deliveredIds(path);
        for (Contract quest : CONTRACTS) if (ids.contains(quest.id())) dimensions.add(quest.dim());
        return rule.progress(ids, dimensions, categories == null ? List.of() : categories.getValues(false).values());
    }

    com.google.gson.JsonArray missingPromotionHistory(Player player, int rank) {
        var missing = new com.google.gson.JsonArray();
        var rule = PromotionHistory.forRank(rank);
        if (rule == null) return missing;
        var progress = promotionProgress(player, rule);
        if (!progress.milestoneDone()) addPromotionStep(missing, player, rule.milestone(), "交付「" + contract(rule.milestone()).title() + "」委托");
        if (!progress.dimensionDone()) {
            var choices=rule.categoryChoices();
            var options=new com.google.gson.JsonArray();
            for(String id:choices)addPromotionStep(options, player, id, contract(id).title());
            var selected=options.get(0).getAsJsonObject();
            for(var option:options){
                var entry=option.getAsJsonObject();
                String state=entry.get("offerState").getAsString();
                if(state.equals("current_contract_active")){selected=entry;break;}
                if(state.equals("available")&&!selected.get("offerState").getAsString().equals("available"))selected=entry;
            }
            var step=selected.deepCopy();
            String names=choices.stream().map(id->contract(id).title()).collect(java.util.stream.Collectors.joining(" / "));
            step.addProperty("requirement","交付一张"+DIMS[rule.dimension()]+"类委托"+(choices.size()>1?"（任选其一："+names+"）":""));
            if(choices.size()>1)step.add("options",options);
            missing.add(step);
        }
        if (progress.distinct() < progress.minimum()) {
            var step = new com.google.gson.JsonObject();
            step.addProperty("requirement", "交付不同种类的委托（" + progress.distinct() + "/" + progress.minimum() + "）");
            step.addProperty("nextCommand", "/mycli guild board");
            missing.add(step);
        }
        return missing;
    }

    private void addPromotionStep(com.google.gson.JsonArray missing, Player player, String id, String requirement) {
        var step = new com.google.gson.JsonObject();
        var quest = contract(id);
        String state = acceptanceReason(player, id);
        if (state.equals("another_contract_active") && id.equals(activeId(player))) state = "current_contract_active";
        step.addProperty("requirement", requirement);
        step.addProperty("contractId", id);
        String instruction = quest.title() + " · " + TaskGuidance.step(quest.goal(), quest.description());
        if (state.equals("current_contract_active")) instruction = "已接此单，继续完成：" + instruction;
        else if (state.equals("another_contract_active")) instruction = "完成在办委托后再接：" + instruction;
        step.addProperty("instruction", instruction);
        step.addProperty("offerState", state);
        step.addProperty("nextCommand", switch (state) {
            case "available" -> "/mycli guild accept " + id;
            case "exam_contract_incompatible" -> "/mycli guild exam status";
            default -> "/mycli guild status";
        });
        missing.add(step);
    }
    void mirrorPromotion(Player p,int rank) {
        String path=base(p.getUniqueId())+".rituals.certified";
        if(rank>plugin.getConfig().getInt(path,0)){plugin.getConfig().set(path,rank);plugin.saveConfig();}
    }
    private int rankIndex(int fame) {
        int rank = 0;
        for (int i = 1; i < THRESHOLDS.length; i++) if (fame >= THRESHOLDS[i]) rank = i;
        return rank;
    }
    int adventurerRank(Player player) { return effectiveRank(player); }
    String adventurerRankName(Player player) { return plugin.skillAssessments()!=null&&plugin.skillAssessments().promotionsEnabled()?plugin.skillAssessments().gradeName(player):RANKS[adventurerRank(player)]; }
    private Contract contract(String id) {
        for (Contract quest : CONTRACTS) if (quest.id().equals(id)) return quest;
        Contract market = plugin.taskMarket() == null ? null : plugin.taskMarket().offered(id);
        if (market != null) return market;
        DailyBoardManager.Card card = plugin.dailyBoard() == null ? null : plugin.dailyBoard().card(id);
        return card == null ? null : card.contract();
    }
    private Contract active(Player p) {
        String path = base(p.getUniqueId()) + ".active";
        String id = plugin.getConfig().getString(path + ".id", "");
        if (plugin.taskMarket() != null && plugin.taskMarket().isMarket(id))
            return plugin.taskMarket().active(p);
        Contract found = contract(id);
        if (found != null && id.startsWith("db_")) {
            java.util.Map<?, ?> snapshot = snapshot(p);
            if (snapshot != null) try {
                DailyBoardManager.Card frozen = plugin.dailyBoard().savedCard(snapshot);
                if (frozen.id().equals(id)) return frozen.contract();
            } catch (IllegalArgumentException invalid) {
                plugin.getLogger().warning("Dynamic contract snapshot invalid for " + p.getUniqueId());
            }
        }
        return found;
    }
    private boolean releaseExpiredDaily(Player player) {
        if (!expiredDaily(activeId(player))) return false;
        String path=base(player.getUniqueId())+".active";
        String beneficiary=plugin.getConfig().getString(path+".beneficiary","公会伙伴");
        String id = adventureId(player);
        var config = plugin.getConfig();
        String run = ticket(player);
        if (!GuildContractRuns.finish(config, player.getUniqueId(), id, run,
                config.getString(path + ".snapshot.title", id), "expired", config.getInt(path + ".progress"),
                config.getInt(path + ".snapshot.target"), System.currentTimeMillis())) {
            player.sendMessage("§e[contract_run_unknown] 未能确认原批次，保留原记录，请核对。");
            return false;
        }
        plugin.getConfig().set(path,null);
        plugin.saveConfig();
        runReceipt(player, id, run, "expired");
        player.sendMessage(ChatColor.YELLOW+"给"+beneficiary+"的今日委托已过期或撤下，未交付物品不会扣除；任务槽已释放。");
        return true;
    }
    private java.util.Map<?, ?> snapshot(Player player) {
        Object raw = plugin.getConfig().get(base(player.getUniqueId()) + ".active.snapshot");
        if (raw instanceof org.bukkit.configuration.ConfigurationSection section) return section.getValues(false);
        if (raw instanceof java.util.Map<?, ?> map) return map;
        return null;
    }
    private int progress(Player p) {
        Contract quest = active(p);
        if (quest != null && quest.goal() == Goal.DONATE) {
            Material offer = donationMaterial(quest);
            if (offer == null) return 0;
            return Math.min(quest.target(), countPlainStorage(p, offer));
        }
        return plugin.getConfig().getInt(base(p.getUniqueId()) + ".active.progress", 0);
    }
    int marketProgress(Player player) { return progress(player); }
    private boolean doneToday(Player p, Contract quest) {
        if (plugin.taskMarket() != null && plugin.taskMarket().onceCompleted(p, quest.id())) return true;
        if (plugin.taskMarket() != null && plugin.taskMarket().destinationRepeat(p, quest.id())) return false;
        DailyBoardManager.Card card = plugin.dailyBoard() == null ? null : plugin.dailyBoard().card(quest.id());
        String day = card == null ? today() : card.date();
        return day.equals(plugin.getConfig().getString(base(p.getUniqueId()) + ".daily." + quest.id()));
    }

    void describeOffer(Player player, String id, com.google.gson.JsonObject item) {
        String state = acceptanceReason(player, id);
        item.addProperty("state", state);
        item.addProperty("canAccept", state.equals("available"));
        if (state.equals("available")) item.addProperty("acceptCommand","guild accept " + id);
        if (state.equals("in_progress")) {
            item.addProperty("runId", ticket(player));
            item.addProperty("taskKey", "contract:" + id + ":" + ticket(player));
            item.addProperty("nextCommand", "/mycli guild status");
        }
    }
    private String ticket(Player player) {
        if (lifeActive(player)) return plugin.getConfig().getString("life-guild." + player.getUniqueId() + ".active.runId", "");
        return GuildContractRuns.run(plugin.getConfig(), player.getUniqueId(), adventureId(player));
    }
    private String currentToken(Player player) {
        String id = activeId(player);
        return id + "|" + (id.startsWith("tm_") ? plugin.taskMarket().stepToken(player) : ticket(player));
    }
    private boolean requestedSlot(Player player, String[] args) {
        // An unqualified click/command targets the current slot. A receipt-qualified command
        // is a compare-and-submit operation and may not fall back to the current slot.
        if (args.length == 2) return true;
        if (args.length < 3 || args.length > 4 || !activeId(player).equalsIgnoreCase(args[2])) return false;
        return args.length == 3 || (!args[3].isEmpty() && currentToken(player).equals(activeId(player) + "|" + args[3]));
    }
    private void runReceipt(Player player, String id, String run, String state) {
        runReceipt(player, id, run, state, false);
    }
    private void runReceipt(Player player, String id, String run, String state, boolean rewardsQueued) {
        if (run.isEmpty() || !player.isOnline() || !plugin.communication().compact(player)) return;
        var data = plugin.communication().envelope(player, "guild_contract");
        data.addProperty("type", "MC_GUILD_RECEIPT");
        data.addProperty("contractId", id);
        data.addProperty("runId", run);
        data.addProperty("taskKey", "contract:" + id + ":" + run);
        data.addProperty("state", state);
        data.addProperty("readOnly", false);
        data.addProperty("goalCompleted", state.equals("completed"));
        data.addProperty("committed", true);
        if (rewardsQueued) {
            data.addProperty("deliveryStatus", "queued");
            data.addProperty("destination", "pending_rewards");
            data.addProperty("nextSafeRead", PersonalStashOverview.QUERY);
        }
        player.sendMessage("MC_GUILD_RECEIPT " + data);
    }
    private boolean validRun(Player player) {
        if (!ticket(player).isEmpty() && (adventureId(player).startsWith("tm_") ||
                GuildContractRuns.history(plugin.getConfig(), player.getUniqueId()).stream()
                .noneMatch(r -> ticket(player).equals(r.get("runId").getAsString())))) return true;
        player.sendMessage("§e[contract_run_unknown] 委托批次待核对，未执行交付或放弃。");
        return false;
    }
    void command(Player player, String[] args) {
        String action = args.length > 1 ? args[1].toLowerCase(Locale.ROOT) : "board";
        switch (action) {
            case "hall", "大厅" -> plugin.guildHallTeleport(player);
            case "board", "list", "看板" -> board(player);
            case "menu", "菜单" -> plugin.openGuildMenu(player);
            case "village", "村民委托" -> VillageGuildCommissions.command(player, args);
            case "join", "register", "注册" -> join(player);
            case "status", "rank", "状态", "等级" -> status(player);
            case "exam", "考试", "训练" -> plugin.skillAssessments().command(player,args);
            case "certificates", "证书" -> plugin.skillAssessments().certificates(player);
            case "engineering", "market", "projects", "任务市场" -> plugin.taskMarket().command(player, args);
            case "map", "treasure", "藏宝图" -> plugin.taskMarket().mapInfo(player);
            case "commission", "commissions", "玩家委托" -> plugin.playerContracts().command(player,java.util.Arrays.copyOfRange(args,1,args.length));
            case "assessment", "能力记录" -> plugin.taskMarket().assessment(player);
            case "verify", "验收" -> {
                if (lifeActive(player)) { plugin.lifeGuild().verify(player); break; }
                Contract quest = active(player);
                if (quest == null || !plugin.taskMarket().isMarket(quest.id()))
                    player.sendMessage(ChatColor.YELLOW + "先接取任务市场委托；常驻任务直接 guild status 查看进度。");
                else plugin.taskMarket().verify(player, quest, ready -> { });
            }
            case "accept", "接单" -> {
                if (args.length < 3) player.sendMessage(ChatColor.YELLOW + "用法：/mycli guild accept <任务ID>");
                else {
                    String id = args[2].toLowerCase(Locale.ROOT);
                    if (VillageGuildCommissions.id(id)) VillageGuildCommissions.accept(player, id);
                    else accept(player, id);
                }
            }
            case "abandon", "放弃" -> {
                if (!requestedSlot(player, args))
                    player.sendMessage("§e[active_id_mismatch] 已保留当前委托，请用 /mycli journal mine 核对原事项。");
                else abandon(player);
            }
            case "claim", "交付", "领取" -> {
                if (requestedSlot(player, args)) claim(player);
                else player.sendMessage("§e[active_id_mismatch] 委托批次已变化，请重新查询本人任务中心。");
            }
            case "rewards", "箱子" -> dungeon.command(player, new String[]{"arena", "rewards"});
            case "stash", "储物" -> dungeon.openStash(player);
            case "trader", "商人" -> {
                plugin.guildHall().traderInfo(player);
                if (plugin.guildHall().nearTrader(player)) plugin.guildHall().openReceptionMenu(player);
            }
            case "shared", "storage", "共享箱" -> {
                boolean json = java.util.Arrays.asList(args).contains("--json");
                String[] clean = java.util.Arrays.stream(args).filter(s -> !s.equals("--json")).toArray(String[]::new);
                if (clean.length >= 3 && java.util.Set.of("log", "history", "feed").contains(clean[2].toLowerCase(Locale.ROOT))) {
                    int page = 1;
                    if (clean.length >= 4) try { page = Integer.parseInt(clean[3]); } catch (NumberFormatException ignored) {}
                    if (plugin.socialFeed() != null) plugin.socialFeed().query(player, "chest", page, json);
                } else {
                    plugin.guildHall().storageInfo(player);
                    plugin.trialSharedSupplies().describe(player);
                }
            }
            case "travel", "远征" -> {
                if (args.length < 3) player.sendMessage(ChatColor.YELLOW
                        + "用法：/mycli guild travel <遗迹ID>；可选 "
                        + String.join("、", DungeonExpeditions.SITES.stream().map(DungeonExpeditions.Site::id).toList()));
                else expeditions.travel(player, args[2].toLowerCase(Locale.ROOT));
            }
            default -> player.sendMessage(ChatColor.RED + "用法：/mycli guild hall|board|menu|join|status|accept <ID>|abandon|claim|rewards|stash|trader|shared|travel <遗迹ID>");
        }
    }

    void ensureJoined(Player player) {
        if (player == null || player.getGameMode() == GameMode.SPECTATOR || member(player)) return;
        String path = base(player.getUniqueId());
        plugin.getConfig().set(path + ".joined", today());
        plugin.getConfig().set(path + ".fame", 0);
        plugin.getConfig().set(path + ".completed", 0);
        plugin.saveConfig();
        plugin.getLogger().info("Guild auto-joined: player=" + player.getUniqueId());
    }

    private void join(Player player) {
        if (player.getGameMode() == GameMode.SPECTATOR) {
            player.sendMessage(ChatColor.RED + "旁观者不能接公会任务；请使用生存角色，/mycli guild board 查看可接任务。"); return;
        }
        if (member(player)) { status(player); return; }
        String path = base(player.getUniqueId());
        plugin.getConfig().set(path + ".joined", today());
        plugin.getConfig().set(path + ".fame", 0);
        plugin.getConfig().set(path + ".completed", 0);
        plugin.saveConfig();
        player.sendMessage(ChatColor.GOLD + "欢迎加入千灯纪冒险者公会！当前等级：青铜。输入 /mycli guild board 看任务。");
        plugin.getLogger().info("Guild joined: player=" + player.getUniqueId());
    }

    private void board(Player player) {
        status(player);
        VillageGuildCommissions.list(player);
        plugin.taskMarket().list(player);
        player.sendMessage(ChatColor.GOLD + "【今日 · " + plugin.dailyBoard().boardDate() + " · 动态委托】");
        for (DailyBoardManager.Card card : plugin.dailyBoard().cards()) {
            Contract quest = card.contract();
            player.sendMessage(ChatColor.YELLOW + quest.id() + ChatColor.WHITE + " " + quest.title()
                    + " · " + TaskGuidance.step(quest.goal(),quest.description()) + " · 声望+" + quest.fame()
                    + " / 绿宝石×" + quest.emeralds() + rankPointHint(player,quest)
                    + " [" + boardText(player, quest) + "]");
        }
        if (plugin.lifeGuild() != null) {
            player.sendMessage(ChatColor.GOLD + "【冒险者公会 · 生活委托】");
            for (var q : plugin.lifeGuild().catalog()) player.sendMessage(ChatColor.YELLOW + q.id() + " " + q.title()
                    + " · " + q.description() + " · 公会声望+" + q.fame() + " [" + boardText(player, q) + "]");
        }
        player.sendMessage(ChatColor.GOLD + "【冒险者公会 · 常驻委托】");
        int[] focus = todayFocus();
        player.sendMessage(ChatColor.GOLD + "【今日公会看板 · " + today() + " · 主考维度："
                + DIMS[focus[0]] + "、"
                + (focus.length > 1 ? DIMS[focus[1]] : "综合") + "】");
        for (Contract quest : CONTRACTS) {
            if (!availableToday(player, quest) && !quest.id().equals(activeId(player))) continue;
            String state = boardText(player, quest);
            player.sendMessage(ChatColor.YELLOW + quest.id() + ChatColor.WHITE + " " + quest.title()
                    + " · " + TaskGuidance.step(quest.goal(),quest.description()) + " · 声望+" + quest.fame()
                    + " / 绿宝石×" + quest.emeralds() + rankPointHint(player,quest) + " [" + DIMS[quest.dim()] + "|" + state + "]");
        }
        player.sendMessage(ChatColor.GRAY + "每日轮换开放约 " + DAILY_POOL + " 张；当日完成 3 个不同维度，声望 +20%。"
                + "用 /mycli guild accept <ID> 接单；完成后 /mycli guild claim 交付。");
    }

    private void status(Player player) {
        if (!member(player)) {
            player.sendMessage(ChatColor.YELLOW + "尚未加入冒险者公会；/mycli guild join 注册，接单也会自动注册。");
            if (lifeActive(player)) plugin.lifeGuild().command(player, new String[]{"life", "status"});
            return;
        }
        int fame = fame(player), fameRank = rankIndex(fame), rank = effectiveRank(player);
        int completed = plugin.getConfig().getInt(base(player.getUniqueId()) + ".completed", 0);
        StringBuilder next = new StringBuilder();
        if (rank + 1 < RANKS.length) {
            next.append("；升").append(RANKS[rank + 1]).append("还缺声望 ").append(Math.max(0, THRESHOLDS[rank + 1] - fame));
            if (fameRank > rank) {
                next.append("，并完成认证：").append(certRequirementText(rank + 1));
            }
        } else next.append("；已达最高认证");
        if(plugin.skillAssessments()!=null&&plugin.skillAssessments().promotionsEnabled()){
            next.setLength(0);
            next.append("；/mycli guild exam promotion 查看本阶进度。小段达标后确认晋升，跨大段需通过实操");
        }
        player.sendMessage(ChatColor.GOLD + "冒险者认证：" + adventurerRankName(player) + " · 声望 " + fame
                + " · 已完成 " + completed + " 单" + next);
        if (lifeActive(player)) { plugin.lifeGuild().command(player, new String[]{"life", "status"}); return; }
        Contract quest = active(player);
        player.sendMessage(quest == null ? ChatColor.GRAY + "当前没有在办的委托。"
                : ChatColor.AQUA + "正在进行：" + quest.title() + " [" + progress(player) + "/"
                + quest.target() + "]" + rankPointHint(player,quest) + (progress(player) >= quest.target() ? "；可交付领取" : ""));
        if (quest == null) {
            var cave = GuildAdventureGuide.cave(id -> plugin.taskMarket().availableOffer(player, id));
            player.sendMessage("§a[冒险路线] " + (cave == null ? "洞穴与天然遗迹委托：/mycli tasks list exploration"
                    : "洞穴调查：" + cave.command()) + "；逐室遗迹：/mycli dungeon list。完成公会委托后用 /mycli guild claim 交付声望。");
        }
        if (quest != null && plugin.taskMarket().engineering(quest))
            player.sendMessage(ChatColor.GRAY + "工程进度为上次验收快照；/mycli guild verify 重新验收实际结构。");
        showPeakRequirement(player, quest);
        showBiomeBorderRequirement(player, quest);
        if (quest != null && plugin.taskMarket().isMarket(quest.id())) plugin.taskMarket().surveyStatus(player);
        else if (quest != null) {
            var guide=quest.goal()==Goal.PILGRIMAGE?pilgrimageState(player):null;
            if(guide==null)guide=TaskProgressGuidance.guide(quest,progress(player),null,"",new com.google.gson.JsonObject());
            player.sendMessage("§a下一步："+guide.get("nextAction").getAsString());
            if(progress(player)<quest.target()&&TrialGuide.goal(quest.goal()))dungeon.command(player,new String[]{"arena","status"});
        }
    }

    private boolean examBlocks(Player player, String id) {
        return plugin.skillAssessments()!=null && plugin.skillAssessments().busy(player)
                && !plugin.skillAssessments().canAttachContract(player,id);
    }

    private String boardText(Player p, Contract quest) {
        String reason = acceptanceReason(p, quest.id());
        return switch (reason) {
            case "in_progress" -> "本人在办";
            case "rank_required" -> "需" + RANKS[quest.minRank()];
            case "exam_contract_incompatible" -> "不适合本场考试";
            case "not_offered_today" -> "今日未开放";
            case "retired" -> "已撤下";
            case "requires_survival" -> "需生存模式";
            case "dungeon_not_built" -> "试炼尚未开放";
            case "prior_task_categories_required" -> "先完成其他类型的委托";
            default -> TaskRouteCatalog.stateText(reason);
        };
    }

    /** Shared discovery/preflight gate. It neither accepts a task nor spends inventory. */
    String acceptanceReason(Player player,String id) {
        if (!id.isEmpty() && id.equals(activeId(player)) && !expiredDaily(id)) {
            if (ticket(player).isEmpty() || id.startsWith("tm_") && plugin.taskMarket().active(player)==null)
                return "active_snapshot_invalid";
            return "in_progress";
        }
        if (expiredDaily(adventureId(player)) && ticket(player).isEmpty()) return "active_snapshot_invalid";
        if (plugin.lifeGuild() != null && plugin.lifeGuild().contractId(id)) return plugin.lifeGuild().acceptanceReason(player, id);
        if(RetiredActivities.retired(id))return "retired";
        if (plugin.lifeGuild() != null && plugin.lifeGuild().hasActiveContract(player)) return "another_contract_active";
        if(examBlocks(player,id))return "exam_contract_incompatible";
        Contract quest=contract(id);if(quest==null)return "task_not_found";
        if(player.getGameMode()==GameMode.SPECTATOR)return "requires_survival";
        boolean market=plugin.taskMarket().isMarket(id);
        if(!dungeon.isBuilt()&&!market)return "dungeon_not_built";
        String activeId = activeId(player);
        if(!activeId.isEmpty() && !expiredDaily(activeId))return plugin.taskMarket().isMarket(activeId) && plugin.taskMarket().active(player)==null
                ? "active_snapshot_invalid" : "another_contract_active";
        if(market){var task=plugin.taskMarket().find(player,id);if(task==null)return "task_not_found";
            String state=plugin.taskMarket().offerState(task,player);if(!state.equals("available"))return state;}
        if(doneToday(player,quest))return "done_today";
        if(!availableToday(player,quest))return "not_offered_today";
        if(effectiveRank(player)<quest.minRank())return "rank_required";
        if(quest.goal()==Goal.ERUDITE){var dims=new java.util.HashSet<Integer>();for(Contract done:everDoneList(player))dims.add(done.dim());if(dims.size()<quest.target())return "prior_task_categories_required";}
        return "available";
    }

    /** A bounded machine catalogue includes daily IDs without legacy colour prefixes. */
    com.google.gson.JsonObject residentBoard(Player player,int page) {
        return residentBoard(player,page,false);
    }

    com.google.gson.JsonObject residentBoard(Player player,int page,boolean compact) {
        var all=new java.util.LinkedHashMap<String,Contract>();
        String held=activeId(player);
        if (lifeActive(player)) {
            for (var q : plugin.lifeGuild().catalog()) if (q.id().equals(held)) all.put(held,q);
        } else if (!held.isEmpty() && !expiredDaily(held)) {
            var q = active(player);
            if (q != null) all.put(held,q);
        }
        for(var task:plugin.taskMarket().offers()){var q=plugin.taskMarket().offered(task.id());if(q!=null)all.putIfAbsent(q.id(),q);}
        for(var card:plugin.dailyBoard().cards())all.putIfAbsent(card.id(),card.contract());
        for(var q:CONTRACTS)if(availableToday(player,q))all.putIfAbsent(q.id(),q);
        if (plugin.lifeGuild() != null) for (var q : plugin.lifeGuild().catalog()) all.putIfAbsent(q.id(), q);
        int size=compact?4:12,offset=(page-1)*size;var rows=new com.google.gson.JsonArray();int index=0;
        for(var q:all.values()){
            if(index++<offset)continue;if(rows.size()==size)break;
            var item=new com.google.gson.JsonObject();
            item.addProperty("id",q.id());item.addProperty("title",q.title());item.addProperty("condition",TaskGuidance.step(q.goal(),q.description()));
            item.addProperty("goal",q.goal().name().toLowerCase(Locale.ROOT));item.addProperty("target",q.target());
            if (q.goal() == Goal.PARTY_FLOOR) GuildContractRuns.partyRequirement(item, q.id(), q.floor());
            item.addProperty("fame",q.fame());item.addProperty("emeralds",q.emeralds());item.addProperty("minRank",q.minRank());
            item.addProperty("track", "guild");
            item.addProperty("source", plugin.lifeGuild() != null && plugin.lifeGuild().contractId(q.id()) ? "life" : "adventure");
            describeOffer(player, q.id(), item);
            rows.add(item);
        }
        var out=new com.google.gson.JsonObject();out.addProperty("schemaVersion",1);out.addProperty("type","MC_GUILD_BOARD");
        out.addProperty("success",true);out.addProperty("queryOnly",true);out.addProperty("reason","guild_catalogue_observed");
        out.addProperty("actorId",player.getUniqueId().toString());out.addProperty("observedAt",java.time.Instant.now().toString());
        out.addProperty("dailyBoardDate",plugin.dailyBoard().boardDate());out.addProperty("dailyRevision",plugin.dailyBoard().revision());
        out.addProperty("page",page);out.addProperty("pageSize",size);out.addProperty("total",all.size());out.addProperty("returnedCount",rows.size());
        out.addProperty("complete",offset==0&&rows.size()==all.size());out.add("items",rows);out.add("self",compact ? onboardingState(player) : progressState(player));
        out.addProperty("remaining",Math.max(0,all.size()-offset-rows.size()));
        if(offset+rows.size()<all.size())out.addProperty("nextCommand",compact ? "/mycli guild board "+(page+1)+" --json" : "guild board "+(page+1));
        out.addProperty("autoContinue",false);return out;
    }
    private void accept(Player player, String id) {
        if (plugin.lifeGuild() != null && plugin.lifeGuild().contractId(id)) {
            plugin.lifeGuild().command(player, new String[]{"life", "accept", id}); return;
        }
        if (expiredDaily(adventureId(player)) && !releaseExpiredDaily(player)) return;
        String state=acceptanceReason(player,id);
        if(!state.equals("available")) {
            String advice=switch(state){
                case "task_not_found" -> "没有这个任务 ID；/mycli guild board 查看精确名称。";
                case "retired" -> RetiredActivities.HINT;
                case "requires_survival" -> "旁观者不能接单；请使用生存角色。";
                case "dungeon_not_built" -> "地下城暂未建成；/mycli guild board 选择其他开放任务，或联系服主检查场地。";
                case "in_progress" -> "这张委托已在办理，无需重复接单。请查看任务中心。";
                case "another_contract_active" -> {
                    String activeId = plugin.getConfig().getString(base(player.getUniqueId()) + ".active.id", "");
                    Contract active = activeId.isEmpty() ? null : contract(activeId);
                    yield "已有在途委托「" + (active != null ? active.title() + " (" + activeId + ")" : activeId)
                            + "」，暂不能同时接取「" + id + "」；请先 /mycli guild status 查进度，完成后 /mycli guild claim 交付，或 /mycli guild abandon 放弃原委托。不会自动替换或放弃。";
                }
                case "active_snapshot_invalid" -> "在途任务快照异常，已保留记录；请联系服主修复，不能覆盖任务。";
                case "done_today" -> "这张委托今日已经完成，明天再来。";
                case "not_offered_today" -> "今日看板未开放这张委托；/mycli guild board 看今日开放清单。";
                case "rank_required" -> "此委托需要更高的冒险者认证；/mycli guild status 查看当前等级。";
                case "prior_task_categories_required" -> "先完成所需的不同类型委托；此单暂不占用任务槽。";
                default -> "暂不能接取此委托："+state+"；/mycli guild board 核对开放条件。";
            };
            player.sendMessage(ChatColor.YELLOW+advice);return;
        }
        Contract quest=contract(id);boolean market=plugin.taskMarket().isMarket(id);
        if(market&&!plugin.taskMarket().canAccept(player,quest))return;
        if (!member(player)) join(player);
        String path = base(player.getUniqueId()) + ".active";
        plugin.getConfig().set(path + ".id", quest.id());
        plugin.getConfig().set(path + ".progress", 0);
        plugin.getConfig().set(path + ".accepted", today());
        if (market) plugin.taskMarket().accepted(player, id);
        else GuildContractRuns.start(plugin.getConfig(), player.getUniqueId(), id, System.currentTimeMillis());
        DailyBoardManager.Card offered = plugin.dailyBoard().card(quest.id());
        if (offered != null) {
            plugin.getConfig().set(path + ".snapshot", offered.save());
            plugin.getConfig().set(path + ".beneficiary", offered.beneficiary());
        }
        if (quest.goal() == Goal.PILGRIMAGE) {
            org.bukkit.Location loc = player.getLocation();
            plugin.getConfig().set(path + ".origin", loc.getBlockX() + "," + loc.getBlockY() + "," + loc.getBlockZ());
            plugin.getConfig().set(path + ".originWorld", loc.getWorld().getName());
            plugin.getConfig().set(path + ".far", 0);
        }
        if (quest.goal() == Goal.FAST_FLOOR || quest.goal() == Goal.NO_DEATH) {
            plugin.getConfig().set(base(player.getUniqueId()) + ".fastDirty", null);
            plugin.getConfig().set(base(player.getUniqueId()) + ".diedAt", null);
        }
        java.util.Set<Integer> dims = new java.util.HashSet<>();
        for (Contract q : everDoneList(player)) dims.add(q.dim());
        if (quest.goal() == Goal.ERUDITE && dims.size() >= quest.target())
            plugin.getConfig().set(path + ".progress", quest.target());
        plugin.getConfig().set(base(player.getUniqueId()) + ".attempts." + quest.id(),
                plugin.getConfig().getInt(base(player.getUniqueId()) + ".attempts." + quest.id(), 0) + 1);
        plugin.saveConfig();
        runReceipt(player, id, ticket(player), "active");
        player.sendMessage(ChatColor.GREEN + "已接公会委托：" + quest.title() + "。" + TaskGuidance.step(quest.goal(),quest.description())
                + "；完成后用 /mycli guild claim 领取声望与箱中物资。");
        showBiomeBorderRequirement(player, quest);
        if(quest.goal()==Goal.PILGRIMAGE)player.sendMessage("§a"+pilgrimageState(player).get("nextAction").getAsString());
        if (quest.siteId() != null && quest.goal() == Goal.EXPLORE) player.sendMessage(ChatColor.AQUA
                + "用传送罗盘选择「" + DungeonExpeditions.site(quest.siteId()).name()
                + "」或输入 /mycli guild travel " + quest.siteId() + "；落点在遗迹外约 70 格。");
        if (market) plugin.taskMarket().command(player, new String[]{"guild", "engineering", id});
        plugin.getLogger().info("Guild accepted: player=" + player.getUniqueId() + ", contract=" + quest.id() + ", run=" + ticket(player));
    }

    void onDungeonMobDefeated(Player player, org.bukkit.entity.EntityType type) {
        Contract quest = active(player);
        if (quest == null) return;
        // Legacy tower contracts share team kills. Targeted weapon contracts require the
        // actual killer/damage evidence and must not also receive this generic team credit.
        if (plugin.taskMarket().combat(player) != null) return;
        if (quest.goal() == Goal.KILLS) advance(player, quest);
        else if (quest.goal() == Goal.WITCH_KILLS && type == org.bukkit.entity.EntityType.WITCH) advance(player, quest);
    }

    void onRestStationArrival(Player player) {
        Contract quest=active(player);
        if(quest!=null && quest.id().equals("trial_seven"))advance(player,quest);
    }

    void onDungeonFloorCleared(Player player, int floor, List<Player> team, long companionHit, String trialRun) {
        Contract quest = active(player);
        if (quest == null) return;
        String path = base(player.getUniqueId());
        switch (quest.goal()) {
            case FLOOR -> { if (quest.floor() == floor) advance(player, quest); }
            case PARTY_FLOOR -> {
                var config = plugin.getConfig();
                if (progress(player) >= quest.target() || expiredDaily(quest.id())) return;
                boolean market = plugin.taskMarket().isMarket(quest.id());
                boolean withPlayer = team.stream().anyMatch(other -> !other.getUniqueId().equals(player.getUniqueId())
                        && (!market || other.getGameMode() == GameMode.SURVIVAL));
                boolean novice = quest.id().equals("pair_teach") && team.stream().anyMatch(other ->
                        !other.getUniqueId().equals(player.getUniqueId()) && adventurerRank(other) <= 1);
                String source = CompanionTrial.qualification(quest.id(), quest.floor(), floor, withPlayer, novice,
                        config.getLong(path + ".active.acceptedAt"), companionHit, System.currentTimeMillis());
                if (source.isEmpty()) return;
                if (!market) {
                    String attempt = trialRun + ":" + floor;
                    if (attempt.equals(config.getString(path + ".active.trialRoom"))) return;
                    config.set(path + ".active.trialRoom", attempt);
                    config.set(path + ".active.partyProof", source);
                }
                advance(player, quest);
            }
            case FAST_FLOOR -> {
                if (quest.floor() != floor) return;
                if (today().equals(plugin.getConfig().getString(path + ".fastDirty", "")))
                    player.sendMessage(ChatColor.RED + "斋戒被打破了：试炼中进食的记录还在，本单不能交付；"
                            + "可 /mycli guild abandon 后重接再试。");
                else advance(player, quest);
            }
            case NO_DEATH -> {
                if (quest.floor() != floor) return;
                if (today().equals(plugin.getConfig().getString(path + ".diedAt", "")))
                    player.sendMessage(ChatColor.RED + "接单后有过死亡记录，本单不能交付；"
                            + "可 /mycli guild abandon 后重接再试。");
                else advance(player, quest);
            }
            case LIGHT_FLOOR -> {
                if (quest.floor() != floor) return;
                int used = 0;
                for (ItemStack item : player.getInventory().getStorageContents())
                    if (item != null && !item.getType().isAir()) used++;
                if (used > 10)
                    player.sendMessage(ChatColor.RED + "通关时背包占用 " + used + " 格（要求 ≤10"
                            + "），本单不能交付；先清空行囊再试。");
                else advance(player, quest);
            }
            case STONE_FLOOR -> {
                if (quest.floor() != floor) return;
                String cheat = cheatWeapon(player);
                if (cheat != null)
                    player.sendMessage(ChatColor.RED + "背包中发现了" + cheat + "：朴素远征要求无铁质以上武器，"
                            + "本单不能交付；请先收好武器再试。");
                else advance(player, quest);
            }
            default -> { }
        }
    }

    void onDungeonRewardClaimed(Player player) {
        Contract quest = active(player);
        if (quest != null && quest.goal() == Goal.CLAIMS) advance(player, quest);
    }

    /** 神谕联动：pray 后由主插件调用，记录问路起点。 */
    void onPrayer(Player player) {
        Contract quest = active(player);
        if (quest == null || quest.goal() != Goal.PRAYER_ROAD) return;
        org.bukkit.Location loc = player.getLocation();
        plugin.getConfig().set(base(player.getUniqueId()) + ".prayLoc",
                loc.getBlockX() + "," + loc.getBlockY() + "," + loc.getBlockZ());
        plugin.getConfig().set(base(player.getUniqueId()) + ".prayDate", today());
        plugin.saveConfig();
        player.sendMessage(ChatColor.LIGHT_PURPLE + "女神记下了你的问路：从这里出发，走想远方吧（200 格外达成）。");
    }

    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void onExplore(PlayerMoveEvent event) {
        if (event instanceof PlayerTeleportEvent || event.getTo() == null
                || event.getFrom().getBlockX() == event.getTo().getBlockX()
                && event.getFrom().getBlockY() == event.getTo().getBlockY()
                && event.getFrom().getBlockZ() == event.getTo().getBlockZ()) return;
        checkExplore(event.getPlayer(), event.getFrom(), event.getTo());
    }

    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void onExploreTeleport(PlayerTeleportEvent event) {
        if (event.getTo() == null) return;
        Player player = event.getPlayer();
        Contract quest = active(player);
        if (quest != null && (quest.goal() == Goal.BIOME_BORDER || quest.goal() == Goal.PEAK)) return;
        if (quest != null && quest.goal() == Goal.PILGRIMAGE) {
            interruptPilgrimage(player,event.getFrom().getWorld());
            return;
        }
        checkExplore(player, event.getFrom(), event.getTo());
    }

    @EventHandler
    public void onRespawn(PlayerRespawnEvent event) {
        Player player = event.getPlayer();
        Contract quest = active(player);
        if (quest != null && quest.goal() == Goal.PILGRIMAGE) {
            interruptPilgrimage(player,player.getWorld());
        }
    }

    @EventHandler(priority = EventPriority.MONITOR)
    public void onDeath(org.bukkit.event.entity.PlayerDeathEvent event) {
        Player player = event.getEntity();
        Contract quest = active(player);
        if (quest == null || quest.goal() != Goal.NO_DEATH) return;
        plugin.getConfig().set(base(player.getUniqueId()) + ".diedAt", today());
        plugin.saveConfig();
        player.sendMessage(ChatColor.RED + "「无瑕之径」记录到一次死亡；重接后今天内零死亡仍可完成。");
    }

    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void onEat(org.bukkit.event.entity.FoodLevelChangeEvent event) {
        if (!(event.getEntity() instanceof Player player) || event.getItem() == null) return;
        Contract quest = active(player);
        if (quest == null || quest.goal() != Goal.FAST_FLOOR) return;
        plugin.getConfig().set(base(player.getUniqueId()) + ".fastDirty", today());
        plugin.saveConfig();
        player.sendMessage(ChatColor.RED + "「斋戒试炼」记录到一次进食；重接后今天内不进食仍可完成。");
    }

    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void onTorchPlace(org.bukkit.event.block.BlockPlaceEvent event) {
        if (!event.canBuild() || !isLanternPlacement(event.getBlockPlaced().getType())) return;
        Player player = event.getPlayer();
        Contract quest = active(player);
        if (quest != null && quest.goal() == Goal.LANTERNS) advance(player, quest);
    }

    // A single torch item becomes a different block when attached to a wall.
    static boolean isLanternPlacement(Material type) {
        return switch (type) {
            case TORCH, WALL_TORCH, SOUL_TORCH, SOUL_WALL_TORCH,
                    REDSTONE_TORCH, REDSTONE_WALL_TORCH, LANTERN, SOUL_LANTERN,
                    SEA_LANTERN, GLOWSTONE, SHROOMLIGHT, JACK_O_LANTERN -> true;
            default -> false;
        };
    }

    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void onCraftClick(CraftItemEvent event) {
        if (!(event.getWhoClicked() instanceof Player player)) return;
        UUID id = player.getUniqueId();
        shiftCrafts.remove(id);
        if (!event.isShiftClick() || event.getCurrentItem() == null) return;
        Contract quest = active(player);
        if (quest == null || quest.goal() != Goal.CRAFT) return;
        // One packet shift-click may extract several batches. Give that click one credit at its first extraction.
        ShiftCraft click = new ShiftCraft(event.getCurrentItem().getType());
        shiftCrafts.put(id, click);
        Bukkit.getScheduler().runTask(plugin, () -> shiftCrafts.remove(id, click));
    }

    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void onDynamicCraft(PlayerStatisticIncrementEvent event) {
        if (event.getStatistic() != Statistic.CRAFT_ITEM || event.getNewValue() <= event.getPreviousValue()) return;
        Player player = event.getPlayer();
        Material product = event.getMaterial();
        if (product == null || !(player.getOpenInventory().getTopInventory() instanceof CraftingInventory)) return;
        // The result slot awards this statistic on extraction for both packet clicks and native menu actions.
        // One crafted batch advances the contract once, regardless of how many items the recipe produces.
        Contract quest = active(player);
        if (quest == null || quest.goal() != Goal.CRAFT) return;
        ShiftCraft click = shiftCrafts.get(player.getUniqueId());
        if (click != null && click.product == product) {
            if (click.credited) return;
            click.credited = true;
        }
        if (product.name().equals(quest.siteId())) advance(player, quest);
        else if (plugin.taskMarket().isMarket(quest.id()))
            plugin.taskMarket().worldRejected(player, Goal.CRAFT, product.name(), "WRONG_ITEM_OR_SITE");
    }

    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void onDynamicFish(org.bukkit.event.player.PlayerFishEvent event) {
        if (event.getState() != org.bukkit.event.player.PlayerFishEvent.State.CAUGHT_FISH
                || !(event.getCaught() instanceof org.bukkit.entity.Item caught)) return;
        Material type = caught.getItemStack().getType();
        if (type != Material.COD && type != Material.SALMON && type != Material.TROPICAL_FISH
                && type != Material.PUFFERFISH) return;
        Contract quest = active(event.getPlayer());
        if (quest != null && quest.goal() == Goal.FISH
                && (quest.siteId() == null || quest.siteId().equals(type.name()))) advance(event.getPlayer(), quest);
        else if (quest != null && quest.goal() == Goal.FISH && plugin.taskMarket().isMarket(quest.id()))
            plugin.taskMarket().worldRejected(event.getPlayer(),Goal.FISH,type.name(),"WRONG_ITEM_OR_SITE");
    }

    @EventHandler
    public void onJoin(PlayerJoinEvent event) {
        Player player = event.getPlayer();
        if (member(player) && rankIndex(fame(player)) >= RANKS.length - 1
                && plugin.getConfig().getInt(base(player.getUniqueId()) + ".rituals.certified", 0) >= RANKS.length - 1)
            player.setDisplayName("✦" + player.getName());
        // Re-state the real criterion for already accepted contracts after a wording update.
        showPeakRequirement(player, active(player));
        showBiomeBorderRequirement(player, active(player));
    }

    private void showPeakRequirement(Player player, Contract quest) {
        if (quest == null || quest.goal() != Goal.PEAK) return;
        player.sendMessage(ChatColor.AQUA + "「" + quest.title() + "」验收："+PeakSurvey.requirement()
                + "当前 Y=" + player.getLocation().getBlockY() + "；到达后横向走过一格记录，/mycli guild status 查进度，完成后 /mycli guild claim 领取。");
    }

    private String cheatWeapon(Player player) {
        ItemStack[] slots = new ItemStack[player.getInventory().getSize()];
        ItemStack[] storage = player.getInventory().getStorageContents();
        System.arraycopy(storage, 0, slots, 0, storage.length);
        slots[slots.length - 1] = player.getInventory().getItemInOffHand();
        for (ItemStack item : slots) {
            if (item == null) continue;
            String name = item.getType().name();
            if ((name.endsWith("_SWORD") || name.endsWith("_AXE"))
                    && (name.startsWith("IRON_") || name.startsWith("DIAMOND_") || name.startsWith("NETHERITE_")))
                return name;
        }
        return null;
    }

    private void checkExplore(Player player, org.bukkit.Location from, org.bukkit.Location to) {
        Contract quest = active(player);
        if (quest == null) return;
        switch (quest.goal()) {
            case EXPLORE -> {
                if (quest.siteId() != null && DungeonExpeditions.reached(to, quest.siteId())) advance(player, quest);
            }
            case PEAK -> { if (from.getWorld()==to.getWorld()&&(from.getBlockX()!=to.getBlockX()||from.getBlockZ()!=to.getBlockZ())&&PeakSurvey.reached(player,to)) advance(player, quest); }
            case BIOME_BORDER -> checkBiomeBorder(player, from, to);
            case PRAYER_ROAD -> {
                String path = base(player.getUniqueId());
                if (!today().equals(plugin.getConfig().getString(path + ".prayDate", ""))) return;
                org.bukkit.Location origin = parseLoc(player.getWorld(),
                        plugin.getConfig().getString(path + ".prayLoc", ""));
                if (origin != null && origin.getWorld() == to.getWorld() && horizontal(origin, to) > 200)
                    advance(player, quest);
            }
            case PILGRIMAGE -> checkPilgrimage(player, from, to);
            default -> { }
        }
    }

    private com.google.gson.JsonObject biomeBorderState(Player player) {
        String path = base(player.getUniqueId()) + ".active";
        var state = new com.google.gson.JsonObject();
        state.addProperty("currentBiome", WorldBiomes.at(player.getLocation()));
        state.addProperty("recordedFrom", plugin.getConfig().getString(path + ".border.fromBiome", ""));
        state.addProperty("recordedTo", plugin.getConfig().getString(path + ".border.toBiome", ""));
        state.addProperty("nextAction", progress(player) >= 1 ? "/mycli guild claim 交付"
                : "在同一世界实际移动，跨到另一种群系；支持 Terralith，不要求回到接单位置，传送本身不计。用 /mycli guild status 查看当前群系。");
        return state;
    }

    private void showBiomeBorderRequirement(Player player, Contract quest) {
        if (quest == null || quest.goal() != Goal.BIOME_BORDER) return;
        var state = biomeBorderState(player);
        player.sendMessage(ChatColor.AQUA + "边界巡礼：当前群系 " + state.get("currentBiome").getAsString()
                + "；" + state.get("nextAction").getAsString());
        if (!state.get("recordedFrom").getAsString().isEmpty()) player.sendMessage(ChatColor.GRAY
                + "服务器已记录跨界：" + state.get("recordedFrom").getAsString() + " → " + state.get("recordedTo").getAsString());
    }

    private void checkBiomeBorder(Player player, org.bukkit.Location from, org.bukkit.Location to) {
        if (progress(player) >= 1 || (player.getGameMode() != GameMode.SURVIVAL
                && player.getGameMode() != GameMode.ADVENTURE)) return;
        var start = new BiomeBorder.Point(from.getWorld().getUID().toString(), from.getX(), from.getY(), from.getZ(), WorldBiomes.at(from));
        var end = new BiomeBorder.Point(to.getWorld().getUID().toString(), to.getX(), to.getY(), to.getZ(), WorldBiomes.at(to));
        if (!BiomeBorder.crossed(start, end, false)) return;
        String path = base(player.getUniqueId()) + ".active.border";
        plugin.getConfig().set(path + ".world", start.world());
        plugin.getConfig().set(path + ".fromBiome", start.biome());
        plugin.getConfig().set(path + ".toBiome", end.biome());
        plugin.getConfig().set(path + ".from", from.getBlockX() + "," + from.getBlockY() + "," + from.getBlockZ());
        plugin.getConfig().set(path + ".to", to.getBlockX() + "," + to.getBlockY() + "," + to.getBlockZ());
        // advance saves evidence and progress together, once. Old biome1/biomeAt
        // are retained as history and cannot complete or block this new crossing.
        advance(player, contract("biome_border"));
        player.sendMessage(ChatColor.GREEN + "已实际跨过群系边界：" + start.biome() + " → " + end.biome());
    }

    private com.google.gson.JsonObject pilgrimageState(Player player) {
        String path=base(player.getUniqueId())+".active";
        var cfg=plugin.getConfig();
        var here=player.getLocation();
        var origin=parseLoc(here.getWorld(),cfg.getString(path+".origin",""));
        if(origin==null)return null;
        String world=cfg.getString(path+".originWorld",here.getWorld().getName());
        return PilgrimageRoute.guide(world,origin.getBlockX(),origin.getBlockY(),origin.getBlockZ(),
                world.equals(here.getWorld().getName()),horizontal(origin,here),cfg.getBoolean(path+".restartWalk"),
                cfg.getInt(path+".far")==1,cfg.getString(path+".trailBiome",""),progress(player)>=1);
    }

    private void interruptPilgrimage(Player player, org.bukkit.World fromWorld) {
        String path=base(player.getUniqueId())+".active";
        var cfg=plugin.getConfig();
        if(progress(player)>=1 || cfg.getBoolean(path+".restartWalk"))return;
        if(!cfg.contains(path+".originWorld"))cfg.set(path+".originWorld",fromWorld.getName());
        cfg.set(path+".restartWalk",true);cfg.set(path+".far",0);cfg.set(path+".trailBiome",null);
        plugin.saveConfig();
        player.sendMessage(ChatColor.YELLOW + "徒步路线已中断。回到原起点50格内走一步可再出发，委托仍保留。");
    }

    private void checkPilgrimage(Player player, org.bukkit.Location from, org.bukkit.Location to) {
        if(progress(player)>=1)return;
        String path = base(player.getUniqueId()) + ".active";
        var cfg=plugin.getConfig();
        if(from.getWorld()!=to.getWorld() || player.isInsideVehicle() || player.isFlying() || player.isGliding()
                || from.distanceSquared(to)>32*32){
            interruptPilgrimage(player,from.getWorld());return;
        }
        if(from.getBlockX()==to.getBlockX() && from.getBlockZ()==to.getBlockZ())return;
        var origin = parseLoc(to.getWorld(),cfg.getString(path + ".origin", ""));
        if(origin==null)return;
        if(!cfg.contains(path+".originWorld")){
            // Existing active contracts already have an origin and may have a verified outward leg.
            cfg.set(path+".originWorld",from.getWorld().getName());plugin.saveConfig();
        }
        if(!to.getWorld().getName().equals(cfg.getString(path+".originWorld")))return;
        int distance=horizontal(origin,to);
        if(cfg.getBoolean(path+".restartWalk")){
            if(distance<=PilgrimageRoute.RETURN){cfg.set(path+".restartWalk",null);plugin.saveConfig();
                player.sendMessage("§a已回起点，可以重新徒步勘察。");}
            return;
        }
        if(cfg.getInt(path+".far")==1){
            if(distance<=PilgrimageRoute.RETURN)advance(player,contract("pilgrimage"));
            return;
        }
        boolean surveyed=cfg.contains(path+".trailBiome");
        boolean sampled=false;
        if(!surveyed){
            String fromBiome=WorldBiomes.at(from),toBiome=WorldBiomes.at(to);
            if(!fromBiome.equals(toBiome)&&BiomeBorder.known(fromBiome)&&BiomeBorder.known(toBiome)){
                cfg.set(path+".trailBiome",toBiome);sampled=true;
                player.sendMessage("§a已勘察群系交界："+fromBiome+" → "+toBiome+"。");
            }
        }
        if (PilgrimageRoute.reachedTurn(distance,surveyed||sampled)) {
            cfg.set(path + ".far", 1);
            plugin.saveConfig();
            player.sendMessage(ChatColor.AQUA + pilgrimageState(player).get("nextAction").getAsString());
        } else if(sampled)plugin.saveConfig();
    }

    private org.bukkit.Location parseLoc(org.bukkit.World world, String raw) {
        if (raw == null || raw.isEmpty()) return null;
        String[] parts = raw.split(",");
        if(parts.length!=3)return null;
        try {
            return new org.bukkit.Location(world, Integer.parseInt(parts[0]), Integer.parseInt(parts[1]),
                    Integer.parseInt(parts[2]));
        } catch (NumberFormatException ex) { return null; }
    }

    private int horizontal(org.bukkit.Location a, org.bukkit.Location b) {
        return Math.max(Math.abs(a.getBlockX() - b.getBlockX()), Math.abs(a.getBlockZ() - b.getBlockZ()));
    }

    // ==== v2.1 六维智能考核：认证 / 轮换 / 多样性 ====

    private int certified(Player player) {
        String path = base(player.getUniqueId()) + ".rituals.certified";
        if (plugin.getConfig().contains(path)) return plugin.getConfig().getInt(path, 0);
        // Existing members already earned their displayed rank before certification existed.
        // Grandfather that rank instead of silently demoting White-Gold/Diamond players.
        int init = rankIndex(fame(player));
        plugin.getConfig().set(path, init);
        org.bukkit.configuration.ConfigurationSection daily =
                plugin.getConfig().getConfigurationSection(base(player.getUniqueId()) + ".daily");
        if (daily != null) for (String key : daily.getKeys(false)) {
            String receipt = base(player.getUniqueId()) + ".everDone." + key;
            if (!plugin.getConfig().contains(receipt)) plugin.getConfig().set(receipt, daily.get(key));
        }
        if (init > 0) plugin.getLogger().info("Guild v2.1 migrated: player=" + player.getUniqueId()
                + ", certified=" + init);
        plugin.saveConfig();
        return init;
    }

    /** 主插件联动入口：当前有效等级（0青铜…5钻石）。 */
    int rankOf(Player player) { return effectiveRank(player); }

    private int effectiveRank(Player player) {
        return readRank(player);
    }

    private List<Contract> everDoneList(Player player) {
        List<Contract> done = new java.util.ArrayList<>();
        var ids = deliveredIds(base(player.getUniqueId()));
        for (Contract quest : CONTRACTS) if (ids.contains(quest.id())) done.add(quest);
        return done;
    }

    private String certRequirementText(int rank) {
        return switch (rank) {
            case 1 -> "声望达标即自动授予";
            case 2 -> "完成过「深层远征」和 1 张约束类委托";
            case 3 -> "完成过「海渊守望」和 1 张协作类委托";
            case 4 -> "完成过「宝库守护者」、20 张不同委托和 1 张语言类委托";
            case 5 -> "完成过「千灯之巅」、25 张不同委托和 1 张感知类委托";
            default -> "无";
        };
    }

    private boolean certRequirementMet(int rank, Player player) {
        var rule = PromotionHistory.forRank(rank);
        return rank == 1 || (rule != null && promotionProgress(player, rule).complete());
    }

    private void checkCertify(Player player) {
        if(plugin.skillAssessments()!=null&&plugin.skillAssessments().promotionsEnabled()) {
            player.sendMessage("§6声望已增长。查看 /mycli guild exam promotion 核对声望、证书和履历；小段达标后确认晋升，跨大段再报名实操。");return;
        }
        int fameRank = rankIndex(fame(player));
        int certifiedNow = certified(player);
        for (int rank = certifiedNow + 1; rank <= Math.min(fameRank, RANKS.length - 1); rank++) {
            if (!certRequirementMet(rank, player)) {
                player.sendMessage(ChatColor.YELLOW + "声望已达" + RANKS[rank] + "门槛，但晋升需要认证："
                        + certRequirementText(rank) + "。完成委托即可自动认证。");
                break;
            }
            plugin.getConfig().set(base(player.getUniqueId()) + ".rituals.certified", rank);
            player.sendMessage(ChatColor.GOLD + "⚔ 晋升认证通过：" + RANKS[rank - 1] + " → " + RANKS[rank]
                    + "！" + (rank == 1 ? "入门认证自动授予。" : ""));
            plugin.getLogger().info("Guild certified: player=" + player.getUniqueId() + ", rank=" + rank);
        }
        plugin.saveConfig();
    }

    /** 每日轮换：seed=日期 → 2 个主考维度全开 + 其他维度随机 2 张，凑 DAILY_POOL 张。 */
    private static final int DAILY_POOL = 6;
    private List<String> poolIds() {
        java.util.Random random = new java.util.Random(today().hashCode());
        int focusA = random.nextInt(DIMS.length), focusB = random.nextInt(DIMS.length);
        if (focusB == focusA) focusB = (focusB + 1 + random.nextInt(DIMS.length - 1)) % DIMS.length;
        List<Contract> focus = new java.util.ArrayList<>(), others = new java.util.ArrayList<>();
        for (Contract quest : CONTRACTS) if (!RetiredActivities.retired(quest.id())) (quest.dim() == focusA || quest.dim() == focusB ? focus : others).add(quest);
        java.util.Collections.shuffle(others, random);
        List<String> pool = new java.util.ArrayList<>();
        for (Contract quest : focus) pool.add(quest.id());
        for (int i = 0; i < others.size() && pool.size() < DAILY_POOL; i++) pool.add(others.get(i).id());
        // Mountain exploration is optional; never force every resident into the same altitude objective.
        return pool;
    }

    private int[] todayFocus() {
        java.util.Random random = new java.util.Random(today().hashCode());
        int focusA = random.nextInt(DIMS.length), focusB = random.nextInt(DIMS.length);
        if (focusB == focusA) focusB = (focusB + 1 + random.nextInt(DIMS.length - 1)) % DIMS.length;
        return new int[]{focusA, focusB};
    }

    private boolean availableToday(Player player, Contract quest) {
        if (RetiredActivities.retired(quest.id())) return false;
        if (plugin.taskMarket() != null && plugin.taskMarket().offered(quest.id()) != null) return true;
        if (plugin.dailyBoard() != null && plugin.dailyBoard().card(quest.id()) != null) return true;
        if (poolIds().contains(quest.id())) return true;
        var assessments = plugin.skillAssessments();
        if (assessments != null && assessments.promotionsEnabled() && member(player)) {
            int next = assessments.readGrade(player) + 1;
            var rule = next % 3 == 0 ? PromotionHistory.forRank(next / 3) : null;
            if (rule != null && (quest.id().equals(rule.milestone()) || rule.categoryChoices().contains(quest.id()))
                    && rule.offers(quest.id(), promotionProgress(player, rule))) return true;
        }
        // 等级特权：黑铁 +1、白金 +2 的个人追加池（seed=日期+uuid，公平可复现）
        int rank = effectiveRank(player);
        int extra = rank >= 4 ? 2 : rank >= 1 ? 1 : 0;
        if (extra > 0) {
            java.util.Random random = new java.util.Random((today() + player.getUniqueId()).hashCode());
            List<Contract> others = new java.util.ArrayList<>(CONTRACTS);
            others.removeIf(q -> RetiredActivities.retired(q.id()) || poolIds().contains(q.id()));
            java.util.Collections.shuffle(others, random);
            for (int i = 0; i < Math.min(extra, others.size()); i++)
                if (others.get(i).id().equals(quest.id())) return true;
        }
        return false;
    }

    private int diversityBonus(Player player, int dim) {
        String key = base(player.getUniqueId()) + ".dailyTypes." + today();
        List<String> types = new java.util.ArrayList<>(List.of(
                plugin.getConfig().getString(key, "").split(",")));
        types.removeIf(String::isEmpty);
        if (!types.contains(String.valueOf(dim))) types.add(String.valueOf(dim));
        plugin.getConfig().set(key, String.join(",", types));
        return types.size();
    }

    private void advance(Player player, Contract quest) {
        if (plugin.taskMarket().isMarket(quest.id()) && player.getGameMode() != GameMode.SURVIVAL) return;
        int current = progress(player);
        if (current >= quest.target()) return;
        int next = current + 1;
        plugin.getConfig().set(base(player.getUniqueId()) + ".active.progress", next);
        plugin.saveConfig();
        if (plugin.taskMarket().isMarket(quest.id())) {
            plugin.taskMarket().progressRecorded(player,quest.goal(),current);
            if (next >= quest.target() && plugin.isHumanPlayer(player)) tryAutoAdvanceOrSettle(player);
        }
        else if (next >= quest.target()) {
            if (plugin.isHumanPlayer(player)) {
                tryAutoAdvanceOrSettle(player);
            } else {
                player.sendMessage(ChatColor.GOLD + "公会委托「" + quest.title()
                        + "」已达成！/mycli guild claim 交付，奖励进入个人试炼箱。");
            }
        }
        else player.sendMessage(ChatColor.AQUA + "公会委托「" + quest.title() + "」进度 " + next + "/" + quest.target());
    }

    void tryAutoAdvanceOrSettle(Player player) {
        if (player == null || !player.isOnline() || !plugin.isHumanPlayer(player)) return;
        Contract quest = active(player);
        if (quest == null || quest.goal() == Goal.DONATE || quest.goal() == Goal.SKILL_ASSESSMENT
                || EngineeringSites.GOALS.contains(quest.goal())) return;
        if (progress(player) < quest.target()) return;
        String original = currentToken(player);
        Bukkit.getScheduler().runTask(plugin, () -> {
            if (!player.isOnline() || !plugin.isHumanPlayer(player) || !original.equals(currentToken(player))) return;
            Contract now = active(player);
            if (now == null || !now.id().equals(quest.id()) || progress(player) < now.target()) return;
            if (now.goal() == Goal.DONATE || now.goal() == Goal.SKILL_ASSESSMENT || EngineeringSites.GOALS.contains(now.goal())) return;
            if (plugin.taskMarket().isMarket(now.id())) {
                plugin.taskMarket().verify(player, now, ready -> { if (ready && player.isOnline() && original.equals(currentToken(player))) claimVerified(player); });
            } else {
                claimVerified(player);
            }
        });
    }

    private void abandon(Player player) {
        if (lifeActive(player)) { plugin.lifeGuild().command(player, new String[]{"life", "abandon"}); return; }
        if(releaseExpiredDaily(player))return;
        Contract quest = active(player);
        if (quest == null) { player.sendMessage(ChatColor.YELLOW + "当前没有可放弃的任务；/mycli guild status 核对，想接单请 guild board 查看开放清单。"); return; }
        if (!validRun(player)) return;
        String run = ticket(player);
        if (plugin.taskMarket().isMarket(quest.id())) plugin.taskMarket().abandoned(player);
        else if (!GuildContractRuns.finish(plugin.getConfig(), player.getUniqueId(), quest.id(), run, quest.title(),
                "cancelled", progress(player), quest.target(), System.currentTimeMillis())) return;
        plugin.getConfig().set(base(player.getUniqueId()) + ".active", null);
        plugin.saveConfig();
        plugin.archives().syncSources();
        runReceipt(player, quest.id(), run, "cancelled");
        player.sendMessage(ChatColor.YELLOW + "已放弃「" + quest.title() + "」，本次进度清零；可重新接单。");
        plugin.getLogger().info("Guild abandoned: player=" + player.getUniqueId() + ", contract=" + quest.id() + ", run=" + run);
    }

    private void claim(Player player) { claim(player,()->{}); }
    private void claim(Player player,Runnable finished) {
        if (lifeActive(player)) {
            try { plugin.lifeGuild().command(player, new String[]{"life", "claim"}); } finally { finished.run(); }
            return;
        }
        Contract quest = active(player);
        if (quest != null && plugin.taskMarket().isMarket(quest.id())) {
            String original = currentToken(player);
            plugin.taskMarket().verify(player, quest, ready -> {
                try { if (ready && player.isOnline() && original.equals(currentToken(player))) claimVerified(player); }
                finally { finished.run(); }
            });
            return;
        }
        try{claimVerified(player);}finally{finished.run();}
    }

    private static String canonicalAction(String action) {
        return switch (action.toLowerCase(Locale.ROOT)) {
            case "list", "看板" -> "board";
            case "register", "注册" -> "join";
            case "rank", "状态", "等级" -> "status";
            case "接单" -> "accept";
            case "验收" -> "verify";
            case "放弃" -> "abandon";
            case "交付", "领取" -> "claim";
            default -> action.toLowerCase(Locale.ROOT);
        };
    }
    /** Native bodies use the same contract/progress/reward records, never their owner's profile. */
    void residentCommand(Player player,String[] args,java.util.function.Consumer<com.google.gson.JsonObject> finish) {
        String action = canonicalAction(args.length > 1 ? args[1] : "status");
        if(action.equals("board")){finish.accept(residentBoard(player,args.length>2?Integer.parseInt(args[2]):1));return;}
        String preflight=action.equals("accept")&&args.length==3?acceptanceReason(player,args[2]):"guild_conditions_not_met";
        var before=progressState(player);int fameBefore=reputation(player);
        boolean[] verified={false};
        boolean scoped = !java.util.Set.of("abandon","claim").contains(action) || requestedSlot(player,args);
        boolean[] settled = {false};
        Runnable done=()->{
            var after=progressState(player);var result=new com.google.gson.JsonObject();
            boolean newRun = before.has("runId") && !before.get("runId").equals(after.get("runId"));
            boolean fresh = !before.get("status").getAsString().equals("expired");
            boolean success=scoped && switch(action){
                case "join" -> after.get("joined").getAsBoolean();
                case "accept" -> preflight.equals("available") && args.length==3 && after.get("activeId").getAsString().equals(args[2]);
                case "abandon" -> fresh && !before.get("activeId").getAsString().isEmpty() && after.get("activeId").getAsString().isEmpty();
                case "verify" -> verified[0];
                case "claim" -> fresh && (settled[0] || !newRun && before.has("market")&&after.has("market")&&before.getAsJsonObject("market").has("stage")&&after.getAsJsonObject("market").has("stage")&&after.getAsJsonObject("market").get("stage").getAsInt()>before.getAsJsonObject("market").get("stage").getAsInt());
                default -> true;
            };
            result.addProperty("schemaVersion",1);result.addProperty("action",action);result.addProperty("success",success);
            result.addProperty("reason",!scoped?"active_id_mismatch":success?"guild_state_verified":preflight.equals("available")?"guild_conditions_changed":preflight);
            if(!success){result.addProperty("retryable",false);result.addProperty("nextSafeRead",action.equals("accept")?"guild board":"guild status");}
            result.addProperty("actorId",player.getUniqueId().toString());result.add("before",before);result.add("after",after);
            result.addProperty("fameBefore",fameBefore);result.addProperty("fame",reputation(player));
            result.addProperty("goalCompleted",action.equals("claim") && success && settled[0]);
            var identity = action.equals("accept") ? after : before;
            if (identity.has("runId")) result.add("runId",identity.get("runId").deepCopy());
            finish.accept(result);
        };
        if(!scoped){done.run();return;}
        if(action.equals("claim")){
            claim(player,()->{
                String id=before.get("activeId").getAsString();
                if (!id.isEmpty() && before.has("runId") && !id.equals(activeId(player))) {
                    var history = id.startsWith("tm_") ? plugin.taskMarket().journalHistory(player)
                            : plugin.lifeGuild()!=null && plugin.lifeGuild().contractId(id) ? plugin.lifeGuild().completionHistory(player)
                            : GuildContractRuns.history(plugin.getConfig(),player.getUniqueId());
                    settled[0]=history.stream().anyMatch(row->before.get("runId").equals(row.get("runId"))
                            && id.equals(row.get("id").getAsString()) && row.get("state").getAsString().equals("completed"));
                }
                done.run();
            });
            return;
        }
        if(action.equals("verify")){
            if (lifeActive(player)) { verified[0] = plugin.lifeGuild().verify(player); done.run(); return; }
            Contract quest=active(player);
            if(quest!=null&&plugin.taskMarket().isMarket(quest.id())){plugin.taskMarket().verify(player,quest,ready->{verified[0]=ready;done.run();});return;}
        }
        command(player,args);done.run();
    }

    private void claimVerified(Player player) {
        var assessments = plugin.skillAssessments();
        if(releaseExpiredDaily(player))return;
        Contract quest = active(player);
        if (quest == null) { player.sendMessage(ChatColor.YELLOW + "当前没有可交付的任务；/mycli guild status 核对在途记录，没有任务时先 guild board 选单再 accept。"); return; }
        if (progress(player) < quest.target()) {
            player.sendMessage(ChatColor.YELLOW + "还需完成「" + quest.title() + "」：" + progress(player)
                    + "/" + quest.target() + "；/mycli guild status 核对条件，继续实际行动；工程先 guild verify 验收，完成后再 claim。"); return;
        }
        if (doneToday(player, quest)) {
            player.sendMessage(ChatColor.RED + "今日奖励已结算；请联系服主核对异常记录。"); return;
        }
        if (!validRun(player)) return;
        String finishedRun = ticket(player);
        var finishedTask = plugin.taskMarket().find(player, quest.id());
        // Freeze legacy rank before changing lifetime fame or delivered-contract history.
        if (assessments != null && assessments.rankPointLedgerReady()) assessments.grade(player);
        if(quest.goal()==Goal.SKILL_ASSESSMENT&&!plugin.skillAssessments().submitMarket(player))return;
        ItemStack[] playerBefore = null;
        GuildSharedStorage.Receipt delivery = null;
        int deliveryCategory = -1;
        Material deliveredMaterial = null;
        DailyBoardManager.Card dynamic = null;
        if (plugin.dailyBoard() != null && plugin.dailyBoard().card(quest.id()) != null) {
            java.util.Map<?, ?> snapshot = snapshot(player);
            if (snapshot != null) try {
                dynamic = plugin.dailyBoard().savedCard(snapshot);
            } catch (IllegalArgumentException invalid) {
                plugin.getLogger().warning("Dynamic claim snapshot invalid for " + player.getUniqueId());
            }
            if (dynamic == null) dynamic = plugin.dailyBoard().card(quest.id());
        }
        if (quest.goal() == Goal.DONATE) {
            Material offer = donationMaterial(quest);
            if (offer == null || countPlainStorage(player, offer) < quest.target()) {
                player.sendMessage(ChatColor.RED + "背包里没有足够的" + (offer == null ? "指定物品" : offer.name().toLowerCase(Locale.ROOT))
                        + "（需 ×" + quest.target() + "）；备齐再来交付。"); return;
            }
            playerBefore = cloneItems(player.getInventory().getStorageContents());
            int deliveryChest = dynamic != null ? dynamic.chest() : plugin.taskMarket().isMarket(quest.id())
                    ? plugin.taskMarket().chest(player) : -1;
            if (deliveryChest >= 0) {
                GuildSharedStorage.Deposit deposit = plugin.guildShared().deposit(deliveryChest, new ItemStack(offer, quest.target()));
                delivery = deposit.receipt();
                if (delivery == null) {
                    boolean full = "public_storage_full".equals(deposit.reason());
                    player.sendMessage(ChatColor.YELLOW + (full
                            ? "同类公共仓库放不下本次供货。补给有空间后可再交；现在可以先做别的活动。"
                            : "同类公共仓库暂不可用。请让管理者核对箱体与公共权限；现在可以先做别的活动。")
                            + "未扣物，任务保留。/mycli guild shared 可查询同类仓库。");
                    var result = new com.google.gson.JsonObject();
                    result.addProperty("schemaVersion", 1);
                    result.addProperty("status", "denied");
                    result.addProperty("reason", deposit.reason());
                    result.addProperty("itemsDebited", false);
                    result.addProperty("taskId", quest.id());
                    result.addProperty("category", GuildSharedStorage.IDS.get(deliveryChest));
                    result.addProperty("item", offer.getKey().toString());
                    result.addProperty("requested", quest.target());
                    result.addProperty("availableCapacity", deposit.capacity());
                    player.sendMessage("MC_GUILD_DELIVERY " + result);
                    return;
                }
                deliveryCategory = deliveryChest; deliveredMaterial = offer;
            }
            if (!removePlainStorage(player, offer, quest.target())) {
                player.getInventory().setStorageContents(playerBefore);
                if (delivery != null) delivery.rollback();
                player.sendMessage(ChatColor.RED + "背包物品发生变化；交付未执行，请重试。"); return;
            }
        }
        if (plugin.taskMarket().isMarket(quest.id()) && plugin.taskMarket().advanceStep(player)) {
            if (delivery != null) delivery.announce(player, deliveryCategory, deliveredMaterial, quest.target());
            return;
        }
        if (plugin.taskMarket().isMarket(quest.id()) && !plugin.taskMarket().beforeComplete(player)) {
            if (playerBefore != null) player.getInventory().setStorageContents(playerBefore);
            if (delivery != null) delivery.rollback();
            return;
        }
        String path = base(player.getUniqueId());
        int emeraldGain = quest.emeralds();
        if (effectiveRank(player) >= 3) emeraldGain += Math.max(1, quest.emeralds() / 10); // 黄金特权：结算绿宝石 +10%
        boolean human = plugin.isHumanPlayer(player);
        boolean stashedOverflow = false;
        if (human) {
            List<ItemStack> overflow = new java.util.ArrayList<>();
            if (emeraldGain > 0) overflow.addAll(player.getInventory().addItem(new ItemStack(Material.EMERALD, emeraldGain)).values());
            if (quest.bonus() != null && quest.bonus().isItem() && quest.bonusCount() > 0)
                overflow.addAll(player.getInventory().addItem(new ItemStack(quest.bonus(), quest.bonusCount())).values());
            for (ItemStack extra : overflow) {
                if (dungeon.queuePurchased(player.getUniqueId(), extra)) stashedOverflow = true;
                else player.getWorld().dropItemNaturally(player.getLocation(), extra);
            }
        } else if (!dungeon.queueGuildRewards(player.getUniqueId(), emeraldGain, quest.bonus(), quest.bonusCount())) {
            if (playerBefore != null) player.getInventory().setStorageContents(playerBefore);
            if (delivery != null) delivery.rollback();
            player.sendMessage(ChatColor.RED + "个人奖励箱数据异常，交付未执行；请联系服主核对。");
            plugin.getLogger().warning("Guild reward refused: player=" + player.getUniqueId()
                    + ", contract=" + quest.id());
            return;
        }
        int dims = diversityBonus(player, quest.dim());
        int gain = dims >= 3 ? quest.fame() + (int) Math.ceil(quest.fame() * 0.2) : quest.fame();
        int nextFame = fame(player) + gain;
        plugin.getConfig().set(path + ".fame", nextFame);
        plugin.getConfig().set(path + ".completed", plugin.getConfig().getInt(path + ".completed", 0) + 1);
        String completedDate = dynamic == null ? today() : dynamic.date();
        plugin.getConfig().set(path + ".daily." + quest.id(), completedDate);
        plugin.getConfig().set(path + ".everDone." + quest.id(), completedDate);
        if (plugin.taskMarket().isMarket(quest.id())) plugin.taskMarket().completed(player);
        else if (!GuildContractRuns.finish(plugin.getConfig(), player.getUniqueId(), quest.id(), finishedRun, quest.title(),
                "completed", quest.target(), quest.target(), System.currentTimeMillis()))
            throw new IllegalStateException("Guild run changed while settling");
        plugin.getConfig().set(path + ".active", null);
        plugin.saveConfig();
        plugin.archives().syncSources();
        runReceipt(player, quest.id(), finishedRun, "completed", !human);
        plugin.recordWorldLesson(player, "commission");
        if (plugin.taskMarket().isMarket(quest.id())) plugin.taskMarket().afterComplete(player, quest.id());
        if (human) {
            player.playSound(player.getLocation(), org.bukkit.Sound.ENTITY_PLAYER_LEVELUP, 0.7f, 1.25f);
            player.sendMessage(ChatColor.GREEN + "委托「" + quest.title() + "」已完成！声望 +" + gain
                    + "，绿宝石 ×" + emeraldGain + (stashedOverflow ? "（部分已存入个人仓库）。" : "（已放入随身背包）。"));
        } else {
            player.sendMessage(ChatColor.GREEN + "委托交付成功！声望 +" + gain
                    + (dims >= 3 ? "（含三维度 +20% 加成，今日已集 " + dims + " 个维度）" : "")
                    + "，绿宝石 ×" + emeraldGain + "及额外奖励已排队，待入个人试炼箱。可用 " + PersonalStashOverview.QUERY + " 核对。");
        }
        if (plugin.worldLife() != null && plugin.worldLife().story() != null) plugin.worldLife().story().refreshNow(player);
        if (finishedTask != null && java.util.Set.of("exploration", "combat").contains(finishedTask.route()))
            plugin.agentCoach().rememberAdventure(player, "这趟公会委托已经交付");
        if (dynamic != null) player.sendMessage(ChatColor.GREEN + dynamic.beneficiary()
                + "收到了这份帮助。" + (delivery == null ? "" : "物资已进入公会公共仓库（含同类扩容箱）。"));
        if (delivery != null) delivery.announce(player, deliveryCategory, deliveredMaterial, quest.target());
        if (rankIndex(nextFame) > certified(player)) checkCertify(player);
        plugin.getLogger().info("Guild claimed: player=" + player.getUniqueId() + ", contract=" + quest.id()
                + ", run=" + finishedRun + ", fame=" + nextFame);
    }

    private ItemStack[] cloneItems(ItemStack[] source) {
        ItemStack[] copy = new ItemStack[source.length];
        for (int i = 0; i < source.length; i++) copy[i] = source[i] == null ? null : source[i].clone();
        return copy;
    }

    private static Material donationMaterial(Contract quest) {
        return quest.goal() == Goal.DONATE && quest.siteId() != null ? Material.matchMaterial(quest.siteId()) : null;
    }

    private int countPlainStorage(Player player, Material material) {
        ItemStack plain = new ItemStack(material);
        int total = 0;
        for (ItemStack stack : player.getInventory().getStorageContents())
            if (stack != null && stack.isSimilar(plain)) total += stack.getAmount();
        return total;
    }

    private boolean removePlainStorage(Player player, Material material, int amount) {
        if (countPlainStorage(player, material) < amount) return false;
        ItemStack[] slots = cloneItems(player.getInventory().getStorageContents());
        ItemStack plain = new ItemStack(material);
        int needed = amount;
        for (int i = 0; i < slots.length && needed > 0; i++) {
            ItemStack stack = slots[i];
            if (stack == null || !stack.isSimilar(plain)) continue;
            int take = Math.min(needed, stack.getAmount());
            if (take == stack.getAmount()) slots[i] = null;
            else stack.setAmount(stack.getAmount() - take);
            needed -= take;
        }
        if (needed != 0) return false;
        player.getInventory().setStorageContents(slots);
        return true;
    }

    private int freeCapacity(Inventory inventory, Material material) {
        ItemStack plain = new ItemStack(material);
        int free = 0;
        for (ItemStack item : inventory.getContents()) {
            if (item == null || item.getType().isAir()) free += material.getMaxStackSize();
            else if (item.isSimilar(plain)) free += item.getMaxStackSize() - item.getAmount();
        }
        return free;
    }

    private static final NamespacedKey TASK_BUTTON = new NamespacedKey("agentfriend", "task_button");

    ItemStack taskButton(Player p, String id) {
        if (plugin.lifeGuild() != null && plugin.lifeGuild().contractId(id)) {
            var state = plugin.lifeGuild().taskState(p);
            if (!id.equals(state.get("activeId").getAsString())) {
                String reason = acceptanceReason(p, id);
                if (!reason.equals("available")) return icon(Material.GRAY_DYE, "§7当前不可接取", reason);
                var offer = plugin.lifeGuild().catalog().stream().filter(q -> q.id().equals(id)).findFirst().orElse(null);
                return offer == null ? icon(Material.GRAY_DYE, "§7委托已撤下")
                        : markTaskButton(icon(Material.LIME_DYE, "§a接取生活委托", offer.title(), "公会声望 +" + offer.fame()), "accept|" + id);
            }
            boolean ready = state.get("ready").getAsBoolean();
            String run = plugin.getConfig().getString("life-guild." + p.getUniqueId() + ".active.runId", "legacy");
            return markTaskButton(icon(ready ? Material.EMERALD : Material.BOOK, ready ? "§a交付生活委托" : "§e生活委托 · 验收刷新",
                    state.get("title").getAsString(), state.get("progress").getAsInt() + "/" + state.get("target").getAsInt(), "奖励与公会声望同次结算"),
                    (ready ? "claim" : "refresh") + "|" + id + "|" + run);
        }
        String activeId = activeId(p);
        if (expiredDaily(activeId)) {
            if (id.equals(activeId)) return icon(Material.GRAY_DYE, "§7每日委托已过期", "可从看板直接选择新委托");
            activeId = "";
        }
        if (id.isEmpty()) return icon(Material.GRAY_DYE, "§7没有在途委托", "选择看板上的委托接取");
        if (!id.equals(activeId)) {
            if (!activeId.isEmpty()) return icon(Material.GRAY_DYE, "§7已有在途委托", "打开看板的当前委托继续");
            Contract offer = contract(id);
            if (offer == null) return icon(Material.GRAY_DYE, "§7这张委托暂不可接");
            String gate = acceptanceReason(p, id);
            if (!gate.equals("available")) return icon(Material.GRAY_DYE, "§7当前不可接取", boardText(p, offer));
            return markTaskButton(icon(Material.LIME_DYE, "§a接取委托", offer.title() + rankPointHint(p,offer)), "accept|" + id);
        }

        var state = progressState(p);
        if (!state.has("target")) return icon(Material.GRAY_DYE, "§e在途委托待核对", "保留了原任务记录，请联系服主");
        var market = state.has("market") ? state.getAsJsonObject("market") : null;
        int progress = state.get("progress").getAsInt();
        int target = state.get("target").getAsInt();
        boolean ready = market != null ? market.get("ready").getAsBoolean() : progress >= target;
        boolean needsCheck = state.get("requiresVerification").getAsBoolean();
        int stage = market == null ? 1 : market.get("stage").getAsInt();
        int stages = market == null ? 1 : market.get("stages").getAsInt();
        String title = needsCheck ? "§e验收并交付" : ready
                ? (stage == stages ? "§a交付并领奖" : "§a交付本阶段") : "§7委托进行中 · 刷新";
        String summary = (market == null ? state.get("title").getAsString() : market.get("stageTitle").getAsString())
                + " " + progress + "/" + target;
        String condition = state.get("condition").getAsString();
        String reward = ready ? (stage == stages ? "奖励存入个人奖励箱" : "继续下一阶段")
                : state.has("advice") ? state.get("advice").getAsString() : "达成后回到这里交付";
        String stepToken = plugin.taskMarket().stepToken(p);
        if (market == null) stepToken = ticket(p);
        ItemStack button = icon(ready || needsCheck ? Material.EMERALD : Material.BOOK, title,
                SpellGuide.menuLines("第 " + stage + "/" + stages + " 阶段 · " + summary, condition, reward));
        return markTaskButton(button, (ready || needsCheck ? "claim" : "refresh") + "|" + id + "|" + stepToken);
    }

    private ItemStack markTaskButton(ItemStack item, String token) {
        var meta = item.getItemMeta();
        meta.getPersistentDataContainer().set(TASK_BUTTON, PersistentDataType.STRING, token);
        item.setItemMeta(meta);
        return item;
    }

    private String taskButtonToken(ItemStack item) {
        if (item == null || !item.hasItemMeta()) return null;
        return item.getItemMeta().getPersistentDataContainer().get(TASK_BUTTON, PersistentDataType.STRING);
    }

    boolean isTaskButton(ItemStack item) { return taskButtonToken(item) != null; }

    boolean clickTaskButton(Player p, ItemStack shown, Runnable refresh) {
        String token = taskButtonToken(shown);
        if (token == null) return false;
        String[] action = token.split("\\|", -1);
        if (action.length < 2) return true;
        if (action[0].equals("abandon")) {
            if (token.equals("abandon|" + currentToken(p)) && !ticket(p).isEmpty()) abandon(p);
            refresh.run();
            return true;
        }
        if (!token.equals(taskButtonToken(taskButton(p, action[1])))) {
            refresh.run();
            return true;
        }
        switch (action[0]) {
            case "claim" -> claim(p, refresh);
            case "accept" -> { accept(p, action[1]); refresh.run(); }
            default -> refresh.run();
        }
        return true;
    }

    void fillBoard(Player player, Inventory inventory) {
        inventory.setItem(0, icon(Material.BOOK, "§6冒险者档案", "公会段位：" + adventurerRankName(player),
                "声望：" + fame(player), member(player) ? "点击查看当前任务" : "点击注册入会"));
        ItemStack village = VillageGuildCommissions.tab(player);
        inventory.setItem(7, village == null ? icon(Material.CLOCK, "§6今日动态委托", "每日 05:00 更新", "下方是常驻委托") : village);
        inventory.setItem(6,icon(Material.WRITABLE_BOOK,"§b训练与公会晋级",adventurerRankName(player),"小段确认晋升，跨大段参加实操；也可单独考技能证书"));
        inventory.setItem(8, icon(Material.BRICKS, "§6任务市场 · 千灯纪委托", "远征探索、工程、红石与多阶段生活任务", "点击查看任务与本人能力记录"));
        inventory.setItem(9,icon(Material.WRITABLE_BOOK,"§6玩家委托","收购、结伴讨伐与探索；报酬先托管"));
        List<DailyBoardManager.Card> dynamic = plugin.dailyBoard().cards();
        for (int i = 0; i < Math.min(5, dynamic.size()); i++) {
            Contract quest = dynamic.get(i).contract();
            inventory.setItem(1 + i, quest.id().equals(activeId(player)) ? taskButton(player, quest.id()) : icon(quest.icon(), "§6今日 §e" + quest.title() + " §7(" + quest.id() + ")",
                    TaskGuidance.step(quest.goal(),quest.description()), "声望 +" + quest.fame() + " / 绿宝石 ×" + quest.emeralds() + rankPointHint(player,quest),
                    boardText(player, quest)));
        }
        for (int i = 0; i < CONTRACTS.size(); i++) {
            Contract quest = CONTRACTS.get(i);
            if (RetiredActivities.retired(quest.id())) continue;
            String state = boardText(player, quest);
            inventory.setItem(10 + i, quest.id().equals(activeId(player)) ? taskButton(player, quest.id()) : icon(quest.icon(), "§e" + quest.title() + " §7(" + quest.id() + ")",
                new String[]{"§7维度：" + DIMS[quest.dim()], TaskGuidance.step(quest.goal(),quest.description()),
                    "声望 +" + quest.fame() + " / 绿宝石 ×" + quest.emeralds() + rankPointHint(player,quest), state}));
        }
        Contract quest = active(player);
        inventory.setItem(48, markTaskButton(icon(Material.BARRIER, "§c放弃当前委托", lifeActive(player)
                ? "放弃「" + plugin.lifeGuild().taskState(player).get("title").getAsString() + "」；进度清零"
                : quest == null ? "没有在办的任务" : "放弃「" + quest.title() + "」；进度清零"), "abandon|" + currentToken(player)));
        inventory.setItem(49, taskButton(player, activeId(player)));
        inventory.setItem(50, icon(Material.CHEST, "§6个人奖励箱", "左键第1页；右键选择10页540格；远程2魔力"));
        inventory.setItem(51, icon(Material.IRON_SWORD, "§c前往地下城", "前往试炼塔入口"));
        inventory.setItem(52, icon(Material.ARROW, "§7返回技能", "返回技能罗盘"));
        inventory.setItem(47, icon(Material.SUNFLOWER, "§a生活公会", "种田、烹饪、钓鱼、建筑、写书和红石机关"));
        inventory.setItem(53, icon(Material.COMPASS, "§b自选委托路线", "战斗、制造、探索、后勤、工程或生活", "先看条件再接单；没有种田必修"));
    }

    private ItemStack icon(Material material, String title, String... lines) {
        ItemStack item = new ItemStack(material);
        ItemMeta meta = item.getItemMeta();
        meta.setDisplayName(title);
        meta.setLore(List.of(lines));
        item.setItemMeta(meta);
        return item;
    }

    void click(Player player, int slot) {
        if (slot == 0) { if (member(player)) status(player); else join(player); }
        else if (slot == 7) VillageGuildCommissions.open(player);
        else if (slot == 8) plugin.taskMarket().openMenu(player);
        else if (slot == 9) plugin.playerContracts().open(player,1);
        else if(slot==6)plugin.skillAssessments().command(player,new String[]{"guild","exam","menu"});
        else if (slot >= 1 && slot <= plugin.dailyBoard().cards().size())
            accept(player, plugin.dailyBoard().cards().get(slot - 1).id());
        else if (slot >= 10 && slot < 10 + CONTRACTS.size()) accept(player, CONTRACTS.get(slot - 10).id());
        // Slot 48 is handled only via its stamped, server-created button.
        else if (slot == 50) dungeon.command(player, new String[]{"arena", "rewards"});
    }

    String bookPage(Player player) {
        if (!member(player)) return "§6冒险者公会§r\n\n尚未注册。\n\n在技能罗盘打开公会看板，或输入 /mycli guild join 加入。";
        int reputation = fame(player), rank = effectiveRank(player);
        Contract quest = active(player);
        String current = lifeActive(player) ? plugin.lifeGuild().taskState(player).get("title").getAsString()
                : quest == null ? "无" : quest.title() + " " + progress(player) + "/" + quest.target();
        return "§6冒险者公会§r\n\n等级：" + adventurerRankName(player) + "\n声望：" + reputation
                + "\n完成：" + plugin.getConfig().getInt(base(player.getUniqueId()) + ".completed", 0)
                + " 单（六维考核制）\n\n当前任务：" + current
                + "\n\n看板每日轮换；完成 3 个不同\n维度，当日声望 +20%。";
    }
}
