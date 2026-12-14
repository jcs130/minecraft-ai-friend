package city.qideng.frontier;

import java.util.*;
import java.util.concurrent.ConcurrentHashMap;
import net.kyori.adventure.text.Component;
import org.bukkit.*;
import org.bukkit.block.*;
import org.bukkit.block.data.BlockData;
import org.bukkit.block.sign.Side;
import org.bukkit.block.structure.Mirror;
import org.bukkit.generator.LimitedRegion;
import static org.bukkit.Material.*;

/** Write only the piece of a blueprint owned by the generating chunk. No World access. */
final class Plot {
    private static final Map<String,BlockData> STATES = new ConcurrentHashMap<>();
    private final LimitedRegion region;
    private final Site site;
    private final int x0, z0;
    private final long salt;

    Plot(LimitedRegion r, Site s, int chunkX, int chunkZ, long salt) {
        this.region=r; this.site=s; this.salt=salt;
        x0=chunkX*16; z0=chunkZ*16;
    }

    private boolean owns(int x, int z) {
        return site.wx(x)>=x0 && site.wx(x)<x0+16 && site.wz(z)>=z0 && site.wz(z)<z0+16;
    }

    void set(int x,int y,int z, Material m) {
        if (owns(x,z)) region.setType(site.wx(x),site.y()+y,site.wz(z),m);
    }

    static BlockData state(String key) {
        return STATES.computeIfAbsent(key, k -> Bukkit.createBlockData("minecraft:" + k)).clone();
    }

    void set(int x,int y,int z,String key) {
        if (!owns(x,z)) return;
        var data = state(key);
        if (site.mirrored()) data.mirror(Mirror.LEFT_RIGHT);
        region.setBlockData(site.wx(x),site.y()+y,site.wz(z),data);
    }

    void fill(int a,int b,int c,int d,int e,int f,Material material) {
        int left=Math.max(a,x0-site.x()), right=Math.min(d,x0+15-site.x());
        int near=Math.max(c,site.mirrored()?site.z()-z0-15:z0-site.z());
        int far=Math.min(f,site.mirrored()?site.z()-z0:z0+15-site.z());
        for (int x=left;x<=right;x++) for (int z=near;z<=far;z++)
            for (int y=b;y<=e;y++) set(x,y,z,material);
    }

    void sign(int x,int y,int z,String facing,String... lines) {
        if (!owns(x,z)) return;
        set(x,y,z,"spruce_wall_sign[facing="+facing+"]");
        int a=site.wx(x), b=site.y()+y, c=site.wz(z);
        var sign = (Sign) region.getBlockState(a,b,c);
        var face = sign.getSide(Side.FRONT);
        face.setGlowingText(true);
        face.setColor(DyeColor.YELLOW);
        for (int i=0; i<Math.min(lines.length,4); i++) face.line(i,Component.text(lines[i]));
        sign.setWaxed(true);
        region.setBlockState(a,b,c,sign);
    }

    void loot(int x,int y,int z,String table) {
        if (!owns(x,z)) return;
        set(x,y,z,"barrel[facing=up]");
        int a=site.wx(x), b=site.y()+y, c=site.wz(z);
        Barrel barrel=(Barrel)region.getBlockState(a,b,c);
        barrel.setLootTable(Objects.requireNonNull(Bukkit.getLootTable(NamespacedKey.minecraft(table))),
            Layout.hash(salt+b,a,c));
        region.setBlockState(a,b,c,barrel);
    }

    void build() {
        switch(site.kind()) {
            case MARKET -> market();
            case TOWER -> tower();
            case HOME -> Homes.build(this,site.style(),site.job());
            case VAULT -> Vaults.build(this,site.style());
            case INN -> Inns.build(this,site.style());
            case HALL -> Halls.build(this,site.style());
        }
    }

    private void market() {
        Material cloth = List.of(RED_WOOL,CYAN_WOOL,BLUE_WOOL).get(site.style());
        Material wood = List.of(DARK_OAK_LOG,STRIPPED_SPRUCE_LOG,STRIPPED_OAK_LOG).get(site.style());
        fill(-7,0,-7,7,0,7,STONE_BRICKS);
        fill(-6,0,-6,6,0,6,ANDESITE);
        fill(-1,0,-7,1,0,7,POLISHED_ANDESITE);
        for (int side : new int[]{-1,1}) {
            int x=5*side;
            for (int a : new int[]{-2,2}) for (int b : new int[]{-4,4}) fill(x+a,1,b,x+a,4,b,wood);
            for (int dz=-5; dz<=5; dz++) {
                Material stripe=dz%2==0?cloth:WHITE_WOOL;
                for (int dx=-2;dx<=2;dx++) set(x+dx,5-Math.abs(dx)/2,dz,stripe);
            }
            for (int i=-3;i<=3;i++)
                set(x-side,1,i,i==0?CRAFTING_TABLE:SPRUCE_PLANKS);
            set(x-side,2,-2,side>0?MELON:PUMPKIN);
            set(x-side,2,2,side>0?FLOWER_POT:CAKE);
            for (int i : new int[]{-3,3}) set(x,4,i,"lantern[hanging=true]");
        }
        fill(-3,1,-6,-3,4,-6,wood);
        set(-3,5,-6,LANTERN);
        sign(-3,3,-5,"south",site.title(),"北 · 古道遗迹","南 · 工坊街","/trail");
        set(3,1,6,STONE_BRICKS);
        set(3,2,6,"bell[attachment=floor,facing=west]");
    }

    private void tower() {
        fill(-6,0,-6,6,0,6,COBBLESTONE);
        fill(-3,1,-3,3,10,3,STONE_BRICKS);
        fill(-2,1,-2,2,10,2,AIR);
        fill(-1,1,2,1,3,3,AIR);
        for (int i : new int[]{-3,3}) for (int j : new int[]{-3,3}) {
            fill(i,1,j,i,12,j,MOSSY_STONE_BRICKS);
            set(i,13,j,STONE_BRICK_WALL);
        }
        fill(-4,10,-4,4,10,4,DEEPSLATE_TILES);
        fill(-3,11,-3,3,11,3,SPRUCE_PLANKS);
        for (int y=1;y<=11;y++) set(0,y,-2,"ladder[facing=south]");
        for(int k=-4;k<=4;k+=2) {
            set(-4,11,k,STONE_BRICKS); set(4,11,k,STONE_BRICKS);
            set(k,11,-4,STONE_BRICKS); set(k,11,4,STONE_BRICKS);
        }
        fill(-1,12,-1,1,12,1,COBBLESTONE);
        set(0,13,0,SOUL_CAMPFIRE);
        sign(-2,3,4,"south","断烽台","暮色之后","留意路旁的灯");
    }
}
