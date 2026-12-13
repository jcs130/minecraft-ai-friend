package dev.god.godvoice;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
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

/** An observation of the public worksites registered in the Overworld village and city hubs. */
final class FolkwaysWorksiteFacts {
    private static final String WORLD = "minecraft:overworld";
    private static final double RANGE_SQUARED = 16 * 16;

    private record Worksite(BlockPos forge, List<BlockPos> fields) {}

    private static final List<Worksite> SITES = List.of(
            new Worksite(
                    new BlockPos(-557, 67, -452),
                    List.of(new BlockPos(-554, 66, -449), new BlockPos(-554, 66, -448), new BlockPos(-554, 66, -447))),
            new Worksite(
                    new BlockPos(-1127, 64, -610),
                    List.of(new BlockPos(-1123, 63, -607), new BlockPos(-1123, 63, -606), new BlockPos(-1123, 63, -605))));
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
        List<Plot> farm = new ArrayList<>(3);
        Furnace forge = null;
        for (Worksite site : SITES) {
            for (int i = 0; i < site.fields().size(); i++) {
                BlockPos at = site.fields().get(i);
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
            if (forge == null && near(resident, site.forge())) {
                BlockState stateAtForge = state.apply(site.forge());
                if (stateAtForge != null && stateAtForge.is(Blocks.FURNACE)) {
                    forge = stateAtForge.getValue(AbstractFurnaceBlock.LIT)
                            ? activeFurnace.apply(site.forge())
                            : new Furnace(false, false, null);
                }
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

    Optional<String> replyToStatusQuestion(String question) {
        if (!mentions(question, "？", "?", "吗", "多少", "几成", "有没有", "是否", "什么", "怎么样"))
            return Optional.empty();
        boolean forgeQuestion = mentions(question, "炉子", "熔炉", "炉里", "炉火");
        boolean moistureQuestion = mentions(question, "湿度", "够湿", "浇水");
        boolean cropQuestion = mentions(question, "小麦", "作物", "庄稼");
        if (forgeQuestion) {
            if (furnace == null || moistureQuestion || cropQuestion) return Optional.empty();
            if (!furnace.lit()) return Optional.of("我看到的熔炉没点火，现在没在冶炼。");
            if (Boolean.FALSE.equals(furnace.cooking())) return Optional.of("熔炉还亮着，现在没在冶炼。");
            if ("minecraft:raw_iron".equals(furnace.smeltingMaterial())) return Optional.of("熔炉正在炼粗铁。");
            if (Boolean.TRUE.equals(furnace.cooking())) return Optional.of("熔炉正在冶炼，我看不清材料。");
            return Optional.of("我看到熔炉亮着，暂时看不出有没有在冶炼。");
        }
        if (moistureQuestion && mentions(question, "田", "土", "地", "小麦", "作物")) {
            var moisture = farm.stream().map(Plot::moisture).filter(java.util.Objects::nonNull).toList();
            if (moisture.isEmpty()) return Optional.empty();
            if (moisture.stream().allMatch(n -> n == 7))
                return Optional.of("我看得到的农田湿度都是 7/7，暂时不用浇水。");
            return Optional.of("我看到的农田湿度有 "
                    + String.join("、", moisture.stream().map(n -> n + "/7").toList()) + "。");
        }
        if (!cropQuestion || !mentions(question, "长", "成", "熟", "收")) return Optional.empty();
        boolean wheat = question.contains("小麦");
        var crops = farm.stream().map(Plot::crop).filter(java.util.Objects::nonNull)
                .filter(crop -> !wheat || crop.id().equals("minecraft:wheat")).toList();
        if (crops.isEmpty()) return Optional.empty();
        long ripe = crops.stream().filter(crop -> crop.age() == crop.maxAge()).count();
        String stages = String.join("、", crops.stream().map(crop -> crop.age() + "/" + crop.maxAge()).toList());
        return Optional.of("我看到 " + crops.size() + " 块地种了" + (wheat ? "小麦" : "作物") + "，成熟了 " + ripe
                + " 块。生长阶段是 " + stages + "。");
    }

    private static boolean mentions(String question, String... terms) {
        for (String term : terms) if (question.contains(term)) return true;
        return false;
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
