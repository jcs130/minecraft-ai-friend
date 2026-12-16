package city.qideng.agents;

import java.sql.SQLException;
import java.util.*;
import org.bukkit.*;
import org.bukkit.block.Block;
import static city.qideng.agents.Partners.Seat;
import static city.qideng.agents.CompanionDuty.*;

/** A one-click, bounded job. Its inputs come from this partner, plus one exact shortfall the owner saw. */
final class WorkshopOrder {
    record Job(String recipe, Material ingredient, int needed, Location station, long generation, long expires) {}
    private final Partners team;
    WorkshopOrder(Partners team){this.team=team;}

    private boolean table(Seat s, Location dest){
        if(!team.duty.atHome(s)||s.owner.getWorld()!=dest.getWorld()||!dest.isChunkLoaded()
            ||s.owner.getLocation().distanceSquared(dest)>36||!Scene.withinLoaded(s.owner.getEyeLocation(),dest))return false;
        var at=dest.getBlock();
        return at.getType()==Material.CRAFTING_TABLE && team.duty.field.table(s,at)
            && Cookbook.sees(s.owner.getEyeLocation(),dest,at);
    }
    private Location station(Seat s){
        Location best=null;
        var at=s.owner.getLocation();
        double nearest=36.01;
        var w=at.getWorld();
        for(int x=at.getBlockX()-6;x<=at.getBlockX()+6;x++)for(int z=at.getBlockZ()-6;z<=at.getBlockZ()+6;z++){
            if(!Scene.loaded(w,x,z))continue;
            for(int y=Math.max(at.getBlockY()-1,w.getMinHeight());y<=Math.min(at.getBlockY()+2,w.getMaxHeight()-1);y++){
                Block b=w.getBlockAt(x,y,z);
                if(b.getType()!=Material.CRAFTING_TABLE)continue;
                var pos=b.getLocation().add(.5,.94,.5);
                double dist=pos.distanceSquared(at);
                if(dist<nearest&&table(s,pos)){nearest=dist;best=pos;}
            }
        }
        return best;
    }

    Job offer(Seat s,String recipe){
        var plan=team.craft.catalog.get(recipe);
        if(plan==null||!team.luggage.canTrade(s)||team.luggage.opened(s)||!team.duty.atHome(s)
                ||s.task.mode!=Mode.FOLLOW)return null;
        Material missing=null;
        int needed=0;
        for(var e:plan.needs().entrySet()){
            int count=e.getValue()-s.stock.bag.count(e.getKey());
            if(count<=0)continue;
            if(count>8||s.bin==null||missing!=null||!HomeBin.INPUTS.contains(e.getKey()))return null;
            missing=e.getKey();needed=count;
        }
        if(needed==0&&(!plan.table()||team.craft.table(s)))return null;
        Location dest=plan.table()?station(s):null;
        if(plan.table()&&dest==null)return null;
        return new Job(recipe,missing,needed,dest,team.generation(s.owner,s.body),System.currentTimeMillis()+30_000);
    }
    void start(Seat s,String recipe) throws SQLException {
        var job=offer(s,recipe);
        if(job==null){message(s,"先核对行囊和工作台，再安排这一趟吧。");return;}
        if(job.needed()>0){team.bins.fetch(s,job);return;}
        walk(s,job);
    }
    void walk(Seat s,Job job){
        team.duty.reset(s);
        s.task.mode=Mode.WORK;
        s.task.job=job;
        s.task.rev=s.stock.rev;
        message(s,job.station()==null?"材料齐了，我开始做。":"材料齐了，我去工作台做一份。");
    }
    boolean pulse(Seat s,long now) throws SQLException {
        var job=s.task.job;
        if(job==null||now>=job.expires()||!team.stocked(s)||!team.duty.atHome(s)||s.task.rev!=s.stock.rev
                ||team.luggage.opened(s)||team.generation(s.owner,s.body)!=job.generation()
                ||!Scene.visible(s.owner,s.body,9)||!s.body.hasLineOfSight(s.owner)
                ||job.station()!=null&&!table(s,job.station())){
            team.duty.follow(s);message(s,"这次工作停止了。已经拿到的材料留在我自己的行囊里。");return false;
        }
        var dest=job.station();
        if(dest==null)dest=s.owner.getLocation();
        if(!Scene.withinLoaded(s.body.getLocation(),dest)){
            team.duty.follow(s);message(s,"看不清前面的路，材料我先收好。");return false;
        }
        if(!team.luggage.canTrade(s)||job.station()!=null&&!team.craft.table(s)){
            if(!s.body.isAware())s.body.setAware(true);
            // Keep the owner in reach while nearing the workbench.
            if(job.station()!=null&&s.body.getLocation().distanceSquared(dest)<6)
                dest=s.owner.getLocation().toVector().getMidpoint(dest.toVector()).toLocation(dest.getWorld());
            s.body.getPathfinder().moveTo(dest,.96);
            return true;
        }
        still(s.body);s.body.lookAt(dest);
        team.duty.follow(s);
        team.craft.make(s,job.recipe());
        return true;
    }
}
