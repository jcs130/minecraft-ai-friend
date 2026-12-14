package org.afuhome.agentfriend;
import java.util.*;
import static org.afuhome.agentfriend.StarterHouseValidator.*;
public final class StarterHouseValidatorTest {
    static final Pos BED=new Pos(1,1,1);
    static final class World implements Grid {
        Map<Pos,Kind> map=new HashMap<>();Set<Pos> placed=new HashSet<>();
        public Kind kind(Pos p){return map.getOrDefault(p,Kind.AIR);}public boolean placed(Pos p){return placed.contains(p);}
        void set(int x,int y,int z,Kind k){Pos p=new Pos(x,y,z);map.put(p,k);placed.add(p);}
    }
    static World home(){World w=new World();
        for(int x=0;x<5;x++)for(int z=0;z<5;z++){w.set(x,0,z,Kind.SOLID);w.set(x,3,z,Kind.SOLID);
            if(x==0||x==4||z==0||z==4){w.set(x,1,z,Kind.SOLID);w.set(x,2,z,Kind.SOLID);}}
        w.set(1,1,1,Kind.BED);w.set(1,1,2,Kind.BED_HEAD);w.set(2,1,0,Kind.DOOR);w.set(2,2,0,Kind.DOOR_TOP);
        w.set(0,2,2,Kind.PANE);w.set(2,0,-1,Kind.SOLID);return w;
    }
    static int tests;static void check(String name,boolean value){if(!value)throw new AssertionError(name);tests++;System.out.println("PASS "+name);}
    public static void main(String[] args){
        check("complete furnished connected house",inspect(home(),BED).ready());
        for(Pos p:List.of(BED,new Pos(1,1,2))) {
            World blocked=home();blocked.set(p.x(),2,p.z(),Kind.PANE);
            Result r=inspect(blocked,BED);
            check("pane over either bed half pinpoints obstruction without losing wall facts "+p,
                !r.ready()&&!r.bed()&&r.roof()&&r.walls()&&r.issue().position().equals(p.at(0,1,0))&&r.issue().check().equals("bed_clearance"));
        }
        World intact=home();intact.placed.remove(new Pos(2,1,0));
        Result physical=inspect(intact,BED);
        check("existing accessible door and placement proof are distinct",physical.door()&&!physical.construction()&&!physical.ready()&&!physical.credit().door());
        World sites=home();sites.set(2,1,0,Kind.SOLID);sites.set(2,2,0,Kind.SOLID);sites.set(0,2,2,Kind.SOLID);
        Credit c=inspect(sites,BED).credit();
        check("wall suggestions do not overlap",c.windowSite()!=null&&c.doorSite()!=null&&!c.doorSite().at(0,1,0).equals(c.windowSite()));
        World w=new World();for(int x=0;x<12;x++)w.set(x,0,0,Kind.SOLID);check("twelve flat planks cannot pass",!inspect(w,null).ready());
        w=home();w.set(2,3,2,Kind.AIR);check("one missing roof column rejected",!inspect(w,BED).roof());
        w=home();w.set(0,1,1,Kind.AIR);w.set(0,2,1,Kind.AIR);check("open ground-level wall rejected",!inspect(w,BED).walls());
        w=home();w.set(4,2,2,Kind.AIR);check("upper wall hole rejected",!inspect(w,BED).walls());
        w=home();w.set(0,2,2,Kind.SOLID);check("window required",!inspect(w,BED).window());
        w=home();w.set(0,2,2,Kind.SOLID);w.set(3,1,3,Kind.GLASS);w.set(3,2,3,Kind.SOLID);check("interior glass pillar is not an exterior window",!inspect(w,BED).window());
        w=home();w.set(2,1,-1,Kind.SOLID);check("blocked outside door rejected",!inspect(w,BED).door());
        w=home();w.set(2,1,1,Kind.FURNITURE);check("blocked inside door rejected",!inspect(w,BED).door());
        w=home();w.set(3,1,3,Kind.FURNITURE);check("indoor crafting/storage furniture allowed",inspect(w,BED).ready());
        w=home();w.set(2,2,0,Kind.AIR);check("incomplete door rejected",!inspect(w,BED).door());
        w=home();w.set(1,1,2,Kind.AIR);check("complete bed required",!inspect(w,BED).bed());
        w=home();w.placed.clear();w.placed.add(BED);w.placed.add(new Pos(2,1,0));w.placed.add(new Pos(0,2,2));
        for(int x=10;x<30;x++)w.set(x,1,10,Kind.SOLID);check("unrelated planks cannot claim existing house",!inspect(w,BED).construction());
        w=home();for(int x=1;x<4;x++)for(int z=1;z<4;z++)w.set(x,3,z,Kind.ROOF);check("stairs or slab roof accepted",inspect(w,BED).ready());
        w=home();w.set(3,0,3,Kind.AIR);check("floor hole rejected",!inspect(w,BED).floor());
        Pos wall=new Pos(0,1,1);
        w=home();w.set(0,1,1,Kind.UNLOADED);var unloaded=inspect(w,BED);
        check("unloaded wall reports actual unread position",!unloaded.ready()
                && unloaded.reason().equals("nearby_chunk_not_loaded") && unloaded.issue().position().equals(wall)
                && unloaded.issue().observed()==Kind.UNLOADED);
        for(Kind kind:List.of(Kind.LIQUID,Kind.OBSTACLE,Kind.INCOMPLETE_DOOR)){
            w=home();w.set(0,1,1,kind);var damaged=inspect(w,BED);
            check("loaded "+kind+" is a concrete wall defect",!damaged.ready()
                    && damaged.reason().equals("close_two_block_high_walls")
                    && damaged.issue().position().equals(wall) && damaged.issue().observed()==kind);
        }
        w=home();w.set(2,1,-1,Kind.LIQUID);var doorway=inspect(w,BED);
        check("wet threshold reports exact door obstruction",!doorway.ready()
                && doorway.reason().equals("add_complete_accessible_door")
                && doorway.issue().equals(new Issue("door",new Pos(2,1,-1),Kind.LIQUID)));
        w=home();w.set(2,1,-1,Kind.UNLOADED);var unseenDoor=inspect(w,BED);
        check("unloaded threshold stays unknown",unseenDoor.reason().equals("nearby_chunk_not_loaded")
                && unseenDoor.issue().position().equals(new Pos(2,1,-1)));
        w=home();w.set(1,1,1,Kind.INCOMPLETE_BED);var bed=inspect(w,BED);
        check("incomplete loaded bed points at the bed",bed.reason().equals("complete_bed")
                && bed.issue().position().equals(BED));
        w=home();w.set(2,3,2,Kind.PANE);check("glass pane is not a roof",!inspect(w,BED).roof());
        System.out.println("RESULT "+tests+" passed");
    }
}
