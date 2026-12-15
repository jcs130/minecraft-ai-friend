package city.qideng.voice;

import city.qideng.session.Session;
import java.util.Arrays;
import java.util.Comparator;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.Future;
import java.util.function.LongSupplier;
import org.bukkit.Bukkit;
import org.bukkit.NamespacedKey;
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
import org.bukkit.permissions.Permission;
import org.bukkit.permissions.PermissionDefault;

public final class QidengVoice extends JavaPlugin implements Listener {
    private static final NamespacedKey SKY = new NamespacedKey("qideng", "sky");
    private static final Permission SPEAK = new Permission("voicechat.speak",PermissionDefault.TRUE);
    private static final Permission LISTEN = new Permission("voicechat.listen",PermissionDefault.TRUE);
    private final VoiceGate gate = new VoiceGate();
    private final Map<UUID, Turn> turns = new HashMap<>();
    private final Map<UUID, Talk> talks = new HashMap<>();
    private Thread serverThread;
    private Audio audio;
    private boolean replies;
    private long submitted, stopped, failed, clauses;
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
        for (UUID id : List.copyOf(talks.keySet())) cancel(id);
        for (UUID id : List.copyOf(turns.keySet())) stop(id);
        gate.clear();
        if (audio != null) audio.close();
        getLogger().info("QDVOICE closed active=" + turns.size());
    }

    @EventHandler public void quit(PlayerQuitEvent event) {
        var id = event.getPlayer().getUniqueId();
        cancel(id);
        gate.forget(id);
    }

    @EventHandler public void world(PlayerChangedWorldEvent event) {
        var id = event.getPlayer().getUniqueId();
        if (talks.containsKey(id)) event.getPlayer().sendMessage("已离开居民私聊。请停顿半秒后再使用普通语音。");
        cancel(id);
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
                    + " last_first_frame_ms=" + firstFrameMs + " capture=" + !talks.isEmpty() + " text=true clauses="+clauses);
            return true;
        }
        var id = p.getUniqueId();
        if (talks.containsKey(id) && List.of("on", "off", "mute", "stop").contains(op))
            p.sendMessage("已结束居民私聊。请停顿半秒后再使用普通语音。");
        switch (op) {
            case "on" -> {
                cancel(id);
                if (!p.hasPermission("qideng.voice.use")) { gate.leave(id); break; }
                gate.bind(p, id);
                gate.join(id);
                if (p.hasPermission(LISTEN) && gate.allowed(id, connection(id), 0)) {
                    SkySpeech local = provider(SkySpeech.class, "QidengSkyVoice");
                    if (local != null) local.prepareOutput();
                }
                p.sendMessage("本次会话只听居民与已绑定伙伴的私人语音。/qdvoice talk 同意向眼前居民说话，每句 6 秒内，仅本机转写与推理。");
            }
            case "talk" -> talk(p);
            case "off" -> { cancel(id); gate.leave(id); }
            case "mute" -> { cancel(id); gate.mute(id); }
            case "unmute" -> gate.unmute(id);
            case "stop" -> cancel(id);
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
                + turns.containsKey(id) + " text=true talk=" + talks.containsKey(id));
        return true;
    }

    private void talk(Player player) {
        UUID id = player.getUniqueId();
        cancel(id);
        if (!gate.allowed(id, connection(id), 0) || !player.hasPermission("qideng.voice.use")) {
            player.sendMessage("请先连接语音、退出小组并执行 /qdvoice on。静音时请先解除静音。");
            return;
        }
        if (!player.hasPermission(SPEAK) || !player.hasPermission(LISTEN)) {
            player.sendMessage("当前账号缺少语音发言或收听权限。未开启转写，可使用 /sky talk 或 /folk near。");
            return;
        }
        try {
            SkySpeech service = Bukkit.getServicesManager().load(SkySpeech.class);
            LivingEntity npc = nearest(player, service);
            if (npc == null) {
                player.sendMessage("本机对话暂不可用，或视线内没有居民。未开启转写。");
                return;
            }
            var input = new VoiceInput(audio.decoder());
            input.renew(npc.getUniqueId(), System.nanoTime());
            service.prepareInput();
            gate.start(id, input);
            talks.put(id, new Talk(player, service, input, npc.getUniqueId()));
            player.sendMessage((player.getWorld().getKey().equals(SKY)?"已同意本次浮岛私聊。":"已同意本次居民私聊与本机推理。")
                    + "面向近处居民说话，每句最多 6 秒，仅本机转写，不保存录音。"
                    + "私聊期间不发给附近玩家。/qdvoice stop 结束，停顿半秒后恢复普通语音。");
        } catch (RuntimeException | LinkageError error) {
            cancel(id);
            player.sendMessage("无法开启私人语音，保留文字。");
        }
    }

    private LivingEntity nearest(Player player, SkySpeech service) {
        if (service == null || service != provider(SkySpeech.class,"QidengSkyVoice") || player.isDead()) return null;
        LivingEntity npc = service.nearest(player);
        return npc != null && !(npc instanceof Player)
                && gate.allowed(player.getUniqueId(), connection(player.getUniqueId()), distance(player, npc)) ? npc : null;
    }

    private void cancel(UUID id) {
        Talk talk = talks.remove(id);
        gate.stopInput(id);
        stop(id);
        if (talk != null) {
            try { talk.service.cancel(id); }
            catch (RuntimeException | LinkageError ignored) { failed++; }
        }
    }

    private final class Talk {
        final Player player;
        final SkySpeech service;
        final VoiceInput input;
        UUID target;

        Talk(Player player, SkySpeech service, VoiceInput input, UUID target) {
            this.player = player;
            this.service = service;
            this.input = input;
            this.target = target;
        }

        boolean refresh() {
            UUID id = player.getUniqueId();
            if (input.revoked() || !player.isOnline() || player.isDead() || !Session.ready(player)
                    || !player.hasPermission("qideng.voice.use") || !player.hasPermission(SPEAK)
                    || !player.hasPermission(LISTEN)
                    || service != Bukkit.getServicesManager().load(SkySpeech.class)
                    || !gate.allowed(id, connection(id), 0)) return false;
            var npc = nearest(player, service);
            UUID next = npc == null ? null : npc.getUniqueId();
            long now = System.nanoTime();
            input.renew(next, now);
            if (input.began() || (target != null && !target.equals(next))) {
                stop(id);
                service.cancel(id);
            }
            target = next;
            // Serialize handoff against the network thread revoking this single listener.
            synchronized (input) {
                if (input.revoked() || talks.get(id) != this) return false;
                short[] pcm = input.poll(target, now);
                if (pcm != null) {
                    try {
                        service.listen(player, npc, pcm);
                        pcm = null; // The local provider owns the array after a successful handoff.
                    } finally {
                        if (pcm != null) Arrays.fill(pcm, (short) 0);
                    }
                }
            }
            return !input.revoked();
        }
    }

    private static double distance(Player p, LivingEntity body) {
        if (!p.isOnline() || !Session.ready(p) || !p.hasPermission("qideng.voice.use") || !p.hasPermission(LISTEN)
                || !body.isValid() || body.isDead() || (body instanceof Player speaker && !Session.ready(speaker))
                || p.getWorld() != body.getWorld() || !p.canSee(body)) return Double.POSITIVE_INFINITY;
        return p.getLocation().distanceSquared(body.getLocation());
    }

    boolean play(Player p, LivingEntity body, long generation, LongSupplier liveGeneration,
                 String line, boolean test) {
        if (Thread.currentThread() != serverThread) return false;
        SpeechSynthesizer synth = test ? null : Bukkit.getServicesManager().load(SpeechSynthesizer.class);
        return play(p, body, generation, liveGeneration, synth == null ? "" : line,
                synth == null ? Audio::chime : synth, 3_000);
    }

    /** Private island response. Only the supplied local renderer runs on a worker. */
    public boolean reply(Player p, LivingEntity npc, String line, SpeechSynthesizer synth) {
        if (Thread.currentThread() != serverThread || !isEnabled() || p == null || npc == null
                || !p.getWorld().getKey().equals(SKY) || npc instanceof Player
                || synth == null || line == null || line.isBlank()) return false;
        return play(p, npc, 0, () -> npc.isValid() ? 0 : -1, line, synth, 12_000);
    }

    /** Read one complete island story on a single revocable channel. */
    public boolean replyIslandStory(Player p, LivingEntity npc, String line, SpeechSynthesizer synth) {
        if (Thread.currentThread() != serverThread || !isEnabled() || p == null || npc == null
                || !p.getWorld().getKey().equals(SKY) || !(npc instanceof org.bukkit.entity.Mannequin)
                || npc.getWorld() != p.getWorld() || !npc.isValid() || !npc.isTrackedBy(p)
                || !p.canSee(npc) || !p.hasLineOfSight(npc)
                || synth == null || line == null || line.isBlank() || line.length() > 96) return false;
        LongSupplier current=()-> {
            var talk=talks.get(p.getUniqueId());
            if(talk!=null && !npc.getUniqueId().equals(talk.target)) return -1;
            return p.isOnline() && !p.isDead() && p.getGameMode()!=org.bukkit.GameMode.SPECTATOR
                && p.hasPermission("qideng.travel") && npc.isValid() && npc.getWorld()==p.getWorld()
                && npc.isTrackedBy(p) && distance(p,npc)<=64 && p.hasLineOfSight(npc) ? 0 : -1;
        };
        return play(p, npc, 0, current, Phrases.split(line), synth, 12_000);
    }

    private static <T> T provider(Class<T> type, String pluginName) {
        var registration = Bukkit.getServicesManager().getRegistration(type);
        if (registration == null || !registration.getPlugin().isEnabled()
                || registration.getPlugin() != Bukkit.getPluginManager().getPlugin(pluginName)) return null;
        return registration.getProvider();
    }

    /**
     * A short local line for one consenting owner. No nearby broadcast, microphone or remote renderer.
     * True means accepted by the encoder. The binding and voice ticket must remain live through playback.
     */
    public boolean replyCompanion(Player owner, LivingEntity companion, long generation, String role, String line) {
        if (Thread.currentThread() != serverThread || !isEnabled() || !ready() || owner == null
                || !(companion instanceof org.bukkit.entity.Mob) || generation <= 0
                || role == null || !role.matches("linxi|suli|vera|mia|barton|allen")
                || line == null || line.isBlank() || line.length() > 96 || line.chars().anyMatch(Character::isISOControl)
                || turns.containsKey(owner.getUniqueId()) || talks.containsKey(owner.getUniqueId())) return false;
        var binding = provider(CompanionBinding.class, "QidengAgents");
        var cast = provider(CompanionCast.class, "QidengSkyVoice");
        if (binding == null || cast == null) return false;
        LongSupplier current = () -> {
            if (binding != provider(CompanionBinding.class, "QidengAgents")
                    || cast != provider(CompanionCast.class, "QidengSkyVoice")
                    || owner != Bukkit.getPlayer(owner.getUniqueId()) || companion != Bukkit.getEntity(companion.getUniqueId())
                    || owner.isDead() || owner.getGameMode() == org.bukkit.GameMode.SPECTATOR
                    || owner.hasMetadata("NPC") || !Session.ready(owner)
                    || owner.getWorld() != companion.getWorld() || !owner.canSee(companion)
                    || !owner.hasLineOfSight(companion)) return -1;
            return binding.generation(owner, companion);
        };
        try {
            if (current.getAsLong() != generation) return false;
            var synth = cast.select(role);
            return synth != null && play(owner, companion, generation, current, line, synth, 12_000);
        } catch (RuntimeException | LinkageError unavailable) {
            return false;
        }
    }

    /** Single listener and local cast only. Text never goes to an unregistered synthesizer. */
    public boolean replyFolk(Player p, LivingEntity speaker, long generation, String role, String line) {
        if (Thread.currentThread()!=serverThread || !isEnabled() || !ready() || p==null || generation<=0
                || !(speaker instanceof org.bukkit.entity.Villager) || line==null || line.isBlank()
                || line.length()>96 || line.chars().anyMatch(Character::isISOControl)) return false;
        var folk=provider(FolkConversation.class,"QidengSociety");
        var cast=provider(CompanionCast.class,"QidengSkyVoice");
        if(folk==null || cast==null) return false;
        LongSupplier current=()-> {
            if(folk!=provider(FolkConversation.class,"QidengSociety") || cast!=provider(CompanionCast.class,"QidengSkyVoice"))
                return -1;
            var turn=talks.get(p.getUniqueId());
            if(turn!=null && !speaker.getUniqueId().equals(turn.target)) return -1;
            return folk.generation(p,speaker);
        };
        if(current.getAsLong()!=generation) return false;
        var synth=cast.select(role);
        return synth!=null && play(p,speaker,generation,current,Phrases.split(line),synth,12_000);
    }

    private boolean play(Player p, LivingEntity body, long generation, LongSupplier liveGeneration,
                         String line, SpeechSynthesizer synth, int synthesisLimitMs) {
        return play(p,body,generation,liveGeneration,List.of(line),synth,synthesisLimitMs);
    }

    private boolean play(Player p, LivingEntity body, long generation, LongSupplier liveGeneration,
                         List<String> lines, SpeechSynthesizer synth, int synthesisLimitMs) {
        var id = p.getUniqueId();
        stop(id);
        if (!ready() || turns.size() >= 12 || generation != liveGeneration.getAsLong()) return false;
        var ticket = gate.begin(id, body.getUniqueId(), generation, connection(id), distance(p, body));
        if (ticket == null) return false;
        try {
            var turn = new Turn(p, body, ticket, liveGeneration, synthesisLimitMs, lines, synth);
            turn.channel = audio.open(body, id, turn::authorized);
            turn.work = audio.encode(synth, lines.getFirst());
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
        gate.expire(System.nanoTime());
        for (Talk talk : List.copyOf(talks.values())) {
            try {
                if (talk.refresh()) continue;
            } catch (RuntimeException | LinkageError error) { failed++; }
            UUID id = talk.player.getUniqueId();
            if (talks.get(id) == talk) {
                cancel(id);
                if (talk.player.isOnline() && Session.ready(talk.player))
                    talk.player.sendMessage("居民私聊已结束。请停顿半秒后再使用普通语音。");
            }
        }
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
        final int synthesisLimitMs;
        final List<String> lines;
        final SpeechSynthesizer synth;
        int clause;
        long queued;
        final long start = System.nanoTime();
        Audio.Channel channel;
        Future<byte[][]> work;
        byte[][] frames;
        int index;
        boolean halfTick;
        long playbackStart;

        Turn(Player listener, LivingEntity body, VoiceGate.Ticket ticket, LongSupplier generation, int synthesisLimitMs,
             List<String> lines, SpeechSynthesizer synth) {
            this.listener = listener;
            this.body = body;
            this.ticket = ticket;
            this.generation = generation;
            this.synthesisLimitMs = synthesisLimitMs;
            this.lines=lines;
            this.synth=synth;
        }

        boolean authorized() {
            // The SVC channel filter may also be invoked off-thread. Do not query Bukkit there.
            return Thread.currentThread() == serverThread && gate.stillAllowed(ticket, listener.getUniqueId(),
                    body.getUniqueId(), generation.getAsLong(), connection(ticket.listener()),
                    distance(listener, body));
        }

        boolean advance() throws Exception {
            long elapsed = (System.nanoTime() - start) / 1_000_000;
            if (!authorized() || elapsed > 40000) return false;
            if (frames == null) {
                if (elapsed - queued > synthesisLimitMs) { failed++; return false; }
                if (!work.isDone()) return true;
                frames = work.get();
                playbackStart = elapsed;
                // Start at most one next phrase. Revocation cancels even prefetched audio.
                if(clause+1<lines.size()) {
                    queued=elapsed;
                    work=audio.encode(synth,lines.get(clause+1));
                }
            }
            if (elapsed - playbackStart > 7_000) return false;
            // 50 frames/second at 20 TPS. SVC's channel accesses Bukkit entities on send.
            int count = (halfTick = !halfTick) ? 3 : 2;
            for (int i = 0; i < count && index < frames.length; i++) {
                if (!gate.current(ticket)) return false;
                channel.send(frames[index]);
                if (index++ == 0) {
                    clauses++;
                    if(clause==0) {
                        submitted++;
                        firstFrameMs = elapsed;
                    }
                }
            }
            if (index < frames.length) return true;
            if(++clause<lines.size()) {
                index=0;
                frames=null;
                return true;
            }
            channel.flush();
            return false;
        }
    }
}
