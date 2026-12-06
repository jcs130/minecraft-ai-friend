package dev.god.godvoice;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import java.util.ArrayList;
import java.util.List;
import java.util.function.Function;
import net.minecraft.core.BlockPos;
import net.minecraft.core.SectionPos;
import net.minecraft.core.registries.BuiltInRegistries;
import net.minecraft.server.level.ServerLevel;
import net.minecraft.world.item.Items;
import net.minecraft.world.level.block.AbstractFurnaceBlock;
import net.minecraft.world.level.block.Blocks;
import net.minecraft.world.level.block.CropBlock;
import net.minecraft.world.level.block.FarmBlock;
import net.minecraft.world.level.block.entity.FurnaceBlockEntity;
import net.minecraft.world.level.block.state.BlockState;
import net.minecraft.world.level.chunk.LevelChunk;
import net.minecraft.world.phys.Vec3;

/** An observation of the public worksites registered by the 青穗里 settlement. */
final class FolkwaysWorksiteFacts {
    private static final String WORLD = "qiandengji:folkways_settlement";
    private static final double RANGE_SQUARED = 16 * 16;
    // These are the station and district cells registered by the native Settlement generator.
    private static final BlockPos FORGE = new BlockPos(8, 64, 2);
    private static final List<BlockPos> FIELDS = List.of(
            new BlockPos(6, 63, 7), new BlockPos(6, 63, 8), new BlockPos(6, 63, 9));
    static final FolkwaysWorksiteFacts EMPTY = new FolkwaysWorksiteFacts(List.of(), null);

    private record Crop(String id, int age, int maxAge) {}
    private record Plot(int number, Integer moisture, boolean empty, Crop crop) {}
    record Furnace(boolean lit, Boolean cooking, String smeltingMaterial) {}

    private final List<Plot> farm;
    private final Furnace furnace;

    private FolkwaysWorksiteFacts(List<Plot> farm, Furnace furnace) {
        this.farm = List.copyOf(farm);
        this.furnace = furnace;
    }

    static FolkwaysWorksiteFacts observe(ServerLevel level, Vec3 resident) {
        Function<BlockPos, LevelChunk> loadedChunk = pos -> level.getChunkSource()
                .getChunkNow(SectionPos.blockToSectionCoord(pos.getX()), SectionPos.blockToSectionCoord(pos.getZ()));
        return observe(level.dimension().location().toString(), resident, pos -> {
            var chunk = loadedChunk.apply(pos);
            return chunk == null ? null : chunk.getBlockState(pos);
        }, pos -> activeFurnace(loadedChunk.apply(pos), pos));
    }

    static FolkwaysWorksiteFacts observe(String world, Vec3 resident, Function<BlockPos, BlockState> state,
                                         Function<BlockPos, Furnace> activeFurnace) {
        if (!WORLD.equals(world)) return EMPTY;
        List<Plot> farm = new ArrayList<>(FIELDS.size());
        for (int i = 0; i < FIELDS.size(); i++) {
            BlockPos at = FIELDS.get(i);
            if (!near(resident, at)) continue;
            BlockState soil = state.apply(at);
            if (soil == null) continue;
            Integer moisture = soil.is(Blocks.FARMLAND) ? soil.getValue(FarmBlock.MOISTURE) : null;
            BlockState above = state.apply(at.above());
            Crop crop = above != null && above.getBlock() instanceof CropBlock plant
                    ? new Crop(BuiltInRegistries.BLOCK.getKey(plant).toString(), plant.getAge(above), plant.getMaxAge())
                    : null;
            farm.add(new Plot(i + 1, moisture, above != null && above.isAir(), crop));
        }
        Furnace forge = null;
        if (near(resident, FORGE)) {
            BlockState stateAtForge = state.apply(FORGE);
            if (stateAtForge != null && stateAtForge.is(Blocks.FURNACE)) {
                forge = stateAtForge.getValue(AbstractFurnaceBlock.LIT)
                        ? activeFurnace.apply(FORGE)
                        : new Furnace(false, false, null);
            }
        }
        return new FolkwaysWorksiteFacts(farm, forge);
    }

    private static boolean near(Vec3 resident, BlockPos worksite) {
        return resident.distanceToSqr(Vec3.atCenterOf(worksite)) <= RANGE_SQUARED;
    }

    private static Furnace activeFurnace(LevelChunk chunk, BlockPos at) {
        // Reading this map leaves pending block entities pending and never loads a chunk.
        if (chunk == null || !(chunk.getBlockEntities().get(at) instanceof FurnaceBlockEntity furnace)) {
            return new Furnace(true, null, null);
        }
        if (furnace.cookingProgress <= 0) return new Furnace(true, false, null);
        // Only the active feed material of this specific forge is public. Never read fuel,
        // output, counts, item metadata, a chest, or an unregistered furnace.
        var input = furnace.getItem(0);
        String material = input.is(Items.RAW_IRON) ? "minecraft:raw_iron" : null;
        return new Furnace(true, true, material);
    }

    JsonObject toJson() {
        JsonObject facts = new JsonObject();
        if (!farm.isEmpty()) {
            JsonArray plots = new JsonArray();
            for (Plot plot : farm) {
                JsonObject row = new JsonObject();
                row.addProperty("plot", plot.number());
                row.addProperty("soil", plot.moisture() == null ? "other" : "farmland");
                if (plot.moisture() != null) row.addProperty("moisture", plot.moisture());
                if (plot.crop() != null) {
                    JsonObject crop = new JsonObject();
                    crop.addProperty("id", plot.crop().id());
                    crop.addProperty("age", plot.crop().age());
                    crop.addProperty("maxAge", plot.crop().maxAge());
                    row.add("crop", crop);
                } else if (plot.empty()) {
                    row.addProperty("plant", "empty");
                }
                plots.add(row);
            }
            facts.add("farm", plots);
        }
        if (furnace != null) {
            JsonObject forge = new JsonObject();
            forge.addProperty("lit", furnace.lit());
            if (furnace.cooking() != null) forge.addProperty("cooking", furnace.cooking());
            if (furnace.smeltingMaterial() != null) forge.addProperty("smeltingMaterial", furnace.smeltingMaterial());
            facts.add("furnace", forge);
        }
        return facts;
    }
}
