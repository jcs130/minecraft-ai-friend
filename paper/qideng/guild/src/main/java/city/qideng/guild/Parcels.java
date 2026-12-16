package city.qideng.guild;

import java.io.IOException;
import java.util.*;
import org.bukkit.Material;
import org.bukkit.entity.Player;
import org.bukkit.FluidCollisionMode;
import org.bukkit.block.Block;
import static city.qideng.guild.Ledger.*;
import static city.qideng.guild.Desk.*;
import static city.qideng.guild.Relay.*;
import static city.qideng.guild.Council.*;
import city.qideng.society.GuildDoor.Presence;

/** A return slip is an invitation. It takes effect only after a second, explicit decision. */
final class Parcels {
    final Guild g;
    final Relay rules;
    Parcels(Guild owner) throws IOException {
        g=owner;
        rules=new Relay(g.market.policy,g.getResource("relays.tsv"));
        for(Tale tale:rules.stories.values()) for(Task t:List.of(tale.one(),tale.two())) validate(t);
    }
    void validate(Task t) throws IOException {
        if(t.type().equals("fish")) return;
        Material m=Material.valueOf(t.item());
        if((t.type().equals("inspect")?!m.isBlock():!m.isItem()) || m.name().equals(g.vault.label(m.name())))
            throw new IOException("unsupported trade task "+m.name());
    }
    void button(Desk.Panel b,Page u,Town c,String id) {
        var r=rules.pending(u,c,id);
        if(r==null || c.day!=today()) return;
        var t=rules.stories.get(id);
        b.key("顺路 · "+t.title(),t.ask(),GOLDEN,q->preview(q,id));
    }
    String request(Task task) {
        if(task.type().equals("fish")) return "钓鱼 ×"+task.n();
        String name=g.vault.label(task.item());
        return switch(task.type()) {
            case "sample" -> "送"+name+" ×"+task.n();
            case "craft" -> "做"+name+" ×"+task.n();
            case "inspect" -> "验看"+name;
            default -> throw new IllegalArgumentException();
        };
    }
    private String promise(Receipt r) {
        Craft a=rules.policy.crafts.get(r.issuer());
        return r.bought()?"捎去整批"+g.vault.label(a.item())+" ×"+a.out()+"。完成后退还货款 "+r.coins()+"，另加 1 绿宝石。":
            "带去收料回执，无需再交一批原料。完成后给 2 绿宝石。";
    }
    void preview(Player p,String id) {
        g.market.tick();
        var c=g.db.town();
        var u=g.desk.data(p);
        var r=rules.pending(u,c,id);
        check(r!=null && c.day==today(),"这份托付已变动，请回店里再看看。");
        var craft=rules.policy.crafts.get(id);
        var story=rules.stories.get(id);
        var proof=g.society.present(p,id);
        var b=g.desk.new Panel(p);
        String to=g.market.who(craft.friend());
        String from=g.market.who(id);
        b.badge(Material.valueOf(craft.item()),story.title(),from+"  →  "+to+"     "+g.market.where(craft.friend()));
        b.line(story.ask());
        b.line(promise(r),TEAL);
        b.line("以下选一份，签下后不怕过夜。占一封来信，今天最多两趟。",MUTED);
        if(id.equals(u.referral)) b.line("这家店认得你上一趟的回条。两种做法都已加上 2 声望。",GOLDEN);
        boolean room=u.active.size()<4;
        int preferred=rules.suggested(u,c,r);
        for(int path:new int[]{preferred,3-preferred}) {
            Terms x=rules.terms(u,c,r,path);
            var work=story.task(path);
            String label=request(work);
            b.line((preferred==path?"今日所托   ":"也可以   ")+label+"    声望 +"+x.fame(),preferred==path?GOLDEN:IVORY);
            if(room && proof!=null) b.key(label,work.guidance(),path==preferred?GOLDEN:IVORY,q->accept(q,proof,x));
        }
        if(!room) b.line("请先回一封信，再来接这份托付。",ROSE);
        if(proof==null) b.key("找到"+from,q->g.guide(q,id));
        b.key("暂不接",q->g.reception.open(q,id)).back().open("顺路托付  /  "+from);
    }
    private void accept(Player p,Presence proof,Terms x) {
        String id=x.receipt().issuer();
        check(proof.equals(g.society.present(p,id)),"请走到店主身边再答应。");
        g.market.tick();
        var t=rules.stories.get(id);
        String to=g.market.who(x.recipient());
        String work=t.note();
        g.db.update(p.getUniqueId(),"relay:"+id,(u,c)->{
            check(c.day==today(),"晨报已换期。");
            rules.sign(u,c,x,t.ask()+" "+promise(x.receipt()),t.arrival(),work,t.home(),request(t.task(x.path())));
        });
        g.society.guildLine(p,id,t.ask());
        p.sendMessage("顺路 · 去见"+to+"。小票已经夹在街坊来信里。");
        g.arcs.show(p,id);
    }

    boolean requested(Player p,String id,String words) {
        if(!words.matches(".*(顺路|捎货|捎个|托付|捎去|送到了|小票).*")) return false;
        var u=g.desk.data(p);
        if(g.arcs.at(u,id)) g.arcs.showNext(p,id);
        else if(u.active.containsKey(id)) g.arcs.show(p,id);
        else if(rules.pending(u,g.db.town(),id)!=null && u.day==today()) preview(p,id);
        else {
            var b=g.desk.new Panel(p);
            b.line("跟我做完一笔买卖，就能把小票带给"+g.market.who(rules.policy.crafts.get(id).friend())+"。");
            b.line("每店一天一趟，全部店合计两趟。未接的小票留到明晨五点。",MUTED);
            b.key("看看货物",q->g.reception.open(q,id)).key("街坊来信",q->g.arcs.index(q,0)).back().open("顺路托付");
        }
        return true;
    }
    void finish(Player p,Arc a) {
        var x=a.relay;
        var b=g.desk.new Panel(p);
        var next=g.market.who(x.recipient());
        b.badge(Material.PAPER,a.title+"  ·  已回话","声望 +"+x.fame()+"    个人箱 +"+x.fare()+" 绿宝石");
        b.line(a.steps.getLast().line());
        b.line(next+"留了张介绍信。下一趟从这家店接，声望多 2 点。",TEAL);
        b.line("明晨这家店优先备货。有余料就加做一批，成品享一日优惠。",MUTED);
        b.key("去找"+next,q->g.reception.open(q,x.recipient()));
        b.key("看晨报",g.market::paper).key("街坊来信",q->g.arcs.index(q,0)).back().open("顺路  /  回条");
    }
    boolean sees(Player p,Step task) {
        if(!g.allowed(p)) return false;
        var kind=Material.valueOf(task.target());
        Block b=p.getTargetBlockExact(5,kind==Material.WATER?FluidCollisionMode.SOURCE_ONLY:FluidCollisionMode.NEVER);
        return b!=null && b.getType()==kind;
    }
}
