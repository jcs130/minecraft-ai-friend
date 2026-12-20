package city.qideng.society;

import city.qideng.commons.Correspondents;
import city.qideng.society.Cast.Person;
import java.util.*;
import java.util.function.Predicate;
import org.bukkit.Bukkit;
import org.bukkit.entity.Player;
import org.bukkit.plugin.ServicePriority;

/** The named townspeople can exchange letters even if their block is unloaded.
 * Live witnesses, trading, voice and errands still require the original body. */
final class ResidentPost implements Correspondents {
    private final Society city;
    private final Map<String,Card> cards=new LinkedHashMap<>();
    private static final List<String> SKY=List.of("linxi","suli","vera","mia","barton","allen");

    static void answered(Player p,String role,int entity,long generation) {
        for(var e:Bukkit.getServicesManager().getRegistrations(Correspondents.Guidance.class))
            if(e.getPlugin().isEnabled() && e.getPlugin().getName().equals("QidengCommons")) {
                e.getProvider().answered(p,role,entity,generation);
                return;
            }
    }
    static void start(Society city) {
        Bukkit.getServicesManager().register(Correspondents.class,new ResidentPost(city),city,ServicePriority.Normal);
    }
    private ResidentPost(Society city) {
        this.city=city;
        for(Person x:city.cast.directory.values()) if(!x.distant()) {
            int face=x.island()?34+SKY.indexOf(x.id()):x.index();
            if(!x.island() || face>=34)
                cards.put(x.id(),new Card(x.id(),x.name(),x.job(),x.district(),face,x.id(),true));
        }
    }
    @Override public Collection<Card> roster(Player p) {
        return city.ready(p)?List.copyOf(cards.values()):List.of();
    }
    @Override public Card find(Player p,String id) { return city.ready(p)?cards.get(id):null; }
    @Override public boolean together(Player p,Card card) {
        if(!card.equals(find(p,card.id()))) return false;
        Person x=city.cast.directory.get(card.id());
        if(x.island()) return city.island!=null && city.island.nearby(p,x)!=null;
        var a=city.actors.get(x.id());
        return a!=null && x.equals(a.person()) && city.near(p,a);
    }
    @Override public Collection<String> guideRoles(Player p){
        return city.ready(p)?city.cast.directory.values().stream()
                .filter(x->!x.companion()&&!x.distant()).map(Person::id).toList():List.of();
    }
    @Override public District district(Player p,String role) {
        if(!city.ready(p) || !p.hasPermission("qideng.travel"))return null;
        Person x=city.cast.directory.get(role);
        if(x==null || x.distant() || x.companion())return null;
        String route=switch(x.district()){
            case "杉岚宿" -> "cherry";
            case "白石镇" -> "plains";
            default -> "village";
        };
        int center=switch(route){case "cherry"->-112;case "plains"->112;default->0;};
        double height=switch(route){case "cherry"->85;case "plains"->78;default->71;};
        double east=center+.5,south=.5;
        if(x.island()){
            if(city.island==null)return null;
            route="npc_"+x.id(); // The sky plugin owns the active landmark and world.
        }else if(x.walker()){
            east+=Almanac.laneX(x);
            south+=Almanac.laneZ(x);
        }else if(x.shop()){
            east=Cast.x(x)+.5;south=Cast.z(x)+.5;
        }else if(x.clerk()){
            if(city.guild()==null)return null;
            boolean hall=x.id().equals("alia");
            east=hall?-43.5:-39.5;height=hall?75:91;south=hall?-11.5:-67.5;
        }else if(x.dock()){
            if(!p.hasPermission("qideng.workshop.use"))return null;
            route="yard";east=38.5;height=72;south=18.5;
        }else return null;
        return new District(x.id(),x.name(),x.job(),x.district(),city.book.locate(x),route,east,height,south);
    }
    @Override public Sighting observe(Player p,String role) {
        if(!city.ready(p) || !p.hasPermission("qideng.travel"))return null;
        Person x=city.cast.directory.get(role);
        if(x==null || x.distant() || x.companion())return null;
        org.bukkit.entity.LivingEntity body;
        long generation;
        if(x.island()){
            if(city.island==null)return null;
            body=city.island.onMap(p,x);
            if(body==null)return null;
            generation=Integer.toUnsignedLong(body.getEntityId());
        }else{
            var a=city.actors.get(role);
            if(a==null || !x.equals(a.person()) || !city.valid(a) || a.person().dock() && !p.hasPermission("qideng.workshop.use"))return null;
            body=a.body();
            if(body==null || city.bodies.get(body.getUniqueId())!=a)return null;
            generation=a.generation();
        }
        if(body.getWorld()!=p.getWorld() || !body.isValid() || body.isDead() || !p.canSee(body) || !body.isTrackedBy(p))return null;
        var pos=body.getLocation();
        if(!p.getWorld().isChunkLoaded(pos.getBlockX()>>4,pos.getBlockZ()>>4))return null;
        boolean reachable=pos.distanceSquared(p.getLocation())<=3.75*3.75 && (x.island()?city.island.nearby(p,x)!=null:city.near(p,city.actors.get(role)));
        return new Sighting(role,pos.getWorld().getUID(),body.getEntityId(),generation,pos.getX(),pos.getY(),pos.getZ(),reachable);
    }

    @Override public StoryGoal chapter(Player p,String lead) {
        if(!city.ready(p)) return null;
        Chapter active=city.stories.active(p);
        for(var c:Chapter.ALL) if(c.lead().equals(lead) && (active==null || active==c)) {
            int n=city.stories.state(p,c);
            if(n<0 || n>4) return null;
            var x=city.stories.objective(c,n);
            if(x==null || !cards.containsKey(x.id())) return null;
            if(x.island()) return city.island==null?null:new StoryGoal(lead,n,c.title(),"npc_"+x.key(),
                x.name(),city.book.locate(x),0,0);
            if(!x.walker()) return null;
            String route=switch(x.district()) {
                case "杉岚宿" -> "cherry"; case "白石镇" -> "plains"; default -> "village";
            };
            return new StoryGoal(lead,n,c.title(),route,x.name(),city.book.locate(x),Almanac.laneX(x),Almanac.laneZ(x));
        }
        return null;
    }
    private String recall(Player p,Person x,boolean reply) {
        for(var story:Chapter.ALL) if(story.lead().equals(x.id())) {
            int branch=city.stories.state(p,story);
            if(branch!=5 && branch!=6) return null;
            String proof=story.choice(branch).memory();
            if(reply) return "记得呀！那天"+proof+"。";
            String follow=switch(x.key()) {
                case "r01" -> "今晚我又要去系薄荷结啦。";
                case "r02" -> "渡口那排票又挂起来了。";
                case "r05" -> "新地图画好了，想不想看看？";
                case "r09" -> "你听，风铃又响了。";
                case "mia" -> "我又往旧簿子里添了一页。";
                default -> "第一块松饼给你留着呢。";
            };
            return "上回"+proof+"。"+follow;
        }
        return null;
    }
    @Override public String greeting(Player p,Card card) {
        var x=city.cast.directory.get(card.id());
        String memory=recall(p,x,false);
        if(memory!=null) return memory;
        var bond=city.diary.get(x.id(),Life.key(p));
        if(!bond.interest().isBlank()) return "还记得你喜欢"+bond.interest()+"。以后寄信给我就好。";
        if(bond.visits()>0) return "又是你呀。上回没聊完的事，咱们信上接着说。";
        return switch(x.key()) {
            case "r01" -> "这封信里夹了片薄荷。拆开的时候，闻到了吗？";
            case "r02" -> "听见水声了吗？我在渡口等船，正好能陪你聊两句。";
            case "r05" -> "我在地图上给你留了一小块空白。路上见了什么，写给我吧。";
            case "r06" -> "小心信角的蓝印子，刚才晾布时沾上的。";
            case "r09" -> "我把信系在风铃边上，风一响，就知道你来啦。";
            case "r10" -> "今天的头一炉面包分你一半。趁热吃！";
            case "mia" -> "这张纸是留给朋友的，公会的委托可不用往这儿填。";
            case "suli" -> "杯子温好了。等你回信的工夫，够我泡一壶新茶。";
            default -> "我是"+x.district()+"的"+x.name()+"。很高兴收到你的信！";
        };
    }

    // One original postcard per author. The two checkpoints are real, with no economy side effects.
    private static String postcard(Person x) {
        return switch(x.key()) {
            case "r01" -> "风里的薄荷|晒药架上飘来一阵清凉。想来猜猜是哪味草吗？|叶缘像小锯齿，下次闻到就认得它了。";
            case "r02" -> "潮水的刻度|旧桩上又多了一道水印，陪我看看渡口吧。|有人陪着听潮，等船也不觉得久了。";
            case "r03" -> "纸上云津|我在抄渡口见闻，想替你留一行。|最后一行就写，故人如约。";
            case "r04" -> "茶山来风|新茶刚摊开，来看看云津里的春色吧。|你来得正好，风里都是新茶的香气。";
            case "r05" -> "地图上空着的角|我的山路图缺一笔。能从杉岚宿驿站走来找我吗？|你走来的那条路，我要用朱砂描出来。";
            case "r06" -> "山宿的颜色|我在挑染布的底色，来看看山宿今天的天光吧。|就照着今天的天光试一缸浅蓝吧。";
            case "r07" -> "桥头会合|等修桥的空当，陪我看看进山的路好吗？|从这里望过去，山脚的小桥像一弯月。";
            case "r08" -> "鞋底与山路|想听听走过山道的脚步声，来山宿见我吧。|山道的碎石多，鞋底要再纳厚一点。";
            case "r09" -> "白石的灯影|一排灯挂多高才好看？来街口陪我比画一下。|循着灯影就能认路了。多谢你来。";
            case "r10" -> "炉边的香气|面包快出炉了，想来闻闻白石镇的麦香吗？|刚出炉的头一刻，连风都是甜的。";
            case "r11" -> "一张旧网|我想记下白石镇的水纹，一起来看吧。|我想好新网结的花样了。";
            case "r12" -> "听客入席|新故事还少一位听客，来白石镇见我吧。|从前，有位穿街过巷来赴约的旅人……";
            case "s00" -> "稻香寻路|沿着米香，从驿站来找我的铺子吧。|稻米要避潮，咱们站在干燥的檐下聊。";
            case "s01" -> "夹在书里的路|楼里有页旧地图，来看看它画的云津里吧。|老地图里的小巷，还好好地留着呢。";
            case "s02" -> "坊前的路标|我想试试新来的旅人能不能找对门。来一趟吗？|路标该立在哪儿，我心里有数了。";
            case "s03" -> "鱼行早市|河风吹进了鱼行，一起来听听市声吧。|最先来赶集的，原来是河边的白鹭。";
            case "s04" -> "药庐识香|你能循着草木香找到药庐吗？|把气味记在心里，比画在纸上更牢。";
            case "s10" -> "经纬之间|我挑了几色织线，来山宿看看哪一色衬山景。|一线青一线白，织成山间的雾。";
            case "s11" -> "屋檐听风|山宿檐下的风声很特别，来听听吧。|风从谷口转了个弯，难怪声音清亮。";
            case "s12" -> "山里鱼市|来鱼市走走吧，山里也能闻见河的味道。|等太阳升高，河雾就要散了。";
            case "s13" -> "山行手记|山路好走吗？来店里聊聊这一路吧。|出远门前，记得先看看鞋跟。";
            case "s14" -> "檐下的节拍|山宿的铺子各有各的声响，能凭声音找到我吗？|远处是溪水，近处是屋檐滴水。";
            case "s20" -> "工坊的窗|白石镇的日光照进工坊了，过来看看吧。|石墙反着光，整间铺子都亮堂了。";
            case "s21" -> "炊烟指路|能顺着炊烟找到我的铺子吗？|一路走来辛苦了，歇歇脚吧。";
            case "s22" -> "石头上的纹路|来看看白石镇最像云的一道石纹吧。|沿着纹路看，像不像一朵卷云？";
            case "s23" -> "晚风进店|想找人一起看街景，来白石镇吧。|门口这一小段路，我每天都看不腻。";
            case "s24" -> "书院来客|书院正缺一段游记，来聊聊旅途？|这段相逢，就是游记最好的开头。";
            case "smith" -> "渡头回声|百工渡的钟声能传多远？来听听吧。|最后一点余音也沉进河里了。";
            case "armor" -> "河面金光|铜钟旁能看到河上的光，一起看一会儿吧。|水面一动，金色就铺开了。";
            case "cleric" -> "一声平安|来铜钟旁见个面吧，想问候你的近况。|见你平安，我就放心了。";
            case "fletch" -> "桥上来风|桥上有风，来看看渡口的旗子吧。|顺着旗角望过去，能看见来时的路。";
            case "sheep" -> "白云与羊毛|云和羊毛哪个更白？来渡头替我评一评。|云跑得倒是比小羊快多了。";
            case "flag" -> "渡口的旗色|一起来百工渡挑个合河景的颜色吧。|就把这段河水的颜色记下来吧。";
            case "ward" -> "铜钟旁的注脚|我在记渡口的掌故，愿意来做个见证吗？|今日这页，写一位远道而来的朋友。";
            case "linxi" -> "云上的第一步|从公会出发，来看看这片云海吧。|隔着层层云雾，你还是找到我了。";
            case "suli" -> "茶馆小坐|茶香正好，要不要过来歇歇？|坐在云边等茶凉，是我最喜欢的时光。";
            case "vera" -> "星光藏书|想给新书挑个位置，到书阁来看看吧。|放在靠窗那格，翻页时能看见星星。";
            case "mia" -> "公会见习|要一起去公会看看那些旅行故事吗？|你这一程也够写下一页了。";
            case "barton" -> "工坊的灯|灯亮了，来云城工坊认认路吧。|下次远远望见灯，就知道我在这里。";
            case "allen" -> "看台相约|陪我去东边的斗技场看一圈吧。|站在这里，整个场地都看得清。";
            default -> throw new IllegalArgumentException("unknown correspondent");
        };
    }
    @Override public Plan plan(Player p,Card card) {
        Person x=city.cast.directory.get(card.id());
        String route=switch(x.district()) {
            case "杉岚宿" -> "cherry";
            case "白石镇" -> "plains";
            case "云津里" -> "village";
            case "浮空岛" -> x.key().equals("linxi")?"npc_mia":"npc_"+x.key();
            default -> "yard";
        };
        String[] lines=postcard(x).split("[|]");
        return new Plan(route,lines[0],lines[1],city.book.locate(x)+"，走近些，让我们看得见彼此。",lines[2]);
    }
    @Override public boolean write(Player p,Card card,String words,Predicate<String> deliver) {
        if(!card.equals(find(p,card.id())) || !Brain.acceptable(words)) return false;
        Person x=city.cast.directory.get(card.id());
        String peer=Life.key(p);
        var bond=city.diary.get(x.id(),peer);
        String place=city.book.locate(x);
        String scene="这是异地通信，不能看到对方，不能代办动作、交易、发奖、传送或递信。你平时在"+place+"。";
        var q=new Brain.Input(city.life.director.today(x),Brain.Mode.PLAYER,"旅人","",scene,words,bond,
            Brain.likes(words),Brain.subject(words),Set.of(Brain.Act.chat));
        return city.brain.submit(q,d->{
            if(!city.isEnabled() || !card.equals(find(p,card.id())) || !city.diary.get(x.id(),peer).equals(bond)) return;
            String reply=d.reply();
            String memory=recall(p,x,true);
            if(memory!=null && words.matches(".*(还记得|记不记得|那次|上回|上次|以前的事|我们的故事).*")) reply=memory;
            else if(words.matches(".*(怎么找你|在哪里|你在哪|怎么走|位置).*")) reply=x.district()+"，"+place+"。";
            else if(!d.local() && words.matches(".*(做什么|忙什么|打算|近况|今天).*")) reply="我最近想"+city.life.goal(x)+"。";
            if(!deliver.test(reply)) return;
            String topic=q.subject().isEmpty()?Brain.subject(reply):q.subject();
            city.diary.record(Map.of(new Diary.Key(x.id(),peer),bond.visit(topic,q.interest(),Taste.stated(words,false),"通信")));
        });
    }
}
