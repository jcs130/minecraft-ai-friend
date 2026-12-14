package dev.god.godvoice;

import com.google.gson.*;
import io.papermc.paper.event.player.AsyncChatEvent;
import java.nio.file.*;
import java.util.*;
import java.util.function.Function;
import net.kyori.adventure.text.serializer.plain.PlainTextComponentSerializer;
import org.bukkit.*;
import org.bukkit.entity.*;
import org.bukkit.event.*;
import org.bukkit.event.player.AsyncPlayerChatEvent;
import org.bukkit.event.player.PlayerInteractAtEntityEvent;
import org.bukkit.event.player.PlayerInteractEntityEvent;
import org.bukkit.inventory.EquipmentSlot;
import org.bukkit.persistence.PersistentDataType;
import org.bukkit.plugin.Plugin;

/** Scoped text/ASR input for registered NPCs. No model, controller or new player connection. */
final class NpcConversations implements Listener {
    private final PaperVoicePlugin plugin;
    private volatile Map<UUID,NpcDialoguePolicy.Profile> profiles;
    private final Map<UUID,ResidentDialogueRoster.Role> roles;
    // The native speech adapter renews every five game ticks, including during silence.
    static final long BINDING_NANOS = java.util.concurrent.TimeUnit.SECONDS.toNanos(5);
    record Binding(Entity entity,Function<String,Boolean> input,long renewedAt,UUID generation){
        Binding(Entity entity,Function<String,Boolean> input,long renewedAt){
            this(entity,input,renewedAt,UUID.randomUUID());
        }
        boolean current(Entity original,long now){return original==entity && now-renewedAt < BINDING_NANOS;}
    }
    private record Generation(Entity entity,UUID world,UUID session){}
    record VillagerTurn(Entity body, Player speaker, UUID world, UUID generation, long expiresAt, boolean direct){
        boolean current(Entity entity,Player player,UUID dimension,UUID binding,long now){
            return body==entity&&speaker==player&&world.equals(dimension)&&generation.equals(binding)&&now<=expiresAt;
        }
    }
    private static final NamespacedKey VILLAGER_ID=Objects.requireNonNull(NamespacedKey.fromString("qiandeng-villager-quests:resident-id"));
    private record TurnKey(UUID body,String event) {}
    private final Map<TurnKey,VillagerTurn> villagerTurns=new LinkedHashMap<>();
    private final Map<UUID,Binding> hosted=new HashMap<>();
    private final Map<UUID,Generation> generations=new HashMap<>();
    private final NpcDialoguePolicy.Seen delivered=new NpcDialoguePolicy.Seen();
    private record PendingInput(Entity source,Entity recipient,NpcDialoguePolicy.Profile profile,UUID world,
                                String event,String text,String channel,long occurredAt,long expiresAt,VoiceCaptions.Segment segment) {}
    private final Map<String,PendingInput> pendingInputs=new LinkedHashMap<>();
    private final Map<String,Long> recentChatRoutes=new LinkedHashMap<>();
    private final Map<String,Long> recentResidentLocalRoutes=new LinkedHashMap<>();
    private final Map<UUID,long[]> inputCounts=new HashMap<>(); // accepted, expired, uncertain; no transcript in diagnostics
    private final Map<UUID,String> lastInputState=new HashMap<>();
    private final Map<UUID,Long> lastInputAt=new HashMap<>();
    private int modernChatEvents,legacyChatEvents,routedChatEvents,rejectedChatEvents,addressedVillagerRoutes,
            dialogueEligibilityRejections,dialogueDeliveryAttempts,inboxBindingRejections;
    private static final Set<String> CLOSINGS=Set.of("好","好的","嗯","嗯嗯","收到","明白了","知道了","谢谢","谢谢你","辛苦了","再见","拜拜","回头聊");
    private long lastWarning;
    private boolean essentialsLocalActive;
    NpcConversations(PaperVoicePlugin plugin,Path file)throws Exception {
        this.plugin=plugin;
        ResidentDialogueRoster.Loaded identity;
        try { identity=ResidentDialogueRoster.read(file.getParent(),file); }
        catch(java.io.IOException | RuntimeException invalid) {
            plugin.getLogger().warning("Canonical resident roster invalid; resident dialogue unavailable");
            var prior=Files.isRegularFile(file) ? NpcDialoguePolicy.profiles(ResidentDialogueRoster.json(file)) : Map.<UUID,NpcDialoguePolicy.Profile>of();
            identity=new ResidentDialogueRoster.Loaded(Map.of(),prior);
        }
        roles=identity.roles();
        Map<UUID,NpcDialoguePolicy.Profile> configured=identity.profiles();
        profiles=configured;
        if(!configured.isEmpty()){
            Path names=file.resolveSibling("resident-names");
            Bukkit.getScheduler().runTaskTimerAsynchronously(plugin,()->profiles=NpcDialoguePolicy.residentNames(configured,names),1,100);
        }
        Bukkit.getPluginManager().registerEvents(this,plugin);
        if (!roles.isEmpty() || configured.values().stream().anyMatch(NpcDialoguePolicy.Profile::avatarResident)) registerResidentLocalChat();
        Bukkit.getScheduler().runTaskTimer(plugin,this::drainInputs,1,5);
    }
    boolean configured(UUID id){return profiles.containsKey(id);}
    boolean enabled(){return !profiles.isEmpty();}
    NpcDialoguePolicy.Profile profile(UUID id){return profiles.get(id);}
    Collection<NpcDialoguePolicy.Profile> profiles(){return profiles.values();}
    boolean residentLocalTextReady(){return essentialsLocalActive;}
    Map<UUID,ResidentDialogueRoster.Role> roles(){return roles;}
    boolean unified(UUID id){return roles.containsKey(id);}
    NpcDialoguePolicy.Profile find(String key) {
        try { return profiles.get(UUID.fromString(key)); }
        catch (IllegalArgumentException name) {
            var matches = profiles.values().stream().filter(profile -> profile.hasName(key)).toList();
            return matches.size() == 1 ? matches.getFirst() : null;
        }
    }
    static Entity visibleBody(Player viewer, Entity body, NpcDialoguePolicy.Profile profile) {
        if (profile != null && profile.avatarResident()) return FolkwaysAvatars.visibleFor(viewer, body);
        if (profile != null && "maid".equals(profile.kind())) return FolkwaysAvatars.visibleCompanionFor(viewer, body);
        return body != null && viewer.canSee(body) ? body : null;
    }
    private static boolean canAddressDirectly(Player viewer, Entity body, NpcDialoguePolicy.Profile profile) {
        return viewer.canSee(body) || visibleBody(viewer, body, profile) != null;
    }

    static boolean seesBody(Player viewer, Entity body, NpcDialoguePolicy.Profile profile) {
        Entity visible = visibleBody(viewer, body, profile);
        if (visible == null || !viewer.getWorld().equals(visible.getWorld())) return false;
        if (viewer.hasLineOfSight(visible)) return true;
        Location eye = viewer.getEyeLocation();
        double targetHeight = visible instanceof LivingEntity living ? Math.max(1.2, living.getEyeHeight()) : 1.5;
        double[][] eyeOffsets = {{0, 0, 0}, {.28, 0, 0}, {-.28, 0, 0}, {0, 0, .28}, {0, 0, -.28}};
        double[][] bodyOffsets = {
                {0, targetHeight + .28, 0}, {0, targetHeight, 0}, {0, Math.max(.7, targetHeight * .6), 0},
                {.28, targetHeight, 0}, {-.28, targetHeight, 0}, {0, targetHeight, .28}, {0, targetHeight, -.28}};
        for (double[] eo : eyeOffsets) {
            Location start = eye.clone().add(eo[0], eo[1], eo[2]);
            for (double[] bo : bodyOffsets) {
                Location dest = visible.getLocation().clone().add(bo[0], bo[1], bo[2]);
                org.bukkit.util.Vector delta = dest.toVector().subtract(start.toVector());
                double len = delta.length();
                if (len < .05) return true;
                org.bukkit.util.Vector dir = delta.multiply(1.0 / len);
                org.bukkit.util.RayTraceResult hit = viewer.getWorld().rayTraceBlocks(
                        start, dir, len, FluidCollisionMode.NEVER, true,
                        block -> !block.isPassable() && block.getType().isOccluding());
                if (hit == null) return true;
                if (eo[0] == 0 && eo[2] == 0 && bo[0] == 0 && bo[2] == 0 && len <= 6.5 && hit.getHitBlock() != null) {
                    org.bukkit.block.Block hitBlock = hit.getHitBlock();
                    if (hitBlock.getRelative(org.bukkit.block.BlockFace.UP).isPassable()
                            || hitBlock.getRelative(org.bukkit.block.BlockFace.DOWN).isPassable()) {
                        double passed = hit.getHitPosition().distance(start.toVector()) + 1.15;
                        if (passed >= len - .25) return true;
                        Location after = start.clone().add(dir.clone().multiply(passed));
                        org.bukkit.util.RayTraceResult next = viewer.getWorld().rayTraceBlocks(
                                after, dir, len - passed, FluidCollisionMode.NEVER, true,
                                block -> !block.isPassable() && block.getType().isOccluding());
                        if (next == null) return true;
                    }
                }
            }
        }
        return false;
    }
    boolean hears(Player player, Entity entity, NpcDialoguePolicy.Profile profile) {
        return entity != null && player.isOnline() && !player.isDead() && !player.isInvisible()
                && player.getGameMode() != GameMode.SPECTATOR && player.getWorld().equals(entity.getWorld())
                && visibleBody(player,entity,profile)!=null
                && NpcDialoguePolicy.nearby(player.getUniqueId(), entity.getUniqueId(), player.getWorld().getUID(),
                    entity.getWorld().getUID(), player.getLocation().distanceSquared(entity.getLocation()), profile.range());
    }
    Entity live(UUID id){
        var profile=profiles.get(id);if(profile==null)return null;
        var role=roles.get(id);
        Entity entity=Bukkit.getEntity(id);
        if (entity==null && role!=null && role.service() && profile.serviceCounter()==null
                && role.world()!=null && role.anchor()!=null) {
            entity = findServiceVillager(role, profile);
        }
        if(!(entity instanceof LivingEntity living)||living.isDead()||!living.isValid())return null;
        if (role!=null&&!role.inWorld(entity.getWorld().getKey().toString())) return null;
        if (profile.kind().equals("villager")) {
            if (!(entity instanceof Villager villager) || villager.isInvisible()) return null;
            if (role!=null && role.service() && profile.serviceCounter()==null) {
                var location=villager.getLocation();
                if (villager.getUniqueId().equals(role.body())) {
                    return role.anchor().nearby(location.getX(),location.getY(),location.getZ())?villager:null;
                }
                return role.anchor().at(location.getX(),location.getY(),location.getZ())?villager:null;
            }
            return profile.residentId().equals(villager.getPersistentDataContainer().get(VILLAGER_ID,PersistentDataType.STRING))
                    && liveVillager(profile,villager)?villager:null;
        }
        if(profile.folkways())return FolkwaysTurns.isFolkwaysBody(entity)?entity:null;
        try{
            Object handle=entity.getClass().getMethod("getHandle").invoke(entity);
            String type=handle.getClass().getName();
            if(profile.kind().equals("numen")){
                if(!type.equals("com.dwinovo.numen.hosted.api.entity.NumenPlayer")||!entity.getName().equals(profile.name()))return null;
                if(!profile.owner().equals(handle.getClass().getMethod("getOwnerUuid").invoke(handle)))return null;
            }else{
                if(!type.equals("com.github.tartaricacid.touhoulittlemaid.entity.passive.EntityMaid"))return null;
                if(!profile.owner().equals(handle.getClass().getMethod("getOwnerUUID").invoke(handle)))return null;
            }
            return entity;
        }catch(ReflectiveOperationException unavailable){return null;}
    }
    private boolean liveVillager(NpcDialoguePolicy.Profile profile,Villager villager){
        if(profile.serviceCounter()==null)return villager.hasAI();
        var provider=Bukkit.getPluginManager().getPlugin("AgentFriend");
        if(provider==null||!provider.isEnabled())return false;
        try{
            return Boolean.TRUE.equals(provider.getClass().getMethod("isManagedVoiceServiceBody",String.class,UUID.class)
                    .invoke(provider,profile.serviceCounter(),villager.getUniqueId()));
        }catch(ReflectiveOperationException unavailable){return false;}
    }
    JsonArray catalogue(){
        var rows=new JsonArray();for(var p:profiles.values()){
            var row=new JsonObject();row.addProperty("id",p.id().toString());
            if(p.owner()!=null)row.addProperty("ownerId",p.owner().toString());
            if(p.residentId()!=null)row.addProperty("residentId",p.residentId());
            row.addProperty("kind",p.kind());row.addProperty("name",p.name());row.addProperty("displayName",p.display());row.addProperty("voice",p.voice());row.addProperty("range",p.range());rows.add(row);
        }return rows;
    }
    boolean bind(UUID id,UUID owner,Function<String,Boolean> input){
        var p=profiles.get(id);Entity entity=live(id);
        if(p==null||!p.kind().equals("numen")||!p.owner().equals(owner)||entity==null||input==null)return false;
        // The adapter also ticks while its controller is starting. Require an actual inbox.
        try {
            var handle=entity.getClass().getMethod("getHandle").invoke(entity);
            var loops=handle.getClass().getClassLoader().loadClass("com.dwinovo.numen.hosted.api.brain.CompanionLoops");
            if(!((Optional<?>)loops.getMethod("get",UUID.class).invoke(null,id)).isPresent()){
                hosted.remove(id);return false;
            }
        } catch(ReflectiveOperationException unavailable){hosted.remove(id);return false;}
        hosted.put(id,new Binding(entity,input,System.nanoTime()));return true;
    }
    private static Villager findServiceVillager(ResidentDialogueRoster.Role role, NpcDialoguePolicy.Profile profile) {
        var key = NamespacedKey.fromString(role.world());
        var world = key == null ? null : Bukkit.getWorld(key);
        if (world == null) return null;
        var anchor = role.anchor();
        int chunkX = org.bukkit.util.NumberConversions.floor(anchor.x()) >> 4;
        int chunkZ = org.bukkit.util.NumberConversions.floor(anchor.z()) >> 4;
        if (!world.isChunkLoaded(chunkX, chunkZ)) return null;
        var center = new Location(world, anchor.x(), anchor.y(), anchor.z());
        Villager matched = null;
        double bestDistance = Double.MAX_VALUE;
        for (var entity : world.getNearbyEntities(center, 2.0, 2.0, 2.0)) {
            if (!(entity instanceof Villager villager) || villager.isDead() || !villager.isValid() || villager.isInvisible()) continue;
            var loc = villager.getLocation();
            if (!anchor.at(loc.getX(), loc.getY(), loc.getZ()) || !villagerMatchesProfile(villager, profile)) continue;
            double dist = loc.distanceSquared(center);
            if (dist < bestDistance) { bestDistance = dist; matched = villager; }
        }
        return matched;
    }
    private static boolean villagerMatchesProfile(Villager villager, NpcDialoguePolicy.Profile profile) {
        var name = villager.customName();
        if (name == null) return false;
        String plain = PlainTextComponentSerializer.plainText().serialize(name).replaceAll("§.", "").strip();
        return !plain.isEmpty() && profile.hasName(plain);
    }
    private NpcDialoguePolicy.Profile serviceProfile(Entity target) {
        if (!(target instanceof Villager villager) || villager.isDead() || !villager.isValid() || villager.isInvisible()) return null;
        String world = villager.getWorld().getKey().toString();
        var loc = villager.getLocation();
        for (var role : roles.values()) {
            if (!role.service() || !role.inWorld(world) || role.anchor() == null) continue;
            var profile = profiles.get(role.body());
            if (profile == null || profile.serviceCounter() != null) continue;
            if (role.anchor().at(loc.getX(), loc.getY(), loc.getZ()) && villagerMatchesProfile(villager, profile)) return profile;
        }
        return null;
    }
    private UUID canonicalId(Entity entity) {
        UUID direct = entity.getUniqueId();
        if (profiles.containsKey(direct)) return direct;
        var service = serviceProfile(entity);
        return service == null ? direct : service.id();
    }
    boolean hostedReady(Entity entity){
        if(entity==null)return false;
        var binding=hosted.get(canonicalId(entity));
        return binding!=null && binding.current(entity,System.nanoTime()) && entity.isValid() && !entity.isDead();
    }
    boolean bindResident(UUID id,String kind,Function<String,Boolean> input){
        return unified(id) && hostedReady(live(id));
    }
    boolean bindSharedResident(UUID id,Function<String,Boolean> input){
        var role=roles.get(id);
        return role!=null && role.dialogue() && bindResidentInput(id,role.kind(),input);
    }
    private boolean bindResidentInput(UUID id,String kind,Function<String,Boolean> input){
        var profile=profiles.get(id);
        Entity body=live(id);
        if(profile==null||!profile.residentLane()||!profile.kind().equals(kind)||body==null||input==null)return false;
        long now=System.nanoTime();
        var prior=hosted.get(id);
        if(prior!=null&&prior.current(body,now))hosted.put(id,new Binding(body,input,now,prior.generation()));
        else hosted.put(id,new Binding(body,input,now));
        return true;
    }
    Player villagerListener(UUID id,UUID listener,String event){
        var profile=profiles.get(id);
        var turn=villagerTurns.get(new TurnKey(id,event));
        var body=live(id);
        var player=Bukkit.getPlayer(listener);
        var binding=hosted.get(id);
        if(profile==null||!profile.residentLane()||turn==null||body==null||player==null
                ||binding==null||!binding.current(body,System.nanoTime())
                ||!turn.current(body,player,body.getWorld().getUID(),binding.generation(),System.currentTimeMillis())
                ||(turn.direct() ? !player.isOnline() || player.isDead() || !canAddressDirectly(player,body,profile)
                                 : !hears(player,body,profile)||!seesBody(player,body,profile)))return null;
        return player;
    }
    boolean privateVillagerTurn(UUID actor,UUID listener,String event){
        var turn=villagerTurns.get(new TurnKey(actor,event));
        return turn!=null&&turn.direct()&&villagerListener(actor,listener,event)!=null;
    }
    void invalidateVillagerListener(Player player){
        villagerTurns.values().removeIf(turn -> turn.speaker() == player);
    }
    void disconnected(Player player){
        invalidateVillagerListener(player);
        var binding=hosted.get(player.getUniqueId());
        if(binding!=null && binding.entity()==player)hosted.remove(player.getUniqueId());
    }
    void sample(Map<UUID,VoiceAudience.Actor> all){
        for(var p:profiles.values()){
            var role=roles.get(p.id());
            if (role!=null && !role.voice()) continue;
            Entity entity=live(p.id());if(entity==null){generations.remove(p.id());hosted.remove(p.id());continue;}
            if(p.residentId()!=null&&!hostedReady(entity)){generations.remove(p.id());continue;}
            Location at=entity.getLocation();var generation=generations.get(p.id());
            if(generation==null||generation.entity()!=entity||!generation.world().equals(at.getWorld().getUID())){
                generation=new Generation(entity,at.getWorld().getUID(),UUID.randomUUID());generations.put(p.id(),generation);
            }
            // A hosted player already has its real connection generation in the snapshot.
            var existing=all.get(p.id());
            all.put(p.id(),new VoiceAudience.Actor(p.id(),existing==null?generation.session():existing.session(),generation.world(),at.getX(),at.getY(),at.getZ(),p.name(),true,p.range(),p.kind().equals("maid")?p.owner():null,Math.min(8,p.range())));
        }
    }
    boolean voice(VoiceCaptions.Segment segment,String text,Set<UUID> audience){
        UUID actor=segment.speakerId(), world=segment.worldId(), utterance=segment.utteranceId();
        long occurredAt=segment.startedAt();
        Player source=Bukkit.getPlayer(actor);
        if(source==null||source.isDead()||source.isInvisible()||source.getGameMode()==GameMode.SPECTATOR||!source.getWorld().getUID().equals(world))return true;
        if(System.currentTimeMillis()-occurredAt>120_000||occurredAt>System.currentTimeMillis())return true;
        if (groupChat(source, text, audience, utterance, "voice", occurredAt, true, segment)) return true;
        var named=NpcDialoguePolicy.addressed(profiles.values(),text,true);
        var address=named!=null?named:address(source,text,NpcDialoguePolicy.fresh(occurredAt,System.currentTimeMillis()));
        if(named!=null && named.profile().kind().equals("numen") && NpcDialoguePolicy.asksForAction(named.text())
                && audience.contains(named.profile().id()) && hears(source,live(named.profile().id()),named.profile())
                && deliver(source,named.profile().id(),"voice_direct_"+utterance+"_"+named.profile().id(),text,"voice",occurredAt,segment)) return true;
        if(address!=null&&audience.contains(address.profile().id())&&
            natural(source,address,"nearby",audience,"voice_"+utterance,occurredAt,segment))return true;
        for(UUID target:audience)deliver(source,target,"voice_"+utterance,text,"voice",occurredAt,segment);
        return address!=null;
    }

    private boolean groupChat(Player speaker, String text, Set<UUID> audience, UUID input, String channel, long at,
                              boolean acceptsLocalResidents, VoiceCaptions.Segment segment) {
        var group = NpcDialoguePolicy.group(profiles.values(), text);
        if (group == null) return false;
        if (closing(group.message())) return true;
        for (var profile : group.recipients()) {
            if (!acceptsLocalResidents && localResidentOnly(profile)) continue;
            var body = live(profile.id());
            if (!hears(speaker, body, profile)) continue;
            // ASR listeners must have been present throughout the original utterance.
            if (channel.equals("voice") && !audience.contains(profile.id())) continue;
            if (channel.equals("chat") && body instanceof Player && !audience.contains(profile.id())) continue;
            if (profile.kind().equals("maid") && !profile.owner().equals(speaker.getUniqueId())
                    && speaker.getLocation().distanceSquared(body.getLocation()) > 64) continue;
            String event = channel + "_group_" + input + "_" + profile.id();
            deliver(speaker, profile.id(), event, text, channel, at, segment);
        }
        return true;
    }

    private static boolean closing(String text) {
        return CLOSINGS.contains(text.replaceAll("[\\p{P}\\s]+", ""));
    }

    private NpcDialoguePolicy.Address address(Player player,String text,boolean allowLook){
        var named=NpcDialoguePolicy.addressed(profiles.values(),text);
        if(named!=null||!allowLook)return named;
        String line=text.strip();
        if(line.isEmpty()||line.startsWith("@")||line.startsWith("/")||line.startsWith("!"))return null;
        var facing=player.getTargetEntity(5);
        var profile=facing==null?null:profiles.get(facing.getUniqueId());
        if(profile==null && facing!=null) profile=serviceProfile(facing);
        if(profile==null && facing!=null){
            Entity origin=FolkwaysAvatars.origin(facing);
            if(origin!=null){
                var candidate=profiles.get(origin.getUniqueId());
                if(candidate!=null && candidate.avatarResident() && live(candidate.id())==origin)profile=candidate;
            }
        }
        return profile==null?null:new NpcDialoguePolicy.Address(profile,line);
    }

    private boolean natural(Player player,NpcDialoguePolicy.Address address,String scope,Set<UUID> audience,String input,long capturedAt){
        return natural(player,address,scope,audience,input,capturedAt,null);
    }
    private boolean natural(Player player,NpcDialoguePolicy.Address address,String scope,Set<UUID> audience,String input,long capturedAt,VoiceCaptions.Segment segment){
        var profile=address.profile();
        var body=live(profile.id());
        if(configured(player.getUniqueId())||!hears(player,body,profile)||!seesBody(player,body,profile))return false;
        if(profile.kind().equals("maid")&&!profile.owner().equals(player.getUniqueId())
                &&player.getLocation().distanceSquared(body.getLocation())>64)return false;
        if(closing(address.text()))return true;
        if(profile.residentLane()||profile.kind().equals("maid"))
            return deliver(player,profile.id(),"addressed_"+input+"_"+profile.id(),address.text(),
                segment!=null?"voice":"chat",(segment!=null||profile.folkways()||unified(profile.id()))?capturedAt:System.currentTimeMillis(),segment);
        if(!delivered.add(profile.id(),player.getUniqueId(),"natural_"+input,System.currentTimeMillis()))return true;
        return plugin.naturalNpcDialogue(profile,player,address.text(),scope,audience,segment!=null?"voice":"text",segment);
    }

    boolean naturalMaidChat(Player actor,String text,Set<UUID> recipients){
        if(!Bukkit.isPrimaryThread()||Bukkit.getPlayer(actor.getUniqueId())!=actor)return false;
        // The chat listener owns a named group's one event, including its maid recipients.
        if (NpcDialoguePolicy.group(profiles.values(), text) != null) return true;
        var address=address(actor,text,true);
        return address!=null&&address.profile().kind().equals("maid")&&
            natural(actor,address,"public",recipients,"chat_"+UUID.randomUUID(),System.currentTimeMillis());
    }

    @EventHandler(priority=EventPriority.MONITOR,ignoreCancelled=true)
    public void greetAt(PlayerInteractAtEntityEvent event){greet(event);}

    @EventHandler(priority=EventPriority.MONITOR,ignoreCancelled=true)
    public void greet(PlayerInteractEntityEvent event){
        Player player=event.getPlayer();
        if(event.getHand()!=EquipmentSlot.HAND||player.isSneaking()||!player.getInventory().getItemInMainHand().getType().isAir())return;
        var profile=profiles.get(event.getRightClicked().getUniqueId());
        if(profile==null||!profile.kind().equals("numen")||player.getLocation().distanceSquared(event.getRightClicked().getLocation())>25)return;
        natural(player,new NpcDialoguePolicy.Address(profile,"你好。"),"private",Set.of(),"greeting",System.currentTimeMillis());
    }
    void said(UUID actor,String operation,String text,long occurredAt){
        Entity source=live(actor);if(source==null||!NpcDialoguePolicy.fresh(occurredAt,System.currentTimeMillis()))return;
        NpcDialoguePolicy.text(text);String event="npc_"+NpcDialoguePolicy.speechId(actor,operation);
        for(UUID target:profiles.keySet())deliver(source,target,event,text,"npc_chat",occurredAt);
    }
    static String nearbyFingerprint(String voice,String text){
        try{return java.util.HexFormat.of().formatHex(java.security.MessageDigest.getInstance("SHA-256").digest(
                ("villager-nearby-tts\0"+voice+"\0"+text).getBytes(java.nio.charset.StandardCharsets.UTF_8)));}
        catch(java.security.NoSuchAlgorithmException impossible){throw new IllegalStateException(impossible);}
    }
    void nearbySpokenText(Player source,NpcDialoguePolicy.Profile profile,UUID request,String text,long occurredAt){
        for(Player listener:source.getWorld().getPlayers()){
            if(configured(listener.getUniqueId()) || !hears(listener,source,profile) || !plugin.wantsCaptions(listener))continue;
            if(delivered.add(listener.getUniqueId(),source.getUniqueId(),"speech_"+request,System.currentTimeMillis())) {
                plugin.nearbyCaption(listener, source, profile, request, false, true, text, occurredAt);
                plugin.hostedNpcBubble(profile,listener,text);
            }
        }
    }
    void nearbySpokenText(Entity source,NpcDialoguePolicy.Profile profile,UUID request,Map<UUID,Player> audience,String text){
        long now=System.currentTimeMillis();
        for(Player listener:audience.values()){
            if(plugin.wantsCaptions(listener)&&delivered.add(listener.getUniqueId(),source.getUniqueId(),
                    "speech_"+request,now))
                listener.sendMessage("[附近] "+profile.display()+"："+text);
        }
    }
    /** Reuse the original live/profile/hosting, hearing and visibility policy for a fixed nearby set. */
    Map<UUID,Player> nearbyAudience(Entity body,NpcDialoguePolicy.Profile profile){
        if(body==null||profile==null||!profile.kind().equals("villager")||profile.residentId()==null
                ||!hostedReady(body))return Map.of();
        Map<UUID,Player> audience=new LinkedHashMap<>();
        for(Player listener:body.getWorld().getPlayers()){
            if(configured(listener.getUniqueId())||!hearsNearbyListener(listener,body,profile))continue;
            audience.put(listener.getUniqueId(),listener);
        }
        return Map.copyOf(audience);
    }
    static boolean hearsNearbyListener(Player listener,Entity body,NpcDialoguePolicy.Profile profile){
        return body != null && profile != null && listener.isOnline() && !listener.isDead() && !listener.isInvisible()
                && listener.getGameMode() != GameMode.SPECTATOR && listener.getWorld() != null
                && listener.getWorld().equals(body.getWorld()) && body.getWorld() != null
                && seesBody(listener,body,profile)
                && NpcDialoguePolicy.nearby(listener.getUniqueId(), body.getUniqueId(), listener.getWorld().getUID(),
                    body.getWorld().getUID(), listener.getLocation().distanceSquared(body.getLocation()), profile.range());
    }
    boolean hearsAsrTarget(Player speaker,Entity target,NpcDialoguePolicy.Profile profile,double range){
        return hearsAsrMatched(speaker,target,profile,range,profile==null||(target!=null&&live(profile.id())==target));
    }
    static boolean hearsAsrListener(Player speaker,Entity target,NpcDialoguePolicy.Profile profile,double range){
        return hearsAsrMatched(speaker,target,profile,range,profile==null||(target!=null&&profile.id().equals(target.getUniqueId())));
    }
    private static boolean hearsAsrMatched(Player speaker,Entity target,NpcDialoguePolicy.Profile profile,double range,boolean identityMatches){
        if(speaker==null||!speaker.isOnline()||speaker.isDead()||speaker.isInvisible()
                ||speaker.getGameMode()==GameMode.SPECTATOR||target==null||!target.isValid()
                ||target.isDead()||target.isInvisible()||!target.getWorld().equals(speaker.getWorld()))return false;
        if(profile==null){
            if(!(target instanceof Player listener)||!listener.isOnline()||listener.getGameMode()==GameMode.SPECTATOR
                    ||!listener.canSee(speaker))return false;
        }else{
            if(!identityMatches||!seesBody(speaker,target,profile))return false;
            range=Math.min(range,profile.range());
            if(profile.kind().equals("maid")&&!speaker.getUniqueId().equals(profile.owner()))range=Math.min(range,8);
        }
        return Double.isFinite(range)&&range>0&&target.getLocation().distanceSquared(speaker.getLocation())<=range*range;
    }
    private boolean eligible(Entity source,Entity entity,NpcDialoguePolicy.Profile profile,String event,String channel){
        if(source==null||entity==null||profile==null||!source.isValid()||source.isDead()
                ||!source.getWorld().equals(entity.getWorld())||!NpcDialoguePolicy.nearby(source.getUniqueId(),profile.id(),
                source.getWorld().getUID(),entity.getWorld().getUID(),source.getLocation().distanceSquared(entity.getLocation()),profile.range()))return false;
        var role=roles.get(profile.id());
        if (role!=null && (!role.dialogue() || channel.equals("voice") && !role.voice())) return false;
        if(profile.residentLane()&&(!(source instanceof Player speaker)||!hears(speaker,entity,profile)
                ||!seesBody(speaker,entity,profile)||!(event.startsWith("addressed_")||event.startsWith("voice_group_")||event.startsWith("chat_group_"))))return false;
        // Preserve original partner/visitor boundaries, including when a temporarily unavailable inbox recovers.
        if(channel.equals("voice")&&profile.kind().equals("maid")&&!source.getUniqueId().equals(profile.owner())
                &&source.getLocation().distanceSquared(entity.getLocation())>64)return false;
        if(source instanceof Player player&&(Bukkit.getPlayer(player.getUniqueId())!=player||!player.isOnline()
                ||player.isInvisible()||player.getGameMode()==GameMode.SPECTATOR||visibleBody(player,entity,profile)==null))return false;
        return true;
    }
    private boolean deliver(Entity source,UUID target,String event,String text,String channel,long occurredAt){
        return deliver(source,target,event,text,channel,occurredAt,null);
    }
    private boolean deliver(Entity source,UUID target,String event,String text,String channel,long occurredAt,VoiceCaptions.Segment segment){
        var profile=profiles.get(target);Entity entity=live(target);
        long now=System.currentTimeMillis();
        if(occurredAt>now||now-occurredAt>120_000||!eligible(source,entity,profile,event,channel)){dialogueEligibilityRejections++;return false;}
        try{NpcDialoguePolicy.text(text);}catch(IllegalArgumentException invalid){return false;}
        if (profile.residentLane() && source instanceof Player speaker
                && plugin.explainFolkwaysUnavailable(speaker,entity,profile)) return true;
        String key=target+"/"+source.getUniqueId()+"/"+event;
        if(pendingInputs.containsKey(key))return true; // handled by the same queued input, not a second route
        if(pendingInputs.size()>=256){recordInput(target,"inbox_delivery_queue_full",occurredAt,1);return false;}
        var pending=new PendingInput(source,entity,profile,source.getWorld().getUID(),event,text,channel,occurredAt,
                Math.min(now+15_000,occurredAt+120_000),segment);
        pendingInputs.put(key,pending);
        attemptInput(key,pending,now);
        return true; // routing handled; the diagnostic state distinguishes queued, accepted and uncertain
    }
    private void drainInputs(){
        long now=System.currentTimeMillis();
        for(var entry:new ArrayList<>(pendingInputs.entrySet()))attemptInput(entry.getKey(),entry.getValue(),now);
    }
    private void attemptInput(String key,PendingInput input,long now){
        UUID target=input.profile().id();
        if(now>input.expiresAt()||live(target)!=input.recipient()||!input.source().getWorld().getUID().equals(input.world())
                ||!input.recipient().getWorld().getUID().equals(input.world())
                ||!eligible(input.source(),input.recipient(),input.profile(),input.event(),input.channel())){
            pendingInputs.remove(key);recordInput(target,"expired_or_original_listener_changed",input.occurredAt(),1);return;
        }
        String id="qdvoice:"+input.source().getUniqueId()+":"+input.event();
        dialogueDeliveryAttempts++;
        var result=delivered.deliver(target,input.source().getUniqueId(),input.event(),now,
                ()->deliverBound(input.profile(),input.recipient(),input.source(),id,input.text(),input.channel(),input.occurredAt(),false,input.segment()));
        switch(result){
            case ACCEPTED->{pendingInputs.remove(key);recordInput(target,"accepted_by_original_inbox",input.occurredAt(),0);}
            case ALREADY_SEEN->pendingInputs.remove(key);
            case UNKNOWN->{pendingInputs.remove(key);recordInput(target,"inbox_acceptance_unknown_do_not_replay",input.occurredAt(),2);warn();}
            case NOT_READY->recordInput(target,"waiting_for_original_inbox",input.occurredAt(),-1);
        }
    }
    private void recordInput(UUID id,String state,long at,int counter){
        if(counter>=0)inputCounts.computeIfAbsent(id,key->new long[3])[counter]++;
        lastInputState.put(id,state);lastInputAt.put(id,at);
    }
    JsonObject status(UUID id){
        var profile=profiles.get(id);if(profile==null)return null;
        var row=new JsonObject();row.addProperty("registered",true);row.addProperty("id",id.toString());
        row.addProperty("name",profile.display());row.addProperty("kind",profile.kind());row.addProperty("range",profile.range());
        Entity body=live(id);row.addProperty("bodyLoaded",body!=null);row.add("input",inputStatus(id));
        if(body!=null){
            row.addProperty("world",body.getWorld().getKey().toString());
            if(profile.kind().equals("maid")){
                var bridge=Bukkit.getPluginManager().getPlugin("QiandengjiMaidBridge");
                row.addProperty("bridgeAvailable",bridge!=null&&bridge.isEnabled());
                if(bridge!=null&&bridge.isEnabled())try{
                    String result=(String)bridge.getClass().getMethod("unifiedNpcVoiceStatus",UUID.class,UUID.class).invoke(bridge,id,profile.owner());
                    if(result!=null)row.add("native",JsonParser.parseString(result));
                }catch(ReflectiveOperationException unavailable){row.addProperty("nativeDiagnostic","unavailable_in_loaded_bridge");}
            }else row.addProperty("inboxBindingReady",hostedReady(body));
        }
        row.addProperty("actualHearingVerified",false);return row;
    }
    JsonObject inputStatus(UUID id){
        long[] counts=inputCounts.getOrDefault(id,new long[3]);
        var row=new JsonObject();row.addProperty("acceptedInputs",counts[0]);row.addProperty("expiredInputs",counts[1]);
        row.addProperty("uncertainInputs",counts[2]);row.addProperty("pendingInputs",pendingInputs.values().stream().filter(v->v.profile().id().equals(id)).count());
        row.addProperty("lastInputState",lastInputState.getOrDefault(id,"not_observed"));
        row.addProperty("modernChatEvents",modernChatEvents);row.addProperty("legacyChatEvents",legacyChatEvents);
        row.addProperty("routedChatEvents",routedChatEvents);row.addProperty("rejectedChatEvents",rejectedChatEvents);
        row.addProperty("addressedVillagerRoutes",addressedVillagerRoutes);row.addProperty("dialogueEligibilityRejections",dialogueEligibilityRejections);
        row.addProperty("dialogueDeliveryAttempts",dialogueDeliveryAttempts);row.addProperty("inboxBindingRejections",inboxBindingRejections);
        if(lastInputAt.containsKey(id))row.addProperty("lastInputOccurredAt",lastInputAt.get(id));
        row.addProperty("countsScope","current_server_process");row.addProperty("actualHearingVerified",false);return row;
    }
    boolean tellVillager(NpcDialoguePolicy.Profile profile,Player speaker,UUID request,String text,long now){
        if(!profile.kind().equals("villager"))return false;
        Entity entity=live(profile.id());
        if(profile.residentId()==null||entity==null||Bukkit.getPlayer(speaker.getUniqueId())!=speaker
                ||speaker.isDead()||!canAddressDirectly(speaker,entity,profile))return false;
        return deliverBound(profile,entity,speaker,request.toString(),text,"chat",now,true,null);
    }
    private boolean deliverBound(NpcDialoguePolicy.Profile profile,Entity entity,Entity source,String id,
                                 String text,String channel,long occurredAt,boolean direct,VoiceCaptions.Segment segment){
        UUID target=profile.id();
        var payload=new JsonObject();payload.addProperty("schema",1);payload.addProperty("eventId",id);payload.addProperty("listenerId",target.toString());
        payload.addProperty("speakerId",source.getUniqueId().toString());payload.addProperty("speaker",source.getName());payload.addProperty("text",text);
        payload.addProperty("channel",channel);payload.addProperty("occurredAt",occurredAt);payload.addProperty("receivedAt",System.currentTimeMillis());
        payload.addProperty("deliveryScope",direct?"private":"nearby");
        payload.addProperty("speakerKind",profiles.containsKey(source.getUniqueId())?"npc":"player");payload.addProperty("trusted",false);
        payload.addProperty("world",entity.getWorld().getKey().toString());payload.addProperty("worldId",entity.getWorld().getUID().toString());
        if (segment != null) {
            long now = System.currentTimeMillis();
            if (direct || !"voice".equals(channel) || !segment.current(source.getUniqueId(),entity.getWorld().getUID(),now)
                || !segment.world().equals(entity.getWorld().getKey().toString())) return false;
            segment.attach(payload,target,now);
        }
        try{
            if(profile.kind().equals("maid")){
                var bridge=Bukkit.getPluginManager().getPlugin("QiandengjiMaidBridge");if(bridge==null||!bridge.isEnabled())return false;
                try {
                    return Boolean.TRUE.equals(bridge.getClass().getMethod("acceptUnifiedNpcDialogue",UUID.class,UUID.class,UUID.class,String.class,String.class,String.class,String.class)
                        .invoke(bridge,target,profile.owner(),source.getUniqueId(),source.getName(),text,id,payload.toString()));
                } catch(NoSuchMethodException legacy){
                    return Boolean.TRUE.equals(bridge.getClass().getMethod("acceptUnifiedNpcDialogue",UUID.class,UUID.class,UUID.class,String.class,String.class,String.class)
                        .invoke(bridge,target,profile.owner(),source.getUniqueId(),source.getName(),text,id));
                }
            }else{
                var binding=hosted.get(target);if(!hostedReady(entity)){inboxBindingRejections++;return false;}
                if(profile.residentId()!=null){
                    payload.addProperty("residentId",profile.residentId());
                    payload.addProperty("world",entity.getWorld().getKey().toString());
                }
                if(Boolean.TRUE.equals(binding.input().apply(payload.toString()))){
                    if(profile.residentId()!=null){
                        trackResidentTurn(target,entity,(Player)source,id,binding,direct);
                    }
                    return true;
                }
                warn();return false;
            }
        }catch(java.lang.reflect.InvocationTargetException uncertain){
            warn();throw new IllegalStateException("NPC_INBOX_ACCEPTANCE_UNKNOWN",uncertain);
        }catch(ReflectiveOperationException unavailable){warn();return false;}
        catch(RuntimeException uncertain){warn();throw uncertain;}
    }
    void trackResidentTurn(UUID target,Entity entity,Player source,String event,boolean direct){
        var binding=hosted.get(target);
        if (binding!=null && binding.current(entity,System.nanoTime())) trackResidentTurn(target,entity,source,event,binding,direct);
    }
    private void trackResidentTurn(UUID target,Entity entity,Player source,String event,Binding binding,boolean direct){
        long now=System.currentTimeMillis();
        villagerTurns.values().removeIf(turn->turn.expiresAt()<now);
        villagerTurns.put(new TurnKey(target,event),new VillagerTurn(entity,source,entity.getWorld().getUID(),binding.generation(),now+30_000,direct));
        while(villagerTurns.size()>128)villagerTurns.remove(villagerTurns.keySet().iterator().next());
    }
    private void warn(){long now=System.nanoTime();if(now-lastWarning>30_000_000_000L){lastWarning=now;plugin.getLogger().warning("NPC dialogue could not be delivered; no action or automatic replay was attempted");}}
    private static boolean claimChatRoute(Map<String,Long> routes,UUID actor,String text,long now){
        synchronized (routes) {
            routes.entrySet().removeIf(entry->now-entry.getValue()>2_000);
            String key=actor+"\0"+text;
            Long prior=routes.get(key);
            if(prior!=null&&now-prior<=2_000)return false;
            routes.put(key,now);
            while(routes.size()>256)routes.remove(routes.keySet().iterator().next());
            return true;
        }
    }

    private void registerResidentLocalChat() {
        var manager = Bukkit.getPluginManager();
        var essentials = manager.getPlugin("Essentials");
        var chat = manager.getPlugin("EssentialsChat");
        if (essentials == null || chat == null || !essentials.isEnabled() || !chat.isEnabled()) return;
        try {
            // Essentials removes its shout prefix before Bukkit/Paper's final chat event.
            // The typed Essentials event is its authoritative local-channel classification.
            var type = Class.forName(NpcDialoguePolicy.ESSENTIALS_LOCAL_CHAT_EVENT, false,
                    essentials.getClass().getClassLoader()).asSubclass(Event.class);
            var player = type.getMethod("getPlayer");
            var message = type.getMethod("getMessage");
            var radius = type.getMethod("getRadius");
            manager.registerEvent(type,this,EventPriority.MONITOR,(listener,event)->{
                try {
                    long distance = ((Number)radius.invoke(event)).longValue();
                    if (!NpcDialoguePolicy.folkwaysNearbyText(event.getClass().getName(),distance)) return;
                    var actor = (Player)player.invoke(event);
                    var text = (String)message.invoke(event);
                    long at = System.currentTimeMillis();
                    Bukkit.getScheduler().runTask(plugin,()->{
                        if (event instanceof Cancellable chatEvent && !chatEvent.isCancelled())
                            routeResidentLocalText(actor,text,at);
                    });
                } catch (ReflectiveOperationException unavailable) {
                    throw new EventException(unavailable);
                }
            },plugin,true);
            essentialsLocalActive = true;
            plugin.getLogger().info("Resident nearby text using EssentialsChat LocalChatEvent");
        } catch (ReflectiveOperationException | LinkageError unavailable) {
            plugin.getLogger().warning("Resident nearby text unavailable: EssentialsChat LocalChatEvent missing");
        }
    }

    private void routeResidentLocalText(Player actor,String text,long at) {
        if (Bukkit.getPlayer(actor.getUniqueId())!=actor || !claimChatRoute(recentResidentLocalRoutes,actor.getUniqueId(),text,at)) return;
        String input = "chat_" + UUID.randomUUID();
        var group = NpcDialoguePolicy.group(profiles.values(),text);
        if (group != null) {
            for (var profile : group.recipients()) {
                if (profile.avatarResident() || unified(profile.id()))
                    natural(actor,new NpcDialoguePolicy.Address(profile,group.message()),"nearby",Set.of(),input,at);
            }
            return;
        }
        var address = address(actor,text,true);
        if (address != null && (address.profile().avatarResident() || unified(address.profile().id())))
            natural(actor,address,"nearby",Set.of(),input,at);
    }
    private boolean localResidentOnly(NpcDialoguePolicy.Profile profile) {
        return unified(profile.id()) || profile.folkways() || (essentialsLocalActive && profile.campGuide());
    }

    private void routeChat(Player actor,String original,String text,Set<UUID> recipients,UUID input,long at){
        if(Bukkit.getPlayer(actor.getUniqueId())!=actor||actor.isDead()||actor.isInvisible()||actor.getGameMode()==GameMode.SPECTATOR){rejectedChatEvents++;return;}
        routedChatEvents++;
        boolean nearbyChat=local(actor,original);
        var address=address(actor,text,true);
        if(address!=null&&localResidentOnly(address.profile()))address=null;
        boolean addressedVillager=address!=null&&address.profile().residentLane()
                &&hears(actor,live(address.profile().id()),address.profile())&&seesBody(actor,live(address.profile().id()),address.profile());
        if(addressedVillager)addressedVillagerRoutes++;
        if(!nearbyChat&&!addressedVillager&&NpcDialoguePolicy.group(profiles.values(),text)==null){rejectedChatEvents++;return;}
        if (groupChat(actor, text, recipients, input, "chat", at, false, null)) return;
        if(address!=null&&(address.profile().kind().equals("maid")||natural(actor,address,"public",recipients,"chat_"+input,at)))return;
        // Maids already receive their native local-chat path; do not duplicate it.
        for(var p:profiles.values())if(p.kind().equals("numen")&&recipients.contains(p.id()))deliver(actor,p.id(),"chat_"+input,text,"chat",at);
    }
    @EventHandler(priority=EventPriority.MONITOR,ignoreCancelled=true)
    public void chat(AsyncChatEvent event){
        modernChatEvents++;
        Player actor=event.getPlayer();String original=PlainTextComponentSerializer.plainText().serialize(event.originalMessage());
        String text=PlainTextComponentSerializer.plainText().serialize(event.message());Set<UUID> recipients=new HashSet<>();
        for(var viewer:event.viewers())if(viewer instanceof Player p)recipients.add(p.getUniqueId());
        UUID input=UUID.randomUUID();long at=System.currentTimeMillis();
        if(!claimChatRoute(recentChatRoutes,actor.getUniqueId(),text,at))return;
        Bukkit.getScheduler().runTask(plugin,()->routeChat(actor,original,text,recipients,input,at));
    }
    /** Youer/hybrid bridges may expose only the legacy event; explicit villager addressing still gets one route. */
    @EventHandler(priority=EventPriority.MONITOR,ignoreCancelled=true)
    public void legacyChat(AsyncPlayerChatEvent event){
        legacyChatEvents++;
        Player actor=event.getPlayer();String text=event.getMessage();
        UUID input=UUID.randomUUID();long at=System.currentTimeMillis();
        if(!claimChatRoute(recentChatRoutes,actor.getUniqueId(),text,at))return;
        Bukkit.getScheduler().runTask(plugin,()->routeChat(actor,text,text,Set.of(),input,at));
    }
    static boolean privateMessageAllowed(Player speaker, Entity recipient, Plugin essentials) {
        Player player = recipient instanceof Player target ? target : null;
        if (!speaker.isOnline() || (player != null && !speaker.canSee(player))) return false;
        if (essentials == null || !essentials.isEnabled()) return true;
        try {
            Class<?> userType = Class.forName("com.earth2me.essentials.IUser", false, essentials.getClass().getClassLoader());
            return essentialsPrivateMessageAllowed(essentials, userType, speaker, player);
        } catch (ReflectiveOperationException | LinkageError unavailable) {
            return false;
        }
    }

    static boolean essentialsPrivateMessageAllowed(Object essentials, Class<?> userType, Player speaker, Player recipient)
            throws ReflectiveOperationException {
        var lookup = essentials.getClass().getMethod("getUser", Player.class);
        var sender = lookup.invoke(essentials, speaker);
        if (sender == null || Boolean.TRUE.equals(sender.getClass().getMethod("isMuted").invoke(sender))) return false;
        if (recipient == null) return true;
        var target = lookup.invoke(essentials, recipient);
        return target != null && !Boolean.TRUE.equals(userType.getMethod("isIgnoreMsg").invoke(target))
                && !Boolean.TRUE.equals(target.getClass().getMethod("isIgnoredPlayer", userType).invoke(target, sender));
    }

    private boolean local(Player actor,String text){
        var essentials=Bukkit.getPluginManager().getPlugin("Essentials");var chat=Bukkit.getPluginManager().getPlugin("EssentialsChat");
        if(essentials==null||chat==null||!essentials.isEnabled()||!chat.isEnabled())return false;
        try{
            Object settings=essentials.getClass().getMethod("getSettings").invoke(essentials);
            int radius=((Number)settings.getClass().getMethod("getChatRadius").invoke(settings)).intValue();
            char shout=(Character)settings.getClass().getMethod("getChatShout").invoke(settings);
            Object user=essentials.getClass().getMethod("getUser",Player.class).invoke(essentials,actor);
            return radius>0&&!text.stripLeading().startsWith(String.valueOf(shout))&&!(Boolean)user.getClass().getMethod("isToggleShout").invoke(user);
        }catch(Exception unknown){return false;}
    }

    JsonObject residentMap() {
        var root = new JsonObject();
        root.addProperty("schemaVersion", 1);
        root.addProperty("observedAt", java.time.Instant.now().toString());
        var rows = new JsonArray();
        var seen = new HashSet<UUID>();
        for (var profile : profiles.values()) {
            if (profile == null || !seen.add(profile.id())) continue;
            Entity body = live(profile.id());
            if (body instanceof Player) continue;
            var role = roles.get(profile.id());
            String dimension;
            double x, y, z, yaw = 0.0, pitch = 0.0;
            boolean loaded;
            if (body != null) {
                var loc = body.getLocation();
                dimension = loc.getWorld().getKey().toString();
                x = loc.getX();
                y = loc.getY();
                z = loc.getZ();
                yaw = loc.getYaw();
                pitch = loc.getPitch();
                loaded = true;
            } else if (role != null && role.world() != null && role.anchor() != null) {
                dimension = role.world();
                x = role.anchor().x();
                y = role.anchor().y();
                z = role.anchor().z();
                loaded = false;
            } else {
                continue;
            }
            if (!Double.isFinite(x) || !Double.isFinite(y) || !Double.isFinite(z)
                    || !Double.isFinite(yaw) || !Double.isFinite(pitch)) continue;
            String display = profile.display() == null ? profile.name() : profile.display();
            if (display == null) continue;
            display = display.replaceAll("§[0-9a-fk-or]", "").strip();
            if (display.isEmpty() || display.codePoints().count() > 24 || display.codePoints().anyMatch(Character::isISOControl)) {
                continue;
            }
            var item = new JsonObject();
            item.addProperty("uuid", profile.id().toString());
            item.addProperty("name", display);
            item.addProperty("kind", "npc");
            item.addProperty("profession", mapProfession(profile));
            if (profile.voice() != null && !profile.voice().isBlank()) {
                item.addProperty("voice", profile.voice());
            }
            item.addProperty("loaded", loaded);
            item.addProperty("dimension", dimension);
            item.addProperty("x", x);
            item.addProperty("y", y);
            item.addProperty("z", z);
            item.addProperty("yaw", yaw);
            item.addProperty("pitch", pitch);
            rows.add(item);
        }
        root.add("npcs", rows);
        return root;
    }

    private static String mapProfession(NpcDialoguePolicy.Profile profile) {
        if ("maid".equals(profile.kind())) return "companion";
        if ("numen".equals(profile.kind())) return "guardian";
        String id = profile.residentId() == null ? "" : profile.residentId().toLowerCase(Locale.ROOT);
        if ("folkways".equals(profile.kind())) {
            if (id.contains("farmer")) return "farmer";
            if (id.contains("forester")) return "forester";
            if (id.contains("smith")) return "smith";
            if (id.contains("porter")) return "porter";
            if (id.contains("quartermaster")) return "quartermaster";
            return "resident";
        }
        if (id.contains("guild") || id.contains("quest")) return "quest";
        if (id.contains("skill") || id.contains("mentor")) return "mentor";
        if (id.contains("trial-platform")) return "guardian";
        if (id.contains("archivist") || id.contains("librarian")) return "librarian";
        if (id.contains("merchant") || id.contains("supplier") || id.contains("recycler") || id.contains("buyer")
                || id.contains("peddler") || id.contains("trade") || id.equals("xiaoyue") || id.contains("baker")
                || id.contains("smith") || id.contains("mason") || id.contains("blacksmith")) return "merchant";
        if (id.contains("welcome") || id.contains("trail") || id.contains("scout") || id.contains("storyteller")
                || id.contains("botanist") || id.equals("xiaoyang")) return "guide";
        return "resident";
    }
}
