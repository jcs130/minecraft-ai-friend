package city.qideng.guild;

import java.io.*;
import java.nio.charset.StandardCharsets;
import java.util.*;
import static city.qideng.guild.Ledger.*;

/** Persistent personal craft marks. A completed return letter earns one mark, never the purchase alone. */
final class Apprentices {
    static final int FIRST=1, SECOND=2, ROAD=4, BOTH=3, ALL=7;
    record Course(String title,Relay.Task first,Relay.Task second,String closing) {
        Relay.Task task(int n) { return n==FIRST?first:second; }
    }
    final Map<String,Course> courses=new LinkedHashMap<>();
    Apprentices(Council policy,InputStream stream) throws IOException {
        Set<String> titles=new HashSet<>();
        try(var in=new BufferedReader(new InputStreamReader(Objects.requireNonNull(stream),StandardCharsets.UTF_8))) {
            for(String line:in.lines().toList()) {
                if(line.isBlank() || line.startsWith("#")) continue;
                var p=line.split("\\|",-1);
                if(p.length!=7 || Arrays.stream(p).anyMatch(s->s.isBlank() || s.length()>78)
                    || !titles.add(p[1]) || p[2].equals(p[3])) throw new IOException("career lesson");
                var v=new Course(p[1],Relay.Task.read(p[2],p[4]),Relay.Task.read(p[3],p[5]),p[6]);
                if(courses.put(p[0],v)!=null) throw new IOException("duplicate career lesson");
            }
        }
        if(!courses.keySet().equals(policy.crafts.keySet())) throw new IOException("missing career lesson");
    }
    static int marks(Page u,String id) { return u.apprentice.getOrDefault(id,0); }
    int next(Page u,Town c,String id) {
        int bits=marks(u,id)&BOTH;
        if(bits==FIRST || bits==SECOND) return BOTH-bits;
        if(bits==BOTH) return BOTH-u.lastPractice.getOrDefault(id,FIRST);
        var course=courses.get(id);
        if(c.wet && !Relay.indoor(course.first) && Relay.indoor(course.second)) return SECOND;
        return FIRST;
    }
    static boolean master(Page u,String id) { return marks(u,id)==ALL; }
    static String stamp(int n) {
        return ((n&FIRST)>0?"◆":"◇")+" 初习    "+((n&SECOND)>0?"◆":"◇")+" 复习    "+((n&ROAD)>0?"◆":"◇")+" 出行";
    }
    static void finish(Page u,Arc a) {
        if(a.practice==0) return;
        int next=marks(u,a.origin)|a.practice;
        if(a.practice==ROAD) {
            Step gate=a.steps.stream().filter(t->t.type().equals("gate")).findFirst().orElseThrow();
            u.recentSites.put(a.origin,gate.target());
        } else {
            check(a.practice==FIRST || a.practice==SECOND,"请重新核验手艺札。");
            u.lastPractice.put(a.origin,a.practice);
        }
        u.apprentice.put(a.origin,next);
    }
}
