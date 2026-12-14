package org.qiandeng.multiplace;

import java.util.ArrayList;
import java.util.List;
import org.bukkit.Location;
import org.bukkit.World;
import org.bukkit.block.BlockState;

/** Rebind the original snapshots to their event world without replacing any old state with live data. */
public final class MultiPlaceSnapshots {
    private MultiPlaceSnapshots() {}

    public static List<BlockState> bind(World world, List<BlockState> original) {
        List<BlockState> bound = null;
        for (int i = 0; i < original.size(); i++) {
            BlockState state = original.get(i);
            if (state.isPlaced()) continue;
            if (bound == null) bound = new ArrayList<>(original);
            Location at = new Location(world, state.getX(), state.getY(), state.getZ());
            bound.set(i, state.copy(at));
        }
        return bound == null ? original : bound;
    }
}
