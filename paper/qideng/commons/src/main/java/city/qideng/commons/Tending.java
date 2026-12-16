package city.qideng.commons;

import java.util.*;
import java.util.function.BooleanSupplier;
import org.bukkit.*;
import org.bukkit.block.Block;
import org.bukkit.block.data.Ageable;
import org.bukkit.entity.Player;
import org.bukkit.entity.Villager;
import org.bukkit.event.entity.EntityChangeBlockEvent;
import org.bukkit.inventory.ItemStack;

/** Commit next to the bed, not when a destination is chosen. The garden title remains the only land authority. */
final class Tending implements GardenCare {
    private final Homesteads homes;
    Tending(Homesteads homes){this.homes=homes;}

    @Override public boolean home(Player p) {
        if(!Bukkit.isPrimaryThread() || p==null || !homes.present(p) || p.getGameMode()!=GameMode.SURVIVAL)return false;
        var a=p.getLocation();
        return homes.book.owns(p.getUniqueId(),Parcel.sector(a.getBlockX(),a.getBlockZ()));
    }
    @Override public boolean inside(Player p,Block b) {
        return home(p) && b!=null && b.getWorld()==homes.world && b.getWorld().isChunkLoaded(b.getX()>>4,b.getZ()>>4) && homes.guard.own(p,b);
    }
    @Override public boolean table(Player owner,Block table) {
        return home(owner)&&table.getWorld()==homes.world&&table.getWorld().isChunkLoaded(table.getX()>>4,table.getZ()>>4)
            &&table.getType()==Material.CRAFTING_TABLE && (homes.guard.own(owner,table)
                ||GardenGuard.bench(table)&&homes.book.owns(owner.getUniqueId(),GardenGuard.cell(table)));
    }
    static Material sow(Material type) {
        return switch(type) {
            case WHEAT -> Material.WHEAT_SEEDS;
            case BEETROOTS -> Material.BEETROOT_SEEDS;
            case CARROTS -> Material.CARROT;
            case POTATOES -> Material.POTATO;
            default -> null;
        };
    }
    private boolean allowed(Player p,EntityChangeBlockEvent e,BooleanSupplier fresh,Material type){
        var b=e.getBlock();
        if(!(e.getEntity() instanceof Villager v) || !v.isValid() || v.isPersistent() || v.isDead()
                || v.getWorld()!=homes.world || !v.getScoreboardTags().contains("qd_private_companion")
                || !inside(p,b) || !inside(p,v.getLocation().getBlock()) || !p.canSee(v)
                || !v.isTrackedBy(p) || !fresh.getAsBoolean() || homes.tutorial.inCombat(p)
                || b.getType()!=type || b.getRelative(0,-1,0).getType()!=Material.FARMLAND
                || !(b.getBlockData() instanceof Ageable old) || old.getAge()!=old.getMaximumAge()
                || !(e.getBlockData() instanceof Ageable next) || next.getMaterial()!=type || next.getAge()!=0)return false;
        var mid=b.getLocation().add(.5,.5,.5);
        return v.getLocation().distanceSquared(mid)<=2.8*2.8 && p.getLocation().distanceSquared(mid)<=100
                && p.hasLineOfSight(v) && v.hasLineOfSight(mid);
    }
    @Override public Result reap(Player p,EntityChangeBlockEvent e,BooleanSupplier fresh,Collect destination) throws java.sql.SQLException {
        if(!Bukkit.isPrimaryThread() || e==null || fresh==null || homes.guard.tending!=null)return Result.UNAVAILABLE;
        var b=e.getBlock();
        if(!b.getWorld().isChunkLoaded(b.getX()>>4,b.getZ()>>4))return Result.UNAVAILABLE;
        var type=b.getType();
        var seed=sow(type);
        if(seed==null || !allowed(p,e,fresh,type))return Result.UNAVAILABLE;
        homes.guard.tending=e;
        try {
            if(!e.callEvent() || e.isCancelled())return Result.VETO;
        } finally { homes.guard.tending=null; }
        if(!allowed(p,e,fresh,type))return Result.UNAVAILABLE;
        // Roll the actual vanilla table once. Keep one seed for the new plant, with no bonus yields.
        var drops=new ArrayList<ItemStack>();
        boolean planted=false;
        for(var raw:b.getDrops()){
            var stack=raw.clone();
            if(!planted && stack.getType()==seed && stack.getAmount()>0){
                stack.setAmount(stack.getAmount()-1);
                planted=true;
            }
            if(!stack.isEmpty())drops.add(stack);
        }
        if(!planted || drops.isEmpty())return Result.NO_SEED;
        if(destination==null || !allowed(p,e,fresh,type))return Result.UNAVAILABLE;
        boolean ok=destination.deliver(List.copyOf(drops),()->{
            if(!allowed(p,e,fresh,type))throw new IllegalStateException("garden duty changed");
            b.setBlockData(e.getBlockData(),false);
            if(!(b.getBlockData() instanceof Ageable observed) || observed.getMaterial()!=type || observed.getAge()!=0)
                throw new IllegalStateException("crop reset not observed");
        });
        return ok?Result.HARVESTED:Result.NO_SPACE;
    }
}
