package org.afuhome.agentfriend;

import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.function.BooleanSupplier;
import java.util.function.Consumer;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.Particle;
import org.bukkit.World;
import org.bukkit.block.data.Rail;
import org.bukkit.block.data.Powerable;
import org.bukkit.entity.Minecart;
import org.bukkit.entity.minecart.RideableMinecart;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.vehicle.VehicleDamageEvent;
import org.bukkit.event.vehicle.VehicleDestroyEvent;
import org.bukkit.event.vehicle.VehicleEnterEvent;
import org.bukkit.event.vehicle.VehicleEntityCollisionEvent;
import org.bukkit.plugin.Plugin;
import org.bukkit.scheduler.BukkitTask;
import org.bukkit.util.Vector;

/**
 * One physical, riderless shuttle per mine. No chunk loading, command entities,
 * inventory, programmatic teleport, collateral damage or award on mere dispatch.
 */
final class RuinLiftCart implements Listener {
    private final Plugin plugin;
    private Minecart cart;
    private BukkitTask task;
    private UUID body;
    private String owner="";
    private String status="idle";
    private int direction, origin, age, furthest;
    private long nextTry;
    private boolean disabled;

    RuinLiftCart(Plugin plugin){
        this.plugin=plugin;
        plugin.getServer().getPluginManager().registerEvents(this,plugin);
    }

    static List<List<Integer>> switches(int x,int y,int z){
        return List.of(List.of(x-5,y,z+3),List.of(x+5,y,z+3));
    }

    static int switchAt(int dx,int dy,int dz){
        return dy==0 && Math.abs(Math.abs(dx)-5)+Math.abs(dz-3)<=1 ? (dx<0?1:-1) : 0;
    }

    private static boolean powered(World w,int x,int y,int z){
        if(!w.isChunkLoaded(x>>4,z>>4))return false;
        var at=w.getBlockAt(x,y,z);
        var data=at.getBlockData();
        return at.getType()==Material.POWERED_RAIL && data instanceof Rail rail
                && rail.getShape()==Rail.Shape.EAST_WEST && data instanceof Powerable power && power.isPowered()
                && at.getRelative(0,-1,0).getType()==Material.REDSTONE_BLOCK
                && at.getRelative(0,1,0).isPassable();
    }

    boolean available(String run,long now){
        return cart==null && (owner.isEmpty() || owner.equals(run)) && !disabled && now>=nextTry;
    }

    Map<String,Object> evidence(String run,int x,int y,int z){
        var result=new java.util.LinkedHashMap<String,Object>();
        result.put("device","ore_shuttle");
        result.put("switchFeet",switches(x,y,z));
        result.put("state",owner.equals(run)?status:"idle");
        result.put("requiredTravel",10);
        result.put("travelled",owner.equals(run)?furthest:0);
        if(owner.equals(run) && body!=null){
            result.put("vehicleUuid",body.toString());
            result.put("receiver",List.of(x+5*direction,y,z+5));
        }
        return result;
    }

    void depart(String run,World w,int x,int y,int z,int sign,long now,
                BooleanSupplier eligible,Consumer<String> progress){
        if(!available(run,now) || Math.abs(sign)!=1 || !eligible.getAsBoolean())return;
        owner=run;direction=sign;origin=x-sign*5;age=0;furthest=0;body=null;
        int sx=x-5*sign;
        int sz=z+3;
        if(!w.isChunkLoaded(sx>>4,sz>>4)||w.getBlockAt(sx,y-1,sz).getType()!=Material.OCHRE_FROGLIGHT){
            halt("switch_unavailable",progress);
            return;
        }
        for(int i=-6;i<=6;i++)if(!powered(w,x+i,y,z+5)){
            halt("track_unavailable",progress);
            return;
        }
        try{
            cart=w.spawn(new Location(w,origin+.5,y+.1,z+5.5),RideableMinecart.class,m->{
                m.setPersistent(false);
                m.setInvulnerable(true);
                m.setSlowWhenEmpty(false);
                m.setMaxSpeed(.34);
                m.setGlowing(true);
                m.setDisplayBlockData(Material.RAW_GOLD_BLOCK.createBlockData());
            });
            if(!cart.isValid()){halt("vehicle_unavailable",progress);return;}
            body=cart.getUniqueId();
            cart.setVelocity(new Vector(sign*.28,0,0));
            status="moving";
            task=plugin.getServer().getScheduler().runTaskTimer(plugin,()->{
                if(!owner.equals(run)||!eligible.getAsBoolean()){stop(run);return;}
                if(cart==null || !cart.isValid() || !cart.getUniqueId().equals(body) || cart.getWorld()!=w
                        || !cart.getPassengers().isEmpty() || ++age>100){
                    halt("interrupted",progress);
                    return;
                }
                Location at=cart.getLocation();
                int d=(at.getBlockX()-origin)*direction;
                if(at.getBlockZ()!=z+5 || Math.abs(at.getY()-y)>.55 || d<furthest || d>furthest+1
                        || !powered(w,at.getBlockX(),y,z+5)){
                    halt("left_track",progress);
                    return;
                }
                furthest=d;
                if(d>=10){
                    clearVehicle();
                    status="arrived";
                    disabled=true;
                    progress.accept(status);
                    return;
                }
                if(age%5==0)w.spawnParticle(Particle.END_ROD,at.add(0,.85,0),3,.16,.12,.16,.01);
            },1,1);
        }catch(RuntimeException unavailable){
            halt("vehicle_unavailable",progress);
            return;
        }
        progress.accept(status);
    }

    private void halt(String reason,Consumer<String> progress){
        clearVehicle();
        boolean announce=!status.equals(reason);
        status=reason;
        nextTry=System.currentTimeMillis()+5000;
        if(announce)progress.accept(reason);
    }
    private void clearVehicle(){
        if(task!=null){task.cancel();task=null;}
        if(cart!=null){cart.remove();cart=null;}
    }
    void stop(String run){
        if(!owner.equals(run))return;
        clearVehicle();
        owner="";body=null;status="idle";nextTry=0;disabled=false;
    }
    private boolean own(org.bukkit.entity.Vehicle e){
        return cart!=null && e.getUniqueId().equals(body);
    }
    @EventHandler(priority=EventPriority.HIGHEST) public void enter(VehicleEnterEvent e){
        if(own(e.getVehicle()))e.setCancelled(true);
    }
    @EventHandler(priority=EventPriority.HIGHEST) public void damage(VehicleDamageEvent e){
        if(own(e.getVehicle()))e.setCancelled(true);
    }
    @EventHandler(priority=EventPriority.HIGHEST) public void destroy(VehicleDestroyEvent e){
        if(own(e.getVehicle()))e.setCancelled(true);
    }
    @EventHandler(priority=EventPriority.HIGHEST) public void collide(VehicleEntityCollisionEvent e){
        if(own(e.getVehicle())){e.setCancelled(true);e.setCollisionCancelled(true);e.setPickupCancelled(true);}
    }
}
