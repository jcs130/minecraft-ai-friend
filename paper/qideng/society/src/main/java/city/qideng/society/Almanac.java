package city.qideng.society;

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
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.event.ClickCallback;
import net.kyori.adventure.text.event.ClickEvent;
import org.bukkit.*;
import org.bukkit.entity.Player;
import org.bukkit.event.*;
import org.bukkit.event.player.PlayerResourcePackStatusEvent;
import org.bukkit.event.player.PlayerSwapHandItemsEvent;
import org.bukkit.inventory.ItemStack;
import net.kyori.adventure.text.format.TextColor;
import static city.qideng.society.Cast.Person;
import static net.kyori.adventure.text.format.NamedTextColor.*;

/** Vanilla, one-use dialogs. Possessing a button is never proof of proximity or identity. */
final class Almanac implements Listener {
    private static final UUID PACK=UUID.fromString("858fe47f-5308-48a3-81f5-ca46ca34d15d");
    private static final String SHA="82206e4aad19b06392263f17f84f053f990a1a32";
    private static final String URL="https://raw.githubusercontent.com/jcs130/minecraft-ai-friend/29f22e318753e000b7a4e4fee70b4ead1d10b4b3/paper/qideng/cloud/release/qideng-folk-26.3.zip";
    private static final List<String> AREAS=List.of("云津里","杉岚宿","白石镇","百工渡");
    private final Set<UUID> requested=new HashSet<>();
    private final Map<UUID,UUID> windows=new HashMap<>();
    private final Map<UUID,Long> clicks=new HashMap<>(),packs=new HashMap<>();
    private final Society plugin;
    private static final TextColor HONEY=TextColor.color(0xffda85), JADE=TextColor.color(0x82e8ce),
        PEARL=TextColor.color(0xf4eee1), MIST=TextColor.color(0xbfcfdc), ROSE=TextColor.color(0xffac9e);
    private static final Map<String,Material> TOKENS=Map.ofEntries(
        Map.entry("r01",Material.LILY_OF_THE_VALLEY),Map.entry("r02",Material.OAK_BOAT),
        Map.entry("r03",Material.WRITABLE_BOOK),Map.entry("r04",Material.AZALEA_LEAVES),
        Map.entry("r05",Material.MAP),Map.entry("r06",Material.CYAN_DYE),
        Map.entry("r07",Material.SPRUCE_PLANKS),Map.entry("r08",Material.LEATHER_BOOTS),
        Map.entry("r09",Material.LANTERN),Map.entry("r10",Material.BREAD),
        Map.entry("r11",Material.STRING),Map.entry("r12",Material.BOOK),
        Map.entry("s00",Material.WHEAT),Map.entry("s01",Material.FEATHER),
        Map.entry("s02",Material.COMPASS),Map.entry("s03",Material.SALMON),
        Map.entry("s04",Material.BREWING_STAND),Map.entry("s10",Material.LOOM),
        Map.entry("s11",Material.BAMBOO),Map.entry("s12",Material.TROPICAL_FISH),
        Map.entry("s13",Material.LEATHER),Map.entry("s14",Material.ANVIL),
        Map.entry("s20",Material.CHAINMAIL_CHESTPLATE),Map.entry("s21",Material.CAMPFIRE),
        Map.entry("s22",Material.CHISELED_STONE_BRICKS),Map.entry("s23",Material.IRON_INGOT),
        Map.entry("s24",Material.LECTERN),Map.entry("smith",Material.BLAST_FURNACE),
        Map.entry("armor",Material.IRON_CHESTPLATE),Map.entry("cleric",Material.AMETHYST_SHARD),
        Map.entry("fletch",Material.FEATHER),Map.entry("sheep",Material.WHITE_WOOL),
        Map.entry("flag",Material.CYAN_BANNER),Map.entry("ward",Material.BOOKSHELF),
        Map.entry("suli",Material.HONEY_BOTTLE),Map.entry("linxi",Material.LANTERN),
        Map.entry("mia",Material.PAPER),Map.entry("vera",Material.WRITABLE_BOOK),
        Map.entry("barton",Material.ANVIL),Map.entry("allen",Material.GOLDEN_APPLE));

    @EventHandler(priority=EventPriority.HIGH,ignoreCancelled=true)
    public void shortcut(PlayerSwapHandItemsEvent e) {
        Player p=e.getPlayer();
        if(!p.isSneaking() || !p.getInventory().getItemInMainHand().getType().isAir()
                || !p.getInventory().getItemInOffHand().getType().isAir() || !plugin.ready(p)) return;
        e.setCancelled(true);
        var ground=plugin.target(p,true);
        var who=ground!=null?ground.person():plugin.island==null?null:plugin.island.nearby(p,null);
        command(p,who==null?new String[0]:new String[]{who.id()});
    }
    Almanac(Society plugin) { this.plugin=plugin; }
    void invalidate(UUID id) { windows.remove(id); }
    void leave(Player p) {
        var id=p.getUniqueId();
        requested.remove(id); windows.remove(id); clicks.remove(id); packs.remove(id);
    }

    private void pack(Player p,boolean off) {
        var id=p.getUniqueId();
        if(plugin.faces==null) { p.sendMessage("本服暂未启用居民外观。"); return; }
        if(off) {
            requested.remove(id);
            plugin.faces.pack(p,false);
            p.removeResourcePack(PACK);
            p.sendMessage("已恢复原版人物与职业配色。");
            return;
        }
        if(plugin.faces.loaded(p)) { p.sendMessage("灯河百相已启用。可在居民簿关闭衣装。"); return; }
        long now=System.currentTimeMillis();
        if(packs.getOrDefault(id,0L)>now) { p.sendMessage("请稍后重试。"); return; }
        packs.put(id,now+3000);
        requested.add(id);
        p.addResourcePack(PACK,URL,HexFormat.of().parseHex(SHA),
            "灯河百相 · 34 套原创居民衣装，约 72 KiB，来自 GitHub。可选，拒绝不影响交谈与交易。",false);
    }
    @EventHandler public void status(PlayerResourcePackStatusEvent e) {
        if(!PACK.equals(e.getID()) || plugin.faces==null) return;
        var p=e.getPlayer();
        if(!requested.contains(p.getUniqueId())) return;
        switch(e.getStatus()) {
            case ACCEPTED, DOWNLOADED -> {}
            case SUCCESSFULLY_LOADED -> {
                if(!plugin.ready(p) || plugin.faces.loaded(p)) return;
                plugin.faces.pack(p,true);
                p.sendMessage("灯河百相已启用。可在居民簿关闭衣装。");
            }
            default -> {
                requested.remove(p.getUniqueId());
                plugin.faces.pack(p,false);
                if(plugin.ready(p)) p.sendMessage("居民资源包未启用，沿用原版人物与职业配色。");
            }
        }
    }
    private Person find(String text) {
        if(text==null || text.isBlank()) return null;
        var a=plugin.actors.get(text);
        if(a!=null) return a.person();
        for(var person:plugin.cast.directory.values())
            if(person.id().equalsIgnoreCase(text) || person.name().equals(text)) return person;
        return null;
    }
    void command(Player p,String[] args) {
        var id=p.getUniqueId();
        long now=System.currentTimeMillis();
        if(clicks.getOrDefault(id,0L)>now) {
            p.sendActionBar(Component.text("请稍候再操作居民簿。",YELLOW));
            return;
        }
        clicks.put(id,now+240);
        String action=args.length>0?args[0]:"list";
        switch(action) {
            case "pack" -> pack(p,args.length>1 && "off".equalsIgnoreCase(args[1]));
            case "forget" -> {
                var person=args.length>1?find(args[1]):null;
                if(args.length>2 || args.length==2 && person==null) {
                    p.sendMessage("请指定一位居民，例如 /folk forget 木槿。"); return;
                }
                confirm(p,person);
            }
            case "list" -> directory(p,"云津里");
            case "news" -> gazette(p);
            case "near" -> {
                var stage=plugin.island==null?null:plugin.island.nearby(p,null);
                if(stage!=null) { page(p,stage); return; }
                var a=plugin.target(p,true);
                if(a==null) a=plugin.target(p,false);
                if(a==null) p.sendMessage("请走近一位居民再试。");
                else page(p,a.person());
            }
            case "talk" -> {
                var person=args.length>1?find(args[1]):null;
                if(person==null) { p.sendMessage("例如 /folk talk 木槿 还记得我吗"); return; }
                if(args.length==2) { page(p,person); return; }
                String question=String.join(" ",Arrays.copyOfRange(args,2,args.length));
                if(person.island()) plugin.island.speak(p,person,question);
                else plugin.life.speak(p,plugin.actors.get(person.id()),question,false);
            }
            case "memory" -> memories(p,args.length>1?args[1]:null);
            default -> {
                Person person=find(action);
                if(person!=null) page(p,person);
                else if(AREAS.contains(action) || action.equals("浮空岛") && plugin.island!=null) directory(p,action);
                else directory(p,"云津里");
            }
        }
    }
    private final class Page {
        final UUID id,nonce=UUID.randomUUID();
        final List<ActionButton> actions=new ArrayList<>();
        Page(Player p) { id=p.getUniqueId(); windows.put(id,nonce); }
        void add(String title,BiConsumer<Player,String> callback) {
            var action=DialogAction.customClick((view,audience)->{
                if(!(audience instanceof Player p) || !id.equals(p.getUniqueId()) || !plugin.isEnabled()) return;
                String words=view.getText("words");
                Bukkit.getScheduler().runTask(plugin,()->{
                    if(windows.remove(id,nonce) && plugin.ready(p)) callback.accept(p,words==null?"":words.strip());
                });
            },ClickCallback.Options.builder().uses(1).lifetime(Duration.ofSeconds(90)).build());
            TextColor ink=title.startsWith("说给") || title.startsWith("◆") ? HONEY
                :title.startsWith("语音") || title.startsWith("听一段") || title.contains("捎信") ? JADE
                :title.startsWith("清除") || title.startsWith("确认清除") ? ROSE
                :title.equals("合卷") || title.startsWith("返回") ? MIST : PEARL;
            actions.add(ActionButton.create(Component.text(title,ink),null,140,action));
        }
        void show(Player p,String title,String story,boolean input) {
            show(p,title,List.of(DialogBody.plainMessage(Component.text(story,PEARL),290)),input,2);
        }
        void voice(Player p) {
            add(plugin.voice.talking(p)?"语音 · 正在交谈":"语音 · 设置",(u,w)->plugin.voice.openPanel(u));
        }
        void show(Player p,String title,List<DialogBody> body,boolean input,int columns) {
            var base=DialogBase.builder(Component.text(title,HONEY).decorate(net.kyori.adventure.text.format.TextDecoration.BOLD)).pause(false).canCloseWithEscape(true).body(body);
            if(input) base.inputs(List.of(DialogInput.text("words",285,Component.text("悄悄说  ·  仅对方听见",JADE),true,"",80,null)));
            p.showDialog(Dialog.create(factory->factory.empty().base(base.build())
                .type(DialogType.multiAction(actions,null,columns))));
        }
    }
    private void directory(Player p,String district) {
        var menu=new Page(p);
        for(String d:AREAS) menu.add((district.equals(d)?"◆ ":"")+d,(u,w)->directory(u,d));
        if(plugin.island!=null) menu.add((district.equals("浮空岛")?"◆ ":"")+"浮空岛",(u,w)->directory(u,"浮空岛"));
        menu.add("眼前的人",(u,w)->command(u,new String[]{"near"}));
        for(var person:plugin.cast.directory.values()) if(person.district().equals(district))
            menu.add(person.title(),(u,w)->page(u,person));
        menu.add("灯河镇报",(u,w)->gazette(u));
        menu.add("我的交往记录",(u,w)->memories(u,null));
        boolean enabled=plugin.faces!=null && plugin.faces.loaded(p);
        menu.add(enabled?"关闭居民衣装":"可选衣装 · 72 KiB",(u,w)->pack(u,enabled));
        menu.voice(p);
        menu.add("合卷",(u,w)->{});
        menu.show(p,"灯河百相 · "+district,List.of(token(Material.LANTERN,
            Component.text("走近后看着对方打字，或先叫名字。",JADE)
            .append(Component.text("\n双手空着时，潜行加交换副手键可翻开居民簿。",MIST)))),false,2);
    }
    private void gazette(Player p) {
        var menu=new Page(p);
        var entries=plugin.diary.recent(plugin.cast,null,6);
        StringBuilder text=new StringBuilder("只记居民之间的公开往来，每对街坊列最近一件事。");
        if(entries.isEmpty()) text.append("\n\n今天还没收着消息。去街口走走，或请工匠拜访朋友吧。");
        for(var row:entries) text.append("\n\n").append(row.text(plugin.cast));
        if(!entries.isEmpty()) {
            for(String id:List.of(entries.getFirst().a(),entries.getFirst().b())) {
                var person=plugin.cast.directory.get(id);
                menu.add("认识"+person.name(),(u,w)->page(u,person));
            }
        }
        menu.add("返回名录",(u,w)->directory(u,"云津里"));
        menu.add("合卷",(u,w)->{});
        menu.show(p,plugin.island==null?"灯河镇报 · 三镇一渡":"灯河镇报 · 三镇一渡与浮空岛",text.toString(),false);
    }
    private String locate(Person x) {
        if(x.island()) return plugin.island.locate(x);
        if(x.dock()) return "东桥尽头的铜钟旁";
        int i=x.index()%4;
        int center=switch(x.district()) { case "杉岚宿"->-112;case "白石镇"->112;default->0; };
        if(x.shop() && !x.distant()) return "铺子在 X "+Cast.x(x)+"  Z "+Cast.z(x)+" 附近";
        if(x.walker()) return "常走 X "+(center+(i%2==0?1:-1)*(i<2?4:5))+"  Z "+(i<2?"5 至 13":"22 至 28");
        return x.district();
    }
    private static DialogBody token(Material icon,Component label) {
        return DialogBody.item(new ItemStack(icon),DialogBody.plainMessage(label,206),false,false,28,28);
    }
    private static Component note(String label,String value) {
        return Component.text(label+"  ",JADE).append(Component.text(value,PEARL));
    }
    private void page(Player p,Person x) {
        var a=plugin.actors.get(x.id());
        boolean near=x.island()?plugin.island.nearby(p,x)!=null:plugin.near(p,a);
        var friend=plugin.cast.directory.get(x.friend());
        var memory=plugin.diary.get(x.id(),Life.key(p));
        var life=plugin.life;
        var body=new ArrayList<DialogBody>();
        var place=Component.text(x.district()+"  ·  "+locate(x),HONEY)
            .append(Component.text("\n"+(near?"在你身边":"人物小传")+"  ·  "+x.nature(),MIST));
        body.add(token(TOKENS.getOrDefault(x.key(),Material.LANTERN),place));
        body.add(DialogBody.plainMessage(Component.text(x.story(),PEARL),232));
        var notes=note("心愿",x.wish());
        String goal=life.goal(x);
        if(!goal.equals(x.wish())) notes=notes.appendNewline().append(note("今日",goal));
        if(near) notes=notes.appendNewline().append(note("这会儿",life.schedule(x,p.getWorld().getTime())));
        notes=notes.appendNewline().append(note("与你",memory.visits()==0?"还没聊过":memory.describe()));
        body.add(DialogBody.plainMessage(notes,286));
        var menu=new Page(p);
        if(near && x.island()) {
            menu.add("说给"+x.name()+"听",(u,w)->plugin.island.speak(u,x,w));
            menu.add("听一段往事",(u,w)->plugin.island.speak(u,x,"能讲一段你的故事吗"));
            if(friend!=null) {
                menu.add("请给"+friend.name()+"捎信",(u,w)->plugin.island.letter(u,x));
                menu.add("指指"+friend.name()+"的位置",(u,w)->plugin.island.speak(u,x,"请指一下你那位朋友的方向"));
            }
            menu.add("打开私聊窗口",(u,w)->plugin.island.speak(u,x,""));
        } else if(near) {
            menu.add("说给"+x.name()+"听",(u,w)->plugin.life.speak(u,a,w,false));
            menu.add("听一段往事",(u,w)->plugin.life.speak(u,a,"能讲一段你的故事吗",false));
            if(friend!=null) menu.add(x.dock()?"去找"+friend.name():"捎信给"+friend.name(),
                (u,w)->plugin.life.invite(u,a));
        } else body.add(DialogBody.plainMessage(Component.text("见面时看着对方打字，或先叫名字。",MIST),286));
        menu.voice(p);
        menu.add("今日手记",(u,w)->journal(u,x));
        if(friend!=null) menu.add("认识"+friend.name(),(u,w)->page(u,friend));
        if(memory.visits()>0) menu.add("清除与"+x.name()+"的记录",(u,w)->confirm(u,x));
        menu.add("返回名录",(u,w)->directory(u,x.distant()?"云津里":x.district()));
        menu.add("合卷",(u,w)->{});
        menu.show(p,x.title(),body,near,2);
    }
    private void journal(Player p,Person x) {
        var menu=new Page(p);
        var notes=new ArrayList<DialogBody>();
        notes.add(token(Material.WRITABLE_BOOK,note("今晨",plugin.life.chapter(x))));
        notes.add(DialogBody.plainMessage(note("想做的事",plugin.life.goal(x)),286));
        for(var row:plugin.diary.recent(plugin.cast,x.id(),3))
            notes.add(DialogBody.plainMessage(note("街坊",row.text(plugin.cast)),286));
        menu.add("返回小传",(u,w)->page(u,x));
        menu.add("灯河镇报",(u,w)->gazette(u));
        menu.show(p,x.name()+" · 今日手记",notes,false,2);
    }
    private void memories(Player p,String only) {
        Person selected=find(only);
        if(only!=null && selected==null) { p.sendMessage("没有找到这位居民。"); return; }
        var people=new LinkedHashMap<>(plugin.cast.directory);
        plugin.actors.values().forEach(a->people.put(a.id(),a.person()));
        p.sendMessage(Component.text("与你的往来 · 仅你可见",GOLD));
        int count=0;
        for(Person x:people.values()) {
            if(selected!=null && !selected.equals(x)) continue;
            var m=plugin.diary.get(x.id(),Life.key(p));
            if(m.visits()==0) continue;
            p.sendMessage(Component.text(x.name()+"　"+m.describe(),AQUA).clickEvent(ClickEvent.runCommand("/folk "+x.id())));
            count++;
        }
        if(count==0) p.sendMessage("这里还没有交往记录。");
        String which=selected==null?"所有居民":selected.name();
        p.sendMessage(Component.text("「清除"+which+"对我的交往记录」",GRAY)
            .clickEvent(ClickEvent.runCommand("/folk forget"+(selected==null?"":" "+selected.id()))));
    }
    private void confirm(Player p,Person only) {
        var menu=new Page(p);
        menu.add("保留记录",(u,w)->{});
        menu.add("确认清除",(u,w)->{
            var id=u.getUniqueId();
            String role=only==null?null:only.id();
            plugin.life.forget(id,role);
            if(plugin.island!=null && (only==null || only.island())) plugin.island.forget(u,only);
            if(only==null) plugin.residents.forgetVisitor(u);
            else {
                var a=plugin.actors.get(role);
                if(only.walker()) plugin.residents.forgetVisitor(u,role);
                if(only.shop() && a!=null) plugin.residents.forgetVisitor(u,plugin.residents.characterId(a.uuid()));
            }
            String name=only==null?"居民":only.name();
            plugin.diary.forget(Life.key(u),role).thenAccept(ok->{
                if(plugin.isEnabled()) Bukkit.getScheduler().runTask(plugin,()->{
                    if(plugin.ready(u)) u.sendMessage(ok?"已清除"+name+"对你的交往记录。":"保存失败，请稍后再次清除。");
                });
            });
        });
        String scope=only==null?"三镇、商铺、工坊和浮空岛":only.title();
        menu.show(p,"清除居民记忆","删除"+scope+"与你的所有交往记录，无法撤销。"
            +"其他玩家、伙伴、交易和居民彼此的经历都会保留。",false);
    }
}
