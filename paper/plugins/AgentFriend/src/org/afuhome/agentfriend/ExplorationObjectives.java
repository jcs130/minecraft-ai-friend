package org.afuhome.agentfriend;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import net.minecraft.world.level.ChunkPos;
import net.minecraft.world.level.chunk.LevelChunk;
import net.minecraft.world.level.levelgen.structure.BoundingBox;
import net.minecraft.world.level.levelgen.structure.StructurePiece;
import net.minecraft.world.level.levelgen.structure.StructureStart;
import net.minecraft.world.level.levelgen.structure.structures.JungleTemplePiece;
import org.bukkit.GameMode;
import org.bukkit.Location;
import org.bukkit.NamespacedKey;
import org.bukkit.Registry;
import org.bukkit.World;
import org.bukkit.configuration.ConfigurationSection;
import org.bukkit.craftbukkit.CraftWorld;
import org.bukkit.craftbukkit.generator.structure.CraftStructure;
import org.bukkit.entity.Player;
import org.bukkit.generator.structure.Structure;

/** Bounded, loaded-chunk-only survey evidence. No locate calls or world generation. */
final class ExplorationObjectives {
    static final Set<GuildManager.Goal> GOALS = Set.of(GuildManager.Goal.DIMENSION,
            GuildManager.Goal.STRUCTURE, GuildManager.Goal.BIOME, GuildManager.Goal.RETURN);
    record Target(GuildManager.Goal goal, String dimension, List<String> keys, int zoneSize,
            int minDistance, int minSeconds, int minParts, int minBiomes, int minHeightSpan, SurveyArea area) {
        // Keep the deployed constructor for maps, exams and old frozen tasks.
        Target(GuildManager.Goal goal, String dimension, List<String> keys, int zoneSize,
                int minDistance, int minSeconds, int minParts, int minBiomes, int minHeightSpan) {
            this(goal, dimension, keys, zoneSize, minDistance, minSeconds, minParts, minBiomes, minHeightSpan, null);
        }
        String dimensionLabel() { return switch(dimension) { case "nether" -> "下界"; case "end" -> "末地"; default -> "主世界"; }; }
        JsonObject navigation(Location at) {
            JsonObject j=new JsonObject();String required="minecraft:"+switch(dimension){case "nether"->"the_nether";case "end"->"the_end";default->"overworld";};
            boolean matches=dimension.equals(ExplorationObjectives.dimension(at.getWorld()));
            j.addProperty("requiredDimension",required);j.addProperty("requiredDimensionLabel",dimensionLabel());
            j.addProperty("currentDimension",at.getWorld().getKey().toString());j.addProperty("currentWorldUuid",at.getWorld().getUID().toString());
            j.addProperty("dimensionMatches",matches);j.addProperty("reason",matches?"dimension_matches":"wrong_dimension");
            JsonArray structures=new JsonArray(),biomes=new JsonArray();
            for(String key:keys)if(goal==GuildManager.Goal.STRUCTURE)structures.add(key);else if(goal==GuildManager.Goal.BIOME)biomes.add(key);
            j.add("requiredStructureKeys",structures);j.add("requiredBiomeKeys",biomes);
            j.addProperty("nextAction",!matches?"return_to_required_dimension":goal==GuildManager.Goal.STRUCTURE?"check_structure_type_then_survey":goal==GuildManager.Goal.RETURN?"verify_return":"continue_survey");
            j.addProperty("structureMatchStatus","not_checked"); // A matching dimension alone never proves arrival at a structure.
            if (area != null) { j.add("area", area.json()); j.addProperty("areaMatches", area.contains(at.getWorld().getName(), at.getX(), at.getY(), at.getZ())); }
            return j;
        }
        JsonObject json() {
            JsonObject j = new JsonObject(); j.addProperty("dimension", dimension);
            JsonArray a = new JsonArray(); keys.forEach(a::add); j.add("keys", a);
            j.addProperty("zoneSize", zoneSize); j.addProperty("minDistance", minDistance);
            j.addProperty("minMovingSeconds", minSeconds); j.addProperty("minSections", minParts);
            j.addProperty("minBiomes", minBiomes); j.addProperty("minHeightSpan", minHeightSpan);
            if (area != null) j.add("area", area.json()); return j;
        }
        String conditions(int count) {
            if (goal == GuildManager.Goal.RETURN) return "返回" + dimensionLabel() + (area == null ? "，服务器核查当前维度" : "的" + area.conditions() + "，服务器核查本人实际位置");
            return dimensionLabel() + (area == null ? "" : " / " + area.conditions()) + (keys.isEmpty() ? "" : " / " + String.join(" 或 ", keys))
                    + "；走查 " + count + " 个不同的 " + zoneSize + " 格分区，行进至少" + minDistance
                    + " 格、有效行进至少" + minSeconds + " 秒"
                    + (minParts > 0 ? "；内部区段至少" + minParts : "")
                    + (minBiomes > 1 ? "；群系至少" + minBiomes + "种" : "")
                    + (minHeightSpan > 0 ? "；上下高差至少" + minHeightSpan + "格" : "")
                    + (goal == GuildManager.Goal.STRUCTURE ? "。分区是同一座建筑内的空间网格，不是多座遗迹或固定打卡点" : "")
                    + "。原地等待、重复原路和传送位移不增加探索证据。";
        }
    }
    static Target parse(GuildManager.Goal goal, ConfigurationSection row, int count) {
        if (!GOALS.contains(goal)) return null;
        String dimension = row.getString("dimension", "").toLowerCase(Locale.ROOT);
        if (!Set.of("overworld", "nether", "end").contains(dimension)) throw new IllegalArgumentException("exploration dimension");
        List<String> keys = new ArrayList<>();
        String field = goal == GuildManager.Goal.STRUCTURE ? "structure" : "biome";
        if (goal == GuildManager.Goal.STRUCTURE || goal == GuildManager.Goal.BIOME) {
            List<String> input = row.isList(field + "s") ? row.getStringList(field + "s") : List.of(row.getString(field, ""));
            if (input.isEmpty() || input.size() > 8) throw new IllegalArgumentException("exploration keys (1..8)");
            for (String raw : input) {
                NamespacedKey key = NamespacedKey.fromString(raw);
                if (key == null || (goal == GuildManager.Goal.STRUCTURE
                        ? Registry.STRUCTURE.get(key) == null : !WorldBiomes.registered(key.toString())))
                    throw new IllegalArgumentException("unknown " + field + " " + raw);
                if (!keys.contains(key.toString())) keys.add(key.toString());
            }
        }
        int size = row.getInt("zone-size", goal == GuildManager.Goal.STRUCTURE ? 4 : 16);
        int distance = row.getInt("min-distance", goal == GuildManager.Goal.STRUCTURE ? 24 : 128);
        int seconds = row.getInt("min-seconds", goal == GuildManager.Goal.STRUCTURE ? 15 : 30);
        int parts = row.getInt("min-sections", goal == GuildManager.Goal.STRUCTURE ? 1 : 0);
        int biomes = row.getInt("min-biomes", 1);
        int height = row.getInt("min-height-span", 0);
        SurveyArea area = SurveyArea.parse(row);
        if (goal == GuildManager.Goal.RETURN) {
            if (count != 1) throw new IllegalArgumentException("return target must be 1");
            return new Target(goal, dimension, List.of(), 0, 0, 0, 0, 0, 0, area);
        }
        if (count < 2 || count > 128 || size < 4 || size > 64 || distance < 8 || distance > 8192
                || seconds < 5 || seconds > 900 || height < 0 || height > 128 || parts < 0 || parts > 32 || biomes < 1 || biomes > 16
                || goal != GuildManager.Goal.STRUCTURE && parts != 0 || goal == GuildManager.Goal.STRUCTURE && parts < 1
                || goal == GuildManager.Goal.BIOME && biomes > keys.size())
            throw new IllegalArgumentException("exploration needs distinct zones, distance and moving time");
        if (area != null && height > area.maxY() - area.minY()) throw new IllegalArgumentException("survey height exceeds local area");
        return new Target(goal, dimension, List.copyOf(keys), size, distance, seconds, parts, biomes, height, area);
    }
    private static String dimension(World world) {
        return switch (world.getEnvironment()) { case NETHER -> "nether"; case THE_END -> "end"; default -> "overworld"; };
    }
    private record Place(String instance, String key, List<String> parts, String bounds) { }
    /** Read-only capture context; unlike a completed survey, it checks the current location again. */
    static JsonObject photoPlace(Location at,Target target) {
        if(target.goal==GuildManager.Goal.RETURN||!target.dimension.equals(dimension(at.getWorld()))
                ||target.area!=null&&!target.area.contains(at.getWorld().getName(),at.getX(),at.getY(),at.getZ())
                ||!at.getWorld().isChunkLoaded(at.getBlockX()>>4,at.getBlockZ()>>4))return null;
        String biome=WorldBiomes.at(at);
        if(!BiomeBorder.known(biome))return null;
        if(target.goal==GuildManager.Goal.BIOME&&!target.keys.contains(biome))return null;
        Place place=target.goal==GuildManager.Goal.STRUCTURE?structure(at,target):null;
        if(target.goal==GuildManager.Goal.STRUCTURE&&place==null)return null;
        JsonObject out=new JsonObject();out.addProperty("biome",biome);out.addProperty("dimension",target.dimension);
        if(place!=null){out.addProperty("bounds",place.bounds);out.addProperty("structureInstance",place.instance);out.addProperty("structure",place.key);}
        return out;
    }
    record MapPlace(String instance, String key, String bounds) { }
    /** Identify only loaded natural structure metadata; a map icon is not a structure type. */
    static MapPlace mapPlace(Location at, int x, int z) {
        LevelChunk chunk = ((CraftWorld) at.getWorld()).getHandle().getChunkSource()
                .getChunkAtIfLoadedImmediately(at.getBlockX() >> 4, at.getBlockZ() >> 4);
        if (chunk == null) return null;
        Set<net.minecraft.world.level.levelgen.structure.Structure> types = new LinkedHashSet<>(chunk.getAllStarts().keySet());
        types.addAll(chunk.getAllReferences().keySet());
        if (types.size() > 32) return null;
        for (var type : types) {
            String key = CraftStructure.minecraftToBukkit(type).getKey().toString();
            Place place = structure(at, new Target(GuildManager.Goal.STRUCTURE, dimension(at.getWorld()),
                    List.of(key), 4, 8, 5, 1, 1, 0));
            if (place == null) continue;
            String[] halves = place.bounds.split(":");
            String[] min = halves[0].split(","), max = halves[1].split(",");
            if (x >= Integer.parseInt(min[0]) - 8 && x <= Integer.parseInt(max[0]) + 8
                    && z >= Integer.parseInt(min[2]) - 8 && z <= Integer.parseInt(max[2]) + 8)
                return new MapPlace(place.instance, place.key, place.bounds);
        }
        return null;
    }
    private record StructureCheck(Place place, String state) {}
    // Index only large starts. A weak key must never be retained by its value.
    private static final Map<StructureStart, SurveyStructureIndex> LARGE = new java.util.WeakHashMap<>();
    private static synchronized SurveyStructureIndex index(String key, StructureStart start) {
        SurveyStructureIndex known = LARGE.get(start);
        if (known != null) return known;
        if (LARGE.size() >= 16) {
            var oldest = LARGE.keySet().iterator();
            if (oldest.hasNext()) LARGE.remove(oldest.next());
        }
        var pieces = start.getPieces();
        var built = SurveyStructureIndex.build(pieces.size(), key.equals("minecraft:fortress"), i -> {
            var b = surveyPieceBounds(key, pieces.get(i));
            return new SurveyStructureIndex.Box(b.minX(), b.minY(), b.minZ(), b.maxX(), b.maxY(), b.maxZ());
        });
        LARGE.put(start, built);
        return built;
    }
    private static Place structure(Location at, Target target) { return inspect(at, target).place; }
    static boolean publicPassage(Location at, Target target, int referenceX, int referenceZ) {
        if (!at.getWorld().isChunkLoaded(at.getBlockX() >> 4, at.getBlockZ() >> 4)) return false;
        Place place = structure(at, target);
        long start = ChunkPos.asLong(referenceX >> 4, referenceZ >> 4);
        return place != null && place.instance.equals(at.getWorld().getUID() + ":" + place.key + ":" + start);
    }
    private static StructureCheck inspect(Location at, Target target) {
        var source = ((CraftWorld) at.getWorld()).getHandle().getChunkSource();
        int cx = at.getBlockX() >> 4, cz = at.getBlockZ() >> 4;
        LevelChunk current = source.getChunkAtIfLoadedImmediately(cx, cz);
        if (current == null) return new StructureCheck(null, "current_chunk_unloaded");
        String state = "structure_not_found";
        boolean missing = false, limited = false;
        for (String key : target.keys) {
            Structure type = Registry.STRUCTURE.get(NamespacedKey.fromString(key));
            if (type == null) continue;
            var nms = CraftStructure.bukkitToMinecraft(type);
            Set<Long> starts = new LinkedHashSet<>(); starts.add(ChunkPos.asLong(cx, cz));
            var references = current.getReferencesForStructure(nms);
            if (references.size() > 128) { limited = true; continue; }
            for (long packed : references) starts.add(packed);
            for (long packed : starts) {
                LevelChunk startChunk = source.getChunkAtIfLoadedImmediately(ChunkPos.getX(packed), ChunkPos.getZ(packed));
                if (startChunk == null) { missing = true; continue; } // Never load a remote start.
                StructureStart start = startChunk.getStartForStructure(nms);
                if (start == null || !start.isValid()) continue;
                List<String> parts;
                if (start.getPieces().size() > 4096) {
                    var hit = index(key, start).find(at.getBlockX(), at.getBlockY(), at.getBlockZ());
                    if (hit.state().equals("structure_index_limit")) { limited = true; continue; }
                    if (state.equals("structure_not_found") || state.equals("outside_piece")) state = hit.state();
                    parts = hit.parts();
                    if (parts.isEmpty()) continue;
                } else {
                    if (state.equals("structure_not_found")) state = "outside_piece";
                    if (!surveyStartBounds(key, start).isInside(at.getBlockX(), at.getBlockY(), at.getBlockZ())) continue;
                    parts = new ArrayList<>(); int ordinal = 0;
                    for (var piece : start.getPieces()) {
                        var bounds = surveyPieceBounds(key, piece);
                        if (bounds.isInside(at.getBlockX(), at.getBlockY(), at.getBlockZ())) parts.add(Integer.toString(ordinal));
                        ordinal++;
                    }
                    if (parts.isEmpty()) continue;
                }
                // BuriedTreasurePiece moves its one-block box down during terrain placement.
                // StructureStart may still cache its pre-placement height until a chunk reload.
                var box = surveyStartBounds(key, start);
                if (!box.isInside(at.getBlockX(), at.getBlockY(), at.getBlockZ())) continue;
                return new StructureCheck(new Place(at.getWorld().getUID() + ":" + key + ":" + packed, key, parts,
                        box.minX() + "," + box.minY() + "," + box.minZ() + ":" + box.maxX() + "," + box.maxY() + "," + box.maxZ()), "inside_piece");
            }
        }
        return new StructureCheck(null, limited ? "structure_index_limit" : missing && state.equals("structure_not_found")
                ? "structure_start_unloaded" : state);
    }
    static BoundingBox surveyStartBounds(String key, StructureStart start) {
        if (start.getPieces().size() == 1) {
            StructurePiece piece = start.getPieces().getFirst();
            if (key.equals("minecraft:buried_treasure")
                    || key.equals("minecraft:jungle_pyramid") && piece instanceof JungleTemplePiece)
                return surveyPieceBounds(key, piece);
        }
        return start.getBoundingBox();
    }
    static BoundingBox surveyPieceBounds(String key, StructurePiece piece) {
        BoundingBox box = piece.getBoundingBox();
        // Vanilla generates this piece's trap/chest basement at local Y=-4..-1,
        // outside its saved BB. Count that real interior, not caves below it.
        // Never mutate NMS metadata: structure identity and persisted surveys stay stable.
        if (key.equals("minecraft:jungle_pyramid") && piece instanceof JungleTemplePiece)
            return new BoundingBox(box.minX(), box.minY() - 4, box.minZ(), box.maxX(), box.maxY(), box.maxZ());
        return box;
    }
    static final class Survey {
        final String token;
        final Set<String> zones = new LinkedHashSet<>(), parts = new LinkedHashSet<>(), biomes = new LinkedHashSet<>(), trail = new LinkedHashSet<>();
        String instance = "", structure = "", bounds = "";
        double distance, movingMs;
        int minY = Integer.MAX_VALUE, maxY = Integer.MIN_VALUE;
        boolean ready;
        Location previous;
        long previousAt;
        JsonObject position = new JsonObject();
        SurveyMovement movement = new SurveyMovement();
        String lastCredit = "";
        record Sample(boolean credited, String reason) {}
        Sample track(Target target, int required, String instance, int x, int y, int z, String biome,
                     List<String> parts, double moved, long elapsed) {
            if (!this.instance.isEmpty() && !this.instance.equals(instance)) return new Sample(false, "different_structure_or_world");
            String point = x + "," + y + "," + z;
            boolean fresh = trail.size() < 2048 && trail.add(point);
            SurveyMovement.Credit credit = movement.sample(point, fresh, moved, elapsed);
            if (!fresh && credit.distance() <= 0)
                return new Sample(false, trail.contains(point) ? "revisited_cell" : "trail_limit");
            boolean newZone = zones.size() < 256 && zones.add(zone(x, y, z, target));
            this.instance = instance;
            distance = Math.min(10000, distance + credit.distance());
            movingMs = Math.min(3600000, movingMs + credit.milliseconds());
            minY = Math.min(minY, y); maxY = Math.max(maxY, y);
            if (biomes.size() < 64) biomes.add(biome);
            for (String part : parts) if (this.parts.size() < 128) this.parts.add(part);
            ready = zones.size() >= required && distance >= target.minDistance && movingMs >= target.minSeconds * 1000.0
                    && this.parts.size() >= target.minParts && biomes.size() >= target.minBiomes && maxY - minY >= target.minHeightSpan;
            lastCredit = newZone ? "new_zone" : fresh ? "new_cell" : "continuing_cell";
            return new Sample(true, lastCredit);
        }
        Survey(String token, String json) {
            this.token = token;
            if (json.isBlank()) return;
            JsonObject j = JsonParser.parseString(json).getAsJsonObject();
            if (!token.equals(j.get("token").getAsString())) return;
            for (String name : List.of("zones", "parts", "biomes", "trail")) {
                Set<String> values = name.equals("zones") ? zones : name.equals("parts") ? parts : name.equals("trail") ? trail : biomes;
                for (var value : j.getAsJsonArray(name)) { if (values.size() >= (name.equals("trail") ? 2048 : 256)) break; values.add(value.getAsString()); }
            }
            instance = j.get("instance").getAsString(); structure = j.get("structure").getAsString(); bounds = j.get("bounds").getAsString();
            distance = j.get("distance").getAsDouble(); movingMs = j.get("movingMs").getAsDouble(); ready = j.get("ready").getAsBoolean();
            // Preserve completed surveys. In unfinished surveys CUSTOM was an
            // ambiguous placeholder, not an extra real biome toward the target.
            if (!ready) biomes.removeIf(key -> !BiomeBorder.known(key));
            position = j.getAsJsonObject("position");
            minY = j.get("minY").getAsInt(); maxY = j.get("maxY").getAsInt();
        }
        JsonObject json() {
            JsonObject j = new JsonObject(); j.addProperty("token", token);
            j.addProperty("instance", instance); j.addProperty("structure", structure); j.addProperty("bounds", bounds);
            j.addProperty("distance", distance); j.addProperty("movingMs", movingMs); j.addProperty("ready", ready);
            j.add("position", position);
            j.addProperty("minY", minY); j.addProperty("maxY", maxY);
            for (String name : List.of("zones", "parts", "biomes", "trail")) {
                JsonArray a = new JsonArray(); (name.equals("zones") ? zones : name.equals("parts") ? parts : name.equals("trail") ? trail : biomes).forEach(a::add);
                j.add(name, a);
            }
            return j;
        }
    }
    private final AgentFriendPlugin plugin;
    private final Map<UUID, Survey> surveys = new HashMap<>();
    private boolean dirty;
    private final java.util.function.Function<Player,String> pathProvider;
    ExplorationObjectives(AgentFriendPlugin plugin) { this(plugin,p->"guild-players." + p.getUniqueId() + ".active.market.exploration"); }
    ExplorationObjectives(AgentFriendPlugin plugin,java.util.function.Function<Player,String> pathProvider) { this.plugin=plugin;this.pathProvider=pathProvider; }
    private String path(Player p) { return pathProvider.apply(p); }
    void resetMovement(Player p) { Survey s = surveys.get(p.getUniqueId()); if (s != null) s.previous = null; }
    void clear(Player p) { surveys.remove(p.getUniqueId()); plugin.getConfig().set(path(p), null); }
    void forget(Player p) { surveys.remove(p.getUniqueId()); }
    void quit(Player p) { surveys.remove(p.getUniqueId()); flush(); }
    void flush() { if (dirty) { dirty = false; plugin.saveConfig(); } }
    void changed() { dirty = true; }
    /** Live read without enrolling, sampling movement, touching the cursor/timer,
     * persisting evidence or loading a chunk. Also sees unflushed in-memory evidence. */
    EngineeringSites.Result snapshot(Player p, Target target, int required, String token) { return snapshot(p, target, required, token, ""); }
    EngineeringSites.Result snapshot(Player p, Target target, int required, String token, String boundInstance) {
        Survey s = surveys.get(p.getUniqueId());
        if (s == null || !s.token.equals(token)) {
            try { s = new Survey(token, plugin.getConfig().getString(path(p), "")); }
            catch (RuntimeException invalid) { s = new Survey(token, ""); }
        }
        Location at = p.getLocation();
        if (s.ready && target.goal != GuildManager.Goal.RETURN) return result(s, target, required, "ready");
        if (p.getGameMode() != GameMode.SURVIVAL || p.isDead() || p.isFlying()
                || !target.dimension.equals(dimension(at.getWorld()))) return result(s, target, required, "outside_survey_target");
        if (target.area != null && !target.area.contains(at.getWorld().getName(), at.getX(), at.getY(), at.getZ())) return result(s, target, required, "outside_survey_area");
        if (!at.getWorld().isChunkLoaded(at.getBlockX() >> 4, at.getBlockZ() >> 4)) return result(s, target, required, "current_chunk_unloaded");
        if (target.goal == GuildManager.Goal.RETURN) return result(s, target, required, s.ready ? "ready" : "survey_incomplete");
        StructureCheck check = target.goal == GuildManager.Goal.STRUCTURE ? inspect(at, target) : null;
        Place place = check == null ? null : check.place;
        if (check != null && place == null) return miss(s, target, required, check.state);
        if (place != null && !boundInstance.isEmpty() && !place.instance.equals(boundInstance)) return result(s, target, required, "different_map_structure");
        String biome = WorldBiomes.at(at);
        if (!BiomeBorder.known(biome)) return result(s, target, required, "current_chunk_unloaded");
        if (target.goal == GuildManager.Goal.BIOME && !target.keys.contains(biome)) return result(s, target, required, "outside_survey_biome");
        String instance = place == null ? at.getWorld().getUID().toString() : place.instance;
        if (!s.instance.isEmpty() && !s.instance.equals(instance)) return result(s, target, required, "different_structure_or_world");
        return current(s, target, required, at, "snapshot");
    }
    EngineeringSites.Result observe(Player p, Target target, int required, String token) {
        return observe(p, target, required, token, "");
    }
    EngineeringSites.Result observe(Player p, Target target, int required, String token, String boundInstance) {
        Survey s = surveys.get(p.getUniqueId());
        if (s == null || !s.token.equals(token)) {
            try { s = new Survey(token, plugin.getConfig().getString(path(p), "")); }
            catch (RuntimeException invalid) { s = new Survey(token, ""); plugin.getLogger().warning("Invalid survey retained; fresh survey for " + p.getUniqueId()); }
            surveys.put(p.getUniqueId(), s);
        }
        Location at = p.getLocation(); long now = System.currentTimeMillis();
        boolean valid = p.getGameMode() == GameMode.SURVIVAL && !p.isDead() && !p.isFlying()
                && target.dimension.equals(dimension(at.getWorld()));
        if (!valid) { s.previous = null; return result(s, target, required, "outside_survey_target"); }
        if (target.area != null && !target.area.contains(at.getWorld().getName(), at.getX(), at.getY(), at.getZ())) {
            s.previous = null; return result(s, target, required, "outside_survey_area");
        }
        if (!s.ready && !at.getWorld().isChunkLoaded(at.getBlockX() >> 4, at.getBlockZ() >> 4)) {
            s.previous = null; return result(s, target, required, "current_chunk_unloaded");
        }
        if (s.ready) return result(s, target, required, "ready");
        if (target.goal == GuildManager.Goal.RETURN) {
            s.ready = true; s.position = position(at, now); persist(p, s);
            return result(s, target, required, "ready");
        }
        Place place = null;
        if (target.goal == GuildManager.Goal.STRUCTURE) {
            StructureCheck check = inspect(at, target);
            place = check.place;
            if (place == null) { s.previous = null; return miss(s, target, required, check.state); }
            if (!boundInstance.isEmpty() && !boundInstance.equals(place.instance)) {
                s.previous = null; return result(s, target, required, "different_map_structure");
            }
        }
        String biome = WorldBiomes.at(at);
        if (!BiomeBorder.known(biome)) {
            s.previous = null; return result(s, target, required, "current_chunk_unloaded");
        }
        if (target.goal == GuildManager.Goal.BIOME && !target.keys.contains(biome)) {
            s.previous = null; return result(s, target, required, "outside_survey_biome");
        }
        String instance = place == null ? at.getWorld().getUID().toString() : place.instance;
        if (!s.instance.isEmpty() && !s.instance.equals(instance)) {
            s.previous = null; return result(s, target, required, "different_structure_or_world");
        }
        Location previous = s.previous; long elapsed = now - s.previousAt;
        s.previous = at.clone(); s.previousAt = now;
        if (previous == null || !previous.getWorld().equals(at.getWorld()) || elapsed < 150 || elapsed > 3000) {
            if (previous == null || !previous.getWorld().equals(at.getWorld()) || elapsed > 3000)
                s.movement = new SurveyMovement();
            return current(s, target, required, at, "awaiting_motion");
        }
        double moved = previous.distance(at);
        if (moved > 24 * elapsed / 1000.0 + 2) s.movement = new SurveyMovement();
        if (moved < 0.2 || moved > 24 * elapsed / 1000.0 + 2)
            return current(s, target, required, at, moved < 0.2 ? "stationary" : "movement_discontinuity");
        // Only new spatial coverage earns distance/time: repeatedly walking the same cells cannot finish a survey.
        var sample = s.track(target, required, instance, at.getBlockX(), at.getBlockY(), at.getBlockZ(), biome,
                place == null ? List.of() : place.parts, moved, elapsed);
        if (sample.credited()) {
            if (place != null) { s.structure = place.key; s.bounds = place.bounds; }
            s.position = position(at, now);
            persist(p, s);
        }
        return current(s, target, required, at, sample.reason());
    }
    private static String zone(int x, int y, int z, Target target) {
        return Math.floorDiv(x, target.zoneSize) + ","
                + (target.goal == GuildManager.Goal.STRUCTURE ? Math.floorDiv(y, target.zoneSize) : 0)
                + "," + Math.floorDiv(z, target.zoneSize);
    }
    private EngineeringSites.Result miss(Survey s, Target target, int required, String state) {
        var out = result(s, target, required, "structure_unobserved_or_start_unloaded");
        out.evidence().addProperty("structureCheck", state);
        return out;
    }
    private EngineeringSites.Result current(Survey s, Target target, int required, Location at, String sample) {
        var out = result(s, target, required, s.ready ? "ready" : "survey_incomplete");
        if (target.goal != GuildManager.Goal.STRUCTURE) return out;
        var data = out.evidence();
        data.addProperty("structureCheck", "inside_piece");
        data.addProperty("zoneVisited", s.zones.contains(zone(at.getBlockX(), at.getBlockY(), at.getBlockZ(), target)));
        data.addProperty("cellVisited", s.trail.contains(at.getBlockX() + "," + at.getBlockY() + "," + at.getBlockZ()));
        data.addProperty("sample", sample);
        if (!s.lastCredit.isEmpty()) data.addProperty("lastCredit", s.lastCredit);
        if (s.position.has("observedAt")) data.add("lastCreditedAt", s.position.get("observedAt"));
        return out;
    }
    private void persist(Player p, Survey s) { plugin.getConfig().set(path(p), s.json().toString()); dirty = true; }
    private static JsonObject position(Location at, long time) {
        JsonObject j = new JsonObject(); j.addProperty("world", at.getWorld().getName()); j.addProperty("worldUuid", at.getWorld().getUID().toString());
        j.addProperty("x", at.getX()); j.addProperty("y", at.getY()); j.addProperty("z", at.getZ()); j.addProperty("observedAt", time); return j;
    }
    private EngineeringSites.Result result(Survey s, Target target, int required, String reason) {
        JsonObject j = new JsonObject(); j.addProperty("source", "server_exploration_survey"); j.add("requirements", target.json());
        j.addProperty("distinctZones", s.zones.size()); j.addProperty("requiredZones", required);
        j.addProperty("distance", Math.round(s.distance * 10) / 10.0); j.addProperty("movingSeconds", Math.round(s.movingMs / 100) / 10.0);
        j.addProperty("distinctSections", s.parts.size()); JsonArray biomes = new JsonArray(); s.biomes.forEach(biomes::add); j.add("biomes", biomes);
        j.addProperty("heightSpan", s.minY == Integer.MAX_VALUE ? 0 : s.maxY - s.minY);
        j.addProperty("structure", s.structure); j.addProperty("structureInstance", s.instance); j.addProperty("bounds", s.bounds); j.add("lastSurveyPosition", s.position);
        // Completed survey evidence survives leaving the landmark to make a return journey.
        boolean ready = s.ready && target.goal != GuildManager.Goal.RETURN || s.ready && reason.equals("ready");
        j.addProperty("ready", ready); j.addProperty("validCurrentTarget", !reason.startsWith("outside") && !reason.startsWith("different")
                && !reason.equals("structure_unobserved_or_start_unloaded") && !reason.equals("current_chunk_unloaded"));
        int progress = ready ? required : Math.min(required - 1, s.zones.size());
        return new EngineeringSites.Result(ready, progress, ready ? "ready" : reason, j);
    }
}
