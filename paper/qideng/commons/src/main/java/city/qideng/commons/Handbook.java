package city.qideng.commons;

import city.qideng.session.Session;
import city.qideng.ui.Painted;
import com.destroystokyo.paper.ClientOption;
import io.papermc.paper.dialog.Dialog;
import io.papermc.paper.registry.data.dialog.ActionButton;
import io.papermc.paper.registry.data.dialog.DialogBase;
import io.papermc.paper.registry.data.dialog.action.DialogAction;
import io.papermc.paper.registry.data.dialog.body.DialogBody;
import io.papermc.paper.registry.data.dialog.input.DialogInput;
import io.papermc.paper.registry.data.dialog.type.DialogType;
import java.time.Duration;
import java.util.*;
import java.util.function.BiConsumer;
import java.util.function.Consumer;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.event.ClickCallback;
import net.kyori.adventure.text.event.ClickEvent;
import net.kyori.adventure.text.format.TextColor;
import net.kyori.adventure.text.format.TextDecoration;
import org.bukkit.*;
import org.bukkit.entity.Player;
import org.bukkit.event.*;
import org.bukkit.event.player.*;
import org.bukkit.inventory.ItemStack;
import static city.qideng.ui.Painted.*;

/** One live sheet per player. The art is optional. Every action also has a vanilla button. */
final class Handbook implements Listener {
    private static final TextColor CORAL=TextColor.color(0xffaa99);
    private static final int MAPMAKER=4, SCRIBE=2, HOST=34;
    private final Commons plugin;
    private final Trail trail;
    private final Friends friends;
    private final Map<UUID,UUID> windows=new HashMap<>();
    private final Map<UUID,Long> opened=new HashMap<>(), sent=new HashMap<>();

    Handbook(Commons plugin,Trail trail,Friends friends) {
        this.plugin=plugin; this.trail=trail; this.friends=friends;
    }

    private boolean ready(Player p) {
        return plugin.isEnabled() && p!=null && Bukkit.getPlayer(p.getUniqueId())==p
            && p.isOnline() && p.isValid() && !p.isDead() && !p.hasMetadata("NPC")
            && p.getGameMode()!=GameMode.SPECTATOR && Session.ready(p);
    }
    @EventHandler public void quit(PlayerQuitEvent e) {
        UUID id=e.getPlayer().getUniqueId();
        windows.remove(id); opened.remove(id); sent.remove(id);
    }
    @EventHandler public void change(PlayerChangedWorldEvent e) { windows.remove(e.getPlayer().getUniqueId()); }
    @EventHandler public void death(org.bukkit.event.entity.PlayerDeathEvent e) { windows.remove(e.getEntity().getUniqueId()); }

    void open(Player p,String[] args) {
        if(!ready(p)) return;
        long now=System.nanoTime();
        if(now-opened.getOrDefault(p.getUniqueId(),now-200_000_000L)<200_000_000L) return;
        opened.put(p.getUniqueId(),now);
        switch(args.length==0?"":args[0]) {
            case "journey" -> {
                if(args.length==2) {
                    for(var r:trail.routes(p)) if(r.id().equals(args[1])) { route(p,r); return; }
                    p.sendMessage("这处地标当前不可用。请先到对应的地区，再查看指引。");
                }
                routes(p);
            }
            case "friends" -> contacts(p,0,false);
            case "chat" -> channels(p);
            default -> home(p);
        }
    }

    private final class Page {
        final UUID owner,nonce=UUID.randomUUID();
        final List<Painted.Tab> tabs=new ArrayList<>();
        final List<ActionButton> buttons=new ArrayList<>();
        Page(Player p) { owner=p.getUniqueId(); windows.put(owner,nonce); }

        void key(int icon,String caption,String hint,Consumer<Player> click) {
            button(icon,caption,hint,icon==0 || icon==6?AMBER:CREAM,96,(p,w)->click.accept(p));
        }
        void add(String label,TextColor ink,Consumer<Player> click) {
            button(4,label,label,ink,139,(p,w)->click.accept(p));
        }
        void button(int icon,String label,String hint,TextColor ink,int width,BiConsumer<Player,String> callback) {
            var action=DialogAction.customClick((view,audience)->{
                if(!(audience instanceof Player p) || !owner.equals(p.getUniqueId()) || !plugin.isEnabled()) return;
                String body=view.getText("words");
                Bukkit.getScheduler().runTask(plugin,()->{
                    if(windows.remove(owner,nonce) && ready(p)) callback.accept(p,body==null?"":body.strip());
                });
            },ClickCallback.Options.builder().uses(1).lifetime(Duration.ofSeconds(90)).build());
            buttons.add(ActionButton.create(Component.text(label,ink),label.equals(hint)?null:Component.text(hint,MIST),width,action));
            tabs.add(new Painted.Tab(icon,label,hint,ClickEvent.custom(action.id(),action.additions())));
        }
        private boolean art(Player p) {
            var society=Bukkit.getPluginManager().getPlugin("QidengSociety");
            return society!=null && society.isEnabled() && p.getMetadata(Painted.LOADED).stream()
                .anyMatch(v->v.getOwningPlugin()==society && v.asBoolean());
        }
        private Component[] layout(String header,String subtitle,List<String> copy,String foot) {
            Component[] lines=new Component[18];
            Arrays.fill(lines,Component.empty());
            lines[2]=right(Component.text(header,AMBER).decorate(TextDecoration.BOLD));
            lines[4]=right(Component.text(subtitle,JADE));
            for(int i=0;i<copy.size();i++) lines[6+(4-copy.size())/2+i]=right(Component.text(copy.get(i),CREAM));
            lines[11]=right(Component.text(foot,AMBER));
            return lines;
        }
        void card(Player p,int portrait,String title,String header,String subtitle,List<String> copy,String foot) {
            if(art(p)) {
                Painted.show(p,title,portrait,tabs,layout(header,subtitle,copy,foot));
            } else {
                show(p,title,Material.WRITABLE_BOOK,Component.text(header,AMBER).appendNewline().append(Component.text(subtitle,JADE)),
                    Component.text(String.join("\n",copy),CREAM).appendNewline().appendNewline().append(Component.text(foot,AMBER)),3,null);
            }
        }
        private DialogBody painting;
        void letterhead(Player p,int portrait,String headline,String sub,List<String> copy,String accent,String tip,String note) {
            if(!art(p)) return;
            Component[] lines=layout(headline,sub,copy,accent);
            lines[13]=right(Component.text(tip,JADE));
            lines[15]=right(Component.text(note,MIST));
            painting=Painted.panel(portrait,List.of(),lines);
        }
        void show(Player p,String title,Material icon,Component header,Component body,int columns,String input) {
            var base=DialogBase.builder(Component.text(title,AMBER).decorate(TextDecoration.BOLD))
                .pause(false).canCloseWithEscape(true).body(painting!=null?List.of(painting):List.of(
                    DialogBody.item(new ItemStack(icon),DialogBody.plainMessage(header,235),false,false,26,26),
                    DialogBody.plainMessage(body,285)));
            if(input!=null) base.inputs(List.of(DialogInput.text("words",282,Component.text(input,JADE),true,"",160,null)));
            p.showDialog(Dialog.create(factory->factory.empty().base(base.build()).type(DialogType.multiAction(buttons,null,columns))));
        }
    }

    private static String shortLine(String line) { return line.length()>18?line.substring(0,17)+"…":line; }

    private void home(Player p) {
        var page=new Page(p);
        var list=friends.list(p);
        long count=list.stream().filter(e->e.kind()==Friends.Kind.FRIEND && e.online()).count();
        long invites=list.stream().filter(e->e.kind()==Friends.Kind.INCOMING).count();
        page.key(6,"任务指引","选择一处目的地，跟着方向和距离走",this::routes);
        page.key(8,"好友簿","好友、来信和在线旅人",u->contacts(u,0,false));
        page.key(0,"聊天","选择附近、全服或私聊",this::channels);
        page.key(4,"居民簿","查小传、技艺与委托",u->u.performCommand("folk"));
        page.key(5,"背包","打开个人背包",u->u.performCommand("qidengcommons:backpack"));
        page.key(3,"城务","驿站、家、伙伴、语音和传送",Commons::menu);
        String status=trail.status(p);
        page.card(p,HOST,"栖灯云城  ·  行旅手册","灯河行旅",friends.available()?"好友在线 "+count+"    ·    邀请 "+invites:"好友簿暂不可用",
            invites>0?List.of("有新的好友邀请。","翻开好友簿，看看是谁来了。"):
            List.of("想先去哪儿？","挑一张路签，跟着指引走。","沿路看见居民，叫住他聊聊。"),
            status.equals("未追踪")?"旅途起点   ·   选择任务指引":shortLine(status));
    }

    private void routes(Player p) {
        var page=new Page(p);
        var options=trail.routes(p);
        String state=trail.status(p);
        if(p.getWorld()==plugin.world && Bukkit.getPluginManager().isPluginEnabled("BetonQuest"))
            page.add("南桥夜航簿",AMBER,u->u.performCommand("qdlamp"));
        if(options.contains(Trail.Route.GUILD))
            page.add("今日委托",AMBER,u->u.performCommand("sky commissions"));
        for(var r:options) page.add((trail.tracking(p,r.id())?"◆ ":"")+r.title(),
            trail.tracking(p,r.id())?AMBER:CREAM,u->route(u,r));
        if(!state.equals("未追踪")) page.add("停止追踪",CORAL,trail::stop);
        page.add("行旅手册",MIST,this::home);
        if(!options.isEmpty()) {
            boolean town=p.getWorld()==plugin.world;
            page.letterhead(p,town?MAPMAKER:37,town?"灯河三镇":"浮空岛",town?"归帆   ·   绘图师":"米娅   ·   公会向导",
                town?List.of("想去山宿，沿桥往西。","要看白石镇，就往东走。","我在图上标了几处落脚点。"):
                    List.of("先来公会看看今天的委托。","找茶馆、书阁还是斗技场？","选好地方，我给你指路。"),
                state.equals("未追踪")?"挑一张路签，查看下一步":shortLine(state),
                "跟着方向条步行前往","抵达只提示下一步，不会领奖");
        }
        page.show(p,"任务指引  ·  "+(p.getWorld()==plugin.world?"灯河三镇":options.isEmpty()?"旅途":"浮空岛"),
            Material.COMPASS,Component.text(state.equals("未追踪")?"挑一张路签，查看下一步。":state,JADE),
            Component.text(options.isEmpty()?"这里没有可用路签。请返回三镇或浮空岛。":"一次追踪一个地标，抵达后显示提示。",CREAM),2,null);
    }

    private void route(Player p,Trail.Route route) {
        if(!trail.routes(p).contains(route)) { routes(p); return; }
        var page=new Page(p);
        boolean active=trail.tracking(p,route.id());
        boolean town=p.getWorld()==plugin.world;
        int portrait=switch(route) {
            case MENTOR -> 0;
            case YARD -> 27;
            case TEA -> 35;
            case LIBRARY -> 36;
            case GUILD -> 37;
            case FORGE -> 38;
            case COURT -> 39;
            default -> town?MAPMAKER:HOST;
        };
        page.key(6,active?"停止追踪":"开始追踪",active?"隐藏方向条":"显示方向和距离，替换旧路签",u->{
            if(trail.tracking(u,route.id())==active && trail.routes(u).contains(route)) trail.toggle(u,route.id());
            else routes(u);
        });
        page.key(2,"换目标","查看当前世界的其他目标",this::routes);
        page.key(8,"居民簿","查阅人物与技能",u->u.performCommand("folk"));
        page.key(3,"手册","回到行旅手册",this::home);
        page.key(4,"聊天","和玩家联系",this::channels);
        page.key(5,"合卷","关闭，不改变追踪状态",u->{});
        page.card(p,portrait,"任务指引  ·  "+route.title(),route.title(),town?"寻访   ·   灯河三镇":"寻访   ·   浮空岛",
            List.of(route.objective(),"","抵达后",route.hint()),active?shortLine(trail.status(p)):"跟随方向条步行前往");
    }

    private static String badge(Friends.Entry e) {
        return switch(e.kind()) {
            case INCOMING -> "邀请";
            case OUTGOING -> "待复";
            case FRIEND -> e.online()?"好友":"离线";
            case AVAILABLE -> "在线";
        };
    }
    private void contacts(Player p,int offset,boolean direct) {
        if(!friends.available() && !direct) {
            p.sendMessage("好友簿暂不可用。仍可以从聊天窗口选择私聊。"); return;
        }
        var page=new Page(p);
        var list=new ArrayList<>(friends.list(p));
        if(!friends.available()) for(Player user:Bukkit.getOnlinePlayers()) {
            if(friends.visible(p,user.getUniqueId())==user)
                list.add(new Friends.Entry(user.getUniqueId(),user.getName(),Friends.Kind.AVAILABLE,true));
        }
        if(direct) list.removeIf(e->!e.online());
        list.sort(Comparator.comparingInt(e->switch(e.kind()) {
            case INCOMING -> 0;
            case FRIEND -> e.online()?1:4;
            case OUTGOING -> 2;
            case AVAILABLE -> 3;
        }));
        int start=offset>=list.size()?0:offset;
        for(var e:list.subList(start,Math.min(list.size(),start+8))) {
            UUID id=e.id();
            Player peer=friends.visible(p,id);
            page.add(badge(e)+"  "+e.name(),!e.online()?MIST:e.kind()==Friends.Kind.INCOMING?AMBER:
                e.kind()==Friends.Kind.FRIEND?JADE:CREAM,u->{
                if(direct) write(u,Channel.DIRECT,id,peer);
                else profile(u,e,peer,start);
            });
        }
        if(start>0) page.add("上一页",MIST,u->contacts(u,start-8,direct));
        if(start+8<list.size()) page.add("下一页",MIST,u->contacts(u,start+8,direct));
        page.add("刷新",JADE,u->contacts(u,start,direct));
        page.add(direct?"返回聊天":"行旅手册",MIST,direct?this::channels:this::home);
        long online=list.stream().filter(Friends.Entry::online).count();
        long total=list.stream().filter(e->e.kind()==Friends.Kind.FRIEND).count();
        String title=direct?"私聊  ·  选择收件人":"好友簿";
        long requests=list.stream().filter(e->e.kind()==Friends.Kind.INCOMING).count();
        page.letterhead(p,SCRIBE,direct?"写封私信":"雨笺的好友簿","好友 "+total+"   ·   可联系 "+online,
            direct?List.of("点名字，写下要说的话。","发出前请核对收件人。"):
                List.of(requests>0?"有 "+requests+" 份邀请等你答复。":"今天没有待回复的邀请。","点名字可以查看名片。","双方同意后才会成为好友。"),
            direct?"只交给选中的旅人":"金色是邀请，青色是在线好友",
            direct?"对方离线时不会转发":"邀请在两分钟内有效",list.isEmpty()?"暂时无人，稍后再来看看":"在下方选择旅人");
        page.show(p,title+"    "+(start/8+1)+" / "+Math.max(1,(list.size()+7)/8),Material.NAME_TAG,
            Component.text(direct?"点名字写私信，发送前请核对收件人。":"好友 "+total+"    ·    可联系 "+online,JADE),
            Component.text(list.isEmpty()?"暂时没有可联系的旅人，稍后再来看看。":
                direct?"只发给选中的人，对方离线时不会转发。":"点名字私聊或发邀请。双方同意后成为好友。",CREAM),2,null);
    }
    private void profile(Player p,Friends.Entry e,Player peer,int start) {
        var page=new Page(p);
        if(e.online()) page.add("私聊",JADE,u->write(u,Channel.DIRECT,e.id(),peer));
        switch(e.kind()) {
            case AVAILABLE -> page.add("加为好友",AMBER,u->act(u,e,"invite"));
            case INCOMING -> {
                page.add("接受邀请",AMBER,u->act(u,e,"accept"));
                page.add("婉拒",MIST,u->act(u,e,"decline"));
            }
            case OUTGOING -> page.add("撤回邀请",CORAL,u->act(u,e,"cancel"));
            case FRIEND -> page.add("移除好友",CORAL,u->confirm(u,e,start));
        }
        page.add("返回好友簿",MIST,u->contacts(u,start,false));
        page.letterhead(p,SCRIBE,"雨笺   ·   代笔",badge(e)+"   ·   "+e.name(),switch(e.kind()) {
            case AVAILABLE -> List.of("要给这位旅人递张名帖吗？","对方有两分钟可以回应。");
            case INCOMING -> List.of("有人托我捎来一封信。","对方希望和你成为好友。","愿意接受这份邀请吗？");
            case OUTGOING -> List.of("名帖已经送出。","正在等对方的回信。");
            case FRIEND -> List.of(e.online()?"这位好友在，可以写信。":"这位好友暂时不在线。");
        },"旅人名片","成为好友不会共享位置","移除关系前还会再向你确认");
        page.show(p,"旅人名片  ·  "+e.name(),Material.PLAYER_HEAD,Component.text(badge(e)+"   ·   "+e.name(),JADE),
            Component.text(switch(e.kind()) {
                case AVAILABLE -> "发送邀请后，对方有两分钟可以回应。";
                case INCOMING -> "对方希望与你成为好友。愿意接受这份邀请吗？";
                case OUTGOING -> "邀请已发出，正在等待回复。";
                case FRIEND -> e.online()?"现在可以私聊。好友之间不会自动共享位置。":"这位好友暂时不在线。";
            },CREAM),2,null);
    }
    private void confirm(Player p,Friends.Entry e,int start) {
        var page=new Page(p);
        page.add("确认移除",CORAL,u->act(u,e,"remove"));
        page.add("保留好友",JADE,u->contacts(u,start,false));
        page.show(p,"移除好友",Material.PAPER,Component.text(e.name(),AMBER),
            Component.text("会从双方好友簿中移除彼此。重新添加需要再次同意。",CREAM),2,null);
    }
    private void act(Player p,Friends.Entry e,String op) {
        p.sendMessage(Component.text(friends.act(p,e.id(),e.kind(),op),AMBER)
            .append(Component.text(" 〔好友簿〕",JADE).clickEvent(ClickEvent.runCommand("/menu friends"))));
    }

    private enum Channel { LOCAL, GLOBAL, DIRECT }

    private void channels(Player p) {
        var page=new Page(p);
        page.key(6,"附近","同世界 48 格，保留叫名与注视居民的规则",u->write(u,Channel.LOCAL,null,null));
        page.key(1,"全服","所有世界，五秒一次",u->write(u,Channel.GLOBAL,null,null));
        page.key(0,"私聊","选择一位在线旅人",u->contacts(u,0,true));
        page.key(4,"好友簿","邀请与好友",u->contacts(u,0,false));
        page.key(3,"手册","回到行旅手册",this::home);
        page.key(5,"合卷","返回游戏",u->{});
        page.card(p,SCRIBE,"灯河驿信  ·  聊天","想和谁说话？","选择频道，再写消息",
            List.of("附近   ·   同世界的四十八格内","全服   ·   让各地旅人都听见","私聊   ·   只交给一个人"),
            "看着居民直接说话也可以");
    }
    private static boolean chatEnabled(Player p) {
        return p.getClientOption(ClientOption.CHAT_VISIBILITY)==ClientOption.ChatVisibility.FULL;
    }
    private boolean reachable(Player p,UUID id,Player target) {
        if(target==null || friends.visible(p,id)!=target || !chatEnabled(target) || !chatEnabled(p)
                || !p.hasPermission("minecraft.command.msg")) {
            p.sendMessage("对方暂时无法接收私信。");
            return false;
        }
        return true;
    }
    private void write(Player p,Channel channel,UUID id,Player target) {
        if(channel==Channel.DIRECT && !reachable(p,id,target)) return;
        var page=new Page(p);
        String send=switch(channel) {
            case DIRECT -> "只发给 "+target.getName();
            case LOCAL -> "发送到附近";
            case GLOBAL -> "发送到全服";
        };
        String hint=switch(channel) {
            case DIRECT -> "仅你和收件人可见，不会转到其他频道。";
            case LOCAL -> "同世界 48 格内可见。注视或叫名仍可与居民单独交谈。";
            case GLOBAL -> "所有世界的玩家均可听见，每五秒限一次。";
        };
        TextColor ink=channel==Channel.GLOBAL?AMBER:JADE;
        page.button(0,send,send,ink,142,(u,words)->deliver(u,channel,id,target,words));
        page.add("返回选频道",MIST,this::channels);
        page.letterhead(p,SCRIBE,"灯河驿信",send,switch(channel) {
            case DIRECT -> List.of("仅你和收件人可见。","对方离开，信就留在笔下。","私信不会转发到公屏。");
            case LOCAL -> List.of("同世界四十八格内可见。","注视或叫出居民的名字，","仍能和对方单独交谈。");
            case GLOBAL -> List.of("各个世界的旅人都能听见。","每五秒可以喊话一次。");
        },"请勿发送密码或隐私","写好后再按下方发送键","切换频道会清空草稿");
        page.show(p,"灯河驿信  ·  "+send,channel==Channel.DIRECT?Material.WRITABLE_BOOK:
            channel==Channel.GLOBAL?Material.GOAT_HORN:Material.FEATHER,Component.text(hint,ink),
            Component.text("请勿发送密码或隐私。切换频道会清空草稿。",MIST),2,"消息");
    }
    private void deliver(Player p,Channel channel,UUID id,Player target,String words) {
        if(!chatEnabled(p)) { p.sendMessage("请先在客户端允许聊天。"); return; }
        if(words.isBlank() || words.length()>160 || words.startsWith("/") ||
            words.codePoints().anyMatch(c->Character.isISOControl(c) || c=='§' || c==0x2028 || c==0x2029)) {
            p.sendMessage("请输入 1 至 160 个字符的普通消息。"); return;
        }
        if(Chat.sensitive(words)) { Chat.warning(p); return; }
        if(channel==Channel.LOCAL && (words.startsWith("!") || words.startsWith("！"))) {
            p.sendMessage("这条消息没有发出。要向全服喊话，请明确选择全服。"); return;
        }
        long now=System.nanoTime();
        if(now-sent.getOrDefault(p.getUniqueId(),now-1_000_000_000L)<1_000_000_000L) {
            p.sendMessage("请稍后再发送消息。"); return;
        }
        sent.put(p.getUniqueId(),now);
        if(channel!=Channel.DIRECT) {
            // Use the normal chat chain, including resident targeting, filters and final audience.
            p.chat(channel==Channel.GLOBAL?"!"+words:words);
            return;
        }
        if(!reachable(p,id,target)) return;
        // Never interpolate a body into a command. The reply binds to this exact login.
        UUID from=p.getUniqueId();
        Component reply=Component.text(" 〔回复〕",JADE).clickEvent(ClickEvent.callback(a->{
            if(a instanceof Player u && u==target && plugin.isEnabled())
                Bukkit.getScheduler().runTask(plugin,()->{ if(ready(u)) write(u,Channel.DIRECT,from,p); });
        },ClickCallback.Options.builder().uses(1).lifetime(Duration.ofMinutes(2)).build()));
        target.sendMessage(Component.text("【私聊】"+p.getName()+"  ",JADE).append(Component.text(words,CREAM)).append(reply));
        p.sendMessage(Component.text("【私聊 → "+target.getName()+"】 ",JADE).append(Component.text(words,CREAM)));
    }
}
