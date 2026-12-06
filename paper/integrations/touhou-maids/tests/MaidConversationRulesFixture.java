package local.tlmcompat.hybrid;
public final class MaidConversationRulesFixture {
    public static void main(String[] args){
        String[][] pairs={{"肥鱼，你好","你好"},{"@肥鱼 你好","你好"},{" 肥鱼：你好 ","你好"},{"肥鱼池里有鱼",null},{"我和肥鱼聊天",null},{"!肥鱼，你好",null},{"/msg 肥鱼 你好",null},{"肥鱼",null},{"肥鱼，",null},{"肥鱼，\u00a7c你好",null},{"肥鱼，\n你好","你好"}};
        for(var row:pairs)if(!java.util.Objects.equals(row[1],MaidAddressing.addressed("肥鱼",row[0])))throw new AssertionError(row[0]);
        if(MaidAddressing.addressed("肥鱼","肥鱼，"+"字".repeat(141))!=null)throw new AssertionError("bounded text");
        String[] vocatives={"拜托啦肥鱼～路上跟紧我。","谢谢肥鱼！一起去冒险吧。","肥鱼你看这边。","肥鱼咱们走吧。","嘿，拜托啦肥鱼～帮我留意一下。"};
        for(String line:vocatives)if(!line.equals(MaidAddressing.partnerAddressed("肥鱼",line)))throw new AssertionError("partner address: "+line);
        String[] mentions={"我和肥鱼聊天","肥鱼池里有鱼","她说谢谢肥鱼！","消息里写着“肥鱼你来”","/msg 肥鱼 你好","!肥鱼，出来","@别人 肥鱼你来","拜托啦肥鱼～\n聊聊","拜托啦肥鱼～"+"字".repeat(141)};
        for(String line:mentions)if(MaidAddressing.partnerAddressed("肥鱼",line)!=null)throw new AssertionError("not a partner address: "+line);
        if(MaidAddressing.addressed("肥鱼",vocatives[0])!=null)throw new AssertionError("visitor addressing remains explicit");
        String[] guideQuestions = {"我现在该干什么？", "我该往哪走？", "伙伴不在我眼前", "附近有什么怪？", "练习塔在哪儿？"};
        for (int i : new int[]{0, 1, 3, 4})
            if (!MaidAddressing.isolatedGuideQuestion(guideQuestions[i])) throw new AssertionError(guideQuestions[i]);
        for (String line : new String[]{guideQuestions[2], "别人问我现在该往哪走", "我觉得附近有什么怪", "!我该去哪？", "/qq"})
            if (MaidAddressing.isolatedGuideQuestion(line)) throw new AssertionError("unaddressed speech: " + line);
        if (!"现在该干嘛？".equals(MaidAddressing.singleGuideAddress("伙伴", "伙伴，现在该干嘛？")))
            throw new AssertionError("explicit guide address");
        if (MaidAddressing.singleGuideAddress("伙伴", "伙伴 、肥鱼，你们来一下") != null)
            throw new AssertionError("group addressing remains with the group lane");
        if(MaidSpeechLines.forSound("minecraft:entity.villager.ambient")!=null)throw new AssertionError("foreign sounds");
        String[] events={"mode.idle","mode.attack","mode.range_attack","mode.danmaku_attack","mode.farm","mode.feed","mode.shears","mode.milk","mode.torch","mode.feed_animal","mode.extinguishing","mode.snow","mode.break","mode.furnace","mode.brewing","ai.find_target","ai.hurt","ai.hurt_fire","ai.hurt_player","ai.tamed","ai.item_get","ai.game_win","ai.game_lost","environment.hot","environment.cold","environment.rain","environment.snow","environment.morning","environment.night","credit"};
        for(String event:events)if(MaidSpeechLines.forSound("touhou_little_maid:maid."+event)==null)throw new AssertionError("missing native event "+event);
        if(MaidSpeechLines.forSound("touhou_little_maid:maid.ai_chat")!=null)throw new AssertionError("do not duplicate model reply");
        if(MaidSpeechLines.forSound("touhou_little_maid:maid.ai.death")!=null)throw new AssertionError("no speech after death");
        System.out.println("PASS addressing, guide routing and native sound rules");
    }
}
