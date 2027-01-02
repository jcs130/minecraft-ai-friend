package org.afuhome.agentfriend;

import com.google.gson.*;
import java.util.*;
import org.bukkit.Bukkit;
import org.bukkit.Location;
import org.bukkit.entity.Player;
import org.bukkit.plugin.Plugin;

/** Optional Vortex front door. Legacy storage stays read-only; no second RPG engine. */
final class NativeRpg {
    static final String HEALING_CIRCLE = "healing_circle";
    static final List<String> COMMON_IDS = List.of("home","selfheal","food","blink","starbolt","frostnova","give","travel","support","prospect","night","feather","leap","fireworks");
    static final Set<String> COMMON = Set.copyOf(COMMON_IDS);
    private final AgentFriendPlugin owner;
    private final boolean selected;
    private final PlayerMarket market;
    NativeRpg(AgentFriendPlugin owner) {
        this.owner=owner;
        selected="vortex".equals(owner.getConfig().getString("rpg-backend", "legacy"));
        market=selected?new PlayerMarket(owner,this):null;
    }
    boolean selected(){return selected;}
    boolean healingCircleEnabled() {
        if (!selected) return false;
        try { return Boolean.TRUE.equals(call("healingCircleAvailable", new Class<?>[]{})); }
        catch (IllegalStateException unavailable) { return false; }
    }
    boolean equipmentTechniquesEnabled(){
        if(!selected)return false;
        try{return Boolean.TRUE.equals(call("equipmentTechniquesAvailable",new Class<?>[]{}));}
        catch(IllegalStateException unavailable){return false;}
    }
    void castHealingCircle(Player p, Location eye) {
        call("castHealingCircleFromWheel", new Class<?>[]{Player.class, Location.class}, p, eye);
    }
    @SuppressWarnings("unchecked")
    java.util.concurrent.CompletableFuture<Boolean> learnHealingCircle(Player p) {
        return (java.util.concurrent.CompletableFuture<Boolean>) call("learnHealingCircleReward", new Class<?>[]{Player.class}, p);
    }
    boolean blockPendingTrade(Player p){return market!=null&&market.blockPending(p);}
    List<AgentCliRecovery.Card> adviceCards(){
        if(!selected)return List.of();
        try{
            String text=(String)call("commandAdviceCatalog",new Class<?>[]{});if(text.length()>262144)return List.of();
            JsonArray rows=JsonParser.parseString(text).getAsJsonArray();if(rows.size()>256)return List.of();
            var cards=new ArrayList<AgentCliRecovery.Card>();
            for(JsonElement value:rows){
                JsonObject row=value.getAsJsonObject();String id=row.get("id").getAsString();if(!id.matches("[a-z0-9_]{1,48}"))continue;
                String summary=row.get("summary").getAsString(),requires=row.get("requirements").getAsString();
                if(summary.length()>600||requires.length()>600||summary.indexOf('\n')>=0||requires.indexOf('\n')>=0)continue;
                cards.add(new AgentCliRecovery.Card("cast."+id,"/mycli cast "+id,summary,requires));
            }return List.copyOf(cards);
        }catch(RuntimeException unavailable){return List.of();}
    }
    private void invocationIndex(Player p){
        var out=new JsonObject();out.addProperty("schemaVersion",1);out.addProperty("kind","skill_invocations");
        out.addProperty("queryOnly",true);var entries=new JsonArray();var commands=new LinkedHashMap<String,String>();
        for(String id:COMMON_IDS){var e=commonGuide(id);var row=new JsonObject();
            row.addProperty("id",id);commands.put(id,e.command());
            row.add("invocation",new Gson().toJsonTree(AgentCommunicationContract.invocation(id,e.command())));entries.add(row);}
        out.addProperty("revision",AgentCommunicationContract.invocationRevision(commands));
        out.add("entries",entries);p.sendMessage("MC_RPG "+out);
    }
    static boolean common(String raw){return COMMON.contains(skillId(raw.trim().split("\\s+",2)[0]));}
    static SpellGuide.Entry commonGuide(String id){
        var e=SpellGuide.find(id);String scaling=switch(id){
            case "starbolt"->"固定基础伤害5；Vortex角色每20级+1，最多+2；不再计旧熟练度。";
            case "frostnova"->"基础伤害2、减速4秒；Vortex角色每20级+1伤害，最多+2；不再计旧熟练度。";
            case "prospect"->"基础半径24格；Vortex角色每5级+2，最多40；刻印工具再+8；固定标记12秒。";
            default->"基础效果固定；当前职业成长统一用Vortex学习点和天赋。";
        };
        String requires="通用技能，无需选职或学习；使用同一个Vortex魔力池与原冷却。"+(Set.of("night","feather").contains(id)?"":e.requires());
        String tip=id.equals("selfheal")?"给自己恢复生命；团队治疗使用本职已学技能，查询 /mycli skills list。":e.tip();
        String name=id.equals("frostnova")?"寒霜术（霜环）":e.name();
        return new SpellGuide.Entry(e.id(),name,e.category(),e.icon(),e.command(),e.effect(),e.target(),e.mana(),e.cooldownSeconds(),requires,e.failure(),scaling,tip);
    }
    static String skillId(String id){return switch(id.toLowerCase(Locale.ROOT)){case "归乡","归乡术","回城"->"home";case "传送点术"->"travel";case "支援","支援传送术","村庄支援传送术"->"support";case "探矿","探矿术"->"prospect";case "夜视","夜视术"->"night";case "羽落","羽落术"->"feather";case "圣愈术"->"selfheal";case "范围治疗"->"heal";case "饱食术"->"food";case "闪现术","闪现"->"blink";case "星芒箭"->"starbolt";case "寒霜","寒霜术","冰霜","霜环","霜环术"->"frostnova";case "造物","造物术"->"give";case "烟花","烟花术"->"fireworks";case "焰浪"->"flamewave";case "飞行术"->"flight";case "跃空术"->"leap";case "探敌术","心眼"->"sense";default->id.toLowerCase(Locale.ROOT);};}
    private Plugin backend() {
        Plugin p=Bukkit.getPluginManager().getPlugin("QiandengjiRpg");
        if(p==null||!p.isEnabled())throw new IllegalStateException("RPG服务未就绪；稍后查询 /mycli status，不要重复执行。");
        return p;
    }
    static IllegalStateException unwrapCallFailure(Throwable error) {
        Throwable root = error instanceof java.lang.reflect.InvocationTargetException ite && ite.getCause() != null
                ? ite.getCause() : error;
        return new IllegalStateException("RPG资料暂不可用；稍后查询 /mycli status，不要重复执行。", root);
    }
    private Object call(String method,Class<?>[] types,Object...args) {
        try {return backend().getClass().getMethod(method,types).invoke(backend(),args);}
        catch(Exception error){throw unwrapCallFailure(error);}
    }
    boolean needsCombatProjection(UUID id, long cumulative) {
        if (!selected) return true;
        Object checkpoint=call("residentCombatCheckpoint",new Class<?>[]{UUID.class},id);
        if (!(checkpoint instanceof Map<?,?> fields) || !(fields.get("state") instanceof String state))
            throw new IllegalStateException("invalid_resident_projection_checkpoint");
        if ("inactive".equals(state) || "profile_loading".equals(state)) return false;
        if (!"ready".equals(state)) throw new IllegalStateException(state);
        if (!(fields.get("projectedXp") instanceof Long applied) || applied<0 || applied>cumulative)
            throw new IllegalStateException("resident_combat_ledger_mismatch");
        return applied<cumulative;
    }
    JsonObject originalRoleProgress(UUID id) {
        try {
            return JsonParser.parseString((String)call("originalRoleProgress", new Class<?>[]{UUID.class}, id)).getAsJsonObject();
        } catch (RuntimeException unavailable) {
            var out = new JsonObject();
            out.addProperty("available", false);
            out.addProperty("backend", "vortex");
            out.addProperty("reason", "profile_provider_unavailable");
            return out;
        }
    }

    JsonObject state(Player p) {
        try{return JsonParser.parseString((String)call("selfState",new Class<?>[]{Player.class},p)).getAsJsonObject();}
        catch(RuntimeException unavailable){var out=new JsonObject();out.addProperty("available",false);out.addProperty("backend","vortex");return out;}
    }
    JsonObject professionOverview(Player p) {
        try {
            Object value=call("professionOverview",new Class<?>[]{Player.class},p);
            JsonObject out=value instanceof JsonObject object?object.deepCopy():JsonParser.parseString((String)value).getAsJsonObject();
            if(owner.legacyPointTransfers()!=null)out.add("legacyPointMigration",owner.legacyPointTransfers().state(p));
            return out;
        } catch(RuntimeException unavailable) {
            JsonObject out=new JsonObject();out.addProperty("available",false);out.addProperty("authority","Vortex");
            out.addProperty("reason","profession_overview_unavailable");out.addProperty("nextCommand","/mycli profession status");return out;
        }
    }
    List<JsonObject> taskRows(Player p) {
        try {
            Object value=call("taskOverview",new Class<?>[]{Player.class},p);
            JsonObject out=value instanceof JsonObject object?object:JsonParser.parseString((String)value).getAsJsonObject();
            List<JsonObject> rows=new ArrayList<>();
            if(!TaskJournalModel.flag(out,"available")){JsonObject pending=new JsonObject();pending.addProperty("id","unavailable");pending.addProperty("title","职业任务资料待加载");pending.addProperty("available",false);pending.addProperty("reason",TaskJournalModel.text(out,"reason","native_tasks_loading"));pending.addProperty("nextCommand","/mycli tasks status");return List.of(pending);}
            if(out.has("items")&&out.get("items").isJsonArray())for(JsonElement item:out.getAsJsonArray("items"))if(item.isJsonObject())rows.add(item.getAsJsonObject().deepCopy());
            return List.copyOf(rows);
        } catch(RuntimeException unavailable) {
            JsonObject out=new JsonObject();out.addProperty("id","unavailable");out.addProperty("title","职业任务资料未加载");
            out.addProperty("available",false);out.addProperty("reason","native_task_overview_unavailable");out.addProperty("nextCommand","/mycli tasks status");return List.of(out);
        }
    }
    private void professionSummary(Player p,boolean json) {
        JsonObject out=professionOverview(p);out.addProperty("subjectUuid",p.getUniqueId().toString());out.addProperty("queryOnly",true);
        if(json){p.sendMessage("MC_PROFESSION "+out);return;}
        if(!TaskJournalModel.flag(out,"available")){p.sendMessage("§e职业资料尚未加载；查询不改变职业或点数。/mycli profession status");return;}
        p.sendMessage("§6【职业与技能】"+TaskJournalModel.text(out,"name",TaskJournalModel.text(out,"className",TaskJournalModel.text(out,"classId","未选职业")))+" · 等级 "+TaskJournalModel.text(out,"level","待查询"));
        p.sendMessage("§7原生学习点 "+TaskJournalModel.text(out,"learningPoints","未就绪")+"；技能与天赋详情 /mycli profession --json；选择职业 /mycli profession list。");
        if(out.has("legacyPointMigration")){var migration=out.getAsJsonObject("legacyPointMigration");if(TaskJournalModel.flag(migration,"eligible")&&!TaskJournalModel.text(migration,"state","").equals("confirmed"))p.sendMessage("§e未花旧点按1:1迁移："+TaskJournalModel.text(migration,"state","待核对")+"；原记录保留，/mycli profession migrate 使用原迁移编号。");}
    }
    private void basicSkills(Player p,String[] raw) {
        List<String> words=Arrays.stream(raw).filter(s->!s.equals("--json")).toList();int page=1;
        try {
            if(words.size()>3)throw new IllegalArgumentException();
            if(words.size()==2&&!Set.of("list","overview","summary","status").contains(words.get(1)))page=Integer.parseInt(words.get(1));
            if(words.size()==3)page=Integer.parseInt(words.get(2));
            List<JsonObject> rows=new ArrayList<>();
            for(String id:COMMON_IDS){var entry=commonGuide(id);JsonObject source=new JsonObject();source.addProperty("nextAction",entry.effect()+"；"+entry.costLine());source.addProperty("nextCommand","/mycli skills info "+id);rows.add(TaskJournalModel.item("skills","basic_skill",id,entry.name(),source,"/mycli skills info "+id,""));}
            JsonObject life=owner.lifeGuild().skillState(p);
            if(life.has("skills"))for(JsonElement value:life.getAsJsonArray("skills")) {
                JsonObject source=value.getAsJsonObject().deepCopy();String id=TaskJournalModel.text(source,"id","");
                if(Set.of("gourmet","builder","author","trader","tinkerer").contains(id)) {
                    source.addProperty("nextAction","生活技艺 "+TaskJournalModel.text(source,"rank","未知")+" · 熟练度 "+TaskJournalModel.text(source,"proficiency","未知"));
                    rows.add(TaskJournalModel.item("skills","life_skill",id,TaskJournalModel.text(source,"name",id),source,"/mycli skills",""));
                }
            }
            JsonObject foundation=FoundationGrowth.view(p);
            if(TaskJournalModel.flag(foundation,"available")) {
                for(String kind:List.of("skills","passives"))if(foundation.has(kind))for(JsonElement value:foundation.getAsJsonArray(kind)) {
                    JsonObject source=value.getAsJsonObject().deepCopy();String id=source.get("id").getAsString().replace('/',':');
                    source.addProperty("nextAction","等级 "+TaskJournalModel.text(source,"level","未知")+(source.has("xp")?" · 经验 "+source.get("xp"):" · "+TaskJournalModel.text(source,"description","被动随实际行动成长")));
                    rows.add(TaskJournalModel.item("skills",kind.equals("skills")?"foundation_skill":"passive_skill",id,TaskJournalModel.text(source,"name",id),source,"/mycli skills list passive",""));
                }
            } else {JsonObject unavailable=new JsonObject();unavailable.addProperty("available",false);unavailable.addProperty("reason","foundation_loading");rows.add(TaskJournalModel.item("skills","foundation_skill","loading","基础熟练度加载中",unavailable,"/mycli skills",""));}
            JsonObject out=TaskJournalModel.page(rows,"skills",page);out.addProperty("type","basic_skills");out.addProperty("manaAuthority","Vortex");out.addProperty("subjectUuid",p.getUniqueId().toString());
            out.addProperty("refreshCommand","/mycli skills "+page);if(out.has("nextCommand"))out.addProperty("nextCommand","/mycli skills "+(page+1));
            if(Arrays.asList(raw).contains("--json")){p.sendMessage("MC_RPG "+out);return;}
            p.sendMessage("§6【基础技能与熟练度】第 "+page+"/"+out.get("pages")+" 页；职业统一入口 /mycli profession");
            for(JsonElement value:out.getAsJsonArray("items")){JsonObject row=value.getAsJsonObject();p.sendMessage("§e"+row.get("title").getAsString()+" §7"+TaskJournalModel.text(row,"nextAction","")+" §a"+row.get("nextCommand").getAsString());}
            if(out.has("nextCommand"))p.sendMessage("§a下一页："+out.get("nextCommand").getAsString());
        } catch(IllegalArgumentException invalid){owner.communication().error(p,"INVALID_PAGE","基础技能按实际页码查询；职业技能改查 /mycli profession。",false,"/mycli skills");}
    }
    JsonElement mana(Player p){JsonObject s=state(p);return s.has("mana")?s.get("mana"):JsonNull.INSTANCE;}
    JsonObject party(Player p){
        try{return JsonParser.parseString((String)call("partyState",new Class<?>[]{Player.class},p)).getAsJsonObject();}
        catch(RuntimeException unavailable){var out=new JsonObject();out.addProperty("available",false);return out;}
    }
    JsonObject viewerState(Player p){
        try{return JsonParser.parseString((String)call("viewerState",new Class<?>[]{Player.class},p)).getAsJsonObject();}
        catch(RuntimeException unavailable){var out=new JsonObject();out.addProperty("available",false);out.addProperty("backend","vortex");return out;}
    }
    JsonObject recyclingState(Player p){
        try{return JsonParser.parseString((String)call("recyclingState",new Class<?>[]{Player.class},p)).getAsJsonObject();}
        catch(RuntimeException unavailable){var out=new JsonObject();out.addProperty("available",false);out.addProperty("pending",true);return out;}
    }
    void settleRecycling(Player p,String quote,long coins,String snapshot,Runnable remove,java.util.function.Consumer<String> finish){
        call("settleRecycling",new Class<?>[]{Player.class,String.class,long.class,String.class,Runnable.class,java.util.function.Consumer.class},p,quote,coins,snapshot,remove,finish);
    }
    double goldBalance(UUID owner){return ((Number)call("goldBalance",new Class<?>[]{UUID.class},owner)).doubleValue();}
    JsonObject settleMoney(Player p,String request,long delta,String snapshot,Runnable domainWrite){
        return JsonParser.parseString((String)call("settleMoney",new Class<?>[]{Player.class,String.class,long.class,String.class,Runnable.class},p,request,delta,snapshot,domainWrite)).getAsJsonObject();
    }
    void saveConfigVerified(){
        try{
            // The published YAML is only a projection when Windows has it open.
            // Use the same revision/commit log as the personal box and dungeons.
            DurableConfigStore.persist(owner);
        }catch(java.io.IOException error){throw new IllegalStateException("domain save unconfirmed",error);}
    }
    JsonArray abilities(Player p){
        return abilities(p,state(p));
    }
    record ActiveSpell(String id, String name, String mana, Long cooldownRemainingMs, String source, String targetHint) { }
    /** Currently usable native abilities, as reported by the original loaded RPG profile. */
    List<ActiveSpell> classSpells(JsonObject state) {
        if (!state.has("abilities") || !state.get("abilities").isJsonArray()) return List.of();
        List<ActiveSpell> spells = new ArrayList<>();
        for (var value : state.getAsJsonArray("abilities")) {
            if (!value.isJsonObject()) continue;
            var row = value.getAsJsonObject();
            if (!row.has("id") || !row.get("id").isJsonPrimitive()) continue;
            String key = row.get("id").getAsString();
            if (!key.matches("mycli:[a-z0-9_]{1,48}")) continue;
            String id = key.substring("mycli:".length());
            if (COMMON.contains(id)) continue;
            var remaining = row.get("cooldownRemainingMs");
            spells.add(new ActiveSpell(id, text(row, "name", id), text(row, "manaCost", "待查询"),
                    remaining != null && remaining.isJsonPrimitive() && remaining.getAsJsonPrimitive().isNumber()
                            ? remaining.getAsLong() : null,text(row,"source","profession"),text(row,"targetHint","")));
        }
        return List.copyOf(spells);
    }
    private static String text(JsonObject row, String field, String fallback) {
        var value = row.get(field);
        return value != null && value.isJsonPrimitive() ? value.getAsString() : fallback;
    }
    JsonArray abilities(Player p,JsonObject s){
        JsonArray out=s.has("abilities")?s.getAsJsonArray("abilities"):new JsonArray();
        if(!s.has("mana"))return out;
        for(String id:COMMON_IDS){
            var guide=SpellGuide.find(id);var row=new JsonObject();row.addProperty("id","mycli:"+id);row.addProperty("name",guide.name());row.addProperty("level",1);
            row.addProperty("cooldownMs",guide.cooldownSeconds()*1000L);Long left=owner.readBasicCooldown(p,id);
            row.add("cooldownRemainingMs",left==null?JsonNull.INSTANCE:new JsonPrimitive(left));row.addProperty("manaCost",guide.mana());
            row.addProperty("icon","minecraft:"+guide.icon().name().toLowerCase(Locale.ROOT));row.addProperty("source","basic");out.add(row);
        }return out;
    }
    int level(Player p){var s=state(p);return s.has("level")?s.get("level").getAsInt():1;}
    boolean usableRangedClassItem(Player p,List<org.bukkit.inventory.ItemStack> candidates){
        try{return Boolean.TRUE.equals(call("hasUsableRangedDungeonWeapon",new Class<?>[]{Player.class,List.class},p,candidates));}
        catch(RuntimeException unavailable){return false;}
    }
    boolean refillDungeonMana(Player p) {
        if(ResidentCli.isResident(p.getUniqueId()))try{return Boolean.TRUE.equals(ResidentCli.nativeCall("refillMana",new Class[]{UUID.class},p.getUniqueId()));}catch(Exception e){return false;}
        try { return Boolean.TRUE.equals(call("refillDungeonMana", new Class<?>[]{Player.class}, p)); }
        catch (RuntimeException unavailable) { return false; }
    }
    String profession(Player p){var s=state(p);return s.has("combat")?s.get("combat").getAsString():"";}
    boolean hasMana(Player p,double amount){
        if(!Double.isFinite(amount)||amount<0)return false;
        JsonElement value=mana(p);
        if(!value.isJsonObject()){p.sendMessage("§eRPG魔力资料仍在加载；稍后 /mycli status。");return false;}
        boolean enough=value.getAsJsonObject().get("current").getAsDouble()+.0001>=amount;
        if(!enough)p.sendMessage("§e魔力不足，需要 "+Math.round(amount)+"；等恢复后再试。查询：/mycli status");
        return enough;
    }
    boolean spend(Player p,double amount){
        if(ResidentCli.isResident(p.getUniqueId()))return ResidentCli.mana(p,amount,true);
        if(!Double.isFinite(amount)||amount<0)return false;
        try{return (Boolean)call("consumeCommonMana",new Class<?>[]{Player.class,double.class},p,amount);}
        catch(RuntimeException e){p.sendMessage("§eRPG魔力服务未就绪，本次未执行；查询：/mycli status");return false;}
    }
    boolean delegate(Player p,String...args) {
        try {backend();}
        catch(RuntimeException e){p.sendMessage("§e"+e.getMessage());return true;}
        // dispatchCommand does not produce a chat packet, and validation remains
        // in the native adapter. No console escalation or guessed player name.
        Bukkit.dispatchCommand(p,"qdrpg "+String.join(" ",args));return true;
    }
    void siteCompleted(Player p,String site,String run){
        try{call("recordDungeonCompletion",new Class<?>[]{Player.class,String.class,String.class},p,site,run);}
        catch(RuntimeException unavailable){owner.getLogger().warning("Native RPG objective pending verification for "+p.getUniqueId()+" / "+site+"; original dungeon receipt retained");}
    }
    private void adventureProgress(Player p,boolean json,boolean details){
        var exam=owner.skillAssessments().summary(p);var guild=owner.guild().progressState(p);
        if(json){var out=new JsonObject();out.addProperty("rank",owner.guild().adventurerRankName(p));out.addProperty("reputation",owner.guild().reputation(p));out.add("exam",exam);out.add("guild",guild);p.sendMessage("MC_ADVENTURE "+out);return;}
        if(!details){p.sendMessage("§b[冒险] "+owner.guild().adventurerRankName(p)+"；声望 "+owner.guild().reputation(p)+"；证书 "+exam.get("certificateCount").getAsInt()+"；"+(owner.isDowned(p)?"倒地，等待队友救援":owner.dungeonParticipant(p)?"副本参战中":owner.pvpParticipant(p)?"竞技中":"自由活动")+"。分项进度：/mycli progress");return;}
        p.sendMessage("§b[冒险] "+owner.guild().adventurerRankName(p)+"；声望 "+owner.guild().reputation(p)+"；证书 "+exam.get("certificateCount").getAsInt()+"。公会与晋级：/mycli guild status；洞穴和天然遗迹：/mycli tasks list exploration；逐室攻略：/mycli dungeon list");
        if(details&&exam.has("nextCommand"))p.sendMessage("§e[考试下一步] "+exam.get("nextAction").getAsString()+" "+exam.get("nextCommand").getAsString());
        if(details&&!guild.get("status").getAsString().equals("none"))p.sendMessage("§e[在途委托] "+guild.get("title").getAsString()+"；下一步："+guild.get("nextCommand").getAsString());
    }
    private boolean journey(Player p,boolean intro,boolean json){
        try{
            var context=new JsonObject();context.addProperty("canAct",owner.nativeRpgMayAct(p));
            context.addProperty("downed",owner.isDowned(p));context.addProperty("inDungeon",owner.dungeonParticipant(p));
            context.addProperty("keepInventory",Boolean.TRUE.equals(p.getWorld().getGameRuleValue(org.bukkit.GameRule.KEEP_INVENTORY)));
            JsonObject campaign = AgentEntry.campaignSummary(owner, p);
            if (campaign != null) {
                context.add("campaign", campaign);
                context.addProperty("campaignText", AgentCliText.campaign(campaign));
            }
            if(owner.trialRescue()!=null)context.add("rescue",owner.trialRescue().state(p));
            if(owner.dungeon().isParticipant(p))context.add("trial",owner.dungeon().guidance(p));
            var guild=owner.guild().progressState(p);
            if(guild.has("activeId")&&!guild.get("activeId").getAsString().isEmpty()&&!(guild.has("retired")&&guild.get("retired").getAsBoolean())){
                var brief=new JsonObject();for(String key:List.of("activeId","title","status","nextCommand","advice","requiresWorldAction"))if(guild.has(key))brief.add(key,guild.get(key).deepCopy());
                if(brief.has("advice")&&brief.get("advice").getAsString().length()>500)brief.addProperty("advice",brief.get("advice").getAsString().substring(0,500));
                context.add("guild",brief);
            }
            context.add("missingEquipment",new Gson().toJsonTree(DungeonLoadout.missing(p)));
            for(String id:List.of("food","selfheal")){
                Long left=owner.readBasicCooldown(p,id);context.add(id+"CooldownMs",left==null?JsonNull.INSTANCE:new JsonPrimitive(left));
            }
            call("describeJourney",new Class<?>[]{Player.class,String.class,boolean.class,boolean.class},p,context.toString(),intro,json);
        }catch(RuntimeException unavailable){p.sendMessage("§e[service_unavailable] RPG指引资料暂不可用；未替你选职或接任务。稍后查询：/mycli status");}
        // status/intro/status full all return through this fast path before the
        // generic delegate branch below. Publish the actual chat observation here.
        owner.communication().chatPolicy(p,json);
        return true;
    }
    private void routeParty(Player p, String[] args) {
        String evidence;
        try {
            Plugin bridge=backend();
            java.lang.reflect.Method method;
            try {
                method=bridge.getClass().getMethod("partyCommandReceipt",Player.class,String[].class);
            } catch (NoSuchMethodException olderBridge) {
                // The old bridge can run once, but its void return cannot attest to any action.
                bridge.getClass().getMethod("partyCommand",Player.class,String[].class).invoke(bridge,p,args);
                return;
            }
            evidence=(String)method.invoke(bridge,p,args);
        } catch(ReflectiveOperationException | RuntimeException unavailable) {
            p.sendMessage("§e[service_unavailable] 组队结果未确认；先查 /mycli guild party status，不重复创建或接受邀请。");
            return;
        }
        if (owner.socialParty() == null || evidence == null || evidence.equals("{}")) return;
        try {
            owner.socialParty().confirmed(p,JsonParser.parseString(evidence).getAsJsonObject());
        } catch(RuntimeException malformed) {
            owner.getLogger().warning("Could not publish verified party event: "+malformed.getClass().getSimpleName());
        }
    }
    boolean route(Player p,String[] args) {
        if(!selected)return false;
        if(market.blockPending(p))return true;
        if(args.length==0){AgentCliCatalog.commandHelp(p,new String[]{"--help"});return true;}
        // Global output flags work before the group as well as after its arguments.
        if(args[0].equals("--json")){
            if(args.length==1){AgentCliCatalog.commandHelp(p,new String[]{"--help","--json"});return true;}
            var words=new ArrayList<>(Arrays.asList(args));words.removeIf(a->a.equals("--json"));
            if(words.isEmpty()){AgentCliCatalog.commandHelp(p,new String[]{"--help","--json"});return true;}
            words.add("--json");String[] moved=words.toArray(String[]::new);
            return route(p,moved);
        }
        String group=args[0].toLowerCase(Locale.ROOT);
        if(group.equals("class"))group="profession";
        if(group.equals("quests"))group="tasks";
        List<String> words=Arrays.stream(args).filter(s->!s.equals("--json")).toList();
        if(TaskJournal.matches(args)){owner.agentEntry().journal(p,args);return true;}
        if(group.equals("profession")&&words.size()>1&&words.get(1).equals("migrate")) {
            if(words.size()!=2||owner.legacyPointTransfers()==null){owner.communication().error(p,"INVALID_ARGUMENT","仅本人 /mycli profession migrate；不要猜测或传入点数。",false,"/mycli profession");return true;}
            owner.legacyPointTransfers().migrate(p,Arrays.asList(args).contains("--json"));return true;
        }
        if(group.equals("profession")&&words.size()>1&&Set.of("learn","prepare","tree","skills").contains(words.get(1))) {
            String[] forwarded=args.clone();forwarded[0]="skills";if(forwarded[1].equals("skills"))forwarded[1]="list";
            return delegate(p,forwarded);
        }
        if(group.equals("profession")&&(words.size()==1||words.size()==2&&Set.of("status","summary","overview").contains(words.get(1)))) {
            professionSummary(p,Arrays.asList(args).contains("--json"));return true;
        }
        if(Set.of("skills","spells","技能").contains(group)&&(words.size()==1
                ||words.size()==2&&(Set.of("list","summary","overview","status").contains(words.get(1))||words.get(1).matches("[0-9]{1,4}"))
                ||words.size()==3&&Set.of("list","summary","overview").contains(words.get(1))&&words.get(2).matches("[0-9]{1,4}"))) {
            basicSkills(p,args);return true;
        }
        if(group.equals("rpg"))return route(p,Arrays.copyOfRange(args,1,args.length));
        if(group.equals("help")&&!(args.length==2&&args[1].equalsIgnoreCase("full"))){AgentCliCatalog.commandHelp(p,Arrays.copyOfRange(args,1,args.length));return true;}
        // Use the shared catalog, including all existing non-RPG groups and pages.
        // Archive text after -- is literal, so its original parser retains control.
        if(!Set.of("archive","档案").contains(group)&&Arrays.stream(args).anyMatch(a->a.equals("--help")||a.equals("-h"))){AgentCliCatalog.commandHelp(p,args);return true;}
        if(group.equals("tasks")&&args.length>1){
            String action=args[1].toLowerCase(Locale.ROOT);
            if(Set.of("menu","pause","resume").contains(action)||action.equals("list")&&args.length>2&&!args[2].startsWith("--"))return false;
            if(action.equals("info")&&args.length>2){
                try{if(!Boolean.TRUE.equals(call("hasQuest",new Class<?>[]{String.class},args[2])))return false;}
                catch(RuntimeException unavailable){return delegate(p,args);}
            }
        }
        if(group.equals("guide")&&(args.length==1||Set.of("start","magic","next","onboarding").contains(args[1])))return route(p,Arrays.asList(args).contains("--json")?new String[]{"intro","--json"}:new String[]{"intro"});
        if(group.equals("intro")){
            if(Arrays.stream(args).skip(1).anyMatch(a->!a.equals("--json"))){p.sendMessage("§e[invalid_argument] intro 无位置参数；未执行。下一步：/mycli intro");return true;}
            return journey(p,true,Arrays.asList(args).contains("--json"));
        }
        if(group.equals("status")&&Arrays.stream(args).skip(1).allMatch(a->a.equals("--json"))){
            boolean json=Arrays.asList(args).contains("--json");journey(p,false,json);if(!json)adventureProgress(p,false,false);return true;
        }
        if(EconomyPresentation.route(owner,p,args))return true;
        if(group.equals("trade")&&args.length>=2&&args[1].equalsIgnoreCase("auction")){market.command(p,args);return true;}
        if(group.equals("trade")&&args.length>=2&&Set.of("wallet","auction").contains(args[1].toLowerCase(Locale.ROOT))){
            try{call("tradeCommand",new Class<?>[]{Player.class,String[].class},p,Arrays.copyOfRange(args,1,args.length));}
            catch(RuntimeException unavailable){p.sendMessage("§e[service_unavailable] 金币资料暂不可用；未进行交易。稍后查询：/mycli trade wallet");}return true;
        }
        if(group.equals("progress")){
            // Explicit legacy sections must reach their real parser, never be ignored.
            if(Arrays.stream(args).skip(1).anyMatch(a->!a.equals("--json")))return false;
            boolean json=Arrays.asList(args).contains("--json");delegate(p,json?new String[]{"tasks","status","--json"}:new String[]{"tasks","status"});adventureProgress(p,json,true);return true;
        }
        if(group.equals("guild")&&args.length>=2&&args[1].equalsIgnoreCase("party")){
            if(words.size()>=3&&Set.of("ready","gather","rally").contains(words.get(2).toLowerCase(Locale.ROOT))&&owner.socialParty()!=null){
                owner.socialParty().command(p,args,2);return true;
            }
            routeParty(p,Arrays.copyOfRange(args,2,args.length));return true;
        }
        if(Set.of("status","profession","职业","skills","spells","技能","tasks","任务路线").contains(group)) {
            if(Set.of("skills","spells","技能").contains(group)&&args.length>1&&args[1].equalsIgnoreCase("wheel"))return false;
            if(Set.of("skills","spells","技能").contains(group)&&args.length>=3&&args[1].equalsIgnoreCase("list")&&args[2].equalsIgnoreCase("passive")){
                for(int i=3;i<args.length;i++)if(!args[i].equals("--json")){p.sendMessage("§e[invalid_argument] passive 仅接受可选--json；未执行。下一步：/mycli skills list passive");return true;}
                FoundationGrowth.describe(p,Arrays.asList(args).contains("--json"));return true;
            }
            if(group.equals("status")&&args.length>1&&args[1].equalsIgnoreCase("full")){
                if(Arrays.stream(args).skip(2).anyMatch(a->!a.equals("--json"))){p.sendMessage("§e[invalid_argument] status full 仅接受可选--json；未执行。下一步：/mycli status");return true;}
                boolean json=Arrays.asList(args).contains("--json");journey(p,false,json);if(!json)adventureProgress(p,false,false);return true;
            }
            if(Set.of("skills","spells","技能").contains(group)&&args.length>=3&&Set.of("info","explain","status").contains(args[1].toLowerCase(Locale.ROOT))&&COMMON.contains(skillId(args[2]))){
                if(Arrays.stream(args).skip(3).anyMatch(a->!a.equals("--json"))){p.sendMessage("§e[invalid_argument] 查询只接受一个技能ID；下一步：/mycli skills --help");return true;}
                var entry=commonGuide(skillId(args[2]));var data=entry.json();data.addProperty("available",true);data.addProperty("common",true);data.addProperty("queryOnly",true);
                data.add("invocation",new Gson().toJsonTree(AgentCommunicationContract.invocation(entry.id(),entry.command())));
                Long cooldown=owner.readBasicCooldown(p,entry.id());data.add("cooldownRemainingMs",cooldown==null?JsonNull.INSTANCE:new JsonPrimitive(cooldown));
                if(entry.id().equals("blink"))data.addProperty("aimHint","瞄准安全地面优先到该处；平视空气时沿水平朝向选25格内最远安全落点。不会穿墙、穿封闭天花板或落入悬空/危险地面；拒绝不扣魔力或冷却。");
                if(entry.id().equals("frostnova")) {
                    data.addProperty("canExtinguish",true);
                    data.addProperty("extinguishWithoutEnemy",true);
                    data.addProperty("extinguishRange",FrostControl.RADIUS);
                }
                if(Arrays.asList(args).contains("--json"))p.sendMessage("MC_RPG "+data);else p.sendMessage("§b[技能] "+entry.name()+"（"+entry.id()+"）；通用技能，无需学习；"+entry.effect()+"；目标："+entry.target()+"；"+entry.costLine()+"；当前冷却 "+(cooldown==null?"未知，请先核对":cooldown==0?"已就绪":((cooldown+999)/1000)+"秒，等结束后再施放")+(entry.id().equals("blink")?"；不会穿墙或进入危险落点；拒绝未耗魔、无冷却":"")+(entry.id().equals("frostnova")?"；附近只有明火或有人着火时也可以用":"")+"。用法："+entry.command());return true;
            }
            String[] normalized=args.clone();
            normalized[0]=switch(group){case "职业"->"profession";case "spells","技能"->"skills";case "任务路线"->"tasks";default->group;};
            if(normalized[0].equals("skills")&&normalized.length>2&&COMMON.contains(skillId(normalized[2])))normalized[2]=skillId(normalized[2]);
            boolean handled=delegate(p,normalized);
            boolean jsonFlag=Arrays.asList(args).contains("--json");
            if(handled&&normalized[0].equals("tasks")
                    &&(normalized.length==1||normalized[1].equalsIgnoreCase("status")||normalized[1].equalsIgnoreCase("--json"))
                    &&owner.guild()!=null&&owner.guild().hasActiveContract(p)){
                var adv=owner.guild().progressState(p);
                if(jsonFlag){
                    adventureProgress(p,true,true);
                }else{
                    String title=adv.has("title")?adv.get("title").getAsString():"公会委托";
                    String prog=adv.has("progress")&&adv.has("target")
                            ?(" "+adv.get("progress").getAsInt()+"/"+adv.get("target").getAsInt()):"";
                    String nextCmd=adv.has("nextCommand")?adv.get("nextCommand").getAsString():"/mycli guild status";
                    p.sendMessage("§b[在办公会委托] §f"+title+prog+" §7（查详情 /mycli guild status · 交付 /mycli guild claim · 放弃 /mycli guild abandon · 下一步 "+nextCmd+"）");
                }
            }
            if(handled&&normalized[0].equals("skills")&&normalized.length>=2&&normalized[1].equalsIgnoreCase("list"))owner.recordWorldLesson(p,"catalog");
            if(handled&&normalized[0].equals("skills")&&(normalized.length==1||Set.of("status","list").contains(normalized[1].toLowerCase(Locale.ROOT)))
                &&(normalized.length<3||normalized[2].equals("--json"))){
                if(jsonFlag)invocationIndex(p);
                else p.sendMessage("§7[技能用法] 地点传送：/mycli waypoint list；队友传送：/mycli locate tp <名字>；先查 /mycli skills info <ID>，按实际用法执行，不把所有能力都拼成cast。");
            }
            if(group.equals("status")&&!jsonFlag)adventureProgress(p,false,false);return handled;
        }
        if(group.equals("cast")||group.equals("施法")||group.equals("咏唱")) {
            if(owner.cliRecovery().rejectMisplacedCast(p,args))return true;
            String id=args.length>1?skillId(args[1]):"";
            if(COMMON.contains(id)){
                var entry=commonGuide(id);
                if(!AgentCommunicationContract.castable(id,entry.command())){
                    var data=entry.json();data.addProperty("success",false);data.addProperty("changed",false);
                    data.addProperty("reason","command_route_mismatch");data.addProperty("queryOnly",false);
                    data.addProperty("nextCommand",entry.command());
                    data.add("invocation",new Gson().toJsonTree(AgentCommunicationContract.invocation(id,entry.command())));
                    owner.cliRecovery().enrich(p,args,data);
                    if(Arrays.asList(args).contains("--json"))p.sendMessage("MC_RPG "+data);
                    else {p.sendMessage("§e[command_route_mismatch] "+entry.name()+"不是cast入口，本次未执行、未扣费。");owner.cliRecovery().plain(data,p);}
                    return true;
                }
                boolean unsupported=Arrays.stream(args).skip(2).anyMatch(a->a.startsWith("-"));
                boolean excess=!Set.of("give","prospect").contains(id)&&args.length>2||id.equals("prospect")&&args.length>3;
                if(unsupported||excess){
                    var data=new JsonObject();data.addProperty("success",false);data.addProperty("reason",unsupported?"unsupported_format":"invalid_argument");data.addProperty("changed",false);data.addProperty("nextCommand","/mycli skills info "+id);
                    data.addProperty("message",unsupported?"基础技能沿用原效果回执，请去掉格式选项；本次未执行":"参数过多；本次未执行");
                    if(Arrays.asList(args).contains("--json"))p.sendMessage("MC_RPG "+data);else p.sendMessage("§e[invalid_argument] "+data.get("message").getAsString()+"。下一步：/mycli skills info "+id);return true;
                }
                return false;
            }
            String[] normalized=args.clone();normalized[0]="cast";if(normalized.length>1)normalized[1]=id;return delegate(p,normalized);
        }
        return false;
    }
}
