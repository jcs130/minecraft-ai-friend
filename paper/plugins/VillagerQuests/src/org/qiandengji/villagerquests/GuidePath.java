package org.qiandengji.villagerquests;

import java.lang.reflect.Method;
import org.bukkit.Location;
import org.bukkit.entity.Villager;

/** Youer doesn't implement Paper Mob#getPathfinder. Use the same native
 * navigation as the villager's brain, without changing the AI or its POIs. */
final class GuidePath {
    private final Object nav;
    private final Object path;
    private final Object target;
    private final Method current;
    private final Method begin;
    private final Method stop;
    private final Method endpoint;
    private final Method node;
    private final Method count;
    private final Method reachable;
    private final Method x, y, z;
    private final Location post;
    private final int radius;

    GuidePath(Villager v, Location origin, Location dest) throws ReflectiveOperationException {
        post = origin;
        Location at = v.getLocation();
        radius = Math.min(10, Math.max(6, 1 + (int) Math.ceil(Math.hypot(
                at.getX() - post.getX(), at.getZ() - post.getZ()))));
        Object nativeBody = v.getClass().getMethod("getHandle").invoke(v);
        Method navigation = nativeBody.getClass().getMethod("getNavigation");
        nav = navigation.invoke(nativeBody);
        Class<?> api = navigation.getReturnType();
        Class<?> bp = Class.forName("net.minecraft.core.BlockPos", true, api.getClassLoader());
        current = api.getMethod("getPath");
        Class<?> type = current.getReturnType();
        begin = api.getMethod("moveTo", type, double.class);
        stop = api.getMethod("stop");
        endpoint = type.getMethod("getTarget");
        node = type.getMethod("getNodePos", int.class);
        count = type.getMethod("getNodeCount");
        reachable = type.getMethod("canReach");
        x = bp.getMethod("getX");
        y = bp.getMethod("getY");
        z = bp.getMethod("getZ");
        target = bp.getConstructor(int.class, int.class, int.class)
                .newInstance(dest.getBlockX(), dest.getBlockY(), dest.getBlockZ());
        path = api.getMethod("createPath", bp, int.class).invoke(nav, target, 0);
        if (!valid(path)) throw new IllegalArgumentException("no_safe_post_path");
    }

    private boolean valid(Object route) throws ReflectiveOperationException {
        if (route == null || !(boolean) reachable.invoke(route) || !target.equals(endpoint.invoke(route))) return false;
        int size = (int) count.invoke(route);
        if (size <= 0 || size > 18) return false;
        for (int i = 0; i < size; ++i) {
            Object step = node.invoke(route, i);
            Location feet = new Location(post.getWorld(), (int) x.invoke(step) + 0.5,
                    (int) y.invoke(step), (int) z.invoke(step) + 0.5);
            if (!GuidePatrol.within(feet, post, radius) || !GuidePatrol.safe(feet)) return false;
            if (i == size - 1 && !target.equals(step)) return false;
        }
        return true;
    }
    void start() throws ReflectiveOperationException {
        // Zero speed can leave the old vanilla navigation active for hours.
        stop.invoke(nav);
        if (!(boolean) begin.invoke(nav, path, 0.55) || !valid(current.invoke(nav)))
            throw new IllegalArgumentException("post_path_rejected");
    }
    boolean stillOwned() {
        try { return valid(current.invoke(nav)); }
        catch (ReflectiveOperationException failure) { return false; }
    }
    void clear() {
        try {
            Object route = current.invoke(nav);
            if (route != null && target.equals(endpoint.invoke(route))) stop.invoke(nav);
        } catch (ReflectiveOperationException ignored) {
            // Movement has already been disabled by removing our transient modifier.
        }
    }
}
