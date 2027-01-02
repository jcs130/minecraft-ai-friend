package org.afuhome.agentfriend;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import com.sk89q.worldedit.bukkit.BukkitAdapter;
import com.sk89q.worldguard.WorldGuard;
import com.sk89q.worldguard.bukkit.WorldGuardPlugin;
import com.sk89q.worldguard.protection.flags.Flags;
import com.sk89q.worldguard.protection.RegionResultSet;
import com.sk89q.worldguard.protection.flags.StateFlag;
import com.sk89q.worldguard.protection.regions.ProtectedRegion;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.Map;
import java.util.List;
import java.util.LinkedHashMap;
import java.util.ArrayList;
import java.util.UUID;
import org.bukkit.Bukkit;
import org.bukkit.ChatColor;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.NamespacedKey;
import org.bukkit.block.Block;
import org.bukkit.block.Lectern;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.block.BlockBreakEvent;
import org.bukkit.event.block.BlockDamageEvent;
import org.bukkit.event.block.BlockPlaceEvent;
import org.bukkit.event.player.PlayerInteractEvent;
import org.bukkit.inventory.EquipmentSlot;
import org.bukkit.inventory.meta.BookMeta;

/** A bounded, per-player preflight hint. The actual block event remains authoritative. */
final class ProtectionAdvisor implements Listener {
    static final String CHANNEL = "mcagent:protection";
    private static final int MAX_DISTANCE = 16;
    private static final long MIN_INTERVAL_MS = 100;
    private final AgentFriendPlugin plugin;
    private final Map<UUID, Long> lastQuery = new HashMap<>();
    private final Map<UUID, Notice> notices = new HashMap<>();
    private final ProtectionNotices groupedNotices = new ProtectionNotices();
    private final PublicStructureGuards structures;
    private final DeniedDigSync digSync;
    private record Notice(String key, int tick) { }

    ProtectionAdvisor(AgentFriendPlugin plugin) {
        this.plugin = plugin;
        structures = new PublicStructureGuards(plugin.getLogger());
        digSync = new DeniedDigSync(plugin);
        Bukkit.getMessenger().registerOutgoingPluginChannel(plugin, CHANNEL);
        Bukkit.getPluginManager().registerEvents(this, plugin);
    }

    void stop() {
        Bukkit.getMessenger().unregisterOutgoingPluginChannel(plugin, CHANNEL);
        lastQuery.clear();
        notices.clear();
        groupedNotices.clear();
        digSync.close();
    }

    void forget(Player player) {
        digSync.forget(player);
        lastQuery.remove(player.getUniqueId());
        notices.remove(player.getUniqueId());
        groupedNotices.forget(player.getUniqueId());
    }

    @EventHandler(priority = EventPriority.MONITOR)
    public void worldChanged(org.bukkit.event.player.PlayerChangedWorldEvent event) {
        digSync.forget(event.getPlayer());
    }

    @EventHandler(priority = EventPriority.MONITOR)
    public void respawned(org.bukkit.event.player.PlayerRespawnEvent event) {
        digSync.forget(event.getPlayer());
    }

    void command(Player player, String[] args) {
        ProtectionQuery.Request query;
        try { query = ProtectionQuery.parse(args); }
        catch (IllegalArgumentException invalid) {
            plugin.communication().error(player, "INVALID_ARGUMENT", invalid.getMessage(), false, "/mycli protect --help"); return;
        }
        long now = System.currentTimeMillis(), next = lastQuery.getOrDefault(player.getUniqueId(), 0L);
        boolean limited = now < next;
        // Charge the batch once, not once per block. Large requests also wait longer;
        // no permission result is cached and duplicate coordinates cost only one check.
        if (!limited) lastQuery.put(player.getUniqueId(), now + Math.max(MIN_INTERVAL_MS, query.points().size() * 15L));
        if (query.batch()) {
            if (limited) {
                JsonObject error = new JsonObject(); error.addProperty("schemaVersion", 1); error.addProperty("kind", "protection_batch");
                error.addProperty("action", query.action()); error.addProperty("world", player.getWorld().getKey().toString()); error.add("targets", query.targets());
                error.addProperty("readOnly", true); error.addProperty("complete", false); error.addProperty("status", "unknown");
                error.add("allowed", com.google.gson.JsonNull.INSTANCE); error.addProperty("reason", "unknown_rate_limited");
                error.addProperty("retryAfterMs", next - now); error.addProperty("nextAction", "查询太快，等待retryAfterMs后再查询；没有执行任何方块操作。");
                error.addProperty("subjectUuid", player.getUniqueId().toString());
                emitBatch(player, error, query.json(), false); return;
            }
            List<JsonObject> results = new ArrayList<>();
            for (ProtectionQuery.Point point : query.points()) results.add(evaluate(player, query.action(), point.x(), point.y(), point.z(), null));
            JsonObject result = ProtectionQuery.batch(query, player.getWorld().getKey().toString(), results);
            result.addProperty("subjectUuid", player.getUniqueId().toString());
            plugin.communication().stamp(player, result);
            // Unusual overlapping regions can make even 64 verdicts large. Reuse the
            // existing lossless private page transport instead of cutting valid JSON.
            if (result.toString().length() > 12_000) {
                try {
                    String snapshot = plugin.communication().store(player, "protection_batch", "/mycli " + String.join(" ", args), List.of(result.deepCopy()));
                    result.remove("groups"); result.remove("areas"); result.addProperty("complete", false);
                    result.addProperty("detailsPaged", true); result.addProperty("nextCommand", "/mycli page " + snapshot + " 1");
                    result.addProperty("nextAction", "先读完整分页结果再按目标判断；摘要不代表任一方块已获许可。");
                } catch (IllegalArgumentException tooLarge) {
                    plugin.communication().error(player, "RESPONSE_TOO_LARGE", "保护重叠详情太多；请缩小查询范围，结果没有被截断。", false, "/mycli protect batch --help"); return;
                }
            }
            emitBatch(player, result, query.json(), query.verbose()); return;
        }
        ProtectionQuery.Point point = query.points().getFirst();
        JsonObject result = evaluate(player, query.action(), point.x(), point.y(), point.z(), limited ? "unknown_rate_limited" : null, query.crop());
        if ("break".equals(query.action())) result.addProperty("sowVersion", PublicFarm.VERSION);
        result.addProperty("subjectUuid", player.getUniqueId().toString());
        if (limited) result.addProperty("retryAfterMs", next - now);
        plugin.communication().stamp(player, result);
        if (!machine(player, query.json())) queryText(player, result, query.verbose());
        send(player, result); chatReceipt(player, "MC_PROTECTION", result, query.json(), query.verbose());
    }

    private JsonObject evaluate(Player player, String action, int x, int y, int z, String forcedReason) {
        return evaluate(player, action, x, y, z, forcedReason, null);
    }
    private JsonObject evaluate(Player player, String action, int x, int y, int z, String forcedReason, String crop) {
        JsonObject result = new JsonObject();
        result.addProperty("schemaVersion", 1);
        result.addProperty("readOnly", true);
        result.addProperty("action", action);
        result.addProperty("world", player.getWorld().getKey().toString());
        result.addProperty("x", x);
        result.addProperty("y", y);
        result.addProperty("z", z);
        String reason;
        if (crop != null) {
            result.addProperty("sowVersion", PublicFarm.VERSION);
            result.addProperty("crop", "minecraft:" + crop);
            result.addProperty("seedItem", "minecraft:" + PublicFarm.SEEDS.get(crop));
        }
        try { reason = forcedReason != null ? forcedReason : inspect(player, crop == null ? action : "place", x, y, z, crop); }
        catch (RuntimeException | LinkageError unavailable) { reason = "unknown_worldguard"; }
        if (reason == null) {
            result.addProperty("status", "allow_likely");
            result.addProperty("allowed", true);
            result.addProperty("reason", "no_known_protection");
            if (crop != null) {
                Block target = player.getWorld().getBlockAt(x, y, z);
                result.addProperty("farmId", PublicFarm.farm(target));
                result.addProperty("sowPhase", target.getType().isAir() ? "replant" : "after_harvest");
                result.addProperty("nextAction", ProtectionQuery.nextAction(result));
            }
        } else if (reason.startsWith("unknown_")) {
            result.addProperty("status", "unknown");
            result.add("allowed", com.google.gson.JsonNull.INSTANCE);
            result.addProperty("reason", reason);
        } else {
            result.addProperty("status", "deny");
            result.addProperty("allowed", false);
            result.addProperty("reason", reason);
        }
        if (reason == null || !reason.startsWith("unknown_")) {
            if ((reason != null && reason.startsWith("guild_owner")) || plugin.guildHall().containsProperty(new Location(player.getWorld(), x, y, z)))
                plugin.guildStorage().ownershipFields(result);
            plugin.lands().fields(result, new Location(player.getWorld(), x, y, z));
        }
        if (reason != null) enrich(player, result, new Location(player.getWorld(), x, y, z));
        return result;
    }

    private boolean machine(Player player, boolean explicit) {
        return explicit || !plugin.isObserver(player) && plugin.communication().compact(player);
    }

    private void emitBatch(Player player, JsonObject data, boolean explicit, boolean verbose) {
        if (!data.has("observedAt")) plugin.communication().stamp(player, data);
        send(player, data);
        if (machine(player, explicit)) {
            player.sendMessage("MC_PROTECTION_BATCH " + data);
        } else batchText(player, data, verbose);
    }

    private void batchText(Player player, JsonObject data, boolean verbose) {
        if (!data.has("counts")) { player.sendMessage("§e【保护查询】" + data.get("nextAction").getAsString()); return; }
        JsonObject counts = data.getAsJsonObject("counts");
        player.sendMessage("§b【保护查询】共" + data.get("total") + "个目标：可尝试" + counts.get("allow_likely")
                + "，拒绝" + counts.get("deny") + "，未知" + counts.get("unknown") + "。查询没有执行操作。");
        if (data.has("groups")) {
            int shown = 0;
            for (var value : data.getAsJsonArray("groups")) {
                if (!verbose && shown++ >= 3) break;
                JsonObject group = value.getAsJsonObject();
                player.sendMessage("§e" + group.get("count") + "个目标：" + (verbose && group.has("nextAction") ? group.get("nextAction").getAsString() : ProtectionQuery.nextAction(group)));
            }
        }
        if (verbose && data.has("areas")) for (var value : data.getAsJsonArray("areas")) {
            JsonObject area = value.getAsJsonObject();
            player.sendMessage("§e【保护范围】" + area.get("name").getAsString() + " " + area.get("min") + " 至 " + area.get("max") + "，含边界"
                    + (area.get("envelopeOnly").getAsBoolean() ? "；外包范围不等于内部全部受保护。" : "。"));
        }
        player.sendMessage("§7逐块结果：在原查询后加 --json；完整规则再加 --verbose。"
                + (data.has("nextCommand") ? "详情：" + data.get("nextCommand").getAsString() : ""));
    }

    private void queryText(Player player, JsonObject data, boolean verbose) {
        if (data.get("status").getAsString().equals("allow_likely")) {
            player.sendMessage("§a【保护查询】目标 (" + data.get("x") + "," + data.get("y") + "," + data.get("z") + ") "
                    + (data.has("sowPhase") ? ProtectionQuery.nextAction(data) : "可尝试操作；最终以实际操作结果为准。"));
        } else if (verbose) detailedText(player, data);
        else for (String line : ProtectionChat.summary(data)) player.sendMessage(line.replace("【操作未执行】", "【保护查询】"));
    }

    /** Short chat receipt by default; --verbose and the native single-target
     * payload retain full rules. --json changes format, not verbosity. */
    void chatReceipt(Player player, String prefix, JsonObject data) {
        chatReceipt(player, prefix, data, false, false);
    }

    private void chatReceipt(Player player, String prefix, JsonObject data, boolean explicit, boolean verbose) {
        if (machine(player, explicit)) player.sendMessage(prefix + " " + (verbose ? data : ProtectionQuery.compact(data)));
    }

    void send(Player player, JsonObject result) {
        send(player, result, CHANNEL);
    }

    void send(Player player, JsonObject result, String channel) {
        byte[] bytes = result.toString().getBytes(StandardCharsets.UTF_8);
        plugin.communication().privatePayload(player, channel, bytes);
    }

    static String actionLabel(String action) {
        return switch (action) {
            case "break" -> "拆除方块"; case "place" -> "放置方块"; case "sow" -> "原格补种";
            case "container", "inventory" -> "打开或取放箱内物品"; case "use", "interact" -> "使用设施";
            case "bucket" -> "倒出或舀取液体"; case "fertilize" -> "施肥改动方块";
            case "harvest" -> "收获作物"; case "display", "damage" -> "操作展示物或伤害实体";
            case "drop" -> "丢放物品"; case "pickup" -> "拾取物品"; default -> "执行此操作";
        };
    }

    /** Appends guidance only. The cancelling event and the old reason remain authoritative. */
    void enrich(Player player, JsonObject data, Location at, ProtectionArea... forced) {
        String action = data.get("action").getAsString(), reason = data.get("reason").getAsString();
        data.addProperty("actionLabel", actionLabel(action));
        boolean sow = action.equals("sow");
        if (sow) action = "place"; // report protection using the same gates as the actual block event
        JsonArray commands = new JsonArray();
        if (reason.startsWith("unknown_")) {
            String hint = switch (reason) {
                case "unknown_public_structure_rule" -> "公共设施规则暂时无法判定，先换到明确允许操作的地块。";
                case "unknown_rate_limited" -> "查询太快；等待retryAfterMs后再查询，可用 protect batch 合并多个目标。";
                case "unknown_invalid_y" -> "Y坐标越界；使用 " + at.getWorld().getMinHeight() + " 至 " + (at.getWorld().getMaxHeight() - 1) + " 的整数Y坐标重新查询。";
                case "unknown_out_of_range" -> "目标超过16格；先步行到目标16格内再查询，不要隔空操作。";
                case "unknown_unloaded_chunk" -> "目标区块未加载；先沿安全道路靠近，再查询目标方块。";
                case "unknown_not_container" -> "目标不是实体储物方块；核对箱子坐标，开机关请改用 protect use 查询。";
                case "unknown_generated_structure_bounds" -> "此区块关联的建筑起点尚未载入或结构数据不可用；停止拆建，沿原有门、楼梯或梯井通行，恢复可读边界后重查；不要拆墙探路。";
                default -> "保护服务暂不可用；停止拆建或取物，联系服主检查WorldGuard，恢复后再查询。";
            };
            data.addProperty("nextAction", hint); commands.add("/mycli protect --help");
            data.add("nextCommands", commands); return;
        }
        Map<String, ProtectionArea> areas = new LinkedHashMap<>();
        for (ProtectionArea area : forced) if (area != null) areas.put(area.id(), area);
        if (reason.equals(PublicStructureGuards.REASON)) {
            var match = structures.lookup(player, action, at);
            if (match != null && match.box() != null) {
                ProtectionArea guard = match.box().area(at);
                add(areas, guard);
                data.addProperty("policySource", "ConditionalEvents");
                data.addProperty("ruleId", guard.id());
                // Keep the exact inclusive rule in compact responses too.
                data.add("ruleBounds", guard.json());
            }
        }
        boolean edit = List.of("break", "place", "bucket", "fertilize", "harvest", "damage", "display").contains(action);
        ProtectionArea land = plugin.lands().protectionArea(at);
        if (land != null) {
            try { if (!plugin.lands().allows(player, action, at) || reason.startsWith("land_")) areas.put(land.id(), land); }
            catch (RuntimeException | LinkageError unavailable) { areas.put(land.id(), land); data.addProperty("boundsIncomplete", true); }
        }
        if (reason.startsWith("guild_owner") || reason.equals("guild_hall")) {
            ProtectionArea guild = plugin.guildHall().protectionArea(at);
            if (guild == null && reason.startsWith("guild_owner")) guild = plugin.guildHall().propertyArea();
            if (guild != null) areas.put(guild.id(), guild);
        }
        if (at.getWorld().isChunkLoaded(at.getBlockX() >> 4, at.getBlockZ() >> 4) && edit) {
            Block block = at.getBlock();
            add(areas, plugin.villageProtection().deniesEdit(player, block) || reason.equals("village_structure") ? plugin.villageProtection().protectionArea(at) : null);
            add(areas, plugin.lifeBuildings().deniesEdit(block) || reason.equals("life_guild_building") ? plugin.lifeBuildings().protectionArea(at) : null);
            add(areas, plugin.guildHall().deniesEdit(player, block) || reason.equals("guild_hall") ? plugin.guildHall().protectionArea(at) : null);
            add(areas, (action.equals("place") ? plugin.trialRoad().deniesPlace(block) : plugin.trialRoad().deniesBreak(block)) || reason.equals("trial_road") ? plugin.trialRoad().protectionArea(at) : null);
            add(areas, plugin.arenaProtectionArea(at)); add(areas, plugin.pvpProtectionArea(at));
            if (!plugin.editableDungeon(player, at)) {
                add(areas, plugin.dungeon().protectionArea(at));
                if (plugin.siteDungeons() != null) add(areas, plugin.siteDungeons().protectionArea(at));
                if (plugin.wildResets() != null) add(areas, plugin.wildResets().area(at));
                if (plugin.generatedStructures() != null) add(areas, plugin.generatedStructures().protectionArea(at));
            }
        }
        if (action.equals("container") && at.getWorld().isChunkLoaded(at.getBlockX() >> 4, at.getBlockZ() >> 4))
            add(areas, plugin.lands().containerArea(player, at.getBlock()));
        try { worldGuardAreas(player, action, at, areas, data); }
        catch (RuntimeException | LinkageError unavailable) { data.addProperty("boundsIncomplete", true); }
        JsonArray entries = new JsonArray(); areas.values().forEach(area -> entries.add(area.json())); data.add("areas", entries);
        data.addProperty("boundaryInclusive", true);
        data.addProperty("retrySameAction", false);
        boolean guild = reason.startsWith("guild_owner") || data.has("landId") && data.get("landId").getAsString().equals(LandManager.GUILD);
        boolean tagged = List.of("pickup", "display", "inventory").contains(action)
                && !areas.isEmpty() && areas.values().stream().noneMatch(a -> a.contains(at));
        String next;
        if (ProtectionQuery.farmReason(reason)) {
            next = ProtectionQuery.nextAction(data);
            commands.add("/mycli guide farming");
        } else if (reason.equals(PublicStructureGuards.REASON)) {
            next = "这是受保护的公共设施。停止范围内同类拆建，保留原建筑；换到范围外后先查询目标格。";
        } else if (reason.startsWith("housing_")) {
            next = switch (reason) {
                case "housing_outside_assigned_plot" -> "这一格在宅地外。入口也可能在边界外，请回本人地块内选格。锄地查土块，播种查上方，工程和副本须另外核准。";
                case "housing_public_road" -> "新宅地区公共道路和设施受保护，请在已分配宅地或获准工程范围内施工。";
                case "housing_land_permission_denied" -> "这个地块属于其他角色，请先核对主人和现有施工授权。";
                case "housing_assignment_expired" -> "本人的新宅地分配已到期，请联系服主确认新的施工范围。";
                case "housing_plot_unassigned" -> "本人尚未分配宅地；请在取得宅地或有效工程授权后再施工。";
                default -> "该方块不在本人的宅地或已授权工程范围内，请查看边界后再选位置。";
            };
            commands.add("/mycli housing status");
        }
        else if (reason.equals("land_unavailable") || reason.equals("guild_owner_unavailable") || data.has("boundsIncomplete"))
            next = "权限数据未就绪；停止操作并联系服主恢复保护服务，再重新查询。";
        else if (reason.equals("land_notice_board")) {
            next = "领地公告牌及支撑方块受保护，不能拆改；右键查看主人和完整协作者名单，主人从公告页管理授权。位置调整请联系服主。";
            commands.add("/mycli land here");
        }
        else if (tagged) next = "这件物品仍归原主人；移出保护区也不会解除归属，请取得主人授权。";
        else if (reason.equals("site_dungeon") || reason.equals("dungeon")) {
            next = plugin.siteDungeons().campRescueLatch(at.getBlock())
                    ? "黑旗林营的牢笼可救援。先用入口路牌开始清剿；清掉守卫后，面对牢笼围栏按「使用」打开牢门。"
                    : plugin.dungeonBuildPolicy()!=null && DungeonBuildPolicy.fixedArena(plugin.dungeonBuildPolicy().domain(at))
                    ? "副本全程禁止挖掘，包括墙体、地面和照明。请沿路标和通道前进，使用按钮或机关，勿在这里挖路。"
                    : "这处野外遗迹的边界受保护。请绕行，使用已有入口。";
            commands.add(ProtectionQuery.DUNGEON_DISCOVERY_COMMAND);
            commands.add("/mycli dungeon info <ID> --verbose");
        }
        else if (List.of("generated_structure", "village_structure", "life_guild_building").contains(reason)) {
            next = "不要拆建筑墙、门、梯子或垫方块；沿原有门、楼梯、梯井通行。木门用使用键/原有方块交互打开，铁门找按钮或拉杆；贴梯面向前移动或跳跃上爬。施工请另选上述结构片段范围外位置并重新查权限。";
            commands.add("/mycli world practice start"); commands.add("/mycli protect use <门或机关x> <y> <z>");
        }
        else if (guild && !edit && !action.equals("drop")) {
            next = "不要取放公会私产；需要物资装备请到门口公共箱，先用 /mycli guild shared 查看准确位置。";
            commands.add("/mycli guild shared");
        } else if (reason.equals("worldguard") && data.has("regionGuidance") && !data.has("boundsIncomplete"))
            next = data.get("regionGuidance").getAsString();
        else if (data.has("globalProtection") && data.get("globalProtection").getAsBoolean())
            next = "当前世界有全局权限限制，不能靠跨越局部边界解决；联系服主确认可施工地点或授权。";
        else if (!areas.isEmpty()) {
            int minX = areas.values().stream().mapToInt(ProtectionArea::minX).min().orElseThrow();
            int maxX = areas.values().stream().mapToInt(ProtectionArea::maxX).max().orElseThrow();
            int minZ = areas.values().stream().mapToInt(ProtectionArea::minZ).min().orElseThrow();
            int maxZ = areas.values().stream().mapToInt(ProtectionArea::maxZ).max().orElseThrow();
            next = "停止" + actionLabel(action) + "；另选同世界 X≤" + (minX - 1) + " 或 X≥" + (maxX + 1)
                    + " 或 Z≤" + (minZ - 1) + " 或 Z≥" + (maxZ + 1) + " 的区外目标。";
            if (!edit) next += "区外只能操作公共或自己的物品；私产须由主人授权。";
            next += "那里可能还有其他保护，靠近后先查询目标，得到 allow_likely 再操作。";
        } else next = "停止操作；用 /mycli land here 核对归属，联系主人或服主确认允许的位置后重新查询。";
        if (guild && (edit || action.equals("drop"))) { next += "领物资请用 /mycli guild shared；不要拆公共箱。"; commands.add("/mycli guild shared"); }
        if (data.has("landCommand")) commands.add(data.get("landCommand").getAsString());
        if (sow) commands.add(ProtectionQuery.detailCommand(data));
        else if (edit) commands.add("/mycli protect " + (action.equals("place") ? "place" : "break") + " <目标x> <目标y> <目标z>");
        else commands.add("/mycli protect " + (action.equals("container") || action.equals("inventory") ? "container" : "use") + " <目标x> <目标y> <目标z>");
        data.addProperty("nextAction", next); data.add("nextCommands", commands);
    }

    private void add(Map<String, ProtectionArea> areas, ProtectionArea area) { if (area != null) areas.putIfAbsent(area.id(), area); }

    private void worldGuardAreas(Player player, String action, Location at, Map<String, ProtectionArea> areas, JsonObject data) {
        var manager = WorldGuard.getInstance().getPlatform().getRegionContainer().get(BukkitAdapter.adapt(at.getWorld()));
        if (manager == null) throw new IllegalStateException("WorldGuard regions unavailable");
        if (plugin.lands().stateAllows(player, action, at)) return;
        var set = manager.getApplicableRegions(com.sk89q.worldedit.math.BlockVector3.at(at.getBlockX(), at.getBlockY(), at.getBlockZ()));
        var local = WorldGuardPlugin.inst().wrapPlayer(player);
        if (data.get("reason").getAsString().equals("worldguard")) {
            String guidance = set.queryValue(local, Flags.DENY_MESSAGE);
            if (guidance != null) {
                guidance = org.bukkit.ChatColor.stripColor(guidance).replaceAll("[\\p{Cntrl}]", " ").trim();
                if (!guidance.isBlank() && guidance.length() <= 600)
                    data.addProperty("regionGuidance", guidance.replace("%what%", actionLabel(action)));
            }
        }
        StateFlag flag = switch (action) {
            case "break", "harvest", "damage", "display" -> Flags.BLOCK_BREAK;
            case "place", "bucket", "fertilize" -> Flags.BLOCK_PLACE;
            case "container", "inventory" -> Flags.CHEST_ACCESS; case "drop" -> Flags.ITEM_DROP;
            case "pickup" -> Flags.ITEM_PICKUP; case "interact" -> Flags.INTERACT; default -> Flags.USE;
        };
        boolean edit = List.of("break", "harvest", "damage", "display", "place", "bucket", "fertilize").contains(action);
        boolean physicalDenial = false;
        for (ProtectedRegion region : set) {
            if (!region.isPhysicalArea()) continue;
            var single = new RegionResultSet(new ArrayList<>(List.of(region)), null);
            boolean build = single.testState(local, Flags.BUILD); StateFlag.State value = single.queryState(local, flag);
            if ((!edit || build) && (value == null ? build : value == StateFlag.State.ALLOW)) continue;
            physicalDenial = true;
            var min = region.getMinimumPoint(); var max = region.getMaximumPoint();
            add(areas, new ProtectionArea(region.getId(), "区域 " + region.getId(), at.getWorld(), min.x(), min.y(), min.z(),
                    max.x(), max.y(), max.z(), region.getType().name().equals("CUBOID") ? "cuboid" : "polygon_envelope"));
        }
        if (!physicalDenial && manager.getRegion("__global__") != null) data.addProperty("globalProtection", true);
    }

    private static String noticeKey(String action, String world, int x, int y, int z) {
        return action + ":" + world + ":" + x + ":" + y + ":" + z;
    }

    private boolean alreadyReported(Player player, String key) {
        Notice last = notices.get(player.getUniqueId());
        return last != null && last.tick() == Bukkit.getCurrentTick() && last.key().equals(key);
    }

    boolean explain(Player player, JsonObject data) {
        String action = data.get("action").getAsString();
        String key = noticeKey(action, data.get("world").getAsString(), data.get("x").getAsInt(),
                data.get("y").getAsInt(), data.get("z").getAsInt());
        if (alreadyReported(player, key)) return false;
        notices.put(player.getUniqueId(), new Notice(key, Bukkit.getCurrentTick()));
        if (!data.has("sequence")) plugin.communication().stamp(player, data);
        if (action.equals("break") || action.equals("place")) {
            data.addProperty("cancelled", true);
            data.addProperty("readOnly", false);
            data.addProperty("eventId", data.get("sessionId").getAsString() + ":" + data.get("sequence").getAsLong());
        }
        boolean compact = machine(player, false);
        // Human chat uses a rolling area notice. An actual agent operation always
        // needs a cell-specific terminal even if the same rule denied its neighbour.
        boolean show = groupedNotices.allow(player.getUniqueId(), data, System.currentTimeMillis());
        if (show && !compact) {
            for (String line : ProtectionChat.summary(data)) player.sendMessage(line);
        }
        return show || compact || player.getListeningPluginChannels().contains(CHANNEL);
    }

    private void detailedText(Player player, JsonObject data) {
        player.sendMessage("§c【操作未执行】" + data.get("actionLabel").getAsString()
                + (data.get("reason").getAsString().startsWith("unknown_") ? "尚未确认权限；目标 " : "被保护规则拒绝；目标 ") + data.get("world").getAsString()
                + " (" + data.get("x") + "," + data.get("y") + "," + data.get("z") + ")。"
                + (data.has("owner") ? "归属：" + data.get("owner").getAsString() + "。" : ""));
        if (data.has("globalProtection")) player.sendMessage("§e【保护范围】" + data.get("world").getAsString() + " 全世界权限限制；没有可跨出的局部坐标边界。");
        if (data.has("areas")) for (var entry : data.getAsJsonArray("areas")) {
            JsonObject area = entry.getAsJsonObject(); var min = area.getAsJsonArray("min"); var max = area.getAsJsonArray("max");
            player.sendMessage("§e【保护范围】" + area.get("name").getAsString() + "：" + area.get("world").getAsString()
                    + " (" + min.get(0) + "," + min.get(1) + "," + min.get(2) + ") 至 (" + max.get(0) + "," + max.get(1) + "," + max.get(2) + ")，含边界。"
                    + (area.get("envelopeOnly").getAsBoolean() ? "这是外包范围，具体按原建筑方块/净空或区域形状保护。" : ""));
        }
        player.sendMessage("§a【正确做法】" + data.get("nextAction").getAsString());
    }

    void denied(Player player, String action, Location at, String reason, ProtectionArea... forced) {
        refusal(player, action, at, reason, null, forced);
    }

    private void refusal(Player player, String action, Location at, String reason, String observedEvent, ProtectionArea... forced) {
        JsonObject data = new JsonObject(); data.addProperty("schemaVersion", 1); data.addProperty("kind", "building");
        data.addProperty("action", action); data.addProperty("status", "deny"); data.addProperty("allowed", false); data.addProperty("reason", reason);
        data.addProperty("world", at.getWorld().getKey().toString());
        data.addProperty("x", at.getBlockX()); data.addProperty("y", at.getBlockY()); data.addProperty("z", at.getBlockZ());
        if (observedEvent != null) data.addProperty("eventType", observedEvent);
        if (reason.equals("event_cancelled")) {
            data.addProperty("policyKnown", false);
            data.addProperty("actionLabel", actionLabel(action));
            data.addProperty("retrySameAction", false);
            data.addProperty("nextAction","本次操作被取消，原因未确认。仅停止这一格，不据此判断整片区域。");
        } else {
            plugin.lands().fields(data, at);
            enrich(player, data, at, forced);
        }
        if (!explain(player, data)) return;
        send(player, data); chatReceipt(player, "MC_PROTECTION", data);
    }

    // Observe the real outcome only. A generic cancellation is not evidence
    // of WorldGuard policy, nor of any persistent exclusion zone.
    private void cancelled(Player p, String action, Block b, String type) {
        Location at = b.getLocation();
        // Even a repeated attempt with a rate-limited chat notice needs its own correction.
        var policy = plugin.dungeonBuildPolicy();
        boolean arenaDig = "break".equals(action) && policy != null && DungeonBuildPolicy.fixedArena(policy.domain(at));
        if (arenaDig) digSync.remember(p, at);
        if (alreadyReported(p, noticeKey(action, at.getWorld().getKey().toString(), b.getX(), b.getY(), b.getZ()))) return;
        boolean mutation = type.equals("BlockBreakEvent") || type.equals("BlockPlaceEvent");
        if (mutation) {
            var facility = structures.lookup(p, action, at);
            if (facility != null && facility.box() != null) {
                refusal(p, action, at, facility.reason(), type, facility.box().area(at));
                return;
            }
        }
        // Another guard may have cancelled at an earlier priority. Report our own
        // rule only when the same cell is independently covered for this player.
        if (arenaDig) {
            String reason = policy.denial(p, action, at);
            if (reason != null) {
                refusal(p, action, at, reason, type);
                return;
            }
        }
        boolean deniedByRegion = false;
        try { deniedByRegion = !plugin.lands().stateAllows(p, action, at); }
        catch (RuntimeException | LinkageError unavailable) { /* report only the actual cancellation */ }
        if (deniedByRegion) refusal(p, action, at, "worldguard", type);
        else if ((mutation || type.equals("BlockDamageEvent")) && (machine(p, false) || p.getListeningPluginChannels().contains(CHANNEL)))
            refusal(p, action, at, "event_cancelled", type);
    }
    @EventHandler(priority = EventPriority.MONITOR) public void onDamage(BlockDamageEvent e) { if (e.isCancelled()) cancelled(e.getPlayer(), "break", e.getBlock(),"BlockDamageEvent"); }
    @EventHandler(priority = EventPriority.MONITOR) public void onBreak(BlockBreakEvent e) { if (e.isCancelled()) cancelled(e.getPlayer(), "break", e.getBlock(),"BlockBreakEvent"); }
    @EventHandler(priority = EventPriority.MONITOR) public void onPlace(BlockPlaceEvent e) { if (e.isCancelled()) cancelled(e.getPlayer(), "place", e.getBlock(),"BlockPlaceEvent"); }
    @EventHandler(priority = EventPriority.MONITOR) public void onUse(PlayerInteractEvent e) {
        if (e.getClickedBlock() == null || e.useInteractedBlock() != org.bukkit.event.Event.Result.DENY) return;
        if (e.getAction() == org.bukkit.event.block.Action.LEFT_CLICK_BLOCK)
            cancelled(e.getPlayer(), "break", e.getClickedBlock(), "PlayerInteractEvent");
        if (e.getAction() == org.bukkit.event.block.Action.RIGHT_CLICK_BLOCK && !isReadOnlyCampGuide(e,e.getClickedBlock()))
            cancelled(e.getPlayer(), plugin.guildStorage().physicalContainer(e.getClickedBlock()) ? "container" : "use",
                    e.getClickedBlock(), "PlayerInteractEvent");
    }

    // The guide plugin owns the private screen. The physical interaction stays cancelled.
    static boolean isReadOnlyCampGuide(PlayerInteractEvent e, Block block) {
        if (e.getAction() != org.bukkit.event.block.Action.RIGHT_CLICK_BLOCK
                || e.getHand() != EquipmentSlot.HAND || e.getPlayer().isSneaking()
                || block.getType() != Material.LECTERN
                || block.getX() != -1101 || block.getY() != 65 || block.getZ() != -601
                || !block.getWorld().getKey().equals(NamespacedKey.minecraft("overworld"))
                || !Bukkit.getPluginManager().isPluginEnabled("QiandengGuideLectern")
                || !(block.getState() instanceof Lectern desk)) return false;
        var book = desk.getInventory().getItem(0);
        return book != null && book.getType() == Material.WRITTEN_BOOK && book.getAmount() == 1
                && book.getItemMeta() instanceof BookMeta meta && meta.hasTitle() && meta.hasAuthor()
                && "千灯纪新手指引".equals(ChatColor.stripColor(meta.getTitle()))
                && "千灯纪".equals(ChatColor.stripColor(meta.getAuthor()));
    }

    JsonObject observe(Player player,String action,int x,int y,int z) {
        return evaluate(player, action, x, y, z, null);
    }
    private String inspect(Player player,String action,int x,int y,int z,String crop) {
        if (y < player.getWorld().getMinHeight() || y >= player.getWorld().getMaxHeight())
            return "unknown_invalid_y";
        Location eye = player.getEyeLocation();
        double dx = x + .5 - eye.getX(), dy = y + .5 - eye.getY(), dz = z + .5 - eye.getZ();
        if (dx * dx + dy * dy + dz * dz > MAX_DISTANCE * MAX_DISTANCE)
            return "unknown_out_of_range";
        if (!player.getWorld().isChunkLoaded(x >> 4, z >> 4)) return "unknown_unloaded_chunk";
        Block block = player.getWorld().getBlockAt(x, y, z);
        var facility = structures.lookup(player, action, block.getLocation());
        if (facility != null) return facility.reason();
        if (crop != null) {
            String denial = plugin.publicFarm().denial(player, block, crop, block.getType());
            if (denial != null) return denial;
        }
        HousingPolicy housing = plugin.housing();
        if (housing != null) {
            String denial = housing.denial(player, action, block.getLocation(), crop != null);
            if (denial != null) return denial;
        }
        if (action.equals("break") && PublicFarm.immature(block)) return "crop_immature";
        if (BlockAccessRules.blockAction(action) && plugin.dungeonBuildPolicy() != null) {
            String reason = plugin.dungeonBuildPolicy().denial(player, action, block.getLocation());
            if (reason != null) return reason;
        }
        if (BlockAccessRules.blockAction(action) && plugin.bypassBlockProtection(player, block.getLocation())) return null;
        if (plugin.lands().access() != null) {
            if (action.equals("use") && plugin.lands().access().isBoard(block)) return null;
            if (!action.equals("use") && !action.equals("container") && plugin.lands().access().protectsBoard(block)) return "land_notice_board";
        }
        if (!plugin.lands().allows(player, action, block.getLocation()))
            return plugin.guildHall().containsProperty(block.getLocation()) ? "guild_owner_only" : "land_permission_denied";
        if (action.equals("container")) {
            if (!plugin.guildStorage().physicalContainer(block)) return "unknown_not_container";
            if (plugin.guildStorage().deniesContainer(player, block)) return "guild_owner_only";
            if (plugin.lands().deniesContainer(player, block)) return "land_permission_denied";
            if (plugin.dungeonBuildPolicy() != null) {
                String denial = plugin.dungeonBuildPolicy().denial(player, action, block.getLocation());
                if (denial != null) return denial;
            }
            try {
                if (!plugin.lands().stateAllows(player, "container", block.getLocation())) return "worldguard";
            } catch (RuntimeException | LinkageError unavailable) { return "unknown_worldguard"; }
            return null;
        }
        if (action.equals("use")) {
            try {
                if (!plugin.lands().stateAllows(player, "use", block.getLocation())) return "worldguard";
            } catch (RuntimeException | LinkageError unavailable) { return "unknown_worldguard"; }
            return null;
        }
        if (plugin.guildStorage().deniesEdit(player, block)) return "guild_owner_only";
        if (plugin.villageProtection().deniesEdit(player, block)) return "village_structure";
        if (plugin.guildHall().deniesEdit(player, block)) return "guild_hall";
        if (plugin.lifeBuildings().deniesEdit(block)) return "life_guild_building";
        if (action.equals("break") ? plugin.trialRoad().deniesBreak(block)
                : plugin.trialRoad().deniesPlace(block)) return "trial_road";
        if (plugin.deniesArenaEdit(block)) return "arena";
        if (plugin.pvpProtectionArea(block.getLocation()) != null) return "pvp_arena";
        if (!plugin.editableDungeon(player, block.getLocation()) && plugin.generatedStructures() != null
                && (crop == null ? plugin.generatedStructures().deniesEdit(block)
                        : plugin.generatedStructures().deniesPlant(block, block.getType(), Material.valueOf(crop.toUpperCase(java.util.Locale.ROOT)))))
            return plugin.generatedStructures().reason(block.getLocation());
        try {
            boolean allowed = plugin.lands().stateAllows(player, action, block.getLocation());
            if (!allowed) return "worldguard";
        } catch (RuntimeException | LinkageError unavailable) {
            plugin.getLogger().warning("Protection query unavailable: " + unavailable);
            return "unknown_worldguard";
        }
        return null;
    }
}
