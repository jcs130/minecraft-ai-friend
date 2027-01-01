package org.qiandengji.villagerquests;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import java.util.Set;
import java.util.UUID;
import org.bukkit.GameMode;
import org.bukkit.Location;
import org.bukkit.attribute.Attribute;
import org.bukkit.attribute.AttributeInstance;
import org.bukkit.attribute.AttributeModifier;
import org.bukkit.block.BlockFace;
import org.bukkit.entity.Villager;

/** Short, interruptible walks for the original staffed camp posts only.
 * A frozen guide keeps its zero base. The bonus is never written to entity NBT. */
final class GuidePatrol {
    static final long TIMEOUT_MS = 10_000;
    private static final Set<String> POSTS = Set.of("spawn-skill-guide", "spawn-welcome-guide",
            "spawn-quest-guide", "spawn-trade-guide");
    private static final int[][] STOPS = {{0,0},{4,0},{0,4},{-4,0},{0,-4},{3,3},{3,-3},{-3,3},{-3,-3}};
    private static final int[] HEIGHTS = {0,1,-1,2,-2};
    private final Villager guide;
    private final Location post;
    private final AttributeInstance speed;
    private final AttributeModifier bonus;
    private final GuidePath path;

    static boolean applies(String role) { return POSTS.contains(role); }
    static boolean marked(String role, Set<String> tags) {
        return applies(role) && tags.contains("qd_spawn_guide") && tags.contains(role);
    }
    static boolean nearPost(double dx, double dy, double dz, int radius) {
        return Math.abs(dy) <= 2.5 && dx*dx + dz*dz <= radius*radius;
    }
    static boolean within(Location at, Location post, int radius) {
        return post != null && at.getWorld().equals(post.getWorld())
                && nearPost(at.getX()-post.getX(), at.getY()-post.getY(), at.getZ()-post.getZ(), radius);
    }
    private static Location origin(String role, Villager v) {
        if (!marked(role, v.getScoreboardTags())) return null;
        Location post = v.getOrigin();
        if (!within(v.getLocation(), post, 10) || !post.isChunkLoaded()) return null;
        return post;
    }
    private static boolean serving(Villager v) {
        return v.getWorld().getPlayers().stream().anyMatch(p -> p.isOnline() && !p.isDead()
                && p.getGameMode() != GameMode.SPECTATOR && !p.hasMetadata("NPC")
                && p.getLocation().distanceSquared(v.getLocation()) <= 9.0);
    }
    static boolean safe(Location at) {
        if (!at.isChunkLoaded() || at.getBlockY() < at.getWorld().getMinHeight()+1
                || at.getBlockY() >= at.getWorld().getMaxHeight()-1) return false;
        var feet = at.getBlock();
        var floor = feet.getRelative(BlockFace.DOWN);
        return feet.getType().isAir() && feet.getRelative(BlockFace.UP).getType().isAir()
                && floor.getType().isOccluding() && switch (floor.getType()) {
                    case MAGMA_BLOCK, MUD, SOUL_SAND, HONEY_BLOCK, SLIME_BLOCK -> false;
                    default -> true;
                };
    }
    private static boolean available(Villager v) {
        var speed = v.getAttribute(Attribute.GENERIC_MOVEMENT_SPEED);
        return speed != null && frozen(speed.getBaseValue(), speed.getValue(), speed.getModifiers().size())
                && v.hasAI() && v.getTrader() == null && !v.isSleeping() && !v.isInsideVehicle() && !v.isLeashed()
                && !serving(v);
    }
    static boolean frozen(double base, double current, int modifiers) {
        return base == 0 && current == 0 && modifiers == 0;
    }
    static JsonObject context(String role, Villager v) {
        JsonObject hints = new JsonObject();
        JsonArray stops = new JsonArray();
        hints.add("stops", stops);
        Location post = origin(role, v);
        if (post == null || !available(v)) return hints;
        Location here = v.getLocation();
        for (int[] offset : STOPS) {
            for (int dy : HEIGHTS) {
                Location dest = new Location(post.getWorld(), post.getBlockX()+offset[0]+0.5,
                        post.getBlockY()+dy, post.getBlockZ()+offset[1]+0.5);
                if (!safe(dest) || !within(dest, post, 5)) continue;
                if (here.distanceSquared(dest) > 6.25 && here.distanceSquared(dest) <= 100) {
                    JsonObject stop = new JsonObject();
                    stop.addProperty("x", dest.getX());
                    stop.addProperty("y", dest.getY());
                    stop.addProperty("z", dest.getZ());
                    stop.addProperty("post", offset[0] == 0 && offset[1] == 0);
                    stops.add(stop);
                }
                break;
            }
        }
        return hints;
    }

    static GuidePatrol begin(String role, Villager v, Location target) {
        Location post = origin(role, v);
        if (post == null || !within(target, post, 5) || v.getLocation().distanceSquared(target) > 100)
            throw new IllegalArgumentException("outside_guide_post");
        if (!available(v)) throw new IllegalArgumentException("guide_unavailable");
        if (!safe(target)) throw new IllegalArgumentException("unsafe_guide_stop");
        if (v.getLocation().distanceSquared(target) <= 4) return null;
        try {
            return new GuidePatrol(v, post, new GuidePath(v, post, target));
        } catch (ReflectiveOperationException | LinkageError failure) {
            throw new IllegalArgumentException("guide_path_unavailable", failure);
        }
    }
    private GuidePatrol(Villager guide, Location post, GuidePath path) throws ReflectiveOperationException {
        this.path = path;
        this.guide = guide;
        this.post = post;
        speed = guide.getAttribute(Attribute.GENERIC_MOVEMENT_SPEED);
        bonus = new AttributeModifier(UUID.randomUUID(), "qd-guide-walk", 0.4, AttributeModifier.Operation.ADD_NUMBER);
        try {
            path.start();
            speed.addTransientModifier(bonus);
        } catch (ReflectiveOperationException | LinkageError | RuntimeException failed) {
            path.clear();
            throw failed;
        }
    }
    boolean continuing(String role, Villager v) {
        return v == guide && marked(role, v.getScoreboardTags()) && within(v.getLocation(), post, 10)
                && !v.isInsideVehicle() && !v.isLeashed() && !serving(v)
                && speed.getBaseValue() == 0 && speed.getModifiers().size() == 1
                && speed.getModifiers().contains(bonus);
    }
    boolean onRoute() { return path.stillOwned(); }
    void close() {
        speed.removeModifier(bonus);
        path.clear();
    }
}
