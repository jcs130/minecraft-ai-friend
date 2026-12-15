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
    boolean registered;
    long joined;
    long watchUntil;
    String focus="";
    long start=System.nanoTime();
    String prev="";
    private static void info(String s){System.out.println("QDLAB "+s);}
    private static net.minecraft.client.gui.components.AbstractWidget locate(
            net.minecraft.client.gui.components.events.GuiEventListener item,String caption) {
        if(item instanceof net.minecraft.client.gui.components.AbstractWidget w
            && w.getMessage().getString().contains(caption)) return w;
        if(item instanceof net.minecraft.client.gui.components.events.ContainerEventHandler container)
            for(var child:container.children()) {
                var found=locate(child,caption);
                if(found!=null) return found;
            }
        return null;
    }
    public void onInitializeClient(){
        info("loaded");
        ClientTickEvents.END_CLIENT_TICK.register(this::tick);
    }
    private void tick(Minecraft c){
        long flags=SDLVideo.SDL_GetWindowFlags(c.getWindow().handle());
        if((flags & SDLVideo.SDL_WINDOW_HIDDEN)==0) throw new IllegalStateException("expected hidden window");
        var screen=c.gui.screen();
        String state=(screen==null?"-":screen.getClass().getSimpleName())+" world="+(c.level!=null)+" ready="+c.isGameLoadFinished();
        if(!state.equals(prev)) { prev=state; info("hidden "+state); }
        if(System.nanoTime()-start>300_000_000_000L || Files.exists(Path.of("close.lab"))) {
            info("done"); c.stop(); return;
        }
        if(!c.isGameLoadFinished()) return;
        if(c.level==null || c.player==null || c.getConnection()==null) return;
        var remote=c.getCurrentServer();
        if(remote==null || !remote.ip.equals("127.0.0.1:"+System.getProperty("lab.port")) || !"QdCity".equals(c.player.getGameProfile().name()))
            throw new IllegalStateException("unexpected test server");
        if(joined==0) {joined=System.nanoTime(); info("world");}
        if(!registered && System.nanoTime()-joined>2_500_000_000L) {
            registered=true;
            String temp="Qd9"+UUID.randomUUID().toString().replace("-","").substring(0,13);
            c.getConnection().sendCommand("register "+temp+" "+temp);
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
                case "bio" -> c.getConnection().sendCommand("folk r01");
                case "handbook","return-book","letter-book" -> c.getConnection().sendCommand("menu");
                case "choose-route","choose-friend","write-letter" -> {
                    String text=switch(task) { case "choose-route"->"杉岚宿驿站"; case "choose-friend"->"QdOther"; default->"私聊"; };
                    var w=locate(screen,text);
                    if(w==null) throw new IllegalStateException("missing control "+task);
                    var event=new net.minecraft.client.input.MouseButtonEvent(w.getX()+w.getWidth()/2,
                        w.getY()+w.getHeight()/2,new net.minecraft.client.input.MouseButtonInfo(1,0));
                    if(!screen.mouseClicked(event,false)) throw new IllegalStateException("miss "+task);
                    screen.mouseReleased(event);
                }
                case "skybook" -> c.getConnection().sendCommand("folk 林汐");
                case "miabook" -> c.getConnection().sendCommand("folk 米娅");
                case "folio-chat","folio-skill","folio-quest","folio-list","folio-more","folio-voice" -> {
                    int col=switch(task){case "folio-chat","folio-voice"->0;case "folio-list","folio-skill"->1;default->2;};
                    int row=task.matches("folio-(chat|skill|quest)")?0:1;
                    if(screen==null)throw new IllegalStateException("no folio");
                    var button=new net.minecraft.client.input.MouseButtonInfo(1,0); // SDL left
                    var event=new net.minecraft.client.input.MouseButtonEvent(screen.width/2-8+col*59,
                        screen.height/2+17+row*18,button);
                    if(!screen.mouseClicked(event,false)) throw new IllegalStateException("miss "+task);
                    info("folio click "+task);
                    screen.mouseReleased(event);
                }
                case "exit" -> c.gui.setScreen(null);
                case "receive" -> c.getConnection().sendCommand("ysm on");
                case "leave" -> c.getConnection().sendCommand("ysm off");
                case "personal" -> c.getConnection().sendCommand("ysm wear dusk");
                case "residents" -> c.getConnection().sendCommand("ysm residents on");
                case "normal" -> c.getConnection().sendCommand("ysm residents off");
                case "watch","seller" -> {
                    focus=task.equals("seller")?"沈穗·":"木槿·";
                    watchUntil=System.nanoTime()+4_000_000_000L;
                }
                case "trade","guide" -> {
                    if(c.hitResult instanceof net.minecraft.world.phys.EntityHitResult hit &&
                            hit.getEntity() instanceof net.minecraft.world.entity.player.Player target &&
                            target.getGameProfile().name().startsWith(task.equals("trade")?"沈穗·":"林汐") && c.player.distanceTo(target)<3) {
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
                    if(!task.matches("shot-[a-z]{2,16}"))throw new IllegalArgumentException();
                    if(task.matches("shot-(book|island|skill|quest|guild|islandquest|home|route|channel|plain|whisper|journal|more|guide|friends|contact|letter|local)")) {
                        String expected=task.matches("shot-(plain|whisper|journal|more|guide|friends|contact|letter|local)")?"MultiButtonDialogScreen":"DialogListDialogScreen";
                        if(screen==null || !screen.getClass().getSimpleName().equals(expected))
                            throw new IllegalStateException("missing "+expected+" for "+task);
                        info("page "+task+" "+screen.getTitle().getString());
                    }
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
