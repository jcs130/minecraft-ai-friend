package org.afuhome.agentfriend;

import com.google.gson.JsonObject;

public class DungeonBoundariesTest {
    private static int checks;
    private static void check(boolean ok) {
        if (!ok) throw new AssertionError("dungeon boundary case "+checks);
        checks++;
    }
    public static void main(String[] args) {
        check(!DungeonBuildPolicy.fixedArena(null));
        check(!DungeonBuildPolicy.fixedArena("wild-site-undead_crypt-abc"));
        check(DungeonBuildPolicy.fixedArena("tower"));
        for(String id: "aincrad_01 illager_camp corsair_cove undead_crypt deep_mineworks sunken_dynasty creeping_crypt tide_sanctum winter_manor jungle_covenant bunker sky_watch frost_keep ember_foundry void_citadel future_map".split(" "))
            check(DungeonBuildPolicy.fixedArena("site-"+id));
        for(String reason: new String[]{"dungeon","site_dungeon"}) {
            JsonObject info=new JsonObject();
            info.addProperty("reason",reason);
            info.addProperty("action","break");
            info.addProperty("status","deny");
            info.addProperty("allowed",false);
            info.addProperty("x",-528);
            info.addProperty("y",24);
            info.addProperty("z",-192);
            String tip=ProtectionQuery.compact(info).get("nextAction").getAsString();
            check(tip.contains("禁止挖掘")&&!tip.contains("可编辑"));
            check(!tip.contains("临时拆建") && tip.contains("按钮"));
        }
        for(boolean kept:new boolean[]{true,false}) for(boolean drops:new boolean[]{true,false}){
            String info=DeathNotice.result(kept,drops);
            check((kept&&!drops)==info.contains("装备保留"));
            check(drops==info.contains("确有物品掉落"));
        }
        for(Integer n:new Integer[]{null,-1,0,600}){
            String hint=DeathNotice.route(false,n);
            check(hint.contains("[死亡结果]")&&!hint.contains("保留"));
            check(!hint.contains("千灯新村") && !hint.contains("掉落"));
            check(hint.contains("另一个世界")==Integer.valueOf(-1).equals(n));
            check(DeathNotice.route(true,n).contains("重生锚"));
        }
        System.out.println("PASS "+checks+" dungeon boundary and death receipt checks");
    }
}
