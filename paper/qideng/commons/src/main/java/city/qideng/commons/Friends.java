package city.qideng.commons;

import city.qideng.session.Session;
import java.io.IOException;
import java.nio.file.Files;
import java.sql.*;
import java.util.*;
import java.util.concurrent.*;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.event.ClickEvent;
import net.kyori.adventure.text.format.NamedTextColor;
import org.bukkit.Bukkit;
import org.bukkit.GameMode;
import org.bukkit.entity.Player;
import org.bukkit.event.*;
import org.bukkit.event.player.PlayerGameModeChangeEvent;
import org.bukkit.event.player.PlayerQuitEvent;
import org.bukkit.scheduler.BukkitTask;

/** Session-bound invitations. A confirmed friendship is one undirected SQLite row. */
final class Friends implements Listener {
    enum Kind { FRIEND, INCOMING, OUTGOING, AVAILABLE }
    record Entry(UUID id, String name, Kind kind, boolean online) {}

    private record Pair(UUID a, UUID b) {
        static Pair of(UUID x, UUID y) {
            return x.compareTo(y) < 0 ? new Pair(x, y) : new Pair(y, x);
        }
    }
    private record Friendship(Pair pair, String aName, String bName) {
        String name(UUID id) { return id.equals(pair.a) ? aName : bName; }
    }
    private record Invite(Player sender, Player receiver, long sent) {}
    private record Choice(Entry entry, Player peer, Friendship friend, Invite invite) {}
    private record View(Player viewer, long opened, Map<UUID, Choice> choices) {}

    private static final int MAX_FRIENDS = 100, MAX_SENT = 6, MAX_RECEIVED = 12;
    private static final long TTL = TimeUnit.MINUTES.toNanos(2);
    private static final long RATE = TimeUnit.SECONDS.toNanos(5);
    private static final String STALE = "这页的信息已变化，请重新打开好友簿。";
    private static final String UNAVAILABLE = "好友簿暂时无法使用。";
    private final Commons plugin;
    private final Map<UUID, Map<UUID, Friendship>> friends = new HashMap<>();
    private final Map<Pair, Invite> invites = new HashMap<>();
    private final Map<UUID, View> views = new HashMap<>();
    private final Map<UUID, Long> sent = new HashMap<>();
    private final Map<Pair, Long> cooldown = new HashMap<>();
    private final Set<UUID> saving = new HashSet<>();
    private final ExecutorService writer = Executors.newSingleThreadExecutor(
            Thread.ofPlatform().daemon().name("qideng-friends").factory());
    private final Queue<Runnable> replies = new ConcurrentLinkedQueue<>();
    private final BukkitTask task;
    private Connection db;
    private boolean unavailable;
    private int ticks;

    Friends(Commons plugin) {
        this.plugin = plugin;
        try {
            var folder = Files.createDirectories(plugin.getDataFolder().toPath());
            db = DriverManager.getConnection("jdbc:sqlite:" + folder.resolve("friends.sqlite").toAbsolutePath());
            try (var sql = db.createStatement()) {
                sql.execute("PRAGMA busy_timeout=250");
                sql.execute("PRAGMA synchronous=FULL");
                sql.execute("PRAGMA secure_delete=ON");
                sql.execute("CREATE TABLE IF NOT EXISTS friends (a TEXT NOT NULL, b TEXT NOT NULL, "
                        + "a_name TEXT NOT NULL, b_name TEXT NOT NULL, PRIMARY KEY(a,b), CHECK(a<>b))");
                try (var r = sql.executeQuery("SELECT a,b,a_name,b_name FROM friends")) {
                    while (r.next()) {
                        UUID a = UUID.fromString(r.getString(1)), b = UUID.fromString(r.getString(2));
                        if (a.compareTo(b) >= 0 || full(a) || full(b)) throw new SQLException();
                        publish(new Friendship(new Pair(a,b), r.getString(3), r.getString(4)), true);
                    }
                }
            }
        } catch (IOException | SQLException | IllegalArgumentException failure) {
            fail();
        }
        task = Bukkit.getScheduler().runTaskTimer(plugin, this::tick, 1, 1);
    }

    private void fail() {
        unavailable = true;
        plugin.getLogger().severe("Friend storage unavailable. Check friends.sqlite before restarting.");
    }

    private void tick() {
        for (Runnable r; (r = replies.poll()) != null;) r.run();
        if (++ticks < 100) return;
        ticks = 0;
        long now = System.nanoTime();
        views.values().removeIf(v -> now - v.opened >= TTL);
        sent.values().removeIf(t -> now - t >= RATE);
        cooldown.values().removeIf(t -> now - t >= TTL);
        invites.values().removeIf(i -> now - i.sent >= TTL || visible(i.sender, i.receiver.getUniqueId()) != i.receiver);
    }

    private static boolean ready(Player p) {
        return p != null && p.isOnline() && Bukkit.getPlayer(p.getUniqueId()) == p && Session.ready(p)
                && p.getGameMode() != GameMode.SPECTATOR && !p.hasMetadata("NPC");
    }

    Player visible(Player p, UUID id) {
        if (!ready(p) || id == null || p.getUniqueId().equals(id)) return null;
        Player other = Bukkit.getPlayer(id);
        return ready(other) && p.canSee(other) && other.canSee(p) ? other : null;
    }

    private Map<UUID, Friendship> known(UUID id) { return friends.getOrDefault(id, Map.of()); }
    private boolean full(UUID id) { return known(id).size() >= MAX_FRIENDS; }

    boolean available() { return !unavailable; }

    List<Entry> list(Player p) {
        if (unavailable || !ready(p)) return List.of();
        UUID me = p.getUniqueId();
        long now = System.nanoTime();
        var choices = new HashMap<UUID, Choice>();
        // A hidden friend has exactly the same label and actions as an offline friend.
        known(me).forEach((id, f) -> choices.put(id, new Choice(
                new Entry(id, f.name(id), Kind.FRIEND, false), null, f, null)));
        for (Player other : Bukkit.getOnlinePlayers()) {
            UUID id = other.getUniqueId();
            if (visible(p, id) != other) continue;
            var friend = known(me).get(id);
            Pair pair = Pair.of(me, id);
            var invite = invites.get(pair);
            if (invite != null && now - invite.sent >= TTL) {
                invites.remove(pair);
                invite = null;
            }
            Kind kind = friend != null ? Kind.FRIEND : invite == null ? Kind.AVAILABLE
                    : invite.sender == p ? Kind.OUTGOING : Kind.INCOMING;
            choices.put(id, new Choice(new Entry(id, other.getName(), kind, true), other, friend, invite));
        }
        views.put(me, new View(p, now, choices));
        return choices.values().stream().map(Choice::entry).sorted(Comparator.comparing(Entry::kind)
                .thenComparing(Entry::online, Comparator.reverseOrder())
                .thenComparing(Entry::name, String.CASE_INSENSITIVE_ORDER)).toList();
    }

    // Compare the exact session and invitation seen in the menu, even on a same-UUID reconnect.
    String act(Player p, UUID id, Kind expected, String action) {
        if (unavailable || !ready(p)) return UNAVAILABLE;
        UUID me = p.getUniqueId();
        long now = System.nanoTime();
        View view = views.get(me);
        if (view == null || view.viewer != p || now - view.opened >= TTL || action == null) return STALE;
        Choice shown = view.choices.get(id);
        if (shown == null || shown.entry.kind != expected || shown.peer != visible(p, id)) return STALE;
        Pair pair = Pair.of(me, id);
        if (shown.friend != known(me).get(id) || shown.invite != invites.get(pair)) return STALE;
        if (saving.contains(me) || saving.contains(id)) return "好友簿正在更新，请稍后再试。";
        Player other = shown.peer;
        if (expected == Kind.FRIEND && action.equals("remove")) {
            return save(p, other, shown.friend, false);
        }
        if (other == null) return STALE;
        if (expected == Kind.AVAILABLE && action.equals("invite")) {
            if (full(me) || full(id)) return "好友名额已满。";
            if (now - sent.getOrDefault(me, now - RATE) < RATE) return "每 5 秒可以发出一次好友邀请。";
            if (now - cooldown.getOrDefault(pair, now - TTL) < TTL) return "请过一会儿再向对方发邀请。";
            if (invites.values().stream().filter(i -> i.sender == p).count() >= MAX_SENT
                    || invites.values().stream().filter(i -> i.receiver == other).count() >= MAX_RECEIVED)
                return "待处理的邀请太多，请稍后再试。";
            invites.put(pair, new Invite(p, other, now));
            sent.put(me, now);
            cooldown.put(pair, now);
            notifyPlayer(other, p.getName() + " 想加你为好友，邀请 2 分钟内有效。");
            return "已向 " + other.getName() + " 发出好友邀请。";
        }
        Invite i = shown.invite;
        if (i == null || now - i.sent >= TTL) return STALE;
        if (i.sender == p && i.receiver == other && action.equals("cancel")) {
            invites.remove(pair);
            return "已撤回好友邀请。";
        }
        if (i.receiver != p || i.sender != other) return STALE;
        if (action.equals("decline")) {
            invites.remove(pair);
            return "已婉拒好友邀请。";
        }
        if (!action.equals("accept")) return STALE;
        if (full(me) || full(id)) return "好友名额已满。";
        boolean first = pair.a.equals(me);
        return save(p, other, new Friendship(pair, first ? p.getName() : other.getName(),
                first ? other.getName() : p.getName()), true);
    }

    private static void notifyPlayer(Player p, String text) {
        p.sendMessage(Component.text(text, NamedTextColor.YELLOW)
                .append(Component.text("〔好友簿〕", NamedTextColor.AQUA)
                        .clickEvent(ClickEvent.runCommand("/menu friends"))));
    }

    // No Bukkit calls on the worker. Reserve both endpoints until SQLite commits the single row.
    private String save(Player p, Player other, Friendship f, boolean add) {
        Pair pair = f.pair;
        saving.add(pair.a);
        saving.add(pair.b);
        writer.execute(() -> {
            String sql = add ? "INSERT INTO friends(a,b,a_name,b_name) VALUES(?,?,?,?)"
                    : "DELETE FROM friends WHERE a=? AND b=?";
            try (var st = db.prepareStatement(sql)) {
                st.setString(1, pair.a.toString());
                st.setString(2, pair.b.toString());
                if (add) {
                    st.setString(3, f.aName);
                    st.setString(4, f.bName);
                }
                if (st.executeUpdate() != 1) throw new SQLException();
            } catch (SQLException error) {
                replies.add(() -> {
                    fail();
                    if (ready(p)) p.sendMessage(UNAVAILABLE);
                });
                return;
            }
            replies.add(() -> {
                publish(f, add);
                saving.remove(pair.a);
                saving.remove(pair.b);
                invites.remove(pair);
                if (!add) cooldown.put(pair, System.nanoTime());
                if (ready(p)) notifyPlayer(p, add ? "你和 " + other.getName() + " 已成为好友。" : "已解除好友关系。");
                if (add && visible(p, other.getUniqueId()) == other)
                    notifyPlayer(other, "你和 " + p.getName() + " 已成为好友。");
            });
        });
        return add ? "正在保存好友关系。" : "正在解除好友关系。";
    }

    private void publish(Friendship f, boolean add) {
        UUID a = f.pair.a, b = f.pair.b;
        if (add) {
            friends.computeIfAbsent(a, k -> new HashMap<>()).put(b, f);
            friends.computeIfAbsent(b, k -> new HashMap<>()).put(a, f);
        } else {
            friends.get(a).remove(b);
            friends.get(b).remove(a);
            if (friends.get(a).isEmpty()) friends.remove(a);
            if (friends.get(b).isEmpty()) friends.remove(b);
        }
    }

    private void leave(Player p) {
        UUID id = p.getUniqueId();
        views.remove(id);
        for (View v : views.values()) v.choices.remove(id);
        invites.values().removeIf(i -> i.sender == p || i.receiver == p);
    }

    @EventHandler(priority = EventPriority.MONITOR)
    public void quit(PlayerQuitEvent event) { leave(event.getPlayer()); }

    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void mode(PlayerGameModeChangeEvent event) {
        if (event.getNewGameMode() == GameMode.SPECTATOR) leave(event.getPlayer());
    }

    void shutdown() {
        unavailable = true;
        HandlerList.unregisterAll(this);
        task.cancel();
        writer.close();
        replies.clear();
        if (db != null) try { db.close(); } catch (SQLException error) { fail(); }
    }
}
