package dev.god.godvoice;

import com.google.gson.JsonObject;
import java.util.UUID;
import net.kyori.adventure.text.Component;

/** The private chat caption and the machine receipt share exactly one identity. */
record NpcPrivateReply(UUID requestId, UUID speakerUuid, UUID recipientUuid, long sentAt, String text) {
    String messageId() {
        return "qd:npc-private-reply:" + requestId;
    }

    Component caption(String speakerDisplay) {
        return Component.text("[私聊] " + speakerDisplay + "：" + text).insertion(messageId());
    }

    JsonObject payload() {
        var row = new JsonObject();
        row.addProperty("schemaVersion", 1);
        row.addProperty("type", "npc_private_reply");
        row.addProperty("channel", "private");
        row.addProperty("requestId", requestId.toString());
        row.addProperty("messageId", messageId());
        row.addProperty("speakerUuid", speakerUuid.toString());
        row.addProperty("recipientUuid", recipientUuid.toString());
        row.addProperty("sentAt", sentAt);
        row.addProperty("text", text);
        return row;
    }
}
