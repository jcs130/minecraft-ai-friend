package city.qideng.residents;

import java.util.*;
import org.bukkit.*;
import org.bukkit.entity.Player;
import org.bukkit.entity.Villager;
import org.bukkit.util.Vector;

/** Small, bounded walking circuits on the original market surface. No navigation into an unloaded chunk. */
final class MarketRoute {
    record Stop(int x,int z) {}
    private static final int[][] DIR={{0,1},{1,0},{0,-1},{-1,0}};
    private final int index,side,center,height;
    private final boolean north;
    private final Stop market,cover;
    private final List<Stop> day,evening;
    private final ArrayDeque<Stop> path=new ArrayDeque<>();
    private UUID body,listener;
    private long generation;
    private int step,idle,until,rest,attention,phase=-1,blocked,atTick;
    private Stop target,override;
    private boolean arrived;
    private int journeys,stops,replans;

    MarketRoute(int index,int x,int y,int start,int shelter){
        this.index=index; height=y;
        side=index%2==0?1:-1;
        north=start<shelter;
        center=x-(north?4:5)*side;
        market=new Stop(x,start);
        cover=new Stop(x,shelter);
        day=north
            ?List.of(market,at(2,8),at(2,12),cover,at(6,15),at(6,11),at(6,7),at(3,6))
            :List.of(market,at(6,26),at(6,23),cover,at(5,20),at(2,23),at(2,26),at(4,29));
        evening=north?List.of(cover,at(5,15),at(6,13),at(4,14))
                     :List.of(cover,at(5,20),at(6,22),at(5,23));
    }
    private Stop at(int offset,int z){return new Stop(center+side*offset,z);}
    private static Stop here(Villager body){
        var l=body.getLocation();
        return new Stop(l.getBlockX(),l.getBlockZ());
    }
    private boolean free(World world,Stop pt){
        int col=(pt.x-center)*side;
        if(col<1||col>7||pt.z<(north?3:16)||pt.z>(north?15:30)
            ||!world.isChunkLoaded(pt.x>>4,pt.z>>4))return false;
        var floor=world.getBlockAt(pt.x,height-1,pt.z);
        return switch(floor.getType()){
            case GRASS_BLOCK,STONE_BRICKS,ANDESITE,POLISHED_ANDESITE,COBBLESTONE,STONE,SMOOTH_STONE->
                floor.getRelative(0,1,0).isEmpty()&&floor.getRelative(0,2,0).isEmpty();
            default->false;
        };
    }
    private void bind(Villager v,long epoch){
        if(v.getUniqueId().equals(body)&&generation==epoch)return;
        body=v.getUniqueId();generation=epoch;
        override=null;listener=null;phase=-1;path.clear();target=null;rest=0;arrived=false;
        step=0;idle=0;blocked=0;
    }
    private boolean plan(World world,Stop start,Stop end){
        path.clear();
        if(!free(world,start)||!free(world,end))return false;
        var seen=new HashMap<Stop,Stop>();
        var frontier=new ArrayDeque<Stop>();
        seen.put(start,start);frontier.add(start);
        while(!frontier.isEmpty()){
            Stop pos=frontier.removeFirst();
            if(pos.equals(end)){
                for(;!pos.equals(start);pos=seen.get(pos))path.addFirst(pos);
                if(path.isEmpty())path.add(end);
                atTick=Bukkit.getCurrentTick();
                return true;
            }
            for(int[] d:DIR){
                Stop p=new Stop(pos.x+d[0],pos.z+d[1]);
                if(!seen.containsKey(p)&&free(world,p)){seen.put(p,pos);frontier.add(p);}
            }
        }
        return false;
    }
    boolean intent(Villager v,long epoch,String name){
        bind(v,epoch);
        Stop wanted=switch(name){case "wait"->here(v);case "market"->market;case "shelter"->cover;default->null;};
        if(wanted==null||!plan(v.getWorld(),here(v),wanted))return false;
        target=override=wanted;arrived=name.equals("wait");idle=0;rest=0;
        if(arrived){path.clear();stop(v);}else listener=null;
        until=Bukkit.getCurrentTick()+300;
        return true;
    }
    void face(Villager v,long epoch,Player p,int ticks){
        bind(v,epoch);
        attention=Bukkit.getCurrentTick()+ticks;
        listener=p.getUniqueId();
        stop(v);v.lookAt(p);
    }
    private static void stop(Villager v){
        var velocity=v.getVelocity();
        if(Math.abs(velocity.getX())+Math.abs(velocity.getZ())>.001)
            v.setVelocity(new Vector(0,velocity.getY(),0));
    }
    private void choose(Villager v,int now,int period){
        var cycle=period==0?day:evening;
        var w=v.getWorld();
        var start=here(v);
        int direction=((index+(int)(w.getFullTime()/24000))%2==0)?1:-1;
        for(int i=0;i<cycle.size();i++){
            step=Math.floorMod(step+direction,cycle.size());
            Stop next=cycle.get(step);
            if(next.equals(start)||!plan(w,start,next))continue;
            target=next;arrived=false;return;
        }
        rest=now+50;target=null;
    }
    void tick(Villager v,long epoch,boolean pending){
        bind(v,epoch);
        if(!v.isTicking()||v.isDead()||!v.isOnGround()||v.isInsideVehicle())return;
        int now=Bukkit.getCurrentTick();
        if(v.isTrading()||v.isSleeping()||pending){stop(v);return;}
        if(listener!=null){
            Player p=Bukkit.getPlayer(listener);
            if(now<attention&&p!=null&&p.getWorld()==v.getWorld()&&p.isValid()&&!p.isDead()
                    &&p.getGameMode()!=GameMode.SPECTATOR&&city.qideng.session.Session.ready(p)
                    &&v.getLocation().distanceSquared(p.getLocation())<=64&&v.hasLineOfSight(p)){
                stop(v);if(now%6==0)v.lookAt(p);return;
            }
            listener=null;
        }
        var pos=v.getLocation();
        var w=v.getWorld();
        if(pos.getBlockY()!=height||!free(w,here(v))){stop(v);return;}
        long time=w.getTime();
        int period=(time>=12000&&time<23000)||w.hasStorm()?1:0;
        if(override!=null&&now>=until){override=null;target=null;rest=0;path.clear();}
        if(period!=phase&&override==null){
            phase=period;step=0;rest=0;arrived=false;path.clear();
            target=phase==1?cover:market;
        }
        if(now<rest){stop(v);return;}
        if(arrived&&override!=null){stop(v);return;}
        if(target==null||arrived){
            choose(v,now,period);
            if(target==null)return;
        }
        if(path.isEmpty()||now-atTick>54||!free(w,path.getFirst())){
            if(!path.isEmpty())replans++;
            if(!plan(w,here(v),target)){
                stop(v);rest=now+20;blocked++;
                if(override==null)target=null;
                return;
            }
        }
        Stop next=path.getFirst();
        double dx=next.x+.5-pos.getX(),dz=next.z+.5-pos.getZ();
        double distance=Math.hypot(dx,dz);
        if(distance>1.65){stop(v);path.clear();return;}
        if(distance<.105){
            path.removeFirst();atTick=now;
            stop(v);
            if(!path.isEmpty())return;
            journeys++;arrived=true;
            idle++;
            rest=now+(period==0?37:85)+Math.floorMod(17*index+29*idle,54);
            // A brief pause to tend the counter, check the road or look towards a neighbour.
            boolean stall=next.z>=13&&next.z<=23;
            float facing=(stall?90:idle%2==0?-90:90)*side;
            v.setRotation(facing,stall?19:0);v.setBodyYaw(facing);
            if(stall&&idle%2==0){v.swingMainHand();stops++;}
            return;
        }
        float yaw=(float)Math.toDegrees(Math.atan2(-dx,dz));
        v.setRotation(yaw,0);v.setBodyYaw(yaw);
        double speed=Math.min(.143+index%3*.008,distance*.39);
        v.setVelocity(new Vector(dx/distance*speed,v.getVelocity().getY(),dz/distance*speed));
    }
    int trips(){return journeys;}
    int work(){return stops;}
    int waits(){return blocked;}
    int reroutes(){return replans;}
}
