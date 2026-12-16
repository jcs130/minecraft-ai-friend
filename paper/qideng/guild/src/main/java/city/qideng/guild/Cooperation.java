package city.qideng.guild;

import java.io.*;
import java.nio.charset.StandardCharsets;
import java.util.*;
import static city.qideng.guild.Council.*;
import static city.qideng.guild.Ledger.*;

/** Local shopkeepers choose a colleague after all three marks. A signature fixes the pair.
 * Only a completed letter counts, and only anonymous store keys flow into tomorrow's trade. */
final class Cooperation {
    record Story(String title,String request,String near,String far,String signature) {}
    record Invitation(String guest,int round,int ordinal,int lesson,String reason) {}
    static final class Circuit {
        int round=1;
        List<String> stamps=new ArrayList<>();
    }
    private final Council policy;
    final Map<String,Story> stories=new LinkedHashMap<>();
    Cooperation(Council policy,InputStream source) throws IOException {
        this.policy=policy;
        var seen=new HashSet<String>();
        try(var in=new BufferedReader(new InputStreamReader(Objects.requireNonNull(source),StandardCharsets.UTF_8))) {
            for(String row:in.lines().toList()) {
                if(row.isBlank() || row.startsWith("#")) continue;
                String[] f=row.split("\\|",-1);
                if(f.length!=6 || !policy.crafts.containsKey(f[0]) || stories.containsKey(f[0]))
                    throw new IOException("invalid joint order");
                for(int i=1;i<f.length;i++) if(f[i].isBlank() || !f[i].strip().equals(f[i])
                    || f[i].length()>(i==1?12:48) || !seen.add(f[i])) throw new IOException("joint line "+f[0]);
                stories.put(f[0],new Story(f[1],f[2],f[3],f[4],f[5]));
            }
        }
        if(!policy.crafts.keySet().equals(stories.keySet()) || size()<2) throw new IOException("missing colleagues");
    }
    int size() { return stories.size()-1; }

    // Compare candidates on current facts. Resolve ties reproducibly for this player history.
    private int score(Page u,Town c,Craft host,Craft guest) {
        String id=guest.id();
        int value=0;
        if(c.dispatches.contains(id)) value+=1000;
        if(c.reserves.getOrDefault(id,0)<guest.out()) value+=420;
        if(policy.priority(c,guest)) value+=230;
        if(id.equals(current(c).lead())) value+=30;
        if(id.equals(u.lastTrade)) value+=110;
        if(c.stock(guest.raw())<guest.in()) value+=55;
        if(id.equals(host.friend())) value+=25;
        if(guest.raw().equals(host.item()) || host.raw().equals(guest.item())) value+=20;
        if(!u.chaptersRead.containsKey(id)) value+=10;
        if(c.partners.contains(id)) value-=30;
        return value;
    }
    private String reason(Page u,Town c,Craft guest) {
        String id=guest.id();
        if(c.dispatches.contains(id)) return "今晨登了续闻";
        if(c.reserves.getOrDefault(id,0)<guest.out()) return "柜上已不够一批";
        if(policy.priority(c,guest)) return "正忙着「"+current(c).title()+"」";
        if(id.equals(u.lastTrade)) return "刚和你做过一笔生意";
        if(c.stock(guest.raw())<guest.in()) return "还缺一批原料";
        return "想请你去搭把手";
    }
    Invitation invite(Page u,Town c,String origin) {
        var host=policy.crafts.get(origin);
        if(host==null || !Apprentices.master(u,origin)) return null;
        var book=u.circuits.getOrDefault(origin,new Circuit());
        boolean reset=book.stamps.size()==size();
        int round=book.round+(reset?1:0),index=reset?1:book.stamps.size()+1;
        String last=book.stamps.isEmpty()?"":book.stamps.getLast();
        var guest=policy.crafts.values().stream()
            .filter(a->!a.id().equals(origin) && !a.id().equals(last) && (reset || !book.stamps.contains(a.id())))
            .max(Comparator.comparingInt((Craft a)->score(u,c,host,a))
                .thenComparingInt(a->Objects.hash(c.day,c.season,origin,u.originChoices.get(origin),a.id(),round))
                .thenComparing(Craft::id)).orElseThrow();
        // Follow both career lessons in alternate tours. This never awards the guest's personal marks.
        int lesson=(round&1)==1?Apprentices.FIRST:Apprentices.SECOND;
        return new Invitation(guest.id(),round,index,lesson,reason(u,c,guest));
    }
    void finish(Page u,Town c,Arc arc) {
        var plan=arc.joint;
        if(plan==null) return;
        var guest=plan.guest();
        check(arc.target()==null && !arc.steps.isEmpty() && arc.branch>=1 && arc.branch<=2
            && !guest.equals(arc.origin) && stories.containsKey(guest) && stories.containsKey(arc.origin)
            && Apprentices.master(u,arc.origin),"合办单还缺一道手续。");
        var book=u.circuits.computeIfAbsent(arc.origin,k->new Circuit());
        boolean reset=book.stamps.size()==size();
        check(reset?plan.round()==book.round+1 && plan.ordinal()==1 && !guest.equals(book.stamps.getLast()):
            plan.round()==book.round && plan.ordinal()==book.stamps.size()+1 && !book.stamps.contains(guest),
            "这一家已经盖过章了。");
        if(reset) {
            ++book.round;
            book.stamps.clear();
        }
        book.stamps.add(guest);
        c.pendingPartners.add(guest);
    }
}
