package city.qideng.guild;

import java.util.*;

/** Additive waterfront, above open water only. The approach, reef and five construction lots
 * do not share a single write. Coordinates are also used by the independent offline audit. */
final class Boatyard {
    static final int[] LANDING={-40,64,106}, RING={-70,64,124}, RETREAT={-70,64,111};
    static final int[][] BUOYS={{-49,64,107},{-61,64,109},{-72,64,112}};
    static final int DESK=-44;
    record Pos(int x,int y,int z) {}
    record Cell(int phase,String block) {}
    record Area(String name,int x,int z,int endX,int endZ,int height) {
        int[] bounds() { return new int[]{x,63,z,endX,height,endZ}; }
        boolean has(int px,int pz) { return px>=x && px<=endX && pz>=z && pz<=endZ; }
    }
    static final List<Area> LOTS=List.of(
        new Area("潮汐里 · 岸桥",-47,91,-45,100,69),
        new Area("潮汐里 · 北码头",-47,100,-34,112,75),
        new Area("雾礁 · 灯路",-72,106,-46,110,72),
        new Area("雾礁 · 引潮门",-73,110,-67,113,73),
        new Area("雾礁 · 潮台",-81,113,-59,135,78),
        new Area("潮汐里 · 主街",-43,113,-37,145,76),
        new Area("潮汐里 · 渡市",-37,114,-19,131,78),
        new Area("潮汐里 · 船工客栈",-57,118,-43,136,80),
        new Area("潮汐里 · 白帆塔",-47,146,-33,159,90),
        new Area("潮汐里 · 茶庭",-36,134,-18,152,77),
        new Area("潮汐里 · 花桥",-37,137,-36,141,71));
    static final int FINAL=5;
    private static final String WOOD="spruce_planks",BEAM="stripped_spruce_log", DARK="dark_oak_planks",
        RED="stripped_mangrove_log",LAMP="ochre_froglight",SEA="sea_lantern",BLUE="dark_prismarine";
    final LinkedHashMap<Pos,Cell> cells=new LinkedHashMap<>();
    private int stage;
    private final boolean red;
    Boatyard(boolean red) {
        this.red=red;
        landing();
        reef();
        stage=1; avenue();
        stage=2; market();
        stage=3; inn();
        stage=4; beacon();
        stage=5; tea();
        for(var p:cells.keySet()) if(p.y<63 || LOTS.stream().noneMatch(a->a.has(p.x,p.z) && a.height>=p.y))
            throw new IllegalArgumentException("outside "+p);
    }
    private void put(int x,int y,int z,String kind) {
        var at=new Pos(x,y,z);
        var old=cells.get(at);
        if(old!=null && old.phase!=stage) throw new IllegalArgumentException("overlap "+at);
        cells.put(at,new Cell(stage,kind));
    }
    private void box(int x,int y,int z,int a,int b,int c,String kind) {
        for(int j=y;j<=b;j++) for(int k=z;k<=c;k++) for(int i=x;i<=a;i++) put(i,j,k,kind);
    }
    private void col(int x,int z,int from,int to,String kind) { box(x,from,z,x,to,z,kind); }
    private void deck(int x,int z,int a,int b) {
        for(int i=x;i<=a;i++) for(int j=z;j<=b;j++)
            put(i,63,j,i==x || j==z || i==a || j==b?DARK:(i*37+j*23)%17==2?"oak_planks":WOOD);
    }
    private void lamp(int x,int z,boolean blue) {
        put(x,63,z,BEAM);
        put(x,64,z,"stripped_dark_oak_log");
        col(x,z,65,66,"dark_oak_fence");
        put(x,67,z,blue?SEA:LAMP);
        put(x,68,z,"dark_oak_slab");
    }
    private void bollard(int x,int z) {
        col(x,z,63,64,BEAM);
        put(x,65,z,"dark_oak_slab");
    }
    private void arch(int x,int z,int y) {
        for(int d:new int[]{-2,2}) {
            put(x+d,y,z,"polished_deepslate");
            col(x+d,z,y+1,y+4,RED);
            put(x+d,y+5,z,"mangrove_slab");
            put(x+d,y+6,z,"dark_prismarine_slab");
        }
        box(x-3,y+3,z,x+3,y+3,z,"mangrove_planks");
        put(x,y+4,z,"waxed_chiseled_copper");
        box(x-3,y+5,z,x+3,y+5,z,"mangrove_planks");
        box(x-3,y+6,z,x+3,y+6,z,BLUE);
        for(int d:new int[]{-3,3}) {
            put(x+d,y+7,z,"dark_prismarine_slab");
            put(x+d,y+2,z,"lantern[hanging=true]");
        }
    }
    private void landing() {
        deck(-47,91,-45,101);
        for(int i=-47;i<=-45;i++) put(i,63,91,"spruce_stairs[facing=south]");
        for(int z:new int[]{93,98}) for(int i:new int[]{-47,-45}) {
            if(z==93) lamp(i,z,false); else bollard(i,z);
        }
        deck(-47,100,-39,104);
        deck(-46,103,-34,112);
        arch(-40,104,64);
        for(int z:new int[]{104,111}) {
            lamp(-35,z,false);
            lamp(-46,z,false);
        }
        for(int i:new int[]{-44,-41,-38}) put(i,63,110,SEA);
        for(int i:new int[]{-45,-43}) col(i,107,64,66,BEAM);
        box(-46,67,106,-42,67,108,"warped_slab");
        box(-45,68,107,-43,68,107,"warped_slab");
        put(DESK,64,107,"cartography_table");
        put(DESK,65,107,"bell[attachment=floor,facing=south]");
        box(-45,64,106,-43,64,106,"dark_oak_slab");
        for(int x:new int[]{-35,-36,-37}) put(x,64,108,"spruce_stairs[facing=north]");
        put(-37,64,106,"crafting_table");
    }
    private void reef() {
        deck(-71,107,-47,109);
        for(int x:new int[]{-68,-63,-58,-53,-48}) for(int z:new int[]{107,109}) {
            if(x==-68 || x==-58 || x==-48) lamp(x,z,true); else bollard(x,z);
        }
        deck(-72,110,-68,112);
        arch(-70,110,64);
        int n=0;
        for(int[] a:BUOYS) {
            put(a[0],63,a[2],BLUE);
            put(a[0],64,a[2],"lodestone");
            put(a[0],65,a[2],n++==1?"lantern":"soul_lantern");
        }
        for(int x=-11;x<=11;x++) for(int z=-11;z<=11;z++) {
            int q=x*x+z*z;
            if(q>123) continue;
            int i=x-70,j=z+124;
            String k=q>101?"polished_deepslate":q>85?"prismarine_bricks":q>=75?BLUE:
                (q>=29 && q<=36 || Math.abs(x)==Math.abs(z))?"cut_sandstone":q<8?BLUE:
                (Math.abs(7*x+41*z)%9==2?"mossy_stone_bricks":"stone_bricks");
            if(q==0 || (x==0 || z==0) && (q==81 || q==25)) k=SEA;
            put(i,63,j,k);
            if(q>101 && (z>=0 || Math.abs(x)>2)) put(i,64,j,"stone_brick_slab");
        }
        for(int x:new int[]{-7,7}) for(int z:new int[]{-7,7}) {
            int i=x-70,j=z+124,h=x==z?8:5;
            col(i,j,63,65,"cracked_deepslate_bricks");
            col(i,j,66,63+h,"tuff_bricks");
            put(i,64+h,j,SEA);
            put(i,65+h,j,"chiseled_tuff_bricks");
            for(int d:new int[]{-1,1}) {
                col(i+d,j,63,65,"prismarine_bricks");
                put(i+d,66,j,"prismarine_slab");
            }
        }
    }
    private void avenue() {
        deck(-42,113,-38,145);
        for(int z:new int[]{114,121,132,144}) for(int x:new int[]{-42,-38}) lamp(x,z,false);
        for(int z=115;z<=144;z++) {
            put(-40,63,z,z%4==0?SEA:"stripped_oak_log[axis=z]");
            if(z<120 || z>132 && z<137) for(int x:new int[]{-42,-38})
                if(z%3==0) bollard(x,z);
        }
        deck(-43,123,-43,129);
        deck(-37,123,-37,129);
        for(int z:new int[]{123,129}) for(int x:new int[]{-43,-37}) bollard(x,z);
        arch(-40,142,64);
    }
    // A pair of low, open-sided market awnings flank a two-bay boat builder's hall.
    private void market() {
        deck(-36,114,-19,131);
        String color=red?"red":"cyan",tile=red?"brick":"dark_prismarine";
        for(int x:new int[]{-34,-23}) for(int z:new int[]{115,130}) lamp(x,z,false);
        for(int z:new int[]{119,128}) {
            for(int x:new int[]{-34,-31}) for(int k:new int[]{z-2,z+2}) col(x,k,64,66,BEAM);
            for(int i=-35;i<=-30;i++) for(int k=z-2;k<=z+2;k++)
                put(i,67+(i==-33 || i==-32?1:0),k,(k==z || Math.abs(k-z)==2?color:"white")+"_wool");
            put(-33,67,z,"lantern[hanging=true]");
            box(-34,64,z-1,-34,64,z+1,"stripped_birch_log[axis=z]");
            put(-34,65,z-1,"potted_fern");
            put(-34,64,z,z==119?"loom":"stonecutter[facing=west]");
        }
        for(int x:new int[]{-28,-25,-21}) for(int z:new int[]{117,123,129}) {
            put(x,64,z,"polished_andesite");
            col(x,z,65,68,RED);
        }
        for(int z=117;z<=129;z++) {
            if(z%3!=0) put(-21,64,z,"mangrove_planks");
            put(-21,68,z,"mangrove_planks");
            for(int d=-5;d<=5;d++) {
                int height=69+(5-Math.abs(d))/2;
                put(-24+d,height,z,d==0?(red?"bricks":BLUE):
                    (Math.abs(d)%2==1?tile+"_slab":tile+"_stairs[facing="+(d>0?"west":"east")+"]"));
            }
        }
        for(int z:new int[]{116,130}) for(int d=-5;d<=5;d++) {
            int y=69+(5-Math.abs(d))/2;
            put(-24+d,y,z,BEAM);
            put(-24+d,y+1,z,Math.abs(d)==5?"waxed_exposed_cut_copper":tile+"_slab");
        }
        for(int z:new int[]{118,121,125,128}) {
            put(-28,68,z,LAMP);
            put(-28,67,z,"lantern[hanging=true]");
        }
        for(int z=119;z<=126;z++) {
            put(-22,64,z,"spruce_stairs[facing=east]");
            put(-24,64,z,"dark_oak_slab[type=top]");
        }
        put(-24,65,120,"potted_bamboo");
        put(-24,65,125,"potted_azalea_bush");
        put(-26,64,128,"crafting_table");
    }
    // Half-timbered longhouse. The door faces the main street and looks down the market lane.
    private void inn() {
        deck(-57,118,-44,136);
        for(int x=-55;x<=-46;x++) for(int z=121;z<=133;z++) {
            boolean front=x==-46;
            if(x==-55 || front || z==121 || z==133) {
                boolean beam=(x==-55 || front)?(z==121 || z==125 || z==129 || z==133):x%3==0;
                for(int y=64;y<=70;y++) {
                    if(front && z>125 && z<129 && y<68) continue;
                    String state=beam?BEAM:y==64?"stone_bricks":y==67 || y==70?DARK:
                        (y==65 || y==68)?(z%2==0 || x%2==0?"light_blue_stained_glass":"calcite"):"calcite";
                    put(x,y,z,state);
                }
            }
            if(z==121 || z==133) for(int h=1;h<=4-Math.min(Math.abs(x+50),Math.abs(x+51));h++)
                put(x,70+h,z,x==-50 || x==-51?BEAM:"white_terracotta");
        }
        for(int z=120;z<=134;z++) {
            for(int i=0;i<=5;i++) {
                put(-56+i,70+i,z,"deepslate_tile_stairs[facing=east]");
                put(-45-i,70+i,z,"deepslate_tile_stairs[facing=west]");
                if(i>0) {
                    put(-56+i,69+i,z,BEAM);
                    put(-45-i,69+i,z,BEAM);
                }
            }
            put(-51,76,z,"deepslate_tile_slab");
            put(-50,76,z,"deepslate_tile_slab");
        }
        for(int z:new int[]{120,134}) {
            for(int x:new int[]{-56,-45}) lamp(x,z,false);
            box(-55,69,z,-46,69,z,"stripped_dark_oak_log[axis=x]");
            put(-51,68,z,"lantern[hanging=true]");
        }
        box(-45,68,124,-44,68,130,"dark_oak_slab");
        for(int z:new int[]{125,129}) {
            col(-44,z,64,67,BEAM);
            put(-45,67,z,LAMP);
        }
        for(int x:new int[]{-53,-49}) for(int z:new int[]{123,131}) {
            put(x,64,z,"dark_oak_planks");
            put(x,65,z,"lantern");
            put(x-1,64,z,"spruce_stairs[facing=west]");
            put(x+1,64,z,"spruce_stairs[facing=east]");
        }
        box(-54,64,126,-54,64,128,"bookshelf");
        box(-54,65,126,-54,65,128,"bookshelf");
        box(-53,64,127,-46,64,127,"red_carpet");
        put(-54,66,127,"potted_lily_of_the_valley");
        box(-53,70,127,-48,70,127,"stripped_dark_oak_log[axis=x]");
        for(int x:new int[]{-51,-50}) {
            col(x,127,68,69,"iron_chain");
            put(x,67,127,LAMP);
        }
        col(-53,123,72,77,"bricks");
        put(-53,78,123,"brick_slab");
    }
    private void beacon() {
        for(int x=-7;x<=7;x++) for(int z=-7;z<=6;z++) {
            int i=x-40,k=153+z;
            double r=Math.hypot(x,z);
            if(r>7.45) continue;
            put(i,63,k,r<5?"stone_bricks":WOOD);
            if(r>6.4 && (z>=0 || Math.abs(x)>2)) put(i,64,k,"prismarine_brick_slab");
            if(r<4.48 && r>=3.35) for(int y=64;y<=76;y++) {
                if(z<0 && Math.abs(x)<2 && y<68) continue;
                boolean band=y==67 || y==68 || y==73 || y==74;
                String t=y==64?"chiseled_stone_bricks":band?"red_terracotta":
                    (x==0 || z==0) && (y==71 || y==75)?LAMP:"quartz_bricks";
                put(i,y,k,t);
            }
            if(r<=5.3) {
                put(i,77,k,BLUE);
                if(r>4.5) put(i,78,k,"dark_prismarine_slab");
            }
            if(r<3.42 && r>=2.4) col(i,k,78,82,"glass");
            if(r<1.75) col(i,k,78,82,r<.6?SEA:LAMP);
            if(r<=4.45) put(i,83,k,"waxed_oxidized_cut_copper");
            if(r<=3.35) put(i,84,k,BLUE);
            if(r<=2.38) put(i,85,k,"waxed_weathered_cut_copper");
            if(r<=1.45) put(i,86,k,BLUE);
        }
        for(int i:new int[]{-42,-38}) for(int k:new int[]{151,155}) col(i,k,78,82,BEAM);
        col(-40,153,87,88,RED);
        put(-40,89,153,SEA);
        put(-40,90,153,"dark_prismarine_slab");
        for(int k:new int[]{148,158}) for(int i:new int[]{-43,-37}) lamp(i,k,true);
        for(int i=0;i<13;i++) {
            int[] point=List.of(new int[]{-2,-1},new int[]{-2,0},new int[]{-2,1},new int[]{-2,2},
                new int[]{-1,2},new int[]{0,2},new int[]{1,2},new int[]{2,2},new int[]{2,1},new int[]{2,0},
                new int[]{2,-1},new int[]{2,-2},new int[]{1,-2}).get(i);
            put(-40+point[0],64+i,153+point[1],i%4==0?LAMP:"stripped_spruce_log");
        }
        cells.remove(new Pos(-39,77,151));
        cells.remove(new Pos(-38,77,151));
        cells.remove(new Pos(-38,78,151));
        cells.remove(new Pos(-38,79,151));
        cells.remove(new Pos(-38,77,152));
        cells.remove(new Pos(-40,78,150));
        cells.remove(new Pos(-40,79,150));
        for(int x:new int[]{-41,-40}) put(x,64,155,LAMP);
    }
    private void blossom(int x,int z) {
        col(x,z,64,68,"cherry_log");
        box(x-1,67,z,x+1,67,z,"cherry_log[axis=x]");
        for(int y=67;y<=71;y++) for(int i=-3;i<=3;i++) for(int j=-3;j<=3;j++) {
            if(i==0 && j==0 && y<69 || y==67 && j==0 && Math.abs(i)<=1) continue;
            if(i*i+j*j+2*(y-69)*(y-69)>11 || y==67 && (i+j)%3==1) continue;
            put(x+i,y,z+j,"cherry_leaves[persistent=true]");
        }
        put(x+1,66,z,"lantern[hanging=true]");
        box(x-1,64,z+1,x+1,64,z+1,"pink_carpet");
    }
    private void tea() {
        deck(-37,137,-33,141);
        deck(-33,134,-18,150);
        deck(-32,151,-18,152);
        for(int x:new int[]{-32,-19}) for(int z:new int[]{135,151}) lamp(x,z,false);
        for(int z:new int[]{136,142}) for(int x:new int[]{-29,-21}) {
            put(x,64,z,"chiseled_stone_bricks");
            col(x,z,65,68,RED);
        }
        box(-29,68,136,-21,68,142,"mangrove_planks");
        for(int h=0;h<=4;h++) {
            int z1=135+h,z2=143-h;
            for(int i=-30+h;i<=-20-h;i++) for(int z=z1;z<=z2;z++) {
                if(z==z1 || z==z2 || i==-30+h || i==-20-h) put(i,69+h,z,BLUE);
                if((i==-30+h || i==-20-h) && (z==z1 || z==z2))
                    put(i,70+h,z,"dark_prismarine_slab");
            }
        }
        for(int i:new int[]{-30,-20}) for(int z:new int[]{135,143}) put(i,68,z,"lantern[hanging=true]");
        for(int z:new int[]{137,141}) {
            box(-27,64,z,-23,64,z,z==137?"spruce_stairs[facing=north]":"spruce_stairs[facing=south]");
            for(int i:new int[]{-26,-24}) put(i,67,z,"lantern[hanging=true]");
        }
        box(-27,64,139,-23,64,139,"mangrove_slab[type=top]");
        put(-25,65,139,"potted_bamboo");
        for(int x:new int[]{-30,-21}) blossom(x,148);
        for(int i=-27;i<=-24;i++) {
            box(i,63,146,i,63,149,i%2==0?"light_blue_stained_glass":SEA);
            put(i,64,145,"cherry_slab");
            put(i,64,150,"cherry_slab");
        }
        put(-25,64,152,"bookshelf");
    }
}
