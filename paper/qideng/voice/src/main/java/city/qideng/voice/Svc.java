package city.qideng.voice;

import de.maxhenkel.voicechat.api.BukkitVoicechatService;
import de.maxhenkel.voicechat.api.VoicechatConnection;
import de.maxhenkel.voicechat.api.VoicechatPlugin;
import de.maxhenkel.voicechat.api.VoicechatServerApi;
import de.maxhenkel.voicechat.api.events.CreateGroupEvent;
import de.maxhenkel.voicechat.api.events.EventRegistration;
import de.maxhenkel.voicechat.api.events.JoinGroupEvent;
import de.maxhenkel.voicechat.api.events.LeaveGroupEvent;
import de.maxhenkel.voicechat.api.events.MicrophonePacketEvent;
import de.maxhenkel.voicechat.api.events.PlayerConnectedEvent;
import de.maxhenkel.voicechat.api.events.PlayerDisconnectedEvent;
import de.maxhenkel.voicechat.api.events.PlayerStateChangedEvent;
import de.maxhenkel.voicechat.api.events.VoicechatServerStartedEvent;
import de.maxhenkel.voicechat.api.events.VoicechatServerStoppedEvent;
import java.util.Arrays;
import java.util.UUID;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.Future;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import java.util.function.BooleanSupplier;
import java.util.function.Consumer;
import org.bukkit.Bukkit;
import org.bukkit.entity.LivingEntity;

final class Svc implements VoicechatPlugin, Audio {
    private final VoiceGate gate;
    private final ThreadPoolExecutor workers = new ThreadPoolExecutor(1, 1, 0, TimeUnit.SECONDS,
            new ArrayBlockingQueue<>(12), Thread.ofPlatform().daemon().name("qideng-opus").factory());
    private volatile VoicechatServerApi api;

    Svc(VoiceGate gate) {
        this.gate = gate;
        var service = Bukkit.getServicesManager().load(BukkitVoicechatService.class);
        if (service == null) throw new IllegalStateException("SVC service unavailable");
        service.registerPlugin(this);
    }

    @Override public String getPluginId() { return "qidengvoice"; }
    @Override public void registerEvents(EventRegistration events) {
        events.registerEvent(VoicechatServerStartedEvent.class, e -> {
            if (!workers.isShutdown()) api = e.getVoicechat();
        });
        events.registerEvent(VoicechatServerStoppedEvent.class, e -> {
            api = null;
            gate.resetConnections();
        });
        events.registerEvent(PlayerConnectedEvent.class, e -> revoke(e.getConnection()));
        events.registerEvent(PlayerDisconnectedEvent.class, e -> gate.revoke(e.getPlayerUuid()));
        events.registerEvent(PlayerStateChangedEvent.class, e -> {
            if (e.isDisabled() || e.isDisconnected()) gate.revoke(e.getPlayerUuid());
        });
        events.registerEvent(CreateGroupEvent.class, e -> revoke(e.getConnection()));
        events.registerEvent(JoinGroupEvent.class, e -> revoke(e.getConnection()));
        events.registerEvent(LeaveGroupEvent.class, e -> revoke(e.getConnection()));
        events.registerEvent(MicrophonePacketEvent.class, this::microphone);
    }

    // SVC 2.6.25's getUuid() calls Bukkit. Use the opaque player reference by identity instead.
    private UUID sender(VoicechatConnection c) {
        return c == null ? null : gate.idOf(c.getPlayer().getPlayer());
    }

    private void revoke(VoicechatConnection c) {
        UUID id = sender(c);
        if (id != null) gate.revoke(id);
    }

    private void microphone(MicrophonePacketEvent e) {
        if (!ready() || e.isCancelled()) return;
        var c = e.getSenderConnection();
        if (c == null || c.getPlayer() == null) return;
        long now = System.nanoTime();
        VoiceInput input = gate.microphone(c.getPlayer().getPlayer(), now, e::cancel);
        if (input == null) return;
        try {
            if (!c.isConnected() || c.isDisabled() || c.isInGroup()) input.revoke();
            else if(input.authorized(now)) {
                var current=api;
                if(current==null) { input.revoke(); return; }
                var packet=e.getPacket();
                double range=Math.min(48,current.getVoiceChatDistance());
                if(packet.isWhispering())
                    range=Math.min(range,current.getServerConfig().getDouble("whisper_distance",24));
                input.packet(packet::getOpusEncodedData,now,packet.toStaticSoundPacket().getSequenceNumber(),range);
            }
        } catch (RuntimeException | LinkageError error) {
            input.revoke();
        }
    }

    @Override public boolean ready() { return api != null && !workers.isShutdown(); }

    @Override public VoiceGate.Connection connection(UUID id) {
        var current = api;
        if (current == null) return null;
        var c = current.getConnectionOf(id);
        return c == null ? null : new VoiceGate.Connection(c.isInstalled(), c.isConnected(),
                c.isDisabled(), c.isInGroup(), current.getVoiceChatDistance());
    }

    @Override public VoiceInput.Decoder decoder() {
        var decoder = api.createDecoder();
        return new VoiceInput.Decoder() {
            public short[] decode(byte[] opus) { return decoder.decode(opus); }
            public void reset() { decoder.resetState(); }
            public void close() { decoder.close(); }
        };
    }

    @Override public Channel open(LivingEntity body, UUID listener, BooleanSupplier authorized) {
        var current = api;
        if (current == null) throw new IllegalStateException("SVC offline");
        var channel = current.createEntityAudioChannel(UUID.randomUUID(), current.fromEntity(body));
        if (channel == null) throw new IllegalStateException("SVC channel unavailable");
        channel.setDistance((float) Math.min(VoiceGate.RADIUS, current.getVoiceChatDistance()));
        channel.setFilter(p -> current == api && listener.equals(gate.idOf(p.getPlayer())) && authorized.getAsBoolean());
        return new Channel() {
            @Override public void send(byte[] opus) {
                if (current != api || channel.isClosed()) throw new IllegalStateException("SVC stopped");
                channel.send(opus);
            }
            @Override public void flush() { if (current == api && !channel.isClosed()) channel.flush(); }
        };
    }

    @Override public Future<byte[][]> encode(SpeechSynthesizer renderer, String line) {
        var current = api;
        return workers.submit(() -> encodeFrames(current, renderer.render(line)));
    }

    private byte[][] encodeFrames(VoicechatServerApi current, short[] pcm) throws InterruptedException {
        if (pcm.length == 0 || pcm.length > 6 * 48_000) throw new IllegalArgumentException("length");
        byte[][] frames = new byte[(pcm.length + 959) / 960][];
        var encoder = current.createEncoder();
        try {
            for (int i = 0; i < frames.length; i++) {
                if (Thread.interrupted() || current != api) throw new InterruptedException();
                frames[i] = encoder.encode(Arrays.copyOfRange(pcm, i * 960, (i + 1) * 960));
                if (frames[i] == null || frames[i].length == 0) throw new IllegalStateException("opus");
            }
        } finally {
            encoder.close();
        }
        return frames;
    }

    /** Synthetic PCM only. No player, channel, packet, saved audio or network. */
    @Override public void probe(Consumer<String> result) {
        var current = api;
        workers.execute(() -> {
            try {
                long start = System.nanoTime();
                byte[][] frames = encodeFrames(current, Audio.chime(""));
                var window = new VoiceInput(decoder());
                UUID body = UUID.randomUUID();
                long now = 0;
                int samples = 0, peak = 0;
                try {
                    for (byte[] frame : frames) {
                        window.renew(body, now);
                        window.frame(() -> frame, now);
                        now += 20_000_000L;
                    }
                    window.frame(() -> new byte[0], now);
                    short[] decoded = window.poll(body, now);
                    if (decoded != null) {
                        samples = decoded.length;
                        for (short s : decoded) peak = Math.max(peak, Math.abs((int) s));
                        Arrays.fill(decoded, (short) 0);
                    }
                } finally {
                    window.revoke();
                }
                result.accept("QDVOICE codec=" + (samples == 48_000 && peak > 0 ? "PASS" : "FAIL")
                        + " frames=" + frames.length + " samples=" + samples
                        + " codec_ms=" + (System.nanoTime() - start) / 1_000_000 + " packets=0 segment=true");
            } catch (Exception | LinkageError error) {
                result.accept("QDVOICE codec=FAIL reason=" + error.getClass().getSimpleName());
            }
        });
    }

    @Override public void close() {
        workers.shutdownNow();
        api = null;
    }
}
