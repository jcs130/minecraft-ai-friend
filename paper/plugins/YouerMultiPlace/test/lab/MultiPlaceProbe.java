package lab;
import org.bukkit.block.Block;
import org.bukkit.block.BlockState;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.block.BlockMultiPlaceEvent;
import org.bukkit.plugin.java.JavaPlugin;
import java.util.List;

/** Isolated test fixture only. No production use. */
public final class MultiPlaceProbe extends JavaPlugin implements Listener {
    public void onEnable() {
        getServer().getPluginManager().registerEvents(this, this);
    }
    @EventHandler(priority=EventPriority.LOWEST)
    public void inspect(BlockMultiPlaceEvent event) {
        List<BlockState> all=event.getReplacedBlockStates();
        boolean deny=all.stream().anyMatch(state -> state.getX()>=120);
        if(deny)event.setCancelled(true);
        getLogger().info("QD_MULTI begin count="+all.size()+" xGuard="+deny+" primary="+event.getBlockReplacedState().isPlaced()+" same="+(event.getBlockReplacedState()==all.getFirst()));
        for(BlockState state:all){
            String xyz=state.getX()+","+state.getY()+","+state.getZ();
            if(!state.isPlaced()){getLogger().warning("QD_MULTI unbound xyz="+xyz);continue;}
            Block live=state.getBlock();
            getLogger().info("QD_MULTI xyz="+xyz+" world="+state.getWorld().getName()+" loc="+state.getLocation().getWorld().getName()+" old="+state.getType()+" live="+live.getType()+" verified="+(live.getX()==state.getX()&&live.getY()==state.getY()&&live.getZ()==state.getZ()&&state.getWorld()==event.getBlockPlaced().getWorld()));
        }
    }
    @EventHandler(priority=EventPriority.MONITOR)
    public void outcome(BlockMultiPlaceEvent event){
        getLogger().info("QD_MULTI monitor cancelled="+event.isCancelled()+" build="+event.canBuild());
        List<BlockState> all=event.getReplacedBlockStates();
        var world=event.getBlockPlaced().getWorld();
        getServer().getScheduler().runTask(this,()->{
            for(BlockState state:all){
                int x=state.getX(),y=state.getY(),z=state.getZ();
                if(world.isChunkLoaded(x>>4,z>>4))getLogger().info("QD_MULTI next xyz="+x+","+y+","+z+" type="+world.getBlockAt(x,y,z).getType());
            }
        });
    }

    @EventHandler(priority=EventPriority.MONITOR)
    public void base(org.bukkit.event.block.BlockPlaceEvent e) {
        Block b=e.getBlockPlaced();
        getLogger().info("QD_PLACE mode="+(e instanceof BlockMultiPlaceEvent?"multi":"single")
          +" xyz="+b.getX()+","+b.getY()+","+b.getZ()+" live="+b.getType()
          +" old="+e.getBlockReplacedState().getType()+" hand="+e.getHand()
          +" cancelled="+e.isCancelled()+" build="+e.canBuild());
    }
}
