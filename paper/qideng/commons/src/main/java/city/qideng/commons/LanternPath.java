package city.qideng.commons;

import city.qideng.session.Session;
import java.util.*;
import org.bukkit.*;
import org.bukkit.entity.Player;
import static city.qideng.commons.Footpath.Step;

/** Owner-only navigation. Only the selected guide may renew or cancel its light trail. */
final class LanternPath {
    private static final Particle.DustOptions HONEY=new Particle.DustOptions(Color.fromRGB(0xffba4e),.83f);
    private static final Particle.DustOptions LEAF=new Particle.DustOptions(Color.fromRGB(0x6ff3d7),.95f);
    private static final Particle.DustOptions HEAD=new Particle.DustOptions(Color.fromRGB(0xfff3ad),1.22f);
    private static final int LIFETIME=32;
    private static final int VISIBLE=13;
    private final Map<UUID,Track> tracks=new LinkedHashMap<>();
    private final Waypoints publishing;
    private final Commons plugin;
    LanternPath(Commons plugin){this.plugin=plugin;publishing=new Waypoints(plugin);}
    private int cursor,paintCursor;
    private long tick;
    private long completed,empty,stale,packets,expanded;
    private static final class Track {
        final Player player;
        final World world;
        final String id;
        final boolean approach;
        Location goal,planned;
        long seen,next,recheck,drawAfter;
        Footpath search;
        Step origin;
        String role="",title="";
        long posted=-30;
        boolean mark;
        List<Step> path=List.of();
        Track(Player p,String id,boolean approach){
            this.player=p;this.id=id;this.approach=approach;
            world=p.getWorld();
        }
        boolean valid(){
            return player.isOnline() && !player.isDead() && player.isValid() && world==player.getWorld()
                && player.getGameMode()!=GameMode.SPECTATOR && player==Bukkit.getPlayer(player.getUniqueId())
                && Session.ready(player) && player.hasPermission("qideng.travel");
        }
        void invalidate(){
            path=List.of();search=null;origin=null;planned=null;next=0;
        }
        int closest(Location at){
            int index=-1;
            double best=3.1;
            for(int i=0;i<path.size();i++){
                double d=path.get(i).sq(at.getX(),at.getY(),at.getZ());
                if(d<best){index=i;best=d;}
            }
            return index;
        }
    }
    void clear(){tracks.clear();}
    void cancel(Player p,String id) {
        var track=tracks.get(p.getUniqueId());
        if(track!=null && track.player==p && (id==null||track.id.equals(id))){tracks.remove(p.getUniqueId());publishing.stop(p);}
    }
    void offer(Player p,String id,Location goal,boolean approach,boolean mark,String role,String title) {
        if(goal==null || p.getWorld()!=goal.getWorld()) {cancel(p,id);return;}
        var t=tracks.get(p.getUniqueId());
        if(t==null||t.player!=p || t.world!=p.getWorld()||!t.id.equals(id)||t.approach!=approach){
            t=new Track(p,id,approach);
            tracks.put(p.getUniqueId(),t);
        }
        if(t.planned!=null && t.planned.distanceSquared(goal)>1.20)t.invalidate();
        t.seen=tick;t.goal=goal.clone();t.mark=mark;t.role=role;t.title=title;
    }
    /** Point toward the next few safe footsteps, not through an intervening building. */
    String bearing(Player p,String id,Location goal) {
        var t=tracks.get(p.getUniqueId());
        var here=p.getLocation();
        double dx=goal.getX()-here.getX(),dy=goal.getY()-here.getY(),dz=goal.getZ()-here.getZ();
        String direct=Trail.bearing(dx,dy,dz,here.getYaw());
        if(t==null || t.world!=p.getWorld() || !t.id.equals(id) || t.path.size()<2)return direct;
        int i=t.closest(here);
        if(i<0 || i>=t.path.size()-1)return direct;
        var turn=t.path.get(Math.min(t.path.size()-1,i+2));
        return Trail.bearing(turn.x()+.5-here.getX(),turn.top()-here.getY(),turn.z()+.5-here.getZ(),here.getYaw());
    }
    String counts(){
        return "lights="+tracks.size()+" paths="+completed+" empty="+empty+" corrections="+stale
                +" expanded="+expanded+" packets="+packets;
    }
    void tick(){
        ++tick;
        if(tracks.isEmpty())return;
        tracks.values().removeIf(t->tick-t.seen>LIFETIME || !t.valid());
        if(tracks.isEmpty())return;
        var all=List.copyOf(tracks.values());
        long limit=System.nanoTime()+1_650_000L;
        for(int n=0;n<all.size();n++){
            if(System.nanoTime()>limit)break;
            if(cursor>=all.size())cursor=0;
            var t=all.get(cursor++);
            var loc=t.player.getLocation();
            if(!t.path.isEmpty() && t.closest(loc)<0)t.invalidate();
            if(t.search!=null && t.origin.sq(loc.getX(),loc.getY(),loc.getZ())>6.25)t.invalidate();
            if(t.search==null && tick>=t.next && (t.path.size()<2||tick>=t.recheck||t.closest(loc)+9>=t.path.size())) {
                var g=new WalkingGround(t.player);
                Step a=g.landing(loc.getBlockX(),(int)Math.round(loc.getY()*16),loc.getBlockZ());
                if(a==null || Math.abs(a.top()-loc.getY())>.6){
                    t.invalidate();t.next=tick+8;continue;
                }
                t.origin=a;t.planned=t.goal.clone();
                var target=new Step(t.goal.getBlockX(),(int)Math.round(t.goal.getY()*16),t.goal.getBlockZ());
                t.search=new Footpath(g,a,target,t.approach || t.id.equals("lesson/barrel"));
            }
            if(t.search!=null) {
                int before=t.search.expansions();
                var found=t.search.advance(30,limit);
                expanded+=t.search.expansions()-before;
                if(found!=null) {
                    t.search=null;t.path=found;
                    if(found.size()>1)completed++;else empty++;
                    t.next=tick+(found.size()<2?16:9);t.recheck=tick+40;
                }
            }
        }
        // Stagger the dust over seven ticks. Check the shown prefix against current blocks again.
        int shown=0;
        for(int n=0;n<all.size() && shown<4;n++){
            if(paintCursor>=all.size())paintCursor=0;
            var t=all.get(paintCursor++);
            if(tick<t.drawAfter)continue;
            draw(t);t.drawAfter=tick+7;shown++;
        }
    }
    private void draw(Track t) {
        Player p=t.player;
        if(!t.role.isEmpty()) {
            // Recheck identity just before drawing or publishing. A former body is never a fallback marker.
            var m=plugin.trail.resolve(p,t.role);
            if(m==null || !t.id.endsWith("/"+m.token())) {
                t.invalidate();
                if(t.posted>=0){publishing.stop(p);t.posted=-30;}
                return;
            }
            t.goal=m.goal();
            if(t.planned!=null && t.planned.distanceSquared(t.goal)>1.20)t.invalidate();
        }
        var loc=p.getLocation();
        int first=t.closest(loc);
        if(first>=0 && first+1<t.path.size()){
            var ground=new WalkingGround(p);
            Step prev=t.path.get(first);
            for(int i=first+1;i<t.path.size() && i<=first+VISIBLE;i++){
                Step s=t.path.get(i);
                if(!s.equals(ground.landing(s.x(),prev.feet(),s.z())) || !ground.connects(prev,s)
                        || !corner(ground,prev,s)) {
                    t.invalidate();stale++;break;
                }
                int gap=i-first;
                var dust=(tick/7)%6==gap%6?HEAD:t.approach?HONEY:LEAF;
                p.spawnParticle(Particle.DUST,s.x()+.5,s.top()+.16,s.z()+.5,1,0,0,0,0,dust);
                packets++;
                prev=s;
            }
        }
        if(tick-t.posted>=13){
            String kind=t.role.isEmpty()?"waypoint":(t.mark?"resident":"district");
            if(!t.path.isEmpty() && first>=0){
                publishing.show(p,t.title,kind,t.role,t.goal,t.path.subList(0,Math.min(t.path.size(),first+VISIBLE+1)),first);
            }else publishing.show(p,t.title,kind,t.role,t.goal,List.of(),-1);
            t.posted=tick;
        }
        if(t.mark && loc.distanceSquared(t.goal)<18*18 &&
                WalkingGround.sent(p,t.world,t.goal.getBlockX(),t.goal.getBlockZ())){
            var at=t.goal.clone().add(0,t.approach?2.24:t.id.equals("lesson/barrel")?1.12:.48,0);
            p.spawnParticle(Particle.WAX_ON,at,3,.12,.1,.12,.012);
            packets++;
        }
    }
    private static boolean corner(WalkingGround ground,Step a,Step b) {
        if(a.x()==b.x() || a.z()==b.z())return true;
        return new Step(a.x(),a.feet(),b.z()).equals(ground.landing(a.x(),a.feet(),b.z()))
            && new Step(b.x(),a.feet(),a.z()).equals(ground.landing(b.x(),a.feet(),a.z()));
    }
}