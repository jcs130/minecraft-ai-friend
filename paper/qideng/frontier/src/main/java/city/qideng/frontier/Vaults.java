package city.qideng.frontier;

import org.bukkit.Material;
import static org.bukkit.Material.*;

/** The road approaches from +Z. Coordinates refer to block cells, never world positions. */
final class Vaults {
    private static final int[] SIDES = {-1, 1};
    private static final int[][] CARDINALS = {{1, 0}, {-1, 0}, {0, 1}, {0, -1}};
    private record Stone(Material wall, Material floor, Material trim, Material inlay,
                         Material lamp, String stairs) {}
    private record Tile(int floor, int roof, String rise) {}
    private final Tile[][] tiles = new Tile[41][37];
    private final Plot p;
    private final Stone s;

    private Vaults(Plot plot, int style) {
        p = plot;
        s = switch (style) {
            case 0 -> new Stone(PRISMARINE_BRICKS, DARK_PRISMARINE, WAXED_OXIDIZED_CUT_COPPER,
                SMOOTH_QUARTZ, SEA_LANTERN, "prismarine_brick_stairs");
            case 1 -> new Stone(DEEPSLATE_BRICKS, POLISHED_BLACKSTONE_BRICKS, RED_NETHER_BRICKS,
                WAXED_CUT_COPPER, OCHRE_FROGLIGHT, "polished_blackstone_brick_stairs");
            case 2 -> new Stone(DEEPSLATE_TILES, POLISHED_DEEPSLATE, PURPUR_BLOCK,
                AMETHYST_BLOCK, PEARLESCENT_FROGLIGHT, "deepslate_tile_stairs");
            default -> throw new IllegalArgumentException("unknown vault style");
        };
    }

    /** Feet of the boss, then the two guards. Every point has a dry full-block floor. */
    static int[][] points(int style) {
        return switch (style) {
            case 0 -> new int[][] {{0,-9,-16}, {-14,-9,-7}, {14,-9,-7}};
            case 1 -> new int[][] {{-8,-23,-17}, {0,-9,-7}, {15,-16,-6}};
            case 2 -> new int[][] {{12,-24,5}, {-15,-16,-6}, {0,-9,-17}};
            default -> throw new IllegalArgumentException("unknown vault style");
        };
    }

    static int[] goal(int style) {
        return switch (style) {
            case 0 -> new int[] {0,-9,-18};
            case 1 -> new int[] {-12,-23,-17};
            case 2 -> new int[] {15,-24,5};
            default -> throw new IllegalArgumentException("unknown vault style");
        };
    }

    static void build(Plot p, int style) {
        var vault = new Vaults(p, style);
        vault.entrance(style);
        // Three wide. High edge points back toward the road.
        for (int i = 1; i <= 10; i++) {
            for (int x = -1; x <= 1; x++) vault.put(x, 9 - i, -i, 5, "south");
        }
        switch (style) {
            case 0 -> vault.tides();
            case 1 -> vault.foundry();
            case 2 -> vault.stars();
        }
    }

    private void put(int x, int z, int y, int height, String rise) {
        if (tiles[x + 20][z + 22] != null) throw new IllegalStateException("overlapping rooms");
        tiles[x + 20][z + 22] = new Tile(y, y + height, rise);
    }

    // Rectangular galleries and chamfered chambers share the same continuous shell.
    private void room(int x1, int z1, int x2, int z2, int y, int height, int cut) {
        for (int x = x1; x <= x2; x++) {
            for (int z = z1; z <= z2; z++) {
                if (Math.min(x - x1, x2 - x) + Math.min(z - z1, z2 - z) >= cut)
                    put(x, z, y, height, null);
            }
        }
    }

    private void descend(int x, int z, int y, int dir, int count) {
        for (int i = 1; i <= count; i++) {
            for (int dz = -1; dz <= 1; dz++)
                put(x + dir * i, z + dz, y - i, 5, dir > 0 ? "west" : "east");
        }
    }

    private void enclose() {
        for (int x = -19; x <= 19; x++) {
            for (int z = -21; z <= 13; z++) {
                Tile t = tiles[x + 20][z + 22];
                if (t == null) continue;
                boolean border = false;
                for (int[] d : CARDINALS) {
                    int a = x + d[0], b = z + d[1];
                    Tile n = tiles[a + 20][b + 22];
                    if (n == null) {
                        if (z == 8 && b == 9 && Math.abs(x) <= 1) continue; // entrance only
                        border = true;
                        p.fill(a, t.floor, b, a, t.roof, b, s.wall);
                        p.set(a, t.floor + 1, b, s.trim);
                        p.set(a, t.roof - 1, b, s.floor);
                        if (Math.floorMod(3 * a + b, 5) == 0) p.set(a, t.floor + 3, b, s.lamp);
                    } else {
                        // Cover every height change, including the vertical faces above a lower roof.
                        if (t.roof > n.roof) p.fill(a, n.roof + 1, b, a, t.roof, b, s.wall);
                        if (t.floor < n.floor) p.fill(a, t.floor, b, a, n.floor - 1, b, s.wall);
                    }
                }
                p.set(x, t.floor, z, border ? s.trim : s.floor);
                p.fill(x, t.floor + 1, z, x, t.roof - 1, z, AIR);
                p.set(x, t.roof, z, (x % 5 == 0 || z % 5 == 0) ? s.trim : s.wall);
                if (t.rise != null) p.set(x, t.floor + 1, z, s.stairs + "[facing=" + t.rise + "]");
            }
        }
    }

    private void column(int x, int z, int bottom, int top, Material shaft) {
        p.fill(x, bottom, z, x, top, z, shaft);
        p.set(x, bottom, z, s.trim);
        p.set(x, top - 1, z, s.lamp);
        p.set(x, top, z, s.inlay);
    }

    private void entrance(int style) {
        p.fill(-8, 1, 1, 8, 15, 14, AIR);
        p.fill(-8, 0, 1, 8, 0, 13, s.wall);
        p.fill(-2, 0, 9, 2, 0, 14, s.floor);
        for (int dir : SIDES) {
            p.fill(dir * 2, 0, 9, dir * 2, 0, 14, s.inlay);
            p.set(dir * 2, 0, 13, s.lamp);
            column(4 * dir, 10, 1, 6, s.floor);
            column(4 * dir, 5, 1, 4, s.floor);
            p.fill(4 * dir, 5, 5, 4 * dir, 5, 9, s.trim);
            p.fill(3 * dir, 4, 10, 3 * dir, 5, 10, s.inlay);
            column(7 * dir, 12, 1, dir < 0 ? 3 : 4, s.wall);
        }
        p.fill(-4, 5, 8, 4, 5, 10, s.trim);
        p.fill(-3, 6, 9, 3, 6, 10, s.inlay);
        p.set(0, 5, 10, s.lamp);
        if (style == 0) {
            // A three-pronged crest, with low arched wings and broken outer piers.
            for (int x = -2; x <= 2; x += 2) {
                int top = x == 0 ? 12 : 10;
                column(x, 10, 7, top, s.wall);
                p.set(x, top + 1, 10, "quartz_stairs[facing=" + (x < 0 ? "east" : "west") + "]");
            }
            p.fill(-2, 8, 10, 2, 8, 10, s.inlay);
            for (int dir : SIDES) {
                column(7 * dir, 10, 1, 4, s.wall);
                p.fill(Math.min(4 * dir, 7 * dir), 5, 10, Math.max(4 * dir, 7 * dir), 5, 10, s.inlay);
                p.set(dir * 6, 4, 10, s.trim);
                p.set(dir * 6, 6, 10, s.lamp);
            }
            p.sign(-4, 2, 11, "south", "潮汐水宫", "两岸各藏一卷", "沿白浪踏进", "北殿听潮");
        } else if (style == 1) {
            for (int dir : SIDES) {
                int top = dir < 0 ? 13 : 9;
                int x = 6 * dir;
                p.fill(x - 1, 1, 6, x + 1, top, 8, s.wall);
                for (int y = 3; y < top; y += 4) {
                    p.fill(x - 1, y, 6, x + 1, y, 8, s.trim);
                    p.set(x, y + 1, 8, s.lamp);
                }
                p.fill(x - 1, top, 6, x + 1, top, 8, s.inlay);
                p.set(x, top + 1, 7, s.lamp);
                p.fill(2 * dir, 8, 10, 2 * dir, 10, 10, s.floor);
            }
            // The copper flywheel stands proud of the lintel.
            for (int x = -3; x <= 3; x++) for (int y = -3; y <= 3; y++) {
                int a = Math.abs(x), b = Math.abs(y);
                if (a + b == 3 || a + b == 4 && Math.max(a,b) == 2 || a == 0 || b == 0)
                    p.set(x, 9 + y, 11, x == 0 && y == 0 ? s.lamp : s.inlay);
            }
            p.sign(-4, 2, 11, "south", "琥珀熔坊", "东梯到风箱", "北行转西", "炉心仍亮");
        } else {
            // Violet crescent around a hanging star.
            for (int x = -5; x <= 5; x++) for (int y = -4; y <= 4; y++) {
                int r = x * x + y * y;
                if (r <= 21 && (x - 2) * (x - 2) + (y - 1) * (y - 1) >= 14)
                    p.set(x, 10 + y, 10, r >= 15 ? s.inlay : s.trim);
            }
            for (int y = 11; y <= 14; y++) p.set(2, y, 10, "iron_chain[axis=y]");
            p.set(2, 15, 10, s.inlay);
            p.set(2, 10, 10, s.lamp);
            for (int dir : SIDES) column(6 * dir, 7, 1, 8, CALCITE);
            p.sign(-4, 2, 11, "south", "紫曜星库", "北室摊星图", "西下穿书廊", "转东见穹顶");
        }
    }

    private void rose(int cx, int y, int cz, int radius) {
        for (int x = -radius; x <= radius; x++) for (int z = -radius; z <= radius; z++) {
            int r = Math.abs(x) + Math.abs(z);
            if (r == radius || r < radius && (x == 0 || z == 0))
                p.set(cx + x, y, cz + z, r == 0 || r == radius && (x == 0 || z == 0) ? s.lamp : s.inlay);
        }
    }

    private void tides() {
        room(-6,-12, 6,-2, -10,7,2);
        room(-1,-14, 1,-13, -10,5,0);
        room(-8,-20, 8,-15, -10,8,1);
        for (int dir : SIDES) {
            int x = 14 * dir;
            room(x-4,-11, x+4,-3, -10,6,1);
            room(8*dir-1,-8, 8*dir+1,-6, -10,5,0);
            room(x-1,-18, x+1,-12, -10,5,0);
            int start = dir < 0 ? -12 : 9;
            room(start,-18, start+3,-16, -10,5,0);
        }
        enclose();
        rose(0, -10, -7, 4);
        for (int dir : SIDES) {
            int x = 14 * dir;
            for (int z : new int[]{-10, -4}) {
                column(4*dir, z, -9, -4, QUARTZ_PILLAR);
                for (int dx : SIDES) column(x+2*dx, z, -9, -5, PRISMARINE);
            }
            // Sealed blue glass channels below the two side galleries.
            for (int z = -17; z <= -4; z++) {
                p.set(x, -11, z, z % 3 == 0 ? s.lamp : s.wall);
                p.set(x, -10, z, CYAN_STAINED_GLASS);
            }
            p.set(x, -10, -7, s.inlay);
            p.loot(17*dir, -9, -7, "chests/underwater_ruin_big");
            for (int dx : new int[]{3,6}) column(dx*dir, -19, -9, -3, QUARTZ_PILLAR);
            for (int y = -9; y <= -4; y++) p.set(dir, y, -20, y % 2 == 0 ? s.lamp : s.trim);
            p.set(2*dir, -9, -19, s.trim);
            p.set(2*dir, -8, -19, s.lamp);
        }
        p.loot(0, -9, -19, "chests/shipwreck_treasure");
    }

    private void foundry() {
        room(-5,-10, 5,-2, -10,6,1);
        room(-17,-9, -10,-3, -10,6,1);
        room(-9,-7, -6,-5, -10,5,0);
        descend(5, -6, -10, 1, 7);
        room(13,-10, 18,-1, -17,7,1);
        room(14,-13, 16,-11, -17,5,0);
        room(9,-20, 18,-14, -17,7,1);
        descend(9, -17, -17, -1, 7);
        room(-15,-20, 1,-13, -24,8,2);
        enclose();
        rose(0, -10, -6, 3);
        for (int dir : SIDES) {
            column(4*dir, -9, -9, -5, POLISHED_BASALT);
            column(4*dir, -3, -9, -5, POLISHED_BASALT);
            p.fill(-16, -9, -6+2*dir, -12, -9, -6+2*dir, s.inlay);
            p.set(-14, -8, -6+2*dir, ANVIL);
        }
        p.loot(-16, -9, -6, "chests/abandoned_mineshaft");
        for (int z : new int[]{-4,-8,-16,-18}) {
            column(17, z, -16, -11, POLISHED_BASALT);
            p.set(16, -16, z, s.trim);
        }
        p.loot(14, -16, -19, "chests/ruined_portal");
        // Recessed hot channels, capped along their entire length with orange glass.
        for (int z : new int[]{-19, -15}) {
            for (int x = -13; x <= -1; x++) {
                p.set(x, -25, z, x % 3 == 0 ? s.lamp : MAGMA_BLOCK);
                p.set(x, -24, z, ORANGE_STAINED_GLASS);
            }
            for (int x : new int[]{-12,-8,-4,0}) {
                column(x, z, -23, -17, POLISHED_BASALT);
                p.fill(x, -17, -19, x, -17, -15, s.trim);
                p.set(x, -17, -17, s.lamp);
            }
        }
        p.fill(-15, -23, -18, -15, -19, -16, s.inlay);
        p.fill(-15, -22, -17, -15, -20, -17, s.lamp);
        p.loot(-13, -23, -17, "chests/simple_dungeon");
    }

    private void stars() {
        room(-5,-10, 5,-2, -10,7,1);
        room(-1,-14, 1,-11, -10,5,0);
        room(-5,-20, 5,-15, -10,7,1);
        descend(-5, -6, -10, -1, 7);
        room(-18,-11, -13,-2, -17,7,1);
        room(-16,-1, -14,3, -17,5,0);
        room(-18,4, -11,12, -17,7,1);
        descend(-11, 11, -17, 1, 8);
        room(-2,10, 5,12, -25,5,0);
        room(3,4, 5,9, -25,5,0);
        room(6,-1, 18,11, -25,10,3);
        room(11,-5, 13,-2, -25,5,0);
        room(9,-12, 15,-6, -25,6,1);
        enclose();
        rose(0, -10, -6, 3);
        rose(0, -10, -17, 2);
        p.loot(0, -9, -19, "chests/stronghold_corridor");
        for (int z = -10; z <= -3; z++) {
            p.fill(-18, -16, z, -18, -13, z, BOOKSHELF);
            if (z % 3 == 0) p.set(-17, -13, z, s.lamp);
        }
        for (int x : new int[]{-17,-12}) {
            p.fill(x, -16, 5, x, -13, 9, BOOKSHELF);
            column(x, 10, -16, -11, CALCITE);
        }
        p.loot(-15, -16, 6, "chests/stronghold_library");
        // An eight-point compass on the floor and a stepped rotunda under the sky mosaic.
        rose(12, -25, 5, 5);
        for (int dx = -6; dx <= 6; dx++) for (int dz = -6; dz <= 6; dz++) {
            int r = dx * dx + dz * dz;
            if (r > 44) continue;
            int x = 12 + dx, z = 5 + dz;
            if (Math.abs(dx) == Math.abs(dz) && dx != 0)
                p.set(x, -25, z, Math.abs(dx) == 4 ? s.lamp : s.trim);
            int y = r > 32 ? -18 : r > 18 ? -17 : r > 6 ? -16 : -15;
            p.fill(x, y, z, x, -15, z, r % 5 == 0 ? s.lamp : r > 32 ? s.trim : s.inlay);
        }
        for (int dx : SIDES) for (int dz : SIDES)
            column(12 + 4*dx, 5 + 4*dz, -24, -18, CALCITE);
        for (int y = -18; y <= -16; y++) p.set(12, y, 5, "iron_chain[axis=y]");
        p.set(12, -19, 5, s.lamp);
        p.loot(12, -24, -10, "chests/stronghold_crossing");
        p.loot(16, -24, 5, "chests/simple_dungeon");
    }
}
