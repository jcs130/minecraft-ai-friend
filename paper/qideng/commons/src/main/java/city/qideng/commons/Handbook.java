package city.qideng.commons;

import city.qideng.session.Session;
import city.qideng.ui.Painted;
import city.qideng.ui.Desk;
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
    private final Messenger mail;
    private final Commons plugin;
    private final Trail trail;
    private final Friends friends;
    private final Map<UUID,UUID> windows=new HashMap<>();
    private final Map<UUID,Long> opened=new HashMap<>(), sent=new HashMap<>();

    Handbook(Commons plugin,Trail trail,Friends friends) {
        this.plugin=plugin; this.trail=trail; this.friends=friends; this.mail=new Messenger(this,plugin,trail,friends);
    }

    UUID pending(Player p) {
        UUID id=UUID.randomUUID();
        windows.put(p.getUniqueId(),id);
        return id;
    }
    boolean claim(Player p,UUID id) { return windows.remove(p.getUniqueId(),id) && ready(p); }
    void tick() { mail.tick(); }
    void shutdown() { mail.shutdown(); }
    boolean ready(Player p) {
        return plugin.isEnabled() && p!=null && Bukkit.getPlayer(p.getUniqueId())==p
            && p.isOnline() && p.isValid() && !p.isDead() && !p.hasMetadata("NPC")
            && p.getGameMode()!=GameMode.SPECTATOR && Session.ready(p);
    }
    @EventHandler public void quit(PlayerQuitEvent e) {
        UUID id=e.getPlayer().getUniqueId();
        windows.remove(id); opened.remove(id); sent.remove(id); mail.leave(id);
    }
    @EventHandler public void change(PlayerChangedWorldEvent e) { windows.remove(e.getPlayer().getUniqueId()); }
    @EventHandler public void death(org.bukkit.event.entity.PlayerDeathEvent e) { windows.remove(e.getEntity().getUniqueId()); }

    @EventHandler(ignoreCancelled=true,priority=EventPriority.HIGH)
    public void shortcut(PlayerSwapHandItemsEvent e) {
        var p=e.getPlayer();
        if(p.isSneaking() || !ready(p) || !p.getInventory().getItemInMainHand().getType().isAir()
            || !p.getInventory().getItemInOffHand().getType().isAir()) return;
        e.setCancelled(true);
        open(p,new String[0]);
    }
    void open(Player p,String[] args) {
        if(!ready(p)) return;
        long now=System.nanoTime();
        if(now-opened.getOrDefault(p.getUniqueId(),now-200_000_000L)<200_000_000L) return;
        opened.put(p.getUniqueId(),now);
        switch(args.length==0?"":args[0]) {
            case "story" -> {
                var story=args.length==2?Messenger.chapter(p,args[1]):null;
                if(story!=null) for(var r:trail.routes(p)) if(r.id().equals(story.route())) {
                    route(p,r,story); return;
                }
                p.sendMessage(story==null?"请从灯河故事查看当前进度。":"先回到"+(story.route().startsWith("npc_")?"浮空岛":"灯河三镇")+"，再为这段故事指路。");
            }
            case "find","找人" -> {
                if(args.length!=2 || !trail.seek(p,args[1]))towns(p);
            }
            case "unpin" -> {
                if(args.length==3)trail.unpin(p,args[1],args[2]);
            }
            case "journey" -> {
                if(args.length==2) {
                    for(var r:trail.routes(p)) if(r.id().equals(args[1])) { route(p,r); return; }
                    p.sendMessage("这处地标当前不可用。请先到对应的地区，再查看指引。");
                }
                routes(p);
            }
            case "garden" -> {
                if(args.length==2 && args[1].equals("guide") && plugin.homes.ready(p)) plugin.homes.pages.guide(p);
                else plugin.homes.open(p);
            }
            case "friends" -> people(p);
            case "connect" -> mail.connect(p,args.length==2?args[1]:"");
            case "inbox" -> mail.open(p);
            case "chat" -> channels(p);
            default -> home(p);
        }
    }

    private DialogAction.CustomClickAction makeAction(UUID owner,UUID nonce,BiConsumer<Player,String> callback) {
        return DialogAction.customClick((view,audience)->{
            if(!(audience instanceof Player p) || !owner.equals(p.getUniqueId()) || !plugin.isEnabled()) return;
            String body=view.getText("words");
            Bukkit.getScheduler().runTask(plugin,()->{
                if(windows.remove(owner,nonce) && ready(p)) callback.accept(p,body==null?"":body.strip());
            });
        },ClickCallback.Options.builder().uses(1).lifetime(Duration.ofSeconds(90)).build());
    }
    private boolean loaded(Player p) {
        var society=Bukkit.getPluginManager().getPlugin("QidengSociety");
        return society!=null && society.isEnabled() && p.getMetadata(Painted.LOADED).stream()
            .anyMatch(v->v.getOwningPlugin()==society && v.asBoolean());
    }

    final class Page {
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
        ClickEvent<?> click(String label,Consumer<Player> callback) {
            var action=action((u,body)->callback.accept(u));
            return ClickEvent.custom(action.id(),action.additions());
        }
        private DialogAction.CustomClickAction action(BiConsumer<Player,String> callback) {
            return makeAction(owner,nonce,callback);
        }
        void button(int icon,String label,String hint,TextColor ink,int width,BiConsumer<Player,String> callback) {
            var action=action(callback);
            buttons.add(ActionButton.create(Component.text(label,ink),label.equals(hint)?null:Component.text(hint,MIST),width,action));
            tabs.add(new Painted.Tab(icon,label,hint,ClickEvent.custom(action.id(),action.additions())));
        }
        boolean art(Player p) { return loaded(p); }
        DialogBody painting;
        String draft="";
        int limit=160;
        void painted(Player p,String title,Desk sheet,int columns) {
            Painted.show(p,title,sheet.body(),tabs,columns,true);
        }
        void show(Player p,String title,Material icon,Component header,Component body,int columns,String input) {
            if(painting==null && art(p)) {
                var glass=city.qideng.ui.Glaze.body(city.qideng.ui.Glaze.theme(title),title,List.of(header,body));
                if(glass!=null) painting=DialogBody.plainMessage(glass,320);
            }
            var base=DialogBase.builder(Component.text(title,AMBER).decorate(TextDecoration.BOLD))
                .pause(false).canCloseWithEscape(true).body(painting!=null?List.of(painting):List.of(
                    DialogBody.item(new ItemStack(icon),DialogBody.plainMessage(header,235),false,false,26,26),
                    DialogBody.plainMessage(body,285)));
            if(input!=null) base.inputs(List.of(DialogInput.text("words",282,Component.text(input,JADE),true,draft,limit,null)));
            p.showDialog(Dialog.create(factory->factory.empty().base(base.build()).type(DialogType.multiAction(buttons,null,columns))));
        }
    }

    void home(Player p) {
        var page=new Page(p);
        var list=friends.list(p);
        long count=list.stream().filter(e->e.kind()==Friends.Kind.FRIEND && e.online()).count();
        long invites=list.stream().filter(e->e.kind()==Friends.Kind.INCOMING).count()+mail.offers(p);
        int unread=mail.unread(p);
        page.key(6,"任务指引","选择一处目的地，跟着方向和距离走",this::routes);
        page.key(8,"好友簿","好友、居民和同行伙伴",this::people);
        page.key(0,"聊天","点头像私聊，也可以选择附近或全服",this::channels);
        page.key(4,"居民簿","查小传、技艺与委托",u->u.performCommand("folk"));
        page.key(5,"背包","打开个人背包",u->u.performCommand("qidengcommons:backpack"));
        page.key(3,"城务","驿站、家、伙伴、语音和传送",Commons::menu);
        if(plugin.homes.live()) page.key(3,"家园","领取宅地、回家与七步入门",plugin.homes::open);
        if(Bukkit.getWorlds().stream().anyMatch(w->w.hasMetadata("qideng-studio"))) {
            page.key(8,"留影手账","拍照、合影与自己的书架",u->u.performCommand("qidengguild:qdguild album"));
        }
        if(Bukkit.getWorlds().stream().anyMatch(w->w.hasMetadata("qideng-tide")))
            page.key(6,"世界任务","共建潮汐里、雾礁讨伐和谢礼",u->u.performCommand("qidengguild:qdguild events"));
        if(p.hasPermission("qideng.agents.partner") && Bukkit.getPluginManager().isPluginEnabled("QidengAgents"))
            page.key(8,"我的伙伴","结伴、等候、照顾菜畦和翻看同行手记",u->u.performCommand("qidengagents:partner travel"));
        if(p.hasPermission("qideng.wardrobe.use")&&Bukkit.getPluginManager().isPluginEnabled("QidengWardrobe"))
            page.key(8,"我的衣橱","预览个人衣装、切换立体居民和伙伴",u->u.performCommand("qidengwardrobe:ysm"));
        if(plugin.homes.ready(p) && !plugin.homes.card(p).finished())
            page.key(6,"新手引导","继续入门、找人或暂停指引",plugin.homes.pages::guide);
        String status=trail.status(p);
        String title="栖灯云城  ·  行旅手册";
        String alerts="在线好友 "+count+"   ·   邀约 "+invites+"   ·   未读 "+unread;
        if(!page.art(p)) {
            page.show(p,title,Material.WRITABLE_BOOK,Component.text(alerts,JADE),
                Component.text(status.equals("未追踪")?"想先去哪儿？挑一张路签，或给朋友写封信。":status,CREAM),3,null);
            return;
        }
        var sheet=new Desk(0);
        sheet.text(1,16,"灯 河 行 旅",CREAM).text(3,16,"好友 "+count+"   邀约 "+invites+"   未读 "+unread,JADE);
        sheet.text(5,16,status.equals("未追踪")?"沿河而行，去见旧友":Desk.clip(status,130),AMBER);
        Painted.show(p,title,sheet.body(),page.tabs,3,false);
    }

    private void towns(Player p){
        var entries=trail.districts(p);
        var towns=new LinkedHashMap<String,Integer>();
        for(var entry:entries)towns.merge(entry.town(),1,Integer::sum);
        var page=new Page(p);
        for(var e:towns.entrySet()){
            String name=e.getKey();
            page.button(6,name+"   "+e.getValue()+" 人",name+"   "+e.getValue()+" 人",CREAM,139,
                    (u,w)->neighbors(u,name,0));
        }
        if(!trail.status(p).equals("未追踪"))page.add("停止追踪",CORAL,trail::stop);
        page.add("返回任务指引",MIST,this::routes);
        if(page.art(p)){
            var scene=new Desk(2,11).map(false,"记得名字？直接说「木槿在哪」也能问路。");
            page.painted(p,"灯河  ·  找人",scene,2);
            return;
        }
        page.show(p,"灯河  ·  找人",Material.SPYGLASS,Component.text("记得名字，直接说「木槿在哪」也可以。",AMBER),
            Component.text(towns.isEmpty()?"街坊名册还在准备。":"先选街区，再点名字。金色光点只指给你看，沿路找人不会强制传送。",CREAM),2,null);
    }
    private void neighbors(Player p,String district,int part){
        var entries=trail.districts(p).stream().filter(r->district.equals(r.town())).toList();
        final int perPage=8;
        if(part<0 || part*perPage>=entries.size()){towns(p);return;}
        var page=new Page(p);
        for(var r:entries.subList(part*perPage,Math.min(entries.size(),(part+1)*perPage))){
            page.button(8,r.name()+" · "+r.job(),r.name()+" · "+r.job(),CREAM,146,(u,w)->{
                if(!trail.seek(u,r.role()))u.sendMessage("这位街坊现在不方便见客。");
            });
        }
        if(part>0)page.add("上一页",MIST,u->neighbors(u,district,part-1));
        if((part+1)*perPage<entries.size())page.add("下一页",JADE,u->neighbors(u,district,part+1));
        page.add("换个街区",MIST,this::towns);
        page.add("回到手册",MIST,this::home);
        if(page.art(p)){
            var scene=new Desk(0);
            scene.text(1,16,district+"   "+(part+1)+" / "+((entries.size()+perPage-1)/perPage),AMBER)
                .text(3,16,"点名字，沿金色光点走",CREAM)
                .text(5,16,"走近后，直接打声招呼",JADE);
            page.painted(p,"找人  ·  "+district,scene,2);
            return;
        }
        page.show(p,"找人  ·  "+district,Material.COMPASS,
            Component.text("点名字开始引路   "+(part+1)+" / "+((entries.size()+perPage-1)/perPage),AMBER),
            Component.text("走到身旁，看着对方说话或打字。想逛商店可右键店主。",CREAM),2,null);
    }

    private void routes(Player p) {
        var page=new Page(p);
        var options=trail.routes(p);
        String state=trail.status(p);
        if(!trail.districts(p).isEmpty())page.add("找人",AMBER,this::towns);
        if(plugin.homes.ready(p))page.add("新手引导",JADE,plugin.homes.pages::guide);
        if(p.getWorld()==plugin.world && Bukkit.getPluginManager().isPluginEnabled("BetonQuest"))
            page.add("南桥夜航簿",AMBER,u->u.performCommand("qdlamp"));
        if(options.contains(Trail.Route.GUILD))
            page.add("今日委托",AMBER,u->u.performCommand("sky commissions"));
        if(Bukkit.getPluginManager().isPluginEnabled("QidengSociety"))
            page.add("灯河故事",AMBER,u->u.performCommand("qidengsociety:folk stories"));
        if(p.getWorld()==plugin.world && Commons.guild())
            page.add("冒险者公会",AMBER,u->u.performCommand("qidengguild:qdguild"));
        for(var r:options) page.add((trail.tracking(p,r.id())?"◆ ":"")+r.title(),
            trail.tracking(p,r.id())?AMBER:CREAM,u->route(u,r));
        if(!state.equals("未追踪")) page.add("停止追踪",CORAL,trail::stop);
        page.add("行旅手册",MIST,this::home);
        if(!options.isEmpty() && page.art(p)) {
            boolean sky=p.getWorld()!=plugin.world;
            String title=sky?"浮空岛":"灯河三镇";
            var map=new Desk(sky?3:2,11).map(sky,state.equals("未追踪")?"择一处地标，沿路前往":state);
            page.painted(p,"任务指引  ·  "+title,map,2);
            return;
        }
        page.show(p,"任务指引  ·  "+(p.getWorld()==plugin.world?"灯河三镇":options.isEmpty()?"旅途":"浮空岛"),
            Material.COMPASS,Component.text(state.equals("未追踪")?"挑一张路签，查看下一步。":state,JADE),
            Component.text(options.isEmpty()?"这里没有可用路签。请返回三镇或浮空岛。":"一次追踪一个地标，抵达后显示提示。",CREAM),2,null);
    }

    private void route(Player p,Trail.Route route) { route(p,route,null); }
    private void route(Player p,Trail.Route route,Correspondents.StoryGoal story) {
        if(!trail.routes(p).contains(route)) { routes(p); return; }
        var page=new Page(p);
        boolean active=trail.tracking(p,route.id(),story);
        String destination=story==null?route.title():story.title()+" · "+story.name();
        String objective=story==null?route.objective():"去找"+story.name()+"，听听对方怎么说";
        String hint=story==null?route.hint():story.place();
        boolean town=p.getWorld()==plugin.world;
        page.key(6,active?"停止追踪":"开始追踪",active?"隐藏方向条":"显示方向和距离，替换旧路签",u->{
            if(story!=null && !story.equals(Messenger.chapter(u,story.lead()))) {
                u.sendMessage("旅程已有新进展。请重新翻开灯河故事。"); return;
            }
            if(trail.tracking(u,route.id(),story)==active && trail.routes(u).contains(route)) trail.toggle(u,route.id(),story);
            else routes(u);
        });
        page.key(2,"换目标","查看当前世界的其他目标",this::routes);
        if(story==null) page.key(8,"居民簿","查阅人物与技能",u->u.performCommand("folk"));
        else page.key(8,"继续故事","核实到场并接着听",u->u.performCommand("qidengsociety:folk stories "+story.lead()));
        page.key(3,"手册","回到行旅手册",this::home);
        page.key(4,"聊天","和玩家联系",this::channels);
        page.key(5,"合卷","关闭，不改变追踪状态",u->{});
        String title="任务指引  ·  "+destination;
        if(!page.art(p)) {
            page.show(p,title,Material.COMPASS,Component.text(objective,AMBER),
                Component.text("抵达后   "+hint,CREAM),3,null);
            return;
        }
        var map=new Desk(town?2:3,17).map(!town,destination);
        map.text(10,20,"此行",Desk.RUST).text(10,53,objective,Desk.INK);
        map.text(12,20,"到达",Desk.RUST).text(12,53,Desk.clip(hint,237),Desk.INK);
        map.center(14,156,active?"正在追踪 · 抬头查看方向":"选中开始追踪，沿光点前往",Desk.SEA);
        page.painted(p,title,map,3);
    }
    void people(Player p) {
        if(loaded(p)) mail.open(p);
        else contacts(p,0);
    }
    private static String badge(Friends.Entry e) {
        return switch(e.kind()) {
            case INCOMING -> "邀请";
            case OUTGOING -> "待复";
            case FRIEND -> e.online()?"好友":"离线";
            case AVAILABLE -> "在线";
        };
    }
    void playerBook(Player p) { contacts(p,0); }
    private void contacts(Player p,int offset) {
        if(!friends.available()) {
            p.sendMessage("好友簿暂不可用。仍可以从聊天窗口选择私聊。"); return;
        }
        var page=new Page(p);
        var list=new ArrayList<>(friends.list(p));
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
                profile(u,e,peer,start);
            });
        }
        if(start>0) page.add("上一页",MIST,u->contacts(u,start-8));
        if(start+8<list.size()) page.add("下一页",MIST,u->contacts(u,start+8));
        page.add("刷新",JADE,u->contacts(u,start));
        page.add("行旅手册",MIST,this::home);
        long online=list.stream().filter(Friends.Entry::online).count();
        long total=list.stream().filter(e->e.kind()==Friends.Kind.FRIEND).count();
        String title="好友簿";
        page.add("居民和伙伴",AMBER,mail::residents);
        page.add("聊天记录",JADE,mail::open);
        page.show(p,title+"    "+(start/8+1)+" / "+Math.max(1,(list.size()+7)/8),Material.NAME_TAG,
            Component.text("好友 "+total+"    ·    可联系 "+online,JADE),
            Component.text(list.isEmpty()?"暂时没有可联系的旅人，稍后再来看看。":
                "点名字私聊或发邀请。双方同意后成为好友。",CREAM),2,null);
    }
    void profile(Player p,Friends.Entry e,Player peer,int start) {
        var page=new Page(p);
        if(e.online()) page.add("私聊",JADE,u->mail.direct(u,e.id(),peer));
        switch(e.kind()) {
            case AVAILABLE -> page.add("加为好友",AMBER,u->act(u,e,"invite"));
            case INCOMING -> {
                page.add("接受邀请",AMBER,u->act(u,e,"accept"));
                page.add("婉拒",MIST,u->act(u,e,"decline"));
            }
            case OUTGOING -> page.add("撤回邀请",CORAL,u->act(u,e,"cancel"));
            case FRIEND -> page.add("移除好友",CORAL,u->confirm(u,e,start));
        }
        page.add("返回好友簿",MIST,u->contacts(u,start));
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
        page.add("保留好友",JADE,u->contacts(u,start));
        page.show(p,"移除好友",Material.PAPER,Component.text(e.name(),AMBER),
            Component.text("会从双方好友簿中移除彼此。重新添加需要再次同意。",CREAM),2,null);
    }
    private void act(Player p,Friends.Entry e,String op) {
        p.sendMessage(Component.text(friends.act(p,e.id(),e.kind(),op),AMBER)
            .append(Component.text(" 〔好友簿〕",JADE).clickEvent(ClickEvent.runCommand("/menu friends"))));
    }

    enum Channel { LOCAL, GLOBAL, DIRECT }

    void channels(Player p) { mail.open(p); }
    static boolean chatEnabled(Player p) {
        return p.getClientOption(ClientOption.CHAT_VISIBILITY)==ClientOption.ChatVisibility.FULL;
    }
    boolean reachable(Player p,UUID id,Player target) {
        if(target==null || friends.visible(p,id)!=target || !chatEnabled(target) || !chatEnabled(p)
                || !p.hasPermission("minecraft.command.msg")) {
            p.sendMessage("对方暂时无法接收私信。");
            return false;
        }
        return true;
    }
    void broadcast(Player p,boolean global) {
        Channel channel=global?Channel.GLOBAL:Channel.LOCAL;
        var page=new Page(p);
        String send=global?"发送到全服":"发送到附近";
        String hint=global?"所有世界的玩家均可听见，每五秒限一次。":"同世界 48 格内可见。注视或叫名仍可与居民单独交谈。";
        TextColor ink=channel==Channel.GLOBAL?AMBER:JADE;
        page.button(0,send,send,ink,142,(u,words)->deliver(u,channel,null,null,words));
        page.add("返回选频道",MIST,this::channels);
        page.show(p,"灯河驿信  ·  "+send,global?Material.GOAT_HORN:Material.FEATHER,Component.text(hint,ink),
            Component.text("请勿发送密码或隐私。切换频道会清空草稿。",MIST),2,"消息");
    }
    boolean compose(Player p,Channel channel,String words) {
        if(!chatEnabled(p)) { p.sendMessage("请先在客户端允许聊天。"); return false; }
        if(words.isBlank() || words.length()>160 || words.startsWith("/") ||
            words.codePoints().anyMatch(c->Character.isISOControl(c) || Character.getType(c)==Character.PRIVATE_USE || Character.getType(c)==Character.FORMAT || c=='§' || c==0x2028 || c==0x2029)) {
            p.sendMessage("请输入 1 至 160 个字符的普通消息。"); return false;
        }
        if(Chat.sensitive(words)) { Chat.warning(p); return false; }
        if(channel==Channel.LOCAL && (words.startsWith("!") || words.startsWith("！"))) {
            p.sendMessage("这条消息没有发出。要向全服喊话，请明确选择全服。"); return false;
        }
        long now=System.nanoTime();
        if(now-sent.getOrDefault(p.getUniqueId(),now-1_000_000_000L)<1_000_000_000L) {
            p.sendMessage("请稍后再发送消息。"); return false;
        }
        sent.put(p.getUniqueId(),now);
        return true;
    }
    void privateMessage(Player p,UUID id,Player target,String words) { deliver(p,Channel.DIRECT,id,target,words); }
    private void deliver(Player p,Channel channel,UUID id,Player target,String words) {
        if(!compose(p,channel,words)) return;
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
                Bukkit.getScheduler().runTask(plugin,()->{ if(ready(u)) mail.direct(u,from,p); });
        },ClickCallback.Options.builder().uses(1).lifetime(Duration.ofMinutes(2)).build()));
        target.sendMessage(Component.text("【私聊】"+p.getName()+"  ",JADE).append(Component.text(words,CREAM)).append(reply));
        p.sendMessage(Component.text("【私聊 → "+target.getName()+"】 ",JADE).append(Component.text(words,CREAM)));
        mail.delivered(p,target,words);
    }
}
