package city.qideng.commons;

import city.qideng.commons.Correspondents.*;
import city.qideng.commons.Penbook.*;
import java.util.*;
import java.util.function.Consumer;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.event.ClickEvent;
import org.bukkit.Bukkit;
import org.bukkit.entity.Player;
import static city.qideng.ui.Painted.*;

/** Player DMs never enter character code. All unsolicited post is local, opt-in and budgeted. */
final class Messenger {
    record Contact(String id,String name,Friends.Entry player,Card card,Link link) {
        boolean human() { return player!=null; }
        boolean available() { return human()?player.online():card.available(); }
        boolean friend() { return human()?player.kind()==Friends.Kind.FRIEND:link!=null; }
        boolean offered() { return link!=null && link.step()!=Step.NONE && !link.expired(System.currentTimeMillis()); }
        String badge() {
            if(human()) return switch(player.kind()) {
                case INCOMING -> "好友申请";
                case OUTGOING -> "等待通过";
                case FRIEND -> available()?"在线好友":"离线好友";
                case AVAILABLE -> "在线旅人";
            };
            if(!available()) return "伙伴未在场";
            if(offered()) return link.active()?"同行中":"有邀约";
            if(link!=null && link.silent()) return "已静音";
            return card.companion()?"我的伙伴":card.job();
        }
    }
    private record Waiting(UUID token,String key,long end) {}
    private final Map<UUID,Waiting> waiting=new HashMap<>();
    private final Map<UUID,Long> awake=new HashMap<>();
    private final Commons plugin;
    final Friends friends;
    final Handbook book;
    final Trail trail;
    final ChatLog logs=new ChatLog();
    final Penbook pens;
    private final ChatDesk ui;
    private int ticks;

    Messenger(Handbook book,Commons plugin,Trail trail,Friends friends) {
        this.plugin=plugin; this.book=book; this.trail=trail; this.friends=friends;
        pens=new Penbook(plugin); ui=new ChatDesk(this);
    }
    void leave(UUID owner) { waiting.remove(owner); logs.leave(owner); awake.remove(owner); }
    void shutdown() { waiting.clear(); awake.clear(); pens.close(); }
    int unread(Player p) { return logs.unread(p.getUniqueId()); }
    long offers(Player p) {
        return pens.all(p.getUniqueId()).values().stream()
            .filter(l->l.step()==Step.INVITED && !l.expired(System.currentTimeMillis())).count();
    }
    static String key(UUID id) { return "player/"+id; }
    static StoryGoal chapter(Player p,String lead) {
        var src=provider(false);
        return src==null?null:src.chapter(p,lead);
    }
    private static Correspondents provider(boolean partner) {
        String owner=partner?"QidengAgents":"QidengSociety";
        for(var s:Bukkit.getServicesManager().getRegistrations(Correspondents.class))
            if(s.getPlugin().isEnabled() && owner.equals(s.getPlugin().getName())) return s.getProvider();
        return null;
    }
    private Card lookup(Player p,String id) {
        if(id==null || !id.matches("[a-z0-9]{2,8}|buddy_[0-9a-f]{32}")) return null;
        var service=provider(id.startsWith("buddy_"));
        return service==null?null:service.find(p,id);
    }
    boolean current(Player p,Contact c) {
        return book.ready(p) && !c.human() && c.card.equals(lookup(p,c.id))
            && pens.get(p.getUniqueId(),c.id)==c.link;
    }
    private Contact of(Player p,Card card) {
        return new Contact(card.id(),card.name(),null,card,pens.get(p.getUniqueId(),card.id()));
    }
    List<Contact> list(Player p,int tab) {
        var contacts=new ArrayList<Contact>();
        if(tab!=1) {
            for(var e:friends.list(p)) contacts.add(new Contact(key(e.id()),e.name(),e,null,null));
            if(!friends.available()) for(Player v:Bukkit.getOnlinePlayers()) if(friends.visible(p,v.getUniqueId())==v) {
                var e=new Friends.Entry(v.getUniqueId(),v.getName(),Friends.Kind.AVAILABLE,true);
                contacts.add(new Contact(key(e.id()),e.name(),e,null,null));
            }
        }
        if(tab!=2) for(boolean buddy:new boolean[]{true,false}) {
            var src=provider(buddy);
            if(src!=null) for(var c:src.roster(p)) {
                var entry=of(p,c);
                if(tab==1 || buddy || entry.friend()) contacts.add(entry);
            }
        }
        if(tab==0) {
            UUID who=p.getUniqueId();
            contacts.sort(Comparator.comparingInt((Contact c)->logs.unread(who,c.id)>0?0:
                c.offered() || c.human() && c.player.kind()==Friends.Kind.INCOMING?1:
                c.friend() || !c.human()?2:3).thenComparingLong(c->-logs.order(who,c.id)));
        }
        return contacts;
    }
    void open(Player p) { ui.show(p,0,null,0,""); }
    void residents(Player p) { ui.select(p,1,0); }
    void connect(Player p,String id) {
        if(id.equals("buddy")) {
            var service=provider(true);
            if(service!=null) for(var card:service.roster(p)) { thread(p,card.id()); return; }
        }
        var card=lookup(p,id);
        if(card==null) { p.sendMessage("没有找到这位联系人。"); return; }
        thread(p,card.id());
    }
    void thread(Player p,String key) {
        int tab=key.startsWith("player/") || pens.get(p.getUniqueId(),key)!=null?0:1;
        ui.show(p,tab,key,0,"");
    }
    void direct(Player p,UUID id,Player target) {
        if(book.reachable(p,id,target)) thread(p,key(id));
    }
    void delivered(Player p,Player target,String body) {
        UUID from=p.getUniqueId(),to=target.getUniqueId();
        logs.append(from,key(to),true,body);
        logs.append(to,key(from),false,body);
        thread(p,key(to));
    }
    private static boolean usable(Player p,Handbook book) { return book.ready(p) && Handbook.chatEnabled(p); }
    private void letter(Player p,Card c,String words) {
        if(!usable(p,book)) return;
        logs.append(p.getUniqueId(),c.id(),false,words);
        p.sendMessage(Component.text("〔"+c.name()+"来信〕 ",JADE).append(Component.text(words,CREAM))
            .append(Component.text("  〔查看〕",AMBER).clickEvent(ClickEvent.runCommand(
                "/qidengcommons:menu connect "+(c.companion()?"buddy":c.id())))));
    }
    private void stale(Player p) { p.sendMessage("联系人或同行状态已变化，请重新打开会话。"); }
    private boolean record(Player p,Contact c,Link next,Consumer<Player> confirmed) {
        if(!current(p,c)) { stale(p); return false; }
        UUID token=book.pending(p);
        if(!pens.change(p.getUniqueId(),c.id,c.link,next,ok->{
            if(ok && next==null) logs.clear(p.getUniqueId(),c.id);
            if(!book.claim(p,token)) return;
            if(!ok) { p.sendMessage("通信簿暂时无法写入。"); return; }
            if(!c.card.equals(lookup(p,c.id))) { stale(p); return; }
            confirmed.accept(p);
        })) { p.sendMessage("通信簿正在更新，请稍后再试。"); return false; }
        return true;
    }
    void add(Player p,Contact c) {
        if(c.link!=null || !c.available() || !usable(p,book)) { stale(p); return; }
        record(p,c,Link.start(System.currentTimeMillis()),u->{
            u.sendMessage("你和"+c.name+"已成为好友。可在会话里设置免打扰。");
            letter(u,c.card,provider(c.card.companion()).greeting(u,c.card));
            thread(u,c.id);
        });
    }
    void remove(Player p,Contact c) {
        if(c.link==null) return;
        record(p,c,null,u->{
            if(c.link.active() && trail.tracking(u,c.link.route())) trail.stop(u);
            u.sendMessage("已移除"+c.name+"，取消这位好友的邀约并清空本次会话。");
            open(u);
        });
    }
    void mute(Player p,Contact c) {
        if(c.link!=null) record(p,c,c.link.quiet(!c.link.silent()),u->thread(u,c.id));
    }
    void quiet(Player p,Link before) {
        UUID id=p.getUniqueId(),token=book.pending(p);
        if(!pens.change(id,Penbook.QUIET,before,before==null?Link.start(0).quiet(true):null,ok->{
            if(book.claim(p,token)) {
                p.sendMessage(ok?(before==null?"已暂停所有居民和伙伴的主动邀约。":"已恢复好友主动邀约。"):"免打扰暂时无法更新。");
                open(p);
            }
        })) stale(p);
    }
    void send(Player p,Contact c,Player peer,String text) {
        if(c.human()) { book.privateMessage(p,c.player.id(),peer,text); return; }
        if(!current(p,c) || c.link==null || !c.available()) { stale(p); return; }
        if(!book.compose(p,Handbook.Channel.DIRECT,text)) return;
        if(text.length()>80) { p.sendMessage("一封信最多 80 字。"); return; }
        UUID owner=p.getUniqueId();
        if(waiting.containsKey(owner) || pens.busy(owner)) { p.sendMessage("上一封信还在路上。"); return; }
        if(text.matches("(?:要不要|咱们|我们|来)?(?:一起去|一起走|一起做任务|一起出发|约我同行|有什么任务|有任务吗|有什么委托|有什么可以帮忙的)[啊吗吧呀？?！!。 ]*")) {
            logs.append(owner,c.id,true,text);
            ask(p,c);
            return;
        }
        var w=new Waiting(book.pending(p),c.id,System.currentTimeMillis()+8500);
        waiting.put(owner,w);
        var service=provider(c.card.companion());
        if(!service.write(p,c.card,text,line->{
            if(!waiting.remove(owner,w) || System.currentTimeMillis()>w.end || !current(p,c)
                || !usable(p,book) || line==null || line.isBlank() || line.length()>240) return false;
            letter(p,c.card,line);
            if(book.claim(p,w.token)) thread(p,c.id);
            return true;
        })) {
            waiting.remove(owner,w);
            p.sendMessage("没有寄出。请用简短的话，避开账号、链接或联系方式，稍后再试。");
            return;
        }
        logs.append(owner,c.id,true,text);
        p.sendActionBar(Component.text(c.name+"正在回信…",JADE));
    }
    Plan plan(Player p,Contact c) {
        if(!current(p,c)) return null;
        return provider(c.card.companion()).plan(p,c.card);
    }
    private boolean here(Player p,String route) { return trail.routes(p).stream().anyMatch(r->r.id().equals(route)); }
    static String title(String route) {
        for(var r:Trail.Route.values()) if(r.id().equals(route)) return r.title();
        return "目的地";
    }
    private Contact underway(Player p,String except) {
        for(var e:pens.all(p.getUniqueId()).entrySet())
            if(!e.getKey().equals(except) && e.getValue().active() && !e.getValue().expired(System.currentTimeMillis())) {
                var card=lookup(p,e.getKey());
                if(card!=null) return of(p,card);
            }
        return null;
    }
    private void ask(Player p,Contact c) {
        if(c.offered()) { ui.trip(p,c); return; }
        Plan plan=plan(p,c);
        if(plan==null || c.link==null || !c.available()) { stale(p); return; }
        long now=System.currentTimeMillis();
        if(now<c.link.last()+30_000L) {
            letter(p,c.card,"稍等一会儿，让我整理一下行装。"); thread(p,c.id); return;
        }
        record(p,c,c.link.offer(plan.route(),now),u->{
            letter(u,c.card,plan.letter());
            ui.trip(u,of(u,c.card));
        });
    }
    void accept(Player p,Contact c) {
        Plan plan=plan(p,c);
        if(plan==null || !c.offered() || !c.available() || c.link.step()!=Step.INVITED ||
                !plan.route().equals(c.link.route())) { stale(p); return; }
        Contact other=underway(p,c.id);
        if(other!=null) { p.sendMessage("你已经和"+other.name+"约好了。先完成或取消那次同行吧。"); ui.trip(p,other); return; }
        if(!here(p,plan.route())) { p.sendMessage("先到"+(plan.route().startsWith("npc_")?"浮空岛":"灯河三镇")+"，再接受邀约。"); return; }
        record(p,c,c.link.accept(System.currentTimeMillis()),u->{
            follow(u,c.link.route());
            letter(u,c.card,"约好了。先到"+title(plan.route())+"，再来和我会合吧。");
        });
    }
    void follow(Player p,String route) {
        if(!here(p,route)) { p.sendMessage("请先回到约定的区域。"); return; }
        if(!trail.tracking(p,route)) trail.toggle(p,route);
    }
    void decline(Player p,Contact c) {
        if(c.link!=null) record(p,c,c.link.clear(false),u->{
            if(c.link.active() && trail.tracking(u,c.link.route())) trail.stop(u);
            u.sendMessage(c.link.active()?"已结束这次同行。":"已婉拒这次邀请。");
            thread(u,c.id);
        });
    }
    void tick() {
        ++ticks;
        long now=System.currentTimeMillis();
        for(Player p:Bukkit.getOnlinePlayers()) {
            UUID id=p.getUniqueId();
            if(!book.ready(p)) {
                if(!city.qideng.session.Session.ready(p)) leave(id);
                else awake.remove(id);
                continue;
            }
            long wake=awake.computeIfAbsent(id,k->now+35_000L);
            Waiting wait=waiting.get(id);
            if(wait!=null && now>wait.end && waiting.remove(id,wait) && book.claim(p,wait.token))
                p.sendMessage("没能收到这封回信。对方可能已离开，稍后再试。");
            var links=pens.all(id);
            if(links.isEmpty() || pens.busy(id) || wait!=null || !Handbook.chatEnabled(p)) continue;
            if(progress(p,links,now)) continue;
            if(ticks%5!=0 || now<wake || pens.quiet(id)) continue;
            if(links.values().stream().anyMatch(l->l.step()!=Step.NONE || now-l.last()<6*60_000L)) continue;
            // Oldest due friend first. Never scan unloaded chunks, invoke a model or send to another player.
            var due=links.entrySet().stream().filter(e->!e.getValue().silent() && now>=e.getValue().next())
                .sorted(Comparator.comparingLong(e->e.getValue().next())).toList();
            for(var e:due) {
                Card c=lookup(p,e.getKey());
                if(c==null || !c.available()) continue;
                var plan=provider(c.companion()).plan(p,c);
                if(!here(p,plan.route())) continue;
                Link offer=e.getValue().offer(plan.route(),now);
                pens.change(id,c.id(),e.getValue(),offer,ok->{
                    if(ok && c.equals(lookup(p,c.id())) && !pens.quiet(id) && pens.get(id,c.id())==offer)
                        letter(p,c,"「"+plan.title()+"」"+plan.letter());
                });
                break;
            }
        }
    }
    private boolean progress(Player p,Map<String,Link> links,long now) {
        for(var e:links.entrySet()) {
            var state=e.getValue();
            if(state.step()==Step.NONE) continue;
            if(state.expired(now)) {
                pens.change(p.getUniqueId(),e.getKey(),state,state.clear(false),ok->{
                    if(ok && book.ready(p) && state.active() && trail.tracking(p,state.route())) trail.stop(p);
                });
                return true;
            }
            if(!state.active()) continue;
            var c=lookup(p,e.getKey());
            if(c==null || !c.available()) continue;
            var src=provider(c.companion());
            var plan=src.plan(p,c);
            if(!state.route().equals(plan.route())) continue;
            boolean at=trail.near(p,state.route());
            boolean meet=state.step()==Step.MEET;
            if(!meet && !at || meet && (!src.together(p,c) || c.companion() && !at)) continue;
            Link next=meet?state.clear(true):state.meet();
            pens.change(p.getUniqueId(),c.id(),state,next,ok->{
                if(ok && c.equals(lookup(p,c.id())) && pens.get(p.getUniqueId(),c.id())==next) {
                    letter(p,c,meet?"同行完成 · "+plan.thanks():plan.meet());
                    if(meet && trail.tracking(p,state.route())) trail.stop(p);
                }
            });
            return true;
        }
        return false;
    }
}
