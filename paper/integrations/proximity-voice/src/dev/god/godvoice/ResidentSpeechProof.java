package dev.god.godvoice;

import com.google.gson.JsonObject;
import java.util.UUID;

/** One caption already delivered to one listener. No proof of playback or player authorship. */
record ResidentSpeechProof(UUID speechId, UUID actor, UUID sender, UUID recipient, UUID channel,
                           String world, UUID worldId, double range, long occurredAt, long issuedAt) {
    static final long TTL_MS = 35_000;
    ResidentSpeechProof {
        if (speechId==null || actor==null || sender==null || recipient==null || channel==null
                || recipient.equals(sender) || recipient.equals(actor) || worldId==null
                || world==null || !world.matches("[a-z0-9_.-]+:[a-z0-9_./-]{1,128}")
                || !Double.isFinite(range) || range<=0 || range>128 || occurredAt<=0
                || issuedAt>Long.MAX_VALUE-TTL_MS || !NpcDialoguePolicy.fresh(occurredAt,issuedAt))
            throw new IllegalArgumentException("invalid_resident_speech");
    }

    boolean valid(UUID currentWorld,UUID currentSender,double distanceSquared,long now) {
        return worldId.equals(currentWorld) && sender.equals(currentSender)
                && now>=issuedAt && now<issuedAt+TTL_MS
                && distanceSquared>=0 && distanceSquared<=range*range;
    }

    private JsonObject envelope(String state) {
        var row=new JsonObject();
        row.addProperty("schemaVersion",1);
        row.addProperty("type","npc_spoken_text");
        row.addProperty("state",state);
        row.addProperty("transport","simple_voice_chat_entity");
        row.addProperty("scope","nearby");
        row.addProperty("speakerKind","villager");
        row.addProperty("speechId",speechId.toString());
        row.addProperty("messageId","qdv:"+speechId);
        row.addProperty("actorUuid",actor.toString());
        row.addProperty("senderUuid",sender.toString());
        row.addProperty("recipientUuid",recipient.toString());
        row.addProperty("channelId",channel.toString());
        row.addProperty("worldKey",world);
        row.addProperty("worldUuid",worldId.toString());
        row.addProperty("range",range);
        row.addProperty("occurredAt",occurredAt);
        row.addProperty("issuedAt",issuedAt);
        row.addProperty("expiresAt",issuedAt+TTL_MS);
        return row;
    }

    JsonObject active(String name,String text) {
        if(name==null||name.isBlank()||name.length()>64||name.codePoints().anyMatch(Character::isISOControl)
                ||text==null||text.isBlank()||text.length()>200||text.codePoints().anyMatch(Character::isISOControl))
            throw new IllegalArgumentException("invalid_resident_caption");
        var row=envelope("active");
        row.addProperty("speakerName",name);
        row.addProperty("text",text);
        return row;
    }
    JsonObject revoke(long now) {
        var row=envelope("revoked");
        row.addProperty("endedAt",Math.clamp(now,issuedAt,issuedAt+TTL_MS));
        return row;
    }
}
