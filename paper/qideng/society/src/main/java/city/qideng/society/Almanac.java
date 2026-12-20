package city.qideng.society;

import city.qideng.ui.Painted;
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
    private static final UUID PACK=UUID.fromString("2c311509-64f8-5fe6-9ae8-973a3951898a");
    private static final String SHA="ee228984433ebebe36bc6e90ba89ec4a8484d395";
    private static final String URL="https://raw.githubusercontent.com/jcs130/minecraft-ai-friend/b46a6744814260e7bd8b47b21632ac10cc984b95/paper/qideng/cloud/release/qideng-folk-26.3.zip";
    private static final List<String> AREAS=List.of("云津里","杉岚宿","白石镇","百工渡");
    private final Set<UUID> requested=new HashSet<>(), offered=new HashSet<>();
    // Optional at the Minecraft prompt. Never re-open a declined pack in this session.
    void welcome() {
        for(var p:Bukkit.getOnlinePlayers()) {
            if(!plugin.ready(p) || !offered.add(p.getUniqueId())) continue;
            if(!p.getPersistentDataContainer().has(new NamespacedKey(plugin,"skip_art")))
                pack(p,false);
        }
    }
    private final Map<UUID,UUID> windows=new HashMap<>();
    private final Map<UUID,Long> clicks=new HashMap<>(),packs=new HashMap<>();
    private final Society plugin;
    private static final TextColor HONEY=TextColor.color(0xffdc91), JADE=TextColor.color(0x9ef1de),
        PEARL=TextColor.color(0xfff4de), MIST=TextColor.color(0xbcd3df), ROSE=TextColor.color(0xffac9e);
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
        p.removeMetadata(Painted.LOADED,plugin);
        offered.remove(id); requested.remove(id); windows.remove(id); clicks.remove(id); packs.remove(id);
    }

    private void pack(Player p,boolean off) {
        var id=p.getUniqueId();
        if(plugin.faces==null) { p.sendMessage("本服暂未启用居民外观。"); return; }
        offered.add(id);
        var skip=new NamespacedKey(plugin,"skip_art");
        if(off) {
            p.getPersistentDataContainer().set(skip,org.bukkit.persistence.PersistentDataType.BYTE,(byte)1);
            requested.remove(id);
            plugin.faces.pack(p,false); p.removeMetadata(Painted.LOADED,plugin);
            p.removeResourcePack(PACK);
            p.sendMessage("已恢复原版人物与职业配色。");
            return;
        }
        if(plugin.faces.loaded(p)) { p.sendMessage("灯河百相已启用。可在居民簿关闭衣装。"); return; }
        long now=System.currentTimeMillis();
        if(packs.getOrDefault(id,0L)>now) { p.sendMessage("请稍后重试。"); return; }
        packs.put(id,now+3000);
        p.getPersistentDataContainer().remove(skip);
        requested.add(id);
        p.addResourcePack(PACK,URL,HexFormat.of().parseHex(SHA),
            "栖灯云城 · 立绘对话、伙伴皮肤与任务界面，约 15 MiB。可拒绝，仍能玩文字版。",false);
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
                if(plugin.faces.loaded(p)) p.setMetadata(Painted.LOADED,new org.bukkit.metadata.FixedMetadataValue(plugin,true));
                p.sendMessage(Component.text("灯河百相已启用。看着街坊说话或打字，右键可单独聊。",PEARL)
                    .append(Component.text(" 〔语音〕",JADE).clickEvent(ClickEvent.runCommand("/qdvoice panel")))
                    .append(Component.text(" 〔衣橱〕",HONEY).clickEvent(ClickEvent.runCommand("/qdysm"))));
            }
            default -> {
                requested.remove(p.getUniqueId());
                plugin.faces.pack(p,false); p.removeMetadata(Painted.LOADED,plugin);
                if(plugin.ready(p)) p.sendMessage(Component.text("居民资源包未启用，当前是简洁界面。",MIST)
                    .append(Component.text(" 〔重试立绘和皮肤〕",JADE).clickEvent(ClickEvent.runCommand("/folk pack"))));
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
            case "stories" -> {
                var c=args.length==2?plugin.stories.forPerson(p,find(args[1])):null;
                if(c==null) plugin.stories.index(p); else plugin.stories.open(p,c);
            }
            case "pack" -> pack(p,args.length>1 && "off".equalsIgnoreCase(args[1]));
            case "detail" -> {
                var x=args.length==2?find(args[1]):null;
                if(x!=null) detail(p,x); else p.sendMessage("请指定一位居民。");
            }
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
            case "chat" -> {
                var x=args.length==2?find(args[1]):null;
                if(x!=null) whisper(p,x);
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
    final class Page {
        final UUID id,nonce=UUID.randomUUID();
        final List<ActionButton> actions=new ArrayList<>();
        Page(Player p) { id=p.getUniqueId(); windows.put(id,nonce); }
        Painted.Tab tab(int icon,String label,String tip,java.util.function.Consumer<Player> action) {
            var click=DialogAction.customClick((view,audience)->{
                if(!(audience instanceof Player p) || !id.equals(p.getUniqueId()) || !plugin.isEnabled()) return;
                Bukkit.getScheduler().runTask(plugin,()->{
                    if(windows.remove(id,nonce) && plugin.ready(p)) action.accept(p);
                });
            },ClickCallback.Options.builder().uses(1).lifetime(Duration.ofSeconds(90)).build());
            return new Painted.Tab(icon,label,tip,ClickEvent.custom(click.id(),click.additions()));
        }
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
    void directory(Player p,String district) {
        var menu=new Page(p);
        if(plugin.guild()!=null) menu.add("公会西街",(u,w)->directory(u,"公会西街"));
        for(String d:AREAS) menu.add((district.equals(d)?"◆ ":"")+d,(u,w)->directory(u,d));
        if(plugin.island!=null) menu.add((district.equals("浮空岛")?"◆ ":"")+"浮空岛",(u,w)->directory(u,"浮空岛"));
        if(Bukkit.getPluginManager().isPluginEnabled("QidengCommons"))
            menu.add("行旅手册 · 任务与好友",(u,w)->u.performCommand("qidengcommons:menu"));
        menu.add("眼前的人",(u,w)->command(u,new String[]{"near"}));
        for(var person:plugin.cast.directory.values()) if(person.district().equals(district))
            menu.add(person.title(),(u,w)->page(u,person));
        menu.add("灯河故事",(u,w)->plugin.stories.index(u));
        menu.add("灯河镇报",(u,w)->gazette(u));
        menu.add("我的交往记录",(u,w)->memories(u,null));
        boolean enabled=plugin.faces!=null && plugin.faces.loaded(p);
        menu.add(enabled?"关闭图绘与衣装":"启用图绘与衣装",(u,w)->pack(u,enabled));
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
    static int laneX(Person x) {
        int lane=x.index()%4;
        return (lane%2==0?1:-1)*(lane<2?4:5);
    }
    static int laneZ(Person x) { return x.index()%4<2?9:25; }
    String locate(Person x) {
        if(x.clerk()) return x.id().equals("alia")?"西街大厅 -44 75 -12":"试炼塔 -40 91 -68";
        if(x.island()) return plugin.island.locate(x);
        if(x.dock()) return "东桥尽头的铜钟旁";
        int center=switch(x.district()) { case "杉岚宿"->-112;case "白石镇"->112;default->0; };
        if(x.shop() && !x.distant()) return "铺子在 X "+Cast.x(x)+"  Z "+Cast.z(x)+" 附近";
        if(x.walker()) return "常走 X "+(center+laneX(x))+"  Z "+(laneZ(x)==9?"5 至 13":"22 至 28");
        return x.district();
    }
    private static DialogBody token(Material icon,Component label) {
        return DialogBody.item(new ItemStack(icon),DialogBody.plainMessage(label,206),false,false,28,28);
    }
    private static Component note(String label,String value) {
        return Component.text(label+"  ",JADE).append(Component.text(value,PEARL));
    }
    private enum Section { PERSON, SKILL, QUEST }
    void page(Player p,Person x) {
        if(x.clerk()) { var door=plugin.guild(); if(door!=null) door.open(p,x.id()); return; }
        section(p,x,Section.PERSON);
    }
    // Fixed links into the live itinerary. Commons rechecks the destination before tracking.
    private String guide(Person x) {
        if(x.distant() || !Bukkit.getPluginManager().isPluginEnabled("QidengCommons")) return null;
        String id=switch(x.key()) {
            case "r01" -> "mentor";
            case "r02","r03","r04","r09","r10","r11","r12" -> "lamp";
            case "linxi","mia" -> "npc_mia";
            case "vera" -> "stargaze_altar";
            case "suli" -> "npc_suli";
            case "allen","barton" -> "npc_allen";
            default -> switch(x.district()) {
                case "云津里" -> "village";
                case "杉岚宿" -> "cherry";
                case "白石镇" -> "plains";
                default -> "yard";
            };
        };
        if(id.equals("lamp") && Bukkit.getPluginManager().isPluginEnabled("BetonQuest")) return "qdlamp";
        return "qidengcommons:menu journey "+(id.equals("lamp")?"village":id);
    }
    private void section(Player p,Person x,Section section) {
        String link=section==Section.QUEST?guide(x):null;
        String label="qdlamp".equals(link)?"夜航簿":"任务指引";
        var lesson=switch(section) {
            case SKILL -> Lessons.skill(x);
            case QUEST -> Lessons.quest(x);
            case PERSON -> null;
        };
        Chapter chapter=plugin.stories.forPerson(p,x);
        if(plugin.faces==null || !plugin.faces.loaded(p) || !Folio.supported(x)) {
            if(lesson==null) { detail(p,x); return; }
            var plain=new Page(p);
            var door=plugin.guild();
            if(door!=null && section==Section.QUEST && !x.distant()) plain.add("委托与买卖",(u,w)->door.open(u,x.id()));
            if(section==Section.QUEST && chapter!=null) plain.add("人物故事",(u,w)->plugin.stories.open(u,chapter));
            if(link!=null) plain.add(label,(u,w)->u.performCommand(link));
            plain.add("返回小传",(u,w)->page(u,x));
            boolean skill=section==Section.SKILL;
            plain.add(skill?"任务介绍":"技能介绍",(u,w)->section(u,x,skill?Section.QUEST:Section.SKILL));
            plain.show(p,x.name()+" · "+lesson.title(),lesson.subtitle()+"\n\n"+
                String.join("\n",lesson.lines())+"\n\n"+lesson.guidance(),false);
            return;
        }
        var a=plugin.actors.get(x.id());
        boolean near=x.island()?plugin.island.nearby(p,x)!=null:plugin.near(p,a);
        var menu=new Page(p);
        var tabs=new ArrayList<Painted.Tab>();
        if(lesson!=null) {
            tabs.add(menu.tab(6,"小传","回到"+x.name()+"的画册",u->page(u,x)));
        } else if(near) {
            tabs.add(menu.tab(0,"悄悄说","打开私聊输入框，只有"+x.name()+"能听到",u->whisper(u,x)));
        } else {
            tabs.add(canGuide(p,x)? menu.tab(6,"带我去",locate(x),u->guideTo(u,x))
                :menu.tab(6,"去哪里",locate(x),u->detail(u,x)));
        }
        var door=plugin.guild();
        tabs.add(section==Section.QUEST && door!=null && !x.distant()
            ?menu.tab(2,"委托","本人委托、收购与货单",u->door.open(u,x.id()))
            :section==Section.SKILL?menu.tab(8,"手记","今日手记与街坊往来",u->journal(u,x)):
            menu.tab(1,"技能",Lessons.skill(x).title(),u->section(u,x,Section.SKILL)));
        tabs.add(section==Section.QUEST?menu.tab(8,"手记","今日手记与街坊往来",u->journal(u,x)):
            menu.tab(2,"任务",Lessons.quest(x).title(),u->section(u,x,Section.QUEST)));
        tabs.add(section==Section.PERSON && !x.distant() && Bukkit.getPluginManager().isPluginEnabled("QidengCommons")
            ?menu.tab(3,"通信","加好友、写信或查看同行邀约",u->u.performCommand("qidengcommons:menu connect "+x.id()))
            :link==null?menu.tab(3,"语音","查看收听与交谈设置",u->plugin.voice.openPanel(u)):
            menu.tab(5,label,"查看地点或翻开故事，不会自动接单",u->u.performCommand(link)));
        tabs.add(chapter!=null && section!=Section.SKILL
            ?menu.tab(4,"故事",chapter.title(),u->plugin.stories.open(u,chapter))
            :menu.tab(4,"名录","翻看"+x.district()+"的居民",u->directory(u,x.district())));
        tabs.add(menu.tab(5,"更多","完整小传、交往记录与其他操作",u->detail(u,x)));
        Folio.show(p,x,near,locate(x),tabs,lesson,section==Section.SKILL);
    }
    private void whisper(Player p,Person x) {
        chat(p,x,null);
    }
    // Capture the page only during the originating main-thread submit. Ordinary speech never opens a page.
    private UUID submitting;
    UUID dialogStamp(Player p) {
        return submitting!=null && submitting.equals(windows.get(p.getUniqueId()))?submitting:null;
    }
    private void say(Player p,Person x,Society.Actor a,String words) {
        var ticket=UUID.randomUUID();
        windows.put(p.getUniqueId(),ticket);
        submitting=ticket;
        try {
            if(x.island()) plugin.island.speak(p,x,words);
            else plugin.life.speak(p,a,words,false);
        } finally { submitting=null; }
    }
    void resume(Player p,Person x,UUID ticket,String line) {
        if(ticket==null || !windows.remove(p.getUniqueId(),ticket) || !plugin.ready(p)
                || p.getOpenInventory().getTopInventory().getType()!=org.bukkit.event.inventory.InventoryType.CRAFTING) return;
        chat(p,x,line);
    }
    void chat(Player p,Person x,String line) {
        var a=plugin.actors.get(x.id());
        if(!(x.island()?plugin.island.nearby(p,x)!=null:plugin.near(p,a))) {
            p.sendMessage("等走近"+x.name()+"再聊吧。");
            return;
        }
        var menu=new Page(p);
        String words=line==null?"你好，我是"+x.name()+"。今天想聊点什么？":line;
        menu.add("说给"+x.name()+"听",(u,w)->{
            if(w.isBlank()) { chat(u,x,words); return; }
            say(u,x,a,w);
        });
        menu.add("最近在忙什么？",(u,w)->say(u,x,a,"最近在忙什么？"));
        menu.add("听一段往事",(u,w)->say(u,x,a,"能讲一段你的故事吗"));
        menu.add("告别",(u,w)->plugin.voice.finishGreeting(u));
        var body=plugin.faces!=null && plugin.faces.loaded(p) && Folio.supported(x)
            ?Folio.chat(x,words):token(TOKENS.getOrDefault(x.key(),Material.LANTERN),Component.text(words,PEARL));
        menu.show(p,x.title(),List.of(body),true,2);
    }
    private boolean canGuide(Player p,Person x){
        return !x.distant() && !x.companion() && p.hasPermission("qideng.travel")
            && Bukkit.getPluginManager().isPluginEnabled("QidengCommons");
    }
    private void guideTo(Player p,Person x){
        if(!canGuide(p,x) || !plugin.ready(p))return;
        p.closeInventory();
        p.performCommand("qidengcommons:menu find "+x.id());
    }
    private void detail(Player p,Person x) {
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
        Chapter chapter=plugin.stories.forPerson(p,x);
        var door=plugin.guild();
        if(door!=null && !x.distant()) menu.add("委托与买卖",(u,w)->door.open(u,x.id()));
        if(chapter!=null) menu.add("人物故事",(u,w)->plugin.stories.open(u,chapter));
        if(!x.distant() && Bukkit.getPluginManager().isPluginEnabled("QidengCommons"))
            menu.add("加好友 · 写信",(u,w)->u.performCommand("qidengcommons:menu connect "+x.id()));
        if(canGuide(p,x))menu.add("带我去找"+x.name(),(u,w)->guideTo(u,x));
        menu.add("今日手记",(u,w)->journal(u,x));
        if(Folio.supported(x)) {
            menu.add("技能介绍",(u,w)->section(u,x,Section.SKILL));
            menu.add("任务介绍",(u,w)->section(u,x,Section.QUEST));
        }
        if(friend!=null) menu.add("认识"+friend.name(),(u,w)->page(u,friend));
        if(memory.visits()>0) menu.add("清除与"+x.name()+"的记录",(u,w)->confirm(u,x));
        menu.add("返回名录",(u,w)->directory(u,x.distant()?"云津里":x.district()));
        if(plugin.faces!=null && Folio.supported(x)) {
            if(!plugin.faces.loaded(p)) menu.add("启用图绘与衣装",(u,w)->pack(u,false));
            else menu.add("返回画册",(u,w)->page(u,x));
        }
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
        menu.add("灯河故事",(u,w)->plugin.stories.index(u));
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
