package org.afuhome.agentfriend;

import java.util.*;
import com.google.gson.JsonObject;
import com.google.gson.JsonPrimitive;

/** Advice only: never enrolls, teleports, spends mana or supplies quest evidence. */
final class TrialGuide {
    static final String GROUP_RULE = "party_on_platform";
    static final String STATUS="/mycli arena status", TRAVEL="/mycli goto arena";
    static Set<UUID> acceptedParty(UUID starterId, JsonObject party) {
        Set<UUID> allowed = new HashSet<>();
        allowed.add(starterId);
        if (party == null || !(party.get("inParty") instanceof JsonPrimitive confirmed)
                || !confirmed.isBoolean() || !confirmed.getAsBoolean() || !party.has("members")
                || !party.get("members").isJsonArray()) return allowed;
        for (var member : party.getAsJsonArray("members")) {
            if (!member.isJsonPrimitive() || !member.getAsJsonPrimitive().isString()) continue;
            String value = member.getAsString();
            try {
                UUID id = UUID.fromString(value);
                if (id.toString().equalsIgnoreCase(value)) allowed.add(id);
            } catch (IllegalArgumentException invalid) {
                // A malformed roster row never grants admission.
            }
        }
        return allowed;
    }

    static Set<UUID> absent(UUID starter, Set<UUID> accepted, Collection<UUID> checkedIn) {
        var pending = new HashSet<>(accepted);
        pending.remove(starter);
        pending.removeAll(checkedIn);
        return Set.copyOf(pending);
    }

    static long entryCooldown(long now, long globalDeadline, long personalDeadline) {
        return Math.max(0L, Math.max(globalDeadline, personalDeadline) - now);
    }

    static boolean firstHuntContinuation(boolean stillNeedsPractice, boolean firstChapterComplete, boolean established,
                                         boolean clearedFirstFloor, boolean clearedSecondFloor, boolean practiceClear) {
        // Older builds kept only the most recent run outcome. The Act I and first-floor ledgers survive later defeats.
        return !stillNeedsPractice && !established && clearedFirstFloor && !clearedSecondFloor
                && (practiceClear || firstChapterComplete);
    }

    enum Opening {
        OPEN, COOLDOWN, IN_PROGRESS, UNAVAILABLE
    }

    static Opening opening(boolean built, boolean active, long cooldownMs) {
        if (!built) return Opening.UNAVAILABLE;
        if (active) return Opening.IN_PROGRESS;
        return cooldownMs > 0 ? Opening.COOLDOWN : Opening.OPEN;
    }

    static String idleDescription(Opening opening) {
        return switch (opening) {
            case OPEN -> "目前空闲，达标玩家可主动开场，无需等服务器公告";
            case COOLDOWN -> "目前冷却中，结束后可主动开场";
            case UNAVAILABLE -> "当前未开放";
            case IN_PROGRESS -> "已有队伍挑战";
        };
    }
    record Facts(boolean built,boolean participant,boolean active,boolean paused,boolean spawned,boolean cleared,
                 int floor,int selfFloor,int remaining,int maxFloor,boolean observer,boolean canAct,boolean downed,
                 boolean inOtherActivity,boolean nearEntrance,double mana,long cooldownMs,List<String> missing) { }
    static Map<String,Object> next(Facts f){
        return next(f,false);
    }
    static Map<String,Object> next(Facts f,boolean practice){
        return next(f, practice, 1);
    }
    static Map<String,Object> next(Facts f,boolean practice,int targetFloor){
        String reason,action,command;boolean worldAction=false;
        if(!f.built()){reason="trial_unavailable";action="试炼场尚未开放，先选其他冒险";command="/mycli dungeon list";}
        else if(f.observer()){reason="observer";action="观战账号不能开场或参赛；请用本人存活的生存角色";command="/mycli status";}
        else if(f.downed()){reason="downed";action="已倒地，等待队友4格内停留10秒或清层救援；不要退出或传送";command=STATUS;worldAction=true;}
        else if(!f.canAct()){reason="actor_unavailable";action="当前角色不能行动；先完成重生并恢复为存活的生存角色，不重复开场";command="/mycli status";}
        else if(f.participant()){
            if(f.paused()){reason="waiting_reconnect";action="本场暂停等待队友重连；不要重新开场";}
            else if(f.selfFloor()!=f.floor()){reason="participant_outside_floor";action="本人离开登记楼层；记录当前楼层并联系服主，不凿墙或重新开场";}
            else if(f.cleared() && practice){reason="wait_return";action="首战练习已完成，正在返回入口平台。补齐护甲后可在普通挑战中继续第二层。";}
            else if(f.cleared() && f.floor()==f.maxFloor()){reason="wait_return";action="全部通关，正在结算并自动返回入口平台；奖励保存在个人箱子，不要重复开场";}
            else if(f.cleared()){reason="wait_next_floor";action=f.floor()==7?"驿站可补给；用 /mycli arena next 提前出发":"本层已清，现场队员立即恢复；约10秒自动下楼";}
            else if(!f.spawned()){reason="wait_spawn";action="已参赛，等待本层刷怪，不重复start";}
            else{reason="fight_remaining";action="第"+f.floor()+"/"+f.maxFloor()+"层，尚有"+f.remaining()+"只；攻击实际可见敌人，清层后"+(practice?"返回入口平台":"自动下楼");worldAction=true;}
            command=STATUS;
        }else if(f.inOtherActivity()){reason="other_activity";action="仍在遗迹或竞技场中；先核对并本人决定完成或退出，不混入试炼场";command="/mycli status";}
        else if(f.active()){reason="trial_busy";action="已有队伍挑战，不能加入另一场；先选其他遗迹，不在入口反复start";command="/mycli dungeon list";}
        else if(f.cooldownMs()>0){reason="trial_cooldown";action="试炼开场冷却还剩"+((f.cooldownMs()+999)/1000)+"秒，先做其他冒险";command="/mycli dungeon list";}
        else if(!f.missing().isEmpty() && f.nearEntrance()){reason="equipment_warning";action="第"+targetFloor+"层开场，缺少"+String.join("、",f.missing())+"。可先补给，或发起集结后确认缺装入场。";command="/mycli arena start";}
        else if(!f.nearEntrance()){
            if(f.mana()<0){reason="mana_unknown";action="入口传送需6魔力，当前读数未知；先核对状态，不重复传送";command="/mycli status";}
            else if(f.mana()<6){reason="travel_mana_required";action="沿入口桥走进主世界 world（-590,91,-314）的集合平台；传送需6魔力，当前不足";command="/mycli status";worldAction=true;}
            else{reason="reach_trial_entrance";action="可直接传送到主世界 world（-590,91,-314）的试炼塔集合平台，成功才耗6魔力。creeping_crypt是另一处遗迹";command=TRAVEL;}
        }else{reason="ready_to_start";action="已到集合平台。发起人与同平台的已组队队友可免费入场，装备不足会先点名，可再确认。桥上不计入队伍。本队从第"+targetFloor+"层开场。清层恢复并自动下楼，全部通关自动返回入口平台。";command="/mycli arena start";}
        var out=new LinkedHashMap<String,Object>();out.put("reason",reason);out.put("nextAction",action);out.put("nextCommand",command);
        var opening = opening(f.built(), f.active(), f.cooldownMs());
        out.put("startAvailability", opening.name().toLowerCase(Locale.ROOT));
        out.put("startDescription", idleDescription(opening));
        out.put("startPolicy", "player_initiated");
        out.put("verifyCommand",STATUS);out.put("requiresWorldAction",worldAction);out.put("queryOnly",true);
        out.put("canStart",reason.equals("ready_to_start")||reason.equals("equipment_warning"));out.put("entryMana",0);out.put("travelMana",6);out.put("checkpointMana",8);
        out.put("groupRule",GROUP_RULE);out.put("missingEquipment",f.missing());
        out.put("requiredEquipment",DungeonLoadoutRules.REQUIREMENTS);
        if(f.cooldownMs()>0)out.put("retryAfterMs",f.cooldownMs());return out;
    }
    static boolean goal(GuildManager.Goal goal){return Set.of(GuildManager.Goal.FLOOR,GuildManager.Goal.PARTY_FLOOR,
        GuildManager.Goal.FAST_FLOOR,GuildManager.Goal.NO_DEATH,GuildManager.Goal.LIGHT_FLOOR,GuildManager.Goal.STONE_FLOOR,
        GuildManager.Goal.WITCH_KILLS,GuildManager.Goal.CLAIMS).contains(goal);}
    static String route(){return "试炼塔集合平台在主世界 world（-590,91,-314），先 /mycli arena status；/mycli goto arena 直达平台（6魔力）。"
        +"推荐"+DungeonLoadoutRules.REQUIREMENTS+"。已接受组队的队友到围墙内集合，或一人单独开场。使用菜单开始或 /mycli arena start；有缺装时先点名，再点菜单确认或用回执中的 confirm 命令入场。桥上不计入队伍。一般从第1层开场。首战练习清层后回入口，全队符合新手续练条件时，普通挑战从第2层继续。正式挑战清层自动下楼，全部通关自动返回入口平台，奖励在个人箱。已解锁第7层驿站可用 arena rest（8魔力）。";}
}
