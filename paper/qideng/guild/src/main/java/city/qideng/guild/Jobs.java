package city.qideng.guild;

import city.qideng.guild.Charter.*;
import java.io.IOException;
import java.util.*;
import org.bukkit.*;
import org.bukkit.entity.Player;
import org.bukkit.event.*;
import org.bukkit.event.player.*;
import static city.qideng.guild.Desk.*;
import static city.qideng.guild.Ledger.*;
import static net.kyori.adventure.text.Component.text;

final class Jobs implements Listener {
    final Guild g;
    final JobRules rules;
    final Notices notices;
    final Survey survey;
    final Worksite works;
    final Vocations skills;
    private final Map<UUID,Field> dirty=new HashMap<>();
    private int seconds;
    Jobs(Guild guild) throws IOException {
        g=guild;
        rules=new JobRules(g);
        notices=new Notices(this);
        survey=new Survey(this);
        works=new Worksite(this);
        skills=new Vocations(this);
        for(Listener l:List.of(this,survey,works,skills)) Bukkit.getPluginManager().registerEvents(l,g);
    }
    boolean eligible(Player p) {
        return g.allowed(p) && p.getGameMode()==GameMode.SURVIVAL && !g.db.failed()
            && g.checked.contains(p.getUniqueId());
    }
    Field field(Player p) {
        UUID id=p.getUniqueId();
        Field saved=g.desk.data(p).field, draft=dirty.get(id);
        if(draft==null) return saved;
        if(saved!=null && saved.key().equals(draft.key())) return draft;
        dirty.remove(id);
        return saved;
    }
    Goal step(Field f) {
        return f==null?null:g.charter.find(f.job).at(f.stage);
    }
    Field matches(Player p,String kind) {
        if(!eligible(p)) return null;
        Field f=field(p); Goal s=step(f);
        return s!=null && s.goal().equals(kind)?f:null;
    }
    Field draft(Player p,Field f) {
        if(f!=field(p)) throw new IllegalStateException("stale fieldwork");
        return dirty.computeIfAbsent(p.getUniqueId(),ignored->f.copy());
    }
    private void flush(UUID id) {
        Field f=dirty.get(id);
        if(f!=null && !g.db.failed()) {
            g.db.checkpoint(id,f);
            dirty.remove(id);
        }
    }
    void drop(UUID id) {
        flush(id);
        survey.forget(id);
        works.forget(id);
        skills.forget(id);
    }
    void stop() {
        if(!g.db.failed()) for(var id:List.copyOf(dirty.keySet())) flush(id);
        skills.close();
    }
    void tick() {
        ++seconds;
        skills.prune();
        if(seconds%10==0) for(var id:List.copyOf(dirty.keySet())) flush(id);
    }
    void visit(Player p) {
        if(!eligible(p)) return;
        Field f=field(p); Goal s=step(f);
        if(s==null) return;
        if(s.goal().equals("explore") && g.near(p,g.routes.find(s.site()).gate(),8)) credit(p,f.key(),1);
        else if(s.goal().equals("map_hunt") && Survey.arrived(f,s,p,g.world)) credit(p,f.key(),1);
    }
    void cleared(Page u,Expeditions.Site site,int floor,boolean team,Rotation.Room room) {
        Goal s=step(u.field);
        if(s==null) return;
        Job j=g.charter.find(u.field.job);
        int n=j.duty() && site.tower()?room.score(s,u.field,floor,team):JobRules.tracks(s,site,floor,team)?1:0;
        if(n>0) JobRules.progress(u,j,n);
    }
    void rest(Player p) {
        Field f=matches(p,"floor");
        if(f!=null && step(f).floor()==7) credit(p,f.key(),1);
    }
    private void broken(Player p,String kind,String why) {
        // PlayerDeathEvent runs with a dead player. Only a pre-checked, authenticated ticket can be marked.
        if(!g.active || !g.checked.contains(p.getUniqueId()) || g.db.failed()) return;
        Field f=field(p);
        Goal s=step(f);
        if(s==null || f.broken || !s.goal().equals(kind)) return;
        g.db.update(p.getUniqueId(),"attempt ended",(u,c)->{
            check(u.field!=null && u.field.key().equals(f.key()),"这份记录已更新。");
            u.field.broken=true;
            u.log(why);
        });
        p.sendMessage(text(why+"   可在委托页退回，再试一次。",ROSE));
    }
    @EventHandler(priority=EventPriority.MONITOR,ignoreCancelled=true)
    public void eat(PlayerItemConsumeEvent event) {
        if(event.getItem().hasData(io.papermc.paper.datacomponent.DataComponentTypes.FOOD))
            broken(event.getPlayer(),"fast_floor","你吃了点东西，斋戒试炼到此结束。");
    }
    @EventHandler(priority=EventPriority.MONITOR,ignoreCancelled=true)
    public void fell(org.bukkit.event.entity.PlayerDeathEvent event) {
        broken(event.getEntity(),"no_death","这次没能平安回来，先养好伤。");
    }
    void credit(Player p,String key,int amount) {
        if(!eligible(p) || amount<1) return;
        Field f=field(p);
        if(step(f)==null || !f.key().equals(key)) return;
        flush(p.getUniqueId());
        g.db.update(p.getUniqueId(),"field "+f.job,(u,c)->{
            check(u.field!=null && u.field.key().equals(key),"行程已变，请再看看手帖。");
            JobRules.progress(u,g.charter.find(f.job),amount);
        });
        changed(p);
    }
    void changed(Player p) {
        Field f=field(p);
        if(f==null) return;
        Goal s=step(f);
        p.sendMessage(text("✦ "+g.charter.find(f.job).title()+"  ·  "+(s==null?"到公会或委托人面前复命":
            s.label()+"   "+f.points+" / "+s.target()),s==null?GOLDEN:TEAL));
    }
    boolean counter(Player p,Job j) {
        return g.hall(p) || g.society.present(p,rules.patrons.get(j.id()).actor())!=null;
    }
    void sign(Player p,Job j) {
        check(eligible(p) && g.playing(p) && g.runs.of(p)==null,"请在主世界以生存身份接单，远征结束后再来。");
        Field f=new Field();
        f.job=j.id(); f.ticket=UUID.randomUUID().toString();
        if(j.id().equals("pilgrimage")) Footpath.origin(f,p.getLocation());
        if(j.at(0).goal().equals("map_hunt")) Survey.bindMap(f,p,g.world);
        g.db.update(p.getUniqueId(),"sign "+j.id(),(u,c)->{
            String blocked=rules.unavailable(u,j,u.day);
            check(blocked.isEmpty(),blocked);
            if(f.mapped) check(!u.destinations.contains(f.route) && u.destinations.size()<256,"这处已经来过了，请换一张图。");
            u.field=f;
            if(j.id().equals("erudite")) JobRules.progress(u,j,j.at(0).target());
            u.aided=0;
            u.log("签下「"+j.title()+"」");
        });
        notices.show(p,j);
    }
    Field validate(Player p,String key) {
        Field f=field(p);
        check(eligible(p) && f!=null && f.key().equals(key),"委托阶段已更新，请再翻开手帖。");
        return f;
    }
    void retire(Player p,String key) {
        Field f=validate(p,key);
        g.db.update(p.getUniqueId(),"return "+f.job,(u,c)->{
            u.log("退回「"+g.charter.find(f.job).title()+"」");
            u.field=null;
        });
        works.end(f);
        dirty.remove(p.getUniqueId());
        survey.forget(p.getUniqueId()); works.forget(p.getUniqueId());
        notices.index(p);
    }
    void handover(Player p,String key) {
        Field f=validate(p,key);
        Job j=g.charter.find(f.job); Goal s=step(f);
        check(s!=null && s.goal().equals("donate") && g.hall(p),"请到西街公会柜台当面交货。");
        String material=s.item().name();
        g.vault.deposit(p,material,s.target());
        g.db.apply(p.getUniqueId(),"goods:"+key,"deliver "+j.id(),(u,c)->{
            check(u.field!=null && u.field.key().equals(key),"委托阶段已更新。");
            u.take(material,s.target()); c.put(material,s.target());
            u.certificates.add("inventory_basic");
            JobRules.progress(u,j,s.target());
        });
        notices.show(p,j);
    }
    void redeem(Player p,String key) {
        Field f=validate(p,key);
        Job j=g.charter.find(f.job);
        check(step(f)==null && counter(p,j),"请办妥委托后，在委托人或公会柜台前复命。");
        g.market.tick();
        check(g.db.apply(p.getUniqueId(),"finish:"+f.ticket,"settle "+j.id(),(u,c)->{
            check(u.field!=null && u.field.key().equals(key),"委托已经结清。");
            rules.reward(u,c,j);
            g.lanterns.book.job(u,c,j);
        }),"这张单已经结清。");
        works.end(f);
        dirty.remove(p.getUniqueId());
        survey.forget(p.getUniqueId()); works.forget(p.getUniqueId());
        notices.report(p,j);
        g.lanterns.changed(p);
    }
    void buttons(Desk.Panel b,Player p,String actor) {
        Field f=field(p);
        Job client=rules.clients.get(actor);
        Job j=f!=null && rules.patrons.get(f.job).actor().equals(actor)?g.charter.find(f.job):client;
        if(j==null) return;
        String tag=f!=null && f.job.equals(j.id())?(step(f)==null?"复命":"在办"):
            g.desk.data(p).repeat.containsKey(j.id())?"回看":"公会单";
        b.key(tag+" · "+Notices.shorter(j),j.title(),GOLDEN,q->notices.show(q,j));
    }
    @EventHandler(priority=EventPriority.MONITOR)
    public void moved(PlayerChangedWorldEvent event) {
        Player p=event.getPlayer();
        survey.forget(p.getUniqueId());
        works.forget(p.getUniqueId());
        skills.forget(p.getUniqueId());
        Field f=matches(p,"return");
        if(f!=null && p.getWorld()==g.world && Survey.nativeWorld(event.getFrom(),g.world,
            g.charter.find(f.job).at(f.stage-1).dimension())) credit(p,f.key(),1);
    }
}
