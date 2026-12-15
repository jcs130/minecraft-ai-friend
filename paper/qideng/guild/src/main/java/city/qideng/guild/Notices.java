package city.qideng.guild;

import java.util.*;
import city.qideng.guild.Charter.*;
import org.bukkit.Material;
import org.bukkit.entity.Player;
import static city.qideng.guild.Ledger.*;
import static city.qideng.guild.Desk.*;

/** A short newspaper index, followed by the sender's own words and a single current action. */
final class Notices {
    final Guild g;
    final Jobs jobs;
    final JobRules rules;
    static final List<String> SECTIONS=List.of("饭桌与灯火","手艺与师承","修路与营建","红门与星岛","荒野手记","遗迹档案");
    Notices(Jobs jobs) { this.jobs=jobs; g=jobs.g; rules=jobs.rules; }
    static String shorter(Job j) {
        String s=j.title().replace("（可选）","").replace("高阶远征·","");
        return s.length()>10?s.substring(0,9)+"…":s;
    }
    static int section(Job j) {
        if(j.project()) return 2;
        if(!j.discipline().isEmpty()) return 1;
        var a=j.at(0);
        if(a.dimension()!=null && !a.dimension().equals("overworld")) return 3;
        return switch(a.goal()) {
            case "structure","map_hunt" -> 4;
            case "explore","site_clear" -> 5;
            default -> 0;
        };
    }
    Job lead(Page u,Town c) {
        if(u.field!=null) return g.charter.find(u.field.job);
        var last=rules.patrons.get(u.lastJob);
        var next=last==null?null:g.charter.find(last.next());
        if(next!=null && !u.repeat.containsKey(next.id()) && rules.unavailable(u,next,today()).isEmpty()) return next;
        return g.charter.quests().stream().filter(j->rules.unavailable(u,j,today()).isEmpty())
            .min(Comparator.comparingInt((Job j)->u.repeat.getOrDefault(j.id(),0))
                .thenComparingInt(j->Objects.equals(j.at(0).site(),c.pressure)?0:
                    rules.patrons.get(j.id()).vote().equals(c.situation)?1:2)
                .thenComparingInt(j->-u.esteem.getOrDefault(rules.patrons.get(j.id()).actor(),0))
                .thenComparingInt(j->Math.floorMod(Objects.hash(c.day,j.id()),501))).orElse(null);
    }
    void index(Player p) {
        var u=g.desk.data(p);
        var b=g.desk.new Panel(p);
        b.badge(Material.WRITABLE_BOOK,"旧城手帖   "+u.repeat.size()+" / 40","一张公会单可与四封来信同行。");
        var priority=lead(u,g.db.town());
        if(priority!=null) b.key((u.field==null?"荐 · ":"在办 · ")+shorter(priority),
                priority.title(),GOLDEN,q->show(q,priority));
        b.key("祁岳的研修簿",jobs.skills::page);
        for(int i=0;i<SECTIONS.size();i++) {
            int slot=i;
            var group=g.charter.quests().stream().filter(j->section(j)==slot).toList();
            b.key(SECTIONS.get(i)+"   "+group.stream().filter(j->u.repeat.containsKey(j.id())).count()+
                "/"+group.size(),q->list(q,slot,0));
        }
        if(!u.lastJob.isEmpty()) b.key("上一张回信",q->report(q,g.charter.find(u.lastJob)));
        b.back().open("公会委托  /  西街");
    }
    void list(Player p,int section,int page) {
        var u=g.desk.data(p);
        var b=g.desk.new Panel(p);
        var rows=g.charter.quests().stream().filter(j->section(j)==section).toList();
        b.badge(rows.getFirst().icon(),SECTIONS.get(section)+"   "+(page/8+1)+" / "+((rows.size()+7)/8),
            "◆ 在办    ✓ 曾完成    ◇ 尚缺条件");
        for(var j:rows.subList(page,Math.min(rows.size(),page+8))) {
            String why=rules.unavailable(u,j,today());
            String prefix=u.field!=null && u.field.job.equals(j.id())?"◆ ":u.repeat.containsKey(j.id())?"✓ ":why.isEmpty()?"":"◇ ";
            var patron=rules.patrons.get(j.id());
            b.key(prefix+shorter(j),g.market.who(patron.actor())+" · "+j.title()+(why.isEmpty()?"":" · "+why),
                prefix.equals("◆ ")?GOLDEN:prefix.equals("◇ ")?MUTED:IVORY,q->show(q,j));
        }
        if(page>0) b.key("上一页",q->list(q,section,page-8));
        if(rows.size()>page+8) b.key("下一页",q->list(q,section,page+8));
        b.key("所有委托",this::index).back().open("西街  /  公会委托");
    }
    void show(Player p,Job j) {
        var u=g.desk.data(p);
        var a=rules.patrons.get(j.id());
        var b=g.desk.new Panel(p);
        var f=jobs.field(p);
        boolean active=f!=null && f.job.equals(j.id());
        var s=active?jobs.step(f):j.at(0);
        b.badge(j.icon(),j.title(),g.market.who(a.actor())+"   ·   "+
            (active?(s==null?"可复命":"第 "+(f.stage+1)+" / "+j.steps().size()+" 步"):
                j.once()?"个人篇章":j.id().equals("map_hunt")?"每个目的地一次":"每日一次"));
        if(!active) {
            b.line(a.opening());
            b.line(String.join("  →  ",j.steps().stream().map(Goal::label).toList()),TEAL);
            b.line(pay(j),GOLDEN);
            String why=rules.unavailable(u,j,today());
            if(why.isEmpty()) b.key("签下委托",null,TEAL,q->jobs.sign(q,j));
            else b.line(why,MUTED);
            b.key("查看条件",q->details(q,j,0));
            if(!j.discipline().isEmpty()) b.key("查看研修",jobs.skills::page);
            if(u.repeat.containsKey(j.id())) b.key("读旧回信",q->report(q,j));
            if(f!=null) b.key("回到在办单",q->show(q,g.charter.find(f.job)));
        } else {
            String key=f.key();
            if(s==null) {
                b.line("这份记录已经齐了。回西街找阿莉娅，或交给"+g.market.who(a.actor())+"。");
                b.line(pay(j),GOLDEN);
                if(jobs.counter(p,j)) b.key("签收报酬",null,TEAL,q->jobs.redeem(q,key));
                else b.key("指向西街",q->g.guide(q,"alia"));
                b.key("寻找委托人",q->g.guide(q,a.actor()));
            } else {
                b.line(s.label()+"   ·   "+explain(j,s),IVORY);
                if(Survey.isSurvey(s)) jobs.survey.controls(b,p,f,s);
                else if(j.project() || s.goal().equals("lanterns")) jobs.works.controls(b,p,f,s);
                else {
                    if(s.target()>1 && !s.goal().equals("donate")) b.line("已记录    "+f.points+" / "+s.target(),TEAL);
                    if(s.goal().equals("donate")) {
                        b.line("只扣普通物资，先从公会个人箱取，不足部分从背包取。",MUTED);
                        if(g.hall(p)) b.key("确认交付 ×"+s.target(),null,TEAL,q->jobs.handover(q,key));
                        else b.key("指向西街",q->g.guide(q,"alia"));
                    }
                    if(s.goal().equals("claims")) b.key("领取试炼物资",q->g.desk.pocket(q,0));
                    if(Set.of("floor","party_floor").contains(s.goal())) b.key("试炼塔",g.desk::trial);
                    if(Set.of("site_clear","explore").contains(s.goal()))
                        b.key("查看集结点",q->g.desk.site(q,g.routes.find(s.site()),0,0));
                    if(!j.discipline().isEmpty()) b.key("施展方法",jobs.skills::page);
                }
                b.key("完整行程",q->details(q,j,0)).key("退单…",null,MUTED,q->{
                    var ask=g.desk.new Panel(q);
                    ask.line("退回「"+j.title()+"」将清除这张单的进度。建好的方块会保留。",ROSE);
                    ask.key("保留委托",m->show(m,j)).key("确认退回",m->jobs.retire(m,key)).open("退单");
                });
            }
        }
        b.key("所有委托",this::index).back().open("公会委托  /  "+SECTIONS.get(section(j)));
    }
    private String pay(Job j) {
        return "声望 +"+j.fame()+"    绿宝石 ×"+j.coins()+"    "+g.vault.label(j.bonus().name())+" ×"+j.count();
    }
    void details(Player p,Job j,int i) {
        var b=g.desk.new Panel(p);
        var s=j.at(i);
        b.badge(j.icon(),j.title()+"   "+(i+1)+" / "+j.steps().size(),s.label());
        b.line(explain(j,s));
        if(i>0) b.key("前一步",q->details(q,j,i-1));
        if(i+1<j.steps().size()) b.key("下一步",q->details(q,j,i+1));
        b.key("返回委托",q->show(q,j)).open("行程详情");
    }
    private String explain(Job j,Goal s) {
        return switch(s.goal()) {
            case "floor","party_floor" -> (s.goal().equals("floor")?"亲自参与":"两人同队且都出力，完成")+"试炼第 "+s.floor()+" 层。";
            case "site_clear" -> "在"+g.routes.find(s.site()).shortName()+"从第一间开始，每间都须本人在场出力，直到终室。";
            case "explore" -> "抵达"+g.routes.find(s.site()).shortName()+"地面营地八格内，可从西街乘驿车。";
            case "claims" -> "打开个人箱，把一份塔层掉落的物资实际拿进背包。今天已领完可再通关新楼层。";
            case "donate" -> "把"+g.vault.label(s.item().name())+" ×"+s.target()+"交到西街柜台。";
            case "fish" -> "亲手钓上一条鱼，收竿时登记。";
            case "craft" -> "亲手合成"+g.vault.label(s.item().name())+" "+s.target()+" 次，并实际拿取成品。";
            case "peak" -> "主世界高度至少 120，在高处横向走一格，傍晚去景色最好。";
            case "return" -> "由调查维度回到主世界。中途倒下仍保留调查记录，如果缺少回程印记，再去一次该维度并平安返回。";
            case "healing" -> "用研修簿的合意照护，为同伴实际恢复 "+s.target()+" 点怪物伤害。只看最近两分钟，排除过量与自疗。";
            case "parry" -> "剑士架势开启后两秒内，正面化解近身怪物的攻击 "+s.target()+" 次。普通举盾不算。";
            case "melee_kills" -> "持剑在四格内亲自击败 "+s.target()+" 名敌对生物，远程和环境击败不计。";
            case "mark_kills" -> "在星标八秒内由自己或同队成员击败 "+s.target()+" 名怪物，标记者需在三十二格内。";
            case "bridge","build","road","redstone","lanterns" -> jobs.works.explain(s);
            default -> Survey.explain(s);
        };
    }
    void report(Player p,Job j) {
        var u=g.desk.data(p);
        check(u.repeat.containsKey(j.id()),"这封回信还没寄到。");
        var a=rules.patrons.get(j.id());
        var b=g.desk.new Panel(p);
        b.badge(j.icon(),g.market.who(a.actor())+"的回信","「"+j.title()+"」已归档");
        b.line(a.ending());
        b.line("已结算    "+pay(j),TEAL);
        var next=g.charter.find(a.next());
        b.key("线索 · "+shorter(next),next.title(),GOLDEN,q->show(q,next));
        b.key("个人箱",q->g.desk.pocket(q,0));
        b.key("所有委托",this::index).back().open("复命  /  西街");
    }
}
