package org.qiandengji.vortex;

import com.google.gson.*;
import java.time.Instant;
import io.vortexcore.VortexCorePlugin;
import io.vortexcore.player.UnifiedPlayer;
import io.vortexcore.quest.*;
import io.vortexcore.combat.ManaManager;
import io.vortexcore.item.CustomItemService;
import io.vortexcore.rpg.effects.EffectCategory;
import io.vortexcore.rpg.effects.EffectService;
import io.vortexcore.rpg.effects.VortexEffectType;
import org.bukkit.*;
import org.bukkit.command.*;
import org.bukkit.configuration.ConfigurationSection;
import org.bukkit.configuration.file.YamlConfiguration;
import org.bukkit.entity.Player;
import org.bukkit.potion.PotionEffect;
import org.bukkit.inventory.*;
import org.bukkit.plugin.java.JavaPlugin;
import java.util.*;
import java.util.concurrent.*;

/** Native Vortex API adapter, not a second XP, mana, class or quest implementation. */
public final class VortexBridge extends JavaPlugin {
    private VortexCorePlugin vortex;
    private QuestService quests;
    private ManaManager mana;
    private ResidentRpgApi residents;
    private HealingCircle healingCircle;
    private MartialSpells martialSpells;
    private ResidentSwordArts swordArts;
    public boolean residentUsesSwords(UUID id){return residents!=null&&residents.usesSwords(id);}
    public void residentTick(UUID id,String role){if(residents==null)residents=new ResidentRpgApi(vortex,this,swordArts);residents.tick(id,role);}
    public String residentState(UUID id){if(residents==null)return "{\"available\":false,\"backend\":\"vortex\",\"reason\":\"profile_loading\"}";return residents.state(id);}
    public String residentSwordReflex(UUID id,UUID targetId){return residents==null?"":residents.swordReflex(id,targetId);}
    public String residentReflex(UUID id,boolean fighting){return residents==null?"":residents.reflex(id,fighting);}
    public boolean residentMana(UUID id,double amount,boolean spend){return residents!=null&&residents.mana(id,amount,spend);}
    public boolean residentRefill(UUID id){return residents!=null&&residents.refill(id);}
    public void residentExperience(UUID id,long amount){if(residents==null)throw new IllegalStateException("profile_loading");residents.xp(id,amount);}
    /** Internal read probe. Does not load a body, create a profile or allocate XP. */
    public Map<String,Object> residentCombatCheckpoint(UUID id) {
        if (!Bukkit.isPrimaryThread() || !isEnabled() || id == null) throw new IllegalStateException("resident_probe_unavailable");
        return residents == null ? Map.of("state","inactive") : residents.combatCheckpoint(id);
    }
    public void residentCombatExperience(UUID id,long cumulative){if(residents==null)throw new IllegalStateException("profile_loading");residents.combatXp(id,cumulative);}
    private CustomItemService items;
    private Map<?,?> registeredEffects=Map.of();
    private YamlConfiguration city;
    private final AuctionSafety auctionSafety=new AuctionSafety();
    public void partyCommand(Player player,String[] args){if(!Bukkit.isPrimaryThread())throw new IllegalStateException("party command requires primary thread");partyCommandReceipt(player,args);}
    public String partyCommandReceipt(Player player,String[] args){
        if(!Bukkit.isPrimaryThread())throw new IllegalStateException("party command requires primary thread");
        var command = new NativeParties(vortex);
        command.command(player,args);
        return command.receipt();
    }
    private final Set<UUID> pending=ConcurrentHashMap.newKeySet();
    private final Gson gson=new GsonBuilder().registerTypeAdapter(Instant.class,(JsonSerializer<Instant>)(value,type,context)->new JsonPrimitive(value.toString())).create();
    @Override public void onEnable(){
        saveDefaultConfig();
        if(!new java.io.File(getDataFolder(),"city-facilities.yml").exists())saveResource("city-facilities.yml",false);
        city=YamlConfiguration.loadConfiguration(new java.io.File(getDataFolder(),"city-facilities.yml"));
        // A preview must never silently add a second combat/stat authority.
        // Production migration needs an explicitly reviewed AgentFriend handoff.
        if(Bukkit.getPluginManager().isPluginEnabled("AgentFriend")&&!legacyRetired()){
            getLogger().severe("拒绝双重RPG权威：此候选只允许独立验证；先完成现有职业和技能迁移。");
            Bukkit.getPluginManager().disablePlugin(Bukkit.getPluginManager().getPlugin("VortexRPG"));
            Bukkit.getPluginManager().disablePlugin(this);return;
        }
        try{
            vortex=(VortexCorePlugin)Bukkit.getPluginManager().getPlugin("VortexRPG");
            if(!vortex.getPluginMeta().getVersion().equals("1.2.2-alpha"))throw new IllegalStateException("Vortex版本未验证");
            quests=vortex.qiandengjiQuests();
            mana=vortex.qiandengjiMana();
            swordArts=new ResidentSwordArts(vortex,this);
            items=vortex.qiandengjiItems();
            registeredEffects=loadRegisteredEffects();
            Objects.requireNonNull(quests);Objects.requireNonNull(mana);
            new QuestReadyNotifier(this,quests);
            validateShops();Bukkit.getPluginManager().registerEvents(new TwinCityGates(this),this);
            Bukkit.getPluginManager().registerEvents(new LegacyRpgCommands(),this);
            vortex.spellbookService().addCastListener((player,id)->Bukkit.getScheduler().runTask(this,()->{
                FortifyDefence.confirmed(player,id);
                notifyAgentFriend("nativeCastConfirmed",new Class<?>[]{Player.class,String.class},player,id);
                if(player.isOnline())player.sendTitle(ChatColor.AQUA+vortex.spellbookService().spellLabel(id),
                        ChatColor.GRAY+"✦ 技能发动 ✦",3,36,8);
            }));
            Bukkit.getPluginManager().registerEvents(new org.bukkit.event.Listener(){
                @org.bukkit.event.EventHandler(priority=org.bukkit.event.EventPriority.MONITOR)
                public void killed(org.bukkit.event.entity.EntityDeathEvent event){
                    Player p=event.getEntity().getKiller();
                    if(p!=null&&event.getEntity() instanceof org.bukkit.entity.Monster)notifyAgentFriend("nativeKillConfirmed",new Class<?>[]{Player.class},p);
                }
            },this);
            auctionSafety.install(vortex);
            healingCircle = new HealingCircle(this, vortex);
            try {
                healingCircle.install();
            } catch (ReflectiveOperationException | RuntimeException | LinkageError incompatible) {
                healingCircle.stop();
                getLogger().log(java.util.logging.Level.WARNING, "Could not enable the healing circle on this Vortex build", incompatible);
            }
            martialSpells=new MartialSpells(this,vortex);
            try{martialSpells.install();}
            catch(ReflectiveOperationException|RuntimeException|LinkageError incompatible){
                martialSpells.stop();
                getLogger().log(java.util.logging.Level.WARNING,"Could not enable equipment techniques",incompatible);
            }
            getLogger().info("Vortex精炼CLI就绪；原生职业/技能/经验/魔力为唯一权威。原生拍卖交付故障已阻止新增操作。");
        }catch(Exception|LinkageError error){
            getLogger().severe("Vortex适配不可用："+error.getClass().getSimpleName());
            if(vortex!=null)Bukkit.getPluginManager().disablePlugin(vortex);
            Bukkit.getPluginManager().disablePlugin(this);
        }
    }
    @Override public void onDisable(){
        try {
            if(swordArts!=null)swordArts.stop();
            if(healingCircle!=null)healingCircle.stop();
            if(martialSpells!=null)martialSpells.stop();
        } finally { auctionSafety.restore(); }
    }
    public boolean healingCircleAvailable(){return healingCircle!=null&&healingCircle.enabled();}
    public boolean equipmentTechniquesAvailable(){return martialSpells!=null&&martialSpells.enabled();}
    Collection<String> availableSpells(Player p,UnifiedPlayer state){
        var ids=new LinkedHashSet<>(vortex.spellbookService().availableSpells(state).stream()
            .filter(id->!id.equals(HealingCircle.ID)||healingCircleAvailable())
            .filter(id->martialSpells==null||!martialSpells.owns(id)||!martialSpells.source(p,state,id).isEmpty()).toList());
        swordArts.abilities(p,state).forEach(art->ids.add(art.get("id").toString().substring("mycli:".length())));
        return ids;
    }
    private Map<String,Object> ability(Player p,UnifiedPlayer state,io.vortexcore.rpg.SpellbookService.EditorSpellSnapshot s){
        var row=new LinkedHashMap<String,Object>(Map.of("id","mycli:"+s.id(),"name",s.displayName(),"level",1,"learned",true,
            "cooldownRemainingMs",vortex.spellbookService().qiandengjiCooldown(p.getUniqueId(),s.id()),
            "cooldownMs",s.cooldownMillis(),"manaCost",io.vortexcore.combat.ManaGate.cost(vortex,s.id())));
        if(martialSpells!=null&&martialSpells.owns(s.id())){
            String source=martialSpells.source(p,state,s.id());
            row.put("source",source);
            row.put("learned",source.equals("profession"));
            row.put("targetHint",MartialSpells.Art.of(s.id()).description);
        }
        return row;
    }
    boolean healingCircleSuggested(Player p,UnifiedPlayer state){
        return healingCircleAvailable()&&healingCircle.suggested(p,state);
    }
    public CompletableFuture<Boolean> learnHealingCircleReward(Player p){
        if(!healingCircleAvailable()||!pending.add(p.getUniqueId()))
            return CompletableFuture.failedFuture(new IllegalStateException("circle_learning_unavailable"));
        try{
            return healingCircle.learnFromReward(p,profile(p)).thenApply(saved->true)
                .whenComplete((saved,error)->pending.remove(p.getUniqueId()));
        }catch(RuntimeException failure){
            pending.remove(p.getUniqueId());
            return CompletableFuture.failedFuture(failure);
        }
    }
    public void castHealingCircleFromWheel(Player p,Location eye){
        var request=new BridgeRules.Request("cast","cast",List.of(HealingCircle.ID),false,false);
        try{castCircle(p,profile(p),request,eye,false);}catch(RuntimeException denied){failure(p,request,denied);}
    }
    private void castCircle(Player p,UnifiedPlayer state,BridgeRules.Request r,Location eye,boolean assist){
        if(!healingCircleAvailable())throw new IllegalArgumentException("[skill_locked] 治愈之环暂不可用。");
        if(!pending.add(p.getUniqueId()))throw new IllegalStateException("上一操作仍在确认，请查原结果。");
        try{
            var result=healingCircle.cast(p,state,eye,assist);
            async(p,r,result.whenComplete((value,error)->pending.remove(p.getUniqueId())),"治愈之环已放置；实际治疗在随后数秒内发生。");
        }catch(RuntimeException failure){
            pending.remove(p.getUniqueId());
            throw failure;
        }
    }
    private void notifyAgentFriend(String name,Class<?>[] types,Object...args){
        var af=Bukkit.getPluginManager().getPlugin("AgentFriend");if(af==null||!af.isEnabled())return;
        try{af.getClass().getMethod(name,types).invoke(af,args);}catch(Exception error){getLogger().warning("冒险证明未能确认："+name+"；不伪造考试完成。");}
    }
    public void recordDungeonCompletion(Player p,String site,String run){
        if(!Bukkit.isPrimaryThread()||!site.matches("[a-z0-9_]{1,48}"))throw new IllegalArgumentException("场次参数无效");
        UUID.fromString(run);quests.progressObjectiveByType(p,QuestObjectiveType.KILL_BOSS,"site_"+site,1);
    }
    public boolean hasQuest(String id){return quests.registry().find(id).isPresent();}
    /** Current configured spell definitions only; no player mutation or inferred unlock. */
    public String commandAdviceCatalog(){
        if(!Bukkit.isPrimaryThread())throw new IllegalStateException("catalog requires primary thread");
        var entries=vortex.spellbookService().editorSpellSnapshots().stream().sorted(Comparator.comparing(s->s.id())).limit(256).map(s->Map.of(
            "id",s.id(),"summary",vortex.spellbookService().spellLabel(s.id())+"；"+SkillTransition.effects(s.mechanics())+"；目标："+SkillTransition.targets(s.targeters()),
            "requirements","至少Lv"+s.minLevel()+"；魔力"+io.vortexcore.combat.ManaGate.cost(vortex,s.id())+"；冷却"+s.cooldownMillis()/1000.0+"秒；职业和已学要求查询 /mycli skills info "+s.id())).toList();
        return gson.toJson(entries);
    }
    /** Native definitions/PDC, never a renamed ordinary stick or book. */
    public boolean hasUsableDungeonWeapon(Player p){
        if(!Bukkit.isPrimaryThread())throw new IllegalStateException("main thread required");
        String selected=vortex.classSkillService().selectedClassDefinition(profile(p)).map(c->c.id()).orElse("");
        if(selected.isEmpty())return false;
        var stacks=new ArrayList<ItemStack>(Arrays.asList(p.getInventory().getStorageContents()));
        stacks.add(p.getInventory().getItemInOffHand());
        for(ItemStack item:stacks){
            if(item==null||item.getAmount()<1)continue;
            var def=items.definition(items.resolveId(item));
            if(def.isPresent()&&def.get().material()==item.getType()&&def.get().hasAbilityHook()
                    &&selected.equals(def.get().requiredClassId()))return true;
        }return false;
    }
    public boolean hasUsableRangedDungeonWeapon(Player p, List<ItemStack> candidates) {
        if (!Bukkit.isPrimaryThread()) throw new IllegalStateException("main thread required");
        var state = profile(p);
        var role = vortex.classSkillService().selectedClassDefinition(state);
        if (role.isEmpty()) return false;
        var spellbook = vortex.spellbookService();
        var usable = new HashSet<>(spellbook.availableSpells(state));
        var offensive = new HashSet<String>();
        for (var spell : spellbook.editorSpellSnapshots()) {
            if (state.level() < spell.minLevel()
                    || !spell.requiredClasses().isEmpty() && !spell.requiredClasses().contains(role.get().id())) continue;
            boolean remote = spell.targeters().stream().anyMatch(target ->
                Set.of("nearby_monster", "ray", "cone").contains(Objects.toString(target.get("type"), ""))
                    && target.get("range") instanceof Number range && range.doubleValue() > 4);
            if (remote && spell.mechanics().stream().anyMatch(effect -> "damage".equals(effect.get("type"))))
                offensive.add(spell.id());
        }
        String active = spellbook.activeSpellId(state).orElse("");
        for (ItemStack item : candidates) {
            var definition = items.definition(items.resolveId(item));
            if (definition.isEmpty() || definition.get().material() != item.getType()
                    || definition.get().requiredClassId()!=null&&!definition.get().requiredClassId().isBlank()
                        && !role.get().id().equals(definition.get().requiredClassId())) continue;
            for (var binding : List.of(definition.get().leftClickAbility(), definition.get().rightClickAbility())) {
                if (binding.useActiveSpell() && offensive.contains(active) && usable.contains(active)) return true;
                if (binding.useSpellId() != null && offensive.contains(binding.useSpellId())) return true;
            }
        }
        return false;
    }

    private Map<?,?> loadRegisteredEffects() {
        try {
            // The pinned qd29 API exposes effect IDs but not categories. Read its live registry,
            // so a reload takes effect without disk IO during the server's combat tick.
            var registry=EffectService.class.getDeclaredField("effects");
            registry.setAccessible(true);
            if (registry.get(vortex.effectService()) instanceof Map<?,?> effects) return effects;
        } catch (ReflectiveOperationException | RuntimeException unavailable) {
            getLogger().warning("Vortex effect categories unavailable for room clear: " + unavailable.getClass().getSimpleName());
        }
        return Map.of();
    }

    /** Restore the authoritative pool for an online member after the game commits a room clear. */
    public boolean refillDungeonMana(Player p) {
        if (!Bukkit.isPrimaryThread() || !p.isOnline() || p.isDead()) return false;
        var state = profile(p);
        mana.setMana(p.getUniqueId(), mana.getMaxMana(p));
        var context = new io.vortexcore.magic.SpellContext(UUID.randomUUID(), state, p.getLocation(), vortex.nexusBus(), p);
        var target = new io.vortexcore.magic.SpellTarget(io.vortexcore.magic.SpellTarget.TargetKind.ENTITY, p.getUniqueId(), p.getLocation());
        for (Object value : registeredEffects.values())
            if (value instanceof VortexEffectType effect && effect.category()==EffectCategory.HARMFUL)
                vortex.effectService().removeEffect(context, target, effect.id(), Integer.MAX_VALUE)
                    .exceptionally(error -> {getLogger().warning("Dungeon effect cleanup failed for " + effect.id());return null;});
        return true;
    }
    private boolean legacyRetired(){
        if(!getConfig().getString("backend","preview").equals("vortex"))return false;
        try{return Boolean.TRUE.equals(Bukkit.getPluginManager().getPlugin("AgentFriend").getClass().getMethod("nativeRpgSelected").invoke(Bukkit.getPluginManager().getPlugin("AgentFriend")));}
        catch(Exception e){return false;}
    }
    private String activeSkill(UnifiedPlayer state) {
        return (swordArts.isSwordsman(state) ? vortex.classSkillService().activeSpellId(state)
                : vortex.spellbookService().activeSpellId(state)).orElse("");
    }

    // Narrow public ABI consumed by AgentFriend without importing native classes.
    // No full metadata, raw profile or credentials are exposed to clients.
    private final ProfessionOverview professionView = new ProfessionOverview();
    private final NativeLegacyPoints legacyPoints = new NativeLegacyPoints();
    private record QuestRead(CompletableFuture<JsonObject> future,long requested) {}
    private final Map<UUID,QuestRead> questReads=new HashMap<>();
    /** Own native quests only. Database reads may be pending; never block the game thread or start/claim a quest. */
    public JsonObject taskOverview(Player p) {
        JsonObject out=new JsonObject();out.addProperty("queryOnly",true);out.addProperty("available",false);out.add("items",new JsonArray());
        if(!Bukkit.isPrimaryThread()||p==null||!p.isOnline()||vortex==null||quests==null){out.addProperty("reason","native_tasks_unavailable");return out;}
        UUID actor=p.getUniqueId();var profiles=vortex.playerProfileService();
        var profile=profiles.qiandengjiLoading(actor)?Optional.<UnifiedPlayer>empty():profiles.profile(actor);
        if(profile.isEmpty()){out.addProperty("reason","original_profile_loading");return out;}
        int level=profile.get().level();long now=System.currentTimeMillis();
        questReads.keySet().removeIf(id->Bukkit.getPlayer(id)==null);QuestRead read=questReads.get(actor);
        if(read==null||read.future().isDone()&&now-read.requested()>=1000) {
            CompletableFuture<JsonObject> query=quests.questData(actor).thenApply(data->{
                if(data==null||!actor.equals(data.playerId()))throw new IllegalStateException("quest_actor_mismatch");
                JsonObject result=new JsonObject();result.addProperty("queryOnly",true);result.addProperty("available",true);
                result.addProperty("observedAt",System.currentTimeMillis());result.addProperty("sourceRevision",data.revision());
                JsonArray rows=new JsonArray();
                for(var progress:data.quests().values().stream().filter(q->q.state()==QuestState.ACTIVE).sorted(Comparator.comparing(QuestProgress::questId)).limit(64).toList()) {
                    var definition=quests.registry().find(progress.questId());JsonObject row=new JsonObject();row.addProperty("id",progress.questId());
                    if(definition.isEmpty()){row.addProperty("available",false);row.addProperty("title",progress.questId());row.addProperty("state","unavailable");row.addProperty("nextCommand","/mycli tasks status");}
                    else {var q=definition.get();row.addProperty("title",q.name());row.addProperty("available",true);row.addProperty("state",progress.allObjectivesComplete()?"ready":"active");
                        row.addProperty("nextAction",QuestText.progress(q,progress));row.addProperty("nextCommand",QuestText.nextCommand(q,data,level));
                        if(progress.startedAt()!=null)row.addProperty("startedAt",progress.startedAt().toEpochMilli());}
                    rows.add(row);
                }
                result.add("items",rows);return result;
            });
            read=new QuestRead(query,now);questReads.put(actor,read);
        }
        var query=read.future();
        if(!query.isDone()){out.addProperty("reason","native_tasks_loading");return out;}
        if(query.isCompletedExceptionally()||query.isCancelled()){out.addProperty("reason","native_tasks_unavailable");return out;}
        JsonObject cached=query.getNow(null);if(cached==null)return out;
        JsonObject result=cached.deepCopy();int awaiting=quests.qiandengjiPendingRewards(actor);
        if(awaiting>0){JsonObject pending=new JsonObject();pending.addProperty("id","pending_rewards");pending.addProperty("title","职业任务奖励待对账");pending.addProperty("available",false);pending.addProperty("state","unavailable");pending.addProperty("reason","original_rewards_pending");pending.addProperty("nextAction","有 "+awaiting+" 笔原奖励待核对，不重复领取；查询原回执或联系服主");pending.addProperty("nextCommand","/mycli tasks status");result.getAsJsonArray("items").add(pending);}
        return result;
    }

    /** Read-only; default/summary/status consumers must render this same projection. */
    public JsonObject professionOverview(Player p) {
        return professionView.read(vortex, p);
    }

    /** Stable private handoff ID; not a UUID/account-list export. */
    public String legacyPointsTransferId(Player p, String sourceHash) {
        if (p == null || sourceHash == null || !sourceHash.matches("[0-9a-f]{64}"))
            throw new IllegalArgumentException("original_actor_and_source_sha256_required");
        return LegacyPointMigration.transferId(p.getUniqueId(), sourceHash);
    }

    /** Caller MUST first durably freeze the source snapshot+intent (see LegacyPointMigration.SourceStore).
     * Confirm only the source receipt after confirmed=true. Never edit earned/spent/levels/old skills.
     * Explicit migrate/login/profile-ready only; no query handler may call this method.
     * Same transfer after an unknown result reconciles the native receipt, never replays a grant. */
    public CompletableFuture<JsonObject> migrateLegacyPoints(Player p, int earned, int spent,
            String sourceHash, String transferId) {
        try {
            var source = new LegacyPointMigration.Source(p.getUniqueId(), earned, spent, sourceHash, transferId);
            if (vortex == null) return CompletableFuture.completedFuture(source.result("native_unavailable", false, false));
            return legacyPoints.migrate(p, source, vortex.playerProfileService(), vortex.classSkillService());
        } catch (IllegalArgumentException | NullPointerException invalid) {
            var result = new JsonObject();
            result.addProperty("confirmed", false); result.addProperty("pending", false);
            result.addProperty("status", "rejected"); result.addProperty("reason", "invalid_actor_or_transfer_payload");
            return CompletableFuture.completedFuture(result);
        }
    }

    private void professionSummary(Player p, BridgeRules.Request request) {
        JsonObject data = professionOverview(p);
        if (request.json()) p.sendMessage("MC_RPG " + data);
        else p.sendMessage("[RPG] " + ProfessionOverview.text(data));
    }

    private static String[] professionQueryAliases(String[] raw) {
        var words = new ArrayList<String>();
        for (String word : raw) if (!word.startsWith("-")) words.add(word.toLowerCase(Locale.ROOT));
        if (!words.isEmpty() && words.getFirst().equals("rpg")) words.removeFirst();
        if (words.equals(List.of("skills", "list", "profession"))) {
            var aliased = new ArrayList<String>(); aliased.add("profession"); aliased.add("status");
            for (String word : raw) if (word.startsWith("-")) aliased.add(word);
            return aliased.toArray(String[]::new);
        }
        if (words.size() == 2 && Set.of("class", "profession", "职业").contains(words.getFirst())
                && words.get(1).equals("summary")) {
            String[] aliased = raw.clone();
            for (int i = 0; i < aliased.length; i++) if (aliased[i].equalsIgnoreCase("summary")) aliased[i] = "status";
            return aliased;
        }
        return raw;
    }

    public String selfState(Player p){
        if(!Bukkit.isPrimaryThread())throw new IllegalStateException("main thread required");
        var state=profile(p);String id=vortex.classSkillService().selectedClassDefinition(state).map(c->c.id()).orElse("");
        var known=Set.copyOf(availableSpells(p,state));
        var result=new LinkedHashMap<String,Object>(Map.of("available",true,"backend","vortex","combat",id,"level",state.level(),"xp",state.experience(),
            "skillPoints",vortex.classSkillService().unspentSkillPoints(state),"activeSkill",activeSkill(state),
            "mana",Map.of("current",mana.getMana(p.getUniqueId()),"max",mana.getMaxMana(p)),
            "economy",Map.of("available",vortex.qiandengjiVault().isAvailable(),"balance",vortex.qiandengjiVault().balance(p)),
            "abilities",vortex.spellbookService().editorSpellSnapshots().stream().filter(s->known.contains(s.id())).limit(48).map(s->ability(p,state,s)).toList()));
        var abilities=new ArrayList<Object>((List<?>)result.get("abilities"));
        abilities.addAll(swordArts.abilities(p,state));
        result.put("abilities",abilities);
        result.put("className",BridgeRules.className(id));
        if(healingCircleAvailable()&&healingCircle.cleric(state))result.put("healingCircle",healingCircle.describe(p,state));
        if(equipmentTechniquesAvailable()){
            var effect=martialSpells.evidence(p.getUniqueId());
            if(!effect.isEmpty())result.put("lastTechniqueEffect",effect);
            if(martialSpells.readyCounter(p,state)&&vortex.spellbookService().qiandengjiCooldown(p.getUniqueId(),MartialSpells.Art.COUNTER.id)<=0
                    &&mana.hasMana(p.getUniqueId(),io.vortexcore.combat.ManaGate.cost(vortex,MartialSpells.Art.COUNTER.id)))
                result.put("interruptOpportunity",Map.of("id",MartialSpells.Art.COUNTER.id,"target","毒藤祭仪师","ready",true));
        }
        result.putAll(io.vortexcore.rpg.ExperienceProgress.of(state,vortex.playerProfileService().experienceCurve()).fields());
        return gson.toJson(result);
    }
    /** Cache-only lookup of the original player profile. Never constructs or joins a player. */
    public String originalRoleProgress(UUID id) {
        if (!Bukkit.isPrimaryThread() || !isEnabled() || vortex == null || id == null)
            throw new IllegalStateException("Original RPG profile unavailable");
        var result = new JsonObject();
        result.addProperty("backend", "vortex");
        var profiles = vortex.playerProfileService();
        var profile = profiles.qiandengjiLoading(id) ? Optional.<UnifiedPlayer>empty() : profiles.profile(id);
        result.addProperty("available", profile.isPresent());
        if (profile.isEmpty()) {
            result.addProperty("reason", "original_profile_not_loaded");
            return result.toString();
        }
        var state = profile.get();
        result.addProperty("combat", vortex.classSkillService().selectedClassDefinition(state).map(c -> c.id()).orElse(""));
        result.addProperty("level", state.level());
        result.addProperty("xp", state.experience());
        result.addProperty("skillPoints", vortex.classSkillService().unspentSkillPoints(state));
        result.addProperty("activeSkill", vortex.spellbookService().activeSpellId(state).orElse(""));
        return result.toString();
    }

    /** Read-only native roster; no commands, invitation, teleport or enrollment. */
    public String partyState(Player p){
        var result=new LinkedHashMap<>(NativePartyView.state(vortex,p));
        // Existing AgentFriend ABI expects UUID strings here; rich rows remain under memberDetails.
        result.put("memberDetails",result.get("members"));
        result.put("members",vortex.expeditionPartyManager().membersOf(p.getUniqueId()).stream()
            .filter(id->Boolean.TRUE.equals(result.get("inParty"))).map(UUID::toString).sorted().toList());
        return gson.toJson(result);
    }
    private final Map<UUID,CompletableFuture<JsonObject>> viewerTalents=new HashMap<>();
    private final Map<UUID,Long> viewerTalentTimes=new HashMap<>();
    /** Bounded display projection. Never waits for a database future on the tick thread. */
    public String viewerState(Player p){
        var result=JsonParser.parseString(selfState(p)).getAsJsonObject();
        result.add("party",JsonParser.parseString(partyState(p)));
        long now=System.currentTimeMillis();UUID id=p.getUniqueId();
        viewerTalents.keySet().removeIf(uuid->Bukkit.getPlayer(uuid)==null);
        viewerTalentTimes.keySet().retainAll(viewerTalents.keySet());
        var future=viewerTalents.get(id);
        if(future==null||future.isDone()&&now-viewerTalentTimes.getOrDefault(id,0L)>=1000){
            future=vortex.qiandengjiTalents().talentData(id).thenApply(data->{
                var value=new JsonObject();value.addProperty("available",true);value.addProperty("points",data.talentPoints());
                value.add("allocated",gson.toJsonTree(data.allocatedNodes()));return value;
            }).exceptionally(error->{var value=new JsonObject();value.addProperty("available",false);return value;});
            viewerTalents.put(id,future);viewerTalentTimes.put(id,now);
        }
        var unavailable=new JsonObject();unavailable.addProperty("available",false);
        result.add("talents",future.getNow(unavailable));
        return gson.toJson(result);
    }
    private RecyclingSettlement recycling;
    private RecyclingSettlement recycling(){
        if(recycling==null)recycling=new RecyclingSettlement(this,vortex.qiandengjiVault());
        return recycling;
    }
    public String recyclingState(Player p){return recycling().state(p);}
    public double goldBalance(UUID owner){
        if(!Bukkit.isPrimaryThread()||!vortex.qiandengjiVault().isAvailable())throw new IllegalStateException("native economy unavailable");
        return vortex.qiandengjiVault().balance(Bukkit.getOfflinePlayer(owner));
    }
    public String settleMoney(Player p,String request,long delta,String snapshot,Runnable domainWrite){
        return recycling().money(p,request,delta,snapshot,domainWrite);
    }
    public void settleRecycling(Player p,String quote,long coins,String snapshot,Runnable remove,java.util.function.Consumer<String> finish){
        recycling().settle(p,quote,coins,snapshot,remove,finish);
    }
    public boolean consumeCommonMana(Player p,double amount){
        if(!Bukkit.isPrimaryThread()||!Double.isFinite(amount)||amount<0||!p.isOnline())return false;
        profile(p);return mana.consumeMana(p.getUniqueId(),amount);
    }
    /** Internal bounded advice context supplied by AgentFriend, never by command arguments. */
    public void describeJourney(Player p,String contextJson,boolean intro,boolean json){
        if(!Bukkit.isPrimaryThread())throw new IllegalStateException("main thread required");
        var context=JsonParser.parseString(contextJson).getAsJsonObject();
        var request=new BridgeRules.Request("status","list",List.of(),json,false);
        profile(p);
        quests.questData(p.getUniqueId()).thenApply(data->data).orTimeout(5,TimeUnit.SECONDS).whenComplete((questsData,error)->{if(!isEnabled())return;Bukkit.getScheduler().runTask(this,()->{
            if(!p.isOnline())return;
            try{
                if(error!=null)throw new IllegalStateException("任务资料暂不可用，未推断为空任务",error);
                var state=profile(p);String id=vortex.classSkillService().selectedClassDefinition(state).map(c->c.id()).orElse("");
                var missing=new ArrayList<String>();if(context.has("missingEquipment"))context.getAsJsonArray("missingEquipment").forEach(v->missing.add(v.getAsString()));
                var facts=new RpgJourney.Facts(id,state.level(),p.getHealth(),p.getMaxHealth(),p.getFoodLevel(),mana.getMana(p.getUniqueId()),
                    cooldown(context,"foodCooldownMs"),cooldown(context,"selfhealCooldownMs"),
                    !p.isDead()&&(!context.has("canAct")||context.get("canAct").getAsBoolean()),
                    context.has("downed")&&context.get("downed").getAsBoolean(),context.has("inDungeon")&&context.get("inDungeon").getAsBoolean(),
                    pending.contains(p.getUniqueId()),quests.qiandengjiPendingRewards(p.getUniqueId()),missing,p.getWorld().getName());
                int freeSlots=(int)Arrays.stream(p.getInventory().getStorageContents()).filter(i->i==null||i.getType().isAir()).count();
                var advice=RpgJourney.next(facts,quests.registry().all().values(),questsData,freeSlots);
                if(advice.reason().equals("inventory_full")&&mana.getMana(p.getUniqueId())>=2){
                    // Suggest one reversible transfer of common plain surplus,
                    // never automatically move it or select bound/held/custom gear.
                    Set<String> surplus=Set.of("COBBLESTONE","COBBLED_DEEPSLATE","DIRT","STONE","ANDESITE","DIORITE","GRANITE","WHEAT_SEEDS","ROTTEN_FLESH");
                    for(int slot=0;slot<36;slot++){
                        var item=p.getInventory().getItem(slot);
                        if(item==null||slot==p.getInventory().getHeldItemSlot()||!surplus.contains(item.getType().name())||item.hasItemMeta())continue;
                        advice=new RpgJourney.Advice("storage","inventory_full","可先把第"+slot+"格 "+item.getType().getKey()+" ×"+item.getAmount()+" 存入本人个人箱；成功2魔力，不用先开界面或传送","/mycli arena stash putslot "+slot+" "+item.getAmount(),"/mycli inventory","",List.of());break;
                    }
                }
                advice=RpgJourney.withContext(advice,context.has("guild")?gson.fromJson(context.get("guild"),Map.class):null,
                    context.has("trial")?gson.fromJson(context.get("trial"),Map.class):null);
                var out=new LinkedHashMap<String,Object>();out.put("readOnly",true);out.put("queryOnly",true);out.put("backend","vortex");out.put("authority","VortexRPG");
                out.put("class",intro?id:id.isEmpty()?"none":id);out.put("level",state.level());out.put("xp",state.experience());out.put("location",PlayerLocationView.location(p));
                out.putAll(io.vortexcore.rpg.ExperienceProgress.of(state,vortex.playerProfileService().experienceCurve()).fields());out.put("health",p.getHealth());out.put("maxHealth",p.getMaxHealth());out.put("food",p.getFoodLevel());out.put("mode",p.getGameMode().name());out.put("activeEffects",activeEffects(p));
                if(context.has("keepInventory"))out.put("keepInventory",context.get("keepInventory").getAsBoolean());
                if(context.has("campaign")&&context.get("campaign").isJsonObject())out.put("campaign",context.get("campaign"));
                if(context.has("rescue"))out.put("rescue",gson.fromJson(context.get("rescue"),Map.class));
                out.put("mana",Math.round(mana.getMana(p.getUniqueId())));out.put("maxMana",Math.round(mana.getMaxMana(p)));out.put("pending",pending.contains(p.getUniqueId()));
                boolean economyReady=vortex.qiandengjiVault().isAvailable();
                out.put("economy",economyReady?Map.of("available",true,"balance",vortex.qiandengjiVault().balance(p),"currency","金币"):Map.of("available",false,"currency","金币"));
                out.put("preview",!getConfig().getString("backend","preview").equals("vortex"));out.put("guide",advice.data());out.put("nextAction",advice.action());out.put("verifyCommand",advice.verify());
                if(!advice.command().isEmpty())out.put("nextCommand",advice.command());
                out.put("helpCommand","/mycli --help");out.put("rulesCommand","/mycli rules");
                if(intro)out.put("activityGuide",activityGuide());
                out.put("inventory",Map.of("freeStorageSlots",freeSlots,"storageCommand","/mycli arena stash","recycleCommand","/mycli arena recycle list"));
                if(json){p.sendMessage((intro?"MC_INTRO ":"MC_RPG ")+gson.toJson(out));return;}
                p.sendMessage("[RPG] "+(intro?"[破晓攻略] ":"[状态] ")+BridgeRules.className(id)+" Lv."+state.level()+"；本级经验 "+io.vortexcore.rpg.ExperienceProgress.of(state,vortex.playerProfileService().experienceCurve()).display()+"；位置 "+PlayerLocationView.text(p)+"；生命 "+Math.round(p.getHealth())+"/"+Math.round(p.getMaxHealth())+"；饱食 "+p.getFoodLevel()+"/20；魔力 "+out.get("mana")+"/"+out.get("maxMana")+"；金币 "+(economyReady?vortex.qiandengjiVault().balance(p):"未就绪")+activeEffectsText(p)+(Boolean.TRUE.equals(out.get("keepInventory"))?"；死亡保留背包装备":""));
                if(context.has("campaignText")&&context.get("campaignText").isJsonPrimitive())
                    p.sendMessage(context.get("campaignText").getAsString());
                p.sendMessage("[RPG] "+advice.text());
                if(intro){
                    var starter=vortex.classSkillService().classProfile(id).map(c->c.starterSpellId()).filter(s->s!=null&&!s.isBlank());
                    p.sendMessage("[RPG] "+starter.map(s->"本职起始技 "+s+"；目标/耗魔：/mycli skills info "+s).orElse("基础技无需选职或学习：/mycli skills list common")+"。个人箱：/mycli arena stash；交易金币：/mycli trade wallet。规则：/mycli rules");
                    for(String line:activityGuide())p.sendMessage("[活动] "+line);
                }
            }catch(Exception|LinkageError failure){failure(p,request,failure);}
        });});
    }
    private static long cooldown(JsonObject context,String key){return context.has(key)&&!context.get(key).isJsonNull()?Math.max(0,context.get(key).getAsLong()):-1;}
    private static List<String> activityGuide(){return List.of(
        "遗迹：/mycli dungeon info <ID> 核对战备。穿齐四甲，带近战和可用远程武器到首室，一人 /mycli dungeon start <ID>；在场且达标者自动参战。",
        "试炼塔：/mycli goto arena 直达主世界入口（6魔力）。穿齐四甲，带近战和可用远程武器；按钮12格内一人 /mycli arena start。每次从第1层开始，清层立即恢复并自动下楼。查看 /mycli arena status。",
        "买卖：/mycli commission list；买方 publish delivery <物品ID> <数量> <金币报酬> <标题> 托管金币，卖方 accept <ID> 后 claim <ID> 交物领钱。报价/查询不算成交；原生拍卖仍维护。",
        "满包：按 status 给出的 arena stash putslot <背包0–35槽> <数量> 直接远程存箱，收到moved>0才完成；无需开界面或回城。多余装备 /mycli arena recycle list，再quote/sell。更多玩法：/mycli world list；随机集结：/mycli world events。");}
    public void tradeCommand(Player p,String[] raw){
        if(!Bukkit.isPrimaryThread())throw new IllegalStateException("main thread required");profile(p);
        boolean json=Arrays.asList(raw).contains("--json");var words=new ArrayList<>(Arrays.asList(raw));words.removeIf(s->s.equals("--json"));
        String action=words.isEmpty()?"":words.getFirst().toLowerCase(Locale.ROOT);
        boolean menu=words.equals(List.of("auction","menu"));
        if(!(words.size()==1&&Set.of("wallet","auction").contains(action))&&!menu||menu&&json){p.sendMessage("[RPG] [invalid_argument] 用法：/mycli trade wallet [--json] 或 trade auction [--json]；打开菜单：trade auction menu。未交易。");return;}
        if(action.equals("auction")){if(json)p.sendMessage("MC_RPG "+gson.toJson(Map.of("queryOnly",true,"available",false,"changed",false,"reason","auction_unavailable","nextCommand","/mycli trade wallet")));else p.sendMessage(AuctionSafety.MESSAGE);return;}
        if(!vortex.qiandengjiVault().isAvailable()){if(json)p.sendMessage("MC_RPG "+gson.toJson(Map.of("queryOnly",true,"available",false,"reason","economy_unavailable","nextCommand","/mycli trade wallet")));else p.sendMessage("[RPG] [economy_unavailable] 金币服务未就绪；本次未交易，不能把未知余额当作0。稍后查询：/mycli trade wallet");return;}
        var out=new LinkedHashMap<String,Object>();out.put("queryOnly",true);out.put("available",true);out.put("currency","金币");out.put("balance",vortex.qiandengjiVault().balance(p));out.put("auctionAvailable",false);out.put("nextCommand","/mycli tasks list");
        String text="金币余额 "+out.get("balance")+"；任务、回收、试炼和商店共用此账户。玩家买卖用金币托管委托：/mycli commission list；原生拍卖交付故障仍在维护。公共补给：/mycli guild shared。";
        if(json)p.sendMessage("MC_RPG "+gson.toJson(out));else p.sendMessage("[RPG] "+text);
    }
    private UnifiedPlayer profile(Player p){
        if(vortex.playerProfileService().qiandengjiLoading(p.getUniqueId()))throw new IllegalStateException("角色资料仍在加载，请稍后查询 status；不要重复执行。");
        return vortex.playerProfileService().profile(p.getUniqueId()).orElseThrow(()->new IllegalStateException("角色资料尚不可用，请稍后查询 status。"));
    }
    @Override public boolean onCommand(CommandSender sender,Command command,String label,String[] raw){
        if(!(sender instanceof Player p)){sender.sendMessage("此入口只操作本人角色。");return true;}
        BridgeRules.Request r;
        try{r=BridgeRules.parse(professionQueryAliases(raw));}catch(IllegalArgumentException e){if(Arrays.asList(raw).contains("--json"))p.sendMessage("MC_RPG "+gson.toJson(Map.of("success",false,"reason","invalid_argument","changed",false,"message",e.getMessage(),"nextCommand",e instanceof BridgeRules.InvalidArgument invalid?invalid.nextCommand():"/mycli --help")));else p.sendMessage("[RPG] "+e.getMessage());return true;}
        try{
            if(r.help()){help(p,r);return true;}
            if(!getConfig().getString("backend","preview").equals("vortex")&&!getConfig().getStringList("allowed-worlds").contains(p.getWorld().getName()))throw new IllegalArgumentException("当前世界未开放Vortex预览。");
            if(r.group().equals("class")&&r.action().equals("status")){noArgs(r);professionSummary(p,r);return true;}
            var state=profile(p);
            if(swordCommand(p,state,r)||skillFailure(p,state,r))return true;
            switch(r.group()){
                case "status"->status(p,state,r);
                case "class"->classes(p,state,r);
                case "skills"->skills(p,state,r);
                case "cast"->{
                    String id=BridgeRules.id(r);
                    if(id.equals(HealingCircle.ID))castCircle(p,state,r,null,true);
                    else write(p,r,()->vortex.spellbookService().cast(p,state,id),false,"技能已执行；效果以现场和 status 为准。");
                }
                case "quests"->quests(p,r);
                case "shop"->shop(p,r);
                case "town"->town(p,r);
                default->throw new IllegalArgumentException("查看 /mycli --help");
            }
        }catch(Exception|LinkageError e){failure(p,r,e);}
        return true;
    }

    /** Live potion effects for status; fortify Resistance I etc. were missing from readout. */
    private static List<Map<String,Object>> activeEffects(Player p){
        var list=new ArrayList<Map<String,Object>>();
        for(PotionEffect e:p.getActivePotionEffects()){
            list.add(activeEffect(e.getType().getKey().getKey(),e.getAmplifier(),e.getDuration()));
        }
        return list;
    }
    private static Map<String,Object> activeEffect(String type,int amplifier,int ticks){
        var row=new LinkedHashMap<String,Object>();
        row.put("type",type);row.put("name",effectName(type));row.put("amplifier",amplifier);
        row.put("level",amplifier+1);row.put("durationTicks",ticks);row.put("infinite",ticks==PotionEffect.INFINITE_DURATION);
        return row;
    }
    private static String effectName(String type){return switch(type){
        case "speed"->"速度";case "slowness"->"缓慢";case "haste"->"急迫";case "mining_fatigue"->"挖掘疲劳";
        case "strength"->"力量";case "instant_health"->"瞬间治疗";case "instant_damage"->"瞬间伤害";case "jump_boost"->"跳跃提升";
        case "nausea"->"反胃";case "regeneration"->"生命恢复";case "resistance"->"抗性提升";case "fire_resistance"->"抗火";
        case "water_breathing"->"水下呼吸";case "invisibility"->"隐身";case "blindness"->"失明";case "night_vision"->"夜视";
        case "hunger"->"饥饿";case "weakness"->"虚弱";case "poison"->"中毒";case "wither"->"凋零";
        case "health_boost"->"生命提升";case "absorption"->"伤害吸收";case "saturation"->"饱和";case "glowing"->"发光";
        case "levitation"->"漂浮";case "luck"->"幸运";case "unluck"->"霉运";case "slow_falling"->"缓降";
        case "conduit_power"->"潮涌能量";case "dolphins_grace"->"海豚的恩惠";case "bad_omen"->"不祥之兆";
        case "hero_of_the_village"->"村庄英雄";case "darkness"->"黑暗";case "trial_omen"->"试炼之兆";case "raid_omen"->"袭击之兆";
        case "wind_charged"->"蓄风";case "weaving"->"盘丝";case "oozing"->"渗浆";case "infested"->"虫蚀";default->type;
    };}
    private static String activeEffectsText(Player p){
        return activeEffectsText(activeEffects(p));
    }
    private static String activeEffectsText(List<Map<String,Object>> list){
        if(list.isEmpty())return "";
        var parts=new ArrayList<String>();
        for(var row:list){
            int amp=((Number)row.get("amplifier")).intValue();
            int ticks=((Number)row.get("durationTicks")).intValue();
            String duration=Boolean.TRUE.equals(row.get("infinite"))?"持续生效":String.format(Locale.ROOT,"%.1f秒",Math.max(0,ticks)/20.0);
            parts.add(row.get("name")+" "+(amp+1)+"级 "+duration);
        }
        return "；临时效果 "+String.join("、",parts);
    }

    private void status(Player p,UnifiedPlayer state,BridgeRules.Request r){
        String id=vortex.classSkillService().selectedClassDefinition(state).map(c->c.id()).orElse("none");
        String next="/mycli "+(id.equals("none")?"profession list":"tasks status");
        var data=new LinkedHashMap<String,Object>();
        data.put("authority","VortexRPG");data.put("class",id);data.put("level",state.level());data.put("xp",state.experience());data.put("location",PlayerLocationView.location(p));
        data.putAll(io.vortexcore.rpg.ExperienceProgress.of(state,vortex.playerProfileService().experienceCurve()).fields());data.put("mana",Math.round(mana.getMana(p.getUniqueId())));data.put("maxMana",Math.round(mana.getMaxMana(p)));
        data.put("health",p.getHealth());data.put("maxHealth",p.getMaxHealth());data.put("food",p.getFoodLevel());data.put("mode",p.getGameMode().name());
        data.put("activeEffects",activeEffects(p));
        data.put("pending",pending.contains(p.getUniqueId()));data.put("queryOnly",true);data.put("nextCommand",next);
        data.put("economy",Map.of("available",vortex.qiandengjiVault().isAvailable(),"balance",vortex.qiandengjiVault().balance(p)));data.put("preview",!getConfig().getString("backend","preview").equals("vortex"));
        emit(p,r,data,"[状态] "+BridgeRules.className(id)+" Lv."+state.level()+"；本级经验 "+io.vortexcore.rpg.ExperienceProgress.of(state,vortex.playerProfileService().experienceCurve()).display()+"；位置 "+PlayerLocationView.text(p)+"；生命 "+Math.round(p.getHealth())+"/"+Math.round(p.getMaxHealth())+"；饱食 "+p.getFoodLevel()+"；魔力 "+data.get("mana")+"/"+data.get("maxMana")+"；升级还需 "+data.get("nextLevelXp")+"经验"+activeEffectsText(p)+(pending.contains(p.getUniqueId())?"；上一操作确认中，勿重复执行":"")+"。下一步："+next);
    }
    private void classes(Player p,UnifiedPlayer state,BridgeRules.Request r){
        switch(r.action()){
            case "status"->{noArgs(r);professionSummary(p,r);}
            case "menu"->{noArgs(r);vortex.classSkillService().openClassMenu(p,state);if(r.json())emit(p,r,Map.of("requestedMenu","profession","selectionConfirmed",false,"nextCommand","/mycli profession status"),"已请求打开职业菜单；尚未选择。");}
            case "list"->{noArgs(r);var definitions=ClassInfoView.definitions(vortex);var ids=vortex.classSkillService().registeredClassIds();emit(p,r,Map.of("classes",ids,"queryOnly",true,"catalogVersion",vortex.getDescription().getVersion()+":"+ClassInfoView.revision(definitions),"details",definitions.stream().map(d->Map.of("id",d.get("id"),"name",d.get("name"),"description",d.get("description"),"detailsCommand","/mycli profession info "+d.get("id"))).toList()),String.join("；",definitions.stream().map(d->d.get("id")+" "+d.get("name")+"："+d.get("description")).toList())+"。按需查询属性、装备和成长：/mycli profession info <ID>");}
            case "info"->{String id=BridgeRules.id(r);var v=ClassInfoView.info(vortex,p,state,id,getConfig().getStringList("profession-notes."+id),getCommand("qdrpg")!=null&&getCommand("qdrpg").testPermissionSilent(p));emit(p,r,v.data(),v.text());}
            case "choose"->{String id=BridgeRules.id(r);if(vortex.classSkillService().classProfile(id).isEmpty())throw new IllegalArgumentException("[unknown_class] 未知职业 "+id+"；未执行。下一步：/mycli profession list");write(p,r,()->vortex.classSkillService().chooseClass(p,state,id),true,"职业已选择并保存。下一步：/mycli skills list");}
            default->throw new IllegalArgumentException("class 仅 list/info/choose；查询不自动选职。");
        }
    }
    private boolean swordCommand(Player p, UnifiedPlayer state, BridgeRules.Request r) {
        if (!(r.group().equals("cast") || r.group().equals("skills")) || r.arguments().size()!=1) return false;
        var art=ResidentSwordArts.find(r.arguments().getFirst());
        if (art==null) return false;
        if (r.group().equals("skills")) {
            if (Set.of("info","explain","status").contains(r.action())) {
                var detail=swordArts.info(p,state,art);
                detail.put("queryOnly",true);
                emit(p,r,detail,detail.get("summary").toString());
                return true;
            }
            if (Set.of("prepare","equip").contains(r.action())) {
                emit(p,r,Map.of("success",false,"changed",false,"reason","resident_art_direct_cast"),"居民剑技通过 cast 技能ID 使用。");
                return true;
            }
            return false; // Native unlockSkill owns learning and the skill-point write.
        }
        var id=p.getUniqueId();
        if (!pending.add(id)) {
            emit(p,r,Map.of("success",false,"changed",false,"reason","actor_busy"),"上一操作仍在确认。");
            return true;
        }
        try {
            swordArts.cast(p,state,art,result -> {
                try { emit(p,r,result,art.name()+" "+result.get("reason")); }
                finally { pending.remove(id); }
            });
        } catch (RuntimeException | LinkageError error) {
            pending.remove(id);
            throw error;
        }
        return true;
    }

    private boolean skillFailure(Player p,UnifiedPlayer state,BridgeRules.Request r){
        if(!(r.group().equals("cast")||r.group().equals("skills")&&Set.of("info","explain","status","learn","prepare","equip").contains(r.action()))||r.arguments().size()!=1)return false;
        String id=r.arguments().getFirst();
        if(SkillTransition.COMMON.contains(id)){
            if(io.vortexcore.rpg.ResidentActors.registered(p.getUniqueId())){emit(p,r,Map.of("success",false,"changed",false,"reason","native_body_adapter_required","skill",id,"nextCommand","/mycli skills list"),"此通用玩家技能尚未接入居民身体；职业技能请查询 skills list。");return true;}
            return false;
        }
        boolean spell=vortex.spellbookService().editorSpellSnapshots().stream().anyMatch(s->s.id().equals(id));
        boolean node=vortex.classSkillService().skillsFor(state).stream().anyMatch(s->s.id().equals(id))
            ||vortex.classSkillService().selectedClass(state).flatMap(c->vortex.qiandengjiTalents().registry().find(c)).flatMap(t->t.find(id)).isPresent();
        boolean executing=r.group().equals("cast")||Set.of("prepare","equip").contains(r.action());
        if(executing&&node&&!spell){emit(p,r,Map.of("success",false,"reason","skill_node_not_castable","skill",id,"nextCommand","/mycli skills info "+id,"changed",false),"[skill_node_not_castable] "+id+" 是学习/天赋节点，不能当作施法ID；不扣魔力。查看对应主动技能：/mycli skills info "+id);return true;}
        if(executing&&spell&&!availableSpells(p,state).contains(id)){
            if(martialSpells!=null&&martialSpells.owns(id)){
                emit(p,r,Map.of("success",false,"reason","weapon_skill_unavailable","changed",false,"nextCommand","/mycli skills info "+id),
                    "先学会本职业技能，或在Lv.3以后主手装备含该刻印的武器。");
                return true;
            }
            boolean chosen=vortex.classSkillService().hasClass(state);String next=chosen?"/mycli skills info "+id:"/mycli profession list";
            emit(p,r,Map.of("success",false,"reason",chosen?"skill_locked":"class_required","skill",id,"nextCommand",next,"changed",false),"["+(chosen?"skill_locked":"class_required")+"] "+id+(chosen?" 尚未满足本职/等级/学习条件；":" 需要先选择职业；")+"未施法、不扣魔力。下一步："+next);return true;
        }
        if(spell||node)return false;
        boolean chosen=vortex.classSkillService().hasClass(state);String next=SkillTransition.next(chosen);
        emit(p,r,Map.of("success",false,"reason",SkillTransition.reason(id),"skill",id,"nextCommand",next,"changed",false),SkillTransition.message(id,chosen));
        if(SkillTransition.reason(id).equals("unknown_skill")&&!io.vortexcore.rpg.ResidentActors.registered(p.getUniqueId())){
            var friend=Bukkit.getPluginManager().getPlugin("AgentFriend");
            if(friend!=null&&friend.isEnabled())try{
                var words=new ArrayList<String>();words.add(r.group());if(!r.group().equals("cast"))words.add(r.action());words.addAll(r.arguments());if(r.json())words.add("--json");
                friend.getClass().getMethod("commandAdvice",Player.class,String[].class).invoke(friend,p,words.toArray(String[]::new));
            }catch(ReflectiveOperationException unavailable){/* Older AgentFriend retains the original Vortex error. */}
        }
        return true;
    }
    private void skills(Player p,UnifiedPlayer state,BridgeRules.Request r){
        if(Set.of("explain","status").contains(r.action())&&r.arguments().size()==1){skills(p,state,new BridgeRules.Request(r.group(),"info",r.arguments(),r.json(),r.help()));return;}
        if(r.action().equals("list")&&r.arguments().equals(List.of("common"))){emit(p,r,Map.of("common",SkillTransition.COMMON,"queryOnly",true),"生存：selfheal圣愈、food饱食、night夜视、feather羽落；战斗：starbolt星芒箭、frostnova霜环（控制与灭火）；移动：home归乡、blink闪现、travel传送点、support支援、leap跃空；探索与留影：prospect探矿、give造物、fireworks烟花。无需选职或学习；耗魔与冷却查 /mycli skills info <ID>。个人职业、技能、学习点与独立天赋点统一查询 /mycli profession。");return;}
        switch(r.action()){
            case "tree"->{noArgs(r);var tree=vortex.classSkillService().selectedClass(state).flatMap(c->vortex.qiandengjiTalents().registry().find(c)).orElseThrow(()->new IllegalArgumentException("先选择职业；/mycli profession list"));
                async(p,r,vortex.qiandengjiTalents().talentData(p.getUniqueId()).thenApply(data->Map.<String,Object>of("talentPoints",data.talentPoints(),"allocated",data.allocatedNodes(),"nodes",tree.nodes(),"summary","天赋点 "+data.talentPoints()+"；"+String.join("、",tree.nodes().values().stream().map(n->n.id()+" "+n.displayName()+"("+n.cost()+"点)").toList())+"。查看条件：/mycli skills info <ID>")),"天赋资料暂不可用");}
            case "menu"->{noArgs(r);vortex.classSkillService().openSkillMenu(p,state);if(r.json())emit(p,r,Map.of("requestedMenu","skills","learningConfirmed",false,"nextCommand","/mycli skills status"),"已请求打开技能菜单；尚未学习。");}
            case "list", "status", "mine", "points"->{noArgs(r);var ids=availableSpells(p,state);var learnable=vortex.classSkillService().skillsFor(state).stream().filter(k->!vortex.classSkillService().unlockedSkillIds(state).contains(k.id())).toList();
                String active=vortex.spellbookService().activeSpellId(state).orElse("");
                emit(p,r,Map.of("available",ids,"common",io.vortexcore.rpg.ResidentActors.registered(p.getUniqueId())?List.of():SkillTransition.COMMON,"learnable",learnable,"skillPoints",vortex.classSkillService().unspentSkillPoints(state),"activeSpell",active),
                    "基础：home/selfheal/food/blink/starbolt/frostnova/give；其他通用：travel/prospect/night/feather；职业可用："+String.join("、",ids)+"；当前点击技 "+(active.isEmpty()?"未设置":active)+"；学习点 "+vortex.classSkillService().unspentSkillPoints(state)+"；可学："+String.join("、",learnable.stream().map(k->k.id()+"("+k.cost()+"点,Lv"+k.requiredLevel()+")").toList())+"。详情：/mycli skills info <ID>");}
            case "prepare", "equip"->{String id=BridgeRules.id(r);if(SkillTransition.COMMON.contains(id)){emit(p,r,Map.of("success",false,"reason","common_direct_cast","changed",false,"nextCommand","/mycli skills info "+id),"基础通用技直接施放或用原法杖绑定；无需学习，也不占职业点击技。下一步：/mycli skills info "+id);return;}write(p,r,()->{vortex.spellbookService().setActiveSpell(state,id);return CompletableFuture.completedFuture(null);},true,"已设置点击技能并保存；施放：/mycli cast "+id);}
            case "info"->{String id=BridgeRules.id(r);
                if(martialSpells!=null&&martialSpells.owns(id)){
                    var art=MartialSpells.Art.of(id);
                    String source=martialSpells.source(p,state,id);
                    String role=BridgeRules.className(art.role.name().toLowerCase(Locale.ROOT));
                    String tip=art.description+" 永久学习需要"+role+" Lv."+art.level+"、"+art.points+"学习点。";
                    if(art.equipmentAccess())tip+="已选职业且Lv.3后，可用主手对应刻印。";
                    var out=new LinkedHashMap<String,Object>(Map.of("id",id,"name",art.name,"skill",art.definition(),"available",!source.isEmpty(),"source",source,
                        "learned",source.equals("profession"),"mana",io.vortexcore.combat.ManaGate.cost(vortex,id),"cooldownMs",art.cooldown,
                        "requirements",tip,"queryOnly",true));
                    out.put("equipmentAccess",art.equipmentAccess());
                    out.put("nextCommand",!source.isEmpty()?"/mycli cast "+id:vortex.classSkillService().selectedClass(state).orElse(null)==art.role
                        ?"/mycli skills learn "+id:"/mycli skills list");
                    emit(p,r,out,art.name+" · "+tip);
                    return;
                }
                var node=vortex.classSkillService().skillsFor(state).stream().filter(k->k.id().equals(id)).findFirst();
                if(node.isPresent()){
                    var k=node.get();boolean learned=vortex.classSkillService().unlockedSkillIds(state).contains(id);String granted=k.grantedSpellId();
                    int points=vortex.classSkillService().unspentSkillPoints(state);
                    var out=new LinkedHashMap<String,Object>();out.put("skill",k);out.put("learned",learned);out.put("queryOnly",true);out.put("playerLevel",state.level());out.put("skillPoints",points);
                    String next=learned?"/mycli skills list":state.level()<k.requiredLevel()||points<k.cost()?"/mycli tasks list":"/mycli skills learn "+id;
                    String text=k.displayName()+"；"+(learned?"已学会":"需要Lv"+k.requiredLevel()+"、"+k.cost()+"学习点；当前Lv"+state.level()+"、"+points+"点")+"；"+k.description();
                    if(granted!=null&&!granted.isBlank()){
                        var spell=vortex.spellbookService().editorSpellSnapshots().stream().filter(s->s.id().equals(granted)).findFirst();
                        out.put("grantedSpellId",granted);out.put("available",availableSpells(p,state).contains(granted));
                        if(spell.isPresent()){var s=spell.get();out.put("definition",s);text+="；主动技 "+granted+"，消耗 "+io.vortexcore.combat.ManaGate.cost(vortex,granted)+"魔力，冷却 "+s.cooldownMillis()/1000.0+"秒；目标："+SkillTransition.targets(s.targeters())+"；效果："+SkillTransition.effects(s.mechanics());}
                        if(id.equals(HealingCircle.ID)&&healingCircleAvailable())out.put("healingCircle",healingCircle.describe(p,state));
                        if(learned)next="/mycli cast "+granted;
                    }else text+="；被动常驻，学会后自动生效，无需prepare或cast";
                    out.put("nextCommand",next);emit(p,r,out,text+"。下一步："+next);return;
                }
                if(SkillTransition.COMMON.contains(id)){emit(p,r,Map.of("id",id,"common",true,"available",true,"learned",true),"通用技能已可用，无需选职、学习或花点；原效果与安全检查保留。施放：/mycli cast "+id);return;}
                var talent=vortex.classSkillService().selectedClass(state).flatMap(c->vortex.qiandengjiTalents().registry().find(c)).flatMap(tree->tree.find(id));
                if(talent.isPresent()){var n=talent.get();String classId=vortex.classSkillService().selectedClassDefinition(state).orElseThrow().id();async(p,r,vortex.qiandengjiTalents().talentData(p.getUniqueId()).thenApply(data->{boolean learned=data.allocatedNodes().entrySet().stream().anyMatch(e->e.getKey().toString().equalsIgnoreCase(classId)&&e.getValue().contains(id));String next=learned?"/mycli skills tree":"/mycli skills learn "+id;return Map.<String,Object>of("talent",n,"queryOnly",true,"learned",learned,"talentPoints",data.talentPoints(),"nextCommand",next,"summary",n.displayName()+"；"+(learned?"已学会，自动生效":"消耗 "+n.cost()+"天赋点，当前 "+data.talentPoints())+"；前置 "+(n.prerequisites().isEmpty()?"无":String.join("、",n.prerequisites()))+"；"+n.description()+"。被动天赋无需施放。下一步："+next);}),"天赋资料暂不可用");return;}
                var spell=vortex.spellbookService().editorSpellSnapshots().stream().filter(s->s.id().equals(id)).findFirst().orElseThrow(()->new IllegalArgumentException("未知技能"));
                boolean available=availableSpells(p,state).contains(id);String next="/mycli cast "+id,condition="已可用";
                if(!available){
                    if(!vortex.classSkillService().hasClass(state)){condition="尚未选择职业";next="/mycli profession list";}
                    else if(!spell.requiredClasses().isEmpty()&&!spell.requiredClasses().contains(vortex.classSkillService().selectedClass(state).orElseThrow().commandId())){condition="不属于本人职业，需要 "+String.join("/",spell.requiredClasses());next="/mycli skills list";}
                    else if(state.level()<spell.minLevel()){condition="尚未达到Lv"+spell.minLevel();next="/mycli tasks list";}
                    else{condition="尚未学习对应节点";next=vortex.classSkillService().skillsFor(state).stream().filter(k->id.equals(k.grantedSpellId())).map(k->"/mycli skills info "+k.id()).findFirst().orElse("/mycli skills list");}
                }
                var out=new LinkedHashMap<String,Object>();out.put("id",id);out.put("available",available);out.put("queryOnly",true);out.put("definition",spell);out.put("nextCommand",next);
                if(!FortifyDefence.effects(id).isEmpty())out.put("serverEffects",FortifyDefence.effects(id));
                emit(p,r,out,vortex.spellbookService().spellLabel(id)+"；"+condition+"；需要Lv"+spell.minLevel()+"；消耗 "+io.vortexcore.combat.ManaGate.cost(vortex,id)+"魔力；冷却 "+spell.cooldownMillis()/1000.0+"秒；目标："+SkillTransition.targets(spell.targeters())+"；效果："+SkillTransition.effects(spell.mechanics())+FortifyDefence.description(id)+"。下一步："+next);}
            case "learn"->{String id=BridgeRules.id(r);
                if(SkillTransition.COMMON.contains(id)){emit(p,r,Map.of("id",id,"common",true,"learned",true,"changed",false),"通用技能已可用，无需重复学习或花点。施放：/mycli cast "+id);return;}
                if(vortex.classSkillService().skillsFor(state).stream().noneMatch(k->k.id().equals(id))&&vortex.classSkillService().selectedClass(state).flatMap(c->vortex.qiandengjiTalents().registry().find(c)).flatMap(tree->tree.find(id)).isPresent()){
                    write(p,r,()->vortex.qiandengjiTalents().allocateNode(p,id).thenAccept(result->{if(!result.success())throw new IllegalStateException(result.message());}),true,"天赋已学习并保存；查询：/mycli skills tree");return;}
                write(p,r,()->vortex.classSkillService().unlockSkill(p,state,id).thenAccept(result->{if(!result.success())throw new IllegalStateException(result.message());}),true,"技能已学习并保存；查询：/mycli skills list");}
            default->throw new IllegalArgumentException("skills list/info/learn/prepare/menu；不再使用旧升级或准备槽系统。查询：/mycli skills list");
        }
    }
    private void quests(Player p,BridgeRules.Request r){
        switch(r.action()){
            case "list"->{noArgs(r);int level=profile(p).level();async(p,r,quests.questData(p.getUniqueId()).thenApply(data->{
                var rank=List.of("ready_to_claim","active","available","level_required","prerequisite_required","cooldown","completed");
                var defs=quests.registry().all().values().stream().sorted(Comparator.<QuestDefinition>comparingInt(q->rank.indexOf(RpgJourney.availability(q,data,level))).thenComparingInt(QuestDefinition::requiredLevel).thenComparingInt(q->q.objectives().stream().mapToInt(QuestObjectiveDefinition::amount).sum()).thenComparing(QuestDefinition::id)).toList();
                var shown=BridgeRules.page(defs,r);var out=new LinkedHashMap<String,Object>(BridgeRules.pagination(defs.size(),r));out.put("quests",shown);out.put("queryOnly",true);
                out.put("states",shown.stream().map(q->Map.of("id",q.id(),"state",RpgJourney.availability(q,data,level))).toList());
                out.put("summary","[任务 "+r.page()+"/"+BridgeRules.pages(defs.size())+"] "+String.join("；",shown.stream().map(q->q.id()+" "+q.name()+"["+RpgJourney.label(RpgJourney.availability(q,data,level))+"]").toList())+"。任选讨伐/巡访/制作，详情：/mycli tasks info <ID>"+BridgeRules.nextPage(defs.size(),r));return out;
            }),"任务列表暂不可用，不根据空结果重接任务。");}
            case "info"->{String id=BridgeRules.id(r);var q=quest(id);int level=profile(p).level();async(p,r,quests.questData(p.getUniqueId()).thenApply(data->Map.<String,Object>of("quest",q,"queryOnly",true,"state",RpgJourney.availability(q,data,level),"nextCommand",QuestText.nextCommand(q,data,level),"summary",QuestText.info(q,data,level))),"任务详情暂不可用，不重复接取。");}
            case "status"->{String focus=r.arguments().isEmpty()?null:BridgeRules.id(r);if(focus!=null)quest(focus);async(p,r,quests.questData(p.getUniqueId()).thenApply(data->{
                if(focus!=null){var progress=data.quests().get(focus);int awaiting=quests.qiandengjiPendingRewards(p.getUniqueId());String summary=progress==null?focus+"："+(data.completedQuestLog().contains(focus)?"已交付；下一步：/mycli tasks list":"未接取；先读条件：/mycli tasks info "+focus):QuestText.progress(quest(focus),progress);if(awaiting>0)summary+="；有 "+awaiting+"笔奖励待核对，勿重复领取，请联系服主。";return Map.<String,Object>of("id",focus,"summary",summary,"pendingRewardCount",awaiting,"queryOnly",true);}
                var active=data.quests().values().stream().filter(v->v.state()==QuestState.ACTIVE).sorted(Comparator.comparing(QuestProgress::questId)).toList();
                var shown=BridgeRules.page(active,r);
                var lines=shown.stream().map(v->quests.registry().find(v.questId()).map(q->QuestText.progress(q,v)).orElse(v.questId()+"：任务定义暂不可用，勿重复接取")).toList();
                String summary=active.isEmpty()?"当前没有进行中的任务。选择冒险：/mycli tasks list":String.join("；",lines)+BridgeRules.nextPage(active.size(),r);
                if(!data.completedQuestLog().isEmpty())summary+="；已交付 "+data.completedQuestLog().size()+"项";
                int awaiting=quests.qiandengjiPendingRewards(p.getUniqueId());
                if(awaiting>0)summary+="；有 "+awaiting+"笔奖励待核对，勿重复领取，请联系服主。";
                var out=new LinkedHashMap<String,Object>(BridgeRules.pagination(active.size(),r));out.put("quests",shown);out.put("activeCount",active.size());out.put("completedCount",data.completedQuestLog().size());out.put("pendingRewardCount",awaiting);out.put("summary",summary);out.put("queryOnly",true);return out;
            }),"查询暂不可用；不要重复接取。");}
            case "accept"->{String id=BridgeRules.id(r);quest(id);write(p,r,()->quests.startQuest(p,id).thenAccept(result->{if(!result.success())throw new IllegalStateException(result.message());}),false,"任务已接取并保存；查询：/mycli tasks status");}
            case "claim"->{String id=BridgeRules.id(r);quest(id);write(p,r,()->quests.completeQuest(p,id).thenAccept(ok->{if(!ok)throw new IllegalStateException("目标未完成、已领取或当前不能交付；查询：/mycli tasks status");}),false,"任务已交付，奖励已确认；查询：/mycli tasks status");}
            case "abandon"->{String id=BridgeRules.id(r);quest(id);write(p,r,()->quests.abandonQuest(p,id).thenAccept(ok->{if(!ok)throw new IllegalStateException("[quest_not_active] 该任务不在进行中，本次未放弃");}),false,"已放弃任务 "+id+" 并保存；未领取奖励不发放；再次接取会重新计数，已获物品和奖励保留。此操作不退出副本、不回城；查询：/mycli tasks status "+id);}
            default->throw new IllegalArgumentException("tasks 仅 list/info/status/accept/claim/abandon；放弃：/mycli tasks abandon <ID>。");
        }
    }
    private QuestDefinition quest(String id){return quests.registry().find(id).orElseThrow(()->new IllegalArgumentException("[unknown_task] 未知任务 "+id+"；未执行。下一步：/mycli tasks list"));}
    private ItemStack offerItem(ConfigurationSection c){String id=c.getString("vortex-item");return id!=null?items.create(id,c.getInt("amount",1)):new ItemStack(Objects.requireNonNull(Material.matchMaterial(c.getString("material",""))),c.getInt("amount",1));}
    private void validateShops(){var shops=getConfig().getConfigurationSection("shops");if(shops==null)return;for(String id:shops.getKeys(false)){var offers=shops.getConfigurationSection(id+".offers");if(offers==null)throw new IllegalStateException("商店无商品");for(String offer:offers.getKeys(false)){var c=offers.getConfigurationSection(offer);if(c.getInt("emeralds")<1||c.getInt("emeralds")>64||c.getInt("amount")<1||c.getInt("amount")>64)throw new IllegalStateException("商品数量无效");offerItem(c);}}}
    private void shop(Player p,BridgeRules.Request r){
        var shops=getConfig().getConfigurationSection("shops");
        if(r.action().equals("list")){noArgs(r);emit(p,r,Map.of("shops",shops.getKeys(false)),String.join("、",shops.getKeys(false))+"。详情：/mycli trade info <ID>");return;}
        String id=BridgeRules.id(r);var c=shops.getConfigurationSection(id);if(c==null)throw new IllegalArgumentException("未知商店");var offers=c.getConfigurationSection("offers");
        if(r.action().equals("info")){var rows=offers.getKeys(false).stream().map(k->Map.<String,Object>of("id",k,"item",offers.getString(k+".vortex-item",offers.getString(k+".material","")),"amount",offers.getInt(k+".amount"),"emeralds",offers.getInt(k+".emeralds"))).toList();emit(p,r,Map.of("id",id,"offers",rows,"currency","emerald","queryOnly",true),c.getString("name")+"；"+String.join("；",offers.getKeys(false).stream().map(k->k+"×"+offers.getInt(k+".amount")+" / "+offers.getInt(k+".emeralds")+"绿宝石").toList())+"。交易：/mycli trade open "+id);return;}
        if(!r.action().equals("open"))throw new IllegalArgumentException("shop 仅 list/info/open；交易沿用原版村民窗口协议。");
        if(p.getItemOnCursor()!=null&&!p.getItemOnCursor().getType().isAir())throw new IllegalArgumentException("请先清空光标物品再打开交易。");
        Merchant merchant=Bukkit.createMerchant(c.getString("name"));List<MerchantRecipe> recipes=new ArrayList<>();
        for(String key:offers.getKeys(false)){var item=offers.getConfigurationSection(key);var recipe=new MerchantRecipe(offerItem(item),0,999999,false);recipe.addIngredient(new ItemStack(Material.EMERALD,item.getInt("emeralds")));recipes.add(recipe);}
        merchant.setRecipes(recipes);p.openMerchant(merchant,true);
        emit(p,r,Map.of("opened",true,"currency","emerald","purchaseConfirmed",false),"已打开原版交易窗口；尚未购买。按窗口报价交易，库存确认后再继续。");
    }
    private void town(Player p,BridgeRules.Request r){var facilities=city.getConfigurationSection("facilities");if(r.action().equals("list")){noArgs(r);var ids=facilities.getKeys(false);emit(p,r,Map.of("state","surveyed_not_operating","world","aincrad","facilities",ids),"起始之城："+String.join("、",ids.stream().map(id->facilities.getString(id+".name")).toList())+"。建筑已勘察，设施未开业；详情：/mycli waypoint info <ID>");return;}if(!r.action().equals("info"))throw new IllegalArgumentException("town 仅 list/info，查询不会传送或建造。");String id=BridgeRules.id(r);var c=facilities.getConfigurationSection(id);if(c==null)throw new IllegalArgumentException("未知设施");emit(p,r,Map.of("id",id,"world","aincrad","entrance",c.getIntegerList("entrance"),"function",c.getString("function"),"state","surveyed_not_operating"),c.getString("name")+"；aincrad入口 "+c.getIntegerList("entrance")+"；用途："+c.getString("function")+"。尚未开业，不会自动接任务。");}
    private void help(Player p,BridgeRules.Request r){String text=switch(r.group()){case "class"->"profession [summary|status] [--json]：本人职业等级/经验、技能、学习点和独立天赋点的只读总览；list/info <ID>/choose <ID>/menu 保持。查询不选职、不学习、不兑换；choose选择一次并授予原生初始装备。";case "skills"->"skills list/info <ID>/learn <ID>/prepare <法术ID>/tree/menu：learn花学习点或天赋点，详情会注明；被动不能cast。施放：/mycli cast <法术ID>";case "quests"->"tasks list/info <ID>/status/accept <ID>/claim <ID>/abandon <ID>：放弃会使重新接取时重新计数，未领取奖励不发放、已获奖励保留；不会退出副本或回城。旧公会委托：/mycli guild status；放弃旧单：/mycli guild abandon。";case "shop"->"shop list/info <ID>/open <ID>：预览商店用绿宝石；打开不购买。正式交易沿用 /mycli trade --help。";default->"先查 /mycli status。RPG：profession、skills、cast、tasks；按需 /mycli <分组> --help。考试与声望：/mycli progress；副本：/mycli dungeon list。个人箱：/mycli arena stash；公共补给：/mycli guild shared。默认短文本，可选 --json。";};emit(p,r,Map.of("help",text,"queryOnly",true),text);}
    private static void noArgs(BridgeRules.Request r){if(!r.arguments().isEmpty())throw new IllegalArgumentException("此查询无额外参数");}
    private void write(Player p,BridgeRules.Request r,java.util.function.Supplier<CompletableFuture<Void>> operation,boolean save,String success){
        if(!io.vortexcore.combat.PlayerStateGate.allowed(p))throw new IllegalStateException("当前状态不能执行；请先等待救援或使用对应生存角色。查询：/mycli status");
        if(!pending.add(p.getUniqueId()))throw new IllegalStateException("上一操作仍在确认，请稍后查询；不要重复执行。");
        try{CompletableFuture<Void> f=operation.get();if(save)f=f.thenCompose(ignored->vortex.playerProfileService().qiandengjiSave(p).thenApply(snapshot->null));
            f.whenComplete((ignored,error)->Bukkit.getScheduler().runTask(this,()->{pending.remove(p.getUniqueId());if(!p.isOnline())return;if(error!=null){failure(p,r,error);return;}boolean durable=save||r.group().equals("quests");var data=new LinkedHashMap<String,Object>(Map.of("success",true,"saved",durable,"saveState",durable?"saved":"not_applicable","reason","completed","message",success));
                if(r.group().equals("quests")&&r.action().equals("abandon")){data.put("id",r.arguments().getFirst());data.put("state","abandoned");data.put("changed",true);data.put("nextCommand","/mycli tasks status "+r.arguments().getFirst());}
                emit(p,r,data,success);}));
        }catch(Exception|LinkageError error){pending.remove(p.getUniqueId());throw error;}
    }
    private void async(Player p,BridgeRules.Request r,CompletableFuture<Map<String,Object>> f,String text){f.whenComplete((data,error)->Bukkit.getScheduler().runTask(this,()->{if(p.isOnline()){if(error!=null)failure(p,r,error);else emit(p,r,data,String.valueOf(data.getOrDefault("summary",text)));}}));}
    private void failure(Player p,BridgeRules.Request r,Throwable error){var advice=RpgFailure.describe(error,r);if(advice.reason().equals("service_unavailable"))getLogger().warning("RPG "+r.group()+"/"+r.action()+" failed: "+error.getClass().getSimpleName());emit(p,r,advice.data(),advice.text());}
    private static String safeError(Throwable error){while(error.getCause()!=null)error=error.getCause();String s=error.getMessage();if(s==null)return "操作失败；先查 status，勿自动重试。";if(s.startsWith("Spell is on cooldown"))return "技能正在冷却，请等待后查询，不要反复施放。";if(s.startsWith("Class already selected"))return "已有职业；此操作不会重置职业和装备。";if(s.startsWith("Revision conflict"))return "保存版本冲突，结果待确认；先查 status，勿自动重试。";return s.length()>180?s.substring(0,180):s;}
    private void emit(Player p,BridgeRules.Request r,Map<String,?> data,String text){if(r.json())p.sendMessage("MC_RPG "+gson.toJson(data));else p.sendMessage("[RPG] "+text);}
}
