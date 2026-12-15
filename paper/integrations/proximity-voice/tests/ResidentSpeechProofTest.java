package dev.god.godvoice;

import java.util.UUID;

public final class ResidentSpeechProofTest {
    private static int checks;
    private static void check(boolean value) {
        ++checks;
        if (!value) throw new AssertionError("speech check " + checks);
    }
    private static void rejects(Runnable r) {
        try { r.run(); } catch (IllegalArgumentException expected) { ++checks; return; }
        throw new AssertionError("invalid proof accepted");
    }
    public static void main(String[] args) {
        var actor = UUID.randomUUID();
        var sender = UUID.randomUUID();
        var recipient = UUID.randomUUID();
        var channel = UUID.randomUUID();
        var world = UUID.randomUUID();
        var voice = NpcDialoguePolicy.speechId(actor,"op_01");
        String key = "minecraft:overworld";
        long start = 1_797_331_383_950L;
        var proof = new ResidentSpeechProof(voice,actor,sender,recipient,channel,key,world,16,start - 794,start);
        var active = proof.active("试炼管理员·祁岳","小心！有沼骸靠近！");
        check(active.get("actorUuid").getAsString().equals(actor.toString()));
        check(active.get("senderUuid").getAsString().equals(sender.toString()));
        check(active.get("channelId").getAsString().equals(channel.toString()));
        check(active.get("recipientUuid").getAsString().equals(recipient.toString()));
        check(active.get("messageId").getAsString().equals("qdv:" + voice));
        check(active.get("speechId").getAsString().equals(voice.toString()));
        check(active.get("type").getAsString().equals("npc_spoken_text"));
        check(active.get("state").getAsString().equals("active"));
        check(active.get("transport").getAsString().equals("simple_voice_chat_entity"));
        check(active.get("speakerKind").getAsString().equals("villager"));
        check(active.get("scope").getAsString().equals("nearby"));
        check(active.get("text").getAsString().equals("小心！有沼骸靠近！"));
        check(active.get("worldKey").getAsString().equals(key));
        check(active.get("worldUuid").getAsString().equals(world.toString()));
        check(active.get("expiresAt").getAsLong() == start + 35_000);
        check(proof.valid(world,sender,16*16,start));
        check(proof.valid(world,sender,0,start+34999));
        check(!proof.valid(world,sender,0,start+35000));
        check(!proof.valid(world,sender,0,start-1));
        check(!proof.valid(UUID.randomUUID(),sender,1,start));
        check(!proof.valid(world,actor,1,start));
        check(!proof.valid(world,sender,256.1,start));
        check(!proof.valid(world,sender,Double.NaN,start));
        check(!proof.valid(world,sender,-1,start));
        var revoke = proof.revoke(start+500);
        check(revoke.get("endedAt").getAsLong()==start+500);
        check(revoke.get("state").getAsString().equals("revoked"));
        check(revoke.get("speechId").equals(active.get("speechId")));
        check(revoke.get("channelId").equals(active.get("channelId")));
        check(!revoke.has("speakerName")&&!revoke.has("text"));
        check(proof.revoke(start+60000).get("endedAt").getAsLong()==start+35000);
        check(!voice.equals(NpcDialoguePolicy.speechId(actor,"op_02")));
        check(!voice.equals(NpcDialoguePolicy.speechId(sender,"op_01")));
        rejects(()->proof.active("A","hi\nB"));
        rejects(()->proof.active("A","b".repeat(201)));
        rejects(()->proof.active("","hello"));
        rejects(()->new ResidentSpeechProof(voice,actor,sender,recipient,channel,key,world,0,start,start));
        rejects(()->new ResidentSpeechProof(voice,actor,sender,recipient,channel,key,world,16,start+1,start));
        rejects(()->new ResidentSpeechProof(voice,actor,sender,recipient,channel,key,world,16,start-15001,start));
        rejects(()->new ResidentSpeechProof(voice,actor,sender,actor,channel,key,world,16,start,start));
        rejects(()->new ResidentSpeechProof(voice,actor,sender,recipient,channel,"overworld",world,16,start,start));
        System.out.println("ResidentSpeechProofTest passed=" + checks);
    }
}
