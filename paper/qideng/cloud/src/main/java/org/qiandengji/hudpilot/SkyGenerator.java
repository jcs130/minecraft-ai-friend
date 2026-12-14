package org.qiandengji.hudpilot;

import io.papermc.paper.math.Position;
import io.papermc.paper.registry.RegistryAccess;
import io.papermc.paper.registry.RegistryKey;
import java.io.*;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.Path;
import java.nio.file.StandardOpenOption;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.*;
import java.util.zip.GZIPInputStream;
import net.kyori.adventure.text.serializer.gson.GsonComponentSerializer;
import org.bukkit.*;
import org.bukkit.block.Banner;
import org.bukkit.block.BlockFace;
import org.bukkit.block.Sign;
import org.bukkit.block.banner.Pattern;
import org.bukkit.block.data.BlockData;
import org.bukkit.block.sign.Side;
import org.bukkit.entity.Painting;
import org.bukkit.entity.SpawnCategory;
import org.bukkit.generator.ChunkGenerator;
import org.bukkit.generator.WorldInfo;
import org.bukkit.plugin.java.JavaPlugin;

/** The pinned Sponge v3 export is in absolute block coordinates, with the plaza floor at Y=96. */
final class SkyGenerator extends ChunkGenerator {
    private static final String RESOURCE = "qiandeng-v3.schem";
    private static final String SHA = "44dd2468b161e8e0029c5b6a86fbf5174259f21b61932966518a89e8533d1be7";
    private static final String NAME = "qideng_sky";
    private static final NamespacedKey KEY = new NamespacedKey("qideng", "sky");
    private static final int X = -84, Y = 42, Z = -88, WIDTH = 164, HEIGHT = 133, LENGTH = 199;
    private final BlockData[] palette;
    private final short[] cells;

    private SkyGenerator(Plan plan) {
        cells = plan.cells();
        palette = Arrays.stream(plan.palette()).map(Bukkit::createBlockData).toArray(BlockData[]::new);
    }

    static World open(JavaPlugin plugin) throws IOException {
        if (!Bukkit.isPrimaryThread()) throw new IOException("Sky world must be opened on the main thread");
        World primary = Bukkit.getWorld(NamespacedKey.minecraft("overworld"));
        if (primary == null) throw new IOException("Start sky after the primary world has loaded");
        Path base = primary.getWorldPath().toAbsolutePath().normalize();
        if (!base.endsWith(Path.of("dimensions", "minecraft", "overworld")))
            throw new IOException("Unexpected primary dimension layout");
        Path directory = base.getParent().getParent().resolve("qideng/sky");
        Path marker = directory.resolve("qideng-sky.instance");
        boolean fresh = Files.notExists(directory, LinkOption.NOFOLLOW_LINKS);
        // Paper can migrate legacy folders by name. Never adopt an unrelated world or empty directory.
        if (Files.isSymbolicLink(directory.getParent()) || Files.isSymbolicLink(directory)
                || Files.exists(Bukkit.getWorldContainer().toPath().resolve(NAME), LinkOption.NOFOLLOW_LINKS))
            throw new IOException("Ambiguous sky dimension path");
        World sky = Bukkit.getWorld(KEY);
        if (sky != Bukkit.getWorld(NAME) || (sky != null && (fresh || !(sky.getGenerator() instanceof SkyGenerator))))
            throw new IOException("Sky dimension key or name already in use");
        String prefix = KEY + " " + SHA + " ";
        if (!fresh && (!Files.isRegularFile(marker, LinkOption.NOFOLLOW_LINKS)
                || Files.size(marker) != prefix.length() + 36 || !Files.readString(marker).startsWith(prefix)
                || (sky == null && !Files.isRegularFile(directory.resolve("data/minecraft/world_gen_settings.dat")))))
            throw new IOException("Unrecognized or incomplete sky dimension, refusing to regenerate");
        Plan plan = null;
        if (sky == null) {
            try (InputStream input = plugin.getResource(RESOURCE)) {
                plan = read(input);
            }
            SkyGenerator generator = new SkyGenerator(plan);
            // On Paper 26.3 ofNameAndKey would infer minecraft:qideng_sky and reject our custom key.
            sky = WorldCreator.ofKey(KEY).environment(World.Environment.NORMAL)
                    .generator(generator).generateStructures(false).bonusChest(false).seed(2603277L)
                    .forcedSpawnPosition(Position.block(0, 97, 10), 180, 0).createWorld();
            if (sky == null || sky.getGenerator() != generator) throw new IOException("Sky generator rejected");
        }
        if (sky == primary || !sky.getKey().equals(KEY) || !sky.getName().equals(NAME)
                || sky.getEnvironment() != World.Environment.NORMAL
                || !sky.getWorldPath().toAbsolutePath().normalize().equals(directory))
            throw new IOException("Wrong sky dimension identity");
        String identity = prefix + sky.getUID();
        if (!fresh && !Files.readString(marker).equals(identity)) throw new IOException("Sky world UUID mismatch");
        for (SpawnCategory c : SpawnCategory.values()) if (c != SpawnCategory.MISC) sky.setSpawnLimit(c, 0);
        checkLanding(sky, 10, Material.CRACKED_STONE_BRICKS);
        checkLanding(sky, 104, Material.SMOOTH_QUARTZ);
        if (!sky.setSpawnLocation(new Location(sky, .5, 97, 10.5, 180, 0)))
            throw new IOException("Cannot set sky plaza spawn");
        if (fresh) {
            if (plan == null) throw new IOException("Loaded sky dimension has no matching save");
            decorate(sky, plan);
            Files.writeString(marker, identity, StandardOpenOption.CREATE_NEW);
        }
        return sky;
    }

    private static void checkLanding(World world, int z, Material floor) throws IOException {
        if (world.getBlockAt(0, 96, z).getType() != floor || !world.getBlockAt(0, 97, z).isEmpty()
                || !world.getBlockAt(0, 98, z).isEmpty())
            throw new IOException("Unsafe sky arrival at 0,97," + z);
    }

    // Generation workers only read the validated arrays. No live world or neighbour access here.
    @Override public void generateNoise(WorldInfo info, Random random, int cx, int cz, ChunkData chunk) {
        if (!KEY.equals(info.getKey()) || chunk.getMinHeight() > Y || chunk.getMaxHeight() < Y + HEIGHT)
            throw new IllegalStateException("Unexpected sky world or build height");
        int x0 = cx << 4, z0 = cz << 4;
        int left = Math.max(x0, X), right = Math.min(x0 + 16, X + WIDTH);
        int near = Math.max(z0, Z), far = Math.min(z0 + 16, Z + LENGTH);
        if (left >= right || near >= far) return;
        for (int y = 0; y < HEIGHT; y++) {
            for (int z = near; z < far; z++) {
                int index = (y * LENGTH + z - Z) * WIDTH + left - X;
                for (int x = left; x < right; x++)
                    chunk.setBlock(x - x0, y + Y, z - z0, palette[cells[index++]]);
            }
        }
    }
    @Override public boolean shouldGenerateNoise() { return false; }
    @Override public boolean shouldGenerateSurface() { return false; }
    @Override public boolean shouldGenerateCaves() { return false; }
    @Override public boolean shouldGenerateDecorations() { return false; }
    @Override public boolean shouldGenerateStructures() { return false; }
    @Override public boolean shouldGenerateMobs() { return false; }
    @Override public Location getFixedSpawnLocation(World world, Random random) {
        return new Location(world, .5, 97, 10.5, 180, 0);
    }

    // Only the first creation needs synchronous block-entity data and hanging entities.
    private static void decorate(World world, Plan plan) throws IOException {
        for (TagData entry : plan.tiles()) {
            TagData data = entry.child("Data");
            if (data.isEmpty()) continue;
            int[] pos = (int[]) entry.get("Pos");
            var state = world.getBlockAt(X + pos[0], Y + pos[1], Z + pos[2]).getState();
            if (state instanceof Sign sign && entry.get("Id").equals("minecraft:sign")) {
                sign.setWaxed(data.flag("is_waxed"));
                for (Side side : Side.values()) {
                    TagData text = data.child(side == Side.FRONT ? "front_text" : "back_text");
                    var face = sign.getSide(side);
                    face.setColor(text.color());
                    face.setGlowingText(text.flag("has_glowing_text"));
                    List<?> lines = (List<?>) text.get("messages");
                    for (int i = 0; i < 4; i++)
                        face.line(i, GsonComponentSerializer.gson().deserialize((String) lines.get(i)));
                }
            } else if (state instanceof Banner banner && entry.get("Id").equals("minecraft:banner")) {
                for (TagData p : data.entries("patterns"))
                    banner.addPattern(new Pattern(p.color(), RegistryAccess.registryAccess()
                            .getRegistry(RegistryKey.BANNER_PATTERN).getOrThrow(p.key("pattern"))));
            } else throw new IOException("Unexpected sky tile at " + state.getLocation());
            if (!state.update(false, false)) throw new IOException("Cannot finish sky tile at " + state.getLocation());
        }
        BlockFace[] faces = {BlockFace.SOUTH, BlockFace.WEST, BlockFace.NORTH, BlockFace.EAST};
        for (TagData entry : plan.art()) {
            TagData data = entry.child("Data");
            if (!entry.get("Id").equals("minecraft:painting")) throw new IOException("Unexpected sky entity");
            Location pos = new Location(world, X + (int) data.get("TileX") + .5, Y + (int) data.get("TileY") + .5,
                    Z + (int) data.get("TileZ") + .5);
            BlockFace face = faces[(byte) data.get("facing")];
            Art art = RegistryAccess.registryAccess().getRegistry(RegistryKey.PAINTING_VARIANT).getOrThrow(data.key("variant"));
            Painting painting = world.spawn(pos, Painting.class, false, p -> {
                p.setFacingDirection(face, true);
                p.setArt(art, true);
                p.setInvulnerable(data.flag("Invulnerable"));
            });
            if (!painting.isValid() || !painting.getArt().equals(art) || painting.getFacing() != face)
                throw new IOException("Cannot create sky painting at " + pos);
        }
    }

    record Plan(String[] palette, short[] cells, List<TagData> tiles, List<TagData> art) {}

    static Plan read(InputStream input) throws IOException {
        if (input == null) throw new FileNotFoundException(RESOURCE);
        byte[] gzip = input.readAllBytes();
        try {
            if (!HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(gzip)).equals(SHA))
                throw new IOException("Sky schematic checksum mismatch");
        } catch (NoSuchAlgorithmException e) {
            throw new IOException(e);
        }
        try (var in = new DataInputStream(new GZIPInputStream(new ByteArrayInputStream(gzip)))) {
            if (in.readUnsignedByte() != 10 || !in.readUTF().isEmpty()) throw new IOException("Invalid sky NBT");
            TagData root = ((TagData) payload(in, 10)).child("Schematic");
            if ((int) root.get("Version") != 3 || (int) root.get("DataVersion") != 3955
                    || (short) root.get("Width") != WIDTH || (short) root.get("Height") != HEIGHT
                    || (short) root.get("Length") != LENGTH || !Arrays.equals((int[]) root.get("Offset"), new int[]{X, Y, Z}))
                throw new IOException("Unexpected sky schematic version, size or origin");
            TagData blocks = root.child("Blocks"), palette = blocks.child("Palette");
            String[] names = new String[palette.size()];
            palette.forEach((name, id) -> names[(int) id] = name);
            short[] cells = new short[WIDTH * HEIGHT * LENGTH];
            var encoded = new DataInputStream(new ByteArrayInputStream((byte[]) blocks.get("Data")));
            for (int i = 0; i < cells.length; i++) {
                int id = encoded.readUnsignedByte();
                // The fixed palette has 311 entries, so every unsigned VarInt fits in two bytes.
                if (id >= 128) id = (id & 127) | (encoded.readUnsignedByte() << 7);
                if (id >= names.length || names[id] == null) throw new IOException("Invalid sky block index");
                cells[i] = (short) id;
            }
            if (encoded.read() != -1 || in.read() != -1) throw new IOException("Trailing sky schematic data");
            return new Plan(names, cells, blocks.entries("BlockEntities"), root.entries("Entities"));
        }
    }

    // This small reader is only used after checking the exact bundled gzip digest.
    static final class TagData extends HashMap<String, Object> {
        TagData child(String name) { return (TagData) get(name); }
        @SuppressWarnings("unchecked") List<TagData> entries(String name) { return (List<TagData>) get(name); }
        NamespacedKey key(String name) { return NamespacedKey.fromString((String) get(name)); }
        boolean flag(String name) { return (byte) get(name) != 0; }
        DyeColor color() { return DyeColor.valueOf(get("color").toString().toUpperCase(Locale.ROOT)); }
    }

    private static Object payload(DataInputStream in, int type) throws IOException {
        return switch (type) {
            case 1 -> in.readByte();
            case 2 -> in.readShort();
            case 3 -> in.readInt();
            case 4 -> in.readLong();
            case 5 -> in.readFloat();
            case 6 -> in.readDouble();
            case 7 -> in.readNBytes(in.readInt());
            case 8 -> in.readUTF();
            case 9 -> {
                int kind = in.readUnsignedByte(), count = in.readInt();
                var list = new ArrayList<>(count);
                for (int i = 0; i < count; i++) list.add(payload(in, kind));
                yield list;
            }
            case 10 -> {
                TagData map = new TagData();
                for (int kind; (kind = in.readUnsignedByte()) != 0;) map.put(in.readUTF(), payload(in, kind));
                yield map;
            }
            case 11 -> {
                int[] values = new int[in.readInt()];
                for (int i = 0; i < values.length; i++) values[i] = in.readInt();
                yield values;
            }
            default -> throw new IOException("Unsupported sky NBT tag " + type);
        };
    }
}
