package city.qideng.frontier;

import java.util.Random;
import org.bukkit.*;
import org.bukkit.generator.*;
import static org.bukkit.Material.*;
import static city.qideng.frontier.Layout.*;

/** Roads, a terraced river valley and lots. The surrounding hills blend into the datapack terrain. */
final class Valley extends BlockPopulator {
    private final long seed;

    Valley(long seed) { this.seed=seed; }

    @Override public void populate(WorldInfo world, Random unused, int cx, int cz, LimitedRegion r) {
        Layout l=Layout.of(seed,cx*16,cz*16);
        int a=cx*16-l.ox, b=cz*16-l.oz;
        if (a>206 || a+15< -206 || b>120 || b+15< -222) return;
        for (int x=a;x<a+16;x++) for(int z=b;z<b+16;z++) column(l,r,x,z);
        grove(l,r,a,b);
        for (Site s:l.sites) {
            int reach=s.radius();
            if (s.x()+reach<cx*16 || s.x()-reach>cx*16+15 ||
                s.z()+reach<cz*16 || s.z()-reach>cz*16+15) continue;
            new Plot(r,s,cx,cz,l.salt).build();
        }
    }

    private static void grove(Layout l, LimitedRegion r, int a,int b) {
        for(int i=0;i<4;i++) {
            long key=hash(l.salt+i+1,a,b);
            if ((key&3)==0) continue;
            int x=a+3+(i%2)*7+(int)(key>>2 & 2);
            int z=b+3+(i/2)*7+(int)(key>>5 & 2);
            if (road(x,z)<7 || Math.abs(x-river(z))<13 || apron(x,z)<.8) continue;
            boolean vacant=true;
            for (Site s:l.sites) if(Math.max(Math.abs(s.x()-l.ox-x),Math.abs(s.z()-l.oz-z))<s.radius()+4)
                vacant=false;
            if(!vacant) continue;
            int X=l.ox+x, Z=l.oz+z;
            int y=r.getHighestBlockYAt(X,Z,HeightMap.OCEAN_FLOOR);
            if(r.getType(X,y,Z)!=GRASS_BLOCK) continue;
            boolean fir=z< -60 || (x< -65 && (key&8)==0);
            boolean blossom=!fir && x< -45;
            int h=fir ? 8+(int)(key&3) : 5+(int)(key&1);
            var leaves=Plot.state((fir?"spruce":blossom?"cherry":x>50?"oak":"azalea")+"_leaves[persistent=true]");
            for(int j=0;j<=(fir?5:3);j++) {
                int size=fir ? (j+1)/2 : j==0?1:2;
                for(int u=-size;u<=size;u++) for(int v=-size;v<=size;v++) {
                    if(u*u+v*v>size*size+1 || !r.getType(X+u,y+h+1-j,Z+v).isAir()) continue;
                    r.setBlockData(X+u,y+h+1-j,Z+v,leaves);
                }
            }
            for(int j=1;j<=h;j++) r.setType(X,y+j,Z,fir?SPRUCE_LOG:blossom?CHERRY_LOG:OAK_LOG);
        }
    }

    private static double apron(int x,int z) {
        return 1-smooth(Math.max((Math.abs(x)-150)/56.,Math.max((z-65)/55.,(-z-165)/57.)));
    }

    private static int pad(int x,int z) {
        for (int t:SITES) {
            int u=Math.abs(x-t);
            if (u>24) continue;
            if(z>=-26 && z<=53) return grade(t,0);
            if(u<=15 && z>=-69 && z<=-41) return grade(t,-55);
            if(u<=21 && z>=-157 && z<=-119) return grade(t,-134);
        }
        if(Math.abs(Math.abs(x)-75)<=7 && Math.abs(z+77)<=7) return grade(x>0?75:-75,-77);
        return -1;
    }

    private static int range(int a,int b,int x) { return Math.clamp(x,a,b); }

    private static void column(Layout l,LimitedRegion r,int x,int z) {
        double weight = apron(x,z);
        if(weight<=0) return;
        int wx=l.ox+x,wz=l.oz+z;
        int old=r.getHighestBlockYAt(wx,wz,HeightMap.WORLD_SURFACE);
        int ground=r.getHighestBlockYAt(wx,wz,HeightMap.OCEAN_FLOOR);
        // Remove only the upper tree/plant cap when computing the terrain transition.
        for(int i=0;i<38 && ground>48;i++) {
            Material m=r.getType(wx,ground,wz);
            if(m.isSolid() && !Tag.LEAVES.isTagged(m) && !Tag.LOGS.isTagged(m)) break;
            ground--;
        }
        int d=road(x,z), g=grade(x,z), plot=pad(x,z);
        long key=hash(l.salt,x,z);
        int phase=(int)(l.salt&255);
        double hills=4.5*Math.sin((x+phase)/11.)*Math.sin(z/9.)+2.3*Math.cos((z+x)/5.)
                + 12*smooth((-z-145)/34.) + 5*Math.cos((z-phase)/18.);
        int height=plot>=0?plot:g+(int)Math.round(hills*smooth((d-3)/14.));
        int bank=Math.abs(x-river(z));
        boolean river=bank<=6 && weight>.999;
        boolean bridge=bank<=7 && d<=3 && (z>=-9 && z<=10 || z>=-123 && z<=-101);
        if (river || bridge) height=58+Math.min(4,bank/2);
        else if (bank<11 && plot<0 && d>3)
            height=(int)Math.round(62+(height-62)*smooth((bank-6)/5.));
        int y = range(48,285,(int)Math.round(ground*(1-weight)+height*weight));
        boolean water = y<62 && (river || ground<63 || bank<11);
        int surface=water?62:y;
        if(weight<.04 && Math.abs(y-ground)<2) return;
        for(int v=surface+1;v<=old;v++) {
            if(!r.getType(wx,v,wz).isAir()) r.setType(wx,v,wz,AIR);
        }
        int depth=plot>=0 && z< -110 ? 32 : 5;
        int bottom=Math.min(y-depth, Math.max(ground-3, y-160));
        for(int h=bottom;h<y-2;h++)
            if(h>=ground-2 || !r.getType(wx,h,wz).isSolid()) r.setType(wx,h,wz,STONE);
        boolean rock=bank<10 && plot<0 && d>3 || z< -157 && hills>10;
        Material top=water ? ((key&3)==0?CLAY:GRAVEL)
            :rock ? ((key&3)==0?MOSSY_COBBLESTONE:ANDESITE)
            :z< -163 && y>100 ? SNOW_BLOCK : GRASS_BLOCK;
        r.setType(wx,y-2,wz, rock?TUFF:DIRT);
        r.setType(wx,y-1,wz, water?GRAVEL:rock?STONE:DIRT);
        r.setType(wx,y,wz,top);
        for(int h=y+1;h<=surface;h++) r.setType(wx,h,wz,WATER);

        if (bridge) {
            r.setType(wx,g,wz,Math.abs(z-bend(x))==3 || Math.abs(z+112+bend(x))==3
                ? DARK_OAK_LOG:SPRUCE_PLANKS);
            if (d==3) {
                r.setType(wx,g+1,wz,SPRUCE_FENCE);
                if(Math.floorMod(x,5)==0) {
                    for(int v=y+1;v<=g+1;v++) r.setType(wx,v,wz,STRIPPED_SPRUCE_LOG);
                    r.setType(wx,g+2,wz,LANTERN);
                }
            }
            return;
        }
        if(d<=2 && !water) {
            Material paving;
            if(d==2) paving=(key&3)==0?MOSSY_STONE_BRICKS:STONE_BRICKS;
            else if(z< -30) paving=(key&3)==0?GRAVEL:COBBLESTONE;
            else if(x< -55) paving=(key&7)==0?TUFF_BRICKS:COARSE_DIRT;
            else if(x>55) paving=(key&7)==0?BRICKS:ANDESITE;
            else paving=(key&7)==0?POLISHED_ANDESITE:STONE;
            r.setType(wx,y,wz,paving);
            if(d==2 && (key&31)==0) r.setType(wx,y,wz,OCHRE_FROGLIGHT);
            return;
        }
        if(d==3 && !water && ((x%16==0 && (Math.abs(z-bend(x))==3 || Math.abs(z+112+bend(x))==3))
                || (z%21==0 && z<=-12 && z>=-100 && Math.abs(x)>43 && Math.abs(x)<65))) {
            r.setType(wx,y+1,wz,COBBLESTONE_WALL);
            r.setType(wx,y+2,wz,SPRUCE_FENCE);
            r.setType(wx,y+3,wz,LANTERN);
        } else if (plot<0 && d>=5 && !water && !rock && weight>.6 && top==GRASS_BLOCK) {
            if ((key & 7)==0) r.setType(wx,y+1,wz,SHORT_GRASS);
            else if((key & 31)==1) r.setType(wx,y+1,wz,x<0?LILY_OF_THE_VALLEY:CORNFLOWER);
            else if ((key & 127)==3) r.setType(wx,y+1,wz,MOSSY_COBBLESTONE);
        }
    }
}
