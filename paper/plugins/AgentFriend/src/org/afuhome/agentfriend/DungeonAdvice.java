package org.afuhome.agentfriend;

import com.google.gson.*;
import java.util.*;

/** Presentation of server observations only. Never starts a run, changes a
 * frozen task, spends mana, awards progress or polls an unavailable dungeon. */
final class DungeonAdvice {
    private DungeonAdvice() { }
    record Request(String[] args,boolean json,boolean verbose,int page,String confirmation) { }
    static final class Usage extends IllegalArgumentException {
        final String nextCommand;
        Usage(String message,String nextCommand){super(message);this.nextCommand=nextCommand;}
    }
    static String[] menuArgs(String action,String id,String difficulty){
        return switch(action){
            case "start"->new String[]{"dungeon",action,id,difficulty};
            case "leave"->new String[]{"dungeon",action};
            default->new String[]{"dungeon",action,id};
        };
    }
    static Request parse(String[] raw){
        List<String> words=new ArrayList<>();boolean json=false,verbose=false;int page=1;boolean seenPage=false;String confirmation=null;
        for(int i=0;i<raw.length;i++){
            String word=raw[i];
            if(word.equals("--json")){if(json)throw new IllegalArgumentException("--json不可重复");json=true;}
            else if(word.equals("--verbose")){if(verbose)throw new IllegalArgumentException("--verbose不可重复");verbose=true;}
            else if(word.equals("--confirm")){
                if(confirmation!=null||++i>=raw.length||!raw[i].matches("[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}"))
                    throw new IllegalArgumentException("--confirm 需要原入场凭据编号");
                confirmation=raw[i];
            }
            else if(word.equals("--page")){if(seenPage||++i>=raw.length)throw new IllegalArgumentException("--page需要正整数");seenPage=true;try{page=Integer.parseInt(raw[i]);}catch(NumberFormatException e){throw new IllegalArgumentException("--page需要正整数");}if(page<1||page>100)throw new IllegalArgumentException("页码需为1–100");}
            else if(word.startsWith("--"))throw new IllegalArgumentException("未知选项："+word);
            else words.add(word);
        }
        if(words.isEmpty())words.add("dungeon");
        if(words.size()==1)words.add("list");
        String action=words.get(1).toLowerCase(Locale.ROOT);words.set(0,"dungeon");words.set(1,action);
        if(Set.of("abandon","cancel","quit").contains(action))throw new Usage("副本退出用 leave，不是放弃任务；留在原地，不自动回城。返城用 /mycli cast home，成功耗6魔力","/mycli dungeon leave");
        if(!Set.of("list","info","travel","enter","exit","start","join","status","resume","rejoin","leave","claim","menu","choose").contains(action))throw new IllegalArgumentException("未知动作；用 dungeon --help 分页查看");
        int size=words.size();
        boolean valid=switch(action){case "list","resume","leave"->size==2;case "info","travel","enter","exit"->size==3;case "choose"->size==3||size==4;case "join"->size==3||size==5;case "rejoin"->size==4;case "start"->size==3||size==4;default->size==2||size==3;};
        if(!valid){
            if(action.equals("leave"))throw new Usage("leave 不带地点ID，只退出本人当前场次并留在原地；回城另用 /mycli cast home，成功耗6魔力","/mycli dungeon leave");
            throw new IllegalArgumentException("参数数量不符；先查该动作的 --help");
        }
        if (action.equals("choose") && size==4) {
            if(!Set.of("escort","seal").contains(words.get(2))||!words.get(3).matches("[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}"))
                throw new Usage("从本场首室进度复制路线命令","/mycli dungeon status sunken_dynasty --json");
        } else if (action.equals("choose")) {
            try { BeaconExpedition.Token.parse(words.get(2)); }
            catch (IllegalArgumentException e) { throw new Usage("从本人当前场次的 chapter.options 复制选择命令", BeaconExpedition.STATUS + " --json"); }
        } else if(size>=3&&!words.get(2).matches("[a-z0-9_]{1,32}"))throw new IllegalArgumentException("地点ID需从 dungeon list 选择");
        if(action.equals("rejoin")&&!words.get(3).matches("[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}"))
            throw new Usage("从本人当前场次复制回场命令","/mycli dungeon status "+words.get(2)+" --json");
        if(action.equals("join")&&size==5&&(confirmation!=null||
                words.subList(3,5).stream().anyMatch(word->!word.matches("[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}"))))
            throw new IllegalArgumentException("加入同伴原场次需要当前场次和同伴的完整 UUID");
        if(action.equals("start")&&size==4&&!Set.of("normal","adventure","apocalypse").contains(words.get(3)))throw new IllegalArgumentException("难度为normal、adventure、apocalypse");
        if(seenPage&&!action.equals("list"))throw new IllegalArgumentException("--page只用于地点列表");
        if(confirmation!=null&&!Set.of("enter","start","join").contains(action))throw new IllegalArgumentException("--confirm 只用于 enter、start 或 join");
        if(json&&action.equals("menu"))throw new IllegalArgumentException("此旧界面暂不支持--json，本次未打开；使用 dungeon menu");
        return new Request(words.toArray(String[]::new),json,verbose,page,confirmation);
    }
    record Preparation(int stars,int recommendedLevel,String equipment,String party) { }
    record Outing(String id,int level,boolean claimed,long lastEnded) {
        static Comparator<Outing> orderFor(int playerLevel) {
            return Comparator.comparingInt((Outing route)->Math.max(0,route.level-playerLevel-2))
                .thenComparing(Outing::claimed)
                .thenComparingInt(route->Math.abs(route.level-playerLevel))
                .thenComparingLong(Outing::lastEnded)
                .thenComparing(Outing::id);
        }
    }
    static Preparation preparation(String id,int minimumLevel) {
        Preparation guide = switch(id) {
            case "undead_crypt" -> new Preparation(3,8,"铁制武器、铁甲、盾、熟食16、火把16","可单人；2–3人更稳：坦克或近战＋输出，有治疗更稳");
            case "creeping_crypt" -> new Preparation(3,10,"铁制武器、完整铁甲、盾、熟食16；准备解毒或治疗","可单人；建议坦克＋输出＋牧师，注意毒与远程敌人");
            case "bunker" -> new Preparation(4,12,"附魔铁制或钻石装备、盾、远程武器与弹药、熟食32","可单人；建议3–4人，坦克承伤、牧师恢复、输出清场");
            case "illager_camp" -> new Preparation(2,6,"近战与远程各一、铁甲、盾、熟食16","可单人；建议近战或坦克＋输出，用盾应对弩箭");
            case "corsair_cove" -> new Preparation(2,7,"盾、远程武器、熟食","沿船舱逐段推进，先用掩体隔开弩手，再接近持斧敌人");
            case "deep_mineworks" -> new Preparation(3,9,"盾、火把、牛奶或治疗","沿矿道楼梯结队下降，先清洞穴蜘蛛，再处理远处的骷髅");
            case "sunken_dynasty" -> new Preparation(3,9,"盾、熟食、近战武器","利用墓室转角挡箭，把尸壳引到同一侧再集火");
            case "tide_sanctum" -> new Preparation(3,10,"盾、弓箭、治疗补给","先找岸边掩体，分开处理溺尸和投药的女巫");
            case "winter_manor" -> new Preparation(3,10,"盾、牛奶或治疗、弓箭","绕过走廊转角再交战，队友照看后排，优先清女巫");
            case "jungle_covenant" -> new Preparation(3,11,"盾、解毒补给、远程武器","沿通道接近祭坛，先解决女巫，再集中处理接近的蜘蛛");
            case "sky_watch" -> new Preparation(4,12,"盾、弓箭、熟食","上梯前先压制高处射手，站在平台内侧接敌");
            case "frost_keep" -> new Preparation(4,13,"盾、远程武器、治疗补给","先找掩体避箭，寒霜守望者蓄力时横移出霜线");
            case "ember_foundry" -> new Preparation(4,14,"抗火补给、盾、弓箭","先清烈焰人，近战绕到熔火监工侧后方躲开横扫");
            case "void_citadel" -> new Preparation(5,16,"附魔护甲、远程武器、解毒和治疗补给","高处射手与女巫会同时施压，分人封住楼梯并清后排");
            default -> new Preparation(2,Math.max(5,minimumLevel),"铁制武器、铁甲、盾、熟食16；至少准备一项战斗技能","可单人；建议坦克或近战＋输出，牧师提供恢复");
        };
        return new Preparation(guide.stars(),Math.max(minimumLevel,guide.recommendedLevel()),guide.equipment(),guide.party());
    }
    static String skill(String role) {
        return switch(role) {
            case "warrior" -> "战士：sword_parry防护、sword_thrust近战";
            case "mage" -> "法师：远程输出与控制；当前可用技用 /mycli skills list 查询";
            case "priest" -> "牧师：healer_mend恢复、priest_blessing团队增益";
            case "tank" -> "坦克：tank_taunt吸引仇恨、tank_bastion防护";
            case "knight" -> "骑士：fortify防护承伤；后续节点用 /mycli skills list 查询";
            case "cleric" -> "牧师：mend恢复；范围治疗等后续节点用 /mycli skills list 查询";
            case "ranger" -> "游侠：hunter_mark标记目标，配合弓箭输出";
            case "beastmaster" -> "驯兽师：beast_call野性攻击；有效目标用技能详情查询";
            case "engineer" -> "工程师：deploy_turret机巧攻击；保持目标在技能范围内";
            default -> "先选职业；学习→准备→装备合适武器→施放，技能名称从 skills status 查";
        };
    }
    private static boolean yes(Map<String,?> f,String k){return Boolean.TRUE.equals(f.get(k));}
    private static String text(Map<String,?> f,String k){return Objects.toString(f.get(k),"");}
    private static long number(Map<String,?> f,String k){return f.get(k) instanceof Number n?Math.max(0,n.longValue()):0;}

    static String absenceReason(boolean online,boolean available) {
        return available?"all_outside_site":online?"no_available_participants":"all_offline";
    }

    /** An owned run's next world action and its separate, read-only status command. */
    static void runStep(Map<String,Object> out,String id,Map<String,?> facts) {
        if(!yes(facts,"participant"))return;
        var step=new LinkedHashMap<String,Object>();
        String check="/mycli dungeon status "+id+" --json",command="",kind,action;
        String phase=text(facts,"phase"), pause=text(facts,"pauseReason");
        if(yes(facts,"faulted")) {
            kind="recover_fault";command="/mycli dungeon resume";
            action="场次因故障暂停。保留原场次，故障处理后用 resume 核对一次；无需重新开场。";
        }else if(phase.equals("returning")) {
            kind="await_settlement";
            action="房间已清，系统正在登记原场次奖励；在下一条结算通知后查询状态。";
        }else if(yes(facts,"downed")) {
            kind="await_rescue";
            action="你已倒地，请等队友救援或存档点恢复，无需移动或重新开场。";
        }else if(yes(facts,"returnAllowed")) {
            kind="return_to_run";
            String runId=text(facts,"runId");
            command="/mycli dungeon rejoin "+id+" "+runId;
            step.put("runId",runId);step.put("returnBy",number(facts,"returnBy"));
            step.put("world",facts.get("world"));step.put("near",facts.get("checkpoint"));step.put("command",command);
            action="在回场截止前申请返回原场次的安全存档点。可以跨维度；进度保留。";
        }else if(yes(facts,"paused")) {
            step.put("returnBy",number(facts,"returnBy"));
            if(!yes(facts,"playable")) {
                kind="restore_body";
                action="先让原身体恢复为可行动的生存状态，再在期限内返回。原场次仍保留。";
            }else if(pause.equals("waiting_for_teammate")) {
                kind="await_teammate";
                action="等待队友回来，避免另开一场。回场期限见 returnBy。";
            }else if(yes(facts,"atSite")) {
                kind="await_unpause";
                action="已返回遗迹范围，等待系统继续原场次；收到续接通知后再查。";
            }else {
                kind="return_to_run";
                step.put("world",facts.get("world"));step.put("near",facts.get("checkpoint"));
                action="在截止前沿公开通路回到原场次遗迹范围。存档点坐标只用于定位；回场会自动续接，无需重开。";
                if(!yes(facts,"sameWorld"))action="先通过正常维度通道返回 "+text(facts,"world")+"。"+action;
            }
        }else if(phase.equals("muster")||phase.equals("retrying")) {
            kind=phase.equals("muster")?"await_muster":"await_checkpoint";
            step.put("checkAfter",facts.get("checkAfter"));
            action=phase.equals("muster")?"等待本次集结完成，再按原场次下一步行动。":"正在从原存档点恢复，等待恢复。";
        }else if(!yes(facts,"insideCombatArea")) {
            kind="reach_room";
            step.put("world",facts.get("world"));step.put("bounds",facts.get("combatBounds"));
            action="沿通道走进当前房间的可站立区域。到达房间范围即可，无需踩到中心方块。";
            if(!yes(facts,"sameWorld"))action="先通过正常维度通道返回 "+text(facts,"world")+"。"+action;
            if (yes(facts,"sameWorld") && yes(facts,"atSite") && facts.get("waypoint") instanceof List<?> waypoint) {
                step.put("runId", facts.get("runId"));
                step.put("waypoint", waypoint);
                action="先沿廊道走到路点 "+waypoint+"，到达后刷新原场次状态再走下一段。";
            }
            if(!text(facts,"routeHint").isBlank())action+=" 路线："+text(facts,"routeHint");
        }else if(phase.equals("fighting")) {
            kind="defeat_enemies";
            action="击败当前房间的场次敌人；查询状态不会推进战斗。";
        }else if(!text(facts,"objective").isBlank()) {
            kind="room_objective";
            action=text(facts,"objective");
        }else {
            kind="await_room";
            action="已在当前房间，等待敌人出现或场次通知。";
        }
        step.put("kind",kind);
        out.put("nextStep",step);out.put("nextAction",action);
        out.put("nextCommand",command);out.put("statusCommand",check);
    }

    static Map<String,Object> evaluate(String id,String name,Map<String,?> f) {
        if(!id.matches("[a-z0-9_]{1,32}"))throw new IllegalArgumentException("invalid dungeon id");
        String base="/mycli dungeon ",state,reason,action,command;long retry=0;
        if(!yes(f,"configured")) {
            state="unavailable";reason="DUNGEON_UNAVAILABLE";
            action="此地点当前不可用；不要原地等待或重复开场，改选其他地点。原任务与进度保留。";command=base+"list";
        }else if(yes(f,"pendingReward")) {
            state="claimable";reason="REWARD_PENDING";
            action="已有真实待领奖凭据，直接结算；无需重新开场或再清一轮。";command=base+"claim "+id;
        }else if(yes(f,"participant")) {
            String phase=text(f,"phase");
            if(yes(f,"faulted")) {
                state="fault_paused";reason="DUNGEON_FAULT_PAUSED";
                action="原场次因服务故障暂停；等待不会推进。保留进度，联系服主；故障处理后本人只尝试一次 resume，再查状态。";command=base+"status "+id;
            }else if(yes(f,"paused")) {
                state="paused";reason="RETURN_TO_RUN";
                action="原场次等待成员回场；按房间坐标返回，勿另开一场。";command=base+"status "+id;
            }else if(phase.equals("returning")) {
                state="returning";reason="RETURN_AND_SETTLE";
                action="房间已清，系统正在登记真实参战奖励；无需返回首室。";command=base+"status "+id;
            }else if(phase.equals("fighting")) {
                state="fighting";reason="DEFEAT_ROOM_ENEMIES";
                action="前往当前房间 "+text(f,"target")+"，击败剩余 "+number(f,"remainingMobs")+" 个场次敌人；仅查询不会清怪。";command=base+"status "+id;
            }else if(phase.equals("muster")) {
                state="muster";reason="MUSTER_STARTED";
                action="已开场，等待这次10秒集结完成；遗迹内装备达标的同伴自动参战，中途可加入或离开。无需 join 或重复 start。";command=base+"status "+id;
            }else {
                state="moving";reason="REACH_NEXT_ROOM";
                action="沿实际通道进入当前房间 "+text(f,"target")+"，到场才会触发战斗；不要在上一室等刷怪。";command=base+"status "+id;
            }
        }else if(yes(f,"otherActivity")) {
            state="blocked";reason="ANOTHER_ACTIVITY_ACTIVE";
            action="你仍在另一场活动，先处理原场次；本查询不会替你退出或重复开场。";command=base+"status";
        }else if(yes(f,"resetFailed")) {
            state="fault_paused";reason="SITE_RESET_FAULT";
            action="场地恢复记录需要服主检查，请改选其他遗迹。";command=base+"list";
        }else if(yes(f,"resetPending")) {
            state="cooldown";reason="SITE_RESET_PENDING";
            action="请全队先离开遗迹，等待地形复原，再回首室开场。";command=base+"status "+id;
        }else if(!text(f,"admissionReason").isEmpty()) {
            state="requirements";reason=text(f,"admissionReason");
            action=text(f,"admissionHint");command=text(f,"admissionCommand");
        }else if(yes(f,"occupied")) {
            if(yes(f,"joinable")) {
                state="joinable";reason="PARTY_MUSTER_OPEN";
                if(yes(f,"atStation")){
                    action="已有队伍。走到"+text(f,"stationName")+"石钮 "+text(f,"stationButton")+" 并按使用键，抵达后按本场条件自动入队。";command=base+"enter "+id;
                }else{
                    action="此处有正在进行的共同挑战；达标或确认缺装风险后可自动同队。";command=base+"info "+id;
                }
            }else {
                state="occupied";reason="DUNGEON_OCCUPIED";
                long etaSec=number(f,"estimatedFreeSeconds");
                long maxSec=number(f,"occupiedRemainingSeconds");
                String occPhase=text(f,"occupiedPhase");
                boolean occPaused=yes(f,"occupiedPaused");
                retry=etaSec>0?etaSec*1000L:0L;
                if(occPaused&&etaSec>0) {
                    action="当前场地有暂停中的场次等待原队员回场，若无人续接预计约 "+etaSec+" 秒后自动释放；可先探索其他空闲地点再回头。";
                }else if(maxSec>0) {
                    action="已有队伍进行中（阶段："+(occPhase.isEmpty()?"fighting":occPhase)+"，本场最迟约 "+maxSec+" 秒后结束）；不要在场外死等，可先改选空闲地点。";
                }else {
                    action="已有队伍进行中，你尚未参战；不要在场外等刷新，改选空闲地点。";
                }
                command=base+"list";
            }
        }else if(number(f,"cooldownMs")>0) {
            state="cooldown";reason="DUNGEON_COOLDOWN";retry=number(f,"cooldownMs");
            action="场地还需 "+(retry+999)/1000+" 秒恢复。可先整备或改选空闲地点，不要连续查询或反复 start。";command=base+"list";
        }else if(yes(f,"atFirstRoom")) {
            state="ready";reason="DUNGEON_IDLE_READY";
            action="空闲可开；active=false 只表示尚未开场。你已到首室，可选普通难度开始。";command=base+"start "+id+" normal";
        }else if(yes(f,"atStation")){
            state="approach";reason="USE_TRAILHEAD";
            action="已到"+text(f,"stationName")+"。沿铺装和地灯走到石钮 "+text(f,"stationButton")+"，按使用键进入首室，再选难度。";command=base+"enter "+id;
        }else if(yes(f,"nearStation")){
            state="approach";reason="WALK_TO_TRAILHEAD";
            action="沿遗迹外庭走到"+text(f,"stationName")+" "+text(f,"stationLanding")+"；进入铺装路后沿地灯走到石钮。";command=base+"info "+id;
        }else if(!text(f,"stationName").isEmpty()){
            state="travel";reason="TRAVEL_TO_TRAILHEAD";
            action="前往"+text(f,"stationName")+"，沿铺装和地灯到入口牌，靠近石钮后按使用键进入。";command=base+"travel "+id;
        }else if(yes(f,"atSite")||yes(f,"nearApproach")) {
            state="approach";reason="WALK_TO_FIRST_ROOM";
            action="已在遗迹附近；先核对实际入口和通路，再到首室 "+text(f,"firstRoom")+" 并 start。附近不等于已进入，首室坐标不是入口；不要重复传送或原地等待。";command=base+"info "+id;
        }else {
            state="travel";reason="TRAVEL_TO_DUNGEON";
            action="空闲可开；可先 travel 到配置落点（需8魔力，可能只是遗迹外围），再找实际入口、沿通道到首室 "+text(f,"firstRoom")+" 并 start。传送成功不证明已到入口或进入首室。";command=base+"travel "+id;
        }
        if(f.containsKey("loadoutReady")&&!yes(f,"loadoutReady")&&Set.of("ready","approach","joinable","travel").contains(state))
            action+=" 建议补齐："+text(f,"missingLoadout")+"。可以确认缺装风险后入场。";
        var out=new LinkedHashMap<String,Object>();out.put("state",state);out.put("reason",reason);out.put("name",name);
        out.put("available",yes(f,"configured"));out.put("activeMeaning","是否已有开启的场次，不代表是否开放");
        if(yes(f,"occupied")&&!yes(f,"participant")) {
            for(String key:List.of("occupiedPhase","occupiedPaused","occupiedParticipants","occupiedRemainingSeconds","estimatedFreeSeconds","estimatedFreeAt"))
                if(f.containsKey(key))out.put(key,f.get(key));
        }
        out.put("nextAction",action);out.put("nextCommand",command);out.put("retryAfterMs",retry);
        out.put("retryPolicy",retry>0?"到期后查询一次；不自动重放开场":"按下一步处理；不自动重放消耗动作");
        out.put("waitAtEntrance",false);return out;
    }
    static JsonObject attach(JsonObject original,Map<String,Object> advice) {
        if(original.has("ready")&&original.get("ready").getAsBoolean())return original;
        JsonObject out=original.deepCopy();out.addProperty("phase",advice.get("state").toString());out.addProperty("reason",advice.get("reason").toString());
        out.addProperty("summary",advice.get("name")+"："+label(advice.get("state").toString()));
        out.addProperty("nextAction",advice.get("nextAction").toString());out.addProperty("nextCommand",advice.get("nextCommand").toString());
        // Keep the full preparation card behind dungeon info; repeating the
        // same instructions at task/guild/status layers wastes context and can
        // force an otherwise small task receipt into a second pagination call.
        Map<String,Object> brief=new LinkedHashMap<>();
        for(String key:List.of("state","recommendedLevel","playerCombatLevel","currentEquipment","retryAfterMs"))if(advice.containsKey(key))brief.put(key,advice.get(key));
        out.add("adventure",new Gson().toJsonTree(brief));return out;
    }
    static String label(String state){return switch(state){case "unavailable"->"暂不可用，改选其他地点";case "claimable"->"有待领奖凭据";case "fault_paused"->"故障暂停，保留进度";case "paused"->"原场次已暂停，进度保留";case "cooldown"->"场地冷却";case "occupied"->"其他队伍进行中";case "ready","travel","approach"->"空闲可开";case "fighting"->"正在清怪";case "returning"->"正在登记结算";case "moving"->"前往下一室";case "objective"->"本段有可操作目标";case "muster","joinable"->"队伍正在集结";default->"按下一步处理";};}
}
