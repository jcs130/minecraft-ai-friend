package org.afuhome.agentfriend;

import com.google.gson.JsonObject;

/** One observation for story, journal and navigation. Never performs a talk or a teleport. */
final class StoryContact {
    static final int REACH = 8;
    static final String CAMP = "wayfarer";
    static final String CAMP_ID = "dengya";
    private static final String TELEPORT = "/mycli goto " + CAMP;

    record Step(String state, String action, String command, String followUp) {
        void describe(JsonObject out, JsonObject target) {
            out.addProperty("contactState", state);
            out.addProperty("nextAction", action);
            if ("travel".equals(state)) out.addProperty("travelCommand", TELEPORT);
            if (!followUp.isEmpty()) out.addProperty("interactionCommand", followUp);
            target.addProperty("nearby", "in_range".equals(state));
            target.addProperty("nextAction", action);
            target.addProperty("nextCommand", command);
            out.add("target", target);
        }
    }

    // This is a surveyed public square, never a mobile NPC or a player-supplied location.
    static boolean surveyed(String world, double x, double y, double z) {
        return "world".equals(world) && x==-1112.5 && y==64.0 && z==-600.5;
    }

    // Preserve a declared topic (e.g. the interlude). Never substitute a different speaker or free-form command.
    static String talk(String id, String configured) {
        String base="/mycli world story talk "+id;
        if (configured!=null && configured.startsWith(base+" ")
                && configured.substring(base.length()+1).matches("[a-z0-9_]{1,48}")) return configured;
        return base;
    }

    static Step plan(String id,String name,String configured,boolean atSite,boolean active,boolean targetKnown,
                     boolean sameWorld,double distance,boolean canOfferCamp) {
        String info="/mycli world story info "+id;
        String talk=talk(id,configured);
        boolean measured=sameWorld && targetKnown && Double.isFinite(distance) && distance>=0;
        if (!targetKnown) return new Step("target_unavailable",name+"的地点暂不可用，先查地点状态。", info, "");
        if (atSite && active && measured && distance<=REACH) {
            String action=CAMP_ID.equals(id) ? "已到灯芽身边。向灯芽报到并领取新兵包，已领过也能报到。"
                    : "已到交谈范围内，和"+name+"交谈。";
            return new Step("in_range",action,talk,talk);
        }
        if (measured && distance<=REACH && !active)
            return new Step("target_unavailable","已到登记地点，"+name+"暂时不在。请重新确认人物状态。",info,"");
        if (CAMP_ID.equals(id) && canOfferCamp && (!sameWorld || measured && distance>48))
            return new Step("travel","在传送罗盘选「旅人营地」，成功到达消耗 6 魔力。走到灯芽 8 格内再报到。",TELEPORT,talk);
        if (!sameWorld) return new Step("other_world","先前往"+name+"所在的世界，抵达后再看交谈距离。",info,talk);
        if (!measured) return new Step("target_unavailable","暂时无法核实交谈距离。",info,"");
        int steps=(int)Math.ceil(Math.max(0,distance-REACH));
        return new Step("approach","朝"+name+"靠近至少 "+Math.max(1,steps)+" 格，进入 8 格范围后再交谈。",info,talk);
    }

    private StoryContact() {}
}
