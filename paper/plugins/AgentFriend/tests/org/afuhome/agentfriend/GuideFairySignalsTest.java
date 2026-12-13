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
        check(GuideFairySignals.areaName("world", -1625.0, -2552.0).equals("北方黑旗林营"), "camp area");
        check(GuideFairySignals.areaName("world", 300.0, 300.0).equals("主世界野外"), "wilderness fallback");
        check(GuideFairySignals.areaName("aincrad", -547.0, 911.0).equals("艾恩葛朗特·起始之城"), "aincrad town");
        check(GuideFairySignals.areaName("aincrad", -315.0, -5.0).equals("艾恩葛朗特第一层前哨"), "aincrad f1 outpost");
        check(GuideFairySignals.areaName("world_nether", 0, 0).equals("下界"), "nether");
        check(GuideFairySignals.areaName("world_the_end", 0, 0).equals("末地"), "the end");

        check(GuideFairySignals.areaName("world", -557.0, -451.0).equals("千灯主城"), "main city workshop stays in main city");
        check(GuideFairySignals.areaName("world", -1127.0, -607.0).equals("千灯新村"), "spawn village workshop stays in spawn village");
        check(GuideFairySignals.areaName("qiandengji:folkways_settlement", -1112, -600).equals("千灯工坊"),
                "legacy Folkways dimension maps to unified workshop label");
        check(GuideFairySignals.areaName("folkways_settlement", 0, 10).equals("千灯工坊"), "legacy Folkways world folder");
        check(GuideFairySignals.directionHint("world", 0, 0, "qiandengji:folkways_settlement", 0, 10)
                .startsWith("在「千灯主世界」"), "legacy Folkways key maps to overworld label");
        check(GuideFairySignals.directionHint("folkways_settlement", 0, 10, "qiandengji:folkways_settlement", 0, 10)
                .equals("就在身旁"), "world folder and key represent the same settlement");
        check(GuideFairySignals.areaName("qiandengji:cloud_citadel", -1112, -600).equals("千灯云城"),
                "cloud citadel dimension key resolved");
        check(GuideFairySignals.areaName("cloud_citadel", 0, 0).equals("千灯云城"),
                "cloud citadel folder name resolved");
        check(GuideFairySignals.directionHint("world", 0, 0, "qiandengji:cloud_citadel", 0, 0)
                .startsWith("在「千灯云城」"), "cloud citadel cross-world target uses public place name");
        check(GuideFairySignals.directionHint("cloud_citadel", 0, 0, "qiandengji:cloud_citadel", 0, 0)
                .equals("就在身旁"), "cloud citadel folder and key match");

        check(GuideFairySignals.directionHint("world", 0, 0, "world", 3, 4).equals("就在身旁"), "within 6 blocks");
        check(GuideFairySignals.directionHint("aincrad", 856, 29, -1144, "aincrad", 856, 69, -1144, 28).contains("上方约 40 格"), "vertical offset above prevents fake nearby");
        check(!GuideFairySignals.directionHint("aincrad", 856, 29, -1144, "aincrad", 856, 69, -1144, 28).contains("就在身旁"), "vertical offset 40 must not claim nearby");
        check(GuideFairySignals.directionHint("aincrad", 856, 68, -1130, "aincrad", 856, 69, -1144, 28).contains("已抵达目标区域附近"), "within visit area radius on same layer");
        check(GuideFairySignals.directionHint("world", 0, 0, "world", 20, 0).equals("正东方向约 20 格"), "east");
        check(GuideFairySignals.directionHint("world", 0, 0, "world", 20, 20).equals("东南方向约 28 格"), "southeast");
        check(GuideFairySignals.directionHint("world", 0, 0, "world", 0, 20).equals("正南方向约 20 格"), "south");
        check(GuideFairySignals.directionHint("world", 0, 0, "world", -20, 20).equals("西南方向约 28 格"), "southwest");
        check(GuideFairySignals.directionHint("world", 0, 0, "world", -20, 0).equals("正西方向约 20 格"), "west");
        check(GuideFairySignals.directionHint("world", 0, 0, "world", -20, -20).equals("西北方向约 28 格"), "northwest");
        check(GuideFairySignals.directionHint("world", 0, 0, "world", 0, -20).equals("正北方向约 20 格"), "north");
        check(GuideFairySignals.directionHint("world", 0, 0, "world", 20, -20).equals("东北方向约 28 格"), "northeast");
        check(GuideFairySignals.directionHint("world", 0, 0, "aincrad", -512, 889).contains("艾恩葛朗特"), "cross world hint");

        var downed = GuideFairySignals.selectSignal(true, true, 4, 20, true, true, true, true, true, 0, false,
                "千灯新村", "就在身旁", true, "第一幕", "act1_first_flame", "meet_dengya", "与灯芽对话", "说明", "就在身旁", -1, -1);
        check(downed != null && downed.key().equals("urgent:downed") && downed.priority().equals("urgent"), "downed priority 1");

        var lowHpCanHeal = GuideFairySignals.selectSignal(false, true, 6, 20, true, true, true, false, false, 0, false,
                "千灯新村", "就在身旁", true, "第一幕", "act1_first_flame", "meet_dengya", "与灯芽对话", "说明", "就在身旁", -1, -1);
        check(lowHpCanHeal != null && lowHpCanHeal.key().equals("urgent:low_health") && lowHpCanHeal.summary().contains("6/20") && lowHpCanHeal.summary().contains("圣愈术"), "low health with heal available");

        var lowHpNoHealNoFood = GuideFairySignals.selectSignal(false, true, 5, 20, true, false, false, false, false, 0, false,
                "千灯新村", "就在身旁", true, "第一幕", "act1_first_flame", "meet_dengya", "与灯芽对话", "说明", "就在身旁", -1, -1);
        check(lowHpNoHealNoFood != null && lowHpNoHealNoFood.key().equals("urgent:low_health")
                && !lowHpNoHealNoFood.summary().contains("圣愈术") && lowHpNoHealNoFood.summary().contains("后撤"), "low health without heal/food advises retreat");

        var hungry = GuideFairySignals.selectSignal(false, false, 18, 20, true, true, false, false, false, 0, false,
                "千灯新村", "就在身旁", true, "第一幕", "act1_first_flame", "meet_dengya", "与灯芽对话", "说明", "就在身旁", -1, -1);
        check(hungry != null && hungry.key().equals("urgent:hungry"), "hungry with food");

        var hungryNoFood = GuideFairySignals.selectSignal(false, false, 18, 20, true, false, false, false, false, 0, false,
                "千灯新村", "就在身旁", true, "第一幕", "act1_first_flame", "meet_dengya", "与灯芽对话", "说明", "就在身旁", -1, -1);
        check(hungryNoFood != null && hungryNoFood.key().equals("urgent:hungry_no_food") && hungryNoFood.priority().equals("urgent") && hungryNoFood.summary().contains("没有食物"), "hungry without food emits urgent cue");

        var starterFar = GuideFairySignals.selectSignal(false, false, 18, 20, false, false, false, false, false, 0, false,
                "千灯新村", "东南方向约 88 格", false, "第一幕", "act1_first_flame", "first_spell", "施法", "说明", "正东方向约 10 格", -1, -1);
        check(starterFar != null && starterFar.key().equals("guide:starter_kit") && starterFar.summary().contains("东南方向约 88 格") && !starterFar.summary().contains("身旁"), "starter kit 88m away does not claim nearby");

        var nightWild = GuideFairySignals.selectSignal(false, false, 20, 20, false, false, false, false, true, 1, true,
                "主世界野外", "", false, "第一幕", "act1_first_flame", "first_hunt", "击杀", "说明", "正北方向约 50 格", 0, 2);
        check(nightWild != null && nightWild.key().equals("urgent:night_no_armor"), "night low armor outdoors");

        for (String area : new String[]{"千灯新村", "千灯主城", "村庄练习塔"}) {
            var nightUnarmored = GuideFairySignals.selectSignal(false, false, 20, 20, false, false, false,
                    false, true, 0, true, area, "", false, "", "", "", "", "", "", 0, 0);
            check(nightUnarmored != null && nightUnarmored.key().equals("urgent:night_no_armor"), "night reminder in " + area);
        }
        check(GuideFairySignals.supplyHint("千灯新村", false).contains("旅人互助仓"), "village supplies");
        check(GuideFairySignals.supplyHint("千灯主城", false).contains("主城公会"), "city supplies");
        check(GuideFairySignals.supplyHint("村庄练习塔", false).contains("试炼管理员"), "tower supplies use the tower's own service");
        check(GuideFairySignals.supplyHint("村庄练习塔", true).contains("安全离场"), "tower participants get safe exit advice before supplies");
        check(!GuideFairySignals.armorWarningTime(11999) && GuideFairySignals.armorWarningTime(12000), "armor reminder starts at dusk");
        check(GuideFairySignals.armorWarningTime(13500) && !GuideFairySignals.armorWarningTime(23000), "armor warning closes at dawn");
        check(GuideFairySignals.guideDirectionHint("world", 0, 65, 0, "world", -10, 65, -4).startsWith("西偏北"),
                "local guide uses a precise bearing from the current position");
        check(!GuideFairySignals.supplyHint("艾恩葛朗特·起始之城", false).contains("互助仓"), "different dimensions never get village supplies");
        check(GuideFairySignals.supplyHint("千灯新村", true).contains("安全离场"), "combat guidance prioritizes safe exit");

        var dungeonBeatsStage = GuideFairySignals.selectSignal(false, false, 20, 20, false, false, false, true, false, 4, true,
                "村庄练习塔", "", false, "第一幕 · 千灯初燃", "act1_first_flame", "first_hunt", "初战试锋", "打怪", "就在身旁", 1, 2);
        check(dungeonBeatsStage != null && dungeonBeatsStage.key().equals("guide:in_dungeon"), "entering dungeon fires even when stage is active");

        var stage0 = GuideFairySignals.selectSignal(false, false, 20, 20, false, false, false, false, false, 2, true,
                "千灯主城", "", false, "第一幕 · 千灯初燃", "act1_first_flame", "first_hunt", "初战试锋", "去练习塔打怪", "正北方向约 120 格", 0, 2);
        var stage1 = GuideFairySignals.selectSignal(false, false, 20, 20, false, false, false, false, false, 2, true,
                "千灯主城", "", false, "第一幕 · 千灯初燃", "act1_first_flame", "first_hunt", "初战试锋", "去练习塔打怪", "正北方向约 120 格", 1, 2);
        check(stage0 != null && stage0.key().equals("stage:act1_first_flame:first_hunt") && stage0.priority().equals("guide"), "stage key excludes kill count");
        check(stage1 != null && stage1.key().equals(stage0.key()) && stage1.summary().contains("1/2") && stage1.summary().contains("正北方向约 120 格"), "progress updates keep same stage key while enriching Q&A context");

        var quiet = GuideFairySignals.selectSignal(false, false, 20, 20, false, false, false, false, false, 4, true,
                "千灯主城", "", false, "", "", "", "", "", "", -1, -1);
        check(quiet == null, "quiet when healthy and no active signal");

        System.out.println("GuideFairySignalsTest: " + checks + " checks passed");
    }
}
