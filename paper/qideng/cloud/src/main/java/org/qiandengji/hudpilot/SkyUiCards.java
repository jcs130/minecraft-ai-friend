package org.qiandengji.hudpilot;

import city.qideng.ui.Desk;
import city.qideng.ui.Glaze;
import city.qideng.ui.Painted;
import io.papermc.paper.registry.data.dialog.body.DialogBody;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.event.ClickEvent;
import net.kyori.adventure.text.format.TextDecoration;
import org.bukkit.Bukkit;
import org.bukkit.Material;
import org.bukkit.entity.Player;
import org.bukkit.inventory.ItemStack;

/** Dual-mode Paper 26.3 bitmap folio/desk cards gated strictly on QidengSociety Painted.LOADED. */
final class SkyUiCards {
    static final int VERA_PORTRAIT = 36;

    record ProfileCardData(
            int coins,
            int tokens,
            int claimedCommissions,
            String maidName,
            int bondLevel,
            int elo,
            int maxHp,
            int atk,
            int sp,
            int arm,
            int critPct,
            String weaponLabel,
            String armorLabel,
            String runeLabel,
            String blessingLabel,
            int dewStock,
            int barkStock,
            int boltStock,
            String professionSummary
    ) {}

    record ReportCardData(
            int elo,
            int winsToday,
            String gearLine,
            List<String> recentMatches
    ) {}

    record BoardCardData(
            String heading,
            String selfLine,
            List<String> rows
    ) {}

    private SkyUiCards() {}

    static boolean folioLoaded(Player p) {
        var society = Bukkit.getPluginManager().getPlugin("QidengSociety");
        return society != null && society.isEnabled() && p.getMetadata(Painted.LOADED).stream()
                .anyMatch(v -> v.getOwningPlugin() == society && v.asBoolean());
    }

    static DialogBody buildVeraProfileBody(ProfileCardData d, List<Painted.Tab> tabs) {
        Component[] lines = new Component[18];
        Arrays.fill(lines, Component.empty());
        lines[2] = Painted.right(Component.text("薇拉", Painted.AMBER).decorate(TextDecoration.BOLD)
                .append(Component.text("  ·  浮空岛档案", Painted.CREAM).decoration(TextDecoration.BOLD, false)));
        lines[3] = Painted.right(Component.text(
                Desk.clip("灯币 " + d.coins() + " · 星徽 " + d.tokens() + " · 委托 " + d.claimedCommissions() + "/2", 162),
                Painted.JADE));
        lines[4] = Painted.right(Component.text(
                Desk.clip("茶伴 " + d.maidName() + " Lv." + d.bondLevel() + " · 积分 " + d.elo(), 162),
                Painted.CREAM));
        lines[6] = Painted.right(Component.text(
                Desk.clip("HP" + d.maxHp() + " ATK" + d.atk() + " SP" + d.sp() + " ARM" + d.arm() + " 暴" + d.critPct() + "%", 162),
                Painted.AMBER));
        lines[7] = Painted.right(Component.text(Desk.clip("武器 " + d.weaponLabel(), 162), Painted.CREAM));
        lines[8] = Painted.right(Component.text(Desk.clip("战甲 " + d.armorLabel(), 162), Painted.CREAM));
        lines[9] = Painted.right(Component.text(Desk.clip("符文 " + d.runeLabel(), 162), Painted.MIST));
        lines[10] = Painted.right(Component.text(Desk.clip("赐福 " + d.blessingLabel(), 162), Painted.JADE));
        lines[11] = Painted.right(Component.text(
                Desk.clip("炼金 露" + d.dewStock() + " · 抗" + d.barkStock() + " · 矢" + d.boltStock(), 162),
                Painted.MIST));
        lines[12] = Painted.right(Component.text(Desk.clip("职业 " + d.professionSummary(), 162), Painted.CREAM));
        return Painted.panel(VERA_PORTRAIT, tabs, lines);
    }

    static Component buildGlazedBody(String heading, String bodyText) {
        if (heading == null || bodyText == null) return null;
        List<Component> paragraphs = new ArrayList<>();
        for (String block : bodyText.split("\\R{2,}")) {
            String trimmed = block.trim();
            if (!trimmed.isEmpty()) {
                paragraphs.add(Component.text(trimmed, Painted.CREAM));
            }
        }
        return Glaze.body(Glaze.theme(heading), heading, paragraphs);
    }

    static List<DialogBody> glazedOrNative(Player p, String heading, Material fallbackIcon, String bodyText) {
        if (folioLoaded(p)) {
            Component glazed = buildGlazedBody(heading, bodyText);
            if (glazed != null) {
                return List.of(DialogBody.plainMessage(glazed, 320));
            }
        }
        return List.of(
                DialogBody.item(ItemStack.of(fallbackIcon), null, false, false, 24, 24),
                DialogBody.plainMessage(Component.text(bodyText), 300));
    }

    static void showVeraProfile(Player p, ProfileCardData data, List<Painted.Tab> tabs) {
        Painted.show(p, "浮空岛档案  ·  薇拉书阁", buildVeraProfileBody(data, tabs), tabs, 3);
    }

    private static void addDeskChips(Desk desk, List<Painted.Tab> tabs) {
        int tabLimit = Math.min(6, tabs.size());
        for (int i = 0; i < tabLimit; i++) {
            Painted.Tab t = tabs.get(i);
            desk.chip(16 + (i / 3) * 2, 12 + 98 * (i % 3), true, t.text(), Desk.INK, t.click(), t.tip());
        }
    }

    static DialogBody buildCourtReportBody(ReportCardData d, List<Painted.Tab> tabs) {
        Desk desk = new Desk(5);
        desk.center(1, 156, "东 斗 技 场  ·  战 报 簿", Painted.AMBER);
        desk.center(3, 156,
                Desk.clip("擂台积分 " + d.elo() + "   ·   今日首胜 " + d.winsToday() + "/4", 250),
                Painted.JADE);
        if (d.recentMatches().isEmpty()) {
            desk.center(8, 156, "暂无切磋记录，前往东斗技场挑战守卫吧", Painted.CREAM);
        } else {
            int limit = Math.min(4, d.recentMatches().size());
            for (int i = 0; i < limit; i++) {
                desk.text(6 + i * 2, 24, Desk.clip(d.recentMatches().get(i), 260), Painted.CREAM);
            }
        }
        desk.center(14, 156, Desk.clip("配装：" + d.gearLine(), 264), Painted.AMBER);
        addDeskChips(desk, tabs);
        return desk.body();
    }

    static void showCourtReport(Player p, ReportCardData data, List<Painted.Tab> tabs) {
        Painted.show(p, "东斗技场  ·  艾伦战报簿", buildCourtReportBody(data, tabs), tabs, 3);
    }

    static DialogBody buildHonorBoardBody(BoardCardData d, List<Painted.Tab> tabs) {
        Desk desk = new Desk(5);
        desk.center(1, 156, Desk.clip(d.heading(), 240), Painted.AMBER);
        desk.center(3, 156, Desk.clip(d.selfLine(), 256), Painted.JADE);
        if (d.rows().isEmpty()) {
            desk.center(8, 156, "暂无排行数据，前往擂台或圣塔留下首条纪录吧", Painted.CREAM);
        } else {
            int[] rowSlots = {5, 7, 9, 11, 13, 14};
            int limit = Math.min(rowSlots.length, d.rows().size());
            for (int i = 0; i < limit; i++) {
                desk.text(rowSlots[i], 24, Desk.clip(d.rows().get(i), 260), i == 0 ? Painted.AMBER : Painted.CREAM);
            }
        }
        addDeskChips(desk, tabs);
        return desk.body();
    }

    static void showHonorBoard(Player p, BoardCardData data, List<Painted.Tab> tabs) {
        Painted.show(p, "云城荣誉双榜  ·  星泉榜", buildHonorBoardBody(data, tabs), tabs, 3);
    }

    private static void verifyLayoutReachable(Runnable call) {
        try {
            call.run();
        } catch (java.util.NoSuchElementException missingServerProvider) {
            StackTraceElement[] frames = missingServerProvider.getStackTrace();
            boolean isDialogProvider = frames.length > 1
                    && "io.papermc.paper.registry.data.dialog.DialogInstancesProvider".equals(frames[1].getClassName());
            if (!isDialogProvider) {
                throw missingServerProvider;
            }
        }
    }

    public static void main(String[] args) {
        ClickEvent<?> nop = ClickEvent.runCommand("/sky profile");
        List<Painted.Tab> tabs = List.of(
                new Painted.Tab(0, "流派换装", "打开流派速配", nop),
                new Painted.Tab(1, "保底强化", "强化当前兵器防具", nop),
                new Painted.Tab(2, "擂台战报", "查看最近切磋记录", nop),
                new Painted.Tab(3, "星运祈愿", "前往观瀑亭", nop),
                new Painted.Tab(4, "今日委托", "查看米娅委托", nop),
                new Painted.Tab(5, "轻羽星翼", "开关滑翔披风", nop));
        ProfileCardData longProfile = new ProfileCardData(
                9850, 420, 2, "纱织酱超级长名字测试", 10, 1488,
                320, 96, 75, 110, 45,
                "[T4] 秘银曜星巨剑 +5", "[T4] 秘银不落重甲 +5", "破甲星印", "锋芒赐福（剩余 29 分钟）",
                3, 2, 64, "采矿Lv.20 草木Lv.18 锻造Lv.20 符文Lv.16 茶饮Lv.19");
        verifyLayoutReachable(() -> buildVeraProfileBody(longProfile, tabs));

        // Prove invalid tab ordering is actively caught before DialogBody instantiation.
        boolean caughtBadTab = false;
        try {
            List<Painted.Tab> badTabs = new java.util.ArrayList<>(tabs);
            badTabs.set(0, new Painted.Tab(3, "错位页签", "错行", nop));
            buildVeraProfileBody(longProfile, badTabs);
        } catch (IllegalArgumentException expected) {
            caughtBadTab = true;
        }
        if (!caughtBadTab) {
            throw new AssertionError("Expected Painted.panel to reject wrong tab row");
        }

        ReportCardData emptyReport = new ReportCardData(1000, 0, "[GREATSWORD] 凡铁巨剑 / 见习轻甲", List.of());
        verifyLayoutReachable(() -> buildCourtReportBody(emptyReport, tabs));

        ReportCardData fullReport = new ReportCardData(
                1140, 3, "[T3] 星辉裁决剑 +3 / 星辉圣盾铠 +2",
                List.of(
                        "胜 · 重剑猛攻傀儡 · 18s · 14击 · +14分",
                        "胜 · 盾反铁壁傀儡 · 24s · 19击 · +16分",
                        "退 · 暗影背刺傀儡 · 31s · 12击 · -8分",
                        "胜 · 星法风筝傀儡 · 21s · 16击 · +14分"));
        verifyLayoutReachable(() -> buildCourtReportBody(fullReport, tabs));

        BoardCardData emptyBoard = new BoardCardData("云城荣誉双榜 · 擂台积分榜", "我的擂台积分：1000", List.of());
        verifyLayoutReachable(() -> buildHonorBoardBody(emptyBoard, tabs));

        BoardCardData fullBoard = new BoardCardData(
                "云城荣誉双榜 · 圣塔二幕「星冕深层」",
                "个人最佳：38.4s（限时 210s）",
                List.of(
                        "#1 QdCity · 38.4s",
                        "#2 QdOther · 44.1s",
                        "#3 TopRunner · 49.0s",
                        "#4 LinXiTrial · 55.2s",
                        "#5 BartonFan · 62.8s",
                        "#6 VeraGuest · 70.5s"));
        verifyLayoutReachable(() -> buildHonorBoardBody(fullBoard, tabs));

        String[][] glazeCases = {
            {"巴顿工坊 · 四系流派速配", "当前配装：[GREATSWORD] 精铸铁重刃 +1  |  战甲：[T1] 见习守望甲\n\n灯币余额：105（解锁后免费切换）"},
            {"巴顿强化台 · +1 → +5 保底强化", "当前灯币余额：105（强化不碎装、不掉级，失败攒保底至 100% 必成）\n\n当前武器：精铸铁重刃 +1（保底 0%/100%）"},
            {"巴顿工坊 · 原子物资回收确认", "回收批号：RQ-ABCD1234\n预估总返还：+35 灯币\n\n拟回收清单：\n· 铁锭 x7 -> +35 灯币"},
            {"东斗技场 · 艾伦首席裁判", "当前配装：[GREATSWORD] 精铸铁重刃 +1  |  护甲：见习轻甲  |  积分：1000\n\n真实面板：HP 120 · ATK 33 · ARM 0"},
            {"西北星环圣塔 · 极速试炼", "第 1 幕 · 3 波次单人速通挑战（限时 180 秒，胜利奖 50 灯币 + 10 星徽）。\n\n个人最佳记录：尚未通关"},
            {"西北星环圣塔 · 波次赐福", "第 1/3 波已清除！请选择一项临时星塔赐福以迎战第 2 波：\n\n可选：星芒锐锋 / 圣塔壁垒 / 星辉疾奏"},
            {"云城配装工坊 · 10 位分享码", "当前配装：[GREATSWORD] 星辉裁决剑 / 疾风轻履\n\n输入 /sky build share 生成 10 位配装码，/sky build import <码> 装配已解锁部分。"}
        };
        for (String[] pair : glazeCases) {
            if (buildGlazedBody(pair[0], pair[1]) == null) {
                throw new AssertionError("Expected Glaze.body to render heading: " + pair[0]);
            }
        }
        if (Glaze.body(0, "测试", List.of(Component.text("粗体").decorate(TextDecoration.BOLD))) != null) {
            throw new AssertionError("Expected Glaze.body to reject bold copy");
        }
        System.out.println("SKY_UI_CARDS_LAYOUT_PASSED");
    }
}
