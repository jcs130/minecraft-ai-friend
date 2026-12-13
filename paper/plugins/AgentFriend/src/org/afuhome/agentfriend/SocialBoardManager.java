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
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import org.bukkit.Bukkit;
import org.bukkit.ChatColor;
import org.bukkit.entity.Player;

/** Asynchronous guild/tavern bulletin board for players and Agents across play sessions. */
final class SocialBoardManager {
    private static final int MAX_POSTS = 100;
    private static final int MAX_POSTS_PER_AUTHOR = 10;
    private static final int MAX_REPLIES_PER_POST = 20;
    private static final int PAGE_SIZE = 8;
    private static final long POST_COOLDOWN_MS = 60_000L;
    private static final long REPLY_COOLDOWN_MS = 15_000L;
    private static final Set<String> CATEGORIES = Set.of("party", "trade", "story", "help");
    private static final Gson GSON = new GsonBuilder().disableHtmlEscaping().create();

    private final AgentFriendPlugin plugin;
    private final Path file;
    private final List<JsonObject> posts = new ArrayList<>();
    private final Map<UUID, Long> lastPostAt = new HashMap<>();
    private final Map<UUID, Long> lastReplyAt = new HashMap<>();

    SocialBoardManager(AgentFriendPlugin plugin) {
        this.plugin = plugin;
        this.file = plugin.getDataFolder().toPath().resolve("social-board.json");
        load();
    }

    void command(Player p, String[] raw) {
        boolean json = Arrays.asList(raw).contains("--json");
        String[] args = Arrays.stream(raw).filter(s -> !s.equals("--json")).toArray(String[]::new);
        // Expected form: social board <subcommand> ...
        String sub = args.length > 2 ? args[2].toLowerCase(Locale.ROOT) : "list";
        switch (sub) {
            case "list" -> handleList(p, args, json);
            case "info", "view" -> handleInfo(p, args, json);
            case "post", "add" -> handlePost(p, args, json);
            case "reply" -> handleReply(p, args, json);
            case "delete", "remove" -> handleDelete(p, args, json);
            default -> sendError(p, "usage", "用法：/mycli social board list [all|party|trade|story|help] [页] | info <ID> | post [分类] <标题|正文> | reply <ID> <回复> | delete <ID> [--json]", json);
        }
    }

    private void handleList(Player p, String[] args, boolean json) {
        String category = "all";
        int page = 1;
        if (args.length > 3) {
            String a3 = args[3].toLowerCase(Locale.ROOT);
            if (a3.matches("[0-9]+")) {
                page = Integer.parseInt(a3);
            } else if (a3.equals("all") || CATEGORIES.contains(a3)) {
                category = a3;
                if (args.length > 4 && args[4].matches("[0-9]+")) page = Integer.parseInt(args[4]);
            } else {
                sendError(p, "invalid_category", "分类仅支持 all|party|trade|story|help", json);
                return;
            }
        }
        List<JsonObject> filtered = new ArrayList<>();
        synchronized (this) {
            for (JsonObject post : posts) {
                if (category.equals("all") || category.equals(text(post, "category"))) {
                    filtered.add(summaryRow(post));
                }
            }
        }
        int pages = Math.max(1, (filtered.size() + PAGE_SIZE - 1) / PAGE_SIZE);
        int safePage = Math.max(1, Math.min(page, pages));
        int from = (safePage - 1) * PAGE_SIZE;
        int to = Math.min(filtered.size(), from + PAGE_SIZE);
        JsonArray arr = new JsonArray();
        for (int i = from; i < to; i++) arr.add(filtered.get(i));
        JsonObject out = new JsonObject();
        out.addProperty("schemaVersion", 1);
        out.addProperty("success", true);
        out.addProperty("action", "list");
        out.addProperty("category", category);
        out.addProperty("page", safePage);
        out.addProperty("pages", pages);
        out.addProperty("total", filtered.size());
        out.add("posts", arr);
        if (json) {
            p.sendMessage("MC_SOCIAL_BOARD " + out);
            return;
        }
        p.sendMessage("§6【公会酒馆留言板 · " + category + "】第 " + safePage + "/" + pages + " 页（共 " + filtered.size() + " 条）");
        if (arr.isEmpty()) {
            p.sendMessage("§7暂无留言。发布：/mycli social board post party 组队打试炼 | 今晚想冲5层");
            return;
        }
        for (JsonElement el : arr) {
            JsonObject row = el.getAsJsonObject();
            p.sendMessage("§e" + text(row, "id") + " §b[" + text(row, "category") + "] §f" + text(row, "title")
                    + " §7(" + text(row, "authorName") + " · " + row.get("replyCount").getAsInt() + "回复)");
        }
    }

    private void handleInfo(Player p, String[] args, boolean json) {
        if (args.length < 4) {
            sendError(p, "usage", "用法：/mycli social board info <留言ID> [--json]", json);
            return;
        }
        String id = args[3];
        JsonObject found = null;
        synchronized (this) {
            for (JsonObject post : posts) {
                if (id.equals(text(post, "id"))) {
                    found = post.deepCopy();
                    break;
                }
            }
        }
        if (found == null) {
            sendError(p, "post_not_found", "未找到留言 " + id + "；先用 /mycli social board list 查询。", json);
            return;
        }
        JsonObject out = new JsonObject();
        out.addProperty("schemaVersion", 1);
        out.addProperty("success", true);
        out.addProperty("action", "info");
        out.add("post", found);
        if (json) {
            p.sendMessage("MC_SOCIAL_BOARD " + out);
            return;
        }
        p.sendMessage("§6【留言详情】" + text(found, "id") + " [" + text(found, "category") + "] " + text(found, "title"));
        p.sendMessage("§f" + text(found, "body") + " §7—— " + text(found, "authorName"));
        JsonArray replies = found.getAsJsonArray("replies");
        if (replies != null && !replies.isEmpty()) {
            for (JsonElement r : replies) {
                JsonObject rr = r.getAsJsonObject();
                p.sendMessage("  §b↳ " + text(rr, "authorName") + "：§f" + text(rr, "text"));
            }
        } else {
            p.sendMessage("  §7暂无回复；输入 /mycli social board reply " + id + " <回复内容>");
        }
    }

    private void handlePost(Player p, String[] args, boolean json) {
        if (plugin.isObserver(p)) {
            sendError(p, "observer_read_only", "观战账号不可发布留言。", json);
            return;
        }
        if (args.length < 4) {
            sendError(p, "usage", "用法：/mycli social board post [party|trade|story|help] <标题 | 正文> [--json]", json);
            return;
        }
        long now = System.currentTimeMillis();
        long prev = lastPostAt.getOrDefault(p.getUniqueId(), 0L);
        if (now - prev < POST_COOLDOWN_MS) {
            long wait = (POST_COOLDOWN_MS - (now - prev) + 999L) / 1000L;
            sendError(p, "rate_limited", "发布冷却中，请等待 " + wait + " 秒后再发新帖。", json);
            return;
        }
        String category = "story";
        int start = 3;
        if (CATEGORIES.contains(args[3].toLowerCase(Locale.ROOT))) {
            category = args[3].toLowerCase(Locale.ROOT);
            start = 4;
        }
        if (start >= args.length) {
            sendError(p, "empty_content", "请填写留言内容。", json);
            return;
        }
        String rawText = cleanText(String.join(" ", Arrays.copyOfRange(args, start, args.length)));
        if (rawText.isEmpty() || rawText.codePointCount(0, rawText.length()) > 220) {
            sendError(p, "invalid_length", "留言内容需为 1–220 字。", json);
            return;
        }
        String title;
        String body;
        int sep = rawText.indexOf('|');
        if (sep > 0 && sep < rawText.length() - 1) {
            title = rawText.substring(0, sep).trim();
            body = rawText.substring(sep + 1).trim();
        } else {
            title = rawText.length() > 36 ? rawText.substring(0, 36) : rawText;
            body = rawText;
        }
        if (title.isEmpty() || title.codePointCount(0, title.length()) > 48) {
            sendError(p, "invalid_title", "标题需为 1–48 字。", json);
            return;
        }
        JsonObject post = new JsonObject();
        String id = "sb_" + UUID.randomUUID().toString().replace("-", "").substring(0, 10);
        post.addProperty("id", id);
        post.addProperty("category", category);
        post.addProperty("title", title);
        post.addProperty("body", body);
        post.addProperty("authorUuid", p.getUniqueId().toString());
        post.addProperty("authorName", p.getName());
        post.addProperty("createdAt", now);
        post.addProperty("updatedAt", now);
        post.add("replies", new JsonArray());
        synchronized (this) {
            long ownCount = posts.stream().filter(row -> p.getUniqueId().toString().equals(text(row, "authorUuid"))).count();
            if (ownCount >= MAX_POSTS_PER_AUTHOR) {
                sendError(p, "author_post_limit", "每人最多保留 " + MAX_POSTS_PER_AUTHOR + " 条留言；请先删除旧帖。", json);
                return;
            }
            posts.add(0, post);
            while (posts.size() > MAX_POSTS) posts.remove(posts.size() - 1);
            save();
        }
        lastPostAt.put(p.getUniqueId(), now);
        if (plugin.socialFeed() != null) {
            JsonObject detail = new JsonObject();
            detail.addProperty("postId", id);
            detail.addProperty("category", category);
            detail.addProperty("title", title);
            plugin.socialFeed().record("board", "post", p.getUniqueId(), p.getName(), null, null,
                    p.getName() + " 在留言板发布了[" + category + "]：" + title, detail);
        }
        JsonObject out = new JsonObject();
        out.addProperty("schemaVersion", 1);
        out.addProperty("success", true);
        out.addProperty("action", "post");
        out.addProperty("postId", id);
        out.add("post", summaryRow(post));
        if (json) p.sendMessage("MC_SOCIAL_BOARD_RESULT " + out);
        else p.sendMessage("§a[留言板] 已发布 " + id + " [" + category + "] " + title);
    }

    private void handleReply(Player p, String[] args, boolean json) {
        if (plugin.isObserver(p)) {
            sendError(p, "observer_read_only", "观战账号不可回复留言。", json);
            return;
        }
        if (args.length < 5) {
            sendError(p, "usage", "用法：/mycli social board reply <留言ID> <回复内容> [--json]", json);
            return;
        }
        long now = System.currentTimeMillis();
        long prev = lastReplyAt.getOrDefault(p.getUniqueId(), 0L);
        if (now - prev < REPLY_COOLDOWN_MS) {
            long wait = (REPLY_COOLDOWN_MS - (now - prev) + 999L) / 1000L;
            sendError(p, "rate_limited", "回复冷却中，请等待 " + wait + " 秒。", json);
            return;
        }
        String postId = args[3];
        String text = cleanText(String.join(" ", Arrays.copyOfRange(args, 4, args.length)));
        if (text.isEmpty() || text.codePointCount(0, text.length()) > 160) {
            sendError(p, "invalid_length", "回复内容需为 1–160 字。", json);
            return;
        }
        String replyId = "sr_" + UUID.randomUUID().toString().replace("-", "").substring(0, 8);
        String authorUuidStr = null;
        String authorName = null;
        String postTitle = null;
        synchronized (this) {
            JsonObject target = null;
            for (JsonObject post : posts) {
                if (postId.equals(text(post, "id"))) {
                    target = post;
                    break;
                }
            }
            if (target == null) {
                sendError(p, "post_not_found", "未找到留言 " + postId + "。", json);
                return;
            }
            JsonArray replies = target.getAsJsonArray("replies");
            if (replies == null) {
                replies = new JsonArray();
                target.add("replies", replies);
            }
            if (replies.size() >= MAX_REPLIES_PER_POST) {
                sendError(p, "reply_limit", "该帖回复已达上限（" + MAX_REPLIES_PER_POST + "条）。", json);
                return;
            }
            JsonObject reply = new JsonObject();
            reply.addProperty("id", replyId);
            reply.addProperty("authorUuid", p.getUniqueId().toString());
            reply.addProperty("authorName", p.getName());
            reply.addProperty("text", text);
            reply.addProperty("at", now);
            replies.add(reply);
            target.addProperty("updatedAt", now);
            authorUuidStr = text(target, "authorUuid");
            authorName = text(target, "authorName");
            postTitle = text(target, "title");
            save();
        }
        lastReplyAt.put(p.getUniqueId(), now);
        UUID authorUuid = null;
        try { if (authorUuidStr != null && !authorUuidStr.isEmpty()) authorUuid = UUID.fromString(authorUuidStr); }
        catch (IllegalArgumentException ignored) {}
        if (plugin.socialFeed() != null) {
            JsonObject detail = new JsonObject();
            detail.addProperty("postId", postId);
            detail.addProperty("replyId", replyId);
            detail.addProperty("title", postTitle);
            detail.addProperty("text", text);
            plugin.socialFeed().record("board", "reply", p.getUniqueId(), p.getName(), authorUuid, authorName,
                    p.getName() + " 回复了 " + authorName + " 的留言《" + postTitle + "》：" + text, detail);
        }
        if (authorUuid != null && !authorUuid.equals(p.getUniqueId())) {
            Player author = Bukkit.getPlayer(authorUuid);
            if (author != null && author.isOnline()) {
                JsonObject ev = new JsonObject();
                ev.addProperty("schemaVersion", 1);
                ev.addProperty("event", "board_reply");
                ev.addProperty("postId", postId);
                ev.addProperty("replyId", replyId);
                ev.addProperty("title", postTitle);
                ev.addProperty("replierUuid", p.getUniqueId().toString());
                ev.addProperty("replierName", p.getName());
                ev.addProperty("text", text);
                author.sendMessage("§b[留言板回复] " + p.getName() + " 回复了你的《" + postTitle + "》：" + text);
                author.sendMessage("MC_SOCIAL_BOARD_EVENT " + ev);
            }
        }
        JsonObject out = new JsonObject();
        out.addProperty("schemaVersion", 1);
        out.addProperty("success", true);
        out.addProperty("action", "reply");
        out.addProperty("postId", postId);
        out.addProperty("replyId", replyId);
        if (json) p.sendMessage("MC_SOCIAL_BOARD_RESULT " + out);
        else p.sendMessage("§a[留言板] 已回复 " + postId + "。");
    }

    private void handleDelete(Player p, String[] args, boolean json) {
        if (args.length < 4) {
            sendError(p, "usage", "用法：/mycli social board delete <留言ID> [--json]", json);
            return;
        }
        String postId = args[3];
        String self = p.getUniqueId().toString();
        synchronized (this) {
            for (int i = 0; i < posts.size(); i++) {
                JsonObject post = posts.get(i);
                if (!postId.equals(text(post, "id"))) continue;
                if (!self.equals(text(post, "authorUuid")) && !p.isOp()) {
                    sendError(p, "not_author", "只能删除本人发布的留言。", json);
                    return;
                }
                posts.remove(i);
                save();
                JsonObject out = new JsonObject();
                out.addProperty("schemaVersion", 1);
                out.addProperty("success", true);
                out.addProperty("action", "delete");
                out.addProperty("postId", postId);
                if (json) p.sendMessage("MC_SOCIAL_BOARD_RESULT " + out);
                else p.sendMessage("§a[留言板] 已删除留言 " + postId + "。");
                return;
            }
        }
        sendError(p, "post_not_found", "未找到留言 " + postId + "。", json);
    }

    private static JsonObject summaryRow(JsonObject post) {
        JsonObject row = new JsonObject();
        for (String key : List.of("id", "category", "title", "body", "authorUuid", "authorName")) {
            if (post.has(key)) row.add(key, post.get(key));
        }
        for (String key : List.of("createdAt", "updatedAt")) {
            if (post.has(key)) row.add(key, post.get(key));
        }
        JsonArray replies = post.getAsJsonArray("replies");
        row.addProperty("replyCount", replies == null ? 0 : replies.size());
        return row;
    }

    private static void sendError(Player p, String reason, String message, boolean json) {
        if (json) {
            JsonObject out = new JsonObject();
            out.addProperty("schemaVersion", 1);
            out.addProperty("success", false);
            out.addProperty("reason", reason);
            out.addProperty("message", message);
            p.sendMessage("MC_SOCIAL_BOARD_RESULT " + out);
        } else {
            p.sendMessage("§e[留言板] " + message);
        }
    }

    private static String cleanText(String raw) {
        if (raw == null) return "";
        return ChatColor.stripColor(raw).replaceAll("[\\p{Cntrl}\\u00a7]", " ").replaceAll("\\s+", " ").trim();
    }

    private static String text(JsonObject row, String key) {
        return row.has(key) && row.get(key).isJsonPrimitive() ? row.get(key).getAsString() : "";
    }

    private synchronized void load() {
        if (!Files.exists(file)) return;
        try {
            JsonObject root = JsonParser.parseString(Files.readString(file, StandardCharsets.UTF_8)).getAsJsonObject();
            if (root.has("posts") && root.get("posts").isJsonArray()) {
                for (JsonElement el : root.getAsJsonArray("posts")) {
                    if (el.isJsonObject() && posts.size() < MAX_POSTS) posts.add(el.getAsJsonObject());
                }
            }
        } catch (Exception e) {
            plugin.getLogger().warning("Could not read social-board.json: " + e.getMessage());
        }
    }

    private synchronized void save() {
        try {
            Files.createDirectories(file.getParent());
            JsonObject root = new JsonObject();
            root.addProperty("schemaVersion", 1);
            JsonArray arr = new JsonArray();
            for (JsonObject row : posts) arr.add(row);
            root.add("posts", arr);
            Path tmp = file.resolveSibling("social-board.json.tmp");
            Files.writeString(tmp, GSON.toJson(root), StandardCharsets.UTF_8);
            Files.move(tmp, file, StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE);
        } catch (IOException e) {
            plugin.getLogger().warning("Could not save social-board.json: " + e.getMessage());
        }
    }
}
