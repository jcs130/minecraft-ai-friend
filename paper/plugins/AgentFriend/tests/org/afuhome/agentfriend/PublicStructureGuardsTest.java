package org.afuhome.agentfriend;

import com.google.gson.JsonObject;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;

public final class PublicStructureGuardsTest {
    private static int passed;
    private static void check(boolean ok,String what) {
        if (!ok) throw new AssertionError(what);
        passed++;
    }
    public static void main(String[] args) {
        String rule = "qd_public_structure_new_spawn_platform_break";
        List<String> conditions = List.of("%block_world% == world","%block_x% >= -1128","%block_x% <= -1104",
                "%block_y% >= 60","%block_y% <= 65","%block_z% >= -612","%block_z% <= -588");
        var box = PublicStructureGuards.parse(rule,"BLOCK_BREAK",conditions);
        for (var p : new int[][]{{-1123,64,-610},{-1125,64,-608},{-1123,64,-607},{-1128,60,-612},{-1104,65,-588}})
            check(box.contains("world","break",p[0],p[1],p[2]),"inside or inclusive face");
        for (var p : new int[][]{{-1129,64,-609},{-1103,64,-607},{-1123,59,-610},{-1123,66,-610},{-1125,64,-613},{-1123,64,-587}})
            check(!box.contains("world","break",p[0],p[1],p[2]),"adjacent not excluded");
        for(String verb : List.of("place","container","use","pickup"))
            check(!box.contains("world",verb,-1123,64,-610),"action scoped");
        check(!box.contains("aincrad","break",-1123,64,-610),"world scoped");
        check(PublicStructureGuards.parse(rule,"BLOCK_PLACE",conditions)==null,"operation mismatch");
        check(PublicStructureGuards.parse("other_break","BLOCK_BREAK",conditions)==null,"unrelated rule");
        for(int i=0;i<conditions.size();i++){
            var missing=new ArrayList<>(conditions);missing.remove(i);
            check(PublicStructureGuards.parse(rule,"BLOCK_BREAK",missing)==null,"missing bound");
        }
        for(String more : List.of("%player_name% == Hero", "%block_x% == 4 or %block_y% == 64","%block_y% <= -80")){
            var unknown=new ArrayList<>(conditions);unknown.add(more);
            check(PublicStructureGuards.parse(rule,"BLOCK_BREAK",unknown)==null,"never widen unknown expressions");
        }
        var sign = PublicStructureGuards.parse("qd_public_structure_sign_place","BLOCK_PLACE",
                List.of("%block_world% == world","%block_x% == -588","%block_y% == 92","%block_z% == -316"));
        check(sign.contains("world","place",-588,92,-316)&&!sign.contains("world","place",-588,93,-316),"single block rule");
        JsonObject evidence=new JsonObject();
        evidence.addProperty("reason","public_structure_guard"); evidence.addProperty("world","minecraft:overworld");
        evidence.addProperty("x",-1123);evidence.addProperty("y",64);evidence.addProperty("z",-610);
        evidence.addProperty("action","break"); evidence.addProperty("ruleId",rule);
        evidence.add("ruleBounds",com.google.gson.JsonParser.parseString("{\"min\":[-1128,60,-612],\"max\":[-1104,65,-588],\"inclusive\":true}"));
        evidence.addProperty("cancelled",true);evidence.addProperty("eventId","test:1");
        var compact=ProtectionQuery.compact(evidence);
        check(compact.has("ruleBounds")&&compact.get("eventId").getAsString().equals("test:1"),"bounds retained");
        var other=evidence.deepCopy();other.addProperty("eventId","test:2");other.addProperty("x",-1125);
        var notices=new ProtectionNotices(); UUID actor=UUID.randomUUID();
        check(notices.allow(actor,evidence,110)&&!notices.allow(actor,other,190),"human notice grouped despite separate event IDs");
        check(!ProtectionQuery.compact(other).get("eventId").equals(compact.get("eventId")),"separate receipts");
        System.out.println("PublicStructureGuardsTest PASS "+passed);
    }
}
