package org.qiandengji.hudpilot;

import city.qideng.session.Session;
import city.qideng.ui.Painted;
import io.papermc.paper.dialog.Dialog;
import io.papermc.paper.registry.data.dialog.ActionButton;
import io.papermc.paper.registry.data.dialog.DialogBase;
import io.papermc.paper.registry.data.dialog.action.DialogAction;
import io.papermc.paper.registry.data.dialog.body.DialogBody;
import io.papermc.paper.registry.data.dialog.type.DialogType;
import java.time.Duration;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ThreadLocalRandom;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.event.ClickCallback;
import net.kyori.adventure.text.event.ClickEvent;
import net.kyori.adventure.text.format.NamedTextColor;
import org.bukkit.Bukkit;
import org.bukkit.Material;
import org.bukkit.Sound;
import org.bukkit.World;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.Listener;
import org.bukkit.event.player.PlayerChangedWorldEvent;
import org.bukkit.event.player.PlayerQuitEvent;
import org.bukkit.inventory.ItemStack;

/**
 * Cloud City light social features reusing existing HubStore tables:
 * 10-character build share codes (strategy_share_codes) and
 * dual honor leaderboards (companion_state.elo & player_codex spire_speedrun).
 */
final class SkySocial implements Listener {
    private static final String CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    private static final Pattern CODE_PATTERN = Pattern.compile("^[A-Z0-9]{10}$");
    private static final Pattern PAT_W = Pattern.compile("\"w\":\"([^\"]*)\"");
    private static final Pattern PAT_A = Pattern.compile("\"a\":\"([^\"]*)\"");
    private static final Pattern PAT_R = Pattern.compile("\"r\":\"([^\"]*)\"");

    record BuildSnapshot(String weaponId, String armorId, String runeId) {}

    private final SkyCity plugin;
    private final World sky;
    private final HubStore store;
    private final SkyMenus menus;
    private final Map<UUID, UUID> dialogTokens = new HashMap<>();

    SkySocial(SkyCity plugin, World sky, HubStore store, SkyMenus menus) {
        this.plugin = plugin;
        this.sky = sky;
        this.store = store;
        this.menus = menus;
    }

    void clearDialog(Player p) {
        dialogTokens.remove(p.getUniqueId());
    }

    @EventHandler
    public void quit(PlayerQuitEvent e) {
        dialogTokens.remove(e.getPlayer().getUniqueId());
    }

    @EventHandler
    public void world(PlayerChangedWorldEvent e) {
        if (e.getFrom() == sky) {
            dialogTokens.remove(e.getPlayer().getUniqueId());
        }
    }

    static String normalizeCode(String raw) {
        if (raw == null) return null;
        String clean = raw.toUpperCase(Locale.ROOT).replaceAll("[\\s-]+", "");
        return CODE_PATTERN.matcher(clean).matches() ? clean : null;
    }

    static String generateShareCode() {
        StringBuilder sb = new StringBuilder(10);
        sb.append("QD");
        var rnd = ThreadLocalRandom.current();
        for (int i = 0; i < 8; i++) {
            sb.append(CODE_ALPHABET.charAt(rnd.nextInt(CODE_ALPHABET.length())));
        }
        return sb.toString();
    }

    private static String cleanId(String id) {
        return id == null ? "" : id.replaceAll("[^a-z0-9_]", "");
    }

    static String encodeBuildPayload(String weaponId, String armorId, String runeId) {
        return "{\"v\":1,\"w\":\"" + cleanId(weaponId)
                + "\",\"a\":\"" + cleanId(armorId)
                + "\",\"r\":\"" + cleanId(runeId) + "\"}";
    }

    static BuildSnapshot decodeBuildPayload(String json) {
        return new BuildSnapshot(
                cleanId(extractField(PAT_W, json)),
                cleanId(extractField(PAT_A, json)),
                cleanId(extractField(PAT_R, json)));
    }

    private static String extractField(Pattern pat, String json) {
        if (json == null) return "";
        Matcher m = pat.matcher(json);
        return m.find() ? m.group(1) : "";
    }

    static String formatSpeedrunSeconds(double bestValue) {
        return String.format(Locale.ROOT, "%.1fs", Math.max(0.1, 1000.0 - bestValue));
    }

    void commandBuild(Player p, String[] args) {
        if (!readyPlayer(p)) return;
        if (args.length <= 1) {
            openBuildDialog(p);
            return;
        }
        String sub = args[1].toLowerCase(Locale.ROOT);
        if ("share".equals(sub) && args.length == 2) {
            shareBuild(p);
        } else if ("import".equals(sub) && args.length == 3) {
            importBuild(p, args[2]);
        } else {
            p.sendMessage("用法：/sky build [share | import <10位分享码>]");
        }
    }

    private void shareBuild(Player p) {
        SkyMenus.ArenaStats live = menus.stats(p);
        String weaponId = live.weapon().id();
        String armorId = live.armor() != null ? live.armor().id() : "";
        String runeId = live.rune() != null ? live.rune().id() : "";
        String payload = encodeBuildPayload(weaponId, armorId, runeId);

        String code = null;
        for (int tries = 0; tries < 3; tries++) {
            String candidate = generateShareCode();
            if (store.resolveShareCode(candidate, false) == null) {
                code = candidate;
                break;
            }
        }
        if (code == null) {
            code = "QD" + UUID.randomUUID().toString().replace("-", "").substring(0, 8).toUpperCase(Locale.ROOT);
        }
        store.createShareCode(p.getUniqueId(), code, payload);
        String armorName = live.armor() != null ? live.armor().name() : "未装配";
        String runeName = live.rune() != null ? live.rune().name() : "未装配";
        p.sendMessage(Component.text("✦ 配装分享码已生成：" + code + "（", NamedTextColor.GOLD)
                .append(Component.text(live.weapon().name() + " / " + armorName + " / " + runeName, NamedTextColor.AQUA))
                .append(Component.text("）", NamedTextColor.GOLD))
                .append(Component.text(" 〔复制分享码〕", NamedTextColor.GREEN).clickEvent(ClickEvent.copyToClipboard(code)))
                .append(Component.text(" 〔工坊面板〕", NamedTextColor.YELLOW).clickEvent(ClickEvent.runCommand("/sky build"))));
        p.playSound(p, Sound.ENTITY_EXPERIENCE_ORB_PICKUP, 0.55f, 1.3f);
    }

    private void importBuild(Player p, String rawCode) {
        String code = normalizeCode(rawCode);
        if (code == null) {
            p.sendMessage(Component.text("无效配装码（需为 10 位字母数字，例如 QDAB12CD34）。", NamedTextColor.RED));
            return;
        }
        HubStore.ShareCodeEntry entry = store.resolveShareCode(code, true);
        if (entry == null) {
            p.sendMessage(Component.text("未找到配装码 [" + code + "]。", NamedTextColor.RED));
            return;
        }
        BuildSnapshot snap = decodeBuildPayload(entry.payloadJson());
        SkyMenus.BuildImportResult res = menus.equipUnlockedBuild(p, snap.weaponId(), snap.armorId(), snap.runeId());
        if (res.equippedNames().isEmpty() && res.lockedNames().isEmpty()) {
            p.sendMessage(Component.text("该配装码不包含有效云城装备配置。", NamedTextColor.RED));
            return;
        }
        if (!res.equippedNames().isEmpty()) {
            SkyMenus.ArenaStats live = menus.stats(p);
            p.sendMessage(Component.text(
                    "✦ 已导入配装码 [" + code + "]（累计使用 " + entry.uses() + " 次）：已装配 "
                            + String.join(" / ", res.equippedNames()) + " · " + live.shortSummary(),
                    NamedTextColor.GREEN));
        } else {
            p.sendMessage(Component.text(
                    "已读取配装码 [" + code + "]（累计使用 " + entry.uses() + " 次），但你尚未解锁其中任何部件。",
                    NamedTextColor.YELLOW));
        }
        if (!res.lockedNames().isEmpty()) {
            p.sendMessage(Component.text(
                    "· 未解锁跳过（请前往 /sky forge 解锁）：" + String.join("、", res.lockedNames()),
                    NamedTextColor.GOLD).clickEvent(ClickEvent.runCommand("/sky forge")));
        }
    }

    void openBuildDialog(Player p) {
        if (!readyPlayer(p)) return;
        UUID id = p.getUniqueId();
        UUID token = registerToken(id);
        SkyMenus.ArenaStats live = menus.stats(p);
        String summary = "当前配装：[" + live.weapon().archetype() + "] " + live.weaponDisplayName()
                + "  |  战甲：" + live.armorDisplayName()
                + "  |  符文：" + (live.rune() != null ? live.rune().name() : "未装配")
                + "\n真实面板：" + live.shortSummary()
                + "\n\n输入 /sky build share 生成 10 位配装码；输入 /sky build import <码> 仅自动装配自己已解锁的部件。";
        List<ActionButton> buttons = List.of(
                dialogButton(id, token, "生成 10 位分享码", () -> shareBuild(p)),
                dialogButton(id, token, "流派换装", () -> plugin.openMenu(p, "forge_dialog")),
                dialogButton(id, token, "荣誉双榜", () -> openBoard(p, "elo")),
                dialogButton(id, token, "关闭", () -> {}));
        p.showDialog(Dialog.create(factory -> factory.empty()
                .base(DialogBase.builder(Component.text("云城配装工坊 · 10 位分享码", NamedTextColor.GOLD))
                        .pause(false).canCloseWithEscape(true)
                        .body(SkyUiCards.glazedOrNative(p, plugin.pack.active(p), SkyUiCards.BANNER_PLAZA,
                                "云城配装工坊 · 10 位分享码", Material.NETHER_STAR, summary))
                        .build())
                .type(DialogType.multiAction(buttons, null, 2))));
    }

    void openBoard(Player p, String tabRaw) {
        if (!readyPlayer(p)) return;
        String tab = switch (tabRaw == null ? "" : tabRaw.toLowerCase(Locale.ROOT)) {
            case "act1", "spire", "spire1" -> "act1";
            case "act2", "spire2" -> "act2";
            default -> "elo";
        };
        UUID id = p.getUniqueId();
        UUID token = registerToken(id);
        var comp = store.getCompanion(id);
        int myElo = comp == null ? 1000 : comp.elo();
        String myAct1 = null, myAct2 = null;
        for (HubStore.CodexEntry entry : store.getCodexEntries(id, "spire_speedrun")) {
            if ("act1_solo".equals(entry.entryId())) myAct1 = formatSpeedrunSeconds(entry.bestValue());
            else if ("act2_solo".equals(entry.entryId())) myAct2 = formatSpeedrunSeconds(entry.bestValue());
        }

        String heading, selfLine;
        List<String> rows = new ArrayList<>();
        if ("act1".equals(tab)) {
            heading = "云城荣誉双榜 · 圣塔一幕「星环初试」";
            selfLine = "个人最佳：" + (myAct1 != null ? myAct1 : "尚未通关") + "（限时 180s）";
            var top = store.listTopCodex("spire_speedrun", "act1_solo", 6);
            for (int i = 0; i < top.size(); i++) {
                rows.add("#" + (i + 1) + " " + top.get(i).playerName() + " · " + formatSpeedrunSeconds(top.get(i).bestValue()));
            }
        } else if ("act2".equals(tab)) {
            heading = "云城荣誉双榜 · 圣塔二幕「星冕深层」";
            selfLine = "个人最佳：" + (myAct2 != null ? myAct2 : "尚未通关") + "（限时 210s）";
            var top = store.listTopCodex("spire_speedrun", "act2_solo", 6);
            for (int i = 0; i < top.size(); i++) {
                rows.add("#" + (i + 1) + " " + top.get(i).playerName() + " · " + formatSpeedrunSeconds(top.get(i).bestValue()));
            }
        } else {
            heading = "云城荣誉双榜 · 擂台积分榜";
            selfLine = "我的擂台积分：" + myElo;
            var top = store.listTopElo(6);
            for (int i = 0; i < top.size(); i++) {
                rows.add("#" + (i + 1) + " " + top.get(i).playerName() + " · " + top.get(i).elo() + " 分");
            }
        }

        if (SkyUiCards.folioLoaded(p)) {
            var data = new SkyUiCards.BoardCardData(heading, selfLine, rows);
            List<Painted.Tab> tabs = List.of(
                    boardTab(id, token, 0, "擂台积分榜", "查看全服擂台 ELO 排行", () -> openBoard(p, "elo")),
                    boardTab(id, token, 1, "圣塔一幕榜", "查看星环初试速通榜", () -> openBoard(p, "act1")),
                    boardTab(id, token, 2, "圣塔二幕榜", "查看星冕深层速通榜", () -> openBoard(p, "act2")),
                    boardTab(id, token, 3, "配装分享", "打开 10 位配装码工坊", () -> openBuildDialog(p)),
                    boardTab(id, token, 4, "挑战圣塔", "前往西北星环圣塔选关", () -> plugin.openMenu(p, "spire")),
                    boardTab(id, token, 5, "关闭榜单", "关闭云城荣誉双榜", () -> {}));
            SkyUiCards.showHonorBoard(p, data, tabs);
            return;
        }

        StringBuilder sb = new StringBuilder();
        sb.append(selfLine).append('\n').append('\n');
        if (rows.isEmpty()) {
            sb.append("暂无排行数据，前往擂台或圣塔留下首条纪录吧。");
        } else {
            for (String line : rows) {
                sb.append(line).append('\n');
            }
        }
        List<ActionButton> buttons = List.of(
                dialogButton(id, token, "擂台积分榜", () -> openBoard(p, "elo")),
                dialogButton(id, token, "圣塔一幕榜", () -> openBoard(p, "act1")),
                dialogButton(id, token, "圣塔二幕榜", () -> openBoard(p, "act2")),
                dialogButton(id, token, "配装分享", () -> openBuildDialog(p)),
                dialogButton(id, token, "挑战圣塔", () -> plugin.openMenu(p, "spire")),
                dialogButton(id, token, "关闭", () -> {}));
        int boardBanner = "elo".equals(tab) ? SkyUiCards.BANNER_PLAZA : SkyUiCards.BANNER_SPIRE;
        p.showDialog(Dialog.create(factory -> factory.empty()
                .base(DialogBase.builder(Component.text(heading, NamedTextColor.GOLD))
                        .pause(false).canCloseWithEscape(true)
                        .body(SkyUiCards.withOptionalBanner(plugin.pack.active(p), boardBanner, List.of(
                                DialogBody.item(ItemStack.of(Material.NETHER_STAR), null, false, false, 24, 24),
                                DialogBody.plainMessage(Component.text(sb.toString()), 300))))
                        .build())
                .type(DialogType.multiAction(buttons, null, 2))));
    }

    private boolean readyPlayer(Player p) {
        return Session.ready(p) && p.getWorld() == sky && !p.isDead() && !plugin.returning(p);
    }

    private UUID registerToken(UUID id) {
        UUID token = UUID.randomUUID();
        dialogTokens.put(id, token);
        return token;
    }

    private DialogAction.CustomClickAction customClickAction(UUID id, UUID token, Runnable action) {
        return DialogAction.customClick((view, audience) -> {
            if (!(audience instanceof Player player) || !player.getUniqueId().equals(id)) return;
            if (!plugin.isEnabled()) return;
            Bukkit.getScheduler().runTask(plugin, () -> {
                if (!dialogTokens.remove(id, token) || !readyPlayer(player)) return;
                action.run();
            });
        }, ClickCallback.Options.builder().uses(1).lifetime(Duration.ofSeconds(90)).build());
    }

    private ActionButton dialogButton(UUID id, UUID token, String label, Runnable action) {
        return ActionButton.create(Component.text(label), null, 150, customClickAction(id, token, action));
    }

    private Painted.Tab boardTab(UUID id, UUID token, int icon, String label, String tip, Runnable action) {
        var click = customClickAction(id, token, action);
        return new Painted.Tab(icon, label, tip, ClickEvent.custom(click.id(), click.additions()));
    }

    private static void require(boolean cond, String msg) {
        if (!cond) throw new AssertionError(msg);
    }

    public static void main(String[] args) {
        require("QDAB12CD34".equals(normalizeCode("qd-ab 12cd34")), "normalize valid code");
        require(normalizeCode("BAD") == null, "reject short code");
        require(normalizeCode("QD-AB!@#1234") == null, "reject non-alnum code");
        for (int i = 0; i < 20; i++) {
            String generated = generateShareCode();
            require(generated.startsWith("QD") && generated.length() == 10 && normalizeCode(generated) != null,
                    "generated code format: " + generated);
        }
        String json = encodeBuildPayload("t3_greatsword", "t3_bulwark", "rune_gale_step");
        BuildSnapshot snap = decodeBuildPayload(json);
        require("t3_greatsword".equals(snap.weaponId())
                && "t3_bulwark".equals(snap.armorId())
                && "rune_gale_step".equals(snap.runeId()),
                "build payload round-trip: " + snap);
        BuildSnapshot emptySnap = decodeBuildPayload("{}");
        require(emptySnap.weaponId().isEmpty() && emptySnap.armorId().isEmpty() && emptySnap.runeId().isEmpty(),
                "empty payload decodes cleanly");
        require("42.3s".equals(formatSpeedrunSeconds(1000.0 - 42.34)), "speedrun seconds format");
        System.out.println("SKY_SOCIAL_TESTS_PASSED");
    }
}
