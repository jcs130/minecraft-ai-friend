package city.qideng.guild;

import city.qideng.guild.Charter.*;
import java.io.*;
import java.nio.charset.StandardCharsets;
import java.util.*;
import static city.qideng.guild.Ledger.*;

/** Market contracts and rotating notices share one signature slot, parallel to the four personal letter threads. */
final class JobRules {
    static final Set<String> GOALS=Set.of("floor","party_floor","site_clear","melee_kills","parry","healing",
        "mark_kills","bridge","road","build","redstone","lanterns","craft","fish","donate","claims",
        "peak","explore","map_hunt","structure","biome","dimension","return","witch_kills","kills",
        "stone_floor","fast_floor","light_floor","no_death","biome_border","erudite","prayer_road","pilgrimage");
    record Patron(String actor,String vote,String next,String opening,String ending) {}
    final Map<String,Patron> patrons=new LinkedHashMap<>();
    final Map<String,Job> clients=new LinkedHashMap<>();
    final Charter charter;
    final Rotation rotation;
    JobRules(Guild g) throws IOException {
        charter=g.charter;
        rotation=new Rotation(charter);
        for(String file:List.of("patrons.tsv","rotations.tsv")) load(g,file);
        if(clients.size()!=charter.quests().size() || patrons.size()!=clients.size()+charter.duties().size())
            throw new IOException("missing patron");
    }
    private void load(Guild g,String file) throws IOException {
        boolean duty=file.equals("rotations.tsv");
        try(var in=new BufferedReader(new InputStreamReader(Objects.requireNonNull(g.getResource(file)),StandardCharsets.UTF_8))) {
            for(String line:in.lines().toList()) {
                if(line.isBlank() || line.startsWith("#")) continue;
                String[] a=line.split("\\|",-1);
                if(a.length!=6 || Arrays.stream(a).anyMatch(String::isBlank)
                    || charter.find(a[0])==null || charter.find(a[3])==null || a[0].equals(a[3])
                    || !g.market.policy.crafts.containsKey(a[1]) || !Council.PROJECTS.containsKey(a[2])
                    || charter.find(a[0]).duty()!=duty
                    || !duty && clients.put(a[1],charter.find(a[0]))!=null
                    || patrons.put(a[0],new Patron(a[1],a[2],a[3],a[4],a[5]))!=null)
                    throw new IOException("invalid patron record "+a[0]);
            }
        }
    }
    String unavailable(Page u,Job job,long day) {
        if(job.once() && u.repeat.containsKey(job.id())) return "已归档";
        if(u.day==day && u.daily.containsKey("job:"+job.id())) return "明晨五时再见";
        // Legacy min-rank refers to a whole metal. Each has three grades.
        if(u.grade/3<job.rank()) return "需要 "+Charter.grade(3*job.rank());
        if(job.id().equals("erudite") && rotation.history(u)<3)
            return "先办过三类委托 · 已有 "+rotation.history(u)+" 类";
        if(!job.discipline().isEmpty() && !job.discipline().equals(u.school))
            return "先到祁岳处选修"+Vocations.title(job.discipline());
        if(!u.lessons.containsAll(job.skills())) return job.id().equals("sword_road_trial")?
            "先完成「剑路初试」":"先完成「剑士同行之路」";
        if(u.field!=null) return "还有一张公会单在手";
        return "";
    }
    String proof(Job j) {
        return switch(j.at(0).goal()) {
            case "bridge","build","road","redstone" -> "shelter_basic";
            case "party_floor" -> "cooperation_basic";
            case "healing" -> "support_advanced";
            case "melee_kills","mark_kills","floor","parry","kills","witch_kills","light_floor","fast_floor","stone_floor","no_death" -> "combat_basic";
            case "site_clear" -> "conquest_basic";
            case "fish","craft","donate" -> "inventory_basic";
            case "lanterns" -> "shelter_basic";
            case "claims","erudite" -> "";
            default -> "survey_basic";
        };
    }
    static boolean tracks(Goal s,Expeditions.Site site,int floor,boolean team) {
        if(s==null) return false;
        return switch(s.goal()) {
            case "floor","party_floor" -> site.tower() && s.floor()==floor && (team || s.goal().equals("floor"));
            case "site_clear" -> site.id().equals(s.site()) && floor==site.rooms().size();
            default -> false;
        };
    }
    static void progress(Page u,Job j,int amount) {
        Field f=u.field;
        Goal s=j.at(f.stage);
        check(s!=null && amount>0,"这一步已经记在手帖上了。");
        f.points=Math.min(s.target(),f.points+amount);
        if(f.points<s.target()) return;
        ++f.stage;
        f.points=0;
        Goal next=j.at(f.stage);
        u.log("「"+j.title()+"」"+s.label()+" ✓   "+(next==null?"请回公会复命":next.label()));
    }
    void reward(Page u,Town c,Job j) {
        Field f=u.field;
        check(f!=null && f.job.equals(j.id()) && f.stage==j.steps().size(),"还有一步没办完。");
        check(!(j.once() && u.repeat.containsKey(j.id())) && !u.daily.containsKey("job:"+j.id()),"这张单已经结清。");
        if(f.mapped) check(u.destinations.size()<256 && u.destinations.add(f.route),"这个目的地已有见闻，请换一张图。");
        if(j.project()) {
            check(f.anchored,"没有登记工地。");
            change(c.built,j.id(),1);
        }
        Patron a=patrons.get(j.id());
        change(u.repeat,j.id(),1);
        change(u.daily,"job:"+j.id(),1);
        change(u.esteem,a.actor(),1);
        u.worked(u.day);
        u.lastJob=j.id();
        u.patronNotes.put(a.actor(),j.id());
        int fame=j.fame()+rotation.bonus(u,j,u.day);
        u.earn(fame,j.coins());
        u.lastFame.put(j.id(),fame);
        u.give(j.bonus().name(),j.count());
        u.field=null;
        ++c.contracts;
        if(j.id().equals("healer_trial")) u.certificates.add("support_basic");
        switch(j.id()) {
            case "sword_arc_trial" -> u.lessons.add("sword_arc");
            case "sword_road_trial" -> u.lessons.add("sword_step");
            case "twin_legacy_trial" -> u.lessons.add("twin_legacy");
            case "healer_trial" -> u.lessons.add("care_master");
            case "mage_trial" -> u.lessons.add("star_master");
        }
        if(!proof(j).isEmpty()) charter.record(u,proof(j));
        Council.contribute(u,c,"contract",j.project()?3:2,a.vote());
        u.log("复命 · "+j.title()+"   声望 +"+fame+"   绿宝石 +"+j.coins());
        if(j.project() || c.contracts%4==0) c.news("公会存档「"+j.title()+"」。"+a.ending());
    }
}
