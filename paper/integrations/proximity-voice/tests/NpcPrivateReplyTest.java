package dev.god.godvoice;

import java.util.Set;
import java.util.UUID;
import net.kyori.adventure.text.TextComponent;

public final class NpcPrivateReplyTest {
    public static void main(String[] args) {
        UUID request = UUID.fromString("dda5b541-4000-4cd0-9ba8-c32906c6881b");
        UUID speaker = UUID.fromString("352438e1-53a0-4094-be17-545b6ee9465d");
        UUID recipient = UUID.fromString("5426fcdd-797e-4645-adf0-8a18368a9e20");
        String text = "好，我们走北门。";
        var profile = new NpcDialoguePolicy.Profile(speaker, UUID.randomUUID(), "numen", "Scout_7", "voice",
                24, java.util.List.of("巡路人"));
        var reply = NpcPrivateReply.of(request, profile, speaker, "Scout_7", recipient, "ag_Test", 1_797_069_120_000L, text);
        var row = reply.payload();
        equal(row.keySet(), Set.of("schemaVersion", "type", "channel", "requestId", "messageId", "speakerUuid", "recipientUuid", "sentAt", "text",
                "speakerKind", "speakerName", "speakerAccount", "recipientAccount"));
        equal(row.get("schemaVersion").getAsInt(), 1);
        equal(row.get("type").getAsString(), "npc_private_reply");
        equal(row.get("channel").getAsString(), "private");
        equal(row.get("requestId").getAsString(), request.toString());
        equal(row.get("messageId").getAsString(), "qd:npc-private-reply:" + request);
        equal(row.get("speakerUuid").getAsString(), speaker.toString());
        equal(row.get("recipientUuid").getAsString(), recipient.toString());
        equal(row.get("sentAt").getAsLong(), 1_797_069_120_000L);
        equal(row.get("text").getAsString(), text);
        equal(row.get("speakerKind").getAsString(), "numen");
        equal(row.get("speakerName").getAsString(), "巡路人");
        equal(row.get("speakerAccount").getAsString(), "Scout_7");
        equal(row.get("recipientAccount").getAsString(), "ag_Test");
        equal(reply.matches(speaker, true), false);
        equal(reply.matches(recipient, false), false);
        equal(reply.matches(recipient, true), true);
        var caption = (TextComponent) reply.caption();
        equal(caption.content(), "[私聊] 巡路人：" + text);
        equal(caption.insertion(), row.get("messageId").getAsString());
        var absent = NpcPrivateReply.of(request, profile, null, null, recipient, null, reply.sentAt(), text);
        equal(absent.caption().insertion(), caption.insertion());
        equal(absent.payload().has("speakerAccount"), false);
        equal(absent.payload().has("recipientAccount"), false);
        var wrong = NpcPrivateReply.of(request, profile, recipient, "Scout_7", recipient, "ag_Test", reply.sentAt(), text);
        equal(wrong.payload().has("speakerAccount"), false);
        equal(NpcPrivateReply.of(request, profile, speaker, "Different", recipient, "ag_Test", reply.sentAt(), text)
                .payload().has("speakerAccount"), false);
        var maid = new NpcDialoguePolicy.Profile(speaker, UUID.randomUUID(), "maid", "Scout_7", "voice",
                24, java.util.List.of("巡路人"));
        equal(NpcPrivateReply.of(request, maid, speaker, "Scout_7", recipient, "ag_Test", reply.sentAt(), text)
                .payload().has("speakerAccount"), false);
        if (NpcPrivateReply.of(recipient, profile, speaker, "Scout_7", recipient, "ag_Test", reply.sentAt(), text)
                .messageId().equals(reply.messageId())) {
            throw new AssertionError("Two original requests share one message ID");
        }
        System.out.println("NpcPrivateReplyTest passed");
    }

    private static void equal(Object actual, Object expected) {
        if (!actual.equals(expected)) throw new AssertionError(actual + " != " + expected);
    }
}
