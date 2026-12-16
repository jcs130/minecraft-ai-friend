package city.qideng.guild;

import java.util.Objects;
import org.bukkit.Location;
import org.bukkit.entity.EntityType;
import org.bukkit.entity.Mob;
import org.bukkit.entity.Spider;
import org.bukkit.entity.Zombie;
import static org.bukkit.event.entity.CreatureSpawnEvent.SpawnReason.CUSTOM;

/** One roster slot must create one guard, with no unregistered rider or mount. */
final class GuardSpawn {
    private GuardSpawn() {}

    static Mob at(Location point, EntityType kind) {
        var world=Objects.requireNonNull(point.getWorld());
        var type=Objects.requireNonNull(kind.getEntityClass()).asSubclass(Mob.class);
        // Spawn initialization can add another entity before the caller sees the returned mob.
        // Keep the usual Paper initialization for the other families in the expedition roster.
        if(Spider.class.isAssignableFrom(type) || Zombie.class.isAssignableFrom(type))
            return world.spawn(point,type,CUSTOM,false,null);
        return (Mob)world.spawnEntity(point,kind,CUSTOM);
    }
}
