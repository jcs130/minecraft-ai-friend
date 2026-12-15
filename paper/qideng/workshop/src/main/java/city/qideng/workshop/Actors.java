package city.qideng.workshop;

import java.util.*;
import java.util.function.Consumer;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.NamedTextColor;
import org.bukkit.Location;
import org.bukkit.Particle;
import org.bukkit.entity.*;
import org.bukkit.event.entity.CreatureSpawnEvent.SpawnReason;
import org.bukkit.inventory.*;
import org.bukkit.util.Vector;

/** Ephemeral bodies, never a store of transferable goods. Normal physics, fixed, surveyed lanes. */
final class Actors {
    static final String MARK="qd_pier";
    private Actors() {}

    static boolean own(Entity e) { return e!=null && e.getScoreboardTags().contains(MARK); }

    static <T extends Mob> T create(Pier pier,Spot pos,Class<T> type,String tag,String name,
                                    NamedTextColor color,Consumer<T> init) {
        Location spawn=pier.at(pos);
        if(!clear(spawn)) throw new IllegalStateException("obstructed berth "+tag);
        T result=pier.world.spawn(spawn,type,SpawnReason.CUSTOM,false,m->{
            m.setPersistent(false);
            m.setRemoveWhenFarAway(false);
            m.setSilent(true);
            m.setAware(false);
            m.setCanPickupItems(false);
            m.setCollidable(false);
            m.setInvulnerable(true);
            m.setLootTable(null);
            m.addScoreboardTag(MARK);
            m.addScoreboardTag("qd_pier_"+tag);
            m.customName(Component.text(name,color));
            var equipment=m.getEquipment();
            if(equipment!=null) {
                equipment.clear();
                for(EquipmentSlot slot:new EquipmentSlot[]{EquipmentSlot.HAND,EquipmentSlot.OFF_HAND,
                        EquipmentSlot.HEAD,EquipmentSlot.CHEST,EquipmentSlot.LEGS,EquipmentSlot.FEET})
                    equipment.setDropChance(slot,0);
            }
            init.accept(m);
        });
        if(!result.isValid()) throw new IllegalStateException("actor unavailable "+tag);
        return result;
    }

    static boolean clear(Location loc) {
        int x=loc.getBlockX(),z=loc.getBlockZ();
        if(x<33 || x>43 || z<9 || z>30 || loc.getBlockY()!=Pier.Y || !loc.getWorld().isChunkLoaded(x>>4,z>>4)) return false;
        var b=loc.getBlock();
        return b.isEmpty() && b.getRelative(0,1,0).isEmpty() && b.getRelative(0,-1,0).getType().isSolid();
    }

    // Short bounded search over clear cells. It never loads a chunk or changes blocks.
    static boolean plan(Pier pier,Mob mob,Spot to,Deque<Spot> route) {
        route.clear();
        Location loc=mob.getLocation();
        Spot from=new Spot(loc.getBlockX()-Pier.X,loc.getBlockZ()-Pier.Z);
        if(from.equals(to)) { route.add(to); return true; }
        Map<Spot,Spot> previous=new HashMap<>();
        Deque<Spot> open=new ArrayDeque<>();
        previous.put(from,from); open.add(from);
        while(!open.isEmpty()) {
            Spot pos=open.remove();
            for(Spot next:List.of(pos.by(1,0),pos.by(-1,0),pos.by(0,1),pos.by(0,-1))) {
                if(previous.containsKey(next) || !clear(pier.at(next))) continue;
                previous.put(next,pos);
                if(next.equals(to)) {
                    for(Spot s=to; !s.equals(from);s=previous.get(s)) route.addFirst(s);
                    return true;
                }
                open.addLast(next);
            }
        }
        return false;
    }

    static boolean at(Mob m,Location b) {
        return m.isValid() && m.getWorld()==b.getWorld() && m.getLocation().distanceSquared(b)<.16;
    }

    static void face(Mob m,Location target) {
        var loc=m.getLocation();
        var dir=target.toVector().subtract(loc.toVector()).setY(0);
        if(dir.lengthSquared()>.01) m.setRotation(loc.setDirection(dir).getYaw(),0);
    }

    // Sub-block steering every two ticks. Only a measured arrival advances a job.
    static boolean move(Mob m,Location target) {
        if(!m.isValid() || !m.isTicking() || m.getWorld()!=target.getWorld() || m.isInsideVehicle()
                || !clear(target)) return false;
        if(at(m,target)) {
            if(m.getVelocity().setY(0).lengthSquared()>.0001) m.setVelocity(new Vector(0,m.getVelocity().getY(),0));
            return true;
        }
        if(!m.isOnGround()) return false;
        Location here=m.getLocation();
        Vector dir=target.toVector().subtract(here.toVector()).setY(0);
        if(dir.lengthSquared()<.0001) return false;
        double pace=Math.min(.19,dir.length()*.35);
        dir.normalize();
        if(!clear(here.clone().add(dir.clone().multiply(.58)))) return false;
        face(m,target);
        m.setVelocity(dir.multiply(pace).setY(m.getVelocity().getY()));
        return false;
    }

    static void flash(Location at,Particle particle) {
        at.getWorld().spawnParticle(particle,at.clone().add(0,1,0),8,.22,.22,.22,.03);
    }
}
