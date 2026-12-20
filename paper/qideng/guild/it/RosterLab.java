package city.qideng.guild;

import com.destroystokyo.paper.event.entity.EntityAddToWorldEvent;
import java.util.*;
import org.bukkit.*;
import org.bukkit.entity.*;
import org.bukkit.event.*;
import org.bukkit.plugin.java.JavaPlugin;
import org.bukkit.scheduler.BukkitTask;
import static org.bukkit.event.entity.CreatureSpawnEvent.SpawnReason.CUSTOM;

/** No commands. Loaded only by roster.py in its empty flat world, never in the guild plugin. */
public final class RosterLab extends JavaPlugin implements Listener {
    private final List<Mob> born=new ArrayList<>();
    private boolean observing;
    private int cursor,baseline,fixed;
    private BukkitTask work;
    private static final List<EntityType> ROSTER=List.of(EntityType.SPIDER,EntityType.CAVE_SPIDER,
        EntityType.ZOMBIE,EntityType.HUSK,EntityType.DROWNED);
    private static final int COUNT=4000;

    @Override public void onEnable() {
        if(!Boolean.getBoolean("qideng.lab") || !getServer().getIp().equals("127.0.0.1") ||
            !getDataFolder().toPath().toAbsolutePath().normalize().getParent().getParent().getFileName().toString().startsWith("qd-"))
            throw new IllegalStateException("loopback lab only");
        getServer().getPluginManager().registerEvents(this,this);
        work=getServer().getScheduler().runTaskTimer(this,this::step,24L,1L);
    }
    @EventHandler public void added(EntityAddToWorldEvent event) {
        if(observing && event.getEntity() instanceof Mob m) born.add(m);
    }
    private void step() {
        try {
            var world=getServer().getWorlds().getFirst();
            if(!getServer().getOnlinePlayers().isEmpty() || !world.getName().equals("lab") ||
                world.getDifficulty()!=Difficulty.NORMAL) throw new IllegalStateException("empty normal lab required");
            var point=new Location(world,.5,96,.5);
            world.getChunkAt(point);
            for(int j=0;j<16;j++,cursor++) {
                var type=cursor<2000?EntityType.SPIDER:ROSTER.get(cursor%ROSTER.size());
                baseline+=sample(point,type,false);
                fixed+=sample(point,type,true);
            }
            if(cursor==COUNT) {
                work.cancel();
                getLogger().info("ROSTER complete pairs="+cursor+" originalExtras="+baseline+" fixedExtras="+fixed);
            }
        } catch(RuntimeException ex) {
            work.cancel();
            getLogger().severe("ROSTER failed "+ex);
        }
    }
    private int sample(Location point,EntityType type,boolean current) {
        born.clear();
        try {
            observing=true;
            var guard=current?GuardSpawn.at(point,type):(Mob)point.getWorld().spawnEntity(point,type,CUSTOM);
            observing=false;
            if(!guard.isValid() || !guard.hasAI() || !born.contains(guard) || guard.getType()!=type ||
                guard.getEntitySpawnReason()!=CUSTOM) throw new IllegalStateException("guard mismatch "+type);
            if(current && (guard.isInsideVehicle() || !guard.getPassengers().isEmpty()))
                throw new IllegalStateException("unexpected attachment "+type);
            return born.size()-1;
        } finally {
            observing=false;
            for(Mob sample:born) sample.remove();
        }
    }
}
