package org.afuhome.worldvariety;

import com.google.gson.JsonObject;
import java.util.List;
import java.util.Map;
import org.bukkit.Bukkit;
import org.bukkit.Location;
import org.bukkit.entity.Player;

/** One public compass stop, resolved by the authoritative travel plugin.
 * No private waypoints, teleport, chunk access or claim to a walkable path. */
record PatrolRoute(String id, String title, int x, int y, int z) {
    private static final List<String> DIRECTIONS = List.of("正南","西南","正西","西北","正北","东北","正东","东南");

    static String bearing(int dx, int dz) {
        if (dx==0 && dz==0) return "原地";
        return DIRECTIONS.get(Math.floorMod((int)Math.round(Math.atan2(-1.0*dx,dz)*4/Math.PI),8));
    }

    static int blocks(int x, int z, int tx, int tz) {
        return (int)Math.ceil(Math.hypot((double)x-tx,(double)z-tz));
    }

    static PatrolRoute closest(Location center) {
        if (!Bukkit.isPrimaryThread()) return null;
        var af=Bukkit.getPluginManager().getPlugin("AgentFriend");
        if (af==null || !af.isEnabled()) return null;
        try {
            Object value=af.getClass().getMethod("publicPatrolApproach",Location.class).invoke(af,center.clone());
            if (value instanceof Map<?,?> m && m.get("worldKey") instanceof String key
                    && key.equals(center.getWorld().getKey().toString())
                    && m.get("id") instanceof String name && name.matches("[a-z0-9_]{1,32}")
                    && m.get("title") instanceof String label && !label.isBlank()
                    && m.get("x") instanceof Integer x && m.get("y") instanceof Integer y && m.get("z") instanceof Integer z)
                return new PatrolRoute(name,label,x,y,z);
        } catch (ReflectiveOperationException ignored) {
            // A server without the optional compass integration still gives bearings.
        }
        return null;
    }

    int walk(Location center) { return blocks(x,z,center.getBlockX(),center.getBlockZ()); }

    static JsonObject direction(Location center, int x, int y, int z) {
        JsonObject target=new JsonObject();
        target.addProperty("horizontalBlocks",blocks(x,z,center.getBlockX(),center.getBlockZ()));
        target.addProperty("bearing",bearing(center.getBlockX()-x,center.getBlockZ()-z));
        target.addProperty("verticalOffset",center.getBlockY()-y);
        return target;
    }

    static JsonObject navigation(Player p, Location center, PatrolRoute via, boolean joined,
                                 boolean canJoin, boolean fighting) {
        boolean local=p.getWorld()==center.getWorld();
        Location here=p.getLocation();
        JsonObject nav=local?direction(center,here.getBlockX(),here.getBlockY(),here.getBlockZ()):new JsonObject();
        nav.addProperty("sameWorld",local);
        nav.addProperty("step",!local?"change_world":!joined?(canJoin?"join":"approach")
                :fighting?"participate":"regroup");
        // A compass hop costs mana. Only offer it separately when it saves a
        // substantial walk. Never put a paid action into the default nextCommand.
        if (via!=null && (!local || nav.get("horizontalBlocks").getAsInt()>via.walk(center)+96)) {
            JsonObject option=direction(center,via.x,via.y,via.z);
            option.addProperty("id",via.id);
            option.addProperty("title",via.title);
            option.addProperty("x",via.x);
            option.addProperty("y",via.y);
            option.addProperty("z",via.z);
            option.addProperty("optional",true);
            option.addProperty("command","/mycli goto "+via.id);
            nav.add("publicStop",option);
        }
        return nav;
    }

    static String hint(JsonObject nav) {
        String text=nav.get("sameWorld").getAsBoolean() ?
                "朝"+nav.get("bearing").getAsString()+"约 "+nav.get("horizontalBlocks").getAsInt()+" 格" : "先到遭遇所在世界";
        if (nav.has("publicStop")) {
            var via=nav.getAsJsonObject("publicStop");
            text+="。可用罗盘到"+via.get("title").getAsString()+"，再朝"+via.get("bearing").getAsString()
                    +"走约 "+via.get("horizontalBlocks").getAsInt()+" 格";
        }
        return text;
    }
}
