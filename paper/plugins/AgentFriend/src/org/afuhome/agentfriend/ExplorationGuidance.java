package org.afuhome.agentfriend;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashSet;
import java.util.List;

/** Short, read-only instructions derived from frozen rules and real survey evidence.
 * Public coordinates are hints, never arrival evidence or a verified safe entrance. */
final class ExplorationGuidance {
    record PublicEntry(java.util.UUID worldUid, int fromX, int fromY, int fromZ, int x, int y, int z) {
        boolean matches(java.util.UUID world, double px, double py, double pz) {
            return worldUid.equals(world) && px == fromX + .5 && py == fromY && pz == fromZ + .5;
        }
    }
    record Landmark(String id, String name, String world, int x, int z, String structureKey, String verifiedAt, PublicEntry entry) {
        Landmark(String id, String name, String world, int x, int z, String structureKey, String verifiedAt) {
            this(id, name, world, x, z, structureKey, verifiedAt, null);
        }
        JsonObject json() {
            JsonObject j = new JsonObject();
            j.addProperty("id", id); j.addProperty("name", name); j.addProperty("world", world);
            j.addProperty("x", x); j.addProperty("z", z); j.addProperty("structureKey", structureKey);
            j.addProperty("verifiedAt", verifiedAt); j.addProperty("entranceVerified", false);
            j.addProperty("precision", "horizontal_structure_reference"); return j;
        }
    }
    private ExplorationGuidance() { }

    // Same bounded schema as the Goddess's hot-read public catalog. No world scan,
    // locate, chunk loading, file watching or per-tick disk reads.
    static List<Landmark> load(Path file) throws IOException {
        if (!Files.exists(file)) return List.of();
        if (Files.size(file) > 16384) throw new IllegalArgumentException("landmark catalog exceeds 16 KiB");
        byte[] bytes;
        try (var stream = Files.newInputStream(file)) { bytes = stream.readNBytes(16385); }
        if (bytes.length > 16384) throw new IllegalArgumentException("landmark catalog exceeds 16 KiB");
        JsonObject raw = JsonParser.parseString(new String(bytes, java.nio.charset.StandardCharsets.UTF_8)).getAsJsonObject();
        if (raw.get("schemaVersion").getAsInt() != 1
                || !raw.get("source").getAsString().equals("formal_anvil_structure_and_block_records"))
            throw new IllegalArgumentException("landmark schema/source");
        String verified = raw.get("verifiedAt").getAsString(); Instant.parse(verified);
        JsonArray rows = raw.getAsJsonArray("places");
        if (rows.size() > 48) throw new IllegalArgumentException("max 48 landmarks");
        List<Landmark> result = new ArrayList<>(); HashSet<String> ids = new HashSet<>();
        for (var value : rows) {
            JsonObject p = value.getAsJsonObject(); String id = p.get("id").getAsString(), name = p.get("name").getAsString();
            String world = p.get("world").getAsString(), key = p.get("structureKey").getAsString();
            if (!id.matches("[a-z0-9_-]{1,64}") || !ids.add(id) || name.isBlank() || name.length() > 40
                    || name.chars().anyMatch(c -> c < 32 || c == 127 || c == '§')
                    || !world.matches("[a-z0-9_.-]+:[a-z0-9_./-]+") || !key.matches("[a-z0-9_.-]+:[a-z0-9_./-]+")
                    || !p.get("precision").getAsString().equals("horizontal_structure_reference")
                    || !p.get("entranceVerified").isJsonPrimitive()
                    || !p.get("entranceVerified").getAsJsonPrimitive().isBoolean()
                    || p.get("entranceVerified").getAsBoolean() || p.has("y"))
                throw new IllegalArgumentException("invalid horizontal landmark");
            int x = coordinate(p, "x"), z = coordinate(p, "z");
            PublicEntry entry = null;
            if (p.has("publicEntry")) {
                JsonObject e = p.getAsJsonObject("publicEntry");
                entry = new PublicEntry(java.util.UUID.fromString(e.get("worldUid").getAsString()),
                        coordinate(e,"fromX"), coordinate(e,"fromY"), coordinate(e,"fromZ"),
                        coordinate(e,"x"), coordinate(e,"y"), coordinate(e,"z"));
                if (!id.equals("nether_fortress") || !world.equals("minecraft:the_nether") || !key.equals("minecraft:fortress")
                        || Math.hypot(entry.fromX - x, entry.fromZ - z) > 32 || Math.hypot(entry.x - x, entry.z - z) > 32
                        || entry.y < 1 || entry.y > 125 || entry.fromY < 1 || entry.fromY > 125)
                    throw new IllegalArgumentException("invalid fortress public entry");
            }
            result.add(new Landmark(id, name, world, x, z, key, verified, entry));
        }
        return List.copyOf(result);
    }
    private static int coordinate(JsonObject p, String key) {
        var value = p.get(key);
        if (!value.isJsonPrimitive() || !value.getAsJsonPrimitive().isNumber()) throw new IllegalArgumentException("landmark coordinate");
        double n = value.getAsDouble();
        if (!Double.isFinite(n) || n != Math.rint(n) || Math.abs(n) >= 29999000) throw new IllegalArgumentException("landmark coordinate");
        return (int) n;
    }
    static JsonObject guide(ExplorationObjectives.Target target, int count, JsonObject navigation,
            JsonObject evidence, String reason, List<Landmark> places, int x, int z) {
        JsonObject out = new JsonObject(); JsonArray missing = new JsonArray();
        out.addProperty("readOnly", true); out.addProperty("observedAt", System.currentTimeMillis());
        out.add("missingConditions", missing);
        boolean ready = flag(evidence, "ready"), matches = flag(navigation, "dimensionMatches");
        out.addProperty("ready", ready); out.addProperty("targetMatch", flag(evidence, "validCurrentTarget"));
        String check = text(evidence, "structureCheck");
        if (target.goal() == GuildManager.Goal.STRUCTURE) {
            if (check.equals("above_passage") || check.equals("below_passage")) {
                Landmark place = nearest(target, navigation, places, x, z);
                if (place == null || !place.id.equals("nether_fortress") || target.area() != null
                        || !place.world.equals(text(navigation, "currentDimension"))
                        || Math.hypot((double)place.x - x, (double)place.z - z) > 32) check = "outside_piece";
            }
            JsonObject status = new JsonObject();
            status.addProperty("state", ready ? "complete" : !matches ? "wrong_dimension"
                    : !check.isEmpty() ? check : reason.isBlank() ? "not_checked" : reason);
            for (String field : List.of("sample", "cellVisited", "zoneVisited", "lastCredit", "lastCreditedAt",
                    "distinctZones", "distinctSections", "distance", "movingSeconds"))
                if (evidence.has(field)) status.add(field, evidence.get(field));
            status.addProperty("zonesRemaining", Math.max(0, count - (int)number(evidence, "distinctZones")));
            status.addProperty("sectionsRemaining", Math.max(0, target.minParts() - (int)number(evidence, "distinctSections")));
            out.add("surveyCheck", status);
        }
        out.addProperty("nextCommand", ready ? "/mycli guild claim" : "/mycli guild status");
        String route = target.goal() == GuildManager.Goal.STRUCTURE && target.keys().contains("minecraft:jungle_pyramid")
                ? "丛林神庙不要求指定入口打卡。沿建筑现有楼梯走查主层、上层和地下机关室；地下室以下的天然矿洞不计入，不要继续向下挖。" : "";
        if (!route.isEmpty()) { out.addProperty("requiresSpecificEntrance", false); out.addProperty("routeHint", route); }
        // Completed surveys survive the return journey; a new world must not undo them.
        if (ready) return phase(out, "ready_to_submit", "本阶段探索已完成。", "用 /mycli guild claim 交付；多阶段委托会继续下一阶段。");
        if (!matches) {
            missing.add("返回" + target.dimensionLabel());
            return phase(out, "return_to_required_dimension", "当前维度不符合本阶段要求。",
                    "先经已知门户或本人地点回" + target.dimensionLabel() + "；中转坐标不是探索目标。");
        }
        if (reason.equals("outside_survey_target")) return phase(out, "resume_survival", "当前状态不能记录探索。", "存活后以生存模式落地步行，已有进度保留。");
        if (reason.equals("current_chunk_unloaded")) return phase(out, "wait_for_terrain", "脚下区块或现场数据尚未就绪。", "先等现场加载；持续不恢复请联系服主，不连续重复交付。");
        if (target.area() != null) {
            out.add("area", target.area().json());
            if (reason.equals("outside_survey_area") || navigation.has("areaMatches") && !flag(navigation, "areaMatches")) {
                missing.add("进入本阶段的" + target.area().conditions());
                return phase(out, "travel_to_stage_area", "先到本阶段调查范围，其他地点的行走不计入。",
                        "按本阶段路线前往" + target.area().conditions() + "；沿现有道路或台阶通行，不在村里另挖竖井。抵达后以生存模式步行走查。");
            }
        }
        if (check.equals("structure_index_limit") || check.equals("structure_start_unloaded")) {
            boolean limited = check.equals("structure_index_limit");
            return phase(out, "wait_for_terrain", limited ? "这座建筑的结构记录超出安全上限。" : "原建筑的起始区块暂未加载。",
                    limited ? "保留委托和进度，先做其他活动并反馈服主，不要重复传送或交付。"
                            : "沿可通行的原路向建筑中心靠近，等待区块就绪。不要竖挖或重复交付。");
        }
        boolean started = number(evidence, "distinctZones") > 0 || !text(evidence, "structureInstance").isEmpty();
        if (target.goal() == GuildManager.Goal.STRUCTURE && !flag(evidence, "validCurrentTarget")) {
            if (started) {
                JsonObject last = evidence.has("lastSurveyPosition") && evidence.get("lastSurveyPosition").isJsonObject() ? evidence.getAsJsonObject("lastSurveyPosition") : new JsonObject();
                if (last.has("world") && last.has("x") && last.has("z")) out.add("resumePosition", last.deepCopy());
                missing.add("回到原先记录的同一座遗迹内部");
                return phase(out, "resume_same_structure", "已有走查证据保留，目前不在原遗迹的有效区域。", "回到上次记录地点，进入原遗迹的通道继续走查；不要换一座凑数，也不必放弃重接。" + route);
            }
            missing.add("进入任务指定的天然结构内部");
            Landmark hint = nearest(target, navigation, places, x, z);
            out.addProperty("reason", hint == null ? "TARGET_LOCATION_UNKNOWN" : "TARGET_NOT_ENTERED");
            String next = "本服公开线索暂未核实这个目标的位置；这不是已找到的任务地点。" + discovery(target)
                    + " 保留本单和已有进度，不在无依据处反复竖挖或交付。";
            if (hint != null) {
                JsonObject landmark = hint.json(); int distance = (int) Math.ceil(Math.hypot((double)hint.x - x, (double)hint.z - z));
                landmark.addProperty("horizontalDistance", distance); out.add("landmark", landmark);
                if (distance <= 32 && hint.id.equals("nether_fortress") && hint.structureKey.equals("minecraft:fortress")
                        && hint.world.equals(text(navigation, "currentDimension")) && target.area() == null) {
                    out.addProperty("atReference", true);
                    out.addProperty("reason", "REFERENCE_REACHED_OUTSIDE_PASSAGE");
                    String where = switch (check) {
                        case "above_passage" -> "你在回廊上方。";
                        case "below_passage" -> "你在回廊下方。";
                        default -> "脚下还不在要塞通路内。";
                    };
                    return phase(out, "find_entrance", "已到要塞参考点附近。" + where,
                            "沿现有楼梯或侧向桥廊寻找入口，不要沿坐标竖挖。走进回廊后再查进度，原地重复传送不计分。");
                }
                if (target.keys().contains("minecraft:ancient_city") && distance > 2048) {
                    out.addProperty("optionalExpedition", true);
                    out.addProperty("nearbyTask", "tm_local_mine_journal");
                    out.addProperty("nextCommand", "/mycli tasks info tm_local_mine_journal");
                    return phase(out, "plan_optional_expedition", "古城是高阶可选远征，不是新手必须完成的短途任务。",
                            "已知古城参考点离当前约" + distance + "格，入口和安全路线尚未核实。可以先暂存本单（/mycli tasks pause；若有考试先查 guild exam status），改做附近的矿路手记；原阶段和走查记录保留。准备充分后 tasks resume 再远征，不在当前村庄盲目下挖。");
                }
                next = "前往" + target.dimensionLabel() + " X=" + hint.x + "、Z=" + hint.z + " 的" + hint.name
                        + "（直线约" + distance + "格）；这是建筑参考位置，入口与安全路线未验证。先在地表辨认洞口或侧向通道，不沿坐标竖挖。"
                        + (target.keys().contains("minecraft:ancient_city") ? "古城在地下；抵达结构内再潜行走查，不要求召唤或击杀监守者。" : "抵达后找实际入口，再查任务状态确认结构匹配。");
            }
            return phase(out, "find_target", "还未记录到目标内部探索；到同名群系、相同高度或结构边界外都不算。", next + route);
        }
        if (target.goal() == GuildManager.Goal.RETURN) return phase(out, "confirm_return", "已回目标维度，等待服务器记录。", "稍后 /mycli guild status 查询；状态就绪后只交付一次。");
        if (reason.equals("outside_survey_biome")) {
            missing.add("进入指定群系 " + String.join(" 或 ", target.keys()));
            out.addProperty("reason", "TARGET_BIOME_NOT_ENTERED");
            return phase(out, "find_target_biome", "当前位置不是本阶段要求的群系，旧进度保留。",
                    "本指引暂未登记该群系坐标。先沿" + target.dimensionLabel() + "的可通行地形寻找 " + String.join(" 或 ", target.keys())
                    + "，跨过群系边界后 /mycli guild status 核对是否匹配，再调查新区域；不靠相似外观认定，不在原地等计数或反复交付。");
        }
        deficit(missing, "不同分区", number(evidence, "distinctZones"), count, "个");
        deficit(missing, "有效行进", number(evidence, "distance"), target.minDistance(), "格");
        deficit(missing, "有效行进时间", number(evidence, "movingSeconds"), target.minSeconds(), "秒");
        deficit(missing, "内部区段", number(evidence, "distinctSections"), target.minParts(), "段");
        deficit(missing, "群系", evidence.has("biomes") ? evidence.getAsJsonArray("biomes").size() : 0, target.minBiomes(), "种");
        deficit(missing, "上下高差", number(evidence, "heightSpan"), target.minHeightSpan(), "格");
        String next = number(evidence, "heightSpan") < target.minHeightSpan()
                ? "沿可通行的上下通道探索不同高度，再走未经过的区域；不要只在同一层绕圈。"
                : "步行进入尚未走过的区域；站着等、重复原路和传送位移不补足行进证据。";
        if (target.goal() == GuildManager.Goal.STRUCTURE) next += "分区是同一座建筑内的" + target.zoneSize() + "格空间网格，不是多座建筑或固定打卡方块。";
        String summary = "正在记录实际探索；只需补齐下列缺项。";
        if (check.equals("inside_piece")) {
            summary = flag(evidence,"zoneVisited") ? "已在有效通路，这个分区已记录。"
                    : "已在有效通路，向前步行可记录新分区。";
            if ("new_zone".equals(text(evidence,"sample"))) summary = "刚记录了一个新分区。";
        }
        return phase(out, "survey", summary, next + route);
    }
    // Chat-only clients receive the flat MC_MARKET_STATUS envelope, without the plugin channel.
    static void compactSurvey(JsonObject notice, JsonObject data, JsonObject guide) {
        for (String key : List.of("runId", "step", "observedAt"))
            if (data.has(key)) notice.add(key, data.get(key));
        JsonObject full = guide.getAsJsonObject("surveyCheck"), check = new JsonObject();
        for (String key : List.of("state", "worldKey", "feetY", "sample", "cellVisited", "zoneVisited",
                "lastCredit", "lastCreditedAt", "distinctZones", "zonesRemaining", "sectionsRemaining"))
            if (full.has(key)) check.add(key, full.get(key));
        notice.add("surveyCheck", check);
        if (guide.has("entryWaypoint")) notice.add("entryWaypoint", guide.get("entryWaypoint"));
    }

    /** A public warp verified against this loaded start. Arrival still uses the normal travel gates. */
    static void publicPassage(JsonObject guide, int x, int y, int z) {
        JsonObject point = new JsonObject();
        point.addProperty("id", "nether_fortress");
        point.addProperty("worldKey", guide.getAsJsonObject("landmark").get("world").getAsString());
        point.addProperty("x", x); point.addProperty("y", y); point.addProperty("z", z);
        point.addProperty("structureVerified", true);
        point.addProperty("command", "/mycli goto nether_fortress");
        guide.add("entryWaypoint", point);
        guide.addProperty("nextAction", "用罗盘选「下界炎魔堡垒」前往桥廊入口（站立高度 Y=" + y
                + "，落点由传送时检查）。切勿竖挖。抵达后步行穿过不同通路，传送本身不计分。");
    }
    private static String discovery(ExplorationObjectives.Target t) {
        if (t.keys().contains("minecraft:mansion")) return "可向制图师购买林地探险家地图，先核对原图目标，再规划行程。";
        if (t.keys().contains("minecraft:monument")) return "可向制图师购买海洋探险家地图，先核对原图目标，并准备水下呼吸。";
        if (t.keys().contains("minecraft:stronghold")) return "可从安全地表使用末影之眼定位，保留回程点，再沿自然洞口寻找内部通道。";
        if (t.keys().contains("minecraft:end_city")) return "需在末地外岛寻找真实城楼；中央主岛和普通末地石不是目标。";
        return "先收集探险地图、已有探险记录或核实过的地形线索；暂时找不到可先做其他独立活动。";
    }
    private static Landmark nearest(ExplorationObjectives.Target t, JsonObject nav, List<Landmark> places, int x, int z) {
        String world = text(nav, "requiredDimension");
        return places.stream().filter(p -> p.world.equals(world) && t.keys().contains(p.structureKey))
                .min(Comparator.comparingDouble(p -> Math.hypot((double)p.x - x, (double)p.z - z))).orElse(null);
    }
    private static JsonObject phase(JsonObject out, String phase, String summary, String next) {
        out.addProperty("phase", phase); out.addProperty("summary", summary); out.addProperty("nextAction", next); return out;
    }
    private static void deficit(JsonArray out, String label, double current, int required, String unit) {
        if (current < required) out.add(label + "还缺" + (int)Math.ceil(required - current) + unit + "（" + current + "/" + required + "）");
    }
    private static boolean flag(JsonObject obj, String name) { return obj.has(name) && obj.get(name).getAsBoolean(); }
    private static String text(JsonObject obj, String name) { return obj.has(name) ? obj.get(name).getAsString() : ""; }
    private static double number(JsonObject obj, String name) { return obj.has(name) ? obj.get(name).getAsDouble() : 0; }
}
