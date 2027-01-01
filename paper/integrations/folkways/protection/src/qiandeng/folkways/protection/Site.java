package qiandeng.folkways.protection;

import java.util.List;
import java.util.Set;
import net.minecraft.core.BlockPos;

final class Site {
    static final String LEVEL = "minecraft:overworld";

    record Box(int minX, int maxX, int minY, int maxY, int minZ, int maxZ) {
        boolean contains(int x, int y, int z) {
            return x >= minX && x <= maxX && y >= minY && y <= maxY && z >= minZ && z <= maxZ;
        }
    }

    record Bounds(
            String id,
            String title,
            int originX,
            int originY,
            int originZ,
            int minX,
            int maxX,
            int minY,
            int maxY,
            int minZ,
            int maxZ,
            Set<BlockPos> stores,
            Set<BlockPos> workbenches,
            Set<BlockPos> stations,
            List<Box> protectedBoxes) {
        boolean workCell(int x, int y, int z) {
            return x >= minX && x <= maxX && y >= minY && y <= maxY && z >= minZ && z <= maxZ;
        }

        boolean protectedCell(int x, int y, int z) {
            BlockPos pos = new BlockPos(x, y, z);
            if (stores.contains(pos) || workbenches.contains(pos) || stations.contains(pos)) {
                return true;
            }
            for (Box box : protectedBoxes) {
                if (box.contains(x, y, z)) {
                    return true;
                }
            }
            return false;
        }

        boolean nearWorkyard(double x, double y, double z, double radius) {
            double cx = originX + 0.5;
            double cy = originY + 0.5;
            double cz = originZ + 0.5;
            double dx = x - cx;
            double dy = y - cy;
            double dz = z - cz;
            return dx * dx + dy * dy + dz * dz <= radius * radius;
        }

        boolean chest(int x, int y, int z) {
            return stores.contains(new BlockPos(x, y, z));
        }

        boolean workbench(int x, int y, int z) {
            return workbenches.contains(new BlockPos(x, y, z));
        }

        boolean furnace(int x, int y, int z) {
            return stations.contains(new BlockPos(x, y, z));
        }

        boolean stockCell(int x, int y, int z) {
            return chest(x, y, z) || furnace(x, y, z);
        }
    }

    static final Bounds MAIN_CITY = new Bounds(
            "main_city",
            "千灯主城工坊",
            -557, 67, -451,
            -598, -483, 62, 78, -495, -404,
            Set.of(
                    new BlockPos(-559, 67, -452),
                    new BlockPos(-553, 67, -423),
                    new BlockPos(-580, 65, -426),
                    new BlockPos(-586, 64, -434),
                    new BlockPos(-569, 68, -488),
                    new BlockPos(-527, 68, -463),
                    new BlockPos(-519, 65, -419),
                    new BlockPos(-520, 65, -419)),
            Set.of(
                    new BlockPos(-558, 67, -452),
                    new BlockPos(-553, 67, -431),
                    new BlockPos(-568, 68, -483),
                    new BlockPos(-526, 68, -459),
                    new BlockPos(-587, 64, -434)),
            Set.of(
                    new BlockPos(-568, 68, -482),
                    new BlockPos(-568, 68, -481),
                    new BlockPos(-569, 68, -482),
                    new BlockPos(-526, 68, -462),
                    new BlockPos(-525, 68, -462),
                    new BlockPos(-560, 67, -421),
                    new BlockPos(-579, 65, -428),
                    new BlockPos(-588, 64, -431)),
            List.of(
                    new Box(-560, -553, 65, 70, -452, -446),
                    new Box(-557, -548, 65, 74, -457, -454)));

    static final Bounds SPAWN_VILLAGE = new Bounds(
            "spawn_village",
            "千灯新村工坊",
            -1127, 64, -607,
            -1146, -1084, 62, 78, -638, -570,
            Set.of(
                    new BlockPos(-1129, 64, -610),
                    new BlockPos(-1137, 64, -595),
                    new BlockPos(-1142, 64, -615),
                    new BlockPos(-1102, 64, -573),
                    new BlockPos(-1088, 64, -615),
                    new BlockPos(-1142, 64, -631),
                    new BlockPos(-1142, 64, -630),
                    new BlockPos(-1118, 64, -613),
                    new BlockPos(-1110, 64, -608)),
            Set.of(
                    new BlockPos(-1128, 64, -610),
                    new BlockPos(-1137, 64, -596),
                    new BlockPos(-1118, 64, -614),
                    new BlockPos(-1110, 64, -607)),
            Set.of(
                    new BlockPos(-1092, 64, -613),
                    new BlockPos(-1090, 64, -614),
                    new BlockPos(-1141, 64, -596),
                    new BlockPos(-1114, 64, -613)),
            List.of(
                    new Box(-1131, -1123, 62, 68, -611, -603),
                    new Box(-1119, -1113, 63, 69, -616, -611),
                    new Box(-1120, -1109, 62, 74, -609, -603)));

    static final Bounds[] ALL = {MAIN_CITY, SPAWN_VILLAGE};

    private Site() {}

    static boolean workCell(int x, int y, int z) {
        for (Bounds site : ALL) {
            if (site.workCell(x, y, z)) return true;
        }
        return false;
    }

    static boolean protectedCell(int x, int y, int z) {
        for (Bounds site : ALL) {
            if (site.protectedCell(x, y, z)) return true;
        }
        return false;
    }

    static boolean nearWorkyard(double x, double y, double z, double radius) {
        for (Bounds site : ALL) {
            if (site.nearWorkyard(x, y, z, radius)) return true;
        }
        return false;
    }

    static Bounds facilityAt(int x, int y, int z) {
        for (Bounds site : ALL) {
            if (site.stockCell(x, y, z) || site.workbench(x, y, z)) return site;
        }
        return null;
    }

    static boolean chest(int x, int y, int z) {
        for (Bounds site : ALL) {
            if (site.chest(x, y, z)) return true;
        }
        return false;
    }

    static boolean workbench(int x, int y, int z) {
        for (Bounds site : ALL) {
            if (site.workbench(x, y, z)) return true;
        }
        return false;
    }

    static boolean furnace(int x, int y, int z) {
        for (Bounds site : ALL) {
            if (site.furnace(x, y, z)) return true;
        }
        return false;
    }
}
