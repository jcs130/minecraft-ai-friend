package org.afuhome.agentfriend;

import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import java.util.HashSet;
import java.util.Set;
import java.util.UUID;
import org.bukkit.Bukkit;
import org.bukkit.entity.Player;
import org.bukkit.plugin.Plugin;

/** The voice plugin owns resident identity, routing, and delivery receipts. */
final class ResidentDialogue {
    private static final Set<String> LEGACY_POSTS = Set.of(
            "storyteller", "botanist", "aincrad_guild", "aincrad_mentor", "aincrad_scout");
    private static final Set<String> RESULT_FIELDS = Set.of(
            "schemaVersion", "ok", "status", "requestId", "eventId", "id", "characterId", "bodyId", "reason", "wakeTime", "wakeInSeconds");

    static boolean residentId(String value) { return value.matches("[A-Za-z0-9_-]{1,48}"); }

    static boolean residentLookupKey(String value) {
        return value != null && !value.isBlank() && value.length() <= 48
                && value.codePoints().noneMatch(c -> Character.isISOControl(c) || Character.isWhitespace(c) || c == 0xa7);
    }

    static boolean validMessage(String message) {
        return !message.isBlank() && message.length() <= 180
                && message.codePoints().noneMatch(c -> Character.isISOControl(c) || c == 0xa7);
    }

    static boolean legacyPost(JsonObject resident) {
        return LEGACY_POSTS.contains(string(resident, "id"))
                && "service_villager".equals(string(resident, "driver"))
                && "villager".equals(string(resident, "kind"));
    }

    JsonObject residentBody(Player observer, UUID bodyId) throws ReflectiveOperationException {
        for (var entry : directory(observer)) {
            JsonObject row = entry.getAsJsonObject();
            if (string(row, "bodyId").equals(bodyId.toString())) return row;
        }
        return null;
    }

    JsonArray directory(Player player) throws ReflectiveOperationException {
        return normalize(invoke("residentDirectory", new Class<?>[]{Player.class}, player));
    }

    JsonObject submit(Player player, String id, String message) throws ReflectiveOperationException {
        return receipt(invoke("submitResidentDialogue", new Class<?>[]{Player.class, String.class, String.class},
                player, id, message));
    }

    JsonObject status(Player player, String id) throws ReflectiveOperationException {
        return receipt(invoke("residentDialogueStatus", new Class<?>[]{Player.class, String.class}, player, id));
    }

    private static JsonObject invoke(String method, Class<?>[] types, Object... arguments) throws ReflectiveOperationException {
        Plugin voice = Bukkit.getPluginManager().getPlugin("QiandengVoice");
        if (!Bukkit.isPrimaryThread() || voice == null || !voice.isEnabled()) throw new IllegalStateException("resident_voice_unavailable");
        Object response = voice.getClass().getMethod(method, types).invoke(voice, arguments);
        if (!(response instanceof String text) || text.length() > 128_000) throw new IllegalStateException("resident_voice_contract_invalid");
        return JsonParser.parseString(text).getAsJsonObject();
    }

    private static JsonObject receipt(JsonObject response) {
        if (!versioned(response) || string(response, "status").isBlank()) throw new IllegalStateException("resident_receipt_missing");
        JsonObject result = new JsonObject();
        for (String key : RESULT_FIELDS) {
            JsonElement val = response.get(key);
            if (val != null && val.isJsonPrimitive()) result.add(key, val.deepCopy());
        }
        return result;
    }

    static JsonArray normalize(JsonObject response) {
        if (!versioned(response) || !response.has("residents") || !response.get("residents").isJsonArray())
            throw new IllegalStateException("resident_directory_contract_invalid");
        var residents = response.getAsJsonArray("residents");
        if (residents.size() > 128) throw new IllegalStateException("resident_directory_too_large");
        var ids = new HashSet<String>();
        var bodies = new HashSet<UUID>();
        var characters = new HashSet<UUID>();
        JsonArray result = new JsonArray();
        for (JsonElement value : residents) {
            JsonObject resident = value.getAsJsonObject();
            String id = string(resident, "id"), name = string(resident, "name");
            String body = string(resident, "bodyId"), character = string(resident, "characterId");
            UUID uuid = UUID.fromString(body);
            UUID characterUuid = UUID.fromString(character);
            if (!residentId(id) || name.isBlank() || name.length() > 80 || !body.equals(uuid.toString())
                    || !character.equals(characterUuid.toString()) || !ids.add(id) || !bodies.add(uuid)
                    || !characters.add(characterUuid))
                throw new IllegalStateException("resident_directory_identity_invalid");
            JsonObject row = new JsonObject();
            for (String key : Set.of("id", "name", "characterId", "bodyId", "kind", "driver", "world", "loaded", "nearby")) {
                JsonElement field = resident.get(key);
                if (field != null && field.isJsonPrimitive()) row.add(key, field.deepCopy());
            }
            for (String key : Set.of("x", "y", "z")) {
                JsonElement field = resident.get(key);
                if (field != null && field.isJsonPrimitive() && field.getAsJsonPrimitive().isNumber()
                        && Double.isFinite(field.getAsDouble())) row.add(key, field.deepCopy());
            }
            row.addProperty("command", "/mycli world talk " + id + " 你好");
            result.add(row);
        }
        return result;
    }

    static String string(JsonObject data, String key) {
        JsonElement value = data.get(key);
        return value == null || !value.isJsonPrimitive() || !value.getAsJsonPrimitive().isString() ? "" : value.getAsString();
    }

    private static boolean versioned(JsonObject response) {
        JsonElement version = response.get("schemaVersion");
        return version != null && version.isJsonPrimitive() && version.getAsJsonPrimitive().isNumber()
                && version.getAsDouble() == 1;
    }
}
