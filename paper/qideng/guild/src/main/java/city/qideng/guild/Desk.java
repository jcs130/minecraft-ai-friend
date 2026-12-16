package city.qideng.guild;

import static city.qideng.guild.Ledger.*;
import static city.qideng.guild.Expeditions.*;
import static net.kyori.adventure.text.Component.text;
import static net.kyori.adventure.text.format.NamedTextColor.*;
import io.papermc.paper.dialog.Dialog;
import io.papermc.paper.registry.data.dialog.input.*;
import java.util.function.BiConsumer;
import io.papermc.paper.registry.data.dialog.ActionButton;
import io.papermc.paper.registry.data.dialog.DialogBase;
import io.papermc.paper.registry.data.dialog.action.DialogAction;
import io.papermc.paper.registry.data.dialog.body.DialogBody;
import io.papermc.paper.registry.data.dialog.type.DialogType;
import java.time.Duration;
import java.util.*;
import java.util.function.Consumer;
import city.qideng.ui.Glaze;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.event.ClickCallback;
import net.kyori.adventure.text.format.TextColor;
import org.bukkit.*;
import org.bukkit.entity.Player;
import org.bukkit.inventory.ItemStack;

/** All confirmations are short-lived, bound to one viewer, and revalidated at execution. */
final class Desk {
    final Guild g;
    final Map<UUID,UUID> windows=new HashMap<>();
    static final TextColor IVORY=TextColor.color(0xfff4de), GOLDEN=TextColor.color(0xffdc91), TEAL=TextColor.color(0x9ef1de),
        MUTED=TextColor.color(0xbcd3df), ROSE=TextColor.color(0xffc5b1);
    Desk(Guild g) { this.g=g; }
    void close(UUID id) { windows.remove(id); }
    void action(Player p,Runnable task) {
        if(!g.allowed(p)) return;
        try {
            if(g.checked.add(p.getUniqueId())) g.vault.enter(p);
            task.run();
        } catch(Refused e) {
            p.sendMessage(text(e.getMessage(),GOLD));
        } catch(RuntimeException e) {
            g.getLogger().log(java.util.logging.Level.SEVERE,"Guild action unavailable",e);
            p.sendMessage("公会这次没能办完。请稍后核对会籍和个人箱。");
        }
    }
    final class Panel {
        final Player viewer;
        final UUID id,nonce=UUID.randomUUID();
        final List<ActionButton> buttons=new ArrayList<>();
        final List<Component> lines=new ArrayList<>();
        final List<DialogInput> inputs=new ArrayList<>();
        final List<String> fields=new ArrayList<>();
        ItemStack icon;
        Component banner,badge;
        String heading,detail;
        Panel(Player p) { viewer=p; id=p.getUniqueId(); windows.put(id,nonce); }
        Panel key(String label,Consumer<Player> click) { return key(label,null,IVORY,click); }
        Panel key(String label,String hint,TextColor ink,Consumer<Player> click) {
            return submit(label,hint,ink,(p,values)->click.accept(p));
        }
        Panel field(String key,String hint,String initial,int limit,boolean paragraph) {
            fields.add(key);
            inputs.add(DialogInput.text(key,284,text(hint,TEAL),true,initial,limit,paragraph?
                TextDialogInput.MultilineOptions.create(12,62):null));
            return this;
        }
        Panel submit(String label,String hint,TextColor ink,BiConsumer<Player,Map<String,String>> click) {
            var act=DialogAction.customClick((response,audience)->{
                if(!(audience instanceof Player p) || viewer!=p || !id.equals(p.getUniqueId()) || !g.isEnabled()) return;
                var values=new HashMap<String,String>();
                for(String key:fields) values.put(key,response.getText(key));
                Bukkit.getScheduler().runTask(g,()->{
                    if(windows.remove(id,nonce)) action(p,()->click.accept(p,values));
                });
            },ClickCallback.Options.builder().uses(1).lifetime(Duration.ofSeconds(100)).build());
            buttons.add(ActionButton.create(text(label,ink),hint==null?null:text(hint,IVORY),144,act));
            return this;
        }
        Panel line(String s) { return line(s,IVORY); }
        Panel line(String s,TextColor color) {
            lines.add(text(s,color)); return this;
        }
        Panel panorama(int index) {
            if(!g.society.guildArt(viewer)) return this;
            int start=0xe600+3*index+(index<2?0:1);
            String header=Character.toString(start)+"\ue606"+Character.toString(start+1)+"\ue606"+Character.toString(start+2);
            // Native 9px baselines reserve the full 96px banner. Controls stay in Paper's focus order.
            var strip=Component.empty().append(Component.text(header)
                .font(net.kyori.adventure.key.Key.key("qideng:stations"))
                .shadowColor(net.kyori.adventure.text.format.ShadowColor.none()))
                .append(Component.text("\n ".repeat(10)));
            lines.add(strip);
            banner=strip;
            return this;
        }
        Panel badge(Material mat,String title,String detail) {
            return badge(new ItemStack(mat),title,detail);
        }
        Panel badge(ItemStack stack,String title,String detail) {
            var token=text(title,GOLDEN).appendNewline().append(text(detail,TEAL));
            icon=stack;
            this.heading=title; this.detail=detail; badge=token;
            lines.add(token);
            return this;
        }
        void compact(String title) {
            boolean fit=buttons.stream().allMatch(b->b.label() instanceof net.kyori.adventure.text.TextComponent t
                && city.qideng.ui.Desk.width(t.content())<=89);
            if(fit) buttons.replaceAll(b->ActionButton.create(b.label(),b.tooltip(),98,b.action()));
            open(title,fit?3:2);
        }
        Panel back() { return key("返回公会",null,MUTED,Desk.this::home); }
        void open(String title) { open(title,2); }
        void open(String title,int columns) {
            // A single focusable region for all the static content. D-pad reaches actions in two presses.
            var summary=Component.join(net.kyori.adventure.text.JoinConfiguration.separator(Component.text("\n\n")),lines);
            var textBody=DialogBody.plainMessage(summary,icon==null?302:248);
            DialogBody body=icon==null?textBody:DialogBody.item(icon,textBody,false,false,32,32);
            if(g.society.guildArt(viewer)) {
                var entries=new ArrayList<>(lines);
                if(banner!=null) entries.remove(banner);
                String cap=title.startsWith("冒险者公会")?"西街来访簿":title;
                if(heading!=null && city.qideng.ui.Desk.width(heading)<=201) {
                    int at=entries.indexOf(badge);
                    if(at>=0) {
                        cap=heading;
                        if(detail.isBlank()) entries.remove(at);
                        else entries.set(at,text(detail,TEAL));
                    }
                }
                var card=Glaze.body(Glaze.theme(title),cap,entries);
                if(card!=null) {
                    Component sheet=banner==null?card:Component.empty().append(banner).appendNewline().append(card);
                    body=DialogBody.plainMessage(sheet,320);
                }
            }
            var base=DialogBase.builder(text(title,GOLDEN)).pause(false).canCloseWithEscape(true).body(List.of(body)).inputs(inputs).build();
            viewer.showDialog(Dialog.create(f->f.empty().base(base).type(DialogType.multiAction(buttons,null,columns))));
        }
    }
    Ledger.Page data(Player p) { return g.db.page(p.getUniqueId()); }
    void home(Player p) {
        var b=new Panel(p);
        var u=data(p);
        b.panorama(0);
        if(g.society.guildArt(p)) {
            b.line("阿莉娅   ·   "+Charter.grade(u.grade)+"   声望 "+u.fame+"   |   西街 "+Guild.xyz(HALL),GOLDEN);
        } else {
            b.badge(Material.GOLD_NUGGET,"阿莉娅  ·  "+Charter.grade(u.grade)+"     声望 "+u.fame,
                "公会西街  "+Guild.xyz(HALL)+"   |   远征 "+u.clears);
            b.line(g.charter.next(u),MUTED);
        }
        var run=g.runs.of(p);
        if(run!=null) b.key("回到队伍",run.title(),TEAL,this::trial);
        b.line(g.market.brief(g.db.town()),TEAL);
        g.arcs.buttons(b,p,"alia");
        b.key("街坊来信 · "+u.active.size(),q->g.arcs.index(q,0)).key("交易板 · 买卖",q->g.market.board(q,0,0))
            .key("灯河晨报",g.market::paper).key(u.field==null?"公会委托":g.jobs.step(u.field)==null?"公会委托 · 复命":"公会委托 · 在办",g.jobs.notices::index);
        b.key("远征图册",q->index(q,0)).key("试炼塔",this::trial)
            .key("个人箱 · "+u.pocket.size(),q->pocket(q,0)).key("旅程印记",this::diary);
        if(!g.hall(p)) {
            if(g.station(p) || g.playing(p) && g.atlas.at(p.getLocation())!=null)
                b.key("回公会",q->g.car(q,null));
            else if(g.playing(p)) b.key("指向公会","先去西街，厅内可搭乘驿车。",GOLDEN,q->g.guide(q,"alia"));
            else b.line("公会在主世界，回城后再搭驿车。",MUTED);
        }
        if(g.waterfront!=null) b.key("世界任务",g.waterfront::home);
        if(g.gallery!=null) b.key("我的相册",g.gallery::album).key("艺术长廊",q->g.gallery.wing(q,0));
        g.lanterns.home(b,u);
        b.key("行旅手册",q->q.performCommand("qidengcommons:menu"));
        b.compact("冒险者公会  ·  千灯纪");
    }
    void diary(Player p) {
        var b=new Panel(p);
        var u=data(p);
        b.badge(Material.WRITABLE_BOOK,"会籍 · "+Charter.grade(u.grade),g.charter.next(u));
        b.line("交付 "+u.deliveries+"   登塔 "+u.towerHigh+"   登顶 "+u.summits+"   协作 "+u.teams,TEAL);
        String cert=String.join(" · ",u.certificates.stream().map(Charter.PROOFS::get).filter(Objects::nonNull).toList());
        if(!cert.isEmpty()) b.line(cert);
        for(String msg:u.diary.stream().limit(6).toList()) b.line("◇ "+msg,MUTED);
        b.key("个人箱",q->pocket(q,0)).back().open("行旅簿  /  近况");
    }
    void index(Player p,int page) {
        var list=g.routes.sites();
        var b=new Panel(p);
        b.badge(Material.FILLED_MAP,"远征图册   "+(page+1)+" / 2","在公会与各处驿站乘车，到场再选难度。");
        for(var s:list.subList(8*page,Math.min(list.size(),8*page+8))) {
            boolean known=data(p).marks.containsKey(s.id()+"/"+s.rooms().size());
            b.key((known?"◆ ":"◇ ")+s.shortName(),s.name()+" · "+Guild.xyz(s.gate()),known?TEAL:IVORY,q->site(q,s,0,0));
        }
        b.key(page==0?"下一页":"上一页",q->index(q,1-page)).back().open("千灯纪  /  远征图册");
    }
    void trial(Player p) {
        var r=g.runs.of(p);
        if(r==null) { site(p,g.routes.find("trial"),0,0); return; }
        var b=new Panel(p);
        b.badge(r.site.icon(),r.title(),r.status());
        b.line(String.join(" · ",r.players().stream().map(Player::getName).toList()));
        if(r.phase!=Runs.Phase.MUSTER) b.line(r.room().tip(),MUTED);
        if(p.getUniqueId().equals(r.lead())) {
            if(r.phase==Runs.Phase.MUSTER) b.key("确认出发",q->g.runs.launch(q,r));
            if(r.phase==Runs.Phase.PASSAGE || r.phase==Runs.Phase.REST) b.key("继续前行",q->g.runs.advance(q,r));
        }
        if(r.phase==Runs.Phase.REST) g.lanterns.invite(b,data(p),"qiyue");
        b.key("个人箱",q->pocket(q,0)).key("队伍近况",this::trial);
        b.key("离开本次",null,ROSE,q->{
            var ask=new Panel(q);
            ask.line("已结算的奖励保留。离队后不能中途归队。");
            ask.key("确认离队",m->{ if(g.runs.of(m)==r) g.runs.leave(m); }).key("留下",this::trial).open("收队");
        });
        b.back().open(r.phase==Runs.Phase.REST?"第七层  /  灯火驿站":"同行  /  "+r.site.shortName());
    }
    void rendezvous(Player p,Site s) {
        var b=new Panel(p);
        b.badge(s.icon(),s.shortName()+" · 旧入口","从地面集合点报名，才能进入本场挑战。");
        b.line("第一关 · "+s.rooms().getFirst().name()+"   共 "+s.rooms().size()+" 室",TEAL);
        b.key("回地面集合点",q->g.car(q,s)).key("留在这里",q->{}).open(s.shortName()+"  /  副本入口");
    }
    void site(Player p,Site s,int diff,int start) {
        if(g.runs.of(p)!=null) { trial(p); return; }
        var b=new Panel(p);
        var r=g.runs.at(s);
        boolean at=g.near(p,s.gate(),s.tower()?14:8);
        if(s.tower()) b.panorama(1);
        if(s.tower() && g.society.guildArt(p)) {
            b.line("祁岳   ·   试炼塔 15 层    七层歇脚    十、十五层首领",GOLDEN);
            if(!at) b.line("集合  "+Guild.xyz(s.gate()),TEAL);
        } else {
            b.badge(s.icon(),s.name()+"  ·  "+s.rooms().size()+(s.tower()?" 层":" 室"),"集合  "+Guild.xyz(s.gate()));
            b.line(s.tower()?"祁岳    前六层走完可从驿站接续。十层、十五层有首领。":
                "首捷秘宝  ·  "+s.relic()+"    "+s.rooms().getFirst().tip(),IVORY);
        }
        if(at) g.lanterns.gate(b,data(p),s.id());
        if(r!=null) b.line(r.title()+"  "+r.status(),TEAL);
        if(!at) {
            b.key("乘驿车前往",q->g.car(q,s));
            b.key("指引方向",q->{ if(s.tower()) g.guide(q,"qiyue"); else g.bearing(q,s.shortName(),s.gate()); });
        } else if(r!=null) {
            if(r.phase==Runs.Phase.MUSTER) b.key("加入队伍",q->g.runs.add(q,r));
            b.key("刷新队伍",q->site(q,s,diff,start));
        } else {
            b.line("本次  ·  "+Runs.MODES[diff]+"   从"+s.rooms().get(start).name()+"出发",TEAL);
            for(int d=0;d<3;d++) {
                int mode=d;
                b.key((d==diff?"◆ ":"")+Runs.MODES[d],null,d==diff?GOLDEN:IVORY,q->site(q,s,mode,start));
            }
            if(s.tower() && data(p).towerHigh>=6)
                b.key(start==0?"改从驿站":"改从一层",q->site(q,s,diff,start==0?6:0));
            b.key("独自出发",null,TEAL,q->g.runs.create(q,s,diff,start,false));
            b.key("发起组队",q->{ g.runs.create(q,s,diff,start,true); trial(q); });
        }
        if(s.tower()) { g.lanterns.invite(b,data(p),"qiyue"); g.arcs.buttons(b,p,"qiyue"); b.key("祁岳的研修簿",g.jobs.skills::page); }
        var story=data(p).serialStory;
        if(!at && !story.done() && g.lanterns.book.beat(story).kind()==Serial.Kind.GATE && story.visit().site().equals(s.id()))
            b.key("归灯 · 查看旧图",g.lanterns::open);
        b.key("远征图册",q->index(q,g.routes.sites().indexOf(s)/8)).back().open("集合  /  "+s.shortName());
    }
    void pocket(Player p,int index) {
        var b=new Panel(p);
        var items=new ArrayList<>(data(p).pocket.entrySet());
        int start=Math.max(0,Math.min((Math.max(0,items.size()-1)/6)*6,index));
        b.badge(Material.ENDER_CHEST,items.isEmpty()?"公会个人箱 · 暂无待领物品":
            "公会个人箱 · 第 "+(start/6+1)+" 页，共 "+((items.size()+5)/6)+" 页",
            items.isEmpty()?"完成远征后，可以来这里领取奖励。":"点物品领取，每次最多一组。");
        for(var e:items.subList(start,Math.min(start+6,items.size()))) {
            String kind=e.getKey();
            var field=data(p).field;
            boolean goal=field!=null && (field.job.equals("companion_trial") && field.stage==1 ||
                field.job.equals("treasure_keeper") && field.stage==0);
            boolean trial=data(p).towerSupplies.containsKey(kind);
            b.key((goal && trial?"✦ ":"")+g.vault.label(kind)+" ×"+e.getValue(),trial?"领取试炼物资到背包":"领取到背包",TEAL,q->{
                int n=g.vault.claim(q,kind);
                if(goal && trial) g.jobs.changed(q);
                q.sendMessage("已领取 "+g.vault.label(kind)+" ×"+n+"。");
                pocket(q,start);
            });
        }
        if(start>0) b.key("上一页",q->pocket(q,start-6));
        if(start+6<items.size()) b.key("下一页",q->pocket(q,start+6));
        if(g.runs.of(p)!=null) b.key("队伍近况",this::trial);
        b.back().open("千灯纪  /  个人箱");
    }
}
