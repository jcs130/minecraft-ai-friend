package city.qideng.frontier;

import org.bukkit.Material;
import static org.bukkit.Material.*;

/** Three public halls. South is +Z. Every forecourt opens directly onto the town road. */
final class Halls {
    private static final int[] SIDES = {-1, 1};
    private static final Material RED = STRIPPED_MANGROVE_LOG;
    private static final Material INK = DEEPSLATE_TILES;
    private static final Material BRASS = WAXED_CUT_COPPER;
    private static final Material JADE = DARK_PRISMARINE;

    private Halls() {}

    static int[] goal(int style) {
        return switch (style) {
            case 0 -> new int[] {0,1,-5};
            case 1 -> new int[] {0,1,-4};
            case 2 -> new int[] {0,1,-6};
            default -> throw new IllegalArgumentException("unknown hall style");
        };
    }

    static void build(Plot p, int style) {
        // Valley already prepared the pad. Keep the full entrance and both side paths dry.
        p.fill(-14,1,-13,14,2,13,AIR);
        p.fill(-12,-1,-11,12,-1,11,STONE_BRICKS);
        p.fill(-12,0,-11,12,0,11,ANDESITE);
        p.fill(-2,0,-10,2,0,13,POLISHED_ANDESITE);
        for (int side : SIDES) {
            p.fill(2*side,0,4,2*side,0,13,style == 0 ? JADE : style == 1 ? RED_NETHER_BRICKS : TUFF_BRICKS);
            for (int z : new int[]{5,9,13}) p.set(2*side,0,z,OCHRE_FROGLIGHT);
        }
        switch (style) {
            case 0 -> academy(p);
            case 1 -> shrine(p);
            case 2 -> belfry(p);
            default -> throw new IllegalArgumentException("unknown hall style");
        }
    }

    private static void ring(Plot p, int rx, int z, int rz, int from, int to, Material material) {
        for (int side : SIDES) {
            p.fill(-rx,from,z+rz*side,rx,to,z+rz*side,material);
            p.fill(rx*side,from,z-rz+1,rx*side,to,z+rz-1,material);
        }
    }

    private static void pendant(Plot p, int x, int z, int top, int length) {
        for (int i=1; i<=length; i++) p.set(x,top-i,z,"iron_chain[axis=y]");
        p.set(x,top-length-1,z,"lantern[hanging=true]");
    }

    private static void garden(Plot p, int x, int z, boolean cherry) {
        p.fill(x-3,0,z-2,x+3,0,z+2,MOSS_BLOCK);
        p.fill(x,1,z,x,5,z,cherry ? CHERRY_LOG : DARK_OAK_LOG);
        for (int side : SIDES) {
            p.set(x+side,4,z,cherry ? CHERRY_LOG : DARK_OAK_LOG);
            p.set(x+2*side,1,z,"azalea_leaves[persistent=true]");
            p.set(x+side,1,z+side*2,cherry ? PINK_TULIP : ALLIUM);
        }
        for (int dx=-3; dx<=3; dx++) for (int dz=-3; dz<=3; dz++) {
            int r = dx*dx+dz*dz;
            if (r > 11 || r > 7 && Math.floorMod(dx+2*dz,4)==0) continue;
            int top = r<=3 ? 7 : r<=8 ? 6 : 5;
            for (int y=5; y<=top; y++) {
                if (dx==0 && dz==0 && y==5) continue;
                String leaf = cherry ? "cherry_leaves" : (dx+dz)%3==0 ? "flowering_azalea_leaves" : "azalea_leaves";
                p.set(x+dx,y,z+dz,leaf+"[persistent=true]");
            }
        }
    }

    /** A full turn of sixteen stairs leads to the reading balcony or the bells. */
    private static void spiral(Plot p, int cz) {
        int x=2, z=2;
        int[] dx={0,-1,0,1}, dz={-1,0,1,0};
        String[] facing={"north","west","south","east"};
        p.fill(-2,4,cz-2,2,15,cz+2,AIR);
        p.fill(-2,16,cz-2,2,16,cz+2,SPRUCE_PLANKS);
        p.fill(-3,17,cz-3,3,19,cz+3,AIR);
        p.fill(0,4,cz,0,15,cz,STRIPPED_OAK_LOG);
        for (int i=0; i<16; i++) {
            x+=dx[i/4];
            z+=dz[i/4];
            int y=i+1;
            if (y>1) p.set(x,y-1,cz+z,DARK_OAK_PLANKS);
            p.set(x,y,cz+z,"spruce_stairs[facing="+facing[i/4]+"]");
            p.fill(x,y+1,cz+z,x,y+3,cz+z,AIR);
        }
        for (int y : new int[]{4,8,12}) p.set(0,y,cz,OCHRE_FROGLIGHT);
    }

    // Eaves rise only at the four tips. Dark ridges trace the slope into the next tier.
    private static void hip(Plot p, int rx, int cz, int rz, int base) {
        for (int x=-rx; x<=rx; x++) for (int z=-rz; z<=rz; z++) {
            int u=rx-Math.abs(x), v=rz-Math.abs(z);
            int lip=Math.max(0,2-(u+v+1)/2);
            int y=base + Math.min(u,v)/2 + lip;
            p.set(x,y-1,cz+z,Math.min(u,v)==0 ? DARK_OAK_PLANKS : JADE);
            p.set(x,y,cz+z,u==v || u==0 || v==0 ? INK : JADE);
            if (u+v==0) p.set(x,y+1,cz+z,BRASS);
        }
    }

    private static void academy(Plot p) {
        p.fill(-10,0,-11,10,0,3,STRIPPED_OAK_WOOD);
        p.fill(-9,1,-10,9,6,3,AIR);
        ring(p,8,-4,6,1,5,WHITE_TERRACOTTA);
        ring(p,8,-4,6,1,1,DARK_OAK_PLANKS);
        ring(p,9,-4,7,5,5,RED);
        for (int side : SIDES) {
            for (int z=-10; z<=2; z+=3) {
                p.fill(8*side,1,z,8*side,5,z,RED);
                p.fill(9*side,1,z,9*side,5,z,RED);
                p.set(9*side,4,z,BRASS);
                if (z<2) p.fill(8*side,2,z+1,8*side,4,z+2,LIGHT_BLUE_STAINED_GLASS);
            }
            int z=side<0 ? -10 : 2;
            for (int x=-8; x<=8; x+=4) {
                p.fill(x,1,z,x,5,z,RED);
                if (x<8) p.fill(x+1,2,z,x+3,4,z,LIGHT_BLUE_STAINED_GLASS);
            }
            for (int x : new int[]{2,5,8}) {
                p.fill(side*x,1,3,side*x,6,3,RED);
                p.set(side*x,4,3,BRASS);
                if (x<8) pendant(p,side*(x+1),3,5,1);
            }
            p.fill(7*side,1,-9,7*side,3,0,BOOKSHELF);
            for (int row : new int[]{-7,-3,1}) {
                p.fill(Math.min(4*side,6*side),1,row,Math.max(4*side,6*side),1,row,SPRUCE_PLANKS);
                p.set(5*side,2,row,"lectern[facing=south]");
                p.set(4*side,2,row,"candle[candles=2,lit=true]");
                p.set(5*side,1,row-1,"dark_oak_stairs[facing=north]");
            }
            garden(p,side*10,9,false);
            p.fill(side*3,1,10,side*3,5,10,RED);
            p.set(side*3,1,10,CHISELED_STONE_BRICKS);
            p.set(side*3,4,10,BRASS);
        }
        p.fill(-1,1,2,1,4,2,AIR);
        p.fill(-6,1,-9,6,3,-9,BOOKSHELF);
        p.fill(-1,0,-8,1,0,2,BAMBOO_MOSAIC);
        p.fill(-3,5,10,3,5,10,DARK_OAK_PLANKS);
        hip(p,5,10,2,6);
        p.sign(-3,2,11,"south","听潮书院","朝读海图","暮录潮声","东阶登阁");
        hip(p,12,-4,9,7);
        for (int level=0; level<3; level++) {
            int r=5-level, base=9+6*level;
            p.fill(-r,base,-4-r,r,base,-4+r,DARK_OAK_PLANKS);
            ring(p,r,-4,r,base+1,base+4,BIRCH_PLANKS);
            ring(p,r,-4,r,base+2,base+3,YELLOW_STAINED_GLASS);
            for (int dir : SIDES) for (int t : new int[]{-r,0,r}) {
                p.fill(t,base+1,-4+dir*r,t,base+4,-4+dir*r,RED);
                p.fill(dir*r,base+1,-4+t,dir*r,base+4,-4+t,RED);
                p.set(t,base+4,-4+dir*r,BRASS);
            }
            p.set(0,base,-4,OCHRE_FROGLIGHT);
            hip(p,r+2,-4,r+2,base+5);
        }
        p.fill(0,28,-4,0,30,-4,BRASS);
        p.set(0,31,-4,OCHRE_FROGLIGHT);
        p.set(0,32,-4,"lightning_rod[facing=up]");
        spiral(p,-4);
    }

    private static void torii(Plot p, int z, int half, int y) {
        for (int side : SIDES) {
            int x=side*half;
            p.fill(x,1,z,x,y,z,RED);
            p.set(x,1,z,POLISHED_BLACKSTONE);
            p.set(x,y-1,z,BRASS);
            p.set(side*(half+2),y+1,z,INK);
        }
        p.fill(-half-1,y-2,z,half+1,y-2,z,RED);
        p.fill(-half-2,y-1,z,half+2,y-1,z,RED);
        p.fill(-half-2,y,z,half+2,y,z,INK);
        p.set(0,y-2,z,BRASS);
        for (int x : new int[]{-2,2}) pendant(p,x,z,y-2,1);
    }

    private static void shrine(Plot p) {
        p.fill(-10,0,-11,10,0,3,SPRUCE_PLANKS);
        p.fill(-9,1,-10,9,12,3,AIR);
        ring(p,8,-4,6,1,6,BIRCH_PLANKS);
        ring(p,8,-4,6,1,1,RED);
        ring(p,8,-4,6,2,4,WHITE_STAINED_GLASS);
        ring(p,8,-4,6,3,3,STRIPPED_SPRUCE_WOOD);
        ring(p,9,-4,7,6,6,DARK_OAK_PLANKS);
        for (int side : SIDES) {
            for (int z=-10; z<=2; z+=2) {
                p.fill(8*side,1,z,8*side,6,z,z%4==0 ? RED : DARK_OAK_PLANKS);
                if (z%4==0) {
                    p.fill(9*side,1,z,9*side,6,z,RED);
                    p.set(9*side,5,z,BRASS);
                }
            }
            for (int x=2; x<=8; x+=2) {
                p.fill(x*side,1,2,x*side,6,2,RED);
                p.fill(x*side,1,-10,x*side,6,-10,RED);
                p.set(x*side,5,2,BRASS);
            }
            p.fill(side*5,1,-8,side*5,6,-8,RED);
            p.fill(side*5,1,-4,side*5,6,-4,RED);
            p.fill(side*5,1,0,side*5,6,0,RED);
            p.fill(side*5,6,-10,side*5,6,2,DARK_OAK_PLANKS);
            for (int z : new int[]{-6,-2}) pendant(p,side*5,z,6,2);
            garden(p,10*side,8,true);
            for (int z : new int[]{5,9,12}) {
                p.set(6*side,1,z,STONE_BRICKS);
                p.set(6*side,2,z,STONE_BRICK_WALL);
                p.set(6*side,3,z,OCHRE_FROGLIGHT);
                p.set(6*side,4,z,STONE_BRICK_SLAB);
            }
            p.fill(3*side,1,-7,3*side,2,-7,DARK_OAK_PLANKS);
            p.set(3*side,3,-7,"white_candle[lit=true,candles=3]");
        }
        p.fill(-1,1,2,1,4,2,AIR);
        // Timber gables, a white-paper frieze and crossed ridge ends.
        for (int x=-11; x<=11; x++) {
            int y=16-Math.min(9,Math.abs(x));
            if (Math.abs(x)<=8) {
                for (int z : new int[]{-10,2}) {
                    p.fill(x,7,z,x,y-1,z,x%3==0 ? RED : WHITE_TERRACOTTA);
                    p.set(x,y-1,z,DARK_OAK_PLANKS);
                }
            }
            p.fill(x,y-1,-13,x,y-1,4,DARK_OAK_PLANKS);
            for (int z=-13; z<=4; z++) {
                if (x==0 || Math.abs(x)>=10) p.set(x,y,z,INK);
                else p.set(x,y,z,"deepslate_tile_stairs[facing="+(x<0?"east":"west")+"]");
            }
        }
        for (int z : new int[]{-11,-6,-1,3}) {
            p.fill(-1,17,z,1,17,z,STRIPPED_SPRUCE_WOOD);
            if (z==-11 || z==3) for (int side : SIDES) {
                p.set(2*side,18,z,RED);
                p.set(3*side,19,z,BRASS);
            }
        }
        p.fill(-4,1,-9,4,1,-7,DARK_OAK_PLANKS);
        p.fill(-2,2,-9,2,5,-9,RED);
        p.fill(-1,3,-8,1,4,-8,BRASS);
        p.set(0,4,-8,OCHRE_FROGLIGHT);
        p.fill(-3,2,-7,3,2,-7,STRIPPED_SPRUCE_WOOD);
        p.fill(-3,5,3,3,5,3,STRIPPED_BAMBOO_BLOCK);
        for (int x : new int[]{-2,0,2}) p.set(x,4,3,WHITE_WOOL);
        torii(p,6,3,7);
        torii(p,11,5,10);
        p.sign(-5,3,12,"south","山灯神社","春来风过","樱下留灯","请由此入");
    }

    private static void belfry(Plot p) {
        p.fill(-9,0,-11,9,0,5,STONE_BRICKS);
        p.fill(-8,1,-10,8,11,4,AIR);
        ring(p,8,-3,7,1,9,STONE_BRICKS);
        ring(p,8,-3,7,1,1,POLISHED_TUFF);
        ring(p,8,-3,7,9,9,CHISELED_STONE_BRICKS);
        p.fill(-1,0,-9,1,0,4,RED_TERRACOTTA);
        for (int side : SIDES) {
            int x=8*side;
            for (int z=-9; z<=3; z+=4) {
                for (int k=0; k<=2; k++) {
                    p.fill(x+k*side,1,z,x+k*side,9-2*k,z,k==0 ? CHISELED_TUFF_BRICKS : TUFF_BRICKS);
                    p.set(x+k*side,10-2*k,z,STONE_BRICK_SLAB);
                }
                if (z==3) continue;
                p.fill(x,3,z+1,x,6,z+3,LIGHT_BLUE_STAINED_GLASS);
                p.fill(x,3,z+2,x,7,z+2,YELLOW_STAINED_GLASS);
                p.set(x,7,z+2,SEA_LANTERN);
                p.set(x,8,z+2,CHISELED_STONE_BRICKS);
            }
            for (int z : new int[]{-8,-4,0,4}) {
                p.fill(5*side,1,z,5*side,10,z,POLISHED_ANDESITE);
                p.set(5*side,1,z,CHISELED_STONE_BRICKS);
                p.set(5*side,8,z,BRASS);
                for (int i=1; i<=4; i++) p.set((5-i)*side,10+i,z,TUFF_BRICKS);
                p.set(0,14,z,OCHRE_FROGLIGHT);
            }
            for (int z : new int[]{-4,-1,2})
                for (int k=2; k<=4; k++) p.set(side*k,1,z,"dark_oak_stairs[facing=south]");
            p.set(side*3,1,-8,CHISELED_TUFF_BRICKS);
            p.set(side*3,2,-8,"white_candle[candles=4,lit=true]");
            for (int z : new int[]{7,11}) {
                p.fill(8*side,1,z,8*side,3,z,STONE_BRICKS);
                p.set(8*side,4,z,LANTERN);
            }
            p.fill(side*8,1,-10,side*8,13,-10,TUFF_BRICKS);
            p.set(side*8,14,-10,STONE_BRICK_WALL);
        }
        for (int x=-10; x<=10; x++) {
            int top=19-Math.abs(x);
            if (Math.abs(x)<=8) {
                for (int z : new int[]{-10,4}) p.fill(x,10,z,x,top-1,z,STONE_BRICKS);
            }
            p.fill(x,top-1,-12,x,top-1,5,DEEPSLATE_BRICKS);
            for (int z=-12; z<=5; z++) {
                if (x==0) p.set(x,top,z,INK);
                else p.set(x,top,z,"deepslate_brick_stairs[facing="+(x<0?"east":"west")+"]");
            }
        }
        for (int dx=-4; dx<=4; dx++) for (int dy=-4; dy<=4; dy++) {
            int r=dx*dx+dy*dy;
            if (r>16) continue;
            Material color = r>=13 ? POLISHED_TUFF : r==0 ? OCHRE_FROGLIGHT
                : dx==0 || dy==0 ? YELLOW_STAINED_GLASS : dx*dy>0 ? BLUE_STAINED_GLASS : RED_STAINED_GLASS;
            p.set(dx,9+dy,-10,color);
        }
        p.fill(-1,1,-9,1,1,-8,DARK_OAK_PLANKS);
        p.set(0,2,-8,"lectern[facing=south]");
        pendant(p,0,-4,14,5);
        // Through-passage under a clock, with an accessible open bell gallery above it.
        ring(p,4,6,4,1,16,TUFF_BRICKS);
        ring(p,5,6,5,15,15,STONE_BRICKS);
        p.fill(-3,1,3,3,15,9,AIR);
        p.fill(-1,1,2,1,6,10,AIR);
        for (int x=-3; x<=3; x++) for (int dy=-3; dy<=3; dy++) {
            int r=x*x+dy*dy;
            if (r>10) continue;
            Material face=r>=8 ? BRASS : SMOOTH_QUARTZ;
            if (x==0 && dy>=0 || x>0 && dy==0) face=POLISHED_BLACKSTONE;
            p.set(x,11+dy,11,face);
        }
        for (int side : SIDES) {
            p.fill(side*2,1,10,side*2,5,10,CHISELED_STONE_BRICKS);
            p.set(side*2,6,10,OCHRE_FROGLIGHT);
            for (int sign : SIDES) {
                p.fill(side*4,1,6+sign*4,side*4,21,6+sign*4,POLISHED_ANDESITE);
                p.set(side*4,22,6+sign*4,STONE_BRICK_WALL);
                p.set(side*4,23,6+sign*4,LANTERN);
            }
        }
        p.fill(-4,16,2,4,16,10,DARK_OAK_PLANKS);
        ring(p,4,6,4,17,17,STONE_BRICK_WALL);
        p.fill(-4,21,2,4,21,10,STRIPPED_DARK_OAK_WOOD);
        p.set(0,20,6,"bell[attachment=ceiling,facing=south]");
        for (int i=0; i<6; i++) {
            int r=5-i;
            p.fill(-r,22+i,6-r,r,22+i,6+r,i%2==0 ? JADE : WAXED_OXIDIZED_CUT_COPPER);
        }
        p.fill(0,28,6,0,30,6,POLISHED_BLACKSTONE_WALL);
        p.set(0,31,6,BRASS);
        p.set(0,32,6,"lightning_rod[facing=up]");
        p.sign(-2,2,11,"south","暮钟堂","北窗照归路","东阶通钟阁","黄昏听钟");
        spiral(p,6);
    }
}
