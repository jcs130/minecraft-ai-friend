package org.qiandengji.hudpilot;

import city.qideng.session.Session;
import com.destroystokyo.paper.profile.PlayerProfile;
import com.destroystokyo.paper.profile.ProfileProperty;
import com.google.gson.JsonParser;
import java.io.IOException;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.util.*;
import java.util.concurrent.*;
import java.util.regex.Pattern;
import javax.net.ssl.HttpsURLConnection;
import org.bukkit.Bukkit;
import org.bukkit.command.*;
import org.bukkit.entity.Player;
import org.bukkit.event.*;
import org.bukkit.event.player.AsyncPlayerPreLoginEvent;
import org.bukkit.event.player.PlayerQuitEvent;
import org.bukkit.plugin.IllegalPluginAccessException;
import org.bukkit.plugin.java.JavaPlugin;

/** An authenticated owner can save one signed public texture for the next connection. */
final class PlayerSkins implements Listener, TabExecutor {
    private static final Pattern NAME = Pattern.compile("[A-Za-z0-9_]{3,16}");
    private static final Pattern TEXTURE = Pattern.compile("https?://textures\\.minecraft\\.net/texture/[a-f0-9]{32,64}");
    private static final String LOOKUP = "https://api.minecraftservices.com/minecraft/profile/lookup/name/";
    private static final String FAILED = "未获得有效的官方签名皮肤，保留原选择。";
    private record Request(Player owner, UUID id, String name) {}
    private record Skin(String name, UUID source, ProfileProperty property) {}

    private final JavaPlugin plugin;
    private final Path folder;
    // Both maps belong to the main thread. A reconnect or clear invalidates pending results.
    private final Map<UUID, Request> pending = new HashMap<>();
    private final Map<UUID, Long> cooldowns = new HashMap<>();
    private final ExecutorService workers = new ThreadPoolExecutor(2, 2, 0, TimeUnit.SECONDS,
            new ArrayBlockingQueue<>(2), Thread.ofPlatform().daemon(true).name("qideng-skin-", 0).factory());
    private volatile boolean closed;

    PlayerSkins(JavaPlugin plugin) {
        this.plugin = plugin;
        folder = plugin.getDataFolder().toPath().resolve("skins");
    }

    @Override public boolean onCommand(CommandSender sender, Command cmd, String label, String[] args) {
        if (!(sender instanceof Player p) || closed || !Session.ready(p)) return true;
        UUID id = p.getUniqueId();
        try {
            if (args.length == 1 && args[0].equalsIgnoreCase("status")) {
                Skin skin = read(id, p.getPlayerProfile());
                p.sendMessage(skin == null ? "下次登录使用默认皮肤。" : "下次登录使用已保存的皮肤 · " + skin.name());
                if (pending.containsKey(id)) p.sendMessage("新皮肤查询中。");
            } else if (args.length == 1 && args[0].equalsIgnoreCase("clear")) {
                pending.remove(id);
                Files.deleteIfExists(file(id));
                p.sendMessage("已清除皮肤选择，下次登录使用默认皮肤。");
            } else if (args.length > 0 && args[0].equalsIgnoreCase("set")) {
                if (args.length != 2 || !NAME.matcher(args[1]).matches())
                    p.sendMessage("/skin set <正版玩家名> 只允许 3 至 16 位英文字母、数字或下划线。");
                else start(new Request(p, id, args[1]));
            } else {
                p.sendMessage("/skin help　/skin status　/skin set <正版玩家名>　/skin clear");
                p.sendMessage("仅修改自己的外观，下次登录生效。设置时会将指定名字提交给 Minecraft 官方查询，不能上传图片或网址。");
            }
        } catch (IOException | RuntimeException | LinkageError ex) {
            p.sendMessage("无法读写本地皮肤记录，请联系管理员。");
            warn(ex);
        }
        return true;
    }

    @Override public List<String> onTabComplete(CommandSender sender, Command cmd, String alias, String[] args) {
        if (closed || !(sender instanceof Player p) || !Session.ready(p) || args.length != 1) return List.of();
        return List.of("help", "status", "set", "clear").stream()
                .filter(s -> s.startsWith(args[0].toLowerCase(Locale.ROOT))).toList();
    }

    private void start(Request req) {
        long now = System.nanoTime();
        cooldowns.values().removeIf(t -> now - t >= TimeUnit.MINUTES.toNanos(1));
        if (cooldowns.containsKey(req.id()) || cooldowns.size() >= 20 || pending.containsKey(req.id())
                || pending.size() >= 4) {
            req.owner().sendMessage("查询冷却中或服务繁忙，请稍后再试。每人每分钟一次。");
            return;
        }
        pending.put(req.id(), req);
        cooldowns.put(req.id(), now);
        try {
            workers.execute(() -> resolve(req));
        } catch (RejectedExecutionException ex) {
            pending.remove(req.id());
            cooldowns.remove(req.id());
            req.owner().sendMessage("皮肤查询繁忙，请稍后再试。");
            return;
        }
        req.owner().sendMessage("正在查询 Minecraft 官方档案，仅提交指定的正版玩家名。");
        // A slow or stalled upstream must not leave an active request or commit a late result.
        Bukkit.getScheduler().runTaskLater(plugin, () -> finish(req, null), 20L * 25);
    }

    private void resolve(Request req) {
        Skin skin = null;
        try {
            UUID source = lookup(req.name());
            PlayerProfile profile = Bukkit.getScheduler().callSyncMethod(plugin, () ->
                    active(req) ? Bukkit.createProfileExact(source, req.name()) : null).get(5, TimeUnit.SECONDS);
            if (profile == null) return;
            // complete() blocks, so run it only on the worker. Force online lookup for this
            // detached source profile, never for the local account that issued the command.
            profile.removeProperty("textures");
            if (profile.complete(true, true)) {
                Skin result = verify(profile);
                if (source.equals(result.source()) && req.name().equalsIgnoreCase(result.name())) skin = result;
            }
        } catch (InterruptedException ex) {
            Thread.currentThread().interrupt();
        } catch (Exception | LinkageError ignored) {
            // A missing skin, invalid signature and an unreachable service all leave storage intact.
        }
        Skin result = skin;
        if (!closed) try {
            Bukkit.getScheduler().runTask(plugin, () -> finish(req, result));
        } catch (IllegalPluginAccessException ignored) { /* plugin stopped */ }
    }

    private boolean active(Request req) {
        return !closed && pending.get(req.id()) == req && Session.ready(req.owner());
    }

    private void finish(Request req, Skin skin) {
        if (!active(req)) return;
        pending.remove(req.id());
        if (skin == null) {
            req.owner().sendMessage(FAILED);
            return;
        }
        try {
            Path target = file(req.id());
            Files.createDirectories(folder);
            Path tmp = Files.createTempFile(folder, "skin-", ".tmp");
            try {
                Files.write(tmp, List.of(req.id().toString(), skin.property().getValue(),
                        skin.property().getSignature()), StandardCharsets.US_ASCII);
                Files.move(tmp, target, StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING);
            } finally {
                Files.deleteIfExists(tmp);
            }
            req.owner().sendMessage("已保存皮肤 · " + skin.name() + "，下次登录生效。");
        } catch (IOException | RuntimeException ex) {
            req.owner().sendMessage("皮肤保存失败，保留原选择。");
            warn(ex);
        }
    }

    // In offline mode Paper's name cache may synthesize an offline UUID. Only resolve an
    // explicitly requested name via the official endpoint, with no redirects or caller-supplied URL.
    private static UUID lookup(String name) throws IOException {
        HttpsURLConnection conn = (HttpsURLConnection) URI.create(LOOKUP + name).toURL().openConnection();
        conn.setInstanceFollowRedirects(false);
        conn.setConnectTimeout(4000);
        conn.setReadTimeout(5000);
        conn.setUseCaches(false);
        try {
            if (conn.getResponseCode() != 200) throw new IOException("profile unavailable");
            try (var input = conn.getInputStream()) {
                byte[] body = input.readNBytes(4097);
                if (body.length > 4096) throw new IOException("oversize profile");
                var json = JsonParser.parseString(new String(body, StandardCharsets.UTF_8)).getAsJsonObject();
                if (!name.equalsIgnoreCase(json.get("name").getAsString())) throw new IOException("name mismatch");
                return uuid(json.get("id").getAsString());
            }
        } finally {
            conn.disconnect();
        }
    }

    private static UUID uuid(String id) {
        if (!id.matches("[0-9a-fA-F]{32}")) throw new IllegalArgumentException("invalid profile id");
        return new UUID(Long.parseUnsignedLong(id, 0, 16, 16), Long.parseUnsignedLong(id, 16, 32, 16));
    }

    private static Skin verify(PlayerProfile profile) {
        var props = profile.getProperties().stream().filter(t -> t.getName().equals("textures")).toList();
        // ProfileProperty.isSigned only checks presence. PlayerTextures.isSigned verifies the signature.
        if (props.size() != 1 || !props.getFirst().isSigned() || !profile.getTextures().isSigned())
            throw new IllegalArgumentException("unsigned texture");
        ProfileProperty prop = props.getFirst();
        if (prop.getValue().length() + prop.getSignature().length() > 8100)
            throw new IllegalArgumentException("oversize texture");
        var data = JsonParser.parseString(new String(Base64.getDecoder().decode(prop.getValue()),
                StandardCharsets.UTF_8)).getAsJsonObject();
        String name = data.get("profileName").getAsString();
        var textures = data.getAsJsonObject("textures");
        if (!NAME.matcher(name).matches() || !textures.has("SKIN")) throw new IllegalArgumentException("no skin");
        for (var entry : textures.entrySet()) {
            String url = entry.getValue().getAsJsonObject().get("url").getAsString();
            if (!TEXTURE.matcher(url).matches()) throw new IllegalArgumentException("untrusted texture");
        }
        return new Skin(name, uuid(data.get("profileId").getAsString()), prop);
    }

    private Path file(UUID owner) throws IOException {
        Path path = folder.resolve(owner + ".skin");
        if (Files.isSymbolicLink(folder) || Files.isSymbolicLink(path)) throw new IOException("invalid skin path");
        return path;
    }

    private Skin read(UUID owner, PlayerProfile copy) throws IOException {
        Path file = file(owner);
        if (Files.notExists(file, LinkOption.NOFOLLOW_LINKS)) return null;
        if (!Files.isRegularFile(file, LinkOption.NOFOLLOW_LINKS) || Files.size(file) > 8192)
            throw new IOException("invalid skin file");
        var lines = Files.readAllLines(file, StandardCharsets.US_ASCII);
        if (lines.size() != 3 || !lines.getFirst().equals(owner.toString())) throw new IOException("invalid owner");
        copy.removeProperty("textures");
        copy.setProperty(new ProfileProperty("textures", lines.get(1), lines.get(2)));
        return verify(copy);
    }

    @EventHandler(priority = EventPriority.HIGHEST)
    public void beforeLogin(AsyncPlayerPreLoginEvent event) {
        if (closed || event.getLoginResult() != AsyncPlayerPreLoginEvent.Result.ALLOWED) return;
        try {
            PlayerProfile copy = event.getPlayerProfile().clone();
            if (!event.getUniqueId().equals(copy.getId()) || !event.getName().equals(copy.getName())) return;
            if (read(event.getUniqueId(), copy) != null && !closed) event.setPlayerProfile(copy);
        } catch (IOException | RuntimeException | LinkageError ex) {
            warn(ex); // Credentials and login decisions are exclusively AuthMe's responsibility.
        }
    }

    @EventHandler public void quit(PlayerQuitEvent e) {
        pending.remove(e.getPlayer().getUniqueId());
    }

    private void warn(Throwable ex) {
        plugin.getLogger().warning("Player skin storage or signature unavailable (" + ex.getClass().getSimpleName() + ")");
    }

    void close() {
        closed = true;
        pending.clear();
        cooldowns.clear();
        workers.shutdownNow();
    }
}
