import io.papermc.paper.datacomponent.DataComponentTypes;
import io.papermc.paper.datacomponent.item.VillagerFood;
import io.papermc.paper.world.Timelines;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.entity.Villager;
import org.bukkit.entity.memory.MemoryKey;
import org.bukkit.inventory.ItemStack;

record TeaView(long clockTicks, boolean hasJobSite, boolean atStall,
               String currentPath, Long cantReachSince) {
    static TeaView read(Villager v, Location stall) {
        var world = v.getWorld();
        var clock = Timelines.VILLAGER_SCHEDULE.clock();
        var nav = v.getPathfinder();
        var path = nav.getCurrentPath();
        String state = !nav.hasPath() || path == null ? "none"
            : path.canReachFinalPoint() ? "reachable" : "partial";
        return new TeaView(world.getFullTime(clock),
            v.getMemory(MemoryKey.JOB_SITE) != null,
            world.equals(stall.getWorld()) && v.getLocation().distanceSquared(stall) <= 2.25,
            state, v.getMemory(MemoryKey.CANT_REACH_WALK_TARGET_SINCE));
    }

    static ItemStack makeTeaSnack() {
        ItemStack snack = ItemStack.of(Material.COOKIE);
        snack.setData(DataComponentTypes.VILLAGER_FOOD, VillagerFood.villagerFood(2));
        return snack;
    }
}
