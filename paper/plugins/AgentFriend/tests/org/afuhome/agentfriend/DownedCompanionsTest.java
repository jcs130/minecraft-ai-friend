package org.afuhome.agentfriend;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import java.nio.charset.StandardCharsets;
import java.util.Set;
import java.util.UUID;
import java.util.function.Function;
import static org.afuhome.agentfriend.DownedCompanions.Projection;

public final class DownedCompanionsTest {
    private static int checks;
    private static void check(boolean ok, String label) {
        if (!ok) throw new AssertionError(label);
        checks++;
    }

    static JsonArray sample(CompanionTrial trial, String team, Set<UUID> members, UUID subject,
                            UUID viewer, UUID observed, Function<UUID, Projection> projection) {
        return DownedCompanions.rows(trial, team, members, subject, viewer, observed, projection);
    }

    private static void wire(String key, JsonArray rows) throws Exception {
        var rescue = new JsonObject();
        rescue.addProperty("schema", 1);
        rescue.addProperty("active", true);
        rescue.addProperty("companionDefeated", !rows.isEmpty());
        rescue.add("downedTeammates", new JsonArray());
        rescue.add("downedCompanions", rows);
        var root = new JsonObject();
        root.addProperty("schemaVersion", 1);
        root.add(key, rescue);
        var abilities = new JsonArray();
        abilities.add("X".repeat(17000));
        root.add("abilities", abilities);
        root.add("skills", new JsonArray());
        byte[] bytes;
        if (key.equals("trialRescue")) {
            bytes = AgentStatePublisher.encodeBounded(root).bytes();
        } else {
            var method = ViewerStatePublisher.class.getDeclaredMethod("encodeBounded", JsonObject.class);
            method.setAccessible(true);
            bytes = (byte[])method.invoke(new ViewerStatePublisher(null, null, null, null), root);
        }
        check(bytes.length <= 16384, "bounded " + key);
        var decoded = JsonParser.parseString(new String(bytes, StandardCharsets.UTF_8)).getAsJsonObject().getAsJsonObject(key);
        check(decoded.getAsJsonArray("downedCompanions").equals(rows), "wire " + key);
        check(decoded.getAsJsonArray("downedTeammates").isEmpty(), "separate player roster");
        check(decoded.get("companionDefeated").getAsBoolean() == !rows.isEmpty(), "compatible summary");
        System.out.println(key + " " + decoded);
    }

    public static void main(String[] args) throws Exception {
        UUID a = new UUID(0, 1), b = new UUID(0, 2), eye = new UUID(0, 3);
        UUID first = new UUID(0, 4), second = new UUID(0, 5), projected = new UUID(0, 6);
        var members = Set.of(a,b);
        var trial = new CompanionTrial();
        Function<UUID,Projection> never = id -> { throw new AssertionError("unapproved resolution"); };
        for (String key : new String[]{"tower:fixture","site:fixture"}) {
            trial.attach(key,a,first);
            trial.attach(key,b,second);
            check(trial.exposed(key,2,2,true), "vulnerable");
            check(!trial.exposed(key,2,1,true), "still standing");
            check(!trial.exposed(key,2,2,false), "closed rescue window");
            check(trial.hit(key,first,10,9,1)==1, "one health does not mean down");
            check(sample(trial,key,members,a,a,null,never).isEmpty(), "no synthetic down");
            check(trial.hit(key,second,10,10,2)==0, "actual lethal hit");
            check(trial.hit(key,first,1,1,15)<0 && trial.fallenBody(key).equals(second), "do not replace victim");
            var nativeView = sample(trial,key,members,a,a,null,id -> new Projection(id, 51));
            var external = sample(trial,key,members,a,eye,a,id -> new Projection(projected, 61));
            check(nativeView.size()==1 && external.size()==1, "two companions, one victim");
            var item = external.get(0).getAsJsonObject();
            check(item.keySet().equals(Set.of("uuid","projectedEntityUuid","projectedEntityId")), "no position or owner");
            check(item.get("uuid").getAsString().equals(second.toString()), "target is not viewer's primary");
            check(item.get("projectedEntityUuid").getAsString().equals(projected.toString()), "eye appearance");
            check(item.get("projectedEntityId").getAsInt()==61, "eye entity id");
            check(nativeView.get(0).getAsJsonObject().get("projectedEntityId").getAsInt()==51, "native entity id");
            check(sample(trial,key,members,b,b,null,id -> null).get(0).getAsJsonObject().keySet().equals(Set.of("uuid")), "untracked");
            check(!sample(trial,key,members,a,a,null,id -> new Projection(projected,0)).get(0).getAsJsonObject().has("projectedEntityId"),"no invalid id");
            check(sample(trial,key,members,a,eye,null,never).isEmpty(), "unattached observer");
            check(sample(trial,key,members,a,eye,b,never).isEmpty(), "other camera");
            check(sample(trial,key,members,eye,eye,null,never).isEmpty(), "outsider");
            check(sample(trial,key,Set.of(a),a,a,null,never).isEmpty(), "owner left");
            check(sample(trial,"other",members,a,a,null,never).isEmpty(), "other room");
            if (key.startsWith("tower:")) {
                wire("trialRescue", nativeView);
                wire("rescue", external);
                trial.end(key);
            } else trial.checkpoint(key);
            var cleared = sample(trial,key,members,b,b,null,never);
            check(cleared.isEmpty() && !trial.fallen(key), "room reset");
            if (key.startsWith("tower:")) {
                wire("trialRescue", cleared);
                wire("rescue", cleared);
            }
        }
        System.out.println("DownedCompanionsTest: " + checks + " passed");
    }
}
