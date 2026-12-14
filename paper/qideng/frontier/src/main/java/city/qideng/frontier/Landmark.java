package city.qideng.frontier;

/** Inclusive world-space block bounds and the foot of the south-facing entrance. */
record Landmark(String name, int minX, int minY, int minZ, int maxX, int maxY, int maxZ,
                int doorX, int doorY, int doorZ) {
    // Extrema of the final non-air blocks in each blueprint, relative to Site.
    // Include the foundation, approach paving, garden, eaves and finials. Ignore air-only clearing.
    private record Box(int x0, int y0, int z0, int x1, int y1, int z1, int gateZ) {
        boolean contains(int x, int y, int z) {
            return x >= x0 && x <= x1 && y >= y0 && y <= y1 && z >= z0 && z <= z1;
        }

        Landmark translate(Site s) {
            return new Landmark(s.title(), s.x() + x0, s.y() + y0, s.z() + z0,
                s.x() + x1, s.y() + y1, s.z() + z1, s.x(), s.y() + 1, s.z() + gateZ);
        }
    }

    // Survey starts on the same centreline at +14, +10 and +13 respectively.
    // Vaults.entrance places the arch at +10, before the descending stairs at +8.
    private static final Box[] VAULTS = {
        new Box(-19, -11, -21, 19, 13, 14, 10),
        new Box(-18, -25, -21, 19, 14, 14, 10),
        new Box(-19, -25, -21, 19, 15, 14, 10)
    };
    // The actual lower door block, including the copper inn's courtyard door.
    private static final Box[] INNS = {
        new Box(-11, -2, -8, 10, 15, 10, 8),
        new Box( -9, -2, -9,  9, 13, 10, 8),
        new Box(-11, -2, -9, 10, 13, 10, 8)
    };
    // Academy gate, outer torii, bell arch. The first two gardens reach X ±13.
    private static final Box[] HALLS = {
        new Box(-13, -1, -13, 13, 32, 13, 10),
        new Box(-13, -1, -13, 13, 19, 13, 11),
        new Box(-12, -1, -12, 12, 32, 13, 10)
    };
    // Plot.tower cuts a three-wide opening through the wall at +3.
    private static final Box TOWER = new Box(-6, 0, -6, 6, 13, 6, 3);

    private static Box box(Site s) {
        return switch (s.kind()) {
            case VAULT -> VAULTS[s.style()];
            case INN -> INNS[s.style()];
            case HALL -> HALLS[s.style()];
            case TOWER -> TOWER;
            case HOME, MARKET -> null;
        };
    }

    static Landmark of(Site site) {
        Box bounds = box(site);
        return bounds == null ? null : bounds.translate(site);
    }

    static Landmark at(long seed, int x, int y, int z) {
        // The largest layout offset plus footprint is smaller than half a Layout cell.
        for (Site s : Layout.near(seed, x, z)) {
            Box bounds = box(s);
            if (bounds != null && bounds.contains(x - s.x(), y - s.y(), z - s.z()))
                return bounds.translate(s);
        }
        return null;
    }
}
