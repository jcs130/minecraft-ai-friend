package city.qideng.workshop;

import city.qideng.session.Session;
import java.util.*;
import java.util.concurrent.CompletableFuture;
import java.util.logging.Level;
import org.bukkit.*;
import org.bukkit.command.*;
import org.bukkit.entity.*;
import org.bukkit.event.*;
import org.bukkit.event.world.*;
import org.bukkit.plugin.java.JavaPlugin;

/** Main-thread controller for one explicitly enabled, protected Frontier pier. */
public final class Workshop extends JavaPlugin implements Listener {
    Pier pier;
    Crew crew;
    Counter counter;
    Watch watch;
    private boolean ready,blocked;
    private int vacant;
    int step;
    int opening;

    @Override public void onEnable() {
        World world=Bukkit.getWorlds().getFirst();
        if(!getConfig().getBoolean("enabled",false) || !world.getName().equals(getConfig().getString("world"))
                || world.getSeed()!=2603277L || !world.getPersistentDataContainer()
                .has(new NamespacedKey("qidengfrontier","landing"),org.bukkit.persistence.PersistentDataType.BYTE)) {
            getLogger().warning("YARD disabled, expected explicitly configured Frontier world");
            Bukkit.getPluginManager().disablePlugin(this);
            return;
        }
        pier=new Pier(world);
        crew=new Crew(this);
        watch=new Watch(this);
        counter=new Counter(this);
        for(Listener listener:List.of(this,counter,watch,new Safety(this)))
            Bukkit.getPluginManager().registerEvents(listener,this);
        Bukkit.getScheduler().runTaskTimer(this,this::pulse,20,2);
        // Only inspect already generated bridge chunks. No tickets and no generation on a new server.
        Bukkit.getScheduler().runTaskLater(this,()->{
            if(ready || blocked || !world.isChunkGenerated(2,0) || !world.isChunkGenerated(2,1)) return;
            CompletableFuture.allOf(world.getChunkAtAsync(2,0,false),world.getChunkAtAsync(2,1,false))
                .thenRun(()->{ if(isEnabled()) Bukkit.getScheduler().runTask(this,this::open); });
        },40);
    }

    boolean ready() { return ready && !blocked; }
    boolean active() { return ready() && pier.loaded() && crew.active; }

    static boolean visitor(Player p) {
        return p!=null && p.isOnline() && p.isValid() && !p.isDead() && p.getGameMode()!=GameMode.SPECTATOR
            && !p.hasMetadata("NPC") && Session.ready(p) && p.hasPermission("qideng.workshop.use");
    }

    boolean nearby(Player p,double radius) {
        return visitor(p) && p.getWorld()==pier.world && p.getLocation().distanceSquared(pier.at(Job.BELL))<=radius*radius;
    }

    private void open() {
        if (ready || blocked || !pier.loaded()) return;
        if(!pier.world.getPersistentDataContainer().has(Pier.STAMP)
                && pier.world.getPlayers().stream().anyMatch(p->p.getBoundingBox()
                        .overlaps(new org.bukkit.util.BoundingBox(32,62,5,45,81,32)))) return;
        try {
            long start=System.nanoTime();
            opening=pier.install();
            ready=true;
            getLogger().info("YARD ready=true placed="+opening+" jobs=7 elapsed_ms="+(System.nanoTime()-start)/1_000_000);
        } catch (RuntimeException ex) { halt(ex); }
    }

    void halt(RuntimeException error) {
        blocked=true;
        closeYard();
        getLogger().log(Level.SEVERE,"YARD suspended, inspect dock before attempting recovery",error);
    }

    private void pulse() {
        if(blocked) return;
        step++;
        if(!crew.active && step%10!=0) return;
        if(!pier.loaded()) { closeYard(); return; }
        try {
            if(step%10==0) {
                if(pier.world.getPlayers().stream().noneMatch(p->nearby(p,Pier.RANGE))) {
                    if(++vacant>=5) closeYard();
                    return;
                }
                vacant=0;
                open();
                if(!ready()) return;
                if(!crew.active) {
                    crew.start();
                    watch.start();
                }
            }
            if(vacant>0 || !active()) return;
            watch.tick();
            crew.tick();
        } catch(RuntimeException ex) { halt(ex); }
    }

    @EventHandler(priority=EventPriority.MONITOR)
    public void unload(ChunkUnloadEvent event) {
        var chunk=event.getChunk();
        if (chunk.getWorld()==pier.world && chunk.getX()==2 && (chunk.getZ()==0 || chunk.getZ()==1))
            closeYard();
    }
    private void closeYard() {
        if(crew==null || !crew.active) return;
        watch.close();
        crew.close();
        counter.clear();
    }
    @Override public void onDisable() {
        closeYard();
        if(counter!=null) counter.close();
        getLogger().info("YARD closed active=false");
    }

    @Override public boolean onCommand(CommandSender sender,Command cmd,String label,String[] args) {
        if (sender==Bukkit.getConsoleSender()) {
            sender.sendMessage("YARD ready="+ready()+" blocked="+blocked+" active="+active()+" placed="+opening
                +(active()?" "+crew.status()+" "+watch.status():""));
            return true;
        }
        if(!(sender instanceof Player p) || !visitor(p)) return true;
        if(blocked || counter==null) { p.sendMessage("百工渡暂时歇业，请联系城务检查。"); return true; }
        try { counter.command(p,args); }
        catch(RuntimeException ex) { halt(ex); }
        return true;
    }
    @Override public List<String> onTabComplete(CommandSender s,Command cmd,String label,String[] args) {
        if(args.length!=1 || !(s instanceof Player p) || !visitor(p)) return List.of();
        var options=new ArrayList<>(List.of("go","help","status","drill"));
        for(Job job:Job.values()) options.add(job.id);
        return options.stream().filter(x->x.startsWith(args[0])).toList();
    }
}
