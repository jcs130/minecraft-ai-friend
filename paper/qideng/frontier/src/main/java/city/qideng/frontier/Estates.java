package city.qideng.frontier;

import java.util.*;

/** Immutable protection index owned by Frontier, including while the guild is bootstrapping. */
final class Estates {
    record Area(String title,int x,int y,int z,int a,int b,int c,int i,int j,int k) {
        boolean contains(int px,int py,int pz) {
            return px>=x && px<=a && py>=y && py<=b && pz>=z && pz<=c;
        }
    }
    private static final Map<Long,List<Area>> zones=new HashMap<>();
    private static long key(int x,int z) { return ((long)(x>>4)<<32) | ((z>>4)&0xffffffffL); }
    static void clear() { zones.clear(); }
    static void add(String title,int[] q,int[] entry) {
        if(q.length!=6 || entry.length!=3 || q[3]<q[0] || q[5]<q[2] || q[4]<q[1] || q[3]-q[0]>144
            || q[5]-q[2]>144 || q[1]<-64 || q[4]>=320) throw new IllegalArgumentException("estate bounds");
        Area a=new Area(title,q[0],q[1],q[2],q[3],q[4],q[5],entry[0],entry[1],entry[2]);
        for(int x=q[0]>>4;x<=q[3]>>4;x++) for(int z=q[2]>>4;z<=q[5]>>4;z++)
            zones.computeIfAbsent(key(x*16,z*16),ignored->new ArrayList<>()).add(a);
    }
    static Area at(int x,int y,int z) {
        var list=zones.get(key(x,z));
        if(list!=null) for(Area zone:list) if(zone.contains(x,y,z)) return zone;
        return null;
    }
}
