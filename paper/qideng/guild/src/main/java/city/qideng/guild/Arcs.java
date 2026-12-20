package city.qideng.guild;

import static city.qideng.guild.Ledger.*;
import static city.qideng.guild.Desk.*;
import static net.kyori.adventure.text.Component.text;
import static city.qideng.guild.Council.*;
import city.qideng.society.GuildDoor.*;
import java.util.*;
import java.io.*;
import java.nio.charset.StandardCharsets;
import org.bukkit.*;
import org.bukkit.entity.Player;
import org.bukkit.event.*;
import org.bukkit.event.inventory.CraftItemEvent;
import org.bukkit.event.inventory.InventoryAction;
import org.bukkit.event.player.PlayerFishEvent;
import org.bukkit.inventory.ItemStack;

/** Playable follow-ups. A signed route is frozen. Later town changes affect the NEXT route only. */
final class Arcs implements Listener {
    static final Set<String> PREQUELS=Set.of("r01","r02","r05","r09","mia","suli");
    static final Set<String> SOCIAL=Set.of("talk","give","supply","dawn","night");
    record Route(String actor,String title,String premise,String first,String second,String voteA,String voteB,
                 List<Node> nodes,Cooperation.Invitation invitation) {
        String name(int branch) { return branch==1?first:second; }
        List<Step> select(int memory,int choice) {
            return nodes.stream().filter(n->n.track.equals("=") || n.track.equals(""+memory) ||
                n.track.equals(choice==1?"A":"B")).map(Node::step).toList();
        }
    }
    record Node(String track,Step step) {}
    record Continuation(String first,String onFirst,String second,String onSecond,String closing) {
        String witness(int n) { return n==1?first:second; }
        String news(int n) { return n==1?onFirst:onSecond; }
    }
    final Map<String,Continuation> threads=new LinkedHashMap<>();
    final Guild g;
    final Replies replies;
    final LetterBook book;
    final Cooperation joint;
    final Map<String,Route> stories=new LinkedHashMap<>();
    Arcs(Guild g) throws IOException {
        this.g=g;
        Route chapter=null;
        try(var stream=Objects.requireNonNull(g.getResource("chronicles.txt"))) {
            for(String line:new String(stream.readAllBytes(),StandardCharsets.UTF_8).split("\\R")) {
                if(line.isBlank() || line.startsWith("#")) continue;
                var v=line.split("\\|",-1);
                if(line.startsWith("@")) {
                    if(v.length!=7 || !PROJECTS.containsKey(v[5]) || !PROJECTS.containsKey(v[6])) throw new IOException("chapter");
                    chapter=new Route(v[0].substring(1),v[1],v[2],v[3],v[4],v[5],v[6],new ArrayList<>(),null);
                    if(stories.put(chapter.actor,chapter)!=null) throw new IOException("duplicate story");
                } else {
                    if(chapter==null || v.length!=5 || !Set.of("=","1","2","A","B").contains(v[0])) throw new IOException("story row");
                    String[] ref=v[2].split(":");
                    String kind=ref.length==2?ref[1]:"";
                    Step s=new Step(v[1],ref[0],Integer.parseInt(v[3]),kind,v[4]);
                    checkStep(s);
                    chapter.nodes.add(new Node(v[0],s));
                }
            }
        }
        if(!stories.keySet().equals(g.market.policy.crafts.keySet())) throw new IOException("unmatched storytellers");
        for(var r:stories.values()) for(int clue:new int[]{1,2}) for(int choice:new int[]{1,2}) {
            var list=r.select(clue,choice);
            if(list.size()<4 || !list.getLast().type().equals("talk") && !list.getLast().type().equals("give")
                || !list.getLast().target().equals(r.actor)) throw new IOException("unfinished story "+r.actor);
        }
        try(var stream=Objects.requireNonNull(g.getResource("aftermath.txt"))) {
            for(String line:new String(stream.readAllBytes(),StandardCharsets.UTF_8).split("\\R")) {
                if(line.isBlank() || line.startsWith("#")) continue;
                var f=line.split("\\|",-1);
                if(f.length!=6 || f[1].equals(f[3]) || f[2].equals(f[4]) || f[0].equals(f[1]) || f[0].equals(f[3]))
                    throw new IOException("missing consequences");
                var link=new Continuation(f[1],f[2],f[3],f[4],f[5]);
                for(int n:new int[]{1,2}) {
                    checkStep(new Step("talk",link.witness(n),1,"",link.news(n)));
                    checkStep(new Step("talk",f[0],1,"",link.closing()));
                }
                if(threads.put(f[0],link)!=null) throw new IOException("duplicate tail");
            }
        }
        if(!stories.keySet().equals(threads.keySet())) throw new IOException("missing chapter continuation");
        replies=new Replies(g.getResource("replies.tsv"),stories.keySet());
        for(var pair:replies.stories.values()) for(var story:pair) material(story.parcel());
        book=new LetterBook(g);
        joint=new Cooperation(g.market.policy,g.getResource("cooperation.tsv"));
        Bukkit.getPluginManager().registerEvents(this,g);
    }
    private void checkStep(Step s) throws IOException {
        if(s.line().isBlank() || s.line().length()>92 || s.amount()<1 || s.amount()>64) throw new IOException("step bounds");
        if(SOCIAL.contains(s.type())) {
            if(!g.market.policy.crafts.containsKey(s.target()) && !Reception.PLACES.containsKey(s.target()))
                throw new IOException("who "+s.target());
            if(s.type().equals("give")) material(s.name());
        } else if(s.type().equals("craft")) material(s.target());
        else if(Set.of("floor","gate","clear").contains(s.type())) {
            var site=g.routes.find(s.target());
            if(site==null || s.type().equals("floor") && (!site.tower() || s.amount()>15 || s.amount()==7)) throw new IOException("where");
        } else if(!s.type().equals("fish")) throw new IOException("event "+s.type());
    }
    private void material(String id) throws IOException {
        if(!Material.valueOf(id).isItem() || g.vault.label(id).equals(id)) throw new IOException("material "+id);
    }

    /** Daily sequels are assembled from each craft, the last verdict, weather, stock, reputation,
        the outstanding district, places not yet cleared and a distinct personal history. */
    Route sequel(Page u,Town c,String id) {
        var a=g.market.policy.crafts.get(id);
        var p=current(c);
        int volume=u.chaptersRead.getOrDefault(id,0);
        int trust=u.esteem.getOrDefault(id,0);
        boolean empty=c.reserves.getOrDefault(id,0)<a.out();
        boolean urgent=empty || c.stock(a.raw())<a.in();
        int variation=Math.floorMod(Objects.hash(id,c.season,c.day,volume,u.lastVerdict,trust),4);
        String partner=a.friend().equals(u.lastRoute)?p.second():a.friend();
        if(partner.equals(id) || !g.market.residents.containsKey(partner)) partner=p.lead().equals(id)?"alia":p.lead();
        Continuation link=threads.get(id);
        int seed=u.originChoices.getOrDefault(id,1);
        int last=u.latestChoices.getOrDefault(id,seed);
        String witness=link.witness(seed);
        if(volume==1 || volume%3==0) partner=witness;
        var patron=g.jobs.rules.patrons.get(u.patronNotes.get(id));
        if(patron!=null && volume>1 && volume%3!=0) {
            String recipient=g.jobs.rules.patrons.get(patron.next()).actor();
            if(!recipient.equals(id)) partner=recipient;
        }
        String second=partner;
        List<String> candidates=switch(p.id()) {
            case "bridge" -> List.of("deep_mineworks","bunker","frost_keep","ember_foundry");
            case "lantern","relief" -> List.of("tide_sanctum","corsair_cove","undead_crypt","illager_camp");
            case "archive" -> List.of("winter_manor","sunken_dynasty","jungle_covenant","creeping_crypt");
            case "survey" -> List.of("sky_watch","void_citadel","aincrad_01","deep_mineworks");
            default -> List.of(c.pressure,"illager_camp","bunker","frost_keep");
        };
        var s=g.routes.find(candidates.stream().distinct().filter(k->!k.equals(u.recentSites.get(id))).min(Comparator.comparingInt((String k)->{
            var site=g.routes.find(k);
            return u.marks.getOrDefault(k+"/"+site.rooms().size(),0);
        }).thenComparingInt(k->Math.floorMod(candidates.indexOf(k)-variation,4))).orElseThrow());
        var strand=replies.thread(id,seed);
        var old=Replies.latest(u,id);
        var plan=joint.invite(u,c,id);
        if(plan!=null) return together(u,c,a,s,plan,old);
        var previous=u.memories.getOrDefault(id,"你带来的那份记录");
        List<Node> steps=new ArrayList<>();
        String goods=g.vault.label(a.item());
        String premise="「"+strand.title()+"」  "+(volume==1?"还记得「"+previous+"」吗？"+link.news(seed):
            old!=null?"上封落款　"+old.closing():"上次你选了「"+previous+"」。旧事从这里接着说。");
        if(volume>1) premise+="\n"+Replies.status(c,old);
        premise+="\n这期公会在办「"+p.title()+"」。"+(urgent?"还缺"+g.vault.label(a.raw())+"。":"货已备齐。");
        if(patron!=null && volume>1 && volume%3!=0) premise=patron.ending()+" "+premise;
        String demand=urgent?a.raw():a.item();
        int quantity=urgent?Math.max(1,a.in()/2):Math.max(1,a.out()/2);
        String receiver=urgent?id:partner;
        String sender=g.market.who(id);
        boolean familiar=trust>=3;
        String clerk=familiar?"alia":p.lead();
        if(clerk.equals(id) || clerk.equals(second)) clerk="alia";
        if(volume==1) {
            steps.add(new Node("=",Replies.talk(witness,strand.discovery())));
            steps.add(node("=","talk",clerk,1,"",sender+"请你帮忙的「"+strand.title()+"」，我替你记在「"+p.title()+"」里了。"));
        } else {
            // A prior choice fixes the witness and the token. The city's result can still change before signing.
            if(volume==2) {
                steps.add(node("A","give",witness,1,strand.parcel(),strand.handover()));
                steps.add(new Node("B",Replies.talk(witness,strand.account())));
            }
            var answer=Replies.revisit(c,old,id,witness);
            steps.add(new Node("A",answer.near()));
            steps.add(new Node("B",answer.far()));
            if(volume>2 && last==2 && u.recentSites.containsKey(id)) {
                var trail=g.routes.find(u.recentSites.get(id));
                if(trail!=null) steps.add(node("=","talk",witness,1,"","上回从"+trail.shortName()+"带来的路签还挂在这儿。"+sender+"问你，这一程想去哪里？"));
            } else if(volume>2 && volume%3==0) {
                steps.add(node("=","give",witness,2,"PAPER","给「"+strand.title()+"」添两张纸。头一张留在我这儿，第二张给"+sender+"。"));
            }
        }
        if(c.wet && !p.id().equals("lantern")) steps.add(node("=","give","r07",3,"OAK_PLANKS","雨水又灌进桥缝了。我把过货的地方先垫平。"));
        if(c.supply(p.need())<2 && !p.second().equals(id)) steps.add(node("=","give",p.second(),2,p.need(),"公会的公用箱还没满。我先替这趟留两份。"));
        var course=g.apprentices.courses.get(id);
        int learn=g.apprentices.next(u,c,id);
        var drill=course.task(learn);
        int marks=Apprentices.marks(u,id);
        boolean qualifies=marks!=Apprentices.ALL && (marks|learn)==Apprentices.ALL;
        String known=volume==1?strand.local():volume==2?strand.nearEnding():
            qualifies?course.closing():a.line()+" "+(marks==Apprentices.ALL?"熟客簿上还给你留着位置。":"手艺札上又多了一笔。");
        steps.add(node("A",urgent?"supply":"give",receiver,quantity,demand,
            urgent?"我把这批"+g.vault.label(demand)+"登到账上了。换你来试试「"+course.title()+"」。":
            "我先收好"+goods+"。听说"+sender+"要教你一手「"+course.title()+"」？"));
        steps.add(new Node("A",drill.visit(id)));
        steps.add(node("A","talk",second,1,"","你在"+sender+"那里学的这一手，正好用得上。我把「"+course.title()+"」和这回的收据订在一起了。"));
        steps.add(node("A","talk",id,1,"",known));
        var echo=g.lanterns.book.echoes.get(s.id());
        boolean explore=variation%2==0 || familiar;
        steps.add(node("B","gate",s.id(),1,"","先到"+s.shortName()+"营地确认入口。"+echo.gate()));
        if(explore) steps.add(node("B","clear",s.id(),1,"","到"+s.shortName()+"最深处，取得本人的末室清场回执。"));
        else steps.add(node("B","floor","trial",Math.min(6,1+u.towerHigh),"","祁岳要一张新的试炼凭据，才能安排下一队接应。"));
        steps.add(node("B","talk",echo.witness(),1,"",explore?echo.find():
            "你看见入口的记号了？祁岳的凭据就在这儿，接应的人知道该往"+s.shortName()+"走了。"));
        if(!second.equals(echo.witness()))
            steps.add(node("B","talk",second,1,"","我把"+goods+"分出一份，先接应从"+s.shortName()+"回来的人。"));
        else steps.add(node("B","talk","alia",1,"","路签我收到了，"+goods+"先给守在那一头的街坊。"));
        String home=volume==1?strand.field():volume==2?strand.farEnding():
            marks==Apprentices.BOTH?course.closing():"从"+s.shortName()+"带回的消息，"+g.market.who(second)+"也听说了。"+link.closing();
        steps.add(node("B","talk",id,1,"",home));
        String local=(urgent?"补料 · ":"交货 · ")+g.parcels.request(drill);
        return new Route(id,a.title()+" · 第"+(volume+1)+"回",premise,local,"探路 · "+s.shortName(),
            p.id(),s.id().equals(c.pressure)?"watch":echo.project(),steps,null);
    }
    /** The host requests support and the guest teaches a real skill or follows up a field report.
        Existing supply receipts stay scoped to their own issuer. */
    private Route together(Page u,Town c,Craft host,Expeditions.Site site,
                           Cooperation.Invitation plan,Replies.Leaf old) {
        var id=host.id();
        var guest=plan.guest();
        var craft=g.market.policy.crafts.get(guest);
        var story=joint.stories.get(guest);
        var own=joint.stories.get(id);
        var lesson=g.apprentices.courses.get(guest).task(plan.lesson());
        var echo=g.lanterns.book.echoes.get(site.id());
        String name=g.market.who(guest);
        String premise="「"+story.title()+"」  "+name+plan.reason()+"。\n"+story.request()+"\n"+Replies.status(c,old);
        var answer=Replies.revisit(c,old,id,guest);
        var path=new ArrayList<Node>();
        path.add(new Node("A",answer.near()));
        path.add(new Node("B",answer.far()));
        path.add(new Node("=",Replies.talk(guest,craft.line())));
        if(c.reserves.getOrDefault(id,0)<host.out() || c.stock(host.raw())<host.in()) {
            path.add(node("A","supply",id,Math.max(1,host.in()/2),host.raw(),
                "先把我这边的货补上，另一头就拜托你和"+name+"了。"));
        } else {
            path.add(node("A","give",guest,1,host.item(),g.market.who(id)+"寄来的"+g.vault.label(host.item())+"我收下了。"));
        }
        path.add(new Node("A",lesson.visit(guest)));
        path.add(new Node("A",Replies.talk(guest,story.near())));
        path.add(node("B","gate",site.id(),1,"",echo.gate()));
        path.add(node("B","clear",site.id(),1,"","到"+site.shortName()+"末室，带回本人的清场记录。"));
        if(!echo.witness().equals(guest)) path.add(new Node("B",Replies.talk(echo.witness(),echo.find())));
        path.add(new Node("B",Replies.talk(guest,story.far())));
        path.add(new Node("=",Replies.talk(id,"「"+story.title()+"」有了回音。"+own.signature())));
        String head="合办 · "+name+" · "+story.title();
        return new Route(id,head,premise,"合办 · "+g.parcels.request(lesson),"同行 · "+site.shortName(),
            current(c).id(),site.id().equals(c.pressure)?"watch":echo.project(),path,plan);
    }

    // A witness reveals the discovery only after payment. Instructions for a real sample
    // must still be readable before handing the item over.
    private boolean prompt(Arc a,Step t) {
        if(!t.type().equals("give")) return t.type().equals("dawn") || t.type().equals("night");
        if(a.relay!=null || a.dispatch!=null) return true;
        if(a.joint!=null) {
            var visit=a.joint;
            return t.equals(g.apprentices.courses.get(visit.guest()).task(visit.lesson()).visit(visit.guest()));
        }
        if(a.practice!=Apprentices.FIRST && a.practice!=Apprentices.SECOND) return false;
        return t.equals(g.apprentices.courses.get(a.origin).task(a.practice).visit(a.origin));
    }
    private static Node node(String track,String type,String actor,int n,String kind,String line) {
        return new Node(track,new Step(type,actor,n,kind,line));
    }
    private Route offer(Page u,Town c,String id) {
        return u.chaptersRead.getOrDefault(id,0)==0?stories.get(id):sequel(u,c,id);
    }
    boolean later(Page u,String id) {
        return u.chaptersRead.getOrDefault(id,0)>=2 && u.day==today() && u.daily.containsKey("tale:"+id);
    }

    static boolean here(Arc a,String id) {
        return a!=null && a.target()!=null && SOCIAL.contains(a.target().type()) && a.target().target().equals(id);
    }
    boolean at(Page u,String id) { return u.active.values().stream().anyMatch(a->here(a,id)); }
    String next(Page u) {
        var a=u.active.get(u.tracking);
        return a!=null && a.target()!=null && SOCIAL.contains(a.target().type())?a.target().target():null;
    }
    void showNext(Player p,String id) {
        var u=g.desk.data(p);
        var a=u.active.get(u.tracking);
        if(!here(a,id)) a=u.active.values().stream().filter(v->here(v,id)).findFirst().orElse(null);
        if(a!=null) show(p,a.origin); else index(p,0);
    }
    String line(Page u,String id,String fallback) {
        if(at(u,id)) return "等你呢。要接着上回的事说吗？";
        var a=u.active.get(id);
        if(a!=null) return "还惦记着「"+a.title+"」呢。下一步，"+hint(a)+"。";
        if(u.memories.containsKey(id)) return "上次「"+u.memories.get(id)+"」的事，我可没忘。"+fallback;
        return fallback;
    }
    void buttons(Desk.Panel b,Player p,String id) {
        var u=g.desk.data(p);
        for(var a:u.active.values()) if(here(a,id) && !id.equals(a.origin))
            b.key("接着讲 · "+a.title,hint(a),GOLDEN,q->show(q,a.origin));
        if(!stories.containsKey(id)) return;
        book.button(b,u,id);
        g.bulletin.invite(b,u,g.db.town(),id);
        g.parcels.button(b,u,g.db.town(),id);
        var a=u.active.get(id);
        if(a!=null) b.key("续 · "+a.title,hint(a),GOLDEN,q->show(q,id));
        else if(PREQUELS.contains(id) && g.society.remembered(p,id)==null)
            b.key("听听前情","走完相遇的那一章，再来这里听下文。",GOLDEN,q->g.society.guildStory(q,id));
        else if(later(u,id)) b.line("新一封信要等明晨五点。",MUTED);
        else b.key("读信 · "+offer(u,g.db.town(),id).title(),null,GOLDEN,q->preview(q,id));
    }
    void index(Player p,int page) {
        var u=g.desk.data(p);
        var c=g.db.town();
        var b=g.desk.new Panel(p);
        b.badge(Material.WRITABLE_BOOK,"未完的信   "+u.active.size()+" / 4    已归档 "+u.chapters,
            "接下的故事会保留。金色标记是你在追的那封。");
        for(var a:u.active.values()) b.key((a.origin.equals(u.tracking)?"◆ ":"")+g.market.who(a.origin)+" · "+a.title,
            hint(a),a.origin.equals(u.tracking)?GOLDEN:TEAL,q->show(q,a.origin));
        if(!u.referral.isEmpty() && g.market.residents.containsKey(u.referral))
            b.key("介绍信 · "+g.market.who(u.referral),"去这家做一笔生意，接下一趟能多得 2 声望。",TEAL,q->g.reception.open(q,u.referral));
        g.bulletin.headline(b,c);
        var list=new ArrayList<>(stories.keySet());
        var project=current(c);
        list.sort(Comparator.comparingInt((String k)->k.equals(project.lead())?0:k.equals(project.second())?1:
            k.equals(u.lastRoute)?2:u.chaptersRead.containsKey(k)?3:k.equals(u.lastTrade)?4:5));
        b.line("本期 · "+project.title()+"   来信 "+(page+1)+" / 5",MUTED);
        for(var id:list.stream().skip(page*8L).limit(8).toList()) {
            var a=g.market.policy.crafts.get(id);
            String title=u.chaptersRead.containsKey(id)?a.title():stories.get(id).title();
            b.key(g.market.who(id)+" · "+title,g.market.where(id),u.active.containsKey(id)?TEAL:IVORY,q->g.reception.open(q,id));
        }
        if(page>0) b.key("上一页",q->index(q,page-1));
        if(page<4) b.key("下一页",q->index(q,page+1));
        if(!u.chaptersRead.isEmpty()) b.key("百工手艺札",q->handbook(q,0));
        if(!u.letters.isEmpty()) b.key("旧信夹",q->book.index(q,0));
        b.key("重读结局",this::archive).back().open("街坊来信  /  第 "+c.season+" 期");
    }
    void marks(Desk.Panel b,Page u,String id) {
        var lesson=g.apprentices.courses.get(id);
        if(lesson==null) return;
        b.line(lesson.title()+"   "+Apprentices.stamp(Apprentices.marks(u,id)),GOLDEN);
        if(Apprentices.master(u,id)) {
            var visits=u.circuits.getOrDefault(id,new Cooperation.Circuit());
            b.line("熟客 · 每天可多买多卖各一批。合办第"+visits.round+"册 "+visits.stamps.size()+" / "+joint.size()+" 家。",TEAL);
            if(!visits.stamps.isEmpty()) b.key("合办簿 · "+g.market.who(id),q->book.partners(q,id));
        }
        else b.line("续信做两次手艺、走一次探路，交回信后得印。集齐三印，在这里每日可多买和多卖各一批。",MUTED);
    }
    void handbook(Player p,int page) {
        var u=g.desk.data(p);
        var b=g.desk.new Panel(p);
        var ids=new ArrayList<>(g.apprentices.courses.keySet());
        ids.sort(Comparator.comparingInt((String id)->u.chaptersRead.containsKey(id)?
            Apprentices.master(u,id)?1:0:2));
        long n=ids.stream().filter(id->Apprentices.master(u,id)).count();
        b.badge(Material.BOOK,"百工手艺札   ·   "+n+" / "+ids.size()+" 家熟客",
            "手艺初习、复习和远行各有一印。先回完店家的第一封信。");
        b.line("问店家「还有下文吗」读续信。三印盖齐，店里每天收购和出售给你的额度各多一批。",TEAL);
        for(String id:ids.stream().skip(8L*page).limit(8).toList()) {
            var item=g.apprentices.courses.get(id);
            String next=u.chaptersRead.containsKey(id)?Apprentices.stamp(Apprentices.marks(u,id)):
                "开篇 · "+stories.get(id).title;
            b.key(g.market.who(id)+" · "+item.title(),next+"    "+g.parcels.request(item.first())+" / "+
                g.parcels.request(item.second()),Apprentices.master(u,id)?GOLDEN:u.chaptersRead.containsKey(id)?TEAL:IVORY,
                q->g.reception.open(q,id));
        }
        if(page>0) b.key("上一页",q->handbook(q,page-1));
        if(page<4) b.key("下一页",q->handbook(q,page+1));
        b.key("街坊来信",q->index(q,0)).back().open("百工手艺札  /  "+(page+1)+" · 5");
    }
    void archive(Player p) {
        var b=g.desk.new Panel(p);
        var u=g.desk.data(p);
        if(u.completed.isEmpty()) b.line("将第一封信送回去，结局就会记在这里。");
        else for(String s:u.completed.stream().limit(8).toList()) b.line(s);
        b.key("回到来信",q->index(q,0)).back().open("最近八封回信");
    }
    private String needs(List<Step> path) {
        var items=new LinkedHashMap<String,Integer>();
        String where="";
        for(var step:path) {
            if(step.type().equals("give") || step.type().equals("supply")) items.merge(g.vault.label(step.name()),step.amount(),Integer::sum);
            if(step.type().equals("gate") || step.type().equals("clear")) where=g.routes.find(step.target()).shortName();
            if(step.type().equals("floor")) where+=(where.isEmpty()?"":"、")+"试炼塔第"+step.amount()+"层";
        }
        var plan=new StringJoiner("　");
        if(!items.isEmpty()) {
            var list=new StringJoiner("、");
            items.forEach((item,n)->list.add(item+"×"+n));
            plan.add("至少带 "+list);
        }
        if(!where.isEmpty()) plan.add("去 "+where);
        return plan.toString();
    }
    void preview(Player p,String id) {
        g.market.tick();
        var u=g.desk.data(p);
        var c=g.db.town();
        if(u.active.containsKey(id)) { show(p,id); return; }
        var m=g.society.remembered(p,id);
        if(PREQUELS.contains(id) && m==null) { g.society.guildStory(p,id); return; }
        Route r=offer(u,c,id);
        var b=g.desk.new Panel(p);
        var proof=g.society.present(p,id);
        var craft=g.market.policy.crafts.get(id);
        b.badge(Material.valueOf(craft.item()),r.title(),g.market.who(id)+"  /  "+g.market.where(id));
        if(m!=null && !u.chaptersRead.containsKey(id)) b.line(m.title()+" · "+m.clue(),MUTED);
        b.line(r.premise());
        if(r.invitation()!=null) {
            var i=r.invitation();
            b.line("第"+i.round()+"册 · 第"+i.ordinal()+"家   办完后，"+g.market.who(i.guest())+"明早优先进料，按同业价出售。",TEAL);
        }
        if(u.chaptersRead.getOrDefault(id,0)>0) marks(b,u,id);
        if(later(u,id)) b.line(g.market.who(id)+"还在整理今天的收据。明晨五点再来。",MUTED);
        else if(u.active.size()>=4) b.line("手头还有四封未完的信，先办完其中一封。",ROSE);
        else if(proof==null) b.key("带我认路",q->g.guide(q,id)).key("回到身边再看",q->preview(q,id));
        else {
            int clue=m==null?0:m.branch();
            int volume=u.chaptersRead.getOrDefault(id,0);
            for(int i:new int[]{1,2}) {
                var path=r.select(clue,i);
                String vote=i==1?r.voteA:r.voteB;
                String cost=path.stream().anyMatch(s->s.type().equals("floor")||s.type().equals("clear"))?"含远征":"";
                b.line((i==1?"一  ":"二  ")+r.name(i)+"   "+path.size()+" 步 "+cost+"  ·  "+title(vote),i==1?TEAL:GOLDEN);
                String needs=needs(path);
                if(!needs.isEmpty()) b.line(needs,MUTED);
                b.key(r.name(i),"接下此线，本章不再换路。",i==1?TEAL:GOLDEN,
                    q->begin(q,r,proof,volume,c.day,m,i));
            }
        }
        b.key("回到来信",q->index(q,0)).back().open("选一条路  /  "+g.market.who(id));
    }
    private void begin(Player p,Route r,Presence proof,int volume,long day,Memory remembered,int branch) {
        String id=r.actor;
        if(proof==null || !proof.equals(g.society.present(p,id)) || !Objects.equals(remembered,g.society.remembered(p,id))) {
            p.sendMessage(text("还没签下这封信。请到"+g.market.who(id)+"身边，重新选一次。",GOLDEN));
            preview(p,id);
            return;
        }
        g.db.update(p.getUniqueId(),"letter:"+id,(u,c)->{
            check(!u.active.containsKey(id) && !later(u,id) && u.active.size()<4,"先看看手里的信。");
            check(day==today() && day==c.day && volume==u.chaptersRead.getOrDefault(id,0) && r.equals(offer(u,c,id)),
                "来信变了，请再读一次。");
            Arc a=new Arc();
            a.id=UUID.randomUUID().toString(); a.origin=id; a.title=r.title; a.chapter=r.premise;
            a.cause=remembered==null?"":remembered.clue(); a.choice=r.name(branch);
            a.season=c.season; a.situation=c.situation; a.branch=branch; a.verdict=branch==1?r.voteA:r.voteB;
            if(volume>0) a.thread=replies.thread(id,u.originChoices.getOrDefault(id,1)).title();
            a.joint=r.invitation();
            if(a.joint!=null) {
                a.thread=joint.stories.get(a.joint.guest()).title();
                if(branch==2) a.practice=Apprentices.ROAD;
            } else if(volume>0) a.practice=branch==1?g.apprentices.next(u,c,id):Apprentices.ROAD;
            a.steps.addAll(r.select(remembered==null?0:remembered.branch(),branch));
            u.active.put(id,a); u.tracking=id; u.serialStory.track=false;
            u.log(g.market.who(id)+" · "+r.title+" · "+a.choice);
        });
        if(r.premise.length()<=96) g.society.guildLine(p,id,r.premise.replace('\n',' '));
        else g.society.guildLine(p,id,r.premise.split("\\n",2)[0]);
        show(p,id);
    }
    private String hint(Arc a) {
        var t=a.target();
        if(t==null) return "已归档";
        return switch(t.type()) {
            case "talk" -> "找"+g.market.who(t.target())+"聊聊";
            case "dawn","night" -> (t.type().equals("dawn")?"清晨":"夜里")+"找"+g.market.who(t.target());
            case "supply" -> "给"+g.market.who(t.target())+"补"+g.vault.label(t.name());
            case "give" -> "给"+g.market.who(t.target())+" "+g.vault.label(t.name())+" ×"+t.amount();
            case "gate" -> "到达"+g.routes.find(t.target()).shortName()+"集合处";
            case "clear" -> "清到"+g.routes.find(t.target()).shortName()+"最后一间";
            case "floor" -> "参加试炼塔第 "+t.amount()+" 层清场";
            case "inspect" -> "验看"+g.vault.label(t.target());
            case "craft" -> "亲手制作"+g.vault.label(t.target())+"  "+a.phase+" / "+t.amount();
            case "fish" -> "钓上鱼来  "+a.phase+" / "+t.amount();
            default -> "向公会问路";
        };
    }
    private boolean time(Step t) {
        long h=g.world.getTime();
        return switch(t.type()) {
            case "dawn" -> h<=4500 || h>=23000;
            case "night" -> h>=13000 && h<23000;
            default -> true;
        };
    }

    void show(Player p,String id) { show(p,id,null); }
    private void show(Player p,String id,String notice) {
        var u=g.desk.data(p);
        var a=u.active.get(id);
        if(a==null) { g.reception.open(p,id); return; }
        var t=a.target();
        var b=g.desk.new Panel(p);
        b.badge(Material.WRITTEN_BOOK,a.title+"  ·  "+a.choice,"第 "+(a.position+1)+" / "+a.steps.size()+" 步   "+hint(a));
        if(notice!=null) b.line(notice,ROSE);
        if(a.position==0) b.line(a.chapter,MUTED);
        else {
            var prev=a.steps.get(a.position-1);
            b.line((SOCIAL.contains(prev.type())?g.market.who(prev.target()):"上一站")+"  ·  "+prev.line(),MUTED);
        }
        if(SOCIAL.contains(t.type())) {
            String target=t.target();
            var proof=g.society.present(p,target);
            boolean give=t.type().equals("give") || t.type().equals("supply");
            b.line(g.market.where(target),GOLDEN);
            if(prompt(a,t)) b.line(t.line());
            int have=give?u.count(t.name())+Vault.plain(p,Material.valueOf(t.name())):0;
            boolean supply=t.type().equals("supply");
            if(supply) {
                b.line("整批出售或少量捐助，任选一种即可。",GOLDEN);
                var c=g.db.town();
                Order o=c.offers.get("take:"+t.target());
                if(o!=null && o.kind().equals(t.name()) && room(c,u,o)>0)
                    b.key("出售"+g.vault.label(t.name())+" ×"+o.count()+"  +"+o.coins(),"确认成交即可记入本封来信。",TEAL,q->g.market.quote(q,o));
                else b.line("本期收购已满，可以直接捐助。",MUTED);
            }
            if(give) b.line((supply?"捐助 ":"要交 ")+g.vault.label(t.name())+" ×"+t.amount()+"。已有 "+have+"，先取个人箱再取普通背包物资。",TEAL);
            if(proof==null) b.key("带我认路",q->g.guide(q,target)).key("回到身边再看",q->show(q,id));
            else if(!time(t)) {
                b.line("等到主世界的"+(t.type().equals("dawn")?"清晨":"夜里")+"再来。",ROSE);
                b.key("再看约定",q->show(q,id));
            }
            else if(give && have<t.amount()) b.line((supply?"捐助":"")+"还差 "+(t.amount()-have)+" 份。",ROSE);
            else b.key(supply?"捐给"+g.market.who(target):give?"确认交给"+g.market.who(target):"听"+g.market.who(target)+"说",null,TEAL,q->speak(q,a,proof));
        } else {
            b.line(t.line());
            if(t.type().equals("inspect")) {
                b.line("在五格内望向"+g.vault.label(t.target())+"，再按下核验。无需拆掉它。",TEAL);
                b.key("核验眼前的"+g.vault.label(t.target()),q->examine(q,a));
            }
            var site=g.routes.find(t.target());
            if(site!=null) {
                b.line("集合处  "+Guild.xyz(site.gate()),GOLDEN);
                if(t.type().equals("gate") && g.near(p,site.gate(),8))
                    b.key("记录路标",q->{ visit(q,a); show(q,id); });
                else b.key("查看驿车与集合点",q->g.desk.site(q,site,0,0));
            }
        }
        if(a.dispatch!=null) b.line("续闻 · 回报  "+a.dispatch.fame()+" 声望   "+a.dispatch.coins()+" 绿宝石",MUTED);
        if(a.relay!=null) {
            var x=a.relay;
            b.line("顺路 · 回报  "+x.fame()+" 声望   "+x.fare()+" 绿宝石",MUTED);
        }
        if(!id.equals(u.tracking) || u.serialStory.track) b.key("追踪这封信",q->{
            g.db.update(q.getUniqueId(),"track",(v,c)->{ live(v,a); v.tracking=id; v.serialStory.track=false; });
            show(q,id);
        });
        b.key("翻阅前文",q->previous(q,id)).key("回到来信",q->index(q,0)).back().open("往来书  /  "+g.market.who(id));
    }
    void previous(Player p,String id) {
        var a=g.desk.data(p).active.get(id);
        check(a!=null,"这封信已经归档。");
        var b=g.desk.new Panel(p);
        if(!a.cause.isEmpty()) b.line(a.cause,MUTED);
        b.line(a.chapter);
        b.line("第 "+a.season+" 期 · "+title(a.situation)+"   你的选择 · "+a.choice,GOLDEN);
        for(int i=0;i<a.position;i++) {
            var t=a.steps.get(i);
            b.line((SOCIAL.contains(t.type())?g.market.who(t.target()):"行旅")+"  "+t.line(),i%2==0?TEAL:IVORY);
        }
        b.key("接着讲",q->show(q,id)).back().open(a.title);
    }
    private static Arc live(Page u,Arc expected) {
        var a=u.active.get(expected.origin);
        check(a!=null && a.id.equals(expected.id) && a.position==expected.position,"上回的事已经办完，翻一下新页吧。");
        return a;
    }
    private void speak(Player p,Arc expected,Presence proof) {
        var a=live(g.desk.data(p),expected);
        var t=a.target();
        String id=t.target();
        check(SOCIAL.contains(t.type()),"翻开当前一页再核验。");
        if(proof==null || !proof.equals(g.society.present(p,id)) || !time(t)) {
            // Return a fresh view, never reuse the previous witness or retry a handover.
            String notice="和"+g.market.who(id)+"错开了。这一步替你留着，"+(t.type().equals("give") || t.type().equals("supply")?"这次没有收取物品。":"见面再接着说。");
            p.sendMessage(text(notice,GOLDEN));
            show(p,a.origin,notice);
            return;
        }
        boolean give=t.type().equals("give") || t.type().equals("supply");
        if(give) g.vault.deposit(p,t.name(),t.amount());
        g.db.apply(p.getUniqueId(),"arc:"+a.id+"/"+a.position,"dialogue:"+id,(u,c)->{
            var cur=live(u,a);
            if(give) {
                u.take(t.name(),t.amount());
                c.put(t.name(),t.amount());
                ++c.deliveries; ++u.deliveries;
                g.charter.record(u,"inventory_basic");
            }
            advance(u,c,cur,1);
        });
        if(t.type().equals("talk") || give) g.society.guildLine(p,id,t.line());
        var u=g.desk.data(p);
        if(u.active.containsKey(a.origin)) show(p,a.origin);
        else if(a.dispatch!=null) g.bulletin.finish(p,a);
        else if(a.relay!=null) g.parcels.finish(p,a);
        else {
            var b=g.desk.new Panel(p);
            b.badge(Material.GLOW_INK_SAC,"「"+a.title+"」  ·  "+a.choice,"声望 +12    个人箱 +3 绿宝石");
            b.line(t.line());
            b.line(g.market.who(id)+"收下了你的回信。城议倾向「"+title(a.verdict)+"」。",TEAL);
            marks(b,u,id);
            book.button(b,u,id);
            if(!later(u,id)) b.key("读下一封",q->preview(q,id));
            else b.line("下一封回信将于明晨五点抵达。",MUTED);
            b.key("灯河晨报",g.market::paper).key("回到来信",q->index(q,0)).back().open("灯下归档  /  "+g.market.who(id));
        }
    }
    // Only an actual sale on the open step counts. One letter per issuer, no retroactive credit.
    void traded(Page u,Town c,Order o) {
        if(!o.side().equals("take")) return;
        var a=u.active.get(o.issuer());
        if(a==null || !a.target().type().equals("supply") || !a.target().target().equals(o.issuer())
                || !a.target().name().equals(o.kind()) || a.target().amount()>o.count()) return;
        advance(u,c,a,1);
    }
    private void advance(Page u,Town c,Arc a,int amount) {
        var t=a.target();
        int need=t.type().equals("craft") || t.type().equals("fish")?t.amount():1;
        if((a.phase+=amount)<need) return;
        a.phase=0;
        ++a.position;
        if(a.target()!=null) return;
        if(a.dispatch!=null) {
            g.bulletin.rules.close(u,c,a,g.market.who(a.dispatch.tomorrow()));
            return;
        }
        if(a.relay!=null) {
            g.parcels.rules.close(u,c,a,g.market.who(a.origin),g.market.who(a.relay.recipient()));
            return;
        }
        u.active.remove(a.origin);
        if(u.tracking.equals(a.origin)) u.tracking=u.active.keySet().stream().findFirst().orElse("");
        u.lastRoute=a.origin; u.lastVerdict=a.verdict;
        u.memories.put(a.origin,a.choice);
        u.originChoices.putIfAbsent(a.origin,a.branch);
        u.latestChoices.put(a.origin,a.branch);
        String friend=g.market.policy.crafts.get(a.origin).friend();
        if(a.steps.stream().anyMatch(v->v.target().equals(friend))) {
            change(u.esteem,friend,1);
            if(!u.chaptersRead.containsKey(friend)) u.memories.put(friend,g.market.who(a.origin)+"的"+a.choice);
        }
        joint.finish(u,c,a);
        if(a.joint!=null && !a.joint.guest().equals(friend)) change(u.esteem,a.joint.guest(),1);
        Apprentices.finish(u,a);
        change(u.esteem,a.origin,2);
        change(u.chaptersRead,a.origin,1);
        Replies.file(u,a);
        change(u.daily,"tale:"+a.origin,1);
        u.worked(today());
        ++u.chapters;
        ++c.journeys;
        u.earn(12,3);
        String title=g.market.who(a.origin)+" · "+a.title+" · "+a.choice;
        u.log("归档 "+title);
        push(u.completed,title+"　"+t.line(),16);
        if(c.day==today()) contribute(u,c,"story",3,a.verdict);
        if(a.joint==null) c.news(g.market.who(a.origin)+"的一封来信已经有了回音。");
        else c.news(g.market.who(a.origin)+"和"+g.market.who(a.joint.guest())+"办完了「"+a.thread+"」。");
    }
    private void examine(Player p,Arc a) {
        var step=live(g.desk.data(p),a).target();
        check(step.type().equals("inspect"),"翻开当前一页再核验。");
        if(!g.parcels.sees(p,step)) {
            p.sendMessage("没看清"+g.vault.label(step.target())+"。走近些，对着它再打开这封来信。");
            return;
        }
        g.db.apply(p.getUniqueId(),"arc:"+a.id+"/"+a.position,"inspect:"+step.target(),(u,c)->{
            advance(u,c,live(u,a),1);
        });
        show(p,a.origin);
    }
    private void visit(Player p,Arc a) {
        var t=a.target();
        check(t.type().equals("gate") && g.near(p,g.routes.find(t.target()).gate(),8),"请到约定的集合点附近。");
        g.db.apply(p.getUniqueId(),"arc:"+a.id+"/"+a.position,"gate:"+t.target(),(u,c)->{
            advance(u,c,live(u,a),1);
            g.charter.record(u,"survey_basic");
        });
        changed(p);
    }
    void tick(Player p) {
        if(!g.playing(p)) return;
        var u=g.desk.data(p);
        for(var a:u.active.values()) {
            var t=a.target();
            if(t.type().equals("gate") && g.near(p,g.routes.find(t.target()).gate(),8)) visit(p,a);
        }
    }
    void cleared(Page u,Town c,Expeditions.Site site,int floor) {
        for(var a:List.copyOf(u.active.values())) {
            var t=a.target();
            if(site.id().equals(t.target()) && (t.type().equals("clear") && floor==site.rooms().size() ||
               t.type().equals("floor") && site.tower() && t.amount()==floor)) advance(u,c,a,1);
        }
    }
    void changed(Player p) {
        var u=g.desk.data(p);
        var a=u.active.get(u.tracking);
        if(a!=null) p.sendMessage(net.kyori.adventure.text.Component.text("◆ "+a.title+"  ·  "+hint(a),TEAL));
    }

    record Work(UUID player,Material item) {}
    record Batch(int before,List<Arc> eligible,int limit,String signed,int output) {}
    final Map<Work,Batch> crafts=new HashMap<>();
    static int held(Player p,Material m) {
        var cursor=p.getItemOnCursor();
        return Vault.plain(p,m)+(new ItemStack(m).isSimilar(cursor)?cursor.getAmount():0);
    }
    @EventHandler(priority=EventPriority.MONITOR,ignoreCancelled=true)
    public void craft(CraftItemEvent event) {
        if(!(event.getWhoClicked() instanceof Player p) || !g.allowed(p) || g.db.failed() ||
            !g.checked.contains(p.getUniqueId()) || event.getAction()==InventoryAction.NOTHING ||
            event.getCurrentItem()==null || event.getCurrentItem().isEmpty()) return;
        var result=event.getCurrentItem();
        var m=result.getType();
        if(!result.isSimilar(new ItemStack(m)) || event.getRecipe().getResult().getType()!=m) return;
        var u=g.desk.data(p);
        var list=u.active.values().stream().filter(a->a.target().type().equals("craft") &&
            a.target().target().equals(m.name())).toList();
        var signed=g.jobs.matches(p,"craft");
        if(signed!=null && g.jobs.step(signed).item()!=m) signed=null;
        if(list.isEmpty() && signed==null) return;
        var work=new Work(p.getUniqueId(),m);
        var batch=crafts.get(work);
        int cap=event.isShiftClick()?64:result.getAmount();
        if(batch!=null) {
            crafts.put(work,new Batch(batch.before(),batch.eligible(),batch.limit()+cap,batch.signed(),batch.output())); return;
        }
        crafts.put(work,new Batch(held(p,m),list,cap,signed==null?null:signed.key(),Math.max(1,result.getAmount())));
        Bukkit.getScheduler().runTask(g,()->{
            var b=crafts.remove(work);
            if(!g.allowed(p) || b==null || g.db.failed()) return;
            int delta=Math.min(b.limit(),held(p,m)-b.before());
            if(delta>0 && !b.eligible().isEmpty()) count(p,b.eligible(),delta,"craft:"+m);
            if(b.signed()!=null && delta>=b.output()) g.jobs.credit(p,b.signed(),delta/b.output());
        });
    }
    @EventHandler(priority=EventPriority.MONITOR,ignoreCancelled=true)
    public void caught(PlayerFishEvent event) {
        var p=event.getPlayer();
        if(!g.allowed(p) || g.db.failed() || !g.checked.contains(p.getUniqueId()) ||
            event.getState()!=PlayerFishEvent.State.CAUGHT_FISH || !(event.getCaught() instanceof org.bukkit.entity.Item item) ||
            !Set.of(Material.COD,Material.SALMON,Material.PUFFERFISH,Material.TROPICAL_FISH).contains(item.getItemStack().getType())) return;
        var list=g.desk.data(p).active.values().stream().filter(a->a.target().type().equals("fish")).toList();
        if(!list.isEmpty()) count(p,list,1,"fish");
        var job=g.jobs.matches(p,"fish");
        if(job!=null) g.jobs.credit(p,job.key(),1);
    }
    private void count(Player p,List<Arc> list,int n,String reason) {
        g.desk.action(p,()->{
            g.db.update(p.getUniqueId(),reason,(u,c)->{
                for(var a:list) advance(u,c,live(u,a),n);
            });
            changed(p);
        });
    }
}
