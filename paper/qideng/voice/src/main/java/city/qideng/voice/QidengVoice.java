package city.qideng.voice;

import city.qideng.session.Session;
import java.util.Comparator;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.Future;
import java.util.function.LongSupplier;
import org.bukkit.Bukkit;
import org.bukkit.command.Command;
import org.bukkit.command.CommandSender;
import org.bukkit.entity.LivingEntity;
import org.bukkit.entity.Player;
import org.bukkit.entity.Villager;
import org.bukkit.event.EventHandler;
import org.bukkit.event.Listener;
import org.bukkit.event.player.PlayerChangedWorldEvent;
import org.bukkit.event.player.PlayerQuitEvent;
import org.bukkit.plugin.java.JavaPlugin;

public final class QidengVoice extends JavaPlugin implements Listener {
    private final VoiceGate gate = new VoiceGate();
    private final Map<UUID, Turn> turns = new HashMap<>();
    private Thread serverThread;
    private Audio audio;
    private boolean replies;
    private long submitted, stopped, failed;
    private long firstFrameMs = -1;

    @Override public void onEnable() {
        serverThread = Thread.currentThread();
        var plugins = getServer().getPluginManager();
        plugins.registerEvents(this, this);
        if (plugins.isPluginEnabled("voicechat")) {
            try {
                audio = new Svc(gate);
            } catch (RuntimeException | LinkageError e) {
                getLogger().warning("QDVOICE SVC unavailable, keeping text");
            }
        }
        if (plugins.isPluginEnabled("QidengResidents")) {
            try {
                plugins.registerEvents(new ResidentReplies(this, plugins.getPlugin("QidengResidents")), this);
                replies = true;
            } catch (RuntimeException | LinkageError e) {
                getLogger().warning("QDVOICE resident API unavailable, keeping text");
            }
        }
        if (audio != null) Bukkit.getScheduler().runTaskTimer(this, this::tick, 1, 1);
        getLogger().info("QDVOICE registered=" + (audio != null) + " residents=" + replies
                + " opt_in=false capture=false text=true");
    }

    @Override public void onDisable() {
        Bukkit.getScheduler().cancelTasks(this);
        for (UUID id : List.copyOf(turns.keySet())) stop(id);
        gate.clear();
        if (audio != null) audio.close();
        getLogger().info("QDVOICE closed active=" + turns.size());
    }

    @EventHandler public void quit(PlayerQuitEvent event) {
        var id = event.getPlayer().getUniqueId();
        stop(id);
        gate.forget(id);
    }

    @EventHandler public void world(PlayerChangedWorldEvent event) {
        var id = event.getPlayer().getUniqueId();
        stop(id);
        gate.leave(id);
    }

    private boolean ready() { return audio != null && audio.ready(); }

    private VoiceGate.Connection connection(UUID id) {
        try {
            return ready() ? audio.connection(id) : null;
        } catch (RuntimeException | LinkageError error) {
            return null;
        }
    }

    @Override public boolean onCommand(CommandSender sender, Command cmd, String label, String[] args) {
        if (sender instanceof Player player && !Session.ready(player)) return true;
        String op = args.length == 0 ? "status" : args[0];
        if (args.length > 1) return false;
        if (op.equals("codec") && sender.hasPermission("qideng.voice.codec")) {
            if (!ready()) sender.sendMessage("QDVOICE codec=UNAVAILABLE text=true");
            else {
                try {
                    audio.probe(message -> getLogger().info(message));
                    sender.sendMessage("QDVOICE codec=QUEUED");
                } catch (RuntimeException e) {
                    sender.sendMessage("QDVOICE codec=BUSY");
                }
            }
            return true;
        }
        if (!(sender instanceof Player p)) {
            sender.sendMessage("QDVOICE ready=" + ready() + " residents=" + replies + " active=" + turns.size()
                    + " submitted=" + submitted + " stopped=" + stopped + " failed=" + failed
                    + " last_first_frame_ms=" + firstFrameMs + " capture=false text=true");
            return true;
        }
        var id = p.getUniqueId();
        switch (op) {
            case "on" -> {
                if (p.hasPermission("qideng.voice.use")) gate.join(id);
                p.sendMessage("仅本次会话接收近处居民的私人提示音或本地合成语音。未开启录音。");
            }
            case "off" -> { stop(id); gate.leave(id); }
            case "mute" -> { stop(id); gate.mute(id); }
            case "unmute" -> gate.unmute(id);
            case "stop" -> stop(id);
            case "test" -> {
                p.sendMessage("【文字】茶摊的铃响了。");
                if (gate.allowed(id, connection(id), 0)) {
                    Villager nearest = p.getNearbyEntities(12, 12, 12).stream()
                            .filter(Villager.class::isInstance).map(Villager.class::cast)
                            .filter(v -> p.canSee(v) && distance(p, v) <= 144)
                            .min(Comparator.comparingDouble(v -> distance(p, v))).orElse(null);
                    if (nearest == null || !play(p, nearest, 0, () -> 0, "", true)) {
                        p.sendMessage("附近没有可用的村民声源，保留文字。");
                    }
                }
            }
            case "status" -> {}
            default -> { return false; }
        }
        p.sendMessage("QDVOICE state=" + gate.state(id, connection(id)) + " active="
                + turns.containsKey(id) + " text=true");
        return true;
    }

    private static double distance(Player p, LivingEntity body) {
        if (!p.isOnline() || !Session.ready(p) || !p.hasPermission("qideng.voice.use")
                || !body.isValid() || body.isDead() || (body instanceof Player speaker && !Session.ready(speaker))
                || p.getWorld() != body.getWorld() || !p.canSee(body)) return Double.POSITIVE_INFINITY;
        return p.getLocation().distanceSquared(body.getLocation());
    }

    boolean play(Player p, LivingEntity body, long generation, LongSupplier liveGeneration,
                 String line, boolean test) {
        if (Thread.currentThread() != serverThread) return false;
        var id = p.getUniqueId();
        stop(id);
        if (!ready() || turns.size() >= 12 || generation != liveGeneration.getAsLong()) return false;
        var ticket = gate.begin(id, body.getUniqueId(), generation, connection(id), distance(p, body));
        if (ticket == null) return false;
        try {
            SpeechSynthesizer synth = test ? null : Bukkit.getServicesManager().load(SpeechSynthesizer.class);
            var turn = new Turn(p, body, ticket, liveGeneration);
            turn.channel = audio.open(body, id, turn::authorized);
            turn.work = audio.encode(synth != null ? synth : Audio::chime, synth != null ? line : "");
            turns.put(id, turn);
            return true;
        } catch (RuntimeException | LinkageError e) {
            gate.finish(ticket);
            failed++;
            return false;
        }
    }

    private void stop(UUID id) {
        Turn turn = turns.remove(id);
        if (turn != null) {
            gate.finish(turn.ticket);
            turn.work.cancel(true);
            stopped++;
        }
    }

    private void tick() {
        if (turns.isEmpty()) return;
        for (Turn turn : List.copyOf(turns.values())) {
            try {
                if (turn.advance()) continue;
            } catch (Exception | LinkageError e) {
                failed++;
            }
            if (turns.get(turn.ticket.listener()) == turn) stop(turn.ticket.listener());
        }
    }

    private final class Turn {
        final Player listener;
        final LivingEntity body;
        final VoiceGate.Ticket ticket;
        final LongSupplier generation;
        final long start = System.nanoTime();
        Audio.Channel channel;
        Future<byte[][]> work;
        byte[][] frames;
        int index;
        boolean halfTick;

        Turn(Player listener, LivingEntity body, VoiceGate.Ticket ticket, LongSupplier generation) {
            this.listener = listener;
            this.body = body;
            this.ticket = ticket;
            this.generation = generation;
        }

        boolean authorized() {
            // The SVC channel filter may also be invoked off-thread. Do not query Bukkit there.
            return Thread.currentThread() == serverThread && gate.stillAllowed(ticket, listener.getUniqueId(),
                    body.getUniqueId(), generation.getAsLong(), connection(ticket.listener()),
                    distance(listener, body));
        }

        boolean advance() throws Exception {
            long elapsed = (System.nanoTime() - start) / 1_000_000;
            if (!authorized() || elapsed > 10_000) return false;
            if (frames == null) {
                if (elapsed > 3000) { failed++; return false; }
                if (!work.isDone()) return true;
                frames = work.get();
            }
            // 50 frames/second at 20 TPS. SVC's channel accesses Bukkit entities on send.
            int count = (halfTick = !halfTick) ? 3 : 2;
            for (int i = 0; i < count && index < frames.length; i++) {
                if (!gate.current(ticket)) return false;
                channel.send(frames[index]);
                if (index++ == 0) {
                    submitted++;
                    firstFrameMs = elapsed;
                }
            }
            if (index < frames.length) return true;
            channel.flush();
            return false;
        }
    }
}
