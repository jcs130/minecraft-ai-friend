package org.afuhome.agentfriend;

import com.google.gson.JsonObject;
import java.util.*;
import me.neznamy.tab.api.TabAPI;
import org.bukkit.Bukkit;
import org.bukkit.Location;
import org.bukkit.attribute.Attribute;
import org.bukkit.entity.Player;

/** TAB polls only immutable strings. No Bukkit entity access from TAB's worker.
 * TAB owns sidebar packet diffing; existing name teams and chat remain intact. */
final class RpgTabBridge {
    private final AgentFriendPlugin plugin;
    private final CombatRpg combat;
    private volatile Map<UUID,Map<String,String>> cached=Map.of();
    private static final List<String> FIELDS=List.of(
            "level","xp","profession","floor","rank","goal","visible","health",
            "chapter","guide_dist","mana","companion");
    RpgTabBridge(AgentFriendPlugin plugin,CombatRpg combat){
        this.plugin=plugin;this.combat=combat;
        for(String field:FIELDS)TabAPI.getInstance().getPlaceholderManager().registerPlayerPlaceholder("%qd_"+field+"%",1000,
                p->cached.getOrDefault(p.getUniqueId(),Map.of()).getOrDefault(field,"—"));
    }
    void refresh(){
        var next=new HashMap<UUID,Map<String,String>>();
        var ranks=new HashMap<UUID,Integer>();
        var ranking=combat.ranking();
        for(int i=0;i<ranking.size();i++)ranks.put(ranking.get(i).id(),i+1);
        for(Player p:Bukkit.getOnlinePlayers()){
            if(plugin.isObserver(p))continue;
            var state=combat.state(p);
            boolean nativeMode=plugin.nativeRpg().selected();
            JsonObject nativeState=nativeMode?plugin.nativeRpg().state(p):null;
            String role=combat.profession(p);
            String label=nativeMode&&nativeState!=null&&nativeState.has("className")&&!nativeState.get("className").getAsString().isBlank()
                    ? nativeState.get("className").getAsString()
                    : switch(role){
                        case "knight"->"骑士";case "warrior"->"战士";case "tank"->"坦克";
                        case "mage"->"法师";case "ranger"->"游侠";case "priest","cleric"->"牧师";
                        case "beastmaster"->"驯兽师";case "engineer"->"工程师";
                        default->"见习旅人";
                    };
            String xpStr="—";
            if(state.has("xpToNext")&&state.get("xpToNext").isJsonPrimitive()){
                xpStr=state.get("xpToNext").getAsLong()==0?"已满级":"还需 "+state.get("xpToNext").getAsString();
            }else if(nativeState!=null&&nativeState.has("xpProgress")&&nativeState.has("xpRequired")){
                xpStr=nativeState.has("isMaxLevel")&&nativeState.get("isMaxLevel").getAsBoolean()
                        ?"已满级":nativeState.get("xpProgress").getAsString()+"/"+nativeState.get("xpRequired").getAsString();
            }
            String manaStr="—";
            if(nativeState!=null&&nativeState.has("mana")&&nativeState.get("mana").isJsonObject()){
                var m=nativeState.getAsJsonObject("mana");
                if(m.has("current")&&m.has("max"))manaStr=Math.round(m.get("current").getAsDouble())+"/"+Math.round(m.get("max").getAsDouble());
            }
            String chapter="自由冒险";
            String goal=role.isEmpty()?"选择战斗职业":plugin.dungeonParticipant(p)?"完成当前挑战":"探索千灯纪";
            String dist="打开罗盘指引";
            var story=plugin.worldLife()!=null?plugin.worldLife().story():null;
            if(story!=null){
                String ch=story.activeChapterShortTitle(p);
                var prog=story.currentProgress(p);
                if(!ch.isEmpty())chapter=prog!=null?ch+" "+prog.completed()+"/"+prog.total():ch;
                String g=story.activeGoalSummary(p);
                if(!g.isEmpty())goal=g;
                Location target=story.activeTargetLocation(p);
                if(target!=null&&target.getWorld()!=null){
                    if(target.getWorld().equals(p.getWorld())){
                        dist=directionDistance(p.getLocation(),target);
                    }else{
                        dist="前往 "+worldLabel(target.getWorld().getName());
                    }
                }else if(!ch.equals("自由冒险")){
                    dist="按提示完成";
                }
            }
            if(plugin.guild()!=null&&plugin.guild().hasActiveContract(p)){
                var gs=plugin.guild().progressState(p);
                if(gs.has("title")){
                    String t=gs.get("title").getAsString();
                    int prog=gs.has("progress")?gs.get("progress").getAsInt():0;
                    int tgt=gs.has("target")?gs.get("target").getAsInt():1;
                    goal=trim(t+" "+prog+"/"+tgt,18);
                }
            }
            String companion=plugin.guideCompanionSummary(p);
            var attr=p.getAttribute(Attribute.GENERIC_MAX_HEALTH);
            double maxHp=attr!=null?attr.getValue():20.0;
            var fields=new HashMap<String,String>();
            fields.put("level",Integer.toString(combat.level(p)));
            fields.put("xp",xpStr);
            fields.put("profession",label);
            fields.put("floor",Integer.toString(combat.floor(p)));
            fields.put("rank",ranks.containsKey(p.getUniqueId())?Integer.toString(ranks.get(p.getUniqueId())):"未上榜");
            fields.put("goal",trim(goal,18));
            fields.put("visible","yes");
            fields.put("health",String.format(java.util.Locale.ROOT,"%.0f/%.0f",p.getHealth(),maxHp));
            fields.put("chapter",trim(chapter,18));
            fields.put("guide_dist",trim(dist,18));
            fields.put("mana",manaStr);
            fields.put("companion",trim(companion,18));
            next.put(p.getUniqueId(),Map.copyOf(fields));
        }
        cached=Map.copyOf(next);
    }
    private static String trim(String text,int maxChars){
        if(text==null||text.isEmpty())return "—";
        return text.codePointCount(0,text.length())<=maxChars?text:text.substring(0,text.offsetByCodePoints(0,maxChars-1))+"…";
    }
    private static String directionDistance(Location from,Location to){
        double dx=to.getX()-from.getX(),dz=to.getZ()-from.getZ();
        int dist=(int)Math.round(Math.hypot(dx,dz));
        if(dist<=5)return "就在附近 ("+dist+"m)";
        String dir=Math.abs(dx)>=Math.abs(dz)*2.2?(dx>0?"东":"西")
                :Math.abs(dz)>=Math.abs(dx)*2.2?(dz>0?"南":"北")
                :(dz>0?"南":"北")+(dx>0?"东":"西");
        return "向"+dir+" "+dist+"m →";
    }
    private static String worldLabel(String name){
        return switch(name){case "aincrad"->"起始之城";case "world_nether"->"下界";case "world_the_end"->"末地";case "cloud_citadel","qiandengji:cloud_citadel"->"千灯云城";default->"千灯世界";};
    }
    void close(){for(String field:FIELDS)TabAPI.getInstance().getPlaceholderManager().unregisterPlaceholder("%qd_"+field+"%");cached=Map.of();}
}
