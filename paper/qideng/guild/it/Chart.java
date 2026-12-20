package city.qideng.guild;

import java.util.*;

public final class Chart {
    public static void main(String[] args) {
        var a=new Boatyard(true);
        var b=new Boatyard(false);
        if(!a.cells.keySet().equals(b.cells.keySet())) throw new IllegalStateException("vote changes reserved space");
        var totals=new int[6];
        int choices=0;
        for(var p:a.cells.keySet()) {
            var r=a.cells.get(p);
            var c=b.cells.get(p);
            if(r.phase()!=c.phase()) throw new IllegalStateException();
            if(!r.block().equals(c.block())) {
                if(c.phase()!=2) throw new IllegalStateException("vote impacted unrelated construction");
                choices++;
            }
            totals[r.phase()]++;
            if(args.length>0) System.out.println(String.join("\t",String.valueOf(p.x()),String.valueOf(p.y()),
                String.valueOf(p.z()),String.valueOf(r.phase()),r.block(),c.block()));
        }
        if(args.length==0) System.out.println("lots="+Arrays.toString(totals)+" split="+choices);
    }
}
