package city.qideng.agents;

import java.sql.SQLException;
import org.bukkit.*;
import org.bukkit.block.Block;
import org.bukkit.block.data.Ageable;
import org.bukkit.entity.*;
import org.bukkit.event.entity.EntityChangeBlockEvent;
import static city.qideng.agents.Partners.Seat;
import static city.qideng.agents.CompanionDuty.*;

/** Keep agents usable when the optional town plugin is absent. */
interface Field {
    boolean home(Seat s);
    boolean table(Seat s,Block b);
    boolean owns(Seat s,Block b);
    boolean pulse(Seat s,long now) throws SQLException;
    static Field attach(Partners team){
        if(Bukkit.getPluginManager().isPluginEnabled("QidengCommons"))try{return new PlotField(team);}
        catch(LinkageError version){team.plugin.getLogger().warning("Garden care needs QidengCommons 0.5");}
        return null;
    }
}

final class PlotField implements Field {
    private final Partners team;
    private final city.qideng.commons.GardenCare homes;
    PlotField(Partners team){
        this.team=team;
        var reg=Bukkit.getServicesManager().getRegistration(city.qideng.commons.GardenCare.class);
        homes=reg!=null && reg.getPlugin()==Bukkit.getPluginManager().getPlugin("QidengCommons")?reg.getProvider():null;
    }
    public boolean home(Seat s){return homes!=null && homes.home(s.owner);}
    public boolean table(Seat s,Block b){return homes!=null&&homes.table(s.owner,b);}
    public boolean owns(Seat s,Block b){return homes!=null&&homes.inside(s.owner,b);}
    private static boolean ripe(Block b){
        return switch(b.getType()){
            case WHEAT,BEETROOTS,CARROTS,POTATOES -> b.getBlockData() instanceof Ageable a && a.getAge()==a.getMaximumAge();
            default -> false;
        };
    }
    private static String crop(Material m){
        return switch(m){
            case WHEAT -> "小麦";
            case CARROTS -> "胡萝卜";
            case POTATOES -> "马铃薯";
            case BEETROOTS -> "甜菜";
            default -> throw new IllegalArgumentException();
        };
    }
    private Location nearest(Seat s){
        var loc=s.owner.getLocation();
        World world=loc.getWorld();
        double best=Double.MAX_VALUE;
        Location target=null;
        int x=loc.getBlockX(),z=loc.getBlockZ(),y=loc.getBlockY();
        // A small local search only when assigned. Never resolve a block in a missing chunk.
        for(int dx=-7;dx<=7;dx++)for(int dz=-7;dz<=7;dz++){
            if(dx*dx+dz*dz>49 || !Scene.loaded(world,x+dx,z+dz))continue;
            for(int dy=-1;dy<=1;dy++){
                if(y+dy<=world.getMinHeight() || y+dy>=world.getMaxHeight())continue;
                var b=world.getBlockAt(x+dx,y+dy,z+dz);
                if(!ripe(b)|| !homes.inside(s.owner,b))continue;
                var at=b.getLocation().add(.5,.5,.5);
                double d=at.distanceSquared(s.body.getLocation());
                if(d>=best||at.distanceSquared(s.task.anchor)>144||!Scene.withinLoaded(s.body.getLocation(),at)
                        || !s.owner.hasLineOfSight(at))continue;
                best=d;target=at;
            }
        }
        return target;
    }
    public boolean pulse(Seat s,long now) throws SQLException {
        var t=s.task;
        if(t.target==null){
            if(now<t.nextSearch)return true;
            t.nextSearch=now+5000;
            t.target=nearest(s);
            t.started=now;
            if(t.target==null){
                still(s.body);
                hint(s,"附近还没看到成熟的庄稼。我在这里等一等，七格内的菜熟了再动手。");
                return true;
            }
        }
        var at=t.target;
        if(!Scene.withinLoaded(s.body.getLocation(),at) || s.owner.getLocation().distanceSquared(at)>100 ||
                !homes.inside(s.owner,at.getBlock()) || !ripe(at.getBlock())){
            t.target=null;
            still(s.body);
            return true;
        }
        if(s.body.getLocation().distanceSquared(at)>2.8*2.8 || !homes.inside(s.owner,s.body.getLocation().getBlock())
                || !s.body.hasLineOfSight(at)){
            if(now-t.started>8500){
                still(s.body);t.target=null;t.nextSearch=now+9000;
                hint(s,"我走不到这株庄稼旁边。给我留一条能站稳的小路好吗？");
            }else{
                if(!s.body.isAware())s.body.setAware(true);
                s.body.getPathfinder().moveTo(at.clone().subtract(0,.5,0),.94);
            }
            return true;
        }
        still(s.body);s.body.lookAt(at);
        var b=at.getBlock();
        Material type=b.getType();
        var sprout=(Ageable)b.getBlockData();sprout.setAge(0);
        var e=new EntityChangeBlockEvent(s.body,b,sprout);
        var id=s.lease;
        long revision=s.revision;
        t.changing=e;
        try{
            var result=homes.reap(s.owner,e,()->s.revision==revision && s.task.mode==Mode.FIELD && t.changing==e
                    && team.generation(s.owner,s.body)==id.generation() && s.lease.equals(id),
                (items,reset)->{
                    if(!team.stocked(s))return false;
                    var next=s.stock.bag.copy();
                    for(var item:items)if(!next.put(item))return false;
                    return team.stores.exchange(s.owner,s.stock,next,SatchelLedger.Reason.HARVEST,reset::run);
                });
            if(revision!=s.revision)return true;
            t.target=null;t.nextSearch=now+6000;
            switch(result){
                case HARVESTED -> {
                    t.count++;t.nextSearch=now+2300;
                    s.body.swingMainHand();
                    team.note(s,CompanionBook.Mark.valueOf(type.name()));
                    s.owner.spawnParticle(Particle.HAPPY_VILLAGER,at,5,.18,.22,.18,.01);
                    String receipt="收好一株"+crop(type)+"，已经补种。这趟共 "+t.count+" 株。";
                    t.last=receipt;
                    if(t.count==1)message(s,receipt);
                    else s.owner.sendActionBar(net.kyori.adventure.text.Component.text(receipt));
                }
                case NO_SPACE -> {
                    team.duty.follow(s);message(s,"我的行囊放不下，作物留在地里。腾好位置再叫我吧。");
                }
                case NO_SEED -> hint(s,"这株没有足够的收成留种，先留着。");
                case VETO -> {team.duty.follow(s);message(s,"这里不允许收获，我已经停手了。");}
                default -> hint(s,"请留在菜畦附近，等我走到庄稼旁再收。");
            }
        }finally{t.changing=null;}
        return true;
    }
}
