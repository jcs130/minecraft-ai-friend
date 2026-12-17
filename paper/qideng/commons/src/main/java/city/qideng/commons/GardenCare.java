package city.qideng.commons;

import java.util.function.BooleanSupplier;
import org.bukkit.block.Block;
import org.bukkit.entity.Player;
import org.bukkit.event.entity.EntityChangeBlockEvent;

/** Owner-only, synchronous authority for a single fully grown crop. No general edit or container access. */
public interface GardenCare {
    boolean home(Player owner);
    boolean inside(Player owner,Block plot);
    boolean table(Player owner,Block table);
    enum Result { HARVESTED, NO_SPACE, NO_SEED, VETO, UNAVAILABLE }
    @FunctionalInterface interface Collect {
        boolean deliver(java.util.List<org.bukkit.inventory.ItemStack> harvest,Runnable replant) throws java.sql.SQLException;
    }
    Result reap(Player owner,EntityChangeBlockEvent proposal,BooleanSupplier stillAssigned,Collect destination) throws java.sql.SQLException;
}
