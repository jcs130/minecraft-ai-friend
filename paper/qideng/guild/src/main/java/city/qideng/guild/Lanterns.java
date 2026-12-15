package city.qideng.guild;

import java.util.*;
import org.bukkit.entity.Player;
import city.qideng.society.GuildDoor.Presence;
import static city.qideng.guild.Desk.*;
import static city.qideng.guild.Ledger.*;
import static city.qideng.guild.Serial.*;
import static net.kyori.adventure.text.Component.text;

/** A private, ongoing story. Narrative choices need the same visible speaker at both ends of the dialog. */
final class Lanterns {
    static final int[] STAND={-54,75,-12};
    final Guild g;
    final Serial book;
    Lanterns(Guild owner) throws java.io.IOException { g=owner; book=new Serial(owner); }
    String target(Page u) {
        var r=u.serialStory;
        if(!r.started() || r.done() || !r.track) return null;
        Beat t=book.beat(r);
        return t.kind()==Kind.VOICE?t.actor():null;
    }
    void home(Desk.Panel b,Page u) {
        var r=u.serialStory;
        b.key(r.done()?"七盏归灯 · 回忆":r.started()?"七盏归灯 · "+r.chapter+"/7":"长篇 · 七盏归灯",
            r.done()?r.result():r.started()?hint(r):"西街收到一封没有名字的信。",GOLDEN,this::open);
    }
    void invite(Desk.Panel b,Page u,String id) {
        var r=u.serialStory;
        if(!r.started() || r.done()) return;
        Beat t=book.beat(r);
        if(t.kind()==Kind.VOICE && id.equals(t.actor()) || id.equals("qiyue") && t.kind()==Kind.CUP)
            b.key("归灯 · "+r.title(),hint(r),GOLDEN,this::open);
    }
    void gate(Desk.Panel b,Page u,String id) {
        var r=u.serialStory;
        if(!r.started() || r.done()) return;
        Beat t=book.beat(r);
        if(t.kind()==Kind.GATE && id.equals(t.actor())) {
            int stamp=r.stamp();
            b.key("归灯 · 对照路标",t.say(),GOLDEN,q->act(q,stamp,null,0));
        }
    }
    private String hint(Serial.Record r) {
        if(r.done()) return "归灯 · "+r.result();
        Beat b=book.beat(r);
        return switch(b.kind()) {
            case VOICE -> "去见"+g.market.who(b.actor())+"   "+g.market.where(b.actor());
            case PAPER -> "翻阅公会西侧的报亭   "+Guild.xyz(STAND);
            case TRADE -> "与街坊当面成交一次";
            case JOB -> "签收一张公会单";
            case GATE -> "到达"+g.routes.find(b.actor()).shortName()+"后记录路标";
            case CLEAR -> "完成"+g.routes.find(b.actor()).shortName();
            case CUP -> "在七层驿站查看杯底";
            case FLOOR -> "参与通关试炼塔第 "+b.actor()+" 层";
        };
    }
    private boolean station(Player p) {
        var r=g.runs.of(p);
        return r!=null && r.phase==Runs.Phase.REST && r.site.tower() && r.stage==6 && r.present(p);
    }
    private boolean onsite(Player p,Beat t) {
        if(!g.playing(p)) return false;
        return switch(t.kind()) {
            case PAPER -> g.near(p,STAND,5);
            case CUP -> station(p);
            case GATE -> g.near(p,g.routes.find(t.actor()).gate(),8);
            default -> false;
        };
    }
    boolean paper(Player p) {
        var r=g.desk.data(p).serialStory;
        if(r.track && !r.done() && book.beat(r).kind()==Kind.PAPER) { open(p); return true; }
        return false;
    }
    String clue(Serial.Record r) {
        if(r.pages.isEmpty()) return "阿莉娅等你来拆一封信。";
        Memory last=r.pages.getLast();
        return last.reply().isEmpty()?last.who()+"　"+last.text():last.reply();
    }
    void changed(Player p) {
        var r=g.desk.data(p).serialStory;
        if(r.track && r.started() && !r.done()) p.sendMessage(text("归灯 · "+r.title()+"   "+hint(r),GOLDEN));
    }
    void open(Player p) {
        var r=g.desk.data(p).serialStory;
        if(r.done()) { end(p,r); return; }
        Beat t=book.beat(r);
        int stamp=r.stamp();
        var b=g.desk.new Panel(p);
        var proof=t.kind()==Kind.VOICE?g.society.present(p,t.actor()):null;
        boolean ready=proof!=null || onsite(p,t);
        b.panorama(ART[r.chapter-1]);
        b.line("第 "+r.chapter+" 章   "+r.title()+"     "+(r.part+1)+" / "+LENGTH[r.chapter-1],GOLDEN);
        if(t.kind()==Kind.VOICE) {
            if(proof!=null) {
                b.line(g.market.who(t.actor())+"　"+t.say());
                if(t.choice()) {
                    b.key(t.yes(),null,TEAL,q->act(q,stamp,proof,1));
                    b.key(t.other(),null,GOLDEN,q->act(q,stamp,proof,2));
                } else {
                    String label=r.part==LENGTH[r.chapter-1]-1?"收好这一页":"接着听";
                    b.key(label,null,TEAL,q->act(q,stamp,proof,0));
                }
            } else {
                b.line(clue(r),IVORY);
                b.line(hint(r),TEAL);
                b.key("寻找"+g.market.who(t.actor()),q->g.guide(q,t.actor()));
                if(g.playing(p) && t.actor().equals("qiyue")) b.key("试炼塔",g.desk::trial);
                if(g.playing(p) && t.actor().equals("alia") && (g.station(p) || g.atlas.at(p.getLocation())!=null) && !g.hall(p))
                    b.key("回公会",q->g.car(q,null));
            }
        } else {
            if(r.chapter==4 || r.chapter==6) {
                Visit a=r.visit();
                b.line("第 "+a.issue()+" 期 · "+Council.title(a.cause())+"   "+g.routes.find(a.site()).shortName(),TEAL);
            }
            b.line(t.say());
            switch(t.kind()) {
                case PAPER -> {
                    if(ready) b.key("翻到那一夜",q->act(q,stamp,null,0));
                    else { b.line(hint(r),TEAL); b.key("指向报亭",q->g.bearing(q,"西街报亭",STAND)); }
                    b.key("读今天的报纸",g.market::paper);
                }
                case FLOOR -> b.key("试炼塔",g.desk::trial);
                case CUP -> {
                    if(ready) b.key("翻看杯底",q->act(q,stamp,null,0));
                    else { b.line("请从试炼塔前往七层驿站。可用已开启的驿站记录。",TEAL);
                        b.key("试炼塔",g.desk::trial); }
                }
                case GATE,CLEAR -> {
                    var site=g.routes.find(t.actor());
                    b.line("集结点   "+Guild.xyz(site.gate()),GOLDEN);
                    if(ready) b.key("对照路标",null,TEAL,q->act(q,stamp,null,0));
                    b.key("驿车与集合点",q->g.desk.site(q,site,0,0));
                }
                case JOB -> b.key("公会委托",g.jobs.notices::index);
                case TRADE -> b.key("找街坊买卖",q->g.market.board(q,1,0));
                default -> throw new IllegalStateException();
            }
        }
        if(r.started()) {
            b.key("回看证词",q->archive(q,stamp-1));
            b.key(r.track?"暂收路标":"追踪归灯",null,MUTED,q->{
                g.db.update(q.getUniqueId(),"serial pin",(u,c)->{
                    safe(u.serialStory,stamp); u.serialStory.track=!r.track;
                });
                open(q);
            });
        }
        b.back().open("七盏归灯   /   "+r.title());
    }
    private void act(Player p,int stamp,Presence proof,int choice) {
        var old=g.desk.data(p).serialStory;
        safe(old,stamp);
        Beat t=book.beat(old);
        boolean voice=t.kind()==Kind.VOICE;
        if(voice && (proof==null || !proof.equals(g.society.present(p,t.actor())))) {
            p.sendMessage(text(g.market.who(t.actor())+"刚走开了。这页已替你留好，见面再接着说。",GOLDEN));
            open(p);
            return;
        }
        if(!voice) check(onsite(p,t),"回到现场才能读下一页。");
        String detail=switch(t.kind()) {
            case PAPER -> "旧刊标着六张船票。第七栏只有半圈红印。";
            case GATE -> g.routes.find(t.actor()).shortName()+" · "+t.say().split("   ")[0];
            case CUP -> "翻过杯子，底部是半个红圆。六只白碗底下都没有。";
            default -> "";
        };
        g.market.tick();
        check(g.db.apply(p.getUniqueId(),"lantern/"+p.getUniqueId()+"/"+stamp,"story",(u,c)->{
            safe(u.serialStory,stamp);
            check(book.beat(u.serialStory).equals(t),"请重新核对这页信。");
            book.step(u,c,choice,detail);
        }),"这一页已经存好了。");
        if(voice) g.society.guildLine(p,t.actor(),t.say());
        else p.sendMessage(text(detail,IVORY));
        var now=g.desk.data(p).serialStory;
        if(now.chapter!=old.chapter) p.sendMessage(text("归灯 · "+old.title()+
            (now.done()?"　声望 +16   绿宝石 ×6   灯笼 ×1":"　声望 +6   绿宝石 ×2"),GOLDEN));
        open(p);
    }
    private void chapters(Player p) {
        var r=g.desk.data(p).serialStory;
        var b=g.desk.new Panel(p);
        b.badge(org.bukkit.Material.WRITTEN_BOOK,"归灯纪事   ·   "+r.pages.size()+" / 35",
            "只录下你走过的路。回看证词不会重复领取报酬。");
        int n=0;
        for(var page:r.pages) {
            int index=n++;
            if(index==0 || page.chapter()!=r.pages.get(index-1).chapter())
                b.key("第 "+page.chapter()+" 章 · "+TITLES.get(page.chapter()-1),q->archive(q,index));
        }
        b.key("回到现在",this::open).open("归灯  /  章节目录");
    }
    private void archive(Player p,int index) {
        var r=g.desk.data(p).serialStory;
        check(index>=0 && index<r.stamp(),"还没有这一页。");
        var page=r.pages.get(index);
        var b=g.desk.new Panel(p);
        b.panorama(ART[page.chapter()-1]);
        b.line("第 "+page.chapter()+" 章   "+TITLES.get(page.chapter()-1)+"    "+(index+1)+" / "+r.stamp(),GOLDEN);
        b.line(page.who()+"　"+page.text());
        if(!page.reply().isEmpty()) b.line(page.reply(),TEAL);
        if(index>0) b.key("上一页",q->archive(q,index-1));
        if(index+1<r.stamp()) b.key("下一页",q->archive(q,index+1));
        b.key("章节目录",this::chapters).key("回到现在",this::open).back().open("归灯  /  证词");
    }
    private void end(Player p,Serial.Record r) {
        var b=g.desk.new Panel(p);
        b.panorama(ART[6]);
        b.line("七盏归灯   ·   "+r.result(),GOLDEN);
        b.line(book.ending(r));
        b.line((r.ending==1?"街坊送来八支火把。":"末班船捎来四个面包。")+"你的灯笼在个人箱里。",TEAL);
        b.key("回看证词",q->archive(q,0)).key("个人箱",q->g.desk.pocket(q,0));
        b.key("看看城里",g.market::paper).key("找"+g.market.who(r.host()),q->g.reception.open(q,r.host()));
        b.back().open("七盏归灯   /   尾声");
    }
}
