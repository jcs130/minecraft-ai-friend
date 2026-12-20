package city.qideng.frontier;

import java.util.*;
import org.bukkit.*;
import org.bukkit.block.data.type.Door;
import org.bukkit.command.CommandSender;
import static org.bukkit.Material.*;

/** Loopback console only. Read real loaded blocks, never generate chunks for a survey. */
final class Survey {
    record Pos(int x,int y,int z) {
        Pos(int[] a) { this(a[0],a[1],a[2]); }
        Pos plus(int dx,int dy,int dz) { return new Pos(x+dx,y+dy,z+dz); }
    }
    private static boolean open(World w,Pos p) {
        var b=w.getBlockAt(p.x,p.y,p.z);
        return b.getType().isAir() || b.getBlockData() instanceof Door ||
            (b.isPassable() && !b.isLiquid() && b.getType()!=FIRE && b.getType()!=SOUL_FIRE);
    }
    private static boolean support(World w,Pos p) {
        var b=w.getBlockAt(p.x,p.y-1,p.z);
        String name=b.getType().name();
        return b.getType().isSolid() && !name.endsWith("_FENCE") && !name.endsWith("_WALL")
            && !(b.getBlockData() instanceof Door);
    }
    private static boolean stand(World w,Pos p) {
        return open(w,p) && open(w,p.plus(0,1,0)) && support(w,p);
    }
    private static int route(World w, Site s) {
        int[] target = switch (s.kind()) {
            case INN -> Inns.goal(s.style());
            case HALL -> Halls.goal(s.style());
            case VAULT -> Vaults.goal(s.style());
            case HOME -> new int[]{-2,1,-2};
            default -> new int[]{0,1,0};
        };
        Pos goal = new Pos(s.at(target));
        Pos origin = new Pos(s.at(0,1,switch(s.kind()) {
            case INN -> 10;
            case VAULT -> 14;
            case HALL -> 13;
            case HOME -> 6;
            default -> 7;
        }));
        int r=s.radius();
        for(int i=-1;i<=1;i++) for(int k=-1;k<=1;k++)
            if (!w.isChunkLoaded((s.x()+i*r)>>4,(s.z()+k*r)>>4)) return -2;
        if (!stand(w,origin)) return -3;
        if (!stand(w,goal)) return -4;
        if (s.kind()==Kind.HOME) {
            var pos=Layout.station(s);
            if(w.getBlockAt(pos[0],pos[1],pos[2]).getType()!=Homes.station(s.style(),s.job())) return -5;
        }
        if (s.kind()==Kind.VAULT || s.kind()==Kind.INN) {
            boolean loot=false;
            for (int dx=-1;dx<=1;dx++) for(int dz=-1;dz<=1;dz++) {
                var state=w.getBlockAt(goal.x+dx,goal.y,goal.z+dz).getState();
                if(state instanceof org.bukkit.block.Barrel barrel && barrel.getLootTable()!=null) loot=true;
            }
            if (!loot) return -6;
        }
        var dist=new HashMap<Pos,Integer>();
        var q=new ArrayDeque<Pos>();
        dist.put(origin,0);
        q.add(origin);
        while(!q.isEmpty()) {
            var p=q.remove();
            if (p.equals(goal)) return dist.get(p);
            for(int dir=0;dir<4;dir++) for(int dy=-1;dy<=1;dy++) {
                var next=p.plus(dir==0?-1:dir==1?1:0,dy,dir==2?-1:dir==3?1:0);
                int dx=Math.abs(next.x-s.x()), dz=Math.abs(next.z-s.z());
                if(dx>r || dz>r || next.y<s.y()-30 || next.y>s.y()+20 || dist.containsKey(next)) continue;
                if(s.kind()==Kind.VAULT && (next.z>s.z()+14 || next.z<s.z()-22 || dx>20)) continue;
                if(!stand(w,next) || (dy>0 && !open(w,p.plus(0,2,0))) ||
                        (dy<0 && !open(w,next.plus(0,2,0)))) continue;
                dist.put(next,dist.get(p)+1);
                q.add(next);
            }
        }
        return -1;
    }
    private static int gradeCheck(World w,int x,int z) {
        if (!w.isChunkLoaded(x>>4,z>>4)) return -2;
        int y=Layout.grade(x,z)+1;
        return stand(w,new Pos(x,y,z)) ? y : -1;
    }
    private static void roads(World w,CommandSender out,int lo,int hi,int row) {
        int total=0, steps=0, last=0, prev=0;
        for(int k=lo;k<=hi;k++) {
            int bend=row==0 ? Layout.bend(k) : row==1 ? -112-Layout.bend(k)
                : (row==2?-1:1)*(56+(int)Math.round(4*Math.sin(k*.065)));
            if (k==lo) prev=bend;
            while(true) {
                int x=row<2?k:prev, z=row<2?prev:k;
                int y=gradeCheck(w,x,z);
                if(y<0 || (last!=0 && Math.abs(y-last)>1)) {
                    out.sendMessage("ROAD FAIL x="+x+" z="+z+" y="+y+" last="+last); return;
                }
                total++;
                if(last!=0 && y!=last) steps++;
                last=y;
                if(prev==bend) break;
                prev+=Integer.signum(bend-prev);
            }
        }
        out.sendMessage("ROAD PASS row="+row+" samples="+total+" steps="+steps);
    }
    static void run(World w,String[] a,CommandSender out) {
        if(a.length==5 && a[1].equals("piece")) {
            int x=Integer.parseInt(a[2]), y=Integer.parseInt(a[3]), z=Integer.parseInt(a[4]);
            if(!w.isChunkLoaded(x>>4,z>>4)) { out.sendMessage("PIECE unloaded"); return; }
            for(var structure:w.getStructures(x>>4,z>>4)) {
                var key=Registry.STRUCTURE.getKeyOrThrow(structure.getStructure());
                for(var piece:structure.getPieces()) {
                    var box=new Heritage.Part(key.getKey(),piece.getBoundingBox());
                    if(box.contains(x,y,z)) {
                        out.sendMessage("PIECE "+key+" guarded="+Heritage.protectedAt(w,x,y,z));
                        return;
                    }
                }
            }
            out.sendMessage("PIECE none");
            return;
        }
        if(a.length==2 && a[1].equals("sellout")) {
            for(var v:w.getEntitiesByClass(org.bukkit.entity.Villager.class)) {
                if (!v.getScoreboardTags().contains("qd_worker_0_0")) continue;
                for(int i=0;i<v.getRecipeCount();i++) {
                    var offer=v.getRecipe(i);
                    if(offer.getResult().getType()!=BAMBOO_MOSAIC) continue;
                    offer.setUses(offer.getMaxUses());
                    v.setRecipe(i,offer);
                    out.sendMessage("SELL OUT uses="+v.getRecipe(i).getUses());
                    return;
                }
            }
            return;
        }
        if(a.length==5 && a[1].equals("road")) {
            int lo=Integer.parseInt(a[2]), hi=Integer.parseInt(a[3]);
            if(lo>=-130 && hi<=130 && lo<=hi) roads(w,out,lo,hi,Integer.parseInt(a[4]));
            return;
        }
        if (a.length!=3) return;
        for(Site s: Layout.near(w.getSeed(),0,0)) {
            if (s.style()==Integer.parseInt(a[2]) && s.kind().name().equals(a[1])) {
                int result=route(w,s);
                out.sendMessage("ROUTE "+a[1]+" style="+s.style()+" job="+s.job()+" length="+result);
            }
        }
    }
}
