package city.qideng.commons;

import city.qideng.ui.Desk;
import city.qideng.commons.Messenger.Contact;
import city.qideng.commons.Penbook.*;
import java.util.*;
import java.util.function.Consumer;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.event.ClickEvent;
import net.kyori.adventure.text.format.TextColor;
import net.kyori.adventure.text.object.ObjectContents;
import org.bukkit.Material;
import org.bukkit.entity.Player;
import static city.qideng.ui.Painted.*;

/** A pointer and a focus path into the same conversation. No virtual inventory or intercepted keystrokes. */
final class ChatDesk {
    private static final List<String> TABS=List.of("消息","居民","旅人");
    private static final TextColor RED=TextColor.color(0xffaaa0);
    private final Messenger mail;
    private final Handbook book;
    ChatDesk(Messenger mail) { this.mail=mail; this.book=mail.book; }

    private static boolean illustrated(Contact c){
        return !c.human()&&c.card().companion()&&c.card().portrait()>=0&&c.card().portrait()<8;
    }
    private static Component portrait(Contact c) {
        if(c.human()) return Component.object(ObjectContents.playerHead().id(c.player().id()).name(c.name()).hat(true).build());
        if(illustrated(c))return Component.text(Character.toString(0xe0e0+c.card().portrait()))
            .font(net.kyori.adventure.key.Key.key("qideng:companion"))
            .shadowColor(net.kyori.adventure.text.format.ShadowColor.none());
        int id=c.card().face();
        return Desk.art(id>=0?0xe430+id:0xe420+Math.clamp(c.card().outfit(),0,5));
    }
    private void tap(Player u,Contact c,Player peer,int tab) {
        if(c.human() && c.available() && mail.friends.visible(u,c.player().id())!=peer) {
            u.sendMessage("这位旅人已离开，请刷新列表。"); return;
        }
        if(!c.human() && !mail.current(u,c)) { u.sendMessage("这位联系人的状态有变化，请重新打开。"); return; }
        show(u,tab,c.id(),0,"");
    }
    private Player peer(Player p,Contact c) { return c!=null && c.human()?mail.friends.visible(p,c.player().id()):null; }

    /** Native avatar/name list used by the controller and clients without the pack. */
    void select(Player p,int tab,int index) {
        var list=mail.list(p,tab);
        var page=book.new Page(p);
        int start=Math.clamp(index,0,Math.max(0,(list.size()-1)/8*8));
        for(int i=0;i<3;i++) {
            int n=i;
            page.key(2,(tab==i?"◆ ":"")+TABS.get(i),"切换联系人分组",u->select(u,n,0));
        }
        for(var c:list.subList(start,Math.min(list.size(),start+8))) {
            Player other=peer(p,c);
            String unread=mail.logs.unread(p.getUniqueId(),c.id())>0?"● ":"";
            String label=unread+c.name()+" · "+c.badge();
            page.key(0,Desk.clip(label,92),label,u->tap(u,c,other,tab));
        }
        if(start>0) page.key(1,"上一页","上八位联系人",u->select(u,tab,start-8));
        if(start+8<list.size()) page.key(1,"下一页","下八位联系人",u->select(u,tab,start+8));
        page.key(2,"好友管理","查看申请、移除旅人",book::playerBook);
        page.key(3,"个人伙伴","认识伙伴、召回或暂停随行",u->u.performCommand("partner"));
        page.key(4,"手册","返回行旅手册",book::home);
        var quiet=mail.pens.get(p.getUniqueId(),Penbook.QUIET);
        page.key(5,quiet==null?"全部免打扰":"恢复邀约","设置所有居民及伙伴的主动邀约",u->mail.quiet(u,quiet));
        page.show(p,"联系人  ·  "+TABS.get(tab)+"    "+(start/8+1)+" / "+Math.max(1,(list.size()+7)/8),
            Material.NAME_TAG,Component.text("选择姓名，直接打开会话",JADE),
            Component.text(list.isEmpty()?"这里还没有联系人。可以先认识一位居民。":
                "玩家需双方同意才成为好友。居民和伙伴加友后可以主动来信。",MIST),3,null);
    }
    private void tabs(Desk d,Handbook.Page page,int tab) {
        for(int i=0;i<3;i++) {
            int n=i;
            var action=page.click(TABS.get(i),u->show(u,n,null,0,""));
            d.hit(1,5+i*33,31,action,"查看"+TABS.get(i))
                .link(1,11+i*33,TABS.get(i),tab==i?AMBER:MIST,action,"查看"+TABS.get(i));
        }
    }
    private void contacts(Player p,Desk d,Handbook.Page page,List<Contact> list,int index,int tab) {
        tabs(d,page,tab);
        int start=index/5*5;
        for(int i=start;i<Math.min(start+5,list.size());i++) {
            var c=list.get(i);
            Player other=peer(p,c);
            int y=3+(i-start)*3;
            var click=page.click(c.name(),u->tap(u,c,other,tab));
            String tip=c.name()+"  ·  "+c.badge()+"  打开会话";
            int unread=mail.logs.unread(p.getUniqueId(),c.id());
            if(i==index) d.put(y,5,99,Desk.link(Desk.art(0xe408),click,tip));
            for(int n=0;n<3;n++) d.hit(y+n,5,98,click,tip);
            d.put(y+(c.human()||illustrated(c)?1:0),c.human()?15:10,c.human()?9:c.card().companion()?17:15,Desk.link(portrait(c),click,tip));
            d.link(y,31,Desk.clip(c.name(),57),unread>0?AMBER:CREAM,click,tip);
            if(unread>0) d.link(y,88,"●",AMBER,click,tip);
            d.link(y+1,31,Desk.clip(c.badge(),62),c.offered()?AMBER:i==index?JADE:Desk.DIM,click,tip);
        }
        if(list.isEmpty()) d.text(4,14,"暂无联系人",Desk.DIM);
        int pages=Math.max(1,(list.size()+4)/5);
        String number=(start/5+1)+"/"+pages;
        d.center(18,54,number,MIST);
        if(start>0) d.link(18,10,"上页",JADE,page.click("上页",u->show(u,tab,list.get(start-5).id(),0,"")),"上一页联系人");
        if(start+5<list.size()) d.link(18,79,"下页",JADE,page.click("下页",u->show(u,tab,list.get(start+5).id(),0,"")),"下一页联系人");
    }
    private static String helper(Contact c) {
        if(c==null) return "点左边的居民或旅人头像，\n就能打开两个人的聊天。\n\n也可以找你的同行伙伴。";
        if(c.human()) return c.available()?"还没聊过。打个招呼吧。\n\n只在你本次在线时保留记录。":"这位旅人不在线。";
        if(!c.available()) return "伙伴暂时不在身边。\n请在伙伴手册恢复随行，\n让对方能看到你。";
        if(!c.friend()) return "认识一下"+c.name()+"吧。\n\n加为好友后可以随时写信，\n也会偶尔收到同行邀请。\n你可以随时开启免打扰。";
        if(c.offered()) return c.link().active()?"我们约好了。点下方的\n同行进度，查看下一步。":"有一封同行邀请等你答复。";
        return "今天想聊点什么？\n\n问问近况，或点快捷回复\n邀请好友一起出发。";
    }
    private void feed(Desk d,Contact c,ChatLog.History h) {
        if(h.page().isEmpty()) {
            int row=5;
            for(var s:helper(c).split("\n")) { d.text(row,120,s,MIST); row+=2; }
            return;
        }
        int row=3;
        for(var b:h.page()) {
            int n=b.rows().size(),left=b.mine()?136:111;
            String who=b.mine()?"我":Desk.clip(c.name(),91);
            String meta=who+"   "+b.time();
            d.text(row++,b.mine()?296-Desk.width(meta):115,meta,b.mine()?JADE:Desk.DIM);
            d.put(row,left,166,Desk.art(0xe410+2*(n-1)+(b.mine()?1:0)));
            for(String line:b.rows()) d.text(row++,left+7,line,CREAM);
            row++;
        }
    }
    private Component plain(Contact c,ChatLog.History h) {
        if(h.page().isEmpty()) return Component.text(helper(c),MIST);
        Component out=Component.empty();
        for(var b:h.page()) out=out.append(Component.text((b.mine()?"我":c.name())+"  "+b.time()+"   ",b.mine()?JADE:AMBER))
            .append(Component.text(String.join("",b.rows()),CREAM)).appendNewline();
        return out;
    }
    private static String sendLabel(Contact c) { return (c.human()?"只发给 ":"写给 ")+c.name(); }
    void show(Player p,int tab,String id,int offset,String draft) {
        var list=mail.list(p,tab);
        if(tab==0 && list.isEmpty() && id==null) { show(p,1,null,0,""); return; }
        int index=0;
        if(id!=null) {
            while(index<list.size() && !list.get(index).id().equals(id)) index++;
            if(index==list.size()) { p.sendMessage("这位联系人已不在列表中。"); return; }
        }
        var c=list.isEmpty()?null:list.get(index);
        Player other=peer(p,c);
        var page=book.new Page(p);
        boolean art=page.art(p);
        String key=c==null?"":c.id();
        boolean can=c!=null && c.available() && (c.human() || c.friend());
        var history=mail.logs.page(p.getUniqueId(),key,offset,offset==0 && id!=null);
        String heading=c==null?"灯河驿信":c.name()+"   "+(c.human()?c.badge():c.card().job());
        String title="聊天  ·  "+(can?sendLabel(c):c==null?"灯河驿信":c.name());
        String act=c==null?"联系人":!c.human() && !c.friend()?"加好友":c.human() &&
            c.player().kind()==Friends.Kind.INCOMING?"申请":"名片";
        Consumer<Player> profile=u->{
            if(c==null) select(u,1,0);
            else if(c.human()) book.profile(u,c.player(),other,0);
            else if(!c.friend() && c.available()) mail.add(u,c);
            else manage(u,c);
        };
        if(art) {
            var d=new Desk(1);
            contacts(p,d,page,list,index,tab);
            d.text(1,112,Desk.clip(heading,142),CREAM);
            d.link(1,268,act,AMBER,page.click(act,profile),"查看"+act);
            feed(d,c,history);
            if(c!=null && c.offered()) d.link(18,113,c.link().active()?"同行进度":"看邀约",AMBER,
                page.click("邀约",u->trip(u,c)),"查看同行地点和步骤");
            else if(c!=null) d.text(18,113,c.friend() && !c.human()?"同行 "+c.link().trips()+" 次":"本次在线",Desk.DIM);
            if(history.offset()<history.last()) d.link(18,203,"较早",JADE,
                page.click("较早",u->show(u,tab,key,history.offset()+1,"")),"上一页消息");
            if(history.offset()>0) d.link(18,237,"较新",JADE,page.click("较新",u->show(u,tab,key,history.offset()-1,"")),"下一页消息");
            if(c!=null) d.link(18,275,"最新",JADE,page.click("最新",u->show(u,tab,key,0,"")),"查看最新消息，会清空草稿");
            page.painting=d.body();
        }
        if(can) {
            page.limit=c.human()?160:80;
            page.draft=safeDraft(draft,page.limit);
            page.button(0,art?"发送":sendLabel(c),"只发给"+c.name(),JADE,art?74:138,(u,w)->mail.send(u,c,other,w));
            page.button(1,"快捷回复","无需打字，选中后确认发送",CREAM,art?74:138,(u,w)->quick(u,c,other));
        } else if(c!=null) {
            if(!c.friend() && !c.human() && c.available()) key(page,art,"加为好友",JADE,profile);
            if(!c.human()) key(page,art,c.card().companion()?"伙伴手册":"人物小传",CREAM,u->lore(u,c));
        }
        if(c!=null && c.offered()) key(page,art,c.link().active()?"同行进度":"查看邀约",AMBER,u->trip(u,c));
        else if(c!=null && (c.friend() || c.human())) key(page,art,"好友管理",AMBER,profile);
        page.button(1,"刷新","刷新会话并保留当前草稿",MIST,art?74:138,(u,w)->show(u,tab,c==null?null:key,0,w));
        int slot=index;
        key(page,art,"联系人",CREAM,u->select(u,tab,slot/8*8));
        if(art) {
            key(page,true,"更多",CREAM,u->options(u,c,tab,history.offset(),history.last(),other));
            key(page,true,"频道",CREAM,this::broadcast);
            key(page,true,"手册",MIST,book::home);
        } else {
            key(page,false,"附近",JADE,u->book.broadcast(u,false));
            key(page,false,"全服",AMBER,u->book.broadcast(u,true));
            key(page,false,"更多",CREAM,u->options(u,c,tab,history.offset(),history.last(),other));
            key(page,false,"行旅手册",MIST,book::home);
        }
        page.show(p,title,Material.WRITABLE_BOOK,Component.text(heading,JADE),plain(c,history),
            art?4:2,can?"私信给 "+c.name()+"   ·   请勿发送账号或隐私":null);
    }
    private static String safeDraft(String words,int limit) {
        return words.length()<=limit && !words.startsWith("/") && !Chat.sensitive(words) &&
            words.codePoints().noneMatch(c->Character.isISOControl(c) || c=='§')?words:"";
    }
    private void key(Handbook.Page page,boolean art,String label,TextColor color,Consumer<Player> callback) {
        page.button(0,label,label,color,art?74:138,(u,w)->callback.accept(u));
    }
    private void broadcast(Player p) {
        var page=book.new Page(p);
        page.add("附近",JADE,u->book.broadcast(u,false));
        page.add("全服",AMBER,u->book.broadcast(u,true));
        page.add("返回聊天",MIST,mail::open);
        page.show(p,"公开频道",Material.GOAT_HORN,Component.text("选择消息范围",AMBER),
            Component.text("附近只到同世界 48 格。全服会向所有世界喊话。",MIST),2,null);
    }
    private void options(Player p,Contact c,int tab,int i,int last,Player peer) {
        var page=book.new Page(p);
        if(c!=null) {
            if(i<last) page.add("较早消息",JADE,u->show(u,tab,c.id(),i+1,""));
            if(i>0) page.add("较新消息",JADE,u->show(u,tab,c.id(),i-1,""));
            if(c.human()) page.add("旅人名片",CREAM,u->book.profile(u,c.player(),peer,0));
            else {
                page.add("管理好友",CREAM,u->manage(u,c));
                if(!c.card().companion() && p.hasPermission("qideng.travel"))
                    page.add("去找"+c.name(),JADE,u->{
                        if(!mail.current(u,c) || !mail.trail.seek(u,c.id()))u.sendMessage("这位街坊现在不方便见客。");
                    });
            }
            page.add("清空本次会话",RED,u->clear(u,c));
            page.add("回到会话",MIST,u->mail.thread(u,c.id()));
        }
        var quiet=mail.pens.get(p.getUniqueId(),Penbook.QUIET);
        page.add(quiet==null?"全部免打扰":"恢复邀约",AMBER,u->mail.quiet(u,quiet));
        page.add("联系人列表",MIST,u->select(u,tab,0));
        page.show(p,"会话设置",Material.PAPER,Component.text("本次登录的消息  ·  "+(i+1)+" / "+(last+1),JADE),
            Component.text("每人保留最近 36 条，退出后清空自己的记录。免打扰会暂停所有居民和伙伴的主动邀约。",MIST),2,null);
    }
    private void clear(Player p,Contact c) {
        var page=book.new Page(p);
        page.add("确认清空",RED,u->{mail.logs.clear(u.getUniqueId(),c.id());mail.thread(u,c.id());});
        page.add("保留会话",JADE,u->mail.thread(u,c.id()));
        page.show(p,"清空会话",Material.PAPER,Component.text(c.name(),AMBER),
            Component.text("只清空你在这个窗口中的消息。好友关系、角色记忆和同行进度都会保留。",MIST),2,null);
    }
    private void quick(Player p,Contact c,Player other) {
        var page=book.new Page(p);
        List<String> options=c.human()?List.of("你好呀！","一起去做任务吗？","等我一下。","出发吧！","谢谢你。","下次再见！"):
            c.card().companion()?List.of("附近安全吗？","我们一起走吧","说说你的故事","我的状态怎么样？","还记得我吗？","这附近有谁？"):
            List.of("今天忙什么？","有任务吗？","你在哪里？","说说你的故事","还记得我吗？","你好呀！");
        for(var line:options) page.add(line,CREAM,u->mail.send(u,c,other,line));
        page.add("返回会话",MIST,u->mail.thread(u,c.id()));
        page.show(p,"快捷回复",Material.FEATHER,Component.text("只发给 "+c.name(),JADE),
            Component.text("选择一句直接发出。同行邀约需要另行确认。",MIST),2,null);
    }
    private void lore(Player p,Contact c) {
        p.performCommand(c.card().companion()?"partner":"qidengsociety:folk "+c.id());
    }
    private void manage(Player p,Contact c) {
        if(!mail.current(p,c)) { p.sendMessage("联系人状态已变化。"); return; }
        var page=book.new Page(p);
        if(c.friend()) {
            if(c.offered()) page.add("查看同行",AMBER,u->trip(u,c));
            else if(c.available()) page.add("约一次同行",JADE,u->mail.send(u,c,null,"约我同行"));
            page.add(c.link().silent()?"恢复主动邀约":"静音这位好友",CREAM,u->mail.mute(u,c));
            page.add("移除好友",RED,u->remove(u,c));
        } else if(c.available()) page.add("加为好友",JADE,u->mail.add(u,c));
        page.add(c.card().companion()?"伙伴手册":"人物小传",CREAM,u->lore(u,c));
        page.add("回到会话",MIST,u->mail.thread(u,c.id()));
        String status=c.friend()?"同行完成 "+c.link().trips()+" 次  ·  "+
            (mail.pens.quiet(p.getUniqueId())?"全部免打扰":c.link().silent()?"已静音":"可主动邀约"):"加为好友后可以通信，也会偶尔收到同行邀请。";
        page.show(p,"好友名片  ·  "+c.name(),Material.NAME_TAG,Component.text(c.card().place()+"  ·  "+c.card().job(),JADE),
            Component.text(status,CREAM),2,null);
    }
    private void remove(Player p,Contact c) {
        var page=book.new Page(p);
        page.add("确认移除",RED,u->mail.remove(u,c));
        page.add("保留好友",JADE,u->mail.thread(u,c.id()));
        page.show(p,"移除好友",Material.PAPER,Component.text(c.name(),AMBER),
            Component.text("取消与这位好友的同行，清空这次通信和同行计数。保留人物记忆及伙伴本身。",CREAM),2,null);
    }
    void trip(Player p,Contact c) {
        var plan=mail.plan(p,c);
        if(plan==null || !c.offered()) { p.sendMessage("邀约已过期或状态已变化。请刷新会话。"); return; }
        var page=book.new Page(p);
        var state=c.link();
        boolean same=state.route().equals(plan.route());
        String place=Messenger.title(state.route());
        String status=switch(state.step()) {
            case JOURNEY -> "第一步   ·   先到"+place;
            case MEET -> "第二步   ·   与"+c.name()+"会合";
            default -> c.name()+"约你同行   ·   "+place;
        };
        String body=!same?"角色的职业已变化，可取消旧约后再邀请。":state.step()==Step.MEET?plan.meet():plan.letter();
        if(same && state.step()==Step.INVITED) page.add("接受同行",JADE,u->mail.accept(u,c));
        if(same && state.active()) page.add("继续指路",JADE,u->{
            if(mail.current(u,c) && c.offered()) mail.follow(u,state.route());
        });
        page.add(state.active()?"结束同行":"婉拒邀约",RED,u->mail.decline(u,c));
        page.add("返回会话",MIST,u->mail.thread(u,c.id()));
        long minutes=Math.max(1,(state.until()-System.currentTimeMillis()+59_999)/60_000);
        String time="剩余 "+minutes+" 分钟   ·   步行会合";
        if(page.art(p)) {
            boolean sky=state.route().startsWith("npc_");
            var d=new Desk(sky?3:2).map(sky,plan.title());
            d.text(10,17,Desk.clip(status,275),Desk.RUST);
            int row=12;
            for(String line:Desk.split(body,268)) { if(row>15) break; d.text(row++,17,line,Desk.INK); }
            d.text(17,17,time,Desk.SEA);
            page.painting=d.body();
        }
        page.show(p,"同行邀约  ·  "+plan.title(),Material.COMPASS,Component.text(status,AMBER),
            Component.text(body+"\n\n"+time,CREAM),2,null);
    }
}
