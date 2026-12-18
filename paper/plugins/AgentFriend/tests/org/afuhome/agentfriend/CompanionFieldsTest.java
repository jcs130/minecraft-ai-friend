package org.afuhome.agentfriend;

import com.google.gson.JsonObject;
import com.google.gson.JsonNull;
import java.util.LinkedHashMap;
import java.util.UUID;

public final class CompanionFieldsTest {
    static int checks;
    static void check(boolean pass) {
        if (!pass) throw new AssertionError("companion test " + (checks+1));
        checks++;
    }

    public static void main(String[] args) {
        var id = UUID.randomUUID();
        var other = UUID.randomUUID();
        var legacy = new JsonObject();
        legacy.addProperty("projectedEntityUuid", other.toString());
        legacy.addProperty("ownerId", other.toString());
        check(CompanionFields.bodyId(legacy) == null);
        legacy.addProperty("maidId", id.toString());
        legacy.addProperty("status", "unknown");
        check(id.equals(CompanionFields.bodyId(legacy)));
        var view = CompanionFields.receipt(legacy, id);
        check(!legacy.has("companionId"));
        check(view.get("status").getAsString().equals("unknown"));
        check(view.get("companionId").equals(view.get("maidId")));
        check(id.equals(CompanionFields.bodyId(view)));
        view.remove("maidId");
        check(id.equals(CompanionFields.bodyId(view)));
        view.addProperty("maidId", other.toString());
        check(CompanionFields.bodyId(view) == null);
        for (var mismatch : new JsonObject[]{legacy,view}) {
            try { CompanionFields.receipt(mismatch, other); throw new AssertionError(); }
            catch (IllegalArgumentException e) { check(e.getMessage().equals("companion_identity_mismatch")); }
        }
        view.add("maidId", JsonNull.INSTANCE);
        check(CompanionFields.bodyId(view) == null);
        view.addProperty("maidId", 45);
        check(CompanionFields.bodyId(view) == null);
        view.remove("maidId");
        view.addProperty("companionId", "0-0-0-0-1");
        check(CompanionFields.bodyId(view) == null);
        for (int n : new int[]{0, 1, 3}) {
            var trial = new JsonObject();
            var site = new LinkedHashMap<String,Object>();
            CompanionFields.present(trial, n);
            CompanionFields.present(site, n);
            for (String key : new String[]{"presentMaidAgents","presentCompanions"}) {
                check(n == trial.get(key).getAsInt());
                check(site.get(key).equals(n));
            }
            check(!trial.has("partyProof") && !site.containsKey("partyProof"));
        }
        System.out.println("PASS " + checks + " companion field checks");
    }
}
