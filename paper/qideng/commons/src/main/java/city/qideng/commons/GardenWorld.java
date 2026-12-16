package city.qideng.commons;

import io.papermc.paper.math.Position;
import java.io.IOException;
import java.nio.file.*;
import java.util.*;
import org.bukkit.*;
import org.bukkit.block.Biome;
import org.bukkit.entity.SpawnCategory;
import org.bukkit.generator.*;

import static city.qideng.commons.Parcel.*;

/** One ordinary overworld dimension, independent from the main valley, its border and saves. */
final class GardenWorld extends ChunkGenerator {
    static final NamespacedKey KEY=new NamespacedKey("qideng","homestead");
    static final String NAME="qideng_homestead";
    private final Map<Style,Courtyard> plans=new EnumMap<>(Style.class);
    private GardenWorld() {
        for(var style:Style.values()) plans.put(style,new Courtyard(style));
    }
    record Estate(World world,Path registry,boolean fresh,String identity) {}

    static Estate open(Commons plugin) throws IOException {
        var master=plugin.world;
        Path root=master.getWorldPath().toAbsolutePath().normalize();
        if(!Bukkit.isPrimaryThread() || master!=Bukkit.getWorld(NamespacedKey.minecraft("overworld"))
            || !root.endsWith(Path.of("dimensions","minecraft","overworld"))) throw new IOException("main world");
        Path folder=root.getParent().getParent().resolve("qideng/homestead");
        Path marker=folder.resolve("qideng-home.v1");
        Path storage=plugin.getDataFolder().toPath();
        Files.createDirectories(storage);
        var db=storage.resolve("homesteads.sqlite");
        boolean fresh=Files.notExists(folder,LinkOption.NOFOLLOW_LINKS);
        if(Files.isSymbolicLink(folder.getParent()) || Files.isSymbolicLink(folder) || Files.isSymbolicLink(storage)
            || !Files.notExists(Bukkit.getWorldContainer().toPath().resolve(NAME),LinkOption.NOFOLLOW_LINKS)
            || Bukkit.getWorld(KEY)!=null || Bukkit.getWorld(NAME)!=null)
            throw new IOException("ambiguous homestead");
        for(String suffix:List.of("","-wal","-shm","-journal")) {
            Path file=db.resolveSibling(db.getFileName()+suffix);
            if(Files.isSymbolicLink(file) || fresh && !Files.notExists(file,LinkOption.NOFOLLOW_LINKS))
                throw new IOException("registry without matching world");
        }
        String prefix=KEY+" grid/1 "+master.getUID()+" ";
        if(!fresh && (!Files.isRegularFile(marker,LinkOption.NOFOLLOW_LINKS)
                || Files.size(marker)!=prefix.length()+36 || !Files.readString(marker).startsWith(prefix)
                || !Files.isRegularFile(folder.resolve("data/minecraft/world_gen_settings.dat"))
                || !Files.isRegularFile(db,LinkOption.NOFOLLOW_LINKS) || Files.size(db)<4096))
            throw new IOException("incomplete homestead, refusing to regenerate or release plots");
        var generator=new GardenWorld();
        World world=WorldCreator.ofKey(KEY).environment(World.Environment.NORMAL)
                .generator(generator).generateStructures(false).bonusChest(false).seed(2603321L)
                .forcedSpawnPosition(Position.block(OFFSET+PITCH,65,OFFSET-PITCH+DOOR),180,0).createWorld();
        if(world==null || world==master || world.getGenerator()!=generator || !KEY.equals(world.getKey())
                || !world.getName().equals(NAME) || !folder.equals(world.getWorldPath().toAbsolutePath().normalize()))
            throw new IOException("homestead identity");
        String identity=prefix+world.getUID();
        if(!fresh && !Files.readString(marker).equals(identity)) throw new IOException("changed homestead UID");
        for(var c:SpawnCategory.values()) if(c!=SpawnCategory.MISC) world.setSpawnLimit(c,0);
        for(var rule:List.of(GameRules.SPAWN_MOBS,GameRules.MOB_GRIEFING,GameRules.RAIDS,
                GameRules.PROJECTILES_CAN_BREAK_BLOCKS,GameRules.ADVANCE_WEATHER,GameRules.TNT_EXPLODES,
                GameRules.LOCATOR_BAR,GameRules.PVP)) {
            if(!world.setGameRule(rule,false)) throw new IOException("homestead rule "+rule);
        }
        world.setGameRule(GameRules.RESPAWN_RADIUS,0);
        world.setStorm(false);world.setThundering(false);
        world.getWorldBorder().setCenter(OFFSET,OFFSET);
        world.getWorldBorder().setSize(SIDE*PITCH);
        var target=gate(world,Parcel.tour(Style.SAKURA));
        if(!world.setSpawnLocation(target) || !safe(target)) throw new IOException("unsafe homestead entry");
        if(fresh) Files.writeString(marker,identity,StandardOpenOption.CREATE_NEW);
        return new Estate(world,db,fresh,identity);
    }
    static Location gate(World w,Parcel site) { return new Location(w,site.x()+.5,65,site.z()+DOOR+.5,180,6); }
    static boolean safe(Location spot) {
        var feet=spot.getBlock();
        return feet.isEmpty() && feet.getRelative(0,1,0).isEmpty()
                && feet.getRelative(0,-1,0).getType()==Material.SPRUCE_PLANKS;
    }
    @Override public void generateNoise(WorldInfo info,Random random,int cx,int cz,ChunkData chunk) {
        if(!KEY.equals(info.getKey()) || chunk.getMinHeight()>=MIN || chunk.getMaxHeight()<84)
            throw new IllegalStateException("unexpected plot world");
        chunk.setRegion(0,MIN-1,0,16,MIN,16,Material.BEDROCK);
        chunk.setRegion(0,MIN,0,16,61,16,Material.STONE);
        chunk.setRegion(0,61,0,16,64,16,Material.DIRT);
        chunk.setRegion(0,64,0,16,65,16,Material.GRASS_BLOCK);
        for(int x=0;x<16;x++) for(int z=0;z<16;z++) {
            int bx=cx*16+x,bz=cz*16+z;
            var plan=plans.get(style(sector(bx,bz)));
            var column=plan.column(relative(bx),relative(bz));
            for(int i=0;i<column.length;i++) if(column[i]!=null) chunk.setBlock(x,i+Courtyard.BASE,z,column[i]);
        }
    }
    @Override public BiomeProvider getDefaultBiomeProvider(WorldInfo info) {
        return new BiomeProvider() {
            public Biome getBiome(WorldInfo w,int x,int y,int z) { return Biome.PLAINS; }
            public List<Biome> getBiomes(WorldInfo w) { return List.of(Biome.PLAINS); }
        };
    }
    @Override public boolean shouldGenerateNoise() { return false; }
    @Override public boolean shouldGenerateSurface() { return false; }
    @Override public boolean shouldGenerateCaves() { return false; }
    @Override public boolean shouldGenerateDecorations() { return false; }
    @Override public boolean shouldGenerateStructures() { return false; }
    @Override public boolean shouldGenerateMobs() { return false; }
    @Override public Location getFixedSpawnLocation(World world,Random random) {
        return gate(world,Parcel.tour(Style.SAKURA));
    }
}
