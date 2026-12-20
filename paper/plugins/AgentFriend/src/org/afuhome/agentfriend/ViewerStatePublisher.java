package org.afuhome.agentfriend;

import com.google.gson.JsonArray;
import com.google.gson.JsonNull;
import com.google.gson.JsonObject;
import com.nisovin.magicspells.MagicSpells;
import com.nisovin.magicspells.Spell;
import com.nisovin.magicspells.Spellbook;
import dev.aurelium.auraskills.api.AuraSkillsApi;
import dev.aurelium.auraskills.api.ability.Ability;
import dev.aurelium.auraskills.api.mana.ManaAbility;
import dev.aurelium.auraskills.api.registry.NamespacedId;
import dev.aurelium.auraskills.api.skill.Skill;
import dev.aurelium.auraskills.api.user.SkillsUser;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.HashSet;
import java.util.UUID;
import java.util.function.Supplier;
import java.util.regex.Pattern;
import org.bukkit.Bukkit;
import org.bukkit.ChatColor;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.Listener;
import org.bukkit.event.player.PlayerJoinEvent;
import org.bukkit.event.player.PlayerQuitEvent;
import org.bukkit.event.player.PlayerRegisterChannelEvent;
import org.bukkit.scheduler.BukkitTask;

/** Sends each online player their own bounded viewer state over a plugin channel. */
final class ViewerStatePublisher implements Listener {
    static final String CHANNEL = "mcviewer:state";
    static final String LEGACY_CHANNEL = "corti:viewer_state";
    static final int MAX_BYTES = 16_384;
    private static final int MAX_ENTRIES = 24;
    private static final long HEARTBEAT_MS = 5_000L;
    private static final long RPG_CACHE_MS = 30_000L;
    private static final Pattern VALID_ID = Pattern.compile("[a-z0-9_:.-]+");
    private static final Locale LABEL_LOCALE = Locale.SIMPLIFIED_CHINESE;
    private final AgentFriendPlugin plugin;
    private final CombatSpells combatSpells;
    private final ProspectingSpell prospectingSpell;
    private final UtilitySpells utilitySpells;
    private BukkitTask pollTask;
    private final Map<UUID, LastState> lastStates = new HashMap<>();
    private final Map<UUID, CachedRpg> lastValidRpg = new HashMap<>();
    private final Set<UUID> pendingInitial = new HashSet<>();
    private final Map<LabelKey, String> localizedNames = new HashMap<>();

    private record LastState(String json, String route, long sentAt) {}
    private record CachedRpg(JsonObject rpg, com.google.gson.JsonElement mana, long at) {}
    private record LabelKey(String type, String id) {}

    ViewerStatePublisher(AgentFriendPlugin plugin, CombatSpells combatSpells,
            ProspectingSpell prospectingSpell, UtilitySpells utilitySpells) {
        this.plugin = plugin;
        this.combatSpells = combatSpells;
        this.prospectingSpell = prospectingSpell;
        this.utilitySpells = utilitySpells;
    }

    private TrialRescueManager subscribedRescue;
    private final java.util.function.Consumer<UUID> companionRefresh = this::onCompanionChange;
    private void onCompanionChange(UUID id) {
        Player member = Bukkit.getPlayer(id);
        if (member == null || !member.isOnline()) return;
        publish(member, true);
        for (Player eye : plugin.attachedEyes(member)) {
            if (plugin.observedPlayer(eye) == member) publish(eye, true);
        }
    }

    void start() {
        subscribedRescue = plugin.trialRescue();
        if (subscribedRescue != null) subscribedRescue.listenCompanionState(companionRefresh);
        Bukkit.getMessenger().registerOutgoingPluginChannel(plugin, CHANNEL);
        Bukkit.getMessenger().registerOutgoingPluginChannel(plugin, LEGACY_CHANNEL);
        Bukkit.getPluginManager().registerEvents(this, plugin);
        pollTask = Bukkit.getScheduler().runTaskTimer(plugin, this::poll, 1L, 5L);
    }

    void stop() {
        if (subscribedRescue != null) subscribedRescue.forgetCompanionState(companionRefresh);
        subscribedRescue = null;
        if (pollTask != null) pollTask.cancel();
        Bukkit.getMessenger().unregisterOutgoingPluginChannel(plugin, CHANNEL);
        Bukkit.getMessenger().unregisterOutgoingPluginChannel(plugin, LEGACY_CHANNEL);
        lastStates.clear();
        lastValidRpg.clear();
        pendingInitial.clear();
        localizedNames.clear();
    }

    @EventHandler public void onJoin(PlayerJoinEvent event) {
        Player player = event.getPlayer();
        lastStates.remove(player.getUniqueId());
        scheduleInitial(player);
    }

    @EventHandler public void onQuit(PlayerQuitEvent event) {
        lastStates.remove(event.getPlayer().getUniqueId());
        lastValidRpg.remove(event.getPlayer().getUniqueId());
        pendingInitial.remove(event.getPlayer().getUniqueId());
    }

    @EventHandler public void onRegister(PlayerRegisterChannelEvent event) {
        Player player = event.getPlayer();
        if (!CHANNEL.equals(event.getChannel()) && !LEGACY_CHANNEL.equals(event.getChannel())) return;
        scheduleInitial(player);
    }

    private void scheduleInitial(Player player) {
        UUID id = player.getUniqueId();
        if (!pendingInitial.add(id)) return;
        Bukkit.getScheduler().runTaskLater(plugin, () -> {
            pendingInitial.remove(id);
            if (player.isOnline()) publish(player, true);
        }, 1L);
    }

    private void poll() {
        for (Player player : Bukkit.getOnlinePlayers()) publish(player, false);
    }

    private void publish(Player player, boolean force) {
        if (!player.isOnline()) return;
        Set<String> listening = player.getListeningPluginChannels();
        if (!listening.contains(CHANNEL) && !listening.contains(LEGACY_CHANNEL)) return;
        Player observed = plugin.observedPlayer(player);
        boolean observer = plugin.isObserver(player);
        Player subject = observer ? observed : player;
        JsonObject root;
        if (subject != null) root = buildState(subject, player);
        else {
            root = new JsonObject(); root.addProperty("schemaVersion", 1);
            root.add("mana", JsonNull.INSTANCE); root.add("skills", new JsonArray());
            root.add("abilities", new JsonArray());
        }
        JsonObject session = new JsonObject();
        session.addProperty("recipientUuid", player.getUniqueId().toString());
        session.addProperty("mode", observer ? "observer" : "self");
        session.addProperty("attached", subject != null);
        if (subject != null) {
            session.addProperty("playerUuid", subject.getUniqueId().toString());
            session.addProperty("playerName", subject.getName());
            session.addProperty("entityId", subject.getEntityId());
            session.addProperty("worldUuid", subject.getWorld().getUID().toString());
            session.addProperty("dimension", subject.getWorld().getKey().toString());
            session.addProperty("windowOpen", subject.getOpenInventory().getType() != org.bukkit.event.inventory.InventoryType.CRAFTING);
            session.addProperty("windowId", ((org.bukkit.craftbukkit.entity.CraftPlayer) subject).getHandle().containerMenu.containerId);
            JsonObject vitals = new JsonObject();
            vitals.addProperty("health", subject.getHealth());
            vitals.addProperty("maxHealth", subject.getAttribute(org.bukkit.attribute.Attribute.GENERIC_MAX_HEALTH).getValue());
            vitals.addProperty("absorption", subject.getAbsorptionAmount());
            vitals.addProperty("food", subject.getFoodLevel());
            vitals.addProperty("armor", subject.getAttribute(org.bukkit.attribute.Attribute.GENERIC_ARMOR).getValue());
            vitals.addProperty("oxygen", Math.max(0, Math.min(20, subject.getRemainingAir() / 15.0)));
            vitals.addProperty("inWater", subject.isInWater());
            vitals.addProperty("experienceLevel", subject.getLevel());
            vitals.addProperty("experienceProgress", subject.getExp());
            vitals.addProperty("quickBarSlot", subject.getInventory().getHeldItemSlot());
            root.add("vitals", vitals);
        }
        root.add("viewerSession", session);
        byte[] payload = encodeBounded(root);
        if (payload == null) return;
        String json = new String(payload, StandardCharsets.UTF_8);
        // Registered viewers receive the generic channel; old-only viewers also
        // receive the compatibility alias, which Paper delivers to their channel.
        boolean mirrorLegacy = usesLegacyChannel(player);
        String route = mirrorLegacy ? CHANNEL + "+" + LEGACY_CHANNEL : CHANNEL;
        long now = System.currentTimeMillis();
        LastState last = lastStates.get(player.getUniqueId());
        if (!force && last != null && json.equals(last.json()) && route.equals(last.route())
                && now - last.sentAt() < HEARTBEAT_MS) return;
        player.sendPluginMessage(plugin, CHANNEL, payload);
        if (mirrorLegacy) player.sendPluginMessage(plugin, LEGACY_CHANNEL, payload);
        lastStates.put(player.getUniqueId(), new LastState(json, route, now));
    }

    private boolean usesLegacyChannel(Player player) {
        Set<String> listening = player.getListeningPluginChannels();
        return listening.contains(LEGACY_CHANNEL) && !listening.contains(CHANNEL);
    }

    private JsonObject buildState(Player player, Player recipient) {
        JsonObject root = new JsonObject();
        root.addProperty("schemaVersion", 1);
        if(plugin.nativeRpg().selected()){
            JsonObject nativeState=plugin.nativeRpg().viewerState(player);
            boolean available = nativeState.has("available") && nativeState.get("available").getAsBoolean();
            long now = System.currentTimeMillis();
            if (available) {
                if (nativeState.has("combat") && !nativeState.has("class")) {
                    nativeState.add("class", nativeState.get("combat").deepCopy());
                }
                if (nativeState.has("economy") && nativeState.get("economy").isJsonObject()
                        && nativeState.getAsJsonObject("economy").has("balance") && !nativeState.has("balance")) {
                    nativeState.add("balance", nativeState.getAsJsonObject("economy").get("balance").deepCopy());
                }
                com.google.gson.JsonElement manaEl = nativeState.has("mana") ? nativeState.get("mana").deepCopy() : JsonNull.INSTANCE;
                root.add("mana", manaEl);
                root.add("skills", new JsonArray());
                root.add("abilities", plugin.nativeRpg().abilities(player, nativeState));
                nativeState.remove("abilities");
                root.add("rpg", nativeState);
                lastValidRpg.put(player.getUniqueId(), new CachedRpg(nativeState.deepCopy(), manaEl.deepCopy(), now));
            } else {
                CachedRpg cached = lastValidRpg.get(player.getUniqueId());
                if (cached != null && now - cached.at() <= RPG_CACHE_MS) {
                    JsonObject fallbackRpg = cached.rpg().deepCopy();
                    fallbackRpg.addProperty("stale", true);
                    root.add("mana", cached.mana().deepCopy());
                    root.add("skills", new JsonArray());
                    root.add("abilities", plugin.nativeRpg().abilities(player, fallbackRpg));
                    root.add("rpg", fallbackRpg);
                } else {
                    root.add("mana", nativeState.has("mana") ? nativeState.get("mana") : JsonNull.INSTANCE);
                    root.add("skills", new JsonArray());
                    root.add("abilities", plugin.nativeRpg().abilities(player, nativeState));
                    nativeState.remove("abilities");
                    root.add("rpg", nativeState);
                }
            }
            root.add("foundation",FoundationGrowth.view(player));
            if(plugin.trialRescue()!=null)root.add("rescue",plugin.trialRescue().state(player, recipient));
            root.addProperty("keepInventory",Boolean.TRUE.equals(player.getWorld().getGameRuleValue(org.bukkit.GameRule.KEEP_INVENTORY)));
        }else{
            SkillsUser user=AuraSkillsApi.get().getUser(player.getUniqueId());
            boolean loaded=user!=null&&user.isLoaded();JsonObject mana=new JsonObject();
            if(loaded){mana.addProperty("current",finite(user.getMana()));mana.addProperty("max",finite(user.getMaxMana()));}
            root.add("mana",loaded?mana:JsonNull.INSTANCE);root.add("skills",loaded?skills(user):new JsonArray());
            root.add("abilities",abilities(player,loaded?user:null));
            if(plugin.professions()!=null)root.add("profession",plugin.professions().state(player));
        }
        String companionRaw = CompanionTravelAccess.viewerCompanionSummary(player);
        if (companionRaw != null && !companionRaw.isBlank()) {
            try {
                root.add("companion", com.google.gson.JsonParser.parseString(companionRaw).getAsJsonObject());
            } catch (RuntimeException ignored) {}
        }
        if (plugin.skillAssessments() != null) root.add("academy",plugin.skillAssessments().summary(player));
        root.add("equipmentEffects", DungeonGearAura.effects(player));
        return root;
    }

    String snapshot(Player player){
        if(!Bukkit.isPrimaryThread())throw new IllegalStateException("main thread required");
        JsonObject state=buildState(player, null);state.addProperty("playerUuid",player.getUniqueId().toString());
        byte[] payload=encodeBounded(state);
        if(payload==null)throw new IllegalStateException("viewer state too large");
        return new String(payload,StandardCharsets.UTF_8);
    }

    private JsonArray skills(SkillsUser user) {
        JsonArray result = new JsonArray();
        var api = AuraSkillsApi.get();
        List<Skill> all = new ArrayList<>(api.getGlobalRegistry().getSkills());
        all.sort(Comparator.comparing(skill -> id(skill.getId())));
        for (Skill skill : all) {
            if (result.size() >= MAX_ENTRIES) break;
            String skillId = id(skill.getId());
            if (!skill.isEnabled() || !VALID_ID.matcher(skillId).matches()) continue;
            try {
                int level = Math.max(0, user.getSkillLevel(skill));
                boolean capped = level >= skill.getMaxLevel();
                int required = capped ? 0 : Math.max(0, api.getXpRequirements().getXpRequired(skill, level + 1));
                double xp = capped ? 0 : Math.max(0, finite(user.getSkillXp(skill)));
                JsonObject entry = new JsonObject();
                entry.addProperty("id", skillId);
                entry.addProperty("name", localizedName("skill", skillId,
                        () -> skill.getDisplayName(LABEL_LOCALE)));
                entry.addProperty("level", level);
                entry.addProperty("xp", xp);
                entry.addProperty("requiredXp", required);
                result.add(entry);
            } catch (IllegalArgumentException ignored) {
                // An enabled registry skill may not be loaded for this player yet.
            }
        }
        return result;
    }

    private JsonArray abilities(Player player, SkillsUser user) {
        if(plugin.nativeRpg().selected())return plugin.nativeRpg().abilities(player);
        JsonArray result = new JsonArray();
        addAbility(result, "mycli:starbolt", "星芒箭", plugin.mastery().rank(player, "starbolt"), combatSpells.remainingCooldownMs(player, "starbolt"));
        addAbility(result, "mycli:frostnova", "霜环", plugin.mastery().rank(player, "frostnova"), combatSpells.remainingCooldownMs(player, "frostnova"));
        addAbility(result, "mycli:flamewave", "焰浪", plugin.mastery().rank(player, "flamewave"), combatSpells.remainingCooldownMs(player, "flamewave"));
        addAbility(result, "mycli:prospect", "探矿术", plugin.mastery().rank(player, "prospect"), prospectingSpell.remainingCooldownMs(player));
        addAbility(result, "mycli:leap", "跃空术", plugin.mastery().rank(player, "leap"), utilitySpells.remainingCooldownMs(player, "leap"));
        addAbility(result, "mycli:flight", "飞行术", plugin.mastery().rank(player, "flight"), utilitySpells.remainingCooldownMs(player, "flight"));
        addAbility(result, "mycli:sense", "探敌术", plugin.mastery().rank(player, "sense"), utilitySpells.remainingCooldownMs(player, "sense"));
        addAbility(result, "mycli:heal", "范围治疗", 1, plugin.remainingBuiltinCooldownMs(player, "heal"));
        Set<String> seen = new HashSet<>(Set.of("mycli:starbolt", "mycli:frostnova", "mycli:flamewave",
                "mycli:prospect", "mycli:leap", "mycli:flight", "mycli:golem", "mycli:sense"));
        addMagicSpells(result, player, seen);
        if (plugin.professions() != null) for (var skill : plugin.professions().skills()) {
            if (plugin.professions().denial(player, skill, false).equals("ready"))
                addAbility(result, "mycli:" + skill.id(), skill.title(), plugin.professions().level(player,skill.id()), plugin.professions().remaining(player, skill.id()));
        }
        if (plugin.professions()!=null && plugin.professions().ledger.ready()) for (int i=result.size()-1;i>=0;i--) {
            String id=result.get(i).getAsJsonObject().get("id").getAsString(); id=id.substring(id.indexOf(':')+1);
            if (id.startsWith("conjure_")) id="give";
            if (SpellGuide.baseIds().contains(id) && plugin.professions().level(player,id)==0) result.remove(i);
        }
        if (user == null) return result;

        var registry = AuraSkillsApi.get().getGlobalRegistry();
        List<ManaAbility> manaAbilities = new ArrayList<>(registry.getManaAbilities());
        manaAbilities.sort(Comparator.comparing(ability -> id(ability.getId())));
        for (ManaAbility ability : manaAbilities) {
            if (result.size() >= MAX_ENTRIES) break;
            String abilityId = id(ability.getId());
            if (!ability.isEnabled() || !VALID_ID.matcher(abilityId).matches()) continue;
            try {
                int level = user.getManaAbilityLevel(ability);
                if (level > 0 && seen.add(abilityId))
                    addAbility(result, abilityId, localizedName("mana-ability", abilityId,
                            () -> ability.getDisplayName(LABEL_LOCALE)), level, null);
            } catch (IllegalArgumentException ignored) {
                // The registry can contain enabled abilities absent from this user's loaded skill set.
            }
        }
        List<Ability> passiveAbilities = new ArrayList<>(registry.getAbilities());
        passiveAbilities.sort(Comparator.comparing(ability -> id(ability.getId())));
        for (Ability ability : passiveAbilities) {
            if (result.size() >= MAX_ENTRIES) break;
            String abilityId = id(ability.getId());
            if (!ability.isEnabled() || !VALID_ID.matcher(abilityId).matches()) continue;
            try {
                int level = user.getAbilityLevel(ability);
                if (level > 0 && seen.add(abilityId))
                    addAbility(result, abilityId, localizedName("ability", abilityId,
                            () -> ability.getDisplayName(LABEL_LOCALE)), level, null);
            } catch (IllegalArgumentException ignored) {
                // The registry can contain enabled abilities absent from this user's loaded skill set.
            }
        }
        return result;
    }

    private void addMagicSpells(JsonArray result, Player player, Set<String> seen) {
        if (!MagicSpells.isLoaded()) return;
        Spellbook spellbook = MagicSpells.getSpellbook(player);
        if (spellbook == null) return;
        List<Spell> spells = new ArrayList<>(spellbook.getSpells());
        spells.sort(Comparator.comparing(spell -> spell.getInternalName().toLowerCase(Locale.ROOT)));
        for (Spell spell : spells) {
            if (result.size() >= MAX_ENTRIES) break;
            if (spell.isHelperSpell()) continue;
            if (spell.getInternalName().equalsIgnoreCase("heal")) continue;
            String spellId = "magicspells:" + spell.getInternalName().toLowerCase(Locale.ROOT);
            if (!VALID_ID.matcher(spellId).matches() || !seen.add(spellId)) continue;
            float remainingSeconds = spell.getCooldown(player);
            Long cooldownMs = Float.isFinite(remainingSeconds)
                    ? Math.max(0L, (long) Math.ceil(remainingSeconds * 1000.0)) : null;
            addAbility(result, spellId, spell.getName(), 1, cooldownMs);
        }
    }

    private void addAbility(JsonArray result, String abilityId, String label, int level, Long cooldownMs) {
        if (result.size() >= MAX_ENTRIES || !VALID_ID.matcher(abilityId).matches()) return;
        JsonObject entry = new JsonObject();
        entry.addProperty("id", abilityId);
        entry.addProperty("name", name(label, abilityId));
        entry.addProperty("level", level);
        if (cooldownMs == null) entry.add("cooldownMs", JsonNull.INSTANCE);
        else entry.addProperty("cooldownMs", Math.max(0L, cooldownMs));
        result.add(entry);
    }

    private String id(NamespacedId id) {
        return (id.getNamespace() + ":" + id.getKey()).toLowerCase(Locale.ROOT);
    }

    private String localizedName(String type, String id, Supplier<String> resolve) {
        // AuraSkills 2.4 creates a new MessageKey identity for each display-name
        // lookup. Resolve fixed Chinese labels once per registry entry, rather
        // than growing its message cache on every player/HUD update.
        return localizedNames.computeIfAbsent(new LabelKey(type, id),
                ignored -> name(resolve.get(), id));
    }

    private String name(String label, String fallback) {
        if (label == null || label.isBlank()) return fallback;
        String plain = ChatColor.stripColor(label).trim();
        if (plain.isEmpty()) return fallback;
        int end = plain.offsetByCodePoints(0, Math.min(64, plain.codePointCount(0, plain.length())));
        return plain.substring(0, end);
    }

    private double finite(double value) { return Double.isFinite(value) ? value : 0.0; }

    private byte[] encodeBounded(JsonObject root) {
        byte[] payload = root.toString().getBytes(StandardCharsets.UTF_8);
        JsonArray abilities = root.getAsJsonArray("abilities");
        JsonArray skills = root.getAsJsonArray("skills");
        while (payload.length > MAX_BYTES && abilities.size() > 0) {
            abilities.remove(abilities.size() - 1);
            payload = root.toString().getBytes(StandardCharsets.UTF_8);
        }
        while (payload.length > MAX_BYTES && skills.size() > 0) {
            skills.remove(skills.size() - 1);
            payload = root.toString().getBytes(StandardCharsets.UTF_8);
        }
        if (payload.length > MAX_BYTES) {
            plugin.getLogger().warning("Viewer state exceeds 16384 bytes even without entries; not sent.");
            return null;
        }
        return payload;
    }
}
