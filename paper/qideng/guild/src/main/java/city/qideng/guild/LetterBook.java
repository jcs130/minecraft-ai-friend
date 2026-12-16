package city.qideng.guild;

import java.util.*;
import org.bukkit.Material;
import org.bukkit.entity.Player;
import static city.qideng.guild.Desk.*;
import static city.qideng.guild.Ledger.*;

/** Every view is resolved anew against the viewer's account. Turning a page cannot sign a new letter. */
final class LetterBook {
    private final Guild g;

    LetterBook(Guild g) { this.g=g; }

    void button(Desk.Panel b,Page u,String id) {
        var leaf=Replies.latest(u,id);
        if(leaf==null) return;
        b.key("旧信夹 · "+g.market.who(id),"重读你们的落款，看看当时的城议后来怎样了。",TEAL,p->show(p,id,leaf.number()));
    }
    void index(Player p,int page) {
        var u=g.desk.data(p);
        var b=g.desk.new Panel(p);
        var ids=new ArrayList<>(u.letters.keySet());
        ids.removeIf(id->!g.market.residents.containsKey(id) || Replies.latest(u,id)==null);
        ids.sort(Comparator.comparingInt((String id)->id.equals(u.lastRoute)?0:1)
            .thenComparingInt(id->-Replies.latest(u,id).season()).thenComparing(id->id));
        b.badge(Material.WRITABLE_BOOK,"灯下旧信　·　"+ids.size()+" 位故人","这里是写给你一个人的信。");
        if(ids.isEmpty()) b.line("交回第一封街坊来信，就能把落款收在这里。更早的结局仍可翻阅。");
        for(var id:ids.stream().skip(page*8L).limit(8).toList()) {
            var leaf=Replies.latest(u,id);
            String title=leaf.thread().isEmpty()?leaf.title():leaf.thread();
            b.key(g.market.who(id)+" · "+title,"第"+leaf.number()+"回　"+leaf.choice(),IVORY,q->show(q,id,leaf.number()));
        }
        if(page>0) b.key("上一页",q->index(q,page-1));
        if(page*8+8<ids.size()) b.key("下一页",q->index(q,page+1));
        b.key("重读结局",g.arcs::archive).key("街坊来信",q->g.arcs.index(q,0)).back().open("旧信夹");
    }
    void show(Player p,String id,int number) {
        var u=g.desk.data(p);
        var pages=u.letters.getOrDefault(id,List.of());
        if(pages.isEmpty()) { index(p,0);return; }
        var leaf=pages.stream().filter(row->row.number()==number).findFirst().orElse(pages.getFirst());
        var b=g.desk.new Panel(p);
        String title=leaf.thread().isBlank()?leaf.title():leaf.thread();
        b.badge(Material.WRITTEN_BOOK,g.market.who(id)+"　·　"+title,"第"+leaf.number()+"回　"+leaf.choice());
        b.line("「"+leaf.closing()+"」");
        b.line(Replies.status(g.db.town(),leaf),TEAL);
        if(leaf.number()==2 && !leaf.thread().isBlank() && u.chaptersRead.getOrDefault(id,0)==2)
            b.line("下次见面，问问「"+title+"」的下文。",GOLDEN);
        boolean gaps=pages.size()!=pages.getFirst().number();
        if(gaps) b.line("夹中只留有记录的前三回和最近几回。",MUTED);
        for(var row:pages.reversed()) if(row.number()!=leaf.number()) {
            b.key("第"+row.number()+"回 · "+row.choice(),q->show(q,id,row.number()));
        }
        if(u.active.containsKey(id)) b.key("接着办 · "+g.market.who(id),q->g.arcs.show(q,id));
        else if(!g.arcs.later(u,id)) b.key("读下一封",q->g.arcs.preview(q,id));
        else b.line("下一封信明晨五点才到。",MUTED);
        b.key("去找"+g.market.who(id),q->g.reception.open(q,id));
        b.key("全部旧信",q->index(q,0)).back().open("旧信夹  /  "+g.market.who(id));
    }

    void partners(Player p,String id) {
        var u=g.desk.data(p);
        var b=g.desk.new Panel(p);
        var circuit=u.circuits.getOrDefault(id,new Cooperation.Circuit());
        b.badge(Material.MAP,g.market.who(id)+"的合办簿 · 第"+circuit.round+"册",
            "已经一起办完 "+circuit.stamps.size()+" / "+g.arcs.joint.size()+" 家。每册里同一家只记一次。");
        if(!Apprentices.master(u,id)) b.line("在这家店集齐两门手艺和一趟出行的印记，就能与别家合办。",GOLDEN);
        else {
            var a=u.active.get(id);
            if(a!=null && a.joint!=null) b.key("接着办 · "+g.market.who(a.joint.guest()),q->g.arcs.show(q,id));
            else if(!g.arcs.later(u,id)) b.key("看下一封",q->g.arcs.preview(q,id));
            else b.line("明晨五点，街上会有新的委托。",TEAL);
            if(!circuit.stamps.isEmpty()) {
                b.line("按收回信的次序",GOLDEN);
                var names=circuit.stamps.stream().map(g.market::who).toList();
                for(int i=0;i<names.size();i+=5)
                    b.line(String.join("　",names.subList(i,Math.min(i+5,names.size()))),i%2==0?IVORY:TEAL);
                String recent=circuit.stamps.getLast();
                b.key("上一家 · "+g.market.who(recent),q->g.reception.open(q,recent));
            }
        }
        b.key("百工手艺札",q->g.arcs.handbook(q,0)).key("回到店家",q->g.reception.open(q,id)).back().open("合办簿");
    }

    void remember(Player p,String actor) {
        var leaf=Replies.latest(g.desk.data(p),actor);
        if(leaf==null) { index(p,0);return; }
        if(leaf.closing().length()<=96) g.society.guildLine(p,actor,leaf.closing());
        show(p,actor,leaf.number());
    }
}
