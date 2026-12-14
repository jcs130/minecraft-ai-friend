package city.qideng.frontier;

import static org.bukkit.Material.*;
import org.bukkit.Material;

/** Local +Z is the road. All furniture, walls and rooflines stay inside one reserved lot. */
final class Inns {
    private static final String LARDER = "chests/village/village_plains_house";
    private static final String PENDANT = "lantern[hanging=true]";

    private Inns() {}

    static int[] goal(int style) {
        return switch (style) {
            case 0 -> new int[]{-6, 1, -5};
            case 1 -> new int[]{3, 6, -4};
            case 2 -> new int[]{8, 1, -6};
            default -> throw new IllegalArgumentException("unknown inn style");
        };
    }

    static void build(Plot p, int style) {
        switch (style) {
            case 0 -> riverside(p);
            case 1 -> mountain(p);
            case 2 -> copper(p);
            default -> throw new IllegalArgumentException("unknown inn style");
        }
    }

    private static void floor(Plot p, int x1, int z1, int x2, int z2, Material stone, Material boards) {
        p.fill(x1, -2, z1, x2, -1, z2, stone);
        p.fill(x1, 0, z1, x2, 0, z2, boards);
        p.fill(x1, 1, z1, x2, 16, z2, AIR);
    }

    private static void post(Plot p, int x, int z, int y1, int y2, Material beam) {
        p.fill(x, y1, z, x, y2, z, beam);
    }

    private static void room(Plot p, int x1, int z1, int x2, int z2, int bottom, int top, Material wall) {
        p.fill(x1, bottom, z1, x2, top, z1, wall);
        p.fill(x1, bottom, z2, x2, top, z2, wall);
        p.fill(x1, bottom, z1 + 1, x1, top, z2 - 1, wall);
        p.fill(x2, bottom, z1 + 1, x2, top, z2 - 1, wall);
    }

    private static void door(Plot p, int x, int y, int z, String wood, String facing) {
        String data = wood + "_door[facing=" + facing + ",hinge=left,half=";
        p.set(x, y, z, data + "lower]");
        p.set(x, y + 1, z, data + "upper]");
    }

    private static void bed(Plot p, int x, int y, int z, String color) {
        p.set(x, y, z, color + "_bed[facing=north,part=foot]");
        p.set(x, y, z - 1, color + "_bed[facing=north,part=head]");
    }

    private static void hanging(Plot p, int x, int y, int z, int drop) {
        for (int i = 1; i <= drop; i++) p.set(x, y - i, z, "iron_chain[axis=y]");
        p.set(x, y - drop - 1, z, PENDANT);
    }

    private static void table(Plot p, int x, int z, String wood) {
        p.set(x, 1, z, wood + "_stairs[facing=north,half=top]");
        p.set(x - 1, 1, z, wood + "_stairs[facing=west]");
        p.set(x + 1, 1, z, wood + "_stairs[facing=east]");
        p.set(x, 2, z, LANTERN);
    }

    private static void stair(Plot p, int x, int start, Material support, String wood) {
        for (int y = 1; y <= 5; y++) {
            int z = start + 1 - y;
            for (int dx = 0; dx < 2; dx++) {
                if (y > 1) post(p, x + dx, z, 1, y - 1, support);
                post(p, x + dx, z, y + 1, 8, AIR);
                p.set(x + dx, y, z, wood + "_stairs[facing=north]");
            }
        }
    }

    // A waterfront timber house with a side jetty, two guest rooms and a deep upper gallery.
    private static void riverside(Plot p) {
        floor(p, -11, -8, 10, 10, STONE_BRICKS, SPRUCE_PLANKS);
        for (int x : new int[]{-11, -9, -8, 8, 10}) {
            for (int z = -8; z <= 10; z += 3) {
                post(p, x, z, -2, 0, DARK_OAK_LOG);
            }
        }
        p.fill(-11, 1, -8, -11, 1, 8, SPRUCE_FENCE);
        p.fill(10, 1, -8, 10, 1, 8, SPRUCE_FENCE);
        p.fill(-10, 1, -8, 9, 1, -8, SPRUCE_FENCE);
        for (int x : new int[]{-11, 10}) {
            for (int z : new int[]{-8, 0, 8}) {
                post(p, x, z, 1, 2, DARK_OAK_LOG);
                p.set(x, 3, z, LANTERN);
            }
        }
        room(p, -8, -6, 8, 8, 1, 4, CALCITE);
        room(p, -8, -6, 8, 8, 1, 1, DARK_OAK_PLANKS);
        p.fill(-8, 5, -6, 8, 5, 9, SPRUCE_PLANKS);
        room(p, -8, -6, 8, 6, 6, 9, CALCITE);
        p.fill(-8, 9, -6, 8, 9, 6, DARK_OAK_PLANKS);
        for (int x : new int[]{-8, -4, 0, 4, 8}) {
            post(p, x, -6, 1, 9, DARK_OAK_LOG);
            post(p, x, 8, 1, 4, DARK_OAK_LOG);
            post(p, x, 6, 6, 9, DARK_OAK_LOG);
        }
        for (int x : new int[]{-8, 8}) {
            for (int z : new int[]{-2, 2, 6}) post(p, x, z, 1, 9, DARK_OAK_LOG);
            for (int z : new int[]{-5, -1, 3}) {
                p.fill(x, 2, z, x, 3, z + 2, LIGHT_BLUE_STAINED_GLASS);
                p.fill(x, 7, z, x, 8, z + 2, LIGHT_BLUE_STAINED_GLASS);
            }
        }
        for (int x : new int[]{-7, -3, 1, 5}) {
            p.fill(x, 7, -6, x + 2, 8, -6, LIGHT_BLUE_STAINED_GLASS);
            p.fill(x, 7, 6, x + 2, 8, 6, LIGHT_BLUE_STAINED_GLASS);
            if (x == -7 || x == 5) p.fill(x, 2, 8, x + 2, 3, 8, LIGHT_BLUE_STAINED_GLASS);
        }
        door(p, 0, 1, 8, "spruce", "south");
        door(p, -8, 1, 0, "spruce", "west");
        door(p, 0, 6, 6, "spruce", "south");
        p.fill(-8, 6, 9, 8, 6, 9, DARK_OAK_FENCE);
        for (int x : new int[]{-8, 8}) p.fill(x, 6, 7, x, 6, 8, DARK_OAK_FENCE);
        for (int x = -8; x <= 8; x++) {
            p.set(x, 4, 9, Math.abs(x) % 4 < 2 ? CYAN_WOOL : WHITE_WOOL);
            p.set(x, 4, 10, "dark_prismarine_slab[type=top]");
        }
        for (int x : new int[]{-7, -3, 3, 7}) {
            p.set(x, 3, 9, PENDANT);
            p.set(x, 7, 9, LANTERN);
        }
        p.fill(1, 2, 8, 2, 3, 8, CYAN_TERRACOTTA);
        p.set(1, 3, 9, "cyan_wall_banner[facing=south]");
        p.sign(2, 3, 9, "south", "～ 归帆居 ～", "江茶 · 鲜汤", "客房在二楼", "西门通栈桥");

        // Double-pitched teal tiles, held up at the corners like a boat's prow.
        for (int side : new int[]{-1, 1}) {
            for (int d = 1; d <= 8; d++) {
                int y = 14 - (d + 1) / 2;
                for (int x = -10; x <= 10; x++) {
                    int lift = Math.abs(x) == 10 ? 1 : 0;
                    if (lift == 1) p.set(x, y, d * side, DARK_OAK_PLANKS);
                    if (d % 2 == 0) {
                        p.set(x, y + lift, d * side,
                            "dark_prismarine_stairs[facing=" + (side < 0 ? "south]" : "north]"));
                    } else p.set(x, y + lift, d * side, DARK_PRISMARINE);
                }
                if (d < 7) for (int x : new int[]{-8, 8}) {
                    if (y > 10) post(p, x, d * side, 10, y - 1, CALCITE);
                }
            }
            post(p, side * 8, 0, 10, 13, DARK_OAK_LOG);
        }
        p.fill(-10, 14, 0, 10, 14, 0, DARK_PRISMARINE);
        for (int x : new int[]{-10, 10}) p.set(x, 15, 0, DARK_PRISMARINE_SLAB);

        p.fill(-6, 1, -3, -2, 1, -3, STRIPPED_SPRUCE_LOG);
        p.set(-6, 2, -3, LANTERN);
        p.set(-3, 2, -3, POTTED_AZURE_BLUET);
        p.loot(-7, 1, -5, LARDER);
        p.set(-5, 1, -5, "smoker[facing=south]");
        p.set(-4, 1, -5, CRAFTING_TABLE);
        p.set(-3, 1, -5, "furnace[facing=south]");
        p.fill(-7, 3, -5, -2, 3, -5, DARK_OAK_SLAB);
        for (int x : new int[]{-5, -3}) p.set(x, 1, -2, "spruce_stairs[facing=south]");
        table(p, -5, 3, "spruce");
        table(p, -5, 6, "spruce");
        table(p, 3, -2, "spruce");
        table(p, 3, 3, "spruce");
        p.fill(0, 0, -3, 0, 0, 7, CYAN_WOOL);
        stair(p, 6, 5, SPRUCE_PLANKS, "spruce");
        p.fill(5, 6, 1, 5, 6, 5, DARK_OAK_FENCE);
        p.fill(-7, 6, -1, 7, 8, -1, BIRCH_PLANKS);
        p.fill(0, 6, -5, 0, 8, -2, BIRCH_PLANKS);
        for (int s : new int[]{-1, 1}) {
            door(p, s * 3, 6, -1, "birch", "south");
            bed(p, s * 5, 6, -3, "cyan");
            bed(p, s * 6, 6, -3, "white");
            p.set(s * 4, 6, -4, SPRUCE_PLANKS);
            p.set(s * 4, 7, -4, LANTERN);
            p.set(s * 1, 6, -5, "chest[facing=south]");
            p.set(s * 2, 6, -5, BOOKSHELF);
            hanging(p, s * 3, 9, 3, 0);
            hanging(p, s * 2, 5, 5, 1);
        }
    }

    // A steep, open-truss lodge. Only the back half has a sleeping loft.
    private static void mountain(Plot p) {
        floor(p, -9, -8, 9, 10, COBBLESTONE, SPRUCE_PLANKS);
        room(p, -7, -7, 7, 8, 1, 2, COBBLESTONE);
        room(p, -7, -7, 7, 8, 3, 4, SPRUCE_PLANKS);
        for (int side : new int[]{-1, 1}) {
            int x = side * 7;
            for (int z : new int[]{-7, -2, 3, 8}) post(p, x, z, 1, 4, SPRUCE_LOG);
            for (int z : new int[]{-6, -1, 4}) {
                p.fill(x, 2, z, x, 3, z + 2, ORANGE_STAINED_GLASS);
            }
            p.fill(x, 5, -7, x, 5, 8, SPRUCE_LOG);
            for (int z : new int[]{-7, 8}) {
                for (int d = 0; d <= 6; d++) {
                    post(p, d * side, z, 5, 11 - d, STRIPPED_SPRUCE_LOG);
                    if (d > 0) p.set(d * side, 11 - d, z, DARK_OAK_LOG);
                }
                p.fill(-7, 5, z, 7, 5, z, DARK_OAK_LOG);
                for (int d : new int[]{2, 6}) post(p, d * side, z, 1, 5, DARK_OAK_LOG);
                p.fill(3 * side, 2, z, 3 * side, 3, z, ORANGE_STAINED_GLASS);
                p.fill(4 * side, 2, z, 4 * side, 3, z, ORANGE_STAINED_GLASS);
                post(p, side, z, 6, 9, ORANGE_STAINED_GLASS);
                post(p, 2 * side, z, 6, 8, ORANGE_STAINED_GLASS);
                post(p, 0, z, 6, 11, DARK_OAK_LOG);
            }
            for (int d = 1; d <= 9; d++) {
                int y = 12 - d;
                String face = side < 0 ? "east" : "west";
                for (int z = -9; z <= 9; z++) {
                    boolean edge = z == -9 || z == 9;
                    String tiles = edge ? "dark_oak" : "cobbled_deepslate";
                    p.set(side * d, y, z, tiles + "_stairs[facing=" + face + "]");
                    // The solid underlay seals the diagonal staircase of tiles.
                    if (d < 8) p.set(side * d, y - 1, z, edge ? DARK_OAK_PLANKS : SPRUCE_PLANKS);
                }
            }
            for (int z : new int[]{-5, 1, 6}) {
                post(p, side * 6, z, 1, 5, DARK_OAK_LOG);
                p.fill(-6, 5, z, 6, 5, z, DARK_OAK_LOG);
            }
        }
        p.fill(0, 12, -9, 0, 12, 9, COBBLED_DEEPSLATE);
        p.fill(0, 13, -9, 0, 13, 9, SNOW_BLOCK);
        p.fill(-5, 5, -6, 5, 5, -1, SPRUCE_PLANKS);
        p.fill(-5, 6, -1, 5, 6, -1, SPRUCE_FENCE);
        stair(p, -3, 3, SPRUCE_PLANKS, "spruce");
        for (int x : new int[]{-1, 2}) bed(p, x, 6, -4, "red");
        p.set(0, 6, -5, BOOKSHELF);
        p.set(0, 7, -5, LANTERN);
        p.loot(3, 6, -5, LARDER);
        p.fill(-1, 5, -3, 3, 5, -3, RED_WOOL);
        hanging(p, 0, 5, 1, 1);
        hanging(p, 0, 5, 6, 1);
        door(p, 0, 1, 8, "dark_oak", "south");
        p.sign(2, 3, 9, "south", "松烟客栈", "热炊 · 烘衣", "楼上有铺位", "入夜请轻声");
        for (int x : new int[]{-2, 2}) {
            p.set(x, 4, 9, "spruce_stairs[facing=north,half=top]");
            p.set(x, 5, 9, LANTERN);
        }
        for (int x = -6; x <= -4; x++) p.set(x, 1, 9, "spruce_log[axis=z]");
        p.set(-5, 2, 9, "spruce_log[axis=z]");
        p.set(5, 1, 9, "spruce_stairs[facing=north]");
        p.set(4, 1, 9, "spruce_stairs[facing=north]");
        p.fill(-1, 0, 9, 1, 0, 10, STONE_BRICKS);
        // A carpet immediately behind a two-block door breaks full-cell clearance.
        // Recess the wool into the boards, including the narrow loft beside the eaves.
        p.fill(0, 0, -2, 0, 0, 7, RED_WOOL);
        // Masonry hearth with a closed grate and a vent through the roof.
        p.fill(5, 1, -5, 6, 4, -3, STONE_BRICKS);
        p.fill(5, 5, -4, 5, 10, -4, STONE_BRICKS);
        p.set(5, 11, -4, "campfire[facing=south,lit=false]");
        p.set(5, 1, -4, "campfire[facing=west,lit=true]");
        p.set(5, 2, -4, AIR);
        p.set(4, 1, -4, "iron_bars[north=true,south=true]");
        p.set(4, 2, -4, "iron_bars[north=true,south=true]");
        for (int z : new int[]{-5, -3}) post(p, 4, z, 1, 2, STONE_BRICKS);
        p.fill(4, 3, -5, 4, 3, -3, DARK_OAK_SLAB);
        p.set(6, 1, -1, "smoker[facing=west]");
        p.set(6, 1, 0, CRAFTING_TABLE);
        p.fill(4, 1, 1, 4, 1, 5, STRIPPED_SPRUCE_LOG);
        p.set(4, 2, 1, LANTERN);
        p.set(4, 2, 5, POTTED_FERN);
        p.set(6, 1, 3, "barrel[facing=west]");
        p.set(6, 1, 4, "barrel[facing=west]");
        for (int z : new int[]{2, 4}) p.set(3, 1, z, "spruce_stairs[facing=west]");
        table(p, -4, 6, "dark_oak");
        table(p, -4, -4, "dark_oak");
        table(p, 1, -4, "dark_oak");
    }

    // Octagonal copper stillhouse, a flat-roofed taproom, and a courtyard under striped cloth.
    private static void copper(Plot p) {
        floor(p, -11, -9, 10, 10, TUFF_BRICKS, SMOOTH_SANDSTONE);
        for (int x = -9; x <= 9; x++) {
            for (int z = 3; z <= 8; z++) {
                if (Math.floorMod(x - z, 4) == 0) p.set(x, 0, z, YELLOW_TERRACOTTA);
            }
        }
        p.fill(-1, 0, 2, 1, 0, 10, CUT_SANDSTONE);
        p.fill(-5, 0, 4, 3, 0, 4, CUT_SANDSTONE);
        room(p, 1, -8, 9, 2, 1, 4, SMOOTH_SANDSTONE);
        p.fill(2, 0, -7, 8, 0, 1, ACACIA_PLANKS);
        p.fill(1, 5, -8, 9, 5, 2, CUT_SANDSTONE);
        room(p, 1, -8, 9, 2, 6, 6, CUT_SANDSTONE_SLAB);
        for (int x : new int[]{1, 5, 9}) {
            for (int z : new int[]{-8, 2}) {
                post(p, x, z, 1, 4, STRIPPED_ACACIA_LOG);
                p.set(x, 6, z, WAXED_EXPOSED_CUT_COPPER);
                p.set(x, 7, z, LANTERN);
            }
        }
        p.fill(9, 2, -6, 9, 3, -4, YELLOW_STAINED_GLASS);
        p.fill(9, 2, -2, 9, 3, 0, YELLOW_STAINED_GLASS);
        p.fill(6, 2, 2, 8, 3, 2, YELLOW_STAINED_GLASS);
        p.fill(2, 1, 2, 3, 3, 2, AIR);
        p.fill(1, 1, -3, 1, 3, -3, AIR);
        p.fill(4, 1, -5, 7, 1, -5, STRIPPED_ACACIA_LOG);
        p.set(4, 2, -5, LANTERN);
        p.set(7, 2, -5, POTTED_ORANGE_TULIP);
        for (int x : new int[]{5, 7}) p.set(x, 1, -4, "acacia_stairs[facing=south]");
        p.fill(4, 3, -7, 8, 3, -7, ACACIA_SLAB);
        p.set(4, 1, -7, "smoker[facing=south]");
        p.set(5, 1, -7, CRAFTING_TABLE);
        p.set(6, 1, -7, "barrel[facing=south]");
        p.loot(8, 1, -7, LARDER);
        table(p, 6, 0, "acacia");
        hanging(p, 3, 5, -2, 1);
        hanging(p, 7, 5, -2, 1);

        // The octagon has cardinal sides of length five and four clipped corners.
        for (int x = -5; x <= 5; x++) {
            for (int z = -5; z <= 5; z++) {
                int span = Math.abs(x) + Math.abs(z);
                if (span > 7) continue;
                if (Math.abs(x) == 5 || Math.abs(z) == 5 || span == 7) {
                    post(p, x - 5, z - 3, 1, 4, TUFF_BRICKS);
                    if (span == 7) post(p, x - 5, z - 3, 1, 4, POLISHED_TUFF);
                    else if (Math.abs(x) == 1 || Math.abs(z) == 1) {
                        post(p, x - 5, z - 3, 2, 3, ORANGE_STAINED_GLASS);
                    }
                } else p.set(x - 5, 0, z - 3, POLISHED_TUFF);
            }
        }
        for (int y = 5; y <= 11; y++) {
            int radius = switch (y) {
                case 5 -> 6;
                case 6, 7 -> 5;
                default -> 12 - y;
            };
            for (int x = -radius; x <= radius; x++) {
                for (int z = -radius; z <= radius; z++) {
                    int span = Math.abs(x) + Math.abs(z);
                    int cut = radius + radius / 2;
                    if (span > cut) continue;
                    boolean rim = Math.abs(x) == radius || Math.abs(z) == radius || span == cut;
                    if (!rim && y < 11) continue;
                    Material tile = y < 7 ? WAXED_OXIDIZED_CUT_COPPER : WAXED_EXPOSED_CUT_COPPER;
                    if (x == 0 || z == 0 || y == 11) tile = WAXED_CUT_COPPER;
                    p.set(x - 5, y, z - 3, tile);
                }
            }
        }
        p.set(-5, 12, -3, WAXED_CUT_COPPER);
        p.set(-5, 13, -3, LANTERN);
        hanging(p, -5, 11, -3, 6);
        door(p, -5, 1, 2, "acacia", "south");
        p.fill(0, 1, -3, 0, 3, -3, AIR);
        for (int x : new int[]{-6, -4}) {
            p.set(x, 1, -7, WAXED_CUT_COPPER);
            p.set(x, 2, -7, BREWING_STAND);
        }
        p.set(-5, 1, -7, "water_cauldron[level=3]");
        p.set(-9, 1, -3, "blast_furnace[facing=east]");
        p.set(-9, 1, -4, "barrel[facing=east]");
        p.set(-9, 1, -2, "barrel[facing=east]");
        p.set(-2, 1, -5, "chest[facing=south]");
        p.set(-2, 1, -1, CARTOGRAPHY_TABLE);
        bed(p, -7, 1, -4, "orange");
        p.set(-7, 1, -1, BOOKSHELF);
        p.set(-7, 2, -1, LANTERN);

        // Courtyard gateway. Both the garden and the bar can be reached before choosing a door.
        p.fill(-9, 1, 8, 9, 1, 8, CUT_SANDSTONE);
        p.fill(-9, 1, 3, -9, 1, 7, CUT_SANDSTONE);
        p.fill(9, 1, 3, 9, 1, 7, CUT_SANDSTONE);
        p.fill(-2, 1, 8, 2, 4, 8, SMOOTH_SANDSTONE);
        for (int x : new int[]{-2, 2}) {
            post(p, x, 8, 1, 4, CHISELED_SANDSTONE);
            p.set(x, 5, 8, LANTERN);
        }
        door(p, 0, 1, 8, "acacia", "south");
        p.fill(-1, 5, 8, 1, 5, 8, WAXED_OXIDIZED_CUT_COPPER);
        p.set(0, 6, 8, WAXED_CUT_COPPER_SLAB);
        p.set(0, 3, 9, "orange_wall_banner[facing=south]");
        p.sign(2, 3, 9, "south", "铜壶酒馆", "西院酿造", "东厅热食", "请入座");
        for (int x : new int[]{-8, -4, 4, 8}) {
            post(p, x, 7, 1, 3, ACACIA_FENCE);
            post(p, x, 3, 1, 3, ACACIA_FENCE);
        }
        for (int s : new int[]{-1, 1}) {
            for (int d = 4; d <= 8; d++) {
                Material cloth = d % 2 == 0 ? ORANGE_WOOL : YELLOW_WOOL;
                p.fill(s * d, 4, 3, s * d, 4, 7, cloth);
            }
            hanging(p, s * 6, 4, 3, 0);
            table(p, s * 6, 6, "acacia");
            p.set(s * 8, 2, 8, POTTED_CACTUS);
        }
    }
}
