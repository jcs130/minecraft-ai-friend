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
    List<RpgStoryRules.Chapter> chapters(){return content.chapters;}
    boolean isCompleted(Player p,String id){return completed(p,id);}
    RpgStoryRules.Chapter activeChapter(Player p){return active(p);}
    RpgStoryRules.Progress currentProgress(Player p){var c=active(p);return c==null?null:RpgStoryRules.evaluate(c,facts(p,c));}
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
    String activeChapterShortTitle(Player p){var c=active(p);return c==null?"":c.title();}
    String activeGoalSummary(Player p){
        var s=currentStage(p);if(s==null)return "";
        if(s.kind()==RpgStoryRules.Kind.KILL_HOSTILE){
            int cur=Math.min(Integer.parseInt(s.reference()),ledger.getInt(base(p)+".stats.hostile-kills",0));
            return s.title()+" ("+cur+"/"+s.reference()+")";
        }
        return s.title();
    }
    Location activeTargetLocation(Player p){
        var s=currentStage(p);if(s==null)return null;
        if(s.target()!=null){
            World w=Bukkit.getWorld(s.target().world());
            return w==null?null:new Location(w,s.target().x(),s.target().y(),s.target().z());
        }
        if(Set.of(RpgStoryRules.Kind.TALK,RpgStoryRules.Kind.TALK_OR_GRADUATE).contains(s.kind()))return npcs.target(s.reference());
        if(s.kind()==RpgStoryRules.Kind.VISIT_AREA){
            var area=RpgStoryRules.parseArea(s.reference());
            World w=Bukkit.getWorld(area.world());
            return w==null?null:new Location(w,area.x(),area.y(),area.z());
        }
        return null;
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
    void openSides(Player p){sideMenu(p);}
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
            }else{
                p.sendMessage("§b[指引] §f"+humanDescription(s.description()));
            }
        }
    }
    private boolean sideDone(Player p,RpgStoryContent.Side side){return settled(p).containsAll(side.contracts());}
    private boolean sideAvailable(Player p,RpgStoryContent.Side side){return side.requires().stream().allMatch(id->{var prior=content.side(id);return prior!=null&&sideDone(p,prior);});}
    JsonObject state(Player p){var out=new JsonObject();out.addProperty("title",content.title);out.addProperty("enabled",content.enabled);out.addProperty("revision",content.revision);out.addProperty("enrolled",active(p)!=null);out.addProperty("route",ledger.getString(base(p)+".route",""));out.addProperty("tracking",ledger.getBoolean(base(p)+".tracking",false));
        JsonArray completed=new JsonArray();for(var c:content.chapters)if(completed(p,c.id()))completed.add(c.id());out.add("completedChapters",completed);out.addProperty("completedChapterCount",completed.size());
        var chapter=active(p);if(chapter==null){var next=next(p);out.addProperty("status",next==null?"completed":"not_started");out.addProperty("nextCommand",next==null?"/mycli world story list side":"/mycli world story start "+next.id());out.addProperty("advice",next==null?"旅途仍在继续，可以看看居民支线、自由探索和公会委托。":"下一章："+next.title()+"。查看详情不会报名；用start自愿开始。");return out;}
        var progress=RpgStoryRules.evaluate(chapter,facts(p,chapter));out.addProperty("chapter",chapter.id());out.addProperty("chapterTitle",chapter.title());out.addProperty("acceptedRevision",ledger.getInt(base(p)+".active.revision"));out.addProperty("acceptedAt",ledger.getLong(base(p)+".active.started-at"));out.addProperty("verifiedSteps",ledger.getInt(base(p)+".active.cursor"));out.addProperty("eligibleSteps",progress.completed());out.addProperty("totalSteps",progress.total());out.addProperty("status",progress.ready()?"verification_pending":"active");
        if(!progress.ready()){
            var stage=chapter.stages().get(progress.completed());
            var view=presentedStage(chapter,stage);
            out.addProperty("stage",view.id());out.addProperty("stageTitle",view.title());
            String advice=view.description();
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
            }
            if(cur>=0){out.addProperty("progressCurrent",cur);out.addProperty("progressTarget",req);}
            out.addProperty("advice",advice);out.addProperty("nextCommand",view.nextCommand());
            var missing=new JsonArray();missing.add(view.title());out.add("missingConditions",missing);
            if(Set.of(RpgStoryRules.Kind.TALK,RpgStoryRules.Kind.TALK_OR_GRADUATE).contains(stage.kind())){
                var target=npcs.view(stage.reference());
                if(target!=null){
                    out.add("target",target);
                    if(npcs.retired())out.addProperty("advice","到「"+target.get("name").getAsString()+"」的剧情地点8格内，再用旅途手记打开留言。");
                }
            }else if(view.target()!=null){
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
        }
        else{out.addProperty("advice","真实条件已齐，正在保存章节回执；保存失败不会宣布完成。");out.addProperty("nextCommand","/mycli world story status");}
        // Point to the current commission; never replace it with a suggested side quest.
        String task=plugin.getConfig().getString("guild-players."+p.getUniqueId()+".active.id","");if(!task.isEmpty()){out.addProperty("activeCommission",task);out.addProperty("commissionCommand",plugin.nativeRpgSelected()?"/mycli guild status":"/mycli tasks status");}return out;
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
        if(!json){p.sendMessage("§6【千灯纪 · "+content.title+"】"+string(out,"chapterTitle",string(out,"title","旅途手记")));if(out.has("advice"))p.sendMessage("§f"+out.get("advice").getAsString());
            JsonObject target=out.has("target")&&out.get("target").isJsonObject()?out.getAsJsonObject("target"):out;
            if(target.has("world")&&target.has("x")&&target.has("y")&&target.has("z")){
                String coord=target.get("world").getAsString()+" ("+target.get("x").getAsInt()+", "+target.get("y").getAsInt()+", "+target.get("z").getAsInt()+")";
                if(target.has("talkRange"))p.sendMessage("§7"+string(target,"name","目标")+"："+coord+"，"+(flag(target,"loaded")?"走到8格内交谈。":"登记位置，走近后重查；不要挖掘寻找。"));
                else p.sendMessage("§7"+string(target,"name","目标")+"："+coord);
            }
            if(out.has("nextCommand"))p.sendMessage("§e下一步 "+out.get("nextCommand").getAsString());}else p.sendMessage("MC_STORY "+out);}
    private void start(Player p,String id,boolean json){writeAllowed(p);var current=active(p);if(current!=null){if(!id.isEmpty()&&!current.id().equals(id))throw new IllegalStateException("当前章节仍在进行，先继续或取消剧情追踪；不会放弃你的公会委托。");emit(p,"start",state(p),false,json);return;}
        var chosen=id.isEmpty()?next(p):content.chapter(id);if(chosen==null)throw new IllegalArgumentException("暂无该章节，先 story list 查目录。");if(completed(p,chosen.id())){emit(p,"start",state(p),false,json);return;}if(chosen.requires().stream().anyMatch(prior->!completed(p,prior)))throw new IllegalStateException("先完成前置章节："+String.join("、",chosen.requires()));
        long now=System.currentTimeMillis();if(!commit(y->{String b=base(p)+".active.";y.set(b+"definition",RpgStoryContent.freeze(chosen));y.set(b+"revision",content.revision);y.set(b+"started-at",now);y.set(b+"cursor",0);y.set(base(p)+".tracking",true);y.set(base(p)+".opted-out",false);} ))throw new IllegalStateException("章节报名未保存；原任务保持，请查询后再决定。");if(plugin.worldLife()!=null)plugin.worldLife().ensureGuideStarted(p);refresh(p,false);updateBar(p);emit(p,"start",state(p),false,json);}
    private void choose(Player p,String route,boolean json){writeAllowed(p);if(!RpgStoryRules.ROUTES.contains(route))throw new IllegalArgumentException("路线为combat/crafting/exploration/supply/engineering/life；这是旅途偏好，不代选职业或接单。");if(!commit(y->y.set(base(p)+".route",route)))throw new IllegalStateException("路线偏好未保存");refresh(p,false);var out=state(p);out.addProperty("nextCommand","/mycli tasks list "+route);out.addProperty("advice","已记下你的旅途偏好。当前委托继续保留；先看实际条件，再自行接单。");emit(p,"choose",out,false,json);}
    private void info(Player p,String id,boolean json){var chapter=content.chapter(id);if(chapter!=null){var current=active(p);if(current!=null&&current.id().equals(id))chapter=current;
            var rows=new ArrayList<JsonObject>();for(var s:chapter.stages()){var j=new JsonObject();j.addProperty("id",s.id());j.addProperty("title",s.title());j.addProperty("description",s.description());j.addProperty("nextCommand",s.nextCommand());rows.add(j);}plugin.communication().list(p,"story_chapter","/mycli world story info "+id,rows,1);return;}
        var npc=content.npc(id);if(npc!=null){var out=npcs.view(id);out.addProperty("greeting",npc.greeting());var topics=new JsonArray();for(var t:npc.topics()){var j=new JsonObject();j.addProperty("id",t.id());j.addProperty("title",t.title());j.addProperty("nextCommand","/mycli world story talk "+id+" "+t.id());topics.add(j);}out.add("topics",topics);out.addProperty("advice",npcs.retired()?"到剧情地点8格内读留言；查看坐标不会推进剧情。":"走到人物8格内交谈；查询人物资料不会记入剧情。");emit(p,"npc",out,true,json);return;}
        var side=content.side(id);if(side!=null){var out=new JsonObject();out.addProperty("title",side.title());out.addProperty("advice",side.introduction());out.addProperty("available",sideAvailable(p,side));out.addProperty("completed",sideDone(p,side));out.addProperty("npc",side.npc());var contracts=new JsonArray();for(String task:side.contracts())contracts.add(task);out.add("contracts",contracts);out.addProperty("nextCommand","/mycli tasks info "+side.contracts().getFirst());emit(p,"side",out,true,json);return;}throw new IllegalArgumentException("未知剧情、人物或支线ID；先 story list。");}
    private void listing(Player p,String kind,int page){if(kind.equals("ranking")){if(plugin.combatRpg()==null)throw new IllegalStateException("战斗成长不可用");plugin.combatRpg().rankings(p);return;}var rows=new ArrayList<JsonObject>();switch(kind){case "chapter"->{for(var c:content.chapters){var j=new JsonObject();j.addProperty("id",c.id());j.addProperty("title",c.title());j.addProperty("completed",completed(p,c.id()));j.addProperty("available",c.requires().stream().allMatch(id->completed(p,id)));j.addProperty("nextCommand","/mycli world story info "+c.id());rows.add(j);}}
            case "npc"->{for(var n:content.npcs)rows.add(npcs.view(n.id()));}
            case "side"->{for(var s:content.sides){var j=new JsonObject();j.addProperty("id",s.id());j.addProperty("title",s.title());j.addProperty("npc",s.npc());j.addProperty("available",sideAvailable(p,s));j.addProperty("completed",sideDone(p,s));j.addProperty("nextCommand","/mycli world story info "+s.id());rows.add(j);}}
            default->throw new IllegalArgumentException("list chapter|npc|side|ranking");}plugin.communication().list(p,"story_"+kind,"/mycli world story list "+kind+" --page "+page,rows,page);}
    private void talk(Player p,String id,String topic,boolean json){writeAllowed(p);var npc=content.npc(id);if(npc==null)throw new IllegalArgumentException("人物ID不存在，先 story list npc。");if(!npcs.nearby(p,id))throw new IllegalStateException(npcs.retired()
            ?"请先走到「"+npc.name()+"」的剧情地点8格内；story info "+id+" 可查坐标。"
            :"请先走到「"+npc.name()+"」8格内；story info "+id+" 查询实际或登记位置，不会远程代替交谈。");
        RpgStoryContent.Topic chosen=topic.equals("greeting")?null:npc.topics().stream().filter(t->t.id().equals(topic)).findFirst().orElseThrow(()->new IllegalArgumentException("话题不存在，先 story info "+id));
        refresh(p,false);var chapter=active(p);RpgStoryRules.Stage talking=null;if(chapter!=null){var progress=RpgStoryRules.evaluate(chapter,facts(p,chapter));if(!progress.ready()){var s=chapter.stages().get(progress.completed());if(Set.of(RpgStoryRules.Kind.TALK,RpgStoryRules.Kind.TALK_OR_GRADUATE).contains(s.kind())&&s.reference().equals(id))talking=s;}}
        var proof=talking;if(proof!=null&&!commit(y->y.set(base(p)+".active.talks."+proof.id(),true)))throw new IllegalStateException("对话已经发生，但剧情记录未保存；请先查status，不宣布完成。");
        if(id.equals("dengya"))plugin.claimStarterKit(p,true);
        String text=chosen==null?npc.greeting():chosen.text();String next="/mycli world story status";
        if(chosen!=null){switch(chosen.action()){
            case "route"->{choose(p,chosen.target(),json);next="/mycli tasks list "+chosen.target();}
            case "progress"->{var g=plugin.guild().progressState(p);if(g.has("advice"))text+=" "+g.get("advice").getAsString();next=string(g,"nextCommand","/mycli world story status");}
            case "rules"->next="/mycli rules";case "supplies"->next="/mycli guild shared";case "backpack"->next="/minepacks:backpack open";case "rewards"->next="/mycli arena stash pages";
            case "skills"->next="/mycli skills list common";case "guide"->next="/mycli world guide start";case "tasks"->next="/mycli tasks info "+chosen.target();case "photo"->next="/mycli photo menu";case "encounter"->next="/mycli dungeon info "+chosen.target();default->{}
        }}
        refresh(p,false);var out=new JsonObject();out.addProperty("npc",id);out.addProperty("name",npc.name());out.addProperty("topic",topic);out.addProperty("advice",text);out.addProperty("nextCommand",next);out.addProperty("source",npcs.retired()?"story_site_note":"authored_dialogue_and_live_server_state");
        p.sendMessage("§6["+npc.name()+(npcs.retired()?"的留言":"")+"] §f"+text);var body=npcs.entity(id);if(body!=null)plugin.npcSpeech("story-npcs",body,p,text);
        if(json)emit(p,"dialogue",out,false,true);else p.sendMessage("§e下一步 "+next);
    }
    private void refresh(Player p,boolean announce){var chapter=active(p);if(chapter==null||!eligible(p))return;var result=RpgStoryRules.evaluate(chapter,facts(p,chapter));int before=ledger.getInt(base(p)+".active.cursor");if(result.completed()<=before)return;
        if(!commit(y->{y.set(base(p)+".active.cursor",result.completed());if(result.ready()){String history=base(p)+".completed."+chapter.id();y.set(history+".at",System.currentTimeMillis());y.set(history+".definition",RpgStoryContent.freeze(chapter));y.set(history+".accepted-revision",y.getInt(base(p)+".active.revision"));y.set(base(p)+".last-completed",chapter.id());y.set(base(p)+".active",null);}}))return;
        boolean human=plugin.isHumanPlayer(p);
        if(result.ready()){
            grantChapterRewards(p,chapter,human);
            if(human){
                p.playSound(p.getLocation(),Sound.UI_TOAST_CHALLENGE_COMPLETE,0.8f,1.05f);
                p.sendTitle("§6✦ 篇章完成", "§e"+chapter.title(), 10, 55, 15);
                var following=nextCampaignChapter(p);
                if(following!=null){
                    Bukkit.getScheduler().runTaskLater(plugin,()->{
                        if(p.isOnline()&&eligible(p)&&plugin.isHumanPlayer(p)&&active(p)==null){
                            ensureAutoEnrolled(p);
                            var nowAct=active(p);
                            if(nowAct!=null){
                                p.playSound(p.getLocation(),Sound.BLOCK_NOTE_BLOCK_CHIME,0.8f,1.2f);
                                p.sendMessage("§6【千灯纪 · 新篇章】§e"+nowAct.title()+" — "+nowAct.introduction());
                            }
                        }
                    },60L);
                }
            }else if(announce){
                var out=state(p);var nextChap=next(p);
                out.addProperty("advice","章节「"+chapter.title()+"」已完成！"+(nextChap!=null?"下一幕："+nextChap.title()+"，可用 "+string(out,"nextCommand","/mycli world story status")+" 继续。":"真实经历已记入旅途手记。"));
                emit(p,"progress",out,false,false);
            }
        }else{
            var stage=presentedStage(chapter,chapter.stages().get(result.completed()));
            if(human){
                p.playSound(p.getLocation(),Sound.ENTITY_EXPERIENCE_ORB_PICKUP,0.8f,1.2f);
                p.sendActionBar(net.kyori.adventure.text.Component.text("§a✓ 阶段达成 → §e下一步："+stage.title()));
                p.sendMessage("§a[主线推进] §f新目标：§e"+stage.title()+" §7("+humanDescription(stage.description())+")");
            }else if(announce){
                var out=state(p);out.addProperty("advice","新的旅途目标："+string(out,"stageTitle","查看手记"));emit(p,"progress",out,false,false);
            }
        }
    }
    private void grantChapterRewards(Player p,RpgStoryRules.Chapter chapter,boolean human){
        if(chapter.rewards().isEmpty())return;
        int stashed=0;
        for(var r:chapter.rewards()){
            Material m=Material.matchMaterial(r.material());
            if(m==null||!m.isItem()||m.isAir())continue;
            ItemStack stack=new ItemStack(m,r.amount());
            if(human){
                var left=p.getInventory().addItem(stack);
                for(var extra:left.values()){
                    if(plugin.dungeon()!=null&&plugin.dungeon().queuePurchased(p.getUniqueId(),extra))stashed++;
                    else p.getWorld().dropItemNaturally(p.getLocation(),extra);
                }
            }else if(plugin.dungeon()!=null){
                plugin.dungeon().queuePurchased(p.getUniqueId(),stack);
                stashed++;
            }
        }
        if(human){
            p.sendMessage("§6[章节奖励] §f已获得通关奖励"+(stashed>0?"（背包已满的 "+stashed+" 项已安全放入个人仓库）":"，请查收背包！"));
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
    private void tick(){for(Player p:Bukkit.getOnlinePlayers()){try{if(!eligible(p)||!content.enabled){removeBar(p.getUniqueId());continue;}
                var activeChapter=active(p);
                if(activeChapter!=null){
                    var prog=RpgStoryRules.evaluate(activeChapter,facts(p,activeChapter));
                    if(!prog.ready()){
                        var stage=activeChapter.stages().get(prog.completed());
                        if(stage.kind()==RpgStoryRules.Kind.VISIT_AREA){
                            var area=RpgStoryRules.parseArea(stage.reference());
                            Location at=p.getLocation();
                            if(at.getWorld()!=null&&at.getWorld().getName().equals(area.world())){
                                double dx=at.getX()-area.x(),dy=at.getY()-area.y(),dz=at.getZ()-area.z();
                                if(dx*dx+dy*dy+dz*dz<=area.radius()*area.radius())
                                    commit(y->y.set(base(p)+".visited."+stage.id(),true));
                            }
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
    private static ItemStack item(Material type,String title,String... lore){var item=new ItemStack(type);var meta=item.getItemMeta();meta.setDisplayName(title);var lines=new ArrayList<String>();for(String text:lore)for(int i=0;i<text.length()&&lines.size()<9;i+=34)lines.add("§7"+text.substring(i,Math.min(i+34,text.length())));meta.setLore(lines);item.setItemMeta(meta);return item;}
    private void open(Player p,Inventory inv,String npc,Map<Integer,String> actions){p.openInventory(inv);menus.put(p.getUniqueId(),new Menu(p.getUniqueId(),inv,npc,Map.copyOf(actions)));}
    private void journalMenu(Player p){var inv=Bukkit.createInventory(null,54,"千灯纪 · 旅途手记");var actions=new HashMap<Integer,String>();var state=state(p);inv.setItem(4,item(Material.WRITABLE_BOOK,"§6"+content.title,string(state,"advice","每个人都可以走自己的路。"),string(state,"nextCommand","/mycli world story status")));actions.put(4,"status");
        int slot=9;for(var c:content.chapters){boolean done=completed(p,c.id());inv.setItem(slot,item(done?Material.ENCHANTED_BOOK:Material.BOOK,(done?"§a已完成 · ":"§e")+c.title(),c.introduction(),"点击查看章节；明确点击开始才报名。"));actions.put(slot++,"chapter:"+c.id());}
        slot=27;for(var n:content.npcs){inv.setItem(slot,item(npcs.retired()?Material.WRITABLE_BOOK:Material.VILLAGER_SPAWN_EGG,"§e"+n.name(),n.role(),npcs.retired()?"到剧情地点8格内读留言。":"查看人物与话题；交谈需走到8格内。"));actions.put(slot++,"npc:"+n.id());}
        inv.setItem(45,item(Material.BELL,"§b居民支线","看人物的请求、真实委托与完成情况"));actions.put(45,"sides");inv.setItem(46,item(Material.COMPASS,"§b六条旅途路线","选择偏好不会自动接单或选择职业。"));actions.put(46,"routes");inv.setItem(47,item(Material.CHEST,"§e补给与储物","公共箱、大背包、个人奖励箱分别使用。"));actions.put(47,"storage");inv.setItem(49,item(Material.BARRIER,"§7关闭"));actions.put(49,"close");inv.setItem(51,item(Material.MAP,"§e继续当前委托","保留已有任务；查看真实进度。"));actions.put(51,"commission");open(p,inv,"",actions);
    }
    private void npcMenu(Player p,String id){var npc=content.npc(id);if(npc==null)throw new IllegalArgumentException("人物ID不存在");var inv=Bukkit.createInventory(null,54,npc.name()+(npcs.retired()?" · 留言":" · 对话"));var actions=new HashMap<Integer,String>();inv.setItem(4,item(Material.WRITABLE_BOOK,"§6"+npc.name(),npc.greeting(),npcs.retired()?"读留言需要在剧情地点8格内。":"交谈需要人物8格内，人物资料可随时查看。"));actions.put(4,"talk:"+id+":greeting");int slot=9;
        for(var t:npc.topics()){inv.setItem(slot,item(Material.PAPER,"§f"+t.title(),t.text()));actions.put(slot++,"talk:"+id+":"+t.id());}
        slot=36;for(String offer:npc.offers()){var task=plugin.taskMarket().find(p,offer);if(task==null)continue;inv.setItem(slot,item(task.icon(),"§e委托 · "+task.title(),task.description(),"先查看，明确接取后才占用公会任务槽。"));actions.put(slot++,"offer:"+offer);}
        inv.setItem(49,item(Material.BOOK,"§b回旅途手记"));actions.put(49,"journal");open(p,inv,npcs.nearby(p,id)?id:"",actions);
    }
    private void chapterMenu(Player p,String id){var c=content.chapter(id);if(c==null)throw new IllegalArgumentException("章节不存在");var inv=Bukkit.createInventory(null,27,c.title());var actions=new HashMap<Integer,String>();inv.setItem(4,item(Material.BOOK,"§e"+c.title(),c.introduction()));inv.setItem(11,item(Material.PAPER,"§f查看分步条件","只读，保留在途任务。"));actions.put(11,"chapter-info:"+id);inv.setItem(13,item(Material.LIME_DYE,"§a开始本章","自愿报名剧情；公会委托、职业和技能另行选择。"));actions.put(13,"start:"+id);inv.setItem(15,item(Material.BOOK,"§b返回手记"));actions.put(15,"journal");open(p,inv,"",actions);}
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
    private void sideMenu(Player p){var inv=Bukkit.createInventory(null,54,"千灯纪 · 居民支线");var actions=new HashMap<Integer,String>();int slot=0;for(var side:content.sides){if(slot>=36)break;inv.setItem(slot,item(sideDone(p,side)?Material.ENCHANTED_BOOK:Material.BOOK,(sideDone(p,side)?"§a已完成 · ":sideAvailable(p,side)?"§e":"§7后续 · ")+side.title(),side.introduction(),"委托人："+content.npc(side.npc()).name()));actions.put(slot++,"side:"+side.id());}inv.setItem(49,item(Material.BOOK,"§b回旅途手记"));actions.put(49,"journal");open(p,inv,"",actions);}
    private void routeMenu(Player p){var inv=Bukkit.createInventory(null,27,"千灯纪 · 选择旅途偏好");var actions=new HashMap<Integer,String>();String chosen=ledger.getString(base(p)+".route","");String[] ids={"combat","crafting","exploration","supply","engineering","life"},names={"讨伐与战斗","装备与制造","探索与旅行","后勤与供货","工程与建造","生活与记录"};Material[] icons={Material.IRON_SWORD,Material.ANVIL,Material.COMPASS,Material.CHEST,Material.BRICKS,Material.WRITABLE_BOOK};for(int i=0;i<ids.length;i++){inv.setItem(10+i,item(icons[i],(chosen.equals(ids[i])?"§a当前 · ":"§e")+names[i],"点击只选择旅途偏好，不自动接单，不改变职业。","之后可随时改选；原委托继续保留。"));actions.put(10+i,"choose:"+ids[i]);}inv.setItem(22,item(Material.BOOK,"§b回旅途手记"));actions.put(22,"journal");open(p,inv,"",actions);}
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
        try{String[] a=action.split(":",3);switch(a[0]){case "close"->{}case "journal"->journalMenu(p);case "status"->command(p,new String[]{"world","story","status"});case "sides"->sideMenu(p);case "routes"->routeMenu(p);case "choose"->{choose(p,a[1],false);journalMenu(p);}case "storage"->{plugin.openAdventurePage(p,AdventureMenuModel.Page.STORAGE,"");}case "commission"->plugin.taskMarket().routes().open(p,"",1);case "npc"->npcMenu(p,a[1]);case "chapter"->chapterMenu(p,a[1]);case "chapter-info","side"->info(p,a[1],false);case "start"->start(p,a[1],false);case "talk"->{talk(p,a[1],a[2],false);npcMenu(p,a[1]);}case "offer"->offerMenu(p,a[1]);case "offer-info"->plugin.taskMarket().routes().command(p,new String[]{"tasks","info",a[1]});case "accept"->{writeAllowed(p);plugin.guild().command(p,new String[]{"guild","accept",a[1]});}default->throw new IllegalArgumentException("菜单动作已失效，重新打开手记。");}}
        catch(RuntimeException invalid){plugin.communication().error(p,"STORY_ACTION_DENIED",invalid.getMessage(),false,"/mycli world story status");}}
    @EventHandler public void drag(InventoryDragEvent event){var menu=menus.get(event.getWhoClicked().getUniqueId());if(menu!=null&&menu.inventory==event.getView().getTopInventory()&&event.getRawSlots().stream().anyMatch(i->i<menu.inventory.getSize()))event.setCancelled(true);}
    @EventHandler public void close(InventoryCloseEvent event){var m=menus.get(event.getPlayer().getUniqueId());if(m!=null&&m.inventory==event.getInventory())menus.remove(event.getPlayer().getUniqueId());}
    @EventHandler public void quit(PlayerQuitEvent event){menus.remove(event.getPlayer().getUniqueId());frozen.remove(event.getPlayer().getUniqueId());removeBar(event.getPlayer().getUniqueId());}
    @EventHandler public void disable(PluginDisableEvent event){if(event.getPlugin()==plugin){for(UUID id:Set.copyOf(bars.keySet()))removeBar(id);menus.clear();recentHostileHits.clear();creditedHostileKills.clear();lastKillCreditTick.clear();}}
}
