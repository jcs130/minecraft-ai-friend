package org.afuhome.agentfriend;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import java.io.File;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.StandardCopyOption;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collection;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import org.bukkit.Bukkit;
import org.bukkit.ChatColor;
import org.bukkit.GameMode;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.configuration.file.YamlConfiguration;
import org.bukkit.configuration.ConfigurationSection;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.Listener;
import org.bukkit.event.inventory.InventoryClickEvent;
import org.bukkit.event.inventory.InventoryDragEvent;
import org.bukkit.inventory.Inventory;
import org.bukkit.inventory.InventoryHolder;
import org.bukkit.inventory.ItemStack;
import org.bukkit.inventory.meta.ItemMeta;
import org.bukkit.plugin.Plugin;

/** Vanilla menus and text entry points for the optional, server-side content pack. */
final class WorldLifeManager implements Listener {
    private final AgentFriendPlugin plugin;
    private final File ledgerFile;
    private final YamlConfiguration ledger;
    private final File contentFile;
    private YamlConfiguration content;
    private RpgCampaign story;
    private static final List<String> DEPENDENCIES = List.of("BetonQuest", "FancyNpcs", "Citizens", "Denizen",
            "ConditionalEvents", "WorldEvents", "MythicMobs", "Shopkeepers", "NPCSpeak", "ImageFrame");
    private static final List<String> LESSONS = List.of("catalog", "cast", "life");
    private record MenuHolder(java.util.UUID owner) implements InventoryHolder {
        @Override public Inventory getInventory() { return null; }
    }
    private record BoardHolder(java.util.UUID owner, List<String> ids) implements InventoryHolder {
        @Override public Inventory getInventory() { return null; }
    }
    WorldLifeManager(AgentFriendPlugin plugin) {
        this.plugin = plugin;
        ledgerFile = new File(plugin.getDataFolder(), "world-life-ledger.yml");
        ledger = YamlConfiguration.loadConfiguration(ledgerFile);
        contentFile = new File(plugin.getDataFolder(), "world-life.yml");
        if (!contentFile.exists()) plugin.saveResource("world-life.yml", false);
        reload();
        Bukkit.getPluginManager().registerEvents(this, plugin);
        try { story = new RpgCampaign(plugin); }
        catch (Exception invalid) { plugin.getLogger().warning("RPG story unavailable; existing world life retained: " + invalid.getMessage()); }
    }
    String reload() {
        try {
            YamlConfiguration next = new YamlConfiguration(); next.load(contentFile);
            if (next.getInt("schema-version") != 1 || next.getString("season", "").isBlank()
                    || next.getStringList("contracts").size() > 36 || next.getMapList("shops").size() > 16)
                throw new IllegalArgumentException("content_limits");
            for (String id : next.getStringList("contracts")) if (!id.matches("tm_[a-z0-9_]{2,40}")) throw new IllegalArgumentException("contract_id");
            content = next;
            if (story != null && !story.reload().equals("success")) return "invalid_story_configuration";
            return "success";
        } catch (Exception error) {
            if (content == null) content = new YamlConfiguration();
            plugin.getLogger().warning("World life configuration retained: " + error.getClass().getSimpleName());
            return "invalid_configuration";
        }
    }
    private boolean enabled(String name) { return Bukkit.getPluginManager().isPluginEnabled(name); }
    RpgCampaign story() { return story; }
    record WorldEvent(String id, String name, long endsAt) {
        String receiptId() { return id + ":" + endsAt; }
        long remainingSeconds(long now) { return Math.max(0, (endsAt - now + 999) / 1000); }
        boolean gathering() { return WorldActivityGuide.gathering(id); }
        String command() {
            return switch (id) {
                case "qd-trial-gather" -> "/mycli arena status";
                case "qd-ruins-gather", "qd-clear-sight" -> "/mycli dungeon list";
                case "qd-explorers-gather", "qd-traveler" -> "/mycli waypoint list";
                default -> "/mycli world list";
            };
        }

        JsonObject state(long now) {
            JsonObject row = new JsonObject();
            row.addProperty("id", id);
            row.addProperty("name", name);
            row.addProperty("eventId", receiptId());
            row.addProperty("expiresAt", endsAt);
            row.addProperty("remainingSeconds", remainingSeconds(now));
            row.addProperty("progressMeaning", "event_time_remaining");
            row.addProperty("isTaskProgress", false);
            row.addProperty("participationAutomatic", false);
            row.addProperty("nextCommand", command());
            return row;
        }
    }
    JsonObject eventState(Player player, WorldEvent event, long now) {
        JsonObject row = event.state(now);
        String instruction = WorldActivityGuide.instruction(event.id());
        if (!instruction.isEmpty()) row.addProperty("instruction", instruction);
        String destination = WorldActivityGuide.site(event.id());
        if (destination.isEmpty() && Set.of("qd-ruins-gather", "qd-clear-sight").contains(event.id()))
            destination = recommendedSite(player);
        if (!destination.isEmpty()) {
            JsonObject route = plugin.siteDungeons().gatheringRoute(player, destination);
            if (route != null) {
                row.add("route", route);
                row.addProperty("nextCommand", route.get("readCommand").getAsString());
            } else {
                row.addProperty("nextCommand", "/mycli dungeon list");
                row.addProperty("instruction", "公告地点当前不在本服目录。用 /mycli dungeon list 重新选择一处可用遗迹。");
            }
        }
        return row;
    }

    private String recommendedSite(Player player) {
        if (plugin.dungeonParticipant(player) || plugin.pvpParticipant(player)) return "";
        Object id = plugin.siteDungeons().lobbyOuting(player).get("id");
        return id instanceof String site ? site : "";
    }

    static String eventDetail(JsonObject event) {
        if (event.has("route")) {
            var route = event.getAsJsonObject("route");
            return route.get("siteName").getAsString() + " · " + route.get("nextAction").getAsString()
                    + " 下一步 " + route.get("nextCommand").getAsString();
        }
        if (event.has("instruction")) return event.get("instruction").getAsString();
        return "查看 " + event.get("nextCommand").getAsString();
    }
    private long nextGatheringRead;
    private List<WorldEvent> gatheringSnapshot = List.of();

    List<WorldEvent> gatherings(long now) {
        if (now < nextGatheringRead) return gatheringSnapshot;
        nextGatheringRead = now + 5000;
        try {
            gatheringSnapshot = enabled("WorldEvents")
                    ? activeEvents(now).stream().filter(WorldEvent::gathering).toList() : List.of();
        } catch (ReflectiveOperationException | RuntimeException unavailable) {
            gatheringSnapshot = List.of();
        }
        return gatheringSnapshot;
    }
    private void emit(Player p, String type, JsonObject data) {
        data.addProperty("type", type);
        if (data.toString().length() > 3200)
            plugin.communication().list(p, "world", "/mycli world " + type, List.of(data), 1);
        else p.sendMessage("MC_WORLD " + data);
    }
    private void denied(Player p, String reason) {
        JsonObject data = new JsonObject(); data.addProperty("status", "denied"); data.addProperty("reason", reason);
        ActionFeedback.Advice advice = ActionFeedback.advice("world", reason, ""); advice.add(data);
        emit(p, "result", data); advice.send(p);
    }
    void command(Player p, String[] args) {
        String sub = args.length > 1 ? args[1].toLowerCase(Locale.ROOT) : "list";
        try {
            switch (sub) {
                case "list", "status" -> list(p,args);
                case "menu" -> menu(p);
                case "story" -> {
                    if (story == null) { denied(p, "story_unavailable"); return; }
                    story.command(p, args);
                }
                case "board" -> board(p, args.length > 2 && args[2].equals("menu"), java.util.Arrays.asList(args).contains("--json"));
                case "shops" -> shops(p);
                case "trades" -> plugin.tradeDirectory().command(p, new String[]{"trade", "menu"});
                case "npcs" -> npcs(p);
                case "talk" -> talk(p, args);
                case "end" -> end(p);
                case "guide" -> guide(p, args.length > 2 ? args[2] : "status");
                case "practice" -> plugin.traversalPractice().command(p, args.length > 2 ? args[2] : "status");
                case "events" -> {
                    if (!enabled("WorldEvents")) { denied(p, "events_unavailable"); return; }
                    events(p,java.util.Arrays.asList(args).contains("--json"));
                }
                case "photos" -> {
                    if (!enabled("ImageFrame")) { denied(p, "photos_unavailable"); return; }
                    plugin.photoCamera().menu(p);
                    JsonObject out = new JsonObject(); out.addProperty("displayReady", true);
                    out.addProperty("automaticCaptureReady", plugin.photoCamera() != null && plugin.photoCamera().ready());
                    out.addProperty("captureCommand", "/mycli photo take <名字>");
                    out.addProperty("instruction", TaskGuidance.photo());
                    emit(p, "photos", out);
                }
                default -> denied(p, "unknown_world_command");
            }
        } catch (ReflectiveOperationException | RuntimeException error) {
            plugin.getLogger().warning("World life adapter failed: " + error.getClass().getSimpleName());
            denied(p, "content_adapter_unavailable");
        }
    }
    private void list(Player p,String[] args) {
        GameplayGuide.Query query;
        try{query=GameplayGuide.parse(args);}catch(IllegalArgumentException invalid){p.sendMessage("§e[invalid_argument] "+invalid.getMessage()+"；查询未执行。命令：/mycli world list --help");return;}
        JsonObject out = new JsonObject(); JsonArray components = new JsonArray();
        for (String name : DEPENDENCIES) {
            JsonObject component = new JsonObject(); component.addProperty("id", name);
            Plugin dependency = Bukkit.getPluginManager().getPlugin(name);
            component.addProperty("enabled", dependency != null && dependency.isEnabled());
            if (dependency != null) component.addProperty("version", dependency.getPluginMeta().getVersion());
            components.add(component);
        }
        out.add("components", components);
        out.addProperty("guideCommand", "/mycli world guide start");
        out.addProperty("storyCommand", "/mycli world story status");
        out.addProperty("storyMenuCommand", "/mycli world story menu");
        out.addProperty("practiceCommand", "/mycli world practice start");
        out.addProperty("npcCommand", "/mycli world npcs");
        out.addProperty("eventsCommand", "/mycli world events");
        if (plugin.agentCoach() != null) out.add("latestRelease", plugin.agentCoach().releaseNotice());
        out.addProperty("photosCommand", "/mycli world photos");
        boolean cameraReady = plugin.photoCamera() != null && plugin.photoCamera().ready();
        out.addProperty("automaticPhotoCapture", cameraReady);
        out.addProperty("automaticCaptureReady", cameraReady);
        out.addProperty("captureCommand", "/mycli photo take <名字> [first|third|top] [1|2]");
        out.addProperty("photoStatusCommand", "/mycli photo status");
        out.addProperty("season", content.getString("season", "村庄生活"));
        out.addProperty("boardCommand", "/mycli world board");
        out.addProperty("shopCommand", "/mycli world shops");
        out.addProperty("tradeCommand", "/mycli trade menu");
        var providers=new java.util.HashSet<String>();for(Plugin component:Bukkit.getPluginManager().getPlugins())if(component.isEnabled())providers.add(component.getName());
        var entries=GameplayGuide.entries(providers,plugin.nativeRpg().selected(),plugin.dungeon().isBuilt(),cameraReady);
        var rows=GameplayGuide.page(entries,query.page());out.add("gameplay",new com.google.gson.Gson().toJsonTree(rows));
        out.addProperty("page",query.page());out.addProperty("pages",(entries.size()+5)/6);out.addProperty("queryOnly",true);
        String next="/mycli world list --page "+(query.page()+1)+(query.json()?" --json":"");
        if(query.page()*6<entries.size())out.addProperty("nextCommand",next);
        if(query.json()){emit(p,"catalog",out);return;}
        p.sendMessage("§b[玩法目录] "+query.page()+"/"+((entries.size()+5)/6)+"页；只查需要的一项，查询不会报名或发奖。");
        for(var row:rows)p.sendMessage("§e"+row.name()+"§f："+row.command()+"；"+row.note());
        if(query.page()*6<entries.size())p.sendMessage("§7下一页："+next);
    }
    private List<WorldEvent> activeEvents(long now) throws ReflectiveOperationException {
        Plugin provider=Bukkit.getPluginManager().getPlugin("WorldEvents");
        Object manager=property(provider,"getEventManager");Object observed=property(manager,"getActiveEventsMap");
        if(!(observed instanceof Map<?,?> active))throw new IllegalStateException("WorldEvents active state unavailable");
        var result = new java.util.ArrayList<WorldEvent>();
        for (Object value : active.values()) {
            long endsAt = ((Number) property(value, "getEndTime")).longValue();
            if (endsAt <= now) continue;
            Object event = property(value, "getEvent");
            result.add(new WorldEvent(String.valueOf(property(event, "getName")),
                    String.valueOf(property(event, "getDisplayName")), endsAt));
            if (result.size() == 4) break;
        }
        return result;
    }

    private void events(Player p,boolean json)throws ReflectiveOperationException{
        long now = System.currentTimeMillis();
        List<WorldEvent> active = activeEvents(now);
        JsonObject out = new JsonObject();
        out.addProperty("status", active.isEmpty() ? "idle" : "active");
        out.addProperty("queryOnly", true);
        out.addProperty("dungeonStartPolicy", "player_initiated");
        JsonArray rows = new JsonArray();
        for (WorldEvent event : active) {
            JsonObject entry = eventState(p, event, now);
            rows.add(entry);
            if (!json) p.sendMessage("§e[活动] " + event.name() + " · 剩" + event.remainingSeconds(now) + "秒。 " + eventDetail(entry));
        }
        if (plugin.agentCoach() != null) {
            JsonObject release = plugin.agentCoach().releaseNotice();
            out.add("latestRelease", release);
            if (!json && release.has("lines")) for (var line : release.getAsJsonArray("lines"))
                p.sendMessage("§7" + line.getAsString());
        }
        out.add("events",rows);out.addProperty("instruction","集结自愿参加；公告不会报名、传送或推进任务。集结结束不终止已开始的副本。");
        if (active.isEmpty()) {
            String destination = recommendedSite(p);
            JsonObject route = destination.isEmpty() ? null : plugin.siteDungeons().gatheringRoute(p, destination);
            if (route != null) {
                out.add("suggestedExpedition", route);
                if (!json) p.sendMessage("§7[活动] 当前没有集结。可查 " + route.get("readCommand").getAsString()
                        + "，先看 " + route.get("firstRoom").getAsString() + " 的路线及准入。");
            } else if (!json) p.sendMessage("§7[活动] 当前没有集结。用 /mycli dungeon list 查看各遗迹的实况，或 /mycli arena status 查询试炼塔。");
        }
        if(json)emit(p,"events",out);
    }
    private void board(Player p, boolean open, boolean json) {
        JsonObject out = new JsonObject(); JsonArray cards = new JsonArray(); java.util.ArrayList<String> ids = new java.util.ArrayList<>();
        Inventory inv = open ? Bukkit.createInventory(new BoardHolder(p.getUniqueId(), ids), 45, "千灯纪 · 居民事务板") : null;
        p.sendMessage("§6【" + content.getString("season", "村庄生活") + "】居民事务；与冒险公会共用一个任务槽。");
        for (String id : content.getStringList("contracts")) {
            JsonObject card = plugin.taskMarket().residentCard(p, id); if (card == null) continue;
            cards.add(TaskRouteCatalog.boardSummary(card)); ids.add(id);
            if (!json) p.sendMessage("§e" + id + " §f" + card.get("title").getAsString() + " §7[" + TaskRouteCatalog.stateText(card.get("state").getAsString()) + "]");
            if (inv != null) inv.setItem(ids.size() - 1, item(Material.valueOf(card.get("icon").getAsString()),
                    "§e" + card.get("title").getAsString(), card.get("description").getAsString(),
                    "委托人：" + card.get("beneficiary").getAsString(), "点击查看实际步骤和接单命令"));
        }
        out.addProperty("season", content.getString("season")); out.add("contracts", cards);
        out.addProperty("detailLevel", "summary");
        out.addProperty("claimCommand", "/mycli guild claim"); out.addProperty("assessmentCommand", "/mycli guild assessment");
        out.addProperty("instruction", "查看详情→guild accept <ID>→亲自操作→每阶段guild claim；全部完成统一入个人箱。真实动作验收，不能用聊天声明完成。");
        if (json) emit(p, "board", out);
        else p.sendMessage("§7详情：/mycli tasks info <ID>；接单：/mycli guild accept <ID>；每阶段交付：/mycli guild claim。农事可选，已有委托也可独立参加试炼或地下城。");
        if (inv != null) p.openInventory(inv);
    }
    JsonArray observationPlaces() {
        JsonArray out=new JsonArray();for(java.util.Map<?,?> row:content.getMapList("shops")){JsonObject j=new JsonObject();for(String k:List.of("name","world","x","y","z")){Object value=row.get(k);if(value instanceof Number n)j.addProperty(k,n);else if(value!=null)j.addProperty(k,value.toString());}j.addProperty("kind","registered_shop");out.add(j);}
        try{int count=0;for(Object npc:(Collection<?>)property(manager(),"getAll")){if(++count>32)break;Location at=(Location)property(npc,"getSpawnLocation");if(at==null||at.getWorld()==null)continue;JsonObject j=new JsonObject();j.addProperty("id",String.valueOf(property(npc,"getId")));j.addProperty("name",String.valueOf(property(npc,"getDisplayName")));j.addProperty("kind","registered_npc");j.addProperty("world",at.getWorld().getKey().toString());j.addProperty("x",at.getX());j.addProperty("y",at.getY());j.addProperty("z",at.getZ());out.add(j);}}catch(ReflectiveOperationException|RuntimeException unavailable){ /* Registered shops remain available when NPCSpeak is not ready. */ }
        if (story != null) for (var place : story.places()) out.add(place);
        return out;
    }
    private void shops(Player p) {
        JsonObject out = new JsonObject(); JsonArray shops = new JsonArray();
        for (java.util.Map<?, ?> row : content.getMapList("shops")) {
            JsonObject shop = new JsonObject(); row.forEach((k,v) -> shop.addProperty(k.toString(), v.toString())); shops.add(shop);
            p.sendMessage("§a" + row.get("name") + " §f" + row.get("world") + " (" + row.get("x") + "," + row.get("y") + "," + row.get("z") + ") §7" + row.get("description"));
        }
        out.add("shops", shops); out.addProperty("enabled", enabled("Shopkeepers"));
        out.addProperty("instruction", "亲自到场右键原版商人；Agent用商人窗口选择配方并提交真实物品。收购价不会返还成本；公共物资不能冒充私产倒卖。");
        emit(p, "shops", out);
    }
    private Object manager() throws ReflectiveOperationException {
        Plugin npc = Bukkit.getPluginManager().getPlugin("NPCSpeak");
        if (npc == null || !npc.isEnabled()) throw new IllegalStateException("NPCSpeak unavailable");
        return npc.getClass().getMethod("getNpcManager").invoke(npc);
    }
    private Object conversations() throws ReflectiveOperationException {
        Plugin npc = Bukkit.getPluginManager().getPlugin("NPCSpeak");
        if (npc == null || !npc.isEnabled()) throw new IllegalStateException("NPCSpeak unavailable");
        return npc.getClass().getMethod("getConversationManager").invoke(npc);
    }
    private Object property(Object value, String getter) throws ReflectiveOperationException {
        return value.getClass().getMethod(getter).invoke(value);
    }
    private void npcs(Player p) throws ReflectiveOperationException {
        boolean liveChat = enabled("NPCSpeak");
        if (!liveChat && story == null) { denied(p, "npcs_unavailable"); return; }
        Collection<?> all = liveChat ? (Collection<?>) property(manager(), "getAll") : List.of();
        JsonArray entries = new JsonArray(); int count = 0;
        for (Object npc : all) {
            if (++count > 32) break;
            Location at = (Location) property(npc, "getSpawnLocation");
            String id = (String) property(npc, "getId");
            JsonObject item = new JsonObject(); item.addProperty("id", id);
            item.addProperty("name", (String) property(npc, "getDisplayName"));
            if (at != null && at.getWorld() != null) {
                item.addProperty("world", at.getWorld().getName());
                item.addProperty("x", at.getX()); item.addProperty("y", at.getY()); item.addProperty("z", at.getZ());
                item.addProperty("nearby", p.getWorld().equals(at.getWorld()) && p.getLocation().distanceSquared(at) <= 64);
            }
            item.addProperty("command", "/mycli world talk " + id + " 你好"); entries.add(item);
        }
        // Story sites may remain usable as authored notes after their old entity is retired.
        JsonArray storyEntries = story == null ? new JsonArray() : story.places(p);
        JsonObject out = new JsonObject(); out.add("npcs", entries); out.add("storyNpcs", storyEntries);
        out.addProperty("talkRange", 8);
        out.addProperty("instruction", "动态村民和剧情地点各用目录里的指令。引路人阿晴负责营地操作入口，灯芽是剧情和新兵补给入口；标为剧情地点时，在实地8格内从旅途手记打开留言。");
        out.addProperty("storyDirectoryCommand", "/mycli world story list npc");
        if (out.toString().length() > 3100) {
            var rows = new ArrayList<JsonObject>();
            for (var row : storyEntries) rows.add(row.getAsJsonObject());
            for (var row : entries) rows.add(row.getAsJsonObject());
            plugin.communication().list(p, "world_npcs", "/mycli world npcs", rows, 1);
        } else emit(p, "npcs", out);
    }
    private void talk(Player p, String[] args) throws ReflectiveOperationException {
        if (p.getGameMode() == GameMode.SPECTATOR) { denied(p, "spectator"); return; }
        if (args.length < 4 || !args[2].matches("[A-Za-z0-9_-]{1,40}")) { denied(p, "usage_talk_id_message"); return; }
        String message = String.join(" ", Arrays.copyOfRange(args, 3, args.length));
        if (message.length() > 180 || message.chars().anyMatch(c -> Character.isISOControl(c))) { denied(p, "message_too_long"); return; }
        Object manager = manager();
        Object npc = manager.getClass().getMethod("getById", String.class).invoke(manager, args[2]);
        if (npc == null) { denied(p, "npc_not_found"); return; }
        Location at = (Location) property(npc, "getSpawnLocation");
        if (at == null || !p.getWorld().equals(at.getWorld()) || p.getLocation().distanceSquared(at) > 64) { denied(p, "npc_too_far"); return; }
        Object talk = conversations();
        boolean active = (Boolean) talk.getClass().getMethod("isInConversation", java.util.UUID.class).invoke(talk, p.getUniqueId());
        String activeName = (String) talk.getClass().getMethod("getActiveNpcName", java.util.UUID.class).invoke(talk, p.getUniqueId());
        if (!active || !property(npc, "getDisplayName").equals(activeName))
            talk.getClass().getMethod("startConversation", Player.class, npc.getClass()).invoke(talk, p, npc);
        talk.getClass().getMethod("handleChatInput", Player.class, String.class).invoke(talk, p, message);
        JsonObject out = new JsonObject(); out.addProperty("status", "submitted"); out.addProperty("npc", args[2]);
        out.addProperty("instruction", "等待该 NPC 的实际答复；submitted 只表示送入对话，不代表答复成功或任务完成。");
        emit(p, "talk", out);
    }
    private void end(Player p) throws ReflectiveOperationException {
        if (!enabled("NPCSpeak")) { denied(p, "npcs_unavailable"); return; }
        Object talk = conversations();
        talk.getClass().getMethod("clearPlayer", java.util.UUID.class).invoke(talk, p.getUniqueId());
        JsonObject out = new JsonObject(); out.addProperty("status", "ended"); emit(p, "talk", out);
        p.sendMessage(ChatColor.GRAY + "已结束村民对话，普通聊天恢复公屏。");
    }
    void ensureGuideStarted(Player p) {
        if (p == null || p.getGameMode() == GameMode.SPECTATOR) return;
        String base = "players." + p.getUniqueId();
        if (!ledger.getBoolean(base + ".started")) {
            ledger.set(base + ".started", true);
            if (save()) bq(p, "begin");
            else ledger.set(base + ".started", null);
        }
    }

    private void guide(Player p, String action) {
        if (p.getGameMode() == GameMode.SPECTATOR && action.equals("start")) { denied(p, "spectator"); return; }
        if (!List.of("start", "status").contains(action)) { denied(p, "usage_guide_start_or_status"); return; }
        String base = "players." + p.getUniqueId();
        if (action.equals("start") && !ledger.getBoolean(base + ".started")) {
            ledger.set(base + ".started", true);
            if (!save()) { ledger.set(base + ".started", null); denied(p, "guide_storage_failed"); return; }
            bq(p, "begin");
        }
        JsonObject out = guideState(p);
        JsonArray steps = new JsonArray();
        String[] descriptions = {"读取技能目录 /mycli skills list common", "按本人资格真正成功施放一次技能；失败或只说已施法不算", "从 /mycli tasks list 自选战斗、制造、探索、后勤、工程或生活委托，全部阶段实际交付；旧 life 委托同样有效，不必种田"};
        int done = 0;
        for (int i = 0; i < LESSONS.size(); i++) {
            boolean complete = ledger.getBoolean(base + ".proof." + LESSONS.get(i)); if (complete) done++;
            JsonObject step = new JsonObject(); step.addProperty("id", LESSONS.get(i)); step.addProperty("done", complete);
            step.addProperty("instruction", descriptions[i]); steps.add(step);
        }
        out.add("steps", steps); out.addProperty("completed", done == LESSONS.size()); out.addProperty("verifiedSteps", done);
        out.addProperty("rescueInstruction", "组队试炼队友倒地后，存活队友在同队倒地者4格内连续停留10秒可救起；清完本层/室也会救起；全队倒地才失败。");
        out.addProperty("travelInstruction", "技能学习/升级耗技能点；成功传送耗6魔力，支援传送耗8魔力；旧技能资格保留。");
        out.addProperty("traversalInstruction", "结构建筑禁止拆建；走现有门、楼梯和梯井。/mycli world practice start 报名开门穿过与爬梯实练，status 查看服务器真实操作证明。");
        emit(p, "guide", out);
        p.sendMessage(ChatColor.AQUA + "新手实习 " + done + "/3；用 /mycli world guide status 随时复查。进度由真实服务器回执记录。");
    }
    JsonObject guideState(Player p) {
        String base = "players." + p.getUniqueId(); JsonObject out = new JsonObject();
        out.addProperty("started", ledger.getBoolean(base + ".started"));
        for (String lesson : LESSONS) out.addProperty(lesson, ledger.getBoolean(base + ".proof." + lesson));
        // Retain the historical storage key and protocol field. It now means any
        // successfully submitted commission, including the original life route.
        out.addProperty("commission", ledger.getBoolean(base + ".proof.life"));
        return out;
    }
    void note(Player p, String lesson) {
        if (lesson.equals("commission")) lesson = "life";
        if (!LESSONS.contains(lesson) || p.getGameMode() == GameMode.SPECTATOR) return;
        String base = "players." + p.getUniqueId();
        if (!ledger.getBoolean(base + ".started") && story != null && story.activeChapter(p) != null) ensureGuideStarted(p);
        if (!ledger.getBoolean(base + ".started") || ledger.getBoolean(base + ".proof." + lesson)) return;
        ledger.set(base + ".proof." + lesson, true);
        ledger.set(base + ".verified-at." + lesson, System.currentTimeMillis());
        if (!save()) { ledger.set(base + ".proof." + lesson, null); ledger.set(base + ".verified-at." + lesson, null); return; }
        bq(p, lesson + "_proof");
        JsonObject out = new JsonObject(); out.addProperty("lesson", lesson); out.addProperty("status", "verified");
        out.addProperty("source", "server_observed_success"); emit(p, "guide_progress", out);
    }
    private void bq(Player p, String action) {
        if (enabled("BetonQuest")) Bukkit.dispatchCommand(Bukkit.getConsoleSender(),
                "betonquest:betonquest action " + p.getName() + " qd_life>" + action);
    }
    private boolean save() {
        try {
            File temp = new File(ledgerFile.getParentFile(), ledgerFile.getName() + ".tmp");
            ledger.save(temp);
            try { Files.move(temp.toPath(), ledgerFile.toPath(), StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE); }
            catch (java.nio.file.AtomicMoveNotSupportedException e) { Files.move(temp.toPath(), ledgerFile.toPath(), StandardCopyOption.REPLACE_EXISTING); }
            return true;
        } catch (IOException e) { plugin.getLogger().warning("World life ledger not saved: " + e.getClass().getSimpleName()); return false; }
    }
    private ItemStack item(Material material, String name, String... lore) {
        ItemStack item = new ItemStack(material); ItemMeta meta = item.getItemMeta();
        meta.setDisplayName(name); meta.setLore(List.of(lore)); item.setItemMeta(meta); return item;
    }
    private void menu(Player p) {
        Inventory inv = Bukkit.createInventory(new MenuHolder(p.getUniqueId()), 27, "千灯纪 · 世界生活");
        inv.setItem(10, item(Material.WRITABLE_BOOK, "§a新手实习", "真实施法与自选路线委托", "/mycli world guide start"));
        inv.setItem(11, item(Material.VILLAGER_SPAWN_EGG, "§e村民聊天", "显示人物 ID 和位置；走近右键交谈", "/mycli world npcs"));
        inv.setItem(12, item(Material.SUNFLOWER, "§6世界事件", "查看当前正在进行的活动", "/mycli world events"));
        inv.setItem(13, item(Material.SPYGLASS, "§b女神相机 · 拍照与相册", "无需空地图；成片自动存入个人奖励箱", "/mycli photo menu；拍摄默认耗2魔力，个人箱取照片"));
        inv.setItem(14, item(Material.EMERALD, "§a商旅公会 · 交易信息板", "汇总已加载村民与集市商店的出售/收购", "查询报价、售罄状态，点击定位商人", "/mycli trade menu；成交需亲自到场"));
        inv.setItem(15, item(Material.LADDER, "§a开门与爬梯实练", "亲手开门穿过、沿现有梯子爬升3格", "不拆墙、不垫块，不代操作或授予技能", "/mycli world practice start"));
        inv.setItem(16, item(Material.OAK_DOOR, "§7结束聊天", "恢复普通公屏聊天"));
        inv.setItem(22, item(Material.BELL, "§6居民事务板", "近郊探索、讨伐、照片和遗迹调查", "/mycli world board"));
        inv.setItem(20, item(Material.WRITTEN_BOOK, "§e灯火归途 · RPG旅途手记", "剧情章节、人物对话、六条路线与居民支线", "按真实进度给出下一步；自愿开始", "/mycli world story menu"));
        inv.setItem(24, item(Material.WRITABLE_BOOK, "§b生活能力挑战", "行囊存取、木匠互助、同队救援", "自愿报名；查看真实进度与证据", "/mycli challenge menu"));
        p.openInventory(inv);
    }
    @EventHandler public void onClick(InventoryClickEvent event) {
        if (event.getView().getTopInventory().getHolder() instanceof BoardHolder holder) {
            event.setCancelled(true);
            if (event.getWhoClicked() instanceof Player p && holder.owner.equals(p.getUniqueId())
                    && event.getRawSlot() >= 0 && event.getRawSlot() < holder.ids.size()) {
                p.closeInventory(); plugin.taskMarket().command(p, new String[]{"guild", "market", holder.ids.get(event.getRawSlot())});
            }
            return;
        }
        if (!(event.getView().getTopInventory().getHolder() instanceof MenuHolder holder)) return;
        event.setCancelled(true);
        if (!(event.getWhoClicked() instanceof Player p) || !holder.owner().equals(p.getUniqueId()) || event.getRawSlot() < 0 || event.getRawSlot() >= 27) return;
        if(event.getRawSlot()==24){p.closeInventory();plugin.lifeChallenges().command(p,new String[]{"challenge","menu"});return;}
        String action = switch (event.getRawSlot()) { case 10 -> "guide start"; case 11 -> "npcs"; case 12 -> "events"; case 13 -> "photos"; case 14 -> "trades"; case 15 -> "practice start"; case 16 -> "end"; case 20 -> "story menu"; case 22 -> "board menu"; default -> ""; };
        if (!action.isEmpty()) { p.closeInventory(); command(p, ("world " + action).split(" ")); }
    }
    @EventHandler public void onDrag(InventoryDragEvent event) {
        if ((event.getView().getTopInventory().getHolder() instanceof MenuHolder || event.getView().getTopInventory().getHolder() instanceof BoardHolder)
                && event.getRawSlots().stream().anyMatch(slot -> slot < event.getView().getTopInventory().getSize())) event.setCancelled(true);
    }
}
