package org.afuhome.agentfriend;

import java.util.*;

/** Optional encounter beats. No world writes, progression, rewards or receipt authority. */
final class RuinAdventure {
    enum Boon {
        REVEAL("显形 10 秒"), BRAKE("迟缓 5 秒"), DISARM("虚弱 8 秒"), STAGGER("强迟缓 3 秒"), BLIGHT("虚弱并显形 6 秒"), NONE("沿原路线推进");
        final String description;
        Boon(String description) { this.description = description; }
    }

    enum Trial {
        BELL("undead_crypt","送葬人的灯","先到厅心两格内，再退出五格开外棺","倒钟响起时贴近或远离，别站在中圈",Boon.REVEAL),
        SPORES("creeping_crypt","借蛛除孢","第一只先打倒沼骸，留蜘蛛散播解药","毒雾封路时先留一条撤退线",Boon.DISARM),
        CROSSFIRE("bunker","封锁射孔","绕到东侧三格外，再击倒掠夺者","先拆闸门两侧的射手，再压指挥所",Boon.STAGGER),
        FLAG("illager_camp","夜哨截旗","在东侧三格外潜行，再走到厅心两格内","借掩体逐个引出弩哨，留意侧翼",Boon.DISARM),
        DUEL("aincrad_01","引开先锋","先拉到五格外，再靠近一头尸壳两格内","第二课优先掩护队友，领主试刀时侧移",Boon.BRAKE),
        MOOR("corsair_cove","断掉双缆","分别踩到东西两侧三格外，可分头行动","船长急追后慢下来，错身反击",Boon.STAGGER),
        RAIL("deep_mineworks","复电试车","到金脉窗东西任一侧四格外，再击倒洞穴蜘蛛","暴君震地后会露出破绽，留好退路",Boon.REVEAL),
        QUENCH("ember_foundry","逆火淬模","保留至少一只岩浆怪，先灭一只烈焰人","熔甲冷却时贴近监工反攻",Boon.BLIGHT),
        MIRROR("frost_keep","冰镜折光","在北侧三格外潜行，再到南侧三格外","守望者结冰时绕柱，冰解再出手",Boon.REVEAL),
        POLLEN("jungle_covenant","以毒制毒","先击倒蜘蛛，再打倒沼骸","祭仪师扎根时集中进攻，避开毒藤",Boon.DISARM),
        WIND("sky_watch","转动风标","依次过东、南、西侧三格线，可接力","逐风守卫换位快，等停步后再瞄准",Boon.BRAKE),
        VOTE("sunken_dynasty","日晷的抉择","首室清场前投票，护送灯舟或封印日晷","两次短护甲之间有抢攻机会",Boon.NONE),
        TIDE("tide_sanctum","闭气过闸","在厅心两格内潜行，连续两次巡检","祭司潮甲退去后会加速，提前找柱",Boon.STAGGER),
        ECHO("void_citadel","反转回声","先倒流浪者，再在厅心两格内消去回声","留体力避开执政官的第二次追击",Boon.BLIGHT),
        DANCE("winter_manor","午夜邀舞","在厅心两格内按潜行、起身、潜行跳三拍","庄园主会切换舞步，末拍抢攻",Boon.BRAKE);

        final String site,title,objective,tactic;
        final Boon boon;
        Trial(String site,String title,String objective,String tactic,Boon boon){
            this.site=site; this.title=title; this.objective=objective; this.tactic=tactic; this.boon=boon;
        }
    }
    private static final Map<String,Trial> TRIALS = new HashMap<>();
    static { for (Trial t:Trial.values()) TRIALS.put(t.site,t); }
    static RuinAdventure create(String site){
        Trial t=TRIALS.get(site);
        return t==null ? null : new RuinAdventure(t);
    }
    static final String VOTE_SITE = Trial.VOTE.site;
    static final List<String> ROUTES=List.of("escort","seal");
    static String routeLabel(String route) {
        return switch(route) {
            case "escort" -> "护送灯舟 · 甬桥敌人迟缓 5 秒";
            case "seal" -> "封印日晷 · 末室敌人虚弱并显形 6 秒";
            default -> "平票或弃权 · 原路挑战";
        };
    }
    record Step(int dx,int dz,boolean sneaking,boolean huskNear) {
        int square(){return dx*dx+dz*dz;}
    }
    final Trial trial;
    private final Map<UUID,String> votes=new LinkedHashMap<>();
    private int phase;
    private boolean won,missed;
    // The authored installation requires an observed arrival; the pre-install map has no running rail.
    private boolean installed;
    RuinAdventure installed(boolean value){ installed=value; return this; }
    boolean physicalRail(){return installed && trial==Trial.RAIL;}
    boolean needsCart(){return physicalRail() && !won && (phase&1)==0;}
    boolean arrived(){
        if(!needsCart())return false;
        phase|=1;
        return won=phase==3;
    }
    String procession(){
        if(!installed || !voting() || route.isEmpty())return "";
        return route.equals("seal")?"北门金灯下行到王令壁廊，再沿金阶向东":"东门蓝灯下行到双闸水廊，再沿蓝阶向北";
    }
    private String route="";
    private RuinAdventure(Trial t){trial=t;}
    // A second-room branch can be completed by one participant or relayed.
    private boolean bridge;
    String route(){return route;}
    boolean bridge(){return bridge;}
    boolean atBridge(int stage){return stage==1 && voting() && ROUTES.contains(route);}
    void startBridge(){phase=0;bridge=false;}
    boolean bridgeTick(List<Step> team){
        if(bridge||!atBridge(1))return false;
        if(route.equals("escort")){
            for(Step s:team){
                if(s.dx<=-3&&Math.abs(s.dz)<=1)phase|=1;
                if(s.dx>=3&&Math.abs(s.dz)<=1)phase|=2;
            }
            bridge=phase==3;
        }else if(phase==1){
            bridge=team.stream().anyMatch(s->s.sneaking&&s.dz<=-3&&Math.abs(s.dx)<=1);
        }
        return bridge;
    }
    void bridgeDefeat(String kind){
        if(route.equals("seal")&&kind.equals("SKELETON"))phase=1;
    }
    String bridgeStep(){
        if(bridge)return "甬桥支线完成，末室开局额外迟缓";
        if(route.equals("escort"))return switch(phase) {
            case 1 -> "开东闸，往东三格，南北偏差至多一格";
            case 2 -> "开西闸，往西三格，南北偏差至多一格";
            default -> "替灯舟开闸，分别到桥心正东及正西三格";
        };
        return phase==0?"击倒骷髅信使，取回印模":"在桥心正北三格潜行验印，东西偏差至多一格";
    }
    String ending(){
        if(voting())return switch(route){
            case "escort" -> bridge?"双闸升起，测绘师带着完整河图返航。":"灯舟借岸边的暗流驶回码头，河图还缺最后一段。";
            case "seal" -> bridge?"真印迎光，伪造的王令在日晷下显形。":"日晷重归沉寂，印模的来历仍是谜。";
            default -> "众人沿旧路穿过王陵，镜湖上仍漂着两份路书。";
        };
        if(!won)return "遗迹已经打通，仍可再访寻找「"+trial.title+"」的线索。";
        return switch(trial){
            case BELL -> "倒钟的余音照亮石棺，两盏送葬灯一同熄灭。";
            case SPORES -> "蛛网兜住最后一团孢子，暖棚重见天光。";
            case CROSSFIRE -> "射孔接连哑火，堡垒的侧门终于能通行了。";
            case FLAG -> "截下的旗语让公会避开了林道上的伏兵。";
            case DUEL -> "先锋脱离盾阵，第一层的挑战者学会了拉开战线。";
            case MOOR -> "双缆沉海，黑帆离开了它的炮位。";
            case RAIL -> "旧站的指针跳了一格，停运多年的矿车又有了动静。";
            case QUENCH -> "冷渣凝成玻璃，炉壁上露出了工匠的名字。";
            case MIRROR -> "冰镜把雪线的晨光送上了钟楼。";
            case POLLEN -> "一片新叶从毒藤的裂口探了出来。";
            case WIND -> "风标转正，巡航队终于认出了归途。";
            case TIDE -> "闸后第一口新鲜空气涌进了沉船甬管。";
            case ECHO -> "镜像散去，王座上传来的脚步只剩一双。";
            case DANCE -> "午夜的乐曲终于演完，宾客簿多出了最后一拍。";
            default -> throw new IllegalStateException();
        };
    }
    boolean voting(){return trial==Trial.VOTE;}
    boolean won(){return won;}
    String voteOf(UUID voter){return votes.getOrDefault(voter,"");}
    String vote(UUID voter,String choice){
        if(!voting()||!ROUTES.contains(choice)||!route.isEmpty())return "route_closed";
        String previous=votes.putIfAbsent(voter,choice);
        if(previous==null)return "recorded";
        return previous.equals(choice)?"unchanged":"vote_locked";
    }
    void undoVote(UUID voter){votes.remove(voter);}
    private int count(String option,Set<UUID> party){
        return (int)party.stream().filter(id->option.equals(votes.get(id))).count();
    }
    void lock(Set<UUID> party){
        if(!voting()||!route.isEmpty())return;
        int diff=count("escort",party)-count("seal",party);
        route=diff==0?"direct":diff>0?"escort":"seal";
    }
    void unlock(){route="";}
    void beginAttempt(){phase=0;won=false;missed=false;}
    boolean tick(List<Step> team){
        if(won||missed||voting())return false;
        boolean near=false;
        int prior=phase;
        for(Step s:team){
            boolean heart=s.square()<=4;
            switch(trial){
                case BELL -> { if(phase==0&&heart)phase=1; else if(prior==1&&s.square()>=25)won=true; }
                case CROSSFIRE -> { if(s.dx>=3)phase=1; }
                case FLAG -> { if(s.dx>=3&&s.sneaking)phase=1; if(prior==1&&heart)won=true; }
                case DUEL -> { if(s.square()>=25)phase=1; if(prior==1&&s.huskNear)won=true; }
                case MOOR -> { if(s.dx>=3)phase|=1; if(s.dx<=-3)phase|=2; won=phase==3; }
                case RAIL -> { if(!installed&&Math.abs(s.dx)>=4)phase=1; }
                case MIRROR -> { if(s.dz<=-3&&s.sneaking)phase=1; if(prior==1&&s.dz>=3)won=true; }
                case WIND -> {
                    if(prior==0&&s.dx>=3||prior==1&&s.dz>=3)phase=prior+1;
                    if(prior==2&&s.dx<=-3)won=true;
                }
                case TIDE -> { if(heart&&s.sneaking)near=true; }
                case ECHO -> { if(phase==1&&heart)won=true; }
                case DANCE -> {
                    if(heart&&s.sneaking==(prior!=1)){
                        if(prior==2)won=true; else phase=prior+1;
                    }
                }
                default -> { }
            }
        }
        if(trial==Trial.TIDE){won=near&&prior==1; phase=near?1:0;}
        return won;
    }

    boolean defeat(String kind,boolean magmaRemaining) {
        if(won||missed)return false;
        switch(trial){
            case SPORES -> { won=kind.equals("BOGGED"); missed=!won; }
            case CROSSFIRE -> won=phase==1&&kind.equals("PILLAGER");
            case RAIL -> {
                if(kind.equals("CAVE_SPIDER")){
                    if(installed)phase|=2;
                    won=phase==(installed?3:1);
                }
            }
            case QUENCH -> { won=magmaRemaining&&kind.equals("BLAZE"); missed=!magmaRemaining&&!won; }
            case POLLEN -> { if(kind.equals("SPIDER"))phase=1; else if(phase==1&&kind.equals("BOGGED"))won=true; }
            case ECHO -> { if(kind.equals("STRAY"))phase=1; }
            default -> { }
        }
        return won;
    }
    Boon boon(int stage){
        if(voting())return switch(route){
            case "escort" -> stage==1?Boon.BRAKE:Boon.NONE;
            case "seal" -> stage==2?Boon.BLIGHT:Boon.NONE;
            default -> Boon.NONE;
        };
        return won&&stage<=1?trial.boon:Boon.NONE;
    }
    String step(){
        if(won)return "已达成，继续清场";
        if(missed)return "本轮错过，照常清场即可";
        if(!route.isEmpty())return (procession().isEmpty()?"":procession()+"。")+routeLabel(route);
        if(physicalRail())return switch(phase){
            case 1 -> "试车到站，击倒洞穴蜘蛛";
            case 2 -> "已清蜘蛛，踩南侧金轨任一端的亮铜闸，等矿车到站";
            default -> "踩南侧金轨一端的亮铜闸发车，待矿车到站且击倒洞穴蜘蛛";
        };
        if(installed && voting())return "东门蓝灯护送灯舟，北门金灯封印日晷。清场前投票，平票走东门";
        if(phase==0)return trial.objective;
        return switch(trial){
            case BELL -> "退到距厅心五格外";
            case CROSSFIRE -> "击倒掠夺者";
            case FLAG, ECHO -> "回到厅心两格内";
            case DUEL -> "靠近一头尸壳两格内";
            case MOOR -> phase==1?"还差西侧三格线":"还差东侧三格线";
            case RAIL -> "击倒洞穴蜘蛛";
            case MIRROR -> "到南侧三格外";
            case POLLEN -> "击倒沼骸";
            case WIND -> phase==1?"下一站南侧三格线":"最后到西侧三格外";
            case TIDE -> "保持潜行一秒";
            case DANCE -> phase==1?"厅心起身一拍":"厅心再次潜行";
            default -> trial.objective;
        };
    }
    String benefit(){
        return voting()?"首室结束按有效票多数决定，平票沿原路":"首室余敌和次室开场敌人"+trial.boon.description;
    }
    Map<String,Object> view(int stage,String run,UUID viewer,Set<UUID> party,boolean allowed) {
        Map<String,Object> v=new LinkedHashMap<>();
        v.put("id",trial.site);v.put("title",trial.title);v.put("optional",true);
        v.put("objective",atBridge(stage)?bridgeStep():stage>0&&!won&&!voting()?"选做已结束，继续清场":step());
        v.put("state",run==null?"preview":won?"achieved":!route.isEmpty()?"resolved":missed||stage>0?"skipped":"open");
        v.put("benefit",benefit()); v.put("eliteHint",trial.tactic);
        if(voting()){
            if(!route.isEmpty())v.put("bridgeComplete",bridge);
            if(installed && !route.isEmpty())v.put("passage",procession());
            v.put("route",route);v.put("myVote",voteOf(viewer));
            v.put("routes",ROUTES.stream().map(option->{
                var entry=new LinkedHashMap<String,Object>();
                entry.put("id",option);entry.put("label",routeLabel(option));entry.put("votes",count(option,party));
                if(allowed&&run!=null&&party.contains(viewer)&&voteOf(viewer).isEmpty()&&stage==0&&route.isEmpty())
                    entry.put("command","/mycli dungeon choose "+option+" "+run);
                return entry;
            }).toList());
        }
        return v;
    }
    // Snapshot at the existing checkpoint only. Do not replay half-completed gestures on a fresh wave.
    Map<String,Object> save(){
        var ballots=new LinkedHashMap<String,String>();
        votes.forEach((id,value)->ballots.put(id.toString(),value));
        return Map.of("v",1,"site",trial.site,"won",won,"route",route,"votes",ballots,"bridge",bridge);
    }
    static RuinAdventure restore(String site,int stage,int version,String savedSite,boolean won,String route,boolean bridge,Map<String,?> votes){
        RuinAdventure a=create(site);
        if(bridge&&(stage<1||!ROUTES.contains(route))||a==null||version!=1||!site.equals(savedSite)||votes.size()>256
            ||!a.voting()&&(!votes.isEmpty()||!route.isEmpty())
            ||a.voting()&&(won||(stage==0?!route.isEmpty():!Set.of("direct","escort","seal").contains(route))))
            throw new IllegalArgumentException("invalid_adventure_checkpoint");
        for(var e:votes.entrySet()){
            UUID id=UUID.fromString(e.getKey());
            if(!id.toString().equals(e.getKey())||!ROUTES.contains(String.valueOf(e.getValue())))
                throw new IllegalArgumentException("invalid_adventure_ballot");
            a.votes.put(id,e.getValue().toString());
        }
        a.route=route; a.bridge=stage>1&&bridge; a.won=stage>0&&won; return a;
    }
}
