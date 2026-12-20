package city.qideng.guild;

import java.io.*;
import java.nio.charset.StandardCharsets;
import java.util.*;
import static city.qideng.guild.Council.*;
import static city.qideng.guild.Ledger.*;

/** Private letters refer to public issue numbers. Neither side contains player chat. */
final class Replies {
    record Strand(String title,String discovery,String local,String field,String parcel,
                  String handover,String account,String nearEnding,String farEnding) {}
    record Issue(int number,String project,int delivered,int needed,boolean done) {}
    record Leaf(int number,String title,String thread,int branch,String choice,String closing,int season,String project) {}
    enum State { OPEN, ENOUGH, FINISHED, DEFERRED, UNKNOWN }
    record Footnote(State state,String headline,Step near,Step far) {}
    static final int HISTORY=24, SHELF=6;

    final Map<String,List<Strand>> stories;

    Replies(InputStream source,Set<String> actors) throws IOException {
        var pairs=new LinkedHashMap<String,List<Strand>>();
        var words=new HashSet<String>();
        try(var input=new BufferedReader(new InputStreamReader(Objects.requireNonNull(source),StandardCharsets.UTF_8))) {
            for(String row:input.lines().toList()) {
                if(row.isBlank() || row.startsWith("#")) continue;
                String[] f=row.split("\\|",-1);
                if(f.length!=11 || !actors.contains(f[0])) throw new IOException("invalid reply row");
                var pair=pairs.computeIfAbsent(f[0],key->new ArrayList<>());
                if(pair.size()>=2 || !f[1].equals(""+(1+pair.size()))) throw new IOException("reply order "+f[0]);
                for(int i=2;i<f.length;i++) {
                    if(f[i].isBlank() || !f[i].equals(f[i].strip()) || f[i].length()>(i==2?13:54)
                        || i!=6 && !words.add(f[i])) throw new IOException("reply "+f[0]+"/"+f[1]+" field "+i);
                }
                pair.add(new Strand(f[2],f[3],f[4],f[5],f[6],f[7],f[8],f[9],f[10]));
            }
        }
        if(!actors.equals(pairs.keySet()) || pairs.values().stream().anyMatch(p->p.size()!=2))
            throw new IOException("missing replies");
        pairs.replaceAll((k,v)->List.copyOf(v));
        stories=Map.copyOf(pairs);
    }

    Strand thread(String actor,int seed) { return stories.get(actor).get(seed-1); }

    boolean mentions(Page page,String actor,String words) {
        int choice=page.originChoices.getOrDefault(actor,0);
        if(page.chaptersRead.getOrDefault(actor,0)<1 || choice<1 || choice>2 || !stories.containsKey(actor)) return false;
        String title=thread(actor,choice).title();
        return words.contains(title);
    }

    /** Called once at the transition before the old project is reset. Never walk offline accounts. */
    static void seal(Town c) {
        c.issues.addFirst(new Issue(c.season,c.situation,c.progress,c.need,c.progress>=c.need));
        while(c.issues.size()>HISTORY) c.issues.removeLast();
    }
    static Leaf latest(Page p,String actor) {
        var pages=p.letters.get(actor);
        return pages==null || pages.isEmpty()?null:pages.getFirst();
    }
    static void file(Page p,Arc a) {
        if(a.relay!=null || a.dispatch!=null || a.target()!=null || a.steps.isEmpty())
            throw new IllegalArgumentException("unfinished letter");
        int n=p.chaptersRead.getOrDefault(a.origin,0);
        var marks=p.letters.computeIfAbsent(a.origin,k->new ArrayList<>());
        if(n<1 || !marks.isEmpty() && marks.getFirst().number>=n) throw new IllegalStateException("letter order");
        var leaf=new Leaf(n,a.title,a.thread,a.branch,a.choice,a.steps.getLast().line(),a.season,a.situation);
        marks.addFirst(leaf);
        // Keep the first three actual chapters, plus the most recent ones. Never backfill older accounts.
        if(marks.size()>SHELF) {
            int keep=marks.size()-1;
            while(marks.get(keep).number<=3) --keep;
            marks.remove(keep);
        }
    }
    static State outcome(Town c,Leaf last) {
        if(last==null || !PROJECTS.containsKey(last.project) || last.season<=0) return State.UNKNOWN;
        if(last.season==c.season && last.project.equals(c.situation)) return c.progress>=c.need?State.ENOUGH:State.OPEN;
        for(var record:c.issues) {
            if(record.number==last.season && record.project.equals(last.project))
                return record.done?State.FINISHED:State.DEFERRED;
        }
        return State.UNKNOWN;
    }
    static String status(Town c,Leaf last) {
        if(last==null || !PROJECTS.containsKey(last.project)) return "旧卷没有记下这一期的城议。";
        String name="第"+last.season+"期「"+title(last.project)+"」";
        return name+switch(outcome(c,last)) {
            case OPEN -> "还在办。";
            case ENOUGH -> "已够数，等晨钟验收。";
            case FINISHED -> "办成了。";
            case DEFERRED -> "当期没办完，先搁下了。";
            case UNKNOWN -> "的结项记录已不在近刊。";
        };
    }
    static Step talk(String who,String line) { return new Step("talk",who,1,"",line); }

    /** The next visit is decided on signing, not by a later change of season. */
    static Footnote revisit(Town c,Leaf last,String origin,String witness) {
        State state=outcome(c,last);
        if(state==State.UNKNOWN) {
            var check=talk(witness,"柜上没有那一季的结项单了。你先说上回停在哪儿，我来听。");
            return new Footnote(state,status(c,last),check,check);
        }
        var work=PROJECTS.get(last.project);
        boolean field=last.branch==2;
        String lead=work.lead().equals(origin)?work.second():work.lead();
        String second=work.second().equals(origin) || work.second().equals(lead)?"alia":work.second();
        String from=field?second:lead;
        String note=status(c,last);
        return switch(state) {
            case FINISHED -> {
                var visit=talk(from,work.payoff());
                yield new Footnote(state,note,visit,visit);
            }
            case DEFERRED -> {
                var replace=new Step("give",field?lead:second,1,work.need(),
                    "替「"+work.title()+"」收下了，存进公会仓。上期的账已经封了，留给下回开工用。");
                var tell=talk(from,"你带话来得及时。「"+work.title()+"」缓一缓，我去通知等着开工的人先回家。");
                yield new Footnote(state,note,replace,tell);
            }
            case ENOUGH -> {
                var visit=talk("alia","「"+work.title()+"」凑齐了。我在清点，明早再去报亭看落款吧。");
                yield new Footnote(state,note,visit,visit);
            }
            case OPEN -> {
                var visit=talk(from,"「"+work.title()+"」的值日簿还摊着。你上回的那一笔就在这页。");
                yield new Footnote(state,note,visit,visit);
            }
            default -> throw new IllegalStateException();
        };
    }
}
