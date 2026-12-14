package dev.god.godvoice;

import com.google.gson.JsonObject;
import java.util.UUID;
import net.kyori.adventure.text.Component;
import org.bukkit.entity.Entity;
import org.bukkit.entity.Player;

/** One receiver's metadata for an existing Numen caption. Never a player chat signature. */
record NpcNearbyMessage(UUID requestId, UUID speechRequestId, UUID speakerUuid, String speakerName,
                        UUID recipientUuid, UUID worldUuid, String worldKey, double x, double y, double z,
                        long occurredAt, long observedAt, String origin, String text) {
    static NpcNearbyMessage sample(Player recipient, Entity source, NpcDialoguePolicy.Profile profile,
                                   UUID request, boolean social, boolean speech, String text,
                                   long occurredAt, long observedAt) {
        if (!profile.kind().equals("numen") || !(source instanceof Player actor)
                || !actor.getUniqueId().equals(profile.id()) || actor.isInvisible()
                || actor.isDead() || !actor.isValid() || actor.getGameMode() == org.bukkit.GameMode.SPECTATOR
                || !NpcDialoguePolicy.fresh(occurredAt, observedAt)
                || !NpcConversations.hearsNearbyListener(recipient, actor, profile)) return null;
        var location = actor.getLocation();
        var world = location.getWorld();
        if (world == null || !world.equals(recipient.getWorld()) || !Double.isFinite(location.getX())
                || !Double.isFinite(location.getY()) || !Double.isFinite(location.getZ())) return null;
        UUID audio = !speech ? null : social ? NpcDialoguePolicy.speechId(profile.id(), "social_" + request) : request;
        return new NpcNearbyMessage(request, audio, profile.id(), profile.display(), recipient.getUniqueId(),
                world.getUID(), world.getKey().toString(), location.getX(), location.getY(), location.getZ(),
                occurredAt, observedAt, social ? "social_reply" : "hosted_speech", text);
    }

    String messageId() {
        return "qd:npc-nearby:" + origin + ":" + speakerUuid + ":" + requestId;
    }

    Component caption() {
        return Component.text("[附近] " + speakerName + "：" + text).insertion(messageId());
    }

    JsonObject payload() {
        var row = new JsonObject();
        row.addProperty("schemaVersion", 1);
        row.addProperty("type", "npc_nearby_message");
        row.addProperty("channel", "nearby");
        row.addProperty("origin", origin);
        row.addProperty("requestId", requestId.toString());
        row.addProperty("messageId", messageId());
        if (speechRequestId != null) row.addProperty("speechRequestId", speechRequestId.toString());
        row.addProperty("speakerKind", "numen");
        row.addProperty("speakerUuid", speakerUuid.toString());
        row.addProperty("speakerName", speakerName);
        row.addProperty("recipientUuid", recipientUuid.toString());
        row.addProperty("worldKey", worldKey);
        row.addProperty("worldUuid", worldUuid.toString());
        var position = new JsonObject();
        position.addProperty("x", x);
        position.addProperty("y", y);
        position.addProperty("z", z);
        row.add("position", position);
        row.addProperty("occurredAt", occurredAt);
        row.addProperty("observedAt", observedAt);
        row.addProperty("text", text);
        row.addProperty("trusted", false);
        return row;
    }
}
