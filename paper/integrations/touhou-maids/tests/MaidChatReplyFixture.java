package local.tlmcompat.hybrid;
import com.google.gson.*;
import java.util.List;
public final class MaidChatReplyFixture {
    private static int count;
    private static void check(boolean yes){if(!yes)throw new AssertionError("case "+(count+1));count++;}
    public static void main(String[] args){
        JsonObject reply=JsonParser.parseString("{\"action\":\"follow\",\"requestId\":\"same-request\",\"ok\":true,\"data\":{\"status\":\"applied\",\"goalCompleted\":false,\"observation\":{\"hostKind\":\"original_touhou_little_maid\",\"maidId\":\"original\",\"lifeState\":\"alive\",\"ownerDistance\":2.5}}}").getAsJsonObject();
        check(MaidChatReply.text(reply).equals("QD_MAID "+reply));
        JsonObject context=reply.getAsJsonObject("data").getAsJsonObject("observation"),brain=new JsonObject();brain.addProperty("meaning","long help ".repeat(450));context.add("brain",brain);
        String before=reply.toString(),wire=MaidChatReply.text(reply);check(wire.length()<4000);check(reply.toString().equals(before));
        JsonObject parsed=JsonParser.parseString(wire.substring(8)).getAsJsonObject();check(parsed.get("requestId").getAsString().equals("same-request"));
        JsonObject facts=parsed.getAsJsonObject("data");check(facts.get("status").getAsString().equals("applied")&&!facts.get("goalCompleted").getAsBoolean());
        facts=facts.getAsJsonObject("observation");check(facts.get("maidId").getAsString().equals("original")&&facts.get("lifeState").getAsString().equals("alive")&&facts.get("ownerDistance").getAsDouble()==2.5);
        context.addProperty("unboundedTestFact","x".repeat(5000));wire=MaidChatReply.text(reply);parsed=JsonParser.parseString(wire.substring(8)).getAsJsonObject();
        check(wire.length()<4000&&!parsed.get("ok").getAsBoolean());check(parsed.get("error").getAsString().equals("response_requires_plugin_channel")&&parsed.get("requestId").getAsString().equals("same-request"));
        check(reply.getAsJsonObject("data").getAsJsonObject("observation").get("unboundedTestFact").getAsString().length()==5000);
        String id="22222222-2222-4222-8222-222222222222";
        String speech="我的伙伴 /qdmaid 不是命令";
        JsonObject body=new JsonObject(),data=new JsonObject(),outer=new JsonObject(),item=new JsonObject();
        JsonArray rows=new JsonArray();
        body.addProperty("maidId",id);
        body.addProperty("projectedEntityUuid","11111111-1111-4111-8111-111111111111");
        body.addProperty("reply",speech);
        body.addProperty("nextCommand","/qdmaid receipt "+id+" orig");
        item.addProperty("maidId",id);
        body.add("item",item);
        rows.add(body);
        outer.add("data",data);
        outer.addProperty("requestId","orig");
        data.add("maids",rows);
        JsonObject legacy=MaidChatReply.view(outer,false).getAsJsonObject("data");
        check(legacy.has("maids")&&!legacy.has("companions"));
        var both=legacy.getAsJsonArray("maids").get(0).getAsJsonObject();
        check(both.get("companionId").equals(both.get("maidId")));
        JsonObject current=MaidChatReply.view(outer,true).getAsJsonObject("data");
        check(!current.has("maids")&&current.getAsJsonArray("companions").size()==1);
        var peer=current.getAsJsonArray("companions").get(0).getAsJsonObject();
        check(id.equals(peer.get("companionId").getAsString())&&!peer.has("maidId"));
        check(peer.getAsJsonObject("item").equals(item)&&speech.equals(peer.get("reply").getAsString()));
        check(!body.has("companionId")&&!data.has("companions"));
        check(peer.get("nextCommand").getAsString().equals("/qdcompanion receipt "+id+" orig"));
        check(body.get("nextCommand").getAsString().startsWith("/qdmaid "));
        check(peer.get("projectedEntityUuid").equals(body.get("projectedEntityUuid")));
        check(MaidChatReply.view(current,true).equals(current));
        check(MaidChatReply.guide("{\"guide\":"+body+"}",true).contains("\"companionId\":\""+id+"\""));
        data.remove("maids");
        data.add("observation",body);
        check(MaidChatReply.view(outer,true).getAsJsonObject("data").getAsJsonObject("observation").equals(peer));
        body.addProperty("companionId","33333333-3333-4333-8333-333333333333");
        try {MaidChatReply.view(outer,true);throw new AssertionError();}
        catch(IllegalStateException e){check(e.getMessage().equals("companion_identity_mismatch"));}
        body.remove("companionId");
        body.addProperty("maidId","invalid");
        check(!MaidChatReply.view(body,false).has("companionId"));
        body.addProperty("maidId",id);
        int budget=4000-8-outer.toString().length()-9;
        body.addProperty("pad","p".repeat(budget));
        check(outer.toString().length()+8==4000);
        check(MaidChatReply.envelope(outer,false,false)==outer);
        check(MaidChatReply.envelope(outer,false,true)!=outer);
        body.remove("pad");
        for(String label:List.of("qdmaid","qdcompanion")) {
            String cmd="/"+label+" list abc";
            check(label.equals(MaidChatReply.commandLabel(cmd)));
            check(MaidChatReply.commandLabel("/"+label+"2 list abc")==null);
            check(MaidChatReply.commandLabel(cmd+"\n")==null);
            check(MaidChatReply.commandLabel(cmd+"x".repeat(257-cmd.length()))==null);
            check(label.equals(MaidChatReply.commandLabel(cmd+"x".repeat(256-cmd.length()))));
        }
        var roster = new JsonObject();
        roster.addProperty("action","list");
        roster.addProperty("requestId","list-1");
        var page = new JsonObject();
        roster.add("data",page);
        page.addProperty("page",1);
        page.addProperty("hasMore",true);
        var list = new JsonArray();
        page.add("maids",list);
        for(int i=0;i<8;i++){
            var original=body.deepCopy();
            original.addProperty("name","合成伙伴"+i);
            original.addProperty("taskId","work");
            original.addProperty("appearance","x".repeat(400));
            original.addProperty("ownerOnboarding","甲".repeat(3000));
            list.add(original);
        }
        String originalRoster=roster.toString();
        for(boolean standard : new boolean[]{false,true}) {
            String key=standard?"companions":"maids";
            var bounded=MaidChatReply.envelope(roster,standard,true);
            var channelData=bounded.getAsJsonObject("data");
            check(channelData.get("compactList").getAsBoolean());
            check(bounded.get("requestId").getAsString().equals("list-1"));
            check(channelData.getAsJsonArray(key).size()==8);
            check(channelData.getAsJsonArray(key).get(0).getAsJsonObject().has("appearance"));
            String line=MaidChatReply.text(MaidChatReply.envelope(roster,standard,false));
            check(line.length()<=4000);
            var textData=JsonParser.parseString(line.substring(8)).getAsJsonObject().getAsJsonObject("data");
            check(textData.get("identityOnly").getAsBoolean());
            check(textData.get("page").getAsInt()==1&&textData.get("hasMore").getAsBoolean());
            check(textData.getAsJsonArray(key).size()==8);
            check(textData.getAsJsonArray(key).get(0).getAsJsonObject().has(standard?"companionId":"maidId"));
            check(roster.toString().equals(originalRoster));
        }
        roster.addProperty("action","receipt");
        check(!JsonParser.parseString(MaidChatReply.text(roster).substring(8)).getAsJsonObject().get("ok").getAsBoolean());
        System.out.println("PASS "+count+" chat reply checks");
    }
}
