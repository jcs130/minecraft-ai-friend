package local.tlmcompat.hybrid;

import com.github.tartaricacid.touhoulittlemaid.api.event.MaidHurtTarget;
import com.github.tartaricacid.touhoulittlemaid.api.task.IAttackTask;
import com.github.tartaricacid.touhoulittlemaid.entity.passive.EntityMaid;
import com.github.tartaricacid.touhoulittlemaid.entity.task.TaskManager;
import com.github.tartaricacid.touhoulittlemaid.init.InitEntities;
import com.google.gson.JsonObject;
import java.lang.reflect.Method;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.EnumMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.function.Consumer;
import local.tlmcompat.hybrid.MaidGuardDecision.Mode;
import local.tlmcompat.hybrid.MaidGuardLoadout.Weapon;
import net.minecraft.core.registries.BuiltInRegistries;
import net.minecraft.core.component.DataComponents;
import net.minecraft.nbt.CompoundTag;
import net.minecraft.world.entity.EquipmentSlot;
import net.minecraft.world.entity.Mob;
import net.minecraft.world.entity.NeutralMob;
import net.minecraft.world.entity.ai.memory.MemoryModuleType;
import net.minecraft.world.entity.monster.Enemy;
import net.minecraft.world.entity.projectile.Projectile;
import net.minecraft.world.entity.schedule.Activity;
import net.minecraft.world.item.ItemStack;
import net.neoforged.neoforge.common.NeoForge;
import net.neoforged.neoforge.event.entity.EntityJoinLevelEvent;
import net.neoforged.neoforge.event.entity.living.LivingIncomingDamageEvent;
import org.bukkit.Bukkit;
import org.bukkit.GameMode;
import org.bukkit.Location;
import org.bukkit.NamespacedKey;
import org.bukkit.craftbukkit.entity.CraftPlayer;
import org.bukkit.entity.Player;

/** One controller for the original companion; the fast scorer only ranks the local choices. */
final class NativeMaidCompanionSupport implements AutoCloseable {
    private static final String TASK_TAG = "qiandengji_auto_defence_task";
    private static final String SWAP_TAG = "qiandengji_guard_equipment";
    private static final String PROJECTILE_TAG = "qiandengji_guard_projectile";
    private static final NamespacedKey VORTEX_INSTANCE = new NamespacedKey("vortexrpg", "dungeon_instance_id");
    private static final long QUIET = 5_000_000_000L;
    private static final long MIN_QUERY_INTERVAL = 2_000_000_000L;
    private static final long MAX_REPLY_AGE = 1_500_000_000L;
    private final HybridMaidPlugin plugin;
    private final NativeMaidMagicSupport magic;
    boolean travelMana(EntityMaid maid, int cost, boolean spend) {
        return magic != null && magic.travelMana(maid, cost, spend);
    }
    private final MaidGuardDecision decision;
    private final Consumer<MaidHurtTarget.Pre> beforeMelee;
    private final Consumer<LivingIncomingDamageEvent> beforeDamage;
    private final Consumer<com.github.tartaricacid.touhoulittlemaid.api.event.MaidAttackEvent> beforeMaidHurt;
    private final Map<UUID, Long> protectionNotices = new java.util.HashMap<>();
    private final Consumer<net.neoforged.neoforge.event.entity.living.LivingDamageEvent.Post> afterDamage;
    private final Consumer<EntityJoinLevelEvent> onProjectile;
    private final Method dungeonCombat;
    private final Method dungeonPosition;
    private final Method rescueTarget;
    private final Method trialDamage;
    private final Consumer<com.github.tartaricacid.touhoulittlemaid.api.event.MaidAttackEvent> onTrialHit;
    private final org.bukkit.scheduler.BukkitTask guardPulse;
    private UUID rescuing;
    boolean rescuing(EntityMaid maid){return maid.getUUID().equals(rescuing);}
    boolean rescueEligible(EntityMaid maid,Player owner){return eligible(maid,owner)&&maid.getHealth()>0
        && (automaticTask(maid)||maid.getTask().getUid().toString().equals(MaidCompanionActions.IDLE));}
    private Location rescueTarget(EntityMaid maid,Player owner){
        if(rescueTarget==null)return null;
        try{return (Location)rescueTarget.invoke(null,owner,maid.getBukkitEntity());}
        catch(ReflectiveOperationException|LinkageError unavailable){return null;}
    }
    // The existing brain routing admits one configured original maid.
    private Guard guard = new Guard();

    NativeMaidCompanionSupport(HybridMaidPlugin plugin) {
        this.plugin = plugin;
        magic = NativeMaidMagicSupport.create(plugin);
        dungeonCombat = dungeonAccess("mayGuardDungeonTarget", Player.class, org.bukkit.entity.Entity.class, org.bukkit.entity.Entity.class);
        dungeonPosition = dungeonAccess("companionCombatPosition", Player.class, Location.class);
        rescueTarget = dungeonAccess("companionRescueTarget", Player.class, org.bukkit.entity.LivingEntity.class);
        trialDamage = dungeonAccess("companionTrialDamage", Player.class, org.bukkit.entity.LivingEntity.class,
                org.bukkit.entity.Entity.class, double.class);
        var config = plugin.getConfig();
        int port = config.getInt("companion.system-one-port", 8090);
        decision = config.getBoolean("companion.system-one", true) && port > 0 && port <= 65535
            ? new MaidGuardDecision(port) : null;
        // First statement of the original hurt(): no damage, knockback, hurt animation or weapon wear follows.
        beforeMaidHurt = event -> {
            var attacker = event.getMaid().getOwnerUUID() == null ? null : MaidPlayerDamage.responsiblePlayer(event.getSource());
            if (attacker == null) return;
            event.setCanceled(true);
            long now = System.nanoTime();
            Long last = protectionNotices.get(attacker.getUUID());
            if (Bukkit.isPrimaryThread() && (last == null || now - last >= QUIET) && attacker.getBukkitEntity() instanceof Player notified) {
                if (protectionNotices.size() > 256) protectionNotices.clear();
                protectionNotices.put(attacker.getUUID(), now);
                notified.sendActionBar(net.kyori.adventure.text.Component.text("女仆受到保护，玩家无法伤害她"));
            }
        };
        beforeMelee = event -> {
            var maid = event.getMaid();
            if (automaticTask(maid) && !canHit(maid, event.getTarget())) {
                event.setCanceled(true);
                clearTarget(maid);
            }
        };
        beforeDamage = event -> {
            var source = event.getSource();
            boolean scopedProjectile = source.getDirectEntity() instanceof Projectile shot && shot.getTags().contains(PROJECTILE_TAG);
            if (scopedProjectile && !(source.getEntity() instanceof EntityMaid)) event.setCanceled(true);
            if (source.getEntity() instanceof EntityMaid maid && (scopedProjectile || automaticTask(maid))
                    && (!automaticTask(maid) || !canHit(maid, event.getEntity()))) event.setCanceled(true);
        };
        afterDamage = event -> {
            if (!Bukkit.isPrimaryThread() || event.getNewDamage() <= 0) return;
            if (event.getSource().getEntity() instanceof EntityMaid maid
                    && plugin.sharedDialogueEnabled(maid) && event.getEntity() instanceof Mob target
                    && !(target.getBukkitEntity() instanceof Player) && !target.getBukkitEntity().hasMetadata("NPC")) {
                String mode = guard.mode == null ? "MELEE" : guard.mode.name();
                if(guard.maid==maid){guard.hits++;guard.lastHit=Instant.now();}
                    plugin.companionHit(maid,target,mode,event.getNewDamage());
            }
        };
        onProjectile = event -> {
            if (!event.getLevel().isClientSide() && event.getEntity() instanceof Projectile shot
                    && shot.getOwner() instanceof EntityMaid maid && automaticTask(maid)) shot.addTag(PROJECTILE_TAG);
        };
        onTrialHit = event -> {
            var body=event.getMaid();
            if(!Bukkit.isPrimaryThread() || trialDamage==null || !body.isInvulnerable()
                    || !(event.getSource().getEntity() instanceof Mob mob)
                    || !authoredMob(mob) || !plugin.sharedDialogueEnabled(body))return;
            Player partner=owner(body);
            if(partner==null)return;
            try {
                if(Boolean.TRUE.equals(trialDamage.invoke(null,partner,body.getBukkitEntity(),mob.getBukkitEntity(),
                        (double)event.getAmount())))event.setCanceled(true);
            } catch(ReflectiveOperationException|LinkageError failure) {
                plugin.getLogger().warning("Companion hit unavailable: "+failure.getClass().getSimpleName());
            }
        };
        // Only the already selected active body. No roster walk, chunk loads or extra inference loop.
        guardPulse=Bukkit.getScheduler().runTaskTimer(plugin,this::guardPulse,5,5);
        NeoForge.EVENT_BUS.addListener(net.neoforged.bus.api.EventPriority.LOWEST, false, onTrialHit);
        NeoForge.EVENT_BUS.addListener(net.neoforged.bus.api.EventPriority.HIGHEST, false, beforeMaidHurt);
        NeoForge.EVENT_BUS.addListener(net.neoforged.bus.api.EventPriority.HIGHEST, false, beforeMelee);
        NeoForge.EVENT_BUS.addListener(net.neoforged.bus.api.EventPriority.HIGHEST, false, beforeDamage);
        NeoForge.EVENT_BUS.addListener(onProjectile);
        NeoForge.EVENT_BUS.addListener(afterDamage);
    }

    @Override public void close() {
        guardPulse.cancel();
        NeoForge.EVENT_BUS.unregister(onTrialHit);
        NeoForge.EVENT_BUS.unregister(beforeMaidHurt);
        NeoForge.EVENT_BUS.unregister(beforeMelee);
        NeoForge.EVENT_BUS.unregister(beforeDamage);
        NeoForge.EVENT_BUS.unregister(onProjectile);
        NeoForge.EVENT_BUS.unregister(afterDamage);
        if (decision != null) decision.close();
    }

    private static boolean automaticTask(EntityMaid maid) {
        return maid.getTask() instanceof IAttackTask
            && maid.getPersistentData().getString(TASK_TAG).equals(maid.getTask().getUid().toString());
    }

    private boolean canHit(EntityMaid maid, net.minecraft.world.entity.Entity entity) {
        Player owner = owner(maid);
        return plugin.sharedDialogueEnabled(maid) && eligible(maid, owner) && !lowHealth(maid)
            && entity instanceof Mob mob && hostile(maid, owner, mob)
            && ((IAttackTask) maid.getTask()).canAttack(maid, mob);
    }

    private boolean hostile(EntityMaid maid, Player owner, Mob mob) {
        if (mob == maid || !mob.isAlive() || maid.distanceToSqr(mob) > GuardTactics.RANGE*GuardTactics.RANGE) return false;
        var entity = mob.getBukkitEntity();
        if (entity.getPersistentDataContainer().has(VORTEX_INSTANCE)) return false;
        boolean siteMob = authoredMob(mob);
        if (siteMob && !currentDungeonTarget(maid, owner, mob)) return false;
        var target = mob.getTarget();
        boolean attackingPartner = target != null && (target == maid || target.getUUID().equals(maid.getOwnerUUID()));
        if(!GuardTactics.engaged(maid.distanceToSqr(mob),attackingPartner,siteMob))return false;
        return MaidCompanionPolicy.hostileCandidate(attackingPartner || siteMob, mob instanceof Enemy, mob instanceof NeutralMob,
            maid.isAlliedTo(mob), !mob.isNoAi() && !mob.isInvulnerable() && !entity.hasMetadata("NPC"),
            maid.hasLineOfSight(mob), true, true);
    }

    private static boolean authoredMob(Mob mob) {
        var tags = mob.getBukkitEntity().getScoreboardTags();
        return tags.contains("afu_site_dungeon") || tags.contains("afu_dungeon_mob");
    }

    private static Method dungeonAccess(String name, Class<?>... parameters) {
        var game = Bukkit.getPluginManager().getPlugin("AgentFriend");
        if (game == null) return null;
        try {
            return Class.forName("org.afuhome.agentfriend.CompanionTravelAccess", false, game.getClass().getClassLoader())
                .getMethod(name, parameters);
        } catch (ReflectiveOperationException | LinkageError unavailable) {
            return null;
        }
    }

    boolean combatPosition(Player owner, Location position) {
        if (dungeonPosition == null) return false;
        try {
            return Boolean.TRUE.equals(dungeonPosition.invoke(null, owner, position));
        } catch (ReflectiveOperationException | LinkageError unavailable) {
            return false;
        }
    }

    boolean closingIn(EntityMaid maid) { return guard.maid == maid && guard.closingIn; }
    boolean workPending(EntityMaid maid) {
        return rescuing(maid) || guard.maid == maid && (guard.pending != null || guard.closingIn);
    }

    JsonObject provisionStaff(EntityMaid maid) {
        if (magic == null) throw new local.tlmcompat.core.CompatibilityException("rpg_unavailable", "Vortex 法杖服务未就绪。");
        return magic.provisionStaff(maid);
    }

    private boolean shouldCloseIn(EntityMaid maid, Player owner) {
        if (maid.getBukkitEntity().getLocation().distanceSquared(owner.getLocation()) <= 16) return false;
        if (MaidCompanionActions.activeGuardOrder(maid)) return true;
        if (!guardWeaponReady(maid)) return false;
        return combatPosition(owner, owner.getLocation()) || visibleAttackOnPartner(maid,owner);
    }

    boolean visibleAttackOnPartner(EntityMaid maid,Player owner){
        if (!(owner instanceof CraftPlayer craft)) return false;
        var body = craft.getHandle();
        return !body.level().getEntitiesOfClass(Mob.class, body.getBoundingBox().inflate(6), mob ->
            mob.isAlive() && mob.getTarget() == body && body.hasLineOfSight(mob)
                && !maid.isAlliedTo(mob) && !mob.isNoAi() && !mob.isInvulnerable()
                && !mob.getBukkitEntity().hasMetadata("NPC")
                && !authoredMob(mob) && !mob.getBukkitEntity().getPersistentDataContainer().has(VORTEX_INSTANCE)).isEmpty();
    }

    UUID visibleThreat(EntityMaid maid, Player owner) {
        if (!owner.getWorld().equals(maid.getBukkitEntity().getWorld()) || lowHealth(maid)) return null;
        return maid.level().getEntitiesOfClass(Mob.class, maid.getBoundingBox().inflate(GuardTactics.RANGE), mob -> hostile(maid,owner,mob))
            .stream().min(Comparator.comparing((Mob mob)->!attacksPartner(maid,mob)).thenComparingDouble(maid::distanceToSqr))
            .map(Mob::getUUID).orElse(null);
    }

    private boolean currentDungeonTarget(EntityMaid maid, Player owner, Mob mob) {
        if (owner == null || dungeonCombat == null) return false;
        try {
            return Boolean.TRUE.equals(dungeonCombat.invoke(null, owner, maid.getBukkitEntity(), mob.getBukkitEntity()));
        } catch (ReflectiveOperationException | LinkageError unavailable) {
            return false;
        }
    }

    private static void clearTarget(EntityMaid maid) {
        maid.getBrain().eraseMemory(MemoryModuleType.ATTACK_TARGET);
        maid.getBrain().eraseMemory(MemoryModuleType.WALK_TARGET);
        maid.getBrain().eraseMemory(MemoryModuleType.PATH);
        maid.getNavigation().stop();
    }

    private static Player owner(EntityMaid maid) {
        return maid.getOwnerUUID() == null ? null : Bukkit.getPlayer(maid.getOwnerUUID());
    }

    static IAttackTask weaponTask(EntityMaid maid) { return MaidGuardLoadout.equippedNativeTask(maid); }

    private static int partnerRange(EntityMaid maid) {
        try { return Math.max(16, NativeMaidFollowSupport.limits(maid).stopWithin() + 8); }
        catch (IllegalArgumentException invalid) { return 16; }
    }

    private boolean eligible(EntityMaid maid, Player owner) {
        int range = owner != null && combatPosition(owner, owner.getLocation()) ? Math.max(32, partnerRange(maid)) : partnerRange(maid);
        return owner != null && owner.isOnline() && !owner.isDead() && owner.getGameMode() != GameMode.SPECTATOR
            && owner.getWorld().equals(maid.getBukkitEntity().getWorld())
            && owner.getLocation().distanceSquared(maid.getBukkitEntity().getLocation()) <= range * range
            && maid.isAlive() && !maid.isRemoved() && !maid.isNoAi() && !maid.isMaidInSittingPose()
            && !maid.isHomeModeEnable() && !maid.isSleeping() && !maid.isPassenger() && maid.canBrainMoving()
            && !plugin.editingMaidInventory(maid) && !plugin.workshops().busy(maid.getUUID());
    }

    private static boolean lowHealth(EntityMaid maid) { return maid.getHealth() <= maid.getMaxHealth() * .3F; }

    void manual(EntityMaid maid) {
        if (!plugin.sharedDialogueEnabled(maid)) return;
        stopNative(maid);
        if (!plugin.editingMaidInventory(maid)) restoreHand(maid);
        clearPlan(maid);
    }

    void equipmentChanged(EntityMaid maid) {
        if (!plugin.sharedDialogueEnabled(maid)) return;
        stopNative(maid);
        if (!validSwap(maid, maid.getPersistentData().getCompound(SWAP_TAG)))
            maid.getPersistentData().remove(SWAP_TAG);
        clearPlan(maid);
    }

    private static void stopNative(EntityMaid maid) {
        if (automaticTask(maid)) {
            clearTarget(maid);
            maid.stopUsingItem();
            maid.setTask(TaskManager.getIdleTask());
        }
        maid.getPersistentData().remove(TASK_TAG);
    }

    private void clearPlan(EntityMaid maid) {
        if (guard.maid != maid) return;
        guard.pending = null;
        guard.plan = null;
        guard.requested = null;
        guard.mode = null;
        guard.target = null;
        guard.selectedAt = 0;
        guard.lastThreat = 0;
        guard.closingIn = false;
        guard.state = "following_ready";
    }

    private void guardPulse() {
        EntityMaid maid=guard.maid;
        if(maid==null||maid.isRemoved()||!maid.isAlive()||!plugin.nativeGuard(maid.getUUID())
                || !plugin.sharedDialogueEnabled(maid)
                || local.qdj.maids.brain.ResidentBodyAccess.managesCompanionMovement(maid.getUUID()))return;
        var partner=owner(maid);
        if(partner==null||!eligible(maid,partner)||!rescueEligible(maid,partner))return;
        // Normal upkeep, mana and blocked cases stay on the existing one-second timer.
        // Only a new threat or range crossing can interrupt it.
        if(guard.lastPoll==Bukkit.getCurrentTick()||rescuing(maid))return;
        var candidates=threats(maid,partner);
        if(!candidates.isEmpty()){
            var first=candidates.getFirst();
            if(!first.getUUID().equals(guard.observedTarget)||band(maid,first)!=guard.observedBand)tick(maid);
        }
    }
    void tick(EntityMaid maid) {
        if(plugin.nativeExclusive(maid.getUUID())&&!plugin.nativeGuard(maid.getUUID()))return;
        if (!plugin.sharedDialogueEnabled(maid)) return;
        if (guard.maid != maid) {
            guard = new Guard();
            guard.maid = maid;
        }
        Player owner = owner(maid);
        if(guard.lastPoll==Bukkit.getCurrentTick())return;
        guard.lastPoll=Bukkit.getCurrentTick();
        rescuing=null;
        guard.closingIn = false;
        boolean manualTask = !automaticTask(maid) && !maid.getTask().getUid().toString().equals(MaidCompanionActions.IDLE);
        Location rescue=manualTask||!rescueEligible(maid,owner)?null:rescueTarget(maid,owner);
        if (manualTask || !eligible(maid, owner) || lowHealth(maid) && rescue==null) {
            stopNative(maid);
            if (!plugin.editingMaidInventory(maid) && !plugin.workshops().busy(maid.getUUID())) restoreHand(maid);
            clearPlan(maid);
            guard.state = manualTask ? "owner_selected_task" : lowHealth(maid) ? "recovering_near_owner" : "paused_by_owner_or_world";
            return;
        }

        if(rescue!=null){
            stopNative(maid);restoreHand(maid);clearPlan(maid);rescuing=maid.getUUID();
            guard.state="rescuing_teammate";
            if(maid.getBukkitEntity().getLocation().distanceSquared(rescue)>6.25)
                net.minecraft.world.entity.ai.behavior.BehaviorUtils.setWalkAndLookTargetMemories(maid,
                    new net.minecraft.core.BlockPos(rescue.getBlockX(),rescue.getBlockY(),rescue.getBlockZ()),.55F,2);
            else { maid.getNavigation().stop(); maid.getBrain().eraseMemory(MemoryModuleType.WALK_TARGET); }
            return;
        }
        long now = System.nanoTime();
        var threats = threats(maid, owner);
        guard.observedTarget=threats.isEmpty()?null:threats.getFirst().getUUID();
        guard.observedBand=threats.isEmpty()?-1:band(maid,threats.getFirst());
        if (threats.isEmpty()) {
            if (guard.lastThreat == 0 || now - guard.lastThreat >= QUIET) {
                stopNative(maid);
                restoreHand(maid);
                clearPlan(maid);
            } else if (automaticTask(maid) && maid.getTarget() != null) clearTarget(maid);
            guard.pending = null;
            guard.plan = null;
            guard.requested = null;
            guard.target = null;
            guard.closingIn = shouldCloseIn(maid, owner);
            guard.state = guard.closingIn ? "closing_in_to_guard" : "following_ready";
            return;
        }

        guard.lastThreat = now;
        var choices = new EnumMap<Mode, Candidate>(Mode.class);
        String blocked = "following_needs_weapon";
        for (Weapon weapon : MaidGuardLoadout.weapons(maid, magic)) {
            if (choices.containsKey(weapon.mode())) continue;
            if (weapon.staff() != null) {
                var opportunity = magic.prepare(maid, owner, weapon.staff(), threats);
                if (opportunity.attempt() != null)
                    choices.put(Mode.MAGIC, new Candidate(weapon, opportunity.attempt().enemy(), opportunity.attempt(), opportunity.selection()));
                else blocked = opportunity.state();
                continue;
            }
            for (Mob mob : threats) {
                if (weapon.task().canAttack(maid, mob)
                        && (weapon.mode()==Mode.MELEE || clearShot(maid,mob))) {
                    choices.put(weapon.mode(), new Candidate(weapon, mob, null));
                    break;
                }
            }
        }
        if (choices.isEmpty()) {
            // Leave an equipped staff ready during its cooldown, but drop an old native target.
            stopNative(maid);
            guard.pending = null;
            guard.plan = null;
            guard.closingIn = shouldCloseIn(maid, owner);
            guard.state = guard.closingIn ? "closing_in_to_guard" : blocked;
            return;
        }

        Mob nearest = threats.getFirst();
        var scene = new Scene(owner, maid.level().dimension().location().toString(), MaidCompanionActions.revision(maid),
            nearest.getUUID(), attacksPartner(maid, nearest), band(maid, nearest), Set.copyOf(choices.keySet()));
        if (!scene.equals(guard.plan)) guard.plan = null;
        Mode previous = guard.mode;
        Mode suggested = consumeDecision(scene, choices, now);
        if (suggested != null) {
            guard.plan = scene;
            guard.mode = suggested;
            guard.decisionAt = Instant.now();
        }
        Mode selected = guard.plan != null ? guard.mode : fallback(choices, maid, previous, now);
        var candidate = choices.get(selected);
        if (previous != selected) guard.selectedAt = now;
        guard.mode = selected;
        if (!use(maid, candidate)) {
            guard.plan = null;
            guard.requested = null;
            guard.state = "guard_equipment_changed";
            return;
        }
        if(previous!=selected)guard.changes++;
        guard.target = candidate.target.getUUID();
        if (candidate.attempt != null) {
            stopNative(maid);
            guard.state = magic.cast(maid, candidate.attempt, enemy -> hostile(maid, owner, enemy), candidate.selection).state();
            if (candidate.selection != null) magic.forecast(maid, owner, candidate.weapon.staff(), threats(maid, owner));
        } else {
            activateNative(maid, candidate);
            guard.state = "native_defence";
        }
        requestDecision(scene, choices, maid, nearest, now);
    }

    private static boolean clearShot(EntityMaid maid,Mob mob){
        var from=maid.getEyePosition();
        var to=mob.getEyePosition();
        return maid.level().getEntitiesOfClass(net.minecraft.world.entity.LivingEntity.class,
                new net.minecraft.world.phys.AABB(from,to).inflate(.5),
                e->e!=maid&&e!=mob&&e.isAlive()).stream().noneMatch(e->e.getBoundingBox().inflate(.3).clip(from,to).isPresent());
    }

    private List<Mob> threats(EntityMaid maid, Player owner) {
        var targets = new ArrayList<>(maid.level().getEntitiesOfClass(Mob.class,
                maid.getBoundingBox().inflate(GuardTactics.RANGE), mob -> hostile(maid, owner, mob)));
        targets.sort(Comparator.comparing((Mob mob) -> !attacksPartner(maid, mob)).thenComparingDouble(maid::distanceToSqr));
        return targets;
    }

    JsonObject castSpell(EntityMaid maid, Player owner, String spell) {
        if (magic == null || !plugin.sharedDialogueEnabled(maid)) return refusedSpell(maid, spell, "rpg_unavailable");
        if (!rescueEligible(maid, owner) || rescueTarget(maid, owner) != null) {
            return refusedSpell(maid, spell, "rpg_guard_unavailable");
        }
        var kit = MaidGuardLoadout.weapons(maid, magic).stream().filter(weapon -> weapon.staff() != null).findFirst().orElse(null);
        if (kit == null) return refusedSpell(maid, spell, "rpg_staff_required");
        var plan = magic.prepare(maid, owner, kit.staff(), threats(maid, owner), spell);
        if (plan.attempt() == null) return refusedSpell(maid, spell, plan.state());
        var attempt = plan.attempt();
        if (guard.maid != maid) {
            guard = new Guard();
            guard.maid = maid;
        }
        if (!use(maid, new Candidate(kit, attempt.enemy(), attempt))) return refusedSpell(maid, spell, "rpg_equipment_changed");
        stopNative(maid);
        guard.plan = null;
        guard.requested = null;
        guard.pending = null;
        guard.mode = Mode.MAGIC;
        guard.selectedAt = System.nanoTime();
        guard.target = attempt.enemy() == null ? null : attempt.enemy().getUUID();
        double manaBefore = attempt.availableMana();
        NativeMaidMagicSupport.Result result;
        try {
            result = magic.cast(maid, attempt, enemy -> hostile(maid, owner, enemy), null);
        } catch (RuntimeException | LinkageError failure) {
            // The legacy magic layer deducts mana before applying effects and may throw mid-cast.
            // Capture provable evidence here instead of letting a silent reason-only unknown freeze
            // the host forever. Never claim success, and never claim no-effect once mana was committed.
            boolean committed = magic.castCommitted(attempt);
            double manaAfter = attempt.availableMana();
            plugin.getLogger().warning("legacy cast interrupted maid=" + maid.getUUID() + " spell=" + spell
                    + " manaCommitted=" + committed + " manaBefore=" + manaBefore + " manaAfter=" + manaAfter
                    + " failure=" + failure.getClass().getName() + ": " + failure.getMessage());
            return LegacyCastFailure.evidence(spell, committed, manaBefore, manaAfter, failure);
        }
        guard.state = result.state();
        var observation = result.describe();
        if (!result.applied()) annotateRefusal(maid, observation, result.state());
        return observation;
    }

    private static JsonObject refusedSpell(EntityMaid maid, String spell, String state) {
        var result = new JsonObject();
        result.addProperty("spellId", spell);
        result.addProperty("state", state);
        result.addProperty("effectsApplied", false);
        annotateRefusal(maid, result, state);
        return result;
    }

    private static void annotateRefusal(EntityMaid maid, JsonObject result, String state) {
        result.addProperty("error", state);
        result.addProperty("message", switch (state) {
            case "rpg_staff_required" -> "先把真正的 Vortex 学徒法杖放进女仆可用背包槽或主手。";
            case "rpg_spell_level_required" -> "伙伴的 Vortex 等级尚未达到这个法术要求。";
            case "rpg_spell_cooldown" -> "法杖或该法术仍在冷却。";
            case "rpg_mana_low" -> "女仆的魔力不足，等她恢复。";
            case "rpg_no_clear_target" -> "附近没有合适的敌怪或可治疗队友，检查视线与距离。";
            case "rpg_hit_blocked" -> "法术没有造成可确认的伤害或治疗。";
            case "rpg_protected_area" -> "当前位置或目标受区域保护。";
            case "rpg_guard_unavailable", "paused_by_owner_or_world" -> "先结束驻守或手动工作，让女仆在同维度随行。倒地、救援与休整时暂停施法。";
            default -> "当前不能使用这个法术；从法杖技能表读取服务器提供的准确 ID。";
        });
        result.addProperty("nextStep", "/qdmaid context " + maid.getUUID() + " 查看 companion.rpg 后再决定。");
    }

    private static boolean attacksPartner(EntityMaid maid, Mob mob) {
        var target = mob.getTarget();
        return target != null && (target == maid || target.getUUID().equals(maid.getOwnerUUID()));
    }

    private static int band(EntityMaid maid, Mob mob) {
        if (mob.getY() - maid.getY() > 2) return 2;
        return maid.distanceToSqr(mob) <= 9 ? 0 : 1;
    }

    private Mode fallback(Map<Mode, Candidate> choices, EntityMaid maid, Mode previous, long now) {
        var melee = choices.get(Mode.MELEE);
        if (melee != null && GuardTactics.preferContact(maid.distanceToSqr(melee.target),
                band(maid,melee.target)==2, previous==Mode.MELEE)) return Mode.MELEE;
        if (previous != null && previous!=Mode.MELEE && choices.containsKey(previous)
                && now - guard.selectedAt < MIN_QUERY_INTERVAL) return previous;
        if (choices.containsKey(Mode.MAGIC)) return Mode.MAGIC;
        return choices.containsKey(Mode.RANGED) ? Mode.RANGED : Mode.MELEE;
    }

    private Mode consumeDecision(Scene scene, Map<Mode, Candidate> choices, long now) {
        Pending pending = guard.pending;
        if (pending == null || !pending.result.isDone()) return null;
        guard.pending = null;
        var result = pending.result.getNow(new MaidGuardDecision.Result(null, "unavailable"));
        var candidate = result.choice() == null ? null : choices.get(result.choice());
        boolean current = pending.scene.equals(scene) && now - pending.started <= MAX_REPLY_AGE
            && candidate != null && pending.options.get(result.choice()).matches(candidate);
        guard.systemOne = current ? result.status() : result.choice() == null ? result.status() : "stale";
        if (!current) return null;
        return result.choice();
    }

    private void requestDecision(Scene scene, Map<Mode, Candidate> choices, EntityMaid maid, Mob nearest, long now) {
        // The unified host owns model decisions. The delegated body uses its
        // bounded native fallback here, without starting the retired model loop.
        if(plugin.nativeExclusive(maid.getUUID()))return;
        if (decision == null || choices.size() < 2 || guard.pending != null || scene.equals(guard.requested)
                || now - guard.requestedAt < MIN_QUERY_INTERVAL) return;
        var state = new JsonObject();
        state.addProperty("distance", Math.round(Math.sqrt(maid.distanceToSqr(nearest)) * 10) / 10.0);
        state.addProperty("airborne", scene.band == 2);
        state.addProperty("hostileType", BuiltInRegistries.ENTITY_TYPE.getKey(nearest.getType()).toString());
        state.addProperty("targetingCompanions", scene.attackingPartner);
        state.addProperty("healthPercent", Math.round(100 * maid.getHealth() / maid.getMaxHealth()));
        state.addProperty("currentMode", guard.mode.id);
        var options = new JsonObject();
        var bindings = new EnumMap<Mode, Option>(Mode.class);
        for (var entry : choices.entrySet()) {
            Candidate choice = entry.getValue();
            var option = new JsonObject();
            option.addProperty("item", choice.weapon.itemId());
            option.addProperty("distance", Math.round(Math.sqrt(maid.distanceToSqr(choice.target)) * 10) / 10.0);
            if (entry.getKey() == Mode.RANGED) option.addProperty("ammunitionReady", true);
            if (choice.attempt != null) option.addProperty("manaCost", choice.attempt.cost());
            options.add(entry.getKey().id, option);
            bindings.put(entry.getKey(), new Option(choice.target.getUUID(), comparable(choice.weapon.item())));
        }
        state.add("ready", options);
        guard.pending = new Pending(scene, bindings, now, decision.request(state, scene.modes));
        guard.requested = scene;
        guard.requestedAt = now;
        guard.systemOne = "pending";
    }

    private boolean use(EntityMaid maid, Candidate choice) {
        Weapon weapon = choice.weapon;
        if (weapon.slot() < 0) return true;
        if (maid.isUsingItem()) {
            // Discard the previous draw before changing modes.
            maid.stopUsingItem();
        }
        if (!NativeMaidInventory.acceptsEquipmentSwap(maid, weapon.slot(), maid.getMainHandItem())
                || !ItemStack.matches(weapon.item(), maid.getMaidInv().getStackInSlot(weapon.slot()))) return false;
        var data = maid.getPersistentData();
        var backup = data.getCompound(SWAP_TAG);
        boolean originalInSlot = validSwap(maid, backup);
        boolean returningOriginal = originalInSlot && backup.getInt("slot") == weapon.slot();
        if (!originalInSlot) {
            backup = new CompoundTag();
            backup.putInt("slot", weapon.slot());
            backup.put("item", maid.getMainHandItem().saveOptional(maid.registryAccess()));
        }
        NativeMaidInventory.swapEquipment(maid, EquipmentSlot.MAINHAND, weapon.slot());
        if (weapon.task() != null && !MaidGuardLoadout.ammoReady(maid, weapon.task())) {
            NativeMaidInventory.swapEquipment(maid, EquipmentSlot.MAINHAND, weapon.slot());
            return false;
        }
        if (returningOriginal) data.remove(SWAP_TAG);
        else {
            backup.put("weapon", comparable(maid.getMainHandItem()).saveOptional(maid.registryAccess()));
            data.put(SWAP_TAG, backup);
        }
        guard.equippedAt = Instant.now();
        return true;
    }

    private static ItemStack comparable(ItemStack item) {
        ItemStack copy = item.copy();
        if (!copy.isEmpty()) {
            copy.remove(DataComponents.DAMAGE);
            copy.remove(DataComponents.CHARGED_PROJECTILES);
        }
        return copy;
    }

    private static boolean validSwap(EntityMaid maid, CompoundTag backup) {
        int slot = backup.getInt("slot");
        return backup.contains("slot") && backup.contains("weapon")
            && slot >= 0 && slot < NativeMaidInventory.capacity(maid)
            && ItemStack.matches(comparable(maid.getMainHandItem()), ItemStack.parseOptional(maid.registryAccess(), backup.getCompound("weapon")))
            && ItemStack.matches(maid.getMaidInv().getStackInSlot(slot),
                ItemStack.parseOptional(maid.registryAccess(), backup.getCompound("item")));
    }

    private static void restoreHand(EntityMaid maid) {
        var data = maid.getPersistentData();
        if (!data.contains(SWAP_TAG)) return;
        var backup = data.getCompound(SWAP_TAG);
        int slot = backup.getInt("slot");
        if (validSwap(maid, backup)
                && NativeMaidInventory.acceptsEquipmentSwap(maid, slot, maid.getMainHandItem())) {
            NativeMaidInventory.swapEquipment(maid, EquipmentSlot.MAINHAND, slot);
        }
        data.remove(SWAP_TAG);
    }

    private static void activateNative(EntityMaid maid, Candidate candidate) {
        IAttackTask task = candidate.weapon.task();
        if (maid.getTask() != task) {
            clearTarget(maid);
            maid.setTask(task);
        }
        maid.getPersistentData().putString(TASK_TAG, task.getUid().toString());
        // Native combat activities run under WORK; the owner's saved schedule is left intact.
        maid.getBrain().setSchedule(InitEntities.MAID_ALL_DAY_SCHEDULES.get());
        maid.getBrain().setActiveActivityIfPossible(Activity.WORK);
        maid.getBrain().setMemory(MemoryModuleType.ATTACK_TARGET, candidate.target);
    }

    boolean guardWeaponReady(EntityMaid maid) {
        return !MaidGuardLoadout.weapons(maid, magic).isEmpty();
    }

    JsonObject describe(EntityMaid maid) {
        var out = new JsonObject();
        boolean scoped = plugin.sharedDialogueEnabled(maid);
        boolean current = scoped && guard.maid == maid;
        out.addProperty("enabled", scoped);
        out.addProperty("state", !scoped ? "disabled" : current ? guard.state : "awaiting_native_tick");
        out.addProperty("automaticTask", maid.getPersistentData().getString(TASK_TAG));
        var armed = weaponTask(maid);
        if (armed != null) out.addProperty("equippedAttackTask", armed.getUid().toString());
        out.add("mainHand", HybridMaidPlugin.item(maid.getMainHandItem()));
        out.addProperty("partnerRange", partnerRange(maid));
        out.addProperty("explicitGuard", scoped && MaidCompanionActions.activeGuardOrder(maid));
        if (!scoped) return out;
        out.addProperty("systemOneEnabled", decision != null && !plugin.nativeExclusive(maid.getUUID()));
        out.addProperty("decisionSource",plugin.nativeExclusive(maid.getUUID())?"delegated_native":"native_with_optional_ranker");
        if(current){
            out.addProperty("modeSelections",guard.changes);
            out.addProperty("nativeDamageEvents",guard.hits);
            if(guard.lastHit!=null)out.addProperty("lastNativeDamageAt",guard.lastHit.toString());
        }
        out.addProperty("systemOneStatus", current ? guard.systemOne : "idle");
        if (current && guard.mode != null) out.addProperty("guardMode", guard.mode.id);
        if (current && guard.target != null && guard.mode != null) out.addProperty("targetId", guard.target.toString());
        if (current && guard.decisionAt != null) out.addProperty("lastSystemOneSelectionAt", guard.decisionAt.toString());
        if (current && guard.equippedAt != null) out.addProperty("lastEquipmentSwapAt", guard.equippedAt.toString());
        if (magic != null && plugin.sharedDialogueEnabled(maid)) out.add("rpg", magic.describe(maid));
        out.addProperty("nextStep", guardWeaponReady(maid)
            ? "8格内警戒。正攻击队友或本房的可见敌人可响应至16格。近战、远程和施法按实际装备、弹药、视线与冷却选择。以命中记录为准。"
            : "请把可用近战武器、带弹药的弓弩或 Vortex 学徒法杖放入女仆已解锁的背包槽。先查 inventory；武器可由护卫自动换上。");
        return out;
    }

    private record Candidate(Weapon weapon, Mob target, NativeMaidMagicSupport.Attempt attempt, MaidSpellPolicy.Selection selection) {
        Candidate(Weapon weapon, Mob target, NativeMaidMagicSupport.Attempt attempt) { this(weapon, target, attempt, null); }
    }
    private record Scene(Player owner, String dimension, long revision, UUID target, boolean attackingPartner, int band, Set<Mode> modes) {}
    private record Option(UUID target, ItemStack weapon) {
        boolean matches(Candidate candidate) {
            return target.equals(candidate.target.getUUID()) && ItemStack.matches(weapon, comparable(candidate.weapon.item()));
        }
    }
    private record Pending(Scene scene, Map<Mode, Option> options, long started, CompletableFuture<MaidGuardDecision.Result> result) {}

    private static final class Guard {
        EntityMaid maid;
        UUID target;
        Mode mode;
        Pending pending;
        Scene plan, requested;
        long lastThreat, selectedAt, requestedAt;
        int lastPoll=-1,observedBand=-1;
        UUID observedTarget;
        int changes, hits;
        Instant lastHit;
        Instant decisionAt, equippedAt;
        boolean closingIn;
        String state = "awaiting_native_tick", systemOne = "idle";
    }
}
