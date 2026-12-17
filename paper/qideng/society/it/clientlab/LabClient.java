package city.qideng.lab;

import java.nio.file.*;
import net.fabricmc.api.ClientModInitializer;
import net.fabricmc.fabric.api.client.event.lifecycle.v1.ClientTickEvents;
import net.minecraft.client.Minecraft;
import net.minecraft.client.Screenshot;
import net.minecraft.world.entity.decoration.Mannequin;
import net.minecraft.client.multiplayer.ServerData;
import java.util.UUID;
import org.lwjgl.sdl.SDLVideo;

public final class LabClient implements ClientModInitializer {
    final LabPad pad=LabPad.fixture();
    boolean registered;
    long joined;
    long watchUntil;
    String focus="";
    long start=System.nanoTime();
    String prev="";
    private static void info(String s){System.out.println("QDLAB "+s);}
    // Invoked only by the optional satchel fixture. Never simulate a press by
    // changing a slot locally. Report the actual container and carried stack.
    private static void satchel(Minecraft c,String task) {
        if(!(c.gui.screen() instanceof net.minecraft.client.gui.screens.inventory.AbstractContainerScreen<?> ui)
                || c.player.containerMenu.slots.size()!=90 || !ui.getTitle().getString().contains("行囊"))
            throw new IllegalStateException("expected companion satchel");
        var menu=c.player.containerMenu;
        int hovered=-1;
        try {
            var field=net.minecraft.client.gui.screens.inventory.AbstractContainerScreen.class.getDeclaredField("hoveredSlot");
            if(field.trySetAccessible() && field.get(ui) instanceof net.minecraft.world.inventory.Slot slot)
                hovered=slot.index;
        } catch(ReflectiveOperationException unavailable) { /* The fixture can report a game-mode fallback. */ }
        if(!task.equals("satchel-read")) {
            int slot=task.equals("satchel-inject-equip")?46:36;
            c.gameMode.handleContainerInput(menu.containerId,slot,0,net.minecraft.world.inventory.ContainerInput.PICKUP,c.player);
        }
        int items=0;
        for(int i=36;i<=53;i++) if(!menu.getSlot(i).getItem().isEmpty()) items++;
        info("satchel "+task+" hover="+hovered+" items="+items+" cursorEmpty="+menu.getCarried().isEmpty()
                +" window="+menu.containerId+" state="+menu.getStateId());
    }
    private static net.minecraft.client.gui.components.AbstractWidget locate(
            net.minecraft.client.gui.components.events.GuiEventListener item,String caption) {
        if(item instanceof net.minecraft.client.gui.components.AbstractButton w
            && w.getMessage().getString().contains(caption)) return w;
        if(item instanceof net.minecraft.client.gui.components.events.ContainerEventHandler container)
            for(var child:container.children()) {
                var found=locate(child,caption);
                if(found!=null) return found;
            }
        return null;
    }
    private static void inspectPad(net.minecraft.client.gui.components.events.GuiEventListener item) {
        if(item instanceof net.minecraft.client.gui.components.AbstractButton b && b.active && b.visible)
            info("button "+b.getX()+" "+b.getY()+" "+b.isFocused()+" "+b.getMessage().getString());
        if(item instanceof net.minecraft.client.gui.components.events.ContainerEventHandler container)
            for(var child:container.children()) inspectPad(child);
    }
    private static void focused(net.minecraft.client.gui.components.events.GuiEventListener item,String shot) {
        if(item instanceof net.minecraft.client.gui.components.AbstractButton button && button.isFocused())
            info("selected "+shot+" "+button.getMessage().getString());
        if(item instanceof net.minecraft.client.gui.components.events.ContainerEventHandler container)
            for(var child:container.children()) focused(child,shot);
    }
    private static net.minecraft.client.gui.components.EditBox input(
            net.minecraft.client.gui.components.events.GuiEventListener item) {
        if(item instanceof net.minecraft.client.gui.components.EditBox box) return box;
        if(item instanceof net.minecraft.client.gui.components.events.ContainerEventHandler container)
            for(var child:container.children()) {
                var field=input(child);
                if(field!=null) return field;
            }
        return null;
    }
    private static int top(net.minecraft.client.gui.components.events.GuiEventListener item) {
        if(item instanceof net.minecraft.client.gui.components.FocusableTextWidget w && w.getWidth()>245) return w.getY()+4;
        if(item instanceof net.minecraft.client.gui.components.events.ContainerEventHandler container) {
            for(var child:container.children()) {
                int y=top(child);
                if(y>=0) return y;
            }
        }
        return -1;
    }
    private static void hit(Minecraft c,net.minecraft.client.gui.components.events.GuiEventListener item,int x,int y) {
        if(item instanceof net.minecraft.client.gui.components.AbstractStringWidget w && w.getWidth()>245) {
            var finder=new net.minecraft.client.gui.ActiveTextCollector.ClickableStyleFinder(c.font,x,y);
            w.visitLines(finder);
            var s=finder.result();
            info("hit "+w.getX()+" "+w.getY()+" "+w.getWidth()+" "+w.getHeight()+" at "+x+" "+y+" => "
                    +(s==null?"none":s.getClickEvent()==null?"empty":"click "+s.getHoverEvent()));
        }
        if(item instanceof net.minecraft.client.gui.components.events.ContainerEventHandler container)
            for(var child:container.children()) hit(c,child,x,y);
    }
    private static void key(net.minecraft.client.gui.screens.Screen screen,int code,int value) {
        var e=new net.minecraft.client.input.KeyEvent(code,value,0);
        screen.keyPressed(e);
        screen.keyReleased(e);
    }
    private static void focus(net.minecraft.client.gui.screens.Screen screen,String label) {
        var w=locate(screen,label);
        if(w==null) throw new IllegalStateException("missing "+label);
        for(int i=0;i<24 && !w.isFocused();i++) key(screen,43,9);
        if(!w.isFocused()) throw new IllegalStateException("cannot focus "+label);
        info("focus "+label);
        key(screen,40,13);
    }
    public void onInitializeClient(){
        info("loaded");
        ClientTickEvents.END_CLIENT_TICK.register(this::tick);
    }
    private boolean leaving;
    private long quietSince;
    private void tick(Minecraft c){
        long flags=SDLVideo.SDL_GetWindowFlags(c.getWindow().handle());
        if((flags & SDLVideo.SDL_WINDOW_HIDDEN)==0) throw new IllegalStateException("expected hidden window");
        var screen=c.gui.screen();
        String state=(screen==null?"-":screen.getClass().getSimpleName())+" world="+(c.level!=null)+" ready="+c.isGameLoadFinished();
        pad.tick();
        if(!state.equals(prev)) { prev=state; info("hidden "+state); }
        if(System.nanoTime()-start>900_000_000_000L || Files.exists(Path.of("close.lab"))) {
            // Unload the server pack before destroying the native font and render devices.
            // The lab never visits the multiplayer list or pings any saved public server.
            if(!leaving) {
                leaving=true;
                pad.close();
                if(c.level!=null) {
                    c.level.disconnect(net.minecraft.network.chat.Component.literal("Lab finished"));
                    c.disconnectWithProgressScreen();
                    c.gui.setScreen(new net.minecraft.client.gui.screens.TitleScreen());
                }
                info("left test server");
                return;
            }
            if(c.gui.overlay()!=null || c.level!=null || c.getConnection()!=null)quietSince=0;
            else if(quietSince==0)quietSince=System.nanoTime();
            else if(System.nanoTime()-quietSince>=2_000_000_000L) {info("done");c.stop();}
            return;
        }
        if(!c.isGameLoadFinished()) return;
        if(c.level==null || c.player==null || c.getConnection()==null) return;
        var remote=c.getCurrentServer();
        String account=System.getProperty("lab.name","QdCity");
        if(remote==null || !remote.ip.equals("127.0.0.1:"+System.getProperty("lab.port"))
                || !java.util.Set.of("QdCity","QdOther").contains(account)||!account.equals(c.player.getGameProfile().name()))
            throw new IllegalStateException("unexpected test server");
        if(joined==0) {joined=System.nanoTime(); info("world");}
        if(!registered && System.nanoTime()-joined>2_500_000_000L) {
            registered=true;
            if(Files.exists(Path.of("accept-theme.lab"))) {
                remote.setResourcePackStatus(ServerData.ServerPackStatus.ENABLED);
                c.getDownloadedPackSource().allowServerPacks();
            }
            String temp="Qd9"+UUID.randomUUID().toString().replace("-","").substring(0,13);
            Path session=Path.of("rejoin.lab");
            if(Files.isRegularFile(session,LinkOption.NOFOLLOW_LINKS)){
                try{
                    var token=Files.readString(session);
                    if(!token.matches("Qd9[a-f0-9]{13}"))throw new IllegalStateException("test token");
                    boolean reconnect=Files.isRegularFile(Path.of("return.lab"),LinkOption.NOFOLLOW_LINKS);
                    c.getConnection().sendCommand(reconnect?"login "+token:"register "+token+" "+token);
                }catch(java.io.IOException e){throw new IllegalStateException(e);}
            }else c.getConnection().sendCommand("register "+temp+" "+temp);
            info("joined");
        }
        try {
            if(System.nanoTime()<watchUntil) for(var target:c.level.players()) {
                if(!target.getGameProfile().name().startsWith(focus)||c.player.distanceTo(target)>7) continue;
                c.player.lookAt(net.minecraft.commands.arguments.EntityAnchorArgument.Anchor.EYES,
                    target.position().add(0,1.13,0));
            }
            var input=Path.of("scene.lab");
            if(!Files.exists(input)) return;
            String task=Files.readString(input).trim();
            Files.delete(input);
            switch(task) {
                case "on","off","ceaccept","cedecline" -> {
                    boolean yes=task.equals("on") || task.equals("ceaccept");
                    remote.setResourcePackStatus(yes?ServerData.ServerPackStatus.ENABLED:ServerData.ServerPackStatus.DISABLED);
                    if(yes)c.getDownloadedPackSource().allowServerPacks();
                    else c.getDownloadedPackSource().rejectServerPacks();
                    if(!task.startsWith("ce"))c.getConnection().sendCommand("folk pack");
                }
                case "clear" -> c.getConnection().sendCommand("folk pack off");
                case "guild-west" -> c.getConnection().sendCommand("mycli guild");
                case "guild-trial" -> c.getConnection().sendCommand("mycli guild trial");
                case "guild-board" -> c.getConnection().sendCommand("mycli guild board");
                case "guild-notes" -> c.getConnection().sendCommand("mycli guild quests");
                case "guild-serial" -> focus(screen,"七盏归灯");
                case "guild-archive" -> focus(screen,"回看证词");
                case "guild-index" -> focus(screen,"章节目录");
                case "guild-daily" -> c.getConnection().sendChat("阿莉娅，今天谁轮值？");
                case "book1","book2","book3","book4","book5","book6","book7" ->
                    focus(screen,"第 "+task.charAt(4)+" 章");
                case "guild-metrics" -> {
                    var row=new StringBuilder();
                    "1AD西街 ·×◇−-—/…∞・格，！《》,。 Ⅲ◆".codePoints().forEach(cp->row.append(Character.toString(cp)).append('=').append(c.font.width(Character.toString(cp))).append(' '));
                    info("metrics "+row);
                }
                case "toggle-hud" -> net.minecraft.client.KeyMapping.click(c.options.keyToggleGui.getDefaultKey());
                case "pet-me" -> c.getConnection().sendCommand("ysm");
                case "my-local" -> focus(screen,"本机衣橱");
                case "my-next" -> focus(screen,"下一页");
                case "my-back" -> focus(screen,"上一页");
                case "my-color" -> focus(screen,"穿上配色 2");
                case "my-extra" -> focus(screen,"特别衣装");
                case "my-return" -> focus(screen,"返回衣橱");
                case "my-undo" -> focus(screen,"恢复普通皮肤");
                case "mirror-front" -> c.options.setCameraType(net.minecraft.client.CameraType.THIRD_PERSON_FRONT);
                case "mirror-back" -> c.options.setCameraType(net.minecraft.client.CameraType.THIRD_PERSON_BACK);
                case "mirror-end" -> c.options.setCameraType(net.minecraft.client.CameraType.FIRST_PERSON);
                case "pet-maple" -> focus(screen,"枫信");
                case "pet-wear" -> focus(screen,"穿上枫信");
                case "pet-trial" -> focus(screen,"试穿 12 秒");
                case "pet-home-studio" -> focus(screen,"自由定制");
                case "pet-travel" -> c.getConnection().sendCommand("sky");
                case "pet-open" -> c.getConnection().sendCommand("partner");
                case "pet-tailor" -> focus(screen,"行装与名字");
                case "pet-skin" -> focus(screen,"挑选外观");
                case "pet-sets" -> focus(screen,"模型与人设");
                case "pet-adopt" -> focus(screen,"整套采用");
                case "pet-original" -> focus(screen,"恢复原设定");
                case "pet-linked-watch" -> {
                    String chosen=Files.readString(Path.of("test-alias.lab")).strip();
                    if(!chosen.matches("[一-鿿]{2,6}"))throw new IllegalArgumentException("trial alias");
                    focus=chosen+"·";watchUntil=System.nanoTime()+4_000_000_000L;
                }
                case "pet-work" -> focus(screen,"工作模式");
                case "pet-apply" -> focus(screen,"穿上这套");
                case "pet-profile" -> focus(screen,"伙伴人设");
                case "pet-social" -> focus(screen,"说说话");
                case "pet-heart" -> focus(screen,"悄悄话");
                case "pet-idea" -> focus(screen,"今天做什么");
                case "pet-temper" -> focus(screen,"选择性格");
                case "pet-dress" -> focus(screen,"青枝药囊");
                case "pet-extra" -> focus(screen,"特别行装");
                case "pet-first" -> focus(screen,Files.readString(Path.of("test-garment.lab")).strip());
                case "pet-drone" -> focus(screen,"巡风无人机");
                case "pet-standard" -> focus(screen,"恢复普通行装");
                case "pet-voice" -> focus(screen,"挑选声音");
                case "pet-stock" -> focus(screen,"行囊与装备");
                case "pet-cook" -> focus(screen,"伙伴工坊");
                case "pet-field" -> focus(screen,"照料菜畦");
                case "pet-rest" -> c.getConnection().sendCommand("partner off");
                case "pet-call" -> c.getConnection().sendCommand("partner on");
                case "pet-book" -> focus(screen,"同行手记");
                case "pet-nickname" -> c.getConnection().sendCommand("partner name 麦芽");
                case "pet-baker" -> c.getConnection().sendCommand("partner role 2");
                case "pet-smith" -> c.getConnection().sendCommand("partner role 5");
                case "pet-watch" -> {focus="麦芽·";watchUntil=System.nanoTime()+4_000_000_000L;}
                case "pet-tap" -> {
                    if(c.hitResult instanceof net.minecraft.world.phys.EntityHitResult hit &&
                            hit.getEntity() instanceof net.minecraft.world.entity.player.Player target &&
                            !focus.isEmpty() && target.getGameProfile().name().startsWith(focus) && c.player.distanceTo(target)<3.25) {
                        info(task+" hit "+target.getId());
                        c.gameMode.interact(c.player,target,hit,net.minecraft.world.InteractionHand.MAIN_HAND);
                    }else info(task+" miss");
                }
                case "garden-open" -> c.getConnection().sendCommand("家园");
                case "garden-sakura" -> focus(screen,"樱瓦小筑");
                case "garden-choose" -> focus(screen,"确认入住并前往");
                case "garden-panel" -> focus(screen,"家园");
                case "garden-guide" -> focus(screen,"七步入门");
                case "garden-title" -> focus(screen,"查看地契");
                case "garden-help" -> focus(screen,"常见问题");
                case "garden-explore" -> focus(screen,"接下来去哪儿");
                case "garden-more" -> focus(screen,"先逛逛");
                case "world-events" -> c.getConnection().sendChat("世界任务");
                case "world-harbor" -> c.getConnection().sendChat("潮汐里");
                case "world-hunt" -> c.getConnection().sendChat("雾礁讨伐");
                case "lens-home" -> c.getConnection().sendChat("留影手账");
                case "lens-note" -> c.getConnection().sendChat("写日记");
                case "lens-shot" -> focus(screen,"拍下眼前");
                case "lens-hold" -> focus(screen,"举起相片");
                case "lens-selfie" -> c.getConnection().sendChat("我要自拍");
                case "lens-together" -> c.getConnection().sendChat("邀请合影");
                case "lens-alia" -> focus(screen,"和阿莉娅");
                case "lens-wall" -> c.getConnection().sendChat("我的相册");
                case "lens-list" -> c.getConnection().sendChat("艺术长廊");
                case "guild-memories" -> c.getConnection().sendChat("阿莉娅，我的相册在哪？");
                case "guild-journal" -> c.getConnection().sendChat("雨笺，想看看上次的信。");
                case "guild-continue" -> c.getConnection().sendChat("雨笺，《少一拍的船谣》后来呢？");
                case "guild-baker" -> c.getConnection().sendChat("阿禾，今天有什么委托？");
                case "guild-bread" -> focus(screen,"购买 面包");
                case "guild-buy" -> focus(screen,"确认购买");
                case "guild-parcel" -> focus(screen,"顺路 · 留给夜班的那炉");
                case "guild-see" -> focus(screen,"验看灯笼");
                case "guild-letters" -> c.getConnection().sendChat("阿莉娅，今天有什么委托？");
                case "bio" -> c.getConnection().sendCommand("folk r01");
                case "handbook","return-book","letter-book" -> c.getConnection().sendCommand("menu");
                case "pad-read" -> inspectPad(screen);
                case "joy-connect" -> pad.connect();
                case "satchel-read","satchel-inject-equip","satchel-inject-head" -> satchel(c,task);
                case "joy-disconnect" -> pad.close();
                case "ink" -> input(screen).setValue("今晚在渡口碰面吧。");
                case "post-ink" -> focus(screen,"发送");
                case "keep-ink" -> focus(screen,"刷新");
                case "inspect-ink" -> {
                    if(!"今晚在渡口碰面吧。".equals(input(screen).getValue())) throw new IllegalStateException("draft lost");
                }
                case "witness" -> c.getConnection().sendCommand("folk stories r02");
                case "lead-return" -> c.getConnection().sendCommand("folk stories r01");
                case "joy-up","joy-down","joy-left","joy-right","joy-x","joy-a","joy-b" -> pad.press(task);
                case "memory-scene" -> c.getConnection().sendCommand("folk stories r01");
                case "mountain-scene" -> c.getConnection().sendCommand("folk stories r05");
                case "guild-scene" -> c.getConnection().sendCommand("folk stories mia");
                case "tea-scene" -> c.getConnection().sendCommand("folk stories suli");
                case "pensive" -> focus(screen,"听下去");
                case "surprise" -> focus(screen,"船娘");
                case "again" -> focus(screen,"换个回答");
                case "laugh" -> focus(screen,"闻一闻");
                case "promise" -> focus(screen,"答应去找");
                case "deliver" -> focus(screen,"回去告诉");
                case "ending" -> focus(screen,"一起去看看");
                case "pad-return" -> focus(screen,"返回会话");
                case "pad-chat" -> focus(screen,"聊天");
                case "pad-guide" -> focus(screen,"任务指引");
                case "pad-add" -> focus(screen,"加为好友");
                case "pad-quick" -> focus(screen,"快捷回复");
                case "pad-news" -> focus(screen,"今天忙什么");
                case "pad-task" -> focus(screen,"有任务吗");
                case "pad-panel" -> focus(screen,"查看邀约");
                case "road-list" -> c.getConnection().sendCommand("menu journey");
                case "road-cherry" -> c.getConnection().sendCommand("menu journey cherry");
                case "pet-chat" -> c.getConnection().sendCommand("menu inbox");
                case "friends" -> c.getConnection().sendCommand("menu friends");
                case "write-mujin" -> c.getConnection().sendCommand("menu connect r01");
                case "resident-tab","avatar-mujin","avatar-wenchao","hero" -> {
                    int[] point=switch(task) {
                        case "resident-tab" -> new int[]{55,11};
                        case "avatar-mujin" -> new int[]{17,36};
                        case "avatar-wenchao" -> new int[]{17,63};
                        default -> new int[]{265,12};
                    };
                    if(screen==null) throw new IllegalStateException("no desk "+task);
                    var event=new net.minecraft.client.input.MouseButtonEvent(screen.width/2-156+point[0],
                        top(screen)+point[1],new net.minecraft.client.input.MouseButtonInfo(1,0));
                    hit(c,screen,(int)event.x(),(int)event.y());
                    if(!screen.mouseClicked(event,false)) throw new IllegalStateException("miss "+task);
                    screen.mouseReleased(event);
                    info("desk click "+task);
                }
                case "choose-route","choose-friend","write-letter","turn-quest","turn-journal","turn-more",
                     "mountain-town","task-map","task-track","go-friends","go-chat","go-guide",
                     "folio-chat","folio-skill","folio-quest","folio-list","folio-more","folio-voice" -> {
                    String text=switch(task) {
                        case "go-friends"->"好友簿";
                        case "go-chat"->"聊天";
                        case "go-guide"->"任务指引";
                        case "folio-chat"->"悄悄说";
                        case "folio-skill"->"技能";
                        case "folio-list"->"名录";
                        case "folio-voice"->"语音";
                        case "turn-quest","folio-quest"->"任务";
                        case "turn-journal"->"手记";
                        case "turn-more","folio-more"->"更多";
                        case "task-track"->"开始追踪";
                        case "mountain-town","task-map","choose-route"->"杉岚宿驿站";
                        case "choose-friend"->"QdOther";
                        default->"私聊";
                    };
                    var w=locate(screen,text);
                    if(w==null) throw new IllegalStateException("missing control "+task);
                    var event=new net.minecraft.client.input.MouseButtonEvent(w.getX()+w.getWidth()/2,
                        w.getY()+w.getHeight()/2,new net.minecraft.client.input.MouseButtonInfo(1,0));
                    if(!screen.mouseClicked(event,false)) throw new IllegalStateException("miss "+task);
                    screen.mouseReleased(event);
                }
                case "skybook" -> c.getConnection().sendCommand("folk 林汐");
                case "miabook" -> c.getConnection().sendCommand("folk 米娅");
                case "exit" -> c.gui.setScreen(null);
                case "receive" -> c.getConnection().sendCommand("ysm on");
                case "leave" -> c.getConnection().sendCommand("ysm off");
                case "native-open","native-grid","native-info","native-search","native-wear" -> ClosetProbe.run(c,task);
                case "personal" -> c.getConnection().sendCommand("ysm wear dusk");
                case "residents" -> c.getConnection().sendCommand("ysm residents on");
                case "normal" -> c.getConnection().sendCommand("ysm residents off");
                case "watch","seller" -> {
                    focus=task.equals("seller")?"沈穗·":"木槿·";
                    watchUntil=System.nanoTime()+4_000_000_000L;
                }
                case "trade","guide","street" -> {
                    if(c.hitResult instanceof net.minecraft.world.phys.EntityHitResult hit &&
                            hit.getEntity() instanceof net.minecraft.world.entity.player.Player target &&
                            target.getGameProfile().name().startsWith(task.equals("trade")?"沈穗·":task.equals("street")?"木槿·":"林汐") && c.player.distanceTo(target)<3) {
                        info(task+" hit "+target.getId());
                        c.gameMode.interact(c.player,target,hit,net.minecraft.world.InteractionHand.MAIN_HAND);
                    } else info(task+" miss");
                }
                case "close" -> c.player.closeContainer();
                case "pick" -> {
                    try {
                        var pkg="com.elfmcys.yesstevemodel.network.";
                        var packet=Class.forName(pkg+"message.C2SRequestSwitchModelPacket");
                        var msg=packet.getConstructor(String.class,String.class).newInstance("qideng_maple","cloth");
                        Class.forName(pkg+"NetworkHandler").getMethod("sendToServer",Object.class).invoke(null,msg);
                    } catch(ReflectiveOperationException e) {throw new RuntimeException(e);}
                }
                case "go" -> c.getConnection().sendCommand("workshop go");
                default -> {
                    if(!task.matches("shot-(?:[a-z]{2,16}|scroll[1-7])"))throw new IllegalArgumentException();
                    if(task.matches("shot-(book|island|skill|quest|guild|islandquest|home|route|channel|plain|whisper|journal|more|guide|friends|contact|letter|local)")) {
                        String expected="MultiButtonDialogScreen";
                        if(screen==null || !screen.getClass().getSimpleName().equals(expected))
                            throw new IllegalStateException("missing "+expected+" for "+task);
                        info("page "+task+" "+screen.getTitle().getString());
                    }
                    if(screen!=null) {
                        info("screen "+task+" "+screen.getTitle().getString());
                        focused(screen,task);
                    } else info("world "+task);
                    if(task.startsWith("shot-game") && screen!=null) throw new IllegalStateException("game input blocked");
                    if(task.startsWith("shot-peer")) {
                        try {
                            var cls=Class.forName("com.elfmcys.yesstevemodel.capability.PlayerCapability");
                            var method=cls.getMethod("get",net.minecraft.world.entity.player.Player.class);
                            long labels=c.level.getScoreboard().getTeamNames().stream().filter(n->n.startsWith("qdsk")).count();
                            info(task+" listed="+c.getConnection().getListedOnlinePlayers().size()+" profiles="+
                                c.getConnection().getOnlinePlayers().size()+" labels="+labels);
                            for(var p:c.level.players()) {
                                var cap=((java.util.Optional<?>)method.invoke(null,p)).orElseThrow();
                                String name=p.getGameProfile().name();
                                String who=p==c.player?"self":name.equals("QdOther")?"peer":"folk="+name;
                                if(cls.getMethod("getModelAssembly").invoke(cap)==null) {
                                    info(task+" "+who+" active=false texture=none id="+p.getId());
                                    continue;
                                }
                                info(task+" "+who+" active="+cls.getMethod("isModelActive").invoke(cap)+
                                    " texture="+cls.getMethod("getCurrentTextureName").invoke(cap)+
                                    " disabled="+cls.getMethod("isForceDisabled").invoke(cap)+
                                    " model="+cls.getMethod("getModelId").invoke(cap)+" id="+p.getId());
                            }
                        } catch(ReflectiveOperationException e) {throw new RuntimeException(e);}
                    }
                    if(task.startsWith("shot-ce")) {
                        var manager=c.getModelManager();
                        var missing=manager.getItemModel(net.minecraft.resources.Identifier.parse("qideng_sky:no_such_item"));
                        for(int i=0;i<36;i++) {
                            var item=c.player.getInventory().getItem(i);
                            var id=item.get(net.minecraft.core.component.DataComponents.ITEM_MODEL);
                            if(id==null)continue;
                            if(id.toString().equals("minecraft:paper")) {
                                var data=item.get(net.minecraft.core.component.DataComponents.CUSTOM_MODEL_DATA);
                                String tag=data==null ? null : data.getString(0);
                                boolean sky=tag!=null && tag.matches("qideng_sky:[a-z_]+");
                                var route=net.minecraft.resources.Identifier.parse("qideng_sky:models/item/sky/"+
                                    (sky?tag.substring("qideng_sky:".length()):"unused")+".json");
                                info(task+" slot="+i+" paper="+(sky?tag:"plain")+" count="+item.getCount()+
                                    " present="+(manager.getItemModel(id)!=missing)+" custom="+c.getResourceManager().getResource(route).isPresent());
                                continue;
                            }
                            if(!id.getNamespace().equals("qideng_sky"))continue;
                            var model=manager.getItemModel(id);
                            info(task+" slot="+i+" item="+id+" count="+item.getCount()+" present="+(model!=null && model!=missing));
                        }
                    }
                    int mannequins=0,custom=0;
                    for(var e:c.level.entitiesForRendering()) if(e instanceof Mannequin m) {
                        mannequins++;
                        if(m.getProfile().skinPatch().toString().contains("qideng:")) custom++;
                    }
                    info(task+" actors="+mannequins+" custom="+custom);
                    Screenshot.grab(c.gameDirectory,task+".png",c.gameRenderer.mainRenderTarget(),1,msg->info("recorded "+task));
                }
            }
            info("accepted "+task);
        } catch(java.io.IOException e){ throw new RuntimeException(e); }
    }
}
