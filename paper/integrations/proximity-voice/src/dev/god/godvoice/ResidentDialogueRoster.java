package dev.god.godvoice;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.UUID;

/** The same server-issued identity used by the dialogue service and resident directory. */
final class ResidentDialogueRoster {
    static final int CANONICAL_RESIDENT_LIMIT = 2048;
    private static final long ROSTER_FILE_LIMIT = 64L * 1024 * 1024;
    record Role(UUID character, UUID body, String id, String kind, String driver, String world, UUID colony,
                Anchor anchor, boolean dialogue, boolean voice) {
        boolean folkways() { return kind.equals("folkways"); }
        boolean service() { return driver.equals("service_villager"); }
        boolean inWorld(String actual) { return world == null || world.equals(actual); }
    }
    record Anchor(double x,double y,double z) {
        boolean at(double bx,double by,double bz) {
            return (bx-x)*(bx-x)+(by-y)*(by-y)+(bz-z)*(bz-z)<=4;
        }
        boolean nearby(double bx,double by,double bz) {
            return (bx-x)*(bx-x)+(by-y)*(by-y)+(bz-z)*(bz-z)<=2304;
        }
    }
    record Loaded(Map<UUID, Role> roles, Map<UUID, NpcDialoguePolicy.Profile> profiles) {}

    static Loaded read(Path directory, Path original) throws IOException {
        var prior = Files.isRegularFile(original) ? json(original) : new JsonObject();
        var roster = directory.resolve("resident-roster.json");
        if (!Files.isRegularFile(roster)) {
            return new Loaded(Map.of(), prior.isEmpty() ? Map.of() : NpcDialoguePolicy.profiles(prior));
        }
        var root = json(roster, ROSTER_FILE_LIMIT);
        if (root.get("schema").getAsInt() != 1) throw new IllegalArgumentException("RESIDENT_ROSTER_SCHEMA");
        Map<UUID, JsonObject> rows = new LinkedHashMap<>();
        if (!prior.isEmpty()) {
            NpcDialoguePolicy.profiles(prior);
            for (var element : prior.getAsJsonArray("roles")) {
                var row = element.getAsJsonObject();
                rows.put(UUID.fromString(string(row, "id")), row);
            }
        }
        Map<UUID, Role> roles = new LinkedHashMap<>();
        var characters = new HashSet<UUID>();
        var residents = root.getAsJsonArray("residents");
        if (residents.isEmpty() || residents.size() > CANONICAL_RESIDENT_LIMIT) throw new IllegalArgumentException("RESIDENT_ROSTER_LIMIT");
        for (var element : residents) {
            var record = element.getAsJsonObject();
            var body = record.getAsJsonObject("body");
            var bodyId = UUID.fromString(string(body, "uuid"));
            var characterId = UUID.fromString(string(record, "characterId"));
            var residentId = string(body, "residentId");
            var kind = string(body, "kind");
            var driver = string(record, "driver");
            var world = body.has("world") ? string(body, "world") : null;
            var colony = body.has("colonyId") ? UUID.fromString(string(body, "colonyId")) : null;
            var anchor = body.has("anchor") ? anchor(body.getAsJsonArray("anchor")) : null;
            var capabilities = record.getAsJsonArray("capabilities");
            boolean dialogue=capabilities.contains(new com.google.gson.JsonPrimitive("dialogue"));
            boolean voice=capabilities.contains(new com.google.gson.JsonPrimitive("nearby_voice"));
            if (voice && !dialogue) throw new IllegalArgumentException("RESIDENT_VOICE_WITHOUT_DIALOGUE");
            if ((world != null && !world.matches("[a-z0-9_.-]+:[a-z0-9_./-]+")) ||
                !(switch (driver) {
                    case "folkways_native" -> kind.equals("folkways") && colony != null && world != null;
                    case "service_villager" -> kind.equals("villager") && colony == null && world != null && anchor!=null;
                    case "hosted_villager" -> kind.equals("villager") && colony == null;
                    default -> false;
                }) || !characters.add(characterId) ||
                roles.putIfAbsent(bodyId, new Role(characterId, bodyId, residentId, kind, driver, world, colony, anchor, dialogue, voice)) != null)
                throw new IllegalArgumentException("RESIDENT_ROSTER_IDENTITY");
            var old = rows.get(bodyId);
            if (old != null && (!kind.equals(string(old, "kind")) || !residentId.equals(string(old, "residentId"))))
                throw new IllegalArgumentException("RESIDENT_ROSTER_BODY_ALREADY_BOUND");
            var row = new JsonObject();
            row.addProperty("id", bodyId.toString());
            row.addProperty("kind", kind);
            row.addProperty("name", string(record, "displayName"));
            row.addProperty("voice", string(record, "voice"));
            row.addProperty("residentId", residentId);
            double range=record.has("voiceRange") ? record.get("voiceRange").getAsDouble()
                    : old != null && old.has("range") ? Math.min(old.get("range").getAsDouble(),driver.equals("hosted_villager")?16:8) : 8;
            if (!Double.isFinite(range) || range<1 || range>(driver.equals("hosted_villager")?16:8))
                throw new IllegalArgumentException("RESIDENT_VOICE_RANGE");
            row.addProperty("range",range);
            if (old != null && old.has("serviceCounter")) row.add("serviceCounter", old.get("serviceCounter"));
            else if (kind.equals("villager") && "guild-receptionist".equals(residentId)) row.addProperty("serviceCounter", "guild-receptionist");
            var aliases = record.getAsJsonObject("aliases");
            row.add("aliases", aliases.getAsJsonArray("text"));
            row.add("spokenAliases", aliases.getAsJsonArray("spoken"));
            rows.put(bodyId,row);
        }
        var voice = new JsonObject();
        var profiles = new JsonArray();
        rows.values().forEach(profiles::add);
        voice.addProperty("schema",1);
        voice.add("roles", profiles);
        return new Loaded(Map.copyOf(roles), NpcDialoguePolicy.profiles(voice, residents.size() + NpcDialoguePolicy.LEGACY_PROFILE_LIMIT));
    }

    private static Anchor anchor(JsonArray row) {
        if (row.size()!=3 || row.asList().stream().anyMatch(value->!value.isJsonPrimitive() || !value.getAsJsonPrimitive().isNumber()
                || !Double.isFinite(value.getAsDouble()))) throw new IllegalArgumentException("RESIDENT_ANCHOR");
        return new Anchor(row.get(0).getAsDouble(),row.get(1).getAsDouble(),row.get(2).getAsDouble());
    }

    static JsonObject json(Path file) throws IOException {
        return json(file, 1_048_576);
    }

    private static JsonObject json(Path file, long maxBytes) throws IOException {
        if (Files.size(file) > maxBytes) throw new IOException("RESIDENT_CONFIG_TOO_LARGE");
        return JsonParser.parseString(Files.readString(file)).getAsJsonObject();
    }

    static String string(JsonObject object, String key) {
        var value = object.getAsJsonPrimitive(key);
        if (value == null || !value.isString()) throw new IllegalArgumentException("RESIDENT_STRING_REQUIRED");
        return value.getAsString();
    }

    private ResidentDialogueRoster() {}
}