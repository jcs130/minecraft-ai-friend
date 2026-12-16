package city.qideng.commons;

import java.util.*;

/**
 * An incremental walk over a local height field. Coordinates are block columns,
 * feet are in sixteenths of a block. Searches live only inside a short-lived
 * main-thread request. A blocked or unseen column is never a stepping stone.
 */
final class Footpath {
    record Step(int x,int feet,int z) {
        double top() { return feet/16.0; }
        double sq(double px,double py,double pz) {
            double dx=x+.5-px,dy=top()-py,dz=z+.5-pz;
            return dx*dx+dy*dy+dz*dz;
        }
    }
    interface Ground {
        /** Return the highest valid landing near the supplied feet or null. */
        Step landing(int x,int feet,int z);
        /** Also check the space above the lower side when walking up a ledge. */
        boolean connects(Step from,Step to);
    }
    private record Node(Step step,Node via,int cost,int left,long order) {}
    private static final int LIMIT=320;
    private static final int RADIUS=23;
    private static final int[][] DELTA={{1,0},{0,1},{-1,0},{0,-1}};
    private final Map<Step,Integer> visited=new HashMap<>();
    private final PriorityQueue<Node> open=new PriorityQueue<>(
        Comparator.comparingInt((Node n)->n.cost+n.left)
            .thenComparingInt(Node::left).thenComparingLong(Node::order));
    private final Ground terrain;
    private final Step origin,goal;
    private final boolean approach;
    private Node closest;
    private List<Step> result;
    private long order;
    private int spent;

    Footpath(Ground terrain,Step origin,Step goal,boolean approach) {
        this.terrain=terrain;
        this.origin=origin;
        this.goal=goal;
        this.approach=approach;
        offer(origin,null,0);
    }
    private int remaining(Step s) {
        int ax=Math.abs(s.x-goal.x),az=Math.abs(s.z-goal.z);
        return 10*Math.max(ax,az)+4*Math.min(ax,az)+Math.abs(s.feet-goal.feet)/4;
    }
    private int range(Step s) {
        return Math.max(Math.abs(s.x-origin.x),Math.abs(s.z-origin.z));
    }
    private void offer(Step s,Node via,int price) {
        if(price>=visited.getOrDefault(s,Integer.MAX_VALUE))return;
        visited.put(s,price);
        Node n=new Node(s,via,price,remaining(s),order++);
        open.add(n);
        if(closest==null || n.left<closest.left || (n.left==closest.left && n.cost<closest.cost))closest=n;
    }
    private Step next(Step s,int dx,int dz) {
        Step t=terrain.landing(s.x+dx,s.feet,s.z+dz);
        if(t==null||Math.abs(t.feet-s.feet)>16||!terrain.connects(s,t))return null;
        return t;
    }
    private boolean arrived(Step s) {
        if(Math.abs(s.feet-goal.feet)>16)return false;
        int dx=s.x-goal.x,dz=s.z-goal.z;
        // Only approach an occupied tile from a shared side. No diagonal through walls.
        return (dx==0&&dz==0) || approach && Math.abs(dx)+Math.abs(dz)==1;
    }
    private void expand(Node n) {
        Step s=n.step;
        Step[] sides=new Step[4];
        for(int i=0;i<4;i++) {
            int[] d=DELTA[i];
            Step t=sides[i]=next(s,d[0],d[1]);
            if(t!=null)offer(t,n,n.cost+10+Math.abs(t.feet-s.feet)/3);
        }
        for(int i=0;i<4;i++) {
            Step a=sides[i],b=sides[(i+1)%4];
            if(a==null || b==null || a.feet!=s.feet || b.feet!=s.feet)continue;
            Step t=next(s,a.x+b.x-2*s.x,a.z+b.z-2*s.z);
            if(t!=null && t.feet==s.feet)offer(t,n,n.cost+14);
        }
    }
    private void finish(Node n) {
        var path=new ArrayDeque<Step>();
        for(;n!=null;n=n.via)path.addFirst(n.step);
        result=List.copyOf(path);
        open.clear();visited.clear();
    }
    /** Null means work remains. Expired searches return only their best already proved prefix. */
    List<Step> advance(int budget,long deadline) {
        if(result!=null)return result;
        while(!open.isEmpty() && spent<LIMIT && budget-->0) {
            if(System.nanoTime()>=deadline)return null;
            Node n=open.poll();
            if(visited.get(n.step)!=n.cost)continue;
            spent++;
            if(arrived(n.step)) { finish(n);return result; }
            if(range(n.step)>=RADIUS) {
                if(n.left<remaining(origin) && Math.max(Math.abs(origin.x-goal.x),Math.abs(origin.z-goal.z))>RADIUS)break;
                continue;
            }
            expand(n);
        }
        if(open.isEmpty()||spent>=LIMIT||budget>=0)finish(closest);
        return result;
    }
    int expansions(){return spent;}
}
