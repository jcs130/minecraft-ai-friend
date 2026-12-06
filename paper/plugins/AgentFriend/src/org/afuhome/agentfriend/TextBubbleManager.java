package org.afuhome.agentfriend;

import com.comphenix.protocol.PacketType;
import com.comphenix.protocol.ProtocolLibrary;
import com.comphenix.protocol.events.ListenerPriority;
import com.comphenix.protocol.events.PacketAdapter;
import com.comphenix.protocol.events.PacketEvent;
import com.comphenix.protocol.wrappers.WrappedChatComponent;
import com.comphenix.protocol.wrappers.WrappedDataValue;
import net.kyori.adventure.text.serializer.gson.GsonComponentSerializer;
import com.google.gson.JsonObject;
import io.papermc.paper.event.player.AsyncChatEvent;
import java.io.File;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.AtomicLong;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.TextColor;
import net.kyori.adventure.text.serializer.plain.PlainTextComponentSerializer;
import org.bukkit.Bukkit;
import org.bukkit.Color;
import org.bukkit.Location;
import org.bukkit.command.CommandSender;
import org.bukkit.configuration.file.YamlConfiguration;
import org.bukkit.entity.Display;
import org.bukkit.entity.Entity;
import org.bukkit.entity.LivingEntity;
import org.bukkit.entity.Player;
import org.bukkit.entity.TextDisplay;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.entity.PlayerDeathEvent;
import org.bukkit.event.player.PlayerChangedWorldEvent;
import org.bukkit.event.player.PlayerGameModeChangeEvent;
import org.bukkit.event.player.PlayerJoinEvent;
import org.bukkit.event.player.PlayerQuitEvent;
import org.bukkit.scheduler.BukkitTask;

/** One bounded renderer for accepted chat and explicitly addressed NPC dialogue. */
final class TextBubbleManager implements Listener {
    private record Limits(boolean enabled, double range, int seconds, int active, int pending,
                          int characters, int columns, int lines, int ticks, int cooldown, boolean sight,
                          boolean npcs, Set<String> speakers, Palette palette) {}
    private record Palette(int background, int opacity, int player, int npc, int pointer) {}
    private static final Palette DEFAULT_PALETTE = new Palette(0xffffff, 180, 0x1f2937, 0x1d4ed8, 0x64748b);
    // A private NPC conversation gets its own key; concurrent recipients cannot overwrite each other.
    private record Key(UUID speaker, UUID recipient) {}
    private record Session(UUID world, long token, boolean speaker) {}
    private record Speech(Key key, Session session, Map<UUID, Long> viewers,
                          String text, long sequence, long created) {}
    private static final class Bubble {
        final TextDisplay entity;
        final Session session;
        final Set<UUID> shown = new HashSet<>();
        Map<UUID, Long> viewers;
        long expires, replaced;
        Bubble(TextDisplay entity, Speech speech, long expires, long now) {
            this.entity = entity; this.session = speech.session; this.viewers = speech.viewers;
            this.expires = expires; this.replaced = now;
        }
    }
    private final AgentFriendPlugin plugin;
    private final File file;
    private final Map<UUID, Session> sessions = new ConcurrentHashMap<>();
    // Immutable caption handles and identity snapshots only; packet callbacks may run off-thread.
    private final Set<UUID> bedrockViewers = ConcurrentHashMap.newKeySet();
    private final Map<Integer, Object> bedrockCaptions = new ConcurrentHashMap<>();
    private PacketAdapter bedrockPalette;
    // Only these immutable snapshots cross the chat thread boundary. No entity/world calls there.
    private final Map<Key, Speech> pending = new LinkedHashMap<>();
    private final Map<Key, Bubble> active = new HashMap<>();
    private final AtomicLong sequence = new AtomicLong(), rejected = new AtomicLong();
    private static final Set<String> DEFAULT_NPCS = Set.of("storyteller", "botanist", "guild-receptionist", "life-mentors");
    private volatile Limits limits = new Limits(true,24,8,32,64,120,36,3,5,650,true,true,DEFAULT_NPCS,DEFAULT_PALETTE);
    private BukkitTask task;
    private final NpcBubbleBridge npcBridge;
    private long admitted, replaced, expired, errors, frames, peakMicros;

    TextBubbleManager(AgentFriendPlugin plugin) {
        this.plugin = plugin; file = new File(plugin.getDataFolder(), "text-bubbles.yml");
        if (!file.isFile()) plugin.saveResource("text-bubbles.yml", false);
        reload();
        Bukkit.getPluginManager().registerEvents(this, plugin);
        for (Player player : Bukkit.getOnlinePlayers()) refresh(player);
        // Geyser currently translates TextDisplay into a nametag and discards its
        // white background. Recolor only our own captions for Floodgate viewers;
        // otherwise dark text would become unreadable on Bedrock's dark label.
        // Keep one native display, the original audience, and all other metadata.
        bedrockPalette = new PacketAdapter(plugin, ListenerPriority.HIGH, PacketType.Play.Server.ENTITY_METADATA) {
            @Override public void onPacketSending(PacketEvent event) {
                if (event.isCancelled() || !bedrockViewers.contains(event.getPlayer().getUniqueId())) return;
                Object text = bedrockCaptions.get(event.getPacket().getIntegers().read(0));
                if (text == null) return;
                var original = event.getPacket().getDataValueCollectionModifier().readSafely(0);
                if (original == null) return;
                var values = new ArrayList<WrappedDataValue>(original.size()); boolean changed = false;
                for (WrappedDataValue value : original) {
                    if (value.getIndex() == 23) { values.add(new WrappedDataValue(23, value.getSerializer(), text)); changed = true; }
                    else values.add(value);
                }
                if (!changed) return;
                var packet = event.getPacket().shallowClone(); packet.getDataValueCollectionModifier().write(0, values);
                event.setPacket(packet);
            }
        };
        ProtocolLibrary.getProtocolManager().addPacketListener(bedrockPalette);
        npcBridge = new NpcBubbleBridge(plugin, this);
        startTask();
    }
    private void startTask() {
        if (task != null) task.cancel();
        task = Bukkit.getScheduler().runTaskTimer(plugin, this::tick, 1, limits.ticks);
    }
    boolean reload() {
        try {
            if (file.length() > 16_384) throw new IllegalArgumentException("file too large");
            YamlConfiguration c = new YamlConfiguration(); c.load(file);
            if (integer(c,"schema-version",1,1) != 1) throw new IllegalArgumentException("schema-version");
            Limits next = new Limits(bool(c,"enabled"), integer(c,"view-distance",8,48),
                    integer(c,"duration-seconds",2,15), integer(c,"max-active",1,32),
                    integer(c,"max-pending",1,64), integer(c,"max-characters",16,160),
                    integer(c,"line-columns",16,48), integer(c,"max-lines",1,3),
                    integer(c,"update-ticks",4,20), integer(c,"replace-cooldown-ms",500,5000),
                    bool(c,"require-line-of-sight"), optionalBool(c,"npc-enabled",true), speakers(c),
                    new Palette(color(c,"background-color",DEFAULT_PALETTE.background),
                            c.contains("background-opacity") ? integer(c,"background-opacity",0,255) : DEFAULT_PALETTE.opacity,
                            color(c,"player-text-color",DEFAULT_PALETTE.player),
                            color(c,"npc-text-color",DEFAULT_PALETTE.npc),
                            color(c,"pointer-color",DEFAULT_PALETTE.pointer)));
            limits = next;
            clear(); // Existing messages never acquire a new audience after configuration changes.
            if (task != null) startTask();
            return true;
        } catch (Exception e) {
            plugin.getLogger().warning("Text bubble config rejected; keeping previous settings: " + e.getMessage());
            return false;
        }
    }
    private static int integer(YamlConfiguration c, String key, int min, int max) {
        Object value = c.get(key);
        if (!(value instanceof Integer n) || n < min || n > max) throw new IllegalArgumentException(key);
        return n;
    }
    private static boolean bool(YamlConfiguration c, String key) {
        Object value = c.get(key);
        if (!(value instanceof Boolean b)) throw new IllegalArgumentException(key);
        return b;
    }
    private static boolean optionalBool(YamlConfiguration c, String key, boolean fallback) {
        return c.contains(key) ? bool(c, key) : fallback;
    }
    private static int color(YamlConfiguration c, String key, int fallback) {
        if (!c.contains(key)) return fallback; // Preserve old configuration while applying the new appearance defaults.
        Object raw = c.get(key);
        if (!(raw instanceof String hex) || !hex.matches("#[0-9a-fA-F]{6}")) throw new IllegalArgumentException(key);
        return Integer.parseInt(hex.substring(1), 16);
    }
    private static Set<String> speakers(YamlConfiguration c) {
        if (!c.contains("npc-speakers")) return DEFAULT_NPCS;
        Object raw = c.get("npc-speakers");
        if (!(raw instanceof java.util.List<?> rows) || rows.size() > 16) throw new IllegalArgumentException("npc-speakers");
        Set<String> ids = new HashSet<>();
        for (Object row : rows) {
            if (!(row instanceof String id) || !id.matches("[A-Za-z0-9_-]{1,40}") || !ids.add(id))
                throw new IllegalArgumentException("npc-speakers");
        }
        return Set.copyOf(ids);
    }
    boolean npcEnabled(String id) { return limits.enabled && limits.npcs && limits.speakers.contains(id); }
    boolean wantsNpcs() { return limits.enabled && limits.npcs && !limits.speakers.isEmpty(); }
    Set<String> npcSpeakers() { return limits.speakers; }
    private void refresh(Player player) {
        UUID id = player.getUniqueId(), world = player.getWorld().getUID();
        boolean speaker = !plugin.isObserver(player) && !player.isDead() && !player.isInvisible();
        Session before = sessions.get(id);
        if (before == null || !before.world.equals(world) || before.speaker != speaker) {
            forget(id);
            sessions.put(id, new Session(world, sequence.incrementAndGet(), speaker));
            if (Bukkit.getPluginManager().isPluginEnabled("floodgate") && plugin.floodgatePlayer(id)) bedrockViewers.add(id);
        }
    }
    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void chat(AsyncChatEvent event) {
        Limits l = limits;
        UUID id = event.getPlayer().getUniqueId();
        Session session = sessions.get(id);
        if (!l.enabled || session == null || !session.speaker) return;
        String text = clean(PlainTextComponentSerializer.plainText().serialize(event.message()), l.characters);
        if (text.isEmpty()) return;
        Map<UUID, Long> viewers = new HashMap<>();
        for (var audience : event.viewers()) {
            if (audience instanceof Player viewer) {
                UUID viewerId = viewer.getUniqueId(); Session v = sessions.get(viewerId);
                if (v != null && v.world.equals(session.world)) viewers.put(viewerId, v.token);
            }
            if (viewers.size() >= 256) break;
        }
        if (viewers.isEmpty()) return;
        enqueue(new Speech(new Key(id, null), session, Map.copyOf(viewers), text, sequence.incrementAndGet(), System.nanoTime()));
    }
    private void enqueue(Speech speech) {
        synchronized (pending) {
            if (!pending.containsKey(speech.key) && pending.size() >= limits.pending) { rejected.incrementAndGet(); return; }
            Speech previous = pending.get(speech.key);
            if (previous == null || speech.sequence > previous.sequence) pending.put(speech.key, speech);
        }
    }
    /** Call only at the real dialogue delivery site on the main thread. Never broadcasts private answers. */
    void npc(String id, LivingEntity npc, Player recipient, String raw) {
        enqueueNpc(id, npc, recipient, raw, false);
    }

    /** Restricted entry for a server-registered native villager; identity is checked by the caller plugin. */
    boolean managedNpc(String id, LivingEntity npc, Player recipient, String raw) {
        return enqueueNpc(id, npc, recipient, raw, true);
    }

    private boolean enqueueNpc(String id, LivingEntity npc, Player recipient, String raw, boolean managed) {
        if (!Bukkit.isPrimaryThread() || npc == null || recipient == null || raw == null
                || id == null || !id.matches("[A-Za-z0-9_-]{1,48}")
                || !(managed ? limits.enabled && limits.npcs : npcEnabled(id))
                || npc instanceof Player player && (!managed || hostedNpcOwner(player) == null)
                || !npc.isValid() || npc.isDead() || npc.isInvisible()
                || !recipient.isOnline() || plugin.isObserver(recipient) || recipient.isDead()
                || recipient.getWorld() != npc.getWorld()) return false;
        refresh(recipient);
        String text = clean(raw, limits.characters);
        if (text.isEmpty()) return false;
        Session owner = sessions.get(recipient.getUniqueId());
        Map<UUID, Long> audience = new HashMap<>(); audience.put(recipient.getUniqueId(), owner.token);
        for (Player eye : plugin.attachedEyes(recipient)) { refresh(eye); audience.put(eye.getUniqueId(), sessions.get(eye.getUniqueId()).token); }
        enqueue(new Speech(new Key(npc.getUniqueId(), recipient.getUniqueId()), new Session(npc.getWorld().getUID(),0,true),
                Map.copyOf(audience), text, sequence.incrementAndGet(), System.nanoTime()));
        return true;
    }
    static UUID hostedNpcOwner(Player body) {
        if (Bukkit.getPlayer(body.getUniqueId()) != body) return null;
        try {
            Object handle = body.getClass().getMethod("getHandle").invoke(body);
            if (!handle.getClass().getName().equals("com.dwinovo.numen.hosted.api.entity.NumenPlayer")) return null;
            return (UUID) handle.getClass().getMethod("getOwnerUuid").invoke(handle);
        } catch (ReflectiveOperationException | RuntimeException unavailable) {
            return null;
        }
    }

    static String clean(String raw, int max) {
        StringBuilder out = new StringBuilder(); boolean format = false, gap = false; int count = 0;
        for (int i = 0; i < raw.length() && count < max;) {
            int cp = raw.codePointAt(i); i += Character.charCount(cp);
            if (format) { format = false; continue; }
            if (cp == 0xA7) { format = true; continue; }
            if (Character.isWhitespace(cp)) { gap = !out.isEmpty(); continue; }
            int type = Character.getType(cp);
            if (Character.isISOControl(cp) || type == Character.FORMAT || type == Character.SURROGATE) continue;
            if (gap && count + 1 < max) { out.append(' '); count++; }
            gap = false; out.appendCodePoint(cp); count++;
        }
        return out.toString();
    }
    private String wrap(String text) {
        Limits l = limits; StringBuilder out = new StringBuilder("\n  "); int width = 0, line = 1;
        for (int i = 0; i < text.length();) {
            int cp = text.codePointAt(i); i += Character.charCount(cp);
            int size = cp <= 0xFF ? 1 : 2;
            if (width + size > l.columns) {
                if (line == l.lines) { out.append('…'); break; }
                out.append("  \n  "); line++; width = 0;
            }
            out.appendCodePoint(cp); width += size;
        }
        return out.append("  ").toString();
    }
    private Component caption(Speech speech, boolean bedrock) {
        Palette palette = limits.palette;
        int body = bedrock ? (speech.key.recipient == null ? 0xffffff : 0x55ffff)
                : speech.key.recipient == null ? palette.player : palette.npc;
        return Component.text(wrap(speech.text), TextColor.color(body))
                .append(Component.text("\n▼", TextColor.color(bedrock ? 0xaaaaaa : palette.pointer)));
    }
    private Location anchor(Entity player) {
        Location at = player.getLocation().add(0, player.getHeight() + 0.35, 0);
        at.setYaw(0); at.setPitch(0); return at;
    }
    private void tick() {
        long began = System.nanoTime(), now = began; frames++;
        try {
            for (Player player : Bukkit.getOnlinePlayers()) refresh(player);
            if (!limits.enabled) return;
            ArrayList<Speech> ready = new ArrayList<>();
            synchronized (pending) {
                Iterator<Speech> iterator = pending.values().iterator();
                while (iterator.hasNext()) {
                    Speech speech = iterator.next(); Bubble bubble = active.get(speech.key);
                    if (now - speech.created > limits.seconds * 1_000_000_000L) { iterator.remove(); rejected.incrementAndGet(); }
                    else if (bubble == null || now - bubble.replaced >= limits.cooldown * 1_000_000L) {
                        iterator.remove(); ready.add(speech);
                    }
                }
            }
            for (Speech speech : ready) {
                try { show(speech, now); } catch (RuntimeException e) { failed(speech.key, e); }
            }
            for (Key id : new ArrayList<>(active.keySet())) {
                Bubble bubble = active.get(id); Entity speaker = speaker(id, bubble.session, bubble.viewers);
                if (speaker == null || !bubble.entity.isValid() || bubble.expires <= now) { remove(id); expired++; continue; }
                try {
                    Location at = anchor(speaker);
                    if (bubble.entity.getLocation().distanceSquared(at) > 0.0004) bubble.entity.teleport(at);
                    viewers(id, speaker, bubble);
                } catch (RuntimeException e) { failed(id, e); }
            }
        } finally { peakMicros = Math.max(peakMicros, (System.nanoTime() - began) / 1000); }
    }
    private Entity speaker(Key key, Session session, Map<UUID, Long> audience) {
        if (key.recipient == null) {
            return session.equals(sessions.get(key.speaker)) ? Bukkit.getPlayer(key.speaker) : null;
        }
        Entity entity = Bukkit.getEntity(key.speaker); Player owner = Bukkit.getPlayer(key.recipient);
        Session live = sessions.get(key.recipient); Long token = audience.get(key.recipient);
        return entity instanceof LivingEntity living
                && (!(entity instanceof Player player) || hostedNpcOwner(player) != null) && entity.isValid()
                && !living.isDead() && !living.isInvisible() && entity.getWorld().getUID().equals(session.world)
                && owner != null && !owner.isDead() && !plugin.isObserver(owner) && live != null && token != null
                && live.token == token && live.world.equals(session.world) ? entity : null;
    }
    private void show(Speech speech, long now) {
        Entity speaker = speaker(speech.key, speech.session, speech.viewers);
        if (speaker == null) return;
        Bubble bubble = active.get(speech.key);
        if (bubble == null && active.size() >= limits.active) { rejected.incrementAndGet(); return; }
        if (bubble == null) {
            TextDisplay entity = speaker.getWorld().spawn(anchor(speaker), TextDisplay.class, display -> {
                display.setVisibleByDefault(false); // Before adding to the world: no spawn/metadata leak.
                display.setPersistent(false); display.setGravity(false); display.setInvulnerable(true);
                display.addScoreboardTag("af_text_bubble"); display.setBillboard(Display.Billboard.CENTER);
                display.setTeleportDuration(Math.min(10, limits.ticks)); display.setViewRange(1);
                display.setShadowed(false); display.setSeeThrough(false); display.setAlignment(TextDisplay.TextAlignment.CENTER);
                // Background alpha is independent of glyph opacity. Keep text
                // opaque so translucent scenery does not wash out the caption.
                int rgb = limits.palette.background;
                display.setDefaultBackground(false);
                display.setBackgroundColor(Color.fromARGB(limits.palette.opacity, rgb >> 16 & 255, rgb >> 8 & 255, rgb & 255));
                display.setTextOpacity((byte) -1);
                display.setLineWidth(320); display.setBrightness(new Display.Brightness(15,15));
                display.text(caption(speech, false));
            });
            bedrockCaptions.put(entity.getEntityId(), WrappedChatComponent.fromJson(GsonComponentSerializer.gson().serialize(caption(speech, true))).getHandle());
            bubble = new Bubble(entity, speech, speech.created + limits.seconds * 1_000_000_000L, now);
            active.put(speech.key, bubble); admitted++;
        } else {
            // Revoke previous recipients before changing text, even for another restricted chat audience.
            bubble.viewers = speech.viewers;
            for (UUID id : new HashSet<>(bubble.shown)) if (!canView(speech.key, speaker, bubble, id)) hide(bubble, id);
            bedrockCaptions.put(bubble.entity.getEntityId(), WrappedChatComponent.fromJson(GsonComponentSerializer.gson().serialize(caption(speech, true))).getHandle());
            bubble.entity.text(caption(speech, false));
            bubble.expires = speech.created + limits.seconds * 1_000_000_000L; bubble.replaced = now; replaced++;
        }
    }
    private void viewers(Key key, Entity speaker, Bubble bubble) {
        Set<UUID> wanted = new HashSet<>();
        for (Map.Entry<UUID, Long> entry : bubble.viewers.entrySet()) {
            Player viewer = Bukkit.getPlayer(entry.getKey());
            if (!canView(key, speaker, bubble, entry.getKey())) continue;
            wanted.add(entry.getKey());
            if (bubble.shown.add(entry.getKey())) viewer.showEntity(plugin, bubble.entity);
        }
        for (UUID id : new HashSet<>(bubble.shown)) if (!wanted.contains(id)) hide(bubble, id);
    }
    private boolean canView(Key key, Entity speaker, Bubble bubble, UUID id) {
        Player viewer = Bukkit.getPlayer(id); Session session = sessions.get(id); Long token = bubble.viewers.get(id);
        if (viewer == null || session == null || token == null || session.token != token
                || (key.recipient != null && !id.equals(key.recipient)
                    && !plugin.attachedEyes(Bukkit.getPlayer(key.recipient)).contains(viewer))
                || viewer.getWorld() != speaker.getWorld()
                || viewer.getLocation().distanceSquared(speaker.getLocation()) > limits.range * limits.range) return false;
        Entity visible = visibleActor(speaker, viewer, key.recipient != null);
        return visible != null && (!limits.sight || viewer == visible || viewer.hasLineOfSight(visible));
    }
    private static Entity visibleActor(Entity speaker, Player viewer, boolean recipientScoped) {
        if (viewer.canSee(speaker)) return speaker;
        if (!recipientScoped || speaker instanceof Player) return null;
        var voice = Bukkit.getPluginManager().getPlugin("QiandengVoice");
        if (voice == null || !voice.isEnabled()) return null;
        try {
            Object projection = voice.getClass().getMethod("folkwaysAvatarForViewer", UUID.class, Player.class)
                    .invoke(voice, speaker.getUniqueId(), viewer);
            if (projection instanceof Player avatar && avatar.isValid() && !avatar.isInvisible()
                    && avatar.getWorld() == speaker.getWorld() && viewer.canSee(avatar)
                    && avatar.getLocation().distanceSquared(speaker.getLocation()) <= 4) return avatar;
        } catch (ReflectiveOperationException | LinkageError | RuntimeException unavailable) {
            return null;
        }
        return null;
    }
    private void hide(Bubble bubble, UUID id) {
        Player viewer = Bukkit.getPlayer(id); if (viewer != null) viewer.hideEntity(plugin, bubble.entity);
        bubble.shown.remove(id);
    }
    private void failed(Key id, RuntimeException e) {
        errors++; remove(id);
        if (errors <= 3) plugin.getLogger().warning("Text bubble stopped: " + e.getClass().getSimpleName());
    }
    private void remove(Key id) { Bubble bubble = active.remove(id); if (bubble != null) { bubble.entity.remove(); bedrockCaptions.remove(bubble.entity.getEntityId()); } }
    private void forget(UUID id) {
        sessions.remove(id);
        bedrockViewers.remove(id);
        synchronized (pending) { pending.keySet().removeIf(key -> key.speaker.equals(id) || id.equals(key.recipient)); }
        for (Key key : new ArrayList<>(active.keySet())) if (key.speaker.equals(id) || id.equals(key.recipient)) remove(key);
    }
    private void clear() { synchronized (pending) { pending.clear(); } for (Key id : new ArrayList<>(active.keySet())) remove(id); }
    void stop() { npcBridge.stop(); if (task != null) task.cancel(); clear(); sessions.clear(); bedrockViewers.clear(); bedrockCaptions.clear();
        if (bedrockPalette != null) ProtocolLibrary.getProtocolManager().removePacketListener(bedrockPalette); }
    @EventHandler public void join(PlayerJoinEvent e) { refresh(e.getPlayer()); }
    @EventHandler public void quit(PlayerQuitEvent e) { forget(e.getPlayer().getUniqueId()); }
    @EventHandler public void world(PlayerChangedWorldEvent e) { forget(e.getPlayer().getUniqueId()); refresh(e.getPlayer()); }
    @EventHandler(priority=EventPriority.MONITOR,ignoreCancelled=true)
    public void mode(PlayerGameModeChangeEvent e) { forget(e.getPlayer().getUniqueId()); }
    @EventHandler public void death(PlayerDeathEvent e) { forget(e.getEntity().getUniqueId()); }
    void say(Player player, String text) {
        String clean = clean(text, 160);
        if (clean.isEmpty() || clean.startsWith("/")) {
            player.sendMessage("§c请输入公开发言正文：/mycli say 大家好。私聊请用 /msg <玩家> <话>，私聊不会显示气泡。"); return;
        }
        player.chat(clean); // Same chat event, cancellation, recipient policy and NPC input handlers as normal chat.
    }
    void audit(CommandSender sender) {
        JsonObject o = new JsonObject(); o.addProperty("schemaVersion",1); o.addProperty("enabled",limits.enabled);
        o.addProperty("viewDistance",limits.range); o.addProperty("durationSeconds",limits.seconds);
        o.addProperty("maxActive",limits.active); o.addProperty("maxPending",limits.pending); o.addProperty("active",active.size());
        synchronized (pending) { o.addProperty("pending",pending.size()); }
        o.addProperty("admitted",admitted); o.addProperty("replaced",replaced); o.addProperty("expired",expired);
        o.addProperty("throttled",rejected.get()); o.addProperty("errors",errors); o.addProperty("frames",frames);
        o.addProperty("peakFrameMicros",peakMicros); o.addProperty("publicChatOnly",false); o.addProperty("clientModRequired",false);
        o.addProperty("playerPublicChatOnly",true); o.addProperty("npcEnabled",limits.npcs);
        o.addProperty("npcAudience","recipient-and-current-attached-eye");
        o.addProperty("npcActive",active.keySet().stream().filter(key -> key.recipient != null).count());
        o.addProperty("npcSpeakHook",npcBridge.ready());
        o.addProperty("backgroundColor",String.format("#%06x",limits.palette.background));
        o.addProperty("backgroundOpacity",limits.palette.opacity); o.addProperty("textShadow",false);
        o.addProperty("playerTextColor",String.format("#%06x",limits.palette.player));
        o.addProperty("npcTextColor",String.format("#%06x",limits.palette.npc));
        o.addProperty("bedrockAppearance","native-label-bright-text; background-unavailable");
        sender.sendMessage("MC_BUBBLES " + o);
    }
    void admin(CommandSender sender, String[] args) {
        if (args.length == 3 && args[2].equalsIgnoreCase("reload")) {
            sender.sendMessage("MC_BUBBLES_RELOAD status=" + (reload() ? "success" : "rejected")
                    + " next=编辑text-bubbles.yml后再次reload；失败保留上一份配置"); return;
        }
        if (args.length == 3 && args[2].equalsIgnoreCase("audit")) { audit(sender); return; }
        sender.sendMessage("mycli admin bubbles audit|reload；仅控制台维护，玩家用 /mycli bubbles 查看。");
    }
}
