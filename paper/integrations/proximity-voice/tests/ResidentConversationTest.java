package dev.god.godvoice;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import com.sun.net.httpserver.HttpServer;
import java.io.IOException;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicReference;

public final class ResidentConversationTest {
    static final UUID FOLK=UUID.fromString("00000000-0000-4000-8000-000000000011");
    static final UUID SERVICE=UUID.fromString("00000000-0000-4000-8000-000000000012");
    static final UUID PLAYER=UUID.fromString("00000000-0000-4000-8000-000000000013");
    static final UUID BODY=UUID.fromString("00000000-0000-4000-8000-000000000014");
    static int checks;

    static void check(boolean value,String info) {
        if (!value) throw new AssertionError(info);
        checks++;
    }

    public static void main(String[] args) throws Exception {
        var queue=new ResidentTurnQueue<String>(2,2,3);
        check(queue.offer(FOLK,"F1") && queue.offer(FOLK,"F2"),"same resident queues in order");
        check(!queue.offer(FOLK,"F3"),"bounded per-resident backlog");
        check(queue.offer(SERVICE,"S1")&&!queue.offer(PLAYER,"P1"),"independent lane and total bound");
        var first=queue.poll();
        var service=queue.poll();
        check(first.value().equals("F1")&&service.value().equals("S1"),"queued folk turn cannot block service resident");
        check(queue.poll()==null,"concurrency limited across residents");
        check(queue.complete(service)&&queue.poll()==null,"same resident waits for its original active turn");
        check(queue.remove("F1"::equals).equals(java.util.List.of(first)),"expired active turn removed once");
        check(!queue.complete(first),"late original worker completion cannot deliver again");
        var second=queue.poll();
        check(second.value().equals("F2")&&queue.complete(second)&&queue.poll()==null,"FIFO after expiry");
        var receipt=ResidentConversationTurns.receipt(FOLK,PLAYER,"original");
        check(receipt.equals(ResidentConversationTurns.receipt(FOLK,PLAYER,"original")),"original ID stable");
        check(!receipt.equals(ResidentConversationTurns.receipt(SERVICE,PLAYER,"original")),"actor receipt separation");
        check(!receipt.equals(ResidentConversationTurns.receipt(FOLK,SERVICE,"original")),"speaker receipt separation");
        var temp=Files.createTempDirectory("qd-resident-voice-");
        var roster=temp.resolve("resident-roster.json");
        var token=temp.resolve("test.key");
        Files.writeString(token,"t".repeat(32));
        String fixture="""
                {"schema":1,"residents":[
                  {"characterId":"%s","displayName":"禾铃","personality":"农人","voice":"f-test",
                    "aliases":{"text":[],"spoken":[]},"driver":"folkways_native","capabilities":["dialogue","nearby_voice"],
                    "body":{"kind":"folkways","residentId":"farmer-01","uuid":"%s","world":"qiandengji:folkways_settlement","colonyId":"%s"}},
                  {"characterId":"%s","displayName":"克莱因","personality":"导师","voice":"s-test",
                    "aliases":{"text":[],"spoken":[]},"driver":"service_villager","capabilities":["dialogue"],
                    "body":{"kind":"villager","residentId":"aincrad_mentor","uuid":"%s","world":"minecraft:aincrad","anchor":[-3,67,11]}}
                ]}
                """.formatted(FOLK,BODY,PLAYER,SERVICE,FOLK);
        try {
            check(ResidentDialogueRoster.read(temp,temp.resolve("npc-voices.json")).roles().isEmpty(),"missing roster grants no resident authority");
            Files.writeString(roster,fixture);
            var loaded=ResidentDialogueRoster.read(temp,temp.resolve("npc-voices.json"));
            var folk=loaded.roles().get(BODY);
            var fixed=loaded.roles().get(FOLK);
            check(loaded.profiles().size()==2 && folk.folkways() && folk.voice() && PLAYER.equals(folk.colony()),"canonical Folkways identity wired");
            check(fixed.service() && !fixed.voice() && fixed.dialogue() && fixed.inWorld("minecraft:aincrad"),"service dialogue differs from SVC capability");
            check(fixed.anchor().at(-2,67,12)&&!fixed.anchor().at(0,67,11),"service cannot appear at an unrelated station");
            Files.writeString(roster,fixture.replace(fixed.character().toString(),folk.character().toString()));
            try {
                ResidentDialogueRoster.read(temp,temp.resolve("npc-voices.json"));
                throw new AssertionError("Duplicate character allowed");
            } catch (IllegalArgumentException expected) { checks++; }
            checkRosterCapacity(roster,temp.resolve("npc-voices.json"));
            http(token);
            receiptRestart(temp.resolve("receipts"));
        } finally {
            Files.deleteIfExists(token);
            Files.deleteIfExists(roster);
            Files.deleteIfExists(temp.resolve("npc-voices.json"));
            Files.deleteIfExists(temp);
        }
        System.out.println("Unified resident conversation: "+checks+" checks passed");
    }

    private static void checkRosterCapacity(java.nio.file.Path roster,java.nio.file.Path legacy) throws IOException {
        var root=new JsonObject();
        root.addProperty("schema",1);
        var residents=new JsonArray();
        root.add("residents",residents);
        var old=new JsonObject();
        old.addProperty("schema",1);
        var oldProfiles=new JsonArray();
        old.add("roles",oldProfiles);
        for (int id=1; id<=NpcDialoguePolicy.LEGACY_PROFILE_LIMIT; id++) {
            var profile=new JsonObject();
            profile.addProperty("id",new UUID(3,id).toString());
            profile.addProperty("ownerId",new UUID(4,id).toString());
            profile.addProperty("kind","maid");
            profile.addProperty("name","legacy-"+id);
            profile.addProperty("voice","test-voice");
            oldProfiles.add(profile);
        }
        Files.writeString(legacy,old.toString());
        for (int id=1; id<=ResidentDialogueRoster.CANONICAL_RESIDENT_LIMIT+1; id++) {
            var resident=new JsonObject();
            resident.addProperty("characterId",new UUID(1,id).toString());
            resident.addProperty("displayName","resident-"+id);
            resident.addProperty("personality","L".repeat(512));
            resident.addProperty("voice","test-voice");
            resident.addProperty("driver","hosted_villager");
            var aliases=new JsonObject();
            aliases.add("text",new JsonArray());
            aliases.add("spoken",new JsonArray());
            resident.add("aliases",aliases);
            var capabilities=new JsonArray();
            capabilities.add("dialogue");
            resident.add("capabilities",capabilities);
            var body=new JsonObject();
            body.addProperty("kind","villager");
            body.addProperty("residentId","resident-"+id);
            body.addProperty("uuid",new UUID(2,id).toString());
            resident.add("body",body);
            residents.add(resident);
            if (id==200 || id==ResidentDialogueRoster.CANONICAL_RESIDENT_LIMIT) {
                Files.writeString(roster,root.toString());
                var loaded=ResidentDialogueRoster.read(roster.getParent(),legacy);
                check(loaded.roles().size()==id && loaded.profiles().size()==id+NpcDialoguePolicy.LEGACY_PROFILE_LIMIT,
                        id+" residents and separate legacy profiles are loaded");
                check(loaded.roles().containsKey(new UUID(2,id)) && loaded.profiles().containsKey(new UUID(3,32)),
                        "last canonical body and last independent voice profile are retained");
            }
        }
        Files.writeString(roster,root.toString());
        try {
            ResidentDialogueRoster.read(roster.getParent(),legacy);
            throw new AssertionError("Canonical roster limit exceeded");
        } catch (IllegalArgumentException excess) {
            check("RESIDENT_ROSTER_LIMIT".equals(excess.getMessage()),"roster rejects 2049 canonical residents");
        }
    }

    private static void receiptRestart(java.nio.file.Path directory) throws IOException {
        Files.createDirectory(directory);
        try {
            var archive=new ResidentOutcomeArchive(directory);
            var turn=new ResidentDialogueContract.Request("delivered",FOLK,BODY,PLAYER,"chat",100,"private text",
                    "minecraft:aincrad","minecraft:none",500,0,FolkwaysWorksiteFacts.EMPTY);
            var terminal=turn.identity();
            terminal.addProperty("outcome","reply_delivered");
            var id=ResidentConversationTurns.receipt(FOLK,PLAYER,turn.event());
            var pending=directory.resolve(id+".json");
            Files.writeString(pending,terminal.toString());
            archive.remember(pending,terminal);
            archive.finish(pending,false);
            check(Files.isRegularFile(directory.resolve(id+".done")) && !Files.exists(pending),
                    "a reported terminal stops delivery retries but keeps its original receipt");
            var restarted=new ResidentOutcomeArchive(directory);
            restarted.load();
            var original=restarted.lookup(PLAYER,id);
            check(original!=null && original.event().equals(turn.event()) && original.outcome().equals("reply_delivered")
                    && original.character().equals(FOLK) && original.body().equals(BODY),"offline restart restores terminal receipt and idempotency key");
            check(restarted.lookup(SERVICE,id)==null,"another player cannot read the original receipt");

            terminal.addProperty("eventId","unfinished");
            terminal.addProperty("outcome","accepted");
            var unfinished=ResidentConversationTurns.receipt(FOLK,PLAYER,"unfinished");
            Files.writeString(directory.resolve(unfinished+".json"),terminal.toString());
            terminal.addProperty("eventId","timed-out");
            terminal.addProperty("outcome","timed_out");
            var unsent=ResidentConversationTurns.receipt(FOLK,PLAYER,"timed-out");
            Files.writeString(directory.resolve(unsent+".json"),terminal.toString());
            var resumed=new ResidentOutcomeArchive(directory);
            resumed.load();
            check(resumed.lookup(PLAYER,unfinished)==null,"half-completed acceptance is not restored");
            check(resumed.lookup(PLAYER,unsent)!=null && resumed.lookup(PLAYER,unsent).outcome().equals("timed_out"),
                    "actual terminal already saved in the outbox survives before the remote acknowledgement");

            terminal.addProperty("eventId","observed-fallback");
            terminal.addProperty("outcome","observed_reply");
            var observedId=ResidentConversationTurns.receipt(FOLK,PLAYER,"observed-fallback");
            var observedPending=directory.resolve(observedId+".json");
            Files.writeString(observedPending,terminal.toString());
            archive.remember(observedPending,terminal);
            archive.finish(observedPending,false);
            var afterObserved=new ResidentOutcomeArchive(directory);
            afterObserved.load();
            check(afterObserved.lookup(PLAYER,observedId)!=null && afterObserved.lookup(PLAYER,observedId).outcome().equals("observed_reply"),
                    "observed fallback reply receipt survives restart");

            Files.setLastModifiedTime(directory.resolve(id+".done"),java.nio.file.attribute.FileTime.fromMillis(
                    System.currentTimeMillis()-java.time.Duration.ofDays(8).toMillis()));
            var afterRetention=new ResidentOutcomeArchive(directory);
            afterRetention.load();
            check(afterRetention.lookup(PLAYER,id)==null && !Files.exists(directory.resolve(id+".done")),
                    "completed receipt expiry prunes expired metadata");
        } finally {
            try(var paths=Files.list(directory)) {
                for (var file:paths.toList()) Files.deleteIfExists(file);
            }
            Files.deleteIfExists(directory);
        }
    }

    private static void http(java.nio.file.Path token) throws Exception {
        var requests=new AtomicReference<JsonObject>();
        var reports=new AtomicReference<JsonObject>();
        var server=HttpServer.create(new InetSocketAddress("127.0.0.1",0),0);
        server.createContext("/v1/resident/decide", exchange->{
            var row=JsonParser.parseString(new String(exchange.getRequestBody().readAllBytes(),StandardCharsets.UTF_8)).getAsJsonObject();
            requests.set(row);
            String reply=row.get("eventId").getAsString().equals("alien") ? "another" : row.get("eventId").getAsString();
            var result=new JsonObject();
            result.addProperty("schemaVersion",1);
            result.addProperty("eventId",reply);
            var decision=new JsonObject();
            decision.addProperty("kind","reply");
            decision.addProperty("text","我在这里。");
            result.add("decision",decision);
            byte[] bytes=result.toString().getBytes(StandardCharsets.UTF_8);
            exchange.sendResponseHeaders(200,bytes.length);
            exchange.getResponseBody().write(bytes);
            exchange.close();
        });
        server.createContext("/v1/resident/outcome",exchange->{
            reports.set(JsonParser.parseString(new String(exchange.getRequestBody().readAllBytes(),StandardCharsets.UTF_8)).getAsJsonObject());
            exchange.sendResponseHeaders(204,-1);
            exchange.close();
        });
        server.start();
        try {
            var rpc=new ResidentDialogueContract("http://127.0.0.1:"+server.getAddress().getPort()+"/v1/resident/decide",token);
            var request=new ResidentDialogueContract.Request("original",FOLK,BODY,PLAYER,"chat",100,"你好",
                    "minecraft:aincrad","minecraft:none",500,0,FolkwaysWorksiteFacts.EMPTY);
            var reply=rpc.decide(request);
            check(reply.text().equals("我在这里。")&&reply.reuseAudio()==ResidentDialogueContract.AudioReuse.NONE,
                    "actual loopback gateway reply without opt-in");
            var decision=new JsonObject();
            decision.addProperty("kind","reply");
            decision.addProperty("text","这条路通往公会。");
            var wire=new JsonObject();
            wire.addProperty("schemaVersion",1);
            wire.addProperty("eventId","original");
            wire.add("decision",decision);
            decision.addProperty("reuseAudio","shared");
            check(ResidentDialogueContract.parse(wire.toString(),"original").reuseAudio()==ResidentDialogueContract.AudioReuse.SHARED,
                    "approved authored line enables shared compiled audio");
            decision.addProperty("reuseAudio","private");
            check(ResidentDialogueContract.parse(wire.toString(),"original").reuseAudio()==ResidentDialogueContract.AudioReuse.PRIVATE,
                    "observed history enables only listener-bound compiled audio");
            for (String invalid : Set.of("public","true","cached")) {
                decision.addProperty("reuseAudio",invalid);
                try { ResidentDialogueContract.parse(wire.toString(),"original"); throw new AssertionError("Invalid audio scope accepted"); }
                catch (IOException expected) { checks++; }
            }
            var requestPacket=requests.get();
            check(requestPacket.get("characterId").getAsString().equals(FOLK.toString())
                    && requestPacket.get("bodyUuid").getAsString().equals(BODY.toString())
                    && requestPacket.get("speakerUuid").getAsString().equals(PLAYER.toString()),"canonical body and speaker preserved over HTTP");
            check(!requestPacket.has("persona")&&!requestPacket.has("conciseMemory")&&!requestPacket.has("worksites"),
                    "private memory lives behind shared gateway and absent facts stay absent");
            var bad=new ResidentDialogueContract.Request("alien",FOLK,BODY,PLAYER,"chat",100,"你好",
                    "minecraft:aincrad","minecraft:none",500,0,FolkwaysWorksiteFacts.EMPTY);
            try { rpc.decide(bad); throw new AssertionError("Wrong event returned"); }
            catch (IOException expected) { checks++; }
            var terminal=request.identity();
            terminal.addProperty("outcome","timed_out");
            rpc.outcome(terminal);
            check(reports.get().keySet().equals(Set.of("schemaVersion","eventId","characterId","bodyUuid","speakerUuid","outcome")),
                    "terminal ledger contains no utterance, reply or credential");
            check(reports.get().get("outcome").getAsString().equals("timed_out"),"exact outcome delivered on original event");
        } finally {
            server.stop(0);
        }
    }
}
