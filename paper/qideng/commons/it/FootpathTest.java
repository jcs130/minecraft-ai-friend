package city.qideng.commons;

import static city.qideng.commons.Footpath.Step;
import java.util.*;
import java.util.function.BiFunction;

public final class FootpathTest {
    private static final int VOID=-1000;
    private static int tested;
    private static void check(boolean value){tested++;if(!value)throw new AssertionError(tested);}
    private static class Surface implements Footpath.Ground {
        final BiFunction<Integer,Integer,Integer> floor;
        int queries;
        Surface(BiFunction<Integer,Integer,Integer> floor){this.floor=floor;}
        @Override public Step landing(int x,int f,int z) {
            queries++;
            int y=floor.apply(x,z);
            return y==VOID?null:new Step(x,y,z);
        }
        @Override public boolean connects(Step from,Step to){return true;}
    }
    private static List<Step> trace(Surface s,int x,int z,boolean neighbor) {
        var a=new Step(0,0,0);
        var run=new Footpath(s,a,new Step(x,0,z),neighbor);
        check(run.advance(9,System.nanoTime()-1)==null && s.queries==0);
        List<Step> result=null;
        for(int i=0;i<360 && result==null;i++)result=run.advance(3,Long.MAX_VALUE);
        check(run.expansions()<=320 && result!=null && result.getFirst().equals(a));
        check(run.advance(1,Long.MAX_VALUE)==result);
        for(int i=1;i<result.size();i++){
            var v=result.get(i-1);
            var w=result.get(i);
            check(Math.abs(v.feet()-w.feet())<=16);
            check(Math.max(Math.abs(v.x()-w.x()),Math.abs(v.z()-w.z()))==1);
            check(Math.max(Math.abs(w.x()),Math.abs(w.z()))<=23);
            check(s.floor.apply(w.x(),w.z())==w.feet());
            if(v.x()!=w.x() && v.z()!=w.z()){
                check(s.floor.apply(w.x(),v.z())==w.feet());
                check(s.floor.apply(v.x(),w.z())==w.feet());
            }
        }
        return result;
    }
    public static void main(String[] args) {
        var turn=trace(new Surface((x,z)->x==2 && z!=4?VOID:0),7,0,false);
        check(turn.getLast().x()==7&&turn.contains(new Step(2,0,4)));
        var blocked=trace(new Surface((x,z)->x==1||z==1?VOID:0),3,3,false);
        check(blocked.size()==1);
        var steps=trace(new Surface((x,z)->z!=0?VOID:x==1?8:x==2?16:0),6,0,false);
        check(steps.size()==7 && steps.get(1).top()==.5);
        var gap=trace(new Surface((x,z)->x==2?-32:0),7,0,false);
        check(gap.getLast().x()==1);
        var wall=trace(new Surface((x,z)->x==3?32:0),7,0,false);
        check(wall.getLast().x()==2);
        var far=trace(new Surface((x,z)->0),-1290,-1290,false);
        check(far.getLast().x()==-23 && far.getLast().z()==-23);
        var house=trace(new Surface((x,z)->x==4&&z==0?VOID:0),4,0,true);
        check(house.getLast().x()==3 && house.getLast().z()==0);
        var bend=trace(new Surface((x,z)->0){
            @Override public boolean connects(Step from,Step to){return to.x()!=1 || to.z()>1;}
        },4,0,false);
        check(bend.getLast().x()==4 && bend.stream().anyMatch(s->s.z()>1));
        System.out.println("PASS ground search, corners, stairs, approach, gap, extent and cutoff "+tested);
    }
}
