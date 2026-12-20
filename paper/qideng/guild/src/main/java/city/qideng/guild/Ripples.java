package city.qideng.guild;

import java.io.*;
import java.nio.charset.StandardCharsets;
import java.util.*;
import static city.qideng.guild.Ledger.*;
import static city.qideng.guild.Council.*;

/** One dispatch per yesterday's completed route. The receipt owner is never a part of a public notice. */
final class Ripples {
    record Column(String source,String title,Relay.Task task,String request,String response,String shop,String road) {}
    record Ticket(long day,String source,String shop,int branch,boolean scarce,String site,String vote) {
        int fame() { return branch==1?8:10; }
        int coins() { return branch==1?2:3; }
        String tomorrow() { return branch==1?shop:source; }
    }
    final Map<String,Column> columns=new LinkedHashMap<>();
    final Council policy;
    Ripples(Council policy,InputStream stream) throws IOException {
        this.policy=policy;
        Set<String> titles=new HashSet<>();
        try(var in=new BufferedReader(new InputStreamReader(Objects.requireNonNull(stream),StandardCharsets.UTF_8))) {
            for(String line:in.lines().toList()) {
                if(line.isBlank() || line.startsWith("#")) continue;
                var p=line.split("\\|",-1);
                if(p.length!=8 || Arrays.stream(p).anyMatch(s->s.isBlank() || s.length()>83)
                    || !titles.add(p[1]) || p[6].equals(p[7])) throw new IOException("dispatch row");
                var v=new Column(p[0],p[1],Relay.Task.read(p[2],p[5]),p[3],p[4],p[6],p[7]);
                if(columns.put(v.source,v)!=null) throw new IOException("duplicate dispatch");
            }
        }
        if(!columns.keySet().equals(policy.crafts.keySet())) throw new IOException("missing dispatch");
    }
    String shop(String source) { return policy.crafts.get(source).friend(); }
    boolean free(Page u,Town c,String source) {
        return c.dispatches.contains(source) && u.active.size()<4 && !u.active.containsKey(shop(source)) &&
            (u.day!=c.day || !u.daily.containsKey("dispatch")) &&
            u.active.values().stream().noneMatch(a->a.dispatch!=null);
    }
    Ticket terms(Town c,String source,int branch) {
        check(c.dispatches.contains(source) && (branch==1 || branch==2),"晨报已换期，再看一眼吧。");
        var store=policy.crafts.get(shop(source));
        boolean lack=c.stock(store.raw())<store.in() || c.reserves.getOrDefault(store.id(),0)<store.out();
        return new Ticket(c.day,source,store.id(),branch,lack,c.pressure,branch==1?c.situation:c.wet?"bridge":"survey");
    }
    Arc sign(Page u,Town c,Ticket x,String premise,String previous,String path,List<Step> steps) {
        check(u.day==c.day && terms(c,x.source,x.branch).equals(x),"有新的货讯，请重新看这份委托。");
        check(free(u,c,x.source),"一天接一件街巷续闻。请先看看手里的信。");
        check(steps.size()>=5 && steps.getLast().type().equals("talk") && steps.getLast().target().equals(x.shop),
            "回执缺页，请到晨报重新领取。");
        var a=new Arc();
        a.origin=x.shop; a.title=columns.get(x.source).title; a.season=c.season; a.situation=c.situation;
        a.id=UUID.randomUUID().toString(); a.chapter=premise; a.cause=previous;
        a.choice=path; a.branch=x.branch; a.verdict=x.vote; a.dispatch=x;
        a.steps.addAll(steps);
        u.active.put(a.origin,a); u.tracking=a.origin; u.serialStory.track=false;
        change(u.daily,"dispatch",1);
        u.log("街巷续闻 · "+a.title+" · "+a.choice);
        return a;
    }
    void close(Page u,Town c,Arc a,String priority) {
        var x=Objects.requireNonNull(a.dispatch);
        check(a.target()==null && a.position==a.steps.size() && a.origin.equals(x.shop) &&
            u.active.get(a.origin)==a,"还要把这篇续闻送回去。");
        u.active.remove(a.origin);
        if(u.tracking.equals(a.origin)) u.tracking=u.active.keySet().stream().findFirst().orElse("");
        ++u.dispatchCount;
        u.earn(x.fame(),x.coins()); u.worked(u.day);
        change(u.esteem,x.source,1); change(u.esteem,x.shop,2);
        u.log("归档 · "+a.title+" · "+a.choice);
        push(u.completed,a.title+"　"+a.steps.getLast().line(),16);
        // No expiry on a signed story. The shared effect only belongs to this issue's first reply.
        if(c.day==u.day && c.day==x.day && c.dispatches.contains(x.source) && c.filed.add(x.source)) {
            contribute(u,c,"dispatch",2,x.vote);
            c.handoffs.add(x.tomorrow());
            c.news("「"+a.title+"」收到了回音。"+priority+"明早优先备货。");
        }
    }
}
