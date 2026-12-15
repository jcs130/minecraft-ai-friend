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
    long start=System.nanoTime();
    String prev="";
    private static void info(String s){System.out.println("QDLAB "+s);}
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
        if(System.nanoTime()-start>150_000_000_000L || Files.exists(Path.of("close.lab"))) {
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
            var input=Path.of("scene.lab");
            if(!Files.exists(input)) return;
            String task=Files.readString(input).trim();
            Files.delete(input);
            switch(task) {
                case "on","off" -> {
                    boolean yes=task.equals("on");
                    remote.setResourcePackStatus(yes?ServerData.ServerPackStatus.ENABLED:ServerData.ServerPackStatus.DISABLED);
                    if(yes)c.getDownloadedPackSource().allowServerPacks();
                    else c.getDownloadedPackSource().rejectServerPacks();
                    c.getConnection().sendCommand("folk pack");
                }
                case "clear" -> c.getConnection().sendCommand("folk pack off");
                case "bio" -> c.getConnection().sendCommand("folk r01");
                case "exit" -> c.gui.setScreen(null);
                case "go" -> c.getConnection().sendCommand("workshop go");
                default -> {
                    if(!task.matches("shot-[a-z]{2,16}"))throw new IllegalArgumentException();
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
