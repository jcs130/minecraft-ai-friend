package org.afuhome.agentfriend;

import com.google.gson.JsonObject;
import java.util.Map;
import java.util.UUID;

/** Public companion names and a read-only adapter for older bridge records. */
final class CompanionFields {
    private CompanionFields() {}

    static UUID bodyId(JsonObject row) {
        if (row == null) return null;
        UUID result = null;
        for (String key : new String[]{"companionId", "maidId"}) {
            if (!row.has(key)) continue;
            var raw = row.get(key);
            if (!raw.isJsonPrimitive() || !raw.getAsJsonPrimitive().isString()) return null;
            String s = raw.getAsString();
            if (s.length() != 36) return null;
            try {
                UUID id = UUID.fromString(s);
                if (!id.toString().equalsIgnoreCase(s) || (result != null && !id.equals(result))) return null;
                result = id;
            } catch (IllegalArgumentException malformed) {
                return null;
            }
        }
        return result;
    }

    // An incompatible receipt must not look like "not_found" to a retrying client.
    static JsonObject receipt(JsonObject row, UUID expected) {
        if (expected == null || !expected.equals(bodyId(row)))
            throw new IllegalArgumentException("companion_identity_mismatch");
        if (row.has("companionId") && row.has("maidId")) return row;
        var view = row.deepCopy();
        view.addProperty("companionId", expected.toString());
        view.addProperty("maidId", expected.toString());
        return view;
    }

    // These two fields describe the same head count. Neither asserts participation.
    static void present(JsonObject row, int count) {
        row.addProperty("presentCompanions", count);
        row.addProperty("presentMaidAgents", count);
    }
    static void present(Map<String,Object> row, int count) {
        row.put("presentCompanions", count);
        row.put("presentMaidAgents", count);
    }
}
