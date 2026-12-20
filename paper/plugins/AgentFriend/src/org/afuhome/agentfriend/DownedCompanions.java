package org.afuhome.agentfriend;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import java.util.Set;
import java.util.UUID;
import java.util.function.Function;

/** A current-room snapshot. Only the encounter's actual lethal hit identifies a fallen body. */
final class DownedCompanions {
    private DownedCompanions() {}

    record Projection(UUID uuid, int entityId) {}

    static JsonArray rows(CompanionTrial trial, String team, Set<UUID> members, UUID subject,
                          UUID viewer, UUID observed, Function<UUID, Projection> resolve) {
        var rows = new JsonArray();
        if (team == null || subject == null || viewer == null || !members.contains(subject)
                || !(subject.equals(viewer) || subject.equals(observed))) return rows;
        UUID id = trial.fallenBody(team);
        if (id == null) return rows;
        UUID owner = trial.owner(team, id);
        if (owner == null || !members.contains(owner)) return rows;
        var row = new JsonObject();
        row.addProperty("uuid", id.toString());
        Projection projection = resolve.apply(id);
        if (projection != null && projection.uuid() != null) {
            row.addProperty("projectedEntityUuid", projection.uuid().toString());
            if (projection.entityId() > 0) row.addProperty("projectedEntityId", projection.entityId());
        }
        rows.add(row);
        return rows;
    }
}
