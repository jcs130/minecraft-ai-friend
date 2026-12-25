package org.afuhome.agentfriend;

import com.google.gson.*;
import java.util.*;
import java.util.function.*;
import org.bukkit.*;
import org.bukkit.boss.*;
import org.bukkit.entity.*;
import org.bukkit.event.*;
import org.bukkit.event.block.*;
import org.bukkit.event.entity.*;
import org.bukkit.event.inventory.*;
import org.bukkit.event.player.*;
import org.bukkit.util.Vector;

/** Server-side trial rule: a teammate can wait nearby, or clear the room, to revive. */
final class TrialRescueManager implements Listener {
    static final double RADIUS = 4;
    static final long RESCUE_MS = 10_000;
    private static final String ROOT = "trial-rescue";
    record Team(String id, Set<UUID> members, Predicate<Location> contains, boolean paused,
                BooleanSupplier roomCleared, Runnable wipe, Location exit) {}
    private record Recovery(Location exit, String team, boolean relocate) {}
    private static final class Down {
        final UUID player;
        final String team;
        final Location anchor, exit;
        UUID rescuer;
        long downAt=System.currentTimeMillis();
        long since, lastTick;
        BossBar bar;
        Down(UUID player, String team, Location anchor, Location exit) {
            this.player = player;
            this.team = team; this.anchor = anchor.clone(); this.exit = exit.clone();
        }
    }
    private final AgentFriendPlugin plugin;
    private final Runnable detachDeathGuard;
    private final Map<UUID, Down> downs = new LinkedHashMap<>();
    private final Map<UUID, Recovery> recoveries = new LinkedHashMap<>();
    private final Set<UUID> internalTeleports = new HashSet<>();
    private final Map<UUID, Long> lastNotice = new HashMap<>();
    private final TrialRescueVisuals visuals = new TrialRescueVisuals();
    private int ticks;
    private record Companion(UUID owner, long observed) { }
    private final Map<UUID, Companion> companions = new HashMap<>();

    private final CompanionTrial partnership = new CompanionTrial();
    // A lethal companion hit can end the room before the next 5/20-tick publisher poll.
    private final Set<Consumer<UUID>> companionListeners = new LinkedHashSet<>();
    void listenCompanionState(Consumer<UUID> listener) { companionListeners.add(listener); }
    void forgetCompanionState(Consumer<UUID> listener) { companionListeners.remove(listener); }

    private void publishCompanionState(Collection<UUID> members) {
        for (UUID member : members) for (var listener : companionListeners) {
            try {
                listener.accept(member);
            } catch (RuntimeException | LinkageError failure) {
                // A missing optional viewer integration must never interrupt a wipe or a recovery.
                plugin.getLogger().warning("Companion state refresh unavailable: " + failure.getClass().getSimpleName());
            }
        }
    }

    private void refreshAfterReset(String key) {
        if (!partnership.fallen(key) || !plugin.isEnabled()) return;
        // All seats were down at impact. Re-read current subjects after the room finishes its reset.
        var recipients = downs.values().stream().filter(d -> d.team.equals(key)).map(d -> d.player).toList();
        if (!recipients.isEmpty()) Bukkit.getScheduler().runTask(plugin, () -> publishCompanionState(recipients));
    }

    Set<UUID> seats(String run,Set<UUID> members){return partnership.seats(run,members);}

    boolean accompanying(Player candidate,Set<UUID> party){
        if(!ResidentCli.isResident(candidate.getUniqueId())||party.isEmpty())return false;
        Entity body=Bukkit.getEntity(candidate.getUniqueId());
        if(body==null||body instanceof Player)return false;
        for(UUID id:party){
            Player owner=Bukkit.getPlayer(id);
            if(owner!=null&&verifiedCompanion(owner,body))return true;
        }
        return false;
    }
    private String roomKey(Team team, UUID player){
        return team.id.startsWith("tower:")?plugin.dungeon().challengeContext(player):plugin.siteDungeons().challengeContext(player);
    }

    /** Only actual positive hits against an encounter's own mob can witness co-play.
     * Either partner may land the blow. Walking through a lobby or a fake player cannot. */
    @EventHandler(priority=EventPriority.MONITOR,ignoreCancelled=true)
    public void companionAttack(EntityDamageByEntityEvent damage){
        if(!(damage.getFinalDamage()>0)||companions.isEmpty()||!(damage.getEntity() instanceof Mob target))return;
        Entity actor=damage.getDamageSource().getCausingEntity();
        if(actor==null)actor=damage.getDamager();
        if(actor instanceof Projectile shot&&shot.getShooter() instanceof Entity shooter)actor=shooter;
        UUID source=actor.getUniqueId();
        long now=System.currentTimeMillis();
        for(var e:companions.entrySet()){
            var entry=e.getValue();
            if(now-entry.observed>1500||!(entry.owner.equals(source)||e.getKey().equals(source)))continue;
            Player owner=ResidentCli.find(entry.owner);
            if(!standing(owner)||owner.getWorld()!=target.getWorld())continue;
            Team team=team(entry.owner);
            if(team==null||team.paused||!(Bukkit.getEntity(e.getKey()) instanceof LivingEntity body)
                    ||!companionEligible(owner,body,team))continue;
            boolean hit=team.id.startsWith("tower:")?plugin.dungeon().companionCombatTarget(owner,body,target)
                    :plugin.siteDungeons().companionCombatTarget(owner,body,target);
            if(hit)partnership.record(entry.owner,e.getKey(),roomKey(team,entry.owner),now);
        }
    }
    boolean witnessed(Player p,String room,Predicate<Location> inside){
        UUID id=p.getUniqueId(),maid=partnership.witness(id,room);
        if(maid==null||!standing(p)||!inside.test(p.getLocation()))return false;
        return Bukkit.getEntity(maid) instanceof LivingEntity body && inside.test(body.getLocation())
                &&companionEligible(p,body,team(id));
    }
    long companionClear(Player p,String room,Predicate<Location> inside){
        if(!witnessed(p,room,inside))return 0L;
        UUID id=p.getUniqueId(),maid=partnership.witness(id,room);
        long at=partnership.witnessed(id,room,maid);
        if(plugin.skillAssessments()!=null)plugin.skillAssessments().cooperativeClear(p,room,at);
        return at;
    }
    boolean witnessed(Player p){
        Team team=team(p.getUniqueId());
        return team!=null&&!team.paused&&witnessed(p,roomKey(team,p.getUniqueId()),team.contains);
    }
    private Player partner(Entity body) {
        if(!(body instanceof LivingEntity living)||body instanceof Player)return null;
        var registration=companions.get(body.getUniqueId());
        if(registration==null||System.currentTimeMillis()-registration.observed>1500)return null;
        var player=ResidentCli.find(registration.owner);
        if(player==null)return null;
        var team=team(registration.owner);
        return team!=null&&!team.paused&&companionEligible(player,living,team)?player:null;
    }
    boolean mayDefend(Entity body,Entity mob){
        Player player=partner(body);
        return player!=null&&CompanionTravelAccess.mayGuardDungeonTarget(player,body,mob);
    }
    // An absent, unconfirmed or still standing teammate is not evidence of a wipe.
    // Re-evaluate at impact, not launch. The first revival closes the risk window immediately.
    private boolean exposed(Team team){
        if(team==null||team.paused)return false;
        int confirmed=0;boolean open=false;
        for(UUID id:team.members){
            Down down=downs.get(id);
            if(down==null||!same(team,down))return false;
            Player player=ResidentCli.find(id);
            if(player==null||!player.isOnline()||player.isDead()||!team.contains.test(player.getLocation()))return false;
            confirmed++;
            open|=companionWindow(down);
        }
        return partnership.exposed(team.id,team.members.size(),confirmed,open);
    }
    boolean mayTakeHit(Entity body,Entity source){
        Player player=partner(body);
        return player!=null && exposed(team(player.getUniqueId())) && (plugin.dungeon().enemyOfCompanion(player,body,source)
                ||plugin.siteDungeons().companionCombatTarget(player,body,source));
    }
    boolean fallen(String team){return partnership.fallen(team);}
    boolean companionDamage(Player player,LivingEntity body,Entity source,double amount){
        if(!(source instanceof Mob mob)||!source.isValid()||mob.isDead()||mob.getHealth()<=0
                ||body.getWorld()!=mob.getWorld()||!Double.isFinite(amount)||amount<=0)return false;
        var owner=partner(body);
        if(owner==null||!owner.getUniqueId().equals(player.getUniqueId())||!mayTakeHit(body,mob))return false;
        Team team=team(owner.getUniqueId());
        double left=partnership.hit(team.id,body.getUniqueId(),body.getHealth(),amount,Bukkit.getCurrentTick());
        if(left<0)return false;
        // Keep the real entity, inventory and UUID. Never trigger TLM death / a new respawn.
        body.setHealth(left==0?1:left);
        if(left==0){
            tell(team,"§c全队已倒地，伙伴救援生命耗尽，本队战败。伙伴和装备保留。");
            tell(team,"MC_TRIAL_RESCUE status=companion_down health=0 team="+team.id);
            plugin.getLogger().info("Companion down: team="+team.id+" body="+body.getUniqueId()+" reason=encounter_damage");
            publishCompanionState(team.members);
            // The owning room consumes the defeat before clear/reward, outside mob damage dispatch.
        }else{
            player.sendActionBar(net.kyori.adventure.text.Component.text("伙伴受击 · 剩余生命 "+(int)Math.ceil(left)));
        }
        return true;
    }
    // No later hit may kill the saved entity in the interval before the room consumes the wipe.
    private boolean awaitingExit(UUID id){
        var registration=companions.get(id);
        if(registration==null)return false;
        Team team=team(registration.owner);
        return team!=null && partnership.fallen(team.id) && registration.owner.equals(partnership.owner(team.id,id));
    }
    private boolean companionWindow(Down d) {
        return !partnership.fallen(d.team)&&!partnership.spent(d.team)&&CompanionTrial.withinWindow(d.downAt,System.currentTimeMillis());
    }


    /** A registered native maid can assist its actual participant; no new player or reward identity. */
    Location companionTarget(Player owner, LivingEntity body) {
        if (!Bukkit.isPrimaryThread() || owner == null || body == null) return null;
        Team team = team(owner.getUniqueId());
        if (!companionEligible(owner, body, team)) { companions.remove(body.getUniqueId()); return null; }
        partnership.attach(team.id,owner.getUniqueId(),body.getUniqueId());
        companions.put(body.getUniqueId(), new Companion(owner.getUniqueId(), System.currentTimeMillis()));
        if (team.paused||partnership.spent(team.id)) return null;
        return downs.values().stream().filter(d -> same(team,d) && companionWindow(d) && ResidentCli.find(d.player)!=null
                && body.getWorld()==d.anchor.getWorld() && body.getLocation().distanceSquared(d.anchor)<=32*32
                && (d.rescuer==null || d.rescuer.equals(body.getUniqueId())))
            .sorted(Comparator.comparing((Down d)->!d.player.equals(owner.getUniqueId()))
                .thenComparingDouble(d->body.getLocation().distanceSquared(d.anchor)))
            .map(d->d.anchor.clone()).findFirst().orElse(null);
    }
    private boolean companionEligible(Player owner, LivingEntity body, Team team) {
        if (team==null || team.paused || partnership.fallen(team.id) || !(body.getHealth()>0) || !team.members.contains(owner.getUniqueId()) || !owner.isOnline() || owner.isDead()
                || !body.isValid() || body.isDead() || body.getWorld()!=owner.getWorld()
                || !team.contains.test(owner.getLocation()) || !team.contains.test(body.getLocation())
                || body.getLocation().distanceSquared(owner.getLocation())>32*32) return false;
        return verifiedCompanion(owner,body);
    }
    private boolean verifiedCompanion(Player owner, Entity body){
        var bridge=Bukkit.getPluginManager().getPlugin("QiandengjiMaidBridge");
        if(bridge==null||!bridge.isEnabled())return false;
        try{return Boolean.TRUE.equals(bridge.getClass().getMethod("eligibleRescueCompanion",Player.class,Entity.class).invoke(bridge,owner,body));}
        catch(ReflectiveOperationException|LinkageError unavailable){return false;}
    }
    private List<LivingEntity> companions(Team team) {
        var result=new ArrayList<LivingEntity>();long now=System.currentTimeMillis();
        companions.entrySet().removeIf(e->now-e.getValue().observed>1500);
        for(var row:companions.entrySet()) {
            Player owner=ResidentCli.find(row.getValue().owner);
            Entity body=Bukkit.getEntity(row.getKey());
            if(owner!=null && body instanceof LivingEntity living && companionEligible(owner,living,team))result.add(living);
        }
        return result;
    }
    private LivingEntity rescuer(Team team, Down d) {
        Entity entity=d.rescuer==null?null:Bukkit.getEntity(d.rescuer);
        if(!(entity instanceof LivingEntity living)||!near(living.getLocation(),d.anchor)||!team.contains.test(living.getLocation()))return null;
        Player target=ResidentCli.find(d.player);
        if(target==null||!living.hasLineOfSight(ResidentCli.actual(target)))return null;
        if(companions.containsKey(d.rescuer))
            return companionWindow(d)&&companions(team).contains(living)?living:null;
        Player player=ResidentCli.fromEntity(living);
        return player!=null&&standing(player)&&team.members.contains(player.getUniqueId())?living:null;
    }
    private String rescuerName(Down d) {
        Entity body=d.rescuer==null?null:Bukkit.getEntity(d.rescuer);
        return body==null?"":body.getName();
    }

    TrialRescueManager(AgentFriendPlugin plugin) {
        this.plugin = plugin;
        restore();
        // Register after combat damage/ward listeners: final damage already includes their effects.
        Bukkit.getPluginManager().registerEvents(this, plugin);
        Bukkit.getScheduler().runTaskTimer(plugin, this::tick, 5, 5);
        detachDeathGuard=EncounterDeathGuard.attach(plugin,this);
    }
    Team team(UUID id) {
        Team team = plugin.dungeon().rescueTeam(id);
        return team != null ? team : plugin.siteDungeons().rescueTeam(id);
    }
    boolean downed(Player p) { return p != null && downs.containsKey(p.getUniqueId()); }
    boolean downed(UUID id) { return downs.containsKey(id); }
    boolean hasPendingCompanionRescue(String key) {
        for (Down d : downs.values()) {
            if (!key.equals(d.team) || !companionWindow(d) || ResidentCli.find(d.player) == null) continue;
            Team team = team(d.player);
            if (same(team, d) && !team.paused && !companions(team).isEmpty()) return true;
        }
        return false;
    }
    boolean hasDowned(String team) { return downs.values().stream().anyMatch(d -> d.team.equals(team)); }
    private boolean standing(Player p) {
        return p != null && p.isOnline() && !p.isDead() && !downed(p)
                && (p.getGameMode() == GameMode.SURVIVAL || p.getGameMode() == GameMode.ADVENTURE);
    }
    private boolean same(Team team, Down d) { return team != null && team.id.equals(d.team); }
    private boolean onboardingPractice(Team team) {
        return team != null && team.id.startsWith("tower:")
                && plugin != null && plugin.dungeon() != null && plugin.dungeon().isOnboardingPractice();
    }
    private boolean rescueEnabled(Team team, Player p) {
        return team != null && (team.members.size() >= 2 || ResidentCli.isResident(p.getUniqueId())
                || team.id.startsWith("site:") || partnership.spent(team.id) || onboardingPractice(team) || !companions(team).isEmpty());
    }
    private boolean covers(Team team, Player p) {
        return rescueEnabled(team, p) && team.contains.test(p.getLocation());
    }
    boolean rescueActive(Player p) {
        return p != null && rescueActive(team(p.getUniqueId()),p);
    }
    private boolean rescueActive(Team team,Player p) {
        return p.isOnline() && !p.isDead()
                && (p.getGameMode() == GameMode.SURVIVAL || p.getGameMode() == GameMode.ADVENTURE)
                && covers(team, p);
    }
    private void notice(Player p) {
        long now = System.currentTimeMillis();
        if (now - lastNotice.getOrDefault(p.getUniqueId(), 0L) < 1500) return;
        lastNotice.put(p.getUniqueId(), now);
        p.sendMessage("§e你是倒地、尚未死亡，背包装备没有掉落；不能移动、攻击或施法。队友在4格内停留10秒，或清完本层/本室即可复活；全队倒下才撤离。");
        p.sendMessage("MC_TRIAL_RESCUE status=denied reason=downed radius=4 seconds=10");
    }

    @EventHandler(priority = EventPriority.HIGHEST, ignoreCancelled = true)
    public void damage(EntityDamageEvent e) {
        if (e instanceof EntityDamageByEntityEvent hit) {
            Entity source = hit.getDamager();
            if (source instanceof Projectile shot && shot.getShooter() instanceof Entity actor) source = actor;
            if (downed(ResidentCli.fromEntity(source))) { e.setCancelled(true); return; }
        }
        // Some registered companions do not use the engine invulnerability flag. Give them
        // the same protection as the native hook, including nonlethal and environmental hits.
        if(e.getEntity() instanceof LivingEntity body && !(body instanceof Player) && companions.containsKey(body.getUniqueId())){
            if(awaitingExit(body.getUniqueId())){e.setCancelled(true);return;}
            Player owner=partner(body);
            if(owner!=null){
                e.setCancelled(true);
                if(!body.isInvulnerable() && e instanceof EntityDamageByEntityEvent hit){
                    Entity source=hit.getDamager();
                    if(source instanceof Projectile shot && shot.getShooter() instanceof Entity actor)source=actor;
                    companionDamage(owner,body,source,e.getFinalDamage());
                }
                return;
            }
        }
        Player p=ResidentCli.fromEntity(e.getEntity());if(p==null)return;
        if (downed(p)) { e.setCancelled(true); return; }
        if (e.getFinalDamage() < p.getHealth() || !standing(p)) return;
        Team team = team(p.getUniqueId());
        if (!covers(team, p)) return;
        // Let vanilla consume a real totem before using the trial rescue rule.
        if (p.getInventory().getItemInMainHand().getType() == Material.TOTEM_OF_UNDYING
                || p.getInventory().getItemInOffHand().getType() == Material.TOTEM_OF_UNDYING) return;
        e.setCancelled(true);
        beginDown(p,team,"lethal_damage");
    }

    // The native death check is after the totem decision. The health value
    // is already zero here, so standing() is intentionally not applicable.
    void fieldDeath(Player p,Mob source,Runnable preventDeath){
        if(!plugin.isEnabled()||!p.isOnline()||Bukkit.getPlayer(p.getUniqueId())!=p
                ||p.getGameMode()!=GameMode.SURVIVAL||p.getHealth()>0||downed(p)
                ||plugin.siteDungeons()==null||!plugin.siteDungeons().activeFieldEnemy(p,source))return;
        Team team=plugin.siteDungeons().rescueTeam(p.getUniqueId());
        if(team==null||team.paused||!team.members.contains(p.getUniqueId())||!covers(team,p))return;
        preventDeath.run();
        p.setHealth(1);
        beginDown(p,team,"native_lethal_damage");
    }

    private void beginDown(Player p,Team team,String reason){
        Down d = new Down(p.getUniqueId(), team.id, p.getLocation(), team.exit);
        downs.put(p.getUniqueId(), d);
        nativeHold(p,true);p.closeInventory(); p.setHealth(1); p.setFireTicks(0); p.setVelocity(new Vector());
        p.setFallDistance(0);
        persist();
        audit(d, "downed", reason);
        boolean alone=team.members.size()==1&&(partnership.spent(team.id)||companions(team).isEmpty());
        boolean practiceExit = alone && onboardingPractice(team);
        String downedMessage = "§c" + p.getName() + " 已倒地！队友或随行伙伴靠近4格并停留10秒可自动救起；清完本层/本室也会自动复活。";
        if (practiceExit) downedMessage = "§c首战练习中倒地，将返回入口平台，背包装备保留。";
        else if (alone) downedMessage = "§c本次遭到致命伤害，正在返回遗迹存档点；背包装备保留，整场第三次战败才结束。";
        if(!practiceExit&&team.id.startsWith("tower:")&&alone)downedMessage="§c没有可用的救援，按本场规则撤回入口。";
        if(partnership.spent(team.id))downedMessage+=" 伙伴救援已用完。";
        else if(!alone&&!companions(team).isEmpty())downedMessage+=" 有人站立时伙伴无敌，全员倒地后才扣救援生命。25秒内可救，全场一次。";
        tell(team, downedMessage);
        for (UUID id : team.members) {
            Player member = ResidentCli.find(id);
            if (member != null) member.sendMessage("MC_TRIAL_RESCUE status=downed player=" + p.getUniqueId()
                    + " " + LocationOutput.fields(d.anchor) + " radius=4 seconds=10");
            if (member != null && !member.getUniqueId().equals(p.getUniqueId()))
                member.sendMessage("§e[系统·队友救援] 用现有移动能力走到倒地队友4格内并连续停留10秒，无需点击或施法。"
                        + "救援离开范围会重新计时；也可清完本层/本室自动复活队友。arena status / dungeon status 可重新查询倒地坐标。");
        }
        p.sendTitle(practiceExit ? "§e返回入口平台" : alone?"§e返回存档点":"§c倒地等待救援",alone?"§e正在恢复，背包装备保留":"§e队友/伙伴靠近10秒，或清场后自动复活", 5, 80, 10);
        display(p, d, team, System.currentTimeMillis());
    }
    @EventHandler(priority = EventPriority.HIGHEST, ignoreCancelled = true)
    public void attack(EntityDamageByEntityEvent e) {
        Entity source = e.getDamager();
        if (source instanceof Projectile projectile && projectile.getShooter() instanceof Entity entity) source = entity;
        Player p=ResidentCli.fromEntity(source);if(downed(p)) { e.setCancelled(true); notice(p); }
    }
    @EventHandler(priority = EventPriority.HIGHEST, ignoreCancelled = true)
    public void target(EntityTargetLivingEntityEvent e) {
        if (downed(ResidentCli.fromEntity(e.getTarget()))) e.setCancelled(true);
    }
    @EventHandler(priority = EventPriority.HIGHEST, ignoreCancelled = true)
    public void heal(EntityRegainHealthEvent e) {
        if (downed(ResidentCli.fromEntity(e.getEntity()))) e.setCancelled(true);
    }
    @EventHandler(priority = EventPriority.LOWEST, ignoreCancelled = true)
    public void move(PlayerMoveEvent e) {
        if (e instanceof PlayerTeleportEvent || e.getTo() == null) return;
        Down d = downs.get(e.getPlayer().getUniqueId());
        if (d != null) {
            // Cancelling translation also sends a corrective position packet to vanilla clients.
            // Keep pure look packets so a downed player can still watch the fight.
            if (e.getFrom().getX() != e.getTo().getX() || e.getFrom().getY() != e.getTo().getY()
                    || e.getFrom().getZ() != e.getTo().getZ()) e.setCancelled(true);
        }
        for (Down other : downs.values()) if (e.getPlayer().getUniqueId().equals(other.rescuer)
                && !near(e.getTo(), other.anchor)) reset(other, "left_range");
    }
    @EventHandler(priority = EventPriority.HIGHEST, ignoreCancelled = true)
    public void teleport(PlayerTeleportEvent e) {
        if (downed(e.getPlayer()) && !internalTeleports.contains(e.getPlayer().getUniqueId())) {
            e.setCancelled(true); notice(e.getPlayer());
        }
    }
    @EventHandler(priority = EventPriority.HIGHEST, ignoreCancelled = true)
    public void mode(PlayerGameModeChangeEvent e) {
        if (downed(e.getPlayer())) { e.setCancelled(true); notice(e.getPlayer()); }
    }
    boolean readCommand(String[] args) {
        if(Arrays.stream(args).anyMatch(s->s.equals("--help")||s.equals("-h")))return true;
        if (PersonalStashFind.matchesCommand(args)) return PersonalStashFind.parse(args) != null;
        args=Arrays.stream(args).filter(s->!s.equals("--json")).toArray(String[]::new);
        if (args.length == 0) return true;
        String root = args[0].toLowerCase(Locale.ROOT);
        if (Set.of("help", "status", "list", "explain", "rules", "progress", "capabilities").contains(root)) return true;
        if(root.equals("challenge")){try{return ChallengeCli.parse(args).readOnly();}catch(IllegalArgumentException invalid){return false;}}
        if(root.equals("protect")||root.equals("保护")){try{ProtectionQuery.parse(args);return true;}catch(IllegalArgumentException invalid){return false;}}
        if (PersonalStashOverview.matchesCommand(args)) return args.length == 3;
        if (WaypointManager.isTrackedResult(args)) return true;
        return Set.of("arena", "dungeon").contains(root)
                && (args.length == 1 || Set.of("status", "layout", "info", "list", "loot").contains(args[1].toLowerCase(Locale.ROOT)));
    }
    boolean blockCommand(Player p, String[] args) {
        if (!downed(p) || readCommand(args)) return false;
        notice(p); return true;
    }
    @EventHandler(priority = EventPriority.LOWEST, ignoreCancelled = true)
    public void command(PlayerCommandPreprocessEvent e) {
        if (!downed(e.getPlayer())) return;
        String[] parts = e.getMessage().substring(1).trim().split("\\s+");
        String root = parts[0].toLowerCase(Locale.ROOT).replaceFirst("^.*:", "");
        if(Set.of("msg","tell","w").contains(root))return;
        if (root.equals("mycli") && readCommand(Arrays.copyOfRange(parts, 1, parts.length))) return;
        // Chat is still usable to call for help; world-changing commands are disabled while downed.
        e.setCancelled(true); notice(e.getPlayer());
    }
    @EventHandler(priority = EventPriority.LOWEST)
    public void interact(PlayerInteractEvent e) { if (downed(e.getPlayer())) { e.setCancelled(true); notice(e.getPlayer()); } }
    @EventHandler(priority = EventPriority.LOWEST)
    public void interactEntity(PlayerInteractEntityEvent e) { if (downed(e.getPlayer())) { e.setCancelled(true); notice(e.getPlayer()); } }
    @EventHandler(priority = EventPriority.HIGHEST, ignoreCancelled = true)
    public void inventory(InventoryClickEvent e) { if (e.getWhoClicked() instanceof Player p && downed(p)) e.setCancelled(true); }
    @EventHandler(priority = EventPriority.HIGHEST, ignoreCancelled = true)
    public void drag(InventoryDragEvent e) { if (e.getWhoClicked() instanceof Player p && downed(p)) e.setCancelled(true); }
    @EventHandler(priority = EventPriority.HIGHEST, ignoreCancelled = true)
    public void drop(PlayerDropItemEvent e) { if (downed(e.getPlayer())) e.setCancelled(true); }
    @EventHandler(priority = EventPriority.HIGHEST, ignoreCancelled = true)
    public void pickup(EntityPickupItemEvent e) { if (downed(ResidentCli.fromEntity(e.getEntity()))) e.setCancelled(true); }
    @EventHandler(priority = EventPriority.HIGHEST, ignoreCancelled = true)
    public void consume(PlayerItemConsumeEvent e) { if (downed(e.getPlayer())) e.setCancelled(true); }
    @EventHandler(priority = EventPriority.HIGHEST, ignoreCancelled = true)
    public void launch(ProjectileLaunchEvent e) { if (e.getEntity().getShooter() instanceof Entity actor && downed(ResidentCli.fromEntity(actor))) e.setCancelled(true); }
    @EventHandler(priority = EventPriority.HIGHEST, ignoreCancelled = true)
    public void breakBlock(BlockBreakEvent e) { if (downed(e.getPlayer())) e.setCancelled(true); }
    @EventHandler(priority = EventPriority.HIGHEST, ignoreCancelled = true)
    public void place(BlockPlaceEvent e) { if (downed(e.getPlayer())) e.setCancelled(true); }
    @EventHandler public void quit(PlayerQuitEvent e) {
        Down d = downs.get(e.getPlayer().getUniqueId());
        if (d != null) { reset(d, "target_offline"); if (d.bar != null) d.bar.removeAll(); }
        for (Down other : downs.values()) if (e.getPlayer().getUniqueId().equals(other.rescuer)) reset(other, "rescuer_offline");
        lastNotice.remove(e.getPlayer().getUniqueId());
    }
    @EventHandler public void join(PlayerJoinEvent e) {
        Bukkit.getScheduler().runTaskLater(plugin, () -> reconnect(e.getPlayer()), 12);
    }
    @EventHandler public void respawn(PlayerRespawnEvent e) {
        Bukkit.getScheduler().runTaskLater(plugin, () -> reconnect(e.getPlayer()), 12);
    }
    private void reconnect(Player p) {
        if (!p.isOnline() || p.isDead()) return;
        Down d = downs.get(p.getUniqueId());
        if (d != null) {
            if (!same(team(p.getUniqueId()), d)) { recoveries.put(p.getUniqueId(), new Recovery(d.exit, d.team, true)); remove(p.getUniqueId()); persist(); }
            else { teleport(p, d.anchor); p.setHealth(1); p.setFireTicks(0); reset(d, "rejoined"); notice(p); }
        }
        recover(p);
    }
    private boolean near(Location a, Location b) { return a != null && a.getWorld() == b.getWorld() && a.distanceSquared(b) <= RADIUS * RADIUS; }
    private void reset(Down d, String reason) {
        if (d.rescuer != null) {
            audit(d, "interrupted", reason);
            for (UUID id : Set.of(d.player, d.rescuer)) {
                Player p = ResidentCli.find(id);
                if (p != null && p.isOnline()) {
                    p.sendMessage("§e[队友救援] 救援已中断、进度归零。恢复后请同一位队友在4格内连续停留10秒；清场仍可自动复活。");
                    p.sendMessage("MC_TRIAL_RESCUE status=interrupted target=" + d.player + " reason=" + reason + " progressMs=0 radius=4 seconds=10");
                }
            }
        }
        d.rescuer = null; d.since = 0;
    }
    private static long elapsed(Down d, long now) {
        return d.since == 0 ? 0 : Math.max(0, Math.min(RESCUE_MS, now - d.since));
    }
    private void audit(Down d, String status, String reason) {
        plugin.getLogger().info("Trial rescue: team=" + d.team + ", player=" + d.player
                + ", status=" + status + ", rescuer=" + d.rescuer + ", reason=" + reason);
    }
    private void tick() {
        ticks++;
        if (ticks % 4 == 0) for (UUID id : new ArrayList<>(recoveries.keySet())) {
            Player p = ResidentCli.find(id); if (p != null) recover(p);
        }
        if (downs.isEmpty()) return;
        long now = System.currentTimeMillis(); Set<String> handled = new HashSet<>();
        for (var entry : new ArrayList<>(downs.entrySet())) {
            UUID id = entry.getKey(); Down d = entry.getValue(); Team team = team(id);
            if (!same(team, d)) { recoveries.put(id, new Recovery(d.exit, d.team, true)); remove(id); persist(); continue; }
            if (partnership.fallen(team.id)) continue;
            if (handled.add(team.id)) {
                if (team.roomCleared.getAsBoolean()) { reviveTeam(team.id, "room_cleared"); continue; }
                boolean survivor = team.members.stream().anyMatch(uuid -> standing(ResidentCli.find(uuid))
                        || ResidentCli.find(uuid) == null && !downs.containsKey(uuid)) || (!partnership.spent(team.id)&&downs.values().stream().anyMatch(candidate->same(team,candidate)
                        &&companionWindow(candidate))&&!companions(team).isEmpty());
                if (!team.paused&&!survivor) { team.wipe.run(); continue; }
            }
            if (!downs.containsKey(id)) continue;
            Player p = ResidentCli.find(id);
            if (p == null || !p.isOnline() || p.isDead()) { reset(d, "target_unavailable"); continue; }
            nativeHold(p,true);p.setVelocity(new Vector()); p.setFallDistance(0); p.setFireTicks(0);
            if (p.getWorld() != d.anchor.getWorld() || p.getLocation().distanceSquared(d.anchor) > .01) teleport(p, d.anchor);
            if (team.paused) reset(d, "paused");
            else {
                LivingEntity rescuer = rescuer(team,d);
                if (now - d.lastTick > 1000 || rescuer==null) reset(d, "rescuer_unavailable");
                if (d.rescuer == null) {
                    var candidates=new ArrayList<LivingEntity>();
                    team.members.stream().map(ResidentCli::find).filter(this::standing).map(ResidentCli::living).forEach(candidates::add);
                    if(companionWindow(d))candidates.addAll(companions(team));
                    rescuer = candidates.stream()
                            .filter(member -> team.contains.test(member.getLocation()) && near(member.getLocation(), d.anchor) && member.hasLineOfSight(ResidentCli.actual(p)))
                            .min(Comparator.comparing((LivingEntity member)->!(member instanceof Player))
                                .thenComparing(member -> member.getUniqueId().toString())).orElse(null);
                    if (rescuer != null) {
                        d.rescuer = rescuer.getUniqueId(); d.since = now;
                        audit(d, "rescuing", companions.containsKey(d.rescuer)?"native_companion":"nearby_teammate");
                        Player helper=companions.containsKey(d.rescuer)?null:ResidentCli.fromEntity(rescuer);if(helper!=null) {
                            helper.sendMessage("§e[系统·队友救援] 正在救援 " + p.getName() + "，保持4格内10秒即可复活队友。");
                            helper.sendMessage("MC_TRIAL_RESCUE status=rescuing target=" + id + " radius=4 seconds=10");
                        } else {
                            CompanionTravelAccess.notifyTrialEvent(rescuer.getUniqueId(), id, "rescue_start", p.getName());
                        }
                        p.sendMessage("§a[队友救援] " + rescuer.getName() + " 正在救你，请看上方绿色救援进度条。");
                    }
                }
                if (d.rescuer != null && now - d.since >= RESCUE_MS) { revive(id, companions.containsKey(d.rescuer)?"native_companion":"nearby_teammate"); continue; }
            }
            d.lastTick = now;
            display(p, d, team, now);
        }
        if(ticks%80==0)for(Down d:downs.values()) {
            Team team=team(d.player);if(team==null||team.paused||d.rescuer!=null)continue;
            Player target=ResidentCli.find(d.player);if(target==null)continue;
            for(UUID id:team.members){Player helper=ResidentCli.find(id);if(!standing(helper))continue;
                helper.sendMessage("§e[救援优先] "+target.getName()+" 仍在倒地；"+LocationOutput.fields(d.anchor)+"。靠近4格并保持视线10秒自动扶起；无需施法。查询 /mycli arena status --json 或 /mycli dungeon status --json。");
            }
        }
        visuals.flush(this::downed);
    }
    private void display(Player p, Down d, Team team, long now) {
        if (d.bar == null) d.bar = Bukkit.createBossBar("倒地等待救援", BarColor.YELLOW, BarStyle.SEGMENTED_10);
        long elapsed = elapsed(d, now);
        int percent = (int) (elapsed * 100 / RESCUE_MS);
        String remaining = String.format(Locale.ROOT, "%.1f", (RESCUE_MS - elapsed) / 1000.0);
        Entity rescuer = d.rescuer == null ? null : Bukkit.getEntity(d.rescuer);
        BarColor colour = team.paused ? BarColor.PURPLE : rescuer == null ? BarColor.YELLOW : BarColor.GREEN;
        String title = team.paused ? "§d" + p.getName() + " 倒地 · 副本暂停，恢复后重新救援"
                : rescuer == null ? "§e" + p.getName() + " 倒地 · 靠近金色圈内4格停留10秒 / 清场复活"
                : "§a救援 " + p.getName() + " · " + percent + "% · 剩余 " + remaining + "秒 · " + rescuer.getName();
        if (d.bar.getColor() != colour) d.bar.setColor(colour);
        if (!d.bar.getTitle().equals(title)) d.bar.setTitle(title);
        double progress = elapsed / (double) RESCUE_MS;
        if (d.bar.getProgress() != progress) d.bar.setProgress(progress);
        Set<Player> viewers = new HashSet<>();
        for (UUID id : team.members) {
            Player viewer = ResidentCli.find(id);
            if (viewer != null && !ResidentCli.isResident(viewer.getUniqueId()) && viewer.isOnline() && viewer.getWorld() == p.getWorld() && viewer.canSee(ResidentCli.actual(p))) viewers.add(viewer);
        }
        // Keep the native bar and audience; REMOVE+ADD used to recreate the UI every second.
        Set<Player> current = new HashSet<>(d.bar.getPlayers());
        for (Player old : current) if (!viewers.contains(old)) d.bar.removePlayer(old);
        for (Player viewer : viewers) if (!current.contains(viewer)) d.bar.addPlayer(viewer);
        if (ticks % 4 == 0) visuals.marker(p, team.members, elapsed / (double) RESCUE_MS, team.paused);
    }
    private void remove(UUID id) { Down d = downs.remove(id); if (d != null && d.bar != null) d.bar.removeAll(); }
    private void revive(UUID id, String reason) {
        Down d = downs.get(id); if (d == null) return;
        Player p = ResidentCli.find(id);
        if (p == null || !p.isOnline() || p.isDead()) {
            // Clear reward/team checkpoint can advance while the player is disconnected.
            recoveries.put(id, new Recovery(d.exit, d.team, false)); remove(id); persist(); return;
        }
        if("native_companion".equals(reason)){
            if(!companionWindow(d)||!partnership.charge(d.team)){reset(d,"companion_budget_exhausted");return;}
            // Write ahead. An uncertain disk result cannot mint a second rescue on reconnect.
            plugin.getConfig().set(ROOT+".spent-teams",partnership.save());
            try{DurableConfigStore.persist(plugin);}
            catch(java.io.IOException|RuntimeException failure){
                reset(d,"rescue_storage_unconfirmed");
                plugin.getLogger().log(java.util.logging.Level.WARNING,"Companion rescue reservation unavailable",failure);
                return;
            }
        }
        remove(id); restoreHealth(p); persist();
        audit(d, "revived", reason);
        if ("native_companion".equals(reason) && d.rescuer != null) {
            CompanionTravelAccess.notifyTrialEvent(d.rescuer, id, "rescue_done", p.getName());
        }
        if(reason.equals("nearby_teammate")&&d.rescuer!=null&&plugin.lifeChallenges()!=null)plugin.lifeChallenges().rescued(d.rescuer,id);
        if(reason.equals("nearby_teammate")&&d.rescuer!=null&&plugin.siteDungeons()!=null)
            plugin.siteDungeons().support(ResidentCli.find(d.rescuer),p);
        if(reason.equals("nearby_teammate")&&d.rescuer!=null&&plugin.skillAssessments()!=null) {
            Player rescuer=ResidentCli.find(d.rescuer);if(rescuer!=null)plugin.skillAssessments().proof(rescuer,"rescue","revived:"+id+":"+System.currentTimeMillis());
        }
        p.sendTitle("§a已复活", reason.equals("room_cleared") ? "§e队友已清场" : "§e队友救援完成", 5, 45, 10);
        p.sendMessage("MC_TRIAL_RESCUE status=revived reason=" + reason + " health=" + p.getHealth());
        Team team = team(id);
        if (team != null) {
            visuals.revived(p, team.members);
            tell(team, "§a" + p.getName() + " 已复活（" + (reason.equals("room_cleared") ? "清场复活" : "队友救援完成") + "），可继续并肩战斗。");
        }
    }
    void reviveTeam(String team, String reason) {
        for (var entry : new ArrayList<>(downs.entrySet())) if (entry.getValue().team.equals(team)) revive(entry.getKey(), reason);
    }
    void releaseTeam(String team, Location exit) {
        refreshAfterReset(team);
        partnership.end(team);
        plugin.getConfig().set(ROOT+".spent-teams",partnership.save());
        returnToCheckpoint(team,exit);
    }
    void returnToCheckpoint(String team,Location exit) {
        // A retry is the same run. In particular it cannot buy another rescue.
        refreshAfterReset(team);
        partnership.checkpoint(team);
        for (var entry : new ArrayList<>(downs.entrySet())) if (entry.getValue().team.equals(team)) {
            recoveries.put(entry.getKey(), new Recovery(exit.clone(), team, true)); remove(entry.getKey());
        }
        persist();
        for (UUID id : new ArrayList<>(recoveries.keySet())) { Player p = ResidentCli.find(id); if (p != null) recover(p); }
    }
    private void restoreHealth(Player p) {
        nativeHold(p,false);
        p.setHealth(Math.min(10, p.getMaxHealth())); p.setFireTicks(0); p.setFallDistance(0); p.setNoDamageTicks(40);
    }
    private void nativeHold(Player p,boolean hold) {
        if(ResidentCli.isResident(p.getUniqueId()))try{ResidentCli.nativeCall("downed",new Class[]{UUID.class,boolean.class},p.getUniqueId(),hold);}catch(ReflectiveOperationException failure){throw new IllegalStateException("resident_rescue_unavailable",failure);}
    }
    private boolean teleport(Player p, Location target) {
        Location safe = plugin.dungeon() != null ? plugin.dungeon().ensureSafeLocation(target) : target;
        internalTeleports.add(p.getUniqueId());
        try { return p.teleport(safe); } finally { internalTeleports.remove(p.getUniqueId()); }
    }
    private void recover(Player p) {
        Recovery recovery = recoveries.get(p.getUniqueId());
        if (recovery == null || !p.isOnline() || p.isDead()) return;
        Team current = team(p.getUniqueId());
        boolean stay = !recovery.relocate && current != null && current.id.equals(recovery.team);
        Location safeExit = plugin.dungeon() != null ? plugin.dungeon().ensureSafeLocation(recovery.exit) : recovery.exit;
        if (!stay && (!DungeonManager.isSafeStandSpot(safeExit) && !AgentFriendPlugin.safeLanding(safeExit.getBlock()) || !teleport(p, safeExit))) return;
        recoveries.remove(p.getUniqueId()); restoreHealth(p); persist();
        p.sendMessage("§e已结束倒地状态并安全恢复；已赢得的奖励保留在个人箱。");
        p.sendMessage("MC_TRIAL_RESCUE status=recovered health=" + p.getHealth());
    }
    private void tell(Team team, String message) {
        for (UUID id : team.members) { Player p = ResidentCli.find(id); if (p != null) p.sendMessage(message); }
    }
    JsonObject state(Player p) { return state(p, null); }

    // Only the two private channels provide a receiving connection. Direct CLI / RPG reads stay unchanged.
    JsonObject state(Player p, Player recipient) {
        JsonObject state = new JsonObject(); state.addProperty("schema", 1); state.addProperty("downed", downed(p));
        state.addProperty("radius", RADIUS); state.addProperty("seconds", RESCUE_MS / 1000);
        state.addProperty("instruction", "试炼塔/遗迹地下城组队挑战倒地不退出。存活队友走到倒地坐标4格内，连续停留10秒自动救起，无需点击/命令；上方显示进度与剩余秒数，离开范围重计。金色圈标记救援范围，绿色表示救援进度。清完本层/本室自动复活队友；全队倒下才失败撤离。");
        Team team = team(p.getUniqueId()); JsonArray teammates = new JsonArray();
        if (recipient != null) {
            Player observed = recipient == p ? null : plugin.observedPlayer(recipient);
            var rows = team == null ? new JsonArray() : DownedCompanions.rows(
                partnership, team.id, team.members, p.getUniqueId(), recipient.getUniqueId(),
                observed == null ? null : observed.getUniqueId(),
                id -> DownedCompanionProjection.tracked(recipient, id));
            state.add("downedCompanions", rows);
        }
        boolean rescueHere=rescueActive(team,p);
        int count=team==null?0:team.members.size();
        state.addProperty("active",team!=null);state.addProperty("team",team==null?"":team.id);
        state.addProperty("rescueActive",rescueHere);
        boolean rescueEnabled = rescueEnabled(team, p);
        state.addProperty("participants",count);state.addProperty("rescueEnabled",rescueEnabled);
        state.addProperty("lifeState",downed(p)?"downed":p.isDead()?"dead":"alive");
        state.addProperty("keepInventory",Boolean.TRUE.equals(p.getWorld().getGameRuleValue(GameRule.KEEP_INVENTORY)));
        if(count<2&&(team==null||companions(team).isEmpty()))state.addProperty("instruction",count==1?"仅你一人登记，尚无可救援的伙伴。查看本场状态，确认伙伴在同一层并允许跟随。":"尚未入场。可和玩家队友同行，或带自己的伙伴参战。入场后检查本场能否救援。");
        if(count==1&&rescueEnabled&&ResidentCli.isResident(p.getUniqueId()))state.addProperty("instruction","当前只有你参加本场；致命伤害先进入倒地保护，随后按本场全队战败规则撤离或返回存档点。没有其他队员时不会等待不存在的队友救援；身体身份与装备保留。");
        if (count == 1 && onboardingPractice(team)) state.addProperty("instruction", "单人首战练习触发倒地保护，随后返回入口平台，背包装备保留。");
        Map<String,Object> checkpoint=plugin.siteDungeons().checkpointState(p.getUniqueId());
        if(!checkpoint.isEmpty()){
            state.add("checkpoint",new Gson().toJsonTree(checkpoint));
            state.addProperty("instruction",(count>1||team!=null&&!companions(team).isEmpty()?"致命伤害先倒地，队友或随行伙伴4格内停留10秒或清室可复活；救援成功不扣次数。":"单人致命伤害自动返回存档点，背包装备保留。")+"单人或全队战败回上个存档点，整场第3次战败才结束；断线和服务器故障不扣次数。剩余机会 "+checkpoint.get("attemptsRemaining")+"/3。");
        }
        if(team==null)state.addProperty("instruction","当前没有有效试炼/遗迹参战身份，存档点与倒地救援未生效；历史场次和旧坐标不能作为救援保证。查询：/mycli dungeon status。");
        else if(!rescueHere)state.addProperty("instruction","当前不满足本场救援条件（登记人数、范围或生存状态）；此处不保证倒地或返回存档点。先查本场状态并核对维度、位置：/mycli dungeon status。");
        else state.addProperty("instruction",state.get("instruction").getAsString()+"仅在本场有效且身处挑战范围时适用；超时、结束或退出后失效。");
        if(team!=null){
            state.addProperty("companionRevivesRemaining",partnership.spent(team.id)?0:1);
            state.addProperty("companionRescueWindowSeconds",CompanionTrial.LAST_STAND_MS/1000);
            var verified=companions(team);
            state.addProperty("companionPresent",!verified.isEmpty());
            if(!verified.isEmpty())state.addProperty("companionVulnerable",exposed(team));
            state.addProperty("companionDefeated",partnership.fallen(team.id));
            for(var body:verified)if(p.getUniqueId().equals(companions.get(body.getUniqueId()).owner())){
                state.addProperty("companionHealth",body.getHealth());break;
            }
            state.addProperty("companionCombatWitnessed",witnessed(p));
            if(partnership.fallen(team.id)){
                state.addProperty("companionHealth",0);
                state.addProperty("instruction","全队已倒地，伙伴救援生命耗尽，本次战败。");
            }else if(partnership.spent(team.id))
                state.addProperty("instruction","本场伙伴救援已用完。存活队友仍可在4格内守护10秒或清场救人。无人可救时按本场战败规则处理。");
            else if(rescueHere&&!verified.isEmpty())state.addProperty("instruction",CompanionTrial.RESCUE_HINT+"伙伴须在倒地25秒内完成。");
        }
        if (team != null) for (UUID id : team.members) {
            Down d = downs.get(id); if (d == null) continue;
            JsonObject target = new JsonObject(); target.addProperty("uuid", id.toString());
            Player member = ResidentCli.find(id); target.addProperty("name", member == null ? "offline" : member.getName());
            target.addProperty("x", d.anchor.getX()); target.addProperty("y", d.anchor.getY()); target.addProperty("z", d.anchor.getZ());
            target.addProperty("world", d.anchor.getWorld().getName());
            long progress = team.paused ? 0 : elapsed(d, System.currentTimeMillis());
            target.addProperty("progressMs", progress);
            target.addProperty("progress", progress / (double) RESCUE_MS);
            target.addProperty("remainingMs", RESCUE_MS - progress);
            target.addProperty("phase", team.paused ? "paused" : d.rescuer == null ? "waiting" : "rescuing");
            target.addProperty("rescuerUuid", d.rescuer == null ? "" : d.rescuer.toString());
            target.addProperty("rescuerName", rescuerName(d));
            target.addProperty("rescuerKind",d.rescuer==null?"none":companions.containsKey(d.rescuer)?"native_companion":"player");
            target.addProperty("nextAction",d.rescuer==null?"前往上述同世界坐标，距离不超过4格、保持视线并连续停留10秒；不用重复施法。":"同一救援者保持距离与视线，等待剩余时间结束。");
            teammates.add(target);
        }
        state.add("downedTeammates", teammates);
        state.addProperty("rescueNeeded",!teammates.isEmpty());
        if(!teammates.isEmpty())state.addProperty("nextAction","优先救援：按downedTeammates的世界和坐标靠近4格，保持视线10秒。继续清场也能复活；未到位不计进度。");
        return state;
    }
    void report(Player p) { p.sendMessage("MC_TRIAL_RESCUE_STATE " + state(p)); }
    private void persist() {
        plugin.getConfig().set(ROOT + ".downed", null);
        downs.forEach((id, d) -> {
            String path = ROOT + ".downed." + id;
            plugin.getConfig().set(path + ".team", d.team);
            plugin.getConfig().set(path + ".down-at",d.downAt);
            plugin.getConfig().set(path + ".anchor", d.anchor); plugin.getConfig().set(path + ".exit", d.exit);
        });
        plugin.getConfig().set(ROOT + ".recoveries", null);
        recoveries.forEach((id, recovery) -> {
            String path = ROOT + ".recoveries." + id;
            plugin.getConfig().set(path + ".exit", recovery.exit);
            plugin.getConfig().set(path + ".team", recovery.team);
            plugin.getConfig().set(path + ".relocate", recovery.relocate);
        });
        plugin.saveConfig();
    }
    private void restore() {
        partnership.restore(plugin.getConfig().getStringList(ROOT+".spent-teams"));
        var saved = plugin.getConfig().getConfigurationSection(ROOT + ".downed");
        if (saved != null) for (String raw : saved.getKeys(false)) try {
            UUID id = UUID.fromString(raw); Location anchor = saved.getLocation(raw + ".anchor"), exit = saved.getLocation(raw + ".exit");
            if (anchor == null || exit == null) throw new IllegalArgumentException("missing_location");
            Down d = new Down(id, saved.getString(raw + ".team", ""), anchor, exit);
            d.downAt=saved.getLong(raw+".down-at",0);
            if (same(team(id), d)) downs.put(id, d); else recoveries.put(id, new Recovery(exit, d.team, true));
        } catch (RuntimeException e) { plugin.getLogger().warning("Invalid rescue checkpoint: " + raw); }
        var pending = plugin.getConfig().getConfigurationSection(ROOT + ".recoveries");
        if (pending != null) for (String raw : pending.getKeys(false)) try {
            Location exit = pending.getLocation(raw + ".exit");
            if (exit != null) recoveries.put(UUID.fromString(raw), new Recovery(exit,
                    pending.getString(raw + ".team", ""), pending.getBoolean(raw + ".relocate", true)));
        } catch (RuntimeException e) { plugin.getLogger().warning("Invalid recovery checkpoint: " + raw); }
    }
    void shutdown() { detachDeathGuard.run(); persist(); for (Down d : downs.values()) if (d.bar != null) d.bar.removeAll(); }
}
