package city.qideng.guild;

import java.util.*;
import java.io.*;
import java.nio.charset.StandardCharsets;
import static city.qideng.guild.Ledger.*;
import static city.qideng.guild.Council.*;

/** A completed shop exchange can start one optional, independently signed return journey. */
final class Relay {
    record Receipt(String issuer,long number,long day,boolean bought,int coins) {}
    record Task(String type,String item,int n,String guidance) {
        static Task read(String code,String line) {
            var p=code.split(":",-1);
            if(p.length!=3 || !Set.of("fish","craft","inspect","sample").contains(p[0]))
                throw new IllegalArgumentException("return task");
            int n=Integer.parseInt(p[2]);
            if(n<1 || n>16 || p[0].equals("inspect") && n!=1 || p[0].equals("fish")!=p[1].equals("river"))
                throw new IllegalArgumentException("return task count");
            return new Task(p[0],p[1],n,line);
        }
        Step visit(String friend) {
            return type.equals("sample")?new Step("give",friend,n,item,guidance):new Step(type,item,n,"",guidance);
        }
    }
    record Tale(String id,String title,Task one,Task two,String ask,String arrival,String home,String note) {
        Task task(int branch) { return branch==1?one:two; }
    }
    record Terms(Receipt receipt,String recipient,String title,int path,String vote,int fame,int fare,boolean referred) {}
    final Council policy;
    final Map<String,Tale> stories=new LinkedHashMap<>();
    Relay(Council policy,InputStream stream) throws IOException {
        this.policy=policy;
        Set<String> titles=new HashSet<>();
        try(var in=new BufferedReader(new InputStreamReader(Objects.requireNonNull(stream),StandardCharsets.UTF_8))) {
            for(String line:in.lines().toList()) {
                if(line.isBlank() || line.startsWith("#")) continue;
                String[] r=line.split("\\|",-1);
                if(r.length!=10 || Arrays.stream(r).anyMatch(s->s.isBlank() || s.length()>85)
                    || !titles.add(r[1]) || r[2].equals(r[3])) throw new IOException("return journey row");
                var t=new Tale(r[0],r[1],Task.read(r[2],r[6]),Task.read(r[3],r[7]),r[4],r[5],r[8],r[9]);
                if(stories.put(t.id,t)!=null) throw new IOException("duplicate return journey");
            }
        }
        if(!policy.crafts.keySet().equals(stories.keySet())) throw new IOException("incomplete return journeys");
    }

    void offered(Page u,Town c,Order o) {
        if(common(o) || !stories.containsKey(o.issuer()) || u.day!=c.day) return;
        if(u.daily.containsKey("relay:"+o.issuer()) || u.daily.getOrDefault("relay",0)>=2) return;
        // Only the latest actual receipt for this specific shop is valid. Accepted journeys are independent.
        u.slips.put(o.issuer(),new Receipt(o.issuer(),u.serial,c.day,sale(o),o.coins()));
    }
    Receipt pending(Page u,Town c,String id) {
        Receipt r=u.slips.get(id);
        return r!=null && r.day==c.day && u.day==c.day && !u.active.containsKey(id) &&
            !u.daily.containsKey("relay:"+id) && u.daily.getOrDefault("relay",0)<2?r:null;
    }
    int suggested(Page u,Town c,Receipt receipt) {
        int last=u.relayPaths.getOrDefault(receipt.issuer,0);
        if(last>0) return 3-last;
        var t=stories.get(receipt.issuer);
        // A rainy day favours indoor work. Otherwise highlight the job related to today's exchange.
        if(c.wet) {
            boolean a=indoor(t.one),b=indoor(t.two);
            if(a!=b) return a?1:2;
        }
        return receipt.bought?1:2;
    }
    static boolean indoor(Task t) { return t.type.equals("craft") || t.type.equals("sample"); }
    Terms terms(Page u,Town c,Receipt r,int path) {
        check(r!=null && r.equals(pending(u,c,r.issuer)) && (path==1 || path==2),"这张小票已经换过，请重新看看。");
        var a=policy.crafts.get(r.issuer);
        var t=stories.get(r.issuer);
        boolean next=r.issuer.equals(u.referral);
        var vote=path==1?(r.bought?"convoy":"relief"):c.situation;
        int fame=4+(path==suggested(u,c,r)?2:0)+(next?2:0);
        // Reimburse only the price paid on the original receipt, after the whole batch is delivered.
        return new Terms(r,a.friend(),t.title,path,vote,fame,r.bought?r.coins+1:2,next);
    }
    Arc sign(Page u,Town c,Terms contract,String premise,String first,String work,String report,String verdict) {
        var r=contract.receipt;
        check(terms(u,c,r,contract.path).equals(contract),"小票的新批注已经到了，请再看一眼。");
        check(u.active.size()<4,"手头还有四封未完的信，请先回一封。");
        var craft=policy.crafts.get(r.issuer);
        var t=stories.get(r.issuer);
        var a=new Arc();
        a.origin=r.issuer; a.title=t.title; a.season=c.season; a.situation=c.situation;
        a.id=UUID.randomUUID().toString(); a.chapter=premise; a.choice=verdict;
        a.verdict=contract.vote; a.branch=contract.path; a.relay=contract;
        var target=contract.recipient;
        a.steps.add(r.bought?new Step("give",target,craft.out(),craft.item(),first):
            new Step("talk",target,1,"",first));
        a.steps.add(t.task(a.branch).visit(target));
        a.steps.add(new Step("talk",target,1,"",work));
        a.steps.add(new Step("talk",r.issuer,1,"",report));
        u.active.put(a.origin,a); u.tracking=a.origin; u.serialStory.track=false;
        u.slips.remove(a.origin);
        change(u.daily,"relay",1); change(u.daily,"relay:"+a.origin,1);
        if(contract.referred) u.referral="";
        u.log("顺路 · "+a.title+" · "+a.choice);
        return a;
    }
    void close(Page u,Town c,Arc a,String from,String to) {
        Terms x=Objects.requireNonNull(a.relay);
        check(a.target()==null && a.position==4 && a.origin.equals(x.receipt.issuer) &&
            u.active.get(a.origin)==a,"先把沿途的手艺做完。");
        u.active.remove(a.origin);
        if(u.tracking.equals(a.origin)) u.tracking=u.active.keySet().stream().findFirst().orElse("");
        u.relayPaths.put(a.origin,a.branch);
        u.referral=x.recipient;
        ++u.relays;
        change(u.esteem,a.origin,1); change(u.esteem,x.recipient,2);
        u.earn(x.fame,x.fare);
        u.worked(u.day);
        String msg=from+" → "+to+"　"+a.title;
        u.log("顺路 "+msg);
        push(u.completed,msg+"　"+a.steps.getLast().line(),16);
        if(c.day==u.day) {
            contribute(u,c,"relay",2,a.verdict);
            c.newLeads.add(a.origin);
            if(c.handoffs.add(x.recipient)) c.news(from+"和"+to+"接通了「"+a.title+"」的捎货线。");
        }
    }
}
