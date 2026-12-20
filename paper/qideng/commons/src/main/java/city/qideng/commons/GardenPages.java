package city.qideng.commons;

import java.util.function.Consumer;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.TextColor;
import org.bukkit.*;
import org.bukkit.entity.Player;
import city.qideng.ui.Desk;
import static city.qideng.commons.Titles.*;
import static city.qideng.ui.Painted.*;

/** A compact deed and field guide. All text and actions remain native for controllers and clients without art. */
final class GardenPages {
    private final Homesteads h;
    private final Handbook book;
    GardenPages(Homesteads homes) { h=homes;book=h.menu; }
    private static Component text(String s,TextColor ink) { return Component.text(s,ink); }
    private static Component row(Component body,String line,TextColor ink) {
        return body.appendNewline().append(text(line,ink));
    }
    private void button(Handbook.Page page,String caption,TextColor ink,Consumer<Player> action) {
        page.add(caption,ink,p->{if(h.ready(p)) action.accept(p);});
    }
    private void end(Handbook.Page page,Player p,Card c) {
        if(!c.finished()) button(page,c.quiet()?"继续引导":"暂停引导",MIST,u->h.pause(u,!c.quiet()));
        button(page,"行旅手册",MIST,book::home);
    }
    void home(Player p) {
        var c=h.card(p);
        var page=book.new Page(p);
        var site=c.site();
        if(site==null) {
            for(var style:Parcel.Style.values()) {
                page.button(3,style.title,style.hint,style==Parcel.Style.FIELD?JADE:CREAM,139,
                    (u,w)->{ if(h.ready(u)) preview(u,style); });
            }
            button(page,"七步入门",JADE,this::guide);
            if(h.present(p)) button(page,"回云津里",AMBER,h::toTown);
            else button(page,"先逛逛",MIST,this::explore);
            end(page,p,c);
            Component lines=text("樱瓦临花，竹影听风，松舍有暖砖。也可选一方空庭。",CREAM);
            lines=row(lines,"每家备好工具、种子和床。点下面的款式，可以先去样板院。",JADE);
            lines=row(lines,c.quiet()?"引导已暂停。":"从安家到认识居民，按你的步调来。",MIST);
            page.show(p,"家园  ·  初到樱渡里",Material.CHERRY_SAPLING,text("一人一宅     40 × 40     仅自己能改建",AMBER),lines,2,null);
            return;
        }
        String head=site.address()+"    ·    "+site.style().title;
        String title=c.finished()?"家园  ·  院里灯火":"家园  ·  安家 "+c.count()+" / 7";
        Component detail=text((c.quiet() && !c.finished()?"已暂停   ":"")+FirstDay.title(c.next()),AMBER);
        detail=row(detail,h.tutorial.detail(p,c),CREAM);
        var where=h.tutorial.where(c);
        if(!where.isEmpty()) detail=row(detail,where,JADE);
        detail=row(detail,"快捷命令    /回家 到门廊    /回城 到驿站",MIST);
        button(page,"回家",AMBER,h::travel);
        button(page,"回云津里",JADE,h::toTown);
        button(page,"查看地契",CREAM,this::deed);
        button(page,c.finished()?"复习七步":"七步入门",CREAM,this::guide);
        if(c.has(TOWN) || c.next()==BOARD) button(page,"翻开委托",AMBER,this::jobs);
        button(page,"接下来去哪儿",JADE,this::explore);
        end(page,p,c);
        page.show(p,title,Material.LANTERN,text(head,JADE),detail,2,null);
    }
    private void preview(Player p,Parcel.Style style) {
        if(h.card(p).site()!=null) { home(p);return; }
        var page=book.new Page(p);
        // First focus is reversible. Repeating the confirm key may take a tour, never issue a title.
        button(page,"实地看房",JADE,u->h.tour(u,style));
        button(page,"确认入住并前往",AMBER,u->h.issue(u,style));
        button(page,"换个款式",CREAM,this::home);
        if(h.present(p)) button(page,"回云津里",JADE,h::toTown);
        Material icon=switch(style) {
            case SAKURA -> Material.CHERRY_LOG;
            case BAMBOO -> Material.BAMBOO_MOSAIC;
            case PINE -> Material.SPRUCE_LOG;
            default -> Material.GRASS_BLOCK;
        };
        var lines=text("有一小片菜畦，门口有私人木桶和工作台。院内可以全部重建。",CREAM);
        lines=row(lines,"街巷可散步，别人的院子只可参观。建在地上的东西路人也看得见。",JADE);
        lines=row(lines,"看房不占地。确定入住后不换地，原地等 3 秒到门廊。",AMBER);
        page.show(p,"入住  ·  "+style.title,icon,text(style.hint,JADE),lines,2,null);
    }
    private void deed(Player p) {
        var d=h.card(p).site();
        if(d==null) { home(p);return; }
        var page=book.new Page(p);
        var body=text("院内   X "+(d.x()+Parcel.LOW)+" 至 "+(d.x()+Parcel.HIGH)
            +"    Z "+(d.z()+Parcel.LOW)+" 至 "+(d.z()+Parcel.HIGH),CREAM);
        body=row(body,"地面 Y 64，向下可挖到 Y 48。沿院墙走一圈就能认清边界。",CREAM);
        body=row(body,"门廊   "+d.x()+"  65  "+(d.z()+Parcel.DOOR)+"    左木桶，右工作台",JADE);
        body=row(body,"木桶只补给一次。院内地上建筑对外可见，容器只有主人能开。",MIST);
        button(page,"回家",AMBER,h::travel);
        button(page,"返回家园",CREAM,this::home);
        page.show(p,"樱渡里  ·  地契",Material.MAP,text(d.address()+"    /    "+d.style().title,AMBER),body,2,null);
    }
    void guide(Player p) {
        var c=h.card(p);var page=book.new Page(p);
        Component body=Component.empty();
        boolean early=c.site()==null && h.tutorial.met(p);
        boolean first=c.site()==null && !early;
        int[] steps={HELLO,OWNER,OPEN,LIGHT,PLANT,TOWN,BOARD};
        int next=first?HELLO:c.next();
        for(int i=0;i<steps.length;i++) {
            int mark=steps[i];
            boolean done=c.has(mark) || early && mark==HELLO;
            body=row(body,(done?"已学  ":next==mark?"此刻  ":"待学  ")+(i+1)+"    "+FirstDay.title(mark),
                done?JADE:next==mark?AMBER:MIST);
        }
        String now;
        if(first && p.getWorld()==h.plugin.world) {
            var meet=h.plugin.trail.resolve(p,h.tutorial.greeterId(p));
            String who=meet==null?"街坊":meet.district().name();
            now="沿金色光点去找"+who+"，右键或说「你好」。遇见其他街坊也能打招呼。";
        } else if(first) now="回云津里和街坊打声招呼，也可以先选个院子。";
        else if(early) now="已经认识了"+h.tutorial.neighbor(p)+"。选一座小屋，或留一方空庭自己盖。";
        else if(c.finished())now="回到灯河，可以去公会、与伙伴同行，或听一段街坊的故事。";
        else now=h.tutorial.detail(p,c);
        body=row(body,now,CREAM);
        if(first || c.next()==HELLO){
            if(p.getWorld()==h.plugin.world)button(page,"带我找街坊",JADE,u->h.plugin.trail.seek(u,h.tutorial.greeterId(u)));
            else button(page,"回云津里",AMBER,h::toTown);
        }
        if(c.next()==TOWN)button(page,"回云津里",AMBER,h::toTown);
        if(c.finished()){
            if(Commons.guild())button(page,"找公会文书",JADE,u->h.plugin.trail.seek(u,"alia"));
            if(Bukkit.getPluginManager().isPluginEnabled("QidengSociety"))
                button(page,"灯河故事",AMBER,u->u.performCommand("qidengsociety:folk stories"));
            if(Bukkit.getPluginManager().isPluginEnabled("QidengAgents") && p.hasPermission("qideng.agents.partner"))
                button(page,"我的伙伴",JADE,u->u.performCommand("qidengagents:partner travel"));
        }
        button(page,c.site()==null?"选院子":"返回家园",AMBER,this::home);
        if(c.site()!=null) button(page,"回家",JADE,h::travel);
        if(c.has(TOWN)) button(page,"翻开委托",JADE,this::jobs);
        button(page,"常见问题",CREAM,this::help);
        end(page,p,c);
        if(page.art(p)){
            int learned=c.count()+(early?1:0);
            var guide=new Desk(2,17);
            String heading=c.finished()?"在樱渡里安了家":FirstDay.title(next);
            guide.center(5,54,"灯河三镇",Desk.INK).center(5,155,"樱渡里",Desk.INK)
                .center(5,256,"冒险公会",Desk.INK);
            guide.center(8,156,(c.quiet()?"已暂停   ":"")+heading+"     "+learned+" / 7",Desk.RUST);
            var lines=Desk.split(now,264);
            for(int i=0;i<Math.min(3,lines.size());i++)guide.text(i+10,24,lines.get(i),Desk.INK);
            String[] shortNames={"问好","选家","取物","点灯","播种","回城","公会"};
            for(int i=0;i<steps.length;i++){
                boolean done=c.has(steps[i]) || early && steps[i]==HELLO;
                boolean active=steps[i]==next;
                guide.center(14,36+i*40,(done?"✓ ":active?"› ":"")+shortNames[i],
                        done?Desk.SEA:active?Desk.RUST:Desk.INK);
            }
            page.painted(p,"樱渡里  ·  七步入门",guide,2);
            return;
        }
        page.show(p,"樱渡里  ·  七步入门",Material.WRITABLE_BOOK,
            text(c.finished()?"七步走完了。随时可以回来看看。":c.quiet()?"引导已暂停，进度保留。":"已学 "+(c.count()+(early?1:0))+" / 7    先做哪件都算",AMBER),body,2,null);
    }
    private void help(Player p) {
        var page=book.new Page(p);
        var body=text("找不到手册？双手空着按交换副手键，或输入 /家园。",CREAM);
        body=row(body,"用 /回家 回宅地，移动可取消。去以前存的地点用 /home 名称。",AMBER);
        body=row(body,"没有火把？木炭和木棍可以再做。门廊工作台不会被拆走。",JADE);
        body=row(body,"没种子了？收成熟小麦或找草。用锄头在水边开田，也可以种胡萝卜。",CREAM);
        body=row(body,"交谈没回应？走近居民，看着他问好。不要加全服喊话的感叹号。",JADE);
        button(page,"七步入门",JADE,this::guide);
        button(page,"返回家园",AMBER,this::home);
        page.show(p,"家园  ·  常见问题",Material.WHEAT,text("进度会随实际操作保存，断线可继续。",AMBER),body,2,null);
    }
    private void jobs(Player p) {
        if(!h.plugin.world.hasMetadata("qideng-guild")) { p.sendMessage("公会委托正在整理，稍后再来。");return; }
        if(p.getWorld()!=h.plugin.world) { p.sendMessage("先回云津里，再翻开公会委托。");home(p);return; }
        p.performCommand("qidengguild:qdguild jobs");
    }
    private void explore(Player p) {
        var page=book.new Page(p);
        if(Bukkit.getPluginManager().isPluginEnabled("QidengSociety"))
            button(page,"认识居民",JADE,u->u.performCommand("qidengsociety:folk"));
        if(Bukkit.getPluginManager().isPluginEnabled("QidengAgents"))
            button(page,"我的伙伴",JADE,u->u.performCommand("qidengagents:partner"));
        if(h.plugin.world.hasMetadata("qideng-guild")) button(page,"翻开委托",AMBER,this::jobs);
        if(h.plugin.world.hasMetadata("qideng-tide"))
            button(page,"世界任务",AMBER,u->u.performCommand("qidengguild:qdguild events"));
        if(h.plugin.world.hasMetadata("qideng-studio"))
            button(page,"留影手账",CREAM,u->u.performCommand("qidengguild:qdguild album"));
        button(page,"任务指引",CREAM,u->book.open(u,new String[]{"journey"}));
        button(page,"回云津里",JADE,h::toTown);
        button(page,"返回家园",MIST,this::home);
        var lines=text("喜欢热闹，回云津里找居民说说话，或请伙伴照料菜畦。",CREAM);
        lines=row(lines,"喜欢探索，到西街看公会委托。世界任务由大伙一起完成。",JADE);
        lines=row(lines,"双手空着按交换副手键翻手册。回家可用 /回家。",MIST);
        page.show(p,"接下来去哪儿",Material.COMPASS,text("委托自己选，伙伴随你同行。",AMBER),lines,2,null);
    }
}
