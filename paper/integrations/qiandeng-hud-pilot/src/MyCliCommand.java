package org.qiandengji.hudpilot;

import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.NamedTextColor;
import org.bukkit.Bukkit;
import org.bukkit.command.Command;
import org.bukkit.command.CommandExecutor;
import org.bukkit.command.CommandSender;
import org.bukkit.command.TabCompleter;
import org.bukkit.entity.Player;

/**
 * Same-source read-only CLI (/mycli) exposing Cloud City profile, commissions,
 * professions, inbox, companion, landmarks, and changelog with rate-limited
 * --json output for Agent and player parity.
 */
public final class MyCliCommand implements CommandExecutor, TabCompleter {
    private static final long PLAYER_RATE_LIMIT_MS = 250L;
    private static final List<String> SUBCOMMANDS = List.of(
            "status", "commissions", "professions", "inbox", "companion", "landmarks", "catalog", "changelog"
    );

    private final HubStore store;
    private final HubConfig config;
    private final ContentRegistry registry;
    private final Map<UUID, Long> lastCallMs = new ConcurrentHashMap<>();

    public MyCliCommand(HubStore store, HubConfig config, ContentRegistry registry) {
        this.store = store;
        this.config = config;
        this.registry = registry;
    }

    @Override
    public boolean onCommand(CommandSender sender, Command command, String label, String[] args) {
        if (!"mycli".equalsIgnoreCase(command.getName())) return false;
        if (!sender.hasPermission("qiandeng.cli")) {
            sender.sendMessage(Component.text("§c缺少权限: qiandeng.cli", NamedTextColor.RED));
            return true;
        }

        boolean json = false;
        String sub = null;
        String optionalPlayerArg = null;
        for (String arg : args) {
            if ("--json".equalsIgnoreCase(arg)) {
                json = true;
            } else if (sub == null) {
                sub = arg.toLowerCase(Locale.ROOT);
            } else if (optionalPlayerArg == null) {
                optionalPlayerArg = arg;
            }
        }
        if (sub == null) {
            sub = "status";
        }

        if (json && !sender.hasPermission("qiandeng.cli.json")) {
            sender.sendMessage(Component.text("§c缺少权限: qiandeng.cli.json", NamedTextColor.RED));
            return true;
        }

        if (sender instanceof Player player) {
            long now = System.currentTimeMillis();
            Long prev = lastCallMs.put(player.getUniqueId(), now);
            if (prev != null && (now - prev) < PLAYER_RATE_LIMIT_MS) {
                sendResult(sender, json, "{\"ok\":false,\"error\":\"rate_limited\"}",
                        "§c调用过快，请稍候再试。", NamedTextColor.RED);
                return true;
            }
        }

        if ("landmarks".equals(sub)) {
            handleLandmarks(sender, json);
            return true;
        }
        if ("catalog".equals(sub)) {
            handleCatalog(sender, json);
            return true;
        }
        if ("changelog".equals(sub)) {
            handleChangelog(sender, json);
            return true;
        }

        Player target = resolveReadTarget(sender, optionalPlayerArg);
        if (target == null) {
            sendResult(sender, json, "{\"ok\":false,\"error\":\"no_target_player\"}",
                    "未找到在线目标玩家。", NamedTextColor.RED);
            return true;
        }

        HubStore.PlayerProfile prof = store.loadOrCreate(target.getUniqueId(), target.getName());
        switch (sub) {
            case "status" -> handleStatus(sender, target, prof, json);
            case "commissions" -> handleCommissions(sender, target, json);
            case "professions" -> handleProfessions(sender, target, json);
            case "inbox" -> handleInbox(sender, target, json);
            case "companion" -> handleCompanion(sender, target, json);
            default -> sendResult(sender, json,
                    "{\"ok\":false,\"error\":\"unknown_subcommand\"}",
                    "用法: /mycli <status|commissions|professions|inbox|companion|landmarks|catalog|changelog> [--json]",
                    NamedTextColor.AQUA);
        }
        return true;
    }

    private Player resolveReadTarget(CommandSender sender, String optionalPlayerArg) {
        if (sender instanceof Player player) {
            if (optionalPlayerArg != null && sender.hasPermission("qiandeng.admin")) {
                return Bukkit.getPlayerExact(optionalPlayerArg);
            }
            return player;
        }
        if (optionalPlayerArg != null) {
            return Bukkit.getPlayerExact(optionalPlayerArg);
        }
        for (Player online : Bukkit.getOnlinePlayers()) {
            return online;
        }
        return null;
    }

    private void handleStatus(CommandSender sender, Player target, HubStore.PlayerProfile p, boolean json) {
        int claimed = store.getClaimedCount(target.getUniqueId());
        int inboxCount = store.countUnclaimedInbox(target.getUniqueId());
        if (json) {
            StringBuilder sb = new StringBuilder();
            sb.append("{\"ok\":true,\"subcommand\":\"status\"")
                    .append(",\"player\":").append(jsonStr(p.name()))
                    .append(",\"uuid\":").append(jsonStr(p.uuid().toString()))
                    .append(",\"coins\":").append(p.coins())
                    .append(",\"tokens\":").append(p.tokens())
                    .append(",\"dailyEnergy\":").append(p.dailyEnergy())
                    .append(",\"maxEnergy\":").append(HubStore.MAX_DAILY_ENERGY)
                    .append(",\"claimsDone\":").append(claimed)
                    .append(",\"maxClaims\":").append(HubStore.MAX_DAILY_CLAIMS)
                    .append(",\"blessing\":").append(jsonStr(p.blessing()))
                    .append(",\"hudStyle\":").append(jsonStr(p.hudStyle()))
                    .append(",\"vfxMode\":").append(jsonStr(p.vfxMode()))
                    .append(",\"ftueStep\":").append(p.ftueStep())
                    .append(",\"noSkydive\":").append(p.noSkydive())
                    .append(",\"unclaimedInbox\":").append(inboxCount)
                    .append(",\"version\":").append(jsonStr(config.serverVersion()))
                    .append('}');
            sender.sendMessage(Component.text(sb.toString()));
            return;
        }
        sender.sendMessage(Component.text(String.format(Locale.ROOT,
                "✦ [%s] v%s | 灯币=%d | 星徽=%d | 精力=%d/%d | 委托=%d/%d | 待领=%d | 赐福=%s | 风格=%s | FTUE=%d",
                p.name(), config.serverVersion(), p.coins(), p.tokens(),
                p.dailyEnergy(), HubStore.MAX_DAILY_ENERGY,
                claimed, HubStore.MAX_DAILY_CLAIMS, inboxCount,
                p.blessing(), p.hudStyle(), p.ftueStep()), NamedTextColor.AQUA));
    }

    private void handleCommissions(CommandSender sender, Player target, boolean json) {
        List<HubStore.CommissionEntry> list = store.getCommissions(target.getUniqueId());
        int claimed = store.getClaimedCount(target.getUniqueId());
        if (json) {
            StringBuilder sb = new StringBuilder();
            sb.append("{\"ok\":true,\"subcommand\":\"commissions\"")
                    .append(",\"claimsDone\":").append(claimed)
                    .append(",\"maxClaims\":").append(HubStore.MAX_DAILY_CLAIMS)
                    .append(",\"items\":[");
            for (int i = 0; i < list.size(); i++) {
                HubStore.CommissionEntry e = list.get(i);
                if (i > 0) sb.append(',');
                sb.append("{\"slot\":").append(e.slot())
                        .append(",\"id\":").append(jsonStr(e.templateId()))
                        .append(",\"title\":").append(jsonStr(e.title()))
                        .append(",\"category\":").append(jsonStr(e.category()))
                        .append(",\"progress\":").append(e.progress())
                        .append(",\"target\":").append(e.targetCount())
                        .append(",\"completed\":").append(e.isCompleted())
                        .append(",\"claimed\":").append(e.claimed())
                        .append(",\"rewardCoins\":").append(e.rewardCoins())
                        .append(",\"rewardTokens\":").append(e.rewardTokens())
                        .append('}');
            }
            sb.append("]}");
            sender.sendMessage(Component.text(sb.toString()));
            return;
        }
        sender.sendMessage(Component.text("✦ 今日 3 选 2 委托 (" + claimed + "/" + HubStore.MAX_DAILY_CLAIMS + ")：", NamedTextColor.GOLD));
        for (HubStore.CommissionEntry e : list) {
            String st = e.claimed() ? "已领" : (e.isCompleted() ? "可领" : (e.progress() + "/" + e.targetCount()));
            sender.sendMessage(Component.text("  [" + e.slot() + "] [" + e.category() + "] " + e.title()
                    + " -> " + st + " (" + e.rewardCoins() + "币+" + e.rewardTokens() + "印)", NamedTextColor.WHITE));
        }
    }

    private void handleProfessions(CommandSender sender, Player target, boolean json) {
        List<HubStore.ProfessionRecord> list = store.getProfessions(target.getUniqueId());
        if (json) {
            StringBuilder sb = new StringBuilder("{\"ok\":true,\"subcommand\":\"professions\",\"items\":[");
            for (int i = 0; i < list.size(); i++) {
                HubStore.ProfessionRecord pr = list.get(i);
                if (i > 0) sb.append(',');
                sb.append("{\"id\":").append(jsonStr(pr.professionId()))
                        .append(",\"level\":").append(pr.level())
                        .append(",\"exp\":").append(pr.exp())
                        .append('}');
            }
            sb.append("]}");
            sender.sendMessage(Component.text(sb.toString()));
            return;
        }
        sender.sendMessage(Component.text("✦ 自由 5 专业等级：", NamedTextColor.AQUA));
        for (HubStore.ProfessionRecord pr : list) {
            sender.sendMessage(Component.text("  - " + pr.professionId() + " Lv." + pr.level() + " (EXP " + pr.exp() + ")", NamedTextColor.WHITE));
        }
    }

    private void handleInbox(CommandSender sender, Player target, boolean json) {
        List<HubStore.InboxEntry> list = store.listUnclaimedInbox(target.getUniqueId(), 18);
        if (json) {
            StringBuilder sb = new StringBuilder();
            sb.append("{\"ok\":true,\"subcommand\":\"inbox\",\"count\":").append(list.size()).append(",\"items\":[");
            for (int i = 0; i < list.size(); i++) {
                HubStore.InboxEntry e = list.get(i);
                if (i > 0) sb.append(',');
                sb.append("{\"inboxId\":").append(jsonStr(e.inboxId()))
                        .append(",\"source\":").append(jsonStr(e.sourceType()))
                        .append(",\"title\":").append(jsonStr(e.title()))
                        .append(",\"expireAt\":").append(e.expireAt())
                        .append('}');
            }
            sb.append("]}");
            sender.sendMessage(Component.text(sb.toString()));
            return;
        }
        sender.sendMessage(Component.text("✦ Pending Inbox 待领数量: " + list.size() + "（输入 /inbox 打开领取面板）", NamedTextColor.YELLOW));
        for (HubStore.InboxEntry e : list) {
            sender.sendMessage(Component.text("  - " + e.inboxId() + " [" + e.sourceType() + "] " + e.title(), NamedTextColor.WHITE));
        }
    }

    private void handleCompanion(CommandSender sender, Player target, boolean json) {
        HubStore.CompanionRecord c = store.getCompanion(target.getUniqueId());
        if (c == null) {
            sendResult(sender, json, "{\"ok\":false,\"error\":\"companion_missing\"}",
                    "未找到女仆伙伴档案。", NamedTextColor.RED);
            return;
        }
        int unseen = store.countUnseenDefenderMatches(target.getUniqueId());
        if (json) {
            String s = "{\"ok\":true,\"subcommand\":\"companion\""
                    + ",\"name\":" + jsonStr(c.maidName())
                    + ",\"bondLevel\":" + c.bondLevel()
                    + ",\"bondXp\":" + c.bondXp()
                    + ",\"strategy\":" + jsonStr(c.strategy())
                    + ",\"elo\":" + c.elo()
                    + ",\"skinId\":" + jsonStr(c.skinId())
                    + ",\"revision\":" + c.revision()
                    + ",\"unseenMatches\":" + unseen
                    + '}';
            sender.sendMessage(Component.text(s));
            return;
        }
        sender.sendMessage(Component.text(String.format(Locale.ROOT,
                "✦ 女仆「%s」Lv.%d (%d XP) | 策略=%s | Elo=%d | Rev=%d | 未读战报=%d",
                c.maidName(), c.bondLevel(), c.bondXp(), c.strategy(), c.elo(), c.revision(), unseen),
                NamedTextColor.LIGHT_PURPLE));
    }

    private void handleLandmarks(CommandSender sender, boolean json) {
        Map<String, HubConfig.LandmarkSpec> map = config.landmarks();
        if (json) {
            StringBuilder sb = new StringBuilder();
            sb.append("{\"ok\":true,\"subcommand\":\"landmarks\"")
                    .append(",\"hubWorld\":").append(jsonStr(config.hubWorldName()))
                    .append(",\"wildWorld\":").append(jsonStr(config.wildWorldName()))
                    .append(",\"skydiveTriggerY\":").append(config.skydiveTriggerY())
                    .append(",\"skydiveMode\":").append(jsonStr(config.skydiveMode()))
                    .append(",\"items\":[");
            int idx = 0;
            for (HubConfig.LandmarkSpec lm : map.values()) {
                if (idx++ > 0) sb.append(',');
                sb.append("{\"id\":").append(jsonStr(lm.id()))
                        .append(",\"kind\":").append(jsonStr(lm.kind()))
                        .append(",\"enabled\":").append(lm.enabled())
                        .append(",\"x\":").append(lm.point().x())
                        .append(",\"y\":").append(lm.point().y())
                        .append(",\"z\":").append(lm.point().z())
                        .append(",\"yaw\":").append(lm.point().yaw())
                        .append('}');
            }
            sb.append("]}");
            sender.sendMessage(Component.text(sb.toString()));
            return;
        }
        sender.sendMessage(Component.text("✦ 云城配置地标 (" + map.size() + ") · world=" + config.hubWorldName(), NamedTextColor.AQUA));
        for (HubConfig.LandmarkSpec lm : map.values()) {
            HubConfig.PointSpec pt = lm.point();
            sender.sendMessage(Component.text(String.format(Locale.ROOT,
                    "  - %s [%s/%s] (%.2f, %.2f, %.2f yaw=%.1f)",
                    lm.id(), lm.kind(), lm.enabled() ? "ON" : "OFF", pt.x(), pt.y(), pt.z(), pt.yaw()),
                    NamedTextColor.WHITE));
        }
    }

    private void handleCatalog(CommandSender sender, boolean json) {
        if (registry == null) {
            sendResult(sender, json, "{\"ok\":false,\"error\":\"registry_unavailable\"}",
                    "内容目录尚未加载。", NamedTextColor.RED);
            return;
        }
        if (json) {
            StringBuilder sb = new StringBuilder();
            sb.append("{\"ok\":true,\"subcommand\":\"catalog\"")
                    .append(",\"schemaVersion\":").append(jsonStr(registry.schemaVersion()))
                    .append(",\"counts\":{")
                    .append("\"weapons\":").append(registry.weapons().size())
                    .append(",\"armors\":").append(registry.armors().size())
                    .append(",\"runes\":").append(registry.runes().size())
                    .append(",\"consumables\":").append(registry.consumables().size())
                    .append(",\"materials\":").append(registry.materials().size())
                    .append(",\"enhanceLevels\":").append(registry.enhanceLevels().size())
                    .append(",\"commissions\":").append(registry.commissions().size())
                    .append('}')
                    .append(",\"weapons\":").append(jsonIdArray(registry.weapons().keySet()))
                    .append(",\"armors\":").append(jsonIdArray(registry.armors().keySet()))
                    .append(",\"runes\":").append(jsonIdArray(registry.runes().keySet()))
                    .append(",\"consumables\":").append(jsonIdArray(registry.consumables().keySet()))
                    .append(",\"materials\":").append(jsonIdArray(registry.materials().keySet()))
                    .append(",\"commissions\":").append(jsonIdArray(registry.commissions().keySet()))
                    .append('}');
            sender.sendMessage(Component.text(sb.toString()));
            return;
        }
        sender.sendMessage(Component.text("✦ 云城内容目录: " + registry.summaryCounts(), NamedTextColor.AQUA));
    }

    private static String jsonIdArray(Iterable<String> ids) {
        StringBuilder sb = new StringBuilder("[");
        int i = 0;
        for (String id : ids) {
            if (i++ > 0) sb.append(',');
            sb.append(jsonStr(id));
        }
        return sb.append(']').toString();
    }

    private void handleChangelog(CommandSender sender, boolean json) {
        List<String> notes = config.changelog();
        if (json) {
            StringBuilder sb = new StringBuilder();
            sb.append("{\"ok\":true,\"subcommand\":\"changelog\",\"version\":")
                    .append(jsonStr(config.serverVersion()))
                    .append(",\"notes\":[");
            for (int i = 0; i < notes.size(); i++) {
                if (i > 0) sb.append(',');
                sb.append(jsonStr(notes.get(i)));
            }
            sb.append("]}");
            sender.sendMessage(Component.text(sb.toString()));
            return;
        }
        sender.sendMessage(Component.text("✦ 栖灯云城 v" + config.serverVersion() + " 居民更新公告：", NamedTextColor.GOLD));
        for (String line : notes) {
            sender.sendMessage(Component.text("  " + line, NamedTextColor.WHITE));
        }
    }

    private static void sendResult(CommandSender sender, boolean json, String jsonBody,
                                   String textBody, NamedTextColor color) {
        if (json) {
            sender.sendMessage(Component.text(jsonBody));
        } else {
            sender.sendMessage(Component.text(textBody, color));
        }
    }

    private static String jsonStr(String s) {
        if (s == null) return "null";
        StringBuilder sb = new StringBuilder(s.length() + 4);
        sb.append('"');
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            switch (c) {
                case '"' -> sb.append("\\\"");
                case '\\' -> sb.append("\\\\");
                case '\b' -> sb.append("\\b");
                case '\f' -> sb.append("\\f");
                case '\n' -> sb.append("\\n");
                case '\r' -> sb.append("\\r");
                case '\t' -> sb.append("\\t");
                default -> {
                    if (c < 0x20) {
                        sb.append(String.format(Locale.ROOT, "\\u%04x", (int) c));
                    } else {
                        sb.append(c);
                    }
                }
            }
        }
        sb.append('"');
        return sb.toString();
    }

    @Override
    public List<String> onTabComplete(CommandSender sender, Command command, String alias, String[] args) {
        if (!"mycli".equalsIgnoreCase(command.getName())) return List.of();
        if (args.length == 1) {
            return SUBCOMMANDS;
        }
        if (args.length == 2 && sender.hasPermission("qiandeng.cli.json")) {
            return List.of("--json");
        }
        return List.of();
    }
}
