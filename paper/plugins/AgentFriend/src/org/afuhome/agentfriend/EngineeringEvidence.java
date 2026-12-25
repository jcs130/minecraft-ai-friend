package org.afuhome.agentfriend;

import com.google.gson.JsonNull;
import com.google.gson.JsonObject;
import java.nio.charset.StandardCharsets;

/** Private detail projections only. No acceptance, progress, permissions or reward fields. */
final class EngineeringEvidence {
    private EngineeringEvidence() { }

    static JsonObject unknown(String reason) {
        JsonObject current = new JsonObject();
        current.addProperty("status", "unknown");
        current.addProperty("reason", reason);
        return current;
    }

    static JsonObject observed(JsonObject evidence, long at) {
        JsonObject current = new JsonObject();
        current.addProperty("status", "observed");
        current.addProperty("observedAt", at);
        current.add("evidence", evidence);
        return current;
    }

    static JsonObject detail(String task, String run, int step, String site, JsonObject current,
                             long startedAt, long checkedAt, String reason, JsonObject previous) {
        JsonObject detail = new JsonObject();
        detail.addProperty("schemaVersion", 1);
        detail.addProperty("readOnly", true);
        detail.addProperty("scope", "current_step");
        detail.addProperty("task", task);
        detail.addProperty("runId", run);
        detail.addProperty("step", step);
        detail.addProperty("site", site);
        detail.add("lastCheck", JsonNull.INSTANCE);
        // Advancement clears the evidence but can leave the old timestamp behind.
        if (startedAt > 0 && checkedAt >= startedAt && !reason.isBlank()
                && !previous.has("failedEarlierStep") && (previous.isEmpty()
                || site.equals(TaskJournalModel.text(previous, "site", "")))) {
            JsonObject last = new JsonObject();
            last.addProperty("checkedAt", checkedAt);
            last.addProperty("reason", reason);
            last.add("evidence", previous);
            detail.add("lastCheck", last);
        }
        detail.add("current", current);
        return detail;
    }

    static byte[] encodeDetail(JsonObject payload) {
        byte[] bytes = payload.toString().getBytes(StandardCharsets.UTF_8);
        // A large optional preview must never displace a previously deliverable detail packet.
        if (bytes.length > 32_768 && payload.remove("engineeringEvidence") != null)
            bytes = payload.toString().getBytes(StandardCharsets.UTF_8);
        return bytes;
    }
}
