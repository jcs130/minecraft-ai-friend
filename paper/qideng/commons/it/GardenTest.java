package city.qideng.commons;

import java.io.IOException;
import java.nio.file.*;
import java.util.*;
import static city.qideng.commons.Titles.*;

/** No server, player name, live directory or operator records. Run through commons/gardens.py. */
public final class GardenTest {
    private static void check(boolean ok) { if(!ok) throw new AssertionError(); }
    public static void main(String[] args) throws Exception {
        var points=new HashSet<String>();
        for(int i=0;i<Parcel.LIMIT;i++) {
            var d=Parcel.fromSlot(i);
            int x=d.x(),z=d.z();
            check(points.add(x+"/"+z));
            check(Parcel.sector(x,z)==i);
            check(Parcel.sector(x-32,z-32)==i && Parcel.sector(x+31,z+31)==i);
            for(int a:new int[]{-20,0,19}) for(int b:new int[]{-20,0,19}) {
                check(Parcel.interior(x+a,48,z+b)==i);
                check(Parcel.interior(x+a,319,z+b)==i);
                check(Parcel.interior(x+a,47,z+b)==-1);
            }
            for(int lane:new int[]{-32,-21,20,21,22,31}) {
                check(Parcel.interior(x+lane,65,z)==-1 && Parcel.interior(x,65,z+lane)==-1);
            }
            check(Parcel.locker(x-2,65,z+20) && Parcel.bench(x+2,65,z+20));
            check(Parcel.interior(x-2,65,z+20)==-1 && Parcel.interior(x+2,65,z+20)==-1);
        }
        check(Parcel.sector(8+4096,8)==-1 && Parcel.sector(8-4096,8)==-1);
        System.out.println("PASS all "+points.size()+" cells, signs of both axes, nine internal points, Y and street boundaries");
        Path database=Path.of(args[0],"titles.sqlite");
        UUID a=UUID.randomUUID(),b=UUID.randomUUID();
        try(var t=new Titles(new GardenWorld.Estate(null,database,true,"lab grid"),()->{throw new AssertionError();})) {
            var tourSlots=new HashSet<Integer>();
            for(var style:Parcel.Style.values()) {
                var model=Parcel.tour(style);
                check(model.sample() && style==model.style() && tourSlots.add(model.slot()));
                check(!t.issue(a,model));
                check(t.next(style).style()==style && !t.next(style).sample());
            }
            check(points.size()-tourSlots.size()==16125);
            check(t.update(t.card(a).pause(true)));
            var first=t.next(Parcel.Style.SAKURA);
            check(t.issue(a,first));
            check(!t.issue(a,t.next(Parcel.Style.PINE)));
            check(!t.issue(b,first));
            check(t.issue(b,t.next(Parcel.Style.SAKURA)));
            check(t.next(Parcel.Style.SAKURA).slot()==12);
            check(t.owns(a,0) && !t.owns(a,4) && t.owns(b,4) && !t.owns(b,0));
            check(t.card(a).quiet() && !t.card(b).quiet());
            check(t.update(t.card(a).advance(STOCK|ARRIVED|OPEN|PLANT)));
            check(t.card(a).next()==LIGHT);
            check(t.update(t.card(a).advance(ALL)));
            check(t.update(t.card(a).advance(ALL)));
            check(t.card(a).finished() && t.card(a).count()==7 && !t.card(b).finished());
        }
        try(var t=new Titles(new GardenWorld.Estate(null,database,false,"lab grid"),()->{throw new AssertionError();})) {
            check(t.count()==2 && t.card(a).quiet() && t.card(a).has(STOCK) && t.card(a).finished());
            check(t.card(b).marks()==OWNER && t.card(b).site().slot()==4);
            check(t.next(Parcel.Style.SAKURA).slot()==12);
            var visitor=UUID.randomUUID();
            for(var style:Parcel.Style.values()) {
                var sample=Parcel.tour(style);
                check(sample.sample() && sample.style()==style && !t.issue(visitor,sample));
            }
        }
        try(var ignored=new Titles(new GardenWorld.Estate(null,database,false,"wrong world"),()->{})) {
            throw new AssertionError("wrong world accepted");
        } catch(IOException ok) { check(ok.getMessage().contains("identity")); }
        System.out.println("PASS 4 previews excluded, 16125 claimable, idempotence, uniqueness, out-of-order proofs, cold reopen, wrong-world denial");
    }
}
