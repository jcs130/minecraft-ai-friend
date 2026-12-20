package city.qideng.guild;

import java.util.*;
import static city.qideng.guild.Ledger.*;

/** Aggregate state stays with Town, personal participation stays with Page.
 * No roster, coordinates, names, story flags, or real-time model are needed. */
final class Tide {
    record Lot(String kind,int count,int cases) {}
    record Project(String title,String voice,String reason,List<Lot> needs) {
        Project(String title,String voice,String reason,Lot... lots) { this(title,voice,reason,List.of(lots)); }
        int total() { return needs.stream().mapToInt(Lot::cases).sum(); }
    }
    static final List<Project> PLANS=List.of(
        new Project("引潮栈桥","r02","小舟拴得住，运货的才能在外海落脚。先接上南面的水路。",
            new Lot("OAK_PLANKS",8,4),new Lot("COBBLESTONE",6,3),new Lot("TORCH",4,1)),
        new Project("潮色渡市","r06","等棚布一挂，渔家能在清晨摆摊了。你们喜欢青瓦还是赤瓦？",
            new Lot("SPRUCE_PLANKS",8,6),new Lot("WHITE_WOOL",3,4),new Lot("COPPER_INGOT",2,3)),
        new Project("船工客栈","r07","风大时，一屋灯火比一封平安信更管用。给晚归的船工留张桌子。",
            new Lot("SPRUCE_PLANKS",12,7),new Lot("STONE_BRICKS",8,6),new Lot("GLASS",6,5)),
        new Project("白帆灯塔","r05","雾礁外没有航标，旧路书也帮不上忙。快把光送到海上去。",
            new Lot("STONE",16,8),new Lot("COPPER_INGOT",4,7),new Lot("LANTERN",2,6)),
        new Project("樱汀茶庭","r04","船靠岸，给同行的人留一段喝茶、讲故事的时间。",
            new Lot("BAMBOO",12,10),new Lot("BRICK",6,8),new Lot("WHITE_WOOL",4,7))
    );
    static final int LIMIT=5;
    static final class Harbor {
        int built,building=-1,red,blue;
        long nextBuild;
        Map<String,Integer> stores=new LinkedHashMap<>();
        int round=1,buoys,rations,health,maximum,defeated,highWater;
        long dawn;
        boolean done() { return built==PLANS.size(); }
        Project next() { return done()?null:PLANS.get(built); }
        int crates() { return stores.values().stream().mapToInt(Integer::intValue).sum(); }
        boolean vermilion() { return red>blue; }
        boolean funded() { return !done() && next().needs.stream().allMatch(l->stores.getOrDefault(l.kind,0)==l.cases); }
        boolean ready(long day) { return funded() && day>=nextBuild; }
        boolean quiet() { return defeated==round; }
        int rationNeed() { return 2+Math.min(4,(round-1)/3); }
        boolean prepared() { return buoys==7 && rations>=rationNeed() && !quiet(); }
        String foe() { return List.of("溯浪兽","沉锚兽","逐灯兽").get(Math.floorMod(round-1,3)); }
        String hunt() {
            if(quiet()) return "雾礁已静，明早五点起再巡岸";
            if(health>0) return foe()+"    "+health+" / "+maximum;
            if(prepared()) return "雾礁起潮，可在引潮门下会合";
            return "航灯 "+Integer.bitCount(buoys)+"/3    干粮 "+rations+"/"+rationNeed();
        }
        String land() {
            if(done()) return "潮汐里落成    ·    五处齐亮";
            if(building>0) return next().title+"正在施工";
            return next().title+"    "+crates()+" / "+next().total()+" 份";
        }
    }
    static final class Member {
        boolean voted;
        int credit,claimed;
        Map<Integer,Integer> gifts=new TreeMap<>();
        int sailed,points,awards,beacons,damage,restores;
        int collected;
        void join(Harbor h) {
            accrue(h);
            if(sailed==h.round) return;
            sailed=h.round;
            points=0; beacons=0; damage=0; restores=0;
        }
        int eligible(Harbor h) { return points>0 && sailed>collected && sailed<=h.defeated?1:0; }
        void accrue(Harbor h) { if(eligible(h)>0) { collected=sailed; awards++; } }
        int owed(Harbor h) { return awards+eligible(h); }
        int landRewards(Harbor h) { return credit & ((1<<h.built)-1) & ~claimed; }
    }
    static int daily(Page u,long day) { return u.day==day?u.daily.getOrDefault("tide:cases",0):0; }
    static void present(Harbor h,int round) {
        check(round==h.round && !h.quiet(),"这趟已经收队，请看最新的潮讯。");
    }
    static void vote(Page u,Town c,boolean red) {
        var h=c.harbor;
        check(h.built<2 && h.building!=2 && !u.harbor.voted,"票已入箱或渡市已定色。");
        if(red) ++h.red; else ++h.blue;
        u.harbor.voted=true;
        u.log("渡市瓦色 · "+(red?"赤瓦":"青瓦"));
    }
    static int remaining(Page u,Harbor h,int stage,Lot need,long day) {
        check(stage==h.built+1 && !h.done() && h.building==-1 && h.next().needs.contains(need),"工单已更新，请重新查看。");
        int left=need.cases-h.stores.getOrDefault(need.kind,0);
        check(left>0,"这件物资已经齐了。");
        int cap=LIMIT-daily(u,day);
        check(cap>0,"今天的五份已经收好，让伙伴们也来帮忙吧。");
        return Math.min(left,cap);
    }
    static void donate(Page u,Town c,int stage,Lot need,int cases,long day) {
        var h=c.harbor;
        check(cases>=1 && cases<=remaining(u,h,stage,need,day),"已有伙伴送到了一份。请再核对数量。");
        u.date(day);
        u.take(need.kind,Math.multiplyExact(cases,need.count));
        change(h.stores,need.kind,cases);
        change(u.daily,"tide:cases",cases);
        u.harbor.credit|=1<<(stage-1);
        u.harbor.gifts.merge(stage,cases,Integer::sum);
        u.worked(day);
        u.log("南岸 · "+h.next().title+" 交付 "+cases+" 份");
        if(h.funded()) c.news("南岸的"+h.next().title+"已备齐。"+(day>=h.nextBuild?"即将开工。":"等清晨五点开工。"));
        Council.contribute(u,c,"tide",1,"convoy");
    }
    static void start(Town c,int phase,long day) {
        var h=c.harbor;
        check(h.building==-1 && (phase==0?h.built==0:h.built+1==phase && h.ready(day)),"工期已有变化。");
        h.building=phase;
    }
    static void finish(Town c,int phase,long day) {
        var h=c.harbor;
        check(h.building==phase && (phase==0 || h.built+1==phase),"工地需要复核。");
        h.building=-1;
        if(phase==0) { c.news("南岸旧码头开了。一起来潮汐里搭栈桥。");return; }
        var name=h.next().title;
        h.built=phase;
        h.stores.clear();
        h.nextBuild=day+1;
        c.news("南岸 · "+name+"落成。"+(phase==2?(h.vermilion()?"赤瓦":"青瓦")+"映着潮水。":"")+"出力的伙伴可领谢礼。");
        if(phase==2) c.put("COD",12);
        if(phase==3) c.put("BREAD",18);
        if(phase==4) c.put("LANTERN",6);
        if(phase==5) c.put("SUGAR_CANE",24);
    }
    static void mark(Page u,Town c,int round,int bit) {
        var h=c.harbor;
        present(h,round);
        check(bit>=0 && bit<3 && (h.buoys & 1<<bit)==0,"这盏灯已经校好。");
        u.harbor.join(h);
        h.buoys|=1<<bit;
        u.harbor.beacons++;u.harbor.points++;
        u.log("雾礁 · 校好第 "+(bit+1)+" 盏灯");
    }
    static void supplies(Page u,Town c,int round) {
        var h=c.harbor;
        present(h,round);
        check(h.rations<h.rationNeed(),"干粮已齐，不再收取。");
        u.harbor.join(h);
        u.take("BREAD",3);
        ++h.rations; ++u.harbor.points;
        u.log("雾礁 · 三份面包交给守渡人");
        Council.contribute(u,c,"tide",1,"relief");
    }
    static void awaken(Town c,int round,int sailors) {
        var h=c.harbor;
        present(h,round);
        check(h.maximum==0 && h.prepared() && sailors>0,"雾礁还在等齐灯火和补给。");
        h.maximum=140+Math.min(8,sailors-1)*44+Math.min(100,h.defeated*6);
        h.health=h.maximum;
        c.news("雾礁浮出潮面，"+h.foe()+"出现了。");
    }
    static void hit(Page u,Town c,int round,int amount,long today) {
        var h=c.harbor;
        present(h,round);
        check(h.health>0 && amount>0 && amount<=20,"潮讯有变，重新靠近潮台。");
        u.harbor.join(h);
        u.harbor.damage+=Math.min(h.health,amount);
        ++u.harbor.points;
        h.health=Math.max(0,h.health-amount);
        if(h.health>0) return;
        h.defeated=round;
        h.dawn=today+1;
        c.put("PRISMARINE_SHARD",6);
        c.news("雾礁 · "+h.foe()+"退入海中。领航、补给、守望与讨伐的人都可领谢礼。");
        Council.contribute(u,c,"tide",2,"watch");
    }
    static void assist(Page u,Town c,int round) {
        var h=c.harbor;
        present(h,round);
        check(h.health>0,"这一趟潮水已经退了。");
        u.harbor.join(h);
        ++u.harbor.restores;
        ++u.harbor.points;
    }
    static void next(Town c,long day) {
        var h=c.harbor;
        check(h.quiet() && day>=h.dawn,"等潮再起。");
        ++h.round;
        h.buoys=h.rations=h.maximum=h.health=0;
        c.news("雾礁 · 远处传来"+h.foe()+"的声音。来南岸核对航灯。");
    }
    static void claim(Page u,Town c) {
        var h=c.harbor;
        var m=u.harbor;
        int bits=m.landRewards(h),completed=Integer.bitCount(bits),hunts=m.owed(h);
        check(completed+hunts>0,"还没有待领的谢礼。");
        m.accrue(h);
        m.claimed|=bits;
        m.awards=0;
        u.earn(completed*7+hunts*4,completed*5+hunts*3);
        u.give("PRISMARINE_SHARD",hunts*2);
        u.give("LANTERN",completed);
        u.log("潮汐里领取谢礼 · 工程 "+completed+" 期，守潮 "+hunts+" 次");
    }
}
