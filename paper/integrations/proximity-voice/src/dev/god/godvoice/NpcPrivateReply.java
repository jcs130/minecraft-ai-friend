package dev.god.godvoice;

import com.google.gson.JsonObject;
import java.util.UUID;
import net.kyori.adventure.text.Component;

/** The private chat caption and the machine receipt share exactly one identity. */
record NpcPrivateReply(UUID requestId, UUID speakerUuid, UUID recipientUuid, long sentAt, String text,
                       String speakerKind, String speakerName, String speakerAccount, String recipientAccount) {
    static NpcPrivateReply of(UUID requestId, NpcDialoguePolicy.Profile profile, UUID liveId, String liveAccount,
                              UUID recipient, String recipientAccount, long sentAt, String text) {
        // Only NpcConversations.live's owner-verified NumenPlayer has a Java account.
        // A private mailbox can still answer while its body is absent. Never derive an account from a label.
        String account = "numen".equals(profile.kind()) && profile.id().equals(liveId)
                && profile.name().equals(liveAccount) && validAccount(liveAccount) ? liveAccount : null;
        return new NpcPrivateReply(requestId, profile.id(), recipient, sentAt, text, profile.kind(),
                profile.display(), account, validAccount(recipientAccount) ? recipientAccount : null);
    }

    private static boolean validAccount(String name) {
        return name != null && name.matches("[A-Za-z0-9_]{1,16}");
    }

    boolean matches(UUID recipient, boolean sameConnection) {
        return sameConnection && recipientUuid.equals(recipient);
    }

    String messageId() {
        return "qd:npc-private-reply:" + requestId;
    }

    Component caption() {
        return Component.text("[私聊] " + speakerName + "：" + text).insertion(messageId());
    }

    JsonObject payload() {
        var row = new JsonObject();
        row.addProperty("schemaVersion", 1);
        row.addProperty("type", "npc_private_reply");
        row.addProperty("channel", "private");
        row.addProperty("requestId", requestId.toString());
        row.addProperty("messageId", messageId());
        row.addProperty("speakerUuid", speakerUuid.toString());
        row.addProperty("speakerKind", speakerKind);
        row.addProperty("speakerName", speakerName);
        if (speakerAccount != null) row.addProperty("speakerAccount", speakerAccount);
        if (recipientAccount != null) row.addProperty("recipientAccount", recipientAccount);
        row.addProperty("recipientUuid", recipientUuid.toString());
        row.addProperty("sentAt", sentAt);
        row.addProperty("text", text);
        return row;
    }
}
