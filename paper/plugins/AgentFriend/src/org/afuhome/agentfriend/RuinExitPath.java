package org.afuhome.agentfriend;

import java.util.HashSet;
import java.util.List;
import java.util.Set;

/** Surveyed standing cells only. This is an exit corridor, never an entrance or evidence of participation. */
final class RuinExitPath {
    private record Floor(int x, int y, int z) {}
    private final Set<Floor> floors;

    private RuinExitPath(Set<Floor> floors) {
        this.floors = Set.copyOf(floors);
    }

    static RuinExitPath read(Object input, int minX, int minY, int minZ, int maxX, int maxY, int maxZ) {
        if (!(input instanceof List<?> rows) || rows.size() > 4096)
            throw new IllegalArgumentException("invalid_exit_path");
        Set<Floor> floors = new HashSet<>();
        for (Object row : rows) {
            if (!(row instanceof List<?> pos) || pos.size() != 3
                    || !(pos.get(0) instanceof Integer x) || !(pos.get(1) instanceof Integer y)
                    || !(pos.get(2) instanceof Integer z)
                    || x < minX || x >= maxX || y < minY || y > maxY || z < minZ || z >= maxZ
                    || !floors.add(new Floor(x, y, z)))
                throw new IllegalArgumentException("invalid_exit_path_cell");
        }
        return new RuinExitPath(floors);
    }

    boolean contains(int blockX, double feetY, int blockZ) {
        if (!Double.isFinite(feetY)) return false;
        // A stair can raise the feet by half a block. Preserve a ticket during an ordinary jump too.
        int y = (int) Math.floor(feetY);
        return floors.contains(new Floor(blockX, y, blockZ))
                || floors.contains(new Floor(blockX, y - 1, blockZ))
                || feetY >= y + .4 && floors.contains(new Floor(blockX, y + 1, blockZ));
    }
}
