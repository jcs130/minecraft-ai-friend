package city.qideng.guild;

import java.util.*;
import org.bukkit.*;
import org.bukkit.entity.Player;
import static city.qideng.guild.Desk.*;
import static city.qideng.guild.Ledger.*;
import static net.kyori.adventure.text.Component.text;
import city.qideng.guild.Charter.Goal;

/** Outdoor journeys are sampled by Survey. Everything inspected is already loaded. */
final class Footpath {
    static final Set<String> WALKS=Set.of("pilgrimage","prayer_road","biome_border");
    private static final Set<Material> EARTH=EnumSet.of(Material.STONE,Material.DEEPSLATE,Material.GRASS_BLOCK,
        Material.DIRT,Material.COARSE_DIRT,Material.ROOTED_DIRT,Material.PODZOL,Material.MYCELIUM,Material.GRAVEL,
        Material.SAND,Material.RED_SAND,Material.SANDSTONE,Material.RED_SANDSTONE,Material.TUFF,Material.CALCITE,
        Material.ANDESITE,Material.GRANITE,Material.DIORITE,Material.SNOW_BLOCK,Material.PACKED_ICE,Material.BLUE_ICE,Material.ICE);
    static boolean ground(Material m) { return EARTH.contains(m) || m.name().endsWith("TERRACOTTA"); }
    static boolean ridge(Location at) {
        World w=at.getWorld();
        int height=at.getBlockY(),x=at.getBlockX(),z=at.getBlockZ(),natural=0;
        if(!at.isChunkLoaded() || height<120 || w.getHighestBlockYAt(x,z,HeightMap.MOTION_BLOCKING_NO_LEAVES)>height+2) return false;
        for(int dx=-4;dx<=4;dx+=4) for(int dz=-4;dz<=4;dz+=4) {
            int a=x+dx,b=z+dz;
            if(!w.isChunkLoaded(a>>4,b>>4)) return false;
            for(int y=Math.min(w.getMaxHeight()-1,height+2);y>=Math.max(w.getMinHeight()+5,height-12);y--) {
                var tile=w.getBlockAt(a,y,b);
                if(tile.isLiquid()) break;
                if(tile.isPassable()) continue;
                int depth=0;
                while(depth<6 && ground(w.getBlockAt(a,y-depth,b).getType())) ++depth;
                if(depth==6) ++natural;
                break;
            }
        }
        return natural>=5;
    }
    static void origin(Field f,Location at) {
        f.anchorX=f.returnX=at.getBlockX();
        f.anchorZ=f.returnZ=at.getBlockZ();
        f.anchored=true;
    }
    static int distance(Field f,int x,int z) {
        return Math.max(Math.abs(x-f.anchorX),Math.abs(z-f.anchorZ));
    }
    static void interrupt(Jobs jobs,Player p) {
        if(!jobs.eligible(p)) return;
        Field f=jobs.field(p);
        Goal s=jobs.step(f);
        if(s!=null && f.anchored && !f.broken && WALKS.contains(s.goal())) {
            Field d=jobs.draft(p,f);
            d.broken=true; d.turn=false; d.crossed=false;
            d.stride=0;
            p.sendMessage(text("步行中断了。回到起点附近重新出发  "+d.anchorX+"  /  "+d.anchorZ,ROSE));
        }
    }
    static boolean crossing(Location a,Location b) {
        if(a.getWorld()!=b.getWorld() || !a.isChunkLoaded() || !b.isChunkLoaded()) return false;
        if(a.getBlockX()==b.getBlockX() && a.getBlockZ()==b.getBlockZ()) return false;
        var before=a.getBlock().getBiome().getKey();
        var after=b.getBlock().getBiome().getKey();
        return !before.equals(after) && !before.getKey().equals("the_void") && !after.getKey().equals("the_void");
    }
    static void walk(Jobs jobs,Player p,Field f,Goal s,Location prev,Location now) {
        int x=now.getBlockX(),z=now.getBlockZ();
        if(x==prev.getBlockX() && z==prev.getBlockZ()) return;
        if(s.goal().equals("biome_border")) {
            if(crossing(prev,now)) jobs.credit(p,f.key(),1);
            return;
        }
        if(!f.anchored) return;
        int far=distance(f,x,z);
        if(!f.broken && Math.max(Math.abs(f.returnX-x),Math.abs(f.returnZ-z))>10) {
            interrupt(jobs,p); return;
        }
        if(f.broken && far>6) return;
        Field d=jobs.draft(p,f);
        d.returnX=x; d.returnZ=z;
        if(d.broken) {
            d.broken=false;
            p.sendMessage(text("回到出发地了。新的一程从这里算起。",TEAL));
            return;
        }
        d.stride+=Math.hypot(now.getX()-prev.getX(),now.getZ()-prev.getZ());
        if(s.goal().equals("prayer_road")) {
            if(far>=200) jobs.credit(p,d.key(),1);
            return;
        }
        if(d.turn) {
            if(far<=50) jobs.credit(p,d.key(),1);
            return;
        }
        if(!d.crossed && crossing(prev,now)) {
            d.crossed=true;
            p.sendMessage(text("记下了一条群系边界。出发地东西或南北相距 160 格即可折返。",TEAL));
        }
        if(far>=500 || far>=160 && d.crossed) {
            d.turn=true;
            p.sendMessage(text("去程已记。请步行回到起点 "+d.anchorX+" / "+d.anchorZ+" 附近 50 格内。",GOLDEN));
        }
    }
    static void controls(Jobs jobs,Desk.Panel b,Player p,Field f,Goal s) {
        Guild g=jobs.g;
        String key=f.key();
        if(s.goal().equals("prayer_road") && !f.anchored) {
            if(!g.hall(p)) { b.key("指向西街",q->g.guide(q,"alia")); return; }
            b.key("向女神问路",q->{
                var current=jobs.validate(q,key);
                check(g.hall(q) && !current.anchored,"请回到西街的灯下问路。");
                var d=jobs.draft(q,current);
                origin(d,q.getLocation());
                q.sendMessage(text("「愿每一条路都有灯火。往你牵挂的方向，走两百格吧。」",GOLDEN));
                jobs.notices.show(q,g.charter.find(d.job));
            });
            return;
        }
        if(!f.anchored) return;
        var at=p.getLocation();
        b.line("起点 "+f.anchorX+" / "+f.anchorZ+(at.getWorld()==g.world?"    相距 "+distance(f,at.getBlockX(),at.getBlockZ())+" 格":""),TEAL);
        if(f.broken) b.line("中途换了走法，请回到起点 6 格内步行再出发。",ROSE);
        else if(f.turn) b.line("该回程了，回到起点 50 格内。",GOLDEN);
        else if(f.crossed) b.line("已越过群系边界，距出发处 160 格即可折返。",GOLDEN);
        b.key("看看还有多远",q->jobs.notices.show(q,g.charter.find(f.job)));
    }
}
