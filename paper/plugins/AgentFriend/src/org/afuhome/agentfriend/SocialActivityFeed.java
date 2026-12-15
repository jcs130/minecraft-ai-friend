package org.afuhome.agentfriend;

import com.google.gson.Gson;
import com.google.gson.GsonBuilder;
import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Deque;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import org.bukkit.Bukkit;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.inventory.InventoryCloseEvent;
import org.bukkit.event.inventory.InventoryOpenEvent;
import org.bukkit.event.player.PlayerJoinEvent;
import org.bukkit.event.player.PlayerQuitEvent;
import org.bukkit.inventory.Inventory;
import org.bukkit.inventory.ItemStack;

/** Structured social activity feed for auction sales, guild chests, commissions, board replies, and parties. */
final class SocialActivityFeed implements Listener {
    private static final int MAX_EVENTS = 500;
    private static final int PAGE_SIZE = 10;
    private static final Gson GSON = new GsonBuilder().disableHtmlEscaping().create();

    private record ChestSession(GuildSharedStorage.RegisteredChest chest, Map<Material, Integer> before) {}

    private final AgentFriendPlugin plugin;
    private final Path file;
    private final Deque<JsonObject> events = new ArrayDeque<>();
    private final Map<UUID, Long> lastSeenAt = new HashMap<>();
    private final Map<UUID, ChestSession> openChests = new HashMap<>();

    SocialActivityFeed(AgentFriendPlugin plugin) {
        this.plugin = plugin;
        this.file = plugin.getDataFolder().toPath().resolve("social-feed.json");
        load();
        Bukkit.getPluginManager().registerEvents(this, plugin);
    }

    synchronized void record(String category, String eventType, UUID actorUuid, String actorName,
                             UUID targetUuid, String targetName, String summary, JsonObject detail) {
        JsonObject row = new JsonObject();
        row.addProperty("id", "sf_" + UUID.randomUUID().toString().replace("-", "").substring(0, 12));
        row.addProperty("category", category);
        row.addProperty("event", eventType);
        row.addProperty("at", System.currentTimeMillis());
        if (actorUuid != null) row.addProperty("actorUuid", actorUuid.toString());
        if (actorName != null && !actorName.isBlank()) row.addProperty("actorName", actorName);
        if (targetUuid != null) row.addProperty("targetUuid", targetUuid.toString());
        if (targetName != null && !targetName.isBlank()) row.addProperty("targetName", targetName);
        row.addProperty("summary", summary == null ? "" : summary);
        if (detail != null) row.add("detail", detail.deepCopy());
        events.addFirst(row);
        while (events.size() > MAX_EVENTS) events.removeLast();
        save();
    }

    void query(Player player, String filter, int page, boolean json) {
        String normalized = filter == null || filter.isBlank() ? "all" : filter.toLowerCase(Locale.ROOT);
        if (!Set.of("all", "mine", "market", "chest", "commission", "board", "party").contains(normalized)) {
            JsonObject err = new JsonObject();
            err.addProperty("schemaVersion", 1);
            err.addProperty("success", false);
            err.addProperty("reason", "invalid_filter");
            err.addProperty("message", "可选分类：all|mine|market|chest|commission|board|party");
            if (json) player.sendMessage("MC_SOCIAL_FEED " + err);
            else player.sendMessage("§e用法：/mycli social feed [all|mine|market|chest|commission|board|party] [页码] [--json]");
            return;
        }
        int safePage = Math.max(1, page);
        String selfId = player.getUniqueId().toString();
        List<JsonObject> matched = new ArrayList<>();
        synchronized (this) {
            for (JsonObject row : events) {
                String cat = row.has("category") ? row.get("category").getAsString() : "";
                boolean involvesSelf = selfId.equals(text(row, "actorUuid")) || selfId.equals(text(row, "targetUuid"));
                // Party locations and confirmations are never public history, including legacy rows.
                if ("party".equals(cat) && !involvesSelf) continue;
                if (normalized.equals("all") || (normalized.equals("mine") && involvesSelf) || normalized.equals(cat)) {
                    matched.add(row.deepCopy());
                }
            }
            lastSeenAt.put(player.getUniqueId(), System.currentTimeMillis());
        }
        int pages = Math.max(1, (matched.size() + PAGE_SIZE - 1) / PAGE_SIZE);
        safePage = Math.min(safePage, pages);
        int from = (safePage - 1) * PAGE_SIZE;
        int to = Math.min(matched.size(), from + PAGE_SIZE);
        JsonArray items = new JsonArray();
        for (int i = from; i < to; i++) items.add(matched.get(i));
        JsonObject out = new JsonObject();
        out.addProperty("schemaVersion", 1);
        out.addProperty("success", true);
        out.addProperty("filter", normalized);
        out.addProperty("page", safePage);
        out.addProperty("pages", pages);
        out.addProperty("total", matched.size());
        out.add("events", items);
        if (json) {
            player.sendMessage("MC_SOCIAL_FEED " + out);
            return;
        }
        player.sendMessage("§6【社会动态流水 · " + normalized + "】第 " + safePage + "/" + pages + " 页（共 " + matched.size() + " 条）");
        if (items.isEmpty()) {
            player.sendMessage("§7暂无相关动态。");
            return;
        }
        for (JsonElement elem : items) {
            JsonObject row = elem.getAsJsonObject();
            player.sendMessage("§e[" + text(row, "category") + "] §f" + text(row, "summary"));
        }
    }

    @EventHandler(priority = EventPriority.MONITOR)
    public void onJoin(PlayerJoinEvent event) {
        Player player = event.getPlayer();
        UUID id = player.getUniqueId();
        Bukkit.getScheduler().runTaskLater(plugin, () -> {
            if (!player.isOnline() || plugin.isObserver(player)) return;
            long since;
            int unread = 0;
            String self = id.toString();
            synchronized (this) {
                since = lastSeenAt.getOrDefault(id, 0L);
                if (since > 0L) {
                    for (JsonObject row : events) {
                        if (row.has("at") && row.get("at").getAsLong() <= since) break;
                        if (self.equals(text(row, "targetUuid")) && !self.equals(text(row, "actorUuid"))) unread++;
                    }
                }
            }
            if (unread > 0) {
                JsonObject notice = new JsonObject();
                notice.addProperty("schemaVersion", 1);
                notice.addProperty("type", "social_unread");
                notice.addProperty("unreadCount", unread);
                notice.addProperty("nextCommand", "/mycli social feed mine 1 --json");
                player.sendMessage("§b[社会动态] 你离线期间有 " + unread + " 条与你相关的交易/委托/留言回执，输入 /mycli social feed mine 查看。");
                player.sendMessage("MC_SOCIAL_NOTICE " + notice);
            }
        }, 100L);
    }

    @EventHandler
    public void onQuit(PlayerQuitEvent event) {
        UUID id = event.getPlayer().getUniqueId();
        openChests.remove(id);
        synchronized (this) {
            lastSeenAt.put(id, System.currentTimeMillis());
            save();
        }
    }

    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void onSharedChestOpen(InventoryOpenEvent event) {
        if (!(event.getPlayer() instanceof Player player) || plugin.isObserver(player) || plugin.guildShared() == null) return;
        Inventory inventory = event.getInventory();
        GuildSharedStorage.RegisteredChest chest = plugin.guildShared().openedChest(inventory);
        if (chest == null) return;
        openChests.put(player.getUniqueId(), new ChestSession(chest, snapshotInventory(inventory)));
    }

    @EventHandler(priority = EventPriority.MONITOR)
    public void onSharedChestClose(InventoryCloseEvent event) {
        if (!(event.getPlayer() instanceof Player player)) return;
        ChestSession session = openChests.remove(player.getUniqueId());
        if (session == null || !session.chest().matches(event.getInventory())) return;
        Map<Material, Integer> after = snapshotInventory(event.getInventory());
        Set<Material> keys = new java.util.HashSet<>(session.before().keySet());
        keys.addAll(after.keySet());
        JsonArray deposited = new JsonArray();
        JsonArray withdrawn = new JsonArray();
        List<String> parts = new ArrayList<>();
        for (Material mat : keys) {
            int delta = after.getOrDefault(mat, 0) - session.before().getOrDefault(mat, 0);
            if (delta == 0) continue;
            JsonObject row = new JsonObject();
            row.addProperty("material", mat.getKey().toString());
            row.addProperty("quantity", Math.abs(delta));
            if (delta > 0) {
                deposited.add(row);
                parts.add("存入 " + mat.getKey().getKey() + "×" + delta);
            } else {
                withdrawn.add(row);
                parts.add("取出 " + mat.getKey().getKey() + "×" + (-delta));
            }
        }
        if (deposited.isEmpty() && withdrawn.isEmpty()) return;
        Location anchor = session.chest().anchor();
        String category = session.chest().category();
        JsonObject detail = new JsonObject();
        detail.addProperty("category", category);
        detail.addProperty("world", anchor.getWorld().getKey().toString());
        detail.addProperty("x", anchor.getBlockX());
        detail.addProperty("y", anchor.getBlockY());
        detail.addProperty("z", anchor.getBlockZ());
        detail.add("deposited", deposited);
        detail.add("withdrawn", withdrawn);
        String summary = player.getName() + " 在公会公共箱(" + category + ")：" + String.join("，", parts.stream().limit(4).toList());
        String actionType = deposited.isEmpty() ? "withdraw" : (withdrawn.isEmpty() ? "deposit" : "exchange");
        record("chest", actionType, player.getUniqueId(), player.getName(), null, null, summary, detail);
        JsonObject receipt = detail.deepCopy();
        receipt.addProperty("schemaVersion", 1);
        receipt.addProperty("type", "guild_chest_access");
        receipt.addProperty("action", actionType);
        receipt.addProperty("actorUuid", player.getUniqueId().toString());
        receipt.addProperty("actorName", player.getName());
        player.sendMessage("MC_GUILD_CHEST_EVENT " + receipt);
    }

    private static Map<Material, Integer> snapshotInventory(Inventory inv) {
        Map<Material, Integer> counts = new LinkedHashMap<>();
        for (ItemStack item : inv.getContents()) {
            if (item == null || item.getType().isAir() || item.getAmount() <= 0) continue;
            counts.merge(item.getType(), item.getAmount(), Integer::sum);
        }
        return counts;
    }

    private static String text(JsonObject row, String key) {
        return row.has(key) && row.get(key).isJsonPrimitive() ? row.get(key).getAsString() : "";
    }

    private synchronized void load() {
        if (!Files.exists(file)) return;
        try {
            JsonObject root = JsonParser.parseString(Files.readString(file, StandardCharsets.UTF_8)).getAsJsonObject();
            if (root.has("events") && root.get("events").isJsonArray()) {
                for (JsonElement el : root.getAsJsonArray("events")) {
                    if (el.isJsonObject() && events.size() < MAX_EVENTS) events.addLast(el.getAsJsonObject());
                }
            }
            if (root.has("lastSeen") && root.get("lastSeen").isJsonObject()) {
                for (var entry : root.getAsJsonObject("lastSeen").entrySet()) {
                    try { lastSeenAt.put(UUID.fromString(entry.getKey()), entry.getValue().getAsLong()); }
                    catch (RuntimeException ignored) {}
                }
            }
        } catch (Exception e) {
            plugin.getLogger().warning("Could not read social-feed.json: " + e.getMessage());
        }
    }

    private synchronized void save() {
        try {
            Files.createDirectories(file.getParent());
            JsonObject root = new JsonObject();
            root.addProperty("schemaVersion", 1);
            JsonArray arr = new JsonArray();
            for (JsonObject row : events) arr.add(row);
            root.add("events", arr);
            JsonObject seen = new JsonObject();
            for (var entry : lastSeenAt.entrySet()) seen.addProperty(entry.getKey().toString(), entry.getValue());
            root.add("lastSeen", seen);
            Path tmp = file.resolveSibling("social-feed.json.tmp");
            Files.writeString(tmp, GSON.toJson(root), StandardCharsets.UTF_8);
            Files.move(tmp, file, StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE);
        } catch (IOException e) {
            plugin.getLogger().warning("Could not save social-feed.json: " + e.getMessage());
        }
    }
}
