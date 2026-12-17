package city.qideng.commons;

import com.google.gson.Gson;
import java.nio.charset.StandardCharsets;
import java.util.*;
import org.bukkit.entity.Player;
import static city.qideng.commons.Titles.*;

/**
 * One-way, opt-in, local to this connection. Never accepts a command, an identity or a target.
 * The protocol surface is the same one's own deed and lessons that the vanilla dialog displays.
 */
final class HomeGuide {
    static final String CHANNEL="qideng:home";
    private static final Gson JSON=new Gson();
    private static final String[] STEPS={"claim","unpack","light","plant","return","greet","board"};
    private final Homesteads h;
    private record Stamp(Card card,UUID world,boolean atHome,boolean met) {}
    private final Map<UUID,Stamp> sent=new HashMap<>();
    HomeGuide(Homesteads h) { this.h=h; }
    void leave(Player p) { sent.remove(p.getUniqueId()); }
    void clear() { sent.clear(); }
    private static String label(int bit) { return bit==0?"complete":STEPS[Integer.numberOfTrailingZeros(bit)]; }
    void publish(Player p,Card c) {
        if(!p.getListeningPluginChannels().contains(CHANNEL)) { leave(p);return; }
        var d=c.site();
        var at=p.getLocation();
        boolean in=d!=null && p.getWorld()==h.world && Parcel.sector(at.getBlockX(),at.getBlockZ())==d.slot();
        var stamp=new Stamp(c,p.getWorld().getUID(),in,h.tutorial.met(p));
        if(stamp.equals(sent.get(p.getUniqueId()))) return;
        var view=new LinkedHashMap<String,Object>();
        view.put("edition",1);
        view.put("world",p.getWorld().getKey().toString());
        view.put("quiet",c.quiet());
        view.put("next",label(c.next()));
        if(d==null) view.put("welcome",Map.of("greeted",stamp.met(),"goal",stamp.met()?"claim":"greet",
            "hint",stamp.met()?"选一处院子":"在云津里走近街坊，说你好或打字问候。也可以先安家。"));
        view.put("instruction",h.tutorial.detail(p,c));
        var done=new ArrayList<String>();
        for(int bit=1;bit<=BOARD;bit*=2) if(c.has(bit)) done.add(label(bit));
        view.put("done",done);
        if(d!=null) {
            view.put("deed",Map.of("address",d.address(),"plan",d.style().name(),"world",GardenWorld.KEY.toString(),
                "gate",List.of(d.x(),65,d.z()+Parcel.DOOR),
                "low",List.of(d.x()+Parcel.LOW,Parcel.MIN,d.z()+Parcel.LOW),
                "high",List.of(d.x()+Parcel.HIGH,h.world.getMaxHeight()-1,d.z()+Parcel.HIGH),
                "barrel",List.of(d.x()-2,65,d.z()+Parcel.POST),"bench",List.of(d.x()+2,65,d.z()+Parcel.POST)));
        }
        byte[] bytes=JSON.toJson(view).getBytes(StandardCharsets.UTF_8);
        if(bytes.length>2048 || !h.ready(p)) return;
        p.sendPluginMessage(h.plugin,CHANNEL,bytes);
        sent.put(p.getUniqueId(),stamp);
    }
}
