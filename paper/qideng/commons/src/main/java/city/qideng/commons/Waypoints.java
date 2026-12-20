package city.qideng.commons;

import com.google.gson.Gson;
import java.nio.charset.StandardCharsets;
import java.util.*;
import org.bukkit.Location;
import org.bukkit.entity.Player;
import static city.qideng.commons.Footpath.Step;

/**
 * Outgoing only. A player agent receives its own active guide, never a registry, contents
 * of chats, player locations, stale coordinates for disappeared actors or a permission.
 */
final class Waypoints {
    static final String CHANNEL="qideng:guide";
    private static final Gson JSON=new Gson();
    private final Commons plugin;
    Waypoints(Commons plugin){this.plugin=plugin;}
    private void send(Player p,Map<String,Object> view){
        if(!p.getListeningPluginChannels().contains(CHANNEL) || !city.qideng.session.Session.ready(p))return;
        byte[] bytes=JSON.toJson(view).getBytes(StandardCharsets.UTF_8);
        if(bytes.length<2048)p.sendPluginMessage(plugin,CHANNEL,bytes);
    }
    void stop(Player p){
        if(p.isOnline() && plugin.isEnabled())send(p,Map.of("schema",1,"active",false));
    }
    void show(Player p,String title,String kind,String role,Location goal,List<Step> path,int index){
        if(!p.getListeningPluginChannels().contains(CHANNEL) || p.getWorld()!=goal.getWorld())return;
        var view=new LinkedHashMap<String,Object>();
        view.put("schema",1);view.put("active",true);
        view.put("title",title);
        view.put("world",p.getWorld().getKey().toString());
        view.put("kind",kind);
        if(!role.isBlank())view.put("role",role);
        view.put("target",List.of(goal.getBlockX(),goal.getBlockY(),goal.getBlockZ()));
        var steps=new ArrayList<List<Number>>();
        if(index>=0)for(int i=index+1;i<Math.min(path.size(),index+9);i++){
            var s=path.get(i);
            steps.add(List.of(s.x()+.5,s.top(),s.z()+.5));
        }
        view.put("next",steps);
        view.put("ttlTicks",26);
        send(p,view);
    }
}