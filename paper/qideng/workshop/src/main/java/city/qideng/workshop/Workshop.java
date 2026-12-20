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
        // Read only the two bridge chunks without generation. Temporary tickets span the paired read.
        Bukkit.getScheduler().runTaskLater(this,()->{
            if(ready || blocked) return;
            // Keep the first chunk until both async reads finish, even without spawn tickets.
            CompletableFuture.allOf(hold(world,0),hold(world,1)).whenComplete((ignored,failure)->{
                if(isEnabled()) Bukkit.getScheduler().runTask(this,()->{
                    try {
                        if(failure==null) open();
                        if(!ready && !blocked) getLogger().info("YARD awaiting first visitor");
                    } finally {
                        world.removePluginChunkTicket(2,0,this);
                        world.removePluginChunkTicket(2,1,this);
                    }
                });
            });
        },40);
    }

    private CompletableFuture<Void> hold(World world,int z) {
        return world.getChunkAtAsync(2,z,false).thenAccept(chunk->{
            if(chunk!=null && isEnabled()) chunk.addPluginChunkTicket(this);
        });
    }

    /** Only bodies issued by this active crew, including the synchronous first tracking packet. */
    public String job(Villager v) {
        if(!Bukkit.isPrimaryThread() || !active() || v==null || v.getWorld()!=pier.world) return null;
        var w=crew.identify(v);
        return w!=null?w.job.id:crew.entering==v?crew.issued.id:null;
    }

    private Crew.Worker worker(UUID id) {
        if(!Bukkit.isPrimaryThread() || id==null || !active() || vacant>0) return null;
        for(var w:crew.workers.values())
            if(w.mob.getUniqueId().equals(id) && w.mob.isValid() && w.mob.isTicking()) return w;
        return null;
    }
    public boolean available(UUID id) {
        var w=worker(id);
        return w!=null && w.free() && !crew.read(w.job).paused();
    }

    public String workReport(UUID id) {
        var w=worker(id);
        if(w==null) return "";
        String report=w.status();
        if(w.job==Job.FLAG || w.job==Job.SHEEP) {
            var wool=crew.read(Job.SHEEP);
            var flags=crew.read(Job.FLAG);
            report+="。公仓白羊毛"+white(wool)+"团，锦书备料"+white(flags)+"团，旗纹"+flags.n("layers")+"层";
        }
        if(w.job==Job.CLERIC || w.job==Job.FLETCH) report+="。锅里还有"+crew.read(Job.CLERIC).n("doses")+"份药液";
        return report;
    }
    private static int white(Stock bin) {
        return bin.items.all(Material.WHITE_WOOL).values().stream().filter(i->i.isSimilar(
            org.bukkit.inventory.ItemStack.of(Material.WHITE_WOOL))).mapToInt(org.bukkit.inventory.ItemStack::getAmount).sum();
    }
    private boolean paired(Crew.Worker a,Crew.Worker b) {
        if(a==null || b==null || a==b || !a.free() || !b.free()) return false;
        return !crew.read(a.job).paused() && !crew.read(b.job).paused();
    }

    /** Meeting places come only from the surveyed dock. New orders always interrupt visits. */
    public boolean visit(UUID guest,UUID host) {
        var a=worker(guest);
        var b=worker(host);
        if(!paired(a,b)) return false;
        Spot dest=b.job.work.by(-Integer.signum(b.job.work.x()),0);
        if(!Actors.clear(pier.at(dest))) dest=b.job.work.by(0,1);
        if(!Actors.clear(pier.at(dest))) return false;
        a.social(dest,b.mob); b.social(b.job.work,a.mob);
        return true;
    }
    public boolean inspect(UUID id) {
        var a=worker(id);
        if(a==null || !available(id) || !Actors.clear(pier.at(a.job.stock))) return false;
        a.social(a.job.stock,null);
        return true;
    }

    /** One real batch of fleece per flag at most. Only a face-to-face accepted request can call this. */
    public boolean offerWool(UUID shepherd,UUID maker,boolean commit) {
        var a=worker(shepherd);
        var b=worker(maker);
        if(!paired(a,b) || a.job!=Job.SHEEP || b.job!=Job.FLAG || !pier.station(a.job)
                || !pier.station(b.job) || a.mob.getLocation().distanceSquared(b.mob.getLocation())>9
                || !a.mob.hasLineOfSight(b.mob) || a.mob.getLocation().distanceSquared(pier.at(Job.SHEEP.stock))>9
                || b.mob.getLocation().distanceSquared(pier.at(Job.SHEEP.stock))>12) return false;
        var wool=crew.read(Job.SHEEP);
        var flag=crew.read(Job.FLAG);
        if(white(flag)!=0 || !flag.has(Material.STICK,1) || !wool.spend(Material.WHITE_WOOL,6)
                || !flag.add(org.bukkit.inventory.ItemStack.of(Material.WHITE_WOOL,6))) return false;
        if(commit) wool.handoff(flag);
        return true;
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
