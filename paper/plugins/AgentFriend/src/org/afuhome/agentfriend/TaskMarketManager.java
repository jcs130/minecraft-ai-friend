package org.afuhome.agentfriend;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import com.google.gson.JsonElement;
import com.google.gson.JsonParser;
import java.util.HashSet;
import java.io.File;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.UUID;
import java.util.function.Consumer;
import org.bukkit.Bukkit;
import org.bukkit.ChatColor;
import org.bukkit.GameMode;
import org.bukkit.Material;
import org.bukkit.command.CommandSender;
import org.bukkit.configuration.ConfigurationSection;
import org.bukkit.configuration.file.YamlConfiguration;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.Listener;
import org.bukkit.event.inventory.InventoryClickEvent;
import org.bukkit.event.inventory.InventoryCloseEvent;
import org.bukkit.event.inventory.InventoryDragEvent;
import org.bukkit.inventory.Inventory;
import org.bukkit.inventory.ItemStack;

/** Configurable multi-step work and leisure, sharing the guild slot, action hooks and reward ledger. */
final class TaskMarketManager implements Listener {
    static final String CHANNEL = "mcagent:market";
    private static final String ROOT = "task-market";
    private static final Set<GuildManager.Goal> ACTIONS = Set.of(GuildManager.Goal.DONATE,
            GuildManager.Goal.CRAFT, GuildManager.Goal.FISH, GuildManager.Goal.LANTERNS,
            GuildManager.Goal.FLOOR, GuildManager.Goal.PARTY_FLOOR, GuildManager.Goal.KILLS,
            GuildManager.Goal.WITCH_KILLS, GuildManager.Goal.CLAIMS, GuildManager.Goal.EXPLORE,
            GuildManager.Goal.PEAK, GuildManager.Goal.DIMENSION, GuildManager.Goal.STRUCTURE,
            GuildManager.Goal.BIOME, GuildManager.Goal.RETURN, GuildManager.Goal.MELEE_KILLS,
            GuildManager.Goal.PARRY, GuildManager.Goal.HEALING, GuildManager.Goal.MARK_KILLS, GuildManager.Goal.MAP_HUNT,
            GuildManager.Goal.HARVEST, GuildManager.Goal.REPLANT, GuildManager.Goal.TRADE,
            GuildManager.Goal.PHOTO, GuildManager.Goal.PHOTO_HANG, GuildManager.Goal.SITE_CLEAR, GuildManager.Goal.SKILL_CAST, GuildManager.Goal.SKILL_ASSESSMENT);
    private static final Map<String, Integer> CHESTS = Map.of("weapons", 0, "armor", 1, "supplies", 2, "misc", 3);
    record Step(String title, String description, GuildManager.Goal goal, int target, int floor,
            String site, int chest, ExplorationObjectives.Target exploration, MapObjectives.Rules map, AssessmentCatalog.Definition assessment,
            CombatObjectives.Spec combat) { }
    record Task(String key, String title, String description, String beneficiary, Material icon,
            boolean enabled, boolean project, boolean repeatOnce, boolean repeatDestination, int minRank, int fame, int emeralds,
            Material bonus, int bonusCount, List<Step> steps, ProjectHandovers.Grant grant, ProjectSupply.Config supply,
            String definition, String route, boolean beginner) {
        String id() { return "tm_" + key; }
        GuildManager.Contract contract(int index) {
            Step step = steps.get(index);
            return new GuildManager.Contract(id(), title + " · " + (index + 1) + "/" + steps.size() + " " + step.title,
                    TaskGuidance.step(step.goal, step.description), icon, step.goal, step.target, step.floor, minRank, fame,
                    emeralds, bonus, bonusCount, step.site, EngineeringSites.GOALS.contains(step.goal) ? 2
                    : step.goal == GuildManager.Goal.PARTY_FLOOR || step.goal == GuildManager.Goal.TRADE ? 3
                    : step.goal == GuildManager.Goal.REPLANT ? 5 : step.goal == GuildManager.Goal.EXPLORE
                    || step.goal == GuildManager.Goal.PHOTO || step.goal == GuildManager.Goal.PHOTO_HANG
                    || step.goal == GuildManager.Goal.PEAK || step.map != null || ExplorationObjectives.GOALS.contains(step.goal) ? 0 : ACTIONS.contains(step.goal)
                    && Set.of(GuildManager.Goal.CRAFT, GuildManager.Goal.DONATE, GuildManager.Goal.FISH,
                    GuildManager.Goal.LANTERNS, GuildManager.Goal.HARVEST).contains(step.goal) ? 2 : 1);
        }
        Set<String> sites() {
            Set<String> ids = new LinkedHashSet<>();
            for (Step step : steps) if (EngineeringSites.GOALS.contains(step.goal)) ids.add(step.site);
            return ids;
        }
    }
    private record Menu(Inventory inventory, List<String> ids, int page, int pages) { }
    private record Frozen(String definition, Task task) { }
    record ConstructionAccess(JsonObject plan, String heldRun, int currentStep) { }
    private final AgentFriendPlugin plugin;
    private final EngineeringSites engineering;
    private final ProjectHandovers handovers;
    private final ProjectSupply projectSupply;
    private final ExplorationObjectives exploration;
    private final MapObjectives maps;
    private final File file;
    private final TaskRoutes routes;
    private Map<String, Task> tasks = Map.of();
    private List<ExplorationGuidance.Landmark> landmarks = List.of();
    private Map<String, EngineeringSites.Site> drafts = Map.of();
    private final Map<UUID, Menu> menus = new HashMap<>();
    private final Set<UUID> checking = new java.util.HashSet<>();
    private final Map<UUID, Long> lastCheck = new HashMap<>();
    private final Map<UUID, Frozen> frozenTasks = new HashMap<>();
    private final Map<UUID, JsonObject> lastActions = new HashMap<>();
    private final Map<UUID, TaskProgressGuidance.Notice> actionNotices = new HashMap<>();
    private int surveyCursor;
    private final QuestTracker tracker;

    TaskMarketManager(AgentFriendPlugin plugin) {
        this.plugin = plugin; engineering = new EngineeringSites(plugin); exploration = new ExplorationObjectives(plugin); maps = new MapObjectives(plugin, exploration);
        handovers = new ProjectHandovers(plugin, engineering);
        projectSupply = new ProjectSupply(plugin);
        file = new File(plugin.getDataFolder(), "task-market.yml");
        if (!file.exists()) plugin.saveResource("task-market.yml", false);
        if (!new File(plugin.getDataFolder(), "resident-contracts.yml").exists()) plugin.saveResource("resident-contracts.yml", false);
        if (!new File(plugin.getDataFolder(), "route-contracts.yml").exists()) plugin.saveResource("route-contracts.yml", false);
        reload(); Bukkit.getPluginManager().registerEvents(this, plugin);
        routes = new TaskRoutes(plugin, this);
        tracker = new QuestTracker(plugin);
        Bukkit.getPluginManager().registerEvents(new CombatObjectiveEvents(plugin), plugin);
        Bukkit.getMessenger().registerOutgoingPluginChannel(plugin, CHANNEL);
        registerStartupSites();
        Bukkit.getScheduler().runTask(plugin, () -> handovers.recover(Bukkit.getConsoleSender()));
        Bukkit.getScheduler().runTaskTimer(plugin, this::surveyPlayers, 5L, 5L);
        Bukkit.getScheduler().runTaskTimer(plugin, exploration::flush, 600L, 600L);
    }
    void shutdown() { tracker.close(); exploration.flush(); }
    private static boolean photoStep(Step step){return step.map!=null||step.exploration!=null&&step.goal!=GuildManager.Goal.RETURN;}
    /** Capture-time native location, independent of cached/completed survey success. */
    JsonObject photoContext(Player p) {
        String exam=plugin.skillAssessments().photoExam(p);Task task=frozen(p);if(exam.isEmpty()||task==null)return null;
        Step step=task.steps.get(index(p));if(!photoStep(step))return null;
        JsonObject context=step.map!=null?maps.photoPlace(p,step.map,run(p)):ExplorationObjectives.photoPlace(p.getLocation(),step.exploration);
        if(context==null)return null;
        context.addProperty("examRun",exam);context.addProperty("marketRun",run(p));context.addProperty("task",task.id());
        context.addProperty("step",index(p));context.addProperty("title",step.title);return context;
    }
    private JsonObject photoStepStatus(Player p,Task task,int step,JsonObject evidence) {
        JsonObject out=new JsonObject();Step target=task.steps.get(step);int required=target.exploration==null?1:target.exploration.minBiomes();
        JsonArray rows=plugin.photoCamera().journal().matching(p,plugin.skillAssessments().photoExam(p),run(p),step,plugin.skillAssessments().photoStarted(p));
        Set<String> biomes=new HashSet<>();JsonArray ids=new JsonArray();
        String instance=evidence.has("structureInstance")?evidence.get("structureInstance").getAsString():"";
        for(JsonElement value:rows){JsonObject row=value.getAsJsonObject(),context=row.getAsJsonObject("context");
            if(!instance.isEmpty()&&evidence.has("structure")&&!evidence.get("structure").getAsString().isEmpty()
                    &&(!context.has("structureInstance")||!context.get("structureInstance").getAsString().equals(instance)))continue;
            biomes.add(row.get("biome").getAsString());ids.add(row.get("id"));
        }
        out.addProperty("step",step+1);out.addProperty("title",target.title);out.addProperty("requiredRegions",required);out.addProperty("photographedRegions",biomes.size());
        out.addProperty("ready",biomes.size()>=required);out.add("photoIds",ids);
        out.addProperty("nextAction",biomes.size()>=required?"照片已齐；继续原来的走查、返程和交付":"在本阶段目标地点用 /mycli photo take 旅行纪念 first 1 拍清楚当地景物；多群系时换群系并换照片名，再用 photo album 看检查结果");return out;
    }
    private JsonObject savedSurvey(Player p,int step) {
        String raw=step==index(p)?plugin.getConfig().getString(marketPath(p)+".last-evidence","{}"):"{}";
        if(step!=index(p))for(Map<?,?> row:plugin.getConfig().getMapList(marketPath(p)+".verified-steps"))if(row.get("step") instanceof Number n&&n.intValue()==step+1)raw=String.valueOf(row.get("evidence"));
        try{return JsonParser.parseString(raw).getAsJsonObject();}catch(RuntimeException e){return new JsonObject();}
    }
    JsonObject photoStatus(Player p) {
        JsonObject out=new JsonObject();JsonArray stages=new JsonArray();Task task=frozen(p);boolean required=!plugin.skillAssessments().photoExam(p).isEmpty();
        out.addProperty("required",required);out.addProperty("nextCommand","/mycli photo menu");
        if(required&&task!=null)for(int i=0;i<task.steps.size();i++)if(photoStep(task.steps.get(i)))stages.add(photoStepStatus(p,task,i,savedSurvey(p,i)));
        out.add("stages",stages);return out;
    }
    void surveyStatus(Player player) {
        Task task = frozen(player);
        if (task == null) return;
        JsonObject state = progressState(player), guide = state.getAsJsonObject("guidance");
        if (plugin.communication().compact(player)) {
            JsonObject notice = new JsonObject(); notice.addProperty("task", task.id());
            if (state.has("runId")) notice.add("runId", state.get("runId"));
            notice.addProperty("step", index(player) + 1);
            notice.add("progress", state.get("progress")); notice.add("target", state.get("target"));
            notice.add("remaining", state.get("remaining")); notice.add("guidance", guide);
            send(player, "MC_MARKET_STATUS", notice);
        } else showGuidance(player, guide);
    }
    private EngineeringSites.Result snapshot(Player player, Step step) {
        return step.map != null ? maps.snapshot(player,step.map,step.target,run(player))
                : exploration.snapshot(player,step.exploration,step.target,run(player)+":"+index(player));
    }
    private JsonObject guidance(Player player, Step step, EngineeringSites.Result result) {
        var at=player.getLocation();JsonObject photo=new JsonObject();
        boolean required=photoStep(step)&&!plugin.skillAssessments().photoExam(player).isEmpty();photo.addProperty("required",required);
        if(required){photo=photoStepStatus(player,frozen(player),index(player),result.evidence());photo.addProperty("required",true);}
        if(step.map!=null) {
            // A fresh readonly location check prevents a latched completed survey
            // from claiming that the traveller is still at the photo location.
            EngineeringSites.Result current=maps.snapshot(player,step.map,step.target,run(player));
            return QuestGuidance.map(maps.info(player),current.evidence(),current.reason(),step.target,
                    at.getWorld().getUID().toString(),at.getX(),at.getY(),at.getZ(),
                    player.getGameMode()==GameMode.SURVIVAL&&!player.isDead()&&!player.isFlying(),photo);
        }
        JsonObject guide=ExplorationGuidance.guide(step.exploration,step.target,step.exploration.navigation(at),result.evidence(),result.reason(),landmarks,at.getBlockX(),at.getBlockZ());
        if (guide.has("surveyCheck")) {
            JsonObject check = guide.getAsJsonObject("surveyCheck");
            check.addProperty("runId", run(player));
            check.addProperty("step", index(player) + 1);
            check.addProperty("worldKey", at.getWorld().getKey().toString());
            check.addProperty("feetY", at.getBlockY());
        }
        if (guide.has("atReference") && guide.get("atReference").getAsBoolean()) {
            var reference = guide.getAsJsonObject("landmark");
            var entry = plugin.publicWarp("nether_fortress");
            if (entry != null && entry.getWorld() == at.getWorld() && entry.distanceSquared(at) <= 128 * 128
                    && entry.distanceSquared(at) > 4
                    && ExplorationObjectives.publicPassage(entry, step.exploration, reference.get("x").getAsInt(), reference.get("z").getAsInt())
                    && HomeLanding.exactIssue(player, entry) == null)
                ExplorationGuidance.publicPassage(guide, entry.getBlockX(), entry.getBlockY(), entry.getBlockZ());
        }
        if (step.exploration.area() != null && !result.ready()) {
            guide.addProperty("nextAction", step.description + "；" + guide.get("nextAction").getAsString());
            guide.addProperty("stageTitle", step.title);
        }
        return QuestGuidance.exploration(guide,photo);
    }
    // Called only after the original owner, share and coordinates have been verified.
    org.bukkit.Location publicEntrance(String id, org.bukkit.Location published) {
        for (var place : landmarks) {
            var entry = place.entry();
            if (entry == null || !place.id().equals(id) || !place.world().equals(published.getWorld().getKey().toString())
                    || !entry.matches(published.getWorld().getUID(), published.getX(), published.getY(), published.getZ())) continue;
            var landing = published.clone();
            landing.setX(entry.x() + .5);
            landing.setY(entry.y());
            landing.setZ(entry.z() + .5);
            return landing;
        }
        return published;
    }
    JsonObject planningGuidance(Player player, Step step) {
        var at = player.getLocation(); JsonObject evidence = new JsonObject(); evidence.addProperty("validCurrentTarget", false);
        JsonObject out = ExplorationGuidance.guide(step.exploration, step.target, step.exploration.navigation(at), evidence, "", landmarks, at.getBlockX(), at.getBlockZ());
        out.addProperty("scope", "planning"); out.addProperty("ready", false);
        out.addProperty("summary", "这是出发前的目标线索；浏览不会接单，也不证明已到场。");
        if (step.exploration.area() != null) out.addProperty("nextAction", step.description + "；" + out.get("nextAction").getAsString());
        if (!out.has("optionalExpedition")) out.addProperty("nextCommand", "/mycli guild status"); return out;
    }
    static void showGuidance(Player player, JsonObject guide) {
        player.sendMessage("§b【当前阶段】" + guide.get("summary").getAsString());
        if(guide.has("objectives"))for(JsonElement value:guide.getAsJsonArray("objectives")) {
            JsonObject row=value.getAsJsonObject();String state=row.get("state").getAsString();
            player.sendMessage((state.equals("completed")?"§a✓ ":state.equals("current")?"§e➤ ":"§7○ ")+row.get("title").getAsString());
        }
        JsonArray missing = guide.getAsJsonArray("missingConditions");
        if (!missing.isEmpty()) player.sendMessage("§7还缺：" + String.join("；", missing.asList().stream().map(JsonElement::getAsString).toList()));
        if (guide.has("resumePosition")) {
            JsonObject at = guide.getAsJsonObject("resumePosition");
            player.sendMessage("§7上次走查位置：" + at.get("world").getAsString() + " X=" + (int)at.get("x").getAsDouble() + "、Z=" + (int)at.get("z").getAsDouble() + "，这是历史位置。");
        }
        player.sendMessage("§a下一步：" + guide.get("nextAction").getAsString());
    }
    private void surveyPlayers() {
        List<Player> online = new ArrayList<>(Bukkit.getOnlinePlayers());
        if (online.isEmpty()) return;
        long deadline = System.nanoTime() + 2_000_000;
        for (int n = 0; n < Math.min(4, online.size()); n++) {
            Player player = online.get(Math.floorMod(surveyCursor++, online.size()));
            Task task = frozen(player);
            if (task != null && player.getGameMode() == GameMode.SURVIVAL && !player.isDead()) {
                EngineeringSites.Result result=observe(player,task);
                if(result!=null&&tracker.due(player))tracker.update(player,run(player),task.title,guidance(player,task.steps.get(index(player)),result));
            } else tracker.remove(player.getUniqueId());
            if (System.nanoTime() >= deadline) break;
        }
    }
    private EngineeringSites.Result observe(Player player, Task task) {
        Step step = task.steps.get(index(player));
        if (step.exploration == null && step.map == null) return null;
        int previous = plugin.getConfig().getInt(activePath(player) + ".progress", 0);
        EngineeringSites.Result result = step.map != null ? maps.observe(player, step.map, step.target, run(player))
                : exploration.observe(player, step.exploration, step.target, run(player) + ":" + index(player));
        plugin.getConfig().set(activePath(player) + ".progress", result.progress());
        if (result.ready() && previous < step.target) {
            JsonObject data = new JsonObject(); data.addProperty("task", task.id()); data.addProperty("step", index(player) + 1);
            data.add("evidence", result.evidence());
            JsonObject guide=guidance(player,step,result);data.add("guidance",guide);send(player,"MC_MARKET_SURVEY",data);
            if (plugin.isHumanPlayer(player)) {
                plugin.guild().tryAutoAdvanceOrSettle(player);
            } else {
                player.sendMessage("§a走查证据已齐全。"+guide.get("summary").getAsString()+"；下一步 "+guide.get("nextCommand").getAsString());
            }
        }
        return result;
    }
    @EventHandler(ignoreCancelled = true, priority = org.bukkit.event.EventPriority.MONITOR)
    public void surveyTeleport(org.bukkit.event.player.PlayerTeleportEvent event) { exploration.resetMovement(event.getPlayer()); }
    @EventHandler public void surveyDeath(org.bukkit.event.entity.PlayerDeathEvent event) { exploration.resetMovement(event.getEntity()); }
    @EventHandler(ignoreCancelled = true, priority = org.bukkit.event.EventPriority.MONITOR)
    public void surveyMode(org.bukkit.event.player.PlayerGameModeChangeEvent event) { exploration.resetMovement(event.getPlayer()); }
    /** Explicit operator deployment option. Never recaptures an existing baseline or loads chunks. */
    private void registerStartupSites() {
        List<String> requested = YamlConfiguration.loadConfiguration(file).getStringList("register-once");
        if (requested.isEmpty()) return;
        if (requested.size() > 32 || requested.stream().anyMatch(id -> !drafts.containsKey(id))) {
            plugin.getLogger().warning("Task market register-once rejected: unknown site or more than 32 sites"); return;
        }
        java.util.ArrayDeque<String> queue = new java.util.ArrayDeque<>(new LinkedHashSet<>(requested));
        new org.bukkit.scheduler.BukkitRunnable() {
            boolean pending; int ticks;
            @Override public void run() {
                if (queue.isEmpty()) { cancel(); return; }
                if (++ticks > 120) { plugin.getLogger().warning("Task market sites still unavailable: " + queue); cancel(); return; }
                if (pending) return;
                String id = queue.peek();
                if (plugin.getConfig().contains(EngineeringSites.ROOT + "." + id)) { queue.remove(); return; }
                EngineeringSites.Site site = drafts.get(id);
                if (site == null) { queue.remove(); return; }
                pending = true;
                engineering.register(site, answer -> {
                    pending = false;
                    if (answer.startsWith("area_unloaded") || answer.startsWith("scan_busy")) return;
                    queue.remove(id); plugin.getLogger().info("Task market initial site: " + answer);
                    if (answer.startsWith("registered：")) publishAll();
                });
            }
        }.runTaskTimer(plugin, 20L, 20L);
    }
    boolean isMarket(String id) { return id != null && id.startsWith("tm_"); }
    private String activePath(Player player) { return "guild-players." + player.getUniqueId() + ".active"; }
    private String marketPath(Player player) { return activePath(player) + ".market"; }
    private int index(Player player) { return plugin.getConfig().getInt(marketPath(player) + ".step", 0); }
    private String run(Player player) { return plugin.getConfig().getString(marketPath(player) + ".run", ""); }

    boolean reload() {
        try {
            List<ExplorationGuidance.Landmark> nextLandmarks = ExplorationGuidance.load(new File(plugin.getDataFolder(), "exploration-landmarks.json").toPath());
            YamlConfiguration yaml = new YamlConfiguration(); yaml.load(file);
            if (yaml.getInt("schema-version") != 1) throw new IllegalArgumentException("schema-version");
            for (String resource : List.of("resident-contracts.yml", "route-contracts.yml")) {
                YamlConfiguration residents = new YamlConfiguration(); residents.load(new File(plugin.getDataFolder(), resource));
                if (residents.getInt("schema-version") != 1 || residents.getConfigurationSection("tasks") == null)
                    throw new IllegalArgumentException(resource + " schema-version/tasks");
                for (String key : residents.getConfigurationSection("tasks").getKeys(false)) {
                    if (yaml.contains("tasks." + key)) throw new IllegalArgumentException("duplicate contract " + key);
                    yaml.createSection("tasks." + key, residents.getConfigurationSection("tasks." + key).getValues(false));
                }
            }
            ConfigurationSection siteRows = yaml.getConfigurationSection("sites"), taskRows = yaml.getConfigurationSection("tasks");
            if (siteRows == null || taskRows == null || taskRows.getKeys(false).size() > 128
                    || siteRows.getKeys(false).size() > 32) throw new IllegalArgumentException("max 128 tasks / 32 sites");
            Map<String, EngineeringSites.Site> nextSites = new LinkedHashMap<>();
            for (String id : siteRows.getKeys(false)) {
                EngineeringSites.Site site = EngineeringSites.parse(id, siteRows.getConfigurationSection(id));
                if (engineering.exists(id) && !engineering.site(id).equals(site))
                    throw new IllegalArgumentException(id + " 已登记，不能改变旧快照的范围或验收定义；请用新场地 ID。");
                nextSites.put(id, site);
            }
            Map<String, Task> nextTasks = new LinkedHashMap<>();
            Set<String> landIds = new LinkedHashSet<>();
            for (String key : taskRows.getKeys(false)) {
                ConfigurationSection row = taskRows.getConfigurationSection(key);
                for (Map<?, ?> step : row.getMapList("steps")) TaskGuidance.validateStep(step);
                Task task = parse(key, row);
                if (task.grant != null && !landIds.add(task.grant.landId())) throw new IllegalArgumentException("duplicate handover land ID");
                if (task.enabled) for (Step step : task.steps) if (EngineeringSites.GOALS.contains(step.goal)) {
                    EngineeringSites.Site site = nextSites.getOrDefault(step.site, engineering.site(step.site));
                    if (site == null) throw new IllegalArgumentException(task.id() + " missing site " + step.site);
                    if (step.goal == GuildManager.Goal.BRIDGE && site.start() == null)
                        throw new IllegalArgumentException(task.id() + " bridge needs start/end");
                    if (step.goal == GuildManager.Goal.BRIDGE && (site.start().y() < site.deckY()
                            || site.start().y() > site.deckY() + 4 || site.end().y() < site.deckY() || site.end().y() > site.deckY() + 4))
                        throw new IllegalArgumentException(task.id() + " bridge endpoints outside deck height band");
                    if (step.goal == GuildManager.Goal.REDSTONE && (site.components().isEmpty() || site.outputs().isEmpty()))
                        throw new IllegalArgumentException(task.id() + " redstone needs components/outputs");
                    if (step.goal == GuildManager.Goal.ROAD && site.box().min().y() != site.box().max().y())
                        throw new IllegalArgumentException(task.id() + " road bounds must have one deck layer");
                }
                nextTasks.put(task.id(), task);
            }
            drafts = java.util.Collections.unmodifiableMap(nextSites);
            tasks = java.util.Collections.unmodifiableMap(nextTasks);
            landmarks = nextLandmarks;
            plugin.getLogger().info("Task market loaded " + tasks.size() + " tasks, " + drafts.size() + " site definitions");
            publishAll();
            return true;
        } catch (Exception error) {
            plugin.getLogger().warning("Task market reload rejected; previous definitions retained: " + error.getMessage());
            return false;
        }
    }
    private Task parse(String key, ConfigurationSection row) {
        if (!key.matches("[a-z0-9_]{2,40}") || row == null) throw new IllegalArgumentException("task " + key);
        plugin.professions().validateTask(row);
        String title = text(row, "title", 60), description = text(row, "description", 180);
        String beneficiary = row.getString("beneficiary", "千灯纪居民");
        if (beneficiary.length() > 40) throw new IllegalArgumentException(key + " beneficiary");
        String scope = row.getString("scope", "personal");
        if (!scope.equals("personal") && !scope.equals("project")) throw new IllegalArgumentException(key + " scope");
        String repeat = row.getString("repeat", "daily");
        if (!Set.of("daily", "once", "destination").contains(repeat)) throw new IllegalArgumentException(key + " repeat");
        int rank = row.getInt("min-rank", 0), fame = row.getInt("reward.fame"), emeralds = row.getInt("reward.emeralds");
        int bonusCount = row.getInt("reward.bonus-count");
        Material icon = item(row.getString("icon", "")), bonus = item(row.getString("reward.bonus", ""));
        if (rank < 0 || rank > 5 || fame < 1 || fame > 100 || emeralds < 1 || emeralds > 64
                || bonusCount < 1 || bonusCount > 64) throw new IllegalArgumentException(key + " reward/rank");
        List<Step> steps = new ArrayList<>();List<Map<String,Object>> frozenSteps=new ArrayList<>();
        for (Map<?, ?> raw : row.getMapList("steps")) {
            YamlConfiguration stepYaml = new YamlConfiguration(); raw.forEach((k, v) -> stepYaml.set(String.valueOf(k), v));
            GuildManager.Goal goal = GuildManager.Goal.valueOf(stepYaml.getString("goal", "").toUpperCase(Locale.ROOT));
            if (!ACTIONS.contains(goal) && !EngineeringSites.GOALS.contains(goal)) throw new IllegalArgumentException(key + " goal");
            int target = stepYaml.getInt("target", 1), floor = stepYaml.getInt("floor", 0);
            if (target < 1 || target > 4096 || goal == GuildManager.Goal.ROAD && target > 100
                    || Set.of(GuildManager.Goal.FLOOR, GuildManager.Goal.PARTY_FLOOR).contains(goal) && (floor < 1 || floor > 15))
                throw new IllegalArgumentException(key + " step target/floor");
            String site = stepYaml.getString("site", "");
            if (Set.of(GuildManager.Goal.HARVEST, GuildManager.Goal.REPLANT).contains(goal)) {
                site = stepYaml.getString("crop", "WHEAT").toUpperCase(Locale.ROOT);
                if (!Set.of("WHEAT", "CARROTS", "POTATOES", "BEETROOTS", "NETHER_WART").contains(site))
                    throw new IllegalArgumentException(key + " crop");
                String requiredCrop = site;
                if (goal == GuildManager.Goal.REPLANT && steps.stream().filter(s -> s.goal == GuildManager.Goal.HARVEST && requiredCrop.equals(s.site)).mapToInt(Step::target).sum() < target)
                    throw new IllegalArgumentException(key + " replant needs an earlier matching harvest");
            }
            if (goal == GuildManager.Goal.TRADE) {
                site = stepYaml.getString("shop", "");
                try { site = UUID.fromString(site).toString(); } catch (IllegalArgumentException e) { throw new IllegalArgumentException(key + " shop UUID"); }
            }
            if ((goal == GuildManager.Goal.PHOTO || goal == GuildManager.Goal.PHOTO_HANG) && target > 64
                    || goal == GuildManager.Goal.PHOTO_HANG && steps.stream().filter(s -> s.goal == GuildManager.Goal.PHOTO).mapToInt(Step::target).sum() < target)
                throw new IllegalArgumentException(key + " hanging needs enough earlier new photos (max 64)");
            if (goal == GuildManager.Goal.SITE_CLEAR && !site.matches("[a-z0-9_]{2,40}"))
                throw new IllegalArgumentException(key + " dungeon site");
            if (goal == GuildManager.Goal.SKILL_CAST && !site.isEmpty() && !site.matches("[a-z0-9_]{1,40}"))
                throw new IllegalArgumentException(key + " skill ID");
            AssessmentCatalog.Definition assessment=null;
            if(goal==GuildManager.Goal.SKILL_ASSESSMENT) {
                site=stepYaml.getString("assessment","");
                assessment=stepYaml.contains("assessment-definition")?AssessmentCatalog.frozen(stepYaml.getString("assessment-definition"))
                        :plugin.skillAssessments().definition(site);
                if(assessment==null||!assessment.id().equals(site)||target!=1||!scope.equals("personal"))throw new IllegalArgumentException(key+" assessment needs known ID, personal scope and target 1");
                stepYaml.set("assessment-definition",AssessmentCatalog.snapshot(assessment));
            }
            if (EngineeringSites.GOALS.contains(goal) && (!scope.equals("project") || !site.matches("[a-z0-9_]{2,40}")))
                throw new IllegalArgumentException(key + " engineering needs project scope + site");
            if (goal == GuildManager.Goal.DONATE || goal == GuildManager.Goal.CRAFT) site = item(stepYaml.getString("item", "")).name();
            if (goal == GuildManager.Goal.FISH) {
                site = stepYaml.getString("item", "ANY_FISH").toUpperCase(Locale.ROOT);
                if (site.equals("ANY_FISH")) site = null;
                else if (!Set.of("COD", "SALMON", "TROPICAL_FISH", "PUFFERFISH").contains(site)) throw new IllegalArgumentException(key + " fish");
            }
            if (goal == GuildManager.Goal.EXPLORE && DungeonExpeditions.site(site) == null)
                throw new IllegalArgumentException(key + " unknown expedition site");
            int chest = stepYaml.contains("chest") ? CHESTS.getOrDefault(stepYaml.getString("chest"), -2) : -1;
            if (chest == -2 || chest >= 0 && goal != GuildManager.Goal.DONATE) throw new IllegalArgumentException(key + " chest");
            ExplorationObjectives.Target survey = ExplorationObjectives.parse(goal, stepYaml, target);
            MapObjectives.Rules map = goal == GuildManager.Goal.MAP_HUNT ? MapObjectives.parse(stepYaml, target) : null;
            CombatObjectives.Spec combat = CombatObjectives.parse(raw.get("combat"));
            if (raw.containsKey("combat") && combat == null) throw new IllegalArgumentException(key + " combat cannot be null");
            if (combat != null && stepYaml.contains("target") && !stepYaml.isInt("target"))
                throw new IllegalArgumentException(key + " combat target must be an integer");
            if (combat != null && goal != GuildManager.Goal.KILLS)
                throw new IllegalArgumentException(key + " combat conditions require goal kills");
            if (goal == GuildManager.Goal.RETURN && (steps.isEmpty() || steps.getLast().exploration == null
                    || steps.getLast().exploration.goal() == GuildManager.Goal.RETURN
                    || survey.area() == null && steps.getLast().exploration.dimension().equals(survey.dimension())))
                throw new IllegalArgumentException(key + " return must follow exploration in another dimension or have explicit local bounds");
            if (stepYaml.contains("area") && survey == null) throw new IllegalArgumentException(key + " area requires an exploration goal");
            steps.add(new Step(text(stepYaml, "title", 50), TaskGuidance.legacyDescription(text(stepYaml, "description", 180), raw), goal, target, floor,
                    site == null || site.isBlank() ? null : site, chest, survey, map,assessment,combat));
            frozenSteps.add(stepYaml.getValues(false));
        }
        if (steps.isEmpty() || steps.size() > 8 || scope.equals("project") && steps.stream().noneMatch(s -> EngineeringSites.GOALS.contains(s.goal)))
            throw new IllegalArgumentException(key + " steps (1..8; project must contain engineering)");
        long mapSteps = steps.stream().filter(s -> s.map != null).count();
        if (mapSteps > 1 || mapSteps == 1 && (scope.equals("project") || steps.getLast().map == null)
                || repeat.equals("destination") && mapSteps != 1)
            throw new IllegalArgumentException(key + " map_hunt must be the last personal step; destination repeat requires it");
        row.set("steps",frozenSteps);
        YamlConfiguration frozen = new YamlConfiguration(); frozen.set("task", row.getValues(false));
        String route = TaskRouteCatalog.route(row.getString("route", ""), steps.stream().map(s -> s.goal.name()).toList());
        if (row.contains("beginner") && !row.isBoolean("beginner")) throw new IllegalArgumentException(key + " beginner boolean");
        return new Task(key, title, description, beneficiary, icon, row.getBoolean("enabled", true), scope.equals("project"), repeat.equals("once"), repeat.equals("destination"),
                rank, fame, emeralds, bonus, bonusCount, List.copyOf(steps), ProjectHandovers.parse(row, scope.equals("project"), steps),
                ProjectSupply.Config.parse(row), frozen.saveToString(), route, row.getBoolean("beginner", false));
    }
    private static String text(ConfigurationSection row, String key, int limit) {
        String value = row.getString(key, "");
        if (value.isBlank() || value.length() > limit) throw new IllegalArgumentException(key + " text"); return value;
    }
    private static Material item(String name) {
        Material type = Material.matchMaterial(name);
        if (type == null || !type.isItem() || type.isAir()) throw new IllegalArgumentException("item " + name); return type;
    }
    Task frozen(Player player) {
        if (!isMarket(plugin.getConfig().getString(activePath(player) + ".id", ""))) return null;
        String definition = plugin.getConfig().getString(marketPath(player) + ".definition", "");
        Frozen cached = frozenTasks.get(player.getUniqueId());
        if (cached != null && cached.definition.equals(definition)) return cached.task;
        try {
            YamlConfiguration yaml = new YamlConfiguration(); yaml.loadFromString(definition);
            String id = plugin.getConfig().getString(activePath(player) + ".id", "");
            Task task = parse(id.substring(3), yaml.getConfigurationSection("task"));
            if (index(player) < 0 || index(player) >= task.steps.size()) throw new IllegalArgumentException("step index");
            frozenTasks.put(player.getUniqueId(), new Frozen(definition, task)); return task;
        } catch (Exception error) {
            frozenTasks.put(player.getUniqueId(), new Frozen(definition, null));
            plugin.getLogger().warning("Invalid active task snapshot retained for " + player.getUniqueId()); return null;
        }
    }
    GuildManager.Contract offered(String id) { Task task = tasks.get(id); return task == null || !task.enabled ? null : task.contract(0); }
    GuildManager.Contract active(Player player) { Task task = frozen(player); return task == null ? null : task.contract(index(player)); }
    JsonObject progressState(Player player) {
        Task task=frozen(player); JsonObject out=new JsonObject();
        if(task==null){out.addProperty("available",false);return out;}
        int stage=index(player); Step step=task.steps().get(stage);
        out.addProperty("available",true);out.addProperty("stage",stage+1);out.addProperty("stages",task.steps().size());
        out.addProperty("title",task.title());out.addProperty("stageTitle",step.title());
        out.addProperty("condition",TaskGuidance.step(step.goal(),step.description()));
        out.addProperty("goal",step.goal().name());out.addProperty("target",step.target());
        int progress = step.goal() == GuildManager.Goal.DONATE ? plugin.guild().marketProgress(player)
                : plugin.getConfig().getInt(activePath(player) + ".progress", 0);
        out.addProperty("progress", progress); out.addProperty("remaining", Math.max(0, step.target() - progress));
        out.addProperty("progressSource", step.goal() == GuildManager.Goal.DONATE ? "current_player_inventory" : "server_action_ledger");
        out.addProperty("route",task.route());
        out.addProperty("id",task.id());
        if (!run(player).isEmpty()) out.addProperty("runId", run(player));
        if(step.exploration()!=null){out.add("exploration",step.exploration().json());out.add("navigation",step.exploration().navigation(player.getLocation()));}
        if(step.map()!=null){JsonObject map=maps.info(player);if(map.has("map"))out.add("map",map.get("map"));out.addProperty("targetKind",QuestGuidance.text(map,"targetKind"));}
        if(step.map()!=null||step.exploration()!=null)out.add("guidance",guidance(player,step,snapshot(player,step)));
        else out.add("guidance", TaskProgressGuidance.guide(task.contract(stage), progress,
                step.combat() == null ? null : step.combat().json(),
                plugin.getConfig().getString(marketPath(player) + ".last-reason", ""), savedSurvey(player, stage)));
        if(step.goal()==GuildManager.Goal.PEAK)out.add("guidance",PeakSurvey.guide(out.getAsJsonObject("guidance"),PeakSurvey.inspect(player.getLocation())));
        if(step.combat()!=null)out.add("combat",step.combat().json());
        JsonObject guide = actionGuidance(player, task, out.getAsJsonObject("guidance"));
        out.add("guidance", guide);
        out.addProperty("ready", guide.get("ready").getAsBoolean());
        out.add("nextCommand", guide.get("nextCommand"));
        JsonObject last = lastActions.get(player.getUniqueId());
        if (last != null && last.get("stepToken").getAsString().equals(stepToken(player))
                && System.currentTimeMillis() - last.get("observedAtMs").getAsLong() < 300_000) out.add("lastAttempt", last.deepCopy());
        out.addProperty("requiresVerification",EngineeringSites.GOALS.contains(step.goal()));
        return out;
    }
    private JsonObject actionGuidance(Player player, Task task, JsonObject guide) {
        if(task.steps().get(index(player)).goal()==GuildManager.Goal.SITE_CLEAR)
            return DungeonAdvice.attach(guide,plugin.siteDungeons().advice(player,task.steps().get(index(player)).site()));
        if (task.steps().get(index(player)).goal() == GuildManager.Goal.REPLANT) {
            Map<String, String> worlds = new HashMap<>();
            for (org.bukkit.World world : Bukkit.getWorlds()) worlds.put(world.getUID().toString(), world.getName());
            org.bukkit.Location at = player.getLocation();
            return ReplantGuidance.attach(guide, task.steps().get(index(player)).site(),
                    plugin.getConfig().getStringList(marketPath(player) + ".harvested"),
                    plugin.getConfig().getStringList(marketPath(player) + ".action-evidence"), worlds,
                    at.getWorld().getName(), at.getX(), at.getY(), at.getZ());
        }
        return task.steps().get(index(player)).goal() == GuildManager.Goal.PARRY
                ? TaskProgressGuidance.parry(guide, plugin.professions().readGuardSkill(player, task.definition())) : guide;
    }
    JsonObject examRequirements(Player player) {
        Task task=frozen(player);if(task==null)return null;Step step=task.steps().get(index(player));
        JsonObject out=progressState(player);out.addProperty("id",task.id());
        if(step.exploration()!=null)out.add("exploration",step.exploration().json());
        if(step.map()!=null){out.add("mapHunt",step.map().json());out.add("map",maps.info(player));}
        out.add("photography",photoStatus(player));out.addProperty("verifyCommand","/mycli guild verify");out.addProperty("claimCommand","/mycli guild claim");return out;
    }
    AssessmentCatalog.Definition activeAssessment(Player player) {Task task=frozen(player);return task==null?null:task.steps.get(index(player)).assessment;}
    boolean suppliesAssessmentProof(String id,List<String> proofs) {
        Task task=tasks.get(id);if(task==null||task.steps.stream().anyMatch(s->s.assessment!=null))return false;
        return proofs.contains("survey")&&task.steps.stream().anyMatch(s->s.exploration!=null||s.map!=null)
                ||proofs.contains("project")&&task.project||proofs.contains("supply")&&task.steps.stream().anyMatch(s->s.goal==GuildManager.Goal.DONATE);
    }
    List<Task> offers() { return tasks.values().stream().filter(Task::enabled).toList(); }
    boolean availableOffer(Player player, String id) {
        Task task = tasks.get(id);
        return task != null && task.enabled() && offerState(task, player).equals("available");
    }
    TaskRoutes routes() { return routes; }
    Task find(Player player, String id) {
        Task active = frozen(player);
        return active != null && active.id().equals(id) ? active : tasks.get(id);
    }
    String offerState(Task task, Player player) {
        String current = state(task, player);
        if (!current.equals("available")) return current;
        if (plugin.isObserver(player) || player.getGameMode() != GameMode.SURVIVAL) return "requires_survival";
        if (plugin.guild().readRank(player) < task.minRank()) return "rank_required";
        String qualification = plugin.professions().taskDenial(player, task.definition());
        if (!qualification.equals("available")) return qualification;
        if (plugin.guild().hasActiveContract(player)) return "another_contract_active";
        if (plugin.skillAssessments() != null && plugin.skillAssessments().busy(player)
                && !plugin.skillAssessments().canAttachContract(player, task.id())) return "exam_contract_incompatible";
        if (task.steps.stream().anyMatch(s -> s.map != null)) {
            String denial = maps.denial(player);
            if (!denial.equals("available")) return denial;
        }
        return current;
    }
    JsonObject assessmentContracts(Player player, List<String> proofs) {
        Map<String,String> states = new HashMap<>();
        List<Task> matching = offers().stream().filter(t -> suppliesAssessmentProof(t.id(), proofs))
                .peek(t -> states.put(t.id(), offerState(t, player)))
                .sorted(java.util.Comparator.comparing((Task t) -> !states.get(t.id()).equals("available"))
                        .thenComparing(java.util.Comparator.comparing(Task::beginner).reversed())
                        .thenComparingInt(Task::minRank).thenComparing(Task::id)).toList();
        JsonObject out = new JsonObject(); JsonArray items = new JsonArray();
        out.addProperty("total", matching.size());
        out.addProperty("availableCount", matching.stream().filter(t -> states.get(t.id()).equals("available")).count());
        for (Task task : matching.stream().limit(7).toList()) {
            JsonObject row = summary(task); String status = states.get(task.id());
            row.addProperty("status", status); row.addProperty("countsForExam", true);
            row.addProperty("detailCommand", "/mycli tasks info " + task.id());
            if (status.equals("available")) row.addProperty("acceptCommand", "/mycli guild accept " + task.id());
            items.add(row);
        }
        out.add("items", items);
        out.addProperty("moreCommand", "/mycli tasks list all");
        return out;
    }
    boolean onceCompleted(String id) {
        return plugin.getConfig().getBoolean(ROOT + ".projects." + id + ".completed", false);
    }
    boolean onceCompleted(Player player, String id) {
        if (onceCompleted(id)) return true;
        Task active = frozen(player), task = active != null && active.id().equals(id) ? active : tasks.get(id);
        return task != null && task.repeatOnce && plugin.getConfig().contains("guild-players." + player.getUniqueId() + ".everDone." + id);
    }
    boolean destinationRepeat(Player player, String id) {
        Task active = frozen(player), task = active != null && active.id().equals(id) ? active : tasks.get(id);
        return task != null && task.repeatDestination;
    }
    String gate(Task task) {
        if (onceCompleted(task.id())) return "project_completed";
        if (task.project && !plugin.getConfig().getString(ROOT + ".projects." + task.id() + ".owner", "").isEmpty()) return "project_reserved";
        for (String site : task.sites()) if (!engineering.available(site)) return "site_unavailable:" + site;
        String handover = handovers.available(task, "");
        if (!handover.equals("available")) return handover;
        return "available";
    }
    private String state(Task task, Player player) {
        if (task.id().equals(plugin.getConfig().getString(ExplorationPauseStore.root(player.getUniqueId()) + ".paused-exploration.id", ""))) return "paused";
        String gate = gate(task);
        if (task.id().equals(plugin.getConfig().getString(activePath(player) + ".id", ""))) return "in_progress";
        if (task.repeatOnce && onceCompleted(player, task.id())) return "completed_once";
        if (!task.repeatDestination && gate.equals("available") && java.time.LocalDate.now(java.time.ZoneId.of("Asia/Shanghai")).toString()
                .equals(plugin.getConfig().getString("guild-players." + player.getUniqueId() + ".daily." + task.id(), ""))) return "done_today";
        return gate;
    }
    boolean canAccept(Player player, GuildManager.Contract contract) {
        Task task = tasks.get(contract.id());
        if (task == null || !task.enabled) return false;
        JsonObject paused = pausedState(player);
        if (paused.has("id") && contract.id().equals(paused.get("id").getAsString())) {
            player.sendMessage("§e这张远征已暂存；用 /mycli tasks resume 继续原阶段，不用重新接单。"); return false;
        }
        String qualification = plugin.professions().taskDenial(player, task.definition);
        if (!qualification.equals("available")) { ActionFeedback.advice("market", qualification, task.id()).send(player); return false; }
        if (task.repeatOnce && onceCompleted(player, task.id())) { player.sendMessage("§e这张远行履历已完成；每人仅结算一次。可以选择其他探索委托。"); return false; }
        String gate = gate(task);
        if (!gate.equals("available")) { ActionFeedback.advice("market", gate, task.id()).send(player); return false; }
        if (player.getGameMode() != GameMode.SURVIVAL) { player.sendMessage("§e任务市场需要生存模式；请使用生存角色，/mycli status 核对状态，/mycli guild board 查看可接任务。"); return false; }
        if (task.steps.stream().anyMatch(s -> s.map != null)) {
            String denial = maps.denial(player);
            if (!denial.equals("available")) { player.sendMessage("§e不能接寻宝委托：" + denial + "。" + MapObjectives.hint(denial)); return false; }
        }
        return true;
    }
    void accepted(Player player, String id) {
        exploration.clear(player);
        maps.clear(player);
        Task task = tasks.get(id); String run = UUID.randomUUID().toString(); String path = marketPath(player);
        plugin.getConfig().set(path + ".definition", task.definition);
        plugin.getConfig().set(path + ".skill-rewards", plugin.professions().rewards("guild_contract", id));
        frozenTasks.put(player.getUniqueId(), new Frozen(task.definition, task));
        plugin.getConfig().set(path + ".run", run); plugin.getConfig().set(path + ".step", 0);
        plugin.getConfig().set(path + ".started-at", System.currentTimeMillis());
        plugin.getConfig().set(path + ".step-started-at", System.currentTimeMillis());
        for (int i = 0; i < task.steps.size(); i++) if (task.steps.get(i).map != null) maps.accepted(player, run, i);
        if (task.project) {
            plugin.getConfig().set(ROOT + ".projects." + id + ".owner", player.getUniqueId().toString());
            plugin.getConfig().set(ROOT + ".projects." + id + ".run", run);
            for (String site : task.sites()) engineering.reserve(site, player, run);
        }
    }
    int chest(Player player) { Task task = frozen(player); return task == null ? -1 : task.steps.get(index(player)).chest; }
    void mapInfo(Player player) {
        JsonObject data = maps.info(player);
        Task task = frozen(player);
        if (task != null) for (Step step : task.steps) if (step.map != null) data.add("requirements", step.map.json());
        if(task!=null&&task.steps.get(index(player)).map!=null) {
            Step step=task.steps.get(index(player));EngineeringSites.Result current=snapshot(player,step);
            data.add("guidance",guidance(player,step,current));
            if(current.evidence().has("requirements"))data.add("requirements",current.evidence().get("requirements"));
        }
        if (data.get("success").getAsBoolean()) {
            JsonObject map = data.getAsJsonObject("map");
            player.sendMessage("§6地图目标：" + map.get("title").getAsString() + "；" + map.get("dimension").getAsString()
                    + " X=" + map.get("x") + " Z=" + map.get("z") + "（图上标记，不提供藏宝深度）。");
            player.sendMessage("MC_TREASURE_TARGET mapId=" + map.get("mapId") + " dimension=" + map.get("dimension").getAsString()
                    + " x=" + map.get("x") + " z=" + map.get("z") + " heightKnown=false");
            if (data.has("returnTo")) {
                JsonObject at = data.getAsJsonObject("returnTo");
                player.sendMessage("MC_TREASURE_RETURN dimension=" + at.get("dimension").getAsString() + " x=" + at.get("x")
                        + " y=" + at.get("y") + " z=" + at.get("z"));
            }
            player.sendMessage("§7" + (data.has("returnTo") ? "已绑定接单时的地图；换主手物品不改变目的地。" : "主手持此图后接 tm_map_hunt；先找目标、探索，再回接单点交付。"));
        } else player.sendMessage("§e" + MapObjectives.hint(data.get("reason").getAsString()));
        send(player, "MC_TREASURE_MAP", data);
    }
    boolean engineering(GuildManager.Contract contract) { return contract != null && EngineeringSites.GOALS.contains(contract.goal()); }

    void verify(Player player, GuildManager.Contract contract, Consumer<Boolean> finish) {
        Task task = frozen(player);
        if (task == null || !contract.id().equals(task.id()) || player.getGameMode() != GameMode.SURVIVAL || player.isDead()) {
            player.sendMessage("§c任务状态无效；未交付或领奖。停止重交，/mycli guild status 保留当前记录并把任务ID和时间告知服主。"); finish.accept(false); return;
        }
        long now = System.currentTimeMillis();
        if (!checking.add(player.getUniqueId())) { player.sendMessage("§e正在验收，请等待当前结果。"); verificationRefused(player,task,"verification_in_progress",1000,finish); return; }
        if (now - lastCheck.getOrDefault(player.getUniqueId(), 0L) < 1000) {
            checking.remove(player.getUniqueId()); player.sendMessage("§e请等待一秒再验收。"); verificationRefused(player,task,"verification_throttled",1000-(now-lastCheck.get(player.getUniqueId())),finish); return;
        }
        lastCheck.put(player.getUniqueId(), now);
        String run = run(player); int step = index(player);
        if (task.steps.get(step).exploration != null || task.steps.get(step).map != null) {
            EngineeringSites.Result result = observe(player, task);
            if (result.ready() && step + 1 == task.steps.size()) recheckEarlier(player, task, run, step, 0, result, finish);
            else checked(player, task, run, step, result, finish);
            return;
        }
        if (!engineering(contract)) {
            int progress = plugin.guild().marketProgress(player);
            JsonObject evidence = new JsonObject(); evidence.addProperty("source", "server_action_events");
            evidence.addProperty("goal", contract.goal().name().toLowerCase(Locale.ROOT));
            evidence.addProperty("observedProgress", progress); evidence.addProperty("target", contract.target());
            evidence.addProperty("itemOrSite", contract.siteId() == null ? "" : contract.siteId());
            evidence.addProperty("floor", contract.floor());
            EngineeringSites.Result result = new EngineeringSites.Result(progress >= contract.target(), progress,
                    progress >= contract.target() ? "ready" : "action_progress_incomplete", evidence);
            if (result.ready() && step + 1 == task.steps.size())
                recheckEarlier(player, task, run, step, 0, result, finish);
            else checked(player, task, run, step, result, finish);
            return;
        }
        player.sendMessage("§7正在验收实际方块；请暂停施工。");
        engineering.verify(player, contract, run, result -> {
            if (result.ready() && step + 1 == task.steps.size())
                recheckEarlier(player, task, run, step, 0, result, finish);
            else checked(player, task, run, step, result, finish);
        });
    }
    // Private receipt correlation only. It never grants building rights or replaces a site check.
    static void bindEngineeringReceipt(JsonObject data, UUID subject, String run, int step) {
        if (run == null || run.isBlank() || step < 1) return;
        data.addProperty("subjectUuid", subject.toString());
        data.addProperty("runId", run);
        data.addProperty("step", step);
    }
    private void verificationRefused(Player player,Task task,String reason,long retryAfter,Consumer<Boolean> finish) {
        JsonObject data=new JsonObject();data.addProperty("success",false);data.addProperty("reason",reason);
        data.addProperty("completed",false);data.addProperty("changed",false);data.addProperty("retryable",true);
        data.addProperty("retryAfterMs",retryAfter);data.addProperty("nextSafeRead","/mycli guild status");
        int step = index(player);
        if (step >= 0 && step < task.steps.size() && engineering(task.contract(step))) {
            data.addProperty("task", task.id());
            bindEngineeringReceipt(data, player.getUniqueId(), run(player), step + 1);
        }
        send(player,"MC_MARKET_VERIFY",data);finish.accept(false);
    }
    private void recheckEarlier(Player player, Task task, String run, int currentStep, int earlier,
            EngineeringSites.Result current, Consumer<Boolean> finish) {
        while (earlier < currentStep && !engineering(task.contract(earlier))) earlier++;
        if (earlier >= currentStep) { checked(player, task, run, currentStep, current, finish); return; }
        int previous = earlier;
        engineering.recheck(player, task.contract(previous), run, result -> {
            if (!result.ready()) {
                result.evidence().addProperty("failedEarlierStep", previous + 1);
                checked(player, task, run, currentStep, new EngineeringSites.Result(false, 0,
                        result.reason(), result.evidence()), finish);
            } else recheckEarlier(player, task, run, currentStep, previous + 1, current, finish);
        });
    }
    private void checked(Player player, Task task, String run, int step, EngineeringSites.Result result, Consumer<Boolean> finish) {
        checking.remove(player.getUniqueId());
        if (!run.equals(run(player)) || step != index(player) || !player.isOnline()) { finish.accept(false); return; }
        if(!plugin.skillAssessments().photoExam(player).isEmpty()) {
            JsonArray photos=new JsonArray();boolean complete=true;
            for(int i=0;i<task.steps.size();i++)if(photoStep(task.steps.get(i))&&(i==step||step==task.steps.size()-1)) {
                JsonObject status=photoStepStatus(player,task,i,i==step?result.evidence():savedSurvey(player,i));photos.add(status);complete&=status.get("ready").getAsBoolean();
            }
            result.evidence().add("photography",photos);
            // A completed map survey still needs its photo before the return
            // journey. Report that actionable blocker rather than sending the
            // traveller home and only then revealing the missing photograph.
            if(!complete&&(result.ready()||task.steps.get(step).map!=null&&QuestGuidance.flag(result.evidence(),"surveyed"))) {
                player.sendMessage("§e探索记录保留，还缺本次实地照片。先在目标地用 /mycli photo menu 拍景物；photo album 看检查与重拍建议，guild exam status 看各阶段数量。");
                result=new EngineeringSites.Result(false,result.progress(),"exploration_photo_required",result.evidence());
            }
        }
        String path = marketPath(player);
        if (engineering(task.contract(step))) plugin.getConfig().set(activePath(player) + ".progress", result.progress());
        plugin.getConfig().set(path + ".last-evidence", result.evidence().toString());
        plugin.getConfig().set(path + ".last-reason", result.reason());
        plugin.getConfig().set(path + ".last-verified-at", System.currentTimeMillis());
        // Busy / unloaded / distance errors are availability, not failed ability tests.
        boolean judged = Set.of("insufficient_road_coverage", "insufficient_new_blocks", "bridge_not_connected",
                "missing_components", "signal_not_observed", "action_progress_incomplete").contains(result.reason());
        if (!result.ready() && judged) {
            int failed = plugin.getConfig().getInt(path + ".failed-checks", 0) + 1;
            plugin.getConfig().set(path + ".failed-checks", failed);
            int judgedStep = result.evidence().has("failedEarlierStep") ? result.evidence().get("failedEarlierStep").getAsInt() - 1 : step;
            increment(player, task.steps.get(judgedStep).goal, "failed-checks");
        }
        plugin.saveConfig();
        JsonObject data = new JsonObject(); data.addProperty("task", task.id()); data.addProperty("step", step + 1);
        if (engineering(task.contract(step)) || result.evidence().has("failedEarlierStep"))
            bindEngineeringReceipt(data, player.getUniqueId(), run, step + 1);
        data.addProperty("ready", result.ready()); data.addProperty("progress", result.progress());
        data.addProperty("target", task.steps.get(step).target); data.addProperty("reason", result.reason());
        data.add("evidence", result.evidence());
        ActionFeedback.Advice advice = result.ready() ? null : ActionFeedback.advice("market", result.reason(), task.id());
        if (advice != null) advice.add(data);
        JsonObject guide = task.steps.get(step).exploration == null && task.steps.get(step).map == null
                ? TaskProgressGuidance.guide(task.contract(step), result.progress(), task.steps.get(step).combat == null ? null : task.steps.get(step).combat.json(), result.reason(), result.evidence())
                : guidance(player, task.steps.get(step), result);
        if (guide != null) {
            guide = actionGuidance(player, task, guide);
            data.add("guidance", guide); data.addProperty("nextAction", guide.get("nextAction").getAsString());
            JsonArray commands = new JsonArray(); commands.add(guide.get("nextCommand").getAsString()); data.add("nextCommands", commands);
        }
        send(player, "MC_MARKET_CHECK", data);
        if (guide != null) {if(!plugin.communication().compact(player))showGuidance(player,guide);}
        else player.sendMessage((result.ready() ? "§a验收通过：" : "§e验收未通过：") + result.reason()
                + "（" + result.progress() + "/" + task.steps.get(step).target + "）。");
        if (advice != null && guide == null) player.sendMessage("§a【正确做法】" + advice.next());
        if (task.steps.get(step).map != null && guide == null) player.sendMessage("§7" + MapObjectives.hint(result.reason()));
        JsonObject evidence = result.evidence();
        if (guide == null && evidence.has("distinctZones") && task.steps.get(step).goal != GuildManager.Goal.RETURN) player.sendMessage("§7探索：不同区域 " + evidence.get("distinctZones") + "/" + task.steps.get(step).target
                + "，有效行进 " + evidence.get("distance") + " 格 / " + evidence.get("movingSeconds") + " 秒，建筑区段 "
                + evidence.get("distinctSections") + "，高差 " + evidence.get("heightSpan") + "；生物群系 " + evidence.get("biomes") + "。条件见 guild market " + task.id());
        if (evidence.has("newBlocks")) player.sendMessage("§7施工证据：新增 " + evidence.get("newBlocks")
                + " 格，可走路面覆盖 " + evidence.get("coveragePercent") + "%，两端连通=" + evidence.get("connected") + "。");
        if (evidence.has("missingComponents")) {
            JsonObject missing = evidence.getAsJsonObject("missingComponents");
            player.sendMessage("§7实际通断输出：" + evidence.get("signalOutputsVerified") + "/" + evidence.get("signalOutputsRequired") + "。");
            missing.entrySet().forEach(part -> player.sendMessage("§e还缺新增构件：" + part.getKey() + " ×" + part.getValue()));
        }
        if (evidence.has("failedEarlierStep")) player.sendMessage("§e前面第 " + evidence.get("failedEarlierStep") + " 阶段已不满足，请先修复再交付。");
        finish.accept(result.ready());
    }
    /** The guild calls this after donation transfer and before rewards. Returns true if another step follows. */
    boolean advanceStep(Player player) {
        Task task = frozen(player); int index = index(player);
        if (task == null || index + 1 >= task.steps.size()) return false;
        recordStep(player, task, index);
        exploration.clear(player);
        String path = marketPath(player);
        plugin.getConfig().set(path + ".step", index + 1);
        plugin.getConfig().set(path + ".step-started-at", System.currentTimeMillis());
        plugin.getConfig().set(path + ".last-evidence", null); plugin.getConfig().set(path + ".last-reason", null);
        plugin.getConfig().set(activePath(player) + ".progress", 0);
        plugin.getConfig().set(path + ".action-evidence", null); plugin.getConfig().set(path + ".action-amount", null);
        // Native harvesters can replant before the owner has time to claim the harvest
        // step. Carry only verified replant events for that immediately paired step.
        if (task.steps.get(index).goal == GuildManager.Goal.HARVEST
                && task.steps.get(index + 1).goal == GuildManager.Goal.REPLANT
                && java.util.Objects.equals(task.steps.get(index).site, task.steps.get(index + 1).site)) {
            String crop = task.steps.get(index + 1).site;
            for (String proof : plugin.getConfig().getStringList(path + ".paired-replants")) {
                String prefix = crop + ":";
                if (proof.startsWith(prefix) && harvested(player, crop, proof.substring(prefix.length())))
                    action(player, GuildManager.Goal.REPLANT, 1, proof.substring(prefix.length()), false);
            }
        }
        plugin.getConfig().set(path + ".paired-replants", null);
        plugin.saveConfig();
        GuildManager.Contract next = task.contract(index + 1);
        player.sendMessage("§a阶段已交付，继续：" + next.title() + "。" + next.description()
                + "；全部阶段完成后统一领奖，已交付材料不会因放弃返还。");
        detail(player, task); return true;
    }
    void completed(Player player) {
        Task task = frozen(player); if (task == null) return;
        if (task.steps.get(index(player)).map != null) maps.completed(player);
        if(plugin.skillAssessments()!=null) {
            if(!plugin.skillAssessments().photoExam(player).isEmpty()) {
                JsonArray stages=photoStatus(player).getAsJsonArray("stages");
                if(!stages.isEmpty()&&stages.asList().stream().allMatch(s->s.getAsJsonObject().get("ready").getAsBoolean()))plugin.skillAssessments().proof(player,"survey_photo","photos:"+run(player));
            }
            if(task.steps.stream().anyMatch(s->s.exploration!=null||s.map!=null))plugin.skillAssessments().proof(player,"survey","market:"+task.id()+":"+run(player));
            if(task.project)plugin.skillAssessments().proof(player,"project","market:"+task.id()+":"+run(player));
            if(task.steps.stream().anyMatch(s->s.goal==GuildManager.Goal.DONATE))plugin.skillAssessments().proof(player,"supply","market:"+task.id()+":"+run(player));
        }
        recordStep(player, task, index(player));
        finishRun(player, task, "completed");
        plugin.professions().queue(player.getUniqueId(), "guild_contract:" + task.id(), run(player),
                plugin.getConfig().getStringList(marketPath(player) + ".skill-rewards"));
        if (task.project) {
            plugin.getConfig().set(ROOT + ".projects." + task.id() + ".completed", true);
            plugin.getConfig().set(ROOT + ".projects." + task.id() + ".completed-by", player.getUniqueId().toString());
            plugin.getConfig().set(ROOT + ".projects." + task.id() + ".completed-name", player.getName());
            plugin.getConfig().set(ROOT + ".projects." + task.id() + ".completed-at", System.currentTimeMillis());
            plugin.getConfig().set(ROOT + ".projects." + task.id() + ".completed-run", run(player));
            handovers.record(task, player.getUniqueId(), run(player));
        }
        release(player, task, true);
        exploration.clear(player);
        maps.clear(player);
        player.sendMessage("§a" + task.beneficiary + "收到了这份帮助。能力记录已保存：/mycli guild assessment");
    }
    boolean beforeComplete(Player player) {
        Task task = frozen(player);
        if (task != null && task.steps.get(index(player)).map != null
                && !maps.observe(player, task.steps.get(index(player)).map, task.steps.get(index(player)).target, run(player)).ready()) return false;
        if (task != null && !plugin.professions().taskDenial(player, task.definition).equals("available")) {
            player.sendMessage("§e交付需要接单时约定的职业资格；进度保留。"); return false;
        }
        return task != null && handovers.beforeComplete(player, task, run(player));
    }
    void afterComplete(Player player, String id) { handovers.apply(id, player); plugin.professions().recover(); }

    /** Verified combat/healing events only; identifiers prevent reusing a defeated entity within a step. */
    long stepStarted(Player player) {
        return frozen(player) == null ? Long.MAX_VALUE : plugin.getConfig().getLong(marketPath(player) + ".step-started-at", Long.MAX_VALUE);
    }
    String stepToken(Player player) { return frozen(player) == null ? "" : run(player) + ":" + index(player); }
    CombatObjectives.Spec combat(Player player) {
        Task task = frozen(player);
        return task == null ? null : task.steps.get(index(player)).combat;
    }
    void combatKill(Player player, UUID entity, String mob, String weapon, String attack, String token) {
        if (!token.equals(stepToken(player))) return;
        CombatObjectives.Spec spec = combat(player);
        if (spec == null || !spec.matches(mob, weapon, attack)) return;
        // Keep UUID as the dedup key; a kill cannot be submitted twice with different labels.
        action(player, GuildManager.Goal.KILLS, 1, entity.toString(), true);
    }
    void combatRejected(Player player, String mob, String weapon, String attack, String reason) {
        Task task = frozen(player); CombatObjectives.Spec spec = combat(player);
        if (task == null || spec == null || player.isDead() || player.getGameMode() != GameMode.SURVIVAL) return;
        JsonObject observed = new JsonObject(); observed.addProperty("mob", mob);
        observed.addProperty("weapon", weapon == null ? "unknown" : weapon); observed.addProperty("attack", attack);
        actionFeedback(player, task, "not_counted", reason,
                plugin.getConfig().getInt(activePath(player) + ".progress", 0), observed);
    }
    void worldRejected(Player player, GuildManager.Goal goal, String subject, String reason) {
        Task task=frozen(player);
        if(task==null||task.steps.get(index(player)).goal()!=goal)return;
        String expected=task.steps.get(index(player)).site();
        if(expected!=null&&!expected.equals(subject))reason="WRONG_ITEM_OR_SITE";
        JsonObject observed=new JsonObject();observed.addProperty("itemOrSite",subject);
        actionFeedback(player,task,"not_counted",reason,plugin.getConfig().getInt(activePath(player)+".progress",0),observed);
    }
    /** A native legacy adapter already changed the ledger; this method only reports it. */
    void progressRecorded(Player player, GuildManager.Goal goal, int previous) {
        Task task=frozen(player);
        if(task!=null&&task.steps.get(index(player)).goal()==goal)
            actionFeedback(player,task,"counted","PROGRESS_RECORDED",previous,null);
    }
    private void actionFeedback(Player player, Task task, String status, String reason, int previous, JsonObject observed) {
        if (player.isDead() || player.getGameMode() != GameMode.SURVIVAL) return;
        Step step = task.steps.get(index(player));
        int current = plugin.getConfig().getInt(activePath(player) + ".progress", 0);
        // Completed stages do not need repeated warnings about unrelated combat.
        if (status.equals("not_counted") && current >= step.target()) return;
        long now = System.currentTimeMillis(); String token = stepToken(player);
        JsonObject data = new JsonObject(); data.addProperty("task", task.id()); data.addProperty("stage", index(player) + 1);
        data.addProperty("stepToken", token); data.addProperty("observedAtMs", now);
        data.addProperty("trigger", "server_observation"); data.addProperty("status", status); data.addProperty("reason", reason);
        data.addProperty("previousProgress", previous); data.addProperty("progress", current);
        data.addProperty("target", step.target()); data.addProperty("remaining", Math.max(0, step.target() - current));
        if (observed != null) data.add("observed", observed);
        JsonObject guide = TaskProgressGuidance.guide(task.contract(index(player)), current,
                step.combat() == null ? null : step.combat().json(), "", new JsonObject());
        if (status.equals("not_counted")) guide.addProperty("nextAction", TaskProgressGuidance.rejectedHint(reason,
                step.combat() == null ? null : step.combat().json()));
        guide = actionGuidance(player, task, guide);
        data.add("guidance", guide); lastActions.put(player.getUniqueId(), data.deepCopy());
        var notice = new TaskProgressGuidance.Notice(token, reason, current, now);
        if (!(current >= step.target() && previous < step.target())
                && !TaskProgressGuidance.shouldNotify(actionNotices.get(player.getUniqueId()), notice)) return;
        actionNotices.put(player.getUniqueId(), notice);
        boolean autoSettle = current >= step.target() && plugin.isHumanPlayer(player)
                && step.goal != GuildManager.Goal.DONATE && step.goal != GuildManager.Goal.SKILL_ASSESSMENT
                && !EngineeringSites.GOALS.contains(step.goal);
        String humanNext = autoSettle ? "本阶段已达标，正在为你自动推进结算！"
                : plugin.isHumanPlayer(player) ? RpgCampaign.humanDescription(guide.get("nextAction").getAsString())
                : guide.get("nextAction").getAsString();
        String human = "§e【委托" + (status.equals("counted") ? "进度" : "未计数") + "】" + task.title()
                + " " + current + "/" + step.target() + "；" + humanNext;
        if (!plugin.communication().compact(player)) player.sendMessage(human);
        send(player, "MC_MARKET_ACTION", data);
    }
    /** Only native event adapters call this. No command or NPC/model text can submit proof. */
    void worldAction(Player player, GuildManager.Goal goal, String subject, String evidence, long occurredAt) {
        worldAction(player, goal, subject, evidence, occurredAt, true);
    }
    void worldAction(Player player, GuildManager.Goal goal, String subject, String evidence, long occurredAt, boolean persist) {
        Task task = frozen(player);
        if (task == null || occurredAt < stepStarted(player)) return;
        Step step = task.steps.get(index(player));
        if (step.goal != goal) return;
        if (step.site != null && !step.site.equals(subject)) {
            JsonObject observed = new JsonObject(); observed.addProperty("itemOrSite", subject);
            actionFeedback(player, task, "not_counted", "WRONG_ITEM_OR_SITE",
                    plugin.getConfig().getInt(activePath(player) + ".progress", 0), observed); return;
        }
        action(player, goal, 1, evidence, persist);
    }
    boolean harvest(Player player, String crop, String location) {
        Task task = frozen(player);
        if (task == null || player.getGameMode() != GameMode.SURVIVAL || player.isDead()) return false;
        Step step = task.steps.get(index(player));
        if (step.goal != GuildManager.Goal.HARVEST) return false;
        if (!crop.equals(step.site)) {
            worldAction(player, GuildManager.Goal.HARVEST, crop, location, System.currentTimeMillis()); return false;
        }
        String path = marketPath(player) + ".harvested";
        List<String> harvested = new ArrayList<>(plugin.getConfig().getStringList(path));
        String key = crop + ":" + location;
        if (harvested.contains(key) || harvested.size() >= 4096) return false;
        harvested.add(key); plugin.getConfig().set(path, harvested);
        worldAction(player, GuildManager.Goal.HARVEST, crop, key, System.currentTimeMillis());
        return true;
    }
    boolean harvested(Player player, String crop, String location) {
        return frozen(player) != null && plugin.getConfig().getStringList(marketPath(player) + ".harvested").contains(crop + ":" + location);
    }
    /** Called only after a real planting event; never by status/claim or model input. */
    void replanted(Player player, String crop, String location) {
        Task task = frozen(player);
        if (task == null || player.isDead() || player.getGameMode() != GameMode.SURVIVAL || !harvested(player, crop, location)) return;
        int current = index(player); Step step = task.steps.get(current);
        if (step.goal == GuildManager.Goal.REPLANT) {
            worldAction(player, GuildManager.Goal.REPLANT, crop, location, System.currentTimeMillis());
        } else if (step.goal == GuildManager.Goal.HARVEST && crop.equals(step.site) && current + 1 < task.steps.size()
                && task.steps.get(current + 1).goal == GuildManager.Goal.REPLANT && crop.equals(task.steps.get(current + 1).site)) {
            String path = marketPath(player) + ".paired-replants", key = crop + ":" + location;
            List<String> proofs = new ArrayList<>(plugin.getConfig().getStringList(path));
            if (!proofs.contains(key) && proofs.size() < 4096) { proofs.add(key); plugin.getConfig().set(path, proofs); plugin.saveConfig(); }
        }
    }
    boolean createdPhoto(Player player, String evidence) {
        return frozen(player) != null && plugin.getConfig().getStringList(marketPath(player) + ".photos").contains(evidence);
    }
    void professionAction(Player player, GuildManager.Goal goal, double amount, String evidenceId) {
        action(player, goal, amount, evidenceId, true);
    }
    private void action(Player player, GuildManager.Goal goal, double amount, String evidenceId, boolean persist) {
        Task task = frozen(player);
        if (task == null || player.getGameMode() != GameMode.SURVIVAL || player.isDead()
                || task.steps.get(index(player)).goal != goal || !Double.isFinite(amount) || amount <= 0) return;
        if (!plugin.professions().taskDenial(player, task.definition).equals("available")) return;
        String path = marketPath(player);
        List<String> evidence = new ArrayList<>(plugin.getConfig().getStringList(path + ".action-evidence"));
        if (!evidenceId.isEmpty()) {
            if (evidence.contains(evidenceId) || evidence.size() >= 4096) return;
            evidence.add(evidenceId); plugin.getConfig().set(path + ".action-evidence", evidence);
        }
        int target = task.steps.get(index(player)).target;
        if (goal == GuildManager.Goal.PHOTO && !evidenceId.isEmpty()) {
            List<String> photos = new ArrayList<>(plugin.getConfig().getStringList(path + ".photos"));
            if (!photos.contains(evidenceId) && photos.size() < 64) photos.add(evidenceId);
            plugin.getConfig().set(path + ".photos", photos);
        }
        double total = Math.min(target, plugin.getConfig().getDouble(path + ".action-amount", 0) + amount);
        int before = plugin.getConfig().getInt(activePath(player) + ".progress");
        plugin.getConfig().set(path + ".action-amount", total);
        plugin.getConfig().set(activePath(player) + ".progress", (int) Math.floor(total + .0001));
        if (persist) plugin.saveConfig();
        if (persist && before != (int) Math.floor(total + .0001))
            actionFeedback(player, task, "counted", "PROGRESS_RECORDED", before, null);
        if (persist && (int) Math.floor(total + .0001) >= target
                && plugin.isHumanPlayer(player)) {
            plugin.guild().tryAutoAdvanceOrSettle(player);
        }
    }
    void abandoned(Player player) {
        Task task = frozen(player); if (task == null) return;
        finishRun(player, task, "abandoned"); release(player, task, false); exploration.clear(player);
        maps.clear(player);
    }
    JsonObject pausedState(Player p) {
        JsonObject out = new JsonObject(); boolean present = ExplorationPauseStore.present(plugin.getConfig(), p.getUniqueId());
        out.addProperty("present", present); if (!present) return out;
        try {
            var saved = ExplorationPauseStore.read(plugin.getConfig(), p.getUniqueId());
            var yaml = new YamlConfiguration(); yaml.loadFromString(saved.getString("market.definition", ""));
            Task task = parse(saved.getString("id", "").substring(3), yaml.getConfigurationSection("task"));
            out.addProperty("id", task.id()); out.addProperty("title", task.title());
            String original = saved.getString("market.run", "");
            if (!original.isEmpty()) out.addProperty("runId", original);
            out.addProperty("stage", saved.getInt("market.step") + 1); out.addProperty("progress", saved.getInt("progress"));
            out.addProperty("nextCommand", "/mycli tasks resume");
        } catch (Exception invalid) { out.addProperty("errorCode", "PAUSED_RECORD_INVALID"); out.addProperty("nextCommand", "/mycli guild status"); }
        return out;
    }
    JsonObject pauseOrResume(Player p, boolean pause) {
        JsonObject out = new JsonObject(); out.addProperty("schemaVersion", 1); out.addProperty("type", pause ? "pause" : "resume");
        out.addProperty("readOnly", false); out.addProperty("scope", "self");
        String denial = "", advice = ""; JsonObject paused = pausedState(p); Task task = frozen(p);
        boolean occupied = plugin.getConfig().contains(activePath(p));
        if (plugin.isObserver(p) || p.getGameMode() != GameMode.SURVIVAL || p.isDead()) { denial="SURVIVAL_REQUIRED"; advice="使用存活的生存角色，再查 tasks status。"; }
        else if (checking.contains(p.getUniqueId()) || plugin.dungeonParticipant(p) || plugin.pvpParticipant(p)) { denial="ACTIVITY_BUSY"; advice="先等待当前验收或副本结束，再处理委托。"; }
        else if (!plugin.skillAssessments().photoExam(p).isEmpty() || plugin.skillAssessments().busy(p)) { denial="EXAM_ACTIVE"; advice="本场考试仍在进行；先 /mycli guild exam status 核对。决定暂停考试时本人用 guild exam cancel；不会替你取消，原委托记录保留。"; }
        else if (pause && paused.get("present").getAsBoolean()) {
            if (!occupied && !paused.has("errorCode")) { out.addProperty("status", "already_paused"); out.add("paused", paused); out.addProperty("nextCommand", "/mycli tasks list exploration"); return out; }
            denial="PAUSED_SLOT_OCCUPIED"; advice="只能暂存一张远征；先完成当前委托，再 tasks resume 处理原远征，不能覆盖暂存记录。";
        } else if (pause && (task == null || !RetiredActivities.pausable(task.id(), task.project, task.repeatOnce, task.steps.stream().allMatch(s -> s.exploration != null)))) {
            denial="TASK_NOT_PAUSABLE"; advice="一次性纯探索远征或已撤下的农耕旧单可暂存，保留进度后换新冒险；其他任务保持原流程。用 tasks status 核对当前单。";
        } else if (!pause && !paused.get("present").getAsBoolean()) {
            if (occupied && task != null) { out.addProperty("status", "already_active"); out.addProperty("nextCommand", "/mycli guild status"); return out; }
            denial="NO_PAUSED_TASK"; advice="没有暂存远征；tasks list exploration 查看可选任务。";
        } else if (!pause && (occupied || paused.has("errorCode"))) { denial=occupied?"ACTIVE_SLOT_OCCUPIED":"PAUSED_RECORD_INVALID"; advice="先完成当前委托，再 tasks resume；异常暂存记录请服主检查，不能覆盖。"; }
        if (!denial.isEmpty()) {
            out.addProperty("status", "denied"); out.addProperty("errorCode", denial); out.addProperty("advice", advice); out.addProperty("nextCommand", "/mycli guild status"); return out;
        }
        boolean saved = ExplorationPauseStore.move(plugin.getConfig(), plugin.getDataFolder().toPath().resolve("config.yml"), p.getUniqueId(), pause);
        out.addProperty("status", saved ? "success" : "denied"); out.addProperty("durable", saved);
        out.addProperty("nextCommand", pause && saved ? "/mycli tasks list exploration" : "/mycli guild status");
        if (saved) {
            exploration.forget(p); frozenTasks.remove(p.getUniqueId()); lastActions.remove(p.getUniqueId()); actionNotices.remove(p.getUniqueId()); tracker.remove(p.getUniqueId());
            out.addProperty("advice", pause ? "原远征、接单规则和走查记录已保存；现在可自选附近委托，之后 tasks resume 继续。没有领奖或重接。" : "已恢复原远征、原阶段和走查记录；继续 tasks status 的下一步。没有发物或重接。");
        } else { out.addProperty("errorCode", "SAVE_FAILED"); out.addProperty("advice", "保存未确认，本次操作未生效；先 tasks status 核对，不覆盖或重接。请服主检查存储。"); }
        out.add("paused", pausedState(p)); return out;
    }
    private void release(Player player, Task task, boolean complete) {
        if (!task.project) return;
        String project = ROOT + ".projects." + task.id();
        if (run(player).equals(plugin.getConfig().getString(project + ".run", ""))) {
            plugin.getConfig().set(project + ".owner", null); plugin.getConfig().set(project + ".run", null);
        }
        for (String site : task.sites()) engineering.release(site, run(player), complete);
    }
    private void increment(Player player, GuildManager.Goal goal, String metric) {
        String key = ROOT + ".assessments." + player.getUniqueId() + ".goals." + goal.name().toLowerCase(Locale.ROOT) + "." + metric;
        plugin.getConfig().set(key, plugin.getConfig().getLong(key, 0L) + 1);
    }
    private void recordStep(Player player, Task task, int index) {
        Step step = task.steps.get(index); increment(player, step.goal, "verified-steps");
        Map<String, Object> row = new LinkedHashMap<>();
        row.put("step", index + 1); row.put("goal", step.goal.name().toLowerCase(Locale.ROOT));
        row.put("target", step.target); row.put("site", step.site == null ? "" : step.site);
        row.put("elapsed-ms", System.currentTimeMillis() - plugin.getConfig().getLong(marketPath(player) + ".step-started-at"));
        row.put("evidence", plugin.getConfig().getString(marketPath(player) + ".last-evidence", "{}"));
        List<Map<?, ?>> stages = new ArrayList<>(plugin.getConfig().getMapList(marketPath(player) + ".verified-steps"));
        stages.add(row); plugin.getConfig().set(marketPath(player) + ".verified-steps", stages);
    }
    private void finishRun(Player player, Task task, String outcome) {
        String key = ROOT + ".assessments." + player.getUniqueId() + ".history";
        List<Map<?, ?>> history = new ArrayList<>(plugin.getConfig().getMapList(key));
        Map<String, Object> row = new LinkedHashMap<>();
        row.put("run", run(player)); row.put("task", task.id()); row.put("title", task.title);
        row.put("outcome", outcome); row.put("at", System.currentTimeMillis());
        row.put("elapsed-ms", System.currentTimeMillis() - plugin.getConfig().getLong(marketPath(player) + ".started-at"));
        row.put("failed-checks", plugin.getConfig().getInt(marketPath(player) + ".failed-checks", 0));
        row.put("steps", plugin.getConfig().getMapList(marketPath(player) + ".verified-steps"));
        history.add(row); if (history.size() > 50) history = new ArrayList<>(history.subList(history.size() - 50, history.size()));
        plugin.getConfig().set(key, history);
    }
    List<JsonObject> journalHistory(Player player) {
        String path = ROOT + ".assessments." + player.getUniqueId() + ".history";
        List<JsonObject> result = new ArrayList<>();
        for (Map<?, ?> receipt : plugin.getConfig().getMapList(path)) {
            if (!(receipt.get("run") instanceof String run) || !(receipt.get("task") instanceof String id)
                    || !TaskJournalModel.marketKey(id, run) ||
                    !(receipt.get("at") instanceof Number time) || time.longValue() <= 0) continue;
            String ending = Objects.toString(receipt.get("outcome"), "");
            if (!Set.of("completed", "abandoned").contains(ending)) continue;
            JsonObject item = new JsonObject();
            item.addProperty("id", id);
            item.addProperty("title", Objects.toString(receipt.get("title"), id));
            item.addProperty("state", ending.equals("abandoned") ? "cancelled" : ending);
            item.addProperty("runId", run);
            item.addProperty("endedAt", time.longValue());
            result.add(item);
        }
        Collections.reverse(result);
        return List.copyOf(result);
    }

    boolean authorizedProjectBuild(Player player, org.bukkit.Location at) {
        Task task = frozen(player);
        if (task == null || !task.project()) return false;
        String run = reservedProjectRun(player, task);
        Step step = task.steps().get(index(player));
        if (run.isEmpty() || !EngineeringSites.GOALS.contains(step.goal())
                || engineering.retired(step.site()) || !engineering.lockedBy(step.site(), player, run)) return false;
        EngineeringSites.Site site = engineering.site(step.site());
        return site != null && site.world().equals(at.getWorld().getName())
                && site.box().contains(new EngineeringSites.Pos(at.getBlockX(), at.getBlockY(), at.getBlockZ()));
    }

    ProjectSupply.Active activeSupply(Player player, String taskId) {
        Task task = frozen(player);
        if (task == null || !task.project() || task.supply() == null || !task.id().equals(taskId)) return null;
        String run = reservedProjectRun(player, task);
        Step step = task.steps().get(index(player));
        if (run.isEmpty() || !EngineeringSites.GOALS.contains(step.goal()) || !engineering.exists(step.site())
                || engineering.retired(step.site()) || !engineering.lockedBy(step.site(), player, run)) return null;
        return new ProjectSupply.Active(task.supply(), run, step.site());
    }

    void command(Player player, String[] args) {
        String action = args.length > 2 ? args[2] : "list";
        if (action.equalsIgnoreCase("supply")) { projectSupply.command(player, this, args); return; }
        if (action.equalsIgnoreCase("menu")) { openMenu(player); return; }
        if (action.equalsIgnoreCase("list")) { list(player); return; }
        Task active = frozen(player);
        Task task = active != null && active.id().equals(action) ? active : tasks.get(action);
        if (task == null) { player.sendMessage("§e用法：/mycli guild engineering list|menu|<任务ID>"); return; }
        detail(player, task);
    }
    void list(Player player) {
        player.sendMessage("§6【任务市场 · 千灯纪委托】工程、远征与生活；探索履历每人一次，日常按任务说明。");
        for (Task task : offers()) player.sendMessage("§e" + task.id() + " §f" + task.title + " · " + TaskGuidance.description(task.description)
                + " §7[" + offerState(task, player) + "] · 声望+" + task.fame + " / 绿宝石×" + task.emeralds);
        player.sendMessage("§7/mycli guild engineering <ID> 看步骤与坐标；guild accept <ID> 接单；guild verify 验收；guild claim 交付。");
        publish(player);
    }
    private void publish(Player player) {
        JsonObject data = new JsonObject(); JsonArray array = new JsonArray();
        for (Task task : offers()) { JsonObject row = summary(task); row.addProperty("state", offerState(task, player)); array.add(row); }
        data.add("tasks", array); send(player, "MC_MARKET_BOARD", data);
    }
    private void publishAll() {
        for (Player player : Bukkit.getOnlinePlayers())
            if (player.getGameMode() != GameMode.SPECTATOR && plugin.isRegisteredAgent(player)) publish(player);
    }
    @EventHandler public void join(org.bukkit.event.player.PlayerJoinEvent event) {
        Bukkit.getScheduler().runTaskLater(plugin, () -> {
            Player player = event.getPlayer();
            if (player.isOnline() && player.getGameMode() != GameMode.SPECTATOR && plugin.isRegisteredAgent(player)) publish(player);
        }, 40L);
    }
    private JsonObject summary(Task task) {
        JsonObject row = new JsonObject(); row.addProperty("id", task.id()); row.addProperty("title", task.title);
        row.addProperty("description", TaskGuidance.description(task.description)); row.addProperty("scope", task.project ? "project" : "personal");
        row.addProperty("repeat", task.project || task.repeatOnce ? "once" : task.repeatDestination ? "destination" : "daily");
        row.addProperty("stepCount", task.steps.size()); row.addProperty("fame", task.fame); row.addProperty("emeralds", task.emeralds);
        row.addProperty("minRank", task.minRank); row.addProperty("route", task.route);
        row.addProperty("beginner", task.beginner); return row;
    }
    JsonObject residentCard(Player player, String id) {
        Task task = tasks.get(id);
        if (task == null || !task.enabled) return null;
        JsonObject row = summary(task); row.addProperty("state", offerState(task, player));
        row.addProperty("beneficiary", task.beneficiary); row.addProperty("icon", task.icon.name());
        row.addProperty("detailCommand", "/mycli guild market " + id);
        row.addProperty("acceptCommand", "/mycli guild accept " + id);
        return row;
    }
    private void detail(Player player, Task task) {
        JsonObject data = summary(task); JsonArray steps = new JsonArray();
        JsonObject current = progressState(player);
        ConstructionAccess construction = constructionAccess(player, task, current);
        String acceptState = construction == null ? "" : construction.plan().get("acceptState").getAsString();
        if (construction != null) data.add("construction", construction.plan());
        player.sendMessage("§b[委托] "+task.title+"（"+task.id()+"），共"+task.steps.size()+"阶段；奖励声望+"+task.fame+"、"
                +(plugin.nativeRpg().selected()?"绿宝石实物":"绿宝石")+"×"+task.emeralds+"。"
                + (construction == null || acceptState.equals("available") ? "接取：/mycli guild accept "+task.id()
                    : "工程状态："+acceptState+"；用 /mycli guild status 核对本人进度。"));
        List<String> rewards = task.id().equals(plugin.getConfig().getString(activePath(player) + ".id"))
                ? plugin.getConfig().getStringList(marketPath(player) + ".skill-rewards") : plugin.professions().rewards("guild_contract", task.id());
        data.add("skillRewards", new com.google.gson.Gson().toJsonTree(rewards));
        if (!rewards.isEmpty()) player.sendMessage("§d全部阶段验收后学习：" + String.join(",", rewards) + "；接单时冻结奖励。");
        if (task.grant != null) {
            JsonObject grant = new JsonObject(); grant.addProperty("landId", task.grant.landId()); grant.addProperty("site", task.grant.site());
            grant.addProperty("ownerPolicy", "verified_completing_contractor"); grant.addProperty("landmarkEnabled", task.grant.landmark()); data.add("handover", grant);
            player.sendMessage("§a完工交接：验收完成者管理领地「" + task.grant.landId() + "」，访客可参观，私人储物仍受保护。"
                    + (task.grant.landmark() ? "主人可亲自到安全落点登记公共地标，供大家消耗 6 魔力传送。" : ""));
        }
        for (int i = 0; i < task.steps.size(); i++) {
            Step step = task.steps.get(i); JsonObject row = new JsonObject();
            row.addProperty("index", i + 1); row.addProperty("title", step.title); row.addProperty("description", TaskGuidance.step(step.goal, step.description));
            row.addProperty("goal", step.goal.name().toLowerCase(Locale.ROOT)); row.addProperty("target", step.target);
            row.addProperty("floor", step.floor); row.addProperty("site", step.site == null ? "" : step.site);
            row.addProperty("chest", step.chest);
            if(i<3)player.sendMessage("§7[阶段 "+(i+1)+"/"+task.steps.size()+"] "+step.title+"："+TaskGuidance.step(step.goal,step.description));
            if (step.combat != null) row.add("combat", step.combat.json());
            if (step.map != null) {
                row.add("mapHunt", step.map.json());
                player.sendMessage("§7寻宝：主手持现有目标地图接单；天然藏宝箱须亲自新开，遗迹须深入走查；"
                        + step.target + "区域/" + step.map.minDistance() + "格/" + step.map.minSeconds() + "秒有效路线，再返回接单点。地图不消耗，同一目的地每人一次。");
                if (task.id().equals(plugin.getConfig().getString(activePath(player) + ".id"))) mapInfo(player);
            }
            if (step.exploration != null) {
                row.add("exploration", step.exploration.json());
                player.sendMessage("§7探索验收：" + step.exploration.conditions(step.target));
                boolean active = current.has("id") && current.get("id").getAsString().equals(task.id()) && current.get("stage").getAsInt() == i + 1;
                JsonObject guide = active ? current.getAsJsonObject("guidance") : planningGuidance(player, step);
                row.add("guidance", guide);
                if (active || i == 0) showGuidance(player, guide);
            }
            player.sendMessage("§b" + (i + 1) + ". " + step.title + "：" + TaskGuidance.step(step.goal, step.description) + "（" + step.target + "）");
            player.sendMessage("§7条件：goal=" + step.goal.name().toLowerCase(Locale.ROOT) + " target=" + step.target
                    + (step.site == null ? "" : " itemOrSite=" + step.site) + (step.floor > 0 ? " floor=" + step.floor : "")
                    + (step.chest >= 0 ? " publicChest=" + step.chest : ""));
            EngineeringSites.Site site = EngineeringSites.GOALS.contains(step.goal) ? engineering.site(step.site) : null;
            if (construction != null) constructionStep(player, construction, step, i + 1, row);
            if (site != null) {
                if (!row.has("area")) row.add("area", siteArea(site));
                if (construction != null && "reserved_self".equals(row.get("siteState").getAsString())) {
                    if (i + 1 == construction.currentStep())
                        bindEngineeringReceipt(data, player.getUniqueId(), construction.heldRun(), i + 1);
                    String worldKey = engineering.registeredWorldKey(site);
                    if (worldKey != null) row.getAsJsonObject("area").addProperty("worldKey", worldKey);
                }
                player.sendMessage("§7场地 " + site.id() + " " + site.world() + "：" + site.box().min().key() + " 至 " + site.box().max().key()
                        + "；材料 " + String.join(",", site.materials().stream().map(Material::name).sorted().toList()));
                player.sendMessage("§7路面基准高度 y=" + site.deckY() + "；实际方块必须在场地内，桥/路要求头顶两格净空。");
                if (site.start() != null) player.sendMessage("§7桥两端锚点：" + site.start().key() + " → " + site.end().key() + "。");
                if (step.goal == GuildManager.Goal.REDSTONE) {
                    site.components().entrySet().stream().sorted(Map.Entry.comparingByKey()).forEach(part ->
                            player.sendMessage("§7需新增构件：" + part.getKey().name() + " ×" + part.getValue()));
                    site.outputs().entrySet().stream().sorted(Map.Entry.comparingByKey(java.util.Comparator.comparing(EngineeringSites.Pos::key)))
                            .forEach(output -> player.sendMessage("§7通断目标：" + output.getValue().name() + " @ " + output.getKey().key()));
                    player.sendMessage("§7安装后由接单者操作场内按钮/拉杆，让所有目标实际通断；改动方块后须重新调试。");
                }
            }
            steps.add(row);
        }
        data.add("steps", steps); data.addProperty("beneficiary", task.beneficiary);
        if(task.steps.size()>3)player.sendMessage("§7这里只预览前三阶段；接取后 /mycli guild status 按当前阶段继续，阶段交付不会跳过后续目标。");
        if (task.id().equals(plugin.getConfig().getString(activePath(player) + ".id"))) data.addProperty("currentStep", index(player) + 1);
        if (construction != null && data.has("subjectUuid") && !plugin.isObserver(player)) {
            sendEngineeringDetail(player, task, construction, data);
        } else send(player, "MC_MARKET_DETAIL", data);
        player.sendMessage("§7备料可用公会门口公共箱 /mycli guild shared；公共设施内补给箱可取放，个人箱仍归本人。每阶段 guild claim 交付，末阶段统一领奖。");
    }
    private void sendEngineeringDetail(Player player, Task task, ConstructionAccess access, JsonObject data) {
        int step = access.currentStep();
        String heldRun = access.heldRun();
        GuildManager.Contract contract = task.contract(step - 1);
        String site = contract.siteId();
        engineering.observe(player, contract, heldRun, observation -> {
            // A bounded scan can span multiple ticks. Never publish the old authority to a new session or stage.
            if (!player.isOnline() || Bukkit.getPlayer(player.getUniqueId()) != player || plugin.isObserver(player)
                    || !task.id().equals(plugin.getConfig().getString(activePath(player) + ".id", ""))
                    || index(player) != step - 1 || !task.equals(frozen(player))
                    || !heldRun.equals(reservedProjectRun(player, task))
                    || !"reserved_self".equals(constructionSiteState(player, site, heldRun))) return;
            String path = marketPath(player);
            data.add("engineeringEvidence", EngineeringEvidence.detail(task.id(), heldRun, step, site, observation,
                    plugin.getConfig().getLong(path + ".step-started-at"),
                    plugin.getConfig().getLong(path + ".last-verified-at"),
                    plugin.getConfig().getString(path + ".last-reason", ""), savedSurvey(player, step - 1)));
            send(player, "MC_MARKET_DETAIL", data);
        });
    }
    ConstructionAccess constructionAccess(Player player, Task task, JsonObject current) {
        if (!task.project() || task.sites().isEmpty()) return null;
        int currentStep = current.has("id") && task.id().equals(current.get("id").getAsString())
                ? current.get("stage").getAsInt() : 0;
        String heldRun = currentStep > 0 ? reservedProjectRun(player, task) : "";
        String acceptState = currentStep == 0 ? plugin.guild().acceptanceReason(player, task.id())
                : heldRun.isEmpty() ? "project_reservation_mismatch" : "in_progress";
        return new ConstructionAccess(constructionPlan(task, acceptState, heldRun), heldRun, currentStep);
    }
    void constructionStep(Player player, ConstructionAccess construction, Step step, int stage, JsonObject row) {
        if (!EngineeringSites.GOALS.contains(step.goal())) return;
        String siteState = constructionSiteState(player, step.site(), construction.heldRun());
        row.addProperty("site", step.site());
        row.addProperty("siteState", siteState);
        EngineeringSites.Site site = engineering.site(step.site());
        if (site != null) row.add("area", siteArea(site));
        if (stage == construction.currentStep() && siteState.equals("reserved_self")) {
            row.addProperty("verifyCommand", "/mycli guild verify");
            row.addProperty("claimCommand", "/mycli guild claim");
        }
    }
    private static JsonObject siteArea(EngineeringSites.Site site) {
        JsonObject area = new JsonObject();
        area.addProperty("world", site.world());
        area.addProperty("min", site.box().min().key());
        area.addProperty("max", site.box().max().key());
        area.addProperty("deckY", site.deckY());
        if (site.start() != null) { area.addProperty("start", site.start().key()); area.addProperty("end", site.end().key()); }
        JsonArray materials = new JsonArray();
        site.materials().stream().map(Material::name).sorted().forEach(materials::add);
        area.add("materials", materials);
        JsonObject parts = new JsonObject();
        site.components().forEach((m, n) -> parts.addProperty(m.name(), n));
        area.add("components", parts);
        JsonArray outputs = new JsonArray();
        site.outputs().forEach((at, m) -> {
            JsonObject output = new JsonObject();
            output.addProperty("at", at.key());
            output.addProperty("material", m.name());
            outputs.add(output);
        });
        area.add("outputs", outputs);
        return area;
    }
    private String reservedProjectRun(Player player, Task task) {
        String heldRun = run(player);
        String path = ROOT + ".projects." + task.id();
        return !heldRun.isEmpty() && !onceCompleted(task.id())
                && player.getUniqueId().toString().equals(plugin.getConfig().getString(path + ".owner", ""))
                && heldRun.equals(plugin.getConfig().getString(path + ".run", "")) ? heldRun : "";
    }
    private String constructionSiteState(Player player, String id, String heldRun) {
        if (!engineering.exists(id)) return "not_registered";
        if (engineering.completed(id)) return "completed";
        if (engineering.retired(id)) return "retired";
        if (!heldRun.isEmpty() && engineering.lockedBy(id, player, heldRun)) return "reserved_self";
        return engineering.available(id) ? "available" : "reserved";
    }
    private static JsonObject constructionPlan(Task task, String acceptState, String heldRun) {
        JsonObject plan = new JsonObject();
        plan.addProperty("acceptState", acceptState);
        plan.addProperty("role", heldRun.isEmpty() ? "none" : "contractor");
        if (!heldRun.isEmpty()) plan.addProperty("runId", heldRun);
        if (acceptState.equals("available")) plan.addProperty("acceptCommand", "/mycli guild accept " + task.id());
        plan.addProperty("statusCommand", "/mycli guild status");
        plan.addProperty("blockPermissionQuery", "/mycli protect place <x> <y> <z>");
        plan.addProperty("verificationPolicy", "contractor_on_site");
        plan.addProperty("creditPolicy", "verified_completing_contractor");
        plan.addProperty("projectMembership", false);
        plan.addProperty("projectMaterialLedger", false);
        plan.addProperty("projectContributionCredit", false);
        return plan;
    }
    void assessment(Player player) {
        JsonObject data = new JsonObject(); JsonObject goals = new JsonObject();
        ConfigurationSection section = plugin.getConfig().getConfigurationSection(ROOT + ".assessments." + player.getUniqueId() + ".goals");
        player.sendMessage("§6【本人任务能力记录】服务器已验收的动作、工程与探索证据。");
        if (section != null) for (String goal : section.getKeys(false)) {
            JsonObject row = new JsonObject(); row.addProperty("verifiedSteps", section.getLong(goal + ".verified-steps"));
            row.addProperty("failedChecks", section.getLong(goal + ".failed-checks")); goals.add(goal, row);
            player.sendMessage("§b" + goal + "：已验收阶段 " + section.getLong(goal + ".verified-steps") + "，未通过验收 " + section.getLong(goal + ".failed-checks"));
        }
        data.add("goals", goals);
        var history = plugin.getConfig().getMapList(ROOT + ".assessments." + player.getUniqueId() + ".history");
        data.add("recent", new com.google.gson.Gson().toJsonTree(history.subList(Math.max(0, history.size() - 10), history.size())));
        data.addProperty("elapsedIncludesOffline", true); data.addProperty("scope", "self");
        send(player, "MC_MARKET_ASSESSMENT", data);
        player.sendMessage("§7耗时含离线、失败和放弃都留档；这些记录不代表未经测试的综合能力。");
    }
    private void send(Player player, String type, JsonObject data) {
        data.addProperty("schemaVersion", 1); data.addProperty("type", type);
        plugin.communication().stamp(player, data);
        byte[] bytes = type.equals("MC_MARKET_DETAIL") ? EngineeringEvidence.encodeDetail(data)
                : data.toString().getBytes(StandardCharsets.UTF_8);
        if (bytes.length <= 32_768) plugin.communication().privatePayload(player, CHANNEL, bytes);
        // Detail already emitted short private text. Keep the original data channel, without an empty JSON echo.
        if(type.equals("MC_MARKET_DETAIL"))return;
        JsonObject shortNotice = new JsonObject(); shortNotice.addProperty("type", type);
        shortNotice.addProperty("schemaVersion", 1);
        String command="/mycli guild status";
        if(data.has("task")){Task current=find(player,data.get("task").getAsString());
            if(current!=null&&current.sites().size()>0)command="/mycli guild engineering "+current.id();}
        if(data.has("guidance")) {
            JsonObject guide=data.getAsJsonObject("guidance");command=guide.get("nextCommand").getAsString();
            shortNotice.addProperty("phase",guide.get("phase").getAsString());shortNotice.addProperty("summary",guide.get("summary").getAsString());
            shortNotice.addProperty("nextAction",guide.get("nextAction").getAsString());
            if (type.equals("MC_MARKET_STATUS") && guide.has("surveyCheck"))
                ExplorationGuidance.compactSurvey(shortNotice, data, guide);
        }
        shortNotice.addProperty("command",command);shortNotice.addProperty("nextCommand",command);
        if (data.has("task")) shortNotice.add("task", data.get("task"));
        if (data.has("ready")) shortNotice.add("ready", data.get("ready"));
        if ((type.equals("MC_MARKET_CHECK") || type.equals("MC_MARKET_VERIFY")) && data.has("subjectUuid")) {
            shortNotice.addProperty("summaryOnly", true);
            for (String field : List.of("subjectUuid", "runId", "step", "retryAfterMs"))
                if (data.has(field)) shortNotice.add(field, data.get(field));
        }
        if (data.has("reason")) shortNotice.add("reason", data.get("reason"));
        for (String key : List.of("status", "stage", "previousProgress", "progress", "target", "remaining", "observedAtMs"))
            if (data.has(key)) shortNotice.add(key, data.get(key));
        if (plugin.communication().compact(player)) {
            if (type.equals("MC_MARKET_ACTION")) {
                String result = data.has("status") && data.get("status").getAsString().equals("counted") ? "已记录" : "未计数";
                String progress = data.has("progress") ? " " + data.get("progress").getAsInt() + "/" + data.get("target").getAsInt() : "";
                String reason = result.equals("未计数") && data.has("guidance") ? "；" + data.getAsJsonObject("guidance").get("nextAction").getAsString() : "";
                player.sendMessage("§e[委托] " + result + progress + reason + "。命令：" + command);
                return;
            }
            if (shortNotice.toString().length() > 1000) {
                shortNotice.remove("summary"); shortNotice.remove("nextAction");
                shortNotice.addProperty("nextAction", "详细条件按 nextCommand 查询；本回执不证明其他条件已满足。");
            }
            player.sendMessage(shortNotice.toString());
        }
    }
    void admin(CommandSender sender, String[] args) {
        String action = args.length > 2 ? args[2].toLowerCase(Locale.ROOT) : "list";
        if (action.equals("handovers") && args.length == 3) { handovers.recover(sender); sender.sendMessage("已检查待交接账本；成功项目不会重复发奖或重置主人。"); return; }
        if (action.equals("handover") && args.length == 4) {
            Task task = tasks.get(args[3]);
            if (task == null) sender.sendMessage("任务不存在；mycli admin market list 查看有效任务ID，再使用准确ID操作。"); else handovers.adopt(task, sender);
            return;
        }
        if (action.equals("reload")) { sender.sendMessage(reload() ? "任务市场已热加载；在途任务保留接单快照。" : "配置校验失败，保留有效市场；按控制台诊断修正 task-market.yml，再 mycli admin market reload；不要改写在途快照。"); return; }
        if (action.equals("list")) {
            for (Task task : tasks.values()) sender.sendMessage(task.id() + " enabled=" + task.enabled + " " + gate(task));
            for (String id : drafts.keySet()) sender.sendMessage("site=" + id + " registered=" + engineering.exists(id)
                    + " owner=" + engineering.owner(id) + " completed=" + engineering.completed(id)); return;
        }
        if (action.equals("register") && args.length == 4) {
            EngineeringSites.Site site = drafts.get(args[3]);
            if (site == null) { sender.sendMessage("未定义场地；先编辑 task-market.yml 并 reload。"); return; }
            engineering.register(site, answer -> {
                sender.sendMessage(answer);
                if (answer.startsWith("registered：")) publishAll();
                else sender.sendMessage("正确做法：mycli admin market list 核对场地ID与状态，按原因修正 task-market.yml 后 reload；保护冲突请另选场地，旧基准不可覆盖。");
            });
            sender.sendMessage("已申请逐格场地登记；请等待 registered 或拒绝回执。"); return;
        }
        if (action.equals("retire") && args.length == 4) {
            sender.sendMessage(engineering.retire(args[3]) ? "场地已撤下，原快照/完成账本保留。" : "不能撤下：场地不存在、在办或正在扫描；mycli admin market list 查准确ID，等在途项目/扫描结束后再 retire，不删其快照。"); return;
        }
        sender.sendMessage("用法：mycli admin market list|reload|register <场地ID>|retire <场地ID>|handovers|handover <已完成任务ID>");
    }

    void openMenu(Player player) {
        openMenu(player, 0);
    }
    void openMenu(Player player, int page) {
        Inventory inventory = Bukkit.createInventory(null, 45, "任务市场 · 千灯纪委托");
        List<String> all = offers().stream().map(Task::id).toList();
        int pages = Math.max(1, (all.size() + 35) / 36); page = Math.max(0, Math.min(page, pages - 1));
        List<String> ids = all.subList(page * 36, Math.min(all.size(), page * 36 + 36));
        for (int i = 0; i < ids.size(); i++) {
            Task task = tasks.get(ids.get(i)); ItemStack item = new ItemStack(task.icon);
            var meta = item.getItemMeta(); meta.setDisplayName("§e" + task.title);
            meta.setLore(List.of(TaskGuidance.description(task.description), task.steps.size() + " 个阶段 · " + (task.project ? "公共工程仅结算一次" : task.repeatOnce ? "本人远行履历仅一次" : task.repeatDestination ? "每个新目的地一次，换图可继续" : "本人每日一次"),
                    "声望 +" + task.fame + " / 绿宝石 ×" + task.emeralds,
                    ids.get(i).equals(plugin.guild().activeId(player)) ? "在途 · 打开同一张委托交付"
                            : "状态：" + TaskRouteCatalog.stateText(offerState(task, player)),
                    "点击查看步骤和接取"));
            item.setItemMeta(meta); inventory.setItem(i, item);
        }
        menuItem(inventory, 36, Material.BOOK, "§b当前任务", "打开委托详情与进度");
        menuItem(inventory, 37, Material.SPYGLASS, "§b验收当前阶段", "只检查条件，交付使用旁边的按钮");
        inventory.setItem(38, plugin.guild().taskButton(player, plugin.guild().activeId(player)));
        menuItem(inventory, 39, Material.BARRIER, "§c放弃任务", "已交付材料不返还；保留评估记录");
        menuItem(inventory, 40, Material.WRITABLE_BOOK, "§6我的能力记录", "已验收步骤、失败和耗时");
        menuItem(inventory,41,Material.WRITABLE_BOOK,"§6玩家委托","自行发布物资、讨伐与探索招募");
        menuItem(inventory,42,Material.CHEST,"§6个人箱分页","10页共540格，保留原槽位");
        if (page + 1 < pages) menuItem(inventory, 43, Material.ARROW, "§e下一页", (page + 1) + "/" + pages);
        menuItem(inventory, 44, Material.ARROW, page == 0 ? "§7返回公会" : "§e上一页", (page + 1) + "/" + pages);
        player.openInventory(inventory); menus.put(player.getUniqueId(), new Menu(inventory, ids, page, pages));
    }
    private void menuItem(Inventory inventory, int slot, Material material, String title, String lore) {
        ItemStack item = new ItemStack(material); var meta = item.getItemMeta(); meta.setDisplayName(title); meta.setLore(List.of(lore));
        item.setItemMeta(meta); inventory.setItem(slot, item);
    }
    @EventHandler public void click(InventoryClickEvent event) {
        if (!(event.getWhoClicked() instanceof Player player)) return;
        Menu menu = menus.get(player.getUniqueId());
        if (menu == null || event.getView().getTopInventory() != menu.inventory) return;
        event.setCancelled(true); int slot = event.getRawSlot();
        if (!event.isLeftClick() && !event.isRightClick()) return;
        Bukkit.getScheduler().runTask(plugin, () -> {
            if (!player.isOnline() || player.getOpenInventory().getTopInventory() != menu.inventory) return;
            if (slot >= 0 && slot < menu.ids.size()) {
                routes.detailMenu(player, menu.ids.get(slot), "market", menu.page);
                return;
            }
            switch (slot) {
            case 36 -> routes.openCurrent(player, "market", menu.page);
            case 37 -> plugin.guild().command(player, new String[]{"guild", "verify"});
            case 38 -> plugin.guild().clickTaskButton(player, menu.inventory.getItem(slot), () -> {
                if (player.isOnline() && player.getOpenInventory().getTopInventory() == menu.inventory)
                    openMenu(player, menu.page);
            });
            case 39 -> plugin.guild().command(player, new String[]{"guild", "abandon"});
            case 40 -> assessment(player);
            case 41 -> plugin.playerContracts().open(player,1);
            case 42 -> plugin.dungeon().openStashPages(player);
            case 43 -> { if (menu.page + 1 < menu.pages) openMenu(player, menu.page + 1); }
            case 44 -> { if (menu.page > 0) openMenu(player, menu.page - 1); else plugin.openGuildMenu(player); }
            default -> { }
            }
        });
    }
    @EventHandler public void drag(InventoryDragEvent event) {
        Menu menu = menus.get(event.getWhoClicked().getUniqueId());
        if (menu != null && event.getView().getTopInventory() == menu.inventory) event.setCancelled(true);
    }
    @EventHandler public void close(InventoryCloseEvent event) {
        Menu menu = menus.get(event.getPlayer().getUniqueId());
        if (menu != null && event.getInventory() == menu.inventory) menus.remove(event.getPlayer().getUniqueId());
    }
    @EventHandler public void quit(org.bukkit.event.player.PlayerQuitEvent event) {
        maps.forget(event.getPlayer());
        exploration.quit(event.getPlayer());
        UUID id = event.getPlayer().getUniqueId(); menus.remove(id); lastCheck.remove(id); frozenTasks.remove(id);
        lastActions.remove(id); actionNotices.remove(id);
    }
}
