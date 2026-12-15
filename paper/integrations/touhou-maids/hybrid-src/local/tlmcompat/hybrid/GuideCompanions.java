package local.tlmcompat.hybrid;

import com.github.tartaricacid.touhoulittlemaid.entity.passive.EntityMaid;
import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import local.qdj.maids.brain.MaidAgentsMod;
import local.qdj.maids.brain.ResidentBodyAccess;
import local.tlmcompat.core.CompatibilityException;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.event.ClickEvent;
import net.kyori.adventure.text.format.NamedTextColor;
import org.bukkit.Bukkit;
import org.bukkit.Chunk;
import org.bukkit.GameMode;
import org.bukkit.Location;
import org.bukkit.NamespacedKey;
import org.bukkit.craftbukkit.CraftWorld;
import org.bukkit.event.entity.CreatureSpawnEvent;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.player.PlayerChangedWorldEvent;
import org.bukkit.event.player.PlayerJoinEvent;
import org.bukkit.event.player.PlayerQuitEvent;
import io.papermc.paper.event.player.PlayerTrackEntityEvent;
import org.bukkit.event.player.PlayerTeleportEvent;

/** A self-service owner index. One reservation always names one original native entity. */
final class GuideCompanions implements Listener {
    private static final String MARKER = "qiandengji_player_guide";
    private static final String PARKED = "qiandengji_companion_offline";
    private static final String DEFAULT_SUFFIX = "的伙伴";
    // Large same-world moves may come from a vehicle without a player teleport event.
    private static final int TRAVEL_DISTANCE = 64;
    private static final long RECALL_HINT_MILLIS = 120_000;
    private static final int MAX_CHUNK_COORDINATE = 1_875_000;
    private record OwnerPresence(Player player, Location location) {}
    private record RecallSource(NamespacedKey dimension, int chunkX, int chunkZ) {
        static RecallSource read(JsonObject row) {
            if (!row.has("lastKnownSource")) return null;
            try {
                var source = row.getAsJsonObject("lastKnownSource");
                var dimension = NamespacedKey.fromString(source.get("dimension").getAsString());
                int x = source.get("chunkX").getAsBigDecimal().intValueExact();
                int z = source.get("chunkZ").getAsBigDecimal().intValueExact();
                return dimension == null || Math.abs((long) x) > MAX_CHUNK_COORDINATE
                    || Math.abs((long) z) > MAX_CHUNK_COORDINATE ? null : new RecallSource(dimension, x, z);
            } catch (RuntimeException invalidOptionalSource) {
                return null;
            }
        }

        JsonObject json() {
            var value = new JsonObject();
            value.addProperty("dimension", dimension.toString());
            value.addProperty("chunkX", chunkX);
            value.addProperty("chunkZ", chunkZ);
            return value;
        }

        Location location() {
            var world = Bukkit.getWorld(dimension);
            return world == null ? null : new Location(world, chunkX << 4, 0, chunkZ << 4);
        }
    }
    private record Guide(UUID owner, UUID body, String name, boolean confirmed, long revision, boolean retained) {
        Guide confirm() { return new Guide(owner, body, name, true, revision, retained); }
        JsonObject json() {
            var row = new JsonObject();
            row.addProperty("ownerId", owner.toString());
            row.addProperty("maidId", body.toString());
            row.addProperty("name", name);
            row.addProperty("confirmed", confirmed);
            row.addProperty("profileRevision", revision);
            if (retained) row.addProperty("retainedBody", true);
            return row;
        }
    }

    private final HybridMaidPlugin plugin;
    private final Path file;
    private final Map<UUID,Guide> owners = new LinkedHashMap<>();
    private final Map<UUID,Guide> bodies = new LinkedHashMap<>();
    private final Map<UUID,OwnerPresence> presences = new LinkedHashMap<>();
    private final Map<UUID,RecallSource> sourceHints = new LinkedHashMap<>();
    private final Map<UUID,Player> returning = new LinkedHashMap<>();
    private final Map<UUID,Long> recallHintTimes = new LinkedHashMap<>();
    private boolean available;
    private boolean sourceHintsDirty;

    GuideCompanions(HybridMaidPlugin plugin) {
        this.plugin=plugin;
        file=plugin.getDataFolder().toPath().resolve("guide-companions.json");
        try {
            if (Files.exists(file)) {
                if (Files.size(file)>4*1024*1024) throw new IllegalStateException("guide_registry_size");
                var saved=JsonParser.parseString(Files.readString(file)).getAsJsonObject();
                if (saved.get("schema").getAsInt()!=1) throw new IllegalStateException("guide_registry_schema");
                for (var item:saved.getAsJsonArray("guides")) {
                    var row=item.getAsJsonObject();
                    var guide=new Guide(MaidBodyControl.uuid(row,"ownerId"),MaidBodyControl.uuid(row,"maidId"),
                        name(row.get("name").getAsString()),row.get("confirmed").getAsBoolean(),
                        row.has("profileRevision")?row.get("profileRevision").getAsLong():0,
                        row.has("retainedBody")&&row.get("retainedBody").getAsBoolean());
                    if (owners.containsKey(guide.owner)||bodies.containsKey(guide.body)||guide.owner.equals(guide.body))
                        throw new IllegalStateException("guide_registry_identity");
                    remember(guide);
                    var source = RecallSource.read(row);
                    if (guide.confirmed && source != null) sourceHints.put(guide.body, source);
                    plugin.registerUnifiedBody(guide.body);
                }
            }
            available=true;
            Bukkit.getPluginManager().registerEvents(this,plugin);
            Bukkit.getScheduler().runTaskTimer(plugin,this::register,20,100);
        } catch (Exception invalid) {
            plugin.getLogger().warning("Player guides paused; guide-companions.json could not be verified");
        }
    }

    private static String name(String value) {
        String trimmed=value.strip();
        if (trimmed.isEmpty()||trimmed.codePointCount(0,trimmed.length())>24
            ||trimmed.codePoints().anyMatch(c->Character.isISOControl(c)||Character.getType(c)==Character.FORMAT||c==0xA7))
            throw new CompatibilityException("bad_name","名字须为 1 到 24 个普通字符。");
        return trimmed;
    }

    private void remember(Guide guide) {
        Guide previous = owners.put(guide.owner,guide);
        if (previous != null && !previous.body.equals(guide.body)) {
            bodies.remove(previous.body, previous);
            sourceHints.remove(previous.body);
        }
        bodies.put(guide.body,guide);
    }

    private void put(Guide guide) throws Exception {
        writeRegistry(guide);
        remember(guide);
    }

    private JsonObject savedRow(Guide guide) {
        var row = guide.json();
        var source = sourceHints.get(guide.body);
        if (guide.confirmed && source != null) row.add("lastKnownSource", source.json());
        return row;
    }

    private void writeRegistry(Guide replacement) throws Exception {
        var saved=new JsonObject();
        var rows=new JsonArray();
        for (var old:owners.values())
            if (replacement == null || !old.owner.equals(replacement.owner)) rows.add(savedRow(old));
        if (replacement != null) rows.add(savedRow(replacement));
        saved.addProperty("schema",1);
        saved.add("guides",rows);
        var temp=Files.createTempFile(file.getParent(),"guide-index-",".tmp");
        try {
            Files.writeString(temp,saved.toString());
            try(var channel=java.nio.channels.FileChannel.open(temp,java.nio.file.StandardOpenOption.WRITE)){channel.force(true);}
            Files.move(temp,file,StandardCopyOption.ATOMIC_MOVE,StandardCopyOption.REPLACE_EXISTING);
            sourceHintsDirty = false;
        } finally {
            Files.deleteIfExists(temp);
        }
    }

    private void recordSource(Guide guide, EntityMaid maid) {
        if (!guide.confirmed) return;
        var at = maid.getBukkitEntity().getLocation();
        var source = new RecallSource(at.getWorld().getKey(), at.getBlockX() >> 4, at.getBlockZ() >> 4);
        if (!source.equals(sourceHints.put(guide.body, source))) sourceHintsDirty = true;
    }

    private void saveSourceHints() {
        if (!sourceHintsDirty) return;
        try {
            writeRegistry(null);
        } catch (Exception error) {
            plugin.getLogger().warning("Cannot save original guide source hints: " + error.getClass().getSimpleName());
        }
    }

    boolean ready() { return available&&MaidAgentsMod.guideRegistrationReady(); }
    boolean known(UUID id) { return bodies.containsKey(id); }
    boolean retained(UUID id) { var guide=bodies.get(id);return guide!=null&&guide.retained; }
    UUID reservedBody(UUID owner) { var guide=owners.get(owner);return guide==null?null:guide.body; }
    boolean indexAvailable() { return available; }
    private boolean canonical(Guide guide) {
        return !plugin.singlePlayerPartner() || guide.body.equals(plugin.primaryPartner(guide.owner));
    }
    UUID owner(UUID id) {
        var guide=bodies.get(id);
        return available&&guide!=null&&guide.confirmed&&canonical(guide)?guide.owner:null;
    }
    boolean matches(EntityMaid maid) {
        return maid!=null&&maid.getOwnerUUID()!=null&&maid.getOwnerUUID().equals(owner(maid.getUUID()))
            &&maid.getOwnerUUID().toString().equals(maid.getPersistentData().getString(MARKER));
    }
    boolean confirmedPartner(Player actor, EntityMaid body) {
        var guide=owners.get(actor.getUniqueId());
        return available && guide!=null && guide.confirmed && guide.body.equals(body.getUUID())
                && guide.owner.equals(owner(guide.body)) && loaded(guide)==body;
    }
    private EntityMaid loaded(Guide guide) {
        var maid=HybridMaidPlugin.nativeMaid(Bukkit.getEntity(guide.body));
        if(maid==null||!maid.isAlive()||!guide.owner.equals(maid.getOwnerUUID())||!canonical(guide))return null;
        if(guide.retained&&plugin.singlePlayerPartner()&&plugin.registeredBodies(guide.owner).contains(guide.body))return maid;
        return guide.owner.toString().equals(maid.getPersistentData().getString(MARKER))?maid:null;
    }
    private void register() {
        if (!ready()) return;
        for (var actor:Bukkit.getOnlinePlayers()) {
            var guide=owners.get(actor.getUniqueId());
            if (guide!=null&&guide.confirmed&&canonical(guide)&&!plugin.explicitUnifiedBody(guide.body)) {
                MaidAgentsMod.registerPlayerGuide(guide.body,guide.owner,guide.name);
                if (!allowed(actor)) continue;
                var location = actor.getLocation();
                var previous = presences.put(guide.owner, new OwnerPresence(actor, location));
                var maid = loaded(guide);
                if (maid != null) recordSource(guide, maid);
                if (previous == null || previous.player != actor || separated(previous.location, location)) catchUp(actor, guide);
            }
        }
        saveSourceHints();
    }

    private static boolean separated(Location from, Location to) {
        return !from.getWorld().equals(to.getWorld()) || from.distanceSquared(to) >= TRAVEL_DISTANCE * TRAVEL_DISTANCE;
    }

    private boolean current(Player actor, Guide guide) {
        var binding = owners.get(guide.owner);
        return Bukkit.getPlayer(guide.owner) == actor && allowed(actor) && binding != null && binding.confirmed
            && binding.body.equals(guide.body) && canonical(binding) && !plugin.explicitUnifiedBody(guide.body);
    }

    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void beforeWorldTravel(PlayerTeleportEvent event) {
        Location destination = event.getTo();
        if (destination == null || event.getFrom().getWorld().equals(destination.getWorld())) return;
        Player actor = event.getPlayer();
        var guide = owners.get(actor.getUniqueId());
        if (guide == null || !current(actor, guide)) return;
        var maid = loaded(guide);
        if (maid != null && maid.getBukkitEntity().getWorld().equals(event.getFrom().getWorld())) {
            recordSource(guide, maid);
        }
    }

    @EventHandler(priority = EventPriority.MONITOR)
    public void afterWorldTravel(PlayerChangedWorldEvent event) {
        Player actor = event.getPlayer();
        var guide = owners.get(actor.getUniqueId());
        if (guide == null || !current(actor, guide)) return;
        var world = actor.getWorld();
        Bukkit.getScheduler().runTaskLater(plugin, () -> {
            if (!actor.getWorld().equals(world) || !current(actor, guide)) return;
            presences.put(guide.owner, new OwnerPresence(actor, actor.getLocation()));
            catchUp(actor, guide);
        }, 2);
    }

    private void catchUp(Player actor, Guide guide) {
        if (!current(actor, guide) || returning.containsKey(guide.owner) || plugin.guideRecallPending(guide.body)) return;
        var maid = loaded(guide);
        if (maid != null) {
            finishTravel(actor, guide, maid);
            return;
        }
        returning.put(guide.owner, actor);
        loadTravelSource(actor, guide, sourceHints.get(guide.body));
    }

    private void loadTravelSource(Player actor, Guide guide, RecallSource preferred) {
        var tickets = new ArrayList<Chunk>();
        try {
            if (preferred == null) {
                plugin.holdRecallSource(guide.owner, guide.body, tickets);
            } else {
                var ticket = NativeMaidLocation.loadExisting(preferred.location(), plugin);
                if (ticket != null) tickets.add(ticket);
            }
            if (tickets.isEmpty()) {
                travelSourceLoaded(actor, guide, preferred, tickets);
                return;
            }
            NativeMaidLocation.whenTracked(plugin, List.of(guide.body), () -> current(actor, guide),
                () -> travelSourceLoaded(actor, guide, preferred, tickets));
        } catch (RuntimeException error) {
            returning.remove(guide.owner, actor);
            plugin.releaseRecallTickets(tickets);
            plugin.getLogger().warning("Cannot load original guide for travel: " + error.getClass().getSimpleName());
            if (current(actor, guide)) suggestRecall(actor);
        }
    }

    private void travelSourceLoaded(Player actor, Guide guide, RecallSource preferred, List<Chunk> tickets) {
        boolean tryNative = false;
        try {
            if (!current(actor, guide)) return;
            var maid = loaded(guide);
            tryNative = maid == null && preferred != null && Bukkit.getEntity(guide.body) == null;
            if (!tryNative) finishTravel(actor, guide, maid);
        } finally {
            plugin.releaseRecallTickets(tickets);
            if (!tryNative) returning.remove(guide.owner, actor);
        }
        if (tryNative) loadTravelSource(actor, guide, null);
    }

    private void finishTravel(Player actor, Guide guide, EntityMaid maid) {
        if (plugin.guideRecallPending(guide.body)) return;
        if (maid == null) {
            suggestRecall(actor);
            return;
        }
        resume(maid);
        if (!separated(maid.getBukkitEntity().getLocation(), actor.getLocation())) return;
        if (!plugin.guideCanFollowTravel(maid) || !plugin.recoverGuideTravel(maid, actor)) suggestRecall(actor);
        else {
            var arrived = loaded(guide);
            if (arrived != null) recordSource(guide, arrived);
        }
    }

    private void suggestRecall(Player actor) {
        var owner = actor.getUniqueId();
        var now = System.currentTimeMillis();
        if (now - recallHintTimes.getOrDefault(owner, 0L) < RECALL_HINT_MILLIS) return;
        recallHintTimes.put(owner, now);
        actor.sendMessage(Component.text("[伙伴] 尚未确认原伙伴到达。请站到平地后 ", NamedTextColor.YELLOW)
            .append(Component.text("[召回伙伴]", NamedTextColor.AQUA).clickEvent(ClickEvent.runCommand("/qdcompanion guide recall"))));
    }

    void seen(EntityMaid maid) throws Exception {
        var guide=bodies.get(maid.getUUID());
        if (!ready()||guide==null||loaded(guide)!=maid) return;
        if (guide.retained&&plugin.singlePlayerPartner())
            maid.getPersistentData().putString(MARKER,guide.owner.toString());
        if(!plugin.explicitUnifiedBody(guide.body))MaidAgentsMod.registerPlayerGuide(guide.body,guide.owner,guide.name);
        if (guide.confirmed) {
            recordSource(guide, maid);
            if(Bukkit.getPlayer(guide.owner)==null){if(!guide.retained)park(maid);} else resume(maid);
            return;
        }
        ResidentBodyAccess.save(guide.body);
        put(guide.confirm());
    }

    JsonObject status(Player actor, boolean enabled) {
        var out=new JsonObject();
        out.addProperty("enabled",enabled&&ready()&&allowed(actor));
        var guide=owners.get(actor.getUniqueId());
        if (guide==null) return out;
        out.add("guide",guide.json());
        var maid=loaded(guide);
        out.addProperty("loaded",maid!=null);
        if (maid!=null) {
            out.getAsJsonObject("guide").addProperty("name",maid.getName().getString());
            out.addProperty("soundPackId",maid.getSoundPackId());
            var entity=maid.getBukkitEntity();
            var at=entity.getLocation();
            var presence=new JsonObject();
            presence.addProperty("observedAtMs",System.currentTimeMillis());
            presence.addProperty("world",at.getWorld().getKey().toString());
            presence.addProperty("x",rounded(at.getX()));
            presence.addProperty("y",rounded(at.getY()));
            presence.addProperty("z",rounded(at.getZ()));
            var ownerAt=actor.getLocation();
            if(ownerAt.getWorld().equals(at.getWorld()))presence.addProperty("distance",rounded(ownerAt.distance(at)));
            presence.addProperty("trackedByOwner",entity.getTrackedBy().contains(actor));
            out.add("presence",presence);
            if (guide.confirmed&&ready()) {
                try { out.add("rpg",JsonParser.parseString(ResidentBodyAccess.rpg(guide.body))); }
                catch (RuntimeException loading) { /* The body or profile may still be starting. */ }
            }
        }
        return out;
    }

    private static double rounded(double value){return Math.round(value*100.0)/100.0;}

    JsonArray online() {
        var rows=new JsonArray();
        if (!ready()) return rows;
        for (var actor:Bukkit.getOnlinePlayers()) {
            var guide=owners.get(actor.getUniqueId());
            if (guide!=null&&guide.confirmed&&allowed(actor)&&canonical(guide)) {
                var row=guide.json();
                var maid=loaded(guide);
                row.addProperty("loaded",maid!=null);
                row.addProperty("active",plugin.nativeControlled(guide.body));
                if(maid!=null){
                    row.addProperty("name",maid.getName().getString());
                    row.addProperty("soundPackId",maid.getSoundPackId());
                    try{
                        var rpg=JsonParser.parseString(ResidentBodyAccess.rpg(guide.body)).getAsJsonObject();
                        if(rpg.get("available").getAsBoolean()){
                            row.add("level",rpg.get("level"));
                            if(!rpg.get("className").getAsString().isBlank())row.add("profession",rpg.get("className"));
                        }
                    }catch(RuntimeException unavailable){/* Leave profile facts absent until the real profile is loaded. */}
                }
                rows.add(row);
            }
        }
        return rows;
    }

    void retainOriginal(UUID owner, EntityMaid kept, UUID oldBody) throws Exception {
        Guide old=owners.get(owner);
        if(!plugin.singlePlayerPartner()||old==null||!old.confirmed||!old.body.equals(oldBody)
                ||!owner.equals(kept.getOwnerUUID())||bodies.containsKey(kept.getUUID()))
            throw new CompatibilityException("merge_identity_conflict","原伙伴身份或旧罗盘绑定已变。");
        String label=kept.getName().getString();
        if(label.startsWith("model.")||label.codePointCount(0,label.length())>24)label="原伙伴";
        Guide next=new Guide(owner,kept.getUUID(),name(label),true,old.revision+1,true);
        put(next);
        kept.getPersistentData().putString(MARKER,owner.toString());
        plugin.registerUnifiedBody(kept.getUUID());
    }

    private static boolean allowed(Player actor) {
        return actor.isOnline()&&!actor.isDead()
            && (actor.getGameMode()==GameMode.SURVIVAL||actor.getGameMode()==GameMode.ADVENTURE);
    }

    JsonObject claim(Player actor) throws Exception {
        requirePlayer(actor);
        UUID owner = actor.getUniqueId();
        var guide=owners.get(owner);
        if (guide!=null) {
            if(!canonical(guide))throw new CompatibilityException("partner_identity_conflict","旧绑定尚未整理，不能另领伙伴。");
            return status(actor,true);
        }
        if(plugin.singlePlayerPartner()) {
            var existing = plugin.registeredBodies(owner);
            UUID primary=plugin.primaryPartner(owner);
            if(primary!=null) {
                var original=HybridMaidPlugin.nativeMaid(Bukkit.getEntity(primary));
                if(original==null||!original.isAlive()||!owner.equals(original.getOwnerUUID()))
                    throw new CompatibilityException("original_partner_unloaded","已有原伙伴，暂不另召。请先回到她所在区块。");
                String label=original.getName().getString();
                if(label.startsWith("model.")||label.codePointCount(0,label.length())>24)label="原伙伴";
                guide=new Guide(owner,primary,name(label),true,0,true);
                put(guide);
                plugin.registerUnifiedBody(primary);
                seen(original);
                return status(actor,true);
            }
            if(!existing.isEmpty())throw new CompatibilityException("partner_identity_conflict","有多条旧伙伴记录，需先确定保留哪一位；不会再召唤一位。");
        }
        var location=NativeMaidOwnerTravel.safe(actor.getLocation());
        if (location==null) throw new CompatibilityException("unsafe_spawn","请站到开阔的实心地面再领取伙伴。");
        String playerName=actor.getName();
        int last=playerName.offsetByCodePoints(0,Math.min(24-DEFAULT_SUFFIX.length(),playerName.codePointCount(0,playerName.length())));
        guide=new Guide(owner,UUID.randomUUID(),name(playerName.substring(0,last)+DEFAULT_SUFFIX),false,0,false);
        put(guide); // Reserve before spawning; an unknown outcome can only recover this UUID.
        plugin.registerUnifiedBody(guide.body);
        var world=((CraftWorld)location.getWorld()).getHandle();
        var maid=new EntityMaid(world);
        maid.setUUID(guide.body);
        maid.setOwnerUUID(guide.owner);
        maid.setTame(true,false);
        maid.setPersistenceRequired();
        maid.getPersistentData().putString(MARKER,guide.owner.toString());
        maid.setCustomName(net.minecraft.network.chat.Component.literal(guide.name));
        maid.setCustomNameVisible(true);
        maid.moveTo(location.getX(),location.getY(),location.getZ(),actor.getLocation().getYaw(),0);
        NativeMaidKit.initialize(maid);
        if (!world.addFreshEntity(maid,CreatureSpawnEvent.SpawnReason.CUSTOM))
            throw new CompatibilityException("spawn_unconfirmed","服务器尚未确认伙伴入世。请保留这笔领取记录联系服主。");
        plugin.bindGuide(maid);
        seen(maid);
        return status(actor,true);
    }

    EntityMaid requireBody(Player actor) {
        requirePlayer(actor);
        var guide=owners.get(actor.getUniqueId());
        var maid=guide==null||!guide.confirmed?null:loaded(guide);
        if (maid==null) throw new CompatibilityException("guide_unavailable","原伙伴暂不可用。请稍候或回到上次相见处。");
        return maid;
    }
    UUID requireId(Player actor) {
        requirePlayer(actor);
        var guide=owners.get(actor.getUniqueId());
        if(guide==null||!guide.confirmed||!canonical(guide))throw new CompatibilityException("guide_unavailable","请先领取并确认原伙伴。");
        return guide.body;
    }

    void rename(Player actor,String value) throws Exception {
        var maid=requireBody(actor);
        String next=name(value);
        var old=bodies.get(maid.getUUID());
        put(new Guide(old.owner,old.body,next,true,old.revision,old.retained));
        maid.setCustomName(net.minecraft.network.chat.Component.literal(next));
    }

    boolean applyWebsiteProfile(UUID owner,UUID id,long revision,String value)throws Exception {
        var old=owners.get(owner);
        if(old==null||!old.confirmed||!old.body.equals(id)||!canonical(old)||revision<old.revision)return false;
        var actor=Bukkit.getPlayer(owner);
        var maid=loaded(old);
        if(actor==null||!allowed(actor)||maid==null)return false;
        String next=name(value);
        if(revision==old.revision)return old.name.equals(next);
        put(new Guide(owner,id,next,true,revision,old.retained));
        maid.setCustomName(net.minecraft.network.chat.Component.literal(next));
        return true;
    }

    @EventHandler public void quit(PlayerQuitEvent event){
        presences.remove(event.getPlayer().getUniqueId());
        recallHintTimes.remove(event.getPlayer().getUniqueId());
        returning.remove(event.getPlayer().getUniqueId(), event.getPlayer());
        var guide=owners.get(event.getPlayer().getUniqueId());
        var maid=guide==null?null:loaded(guide);
        if(guide!=null&&canonical(guide)&&!plugin.explicitUnifiedBody(guide.body))plugin.nativeTakeover(event.getPlayer(),guide.body);
        if(maid!=null) {
            recordSource(guide, maid);
            if(!guide.retained)park(maid);
        }
        saveSourceHints();
    }
    @EventHandler public void join(PlayerJoinEvent event){
        var actor=event.getPlayer();
        var guide=owners.get(actor.getUniqueId());
        var maid=guide==null?null:loaded(guide);
        if(maid!=null)resume(maid);
        for(var entity:actor.getNearbyEntities(64,64,64)){
            var other=HybridMaidPlugin.nativeMaid(entity);
            if(other!=null&&known(other.getUUID())&&other.getPersistentData().contains(PARKED))actor.hideEntity(plugin,entity);
        }
    }
    @EventHandler(priority = org.bukkit.event.EventPriority.HIGHEST, ignoreCancelled = true)
    public void trackGuide(PlayerTrackEntityEvent event) {
        var guide = bodies.get(event.getEntity().getUniqueId());
        if (guide == null || guide.retained || !guide.confirmed || !canonical(guide)) return;
        var maid = HybridMaidPlugin.nativeMaid(event.getEntity());
        if (maid != null && guide.owner.equals(maid.getOwnerUUID())
                && (Bukkit.getPlayer(guide.owner) == null || maid.getPersistentData().contains(PARKED))) {
            event.setCancelled(true);
        }
    }
    private void park(EntityMaid maid){
        var data=maid.getPersistentData();
        if(!data.contains(PARKED)){
            var flags=new net.minecraft.nbt.CompoundTag();
            flags.putBoolean("noAi",maid.isNoAi());flags.putBoolean("invisible",maid.isInvisible());
            flags.putBoolean("invulnerable",maid.isInvulnerable());flags.putBoolean("silent",maid.isSilent());
            data.put(PARKED,flags);
        }
        var flags = data.getCompound(PARKED);
        if (!flags.contains("customNameVisible")) {
            flags.putBoolean("customNameVisible", maid.isCustomNameVisible());
            data.put(PARKED, flags);
        }
        maid.setCustomNameVisible(false);
        maid.getNavigation().stop();maid.setTarget(null);
        maid.setNoAi(true);maid.setInvisible(true);maid.setInvulnerable(true);maid.setSilent(true);
        for(var viewer:Bukkit.getOnlinePlayers())viewer.hideEntity(plugin,maid.getBukkitEntity());
    }
    private void resume(EntityMaid maid){
        var data=maid.getPersistentData();
        if(!data.contains(PARKED))return;
        var flags=data.getCompound(PARKED);
        maid.setNoAi(flags.getBoolean("noAi"));maid.setInvisible(flags.getBoolean("invisible"));
        maid.setInvulnerable(flags.getBoolean("invulnerable"));maid.setSilent(flags.getBoolean("silent"));
        if (flags.contains("customNameVisible")) maid.setCustomNameVisible(flags.getBoolean("customNameVisible"));
        data.remove(PARKED);
        for(var viewer:Bukkit.getOnlinePlayers())viewer.showEntity(plugin,maid.getBukkitEntity());
    }

    private void requirePlayer(Player actor) {
        if (!ready()||!allowed(actor)) throw new CompatibilityException("guide_disabled","伙伴暂不可领取或管理。");
    }
}
