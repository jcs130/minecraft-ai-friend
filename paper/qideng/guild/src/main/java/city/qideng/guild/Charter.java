package city.qideng.guild;

import com.google.gson.Gson;
import java.io.*;
import java.nio.charset.StandardCharsets;
import java.util.*;
import org.bukkit.Material;
import city.qideng.guild.Ledger.Page;

/** Port of the 18 grades, with unique evidence per group and a fresh, server-observed act for promotion. */
record Charter(List<Grade> grades,List<Job> quests,Map<String,Plan> works,List<Job> duties) {
    record Output(int[] offset,Material kind) {}
    record Plan(int[] size,int deck,List<Material> palette,Map<Material,Integer> parts,
                List<Output> outputs,int[] start,int[] finish) {
        boolean inside(int[] p) {
            if(p.length!=3) return false;
            for(int i=0;i<3;i++) if(p[i]<0 || p[i]>=size[i]) return false;
            return true;
        }
        boolean valid() {
            return size.length==3 && Arrays.stream(size).allMatch(n->n>=1 && n<=32)
                && deck>=0 && deck<size[1] && !palette.isEmpty() && !palette.contains(null)
                && !parts.containsKey(null) && parts.values().stream().allMatch(n->n>0 && n<128)
                && outputs.stream().allMatch(o->inside(o.offset) && parts.containsKey(o.kind))
                && (start.length==0 && finish.length==0 || inside(start) && inside(finish));
        }
    }
    record Grade(int fame,List<List<String>> groups,List<String> fresh) {}
    record Job(String id,String title,Material icon,String discipline,int fame,int coins,Material bonus,int count,
               boolean once,boolean project,int rank,List<String> skills,List<Goal> steps,boolean duty,int dim) {
        Goal at(int i) { return i>=0 && i<steps.size()?steps.get(i):null; }
    }
    record Goal(String label,String goal,int target,String dimension,String site,String biome,Material item,int floor,
                int zone_size,int min_seconds,int min_distance,int min_sections,int min_height_span,int min_biomes,
                int treasure_radius,int return_radius,List<String> structures) {}
    static final List<String> GRADES=List.of("青铜","黑铁","白银","黄金","白金","钻石");
    private static final List<String> NUMERALS=List.of("Ⅲ","Ⅱ","Ⅰ");
    static final Map<String,String> PROOFS=Map.ofEntries(
        Map.entry("inventory_basic","交付物资"),Map.entry("combat_basic","实战"),
        Map.entry("survey_basic","调查"),Map.entry("conquest_basic","远征通关"),
        Map.entry("support_basic","救护"),Map.entry("support_advanced","高级救护"),
        Map.entry("shelter_basic","营建"),Map.entry("cooperation_basic","同队协作"),
        Map.entry("flight_basic","飞行"),Map.entry("flight_advanced","远航"),
        Map.entry("leap_basic","飞跃"),Map.entry("leap_advanced","高台飞跃"));
    static Charter read(Guild g) throws IOException {
        Charter c;
        try(var input=Objects.requireNonNull(g.getResource("charter.json"))) {
            c=new Gson().fromJson(new InputStreamReader(input,StandardCharsets.UTF_8),Charter.class);
        }
        if(c.grades.size()!=18 || c.quests.size()!=40 || c.quests.stream().mapToInt(j->j.steps.size()).sum()!=66)
            throw new IOException("incomplete guild charter");
        for(int i=0;i<18;i++) if(c.grades.get(i).fame()!=g.routes.grades()[i]) throw new IOException("grade mismatch");
        if(c.works.size()!=7 || !c.works.values().stream().allMatch(Plan::valid))
            throw new IOException("invalid building plan");
        try(var input=Objects.requireNonNull(g.getResource("duties.json"))) {
            Job[] rotation=new Gson().fromJson(new InputStreamReader(input,StandardCharsets.UTF_8),Job[].class);
            if(rotation.length!=36 || Arrays.stream(rotation).map(Job::dim).distinct().count()!=6)
                throw new IOException("incomplete rotation");
            c=new Charter(c.grades,c.quests,c.works,List.of(rotation));
        }
        Set<String> ids=new HashSet<>();
        for(var job:c.all()) {
            if(job.duty!=c.duties.contains(job) || job.dim<0 || job.dim>5 || job.duty && job.steps.size()!=1)
                throw new IOException("notice "+job.id);
            if(!ids.add(job.id) || job.icon==null || !job.icon.isItem() || job.fame<0 || job.bonus==null
                || !job.bonus.isItem() || job.count<1 || job.coins<0 || job.steps.isEmpty()) throw new IOException("job "+job.id);
            if(job.rank<0 || job.rank>5 || !Set.of("","warrior","priest","mage").contains(job.discipline)
                || !Set.of("sword_parry","sword_arc","sword_step").containsAll(job.skills))
                throw new IOException("qualifications "+job.id);
            for(Goal s:job.steps) if(s.target<1 || s.target>256 || !JobRules.GOALS.contains(s.goal)
                || job.project && !c.works.containsKey(s.site)
                || Set.of("site_clear","explore").contains(s.goal) && g.routes.find(s.site)==null
                || Rotation.FLOORS.contains(s.goal) && (s.floor<1 && !job.id.equals("pair_teach") ||
                    s.floor>15 || s.floor==7 && !job.id.equals("trial_seven"))
                || (Set.of("craft","donate").contains(s.goal) && s.item==null))
                throw new IOException("objective "+job.id);
        }
        return c;
    }
    List<Job> all() { return java.util.stream.Stream.concat(quests.stream(),duties.stream()).toList(); }
    Job find(String id) {
        for(Job j:quests) if(j.id.equals(id)) return j;
        for(Job j:duties) if(j.id.equals(id)) return j;
        return null;
    }
    static String grade(int n) { return GRADES.get(n/3)+NUMERALS.get(n%3); }
    // A single conquest cannot serve as both a specialty and a second field certificate.
    static boolean qualifies(List<List<String>> groups,int i,Set<String> evidence,Set<String> used) {
        if(i==groups.size()) return true;
        for(String tag:groups.get(i)) if(evidence.contains(tag) && used.add(tag)) {
            if(qualifies(groups,i+1,evidence,used)) return true;
            used.remove(tag);
        }
        return false;
    }
    String next(Page u) {
        if(u.grade>=17) return "钻石Ⅰ · 欢迎带新人出发。";
        var n=grades.get(u.grade+1);
        String missing="";
        for(int i=1;i<=n.groups.size();i++) if(!qualifies(n.groups.subList(0,i),0,u.certificates,new HashSet<>())) {
            missing=switch(i) {
                case 1 -> "尚缺实物交付";
                case 2 -> "再做一次调查或实战";
                case 3 -> "再获不同专长的调查、营建、实战或通关证明";
                default -> "需要同队两人都实际参与战斗";
            };
            break;
        }
        if(missing.isEmpty()) missing=u.grade==0?"交付一次物资":"再完成调查、实战、通关等任一现场专长";
        return grade(u.grade+1)+" · 声望 "+u.fame+"/"+n.fame+" · "+missing;
    }
    void record(Page u,String... active) {
        if(u.grade<17) {
            Grade next=grades.get(u.grade+1);
            if(u.fame>=next.fame && qualifies(next.groups,0,u.certificates,new HashSet<>())
                    && Arrays.stream(active).anyMatch(next.fresh::contains)) {
                ++u.grade;
                u.log("阿莉娅在会籍上压了一枚新印 · "+grade(u.grade));
            }
        }
        for(String proof:active) if(PROOFS.containsKey(proof)) u.certificates.add(proof);
    }
}
