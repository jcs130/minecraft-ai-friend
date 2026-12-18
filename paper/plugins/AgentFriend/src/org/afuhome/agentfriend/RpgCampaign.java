package org.afuhome.agentfriend;

import com.google.gson.*;
import java.io.File;
import java.nio.file.*;
import java.security.MessageDigest;
import java.util.*;
import java.util.function.Consumer;
import org.bukkit.*;
import org.bukkit.boss.*;
import org.bukkit.configuration.file.YamlConfiguration;
import org.bukkit.entity.*;
import org.bukkit.event.*;
import org.bukkit.event.entity.*;
import org.bukkit.event.inventory.*;
import org.bukkit.event.player.PlayerQuitEvent;
import org.bukkit.event.server.PluginDisableEvent;
import org.bukkit.inventory.*;

/** Optional RPG presentation over the existing authoritative game ledgers.
 * Reading never enrols, chooses a route, accepts a commission or prints loot. */
final class RpgCampaign implements Listener {
    private record Menu(UUID owner,Inventory inventory,String npc,Map<Integer,String> actions) { }
    private record Frozen(String text,RpgStoryRules.Chapter chapter) { }
    private record RecentHit(UUID playerId,long atMs) { }
    private final AgentFriendPlugin plugin;
    private final File contentFile,ledgerFile;
    private final YamlConfiguration ledger=new YamlConfiguration();
    private final Map<UUID,Frozen> frozen=new HashMap<>();
    private final Map<UUID,Menu> menus=new HashMap<>();
    private final Map<UUID,BossBar> bars=new HashMap<>();
    private final Map<UUID,RecentHit> recentHostileHits=new HashMap<>();
    private final Set<UUID> creditedHostileKills=new LinkedHashSet<>();
    private final Map<UUID,Integer> lastKillCreditTick=new HashMap<>();
    private final RpgStoryNpcs npcs;
    private RpgStoryContent content;
    private String ledgerHash;
    private int rewardTicks;
    RpgCampaign(AgentFriendPlugin plugin)throws Exception{
        this.plugin=plugin;contentFile=new File(plugin.getDataFolder(),"rpg-story.yml");ledgerFile=new File(plugin.getDataFolder(),"rpg-story-ledger.yml");
        if(!contentFile.exists())plugin.saveResource("rpg-story.yml",false);content=RpgStoryContent.load(contentFile);
        if(ledgerFile.exists()){if(ledgerFile.length()>16_777_216)throw new IllegalArgumentException("story ledger too large");ledger.load(ledgerFile);ledgerHash=hash(Files.readAllBytes(ledgerFile.toPath()));}
        npcs=new RpgStoryNpcs(plugin,content,(p,id)->{talk(p,id,"greeting",false);npcMenu(p,id);});
        Bukkit.getPluginManager().registerEvents(this,plugin);
        Bukkit.getScheduler().runTaskTimer(plugin,this::tick,40L,40L);
    }
    String reload(){try{
        var next=RpgStoryContent.load(contentFile);
        var players=ledger.getConfigurationSection("players");if(players!=null)for(String uid:players.getKeys(false)){
            String text=ledger.getString("players."+uid+".active.definition","");if(text.isEmpty())continue;
            for(var stage:RpgStoryContent.thaw(text).stages())if(Set.of(RpgStoryRules.Kind.TALK,RpgStoryRules.Kind.TALK_OR_GRADUATE).contains(stage.kind())&&next.npc(stage.reference())==null)throw new IllegalArgumentException("active chapter still needs NPC "+stage.reference());
        }
        content=next;npcs.reload(next);return "success";
    }catch(Exception invalid){plugin.getLogger().warning("RPG content retained: "+invalid.getMessage());return "invalid_configuration";}}
    JsonArray places(){return npcs.places();}
    Location campArrival() {
        var guide=content.npc(StoryContact.CAMP_ID);
        if(!content.enabled || guide==null || !StoryContact.surveyed(guide.world(),guide.x(),guide.y(),guide.z()))return null;
        World world=Bukkit.getWorld(guide.world());
        if(world==null || !"minecraft:overworld".equals(world.getKey().toString()))return null;
        return new Location(world,guide.x(),guide.y(),guide.z()+2,180f,0f);
    }

    private StoryContact.Step contact(Player p,String id,String configured,JsonObject out,JsonObject target) {
        Location site=npcs.target(id);
        boolean known=site!=null && site.getWorld()!=null;
        boolean active=npcs.retired() || flag(target,"loaded");
        boolean same=known && site.getWorld().equals(p.getWorld());
        double distance=same?site.distance(p.getLocation()):Double.NaN;
        boolean ready=npcs.nearby(p,id);
        boolean travel=StoryContact.CAMP_ID.equals(id) && campArrival()!=null && plugin.nativeRpgMayAct(p)
                && !plugin.pvpParticipant(p) && !plugin.dungeonParticipant(p) && !p.isInsideVehicle()
                && (plugin.siteDungeons()==null || !plugin.siteDungeons().isParticipant(p));
        var step=StoryContact.plan(id,string(target,"name",id),configured,ready,active,known,same,distance,travel);
        if(same)target.addProperty("distance",Math.round(distance*10.0)/10.0);
        step.describe(out,target);
        return step;
    }
    JsonArray places(Player player) {
        JsonArray places = npcs.places();
        for (var value : places) {
            JsonObject place = value.getAsJsonObject();
            place.addProperty("nearby", npcs.nearby(player, place.get("id").getAsString()));
        }
        return places;
    }
    private String base(Player p){return "players."+p.getUniqueId();}
    private boolean eligible(Player p){return p.isOnline()&&!p.isDead()&&!plugin.isObserver(p)&&Set.of(GameMode.SURVIVAL,GameMode.ADVENTURE).contains(p.getGameMode());}
    private static boolean flag(JsonObject o,String key){return o.has(key)&&!o.get(key).isJsonNull()&&o.get(key).getAsBoolean();}
    static String humanDescription(String raw) {
        if (raw == null) return "";
        String clean = raw.replaceAll("/(?:mycli|minepacks:backpack)(?:\\s+[A-Za-z0-9_:<>/.-]+)*", "罗盘对应功能");
        return clean.replaceAll("\\s{2,}", " ").strip();
    }
    private static String string(JsonObject o,String key,String fallback){return o.has(key)&&!o.get(key).isJsonNull()?o.get(key).getAsString():fallback;}
    private RpgStoryRules.Chapter active(Player p){String text=ledger.getString(base(p)+".active.definition","");if(text.isEmpty())return null;
        Frozen old=frozen.get(p.getUniqueId());if(old!=null&&old.text.equals(text))return old.chapter;
        try{var chapter=RpgStoryContent.thaw(text);frozen.put(p.getUniqueId(),new Frozen(text,chapter));return chapter;}catch(Exception invalid){throw new IllegalStateException("已接章节记录暂不可读；保留原档，联系服主检查，不重新报名覆盖。");}}
    private Set<String> settled(Player p){var section=plugin.getConfig().getConfigurationSection("guild-players."+p.getUniqueId()+".everDone");return section==null?Set.of():Set.copyOf(section.getKeys(false));}
    private boolean completed(Player p,String id){return ledger.contains(base(p)+".completed."+id);}
    private RpgStoryRules.Facts facts(Player p,RpgStoryRules.Chapter chapter){var guide=plugin.worldLife().guideState(p);var conversations=new HashSet<String>();
        if(chapter!=null)for(var stage:chapter.stages())if(ledger.getBoolean(base(p)+".active.talks."+stage.id()))conversations.add(stage.id()+"@"+stage.reference());
        var combat=plugin.combatRpg();var floors=new HashSet<Integer>();
        // Only durable, contiguous formal clears qualify. Practice tower scores,
        // entering the map and reading a guide cannot complete a conquest chapter.
        if(combat!=null)for(int n=1;n<=combat.floor(p);n++)floors.add(n);
        boolean isAgentOrResident=!plugin.isHumanPlayer(p);
        boolean hasCompanion=isAgentOrResident||plugin.hasGuideCompanion(p);
        var visitedSec=ledger.getConfigurationSection(base(p)+".visited");
        Set<String> visited=visitedSec==null?Set.of():Set.copyOf(visitedSec.getKeys(false));
        int hostileKills=ledger.getInt(base(p)+".stats.hostile-kills",0);
        int maxTrialFloor=highestTrialFloor(p);
        Set<String> clearedSites=clearedSitesFor(p);
        if(!floors.isEmpty()) {
            var mutableSites=new HashSet<>(clearedSites);
            if(floors.contains(1))mutableSites.add("aincrad_01");
            clearedSites=Set.copyOf(mutableSites);
        }
        return new RpgStoryRules.Facts(plugin.guild().hasJoined(p),flag(guide,"started"),flag(guide,"catalog"),flag(guide,"cast"),flag(guide,"commission"),ledger.getString(base(p)+".route",""),conversations,settled(p),
                combat!=null&&!combat.profession(p).isEmpty(),combat==null?1:combat.level(p),floors,plugin.professions().preparedCombatSkill(p),
                hasCompanion,visited,hostileKills,maxTrialFloor,clearedSites);}
    private int highestTrialFloor(Player p){
        int best=0;
        for(String prefix:List.of("dungeon-floor-payouts.","dungeon-daily-claims.")){
            var sec=plugin.getConfig().getConfigurationSection(prefix+p.getUniqueId());
            if(sec!=null)for(String k:sec.getKeys(false)){try{best=Math.max(best,Integer.parseInt(k));}catch(NumberFormatException ignored){}}
        }
        return best;
    }
    private Set<String> clearedSitesFor(Player p){
        var sites=new HashSet<String>();
        for(String prefix:List.of("site-dungeons.claimed.","site-dungeons.receipts.")){
            var sec=plugin.getConfig().getConfigurationSection(prefix+p.getUniqueId());
            if(sec!=null)sites.addAll(sec.getKeys(false));
        }
        return Set.copyOf(sites);
    }
    private RpgStoryRules.Chapter next(Player p){return content.chapters.stream().filter(c->!completed(p,c.id())&&c.requires().stream().allMatch(id->completed(p,id))).findFirst().orElse(null);}
    private RpgStoryRules.Chapter nextCampaignChapter(Player p){return content.chapters.stream().filter(c->c.id().startsWith("act")&&!completed(p,c.id())&&c.requires().stream().allMatch(id->completed(p,id))).findFirst().orElse(null);}
    List<RpgStoryRules.Chapter> campaignChapters(){return content.chapters.stream().filter(c->c.id().startsWith("act")).toList();}
    List<RpgStoryRules.Chapter> chapters(){return content.chapters;}
    boolean isCompleted(Player p,String id){return completed(p,id);}
    RpgStoryRules.Chapter activeChapter(Player p){return active(p);}
    RpgStoryRules.Chapter presentedActiveChapter(Player p){return presentedChapter(active(p));}
    RpgStoryRules.Progress currentProgress(Player p){var c=active(p);return c==null?null:RpgStoryRules.evaluate(c,facts(p,c));}
    private RpgStoryRules.Chapter presentedChapter(RpgStoryRules.Chapter chapter){
        if(chapter==null)return null;
        var live=content.chapter(chapter.id());
        if(live==null)return chapter;
        var viewStages=new ArrayList<RpgStoryRules.Stage>(chapter.stages().size());
        for(var s:chapter.stages())viewStages.add(presentedStage(chapter,s));
        return new RpgStoryRules.Chapter(chapter.id(),live.title(),live.introduction(),chapter.requires(),
                viewStages,live.rewards().isEmpty()?chapter.rewards():live.rewards(),live.prologue(),live.epilogue());
    }
    private RpgStoryRules.Stage presentedStage(RpgStoryRules.Chapter chapter,RpgStoryRules.Stage stage){
        var liveChapter=content.chapter(chapter.id());
        if(liveChapter==null)return stage;
        for(var candidate:liveChapter.stages()){
            if(candidate.id().equals(stage.id())&&candidate.kind()==stage.kind()){
                return new RpgStoryRules.Stage(stage.id(),candidate.title(),stage.kind(),stage.reference(),
                        candidate.description(),candidate.nextCommand(),candidate.target()!=null?candidate.target():stage.target());
            }
        }
        return stage;
    }
    RpgStoryRules.Stage currentStage(Player p){
        var c=active(p);if(c==null)return null;
        var prog=RpgStoryRules.evaluate(c,facts(p,c));
        return prog.ready()?null:presentedStage(c,c.stages().get(prog.completed()));
    }
    String activeChapterShortTitle(Player p){var c=presentedActiveChapter(p);return c==null?"":c.title();}
    RpgStoryRules.ContractGuidance contractGuidance(Player p,RpgStoryRules.Stage stage) {
        String id=stage.reference(), activeId=plugin.guild().activeId(p);
        return RpgStoryRules.contractGuidance(id,activeId,id.equals(activeId)?"available":plugin.guild().acceptanceReason(p,id));
    }
    static String contractAdvice(RpgStoryRules.ContractGuidance guide) {
        return switch(guide.state()) {
            case "in_progress" -> "已接取主线委托。查看原委托的当前阶段和完成条件。";
            case "ready_to_accept" -> "先接取当前主线委托，再按委托指引行动。";
            case "blocked_by_exam" -> "当前考试占用委托名额。查看并完成本场考试后，再回来接主线委托。";
            case "blocked_by_other" -> "已有在办委托。先查看并处理原委托，再回来接主线委托。";
            case "paused" -> "这张主线委托已有暂停记录，先打开原委托详情查看恢复条件。";
            default -> "这张主线委托暂时不可接，请到委托详情查看条件。";
        };
    }
    private static boolean contractNavigationAllowed(RpgStoryRules.Stage stage,RpgStoryRules.ContractGuidance guide){
        return guide.inProgress()||guide.canAccept()&&!"tm_field_camp_report".equals(stage.reference());
    }
    String activeGoalSummary(Player p){
        var s=currentStage(p);if(s==null)return "";
        if(s.kind()==RpgStoryRules.Kind.CONTRACT){
            var guide=contractGuidance(p,s);
            if(guide.state().equals("blocked_by_exam"))return s.title()+"（等待当前考试结束）";
            if(!guide.inProgress()&&!guide.canAccept())return s.title()+"（查看委托条件）";
        }
        if(s.kind()==RpgStoryRules.Kind.KILL_HOSTILE){
            int cur=Math.min(Integer.parseInt(s.reference()),ledger.getInt(base(p)+".stats.hostile-kills",0));
            return s.title()+" ("+cur+"/"+s.reference()+")";
        }
        return s.title();
    }
    private boolean villageRide(Player p, RpgStoryRules.Stage stage) {
        if (stage.kind()!=RpgStoryRules.Kind.VISIT_AREA || !"arrive_village".equals(stage.id())
                || !npcs.nearby(p,StoryContact.CAMP_ID) || !plugin.nativeRpgMayAct(p)
                || plugin.dungeonParticipant(p) || plugin.pvpParticipant(p)
                || (plugin.siteDungeons()!=null && plugin.siteDungeons().isParticipant(p))) return false;
        var arrival=plugin.villageCarriageArrival();
        var area=RpgStoryRules.parseArea(stage.reference());
        if(arrival==null || arrival.getWorld()==null || !area.contains(arrival.getWorld().getName(),
                arrival.getX(),arrival.getY(),arrival.getZ()))return false;
        var guide=content.npc(StoryContact.CAMP_ID);
        return guide!=null && guide.topics().stream().anyMatch(t->"village".equals(t.id()) && "carriage".equals(t.action()));
    }

    Location activeTargetLocation(Player p){
        var s=currentStage(p);if(s==null)return null;
        if(s.kind()==RpgStoryRules.Kind.CONTRACT){
            var guide=contractGuidance(p,s);
            if(!contractNavigationAllowed(s,guide))return null;
        }
        if("arrive_village".equals(s.id()) && s.kind()==RpgStoryRules.Kind.VISIT_AREA) {
            if(villageRide(p,s))return npcs.target(StoryContact.CAMP_ID);
            var area=RpgStoryRules.parseArea(s.reference());
            World world=Bukkit.getWorld(area.world());
            return world==null?null:new Location(world,area.x(),area.y(),area.z());
        }
        Location resolved=null;
        if(Set.of(RpgStoryRules.Kind.TALK,RpgStoryRules.Kind.TALK_OR_GRADUATE).contains(s.kind()))resolved=npcs.target(s.reference());
        if(resolved==null&&s.target()!=null){
            World w=Bukkit.getWorld(s.target().world());
            if(w!=null)resolved=new Location(w,s.target().x(),s.target().y(),s.target().z());
        }
        if(resolved==null&&s.kind()==RpgStoryRules.Kind.VISIT_AREA){
            var area=RpgStoryRules.parseArea(s.reference());
            World w=Bukkit.getWorld(area.world());
            if(w!=null)resolved=new Location(w,area.x(),area.y(),area.z());
        }
        if(resolved!=null&&p!=null&&p.isOnline()&&resolved.getWorld()!=null&&p.getWorld().equals(resolved.getWorld())
                &&resolved.getWorld().getName().equals("world")){
            Location pl=p.getLocation();
            boolean inSpawnCamp=Math.abs(pl.getX()+1112.5)<=95&&Math.abs(pl.getZ()+600.5)<=95;
            if(inSpawnCamp&&resolved.distanceSquared(pl)>250.0*250.0
                    &&(s.id().equals("choose_class")||s.id().equals("prepare_combat_skill"))){
                Location teacher=npcs.target("xinglan");
                if(teacher!=null)return teacher;
            }
        }
        return resolved;
    }
    void ensureAutoEnrolled(Player p){
        if(!content.enabled||!eligible(p)||!plugin.isHumanPlayer(p))return;
        if(plugin.guild()!=null)plugin.guild().ensureJoined(p);
        if(plugin.worldLife()!=null)plugin.worldLife().ensureGuideStarted(p);
        if(active(p)!=null||ledger.getBoolean(base(p)+".opted-out",false))return;
        var chosen=nextCampaignChapter(p);
        if(chosen==null)return;
        long now=System.currentTimeMillis();
        if(!commit(y->{String b=base(p)+".active.";y.set(b+"definition",RpgStoryContent.freeze(chosen));y.set(b+"revision",content.revision);y.set(b+"started-at",now);y.set(b+"cursor",0);y.set(base(p)+".tracking",true);}))return;
        refresh(p,false);
        updateBar(p);
    }
    void refreshNow(Player p){
        if(!eligible(p)||!content.enabled)return;
        refresh(p,!plugin.dungeonParticipant(p)&&!plugin.pvpParticipant(p));
        updateBar(p);
    }
    void recordNpcTalk(Player p,String npcId){
        if(!content.enabled||!eligible(p)||npcId==null||npcId.isEmpty())return;
        refresh(p,false);
        var chapter=active(p);if(chapter==null)return;
        var progress=RpgStoryRules.evaluate(chapter,facts(p,chapter));if(progress.ready())return;
        var stage=chapter.stages().get(progress.completed());
        if(!Set.of(RpgStoryRules.Kind.TALK,RpgStoryRules.Kind.TALK_OR_GRADUATE).contains(stage.kind())||!stage.reference().equals(npcId))return;
        if(commit(y->y.set(base(p)+".active.talks."+stage.id(),true)))refresh(p,plugin.isHumanPlayer(p));
    }
    void openJournal(Player p){journalMenu(p);}
    void openChapter(Player p,String id){chapterMenu(p,id);}
    void openSides(Player p){sideMenu(p);}
    void executeCurrentStageAction(Player p){
        if(!eligible(p)||!content.enabled)return;
        if(active(p)==null)ensureAutoEnrolled(p);
        var stage=currentStage(p);
        if(stage==null){journalMenu(p);return;}
        switch(stage.kind()){
            case HAS_COMPANION -> plugin.executePlayerMenuAction(p,AdventureMenuModel.Action.SUMMON_COMPANION,"");
            case TALK, TALK_OR_GRADUATE -> {
                if("dengya".equals(stage.reference()))plugin.claimStarterKit(p);
                triggerTargetGuide(p);
            }
            case CAST -> plugin.openAdventurePage(p,AdventureMenuModel.Page.WHEEL,"");
            case COMBAT_ROLE -> plugin.executePlayerMenuAction(p,AdventureMenuModel.Action.CLASS_MENU,"");
            case COMBAT_READY -> plugin.executePlayerMenuAction(p,AdventureMenuModel.Action.SKILL_MENU,"");
            case CONTRACT -> {
                executeContractAction(p,stage.reference());
            }
            case TRIAL_FLOOR -> plugin.executePlayerMenuAction(p,AdventureMenuModel.Action.TRAINING_MENU,"");
            case VISIT_AREA -> {
                if("arrive_village".equals(stage.id()))plugin.expressTravelToVillage(p);
                else if("enter_aincrad".equals(stage.id()))plugin.openAdventurePage(p,AdventureMenuModel.Page.TRAVEL_CONFIRM,"aincrad");
                else if("visit_cloud_citadel".equals(stage.id()))plugin.openAdventurePage(p,AdventureMenuModel.Page.TRAVEL_CONFIRM,"cloud");
                else if("scout_floor_one".equals(stage.id()))plugin.executePlayerMenuAction(p,AdventureMenuModel.Action.CONQUEST_MENU,"");
                else triggerTargetGuide(p);
            }
            case CONQUEST_CLEAR -> plugin.executePlayerMenuAction(p,AdventureMenuModel.Action.CONQUEST_MENU,"");
            case SITE_CLEAR -> plugin.executePlayerMenuAction(p,AdventureMenuModel.Action.STORY_STEP_ACTION,"site:"+stage.reference());
            default -> triggerTargetGuide(p);
        }
    }
    void executeContractAction(Player p,String id){
        var stage=currentStage(p);
        if(stage==null||stage.kind()!=RpgStoryRules.Kind.CONTRACT||!stage.reference().equals(id)){
            plugin.openAdventurePage(p,AdventureMenuModel.Page.ONBOARDING,"");
            return;
        }
        var guide=contractGuidance(p,stage);
        if(guide.state().equals("blocked_by_exam")){
            plugin.guild().command(p,new String[]{"guild","exam","menu"});
        }else if("tm_field_camp_report".equals(id)&&guide.inProgress()){
            plugin.openAdventurePage(p,AdventureMenuModel.Page.TRAVEL_CONFIRM,"expedition:illager_camp");
        }else if(plugin.taskMarket()!=null){
            plugin.taskMarket().routes().detailMenu(p,id,"",1);
        }
    }
    void triggerTargetGuide(Player p){
        if(!eligible(p)||!content.enabled)return;
        if(active(p)==null)ensureAutoEnrolled(p);
        commit(y->y.set(base(p)+".tracking",true));
        refresh(p,false);updateBar(p);
        Location loc=activeTargetLocation(p);
        var s=currentStage(p);
        if(s!=null){
            p.sendActionBar(net.kyori.adventure.text.Component.text("§e✦ 当前目标："+activeGoalSummary(p)));
            if(loc!=null&&loc.getWorld()!=null){
                if(loc.getWorld().equals(p.getWorld()))p.setCompassTarget(loc);
                p.sendMessage("§b[指引] §f"+humanDescription(s.description())+(s.target()!=null&&!s.target().label().isEmpty()?"（位置："+s.target().label()+"）":""));
            }else if(s.kind()==RpgStoryRules.Kind.CONTRACT){
                var guide=contractGuidance(p,s);
                p.sendMessage("§b[指引] §f"+contractAdvice(guide));
            }else{
                p.sendMessage("§b[指引] §f"+humanDescription(s.description()));
            }
        }
    }
    private boolean sideDone(Player p,RpgStoryContent.Side side){return settled(p).containsAll(side.contracts());}
    private boolean sideAvailable(Player p,RpgStoryContent.Side side){return side.requires().stream().allMatch(id->{var prior=content.side(id);return prior!=null&&sideDone(p,prior);});}
    JsonObject state(Player p){var out=new JsonObject();out.addProperty("title",content.title);out.addProperty("enabled",content.enabled);out.addProperty("revision",content.revision);out.addProperty("enrolled",active(p)!=null);out.addProperty("route",ledger.getString(base(p)+".route",""));out.addProperty("tracking",ledger.getBoolean(base(p)+".tracking",false));
        var campaign=campaignChapters();
        JsonArray completed=new JsonArray();int campaignDone=0;
        for(var c:content.chapters)if(completed(p,c.id())){completed.add(c.id());if(c.id().startsWith("act"))campaignDone++;}
        int sidesDone=(int)content.sides.stream().filter(s->sideDone(p,s)).count();
        out.add("completedChapters",completed);out.addProperty("completedChapterCount",completed.size());
        out.add("chapterRewards",chapterRewards(p));
        out.addProperty("totalCampaignChapters",campaign.size());out.addProperty("completedCampaignCount",campaignDone);
        out.addProperty("completedSideCount",sidesDone);out.addProperty("totalSideCount",content.sides.size());
        var chapter=active(p);if(chapter==null){var next=next(p);out.addProperty("status",next==null?"completed":"not_started");out.addProperty("nextCommand",next==null?"/mycli world story list side":"/mycli world story start "+next.id());out.addProperty("advice",next==null?"全部六章主线已完成！可以继续居民支线、自由探索、试炼塔与高阶遗迹。":"下一章："+next.title()+"。查看详情不会报名；用start自愿开始。");return out;}
        var viewChapter=presentedChapter(chapter);
        var progress=RpgStoryRules.evaluate(chapter,facts(p,chapter));
        int chapterIndex=0;for(int i=0;i<campaign.size();i++)if(campaign.get(i).id().equals(chapter.id())){chapterIndex=i+1;break;}
        out.addProperty("chapter",chapter.id());out.addProperty("chapterTitle",viewChapter.title());
        if(chapterIndex>0)out.addProperty("chapterIndex",chapterIndex);
        if(!viewChapter.prologue().isEmpty())out.addProperty("prologue",viewChapter.prologue());
        out.addProperty("acceptedRevision",ledger.getInt(base(p)+".active.revision"));out.addProperty("acceptedAt",ledger.getLong(base(p)+".active.started-at"));out.addProperty("verifiedSteps",ledger.getInt(base(p)+".active.cursor"));out.addProperty("eligibleSteps",progress.completed());out.addProperty("totalSteps",progress.total());out.addProperty("status",progress.ready()?"verification_pending":"active");
        var current=progress.ready()?null:presentedStage(chapter,chapter.stages().get(progress.completed()));
        var contract=current!=null&&current.kind()==RpgStoryRules.Kind.CONTRACT?contractGuidance(p,current):null;
        var stageChecklist=new JsonArray();
        for(int i=0;i<chapter.stages().size();i++){
            var rawSt=chapter.stages().get(i);var viewSt=presentedStage(chapter,rawSt);
            var sj=new JsonObject();
            sj.addProperty("id",viewSt.id());sj.addProperty("title",viewSt.title());
            sj.addProperty("kind",rawSt.kind().name().toLowerCase(Locale.ROOT));
            sj.addProperty("done",i<progress.completed());
            sj.addProperty("current",!progress.ready()&&i==progress.completed());
            String command=viewSt.nextCommand();
            if(rawSt.kind()==RpgStoryRules.Kind.CONTRACT){
                sj.addProperty("contractId",rawSt.reference());
                command=i==progress.completed()&&contract!=null?contract.nextCommand():"/mycli tasks info "+rawSt.reference();
            }
            sj.addProperty("nextCommand",command);
            stageChecklist.add(sj);
        }
        out.add("stages",stageChecklist);
        if(!progress.ready()){
            var stage=chapter.stages().get(progress.completed());
            var view=presentedStage(chapter,stage);
            out.addProperty("stage",view.id());out.addProperty("stageTitle",view.title());
            String advice=view.description();
            String nextCmd=view.nextCommand();
            int cur=-1,req=-1;
            if(stage.kind()==RpgStoryRules.Kind.KILL_HOSTILE){
                req=Integer.parseInt(stage.reference());
                cur=Math.min(req,ledger.getInt(base(p)+".stats.hostile-kills",0));
                advice+="（当前进度："+cur+"/"+req+"）";
            }else if(stage.kind()==RpgStoryRules.Kind.TRIAL_FLOOR){
                req=Integer.parseInt(stage.reference());
                cur=Math.min(req,highestTrialFloor(p));
            }else if(stage.kind()==RpgStoryRules.Kind.COMBAT_LEVEL){
                req=Integer.parseInt(stage.reference());
                var c=plugin.combatRpg();
                cur=Math.min(req,c==null?1:c.level(p));
            }else if(stage.kind()==RpgStoryRules.Kind.CONTRACT){
                out.addProperty("contractId",stage.reference());
                out.addProperty("contractState",contract.state());
                nextCmd=contract.nextCommand();
                if(!contract.reason().isEmpty()){
                    out.addProperty("blockedReason",contract.reason());
                    advice=contractAdvice(contract);
                    if(contract.state().equals("blocked_by_other"))
                        out.addProperty("blockingCommission",plugin.guild().activeId(p));
                }
            }
            if(cur>=0){out.addProperty("progressCurrent",cur);out.addProperty("progressTarget",req);}
            if("tm_field_camp_report".equals(stage.reference())&&contract!=null&&contract.inProgress())out.addProperty("travelCommand","/mycli guild travel illager_camp");
            else if(stage.kind()==RpgStoryRules.Kind.SITE_CLEAR)out.addProperty("travelCommand","/mycli dungeon travel "+stage.reference());
            else if(stage.kind()==RpgStoryRules.Kind.VISIT_AREA&&nextCmd.startsWith("/mycli goto "))out.addProperty("travelCommand",nextCmd);
            var missing=new JsonArray();missing.add(view.title());out.add("missingConditions",missing);
            if(Set.of(RpgStoryRules.Kind.TALK,RpgStoryRules.Kind.TALK_OR_GRADUATE).contains(stage.kind())){
                var target=npcs.view(stage.reference());
                if(target!=null){
                    var step=contact(p,stage.reference(),view.nextCommand(),out,target);
                    advice=step.action();
                    nextCmd=step.command();
                    stageChecklist.get(progress.completed()).getAsJsonObject().addProperty("nextCommand",nextCmd);
                }
            }else if(stage.kind()==RpgStoryRules.Kind.VISIT_AREA&&"arrive_village".equals(stage.id())){
                var area=RpgStoryRules.parseArea(stage.reference());
                var dest=new JsonObject();
                dest.addProperty("world",area.world());dest.addProperty("x",area.x());dest.addProperty("y",area.y());
                var world=Bukkit.getWorld(area.world());
                if(world!=null)dest.addProperty("worldKey",world.getKey().toString());
                dest.addProperty("z",area.z());dest.addProperty("radius",area.radius());
                dest.addProperty("name","千灯主城广场");dest.addProperty("kind","visit_area");
                out.add("destination",dest);
                var at=p.getLocation();
                if(area.contains(p.getWorld().getName(),at.getX(),at.getY(),at.getZ())){
                    out.add("target",dest.deepCopy());
                    out.remove("travelCommand");
                    advice="已在主城范围内，等主线确认抵达即可。";
                    nextCmd="/mycli world story status";
                }else if(villageRide(p,stage)){
                    var stop=npcs.view(StoryContact.CAMP_ID);
                    nextCmd=StoryContact.talk(StoryContact.CAMP_ID,null)+" village";
                    advice="和灯芽交谈选择「千灯主城怎么去？」或在主线页坐免费马车。到达主城广场后登记。";
                    new StoryContact.Step("in_range",advice,nextCmd,nextCmd).describe(out,stop);
                    out.addProperty("travelCommand",nextCmd);
                }else{
                    out.add("target",dest.deepCopy());
                    advice="前往千灯主城广场。主线菜单提供免费马车，公共传送点另需 6 魔力。";
                }
                out.addProperty("nextAction",advice);
                stageChecklist.get(progress.completed()).getAsJsonObject().addProperty("nextCommand",nextCmd);
            }else if(view.target()!=null&&(contract==null||contractNavigationAllowed(view,contract))){
                var t=new JsonObject();
                t.addProperty("name",view.target().label().isEmpty()?view.title():view.target().label());
                t.addProperty("world",view.target().world());
                t.addProperty("x",view.target().x());t.addProperty("y",view.target().y());t.addProperty("z",view.target().z());
                t.addProperty("kind",stage.kind().name().toLowerCase(Locale.ROOT));
                if(stage.kind()==RpgStoryRules.Kind.VISIT_AREA)t.addProperty("radius",RpgStoryRules.parseArea(stage.reference()).radius());
                out.add("target",t);
            }else if(stage.kind()==RpgStoryRules.Kind.VISIT_AREA){
                var area=RpgStoryRules.parseArea(stage.reference());
                var t=new JsonObject();
                t.addProperty("name",view.title());t.addProperty("world",area.world());
                t.addProperty("x",area.x());t.addProperty("y",area.y());t.addProperty("z",area.z());
                t.addProperty("radius",area.radius());t.addProperty("kind","visit_area");
                out.add("target",t);
            }
            out.addProperty("advice",advice);out.addProperty("nextCommand",nextCmd);
        }
        else{out.addProperty("advice","真实条件已齐，正在保存章节回执；保存失败不会宣布完成。");out.addProperty("nextCommand","/mycli world story status");}
        // Point to the current commission; never replace it with a suggested side quest.
        String activeTask=plugin.guild().activeId(p);
        if(!activeTask.isEmpty()){out.addProperty("activeCommission",activeTask);out.addProperty("commissionCommand",plugin.nativeRpgSelected()?"/mycli guild status":"/mycli tasks status");}return out;
    }
    JsonObject journalTree(Player p) {
        var chapters = campaignChapters();
        try {
            return journalTree(chapters, presentedActiveChapter(p), state(p), eligible(p));
        } catch (IllegalStateException unreadable) {
            var snapshot = new JsonObject();
            snapshot.addProperty("title", content.title);
            snapshot.addProperty("enabled", content.enabled);
            snapshot.addProperty("tracking", ledger.getBoolean(base(p) + ".tracking", false));
            snapshot.addProperty("status", "unavailable");
            snapshot.addProperty("blockedReason", "story_state_unavailable");
            return journalTree(chapters, null, snapshot, false);
        }
    }

    static JsonObject journalTree(List<RpgStoryRules.Chapter> chapters, RpgStoryRules.Chapter active,
                                  JsonObject snapshot, boolean eligible) {
        String statusCommand = "/mycli world story status";
        String activeId = active == null ? "" : active.id();
        boolean mainlineEnrolled = active != null && activeId.startsWith("act");
        boolean tracking = flag(snapshot, "tracking");
        boolean available = flag(snapshot, "enabled") && !string(snapshot, "status", "").equals("unavailable");
        var completed = new HashSet<String>();
        if (snapshot.has("completedChapters")) for (var item : snapshot.getAsJsonArray("completedChapters"))
            completed.add(item.getAsString());
        var rewards = new HashMap<String, JsonObject>();
        if (snapshot.has("chapterRewards")) for (var value : snapshot.getAsJsonArray("chapterRewards")) {
            var reward = value.getAsJsonObject();
            rewards.put(string(reward, "chapter", ""), reward);
        }

        var ordered = new ArrayList<>(chapters);
        boolean frozenOnly = mainlineEnrolled && ordered.stream().noneMatch(chapter -> chapter.id().equals(activeId));
        if (frozenOnly) ordered.add(active);
        var nodes = new JsonArray();
        JsonObject openChapter = null;
        String firstStart = "";
        for (var chapter : ordered) {
            String id = chapter.id();
            boolean enrolled = id.equals(activeId);
            boolean done = completed.contains(id);
            boolean unlocked = completed.containsAll(chapter.requires());
            String nodeState = done ? "complete" : !available ? "unavailable" : enrolled
                    ? string(snapshot, "status", "active") : !unlocked ? "locked" : active != null ? "blocked" : "available";
            var node = journalNode(id, enrolled ? active.title() : chapter.title(), "chapter", "mainline", chapter.requires(), nodeState);
            node.addProperty("sourceId", id);
            node.addProperty("enrolled", enrolled);
            node.addProperty("tracking", enrolled && tracking);
            node.addProperty("detailsCommand", enrolled && frozenOnly ? statusCommand : "/mycli world story info " + id);
            if (done && rewards.containsKey(id)) {
                var reward = rewards.get(id);
                copyJournalFields(reward, node, "rewardState", "completedAt", "rewardReceiptId", "queuedAt");
            }
            if (enrolled && available) {
                openChapter = node;
                node.addProperty("nextCommand", string(snapshot, "nextCommand", statusCommand));
                copyJournalFields(snapshot, node, "acceptedAt", "acceptedRevision", "verifiedSteps", "eligibleSteps", "totalSteps",
                        "blockedReason", "contractState");
            } else if (eligible && nodeState.equals("available")) {
                String start = "/mycli world story start " + id;
                node.addProperty("nextCommand", start);
                if (firstStart.isEmpty()) firstStart = start;
            }
            nodes.add(node);
            if (enrolled && available) journalStages(nodes, id, tracking, snapshot);
        }

        int done = (int) chapters.stream().filter(chapter -> completed.contains(chapter.id())).count();
        String rootState = !available ? "unavailable" : openChapter != null ? string(openChapter, "state", "active")
                : !chapters.isEmpty() && done == chapters.size() ? "complete"
                : active != null || firstStart.isEmpty() ? "blocked" : "available";
        var out = journalNode("mainline", string(snapshot, "title", "剧情主线"), "mainline", "", List.of(), rootState);
        out.addProperty("schemaVersion", 1);
        out.addProperty("sourceSystem", "story");
        out.addProperty("scope", "self");
        out.addProperty("readOnly", true);
        out.addProperty("available", available);
        out.addProperty("sourceState", string(snapshot, "status", "unavailable"));
        copyJournalFields(snapshot, out, "blockedReason");
        out.addProperty("tracking", tracking);
        out.addProperty("enrolled", mainlineEnrolled);
        out.addProperty("progress", done);
        out.addProperty("target", chapters.size());
        out.addProperty("detailsCommand", statusCommand);
        if (mainlineEnrolled) out.addProperty("activeChapterId", activeId);
        else if (active != null) out.addProperty("blockingStoryChapter", activeId);
        String next = openChapter != null ? string(openChapter, "nextCommand", statusCommand)
                : firstStart.isEmpty() ? statusCommand : firstStart;
        out.addProperty("nextCommand", next);
        out.add("nodes", nodes);
        return out;
    }

    private static void journalStages(JsonArray nodes, String chapterId, boolean tracking, JsonObject snapshot) {
        if (!snapshot.has("stages")) return;
        var checklist = snapshot.getAsJsonArray("stages");
        int verified = snapshot.has("verifiedSteps") ? snapshot.get("verifiedSteps").getAsInt() : 0;
        String previous = "";
        for (int index = 0; index < checklist.size(); index++) {
            var proof = checklist.get(index).getAsJsonObject();
            String sourceId = string(proof, "id", "");
            if (sourceId.isEmpty()) continue;
            String id = chapterId + ":" + sourceId;
            boolean current = flag(proof, "current");
            boolean satisfied = flag(proof, "done");
            String state = index < verified ? "complete" : satisfied ? "verification_pending"
                    : !current ? "locked" : snapshot.has("blockedReason") ? "blocked" : "active";
            var node = journalNode(id, string(proof, "title", sourceId), "stage", chapterId,
                    previous.isEmpty() ? List.of() : List.of(previous), state);
            node.addProperty("sourceId", sourceId);
            node.addProperty("objectiveKind", string(proof, "kind", ""));
            node.addProperty("enrolled", true);
            node.addProperty("tracking", tracking && current);
            node.addProperty("current", current);
            node.addProperty("verified", index < verified);
            node.addProperty("eligible", satisfied);
            node.addProperty("detailsCommand", "/mycli world story status");
            copyJournalFields(proof, node, "contractId");
            if (current) {
                node.addProperty("nextCommand", string(snapshot, "nextCommand", "/mycli world story status"));
                copyJournalFields(snapshot, node, "progressCurrent", "progressTarget", "blockedReason", "contractState", "acceptedAt",
                        "nextAction", "contactState", "interactionCommand", "travelCommand");
                if(snapshot.has("contactState")||snapshot.has("destination"))
                    copyJournalFields(snapshot,node,"target","destination");
                if (snapshot.has("progressCurrent")) node.add("progress", snapshot.get("progressCurrent").deepCopy());
                if (snapshot.has("progressTarget")) node.add("target", snapshot.get("progressTarget").deepCopy());
                if (snapshot.has("contractState")) node.add("sourceState", snapshot.get("contractState").deepCopy());
            }
            nodes.add(node);
            previous = id;
        }
    }

    private static JsonObject journalNode(String id, String title, String kind, String parentId,
                                          List<String> prerequisites, String state) {
        var node = new JsonObject();
        node.addProperty("id", id);
        node.addProperty("title", title);
        node.addProperty("kind", kind);
        if (!parentId.isEmpty()) node.addProperty("parentId", parentId);
        var requires = new JsonArray();
        prerequisites.forEach(requires::add);
        node.add("requires", requires);
        node.addProperty("state", state);
        return node;
    }

    private static void copyJournalFields(JsonObject source, JsonObject target, String... fields) {
        for (String field : fields) if (source.has(field)) target.add(field, source.get(field).deepCopy());
    }

    void command(Player p,String[] raw){boolean json=Arrays.asList(raw).contains("--json");
        try{var words=new ArrayList<String>();int page=1;boolean pageSet=false;for(int i=2;i<raw.length;i++){String word=raw[i];if(word.equals("--json"))continue;if(word.equals("--page")){if(pageSet||i+1==raw.length||!raw[i+1].matches("[1-9][0-9]{0,4}"))throw new IllegalArgumentException("页码用 --page 正整数");page=Integer.parseInt(raw[++i]);pageSet=true;continue;}if(word.startsWith("--"))throw new IllegalArgumentException("未知参数："+word);words.add(word);}if(page<1)throw new IllegalArgumentException("页码必须大于零");
            String action=words.isEmpty()?"status":words.removeFirst().toLowerCase(Locale.ROOT);if(pageSet&&!action.equals("list"))throw new IllegalArgumentException("该动作不使用页码");if(action.equals("menu")&&Arrays.asList(raw).contains("--json"))throw new IllegalArgumentException("menu打开原版界面，不提供--json；使用 /mycli world story menu。");
            switch(action){
                case "status"->{require(words,0,0);emit(p,"status",state(p),true,json);}
                case "list"->{require(words,0,1);listing(p,words.isEmpty()?"chapter":words.getFirst(),page);}
                case "info"->{require(words,1,1);info(p,words.getFirst(),json);}
                case "start"->{require(words,0,1);start(p,words.isEmpty()?"":words.getFirst(),json);}
                case "cancel"->{require(words,0,0);writeAllowed(p);if(!commit(y->{y.set(base(p)+".active",null);y.set(base(p)+".opted-out",true);}))throw new IllegalStateException("章节取消未保存；请先查询，勿重复操作。");removeBar(p.getUniqueId());emit(p,"cancel",state(p),false,json);}
                case "choose"->{require(words,1,1);choose(p,words.getFirst(),json);}
                case "track"->{require(words,0,1);writeAllowed(p);String value=words.isEmpty()?"on":words.getFirst();if(!Set.of("on","off").contains(value))throw new IllegalArgumentException("track on|off");if(!commit(y->y.set(base(p)+".tracking",value.equals("on"))))throw new IllegalStateException("追踪设置未保存");if(value.equals("off"))removeBar(p.getUniqueId());emit(p,"track",state(p),false,json);}
                case "talk"->{require(words,1,2);talk(p,words.getFirst(),words.size()==2?words.get(1):"greeting",json);}
                case "menu"->{require(words,0,1);if(words.isEmpty())journalMenu(p);else npcMenu(p,words.getFirst());}
                default->throw new IllegalArgumentException("world story status|list [chapter|npc|side]|info <ID>|start [章节]|choose <路线>|talk <NPC> [话题]|track on|off|cancel|menu");
            }
        }catch(IllegalArgumentException|IllegalStateException invalid){plugin.communication().error(p,"STORY_ACTION_DENIED",invalid.getMessage(),false,"/mycli world story status");}}
    private static void require(List<String> words,int min,int max){if(words.size()<min||words.size()>max)throw new IllegalArgumentException("参数数量不对；/mycli world story --help 查看用法。");}
    private void writeAllowed(Player p){if(!content.enabled)throw new IllegalStateException("剧情暂未开放；现有公会、技能与委托仍可使用。");if(!eligible(p))throw new IllegalStateException("请在已登录、生存或冒险角色的连接上进行剧情；观战连接可以查询。");}
    private void emit(Player p,String type,JsonObject out,boolean readOnly,boolean json){out.addProperty("schemaVersion",1);out.addProperty("type",type);out.addProperty("scope","self");out.addProperty("playerUuid",p.getUniqueId().toString());out.addProperty("readOnly",readOnly);plugin.communication().stamp(p,out);
        if(!json){
            String stepTag=out.has("eligibleSteps")&&out.has("totalSteps")?" §7("+out.get("eligibleSteps").getAsInt()+"/"+out.get("totalSteps").getAsInt()+")":"";
            p.sendMessage("§6【"+content.title+"】§e"+string(out,"chapterTitle",string(out,"title","旅途手记"))+stepTag);
            if((type.equals("status")||type.equals("start"))&&out.has("stages")&&out.get("stages").isJsonArray()){
                var sb=new StringBuilder("§7步骤：");
                for(var el:out.getAsJsonArray("stages")){
                    var sj=el.getAsJsonObject();
                    boolean d=flag(sj,"done"),cur=flag(sj,"current");
                    sb.append(d?"§a✓":cur?"§e➤":"§8○").append(string(sj,"title","")).append(" ");
                }
                p.sendMessage(sb.toString().stripTrailing());
            }
            if(out.has("advice"))p.sendMessage("§f"+out.get("advice").getAsString());
            if(out.has("blockingCommission"))p.sendMessage("§c阻挡委托：§f"+out.get("blockingCommission").getAsString()+" §7（先交付或 /mycli guild abandon）");
            JsonObject target=out.has("target")&&out.get("target").isJsonObject()?out.getAsJsonObject("target"):out;
            if(target.has("world")&&target.has("x")&&target.has("y")&&target.has("z")){
                String coord=target.get("world").getAsString()+" ("+target.get("x").getAsInt()+", "+target.get("y").getAsInt()+", "+target.get("z").getAsInt()+")";
                if(target.has("talkRange"))p.sendMessage("§7"+string(target,"name","目标")+"："+coord+"，"+(flag(target,"nearby")?"已在交谈范围。":flag(target,"loaded")||npcs.retired()?"走到8格内交谈。":"登记位置，走近后重查，请保留地面。"));
                else p.sendMessage("§7"+string(target,"name","目标")+"："+coord);
            }
            if(out.has("travelCommand")&&!string(out,"travelCommand","").equals(string(out,"nextCommand","")))
                p.sendMessage("§b快速前往 §f"+out.get("travelCommand").getAsString());
            if(out.has("nextCommand")&&!out.has("contactState"))p.sendMessage("§e下一步 "+out.get("nextCommand").getAsString());
        }else p.sendMessage("MC_STORY "+out);}
    private void announceChapterStart(Player p,RpgStoryRules.Chapter raw,boolean human){
        var c=presentedChapter(raw);if(c==null)return;
        if(human){
            p.playSound(p.getLocation(),Sound.BLOCK_NOTE_BLOCK_CHIME,0.85f,1.15f);
            p.sendTitle("§6✦ "+c.title(),"§f新篇章开启",10,50,15);
            p.sendMessage("§6§m━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━");
            p.sendMessage("§6✦ 【"+c.title()+"】");
            if(!c.prologue().isEmpty())p.sendMessage("§f§o「"+c.prologue()+"」");
            else p.sendMessage("§f"+c.introduction());
            var s=currentStage(p);
            if(s!=null)p.sendMessage("§e➤ 当前目标：§f"+s.title()+" §7("+humanDescription(s.description())+")");
            p.sendMessage("§6§m━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━");
        }
    }
    private void start(Player p,String id,boolean json){writeAllowed(p);var current=active(p);if(current!=null){if(!id.isEmpty()&&!current.id().equals(id))throw new IllegalStateException("当前章节仍在进行，先继续或取消剧情追踪；不会放弃你的公会委托。");emit(p,"start",state(p),false,json);return;}
        var chosen=id.isEmpty()?next(p):content.chapter(id);if(chosen==null)throw new IllegalArgumentException("暂无该章节，先 story list 查目录。");if(completed(p,chosen.id())){emit(p,"start",state(p),false,json);return;}if(chosen.requires().stream().anyMatch(prior->!completed(p,prior)))throw new IllegalStateException("先完成前置章节："+String.join("、",chosen.requires()));
        long now=System.currentTimeMillis();if(!commit(y->{String b=base(p)+".active.";y.set(b+"definition",RpgStoryContent.freeze(chosen));y.set(b+"revision",content.revision);y.set(b+"started-at",now);y.set(b+"cursor",0);y.set(base(p)+".tracking",true);y.set(base(p)+".opted-out",false);} ))throw new IllegalStateException("章节报名未保存；原任务保持，请查询后再决定。");if(plugin.worldLife()!=null)plugin.worldLife().ensureGuideStarted(p);refresh(p,false);updateBar(p);
        if(!json&&plugin.isHumanPlayer(p))announceChapterStart(p,chosen,true);
        else emit(p,"start",state(p),false,json);}
    private void choose(Player p,String route,boolean json){writeAllowed(p);if(!RpgStoryRules.ROUTES.contains(route))throw new IllegalArgumentException("路线为combat/crafting/exploration/supply/engineering/life；这是旅途偏好，不代选职业或接单。");if(!commit(y->y.set(base(p)+".route",route)))throw new IllegalStateException("路线偏好未保存");refresh(p,false);var out=state(p);out.addProperty("nextCommand","/mycli tasks list "+route);out.addProperty("advice","已记下你的旅途偏好。当前委托继续保留；先看实际条件，再自行接单。");emit(p,"choose",out,false,json);}
    private void info(Player p,String id,boolean json){var chapter=content.chapter(id);if(chapter!=null){var current=active(p);if(current!=null&&current.id().equals(id))chapter=presentedChapter(current);
            var rows=new ArrayList<JsonObject>();for(var s:chapter.stages()){var j=new JsonObject();j.addProperty("id",s.id());j.addProperty("title",s.title());j.addProperty("description",s.description());j.addProperty("nextCommand",s.kind()==RpgStoryRules.Kind.CONTRACT?"/mycli tasks info "+s.reference():s.nextCommand());rows.add(j);}plugin.communication().list(p,"story_chapter","/mycli world story info "+id,rows,1);return;}
        var npc=content.npc(id);if(npc!=null){var out=npcs.view(id);out.addProperty("greeting",npc.greeting());var topics=new JsonArray();for(var t:npc.topics()){var j=new JsonObject();j.addProperty("id",t.id());j.addProperty("title",t.title());j.addProperty("nextCommand","/mycli world story talk "+id+" "+t.id());topics.add(j);}out.add("topics",topics);out.addProperty("advice","走到人物8格内交谈或右键向导；查询人物资料不会记入剧情。");emit(p,"npc",out,true,json);return;}
        var side=content.side(id);if(side!=null){var out=new JsonObject();out.addProperty("title",side.title());out.addProperty("advice",side.introduction());out.addProperty("available",sideAvailable(p,side));out.addProperty("completed",sideDone(p,side));out.addProperty("npc",side.npc());var contracts=new JsonArray();for(String task:side.contracts())contracts.add(task);out.add("contracts",contracts);out.addProperty("nextCommand","/mycli tasks info "+side.contracts().getFirst());emit(p,"side",out,true,json);return;}throw new IllegalArgumentException("未知剧情、人物或支线ID；先 story list。");}
    private void listing(Player p,String kind,int page){if(kind.equals("ranking")){if(plugin.combatRpg()==null)throw new IllegalStateException("战斗成长不可用");plugin.combatRpg().rankings(p);return;}var rows=new ArrayList<JsonObject>();switch(kind){case "chapter"->{for(var c:content.chapters){var j=new JsonObject();j.addProperty("id",c.id());j.addProperty("title",c.title());j.addProperty("completed",completed(p,c.id()));j.addProperty("available",c.requires().stream().allMatch(id->completed(p,id)));j.addProperty("nextCommand","/mycli world story info "+c.id());rows.add(j);}}
            case "npc"->{for(var n:content.npcs)rows.add(npcs.view(n.id()));}
            case "side"->{for(var s:content.sides){var j=new JsonObject();j.addProperty("id",s.id());j.addProperty("title",s.title());j.addProperty("npc",s.npc());j.addProperty("available",sideAvailable(p,s));j.addProperty("completed",sideDone(p,s));j.addProperty("nextCommand","/mycli world story info "+s.id());rows.add(j);}}
            default->throw new IllegalArgumentException("list chapter|npc|side|ranking");}plugin.communication().list(p,"story_"+kind,"/mycli world story list "+kind+" --page "+page,rows,page);}
    private boolean talk(Player p,String id,String topic,boolean json){writeAllowed(p);var npc=content.npc(id);if(npc==null)throw new IllegalArgumentException("人物ID不存在，先 story list npc。");if(!npcs.nearby(p,id))throw new IllegalStateException(npcs.retired()
            ?"请先走到「"+npc.name()+"」的剧情地点8格内；story info "+id+" 可查坐标。"
            :"请先走到「"+npc.name()+"」8格内；story info "+id+" 查询实际或登记位置，不会远程代替交谈。");
        RpgStoryContent.Topic chosen=topic.equals("greeting")?null:npc.topics().stream().filter(t->t.id().equals(topic)).findFirst().orElseThrow(()->new IllegalArgumentException("话题不存在，先 story info "+id));
        refresh(p,false);var chapter=active(p);RpgStoryRules.Stage talking=null;if(chapter!=null){var progress=RpgStoryRules.evaluate(chapter,facts(p,chapter));if(!progress.ready()){var s=chapter.stages().get(progress.completed());if(Set.of(RpgStoryRules.Kind.TALK,RpgStoryRules.Kind.TALK_OR_GRADUATE).contains(s.kind())&&s.reference().equals(id))talking=s;}}
        var proof=talking;if(proof!=null&&!commit(y->y.set(base(p)+".active.talks."+proof.id(),true)))throw new IllegalStateException("对话已经发生，但剧情记录未保存；请先查status，不宣布完成。");
        if(id.equals("dengya"))plugin.claimStarterKit(p,true);
        String text=chosen==null?npc.greeting():chosen.text();String next="/mycli world story status";
        boolean traveled=false;
        if(chosen!=null){switch(chosen.action()){
            case "route"->{choose(p,chosen.target(),json);next="/mycli tasks list "+chosen.target();}
            case "progress"->{var g=plugin.guild().progressState(p);if(g.has("advice"))text+=" "+g.get("advice").getAsString();next=string(g,"nextCommand","/mycli world story status");}
            case "rules"->next="/mycli rules";case "supplies"->next="/mycli guild shared";case "backpack"->next="/minepacks:backpack open";case "rewards"->next="/mycli arena stash pages";
            case "skills"->next="/mycli skills list common";case "guide"->next="/mycli world guide start";case "tasks"->next="/mycli tasks info "+chosen.target();case "photo"->next="/mycli photo menu";case "encounter"->next="/mycli dungeon info "+chosen.target();case "carriage"->{traveled=plugin.expressTravelToVillage(p);next="/mycli world story status";}default->{}
        }}
        refresh(p,false);var out=new JsonObject();out.addProperty("npc",id);out.addProperty("name",npc.name());out.addProperty("topic",topic);out.addProperty("advice",text);out.addProperty("nextCommand",next);out.addProperty("source",npcs.retired()?"story_site_note":"authored_dialogue_and_live_server_state");
        p.sendMessage("§6["+npc.name()+(npcs.retired()?"的留言":"")+"] §f"+text);var body=npcs.entity(id);if(body!=null)plugin.npcSpeech("story-npcs",body,p,text);
        if(json)emit(p,"dialogue",out,false,true);else p.sendMessage("§e下一步 "+next);
        return !traveled;
    }
    private void refresh(Player p,boolean announce){var chapter=active(p);if(chapter==null||!eligible(p))return;var result=RpgStoryRules.evaluate(chapter,facts(p,chapter));int before=ledger.getInt(base(p)+".active.cursor");if(result.completed()<=before)return;
        var viewChapter=presentedChapter(chapter);
        if(!commit(y->{
            y.set(base(p)+".active.cursor",result.completed());
            if(result.ready()){
                String history=base(p)+".completed."+chapter.id();
                y.set(history+".at",System.currentTimeMillis());
                y.set(history+".definition",RpgStoryContent.freeze(chapter));
                y.set(history+".accepted-revision",y.getInt(base(p)+".active.revision"));
                y.set(history+".reward-intent",viewChapter.rewards().stream()
                        .map(item->item.material()+"="+item.amount()).toList());
                y.set(base(p)+".last-completed",chapter.id());
                y.set(base(p)+".active",null);
            }
        }))return;
        boolean human=plugin.isHumanPlayer(p);
        if(result.ready()){
            var reward=chapterReward(p,chapter.id(),true);
            String rewardSummary=reward.state().equals("queued")?formatRewards(viewChapter.rewards()):"";
            if(human){
                p.playSound(p.getLocation(),Sound.UI_TOAST_CHALLENGE_COMPLETE,0.85f,1.05f);
                p.sendTitle("§6✦ 篇章通关", "§e"+viewChapter.title(), 10, 60, 15);
                p.sendMessage("§6§m━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━");
                p.sendMessage("§6✦ 【篇章通关】§e"+viewChapter.title());
                if(!viewChapter.epilogue().isEmpty())p.sendMessage("§f§o「"+viewChapter.epilogue()+"」");
                if(!rewardSummary.isEmpty())p.sendMessage("§a✦ 通关奖励已送至个人奖励箱：§f"+rewardSummary);
                else if(!viewChapter.rewards().isEmpty())p.sendMessage("§e通关已记录，奖励入箱待确认。");
                p.sendMessage("§6§m━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━");
                var following=nextCampaignChapter(p);
                if(following!=null){
                    Bukkit.getScheduler().runTaskLater(plugin,()->{
                        if(p.isOnline()&&eligible(p)&&plugin.isHumanPlayer(p)&&active(p)==null){
                            ensureAutoEnrolled(p);
                            var nowAct=active(p);
                            if(nowAct!=null)announceChapterStart(p,nowAct,true);
                        }
                    },65L);
                }else if(viewChapter.id().startsWith("act")){
                    Bukkit.getScheduler().runTaskLater(plugin,()->{
                        if(p.isOnline()&&eligible(p)){
                            p.playSound(p.getLocation(),Sound.ENTITY_PLAYER_LEVELUP,0.85f,1.1f);
                            p.sendMessage("§6✦ 【千灯纪传奇】§e你已通关全部六章主线战役！打开罗盘可继续四条连载支线、翠藤祭坛「治愈之环」与百层试炼。");
                        }
                    },65L);
                }
            }else if(announce){
                var out=state(p);var nextChap=next(p);
                String ep=viewChapter.epilogue().isEmpty()?"":"「"+viewChapter.epilogue()+"」 ";
                out.addProperty("advice","章节「"+viewChapter.title()+"」已完成！"+ep+(rewardSummary.isEmpty()?(viewChapter.rewards().isEmpty()?"":"奖励入箱待确认。 "):"个人奖励箱已收录："+rewardSummary+"。 ")+(nextChap!=null?"下一章："+nextChap.title()+"，可用 "+string(out,"nextCommand","/mycli world story status")+" 继续。":"全部主线已通关，可继续居民支线与高阶遗迹。"));
                emit(p,"progress",out,false,false);
            }
        }else{
            var stage=presentedStage(chapter,chapter.stages().get(result.completed()));
            if(human){
                p.playSound(p.getLocation(),Sound.ENTITY_EXPERIENCE_ORB_PICKUP,0.8f,1.2f);
                p.sendActionBar(net.kyori.adventure.text.Component.text("§a✓ 阶段达成 ("+result.completed()+"/"+result.total()+") → §e下一步："+stage.title()));
                p.sendMessage("§a[主线推进 · "+result.completed()+"/"+result.total()+"] §f新目标：§e"+stage.title()+" §7("+humanDescription(stage.description())+")");
            }else if(announce){
                var out=state(p);out.addProperty("advice","阶段达成 ("+result.completed()+"/"+result.total()+")，新目标："+string(out,"stageTitle","查看手记"));emit(p,"progress",out,false,false);
            }
        }
    }
    private static String rewardItemName(Material m){
        return switch(m){
            case EMERALD -> "绿宝石";
            case COOKED_BEEF -> "熟牛排";
            case EXPERIENCE_BOTTLE -> "附魔之瓶";
            case IRON_INGOT -> "铁锭";
            case GOLDEN_APPLE -> "金苹果";
            case DIAMOND -> "钻石";
            case ENCHANTED_GOLDEN_APPLE -> "附魔金苹果";
            case NETHERITE_SCRAP -> "下界合金碎片";
            default -> m.name().toLowerCase(Locale.ROOT);
        };
    }
    private static String formatRewards(List<RpgStoryRules.RewardItem> rewards){
        var names=new ArrayList<String>();
        for(var r:rewards){
            Material m=Material.matchMaterial(r.material());
            names.add((m!=null?rewardItemName(m):r.material())+"×"+r.amount());
        }
        return String.join("、",names);
    }
    private StoryRewardDelivery.Receipt chapterReward(Player player, String chapter, boolean settle) {
        String path=base(player)+".completed."+chapter+".reward-intent";
        if(!ledger.contains(path))return new StoryRewardDelivery.Receipt("legacy_unknown");
        List<?> recorded=ledger.getList(path);
        if(recorded==null||recorded.size()>1024)return new StoryRewardDelivery.Receipt("invalid_intent");
        var intent=new ArrayList<String>(recorded.size());
        for(Object raw:recorded){
            if(!(raw instanceof String entry)||!entry.matches("[A-Z0-9_]{2,48}=(?:[1-9]|[1-5][0-9]|6[0-4])"))
                return new StoryRewardDelivery.Receipt("invalid_intent");
            Material material=Material.matchMaterial(entry.substring(0,entry.indexOf('=')));
            if(material==null||material.isAir()||!material.isItem())return new StoryRewardDelivery.Receipt("invalid_intent");
            intent.add(entry);
        }
        if(intent.isEmpty())return new StoryRewardDelivery.Receipt("not_configured");
        if(plugin.dungeon()==null)return new StoryRewardDelivery.Receipt("pending");
        UUID owner=player.getUniqueId();
        return settle?plugin.dungeon().queueStoryRewards(owner,chapter,intent)
                :plugin.dungeon().storyRewardStatus(owner,chapter,intent);
    }
    private JsonArray chapterRewards(Player player) {
        var out=new JsonArray();
        var done=ledger.getConfigurationSection(base(player)+".completed");
        if(done==null)return out;
        for(String chapter:done.getKeys(false)){
            if(!chapter.matches("[a-z][a-z0-9_]{1,47}"))continue;
            var receipt=chapterReward(player,chapter,false);
            var row=new JsonObject();
            row.addProperty("chapter",chapter);
            row.addProperty("completedAt",done.getLong(chapter+".at"));
            row.addProperty("rewardState",receipt.state());
            if(!Set.of("legacy_unknown","not_configured","invalid_intent").contains(receipt.state()))
                row.addProperty("rewardReceiptId","story_reward:"+chapter);
            if(receipt.queuedAt()>0){
                row.addProperty("queuedAt",receipt.queuedAt());
                row.addProperty("nextCommand","/mycli arena stash pages");
            }
            out.add(row);
        }
        return out;
    }
    private void recoverChapterReward(Player player) {
        var done=ledger.getConfigurationSection(base(player)+".completed");
        if(done==null)return;
        for(String chapter:done.getKeys(false)){
            if(!chapter.matches("[a-z][a-z0-9_]{1,47}")||!chapterReward(player,chapter,false).state().equals("pending"))continue;
            chapterReward(player,chapter,true);
            return;
        }
    }
    private static boolean isHostileTarget(Entity entity){
        return entity instanceof Enemy || entity instanceof Monster
                || entity.getScoreboardTags().contains("afu_dungeon_mob")
                || entity.getScoreboardTags().contains("qd_site_mob");
    }
    private Player resolveAttacker(Entity damager){
        if(damager==null)return null;
        if(damager instanceof Player p)return p;
        if(damager instanceof Projectile proj&&proj.getShooter() instanceof Entity shooter){
            if(shooter instanceof Player p)return p;
            Player fromShooter=resolveCompanionOwner(shooter);
            if(fromShooter!=null)return fromShooter;
        }
        return resolveCompanionOwner(damager);
    }
    private Player resolveCompanionOwner(Entity entity){
        if(entity instanceof Tameable tame&&tame.getOwner() instanceof Player owner)return owner;
        if(entity instanceof AreaEffectCloud cloud&&cloud.getSource() instanceof Entity src){
            if(src instanceof Player p)return p;
            return resolveCompanionOwnerByMethod(src);
        }
        return resolveCompanionOwnerByMethod(entity);
    }
    private Player resolveCompanionOwnerByMethod(Entity entity){
        for(String method:List.of("getOwnerUUID","getOwnerId","getOwnerUniqueId")){
            try{
                Object res=entity.getClass().getMethod(method).invoke(entity);
                if(res instanceof UUID uid)return Bukkit.getPlayer(uid);
            }catch(ReflectiveOperationException|RuntimeException ignored){}
        }
        try{
            Object handle=entity.getClass().getMethod("getHandle").invoke(entity);
            if(handle!=null){
                for(String method:List.of("getOwnerUUID","m_21805_","getOwner")){
                    try{
                        Object res=handle.getClass().getMethod(method).invoke(handle);
                        if(res instanceof UUID uid)return Bukkit.getPlayer(uid);
                    }catch(ReflectiveOperationException|RuntimeException ignored){}
                }
            }
        }catch(ReflectiveOperationException|RuntimeException ignored){}
        return null;
    }
    private boolean shouldTrackKills(Player p){
        if(!completed(p,"act1_first_flame"))return true;
        var chapter=active(p);
        return chapter!=null&&chapter.stages().stream().anyMatch(s->s.kind()==RpgStoryRules.Kind.KILL_HOSTILE);
    }
    @EventHandler(priority=EventPriority.MONITOR,ignoreCancelled=true)
    public void onHostileDamaged(EntityDamageByEntityEvent event){
        if(!content.enabled||!isHostileTarget(event.getEntity()))return;
        Player attacker=resolveAttacker(event.getDamager());
        if(attacker==null||!eligible(attacker)||!shouldTrackKills(attacker))return;
        long now=System.currentTimeMillis();
        if(recentHostileHits.size()>256)recentHostileHits.values().removeIf(h->now-h.atMs()>20_000L);
        recentHostileHits.put(event.getEntity().getUniqueId(),new RecentHit(attacker.getUniqueId(),now));
    }
    @EventHandler(priority=EventPriority.MONITOR,ignoreCancelled=true)
    public void onHostileKill(EntityDeathEvent event){
        if(!content.enabled||!isHostileTarget(event.getEntity()))return;
        RecentHit hit=recentHostileHits.remove(event.getEntity().getUniqueId());
        Player killer=event.getEntity().getKiller();
        if(killer==null&&hit!=null&&System.currentTimeMillis()-hit.atMs()<=15_000L)killer=Bukkit.getPlayer(hit.playerId());
        if(killer==null&&event.getEntity().getLastDamageCause() instanceof EntityDamageByEntityEvent last)killer=resolveAttacker(last.getDamager());
        if(killer==null||!eligible(killer)||!shouldTrackKills(killer))return;
        creditHostileKill(killer,event.getEntity().getUniqueId());
    }
    void recordNativeHostileKill(Player p){
        if(!content.enabled||p==null||!eligible(p)||!shouldTrackKills(p))return;
        int deathTick=Bukkit.getCurrentTick();
        Bukkit.getScheduler().runTask(plugin,()->{
            if(!p.isOnline()||!eligible(p)||!shouldTrackKills(p))return;
            if(lastKillCreditTick.getOrDefault(p.getUniqueId(),-1)==deathTick)return;
            creditHostileKill(p,null);
        });
    }
    private void creditHostileKill(Player killer,UUID mobId){
        if(mobId!=null){
            if(creditedHostileKills.contains(mobId))return;
            if(creditedHostileKills.size()>=256){var it=creditedHostileKills.iterator();if(it.hasNext()){it.next();it.remove();}}
            creditedHostileKills.add(mobId);
        }
        lastKillCreditTick.put(killer.getUniqueId(),Bukkit.getCurrentTick());
        if(commit(y->y.set(base(killer)+".stats.hostile-kills",y.getInt(base(killer)+".stats.hostile-kills",0)+1))){
            refresh(killer,!plugin.dungeonParticipant(killer)&&!plugin.pvpParticipant(killer));
            updateBar(killer);
        }
    }
    private static String hash(byte[] bytes)throws Exception{return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(bytes));}
    private boolean commit(Consumer<YamlConfiguration> mutation){String before=ledger.saveToString();try{
        String actual=ledgerFile.exists()?hash(Files.readAllBytes(ledgerFile.toPath())):null;if(!Objects.equals(actual,ledgerHash))throw new IllegalStateException("story ledger changed outside this process");
        mutation.accept(ledger);File tmp=new File(ledgerFile.getParentFile(),ledgerFile.getName()+".tmp");ledger.save(tmp);
        try{Files.move(tmp.toPath(),ledgerFile.toPath(),StandardCopyOption.REPLACE_EXISTING,StandardCopyOption.ATOMIC_MOVE);}catch(AtomicMoveNotSupportedException fallback){Files.move(tmp.toPath(),ledgerFile.toPath(),StandardCopyOption.REPLACE_EXISTING);}ledgerHash=hash(Files.readAllBytes(ledgerFile.toPath()));return true;
    }catch(Exception error){try{ledger.loadFromString(before);}catch(Exception impossible){throw new IllegalStateException(impossible);}plugin.getLogger().warning("Story progress not committed: "+error.getMessage());return false;}}
    private void tick(){boolean settle=++rewardTicks%5==0;
        for(Player p:Bukkit.getOnlinePlayers()){try{if(!eligible(p)||!content.enabled){removeBar(p.getUniqueId());continue;}
                 if(settle)recoverChapterReward(p);
                var activeChapter=active(p);
                if(activeChapter!=null){
                    var prog=RpgStoryRules.evaluate(activeChapter,facts(p,activeChapter));
                    if(!prog.ready()){
                        var stage=activeChapter.stages().get(prog.completed());
                        if(stage.kind()==RpgStoryRules.Kind.VISIT_AREA){
                            var area=RpgStoryRules.parseArea(stage.reference());
                            Location at=p.getLocation();
                            if(at.getWorld()!=null&&area.contains(at.getWorld().getName(),at.getX(),at.getY(),at.getZ()))
                                commit(y->y.set(base(p)+".visited."+stage.id(),true));
                        }
                    }
                }
                refresh(p,!plugin.dungeonParticipant(p)&&!plugin.pvpParticipant(p));updateBar(p);
                Menu m=menus.get(p.getUniqueId());if(m!=null&&!m.npc.isEmpty()&&!npcs.nearby(p,m.npc))p.closeInventory();
            }catch(RuntimeException error){removeBar(p.getUniqueId());plugin.getLogger().warning("Story view unavailable for one player: "+error.getClass().getSimpleName());}}}
    private void updateBar(Player p){
        boolean hasMarketBar=plugin.getConfig().contains("guild-players."+p.getUniqueId()+".active")
                && plugin.taskMarket()!=null && plugin.taskMarket().isMarket(plugin.guild().activeId(p));
        if(!ledger.getBoolean(base(p)+".tracking")||active(p)==null||plugin.dungeonParticipant(p)||plugin.pvpParticipant(p)||hasMarketBar){removeBar(p.getUniqueId());return;}
        var s=state(p);
        Location targetLoc=activeTargetLocation(p);
        if(targetLoc!=null&&targetLoc.getWorld()!=null&&plugin.targetGuides()!=null){
            JsonObject guideTarget=new JsonObject();
            JsonObject tgt=new JsonObject();
            tgt.addProperty("world",targetLoc.getWorld().getName());
            tgt.addProperty("x",targetLoc.getX());tgt.addProperty("y",targetLoc.getY());tgt.addProperty("z",targetLoc.getZ());
            guideTarget.add("target",tgt);
            plugin.targetGuides().quest(p,"quest:story",guideTarget);
        }else if(plugin.targetGuides()!=null){
            plugin.targetGuides().quest(p,"quest:story",s);
        }
        var bar=bars.computeIfAbsent(p.getUniqueId(),id->Bukkit.createBossBar("旅途目标",BarColor.YELLOW,BarStyle.SOLID));
        String goalText=activeGoalSummary(p);if(goalText.isEmpty())goalText=string(s,"stageTitle","继续冒险");
        String text="§e主线 · "+string(s,"chapterTitle",content.title)+" §f｜"+goalText;
        if(targetLoc!=null&&targetLoc.getWorld()!=null){
            if(targetLoc.getWorld().equals(p.getWorld())){
                int d=(int)Math.round(Math.hypot(targetLoc.getX()-p.getLocation().getX(),targetLoc.getZ()-p.getLocation().getZ()));
                text+=" §7("+d+"m)";
            }else text+=" §7(跨世界)";
        }
        if(text.length()>112)text=text.substring(0,112);bar.setTitle(text);bar.setProgress(Math.min(1,s.has("eligibleSteps")?(double)s.get("eligibleSteps").getAsInt()/Math.max(1,s.get("totalSteps").getAsInt()):0));
        Set<Player> wanted=new HashSet<>(plugin.attachedEyes(p));wanted.add(p);for(Player old:Set.copyOf(bar.getPlayers()))if(!wanted.contains(old))bar.removePlayer(old);for(Player target:wanted)if(!bar.getPlayers().contains(target))bar.addPlayer(target);
    }
    private void removeBar(UUID id){if(plugin.targetGuides()!=null)plugin.targetGuides().remove(id,"quest:story");var bar=bars.remove(id);if(bar!=null)bar.removeAll();}
    private static ItemStack item(Material type,String title,String... lore){return item(type,1,title,lore);}
    private static ItemStack item(Material type,int amount,String title,String... lore){
        var item=new ItemStack(type==null||!type.isItem()||type.isAir()?Material.PAPER:type,Math.max(1,Math.min(64,amount)));
        var meta=item.getItemMeta();
        if(meta!=null){
            meta.setDisplayName(title);
            var lines=new ArrayList<String>();
            for(String text:lore){
                if(text==null||text.isBlank())continue;
                String prefix="§7";
                String body=text;
                if(text.startsWith("§")){
                    int idx=0;
                    while(idx+1<text.length()&&text.charAt(idx)=='§')idx+=2;
                    prefix=text.substring(0,idx);
                    body=text.substring(idx);
                }
                if(body.indexOf('§')>=0&&body.length()<=48){
                    if(lines.size()<12)lines.add(text);
                }else for(String wrapped:AdventureMenuModel.lines(body,38,4)){
                    if(lines.size()>=12)break;
                    lines.add(prefix+wrapped);
                }
            }
            if(!lines.isEmpty())meta.setLore(lines);
            meta.addItemFlags(org.bukkit.inventory.ItemFlag.HIDE_ATTRIBUTES);
            item.setItemMeta(meta);
        }
        return item;
    }
    private static void fillFrame(Inventory inv,Material glass){
        var pane=item(glass," ");
        for(int i=0;i<inv.getSize();i++)inv.setItem(i,pane);
    }
    private void open(Player p,Inventory inv,String npc,Map<Integer,String> actions){p.openInventory(inv);menus.put(p.getUniqueId(),new Menu(p.getUniqueId(),inv,npc,Map.copyOf(actions)));}
    private void journalMenu(Player p){
        var inv=Bukkit.createInventory(null,54,"千灯纪 · 冒险编年史");
        fillFrame(inv,Material.GRAY_STAINED_GLASS_PANE);
        var actions=new HashMap<Integer,String>();
        var state=state(p);
        var campaign=campaignChapters();
        int doneActs=(int)campaign.stream().filter(c->completed(p,c.id())).count();
        int doneSides=(int)content.sides.stream().filter(s->sideDone(p,s)).count();
        var activeChap=active(p);
        var activeView=presentedChapter(activeChap);
        inv.setItem(4,item(Material.WRITABLE_BOOK,"§6"+content.title,
                "§f主线进度：§e"+doneActs+"/"+campaign.size()+" 章 §7｜ §f居民支线：§b"+doneSides+"/"+content.sides.size()+" 段",
                activeView!=null?"§a进行中："+activeView.title():"§a点击下方章节开启或回顾冒险",
                humanDescription(string(state,"advice","从第一章一路推进到千灯云城！"))));
        actions.put(4,"status");
        int[] actSlots={10,11,12,13,14,15};
        for(int i=0;i<Math.min(campaign.size(),actSlots.length);i++){
            var c=campaign.get(i);
            boolean done=completed(p,c.id());
            boolean cur=activeChap!=null&&activeChap.id().equals(c.id());
            boolean unlocked=c.requires().stream().allMatch(req->completed(p,req));
            String prefix=done?"§a✓ 已通关 · ":cur?"§6➤ 进行中 · ":unlocked?"§e★ 可开启 · ":"§7🔒 待解锁 · ";
            Material icon=done?Material.ENCHANTED_BOOK:cur?Material.LANTERN:unlocked?Material.WRITABLE_BOOK:Material.BOOK;
            String stepHint;
            if(cur){
                var prog=RpgStoryRules.evaluate(activeChap,facts(p,activeChap));
                stepHint="§e当前进度："+prog.completed()+"/"+prog.total()+" 步";
            }else if(done){
                stepHint="§a已完成本章全部 "+c.stages().size()+" 个阶段";
            }else if(unlocked){
                stepHint="§a共 "+c.stages().size()+" 个阶段 · 点击查看详情并开启";
            }else{
                var reqNames=c.requires().stream().map(rid->{var rc=content.chapter(rid);return rc!=null?rc.title():rid;}).toList();
                stepHint="§c需先通关："+String.join("、",reqNames);
            }
            String rewardLine=c.rewards().isEmpty()?"":"§6奖励："+formatRewards(c.rewards());
            inv.setItem(actSlots[i],item(icon,prefix+c.title(),stepHint,rewardLine,c.introduction(),"§b点击打开本章分步清单与行动入口"));
            actions.put(actSlots[i],"chapter:"+c.id());
        }
        int legacySlot=16;
        for(var c:content.chapters){
            if(c.id().startsWith("act")||legacySlot>16)continue;
            boolean showLegacy=(activeChap!=null&&activeChap.id().equals(c.id()))||completed(p,c.id());
            if(!showLegacy)continue;
            boolean done=completed(p,c.id());
            inv.setItem(legacySlot,item(done?Material.ENCHANTED_BOOK:Material.MAP,(done?"§a✓ ":"§e")+c.title(),c.introduction(),"§b点击查看经典线进度"));
            actions.put(legacySlot++,"chapter:"+c.id());
        }
        Material[] npcIcons={Material.LANTERN,Material.WRITABLE_BOOK,Material.ENCHANTED_BOOK,Material.EMERALD,Material.BELL,Material.IRON_SWORD,Material.PAINTING,Material.IRON_PICKAXE};
        int slot=27;
        for(int i=0;i<content.npcs.size()&&slot<=34;i++){
            var n=content.npcs.get(i);
            inv.setItem(slot,item(npcIcons[i%npcIcons.length],"§e"+n.name(),n.role(),"§b点击查看人物话题与专属委托"));
            actions.put(slot++,"npc:"+n.id());
        }
        inv.setItem(45,item(Material.BELL,"§b居民支线连载 ("+doneSides+"/"+content.sides.size()+")","工匠锻造、近郊探索、试炼塔与遗迹远征四条连载"));actions.put(45,"sides");
        inv.setItem(46,item(Material.COMPASS,"§b六条旅途偏好","选择偏好不会自动接单或改变职业"));actions.put(46,"routes");
        inv.setItem(47,item(Material.CHEST,"§e背包与个人仓库","打开 54 格大背包与 10 页个人仓库"));actions.put(47,"storage");
        inv.setItem(49,item(Material.BARRIER,"§7关闭"));actions.put(49,"close");
        inv.setItem(50,item(Material.LANTERN,"§6主线冒险面板","一键查看六章进度与当前目标行动按钮"));actions.put(50,"onboarding");
        inv.setItem(51,item(Material.MAP,"§e公会悬赏委托","查看或接取当前公会悬赏"));actions.put(51,"commission");
        open(p,inv,"",actions);
    }
    private void npcMenu(Player p,String id){var npc=content.npc(id);if(npc==null)throw new IllegalArgumentException("人物ID不存在");var inv=Bukkit.createInventory(null,54,npc.name()+" · 人物与委托");fillFrame(inv,Material.GRAY_STAINED_GLASS_PANE);var actions=new HashMap<Integer,String>();inv.setItem(4,item(Material.LANTERN,"§6"+npc.name(),npc.greeting(),"§7靠近该人物 8 格内可直接对话或右键向导"));actions.put(4,"talk:"+id+":greeting");int slot=9;
        for(var t:npc.topics()){inv.setItem(slot,item(Material.PAPER,"§f"+t.title(),t.text()));actions.put(slot++,"talk:"+id+":"+t.id());}
        slot=36;for(String offer:npc.offers()){var task=plugin.taskMarket().find(p,offer);if(task==null)continue;inv.setItem(slot,item(task.icon(),"§e委托 · "+task.title(),task.description(),"§b点击查看详情与接取"));actions.put(slot++,"offer:"+offer);}
        inv.setItem(49,item(Material.BOOK,"§b回冒险编年史"));actions.put(49,"journal");open(p,inv,npcs.nearby(p,id)?id:"",actions);
    }
    private void chapterMenu(Player p,String id){
        var liveChap=content.chapter(id);if(liveChap==null)throw new IllegalArgumentException("章节不存在");
        var activeChap=active(p);
        boolean isActive=activeChap!=null&&activeChap.id().equals(id);
        boolean isDone=completed(p,id);
        boolean unlocked=liveChap.requires().stream().allMatch(req->completed(p,req));
        var evalChap=isActive?activeChap:liveChap;
        var viewChap=presentedChapter(evalChap);
        var prog=RpgStoryRules.evaluate(evalChap,facts(p,evalChap));

        var inv=Bukkit.createInventory(null,54,viewChap.title());
        fillFrame(inv,isDone?Material.LIME_STAINED_GLASS_PANE:isActive?Material.CYAN_STAINED_GLASS_PANE:Material.GRAY_STAINED_GLASS_PANE);
        var actions=new HashMap<Integer,String>();

        String statusLine=isDone?"§a✓ 本章已通关":isActive?"§e➤ 进行中 ("+prog.completed()+"/"+prog.total()+" 步)":unlocked?"§b★ 已解锁 · 可随时开启":"§c🔒 尚未解锁";
        var crestLore=new ArrayList<String>();
        crestLore.add(statusLine);
        if(!viewChap.prologue().isEmpty())crestLore.add("§f§o「"+viewChap.prologue()+"」");
        crestLore.add(viewChap.introduction());
        if(isDone&&!viewChap.epilogue().isEmpty())crestLore.add("§6终章记：「"+viewChap.epilogue()+"」");
        inv.setItem(4,item(isDone?Material.ENCHANTED_BOOK:isActive?Material.LANTERN:Material.BOOK,"§6"+viewChap.title(),crestLore.toArray(String[]::new)));

        var stages=viewChap.stages();
        int n=stages.size();
        int startSlot=n<=5?22-(n/2):19;
        for(int i=0;i<n&&startSlot+i<=25;i++){
            var st=stages.get(i);
            boolean stDone=isDone||i<prog.completed();
            boolean stCur=isActive&&!prog.ready()&&i==prog.completed();
            Material icon=stDone?Material.LIME_DYE:stCur?Material.GLOWSTONE_DUST:Material.GRAY_DYE;
            String title=(stDone?"§a✓ ":stCur?"§e➤ ":"§7○ ")+"第"+(i+1)+"步 · "+st.title();
            var sLore=new ArrayList<String>();
            var guide=stCur&&st.kind()==RpgStoryRules.Kind.CONTRACT?contractGuidance(p,st):null;
            boolean blocked=guide!=null&&!guide.canAccept()&&!guide.inProgress();
            sLore.add(blocked?contractAdvice(guide):humanDescription(st.description()));
            if(st.target()!=null&&!st.target().label().isEmpty()&&(guide==null||contractNavigationAllowed(st,guide)))
                sLore.add("§b目标地点："+st.target().label());
            if(stCur)sLore.add(blocked?"§a✦ 点击查看处理方式":"§a✦ 点击查看或继续当前目标");
            else if(stDone)sLore.add("§a该步骤已达成");
            else sLore.add("§7完成前序步骤后自动解锁");
            inv.setItem(startSlot+i,item(icon,title,sLore.toArray(String[]::new)));
            if(stCur)actions.put(startSlot+i,"step-go");
        }

        var rewards=viewChap.rewards();
        if(!rewards.isEmpty()){
            int rStart=31-(rewards.size()/2);
            for(int i=0;i<rewards.size()&&rStart+i<=34;i++){
                var r=rewards.get(i);
                Material mat=Material.matchMaterial(r.material());
                String rName=mat!=null?rewardItemName(mat):r.material();
                inv.setItem(rStart+i,item(mat,r.amount(),"§6通关奖励 · "+rName+" ×"+r.amount(),
                        isDone?"§a已发放到背包或个人仓库":"§7通关本章后自动发放至背包（满则存个人仓库）"));
            }
        }

        inv.setItem(45,item(Material.BOOK,"§b返回冒险编年史","查看全部六章与支线总览"));actions.put(45,"journal");
        inv.setItem(47,item(Material.PAPER,"§f聊天栏查看分步文字","在聊天栏打印本章所有步骤说明"));actions.put(47,"chapter-info:"+id);
        if(isActive&&!prog.ready()){
            var curSt=stages.get(prog.completed());
            var guide=curSt.kind()==RpgStoryRules.Kind.CONTRACT?contractGuidance(p,curSt):null;
            boolean blocked=guide!=null&&!guide.canAccept()&&!guide.inProgress();
            inv.setItem(49,item(blocked?Material.WRITABLE_BOOK:Material.COMPASS,"§a✦ 当前目标："+curSt.title(),
                    blocked?contractAdvice(guide):humanDescription(curSt.description()),
                    blocked?"§e点击查看处理方式":"§e点击查看或继续当前目标"));
            actions.put(49,"step-go");
        }else if(isDone){
            var campaign=campaignChapters();
            RpgStoryRules.Chapter nextAfter=null;
            for(int i=0;i<campaign.size()-1;i++)if(campaign.get(i).id().equals(id)){nextAfter=campaign.get(i+1);break;}
            if(nextAfter!=null){
                inv.setItem(49,item(Material.ARROW,"§e前往下一章 · "+nextAfter.title(),"查看下一章分步清单与奖励"));
                actions.put(49,"chapter:"+nextAfter.id());
            }else{
                inv.setItem(49,item(Material.NETHER_STAR,"§a✦ 本章已全部通关","继续挑战居民支线与高阶遗迹吧！"));
                actions.put(49,"sides");
            }
        }else if(unlocked&&activeChap==null){
            inv.setItem(49,item(Material.LIME_DYE,"§a✦ 开启本章冒险","正式开启「"+viewChap.title()+"」并追踪光粒目标"));
            actions.put(49,"start:"+id);
        }else if(unlocked){
            var av=presentedChapter(activeChap);
            inv.setItem(49,item(Material.OAK_SIGN,"§e当前正在进行："+(av!=null?av.title():activeChap.title()),"先完成当前进行中的章节即可顺畅衔接本章","§b点击跳转查看当前进行中章节"));
            actions.put(49,"chapter:"+activeChap.id());
        }else{
            var reqNames=liveChap.requires().stream().map(rid->{var rc=content.chapter(rid);return rc!=null?rc.title():rid;}).toList();
            inv.setItem(49,item(Material.IRON_BARS,"§c🔒 需先通关前置章节","§7前置要求："+String.join("、",reqNames)));
        }
        inv.setItem(51,item(Material.LANTERN,"§6主线冒险面板","返回罗盘主线快捷页"));actions.put(51,"onboarding");
        inv.setItem(53,item(Material.BARRIER,"§7关闭"));actions.put(53,"close");
        open(p,inv,"",actions);
    }
    private void offerMenu(Player p, String id) {
        var task = plugin.taskMarket().find(p, id);
        if (task == null) throw new IllegalArgumentException("该委托暂不可接，先查询任务目录。");
        var inv = Bukkit.createInventory(null, 27, "委托 · " + task.title());
        inv.setItem(4, item(task.icon(), "§e" + task.title(), task.description(), "完成后回到这张委托交付。"));
        inv.setItem(11, item(Material.PAPER, "§f完整条件与奖励", "查看任务步骤"));
        inv.setItem(13, plugin.guild().taskButton(p, id));
        inv.setItem(15, item(Material.BOOK, "§b返回手记"));
        open(p, inv, "", Map.of(11, "offer-info:" + id, 13, "task-button:" + id, 15, "journal"));
    }
    private void sideMenu(Player p){
        var inv=Bukkit.createInventory(null,54,"千灯纪 · 居民支线连载");
        fillFrame(inv,Material.GRAY_STAINED_GLASS_PANE);
        var actions=new HashMap<Integer,String>();
        int doneCount=(int)content.sides.stream().filter(s->sideDone(p,s)).count();
        inv.setItem(4,item(Material.BELL,"§b四条连载支线 ("+doneCount+"/"+content.sides.size()+")","工匠锻造 · 近郊探索 · 试炼塔实战 · 遗迹远征","§7点击已解锁支线可直接查看并接取对应委托"));
        int[] slots={10,11,12,13,14,15,16, 19,20,21,22,23,24,25, 28,29,30,31,32,33,34};
        for(int i=0;i<content.sides.size()&&i<slots.length;i++){
            var side=content.sides.get(i);
            boolean done=sideDone(p,side);
            boolean avail=sideAvailable(p,side);
            var npcObj=content.npc(side.npc());
            String npcName=npcObj!=null?npcObj.name():side.npc();
            Material icon=done?Material.ENCHANTED_BOOK:avail?Material.WRITABLE_BOOK:Material.BOOK;
            String prefix=done?"§a✓ 已完成 · ":avail?"§e★ 可挑战 · ":"§7🔒 后续 · ";
            String hint=done?"§a本段支线已完成":avail?"§b点击直接查看/接取该支线委托":"§c需先完成前序支线";
            inv.setItem(slots[i],item(icon,prefix+side.title(),side.introduction(),"§7委托人："+npcName,hint));
            actions.put(slots[i],avail?"side-open:"+side.id():"side:"+side.id());
        }
        inv.setItem(45,item(Material.BOOK,"§b回冒险编年史"));actions.put(45,"journal");
        inv.setItem(49,item(Material.BARRIER,"§7关闭"));actions.put(49,"close");
        inv.setItem(53,item(Material.LANTERN,"§6主线冒险面板"));actions.put(53,"onboarding");
        open(p,inv,"",actions);
    }
    private void routeMenu(Player p){var inv=Bukkit.createInventory(null,27,"千灯纪 · 选择旅途偏好");fillFrame(inv,Material.GRAY_STAINED_GLASS_PANE);var actions=new HashMap<Integer,String>();String chosen=ledger.getString(base(p)+".route","");String[] ids={"combat","crafting","exploration","supply","engineering","life"},names={"讨伐与战斗","装备与制造","探索与旅行","后勤与供货","工程与建造","生活与记录"};Material[] icons={Material.IRON_SWORD,Material.ANVIL,Material.COMPASS,Material.CHEST,Material.BRICKS,Material.WRITABLE_BOOK};for(int i=0;i<ids.length;i++){inv.setItem(10+i,item(icons[i],(chosen.equals(ids[i])?"§a当前 · ":"§e")+names[i],"点击只选择旅途偏好，不自动接单，不改变职业。","之后可随时改选；原委托继续保留。"));actions.put(10+i,"choose:"+ids[i]);}inv.setItem(22,item(Material.BOOK,"§b回冒险编年史"));actions.put(22,"journal");open(p,inv,"",actions);}
    @EventHandler public void click(InventoryClickEvent event) {
        if (!(event.getWhoClicked() instanceof Player p)) return;
        var menu = menus.get(p.getUniqueId());
        if (menu == null || menu.inventory != event.getView().getTopInventory()) return;
        event.setCancelled(true);
        if (!menu.owner.equals(p.getUniqueId()) || (!event.isLeftClick() && !event.isRightClick())) return;
        int slot = event.getRawSlot();
        String action = menu.actions.get(slot);
        if (action == null) return;
        Bukkit.getScheduler().runTask(plugin, () -> {
            if (!p.isOnline() || p.getOpenInventory().getTopInventory() != menu.inventory) return;
            if (action.startsWith("task-button:")) {
                try {
                    writeAllowed(p);
                    plugin.guild().clickTaskButton(p, menu.inventory.getItem(slot), () -> {
                        if (p.isOnline() && p.getOpenInventory().getTopInventory() == menu.inventory)
                            offerMenu(p, action.substring("task-button:".length()));
                    });
                } catch (RuntimeException invalid) {
                    plugin.communication().error(p, "STORY_ACTION_DENIED", invalid.getMessage(), false, "/mycli world story status");
                }
                return;
            }
            p.closeInventory();
            dispatch(p, action);
        });
    }
    private void dispatch(Player p,String action){
        try{String[] a=action.split(":",3);switch(a[0]){
            case "close"->{}
            case "journal"->journalMenu(p);
            case "onboarding"->plugin.openAdventurePage(p,AdventureMenuModel.Page.ONBOARDING,"");
            case "step-go"->executeCurrentStageAction(p);
            case "status"->command(p,new String[]{"world","story","status"});
            case "sides"->sideMenu(p);
            case "side-open"->{
                var side=content.side(a[1]);
                if(side!=null&&!side.contracts().isEmpty()&&plugin.taskMarket()!=null){
                    plugin.taskMarket().routes().detailMenu(p,side.contracts().getFirst(),"",1);
                }else info(p,a[1],false);
            }
            case "routes"->routeMenu(p);
            case "choose"->{choose(p,a[1],false);journalMenu(p);}
            case "storage"->{plugin.openAdventurePage(p,AdventureMenuModel.Page.STORAGE,"");}
            case "commission"->plugin.taskMarket().routes().open(p,"",1);
            case "npc"->npcMenu(p,a[1]);
            case "chapter"->chapterMenu(p,a[1]);
            case "chapter-info","side"->info(p,a[1],false);
            case "start"->start(p,a[1],false);
            case "talk"->{if(talk(p,a[1],a[2],false))npcMenu(p,a[1]);}
            case "offer"->offerMenu(p,a[1]);
            case "offer-info"->plugin.taskMarket().routes().command(p,new String[]{"tasks","info",a[1]});
            case "accept"->{writeAllowed(p);plugin.guild().command(p,new String[]{"guild","accept",a[1]});}
            default->throw new IllegalArgumentException("菜单动作已失效，重新打开手记。");
        }}
        catch(RuntimeException invalid){plugin.communication().error(p,"STORY_ACTION_DENIED",invalid.getMessage(),false,"/mycli world story status");}}
    @EventHandler public void drag(InventoryDragEvent event){var menu=menus.get(event.getWhoClicked().getUniqueId());if(menu!=null&&menu.inventory==event.getView().getTopInventory()&&event.getRawSlots().stream().anyMatch(i->i<menu.inventory.getSize()))event.setCancelled(true);}
    @EventHandler public void close(InventoryCloseEvent event){var m=menus.get(event.getPlayer().getUniqueId());if(m!=null&&m.inventory==event.getInventory())menus.remove(event.getPlayer().getUniqueId());}
    @EventHandler public void quit(PlayerQuitEvent event){menus.remove(event.getPlayer().getUniqueId());frozen.remove(event.getPlayer().getUniqueId());removeBar(event.getPlayer().getUniqueId());}
    @EventHandler public void disable(PluginDisableEvent event){if(event.getPlugin()==plugin){for(UUID id:Set.copyOf(bars.keySet()))removeBar(id);menus.clear();recentHostileHits.clear();creditedHostileKills.clear();lastKillCreditTick.clear();}}
}
