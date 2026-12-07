package org.qiandengji.folkways.appearance;

import java.io.IOException;
import java.lang.reflect.Method;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.stream.Collectors;
import net.citizensnpcs.api.CitizensAPI;
import net.citizensnpcs.api.event.NPCRightClickEvent;
import net.citizensnpcs.api.npc.NPC;
import net.citizensnpcs.api.npc.NPCRegistry;
import net.citizensnpcs.trait.SkinTrait;
import net.citizensnpcs.util.NMS;
import org.bukkit.Bukkit;
import org.bukkit.Location;
import org.bukkit.NamespacedKey;
import org.bukkit.World;
import org.bukkit.command.Command;
import org.bukkit.command.CommandSender;
import org.bukkit.entity.Entity;
import org.bukkit.entity.EntityType;
import org.bukkit.entity.LivingEntity;
import org.bukkit.entity.Player;
import org.bukkit.entity.Pose;
import org.bukkit.entity.Villager;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.player.PlayerInteractEntityEvent;
import org.bukkit.inventory.EquipmentSlot;
import org.bukkit.persistence.PersistentDataType;
import org.bukkit.metadata.FixedMetadataValue;
import org.bukkit.plugin.Plugin;
import org.bukkit.plugin.java.JavaPlugin;

public final class FolkwaysCitizens extends JavaPlugin implements Listener {
    private static final String ROLE_TAG = "qd-folkways-role.";
    private static final String BODY_TYPE = "folkways_vanilla:resident";
    private static final String AVATAR = "qd-folkways-citizens-avatar";
    private static final String ORIGIN = "qd-folkways-citizens-origin";

    private static final NamespacedKey CAMP_WORLD = NamespacedKey.minecraft("overworld");
    private static final NamespacedKey RESIDENT_ID = new NamespacedKey("qiandeng-villager-quests", "resident-id");
    private static final Set<String> CAMP_ROLES = Set.of(
            "spawn-welcome-guide", "spawn-quest-guide", "spawn-skill-guide", "spawn-trade-guide");

    private record Appearance(String role, LivingEntity body, NPC npc, Set<UUID> hiddenFrom) {}

    private final Map<UUID, SkinPresets.Skin> skins = new HashMap<>();
    private Map<UUID, ResidentAppearances.Binding> bindings = Map.of();
    private final Map<UUID, Appearance> active = new HashMap<>();
    private final Map<String, Long> nextSpawn = new HashMap<>();
    private NPCRegistry registry;
    private boolean hideNative;
    private Plugin voice;
    private Plugin friend;
    private Method dialogueReady;
    private int update;

    @Override
    public void onEnable() {
        saveDefaultConfig();
        skins.clear();
        hideNative = getConfig().getBoolean("hide-native", true);
        voice = getServer().getPluginManager().getPlugin("QiandengVoice");
        friend = getServer().getPluginManager().getPlugin("AgentFriend");
        dialogueReady = findDialogueBridge();
        if (voice == null) {
            getLogger().warning("Canonical resident roster is unavailable. Native bodies stay visible.");
            return;
        }
        try {
            bindings = ResidentAppearances.read(voice.getDataFolder().toPath().resolve("resident-roster.json"));
        } catch (IOException | RuntimeException invalid) {
            getLogger().warning("Canonical resident roster could not be read. Native bodies stay visible.");
            return;
        }
        var presets = new SkinPresets(getDataFolder().toPath().getParent().resolve("SkinsRestorer/skins"));
        for (var binding : bindings.values()) {
            try {
                skins.put(binding.body(), presets.load(binding.skin()));
            } catch (IllegalArgumentException missing) {
                getLogger().warning("Skin preset unavailable for " + binding.residentId() + "; native body stays visible.");
            }
        }
        if (hideNative && !bridgesReady()) {
            getLogger().warning("Resident appearances require working dialogue and visibility-scoped bubbles. Native bodies stay visible.");
            return;
        }
        registry = CitizensAPI.createInMemoryNPCRegistry(getName());
        getServer().getPluginManager().registerEvents(this, this);
        Bukkit.getScheduler().runTaskTimer(this, this::pulse, 1L, 2L);
    }

    private Method findDialogueBridge() {
        if (voice == null || friend == null || !voice.isEnabled() || !friend.isEnabled()) return null;
        try {
            Method ready = voice.getClass().getMethod("residentAvatarDialogueReady", UUID.class);
            Method visible = voice.getClass().getMethod("folkwaysAvatarForViewer", UUID.class, Player.class);
            Method bubbles = friend.getClass().getMethod("residentAvatarBubblesReady");
            return ready.getReturnType() == boolean.class && visible.getReturnType() == Entity.class
                    && bubbles.getReturnType() == boolean.class && Boolean.TRUE.equals(bubbles.invoke(friend))
                    ? ready : null;
        } catch (ReflectiveOperationException | RuntimeException | LinkageError unavailable) {
            return null;
        }
    }

    private boolean bridgesReady() {
        return dialogueReady != null && voice.isEnabled() && friend.isEnabled();
    }

    private boolean canReplace(LivingEntity body) {
        if (!hideNative) return true;
        if (!bridgesReady()) return false;
        try {
            return Boolean.TRUE.equals(dialogueReady.invoke(voice, body.getUniqueId()));
        } catch (ReflectiveOperationException | RuntimeException | LinkageError unavailable) {
            return false;
        }
    }

    private void pulse() {
        if (hideNative && !bridgesReady()) {
            closeAll();
            return;
        }
        var viewersByWorld = Bukkit.getOnlinePlayers().stream().filter(p -> p.isOnline() && !p.hasMetadata("NPC"))
                .map(Player.class::cast).collect(Collectors.groupingBy(Player::getWorld));
        if (viewersByWorld.isEmpty()) {
            closeAll();
            return;
        }
        if (update++ % 10 == 0) {
            // Inspect only configured original UUIDs. Looking up an unloaded entity does not load chunks.
            for (UUID id : skins.keySet()) {
                var binding = bindings.get(id);
                if (Bukkit.getEntity(id) instanceof LivingEntity body && matches(binding, body)) {
                    var viewers = viewersByWorld.get(body.getWorld());
                    if (viewers != null) spawnVisible(binding.residentId(), body, viewers);
                }
            }
        }
        var iter = active.values().iterator();
        while (iter.hasNext()) {
            Appearance appearance = iter.next();
            World world = appearance.body().getWorld();
            var viewers = viewersByWorld.get(world);
            if (viewers == null || !matches(bindings.get(appearance.body().getUniqueId()), appearance.body())
                    || !update(appearance, viewers, world)) {
                hide(appearance);
                iter.remove();
            }
        }
    }

    private static boolean matches(ResidentAppearances.Binding binding, LivingEntity body) {
        if (binding == null || !binding.body().equals(body.getUniqueId()) || !body.isValid() || body.isDead()
                || binding.world() != null && !binding.world().equals(body.getWorld().getKey())) return false;
        if (binding.driver().equals("folkways_native")) {
            return body.getType().getKey().toString().equals(BODY_TYPE) && role(body) != null;
        }
        if (!(body instanceof Villager)) return false;
        if (binding.driver().equals("service_villager")) {
            return body.getLocation().toVector().distanceSquared(binding.anchor()) <= 4;
        }
        String role = binding.residentId();
        if (!role.equals(body.getPersistentDataContainer().get(RESIDENT_ID, PersistentDataType.STRING))) return false;
        if (!CAMP_ROLES.contains(role)) return true;
        Location at = body.getLocation();
        return body.getWorld().getKey().equals(CAMP_WORLD) && Math.abs(at.getX() + 1112) <= 42 && Math.abs(at.getZ() + 600) <= 42;
    }

    private void spawnVisible(String role, LivingEntity body, List<Player> viewers) {
        if (active.containsKey(body.getUniqueId())
                || viewers.stream().noneMatch(viewer -> nearby(viewer, body))
                || nextSpawn.getOrDefault(role, 0L) > System.nanoTime() || !canReplace(body)) return;
        try {
            spawn(role, body);
        } catch (RuntimeException failure) {
            nextSpawn.put(role, System.nanoTime() + 10_000_000_000L);
            getLogger().warning("Could not show " + role + ": " + failure.getClass().getSimpleName());
        }
    }

    private static String role(LivingEntity body) {
        String found = null;
        for (String tag : body.getScoreboardTags()) {
            if (!tag.startsWith(ROLE_TAG)) continue;
            if (found != null) return null;
            found = tag.substring(ROLE_TAG.length());
        }
        return found;
    }

    private static boolean nearby(Player viewer, Entity body) {
        return viewer.getWorld().equals(body.getWorld()) && viewer.getLocation().distanceSquared(body.getLocation()) <= 4096;
    }

    private void spawn(String role, LivingEntity body) {
        NPC npc = registry.createNPC(EntityType.PLAYER, body.getName());
        boolean ready = false;
        try {
            npc.setProtected(true);
            npc.data().set(NPC.Metadata.COLLIDABLE, false);
            npc.data().set(NPC.Metadata.REMOVE_FROM_PLAYERLIST, true);
            npc.data().set(NPC.Metadata.REMOVE_FROM_TABLIST, true);
            npc.data().set(NPC.Metadata.KEEP_CHUNK_LOADED, false);
            npc.data().set(NPC.Metadata.PICKUP_ITEMS, false);
            apply(npc, skins.get(body.getUniqueId()));
            if (!npc.spawn(body.getLocation()) || !(npc.getEntity() instanceof Player player) || !player.isValid()) {
                throw new IllegalStateException("Citizens appearance did not spawn");
            }
            player.setCollidable(false);
            var appearance = new Appearance(role, body, npc, new HashSet<>());
            bind(appearance, player);
            active.put(body.getUniqueId(), appearance);
            ready = true;
        } finally {
            if (!ready) {
                body.removeMetadata(AVATAR, this);
                npc.destroy();
            }
        }
    }

    private void bind(Appearance appearance, Entity avatar) {
        if (stores(avatar, ORIGIN, appearance.body().getUniqueId())
                && stores(appearance.body(), AVATAR, avatar.getUniqueId())) return;
        avatar.setMetadata(ORIGIN, new FixedMetadataValue(this, appearance.body().getUniqueId()));
        appearance.body().setMetadata(AVATAR, new FixedMetadataValue(this, avatar.getUniqueId()));
    }

    private boolean stores(Entity entity, String key, UUID id) {
        return entity.getMetadata(key).stream().anyMatch(entry -> entry.getOwningPlugin() == this && id.equals(entry.value()));
    }

    private boolean update(Appearance appearance, List<Player> viewers, World world) {
        LivingEntity body = appearance.body();
        if (!body.isValid() || body.isDead() || !body.getWorld().equals(world) || !canReplace(body)) return false;
        List<Player> nearby = viewers.stream().filter(viewer -> nearby(viewer, body)).toList();
        if (nearby.isEmpty()) return false;
        if (!(appearance.npc().getEntity() instanceof Player avatar) || !avatar.isValid()
                || !avatar.getWorld().equals(world)) return false;
        Location target = body.getLocation();
        Location at = avatar.getLocation();
        if (!world.isChunkLoaded(target.getBlockX() >> 4, target.getBlockZ() >> 4)) return false;
        if (at.distanceSquared(target) > 0.000625) {
            NMS.setLocationDirectly(avatar, target);
            NMS.setHeadAndBodyYaw(avatar, target.getYaw());
        } else if (Math.abs(at.getYaw() - target.getYaw()) > 0.5 || Math.abs(at.getPitch() - target.getPitch()) > 0.5) {
            avatar.setRotation(target.getYaw(), target.getPitch());
            NMS.setHeadAndBodyYaw(avatar, target.getYaw());
        }
        boolean sleeping = body.getPose() == Pose.SLEEPING;
        if (sleeping != (avatar.getPose() == Pose.SLEEPING)) {
            avatar.setPose(sleeping ? Pose.SLEEPING : Pose.STANDING, sleeping);
        }
        bind(appearance, avatar);
        var from = body.getEquipment();
        var to = avatar.getEquipment();
        if (from != null && to != null && !from.getItemInMainHand().equals(to.getItemInMainHand())) {
            to.setItemInMainHand(from.getItemInMainHand().clone(), true);
        }
        if (hideNative) syncViewers(appearance, avatar, nearby);
        return true;
    }

    @EventHandler(priority = EventPriority.HIGHEST, ignoreCancelled = true)
    public void clickOriginalResident(NPCRightClickEvent event) {
        var viewer = event.getClicker();
        for (Appearance appearance : active.values()) {
            if (appearance.npc() != event.getNPC()) continue;
            var body = appearance.body();
            var avatar = appearance.npc().getEntity();
            if (avatar == null || !appearance.hiddenFrom().contains(viewer.getUniqueId())
                    || !matches(bindings.get(body.getUniqueId()), body) || !canReplace(body)
                    || !viewer.getWorld().equals(body.getWorld()) || !viewer.canSee(avatar)
                    || viewer.getLocation().distanceSquared(body.getLocation()) > 25
                    || !viewer.hasLineOfSight(avatar)) return;
            event.setCancelled(true);
            getServer().getPluginManager().callEvent(new PlayerInteractEntityEvent(viewer, body, EquipmentSlot.HAND));
            return;
        }
    }

    private void syncViewers(Appearance appearance, Player avatar, List<Player> viewers) {
        Set<UUID> current = new HashSet<>();
        for (Player viewer : viewers) {
            if (!viewer.canSee(avatar)) continue;
            UUID id = viewer.getUniqueId();
            if (current.add(id) && appearance.hiddenFrom().add(id)) viewer.hideEntity(this, appearance.body());
        }
        appearance.hiddenFrom().removeIf(id -> {
            if (current.contains(id)) return false;
            Player player = Bukkit.getPlayer(id);
            if (player != null) player.showEntity(this, appearance.body());
            return true;
        });
    }

    private void hide(Appearance appearance) {
        for (UUID viewer : appearance.hiddenFrom()) {
            Player player = Bukkit.getPlayer(viewer);
            if (player != null) player.showEntity(this, appearance.body());
        }
        appearance.body().removeMetadata(AVATAR, this);
        Entity avatar = appearance.npc().getEntity();
        if (avatar != null) avatar.removeMetadata(ORIGIN, this);
        appearance.npc().destroy();
    }

    private void closeAll() {
        active.values().forEach(this::hide);
        active.clear();
    }

    @Override
    public void onDisable() {
        closeAll();
        if (registry != null) CitizensAPI.removeNamedNPCRegistry(getName());
    }

    private static void apply(NPC npc, SkinPresets.Skin skin) {
        var trait = npc.getOrAddTrait(SkinTrait.class);
        trait.setFetchDefaultSkin(false);
        trait.setSkinPersistent(skin.name(), skin.signature(), skin.texture());
    }


    @Override
    public boolean onCommand(CommandSender sender, Command command, String label, String[] args) {
        if (args.length == 1 && args[0].equalsIgnoreCase("status")) {
            sender.sendMessage("FolkwaysCitizens configured=" + skins.size() + " active=" + active.size()
                    + " hideNative=" + hideNative + " bridgesReady=" + bridgesReady());
            active.values().stream().sorted(java.util.Comparator.comparing(Appearance::role)).forEach(appearance -> {
                Entity avatar = appearance.npc().getEntity();
                sender.sendMessage(appearance.role() + " body=" + appearance.body().getUniqueId()
                        + " avatar=" + (avatar == null ? "unloaded" : avatar.getUniqueId())
                        + " skin=" + skins.get(appearance.body().getUniqueId()).name() + " viewers=" + appearance.hiddenFrom().size());
            });
            return true;
        }
        sender.sendMessage("/qdresidentappearance status  查看启用的外观");
        sender.sendMessage("居民皮肤由统一名册管理，更新 appearance.skin 后随正常发布加载。");
        return true;
    }
}
