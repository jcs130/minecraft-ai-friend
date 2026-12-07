package dev.god.godvoice;

import com.google.gson.JsonParser;
import java.io.IOException;
import java.net.InetSocketAddress;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpTimeoutException;
import java.time.Duration;
import com.sun.net.httpserver.HttpServer;
import net.kyori.adventure.text.TextComponent;
import java.util.List;
import java.util.UUID;

public final class FolkwaysDialogueBoundaryTest {
    private static int checks;
    private static final UUID BODY=UUID.fromString("2728e064-3b52-46b0-9119-8ea51cb4ba78");
    private static final UUID SPEAKER=UUID.fromString("da05120e-28ee-4d12-a83a-88504a6f0a74");
    private static final String EVENT="addressed_voice_qa_2728e064-3b52-46b0-9119-8ea51cb4ba78";
    private static final String ROLE="""
        {"schema":1,"roles":[{"id":"2728e064-3b52-46b0-9119-8ea51cb4ba78","kind":"folkways",
        "name":"Gile West","residentId":"folkways-qa-gile","voice":"qdj-public-garden-improviser",
        "range":8,"aliases":["吉尔"],"spokenAliases":["吉尔"]}]}
        """;

    @FunctionalInterface interface Checked { void run() throws Exception; }
    private static void require(boolean condition,String label){
        if(!condition)throw new AssertionError(label);
        checks++;
    }
    private static void rejected(Class<? extends Exception> type,Checked operation) throws Exception {
        try{operation.run();}
        catch(Exception denied){if(!type.isInstance(denied))throw denied;checks++;return;}
        throw new AssertionError("Expected rejection");
    }

    public static void main(String[] args) throws Exception {
        var parsed=NpcDialoguePolicy.profiles(JsonParser.parseString(ROLE).getAsJsonObject());
        var profile=parsed.get(BODY);
        require(profile.folkways()&&profile.residentLane()&&profile.range()==8,"native kind, bounded hearing");
        require(NpcDialoguePolicy.addressed(parsed.values(),"吉尔，你好",true).profile().id().equals(BODY),"spoken alias routes original");
        require(NpcDialoguePolicy.addressed(parsed.values(),"今天的天气",true)==null,"no arbitrary public text route");
        require(NpcDialoguePolicy.folkwaysNearbyText(NpcDialoguePolicy.ESSENTIALS_LOCAL_CHAT_EVENT,48),
            "Essentials local event can reach addressed Folkways");
        require(!NpcDialoguePolicy.folkwaysNearbyText(NpcDialoguePolicy.ESSENTIALS_LOCAL_CHAT_EVENT,0),
            "missing local radius fails closed");
        require(!NpcDialoguePolicy.folkwaysNearbyText("net.essentialsx.api.v2.events.chat.GlobalChatEvent",48),
            "Essentials global chat fails closed");
        require(!NpcDialoguePolicy.folkwaysNearbyText("io.papermc.paper.event.player.AsyncChatEvent",48),
            "Paper chat without confirmed Essentials scope fails closed");
        require(!FolkwaysTurns.isFolkwaysBody(null),"missing original native body denied");
        require(!FolkwaysTurns.resting(null),"unavailable body is not a sleeping body");
        require(FolkwaysTurns.receipt(EVENT).equals(FolkwaysTurns.receipt(EVENT)),"same original event keeps its receipt");
        require(!FolkwaysTurns.receipt(EVENT).equals(FolkwaysTurns.receipt(EVENT+"_another")),"reply receipts distinguish events");
        for(String alteration:List.of(ROLE.replace("\"range\":8","\"range\":9"),
            ROLE.replace("\"range\":8","\"range\":8,\"serviceCounter\":\"guild-receptionist\""),
            ROLE.replace("\"range\":8","\"range\":8,\"ownerId\":\"da05120e-28ee-4d12-a83a-88504a6f0a74\""))){
            rejected(IllegalArgumentException.class,()->NpcDialoguePolicy.profiles(JsonParser.parseString(alteration).getAsJsonObject()));
        }
        long now=System.currentTimeMillis();
        require(FolkwaysDialogueContract.fresh(now,now+23999),"valid boundary");
        require(!FolkwaysDialogueContract.fresh(now,now+24000),"expired boundary");
        var turn=new FolkwaysDialogueContract.Turn(EVENT,"folkways-qa-gile",BODY,SPEAKER,"吉尔",
            "folkways_vanilla:resident","minecraft:overworld",now,3000,0,"语气温和","你好，今天怎么样？","voice");
        var payload=FolkwaysDialogueContract.observe(turn,List.of());
        require(payload.get("eventId").getAsString().equals(EVENT)&&payload.get("channel").getAsString().equals("voice"),"original channel and event ID");
        require(payload.get("bodyUuid").getAsString().equals(BODY.toString())&&payload.get("speakerUuid").getAsString().equals(SPEAKER.toString()),"body/speaker partition");
        String accepted="{\"schemaVersion\":1,\"eventId\":\""+EVENT+"\",\"decision\":{\"kind\":\"reply\",\"text\":\"你好。\"}}";
        require(FolkwaysDialogueContract.parse(accepted,EVENT).equals("你好。"),"accept exact reply");
        rejected(IOException.class,()->FolkwaysDialogueContract.parse(accepted,"alien"));
        rejected(IOException.class,()->FolkwaysDialogueContract.parse(accepted.replace("你好。","/execute"),EVENT));
        rejected(IllegalArgumentException.class,()->FolkwaysDialogueContract.loopback("http://localhost:29636/v1/villager/decide","/v1/villager/decide"));
        var receipt = FolkwaysTurns.receipt(EVENT);
        var notice = (TextComponent) FolkwaysTurns.Outcome.TIMED_OUT.message("吉尔", receipt);
        require(notice.content().contains("回复超时") && notice.content().contains(receipt.toString().substring(0, 8))
                && ((TextComponent) notice.hoverEvent().value()).content().equals(receipt.toString()),
                "terminal timeout message has the original receipt");
        require(((TextComponent) FolkwaysTurns.Outcome.AUDIENCE_CHANGED.message("吉尔", receipt)).content()
                .contains("回到居民身边"), "movement produces a receipt without the private answer");
        require(FolkwaysTurns.Outcome.REPLIED.message("吉尔", receipt)==null
                && FolkwaysTurns.Outcome.DISCONNECTED.message("吉尔", receipt)==null,
                "successful replies and disconnected sessions do not get extra player messages");
        httpOutcomes();
        System.out.println("Folkways voice identity/routing: "+checks+" checks passed");
    }
    private static void httpOutcomes() throws Exception {
        var server=HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        server.createContext("/unavailable", exchange -> {
            exchange.sendResponseHeaders(503,-1);
            exchange.close();
        });
        server.createContext("/slow", exchange -> {
            try { Thread.sleep(400); }
            catch (InterruptedException interrupted) { Thread.currentThread().interrupt(); }
            exchange.close();
        });
        server.start();
        try (var http=HttpClient.newHttpClient()) {
            String base="http://127.0.0.1:"+server.getAddress().getPort();
            var unavailable=HttpRequest.newBuilder(URI.create(base+"/unavailable")).timeout(Duration.ofSeconds(2)).build();
            try {
                FolkwaysDialogueContract.exchange(http,unavailable,128,"test");
                throw new AssertionError("Expected HTTP failure");
            } catch(FolkwaysDialogueContract.HttpFailure error) {
                require(error.status()==503,"known HTTP status preserved without reading response details");
            }
            var slow=HttpRequest.newBuilder(URI.create(base+"/slow")).timeout(Duration.ofMillis(100)).build();
            rejected(HttpTimeoutException.class,()->FolkwaysDialogueContract.exchange(http,slow,128,"test"));
        } finally {
            server.stop(0);
        }
    }

}
