package local.tlmcompat.hybrid;

import com.google.gson.*;
import java.util.List;

/** Mineflayer/prismarine-chat truncates plain text at 4096 UTF-16 chars. */
final class MaidChatReply {
    static final String STANDARD = "qdcompanion";
    static final String LEGACY = "qdmaid";

    // Both labels enter the same command handler and per-player rate limiter.
    static String commandLabel(String command) {
        if (command.length() > 256 || command.codePoints().anyMatch(Character::isISOControl)) return null;
        if (command.startsWith("/" + STANDARD + " ")) return STANDARD;
        if (command.startsWith("/" + LEGACY + " ")) return LEGACY;
        return null;
    }

    /** Serialize a client view only. Never rewrite persisted receipts, identities or arbitrary text. */
    static JsonObject view(JsonObject source, boolean standard) {
        JsonObject view = source.deepCopy();
        project(view, standard);
        return view;
    }

    private static void project(JsonObject row, boolean standard) {
        JsonElement body = row.get("maidId");
        if (body != null && body.isJsonPrimitive() && body.getAsJsonPrimitive().isString()) {
            String id = body.getAsString();
            try {
                if (id.length() == 36 && java.util.UUID.fromString(id).toString().equalsIgnoreCase(id)) {
                    if (row.has("companionId") && !body.equals(row.get("companionId")))
                        throw new IllegalStateException("companion_identity_mismatch");
                    row.add("companionId", body);
                    if (standard) row.remove("maidId");
                }
            } catch (IllegalArgumentException invalid) {
                // A malformed historical value is not an authenticated companion identity.
            }
        }
        // Only descend into our structured envelopes. Player content, item metadata and history are opaque.
        for (String key : List.of("data","observation","guide","context","companion","conversation","receipt","currentOrder","order")) {
            if (row.has(key) && row.get(key).isJsonObject()) project(row.getAsJsonObject(key), standard);
        }
        if (row.has("maids") && row.get("maids").isJsonArray()) {
            JsonArray list = row.getAsJsonArray("maids");
            for (JsonElement entry : list) if (entry.isJsonObject()) project(entry.getAsJsonObject(), standard);
            if (standard) {
                row.remove("maids");
                row.add("companions", list);
            }
        }
        if (standard) {
            // These are server commands in historical observations, never player speech.
            for (String key : List.of("nextCommand","directChatCommand","helpCommand","equipmentCommand","dialogueCommand","ownerWorkCommand","chatCommand")) {
                JsonElement cmd = row.get(key);
                if (cmd != null && cmd.isJsonPrimitive() && cmd.getAsJsonPrimitive().isString()
                        && cmd.getAsString().startsWith("/qdmaid "))
                    row.addProperty(key, "/qdcompanion " + cmd.getAsString().substring(8));
            }
        }
    }

    private static final List<String> SUMMARY = List.of("companionId","maidId","name","owned",
            "loaded","alive","lifeState","workPending","generationSha256","worldKey","worldUuid",
            "instanceId","dimension","position","ownerDistance","taskId","activity","health","maxHealth",
            "sitting","sampledAt","projectedEntityId","projectedEntityUuid","projectionKind","projectedDisplayName",
            "appearance","publicChatEnabled","ownerNearbyChat");

    // Only a roster may be summarized. Receipts (including unknowns) must keep their action evidence.
    private static JsonObject compactList(JsonObject response, boolean minimal) {
        if (!response.has("action") || !response.has("data") || !response.get("data").isJsonObject()) return response;
        String action = response.get("action").getAsString();
        if (!"list".equals(action) && !"nearby".equals(action)) return response;
        JsonObject current = response.getAsJsonObject("data");
        String key = current.has("companions") ? "companions" : "maids";
        if (!current.has(key) || !current.get(key).isJsonArray()) return response;
        JsonArray summaries = new JsonArray();
        for (JsonElement entry : current.getAsJsonArray(key)) {
            if (!entry.isJsonObject()) return response;
            JsonObject source = entry.getAsJsonObject();
            if (!source.has("maidId") && !source.has("companionId")) return response;
            JsonObject out = new JsonObject();
            for (String name : SUMMARY) {
                if (minimal && !List.of("companionId","maidId","name","owned","loaded","lifeState",
                        "projectedEntityId","projectedEntityUuid","projectionKind","publicChatEnabled").contains(name)) continue;
                if (source.has(name)) out.add(name, source.get(name));
            }
            summaries.add(out);
        }
        var result = response.deepCopy();
        var data = result.getAsJsonObject("data");
        data.add(key, summaries);
        data.addProperty("compactList", true);
        if (minimal) data.addProperty("identityOnly", true);
        return result;
    }


    static JsonObject envelope(JsonObject source, boolean standard, boolean pluginChannel) {
        JsonObject projected = view(source, standard);
        // The longer aliases cannot cost a legacy user a previously readable receipt.
        if (!standard) {
            String json = projected.toString();
            if (pluginChannel ? bytes(json) > 24000 : json.length() + "QD_MAID ".length() > 4000)
                projected = source;
        }
        if (pluginChannel && bytes(projected.toString()) > 24000)
            return compactList(projected, false);
        return projected;
    }

    private static int bytes(String s) {
        return s.getBytes(java.nio.charset.StandardCharsets.UTF_8).length;
    }

    static String guide(String json, boolean standard) {
        return view(JsonParser.parseString(json).getAsJsonObject(), standard).toString();
    }


    static String text(JsonObject original) {
        String wire="QD_MAID "+original;
        if(wire.length()<=4000)return wire;
        for (boolean minimal : new boolean[]{false, true}) {
            JsonObject roster=compactList(original,minimal);
            if(roster==original)break;
            String line="QD_MAID "+roster;
            if(line.length()<=4000)return line;
        }
        JsonObject compact=original.deepCopy();
        JsonObject data=compact.has("data")&&compact.get("data").isJsonObject()?compact.getAsJsonObject("data"):null;
        JsonObject context=data!=null&&data.has("observation")&&data.get("observation").isJsonObject()?data.getAsJsonObject("observation"):data;
        if(context!=null&&context.has("hostKind")){
            // Facts, identities, life state, status and correlation IDs remain intact.
            for(String key:List.of("capabilities","dialogueCommand","helpCommand","equipmentCommand"))context.remove(key);
            for(String key:List.of("brain","speech","conversation","follow","companion"))if(context.has(key)&&context.get(key).isJsonObject()){
                JsonObject section=context.getAsJsonObject(key);
                for(String help:List.of("meaning","nextStep","nextCommand","ownerWorkCommand","choices"))section.remove(help);
            }
            context.addProperty("helpCommand","/qdcompanion help");
            context.addProperty("compactHelp",true);
        }
        wire="QD_MAID "+compact;
        if(wire.length()<=4000)return wire;
        if (context==data && context!=null && context.has("ownerOnboarding")
                && original.has("action") && "context".equals(original.get("action").getAsString())) {
            // The optional owner advisory is independently queryable. Never discard operation evidence.
            context.remove("ownerOnboarding");
            context.addProperty("ownerOnboardingOmitted",true);
            wire="QD_MAID "+compact;
            if(wire.length()<=4000)return wire;
        }
        JsonObject unavailable=new JsonObject();
        for(String key:List.of("schema","protocol","recipientUuid","action","requestId","sampledAt"))if(original.has(key))unavailable.add(key,original.get(key));
        unavailable.addProperty("ok",false);unavailable.addProperty("error","response_requires_plugin_channel");
        unavailable.addProperty("nextStep","结果超过旧聊天通道容量。请使用 qiandengji:maids 插件通道查询原请求结果；不要换新请求 ID 重做动作。");
        return "QD_MAID "+unavailable;
    }
}
