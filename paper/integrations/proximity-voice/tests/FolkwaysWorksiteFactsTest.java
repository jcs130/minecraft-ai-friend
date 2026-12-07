package dev.god.godvoice;

import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import net.minecraft.SharedConstants;
import net.minecraft.core.BlockPos;
import net.minecraft.server.Bootstrap;
import net.minecraft.world.level.block.AbstractFurnaceBlock;
import net.minecraft.world.level.block.Blocks;
import net.minecraft.world.level.block.CropBlock;
import net.minecraft.world.level.block.FarmBlock;
import net.minecraft.world.level.block.state.BlockState;
import net.minecraft.world.phys.Vec3;

public final class FolkwaysWorksiteFactsTest {
    private static final String WORLD = "qiandengji:folkways_settlement";
    private static final Vec3 HERE = new Vec3(0, 64, 0);
    private static final BlockPos FORGE = new BlockPos(8, 64, 2);
    private static final BlockPos FIRST_PLOT = new BlockPos(6, 63, 7);
    private static final BlockPos SECOND_PLOT = FIRST_PLOT.south();
    private static final UUID BODY = UUID.fromString("2728e064-3b52-46b0-9119-8ea51cb4ba78");
    private static final UUID SPEAKER = UUID.fromString("da05120e-28ee-4d12-a83a-88504a6f0a74");

    private static int checks;

    private static void require(boolean condition, String label) {
        if (!condition) throw new AssertionError(label);
        checks++;
    }

    public static void main(String[] args) {
        var results = System.out;
        SharedConstants.tryDetectVersion();
        Bootstrap.bootStrap();
        Map<BlockPos, BlockState> world = new HashMap<>();
        Set<BlockPos> reads = new HashSet<>();
        world.put(FORGE, Blocks.FURNACE.defaultBlockState());
        world.put(FIRST_PLOT, Blocks.FARMLAND.defaultBlockState().setValue(FarmBlock.MOISTURE, 7));
        world.put(FIRST_PLOT.above(), ((CropBlock) Blocks.WHEAT).getStateForAge(3));
        world.put(SECOND_PLOT, Blocks.DIRT.defaultBlockState());
        world.put(SECOND_PLOT.above(), Blocks.AIR.defaultBlockState());
        // This street chest is outside the registered observation even when it is nearby.
        world.put(new BlockPos(0, 64, 4), Blocks.CHEST.defaultBlockState());
        var snapshot = FolkwaysWorksiteFacts.observe(WORLD, HERE, at -> {
            reads.add(at);
            return world.get(at);
        }, at -> {throw new AssertionError("read idle furnace contents");});
        var turn = new FolkwaysDialogueContract.Turn("test_event", "folkways-test", BODY, SPEAKER, "禾铃",
            "folkways_vanilla:farming", WORLD, 4000, 2000, 0, "温和", "土地湿吗？", "chat", snapshot);
        var scene = FolkwaysDialogueContract.observe(turn, List.of()).getAsJsonObject("scene");
        var facts = scene.getAsJsonObject("worksites");
        var farm = facts.getAsJsonArray("farm");
        require(farm.size() == 2, "unloaded third plot is unobserved");
        var first = farm.get(0).getAsJsonObject();
        require(first.get("plot").getAsInt() == 1 && first.get("moisture").getAsInt() == 7, "wet observed soil");
        var crop = first.getAsJsonObject("crop");
        require(crop.get("id").getAsString().equals("minecraft:wheat") && crop.get("age").getAsInt() == 3
            && crop.get("maxAge").getAsInt() == 7, "observed growth not inferred");
        var second = farm.get(1).getAsJsonObject();
        require(second.get("soil").getAsString().equals("other") && !second.has("moisture")
            && second.get("plant").getAsString().equals("empty"), "dirt without crop is explicit");
        var idle = facts.getAsJsonObject("furnace");
        require(!idle.get("lit").getAsBoolean() && !idle.get("cooking").getAsBoolean()
            && !idle.has("smeltingMaterial"), "cold furnace without inventory data");
        require(snapshot.replyToStatusQuestion("塔洛，熔炉里现在有东西在炼吗？").orElseThrow().contains("没在冶炼"),
                "cold forge can answer the exact reported question without the model");
        require(snapshot.replyToStatusQuestion("禾铃，小麦熟了吗？").orElseThrow().contains("成熟了 0 块")
                && snapshot.replyToStatusQuestion("田里的小麦现在长到几成了？").orElseThrow().contains("3/7"),
                "only observed wheat ages are used by the fallback");
        require(snapshot.replyToStatusQuestion("禾铃，田里要浇水吗？").orElseThrow().contains("7/7"),
                "fallback uses observed soil moisture");
        require(snapshot.replyToStatusQuestion("今天在忙什么？").isEmpty()
                && snapshot.replyToStatusQuestion("熔炉里的东西拿出来").isEmpty()
                && snapshot.replyToStatusQuestion("熔炉里在炼小麦吗？").isEmpty(),
                "ambiguous questions, actions and unrelated dialogue stay with the model");
        require(FolkwaysWorksiteFacts.EMPTY.replyToStatusQuestion("炉子点火了吗？").isEmpty(),
                "unloaded forge generates no claim");
        require(reads.equals(Set.of(FORGE, FIRST_PLOT, FIRST_PLOT.above(), SECOND_PLOT,
            SECOND_PLOT.above(), SECOND_PLOT.south())), "strict spatial worksite allowlist");
        world.put(FORGE, Blocks.FURNACE.defaultBlockState().setValue(AbstractFurnaceBlock.LIT, true));
        var lit = FolkwaysWorksiteFacts.observe(WORLD, HERE, world::get, at -> {
            require(at.equals(FORGE), "only registered forge can yield active input");
            return new FolkwaysWorksiteFacts.Furnace(true, true, "minecraft:raw_iron");
        }).toJson().getAsJsonObject("furnace");
        require(lit.get("lit").getAsBoolean() && lit.get("cooking").getAsBoolean()
            && lit.get("smeltingMaterial").getAsString().equals("minecraft:raw_iron"), "active smelting evidence");
        var noEntity = FolkwaysWorksiteFacts.observe(WORLD, HERE, world::get,
            at -> new FolkwaysWorksiteFacts.Furnace(true, null, null)).toJson().getAsJsonObject("furnace");
        require(noEntity.get("lit").getAsBoolean() && !noEntity.has("cooking"), "missing entity does not imply idle");
        require(FolkwaysWorksiteFacts.observe("minecraft:overworld", HERE,
            at -> {throw new AssertionError("foreign world read");}, at -> null).toJson().size() == 0, "foreign world");
        require(FolkwaysWorksiteFacts.observe(WORLD, new Vec3(64, 64, 64),
            at -> {throw new AssertionError("distant world read");}, at -> null).toJson().size() == 0, "far worksite");
        results.println("Folkways worksite facts: " + checks + " checks passed");
    }
}
