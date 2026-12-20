package city.qideng.guild;

import java.io.*;
import java.nio.charset.StandardCharsets;
import java.util.*;
import static city.qideng.guild.Ledger.*;

/** 七盏归灯. All progression happens inside the same SQLite receipt as the event it records. */
final class Serial {
    static final List<String> TITLES=List.of("封蜡里的一根线","空船多算一位","三声以后","河流从裂缝经过",
        "第七只茶杯","钟口一道金","把灯挂在低处");
    static final int[] ART={0,2,1,3,4,5,6};
    static final int[] LENGTH={4,5,4,6,5,6,5};
    enum Kind { VOICE, PAPER, TRADE, FLOOR, GATE, CLEAR, CUP, JOB }
    record Beat(Kind kind,String actor,String say,String yes,String other) {
        boolean choice() { return !other.isEmpty(); }
    }
    record Echo(String id,String witness,String project,String gate,String find,String tell) {}
    record Visit(String site,String reason,int issue,String cause) {}
    record Memory(int chapter,String who,String text,String reply) {}
    static final class Record {
        int chapter=1,part,first,cup,ending;
        String merchant="",cargo="",job="",sender="";
        boolean track;
        List<Memory> pages=new ArrayList<>();
        List<Visit> visits=new ArrayList<>();
        boolean started() { return !pages.isEmpty(); }
        boolean done() { return chapter>TITLES.size(); }
        String lead() { return first==1?"r02":"r03"; }
        String host() { return cup==1?"r09":"s24"; }
        String vote() { return ending==1?"lantern":"convoy"; }
        String result() { return ending==1?"低檐下的长灯":"渡口的末班船"; }
        String title() { return done()?result():TITLES.get(chapter-1); }
        int stamp() { return pages.size(); }
        Visit visit() { return visits.getLast(); }
    }
    final Guild g;
    final Map<String,Echo> echoes=new LinkedHashMap<>();
    Serial(Guild guild) throws IOException {
        g=guild;
        try(var in=new BufferedReader(new InputStreamReader(
                Objects.requireNonNull(g.getResource("echoes.tsv")),StandardCharsets.UTF_8))) {
            for(String line:in.lines().toList()) {
                if(line.isBlank() || line.startsWith("#")) continue;
                String[] e=line.split("\\|",-1);
                if(e.length!=6 || Arrays.stream(e).anyMatch(String::isBlank) || e[5].length()>90 ||
                    !g.market.residents.containsKey(e[1]) || !Council.PROJECTS.containsKey(e[2]) ||
                    g.routes.find(e[0])==null || g.routes.find(e[0]).tower() ||
                    echoes.put(e[0],new Echo(e[0],e[1],e[2],e[3],e[4],e[5]))!=null)
                    throw new IOException("missing or unrecognised serial witness");
            }
        }
        if(echoes.size()!=15) throw new IOException("incomplete serial");
    }
    static Visit assign(Page u,Town c,Collection<Echo> locations) {
        Record r=u.serialStory;
        Set<String> visited=new HashSet<>();
        r.visits.forEach(v->visited.add(v.site));
        String affinity=r.visits.isEmpty()?(r.first==1?"convoy":"archive"):(r.cup==1?"lantern":"archive");
        String preferred=c.wet?"bridge":affinity;
        var available=locations.stream().filter(e->!visited.contains(e.id)).toList();
        int low=available.stream().mapToInt(e->c.incidents.getOrDefault(e.id,0)).min().orElseThrow();
        // Prefer a city need, but send the same player somewhere new and avoid overused sites.
        // On opening day the player's testimony leads. Subsequent issues carry a small civic
        // mandate. Votes on a project then outweigh an old lead, but never saturate the map.
        int urgency=9+(c.season>1?1:0)+Math.min(3,c.votes.getOrDefault(c.situation,0));
        var pick=available.stream().min(Comparator.comparingInt((Echo e)->{
            int traffic=c.incidents.getOrDefault(e.id,0)-low;
            int repeat=u.activity.getOrDefault(e.id,0);
            return Math.min(10,traffic)*3+Math.min(12,repeat)*3-(e.project.equals(c.situation)?urgency:0)
                -(e.id.equals(c.pressure)?4:0)-(e.project.equals(preferred)?6:0)
                -(e.project.equals(affinity)?4:0)-(e.witness.equals(u.lastTrade)?2:0);
        }).thenComparingInt(e->Math.floorMod(Objects.hash(c.season,r.first,r.cup,r.merchant,e.id),997))).orElseThrow();
        String why=pick.project.equals(c.situation)?"城里正为「"+Council.title(c.situation)+"」寻找线索":
            c.wet && pick.project.equals("bridge")?"晨雨打断了运货的路，桥工来信":
            pick.project.equals(affinity)?switch(affinity) {
                case "convoy" -> "闻潮顺着蓝绳查到一条旧航路";
                case "lantern" -> "修灯铺为你的接班请求送来一封回信";
                default -> "典藏员从旧名册里找出一道暗印";
            }:"公会比较了各地的回报和你走过的路，派你去补一页空白";
        return new Visit(pick.id,why,c.season,c.situation);
    }
    private static Beat talk(String actor,String say) { return new Beat(Kind.VOICE,actor,say,"接着听",""); }
    private static Beat choice(String actor,String say,String a,String b) { return new Beat(Kind.VOICE,actor,say,a,b); }
    private static Beat act(Kind kind,String target,String say) { return new Beat(kind,target,say,"",""); }
    private static Beat floor(int level,String say) { return act(Kind.FLOOR,Integer.toString(level),say); }
    private String who(String id) { return g.market.who(id); }
    Beat beat(Record r) {
        Echo e=r.visits.isEmpty()?null:echoes.get(r.visit().site);
        return switch(r.chapter) {
            case 1 -> List.of(
                choice("alia","一封信，收件人写着第七个归来的人。六位冒险者昨晚都到了。红蜡里却还夹着一截蓝绳，你想先问谁？","让闻潮认绳结","请雨笺查蜡印"),
                act(Kind.PAPER,"","先翻看西街报亭的旧刊。失踪那晚，末班船只卖了六张票。"),
                talk(r.lead(),r.first==1?"这种绳结得两个人一起解。船头一个，岸上一个。那晚我在船头，岸上那只手凉得吓人。":"蜡上只有我的指纹。我替人封的信，对方披着蓑衣，说自己没有多余的手签名。"),
                talk("r01","我给六个人包扎过。门口倒剩一只湿手套，掌心烫出了灯提梁的印子。你去看过渡口了吗？")
            ).get(r.part);
            case 2 -> List.of(
                talk("r02","月下那条空船，一件蓑衣，一盏绿顶灯。蓝绳还湿着。谁替我把船拴好了，又不肯上岸？"),
                talk("r03","那晚每张收据背后都有半枚小印。你和哪家铺子做笔买卖，拿一张今天的回来比比。"),
                act(Kind.TRADE,"","到任一街坊的店，当面采购或卖给对方一批原料。找身边能开张的铺子，公会代收不算。"),
                talk(r.merchant,"你说这张「"+r.cargo+"」的印？翻过来看。有人在票角画了半圈，留给下一家店接着画。"),
                talk("r09","灯铺也画过半圈。六张票摞在一起，正好是试炼塔的钥匙。找祁岳，别告诉他我又漏了嘴。")
            ).get(r.part);
            case 3 -> List.of(
                talk("qiyue","他连这把钥匙也认得。你进第三层，等守卫退下，听听冰窟里最后一声落在哪儿。"),
                floor(3,"试炼塔第三层。亲自出力，守卫退场后再听那三声。"),
                talk("qiyue","三声在洞里，第四声从河对岸传来。那年起大雾，我们靠它走出了山。我却只捡到半张路图。"),
                talk("r05","我有另一半。把两道毛边合起来，你看，河水从裂口流过去了。明早报亭那张图可以补一笔了。")
            ).get(r.part);
            case 4 -> List.of(
                talk("r05",r.visit().reason+"。对照罗盘和红印，裂口指向"+g.routes.find(e.id).shortName()+"。"),
                act(Kind.GATE,e.id,e.gate+"   在集结处对照旧图。"),
                act(Kind.CLEAR,e.id,"和队友或独自走到最后一间。沿途每一间都需要你的帮助。"),
                talk(e.witness,e.tell),
                talk("r05","图角的四芒星刻反了。把背面朝上，对着灯，针孔透出一行字。"),
                talk("alia","写的是「七层，替我看着壶」。祁岳把那只壶带上山十八年了。我以为他早就忘了。")
            ).get(r.part);
            case 5 -> List.of(
                talk("qiyue","我记得。那人把红围巾搭在椅背上，说等我们六个吃饱了就回来。后来，壶添了上千回水。"),
                floor(6,"从头走过第六层，再到七层驿站。你会在炉边看到那张桌子。"),
                act(Kind.CUP,"qiyue","雪夜的驿站里，六只白碗，一只缺口青杯。红围巾还在，只有杯里的茶冒着热气。"),
                choice("qiyue","杯底刻着半个圆。原来第七个座位留给当值的人。你要怎么把对方请回来？","我来替他守一班","查清谁还没回来"),
                talk(r.host(),r.cup==1?"肯接班的人来了？把这把灯剪带给守夜人。灯芯快烧到头了，我替他剪到一半。":
                    "名册上同一个座位，笔迹每季都换。最后一个名字被蓝线穿住。你帮我把这一针拆开。")
            ).get(r.part);
            case 6 -> List.of(
                talk(r.host(),r.cup==1?"守夜人不放心把路交给陌生人。去替人办妥一张公会单，让雇主替你写一句保。":
                    "线下只有一枚公会印。带一张刚复命的单据来，问问签字的人认不认得。"),
                act(Kind.JOB,"","签收一张公会委托的报酬。手里已经接下的、分类册里的轮值单也可以。"),
                talk(r.sender,"我还记得你办的「"+r.job+"」。拿我的印去"+g.routes.find(e.id).shortName()+"吧，蓝绳的另一头在那里。"),
                act(Kind.GATE,e.id,e.gate+"   记住回头的路，听那一声应答。"),
                act(Kind.CLEAR,e.id,"寻找钟口的金缝，带回终室的见闻。记得让每个人都跟上。"),
                talk(e.witness,e.tell+" 还有那根磨白的蓝绳，钟口补过金的地方，刻着祁岳的名。")
            ).get(r.part);
            case 7 -> List.of(
                talk("qiyue","我当年是第六个回来的。后来接过那盏灯，没敢再下山。你替我敲一次十层的钟，我想回去吃口热饭。"),
                floor(10,"试炼第十层。能从七层驿站接着走。钟响后回到旧信的第一位见证人身边。"),
                talk(r.lead(),r.first==1?"昨夜松开的那个结，我终于想起来了。最冷的那只手戴着半只手套。今夜我会替祁岳系好船。":
                    "披蓑衣的人两手各提一盏灯。如今那封信的蜡印上，还得多添一个指印。你的。"),
                talk("alia",r.cup==1?"你答应接过一班。竹声送来了灯剪，新灯芯在你掌心里。第七只茶杯今天该有人用了。":
                    "名册上最后一位是祁岳。他回来了，还牵着一个迷路的人。你看，我们又少摆了一双筷子。"),
                choice("alia","樱树下的长椅空着。船还在等人。朋友，把这盏灯留在低檐下，还是带去赶最后一趟渡船？","挂在低檐下","送回末班船")
            ).get(r.part);
            case 8 -> null;
            default -> throw new IllegalStateException("chapter");
        };
    }
    String ending(Record r) {
        String chair=r.cup==1?"祁岳把红围巾递给你，第一次坐下来喝了一杯热茶。":"莉娅把夹住名字的蓝线抽出来，缝在你的袖口。";
        String witness=r.first==1?"闻潮在河那头应了一声。":"雨笺在空白处画完了这个圆。";
        return chair+witness+(r.ending==1?"灯挂低了，走夜路的人伸手就能借一点火。":"船离岸前又等了一会儿，多接走了一个人。");
    }
    static void safe(Record r,int at) {
        check(!r.done() && r.stamp()==at,"这页已经翻过了。请重新看看手里的信。");
    }
    void step(Page u,Town c,int answer,String fact) {
        Record r=u.serialStory;
        Beat t=beat(r);
        check(t!=null && (t.choice()?answer==1 || answer==2:answer==0),"本页的选择已变化。");
        String speaker=t.kind==Kind.VOICE?who(t.actor):"行记";
        String reply=answer==2?t.other:answer==1?t.yes:fact;
        r.pages.add(new Memory(r.chapter,speaker,t.say,reply));
        if(r.stamp()==1) r.track=true;
        if(t.choice()) switch(r.chapter) {
            case 1 -> r.first=answer;
            case 5 -> r.cup=answer;
            case 7 -> r.ending=answer;
            default -> throw new IllegalStateException("choice");
        }
        if(++r.part<LENGTH[r.chapter-1]) return;
        String title=r.title();
        int old=r.chapter++;
        r.part=0;
        if(r.chapter==4 || r.chapter==6) r.visits.add(assign(u,c,echoes.values()));
        String vote=switch(old) {
            case 1,2 -> r.first==1?"convoy":"archive";
            case 3 -> "survey";
            case 4 -> echoes.get(r.visit().site).project;
            case 5,6 -> r.cup==1?"lantern":"archive";
            default -> r.vote();
        };
        if(c.day==today()) Council.contribute(u,c,"story",3,vote);
        int fame=r.done()?16:6;
        int pay=r.done()?6:2;
        u.earn(fame,pay);
        u.worked(today());
        u.log("归灯 · "+title+"   声望 +"+fame+"   绿宝石 +"+pay);
        int readers=c.lamps.merge("chapter"+old,1,Integer::sum);
        if(readers==1) c.news("西街亮起第 "+old+" 盏归灯。「"+title+"」的故事有了下文。");
        if(r.done()) {
            r.track=false;
            change(c.lamps,r.vote(),1);
            u.give("LANTERN",1);
            if(r.ending==1) c.put("TORCH",8); else c.put("BREAD",4);
            c.news(r.ending==1?"低檐下的灯亮了，街坊送来八支火把。":"末班船多等了一位客人，送回了四个面包。");
            u.log("七盏归灯 · "+r.result()+"　"+ending(r));
            u.memories.putIfAbsent(r.host(),r.result());
            change(u.esteem,r.host(),2);
            u.certificates.add("story:"+r.vote());
        }
    }
    void clear(Page u,Town c,Expeditions.Site site,int floor) {
        var r=u.serialStory;
        if(!r.started() || r.done()) return;
        Beat b=beat(r);
        if(site.tower() && b.kind==Kind.FLOOR && Integer.toString(floor).equals(b.actor))
            step(u,c,0,"试炼塔第 "+floor+" 层 · "+site.rooms().get(floor-1).name());
        else if(!site.tower() && b.kind==Kind.CLEAR && b.actor.equals(site.id()) && floor==site.rooms().size())
            step(u,c,0,echoes.get(site.id()).find);
    }
    void trade(Page u,Town c,Order o) {
        var r=u.serialStory;
        if(r.chapter!=2 || beat(r).kind!=Kind.TRADE || Council.common(o)) return;
        r.merchant=o.issuer();
        r.cargo=g.market.label(o);
        step(u,c,0,who(r.merchant)+" · "+r.cargo);
    }
    void job(Page u,Town c,Charter.Job job) {
        var r=u.serialStory;
        if(r.chapter!=6 || beat(r).kind!=Kind.JOB) return;
        r.job=job.title();
        r.sender=g.jobs.rules.patrons.get(job.id()).actor();
        step(u,c,0,who(r.sender)+"为「"+r.job+"」作了保。");
    }
}
