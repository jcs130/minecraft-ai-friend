package org.qiandengji.hudpilot;

import city.qideng.session.Session;
import java.util.*;
import org.bukkit.*;
import org.bukkit.entity.*;
import org.bukkit.util.Vector;

/** Six real mannequins keep their own IDs, speech anchors and menus. The label follows the body. */
final class SkyWalks {
    private record Place(int x,int z) {}
    private static Place[] patrol(SkyRole role){
        // Adjacent stops, not teleports. Keep a clear approach from the landmark warp.
        return switch(role){
            case LINXI->route(-1,0,-2,0,-3,0,-2,0,-1,0,0,0,1,0,2,0,2,-1,1,-1,0,-1,0,0);
            case SULI->route(0,-1,0,-2,1,-2,1,-1,0,-1,0,0,0,1,0,2,0,1,0,0);
            case VERA->route(0,1,1,1,1,0,1,-1,1,-2,0,-2,0,-1,0,0);
            case MIA->route(0,1,0,2,1,2,1,1,1,0,1,-1,0,-1,0,0);
            case BARTON->route(0,-1,0,-2,1,-2,1,-1,1,0,1,1,0,1,0,0);
            case ALLEN->route(0,-1,0,-2,-1,-2,-1,-1,-1,0,-1,1,-1,2,0,2,0,1,0,0);
        };
    }
    private static Place[] route(int... v){
        Place[] stops=new Place[v.length/2];
        for(int i=0;i<stops.length;i++)stops[i]=new Place(v[2*i],v[2*i+1]);
        return stops;
    }
    private final SkyRole role;
    private final Mannequin actor;
    private final TextDisplay label;
    private final Location home;
    private final Place[] trace;
    private int index,rest,engaged,reverse=1,blocked;
    private boolean walking;
    private UUID guest;
    private int visits;
    SkyWalks(SkyRole role,Mannequin actor,TextDisplay title){
        this.role=role;this.actor=actor;label=title;
        trace=patrol(role);home=actor.getLocation().clone();
        label.setTeleportDuration(2);
        actor.setImmovable(false);
        rest=Bukkit.getCurrentTick()+16+role.ordinal()*9;
    }
    void greet(Player p){
        guest=p.getUniqueId();engaged=Bukkit.getCurrentTick()+160;
        halt();
    }
    boolean walking(){return walking;}
    int visits(){return visits;}
    private void halt(){
        if(walking||actor.getVelocity().lengthSquared()>.00001)actor.setVelocity(new Vector());
        walking=false;
    }
    private boolean safe(Location loc){
        World w=home.getWorld();
        if(loc.getWorld()!=w||loc.getBlockY()!=home.getBlockY()||
                !w.isChunkLoaded(loc.getBlockX()>>4,loc.getBlockZ()>>4)||!SkyCity.safe(loc))return false;
        return switch(loc.getBlock().getRelative(0,-1,0).getType()){
            case SMOOTH_QUARTZ,POLISHED_ANDESITE,POLISHED_DEEPSLATE,STONE_BRICKS,CHISELED_STONE_BRICKS,
                MOSSY_STONE_BRICKS,CRACKED_STONE_BRICKS,TUFF_BRICKS,SPRUCE_PLANKS->true;
            default->false;
        };
    }
    private int next(int n){return Math.floorMod(n+reverse,trace.length);}
    void step(List<Player> viewers){
        if(!actor.isValid()||!label.isValid()||actor.getWorld()!=home.getWorld())return;
        Location pos=actor.getLocation();
        var desired=pos.clone().add(0,2.15,0);
        if(label.getLocation().distanceSquared(desired)>.0009)label.teleport(desired);
        int now=Bukkit.getCurrentTick();
        if(guest!=null&&now>=engaged)guest=null;
        boolean occupied=false;
        for(var p:viewers){
            double distance=p.getLocation().distanceSquared(pos);
            if(distance>36*36)continue;
            occupied=true;
            if(distance<=64&&p.getUniqueId().equals(guest)&&p.hasLineOfSight(actor)){
                halt();return;
            }
        }
        if(!occupied||now<rest||actor.isInsideVehicle()||!safe(pos)){halt();return;}
        var goal=trace[index];
        Location dest=home.clone().add(goal.x,0,goal.z);
        double dx=dest.getX()-pos.getX(),dz=dest.getZ()-pos.getZ();
        double length=Math.hypot(dx,dz);
        if(!safe(dest)||length>1.52){
            halt();
            if(length<=1.52){
                reverse=-reverse;index=next(index);
                rest=now+24;
            }
            return;
        }
        if(length<.085){
            halt();visits++;blocked=0;
            if(goal.x==0&&goal.z==0||visits%4==3){
                rest=now+27+(role.ordinal()*13+visits*17)%55;
                actor.setRotation(home.getYaw(),goal.x==0?0:12);actor.setBodyYaw(home.getYaw());
                if(goal.x!=0||goal.z!=0)actor.swingMainHand();
            }
            index=next(index);
            return;
        }
        if(++blocked>28){
            halt();blocked=0;rest=now+40;
            reverse=-reverse;index=next(index);
            return;
        }
        float yaw=(float)Math.toDegrees(Math.atan2(-dx,dz));
        actor.setRotation(yaw,0);actor.setBodyYaw(yaw);
        double v=Math.min(.113,length*.37);
        actor.setVelocity(new Vector(dx/length*v,0,dz/length*v));
        walking=true;
    }
    static boolean visitor(Player p){
        return p.isValid()&&!p.isDead()&&p.getGameMode()!=GameMode.SPECTATOR&&Session.ready(p)
            &&!p.hasMetadata("NPC")&&p.hasPermission("qideng.travel");
    }
}
