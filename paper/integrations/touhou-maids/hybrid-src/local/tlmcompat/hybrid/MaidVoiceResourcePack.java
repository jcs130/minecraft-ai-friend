package local.tlmcompat.hybrid;

import java.io.IOException;
import java.net.InetSocketAddress;
import java.net.URI;
import java.security.MessageDigest;
import java.util.HashMap;
import java.util.HexFormat;
import java.util.Map;
import java.util.Objects;
import java.util.UUID;
import java.util.concurrent.TimeUnit;
import com.google.gson.JsonObject;
import com.sun.net.httpserver.HttpServer;
import local.tlmcompat.core.CompatibilityException;
import local.tlmcompat.numen.MaidCosmetics;
import local.tlmcompat.numen.MaidVoiceTransport;
import org.bukkit.Bukkit;
import org.bukkit.SoundCategory;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.Listener;
import org.bukkit.event.player.PlayerQuitEvent;
import org.bukkit.event.player.PlayerResourcePackStatusEvent;

public final class MaidVoiceResourcePack implements Listener, AutoCloseable {
    public static final UUID ID = UUID.fromString("8fb31fe1-7970-4fbe-92f2-e36b03ffbe26");
    private static final long OFFER_TTL = TimeUnit.MINUTES.toNanos(2);
    private static final long REPLAY_DELAY = TimeUnit.SECONDS.toNanos(2);
    private final HybridMaidPlugin plugin;
    private final byte[] sha1;
    private final String url;
    private final HttpServer server;
    private final Map<UUID, Offer> offers = new HashMap<>();
    private final Map<UUID, Preview> previews = new HashMap<>();
    private final Map<UUID, Long> lastPlayed = new HashMap<>();

    private record Offer(String state, long at) {
        boolean ready() { return state.equals("SUCCESSFULLY_LOADED"); }
        boolean inProgress(long now) {
            return now - at < OFFER_TTL && (state.equals("offered")
                    || state.equals("ACCEPTED") || state.equals("DOWNLOADED"));
        }
    }

    private record Preview(UUID maid, String sound, long expires) {}

    public MaidVoiceResourcePack(HybridMaidPlugin plugin) throws Exception {
        this.plugin = plugin;
        byte[] bytes;
        try (var stream = Objects.requireNonNull(plugin.getResource("maid-java-voice.zip"))) {
            bytes = stream.readAllBytes();
        }
        sha1 = MessageDigest.getInstance("SHA-1").digest(bytes);
        if (Boolean.getBoolean("tlm.hybrid.qa")) {
            server = HttpServer.create(new InetSocketAddress("127.0.0.1", 19294), 0);
            server.createContext("/maid-voice.zip", request -> {
                try (request) {
                    if (!request.getRequestURI().getPath().equals("/maid-voice.zip")) {
                        request.sendResponseHeaders(404, -1);
                        return;
                    }
                    request.getResponseHeaders().set("Content-Type", "application/zip");
                    if (request.getRequestMethod().equals("HEAD")) {
                        request.getResponseHeaders().set("Content-Length", Integer.toString(bytes.length));
                        request.sendResponseHeaders(200, -1);
                    } else if (request.getRequestMethod().equals("GET")) {
                        request.sendResponseHeaders(200, bytes.length);
                        try (var output = request.getResponseBody()) {
                            output.write(bytes);
                        }
                    } else {
                        request.sendResponseHeaders(404, -1);
                    }
                }
            });
            server.start();
            url = "http://127.0.0.1:19294/maid-voice.zip";
        } else {
            server = null;
            url = plugin.getConfig().getString("java-voice-resource-pack-url", "");
            if (!url.isEmpty()) {
                var parsed = URI.create(url);
                if (!"https".equals(parsed.getScheme()) || parsed.getHost() == null
                        || parsed.getUserInfo() != null || parsed.getRawQuery() != null
                        || parsed.getFragment() != null) {
                    throw new IllegalArgumentException("Use a public HTTPS resource URL without account data or query tokens");
                }
            }
        }
        plugin.getServer().getPluginManager().registerEvents(this, plugin);
    }

    public JsonObject info(Player player) {
        var id = player.getUniqueId();
        var offer = offers.get(id);
        var result = new JsonObject();
        result.addProperty("ready", MaidVoiceTransport.ready(id));
        result.addProperty("javaPackReady", offer != null && offer.ready());
        result.addProperty("status", offer == null ? "not_requested" : offer.state());
        result.addProperty("configured", !url.isEmpty());
        if (!url.isEmpty()) result.addProperty("url", url);
        result.addProperty("sha1", HexFormat.of().formatHex(sha1));
        result.addProperty("packId", ID.toString());
        result.addProperty("nativeClient", VanillaMaidProjection.nativeClient(player));
        return result;
    }

    public JsonObject offer(Player player) {
        if (url.isEmpty()) throw new CompatibilityException("resource_pack_unconfigured", "语音素材尚未发布，请稍后再试。");
        var id = player.getUniqueId();
        var current = offers.get(id);
        long now = System.nanoTime();
        if (current != null && (current.ready() || current.inProgress(now))) return info(player);
        offers.put(id, new Offer("offered", now));
        try {
            player.addResourcePack(ID, url, sha1.clone(), "千灯纪伙伴试听素材。接受后即可试听。", false);
        } catch (RuntimeException error) {
            offers.remove(id);
            throw error;
        }
        return info(player);
    }

    void preview(Player player, UUID maidId, String packId) throws Exception {
        var maid = plugin.ownedLoaded(player, maidId);
        plugin.requireNearby(player, maid, 8);
        var pack = MaidCosmetics.voice(packId);
        if (pack == null) throw new CompatibilityException("unknown_voice", "找不到这款声包，换一款试试。");
        var sound = MaidVoicePreviewEvent.sample(pack);
        if (sound == null) throw new CompatibilityException("unavailable_voice_event", "这款声包暂无录音，换一款试试。");
        long now = System.nanoTime();
        var requested = new Preview(maidId, sound, now + OFFER_TTL);
        var id = player.getUniqueId();
        var current = offers.get(id);
        if (current != null && current.ready()) {
            play(player, requested);
            return;
        }
        previews.put(id, requested);
        try {
            offer(player);
        } catch (RuntimeException error) {
            previews.remove(id);
            throw error;
        }
        player.sendMessage("§e请接受「千灯纪伙伴试听素材」，下载完成后会自动播放你选的音色。");
    }

    private void play(Player player, Preview preview) throws Exception {
        if (!player.isOnline() || System.nanoTime() - preview.expires() >= 0) return;
        var maid = plugin.ownedLoaded(player, preview.maid());
        plugin.requireNearby(player, maid, 8);
        long now = System.nanoTime();
        UUID id = player.getUniqueId();
        Long last = lastPlayed.get(id);
        if (last != null && now - last < REPLAY_DELAY) {
            throw new CompatibilityException("preview_cooldown", "请等刚才的试听播完再点。");
        }
        player.playSound(maid.getBukkitEntity().getLocation(), preview.sound(), SoundCategory.VOICE, 1, 1);
        lastPlayed.put(id, now);
        player.sendMessage("§a正在为你试听这款音色。");
    }

    @EventHandler
    public void pack(PlayerResourcePackStatusEvent event) {
        UUID id = event.getPlayer().getUniqueId();
        if (!ID.equals(event.getID()) || !offers.containsKey(id)) return;
        var state = event.getStatus();
        offers.put(id, new Offer(state.name(), System.nanoTime()));
        if (state == PlayerResourcePackStatusEvent.Status.ACCEPTED
                || state == PlayerResourcePackStatusEvent.Status.DOWNLOADED) return;
        boolean ready = state == PlayerResourcePackStatusEvent.Status.SUCCESSFULLY_LOADED;
        MaidVoiceTransport.ready(id, ready);
        var preview = previews.remove(id);
        if (preview == null) return;
        var player = event.getPlayer();
        if (!ready) {
            player.sendMessage("§e试听素材未加载。可到多人游戏服务器设置启用资源包，再点试听。");
            return;
        }
        Bukkit.getScheduler().runTask(plugin, () -> {
            try {
                play(player, preview);
            } catch (CompatibilityException refused) {
                player.sendMessage("§e试听暂不可用：" + refused.getMessage());
            } catch (Exception error) {
                player.sendMessage("§e试听失败，请靠近自己的伙伴后重试。");
            }
        });
    }

    @EventHandler
    public void quit(PlayerQuitEvent event) {
        UUID id = event.getPlayer().getUniqueId();
        offers.remove(id);
        previews.remove(id);
        lastPlayed.remove(id);
        MaidVoiceTransport.ready(id, false);
    }

    @Override
    public void close() {
        if (server != null) server.stop(0);
        offers.keySet().forEach(id -> MaidVoiceTransport.ready(id, false));
        offers.clear();
        previews.clear();
        lastPlayed.clear();
    }
}
