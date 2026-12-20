package org.qiandengji.hudpilot;

import java.util.List;
import java.util.Map;
import java.util.Set;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.World;
import org.bukkit.entity.BlockDisplay;
import org.bukkit.entity.Display;
import org.bukkit.entity.ItemDisplay;
import org.bukkit.inventory.ItemStack;
import org.bukkit.util.Transformation;
import org.joml.Quaternionf;
import org.joml.Vector3f;

/**
 * Zero-block-edit micro-dioramas for Cloud City hubs, modeled after SouthDesk.
 * Every prop is placed strictly outside SkyWalks patrol footprints and uses transient Displays.
 */
final class SkyDecor {
    record Offset(double dx, double dz) {}

    private static final List<Offset> BARTON_CANDIDATES = List.of(
            new Offset(2.0, -0.5), new Offset(2.0, 0.5), new Offset(0.0, 2.0));
    private static final List<Offset> SULI_CANDIDATES = List.of(
            new Offset(-1.8, 0.5), new Offset(-2.0, -0.5), new Offset(-1.8, -1.5));
    private static final List<Offset> ALLEN_CANDIDATES = List.of(
            new Offset(1.8, -1.5), new Offset(2.0, 0.0), new Offset(1.8, 1.5));
    private static final List<Offset> SPIRE_CORNERS = List.of(
            new Offset(-1.35, -1.35), new Offset(1.35, -1.35),
            new Offset(-1.35, 1.35), new Offset(1.35, 1.35));

    // Exact relative integer cell sets matching SkyWalks.patrol for safe non-overlap checks.
    private static final Map<String, Set<Long>> PATROL_CELLS = Map.of(
            "npc_barton", packCells(0, -1, 0, -2, 1, -2, 1, -1, 1, 0, 1, 1, 0, 1, 0, 0),
            "npc_suli", packCells(0, -1, 0, -2, 1, -2, 1, -1, 0, 0, 0, 1, 0, 2),
            "npc_allen", packCells(0, -1, 0, -2, -1, -2, -1, -1, -1, 0, -1, 1, -1, 2, 0, 2, 0, 1, 0, 0));

    private SkyDecor() {}

    private static long cellKey(int dx, int dz) {
        return (((long) dx) << 32) ^ (dz & 0xffff_ffffL);
    }

    private static Set<Long> packCells(int... coords) {
        Set<Long> set = new java.util.HashSet<>();
        for (int i = 0; i < coords.length; i += 2) {
            set.add(cellKey(coords[i], coords[i + 1]));
        }
        return java.util.Collections.unmodifiableSet(set);
    }

    static boolean overlapsPatrol(String id, double dx, double dz) {
        Set<Long> blocked = PATROL_CELLS.get(id);
        if (blocked == null) {
            return false;
        }
        return blocked.contains(cellKey((int) Math.round(dx), (int) Math.round(dz)));
    }

    static void place(String id, Location home, List<Display> parts) {
        if (id == null || home == null || home.getWorld() == null || parts == null) {
            return;
        }
        switch (id) {
            case "npc_barton" -> {
                Location anchor = pickAnchor(home, BARTON_CANDIDATES);
                if (anchor != null) buildBarton(anchor, parts);
            }
            case "npc_suli" -> {
                Location anchor = pickAnchor(home, SULI_CANDIDATES);
                if (anchor != null) buildSuLi(anchor, parts);
            }
            case "npc_allen" -> {
                Location anchor = pickAnchor(home, ALLEN_CANDIDATES);
                if (anchor != null) buildAllen(anchor, parts);
            }
            case "nw_spire_seal" -> buildSpirePylons(home, parts);
            default -> {}
        }
    }

    private static Location pickAnchor(Location home, List<Offset> candidates) {
        for (Offset off : candidates) {
            Location loc = home.clone().add(off.dx(), 0.0, off.dz());
            if (safeSpot(loc)) {
                return loc;
            }
        }
        return null;
    }

    private static boolean safeSpot(Location loc) {
        World w = loc.getWorld();
        if (w == null) return false;
        int bx = loc.getBlockX(), by = loc.getBlockY(), bz = loc.getBlockZ();
        if (!w.isChunkLoaded(bx >> 4, bz >> 4)) return false;
        if (!w.getBlockAt(bx, by - 1, bz).getType().isSolid()) return false;
        return w.getBlockAt(bx, by, bz).isEmpty() && w.getBlockAt(bx, by + 1, bz).isEmpty();
    }

    private static void register(Display part, List<Display> parts, float sx, float sy, float sz, float rotDeg, boolean bright) {
        part.setInvulnerable(true);
        part.setPersistent(false);
        part.setGravity(false);
        Quaternionf rot = rotDeg == 0f ? new Quaternionf() : new Quaternionf().rotateY((float) Math.toRadians(rotDeg));
        part.setTransformation(new Transformation(new Vector3f(), rot, new Vector3f(sx, sy, sz), new Quaternionf()));
        part.addScoreboardTag("qd_sky_decor");
        part.setViewRange(0.78f);
        if (bright) {
            part.setBrightness(new Display.Brightness(15, 15));
        }
        parts.add(part);
    }

    private static void block(
            Location base, List<Display> parts, Material mat,
            double x, double y, double z, float w, float h, float d, boolean bright) {
        World world = base.getWorld();
        if (world == null) return;
        Location at = base.clone().add(x - w / 2.0, y, z - d / 2.0);
        BlockDisplay pane = world.spawn(at, BlockDisplay.class, e -> e.setBlock(mat.createBlockData()));
        register(pane, parts, w, h, d, 0f, bright);
    }

    private static void prop(
            Location base, List<Display> parts, Material item,
            double x, double y, double z, float scale, float rotDeg) {
        World world = base.getWorld();
        if (world == null) return;
        ItemDisplay pane = world.spawn(base.clone().add(x, y, z), ItemDisplay.class, e -> e.setItemStack(ItemStack.of(item)));
        register(pane, parts, scale, scale, scale, rotDeg, false);
    }

    private static void buildBarton(Location base, List<Display> parts) {
        block(base, parts, Material.POLISHED_DEEPSLATE, 0, 0, 0, 1.12f, 0.16f, 0.72f, false);
        block(base, parts, Material.DARK_OAK_PLANKS, -0.08, 0.16, 0, 0.94f, 0.52f, 0.60f, false);
        block(base, parts, Material.STRIPPED_CHERRY_LOG, -0.08, 0.68, 0, 1.06f, 0.08f, 0.68f, false);
        block(base, parts, Material.ANVIL, 0.30, 0.76, 0.02, 0.52f, 0.52f, 0.52f, false);
        block(base, parts, Material.CHISELED_COPPER, -0.34, 0.76, -0.14, 0.28f, 0.05f, 0.28f, false);
        block(base, parts, Material.OCHRE_FROGLIGHT, -0.34, 0.81, -0.14, 0.22f, 0.22f, 0.22f, true);
        prop(base, parts, Material.IRON_SWORD, -0.12, 0.94, 0.14, 0.44f, 35f);
        prop(base, parts, Material.HONEY_BOTTLE, -0.34, 1.14, 0.12, 0.34f, 0f);
    }

    private static void buildSuLi(Location base, List<Display> parts) {
        block(base, parts, Material.DARK_OAK_PLANKS, 0, 0, 0, 0.84f, 0.38f, 0.60f, false);
        block(base, parts, Material.CHERRY_SLAB, 0, 0.38, 0, 0.98f, 0.10f, 0.72f, false);
        block(base, parts, Material.OCHRE_FROGLIGHT, -0.32, 0.48, -0.18, 0.18f, 0.20f, 0.18f, true);
        block(base, parts, Material.CHISELED_COPPER, -0.32, 0.68, -0.18, 0.22f, 0.04f, 0.22f, false);
        prop(base, parts, Material.FLOWER_POT, 0.28, 0.64, -0.14, 0.30f, 0f);
        prop(base, parts, Material.HONEY_BOTTLE, -0.02, 0.66, 0.04, 0.34f, 15f);
        prop(base, parts, Material.COOKIE, 0.22, 0.58, 0.18, 0.32f, -20f);
    }

    private static void buildAllen(Location base, List<Display> parts) {
        block(base, parts, Material.POLISHED_DEEPSLATE, 0, 0, 0, 1.06f, 0.42f, 0.48f, false);
        block(base, parts, Material.OXIDIZED_CUT_COPPER, 0, 0.42, 0, 1.14f, 0.10f, 0.54f, false);
        block(base, parts, Material.CHISELED_COPPER, 0.36, 0.52, 0, 0.22f, 0.05f, 0.22f, false);
        block(base, parts, Material.OCHRE_FROGLIGHT, 0.36, 0.57, 0, 0.18f, 0.20f, 0.18f, true);
        prop(base, parts, Material.IRON_SWORD, -0.22, 0.76, 0.02, 0.48f, 25f);
        prop(base, parts, Material.SHIELD, 0.08, 0.76, 0.06, 0.48f, -15f);
    }

    private static void buildSpirePylons(Location home, List<Display> parts) {
        for (Offset off : SPIRE_CORNERS) {
            Location corner = home.clone().add(off.dx(), 0.0, off.dz());
            if (!safeSpot(corner)) {
                continue;
            }
            block(corner, parts, Material.POLISHED_DEEPSLATE, 0, 0, 0, 0.28f, 0.32f, 0.28f, false);
            block(corner, parts, Material.GOLD_BLOCK, 0, 0.32, 0, 0.22f, 0.06f, 0.22f, false);
            block(corner, parts, Material.AMETHYST_BLOCK, 0, 0.38, 0, 0.18f, 0.20f, 0.18f, true);
            block(corner, parts, Material.OCHRE_FROGLIGHT, 0, 0.58, 0, 0.12f, 0.12f, 0.12f, true);
        }
    }

    public static void main(String[] args) {
        for (Offset off : BARTON_CANDIDATES) {
            if (overlapsPatrol("npc_barton", off.dx(), off.dz())) {
                throw new AssertionError("Barton decor overlaps patrol at " + off);
            }
        }
        for (Offset off : SULI_CANDIDATES) {
            if (overlapsPatrol("npc_suli", off.dx(), off.dz())) {
                throw new AssertionError("SuLi decor overlaps patrol at " + off);
            }
        }
        for (Offset off : ALLEN_CANDIDATES) {
            if (overlapsPatrol("npc_allen", off.dx(), off.dz())) {
                throw new AssertionError("Allen decor overlaps patrol at " + off);
            }
        }
        for (Offset off : SPIRE_CORNERS) {
            if (Math.hypot(off.dx(), off.dz()) < 1.5) {
                throw new AssertionError("Spire corner too close to center hitbox: " + off);
            }
        }
        System.out.println("SKY_DECOR_TESTS_PASSED");
    }
}
