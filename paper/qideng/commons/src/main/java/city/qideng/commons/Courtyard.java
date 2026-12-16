package city.qideng.commons;

import java.util.HashMap;
import java.util.List;
import java.util.Map;
import org.bukkit.Bukkit;
import org.bukkit.block.data.BlockData;

import static city.qideng.commons.Parcel.*;

/** A 64 block neighbourhood cell. Baked once, never pasted over a player's build. */
final class Courtyard {
    static final int BASE=62, HEIGHT=16;
    private final BlockData[][] columns=new BlockData[PITCH*PITCH][HEIGHT];
    private final Map<String,BlockData> palette=new HashMap<>();
    private final Style style;
    private final String timber,plank,wall,tile,trim;

    Courtyard(Style style) {
        this.style=style;
        timber=switch(style) { case SAKURA -> "cherry_log"; case BAMBOO -> "stripped_dark_oak_log";
            case PINE -> "spruce_log"; case FIELD -> "oak_log"; };
        plank=switch(style) { case SAKURA -> "cherry_planks"; case BAMBOO -> "bamboo_mosaic";
            case PINE -> "spruce_planks"; case FIELD -> "oak_planks"; };
        wall=switch(style) { case SAKURA -> "white_terracotta"; case BAMBOO -> "bamboo_planks";
            case PINE -> "bricks"; case FIELD -> "oak_planks"; };
        tile=switch(style) { case BAMBOO -> "warped"; case PINE -> "dark_oak";
            default -> "deepslate_tile"; };
        trim=style==Style.PINE?"dark_oak":"spruce";
        streets();
        porch();
        kitchenGarden();
        if(style!=Style.FIELD) cottage();
        plantings();
    }

    BlockData[] column(int x,int z) { return columns[(z+32)*PITCH+(x+32)]; }
    private void put(int x,int y,int z,String material) {
        column(x,z)[y-BASE]=material==null?null:palette.computeIfAbsent(material,Bukkit::createBlockData);
    }
    private void beam(int x,int z,int from,int to,String type) {
        for(int y=from;y<=to;y++) put(x,y,z,type);
    }
    private void lamp(int x,int z) {
        put(x,65,z,"polished_andesite");
        beam(x,z,66,67,"dark_oak_fence");
        put(x,68,z,"ochre_froglight");
        put(x,69,z,"deepslate_tile_slab");
    }
    private void streets() {
        for(int z=-32;z<32;z++) for(int x=-32;x<32;x++) {
            int ax=Math.abs(x),az=Math.abs(z),h=Math.floorMod(103*x+z*z*37+x*z*89+31*z,31)%13;
            boolean edge=x==LOW-1 || x==HIGH+1 || z==LOW-1 || z==HIGH+1;
            boolean outside=x<LOW-1 || x>HIGH+1 || z<LOW-1 || z>HIGH+1;
            boolean crossing=ax<=3 || ax>=28;
            if(!outside && !edge) {
                if(style!=Style.FIELD && az<12 && h==4 && x<-9) put(x,65,z,"short_grass");
                if(ax<=1 && z>6 && style!=Style.FIELD)
                    put(x,64,z,h<4?"polished_andesite":h==7?"andesite":"stone_bricks");
                continue;
            }
            if(!outside) {
                if(z==POST && ax<=3) put(x,64,z,"spruce_planks");
                else {
                    put(x,64,z,"stone_bricks");
                    put(x,65,z,h==8?"flowering_azalea_leaves[persistent=true]":"azalea_leaves[persistent=true]");
                    if((x==LOW-1 || x==HIGH+1) && (z==LOW-1 || z==HIGH+1)) {
                        put(x,65,z,"chiseled_stone_bricks");
                        put(x,66,z,"lantern");
                    }
                }
                continue;
            }
            if(ax>=29 || az>=29) {
                boolean border=ax==29 && az<=29 || az==29 && ax<=29;
                put(x,64,z,border?"polished_andesite":h<2?"stone":h<5?"andesite":"stone_bricks");
            } else if(z==26 || z==27) {
                // A narrow canal runs the length of the street, with crossings onto each porch.
                put(x,62,z,"gravel"); put(x,63,z,"water");
                put(x,64,z,crossing?"spruce_planks":"water");
                if(!crossing && h==3) put(x,65,z,"lily_pad");
            } else if(z==25 || z==28) {
                put(x,64,z,crossing?"spruce_planks":"stone_bricks");
                if(!crossing && z==25 && h<3) { put(x,64,z,"sand"); put(x,65,z,"sugar_cane"); }
            } else if(z>=21 && ax<=3) put(x,64,z,"spruce_planks");
            else if(h<4) put(x,65,z,h<2?"short_grass":h==2?"azure_bluet":((x+z)%2==0?"allium":"oxeye_daisy"));
        }
        for(int sign:new int[]{-1,1}) {
            lamp(sign*26,23); lamp(sign*26,-26);
            for(int z=25;z<=28;z++) {
                put(sign*3,65,z,z==25 || z==28?"stripped_spruce_log":"spruce_fence[north=true,south=true]");
                if(z==25 || z==28) put(sign*3,66,z,"lantern");
            }
        }
    }
    private void porch() {
        for(int x=-4;x<=4;x++) for(int z=20;z<=24;z++) {
            boolean rim=z==20 || z==24;
            put(x,rim?69:70,z,rim?"deepslate_tile_stairs[facing="+(z==20?"south":"north")+"]":"deepslate_tiles");
            if(z==22) put(x,71,z,Math.abs(x)==4?"polished_blackstone":"polished_blackstone_slab");
            if(z==21 || z==23) put(x,69,z,timber+"[axis=x]");
        }
        for(int s:new int[]{-1,1}) {
            for(int z:new int[]{21,23}) {
                put(3*s,65,z,"stone_bricks");
                beam(3*s,z,66,68,timber);
            }
            put(2*s,68,23,"lantern[hanging=true]");
            put(2*s,68,21,"lantern[hanging=true]");
            put(2*s,64,20,"spruce_planks");
        }
        put(-2,65,20,"barrel[facing=south]");
        put(2,65,20,"crafting_table");
        for(int x=-2;x<=2;x++) put(x,68,20,plank);
        put(2,67,20,"spruce_hanging_sign[rotation=0]");
        put(-2,67,20,"spruce_hanging_sign[rotation=0]");
    }
    private void kitchenGarden() {
        for(int x=-6;x<=-2;x++) for(int z=14;z<=18;z++) {
            if(x==-4 && z==16) put(x,64,z,"oak_slab[waterlogged=true]");
            else {
                put(x,64,z,"farmland[moisture=7]");
                if(z==14) put(x,65,z,"wheat[age="+(x+6)+"]");
            }
        }
        for(int z=14;z<=18;z++) put(-7,64,z,"stripped_spruce_log[axis=z]");
        put(-7,65,18,"composter"); put(-7,65,14,"lantern");
    }
    private void cottage() {
        for(int x=-5;x<=5;x++) for(int z=-3;z<=6;z++) {
            put(x,64,z,z>=5?trim+"_planks":plank);
            boolean side=Math.abs(x)==4,front=z==4,back=z==-2;
            if(Math.abs(x)<=4 && z>=-2 && z<=4 && (side || front || back)) {
                boolean post=(side && (front || back)) || !side && Math.abs(x)==1 && front;
                beam(x,z,65,68,post?timber:wall);
                if(!post && (side && z>=0 && z<=2 || (front || back) && Math.abs(x)>=2)) {
                    beam(x,z,66,67,"glass");
                }
            }
            if(Math.abs(x)<5 && z>=-2 && z<=4) put(x,69,z,trim+"_planks");
        }
        switch(style) {
            case SAKURA -> cherryRoof();
            case PINE -> alpineRoof();
            case BAMBOO -> pavilionRoof();
            default -> throw new IllegalStateException("empty plot");
        }
        for(int s:new int[]{-1,1}) {
            beam(4*s,6,65,67,timber);
            put(3*s,67,6,"lantern[hanging=true]");
            put(2*s,68,1,"lantern[hanging=true]");
            put(4*s,65,5,"potted_fern");
            put(2*s,65,6,style==Style.SAKURA?"cherry_fence[east=true,west=true]":trim+"_fence[east=true,west=true]");
            put(3*s,65,6,trim+"_fence[east=true,west=true]");
            put(2*s,66,6,trim+"_slab");
            put(3*s,66,6,trim+"_slab");
            put(3*s,65,5,trim+"_stairs[facing=north]");
            put(2*s,65,5,trim+"_stairs[facing=north]");
            put(2*s,68,4,timber+"[axis=x]");
            put(3*s,68,4,timber+"[axis=x]");
            put(2*s,65,7,style==Style.SAKURA?"peony[half=lower]":"azalea_leaves[persistent=true]");
            if(style==Style.SAKURA) put(2*s,66,7,"peony[half=upper]");
            put(3*s,65,7,"flowering_azalea_leaves[persistent=true]");
            for(int z=-1;z<=3;z++) put(s*5,65,z,z==1?"potted_fern":"azalea_leaves[persistent=true]");
        }
        for(int y=65;y<=66;y++) put(0,y,4,"spruce_door[half="+(y==65?"lower":"upper")+",facing=south]");
        put(-3,65,-1,"crafting_table");
        put(-2,65,-1,"furnace[facing=south]");
        put(3,65,-1,"bookshelf");
        put(3,65,0,"spruce_stairs[facing=east]");
        put(3,65,1,"spruce_stairs[facing=east]");
        put(2,65,-1,"barrel[facing=south]");
        put(0,65,-1,trim+"_slab[type=top]");
        put(0,66,-1,"potted_azure_bluet");
        put(1,65,-1,trim+"_stairs[facing=north]");
        put(-1,65,-1,trim+"_stairs[facing=north]");
        put(3,66,-1,"bookshelf");
        put(3,67,-1,"potted_red_tulip");
        put(-3,66,-1,"lantern");
        for(int x=-1;x<=1;x++) for(int z=1;z<=2;z++)
            put(x,65,z,style==Style.SAKURA?"pink_carpet":style==Style.PINE?"red_carpet":"green_carpet");
        for(int x=-3;x<=3;x++) put(x,68,-2,timber+"[axis=x]");
    }
    private void cherryRoof() {
        // Shallow, swept ends; a smaller ridge runs out over the entry.
        for(int x=-6;x<=6;x++) for(int z=-4;z<=6;z++) {
            int d=Math.abs(z-1),rise=d==0?4:d<=2?3:d<=3?2:1;
            boolean tip=Math.abs(x)==6;
            int y=67+rise+(tip?1:0);
            if(d<=4 && Math.abs(x)<6) beam(x,z,68,y-1,trim+"_planks");
            if(d<=3 && Math.abs(x)==4) beam(x,z,68,y-1,plank);
            put(x,y,z,d==0?"polished_deepslate":d==2 || d==4?
                tile+"_stairs[facing="+(z<1?"south":"north")+"]":"deepslate_tiles");
            if(tip) put(x,y-1,z,"deepslate_tile_slab[type=top]");
            if(d==0) put(x,y+1,z,tip?"polished_blackstone_wall":"polished_deepslate_slab");
        }
        for(int x=-3;x<=3;x++) for(int z=3;z<=7;z++) {
            int width=Math.abs(x),y=72-width;
            if(z==6 && width<=2) {
                beam(x,z,68,y-1,width==0?"stripped_cherry_log":"cherry_planks");
                if(width==1) put(x,69,z,"cherry_trapdoor[open=true,facing=north]");
            } else if(z<6) beam(x,z,68,y-1,plank);
            put(x,y,z,width==0?"polished_deepslate_slab":"deepslate_tile_stairs[facing="+(x>0?"west":"east")+"]");
            if(z==7) put(x,y-1,z,"dark_oak_slab[type=top]");
        }
        put(0,69,7,"lantern[hanging=true]");
        put(0,70,7,"cherry_fence");
        put(0,68,6,timber+"[axis=x]");
        for(int s:new int[]{-1,1}) {
            put(4*s,68,6,timber);
            put(5*s,67,6,"cherry_stairs[half=top,facing="+(s>0?"west":"east")+"]");
            put(5*s,66,6,"lantern[hanging=true]");
        }
    }
    private void alpineRoof() {
        // A tall front gable with an attic window, shutters and stone flue.
        for(int z=-4;z<=6;z++) for(int x=-6;x<=6;x++) {
            int d=Math.abs(x),y=74-d;
            boolean rim=z==-4 || z==6;
            if((z==-2 || z==4) && d<=4) {
                beam(x,z,68,y-1,d==0 || d==3?"spruce_log":"white_terracotta");
                if(d==1) beam(x,z,70,71,"glass");
            }
            if(d==0) {
                put(x,y-1,z,"spruce_log[axis=z]");
                put(x,y,z,"stone_brick_slab");
            } else {
                String dir="facing="+(x<0?"east":"west");
                put(x,y,z,(rim?"stone_brick":tile)+"_stairs["+dir+"]");
                put(x,y-1,z,"spruce_stairs[half=top,"+dir+"]");
            }
        }
        for(int x=-4;x<=4;x++) {
            put(x,68,5,"stripped_spruce_log[axis=x]");
            put(x,68,6,"spruce_slab[type=top]");
            put(x,69,5,"dark_oak_slab");
        }
        for(int n:new int[]{-1,1}) {
            put(2*n,70,5,"spruce_trapdoor[open=true,facing=north]");
            put(2*n,71,5,"spruce_trapdoor[open=true,facing=north]");
            put(3*n,68,6,"spruce_log[axis=x]");
            put(n,68,6,"spruce_log[axis=x]");
            put(4*n,65,6,"cobblestone");
        }
        put(0,71,5,"lantern[hanging=true]");
        put(0,72,5,"spruce_log[axis=z]");
        beam(-2,-1,66,74,"stone_bricks");
        put(-2,75,-1,"bricks");
        put(-2,76,-1,"flower_pot");
    }
    private void pavilionRoof() {
        // Hip roof, two tiers of green eaves, red columns and open corner brackets.
        for(int x=-6;x<=6;x++) for(int z=-5;z<=7;z++) {
            int a=Math.abs(x),b=Math.abs(z-1),d=Math.max(a,b);
            boolean corner=a==6 && b==6;
            String direction=a>b?(x>0?"west":"east"):(z>1?"north":"south");
            int y=68+(6-d)/2;
            if(d<=4) put(x,68,z,"stripped_dark_oak_log[axis=x]");
            if(d==6) {
                put(x,y,z,corner?"warped_planks":"warped_slab[type=top]");
                if(corner) {
                    put(x,69,z,"polished_blackstone_wall");
                    put(x,67,z,"lantern[hanging=true]");
                }
            } else if(d%2==1) put(x,y,z,"warped_stairs[facing="+direction+"]");
            else put(x,y,z,"warped_planks");
            if(d==3) put(x,70,z,"dark_oak_slab");
            if(d==2) {
                put(x,70,z,"stripped_mangrove_log");
                put(x,71,z,"warped_stairs[facing="+direction+"]");
            }
            if(d<=1) {
                put(x,71,z,"dark_oak_planks");
                put(x,72,z,d==0?"polished_blackstone_wall":"warped_slab");
            }
        }
        for(int s:new int[]{-1,1}) {
            beam(4*s,6,66,68,"stripped_mangrove_log");
            put(4*s,69,6,"dark_oak_planks");
            put(1*s,68,5,"stripped_mangrove_log[axis=z]");
            put(1*s,67,5,"bamboo_trapdoor[half=top]");
            beam(1*s,4,65,68,"stripped_mangrove_log");
            put(4*s,65,6,"polished_andesite");
            for(int x=1;x<=3;x++) put(x*s,68,6,"dark_oak_log[axis=x]");
        }
        put(0,68,6,"stripped_mangrove_log");
        put(0,67,6,"lantern[hanging=true]");
    }
    private void tree(int x,int z,boolean pine) {
        if(pine) {
            for(int y=68;y<=75;y++) {
                int r=y==75?0:y>=73?1:y%2==0?3:2;
                for(int a=-r;a<=r;a++) for(int b=-r;b<=r;b++)
                    if(Math.abs(a)+Math.abs(b)<=r+1) put(x+a,y,z+b,"spruce_leaves[persistent=true]");
            }
            beam(x,z,65,73,"spruce_log");return;
        }
        int dir=x>=0?1:-1;
        for(int[] crown:List.of(new int[]{0,71,-1},new int[]{-2*dir,70,1},new int[]{2*dir,69,1})) {
            for(int a=-2;a<=2;a++) for(int b=-2;b<=2;b++) {
                if(a*a+b*b>5) continue;
                put(x+crown[0]+a,crown[1],z+crown[2]+b,"cherry_leaves[persistent=true]");
                if(a*a+b*b<=2) put(x+crown[0]+a,crown[1]+1,z+crown[2]+b,"cherry_leaves[persistent=true]");
                else if(Math.floorMod(x+3*a+b,4)==1)
                    put(x+crown[0]+a,crown[1]-1,z+crown[2]+b,"cherry_leaves[persistent=true]");
            }
        }
        beam(x,z,65,70,"cherry_log");
        put(x,70,z-1,"cherry_log[axis=z]");
        for(int k:new int[]{-1,1}) {
            int y=68+(k<0?1:0);
            put(x+k*dir,y,z,"cherry_log[axis=x]");
            put(x+2*k*dir,y,z,"cherry_log[axis=x]");
            put(x+2*k*dir,y,z+1,"cherry_log[axis=z]");
        }
        for(int a=-3;a<=3;a++) for(int b=-2;b<=2;b++)
            if((a!=0 || b!=0) && Math.floorMod(a*a+7*x-b,5)<=1)
                put(x+a,65,z+b,"pink_petals[flower_amount="+(2+Math.floorMod(a+b,3))+"]");
    }
    private void pool(int x,int z) {
        for(int a=-4;a<=4;a++) for(int b=-3;b<=3;b++) {
            int shore=a*a*3+b*b*5+(a<0 && b>0?9:0);
            if(shore>48) continue;
            if(shore>=30) {
                put(x+a,64,z+b,(a+b)%3==0?"mossy_cobblestone":"andesite");
                if(Math.floorMod(a*x+b*3,4)==0) put(x+a,65,z+b,"mossy_cobblestone_slab");
            } else {
                put(x+a,63,z+b,(a+b)%2==0?"clay":"gravel");
                put(x+a,64,z+b,"water");
                if(a==1 && b==0 || a==-1 && b==-1) put(x+a,65,z+b,"lily_pad");
            }
        }
        for(int a=-2;a<=2;a++) put(x+a,64,z+1,"smooth_stone_slab[waterlogged=true,type=top]");
        put(x+3,65,z,"mossy_cobblestone");
        put(x+3,66,z,"lantern");
        put(x-3,65,z-1,"azalea_leaves[persistent=true]");
    }
    private void plantings() {
        tree(12,-25,false); tree(-13,-25,false);
        if(style==Style.FIELD) return;
        if(style==Style.BAMBOO) {
            for(int n=0;n<9;n++) {
                int x=9+n%3*2,z=10+n/3*2;
                beam(x,z,65,67+n%4,"bamboo[age=1,stage=1]");
                beam(x,z,68+n%4,70+n%4,"bamboo[age=1,leaves=large,stage=1]");
            }
            pool(-12,7);
            for(int i=0;i<6;i++) put(-10+i,64,12,"bamboo_mosaic");
            put(-12,65,11,"dark_oak_slab[type=top]");
            put(-12,66,11,"potted_bamboo");
        } else if(style==Style.SAKURA) {
            tree(11,10,false);
            pool(10,4);
            for(int i=0;i<4;i++) put(7+i*2,65,12+i%2,"pink_petals[flower_amount=4]");
            for(int x:new int[]{-6,6}) {
                put(x,65,7,"andesite_wall[up=true]");put(x,66,7,"chiseled_stone_bricks");put(x,67,7,"lantern");
            }
        } else {
            tree(11,10,true);tree(14,5,true);tree(-12,3,true);
            for(int i=0;i<6;i++) put(8+i,65,6,i%2==0?"fern":"sweet_berry_bush[age=1]");
            for(int i=-1;i<=1;i++) beam(-8+i,7,65,i==0?66:65,"spruce_log[axis=z]");
            put(-9,66,7,"lantern");
        }
        tree(-12,-10,style==Style.PINE);
        for(int s:new int[]{-1,1}) for(int n=0;n<4;n++)
            put(s*(3+n%2),65,9+n*2,n==0?"white_tulip":n==3?"fern":"cornflower");
    }
}
