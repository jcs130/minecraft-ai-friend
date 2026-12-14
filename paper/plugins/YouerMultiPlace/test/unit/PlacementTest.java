import java.util.*;
import org.bukkit.*;
import org.bukkit.block.BlockState;
import org.qiandeng.multiplace.MultiPlaceSnapshots;
public final class PlacementTest {
    private static int passed;
    record Snapshot(World world, int x, int y, int z, String before, String tag) implements BlockState {
        public boolean isPlaced(){return world!=null;}
        public int getX(){return x;}
        public int getY(){return y;}
        public int getZ(){return z;}
        public BlockState copy(Location at) {
            if (isPlaced())throw new AssertionError("Unexpected copy");
            return new Snapshot(at.world(), (int) at.x(),(int) at.y(),(int) at.z(),before,tag);
        }
    }
    static void check(boolean valid, String name){
        if (!valid) throw new AssertionError(name);
        System.out.println("PASS "+name);
        passed++;
    }
    public static void main(String[] args){
        var w=new World(){};
        var f=new Snapshot(null,-484,71,-216,"short_grass","");
        var h=new Snapshot(null,-483,71,-216,"air","");
        List<BlockState> pair=List.of(f,h);
        var result=MultiPlaceSnapshots.bind(w,pair);
        check(result.size()==2 && result!=pair,"replacement size and detached list");
        check(result.get(0).equals(new Snapshot(w,-484,71,-216,"short_grass","")),"foot original material XYZ and world");
        check(result.get(1).equals(new Snapshot(w,-483,71,-216,"air","")),"head original material XYZ and world");
        check(pair.get(0)==f&&pair.get(1)==h&&!f.isPlaced()&&!h.isPlaced(),"does not mutate preimages");
        check(MultiPlaceSnapshots.bind(w,result)==result,"idempotent on attached snapshots");
        var bottom=new Snapshot(w,119,71,0,"air","");
        var top=new Snapshot(null,119,72,0,"sign","old-sign-details");
        var door=MultiPlaceSnapshots.bind(w,List.of(bottom,top));
        check(door.getFirst()==bottom,"attached snapshot preserved");
        check(door.getLast().equals(new Snapshot(w,119,72,0,"sign","old-sign-details")),"detached upper cell copies via snapshot API");
        var w2=new World(){};
        check(((Snapshot)MultiPlaceSnapshots.bind(w2,pair).getFirst()).world()==w2,"world scoped to each event");
        check(MultiPlaceSnapshots.bind(w,List.of()).isEmpty(),"empty list stable");
        System.out.println("checks="+passed);
    }
}
