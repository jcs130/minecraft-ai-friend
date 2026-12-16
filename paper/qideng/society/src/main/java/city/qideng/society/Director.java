package city.qideng.society;

import java.time.*;
import java.util.*;
import static city.qideng.society.Brain.*;
import static city.qideng.society.Brain.Act.*;
import static city.qideng.society.Cast.Person;

/** Scripted daily planning. No entity access, model requests, file I/O or per-visitor data. */
final class Director {
    static final ZoneId ZONE=ZoneId.of("Asia/Shanghai");
    // Only identifiers, an epoch day, a stage and validated facts go into the diary.
    record Page(long day,int stage,String peer,String topic,String kind,int visits,long seen) {}
    private final Map<String,Person> cast;
    private final Diary diary;
    private long edition=Long.MIN_VALUE;
    private int batches;

    Director(Map<String,Person> directory,Diary diary,Instant now) {
        this.cast=Map.copyOf(directory);
        this.diary=diary;
        refresh(now);
    }
    static long day(Instant now) {
        return now.atZone(ZONE).minusHours(5).toLocalDate().toEpochDay();
    }
    String status() {
        return "directorDay="+edition+" directorProfiles="+cast.size()+" directorBatches="+batches;
    }
    /** Collect one snapshot, then publish the whole cast together. Never simulate missed days. */
    int refresh(Instant now) {
        long today=day(now);
        if(today<=edition) return 0;
        var latest=new HashMap<String,Diary.Dispatch>();
        var order=Comparator.comparingLong(Diary.Dispatch::seen).thenComparing(Diary.Dispatch::b);
        for(var entry:diary.exchanges(cast.keySet())) {
            Person a=cast.get(entry.a()), b=cast.get(entry.b());
            if(!a.district().equals(b.district()) || entry.seen()<=0 || entry.seen()>now.toEpochMilli()) continue;
            latest.merge(a.id(),entry,(x,y)->order.compare(x,y)>0?x:y);
        }
        var updates=new TreeMap<String,Page>();
        for(var p:cast.values()) {
            Page prior=diary.page(p.id());
            if(prior!=null && prior.day()>=today) continue;
            var encounter=latest.get(p.id());
            Page page;
            if(encounter!=null && (prior==null || encounter.seen()>prior.seen())) {
                // After meeting a regular contact, open a new thread. Another exchange with
                // the same person on a later day brings the original wish back into focus.
                int stage=encounter.action().equals("交接羊毛")?3:
                    prior!=null && prior.stage()==2 && prior.peer().equals(encounter.b())?0:2;
                page=new Page(today,stage,encounter.b(),encounter.topic(),encounter.action(),encounter.visits(),encounter.seen());
            } else if(prior!=null) {
                // Quiet days alternate preparation and the long-term wish. No invented progress.
                page=new Page(today,prior.stage()==1?0:1,prior.peer(),prior.topic(),prior.kind(),prior.visits(),prior.seen());
            } else page=new Page(today,0,"","","",0,0);
            updates.put(p.id(),page);
        }
        diary.publish(updates);
        if(!updates.isEmpty()) batches++;
        edition=today;
        return updates.size();
    }
    String goal(Person p) {
        var page=diary.page(p.id());
        if(page==null || p.distant()) return p.wish();
        if(page.stage()==3 && p.id().equals("flag")) return "把下一面旗上的白线描成回家的水路";
        if(page.stage()==3 && p.id().equals("sheep")) return "问锦书这次的白羊毛适不适合织旗";
        if(page.stage()==0) return p.wish();
        return Errands.goal(p,page.stage()==2);
    }
    String chapter(Person p) {
        var page=diary.page(p.id());
        if(page==null || page.visits()<=0) return "今晨还没有街坊往来可记";
        var peer=cast.get(page.peer());
        if(peer==null || !peer.district().equals(p.district())) return "还没有这一带的来信";
        String topic=Brain.TOPICS.contains(page.topic())?page.topic():"近况";
        String memory=switch(page.kind()) {
            case "捎了信" -> "与"+peer.name()+"互通信件，聊了"+topic;
            case "见了面" -> "和"+peer.name()+"见面聊了"+topic;
            case "交接羊毛" -> "和"+peer.name()+"交接过六团白羊毛";
            default -> "和"+peer.name()+"打过照面";
        };
        return memory+"，往来"+page.visits()+"回";
    }
    Person today(Person p) {
        String wish=goal(p);
        if(p.wish().equals(wish)) return p;
        // Detached prompt snapshot. Never change the shared identity or its authored story.
        return new Person(p.id(),p.key(),p.name(),p.job(),p.district(),p.nature(),p.story(),wish,
            p.friend(),p.emblem(),p.coat(),p.trim(),p.index(),p.voice());
    }
    enum Period { DAWN, WORK, SOCIAL, REST }
    static Period period(long time) {
        int ticks=Math.floorMod(time,24000);
        if(ticks>=23000 || ticks<3000) return Period.DAWN;
        if(ticks<9000) return Period.WORK;
        if(ticks<12000) return Period.SOCIAL;
        return Period.REST;
    }
    static String schedule(Person p,long time) {
        return switch(period(time)) {
            case DAWN -> p.island()?"早班 · 读信回信":p.dock()?"早班 · 碰头备料":p.shop()?"清早 · 开铺问安":"清早 · 和街坊打招呼";
            case WORK -> p.island()?"日间 · 当值接待":p.dock()?"日间 · 巡看料桶":p.shop()?"日间 · 照看柜台":"日间 · 逛集市";
            case SOCIAL -> p.island()?"午后 · 捎一封信":p.dock()?"午后 · 拜访同伴":"午后 · 走访邻里";
            case REST -> p.island()?"夜里 · 留守岗位":p.walker()?"夜里 · 棚下歇脚":"夜里 · 静候来客";
        };
    }
    String context(Person p,long time) {
        return "。作息："+schedule(p,time)+"。今晨回想："+chapter(p)+"。心愿是打算做的事，不能说成已经完成。";
    }
    /** Scheduling narrows the current capability set. A missing contact never authorizes a new one. */
    Act routine(Person p,long ticks,boolean storm,Set<Act> allowed) {
        var at=period(ticks);
        if(p.walker() && (storm || at==Period.REST)) return allowed.contains(shelter)?shelter:null;
        if(at==Period.REST) return null;
        if(at!=Period.WORK && !p.distant()) {
            var page=diary.page(p.id());
            // A fresh exchange with a friend invites a third perspective. In the afternoon
            // regulars seek a less familiar neighbour; in the morning they return to a friend.
            boolean branch=page!=null && page.stage()==2 && page.peer().equals(p.friend());
            if((branch || at==Period.SOCIAL) && allowed.contains(neighbor)) return neighbor;
            Act contact=p.dock()?visit:letter;
            if(allowed.contains(contact)) return contact;
            if(allowed.contains(neighbor)) return neighbor;
        }
        Act task=p.shop()?trade:p.dock()?inspect:market;
        return allowed.contains(task)?task:null;
    }
    // The island has stationary hosts. Preserve their stations; vary the cadence of their
    // correspondence and let player-initiated meetings proceed at any time.
    static long mailInterval(long periodMillis,long ticks) {
        return periodMillis*switch(period(ticks)) {
            case DAWN, SOCIAL -> 1L;
            case WORK -> 2L;
            case REST -> 4L;
        };
    }

    static Decision script(Input x) {
        if(x.mode()==Mode.PLAYER) throw new IllegalArgumentException("not an ambient turn");
        if(x.mode()==Mode.ROUTINE && x.options().size()==1)
            return new Decision(x.options().iterator().next(),"",false);
        if(x.mode()==Mode.ROUTINE || x.options().contains(share)
                || x.self().key().equals("flag") && x.other().equals("白绒")
                || x.self().key().equals("sheep")) return Brain.fallback(x);
        // Only cast-to-cast facts supplied by the caller. No transcript is reflected.
        var act=x.self().island()?letter:x.mode()==Mode.OPEN?greet:chat;
        if(!x.options().contains(act)) return Brain.fallback(x);
        String goal=x.other().isBlank()?x.self().wish():x.self().wish().replace(x.other(),"你");
        if(x.mode()==Mode.REPLY) {
            String topic=Brain.subject(x.words());
            if(!topic.isEmpty()) {
                String known=x.bond().visits()>0 && topic.equals(x.bond().topic())?
                    "上回说起"+topic+"，我就一直惦记着。":"你提到的"+topic+"，我记下了。";
                return new Decision(act,known+"我想"+goal+"。",false);
            }
        }
        String line= switch(x.bond().visits()%3) {
            case 0 -> x.mode()==Mode.OPEN?x.other()+"，我打算"+goal+"。你呢？":
                "我也有件惦记的事，想"+goal+"。";
            case 1 -> x.mode()==Mode.OPEN?x.other()+"，今天有空吗？我想"+goal+"。":
                "我记下了。等忙完了，我想"+goal+"。";
            default -> x.mode()==Mode.OPEN?"今儿我想"+goal+"。"+x.other()+"，你怎么看？":
                "等下回见面，咱们再细聊吧。我打算"+goal+"。";
        };
        return new Decision(act,line,false);
    }
}
