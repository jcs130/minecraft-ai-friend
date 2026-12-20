package org.afuhome.agentfriend;

import java.util.ArrayList;
import java.util.Comparator;
import java.util.EnumSet;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.function.Predicate;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.World;
import org.bukkit.block.Block;
import org.bukkit.block.data.Lightable;
import org.bukkit.block.data.Waterlogged;
import org.bukkit.entity.Player;
import org.bukkit.entity.Entity;
import org.bukkit.util.BoundingBox;

/** Bounded native collision checks, no terrain edits or chunk generation. */
final class HomeLanding {
    static final int RADIUS = 3, VERTICAL = 2, MAX_READS = 512;
    private static final double EPS = 1e-5;
    private static final EnumSet<Material> HAZARDS = EnumSet.of(Material.LAVA, Material.FIRE,
            Material.SOUL_FIRE, Material.MAGMA_BLOCK, Material.CACTUS, Material.SWEET_BERRY_BUSH,
            Material.POWDER_SNOW, Material.WITHER_ROSE, Material.POINTED_DRIPSTONE,
            Material.CAMPFIRE, Material.SOUL_CAMPFIRE, Material.NETHER_PORTAL,
            Material.END_PORTAL, Material.END_GATEWAY);
    record Issue(String code, String description) {}
    record Selection(Location destination, Issue originalIssue, int blockReads) {
        boolean found() { return destination != null; }
        boolean alternate() { return found() && originalIssue != null; }
    }
    private record Key(int x, int y, int z) {}
    private static final List<Key> SUPPORT_STEPS = List.of(
            new Key(0, -1, 0), new Key(0, -2, 0),
            new Key(0, 0, -1), new Key(1, 0, 0), new Key(0, 0, 1), new Key(-1, 0, 0));
    private record Cell(Block block, List<BoundingBox> boxes) {}
    private final Location anchor;
    private final World world;
    private final double halfWidth, height;
    private final Map<Key, Cell> cells = new HashMap<>();

    HomeLanding(Entity player, Location anchor) {
        this.anchor = anchor == null ? null : anchor.clone();
        world = anchor == null ? null : anchor.getWorld();
        halfWidth = Math.max(.3, player.getWidth() / 2);
        height = Math.max(1.8, player.getHeight());
    }

    HomeLanding(Location anchor) {
        this.anchor=anchor==null?null:anchor.clone();world=anchor==null?null:anchor.getWorld();halfWidth=.3;height=1.8;
    }
    static Issue exactIssue(Location at) {
        try { return new HomeLanding(at).inspect(at); }
        catch (ScanLimit limit) { return new Issue("scan_limit", "落点安全检查达到上限"); }
    }

    Selection select() { return select(at -> true); }

    Selection select(Predicate<Location> permitted) {
        if (world == null || !finite(anchor)) return new Selection(null, new Issue("world_unavailable", "村庄传送点未就绪"), 0);
        int cx = anchor.getBlockX() >> 4, cz = anchor.getBlockZ() >> 4;
        // At most the original generated chunk may load; never load all search columns.
        if (!world.isChunkLoaded(cx, cz) && (!world.isChunkGenerated(cx, cz) || !world.loadChunk(cx, cz, false)))
            return new Selection(null, new Issue("chunk_unavailable", "村庄区块未就绪"), 0);
        Issue original;
        try {
            original = permitted.test(anchor) ? inspect(anchor) : new Issue("outside_home", "落点超出住房保护范围");
            if (original == null) return new Selection(anchor.clone(), null, cells.size());
            List<Location> candidates = new ArrayList<>();
            for (int dx = -RADIUS; dx <= RADIUS; dx++) for (int dz = -RADIUS; dz <= RADIUS; dz++) {
                double x = anchor.getBlockX() + dx + .5, z = anchor.getBlockZ() + dz + .5;
                if (Math.pow(x - anchor.getX(), 2) + Math.pow(z - anchor.getZ(), 2) > RADIUS * RADIUS + EPS) continue;
                for (int y = (int)Math.floor(anchor.getY() - VERTICAL) - 1; y <= (int)Math.floor(anchor.getY() + VERTICAL); y++) {
                    Cell cell = cell((int)Math.floor(x), y, (int)Math.floor(z));
                    if (cell == null || dangerous(cell.block())) continue;
                    for (BoundingBox box : cell.boxes()) {
                        double top = box.getMaxY();
                        if (Math.abs(top - anchor.getY()) > VERTICAL + EPS || x < box.getMinX() || x > box.getMaxX()
                                || z < box.getMinZ() || z > box.getMaxZ()) continue;
                        candidates.add(new Location(world, x, top, z, anchor.getYaw(), anchor.getPitch()));
                    }
                }
            }
            candidates.sort(Comparator.comparingDouble((Location p) -> p.distanceSquared(anchor))
                    .thenComparingDouble(p -> Math.abs(p.getY() - anchor.getY()))
                    .thenComparingDouble(Location::getX).thenComparingDouble(Location::getZ).thenComparingDouble(Location::getY));
            for (Location at : candidates) if (permitted.test(at) && inspect(at) == null) return new Selection(at, original, cells.size());
        } catch (ScanLimit limit) {
            return new Selection(null, new Issue("scan_limit", "附近安全检查达到上限，不能确认可用落点"), cells.size());
        }
        return new Selection(null, original, cells.size());
    }

    /** Fresh checks for teleport redirections: no stale cache or additional chunk load. */
    static boolean accepts(Player player, Location anchor, Location at) {
        try { return new HomeLanding(player, anchor).inspect(at) == null; }
        catch (ScanLimit limit) { return false; }
    }

    /** An exact personal bookmark uses the same native shape checks without searching or loading a neighbor. */
    static Issue exactIssue(Player player, Location at) {
        try { return new HomeLanding(player, at).inspect(at); }
        catch (ScanLimit limit) { return new Issue("scan_limit", "落点安全检查达到上限"); }
    }

    /**
     * An owner's bookmark may have lost its floor. Resolve only an unsupported, otherwise
     * clear anchor. The caller supplies a position-only authorization check and still
     * validates the final destination. Never mutate the saved point or request a chunk.
     */
    static Location recoverSupport(Player player, Location anchor, Predicate<Location> permitted) {
        if (player == null || anchor == null || permitted == null || !finite(anchor)) return null;
        HomeLanding scan = new HomeLanding(player, anchor);
        try {
            if (scan.world == null || !permitted.test(anchor.clone())) return null;
            Issue issue = scan.inspect(scan.anchor);
            if (issue == null || !issue.code().equals("no_support")) return null;
            for (Key step : SUPPORT_STEPS) {
                Location at = scan.anchor.clone().add(step.x(), step.y(), step.z());
                if (scan.inspect(at) == null && scan.clearSweep(at, permitted)) return at;
            }
        } catch (ScanLimit limit) { return null; }
        return null;
    }

    private BoundingBox bodyAt(Location at) {
        return new BoundingBox(at.getX() - halfWidth + EPS, at.getY() + EPS, at.getZ() - halfWidth + EPS,
                at.getX() + halfWidth - EPS, at.getY() + height - EPS, at.getZ() + halfWidth - EPS);
    }

    private boolean clearSweep(Location at, Predicate<Location> permitted) {
        if (!permitted.test(at.clone())) return false;
        // Every step is axis-aligned. The union covers the full path, including the
        // gap between the two endpoint hitboxes where a thin door can stand.
        BoundingBox sweep = bodyAt(anchor).union(bodyAt(at));
        int floor = (int)Math.floor(at.getY() - EPS);
        for (int x = (int)Math.floor(sweep.getMinX()); x <= (int)Math.floor(sweep.getMaxX()); x++)
            for (int z = (int)Math.floor(sweep.getMinZ()); z <= (int)Math.floor(sweep.getMaxZ()); z++)
                for (int y = floor; y <= (int)Math.floor(sweep.getMaxY()); y++) {
                    Cell cell = cell(x, y, z);
                    if (cell == null || dangerous(cell.block()) || cell.boxes().stream().anyMatch(sweep::overlaps)
                            || !permitted.test(new Location(world, x + .5, y + .5, z + .5))) return false;
                }
        return true;
    }

    static Issue walkIssue(Location at) {
        try { return new HomeLanding(at).inspect(at,false); }
        catch (ScanLimit limit) { return new Issue("scan_limit", "路线检查达到上限"); }
    }

    private Issue inspect(Location at) { return inspect(at,true); }
    private Issue inspect(Location at, boolean fullSupport) {
        if (world == null || at == null || at.getWorld() != world || !finite(at)) return new Issue("wrong_world", "目标世界或坐标无效");
        if (Math.pow(at.getX() - anchor.getX(), 2) + Math.pow(at.getZ() - anchor.getZ(), 2) > RADIUS * RADIUS + EPS
                || Math.abs(at.getY() - anchor.getY()) > VERTICAL + EPS) return new Issue("outside_search", "目标超出村庄安全搜索范围");
        if (at.getY() < world.getMinHeight() || at.getY() + height > world.getMaxHeight()) return new Issue("world_height", "目标高度不可用");
        BoundingBox body = bodyAt(at);
        var border = world.getWorldBorder(); var center = border.getCenter(); double half = border.getSize() / 2;
        if (body.getMinX() < center.getX() - half || body.getMaxX() > center.getX() + half
                || body.getMinZ() < center.getZ() - half || body.getMaxZ() > center.getZ() + half)
            return new Issue("outside_border", "目标身体越过世界边界");
        for (int x = (int)Math.floor(body.getMinX()); x <= (int)Math.floor(body.getMaxX()); x++)
            for (int z = (int)Math.floor(body.getMinZ()); z <= (int)Math.floor(body.getMaxZ()); z++)
                for (int y = (int)Math.floor(at.getY() - EPS); y <= (int)Math.floor(body.getMaxY()); y++) {
                    Cell cell = cell(x, y, z);
                    if (cell == null) return new Issue("chunk_unavailable", "附近区块未就绪，未强行加载");
                    if (cell.boxes().stream().anyMatch(body::overlaps)) return blocked(cell.block(), "body_blocked", "身体空间受阻");
                    if (dangerous(cell.block()) && body.overlaps(new BoundingBox(x, y, z, x + 1, y + 1, z + 1)))
                        return blocked(cell.block(), "hazard", "身体触及危险方块");
                }
        // All four footprint corners and the center need support at the exact feet height.
        double inset = halfWidth - .02;
        for (double[] point : fullSupport ? new double[][]{{at.getX(), at.getZ()}, {at.getX()-inset, at.getZ()-inset},
                {at.getX()-inset, at.getZ()+inset}, {at.getX()+inset, at.getZ()-inset}, {at.getX()+inset, at.getZ()+inset}} : new double[][]{{at.getX(),at.getZ()}}) {
            boolean supported = false;
            for (int y = (int)Math.floor(at.getY() - EPS); y >= (int)Math.floor(at.getY() - EPS) - 1; y--) {
                Cell cell = cell((int)Math.floor(point[0]), y, (int)Math.floor(point[1]));
                if (cell == null) return new Issue("chunk_unavailable", "支撑区块未就绪");
                if (dangerous(cell.block()) && cell.boxes().stream().anyMatch(box -> Math.abs(box.getMaxY() - at.getY()) < EPS * 2))
                    return blocked(cell.block(), "hazard", "脚下是危险方块");
                if (cell.boxes().stream().anyMatch(box -> Math.abs(box.getMaxY() - at.getY()) < EPS * 2
                        && point[0] >= box.getMinX() - EPS && point[0] <= box.getMaxX() + EPS
                        && point[1] >= box.getMinZ() - EPS && point[1] <= box.getMaxZ() + EPS)) supported = true;
                if (supported) break;
            }
            if (!supported) return new Issue("no_support", "脚下缺少稳定支撑");
        }
        return null;
    }

    private Cell cell(int x, int y, int z) {
        if (y < world.getMinHeight() || y >= world.getMaxHeight() || !world.isChunkLoaded(x >> 4, z >> 4)) return null;
        Key key = new Key(x, y, z); Cell known = cells.get(key); if (known != null) return known;
        if (cells.size() >= MAX_READS) throw new ScanLimit();
        Block block = world.getBlockAt(x, y, z);
        Cell value = new Cell(block, block.getCollisionShape().getBoundingBoxes().stream().map(box -> box.clone().shift(x, y, z)).toList());
        cells.put(key, value); return value;
    }
    private static boolean finite(Location at) { return Double.isFinite(at.getX()) && Double.isFinite(at.getY()) && Double.isFinite(at.getZ()); }
    private static boolean dangerous(Block b) {
        if (b.isLiquid() || b.getBlockData() instanceof Waterlogged water && water.isWaterlogged()) return true;
        return HAZARDS.contains(b.getType()) && (!(b.getBlockData() instanceof Lightable light) || light.isLit());
    }
    private static Issue blocked(Block b, String code, String description) {
        return new Issue(code, description + "（" + b.getType().getKey() + "，" + b.getWorld().getKey() + " " + b.getX() + "," + b.getY() + "," + b.getZ() + "）");
    }
    private static final class ScanLimit extends RuntimeException {}
}
