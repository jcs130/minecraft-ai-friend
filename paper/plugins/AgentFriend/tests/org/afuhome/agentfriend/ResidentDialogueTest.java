package org.afuhome.agentfriend;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;

public final class ResidentDialogueTest {
    private static int checks;
    private static final String ROW = """
            {"id":"storyteller","name":"阿卷","characterId":"3ee58795-0e5e-4e06-b8c6-8a2a0d841018",
             "bodyId":"4fc7be7f-02e9-42ff-9972-202de33f1631","kind":"villager","driver":"service_villager",
             "world":"minecraft:overworld","loaded":false,"x":-540.5,"y":67,"z":-441.5,
             "personality":"private model profile","command":"/unverified"}
            """;

    public static void main(String[] args) {
        JsonObject prior = JsonParser.parseString(ROW).getAsJsonObject();
        JsonObject entry = ResidentDialogue.normalize(directory(prior)).get(0).getAsJsonObject();
        check(ResidentDialogue.legacyPost(entry), "known fixed service retains its physical interaction");
        check(entry.get("bodyId").equals(prior.get("bodyId")), "the original body is published");
        check(entry.get("characterId").equals(prior.get("characterId")), "character identity travels separately");
        check(!entry.get("loaded").getAsBoolean() && entry.get("x").getAsDouble() == -540.5, "unloaded and anchor are independent");
        check(!entry.has("personality"), "the public directory drops private profile fields");
        check(entry.get("command").getAsString().equals("/mycli world talk storyteller 你好"), "command is emitted locally");
        entry.addProperty("id", "guild-receptionist");
        check(!ResidentDialogue.legacyPost(entry), "the existing guild menu is unaffected");
        entry.addProperty("id", "storyteller");
        entry.addProperty("driver", "hosted_villager");
        check(!ResidentDialogue.legacyPost(entry), "hosted roles do not acquire an extra service menu");
        var copy = prior.deepCopy();
        copy.addProperty("id", "botanist");
        rejects(() -> ResidentDialogue.normalize(directory(prior, copy)), "two bindings cannot refer to the same body");
        copy.addProperty("bodyId", "05440bf5-0f4b-4665-be55-9c5353509d6b");
        rejects(() -> ResidentDialogue.normalize(directory(prior, copy)), "one character cannot control two bodies");
        copy.addProperty("characterId", "97b417df-0825-4d8a-9fdd-6cdb109c4ac5");
        check(ResidentDialogue.normalize(directory(prior, copy)).size() == 2, "distinct bodies and characters both list");
        check(ResidentDialogue.residentId("aincrad_mentor") && !ResidentDialogue.residentId("../resident"), "stable id accepted and traversal rejected");
        check(ResidentDialogue.validMessage("你好，青禾") && !ResidentDialogue.validMessage(" \n"), "only non-empty message");
        check(!ResidentDialogue.validMessage("§c格式") && !ResidentDialogue.validMessage("长".repeat(181)), "reject injected styling or long text");
        System.out.println("ResidentDialogueTest: " + checks + " passed");
    }

    private static JsonObject directory(JsonObject... entries) {
        JsonObject root = new JsonObject();
        root.addProperty("schemaVersion", 1);
        JsonArray values = new JsonArray();
        for (var value : entries) values.add(value);
        root.add("residents", values);
        return root;
    }

    private static void rejects(Runnable check, String detail) {
        try { check.run(); }
        catch (IllegalStateException expected) { checks++; return; }
        throw new AssertionError(detail);
    }

    private static void check(boolean value, String detail) {
        if (!value) throw new AssertionError(detail);
        checks++;
    }
}
