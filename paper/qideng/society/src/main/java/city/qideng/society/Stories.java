package city.qideng.society;

import city.qideng.society.Cast.Person;
import city.qideng.ui.Desk;
import io.papermc.paper.registry.data.dialog.body.DialogBody;
import java.util.*;
import net.kyori.adventure.text.Component;
import org.bukkit.*;
import org.bukkit.entity.*;
import org.bukkit.persistence.PersistentDataType;
import static city.qideng.ui.Painted.*;

/** Each value belongs to a verified player. 0 new, 1/2 witness, 3/4 return, 5/6 complete.
 * The low bit records the chosen clue. Reading, navigating and replaying never grant progress. */
final class Stories {
    private final Society city;
    private final Almanac book;
    final StoryMarks marks;
    private final Map<String,NamespacedKey> keys=new HashMap<>();

    Stories(Society city) {
        this.city=city; book=city.book;
        for(var c:Chapter.ALL) keys.put(c.lead(),new NamespacedKey(city,"story_v1_"+c.lead()));
        marks=new StoryMarks(city,this);
    }
    int state(Player p,Chapter c) {
        return p.getPersistentDataContainer().getOrDefault(keys.get(c.lead()),PersistentDataType.INTEGER,0);
    }
    Chapter active(Player p) {
        for(var c:Chapter.ALL) {
            int n=state(p,c);
            if(n>=1 && n<=4) return c;
        }
        return null;
    }
    private boolean known(Chapter c) { return person(c.lead())!=null && person(c.witness())!=null; }
    private Person person(String id) { return city.cast.directory.get(id); }
    Chapter forPerson(Player p,Person x) {
        if(x==null || x.distant()) return null;
        Chapter current=active(p);
        if(current!=null && current.witness().equals(x.id()) && state(p,current)<=2) return current;
        for(var c:Chapter.ALL) if(c.lead().equals(x.id()) && known(c)) return c;
        return null;
    }
    Person objective(Chapter c,int state) { return person(state==1 || state==2?c.witness():c.lead()); }
    LivingEntity seen(Player p,Person x) {
        if(x==null || !city.ready(p)) return null;
        if(x.island()) return city.island==null?null:city.island.tracked(p,x);
        var a=city.actors.get(x.id());
        return a!=null && a.person().equals(x) && city.near(p,a)?a.body():null;
    }
    private record Proof(UUID id,long generation) {}
    private Proof proof(Player p,Person x) {
        var v=seen(p,x);
        return v==null?null:new Proof(v.getUniqueId(),x.island()?0:city.generation(p,v));
    }
    private boolean advance(Player p,Chapter c,int expect,int next,Proof proof) {
        if(state(p,c)!=expect || (expect==0?active(p)!=null:active(p)!=c)) {
            p.sendMessage("这段故事已有新进展。请重新翻开灯河故事。"); return false;
        }
        Person x=objective(c,expect);
        if(proof==null || !proof.equals(proof(p,x))) {
            p.sendMessage("请走近"+x.name()+"，让你们能相互看见。"+book.locate(x)); return false;
        }
        if(!(expect==0 && (next==1 || next==2) || expect>=1 && expect<=4 && next==expect+2)) return false;
        p.getPersistentDataContainer().set(keys.get(c.lead()),PersistentDataType.INTEGER,next);
        marks.leave(p);
        return true;
    }

    void index(Player p) {
        var menu=book.new Page(p);
        Chapter current=active(p);
        for(var c:Chapter.ALL) if(known(c)) {
            int n=state(p,c);
            String label=(n>=5?"忆 ":n==0?"":"◆ ")+person(c.lead()).name()+" · "+c.title();
            menu.add(label,(u,w)->open(u,c));
        }
        if(!marks.hidden(p)) menu.add(marks.exploring(p)?"只标进行中":"显示新故事",(u,w)->{marks.discover(u);index(u);});
        menu.add(marks.hidden(p)?"显示任务标记":"隐藏任务标记",(u,w)->{marks.toggle(u);index(u);});
        menu.add("返回居民簿",(u,w)->book.directory(u,"云津里"));
        String status=current==null?"选一个人听听往事。青色问号指引已接任务，金色叹号提示新故事。":
            "《"+current.title()+"》   去找"+objective(current,state(p,current)).name()+"。";
        menu.show(p,"灯河故事",status+"\n\n双手空着，看向带标记的人，按交换副手键。也可从这里继续。",false);
    }
    void open(Player p,Chapter c) {
        if(!city.ready(p) || c==null || !known(c)) return;
        int n=state(p,c);
        if(n>=5) { finale(p,c,n,false); return; }
        if(n==0) { begin(p,c); return; }
        var x=objective(c,n);
        var proof=proof(p,x);
        if(proof==null) { directions(p,c,n); return; }
        if(n<=2) witness(p,c,n,proof);
        else answer(p,c,n,proof);
    }
    private void begin(Player p,Chapter c) {
        var menu=book.new Page(p);
        menu.add("听下去",(u,w)->question(u,c));
        menu.add("故事目录",(u,w)->index(u));
        draw(menu,p,c,0,Beat.OPENING,true);
    }
    private void question(Player p,Chapter c) {
        var menu=book.new Page(p);
        menu.add(c.first().ask(),(u,w)->response(u,c,1));
        menu.add(c.second().ask(),(u,w)->response(u,c,2));
        menu.add("再看一眼",(u,w)->begin(u,c));
        menu.add("稍后再听",(u,w)->{});
        draw(menu,p,c,0,Beat.QUESTION,true);
    }
    private void response(Player p,Chapter c,int branch) {
        var x=person(c.lead());
        var who=person(c.witness());
        var menu=book.new Page(p);
        var proof=proof(p,x);
        if(active(p)!=null) menu.add("先继续当前故事",(u,w)->index(u));
        else if(proof==null) menu.add("去找"+x.name(),(u,w)->directions(u,c,0));
        else menu.add("答应去找"+who.name(),(u,w)->{
            if(advance(u,c,0,branch,proof)) directions(u,c,branch);
        });
        menu.add("换个回答",(u,w)->question(u,c));
        draw(menu,p,c,branch,Beat.RESPONSE,true);
    }
    private void directions(Player p,Chapter c,int n) {
        var x=objective(c,n);
        var menu=book.new Page(p);
        String status=n==0?"到场后再答应寻访":n<=2?"去听听"+x.name()+"怎么说":"带着线索回去找"+x.name();
        if(Bukkit.getPluginManager().isPluginEnabled("QidengCommons"))
            menu.add("打开任务指引",(u,w)->u.performCommand("qidengcommons:menu story "+c.lead()));
        menu.add("我到身边了",(u,w)->open(u,c));
        menu.add("故事目录",(u,w)->index(u));
        if(n>0) menu.add("暂别这段故事",(u,w)->abandon(u,c,n));
        else menu.add("回到开头",(u,w)->begin(u,c));
        String spot=x.district()+"  ·  "+book.locate(x);
        var d=new Desk(x.island()?3:2).map(x.island(),c.title());
        d.text(10,16,status,Desk.RUST).text(12,16,Desk.clip(spot,275),Desk.INK);
        d.text(15,16,"在附近看向对方，双手空着按交换副手键。",Desk.SEA);
        d.text(17,16,"路签会指向常去的地方，见面后才能继续。",Desk.INK);
        show(menu,p,c,d,status+"\n"+spot+"\n\n看向对方，双手空着按交换副手键。");
    }
    private void abandon(Player p,Chapter c,int n) {
        var menu=book.new Page(p);
        menu.add("确认放下",(u,w)->{
            if(active(u)==c && state(u,c)==n) {
                u.getPersistentDataContainer().remove(keys.get(c.lead())); marks.leave(u);
            }
            index(u);
        });
        menu.add("继续寻访",(u,w)->open(u,c));
        menu.show(p,c.title(),"放下会清除这一章尚未完成的选择。日后可以从头再听。",false);
    }
    private void witness(Player p,Chapter c,int n,Proof proof) {
        var menu=book.new Page(p);
        menu.add("回去告诉"+person(c.lead()).name(),(u,w)->{
            if(advance(u,c,n,n+2,proof)) directions(u,c,n+2);
        });
        menu.add("稍后再来",(u,w)->{});
        draw(menu,p,c,n,Beat.WITNESS,true);
    }
    private void answer(Player p,Chapter c,int n,Proof proof) {
        var menu=book.new Page(p);
        menu.add("一起去看看",(u,w)->{if(advance(u,c,n,n+2,proof)) finale(u,c,n+2,true);});
        menu.add("稍后再来",(u,w)->{});
        draw(menu,p,c,n,Beat.RETURN,true);
    }
    private void finale(Player p,Chapter c,int n,boolean live) {
        var menu=book.new Page(p);
        var door=city.guild();
        if(door!=null) menu.add("还有下文",(u,w)->door.open(u,c.lead()));
        menu.add("回看这一程",(u,w)->memory(u,c,n));
        menu.add("故事目录",(u,w)->index(u));
        menu.add("人物小传",(u,w)->book.page(u,person(c.lead())));
        menu.add("合卷",(u,w)->{});
        draw(menu,p,c,n,Beat.FINALE,live);
    }
    private void memory(Player p,Chapter c,int n) {
        var route=c.choice(n);
        var menu=book.new Page(p);
        menu.add("重温画面",(u,w)->album(u,c,n,0));
        menu.add("再看证词",(u,w)->album(u,c,n,Beat.WITNESS.ordinal()));
        menu.add("再看结局",(u,w)->finale(u,c,n,false));
        menu.add("故事目录",(u,w)->index(u));
        menu.show(p,c.title(),route.memory()+"。\n\n你问   "+route.ask()+"\n\n"+
            person(c.witness()).name()+"   "+route.evidence()+"\n\n"+person(c.lead()).name()+"   "+route.answer(),false);
    }
    private enum Beat { OPENING,QUESTION,RESPONSE,WITNESS,RETURN,FINALE }
    private record Shot(int frame,String action,String title,String line) {}
    private void album(Player p,Chapter c,int n,int index) {
        var order=Beat.values();
        if(n<5 || n!=state(p,c) || index<0 || index>=order.length) return;
        var menu=book.new Page(p);
        if(index<order.length-1) menu.add("下一幕",(u,w)->album(u,c,n,index+1));
        if(index>0) menu.add("上一幕",(u,w)->album(u,c,n,index-1));
        menu.add("回到手记",(u,w)->memory(u,c,n));
        menu.add("合卷",(u,w)->{});
        draw(menu,p,c,n,order[index],false);
    }
    private void draw(Almanac.Page menu,Player p,Chapter c,int n,Beat beat,boolean live) {
        Person x=person(beat==Beat.WITNESS?c.witness():c.lead());
        var route=c.choice(n);
        int branch=(n&1)==1?1:2;
        Shot shot=switch(beat) {
            case OPENING -> new Shot(4,"",c.place(),c.opening());
            case QUESTION -> new Shot(0,c.detail(),"你的回答",c.question());
            case RESPONSE -> new Shot(branch,branch==1?"惊讶抬头":"忍俊不禁","寻访 · "+person(c.witness()).name(),route.response()+c.handoff());
            case WITNESS -> new Shot(6,"","证词 · "+c.title(),route.evidence());
            case RETURN -> new Shot(3,c.gesture(),"再会 · "+x.name(),route.answer());
            case FINALE -> new Shot(5,"","终章 · "+c.title(),c.ending());
        };
        int frame=shot.frame();
        String action=shot.action(),title=shot.title(),line=shot.line();
        int first=0xe510+8*c.index();
        var d=new Desk(4);
        if(beat==Beat.WITNESS) {
            // Each witness has a different panorama for each of the two clues.
            panorama(d,0xe550+4*c.index()+2*(branch-1));
        } else if(frame>=4) {
            int left=first+(frame==4?4:6);
            panorama(d,left);
        } else {
            d.put(0,4,109,Desk.scene(first+frame)).put(0,156,153,Desk.scene(first+(frame==3?7:5)));
            int y=4;
            for(int cp:action.codePoints().toArray()) { d.center(y,134,Character.toString(cp),AMBER); y+=2; }
        }
        caption(menu,p,c,d,x,action,title,line,live);
    }
    private static void panorama(Desk d,int left) {
        d.put(0,4,153,Desk.scene(left)).put(0,156,153,Desk.scene(left+1));
    }
    private void caption(Almanac.Page menu,Player p,Chapter c,Desk d,Person x,String action,String title,String line,boolean live) {
        d.center(14,48,x.name(),CREAM).center(14,244,Desk.clip(title,105),AMBER);
        int y=16;
        for(String part:Desk.split(line,270)) {
            if(y>18) throw new IllegalArgumentException("chapter text");
            d.text(y++,20,part,CREAM);
        }
        show(menu,p,c,d,x.name()+"  ·  "+(action.isEmpty()?title:action)+"\n\n"+line);
        // The existing voice service owns opt-in, live generation, distance, target and one private stream.
        // No speech synthesis at a distance, from an absent actor or on a read-only replay.
        if(!live) return;
        var body=seen(p,x);
        if(body==null || line.length()>96) return;
        if(x.island()) city.island.narrate(p,x,line);
        else city.voice.replyFolk(p,body,city.generation(p,body),x.voice(),line);
    }
    private void show(Almanac.Page menu,Player p,Chapter c,Desk d,String plain) {
        var body=city.faces!=null && city.faces.loaded(p)?d.body():DialogBody.plainMessage(Component.text(plain,CREAM),293);
        menu.show(p,"灯河故事  ·  "+c.title(),List.of(body),false,2);
    }
}
