package city.qideng.agents;

import java.sql.SQLException;
import java.util.*;
import java.util.concurrent.TimeUnit;
import org.bukkit.Bukkit;
import org.bukkit.entity.*;
import org.bukkit.event.*;
import org.bukkit.event.entity.*;
import static city.qideng.agents.Partners.Seat;
import static city.qideng.agents.CompanionDuty.message;

/** A short, owner-only PvE buffer. Never changes health directly or makes an attack. */
final class Ward implements Listener {
    private record Blocked(Seat seat, long generation, double original) {}
    private final Partners team;
    private final Map<EntityDamageByEntityEvent,Blocked> pending=new IdentityHashMap<>();
    private final Map<UUID,Long> cooldown=new HashMap<>();
    private static final long DELAY=TimeUnit.SECONDS.toNanos(30);
    Ward(Partners team){
        this.team=team;
        Bukkit.getPluginManager().registerEvents(this,team.plugin);
        Bukkit.getScheduler().runTaskTimer(team.plugin,()->{
            long now=System.nanoTime();
            cooldown.values().removeIf(at->now-at>=DELAY);
        },1200,1200);
    }
    int armor(Seat s){
        if(!team.stocked(s))return 0;
        int count=0;
        for(int n=0;n<4;n++){
            var item=s.stock.bag.slots[Satchel.SIZE+n];
            if(!Satchel.empty(item)&&item.getType().name().matches("(LEATHER|CHAINMAIL|IRON|GOLDEN|DIAMOND|NETHERITE|TURTLE|COPPER)_(HELMET|CHESTPLATE|LEGGINGS|BOOTS)"))count++;
        }
        return count;
    }
    void enable(Seat s,boolean on) {
        if(on&&(!team.luggage.canTrade(s)||armor(s)==0)){
            message(s,"先给我穿上一件护具，靠近我再开启守护。");return;
        }
        s.ward=on;
        s.revision++;
        message(s,on?"本次同行已开启守护。靠近我，遇到怪物我会帮你挡一下。":"本次守护已停止。");
    }
    @EventHandler(priority=EventPriority.HIGHEST,ignoreCancelled=true)
    public void protect(EntityDamageByEntityEvent e){
        if(!Bukkit.isPrimaryThread()||!(e.getEntity() instanceof Player p)
            ||e.getCause()!=EntityDamageEvent.DamageCause.ENTITY_ATTACK||!(e.getDamager() instanceof Enemy foe)
            ||foe.hasMetadata("NPC")||!foe.isValid()||foe.getWorld()!=p.getWorld()||p.getLocation().distanceSquared(foe.getLocation())>36
            ||e.getFinalDamage()<=0||!Double.isFinite(e.getDamage())||e.getDamage()<=0)return;
        Seat s=team.onboardSeat(p);
        if(s==null||!s.ward||!team.luggage.canTrade(s)||!Scene.visible(p,s.body,4)||!s.body.hasLineOfSight(foe))return;
        var at=cooldown.get(p.getUniqueId());
        if(at!=null&&System.nanoTime()-at<DELAY)return;
        int armor=armor(s);
        if(armor==0)return;
        var before=e.getFinalDamage();
        e.setDamage(e.getDamage()-Math.min(4,e.getDamage()*(.15+armor*.05)));
        if(e.getFinalDamage()<before)pending.put(e,new Blocked(s,team.generation(p,s.body),before));
    }
    @EventHandler(priority=EventPriority.MONITOR)
    public void finish(EntityDamageByEntityEvent e){
        if(!Bukkit.isPrimaryThread())return;
        var b=pending.remove(e);
        if(b==null||e.isCancelled()||e.getFinalDamage()>=b.original())return;
        Seat s=b.seat();
        if(!s.ward||b.generation()<=0||team.generation(s.owner,s.body)!=b.generation())return;
        cooldown.put(s.owner.getUniqueId(),System.nanoTime());
        try{
            team.note(s,CompanionBook.Mark.WARDS);
            s.body.swingOffHand();
            message(s,"我挡下了一部分伤害。接下来三十秒要小心。");
        }catch(SQLException error){team.fault(s.owner,error);}
    }
}
