package city.qideng.guild;

import java.io.IOException;
import java.util.*;
import org.bukkit.Material;
import org.bukkit.entity.Player;
import city.qideng.society.GuildDoor.Presence;
import static city.qideng.guild.Ledger.*;
import static city.qideng.guild.Council.*;
import static city.qideng.guild.Desk.*;
import static city.qideng.guild.Ripples.*;

/** Yesterday's material trip is today's investigation. The player may be a stranger to both shops. */
final class Bulletin {
    final Guild g;
    final Ripples rules;
    Bulletin(Guild g) throws IOException {
        this.g=g;
        rules=new Ripples(g.market.policy,g.getResource("ripples.tsv"));
        for(var row:rules.columns.values()) g.parcels.validate(row.task());
    }
    private String who(String id) { return g.market.who(id); }
    void headline(Desk.Panel b,Town c) {
        if(!c.dispatches.isEmpty()) b.key("街巷续闻 · "+c.dispatches.size(),
            "清晨刊出。已有 "+c.filed.size()+" 篇收到回音。",GOLDEN,q->index(q,0));
    }
    void invite(Desk.Panel b,Page u,Town c,String id) {
        if(u.active.containsKey(id)) return;
        for(String k:c.dispatches) if(id.equals(rules.shop(k)) && rules.free(u,c,k)) {
            var item=rules.columns.get(k);
            b.key("续闻 · "+item.title(),item.request(),TEAL,q->preview(q,k));
        }
    }
    boolean requested(Player p,String id,String words) {
        if(!words.matches(".*(续闻|昨天的事|昨天那事|昨天的货|街巷新事|昨天怎么样).*")) return false;
        g.market.tick();
        var u=g.desk.data(p);
        var c=g.db.town();
        for(var a:u.active.values()) if(a.dispatch!=null && (Arcs.here(a,id) || a.origin.equals(id))) {
            g.arcs.show(p,a.origin); return true;
        }
        var current=c.dispatches.stream().filter(k->rules.shop(k).equals(id)).toList();
        if(current.size()==1) preview(p,current.getFirst()); else index(p,0);
        return true;
    }
    void index(Player p,int page) {
        g.market.tick();
        var c=g.db.town();
        var u=g.desk.data(p);
        var b=g.desk.new Panel(p);
        int pages=Math.max(1,(c.dispatches.size()+7)/8);
        int no=Math.min(pages-1,Math.max(page,0));
        b.badge(Material.PAPER,"灯河晨报  /  街巷续闻","第 "+(no+1)+" / "+pages+" 页   ·   你已回信 "+u.dispatchCount+" 次");
        if(c.dispatches.isEmpty()) b.line("今天还没有续闻。去店里做一笔买卖，办完顺路托付，明早就会有回音。");
        else b.line("昨天有人替街坊捎了货。今天任何人都能接着查，点开一篇，去找收件人。");
        for(var a:u.active.values()) if(a.dispatch!=null) b.key("接着查 · "+a.title,q->g.arcs.show(q,a.origin));
        for(String k:c.dispatches.stream().skip(no*8L).limit(8).toList()) {
            var row=rules.columns.get(k);
            b.key(who(rules.shop(k))+" · "+row.title(),
                (c.filed.contains(k)?"已有回音，仍可回信。":"待回音。")+row.request(),c.filed.contains(k)?IVORY:GOLDEN,q->preview(q,k));
        }
        if(no>0) b.key("上一页",q->index(q,no-1));
        if(no+1<pages) b.key("下一页",q->index(q,no+1));
        b.key("灯河晨报",g.market::paper).back().open("街巷续闻  /  今日号外");
    }
    private String cause(String k) {
        var tale=g.parcels.rules.stories.get(k);
        return "上期 · "+who(k)+"「"+tale.title()+"」  "+tale.home();
    }
    private String path(Ticket x) {
        return x.branch()==1?(x.scarce()?"留店 · 补料":"留店 · 帮工"):
            "走访 · "+g.routes.find(x.site()).shortName();
    }
    void preview(Player p,String k) {
        g.market.tick();
        var c=g.db.town();
        var u=g.desk.data(p);
        var b=g.desk.new Panel(p);
        var x=rules.terms(c,k,1);
        var y=rules.terms(c,k,2);
        var item=rules.columns.get(k);
        var a=rules.policy.crafts.get(x.shop());
        var proof=g.society.present(p,x.shop());
        b.badge(Material.valueOf(a.item()),item.title(),who(k)+" → "+who(x.shop())+"   "+g.market.where(x.shop()));
        b.line(cause(k),MUTED);
        b.line(who(x.shop())+"   "+item.request());
        b.line("先去问"+who(k)+"，再"+g.parcels.request(item.task())+"。",TEAL);
        b.line(path(x)+"  "+(x.scarce()?"店里缺"+g.vault.label(a.raw())+"，可整批售出或少量捐助。":"备货充足，替店家搭把手。")+
            "  8 声望  2 绿宝石",GOLDEN);
        b.line(path(y)+"  只查集合处和证人。  10 声望  3 绿宝石",TEAL);
        if(c.filed.contains(k)) b.line("本期已有回音，你仍可获得完整个人报酬。",MUTED);
        else b.line("首封回信在换刊前送达，明日优先备货给"+who(x.shop())+"（留店）或"+who(k)+"（走访）。",MUTED);
        if(!rules.free(u,c,k)) b.line("每天接一篇续闻。要有来信空位，先办完在手的续闻和这家店的来信。",ROSE);
        else if(proof==null) b.key("带我去找"+who(x.shop()),q->g.guide(q,x.shop()));
        else {
            b.key(path(x),q->sign(q,proof,x));
            b.key(path(y),q->sign(q,proof,y));
        }
        b.key("其他续闻",q->index(q,0)).back().open("续闻来信  /  "+who(x.shop()));
    }
    private void sign(Player p,Presence proof,Ticket x) {
        g.market.tick();
        check(proof!=null && proof.equals(g.society.present(p,x.shop())),"请回到收件人身边再签这封信。");
        var row=rules.columns.get(x.source());
        var shop=rules.policy.crafts.get(x.shop());
        g.db.update(p.getUniqueId(),"dispatch:"+x.source(),(u,c)->{
            check(c.day==today(),"晨报已经换期了。");
            var steps=new ArrayList<Step>();
            steps.add(new Step("talk",x.source(),1,"",row.response()));
            steps.add(row.task().visit(x.source()));
            if(x.branch()==1) {
                if(x.scarce()) {
                    int qty=Math.max(1,Math.min(6,shop.in()/2));
                    steps.add(new Step("supply",x.shop(),qty,shop.raw(),
                        "我记下这批"+g.vault.label(shop.raw())+"了。剩下的时间够我把「"+row.title()+"」的始末写好。"));
                } else {
                    steps.add(new Step("talk",x.shop(),1,"",shop.line()+" 你能再帮我试试手边这件活儿吗？"));
                    var task=g.parcels.rules.stories.get(x.shop()).task(c.wet?2:1);
                    steps.add(task.visit(shop.friend()));
                }
                steps.add(new Step("talk","alia",1,"","店里的回话我收下了。「"+title(x.vote())+"」这一期，给「"+row.title()+"」留了个位置。"));
                steps.add(new Step("talk",x.shop(),1,"",row.shop()));
            } else {
                var echo=g.lanterns.book.echoes.get(x.site());
                var site=g.routes.find(x.site());
                steps.add(new Step("gate",x.site(),1,"","到"+site.shortName()+"集合处核对路标。"+echo.gate()));
                steps.add(new Step("talk",echo.witness(),1,"","你见到的路标没错。"
                    +who(x.shop())+"托问的事情我也听说了，麻烦把这段路记进晨报。"));
                steps.add(new Step("talk","alia",1,"","从"+site.shortName()+"来的路签已经收到。让"+who(x.shop())+"来写这一期的最后一句吧。"));
                steps.add(new Step("talk",x.shop(),1,"",row.road()));
            }
            rules.sign(u,c,x,row.request(),cause(x.source()),path(x),steps);
        });
        g.society.guildLine(p,x.shop(),row.request());
        g.arcs.show(p,x.shop());
    }
    void finish(Player p,Arc a) {
        var x=a.dispatch;
        var b=g.desk.new Panel(p);
        b.badge(Material.WRITABLE_BOOK,"街巷续闻  ·  "+a.title,"声望 +"+x.fame()+"    个人箱 +"+x.coins()+" 绿宝石");
        b.line(a.steps.getLast().line());
        b.line("这封回信已归档。明晨五点翻开晨报，还有街坊的消息。",TEAL);
        b.key("看晨报",g.market::paper).key("重读回信",g.arcs::archive).back().open("续闻  /  回信");
    }
}
