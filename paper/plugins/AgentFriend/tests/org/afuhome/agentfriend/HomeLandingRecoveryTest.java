package org.afuhome.agentfriend;

import java.lang.reflect.InvocationHandler;
import java.lang.reflect.Proxy;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.function.Predicate;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.NamespacedKey;
import org.bukkit.World;
import org.bukkit.WorldBorder;
import org.bukkit.block.Block;
import org.bukkit.entity.Player;
import org.bukkit.util.BoundingBox;
import org.bukkit.util.VoxelShape;

/** Standalone, using Paper's real boxes and replayed local shapes. No server, server data or client needed. */
public final class HomeLandingRecoveryTest {
    private record Cell(int x, int y, int z) {}
    private final Map<Cell, Block> blocks = new HashMap<>();
    private final World world = proxy(World.class, (self, method, args) -> switch (method.getName()) {
        case "getMinHeight" -> -64;
        case "getMaxHeight" -> 320;
        case "getWorldBorder" -> proxy(WorldBorder.class, (border, op, unused) -> switch (op.getName()) {
            case "getSize" -> 512d;
            case "getCenter" -> new Location((World)self, 0, 64, 0);
            default -> throw new AssertionError(op.getName());
        });
        case "isChunkLoaded" -> (int)args[0] == 0 && (int)args[1] == 0;
        case "getBlockAt" -> read((int)args[0], (int)args[1], (int)args[2]);
        case "getKey" -> NamespacedKey.minecraft("overworld");
        default -> throw new AssertionError(method.getName());
    });
    private final Player player = proxy(Player.class, (self, method, args) -> switch (method.getName()) {
        case "getHeight" -> 1.8d;
        case "getWidth" -> .6d;
        default -> throw new AssertionError(method.getName());
    });
    private final Location anchor = new Location(world, 8.5, 70, 8.5, 90, -20);
    private static final Predicate<Location> ALLOW = at -> true;
    private static final BoundingBox CUBE = new BoundingBox(0, 0, 0, 1, 1, 1);
    private int checks;

    private static <T> T proxy(Class<T> type, InvocationHandler handler) {
        return type.cast(Proxy.newProxyInstance(type.getClassLoader(), new Class<?>[]{type}, handler));
    }
    private Block read(int x, int y, int z) {
        if (x < 0 || x >= 16 || z < 0 || z >= 16) throw new AssertionError("Unloaded chunk read");
        Cell key = new Cell(x,y,z);
        if (!blocks.containsKey(key)) set(x, y, z, Material.AIR);
        return blocks.get(key);
    }
    private void set(int x, int y, int z, Material material, BoundingBox... boxes) {
        blocks.put(new Cell(x,y,z), proxy(Block.class, (self, method, args) -> switch (method.getName()) {
            case "isLiquid" -> material == Material.WATER;
            case "getBlockData" -> null;
            case "getType" -> material;
            case "getX" -> x;
            case "getY" -> y;
            case "getZ" -> z;
            case "getWorld" -> world;
            case "getCollisionShape" -> proxy(VoxelShape.class, (ignored, op, values) -> {
                if (!op.getName().equals("getBoundingBoxes")) throw new AssertionError(op.getName());
                return List.of(boxes);
            });
            default -> throw new AssertionError(method.getName());
        }));
    }
    private void check(boolean passed, String reason) {
        if (!passed) throw new AssertionError(reason);
        checks++;
    }
    private Location recover(Predicate<Location> permitted) {
        return HomeLanding.recoverSupport(player, anchor, permitted);
    }
    private void run() {
        var same = LandmarkManager.resultFields("teleport", true, "already_at_destination", "test");
        check(same.get("spentMana").getAsInt() == 0 && same.get("status").getAsString().equals("success"), "free landmark repeat");
        var moved = LandmarkManager.resultFields("teleport", true, "ok", "test");
        check(moved.get("spentMana").getAsInt() == 6, "landmark debit");
        var unknown = LandmarkManager.resultFields("teleport", false, "travel_outcome_unconfirmed", "test");
        check(!unknown.has("spentMana") && unknown.get("status").getAsString().equals("unknown")
                && !unknown.get("retryable").getAsBoolean() && unknown.get("nextRead").getAsString().equals("/mycli status"), "unconfirmed landmark effect");
        Location look = anchor.clone();
        look.setYaw(180);
        check(TravelMagic.sameWaypoint(anchor, look), "allow yaw changes");
        check(TravelMagic.sameWaypoint(anchor, anchor.clone().add(0,1e-8,0)), "float noise");
        check(!TravelMagic.sameWaypoint(anchor, anchor.clone().add(1,0,0)), "reject event redirect to adjacent tile");
        check(!TravelMagic.sameWaypoint(anchor, anchor.clone().add(0,.5,0)), "reject different support in same tile");
        check(!TravelMagic.sameWaypoint(anchor, anchor.clone().subtract(0,1e-8,0)), "reject floor boundary crossing");
        check(!TravelMagic.sameWaypoint(anchor, new Location(null,8.5,70,8.5)), "reject missing world");
        check(!TravelMagic.sameWaypoint(anchor, null), "reject missing landing");
        // Replay A: two blocks of air below the bookmark and a grass floor below that.
        set(8,67,8,Material.GRASS_BLOCK,CUBE);
        set(9,69,8,Material.STONE,CUBE);
        Location down = recover(ALLOW);
        check(down != null && down.getY()==68 && down.getX()==8.5 && down.getZ()==8.5, "vertical first");
        check(down.getYaw()==90 && down.getPitch()==-20 && anchor.getY()==70, "original unchanged");
        check(HomeLanding.exactIssue(player, down)==null, "exact support");
        blocks.clear();
        set(8,67,8,Material.GRASS_BLOCK,CUBE);
        for (int y=67; y<=71; y++) {
            int refused = y;
            check(recover(at -> at.getBlockY()!=refused)==null, "unauthorized sweep at " + y);
        }
        set(8,68,8,Material.WATER);
        check(recover(ALLOW)==null, "wet drop");
        set(8,68,8,Material.MAGMA_BLOCK,CUBE);
        check(recover(ALLOW)==null, "hot floor");
        set(8,68,8,Material.STONE,CUBE);
        check(recover(ALLOW).getY()==69, "one-block drop");
        set(8,69,8,Material.STONE,CUBE);
        check(recover(ALLOW)==null, "healthy point");
        blocks.clear();

        // Replay B: bottom east-facing stairs, the north neighbor has full grass support.
        set(8,69,8,Material.SPRUCE_STAIRS, new BoundingBox(0,0,0,1,.5,1), new BoundingBox(.5,.5,0,1,1,1));
        set(8,69,7,Material.GRASS_BLOCK,CUBE);
        Location north = recover(ALLOW);
        check(north != null && north.getY()==70 && north.getZ()==7.5 && north.getX()==8.5, "neighbor from stairs");
        check(recover(at -> at.getBlockZ()!=7)==null, "neighbor denied");
        set(8,70,7,Material.OAK_DOOR,new BoundingBox(0,0,.8125,1,1,1));
        check(HomeLanding.exactIssue(player, north)==null && recover(ALLOW)==null, "thin door between endpoints");
        set(8,70,7,Material.COBBLESTONE_WALL,CUBE);
        check(recover(ALLOW)==null, "wall");
        set(8,70,7,Material.FIRE);
        check(recover(ALLOW)==null, "fire");
        set(8,70,7,Material.AIR);
        set(8,70,8,Material.STONE,CUBE);
        check(recover(ALLOW)==null, "blocked origin");
        set(8,70,8,Material.WATER);
        check(recover(ALLOW)==null, "dangerous origin");

        blocks.clear();
        set(8,66,8,Material.STONE,CUBE);
        set(9,69,7,Material.STONE,CUBE);
        set(8,69,6,Material.STONE,CUBE);
        check(recover(ALLOW)==null, "no deep, diagonal or long jump");
        check(HomeLanding.recoverSupport(player, new Location(world,15.5,70,8.5), ALLOW)==null, "unloaded neighbor");
        System.out.println("HomeLanding recovery: " + checks + " checks passed");
    }
    public static void main(String[] args) { new HomeLandingRecoveryTest().run(); }
}
