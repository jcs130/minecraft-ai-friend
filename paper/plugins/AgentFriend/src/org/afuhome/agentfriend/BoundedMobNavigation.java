package org.afuhome.agentfriend;

import java.util.function.Predicate;
import net.minecraft.core.BlockPos;
import org.bukkit.Bukkit;
import org.bukkit.Location;
import org.bukkit.craftbukkit.entity.CraftMob;
import org.bukkit.entity.Mob;

/** The 1.21.1 Youer runtime lacks the Paper Mob.getPathfinder method. Keep its
 * Mojang-mapped adapter behind the same checked path policy for both callers. */
final class BoundedMobNavigation {
    enum Result { WALKING, NO_ROUTE, OUTSIDE, UNAVAILABLE, NO_LANDING }

    private static boolean missing;

    static Result walk(Mob mob, Location goal, Predicate<Location> contains) {
        if (missing || !Bukkit.isPrimaryThread() || !(mob instanceof CraftMob body)
                || !mob.hasAI() || !mob.isValid() || mob.isDead() || mob.isInsideVehicle()
                || !mob.getPassengers().isEmpty()) return Result.UNAVAILABLE;
        var world = mob.getWorld();
        if (!world.equals(goal.getWorld()) || !contains.test(mob.getLocation()) || !contains.test(goal)
                || !world.isChunkLoaded(goal.getBlockX() >> 4, goal.getBlockZ() >> 4)) return Result.OUTSIDE;
        try {
            var navigation = body.getHandle().getNavigation();
            var route = navigation.createPath(new BlockPos(goal.getBlockX(), goal.getBlockY(), goal.getBlockZ()), 0);
            if (route == null || !route.canReach() || route.getNodeCount() == 0 || route.getNodeCount() > 96)
                return Result.NO_ROUTE;
            for (int i = 0; i < route.getNodeCount(); i++) {
                var node = route.getNode(i);
                Location at = new Location(world, node.x + .5, node.y, node.z + .5);
                if (!world.isChunkLoaded(node.x >> 4, node.z >> 4) || !contains.test(at)) return Result.OUTSIDE;
                if (i + 1 == route.getNodeCount() && at.distanceSquared(goal) > 2.25) return Result.NO_ROUTE;
            }
            return navigation.moveTo(route, 1.0) ? Result.WALKING : Result.NO_ROUTE;
        } catch (LinkageError mismatch) {
            missing = true;
            Bukkit.getLogger().warning("[AgentFriend] Incompatible mob navigation API, skipping further path requests: "
                    + mismatch.getClass().getSimpleName());
            return Result.UNAVAILABLE;
        }
    }

    private BoundedMobNavigation() {}
}
