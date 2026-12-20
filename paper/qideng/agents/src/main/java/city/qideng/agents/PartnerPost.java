package city.qideng.agents;

import city.qideng.commons.Correspondents;
import java.sql.SQLException;
import java.util.*;
import java.util.function.Predicate;
import org.bukkit.Bukkit;
import org.bukkit.entity.Player;
import org.bukkit.plugin.ServicePriority;

/** No invitation, authorisation, speech, hosted event or body creation from the chat UI. */
final class PartnerPost implements Correspondents {
    private final Partners team;
    private PartnerPost(Partners team) { this.team=team; }
    static void start(Partners team) {
        Bukkit.getServicesManager().register(Correspondents.class,new PartnerPost(team),team.plugin,ServicePriority.Normal);
    }
    private Card current(Player p) {
        if(!team.enabled || !Partners.eligible(p)) return null;
        var s=team.onboardSeat(p);
        if(s==null || s.profile==null || !p.getUniqueId().equals(s.profile.owner())) return null;
        var q=s.profile;
        long gen=team.generation(p,s.body);
        boolean near=gen>0 && Scene.visible(p,s.body,8) && s.body.hasLineOfSight(p);
        return new Card(q.actor(),s.name(),q.persona().job,"同行伙伴",-1-q.role(),
            gen>0?s.body.getUniqueId()+"/"+gen:"paused",near,
            s.style==null?q.role():s.style.outfit(),s.style==null?-1:team.models.portrait(s));
    }
    @Override public Outfit outfit(Player p,org.bukkit.entity.Villager body) {
        var s=team.onboardSeat(p);
        if(s==null||body==null||s.body!=body||s.style==null)return null;
        long gen=team.generation(p,body);
        return gen<=0?null:new Outfit(s.name(),s.profile.persona().job,s.style.outfit(),gen,team.styles.model(s));
    }
    @Override public void redress(Player p,org.bukkit.entity.Villager body,long generation){
        var s=team.onboardSeat(p);
        if(s!=null&&generation>0&&team.generation(p,body)==generation)team.luggage.dress(s);
    }
    @Override public Collection<Card> roster(Player p) {
        var c=current(p);
        return c==null?List.of():List.of(c);
    }
    @Override public Card find(Player p,String id) {
        var c=current(p);
        return c!=null && c.id().equals(id)?c:null;
    }
    @Override public String greeting(Player p,Card c) {
        var s=team.onboardSeat(p);
        return team.models.greeting(s,s.profile.days()>1);
    }
    @Override public Plan plan(Player p,Card c) {
        // A change of profession keeps the same actor, but a different destination voids the old trip.
        String join="到地标后等我跟上，再转过身来和我会合。";
        return switch(Persona.values()[-1-c.face()]) {
            case TRAIL -> new Plan("cherry","山道探路","我想往西认一认路。一起去杉岚宿驿站吗？",join,"以后我也认得这条山道了。");
            case BAKER -> new Plan("plains","循香去白石","去白石镇驿站逛一圈吧，我想找找面包的香气。",join,"食谱里又能多一页白石镇的风味了。");
            case HERBALIST -> new Plan("mentor","药师的小径","陪我走一趟木槿步道好吗？我想认认河边的草木。",join,"咱们认得这条小路了。拜师还要当面请教药师。");
            case CLERK -> new Plan("village","驿站手记","咱们去云津里驿站看看吧。我想记一段同行故事。",join,"今天的手记里，咱俩要并排写。");
            case SMITH -> new Plan("yard","过桥听钟","一起去百工渡的铜钟旁，看看桥上的风景吧。",join,"脚下的桥稳稳当当，我也放心了。");
            case SCOUT -> new Plan("cherry","寻林间山宿","我想从山宿看看林子。去杉岚宿驿站集合好吗？",join,"从林子到山宿，咱们又多认识一条路。");
        };
    }
    @Override public boolean together(Player p,Card c) { return c.available() && c.equals(current(p)); }
    @Override public boolean write(Player p,Card c,String words,Predicate<String> deliver) {
        if(!together(p,c) || words.length()>80) return false;
        var s=team.onboardSeat(p);
        try {
            var g=team.growth.profile(c.id());
            if(g==null || !s.lease.equals(g.lease())) return false;
            var intent=PartnerPolicy.intent(words);
            if(intent==PartnerPolicy.Intent.NONE||Counsel.personal(words)
                    ||(intent==PartnerPolicy.Intent.FOOD||intent==PartnerPolicy.Intent.WORK)&&team.models.anecdote(s,words)!=null)
                return team.counsel.ask(s,words,false,Runnable::run,line->together(p,c)&&deliver.test(line));
            String script=PartnerPolicy.line(s.profile.persona(),intent,team.sense(s,g),
                s.profile.days()>1 || s.profile.care()>0,intent==PartnerPolicy.Intent.DIRECTION?team.nearby(p):"");
            String text=team.models.reply(s,intent,script);
            long revision=s.revision;
            // Always answer next tick, after the outgoing line is bound to the original window.
            Bukkit.getScheduler().runTask(team.plugin,()->{
                if(revision==s.revision&&together(p,c) && deliver.test(text)) s.reminders.afterConversation(System.currentTimeMillis());
            });
            return true;
        } catch(SQLException ex) { return false; }
    }
}
