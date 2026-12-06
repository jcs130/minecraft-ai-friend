package org.afuhome.agentfriend;

public final class GuideFairySignalsTest {
    private static int checks;

    private static void check(boolean ok, String label) {
        checks++;
        if (!ok) throw new AssertionError(label);
    }

    public static void main(String[] args) {
        check(GuideFairySignals.areaName("world", -1112.5, -600.5).equals("千灯新村"), "spawn village name");
        check(GuideFairySignals.areaName("world", -590.5, -314.5).equals("村庄练习塔"), "trial tower area");
        check(GuideFairySignals.areaName("world", -543.5, -439.5).equals("千灯主城"), "main city area");
        check(GuideFairySignals.areaName("world", -1072.0, -1120.0).equals("北方黑旗林营"), "camp area");
        check(GuideFairySignals.areaName("world", 300.0, 300.0).equals("主世界野外"), "wilderness fallback");
        check(GuideFairySignals.areaName("aincrad", -547.0, 911.0).equals("艾恩葛朗特·起始之城"), "aincrad town");
        check(GuideFairySignals.areaName("aincrad", 856.0, -1144.0).equals("艾恩葛朗特第一层前哨"), "aincrad f1 outpost");
        check(GuideFairySignals.areaName("world_nether", 0, 0).equals("下界"), "nether");
        check(GuideFairySignals.areaName("world_the_end", 0, 0).equals("末地"), "the end");

        check(GuideFairySignals.directionHint("world", 0, 0, "world", 3, 4).equals("就在身旁"), "within 6 blocks");
        check(GuideFairySignals.directionHint("world", 0, 0, "world", 20, 0).equals("正东方向约 20 格"), "east");
        check(GuideFairySignals.directionHint("world", 0, 0, "world", 20, 20).equals("东南方向约 28 格"), "southeast");
        check(GuideFairySignals.directionHint("world", 0, 0, "world", 0, 20).equals("正南方向约 20 格"), "south");
        check(GuideFairySignals.directionHint("world", 0, 0, "world", -20, 20).equals("西南方向约 28 格"), "southwest");
        check(GuideFairySignals.directionHint("world", 0, 0, "world", -20, 0).equals("正西方向约 20 格"), "west");
        check(GuideFairySignals.directionHint("world", 0, 0, "world", -20, -20).equals("西北方向约 28 格"), "northwest");
        check(GuideFairySignals.directionHint("world", 0, 0, "world", 0, -20).equals("正北方向约 20 格"), "north");
        check(GuideFairySignals.directionHint("world", 0, 0, "world", 20, -20).equals("东北方向约 28 格"), "northeast");
        check(GuideFairySignals.directionHint("world", 0, 0, "aincrad", -512, 889).contains("艾恩葛朗特"), "cross world hint");

        var downed = GuideFairySignals.selectSignal(true, true, 4, 20, true, true, true, true, 0, false,
                "千灯新村", "第一幕", "meet_dengya", "与灯芽对话", "说明", "就在身旁", -1, -1);
        check(downed != null && downed.key().equals("urgent:downed") && downed.priority().equals("urgent"), "downed priority 1");

        var lowHp = GuideFairySignals.selectSignal(false, true, 6, 20, true, true, false, false, 0, false,
                "千灯新村", "第一幕", "meet_dengya", "与灯芽对话", "说明", "就在身旁", -1, -1);
        check(lowHp != null && lowHp.key().equals("urgent:low_health") && lowHp.summary().contains("6/20"), "low health priority 2");

        var hungry = GuideFairySignals.selectSignal(false, false, 18, 20, true, true, false, false, 0, false,
                "千灯新村", "第一幕", "meet_dengya", "与灯芽对话", "说明", "就在身旁", -1, -1);
        check(hungry != null && hungry.key().equals("urgent:hungry"), "hungry priority 3");

        var starter = GuideFairySignals.selectSignal(false, false, 18, 20, false, false, false, false, 0, false,
                "千灯新村", "第一幕", "first_spell", "施法", "说明", "正东方向约 10 格", -1, -1);
        check(starter != null && starter.key().equals("guide:starter_kit"), "starter kit priority 4 in spawn village");

        var nightWild = GuideFairySignals.selectSignal(false, false, 20, 20, false, false, false, true, 1, true,
                "主世界野外", "第一幕", "first_hunt", "击杀", "说明", "正北方向约 50 格", 0, 2);
        check(nightWild != null && nightWild.key().equals("urgent:night_no_armor"), "night low armor outdoors");

        var stage = GuideFairySignals.selectSignal(false, false, 20, 20, false, false, false, false, 2, true,
                "千灯主城", "第一幕 · 千灯初燃", "first_hunt", "初战试锋", "去练习塔打怪", "正北方向约 120 格", 1, 2);
        check(stage != null && stage.key().equals("stage:first_hunt:1/2") && stage.priority().equals("guide")
                && stage.summary().contains("1/2") && stage.summary().contains("正北方向约 120 格"), "stage cue includes progress & direction");

        var dungeonIdle = GuideFairySignals.selectSignal(false, false, 20, 20, false, false, true, false, 4, true,
                "村庄练习塔", "", "", "", "", "", -1, -1);
        check(dungeonIdle != null && dungeonIdle.key().equals("guide:in_dungeon"), "dungeon fallback when no active stage");

        var quiet = GuideFairySignals.selectSignal(false, false, 20, 20, false, false, false, false, 4, true,
                "千灯主城", "", "", "", "", "", -1, -1);
        check(quiet == null, "quiet when healthy and no active signal");

        System.out.println("GuideFairySignalsTest: " + checks + " checks passed");
    }
}
