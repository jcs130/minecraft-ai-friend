package city.qideng.frontier;

import org.bukkit.Material;
import static org.bukkit.Material.*;

/** Street-facing workshops. No ornamental extra workstations compete for the resident's job. */
final class Homes {
    private record Trade(Material station, String shop, String specialty, String color) {}

    private static final Trade[][] TRADES = {
        {
            new Trade(COMPOSTER, "稻香铺", "新谷 · 瓜果", "yellow"),
            new Trade(LECTERN, "藏书楼", "校书 · 装帧", "green"),
            new Trade(CARTOGRAPHY_TABLE, "绘舆坊", "山川 · 水路", "light_blue"),
            new Trade(BARREL, "鱼行", "江鲜 · 晒网", "cyan"),
            new Trade(BREWING_STAND, "药庐", "草木 · 煎茶", "purple")
        }, {
            new Trade(LOOM, "染织屋", "蓝染 · 绢布", "blue"),
            new Trade(FLETCHING_TABLE, "矢铺", "羽饰 · 竹工", "white"),
            new Trade(BARREL, "鱼市", "海盐 · 鲜鱼", "cyan"),
            new Trade(CAULDRON, "革屋", "旅袋 · 皮靴", "brown"),
            new Trade(SMITHING_TABLE, "锻冶屋", "农具 · 修缮", "gray")
        }, {
            new Trade(BLAST_FURNACE, "甲胄工坊", "铁艺 · 护具", "light_gray"),
            new Trade(SMOKER, "熏肉坊", "山盐 · 熏肉", "red"),
            new Trade(STONECUTTER, "石刻坊", "石雕 · 碑刻", "white"),
            new Trade(GRINDSTONE, "铁匠铺", "磨石 · 铁艺", "black"),
            new Trade(LECTERN, "书院", "抄写 · 借阅", "green")
        }
    };

    private Homes() {}

    static Material station(int style, int job) {
        return TRADES[style][job].station;
    }

    static void build(Plot p, int style, int job) {
        Trade trade = TRADES[style][job];
        Material floor = switch (style) {
            case 0 -> DARK_OAK_PLANKS;
            case 1 -> BIRCH_PLANKS;
            default -> OAK_PLANKS;
        };
        Material post = style == 1 ? STRIPPED_SPRUCE_LOG : DARK_OAK_LOG;
        Material wall = switch (style) {
            case 0 -> CALCITE;
            case 1 -> WHITE_TERRACOTTA;
            default -> job % 2 == 0 ? WHITE_TERRACOTTA : YELLOW_TERRACOTTA;
        };
        Material window = switch (style) {
            case 0 -> LIGHT_GRAY_STAINED_GLASS;
            case 1 -> WHITE_STAINED_GLASS;
            default -> YELLOW_STAINED_GLASS;
        };
        p.fill(-4, -1, -4, 4, -1, 4, STONE_BRICKS);
        p.fill(-4, 0, -4, 4, 0, 4, floor);
        p.fill(-6, 1, -6, 6, 13, 6, AIR);
        p.fill(-1, 0, 5, 1, 0, 6, style == 1 ? SPRUCE_PLANKS : STONE_BRICKS);
        for (int s : new int[]{-1, 1}) {
            int a = s * 4;
            p.fill(-4, 1, a, 4, 4, a, wall);
            p.fill(a, 1, -3, a, 4, 3, wall);
            p.fill(-4, 4, a, 4, 4, a, post);
            p.fill(a, 4, -3, a, 4, 3, post);
            for (int x : new int[]{-4, -1, 1, 4}) p.fill(x, 1, a, x, 3, a, post);
            p.fill(a, 1, 0, a, 3, 0, post);
            p.fill(a, 2, 1, a, 3, 2, window);
            p.fill(a, 2, -3, a, 3, -2, window);
            p.fill(-3, 2, a, -2, 3, a, window);
            p.fill(2, 2, a, 3, 3, a, window);
        }
        p.fill(-3, 4, -3, 3, 4, 3, floor);
        switch (style) {
            case 0 -> courtyardRoof(p, job);
            case 1 -> shojiShop(p, job);
            case 2 -> halfTimber(p, job);
            default -> throw new IllegalArgumentException("unknown home style");
        }
        String wood = switch (style) { case 0 -> "dark_oak"; case 1 -> "spruce"; default -> "oak"; };
        p.set(0, 1, 4, wood + "_door[facing=south,half=lower,hinge=left]");
        p.set(0, 2, 4, wood + "_door[facing=south,half=upper,hinge=left]");
        p.set(2, 3, 4, post);
        p.sign(2, 3, 5, "south", trade.shop, trade.specialty, "", "欢迎光临");
        p.set(-1, 3, 5, trade.color + "_wall_banner[facing=south]");
        p.set(-3, 3, 5, "lantern[hanging=true]");
        p.set(3, 3, 5, "lantern[hanging=true]");
        // Keep an open aisle from the road to the counter, work site and sleeping alcove.
        p.set(2, 1, -2, trade.color + "_bed[facing=north,part=foot]");
        p.set(2, 1, -3, trade.color + "_bed[facing=north,part=head]");
        p.set(3, 1, -3, floor);
        p.set(3, 2, -3, LANTERN);
        p.set(3, 1, -1, "chest[facing=west]");
        p.set(3, 1, 1, wood + "_stairs[facing=east]");
        p.set(2, 1, 1, floor);
        p.set(2, 2, 1, POTTED_AZURE_BLUET);
        p.fill(-3, 1, 1, -1, 1, 1, floor);
        p.set(-1, 2, 1, LANTERN);
        p.set(0, 3, -1, "lantern[hanging=true]");
        p.set(1, 1, 2, trade.color + "_carpet");
        workroom(p, trade);
    }

    // Whitewashed courtyard shops with a tiled hip roof, raised tails and cinnabar pillars.
    private static void courtyardRoof(Plot p, int job) {
        for (int s : new int[]{-1, 1}) {
            p.fill(s * 4, 0, 5, s * 4, 3, 5, RED_TERRACOTTA);
            p.set(s * 4, 1, 5, CHISELED_STONE_BRICKS);
        }
        p.fill(-5, 4, -5, 5, 4, 5, DARK_OAK_PLANKS);
        for (int y = 5; y <= 8; y++) {
            int z = 10 - y, x = z + 1;
            for (int side : new int[]{-1, 1}) {
                String row = "deepslate_tile_stairs[facing=" + (side < 0 ? "south]" : "north]");
                for (int i = 1 - x; i < x; i++) p.set(i, y, z * side, row);
                String end = "deepslate_tile_stairs[facing=" + (side < 0 ? "east]" : "west]");
                for (int i = 1 - z; i < z; i++) p.set(x * side, y, i, end);
                for (int tip : new int[]{-1, 1}) {
                    p.set(x * tip, y, z * side, DEEPSLATE_TILES);
                    p.set(x * tip, y + 1, z * side, DEEPSLATE_TILE_SLAB);
                }
            }
        }
        p.fill(-2, 9, -1, 2, 9, 1, DEEPSLATE_TILES);
        p.fill(-3, 10, 0, 3, 10, 0, job % 2 == 0 ? DARK_PRISMARINE_SLAB : DEEPSLATE_TILE_SLAB);
        p.fill(-3, 0, 5, 3, 0, 5, POLISHED_ANDESITE);
        p.set(3, 1, 5, POTTED_BAMBOO);
    }

    // A deep veranda, paper screens, low roof and a second raised ridge.
    private static void shojiShop(Plot p, int job) {
        p.fill(-5, 0, 5, 5, 0, 5, SPRUCE_PLANKS);
        p.fill(-5, 4, -5, 5, 4, 5, SPRUCE_PLANKS);
        for (int s : new int[]{-1, 1}) {
            p.fill(s * 4, 1, 5, s * 4, 3, 5, STRIPPED_SPRUCE_LOG);
            p.fill(s * 3, 1, 4, s * 3, 3, 4, WHITE_STAINED_GLASS);
            p.set(s * 3, 2, 4, STRIPPED_BIRCH_LOG);
            p.set(s * 5, 1, 5, POTTED_CHERRY_SAPLING);
            for (int z = -5; z <= 5; z++) {
                int y = 7 - Math.abs(z) / 2;
                p.fill(s * 4, 5, z, s * 4, y, z, WHITE_TERRACOTTA);
                p.set(s * 4, y, z, STRIPPED_SPRUCE_LOG);
            }
        }
        for (int z = -6; z <= 6; z++) {
            int y = 8 - Math.abs(z) / 2;
            if (Math.abs(z) % 2 == 0) {
                for (int x = -5; x <= 5; x++)
                    p.set(x, y, z, "polished_blackstone_brick_stairs[facing=" + (z < 0 ? "south]" : "north]"));
            } else p.fill(-5, y - 1, z, 5, y - 1, z, POLISHED_BLACKSTONE_BRICKS);
        }
        p.fill(-6, 8, 0, 6, 8, 0, POLISHED_BLACKSTONE_BRICKS);
        p.fill(-6, 9, 0, 6, 9, 0, POLISHED_BLACKSTONE_BRICK_SLAB);
        p.fill(-3, 4, 5, 3, 4, 5, job % 2 == 0 ? CHERRY_PLANKS : DARK_OAK_PLANKS);
        p.set(1, 3, 5, "white_wall_banner[facing=south]");
    }

    // Steep tiled gable, timber cross-bracing and a masonry flue on the rear pitch.
    private static void halfTimber(Plot p, int job) {
        p.fill(-4, 4, 5, 4, 4, 5, DARK_OAK_LOG);
        for (int z : new int[]{-4, 4}) {
            for (int x = -4; x <= 4; x++) {
                int y = 9 - Math.abs(x);
                p.fill(x, 5, z, x, y, z, WHITE_TERRACOTTA);
                p.set(x, y, z, DARK_OAK_LOG);
            }
            p.fill(0, 5, z, 0, 9, z, DARK_OAK_LOG);
            p.fill(-3, 6, z, 3, 6, z, DARK_OAK_LOG);
            for (int x : new int[]{-1, 1}) p.set(x, 7, z, YELLOW_STAINED_GLASS);
        }
        String tile = job == 2 || job == 4 ? "stone_brick" : "brick";
        for (int x = -6; x <= 6; x++) {
            int y = 10 - Math.abs(x);
            String face = x < 0 ? "east" : "west";
            for (int z = -5; z <= 5; z++) {
                if (Math.abs(x) < 5) p.set(x, y - 1, z, DARK_OAK_PLANKS);
                p.set(x, y, z, tile + "_stairs[facing=" + face + "]");
            }
        }
        p.fill(0, 10, -5, 0, 10, 5, BRICKS);
        p.fill(-2, 5, -2, -2, 10, -2, STONE_BRICKS);
        p.set(-2, 11, -2, STONE_BRICK_SLAB);
        p.fill(2, 0, 5, 3, 0, 5, COBBLESTONE);
        p.set(3, 1, 5, POTTED_POPPY);
    }

    private static void workroom(Plot p, Trade t) {
        Material display;
        Material stock;
        switch (t.station) {
            case COMPOSTER -> { display = PUMPKIN; stock = HAY_BLOCK; }
            case LECTERN -> { display = BOOKSHELF; stock = BOOKSHELF; }
            case CARTOGRAPHY_TABLE -> { display = POTTED_FERN; stock = CHISELED_BOOKSHELF; }
            case BARREL -> { display = SEA_PICKLE; stock = DRIED_KELP_BLOCK; }
            case BREWING_STAND -> { display = POTTED_LILY_OF_THE_VALLEY; stock = MOSS_BLOCK; }
            case LOOM -> { display = CYAN_WOOL; stock = WHITE_WOOL; }
            case FLETCHING_TABLE -> { display = POTTED_BAMBOO; stock = BAMBOO_BLOCK; }
            case CAULDRON -> { display = BROWN_CARPET; stock = BROWN_WOOL; }
            case SMITHING_TABLE -> { display = ANVIL; stock = POLISHED_ANDESITE; }
            case BLAST_FURNACE -> { display = POLISHED_BLACKSTONE_SLAB; stock = DEEPSLATE_BRICKS; }
            case SMOKER -> { display = POTTED_RED_MUSHROOM; stock = STRIPPED_OAK_LOG; }
            case STONECUTTER -> { display = CHISELED_STONE_BRICKS; stock = TUFF_BRICKS; }
            case GRINDSTONE -> { display = ANVIL; stock = STONE_BRICKS; }
            default -> throw new IllegalArgumentException("unsupported trade");
        }
        p.set(-3, 1, -3, stock);
        p.set(-3, 2, -3, stock);
        p.set(-3, 1, 0, stock);
        if (display == SEA_PICKLE) p.set(-3, 2, 1, "sea_pickle[waterlogged=false]");
        else p.set(-3, 2, 1, display);
        // Real POI registration must happen on the main thread when the shop opens.
        p.set(-3, 1, -2, WAXED_CHISELED_COPPER);
    }
}
