package city.qideng.society;

import java.util.*;
import java.util.function.Predicate;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.NamedTextColor;
import org.bukkit.Bukkit;
import org.bukkit.entity.Player;
import org.bukkit.plugin.ServicePriority;
import org.qiandengji.hudpilot.SkyCity;
import org.qiandengji.hudpilot.SkyDialogue;
import static org.qiandengji.hudpilot.SkyCity.StageRole;
import static city.qideng.society.Brain.*;
import static city.qideng.society.Cast.Person;
import static city.qideng.society.Diary.*;

/** Same six island bodies, local queue and diary. All Bukkit objects stay on the server thread. */
final class IslandLife implements SkyDialogue,IslandBook {
    private final Society city;
    private final SkyCity sky;
    private final Map<String,Portrait> cast=new LinkedHashMap<>();
    private final Map<UUID,Turn> turns=new HashMap<>();
    private final Map<String,Long> next=new HashMap<>();
    private final long interval;
    private long ambient;
    private int cursor,replies,local,points,rejected,letters,dropped,spontaneous,mailLocal;
    private Letter active;
    private record Turn(Player player,StageRole actor,boolean spoken,long expires,UUID dialog) {}
    private record Letter(StageRole from,StageRole to,long expires,boolean automatic) {}
    private static long now() { return System.nanoTime()/1_000_000L; }

    static IslandBook connect(Society city) {
        var plugin=Bukkit.getPluginManager().getPlugin("QidengSky");
        return plugin instanceof SkyCity sky?new IslandLife(city,sky):null;
    }

    private IslandLife(Society city,SkyCity sky) {
        this.city=city;
        this.sky=sky;
        interval=1000L*Math.clamp(city.getConfig().getInt("ambient-seconds",35),15,300);
        ambient=now()+interval;
        for(var r:sky.portraits()) {
            if(!r.id().matches("linxi|suli|vera|mia|barton|allen") || cast.put(r.id(),r)!=null
                    || city.cast.directory.containsKey(r.id())) throw new IllegalStateException("duplicate island identity");
        }
        if(cast.size()!=6 || cast.values().stream().anyMatch(r->!cast.containsKey(r.friend()) || r.id().equals(r.friend())))
            throw new IllegalStateException("invalid island contacts");
        for(var r:cast.values()) city.cast.directory.put(r.id(),new Person(r.id(),r.id(),r.name(),r.job(),
            "浮空岛",r.nature(),r.story(),r.wish(),r.friend(),r.mark(),r.tint(),r.tint(),city.cast.directory.size(),r.id()));
    }

    @Override public void start() {
        Bukkit.getServicesManager().register(SkyDialogue.class,this,city,ServicePriority.Normal);
    }
    @Override public String status() {
        return "island="+cast.size()+" islandTurns="+replies+" islandLocal="+local+" islandPending="+turns.size()
            +" directions="+points+" islandDropped="+rejected+" islandLetters="+letters+" letterPending="+(active!=null?1:0)
            +" spontaneous="+spontaneous+" letterDropped="+dropped+" mailLocal="+mailLocal;
    }

    private Person person(String key) { return city.cast.directory.get(key); }
    @Override public String locate(Person x) { return cast.get(x.id()).place(); }
    private boolean seen(Player p,StageRole r,int distance) {
        var m=r.body();
        return city.ready(p) && p.hasPermission("qideng.travel") && sky.isEnabled() && m.isValid() && !m.isDead()
            && p.getWorld()==m.getWorld() && p.getLocation().distanceSquared(m.getLocation())<=distance*distance
            && m.isTrackedBy(p) && p.canSee(m) && p.hasLineOfSight(m);
    }

    private StageRole body(Player p,Person requested) {
        if(!city.ready(p) || !sky.isEnabled()) return null;
        var nearest=requested==null?sky.nearestActor(p):null;
        for(var r:sky.visibleCast(p)) {
            if((requested==null?r.body()==nearest:requested==person(r.key())) && seen(p,r,8)) return r;
        }
        return null;
    }
    @Override public org.bukkit.entity.LivingEntity onMap(Player p,Person x){
        if(!city.ready(p) || !sky.isEnabled() || !p.hasPermission("qideng.travel"))return null;
        for(var r:sky.visibleCast(p)) if(person(r.key())==x)return r.body();
        return null;
    }

    @Override public org.bukkit.entity.LivingEntity tracked(Player p,Person requested) {
        var r=body(p,requested);
        return r==null?null:r.body();
    }
    @Override public Person nearby(Player p,Person requested) {
        var r=body(p,requested);
        return r==null?null:person(r.key());
    }
    @Override public void narrate(Player p,Person who,String line) {
        var actor=body(p,who);
        if(actor==null) return;
        var cast=Bukkit.getServicesManager().getRegistration(org.qiandengji.hudpilot.SkyNarrator.class);
        if(cast!=null && cast.getPlugin().isEnabled() && cast.getPlugin()==Bukkit.getPluginManager().getPlugin("QidengSkyVoice"))
            cast.getProvider().converse(p,actor.body(),actor.key(),line);
    }
    @Override public void speak(Player p,Person who,String words) {
        var r=body(p,who);
        if(r==null || !sky.converse(p,r,words,words.isBlank()))
            p.sendMessage("去"+locate(who)+"找"+who.name()+"吧。走近些，看着对方说话，或直接叫名字。");
    }

    @Override public void cancel(UUID visitor) { withdraw(visitor,false); }
    @Override public void withdraw(UUID id,boolean spokenOnly) {
        var turn=turns.get(id);
        if(turn!=null && (!spokenOnly || turn.spoken)) turns.remove(id,turn);
    }
    @Override public void forget(Player p,Person only) {
        var t=turns.get(p.getUniqueId());
        if(t!=null && (only==null || t.actor.key().equals(only.id()))) cancel(p.getUniqueId());
        sky.forgetService(p,only==null?null:only.id());
    }

    private boolean privateScene(Turn t) {
        return city.isEnabled() && t.expires>=now() && seen(t.player,t.actor,8)
            && sky.visibleCast(t.player).contains(t.actor)
            && (!t.spoken || city.voice.addressed(t.player,t.actor.body()));
    }

    @Override public boolean ask(Player p,StageRole r,String words,boolean voice,boolean smallTalk,Predicate<Line> deliver) {
        if(!Bukkit.isPrimaryThread() || !cast.containsKey(r.key()) || !seen(p,r,8)
                || !sky.visibleCast(p).contains(r)) return false;
        var who=person(r.key());
        var gate=city.guild();
        if(gate!=null && acceptable(words) && gate.talk(p,who.id(),words)) return true;
        var friend=person(who.friend());
        boolean direction=words.contains("请指一下你那位朋友的方向")
            || words.contains(friend.name()) && (words.contains("指") || words.contains("在哪") || words.contains("找"));
        String positive=likes(words);
        boolean personal=!positive.isEmpty() || !Taste.stated(words,false).isEmpty() || Taste.requested(words,"")!=null;
        if(!smallTalk && !direction && !personal) return false;
        if(!acceptable(words)) {
            p.sendMessage("请说一句八十字以内的话，别带账号、密码或联系方式。");
            return true;
        }
        if(direction && !present(who.friend())) {
            p.sendMessage(friend.name()+"这会儿不在跟前，去"+locate(friend)+"看看吧。");
            return true;
        }
        var turn=new Turn(p,r,voice,now()+8000L,city.book.dialogStamp(p));
        if(!privateScene(turn)) return true;
        var id=p.getUniqueId();
        var key=new Key(who.id(),Life.key(p));
        var memory=city.diary.get(key.actor(),key.peer());
        String scene="你在"+cast.get(r.key()).place()+"，熟人是"+friend.name()+"，常在"+cast.get(friend.id()).place()
            +"。只谈你自己和眼前的交谈。交易、领奖、余额以服务菜单为准。";
        var options=direction?EnumSet.of(Act.point):EnumSet.of(Act.greet,Act.chat,Act.decline);
        var director=city.life.director;
        scene+=director.context(who,r.body().getWorld().getTime());
        var input=new Input(director.today(who),Mode.PLAYER,"一位来访者",friend.name(),scene,words,memory,positive,subject(words),options);
        turns.put(id,turn);
        if(!city.brain.submit(input,d->{
            if(!turns.remove(id,turn) || !privateScene(turn)) { rejected++; return; }
            var gesture=switch(d.action()) {
                case point -> Gesture.POINT;
                case greet -> Gesture.WAVE;
                default -> Gesture.SPEAK;
            };
            if(!deliver.test(new Line(d.reply(),gesture))) { rejected++; return; }
            String event=gesture==Gesture.POINT?"指过"+friend.name()+"的方向":d.action().title;
            city.diary.record(Map.of(key,memory.visit(input.subject(),positive,Taste.stated(words,false),event)));
            city.book.resume(p,who,turn.dialog,d.reply());
            replies++;
            if(d.local()) local++;
            if(gesture==Gesture.POINT) points++;
        })) {
            turns.remove(id,turn);
            p.sendMessage("等我把手上的事忙完，稍后再来找我吧。");
        }
        return true;
    }

    private final Map<String,StageRole> stage=new LinkedHashMap<>();
    private boolean present(String key) {
        var r=stage.get(key);
        return r!=null && r.body().isValid() && !r.body().isDead() && r.body().isInWorld()
            && r.name().equals(person(key).name());
    }
    private boolean witness(StageRole r) {
        for(Player p:r.body().getWorld().getPlayers()) if(seen(p,r,10)) return true;
        return false;
    }
    private boolean privateTurn(StageRole r) {
        return turns.values().stream().anyMatch(t->t.actor.equals(r));
    }
    private boolean valid(Letter m) {
        return active==m && sky.isEnabled() && city.isEnabled() && now()<m.expires
            && present(m.from.key()) && stage.get(m.from.key()).equals(m.from)
            && present(m.to.key()) && stage.get(m.to.key()).equals(m.to)
            && m.from.body().getWorld()==m.to.body().getWorld()
            && !privateTurn(m.from) && !privateTurn(m.to) && (witness(m.from) || witness(m.to));
    }
    @Override public void observe(List<StageRole> loaded) {
        if(!Bukkit.isPrimaryThread() || !city.isEnabled() || !sky.isEnabled()) return;
        stage.clear();
        for(var r:loaded) if(cast.containsKey(r.key())) stage.put(r.key(),r);
        if(active!=null && !valid(active)) drop(active);
        if(active!=null || now()<ambient || !turns.isEmpty() || !city.brain.idle()) return;
        var nearby=stage.values().stream().filter(r->present(r.key()) && witness(r)).toList();
        if(nearby.isEmpty()) return;
        var a=nearby.get(Math.floorMod(cursor++,nearby.size()));
        if(startLetter(a,true)) ambient=now()+Director.mailInterval(interval,a.body().getWorld().getTime());
    }

    @Override public void letter(Player p,Person x) {
        var source=body(p,x);
        if(source==null || !source.equals(stage.get(x.key()))) {
            p.sendMessage("请走近"+x.name()+"，当面问问对方。"); return;
        }
        if(!startLetter(source,false)) {
            p.sendMessage("他们这会儿不方便捎信，稍后再试吧。"); return;
        }
        p.sendMessage(x.name()+"正想给"+person(x.friend()).name()+"写几句话。信里只聊他们自己的近况。");
    }

    private boolean startLetter(StageRole a,boolean automatic) {
        var friend=person(a.key()).friend();
        if(active!=null || !present(friend) || !present(a.key()) || !city.brain.idle()
                || now()<next.getOrDefault(a.key(),Long.MIN_VALUE) || now()<next.getOrDefault(friend,Long.MIN_VALUE))
            return false;
        var pair=new Letter(a,stage.get(friend),now()+14_000L,automatic);
        active=pair;
        if(!valid(pair)) { active=null; return false; }
        next.put(a.key(),now()+30_000);
        next.put(friend,now()+30_000);
        if(!city.brain.submit(mail(a,pair.to,Mode.OPEN,""),d->open(pair,d))) {
            drop(pair);
            return false;
        }
        return true;
    }

    private Input mail(StageRole a,StageRole b,Mode mode,String words) {
        var self=person(a.key());
        var other=person(b.key());
        String facts="你在"+cast.get(a.key()).place()+"，给"+cast.get(b.key()).place()+"的"+other.title()
            +"写一张公开便笺。只聊彼此的生活和旧事，不提来访者、不代送物品。";
        return new Input(city.life.director.today(self),mode,other.name(),other.name(),facts,words,city.diary.get(a.key(),"a:"+b.key()),
            "",subject(words),EnumSet.of(Act.letter,Act.decline));
    }
    private void drop(Letter m) {
        if(active==m) { active=null; dropped++; }
    }
    private void open(Letter m,Decision first) {
        if(!valid(m) || first.action()==Act.decline) { drop(m); return; }
        if(!city.brain.submit(mail(m.to,m.from,Mode.REPLY,first.reply()),d->finish(m,first,d))) drop(m);
    }
    private void finish(Letter m,Decision first,Decision answer) {
        if(!valid(m) || answer.action()==Act.decline) { drop(m); return; }
        String topic=subject(first.reply()+answer.reply());
        if(topic.isEmpty()) topic="近况";
        var a=new Key(m.from.key(),"a:"+m.to.key());
        var b=new Key(m.to.key(),"a:"+m.from.key());
        city.diary.record(Map.of(a,city.diary.get(a.actor(),a.peer()).note(topic,"","捎了信",false,""),
            b,city.diary.get(b.actor(),b.peer()).note(topic,"","捎了信",false,"")));
        active=null;
        letters++;
        if(first.local()) mailLocal++;
        if(answer.local()) mailLocal++;
        if(m.automatic) spontaneous++;
        m.from.body().swingMainHand();
        m.to.body().swingMainHand();
        for(var p:m.from.body().getWorld().getPlayers()) {
            if(!seen(p,m.from,10) && !seen(p,m.to,10)) continue;
            p.sendMessage(Component.text("〔云笺〕"+m.from.name()+"写给"+m.to.name()+"　"+first.reply(),NamedTextColor.AQUA));
            p.sendMessage(Component.text("〔回笺〕"+m.to.name()+"　"+answer.reply(),NamedTextColor.GRAY));
        }
    }
}
