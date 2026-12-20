package city.qideng.lab;

import java.nio.file.*;
import java.util.*;
import net.minecraft.client.Minecraft;
import net.minecraft.client.gui.components.*;
import net.minecraft.client.gui.screens.Screen;
import net.minecraft.client.input.KeyEvent;

/** Test only. Exercise the mod's native widgets. No player capability writes or synthetic switch packets. */
final class ClosetProbe {
    private static final String YSM="com.elfmcys.yesstevemodel.";
    private static void info(String value){System.out.println("QDLAB "+value);}
    private static Object value(Object object,String name) throws ReflectiveOperationException {
        var f=object.getClass().getDeclaredField(name);
        f.setAccessible(true);
        return f.get(object);
    }
    static void run(Minecraft c,String task) throws java.io.IOException {
        try {
            var models=Class.forName(YSM+"client.ClientModelManager");
            Map<?,?> installed=(Map<?,?>)models.getMethod("getModelAssemblyMap").invoke(null);
            if(task.equals("native-info")){
                var capType=Class.forName(YSM+"capability.PlayerCapability");
                var getter=capType.getMethod("get",net.minecraft.world.entity.player.Player.class);
                for(var p:c.level.players()){
                    var cap=((Optional<?>)getter.invoke(null,p)).orElseThrow();
                    String who=p==c.player?"self":Set.of("QdOther","QdCity").contains(p.getGameProfile().name())?"other":"person";
                    if(who.equals("person")&&!p.getScoreboardName().contains("伙伴")&&p.distanceTo(c.player)>5)continue;
                    info("native-"+who+" model="+capType.getMethod("getModelId").invoke(cap)
                            +" texture="+capType.getMethod("getCurrentTextureName").invoke(cap)
                            +" active="+capType.getMethod("isModelActive").invoke(cap)
                            +" ready="+(capType.getMethod("getModelAssembly").invoke(cap)!=null));
                }
                info("native-total "+installed.size()+" keys="+new TreeSet<>(installed.keySet()));
                return;
            }
            if(task.equals("native-open")){
                var screen=(Screen)Class.forName(YSM+"client.gui.PlayerModelScreen").getConstructor().newInstance();
                c.setScreenAndShow(screen);
                return;
            }
            Screen screen=c.gui.screen();
            if(screen==null||!screen.getClass().getName().equals(YSM+"client.gui.PlayerModelScreen"))
                throw new AssertionError("YSM screen not visible");
            var chosen=Files.readString(Path.of("test-look.lab")).strip();
            if(task.equals("native-search")){
                var search=(EditBox)value(screen,"searchBox");
                String term=chosen.substring(chosen.lastIndexOf('/')+1);
                search.setFocused(true);
                search.setValue(term.substring(0,term.length()-1));
                if(!screen.charTyped(new net.minecraft.client.input.CharacterEvent(term.charAt(term.length()-1))))
                    throw new AssertionError("native search field did not accept input");
                return;
            }
            var list=new ArrayList<String>();
            for(var child:screen.children()){
                if(!(child instanceof Button b)||!child.getClass().getSimpleName().equals("ModelButton"))continue;
                String id=(String)value(child,"targetModelId");
                boolean locked=(boolean)value(child,"isStarred");
                list.add(id+" locked="+locked);
                if(task.equals("native-wear")&&chosen.equals(id)){
                    info("native-press "+id+" locked="+locked+" active="+b.active);
                    var preview=value(child,"modelIdHolder");
                    var context=value(child,"renderContext");
                    String rendered=(String)preview.getClass().getMethod("getModelId").invoke(preview);
                    String color=(String)preview.getClass().getMethod("getCurrentTextureName").invoke(preview);
                    info("choice expected="+id+" holder="+rendered+" texture="+color+" registryMatch="+
                        (context==installed.get(id))+" active="+b.active);
                    if(Files.exists(Path.of("stale-preview.lab")) && id.equals("qideng_maple")){
                        // Reproduce a reused preview from the last search result; never touch a live player.
                        if(!preview.getClass().getSimpleName().equals("PlayerPreviewEntity"))throw new AssertionError();
                        preview.getClass().getMethod("initModelWithTexture",String.class,String.class).invoke(preview,"qideng_jade","cloth");
                        info("stale fixture "+preview.getClass().getMethod("getModelId").invoke(preview));
                    }
                    b.onPress(new KeyEvent(40,13,0));
                    info("pressed expected="+id+" holder="+preview.getClass().getMethod("getModelId").invoke(preview));
                    return;
                }
            }
            info("native-grid "+list);
            if(task.equals("native-wear"))throw new AssertionError("missing model button "+chosen);
        } catch(ReflectiveOperationException e){throw new IllegalStateException(e);}
    }
}
