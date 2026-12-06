package dev.god.godvoice;

import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.event.HoverEvent;
import net.minecraft.resources.ResourceLocation;
import net.minecraft.server.MinecraftServer;
import net.minecraft.server.level.ServerLevel;
import org.bukkit.Bukkit;
import org.bukkit.entity.Entity;
import org.bukkit.entity.Monster;
import org.bukkit.entity.Player;

/** Explicit Folkways identities use the existing addressed voice lane with native work kept intact. */
final class FolkwaysTurns implements AutoCloseable {
    private static final String BODY = "io.github.izakyl.folkways.vanilla.person.ResidentEntity";
    private static final String CORE = "io.github.izakyl.folkways.core.";
    private static final ResourceLocation LIVING = ResourceLocation.fromNamespaceAndPath("folkways_vanilla", "living");
    private static final String GROUNDING = "只依据已观测事实回答，不编造过去、行动、地标或任务；不知道就说不知道。";
    private static final int MAX_CONTACTS = 64;
    private static final long DECISION_INTERVAL_MS = 12_000;
    private static final long NOTICE_INTERVAL_MS = 8_000;
    private final PaperVoicePlugin plugin;
    private final NpcConversations npcs;
    private final FolkwaysDialogueContract decision;
    private final Map<UUID,Role> roles;
    private final ExecutorService model = Executors.newSingleThreadExecutor(task -> {
        var thread = new Thread(task, "qiandeng-folkways-dialogue");
        thread.setDaemon(true);
        return thread;
    });
    private final LinkedHashMap<Contact,List<FolkwaysDialogueContract.Remembered>> memory =
        new LinkedHashMap<>(MAX_CONTACTS, .75f, true);
    private final LinkedHashMap<Notice,Long> notices = new LinkedHashMap<>();
    private long nextCall;
    private Turn pending;
    private boolean closed;

    record Role(UUID body, UUID colony, String residentId, String persona) {}
    private record Contact(UUID body, UUID player) {}
    private record Notice(Contact contact, boolean resting) {}
    private record Turn(FolkwaysDialogueContract.Turn request, Role role, Player original, Contact contact) {}

    static FolkwaysTurns configured(PaperVoicePlugin plugin, NpcConversations npcs, Path file) {
        if (!Files.isRegularFile(file)) return null;
        try {
            if (Files.size(file) > 32_768) throw new IllegalArgumentException("FOLKWAYS_DIALOGUE_CONFIG_SIZE");
            JsonObject config = JsonParser.parseString(Files.readString(file)).getAsJsonObject();
            if (config.get("schema").getAsInt() != 1) throw new IllegalArgumentException("FOLKWAYS_DIALOGUE_CONFIG_VERSION");
            Map<UUID,Role> profiles = new java.util.HashMap<>();
            for (var raw : config.getAsJsonArray("residents")) {
                JsonObject row = raw.getAsJsonObject();
                UUID body = UUID.fromString(string(row,"bodyUuid"));
                UUID colony = UUID.fromString(string(row,"colonyUuid"));
                String expected = string(row,"residentId");
                String persona = FolkwaysDialogueContract.checkedText(string(row,"persona"), 300);
                var registered = npcs.profile(body);
                if (registered == null || !registered.folkways() || !expected.equals(registered.residentId()) ||
                    !expected.matches("[a-z][a-z0-9_-]{0,47}") ||
                    profiles.putIfAbsent(body, new Role(body,colony,expected,persona)) != null)
                    throw new IllegalArgumentException("FOLKWAYS_DIALOGUE_IDENTITY_MISMATCH");
            }
            if (profiles.isEmpty()) throw new IllegalArgumentException("FOLKWAYS_DIALOGUE_PROFILE_LIMIT");
            var router = new FolkwaysDialogueContract(string(config,"decideEndpoint"),Path.of(string(config,"decideTokenFile")));
            var turns = new FolkwaysTurns(plugin,npcs,router,Map.copyOf(profiles));
            Bukkit.getScheduler().runTaskTimer(plugin,turns::renew,20,20);
            plugin.getLogger().info("Folkways addressed dialogue available for " + profiles.size() + " registered residents");
            return turns;
        } catch (Exception failed) {
            plugin.getLogger().warning("Folkways dialogue configuration unavailable (" + failed.getClass().getSimpleName() + ")");
            return null;
        }
    }

    private FolkwaysTurns(PaperVoicePlugin plugin, NpcConversations npcs, FolkwaysDialogueContract decision,
                          Map<UUID,Role> roles) {
        this.plugin = plugin;
        this.npcs = npcs;
        this.decision = decision;
        this.roles = roles;
    }

    private void renew() {
        for (Role role : roles.values()) {
            var body = npcs.live(role.body());
            if (nativeJob(body,role).isPresent()) npcs.bindResident(role.body(),"folkways",input -> receive(role,input));
        }
    }

    boolean explainedUnavailable(Player speaker, Entity body, NpcDialoguePolicy.Profile profile) {
        if (closed || !roles.containsKey(profile.id())) return false;
        boolean resting = resting(body);
        long now = System.currentTimeMillis();
        if (!resting && pending == null && now >= nextCall) return false;
        Notice notice = new Notice(new Contact(profile.id(), speaker.getUniqueId()), resting);
        if (now - notices.getOrDefault(notice, 0L) >= NOTICE_INTERVAL_MS) {
            notices.put(notice, now);
            while (notices.size() > MAX_CONTACTS) notices.pollFirstEntry();
            String message = resting ? profile.display() + "正在休息，醒来后再聊吧。"
                    : profile.display() + "暂时不能接新问题，请稍后再问。";
            speaker.sendMessage(Component.text("[青穗里] " + message));
        }
        return true;
    }

    private boolean receive(Role role,String input) {
        if (closed) return false;
        try {
            var row = JsonParser.parseString(input).getAsJsonObject();
            if (!role.body().equals(UUID.fromString(string(row,"listenerId"))) ||
                !role.residentId().equals(string(row,"residentId")) ||
                !"player".equals(string(row,"speakerKind")) ||
                !"nearby".equals(string(row,"deliveryScope"))) return false;
            String channel = string(row,"channel");
            if (!channel.equals("chat") && !channel.equals("voice")) return false;
            long at = row.get("occurredAt").getAsLong();
            long now = System.currentTimeMillis();
            if (!FolkwaysDialogueContract.fresh(at,now)) return true;
            var player = Bukkit.getPlayer(UUID.fromString(string(row,"speakerId")));
            var body = npcs.live(role.body());
            var profile = npcs.profile(role.body());
            if (player == null || body == null || profile == null || !npcs.hears(player,body,profile) ||
                !NpcConversations.seesBody(player,body,profile) || !body.getWorld().getKey().toString().equals(string(row,"world"))) return false;
            String text = FolkwaysDialogueContract.checkedText(string(row,"text"),400);
            String event = string(row,"eventId");
            if (!event.matches("[A-Za-z0-9._:~-]{1,200}")) return false;
            if (resting(body) || pending != null || now < nextCall) return false;
            var job = nativeJob(body,role).orElse(null);
            if (job == null) return false;
            int enemies = (int) body.getNearbyEntities(8,8,8).stream().filter(entity -> entity instanceof Monster && !entity.isDead()).count();
            var original = nativeBody(body);
            var worksites = original != null && original.level() instanceof ServerLevel level
                    ? FolkwaysWorksiteFacts.observe(level, original.position())
                    : FolkwaysWorksiteFacts.EMPTY;
            var request = new FolkwaysDialogueContract.Turn(event,role.residentId(),role.body(),player.getUniqueId(),
                profile.display(),job,body.getWorld().getKey().toString(),at,(int)Math.floorMod(body.getWorld().getTime(),24_000),
                enemies,role.persona() + GROUNDING,text,channel,worksites);
            Contact contact = new Contact(role.body(),player.getUniqueId());
            var turn = new Turn(request,role,player,contact);
            var recent = memory.getOrDefault(contact,List.of());
            nextCall = now + DECISION_INTERVAL_MS;
            pending = turn;
            model.execute(() -> answer(turn,recent));
            UUID receipt = receipt(event);
            player.sendMessage(Component.text("[青穗里] " + profile.display() + "已收到（"
                    + receipt.toString().substring(0, 8) + "）。")
                    .hoverEvent(HoverEvent.showText(Component.text(receipt.toString()))));
            plugin.getLogger().info("Folkways dialogue accepted event=" + event + " body=" + role.body()
                    + " channel=" + channel + " receipt=" + receipt);
            return true;
        } catch (IllegalArgumentException | IllegalStateException malformed) {
            return false;
        }
    }

    private void answer(Turn turn,List<FolkwaysDialogueContract.Remembered> recent) {
        String line;
        try { line = decision.decide(turn.request(),recent); }
        catch (Exception failed) {
            plugin.getLogger().info("Folkways dialogue decision failed id=" + turn.request().eventId() +
                " type=" + failed.getClass().getSimpleName());
            line = "";
        }
        String reply = line;
        if (plugin.isEnabled()) Bukkit.getScheduler().runTask(plugin,() -> deliver(turn,reply));
    }

    private void deliver(Turn turn,String reply) {
        if (pending != turn) return;
        pending = null;
        if (closed || !FolkwaysDialogueContract.fresh(turn.request().observedAt(),System.currentTimeMillis())) return;
        var id = turn.role().body();
        var requester = npcs.villagerListener(id,turn.request().speaker(),turn.request().eventId());
        if (requester != turn.original()) return;
        var profile = npcs.profile(id);
        var body = npcs.live(id);
        if (resting(body)) {
            explainedUnavailable(requester, body, profile);
            return;
        }
        if (nativeJob(body,turn.role()).isEmpty()) return;
        if (reply.isBlank()) {
            requester.sendMessage(Component.text("[青穗里] " + profile.display() + "这次没能回复，请稍后再问。"));
            return;
        }
        requester.sendMessage(Component.text(profile.display() + "：" + reply));
        boolean bubbleQueued = plugin.folkwaysNpcBubble(id,requester,turn.request().eventId(),reply);
        var history = new ArrayList<>(memory.getOrDefault(turn.contact(),List.of()));
        if (history.size() == 4) history.removeFirst();
        history.add(new FolkwaysDialogueContract.Remembered(turn.request().utterance(),reply));
        memory.put(turn.contact(),List.copyOf(history));
        while (memory.size() > MAX_CONTACTS) memory.pollFirstEntry();
        plugin.getLogger().info("Folkways caption sent event=" + turn.request().eventId() +
            " body=" + id + " bubbleQueued=" + bubbleQueued);
        try {
            plugin.submitFolkwaysSpeech(id,requester.getUniqueId(),turn.request().eventId(),reply);
        } catch (IllegalArgumentException unavailable) {
            // The one native caption is retained for players who did not install or enable SVC.
        }
    }

    static boolean isFolkwaysBody(Entity body) { return nativeBody(body) != null; }

    static boolean resting(Entity body) {
        var nativeBody = nativeBody(body);
        return nativeBody != null && nativeBody.isSleeping();
    }

    static UUID receipt(String event) {
        return UUID.nameUUIDFromBytes(event.getBytes(StandardCharsets.UTF_8));
    }

    private static net.minecraft.world.entity.LivingEntity nativeBody(Entity body) {
        if (body == null || !body.isValid() || body.isDead() || body.isInvisible()) return null;
        try {
            Object handle = body.getClass().getMethod("getHandle").invoke(body);
            return handle instanceof net.minecraft.world.entity.LivingEntity living &&
                living.getClass().getName().equals(BODY) && living.getUUID().equals(body.getUniqueId()) &&
                living.isAlive() ? living : null;
        } catch (ReflectiveOperationException unavailable) {
            return null;
        }
    }

    private static Optional<String> nativeJob(Entity body,Role role) {
        var nativeBody = nativeBody(body);
        if (nativeBody == null || !(nativeBody.level() instanceof ServerLevel level)) return Optional.empty();
        try {
            var loader = nativeBody.getClass().getClassLoader();
            Class<?> colonies = loader.loadClass(CORE + "colony.api.Colonies");
            Class<?> colonyType = loader.loadClass(CORE + "colony.api.Colony");
            var coloniesAtServer = (Optional<?>) colonies.getMethod("of",MinecraftServer.class,UUID.class)
                .invoke(null,level.getServer(),role.colony());
            if (coloniesAtServer.isEmpty()) return Optional.empty();
            Object colony = coloniesAtServer.get();
            Class<?> recordType = loader.loadClass(CORE + "resident.api.Resident");
            var known = (Iterable<?>) colonyType.getMethod("residents").invoke(colony);
            boolean listed = false;
            for (Object entry : known) {
                if (role.body().equals(recordType.getMethod("id").invoke(entry))) {
                    listed = true;
                    break;
                }
            }
            if (!listed) return Optional.empty();
            Class<?> residents = loader.loadClass(CORE + "front.api.read.Residents");
            Class<?> sourceType = loader.loadClass(CORE + "front.api.read.Residents$Source");
            var source = (Optional<?>) residents.getMethod("source",ResourceLocation.class).invoke(null,LIVING);
            if (source.isEmpty()) return Optional.empty();
            var snapshot = (Optional<?>) sourceType.getMethod("snapshot",ServerLevel.class,colonyType,UUID.class)
                .invoke(source.get(),level,colony,role.body());
            if (snapshot.isEmpty()) return Optional.empty();
            Class<?> facts = loader.loadClass(CORE + "front.api.read.Residents$Snapshot");
            if (!role.body().equals(facts.getMethod("id").invoke(snapshot.get()))) return Optional.empty();
            var job = (Optional<?>) facts.getMethod("doing").invoke(snapshot.get());
            return job.map(Object::toString).or(() -> Optional.of("folkways_vanilla:resident"));
        } catch (ReflectiveOperationException | LinkageError absent) {
            return Optional.empty();
        }
    }

    private static String string(JsonObject object,String key) {
        var field = object.getAsJsonPrimitive(key);
        if (field == null || !field.isString()) throw new IllegalArgumentException("FOLKWAYS_DIALOGUE_STRING_REQUIRED");
        return field.getAsString();
    }

    @Override public void close() {
        closed = true;
        pending = null;
        memory.clear();
        notices.clear();
        model.shutdownNow();
    }
}
