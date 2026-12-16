package city.qideng.agents;

import java.util.*;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.NamedTextColor;
import org.bukkit.*;
import org.bukkit.entity.*;
import org.bukkit.event.entity.CreatureSpawnEvent.SpawnReason;
import org.bukkit.util.BoundingBox;

/** One disposable Paper body per active relationship. Never adopts a public NPC. */
final class PartnerBody {
    static final String TAG="qd_private_companion";

    private PartnerBody() {}

    private static boolean clear(Player p,Location location){
        if(!Scene.withinLoaded(p.getLocation(),location)||!p.getWorld().getWorldBorder().isInside(location))return false;
        var w=p.getWorld();
        if(location.getY()<=w.getMinHeight()||location.getY()+2>=w.getMaxHeight())return false;
        var block=location.getBlock();
        if(!Scene.walkable(block)||!Scene.clear(block.getRelative(0,2,0))||!p.hasLineOfSight(location.clone().add(0,1.2,0)))return false;
        var box=BoundingBox.of(location.clone().add(0,1,0),.35,1,.35);
        return w.getNearbyEntities(box,x->x instanceof LivingEntity||x instanceof Vehicle).isEmpty();
    }

    static Location safeSpot(Player owner){
        var location=owner.getLocation().toBlockLocation().add(.5,0,.5);
        // Steer clear of the owner's cursor and leave exits and occupied beds alone.
        var direction=owner.getEyeLocation().getDirection().setY(0);
        List<Location> choices=new ArrayList<>();
        for(int x=-2;x<=2;x++)for(int z=-2;z<=2;z++){
            int d=x*x+z*z;
            if(d>=2&&d<=5)choices.add(location.clone().add(x,0,z));
        }
        choices.sort(Comparator.comparingDouble(l->direction.dot(l.toVector().subtract(location.toVector()))));
        for(var c:choices)for(int offset:new int[]{0,1,-1}){
            var spot=c.clone().add(0,offset,0);
            if(clear(owner,spot))return spot;
        }
        return null;
    }

    static void name(Villager body, CompanionBook.Profile p,String display){
        body.customName(Component.text(display,NamedTextColor.AQUA)
            .append(Component.text(" · "+p.persona().job,NamedTextColor.GRAY)));
        body.setCustomNameVisible(true);
    }

    static Villager create(Location spot,CompanionBook.Profile profile,String display){
        Villager v=spot.getWorld().spawn(spot,Villager.class,SpawnReason.CUSTOM,false,body->{
            body.addScoreboardTag(TAG);
            body.setVisibleByDefault(false);
            body.setPersistent(false);
            body.setAdult();
            body.setAgeLock(true);
            body.setProfession(Villager.Profession.NITWIT);
            body.setCanPickupItems(false);
            body.setRemoveWhenFarAway(false);
            body.setInvulnerable(true);
            body.setCollidable(false);
            // This temporary role is not a town resident. Do not claim beds,
            // run a village schedule or wander off while the owner is talking.
            body.setAware(false);
            body.setSilent(true);
            name(body,profile,display);
        });
        return v.isValid()?v:null;
    }

    static void retire(Villager body){
        if(body!=null&&body.isValid()&&body.getScoreboardTags().contains(TAG)&&!body.isPersistent())body.remove();
    }

    static String relative(Player p,LivingEntity e){
        Location h=p.getLocation(), loc=e.getLocation();
        double dx=loc.getX()-h.getX(),dz=loc.getZ()-h.getZ(),dy=loc.getY()-h.getY();
        return (Math.hypot(dx,dz)<1?"身边":PartnerPolicy.direction(dx,dz)+"边约"+Math.max(1,Math.round(Math.hypot(dx,dz)))+"格")
               +(Math.abs(dy)>=2?"、"+(dy>0?"高":"低")+Math.round(Math.abs(dy))+"格":"");
    }
}
