package city.demo;

import com.destroystokyo.paper.entity.ai.*;
import java.util.EnumSet;
import org.bukkit.*;
import org.bukkit.command.*;
import org.bukkit.entity.Cow;
import org.bukkit.entity.Player;
import org.bukkit.plugin.java.JavaPlugin;

public final class WalkDemo extends JavaPlugin {
    private Cow cow;

    @Override public boolean onCommand(CommandSender sender, Command cmd, String label, String[] args) {
        if (!(sender instanceof Player p) || cow != null) return true;
        Location end = p.getLocation().clone();
        Location start = end.clone().add(6, 0, 0);
        if (!p.getWorld().isChunkLoaded(start.getBlockX() >> 4, start.getBlockZ() >> 4)) return true;
        Cow c = p.getWorld().spawn(start, Cow.class, it -> it.setPersistent(false));
        cow = c;
        GoalKey<Cow> key = GoalKey.of(Cow.class, new NamespacedKey(this, "walk_once"));
        Bukkit.getMobGoals().addGoal(c, 1, new Goal<Cow>() {
            boolean tried;
            public GoalKey<Cow> getKey() { return key; }
            public EnumSet<GoalType> getTypes() { return EnumSet.of(GoalType.MOVE); }
            public boolean shouldActivate() { return !tried && valid(); }
            private boolean valid() { return c.isValid() && c.getWorld() == end.getWorld(); }
            public void start() {
                tried = true;
                getLogger().info("started=" + c.getPathfinder().moveTo(end, 1.0));
            }
            public boolean shouldStayActive() {
                return valid() && c.getLocation().distanceSquared(end) > 2.25
                    && c.getPathfinder().hasPath();
            }
            public void stop() {
                boolean arrived = valid() && c.getLocation().distanceSquared(end) <= 2.25;
                if (valid()) c.getPathfinder().stopPathfinding();
                getLogger().info("arrived=" + arrived);
            }
        });
        Bukkit.getScheduler().runTaskLater(this, this::clearDemo, 160L);
        return true;
    }
    private void clearDemo() {
        if (cow != null && cow.isValid()) cow.remove();
        cow = null;
    }
    @Override public void onDisable() { clearDemo(); }
}
