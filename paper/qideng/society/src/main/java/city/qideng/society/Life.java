package city.qideng.society;

import java.util.*;
import java.time.Instant;
import java.util.concurrent.TimeUnit;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.NamedTextColor;
import org.bukkit.Bukkit;
import org.bukkit.entity.*;
import static city.qideng.society.Brain.*;
import static city.qideng.society.Brain.Act.*;
import static city.qideng.society.Society.Actor;
import static city.qideng.society.Diary.*;

/** Only this main-thread controller can translate a decision into an action. */
final class Life {
    private static long now() { return TimeUnit.NANOSECONDS.toMillis(System.nanoTime()); }
    static String key(Player p) { return "p:"+p.getUniqueId(); }
    private final Society city;
    final Director director;
    private final int interval;
    private final Map<UUID,Turn> privateTalk=new HashMap<>();
    private record LastLine(Actor actor,String line,long expires) {}
    private final Map<UUID,LastLine> previous=new HashMap<>();
    void said(Player p,Actor a,String line) {
        previous.put(p.getUniqueId(),new LastLine(a,line,now()+60_000));
    }
    private final Map<UUID,Long> throttle=new HashMap<>();
    private final Map<String,Long> nextVisit=new HashMap<>();
    private final Map<String,Meet> busy=new HashMap<>();
    private final Set<Meet> meetings=new LinkedHashSet<>();
    private record Turn(Player player,Actor actor,boolean voice,long due,UUID dialog) {}
    private record Contacts(Actor friend,Actor neighbor) {
        Actor target(Act act) { return act==Act.neighbor?neighbor:friend; }
    }
    private static final class Meet {
        final Actor a,b;
        final boolean letter;
        final long deadline=now()+45_000;
        long started;
        int step;
        Meet(Actor a,Actor b,boolean letter) { this.a=a; this.b=b; this.letter=letter; }
    }
    private int pulses,turn,privateCount,approaches,exchanges,letters,helped,walks,rejected,planned,shopQuestions;
    private long timeline;
    private Actor deciding;
    Life(Society city,int interval) {
        this.city=city;
        this.interval=interval;
        director=new Director(city.cast.directory,city.diary,Instant.now());
        timeline=now()+14_000;
    }
    String goal(Cast.Person p) { return director.goal(p); }
    String chapter(Cast.Person p) { return director.chapter(p); }
    String schedule(Cast.Person p,long worldTime) { return Director.schedule(p,worldTime); }

    String status() {
        return "pending="+privateTalk.size()+" private="+privateCount+" visits="+approaches+" pairs="+exchanges
            +" letters="+letters+" shared="+helped+" moving="+walks+" dropped="+rejected
            +" meetings="+meetings.size()+" planned="+planned+" shopQuestions="+shopQuestions+" "+director.status();
    }
    void retire(Actor actor) {
        var meet=busy.get(actor.id());
        if(meet!=null) end(meet);
        privateTalk.values().removeIf(t->t.actor==actor);
        previous.values().removeIf(prev->prev.actor==actor);
        nextVisit.remove(actor.id());
    }
    void cancel(UUID id,boolean voiceOnly) {
        var active=privateTalk.get(id);
        if(active!=null && (!voiceOnly || active.voice)) privateTalk.remove(id);
        if(!voiceOnly) { throttle.remove(id); previous.remove(id); }
    }
    void forget(UUID id,String only) {
        previous.remove(id);
        var active=privateTalk.get(id);
        if(active!=null && (only==null || only.equals(active.actor.id()))) privateTalk.remove(id);
    }
    private boolean accept(Player p,Actor a) {
        if(!city.near(p,a)) { p.sendMessage("请走近这位居民，面向对方，等交易结束再聊。"); return false; }
        UUID id=p.getUniqueId();
        long n=now();
        if(privateTalk.containsKey(id) || n<throttle.getOrDefault(id,n)) {
            p.sendMessage("稍等片刻，再说下一句。"); return false;
        }
        throttle.put(id,n+1600);
        return true;
    }
    boolean busyWith(Player p) { return privateTalk.containsKey(p.getUniqueId()); }
    private boolean talking(Actor a) { return privateTalk.values().stream().anyMatch(t->t.actor==a); }
    private Actor friend(Actor a) { return city.actors.get(a.person().friend()); }
    private String friendName(Actor a) {
        var f=city.cast.people.get(a.person().friend());
        return f==null?"暂无":f.name();
    }
    private String scene(Actor a) {
        var v=a.body();
        var w=v.getWorld();
        String duty=a.person().dock()?city.yard.workReport(a.uuid()):
            a.person().shop()?"开铺中，有"+v.getRecipeCount()+"笔挂牌交易":"在市集步道上";
        return (w.isDayTime()?"白天":"夜间")+(w.hasStorm()?"，下雨":"，晴朗")+"。"+duty;
    }
    private boolean potential(Actor a,Actor b) {
        return b!=null && a!=b && city.valid(a) && city.valid(b) && a.body().getWorld()==b.body().getWorld()
            && a.person().district().equals(b.person().district())
            && a.body().getLocation().distanceSquared(b.body().getLocation())<=64*64;
    }
    private boolean witness(Actor a,int range) {
        if(!city.valid(a)) return false;
        for(Player p:Bukkit.getOnlinePlayers())
            if(city.ready(p) && p.getWorld()==a.body().getWorld() && p.canSee(a.body())
                    && p.getLocation().distanceSquared(a.body().getLocation())<=range*range) return true;
        return false;
    }
    private boolean close(Actor a,Actor b) {
        var v=a.body(); var u=b.body();
        double d=a.person().dock()?2.35:11;
        return v.getLocation().distanceSquared(u.getLocation())<=d*d && v.hasLineOfSight(u) && u.hasLineOfSight(v);
    }
    private boolean canMeet(Actor a,Actor b) {
        return potential(a,b) && free(a,b) && !talking(b)
            && (!a.person().dock() || city.yard.available(b.uuid()));
    }
    /** Resolve server-owned actor handles before inference. An old answer cannot target a replacement. */
    private Contacts contacts(Actor a,String words) {
        if(a.person().distant()) return new Contacts(null,null);
        var b=friend(a);
        if(!words.isEmpty()) {
            if(words.matches(".*(找|问问|捎|拜访|约|去见|聊聊|问候|打听|见见).*")) {
                for(var person:city.cast.people.values()) if(!person.id().equals(a.id()) && words.contains(person.name())) {
                    var asked=city.actors.get(person.id());
                    if(!canMeet(a,asked)) return new Contacts(null,null);
                    return b==asked?new Contacts(b,null):new Contacts(null,asked);
                }
            }
            return new Contacts(canMeet(a,b)?b:null,null);
        }
        var alt=city.actors.values().stream()
            .filter(other->other!=b && !other.person().distant() && canMeet(a,other))
            .min(Comparator.<Actor>comparingLong(other->city.diary.get(a.id(),other.peer()).seen())
                .thenComparingDouble(other->other.body().getLocation().distanceSquared(a.body().getLocation())))
            .orElse(null);
        return new Contacts(canMeet(a,b)?b:null,alt);
    }
    private String optionsScene(Actor a,Contacts c) {
        String facts=scene(a);
        if(c.neighbor!=null) {
            var other=c.neighbor;
            facts+="。行动 neighbor 只会联系"+other.person().title()+"，你们"+city.diary.get(a.id(),other.peer()).describe()
                +"。选它可以"+(a.person().dock()?"走去碰面":"问候或捎信")+"，勿转述旅人的话。";
        }
        return facts;
    }
    private EnumSet<Act> choices(Actor a,Contacts contacts) {
        var allowed=EnumSet.of(chat,greet);
        var p=a.person();
        if(p.walker()) allowed.addAll(List.of(shelter,market,wait_here));
        if(p.shop()) allowed.add(trade);
        if(p.dock() && !busy.containsKey(a.id()) && city.yard.available(a.uuid())) allowed.add(inspect);
        if(contacts!=null && contacts.friend!=null) allowed.add(p.dock()?visit:letter);
        if(contacts!=null && contacts.neighbor!=null) allowed.add(neighbor);
        return allowed;
    }
    private boolean free(Actor a,Actor b) {
        return !busy.containsKey(a.id()) && !busy.containsKey(b.id())
            && now()>=nextVisit.getOrDefault(a.id(),Long.MIN_VALUE)
            && now()>=nextVisit.getOrDefault(b.id(),Long.MIN_VALUE);
    }
    private static String marker(String key) { return switch(key) {
        case "sheep","flag"->"羊毛"; case "cleric","fletch"->"药水"; case "armor","smith"->"装备";
        case "ward"->"换岗"; default->"近况";
    }; }
    private String apply(Actor a,Actor b,Act act) {
        Villager v=a.body();
        switch(act) {
            case point -> { return ""; }
            case shelter,market,wait_here -> {
                if(!city.residents.takeWalk(a.uuid(),a.nativeGeneration(),act==wait_here?"wait":act.name())) return "";
                walks++;
            }
            case inspect -> {
                if(busy.containsKey(a.id()) || !city.yard.inspect(a.uuid())) return "";
                walks++;
            }
            case trade -> {
                if(!city.frontier.attendStore(v,true)) return "";
                v.swingMainHand();
            }
            case greet -> v.swingMainHand();
            case visit,letter,neighbor -> {
                if(!arrange(a,b)) return "";
                return a.person().dock()?"约了"+b.name()+"碰面":"约了"+b.name()+"谈近况";
            }
            case share -> {
                if(b==null || !city.yard.offerWool(a.uuid(),b.uuid(),true)) return "";
                v.swingMainHand();
                helped++;
                return "为锦书备了六团白羊毛";
            }
            case chat,decline -> {}
        }
        return act.title;
    }
    void invite(Player p,Actor a) {
        if(!accept(p,a)) return;
        Actor b=friend(a);
        if(!potential(a,b)) { p.sendMessage("那位熟人这会儿不在附近，稍后再来。"); return; }
        if(arrange(a,b)) p.sendMessage("已约"+b.name()+"。工单优先，忙完才会碰面或捎信。");
        else p.sendMessage("他们正在忙，等一会儿再约吧。");
    }
    void speak(Player p,Actor a,String words,boolean voice) {
        if(!accept(p,a)) return;
        words=words.strip();
        if(!acceptable(words)) {
            p.sendMessage("请用一句简短的话，别填账号、密码、链接或联系方式。"); return;
        }
        var desk=city.guild();
        if(desk!=null && !a.person().distant() && desk.talk(p,a.id(),words)) return;
        var contacts=contacts(a,words);
        var memory=city.diary.get(a.id(),key(p));
        var recalled=Taste.requested(words,memory.interest());
        String facts=optionsScene(a,contacts)+director.context(a.person(),a.body().getWorld().getTime());
        if(desk!=null && !a.person().distant()) facts+=desk.civicHint(a.id());
        var last=previous.remove(p.getUniqueId());
        if(last!=null && last.actor==a && last.expires>now())
            facts+="。你刚才对这位来客说过「"+last.line+"」。听听他怎么接话，不要再重复这一句。";
        if(recalled!=null && !recalled.isEmpty()) facts+="。这次问到的喜好是"+recalled+"，按原词回答。";
        Set<Act> allowed=recalled==null?choices(a,contacts):Set.of(chat);
        // An explicit errand must not silently turn into a greeting or go to a different friend.
        if(recalled==null && !a.person().dock() && words.matches("^(?:请(?:你)?|麻烦(?:你)?)?(?:帮我)?捎(?:封|个)?(?:信|口信)给.+")) {
            var recipient=contacts.neighbor!=null?contacts.neighbor:contacts.friend;
            var action=contacts.neighbor!=null?neighbor:letter;
            String to=words.substring(words.indexOf("给")+1).stripLeading();
            if(recipient!=null && allowed.contains(action) && to.startsWith(recipient.name())
                    && to.substring(recipient.name().length()).matches("^(?:[，,。！？!?、 ].*)?$")) {
                allowed=Set.of(action);
                facts+="。来访者请你联络"+recipient.name()+"，只答复愿意递送，不能声称已经送达。";
            } else {
                allowed=Set.of(chat);
                facts+="。这次没有确认到可联系的收件人，不能承诺递送。";
            }
        }
        var request=new Input(director.today(a.person()),Mode.PLAYER,"旅人",friendName(a),facts,words,
            memory,likes(words),subject(words),allowed);
        var turn=new Turn(p,a,voice,now()+7200,city.book.dialogStamp(p));
        privateTalk.put(p.getUniqueId(),turn);
        if(!city.brain.submit(request,decision->answer(turn,contacts,request,decision))) {
            privateTalk.remove(p.getUniqueId());
            p.sendMessage("排队的人有点多，稍后再聊。");
        } else {
            if(a.person().walker())city.residents.attend(a.uuid(),a.nativeGeneration(),p);
            // Do not let a shopkeeper walk behind the counter between accepting and answering.
            // The turn's identity matters even when the same player starts a new conversation.
            if(a.person().shop() && city.frontier.awaitReply(a.body(),p,
                    ()->city.isEnabled() && privateTalk.get(p.getUniqueId())==turn && now()<=turn.due && city.valid(a)))
                shopQuestions++;
            p.sendActionBar(Component.text(a.name()+"在听",NamedTextColor.AQUA));
        }
    }
    private void answer(Turn t,Contacts contacts,Input request,Decision d) {
        var p=t.player;
        var a=t.actor;
        if(!privateTalk.remove(p.getUniqueId(),t) || now()>t.due || !city.near(p,a)
                || t.voice && !city.voice.addressed(p,a.body())) { rejected++; return; }
        var v=a.body();
        v.lookAt(p);
        String receipt=apply(a,contacts.target(d.action()),d.action());
        if(a.person().shop() && (d.action()==chat || d.action()==greet || d.action()==decline))
            city.frontier.acknowledgeVisitor(v,p);
        String line=receipt.isEmpty()?"等手上这件事忙完再说吧。":d.reply();
        if(d.action()==trade && v.getRecipeCount()>0)
            p.sendMessage(Component.text("店里有"+v.getRecipeCount()+"笔交易。普通右键打开货单。",NamedTextColor.YELLOW));
        String topic=request.subject().isEmpty()?subject(line):request.subject();
        var memory=city.diary.get(a.id(),key(p));
        city.diary.record(Map.of(new Key(a.id(),key(p)),
            memory.visit(topic,request.interest(),Taste.stated(request.words(),false),receipt)));
        p.sendMessage(Component.text(a.name()+"　",NamedTextColor.GOLD).append(Component.text(line,NamedTextColor.WHITE)));
        if(d.action()!=chat && !receipt.isEmpty()) p.sendActionBar(Component.text(a.name()+" · "+receipt,NamedTextColor.GREEN));
        city.voice.replyFolk(p,v,a.generation(),a.person().voice(),line);
        said(p,a,line);
        city.heard(p,a);
        city.book.resume(p,a.person(),t.dialog,line);
        privateCount++;
        var guide=city.guild();
        if(guide!=null) guide.answered(p,new GuildDoor.Presence(a.id(),v.getUniqueId(),a.generation()));
    }

    private boolean arrange(Actor a,Actor b) {
        if(!potential(a,b) || !free(a,b)) return false;
        var m=new Meet(a,b,!a.person().dock() && !close(a,b));
        meetings.add(m); busy.put(a.id(),m); busy.put(b.id(),m);
        return true;
    }
    private void end(Meet m) {
        if(!meetings.remove(m)) return;
        busy.remove(m.a.id(),m);
        busy.remove(m.b.id(),m);
        long until=now()+(m.step>=3?20_000:3800);
        nextVisit.put(m.a.id(),until); nextVisit.put(m.b.id(),until);
    }
    private boolean present(Meet m) {
        if(!meetings.contains(m) || now()>m.deadline || !potential(m.a,m.b)
                || !witness(m.a,26) && !witness(m.b,26)) return false;
        return m.letter || (close(m.a,m.b) && (!m.a.person().dock()
            || city.yard.available(m.a.uuid()) && city.yard.available(m.b.uuid())));
    }
    private void advance(Meet m) {
        if(now()>=m.deadline || !potential(m.a,m.b) || !witness(m.a,26) && !witness(m.b,26)) {
            end(m); return;
        }
        if(m.step>=2 || talking(m.a) || talking(m.b)) return;
        if(m.a.person().dock()) {
            if(!city.yard.available(m.a.uuid()) || !city.yard.available(m.b.uuid())) {
                m.step=0; return;
            }
            if(m.step==0 || now()-m.started>14_000) {
                if(!city.yard.visit(m.a.uuid(),m.b.uuid())) return;
                m.started=now(); m.step=1; approaches++;
            }
        }
        if(!city.brain.idle() || !present(m)) return;
        if(!m.letter) {
            m.a.body().lookAt(m.b.body()); m.b.body().lookAt(m.a.body());
            for(var a:List.of(m.a,m.b)) if(a.person().walker()) city.residents.takeWalk(a.uuid(),a.nativeGeneration(),"wait");
        }
        m.step=2;
        var a=m.a; var b=m.b;
        var q=new Input(director.today(a.person()),Mode.OPEN,b.name(),friendName(a),context(m,a),"",
            city.diary.get(a.id(),b.peer()),"",marker(a.id()),Set.of(chat,greet));
        if(!city.brain.submit(q,d->open(m,d))) end(m);
    }
    private String context(Meet m,Actor a) {
        return (m.letter?"同镇捎信，对方不在眼前。":"面对面。")+scene(a);
    }
    private void publicLine(Meet m,Actor sender,Actor receiver,String line) {
        for(Player p:Bukkit.getOnlinePlayers()) if(city.ready(p) && p.canSee(sender.body()) && p.canSee(receiver.body())
                && (city.visible(p,sender.body(),10) || city.visible(p,receiver.body(),10))) {
            String title=m.letter?"〔镇邮〕"+sender.name()+" 致 "+receiver.name():sender.name()+" 对 "+receiver.name();
            p.sendMessage(Component.text(title+"　",NamedTextColor.DARK_AQUA)
                .append(Component.text(line,NamedTextColor.GRAY)));
        }
    }
    private void open(Meet m,Decision first) {
        if(!present(m)) { end(m); return; }
        var a=m.a; var b=m.b;
        var options=choices(b,null);
        options.add(decline);
        boolean mayShare=!m.letter && a.id().equals("flag") && b.id().equals("sheep")
            && city.yard.offerWool(b.uuid(),a.uuid(),false);
        if(mayShare) options.add(share);
        String extra=mayShare?"。双方在木桶旁，可以为锦书备一批六团白羊毛。":"";
        var q=new Input(director.today(b.person()),Mode.REPLY,a.name(),friendName(b),context(m,b)+extra,first.reply(),
            city.diary.get(b.id(),a.peer()),"",marker(a.id()),options);
        String topic=subject(first.reply());
        if(!city.brain.submit(q,d->reply(m,topic,d))) { end(m); return; }
        apply(a,b,first.action());
        publicLine(m,a,b,first.reply());
    }
    private void reply(Meet m,String topic,Decision response) {
        if(!present(m)) { end(m); return; }
        var a=m.a; var b=m.b;
        String receipt=apply(b,a,response.action());
        boolean delivered=response.action()==share && !receipt.isEmpty();
        String line=receipt.isEmpty()?"我再确认一下，先别急。":response.reply();
        publicLine(m,b,a,line);
        if(delivered) publicLine(m,b,a,"〔实物交接〕白羊毛六团已放进锦书的木桶。");
        if(topic.isEmpty()) topic=subject(line);
        String subject=delivered?"羊毛":topic.isEmpty()?marker(a.id()):topic;
        String event=m.letter?"捎了信":"见了面";
        var outgoing=city.diary.get(a.id(),b.peer()).note(subject,"",delivered?"收到白羊毛六团":event,delivered,delivered?"织旗":"");
        var incoming=city.diary.get(b.id(),a.peer()).note(subject,"",delivered?receipt:event,delivered,delivered?"织旗":"");
        city.diary.record(Map.of(new Key(a.id(),b.peer()),outgoing,new Key(b.id(),a.peer()),incoming));
        m.step=3; exchanges++;
        if(m.letter) letters++;
        end(m);
    }
    private void initiate() {
        if(deciding!=null || now()<timeline || !city.brain.idle() || !meetings.isEmpty()
                || !privateTalk.isEmpty() || Bukkit.getOnlinePlayers().isEmpty()) return;
        var nearby=city.actors.values().stream().filter(a->!a.person().clerk() && witness(a,20) && !busy.containsKey(a.id()))
            .sorted(Comparator.comparingInt(a->a.person().index())).toList();
        if(nearby.isEmpty()) return;
        Actor a=nearby.get(Math.floorMod(turn++,nearby.size()));
        var c=contacts(a,"");
        Actor b=c.friend;
        var options=choices(a,c);
        if(a.person().dock() && !city.yard.available(a.uuid())) return;
        var world=a.body().getWorld();
        var action=director.routine(a.person(),world.getTime(),world.hasStorm(),options);
        if(action==null) {
            timeline=now()+3000;
            return;
        }
        var q=new Input(director.today(a.person()),Mode.ROUTINE,friendName(a),friendName(a),optionsScene(a,c),"",
            b==null?Bond.FIRST:city.diary.get(a.id(),b.peer()),"","",Set.of(action));
        timeline=now()+interval*1000L;
        deciding=a;
        if(!city.brain.submit(q,d->{
            deciding=null;
            if(!witness(a,20) || busy.containsKey(a.id()) || talking(a)
                    || a.person().dock() && !city.yard.available(a.uuid())) return;
            planned++;
            apply(a,c.target(d.action()),d.action());
        })) deciding=null;
    }
    void tick() {
        city.brain.drain();
        if(++pulses%2!=0) return;
        if(pulses%80==0) {
            director.refresh(Instant.now());
            city.diary.retry();
        }
        for(var m:List.copyOf(meetings)) advance(m);
        initiate();
    }
}
