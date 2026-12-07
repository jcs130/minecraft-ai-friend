package org.qiandengji.folkways.appearance;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Map;
import java.util.UUID;
import org.bukkit.NamespacedKey;
import org.bukkit.util.Vector;

final class ResidentAppearances {
    record Binding(String residentId, UUID body, String driver, NamespacedKey world, Vector anchor, String skin) {}

    private ResidentAppearances() {}

    static Map<UUID, Binding> read(Path path) throws IOException {
        if (!Files.isRegularFile(path) || Files.size(path) > 32L * 1024 * 1024) {
            throw new IllegalArgumentException("Resident roster is unavailable or exceeds its size limit");
        }
        try (var input = Files.newBufferedReader(path)) {
            JsonObject root = JsonParser.parseReader(input).getAsJsonObject();
            JsonArray rows = root.getAsJsonArray("residents");
            if (root.get("schema").getAsInt() != 1 || rows.isEmpty() || rows.size() > 2048) {
                throw new IllegalArgumentException("Invalid canonical resident roster");
            }
            var bodies = new HashSet<UUID>();
            var aliases = new HashSet<String>();
            var result = new HashMap<UUID, Binding>();
            for (var value : rows) {
                JsonObject row = value.getAsJsonObject();
                JsonObject body = row.getAsJsonObject("body");
                UUID uuid = UUID.fromString(body.get("uuid").getAsString());
                String residentId = body.get("residentId").getAsString();
                if (!uuid.toString().equals(body.get("uuid").getAsString()) || uuid.equals(new UUID(0, 0))
                        || !bodies.add(uuid) || !residentId.matches("[a-z][a-z0-9_-]{0,47}") || !aliases.add(residentId)) {
                    throw new IllegalArgumentException("Invalid or duplicate resident body binding");
                }
                if (!row.has("appearance")) continue;
                String driver = row.get("driver").getAsString();
                String kind = body.get("kind").getAsString();
                NamespacedKey world = body.has("world") ? NamespacedKey.fromString(body.get("world").getAsString()) : null;
                Vector anchor = body.has("anchor") ? anchor(body.getAsJsonArray("anchor")) : null;
                boolean valid = switch (driver) {
                    case "folkways_native" -> "folkways".equals(kind) && world != null;
                    case "hosted_villager" -> "villager".equals(kind);
                    case "service_villager" -> "villager".equals(kind) && world != null && anchor != null;
                    default -> false;
                };
                if (!valid || body.has("world") && world == null) {
                    throw new IllegalArgumentException("Invalid resident appearance body driver");
                }
                String skin = row.getAsJsonObject("appearance").get("skin").getAsString();
                if (!skin.matches("[a-z0-9_]{1,48}")) throw new IllegalArgumentException("Invalid appearance skin ID");
                result.put(uuid, new Binding(residentId, uuid, driver, world, anchor, skin));
            }
            return Map.copyOf(result);
        }
    }

    private static Vector anchor(JsonArray pos) {
        if (pos.size() != 3) throw new IllegalArgumentException("Invalid service resident anchor");
        double x = pos.get(0).getAsDouble(), y = pos.get(1).getAsDouble(), z = pos.get(2).getAsDouble();
        if (!Double.isFinite(x) || !Double.isFinite(y) || !Double.isFinite(z)) {
            throw new IllegalArgumentException("Invalid service resident anchor");
        }
        return new Vector(x, y, z);
    }
}
