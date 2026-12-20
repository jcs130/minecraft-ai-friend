package city.qideng.commons;

import city.qideng.session.Session;
import io.papermc.paper.chat.ChatRenderer;
import io.papermc.paper.event.player.ChatEvent;
import java.text.Normalizer;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.TimeUnit;
import java.util.regex.Pattern;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.NamedTextColor;
import net.kyori.adventure.text.serializer.plain.PlainTextComponentSerializer;
import org.bukkit.command.Command;
import org.bukkit.command.CommandExecutor;
import org.bukkit.command.CommandSender;
import org.bukkit.command.TabCompleter;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.HandlerList;
import org.bukkit.event.Listener;
import org.bukkit.event.player.PlayerCommandPreprocessEvent;
import org.bukkit.plugin.java.JavaPlugin;

/** Synchronous final audience check. No transcripts, implicit listeners or persistent shout mode. */
final class Chat implements Listener, CommandExecutor, TabCompleter {
    private static final long INTERVAL = TimeUnit.SECONDS.toNanos(5);
    private static final String LOCAL = "qideng.chat.local";
    private static final String SHOUT = "qideng.chat.shout";
    private static final PlainTextComponentSerializer TEXT = PlainTextComponentSerializer.plainText();
    private static final Pattern PRIVATE = Pattern.compile(
            "(?i)^/(?:minecraft:)?(?:msg|tell|w|whisper)\\s+(\\S+)\\s+(.+)$");
    private static final Pattern CREDENTIAL = Pattern.compile(
            "(?iu)(?:^|\\s)[!./\\\\#]*(?:authme:)?(?:login|l|register|reg|changepassword|changepass|"
            + "unregister|password|passwd|登录|注册|改密|密码|口令)(?:\\s+|\\s*[:=]\\s*)\\S"
            + "|(?:密码|口令)(?:是|为)\\S");
    private final JavaPlugin plugin;
    private final Map<UUID, Long> lastShout = new HashMap<>();

    Chat(JavaPlugin plugin) { this.plugin = plugin; }

    void shutdown() {
        HandlerList.unregisterAll(this);
        lastShout.clear();
    }

    static boolean sensitive(String body) {
        String normalized = Normalizer.normalize(body, Normalizer.Form.NFKC).replaceAll("\\p{Cf}", "");
        return CREDENTIAL.matcher(normalized).find();
    }

    static void warning(Player player) {
        player.sendMessage(Component.text("这条消息可能包含登录口令，已拦截。请使用账号命令。", NamedTextColor.RED));
    }

    private static boolean hears(Player speaker, Player listener, boolean global) {
        if (!listener.isOnline() || !Session.ready(listener) || !listener.hasPermission(global ? SHOUT : LOCAL)
                || !listener.canSee(speaker) || !speaker.canSee(listener)) return false;
        return global || (listener.getWorld() == speaker.getWorld()
                && listener.getLocation().distanceSquared(speaker.getLocation()) <= 48 * 48);
    }

    // Paper dispatches ChatEvent on the server thread after earlier async/chat authentication checks.
    @EventHandler(priority = EventPriority.HIGHEST, ignoreCancelled = true)
    public void chat(ChatEvent event) {
        event.setCancelled(true);
        Player p = event.getPlayer();
        if (!p.isOnline() || !Session.ready(p)) return;
        String body = TEXT.serialize(event.message()).strip();
        boolean global = body.startsWith("!") || body.startsWith("！");
        if (global) body = body.substring(1).strip();
        if (!p.hasPermission(global ? SHOUT : LOCAL)) {
            p.sendMessage("当前频道不可用。");
            return;
        }
        if (body.isBlank()) {
            p.sendMessage("请输入要发送的内容。");
            return;
        }
        if (sensitive(body) || sensitive(event.signedMessage().message())) {
            warning(p);
            return;
        }
        if (!global && org.bukkit.Bukkit.getWorlds().stream().anyMatch(w->w.hasMetadata("qideng-studio"))) {
            String operation=switch (body) {
                case "拍张照","拍照","拍一张" -> "snapshot";
                case "自拍","我要自拍" -> "selfie";
                case "想拍照","留影手账" -> "album";
                case "来张合影","邀请合影","合影" -> "together";
                case "打开相册","我的相册" -> "wall";
                case "写日记","记日记" -> "note";
                case "写本书","写书" -> "write";
                case "艺术长廊" -> "exhibition";
                case "世界任务","看看世界任务" -> "events";
                case "共建潮汐里","潮汐里","建设新聚落" -> "harbor";
                case "雾礁","野外首领","雾礁讨伐" -> "reef";
                default -> null;
            };
            if (operation!=null && (!java.util.Set.of("events","harbor","reef").contains(operation)
                || org.bukkit.Bukkit.getWorlds().stream().anyMatch(w->w.hasMetadata("qideng-tide")))) {
                event.viewers().clear();
                p.performCommand("qidengguild:qdguild "+operation);
                return;
            }
        }
        if (global) {
            long now = System.nanoTime();
            lastShout.values().removeIf(t -> now - t >= INTERVAL);
            if (lastShout.putIfAbsent(p.getUniqueId(), now) != null) {
                p.sendMessage("喊话冷却中，每 5 秒可发送一次。");
                return;
            }
        }
        // Never expand the original audience. The console is deliberately not a chat recipient.
        event.viewers().removeIf(a -> !(a instanceof Player listener) || !hears(p, listener, global));
        String world = switch (p.getWorld().getEnvironment()) {
            case NORMAL -> p.getWorld().getKey().toString().equals("qideng:sky") ? "浮空岛" : "主世界";
            case NETHER -> "下界";
            case THE_END -> "末地";
            default -> "异境";
        };
        var badge = Component.text("【" + (global ? "喊话" : "附近") + "·" + world + "】",
                global ? NamedTextColor.GOLD : NamedTextColor.GREEN);
        if (global) event.message(Component.text(body));
        event.renderer(ChatRenderer.viewerUnaware((source, name, text) ->
                badge.append(name.colorIfAbsent(NamedTextColor.WHITE))
                     .append(Component.text("　", NamedTextColor.WHITE))
                     .append(text.colorIfAbsent(NamedTextColor.WHITE))));
        event.setCancelled(false);
    }

    // A later HIGHEST listener can consume a private, face-to-face conversation.
    // Report an empty *player* audience only after the routing decision is final.
    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void noAudience(ChatEvent event) {
        String raw = event.signedMessage().message().strip();
        if (raw.startsWith("!") || raw.startsWith("！")) return;
        Player p = event.getPlayer();
        if (event.viewers().contains(p) && event.viewers().stream().noneMatch(a -> a != p)) {
            p.sendMessage("附近 48 格内没有其他玩家收听。使用 !内容 可向全服喊话。");
        }
    }

    @Override public boolean onCommand(CommandSender sender, Command command, String label, String[] args) {
        if (!(sender instanceof Player p) || !Session.ready(p) || !p.hasPermission(SHOUT)) return true;
        String body = String.join(" ", args).strip();
        if (body.isEmpty() || body.length() > 255 || body.chars().anyMatch(c -> c == '§' || c < 32 || c == 127)) {
            p.sendMessage("用法 /shout <1 至 255 字符的消息>");
        } else if (sensitive(body)) {
            warning(p);
        } else {
            // The fixed prefix keeps this on the ordinary chat path, including third-party filters.
            p.chat("!" + body);
        }
        return true;
    }

    @Override public List<String> onTabComplete(CommandSender sender, Command command, String alias, String[] args) {
        return List.of();
    }

    // No command replacement. Preserve vanilla routing and leave all AuthMe commands alone.
    @EventHandler(priority = EventPriority.HIGHEST, ignoreCancelled = true)
    public void privateMessage(PlayerCommandPreprocessEvent event) {
        var privateLine = PRIVATE.matcher(event.getMessage());
        if (!privateLine.matches()) return;
        Player sender = event.getPlayer();
        if (!Session.ready(sender)) {
            event.setCancelled(true);
            return;
        }
        if (sensitive(privateLine.group(2))) {
            event.setCancelled(true);
            warning(sender);
            return;
        }
        Player listener = plugin.getServer().getPlayerExact(privateLine.group(1));
        if (listener == null || !Session.ready(listener) || !sender.canSee(listener) || !listener.canSee(sender)) {
            event.setCancelled(true);
            sender.sendMessage("对方暂时无法接收私信。");
        }
    }
}
