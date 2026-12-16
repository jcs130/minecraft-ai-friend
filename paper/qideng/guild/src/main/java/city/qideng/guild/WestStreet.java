package city.qideng.guild;

import java.util.*;

/** A short, surveyed walking tree. No world scans, chunk requests or moving the player. */
final class WestStreet {
    private record Turn(String name,int x,int y,int z,int parent) {}
    private static final Turn[] STOPS={
        new Turn("公会门前",-40,75,-7,-1),
        new Turn("东阶上口",-28,75,-7,0),
        new Turn("东阶下口",-23,71,-7,1),
        new Turn("西街路口",-20,71,-7,2),
        new Turn("广场西口",-20,71,0,3),
        new Turn("云津广场",0,71,0,4),
        new Turn("公会大厅",-40,75,-15,0),
        new Turn("文书柜台",-44,75,-15,6),
        new Turn("花坛西侧",-52,75,-7,0),
        new Turn("西街报亭",-52,75,-12,8),
        new Turn("铜灯阶南口",-52,75,-26,9),
        new Turn("上塔石阶",-49,75,-26,10),
        new Turn("铜灯中台",-49,82,-35,11),
        new Turn("塔前长廊",-49,91,-45,12),
        new Turn("工坊通道",-49,91,-60,13),
        new Turn("试炼前庭",-42,91,-60,14),
        new Turn("集合平台",-42,91,-66,15)
    };
    private static final Map<String,Integer> DEST=Map.of("alia",7,"paper",9,"qiyue",16);
    record Stop(String name,int x,int y,int z) {
        int[] block() { return new int[]{x,y,z}; }
    }
    // A path from any vertex to a destination either descends its branch or visits its parent.
    private static int toward(int i,int destination) {
        if(i==destination) return i;
        for(int j=destination;j>0;j=STOPS[j].parent) if(STOPS[j].parent==i) return j;
        return STOPS[i].parent;
    }
    private static double sq(double d) { return d*d; }

    static Stop next(String goal,double x,double y,double z) {
        Integer end=DEST.get(goal);
        if(end==null) return null;
        x-=.5;
        z-=.5;
        double best=64,px=0,py=0,pz=0;
        int index=-1;
        for(int i=1;i<STOPS.length;i++) {
            Turn a=STOPS[i],b=STOPS[a.parent];
            double dx=b.x-a.x,dy=b.y-a.y,dz=b.z-a.z;
            double t=Math.clamp(((x-a.x)*dx+(y-a.y)*dy+(z-a.z)*dz)/(sq(dx)+sq(dy)+sq(dz)),0,1);
            double u=a.x+dx*t,v=a.y+dy*t,w=a.z+dz*t;
            double dist=sq(x-u)+sq(y-v)+sq(z-w);
            if(dist>=best) continue;
            best=dist; px=u; py=v; pz=w;
            index=toward(i,end)==a.parent?a.parent:i;
        }
        if(index<0) return null;
        if(best>6.25) return new Stop("回到街沿",(int)Math.round(px),(int)Math.round(py),(int)Math.round(pz));
        Turn n=STOPS[index];
        if(sq(x-n.x)+sq(y-n.y)+sq(z-n.z)<=1.44) n=STOPS[toward(index,end)];
        return new Stop(n.name,n.x,n.y,n.z);
    }
}
