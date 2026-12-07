package qiandeng.folkways.settlement;

import com.google.gson.Gson;
import com.google.gson.JsonParser;
import com.mojang.authlib.GameProfile;
import com.mojang.logging.LogUtils;
import io.github.izakyl.folkways.core.build.district.DistrictKinds;
import io.github.izakyl.folkways.core.build.district.Districts;
import io.github.izakyl.folkways.core.build.district.SurfaceCell;
import io.github.izakyl.folkways.core.colony.api.Colonies;
import io.github.izakyl.folkways.core.colony.api.Colony;
import io.github.izakyl.folkways.core.colony.charter.Charters;
import io.github.izakyl.folkways.core.front.engine.colony.Endorsements;
import io.github.izakyl.folkways.core.front.engine.colony.MemberToggle;
import io.github.izakyl.folkways.core.resident.api.Bodies;
import io.github.izakyl.folkways.core.vocation.api.Keenness;
import io.github.izakyl.folkways.core.vocation.api.Vocations;
import io.github.izakyl.folkways.vanilla.farming.FarmingContent;
import io.github.izakyl.folkways.vanilla.person.PersonBody;
import io.github.izakyl.folkways.vanilla.person.ResidentEntity;
import io.github.izakyl.folkways.vanilla.wares.WaresContent;
import java.io.InputStreamReader;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import net.minecraft.commands.CommandSourceStack;
import net.minecraft.commands.Commands;
import net.minecraft.core.BlockPos;
import net.minecraft.core.Direction;
import net.minecraft.core.registries.Registries;
import net.minecraft.nbt.CompoundTag;
import net.minecraft.network.chat.Component;
import net.minecraft.resources.ResourceKey;
import net.minecraft.resources.ResourceLocation;
import net.minecraft.server.MinecraftServer;
import net.minecraft.server.level.ClientInformation;
import net.minecraft.server.level.ServerLevel;
import net.minecraft.server.level.ServerPlayer;
import net.minecraft.world.Container;
import net.minecraft.world.item.ItemStack;
import net.minecraft.world.item.Items;
import net.minecraft.world.level.Level;
import net.minecraft.world.level.block.BedBlock;
import net.minecraft.world.level.block.Blocks;
import net.minecraft.world.level.block.state.properties.BedPart;
import net.minecraft.world.phys.AABB;
import net.minecraft.world.phys.Vec3;
import net.neoforged.fml.common.Mod;
import net.neoforged.neoforge.common.NeoForge;
import net.neoforged.neoforge.event.RegisterCommandsEvent;
import net.neoforged.neoforge.event.server.ServerStartedEvent;
import org.slf4j.Logger;
import qiandeng.folkways.protection.SettlementProtection;

@Mod("qiandeng_folkways_settlement")
public final class Settlement {
    private static final Logger LOG = LogUtils.getLogger();
    private static final ResourceKey<Level> WORLD = ResourceKey.create(
            Registries.DIMENSION, ResourceLocation.fromNamespaceAndPath("qiandengji", "folkways_settlement"));
    private static final UUID FOUNDER = UUID.fromString("c7c6793d-1b47-4c67-99d9-f232d80c0ecb");
    private static final ResourceLocation INSTALL = ResourceLocation.fromNamespaceAndPath("qiandengji", "folkways_settlement");
    private static final String ROLE_TAG = "qd-folkways-role.";
    private static final BlockPos ORIGIN = new BlockPos(0, 64, 0);
    private static final BlockPos STOCK = ORIGIN.offset(0, 0, 4);
    private static final BlockPos FURNACE = ORIGIN.offset(8, 0, 2);
    private static final BlockPos FARM = ORIGIN.offset(6, -1, 7);
    private static final BlockPos TREE = ORIGIN.offset(-6, 0, 7);
    private static final Set<String> ROLE_IDS = Set.of(
            "farmer-01", "farmer-02", "farmer-03", "farmer-04",
            "forester-01", "forester-02", "forester-03", "smith-01", "smith-02",
            "porter-01", "porter-02", "quartermaster-01");
    private final Map<String, String> roles = loadRoles();

    public Settlement() {
        NeoForge.EVENT_BUS.addListener(this::register);
        NeoForge.EVENT_BUS.addListener(this::restoreProtection);
    }

    private void register(RegisterCommandsEvent event) {
        event.getDispatcher().register(Commands.literal("qd-folkways-settlement")
                .requires(source -> source.hasPermission(4) && source.getEntity() == null)
                .then(Commands.literal("status").executes(context -> run(context.getSource(), false)))
                .then(Commands.literal("init").executes(context -> run(context.getSource(), true))));
    }

    private int run(CommandSourceStack source, boolean initialize) {
        try {
            MinecraftServer server = source.getServer();
            ServerLevel level = server.getLevel(WORLD);
            if (level == null) {
                throw new IllegalStateException("Settlement dimension is unavailable");
            }
            var owned = Colonies.all(server).stream()
                    .filter(colony -> Charters.founder(server, colony, FOUNDER)).toList();
            if (owned.size() > 1) {
                throw new IllegalStateException("Multiple colonies are bound to the settlement founder");
            }
            if (owned.isEmpty() && initialize) {
                Colony colony = SettlementProtection.provisioning(level, () -> seed(server, level));
                bindProtection(level, colony);
                var installation = new CompoundTag();
                installation.putBoolean("complete", true);
                colony.keep(INSTALL, installation);
                return report(source, level, colony);
            }
            if (owned.isEmpty()) {
                source.sendSuccess(() -> Component.literal("QD_FOLKWAYS_SETTLEMENT {\"status\":\"uninitialized\"}"), false);
                return 1;
            }
            return report(source, level, owned.getFirst());
        } catch (RuntimeException failure) {
            LOG.error("Folkways settlement command failed", failure);
            source.sendFailure(Component.literal("QD_FOLKWAYS_SETTLEMENT blocked: " + failure.getMessage()));
            return 0;
        }
    }

    private void restoreProtection(ServerStartedEvent event) {
        var server = event.getServer();
        var level = server.getLevel(WORLD);
        if (level == null) return;
        var colonies = Colonies.all(server).stream().filter(colony -> Charters.founder(server, colony, FOUNDER)).toList();
        if (colonies.size() == 1 && colonies.getFirst().kept(INSTALL).getBoolean("complete")) {
            try {
                bindProtection(level, colonies.getFirst());
            } catch (RuntimeException failure) {
                LOG.error("Folkways settlement could not restore its protection binding", failure);
            }
        }
    }

    private void bindProtection(ServerLevel level, Colony colony) {
        var residents = new LinkedHashSet<UUID>();
        colony.residents().forEach(resident -> residents.add(resident.id()));
        if (residents.size() != roles.size()) {
            throw new IllegalStateException("Unexpected native resident count for the protection binding");
        }
        SettlementProtection.bind(level, colony.id(), residents);
    }

    private Colony seed(MinecraftServer server, ServerLevel level) {
        requireEmptySite(level);
        var founder = new ServerPlayer(server, level, new GameProfile(FOUNDER, "QDSettlement"),
                ClientInformation.createDefault()) {
            @Override public boolean isCreative() { return true; }
            @Override public void sendSystemMessage(Component message, boolean actionBar) {
                LOG.debug("Folkways settlement setup: {}", message.getString());
            }
        };
        founder.setPos(Vec3.atBottomCenterOf(ORIGIN));
        Colony colony = Charters.found(founder, "青穗里");
        placeSite(level, colony, founder);
        var knownBodies = new LinkedHashSet<UUID>();
        for (var role : roles.entrySet()) {
            var result = Endorsements.called(level, colony, founder, PersonBody.ID);
            if (result.refusal().isPresent() || colony.residents().size() != knownBodies.size() + 1) {
                throw new IllegalStateException("Native admission incomplete at " + role.getKey());
            }
            var resident = colony.residents().stream().filter(value -> !knownBodies.contains(value.id()))
                    .findFirst().orElseThrow();
            if (!(level.getEntity(resident.id()) instanceof ResidentEntity body)) {
                throw new IllegalStateException("Native resident did not load");
            }
            knownBodies.add(body.getUUID());
            body.addTag(ROLE_TAG + role.getKey());
            body.setNames(role.getValue(), "");
            preferWork(body, role.getKey());
        }
        paint(level, colony, "farm", Set.of(FARM, FARM.south(), FARM.south(2)));
        paint(level, colony, "forestry", Set.of(TREE.below()));
        return colony;
    }

    private static void requireEmptySite(ServerLevel level) {
        if (!level.getEntitiesOfClass(ResidentEntity.class, new AABB(-16, 56, -16, 16, 80, 16)).isEmpty()) {
            throw new IllegalStateException("The settlement already contains native residents");
        }
        for (BlockPos at : BlockPos.betweenClosed(ORIGIN.offset(-11, 0, -11), ORIGIN.offset(11, 8, 11))) {
            if (!level.hasChunkAt(at)) {
                throw new IllegalStateException("The full settlement site must already be loaded");
            }
            if (!level.getBlockState(at).isAir() || level.getBlockEntity(at) != null) {
                throw new IllegalStateException("Settlement site is occupied at " + at.toShortString());
            }
        }
        for (BlockPos at : BlockPos.betweenClosed(ORIGIN.offset(-11, -1, -11), ORIGIN.offset(11, -1, 11))) {
            if (!level.getBlockState(at).is(Blocks.GRASS_BLOCK)) {
                throw new IllegalStateException("Unexpected terrain at " + at.toShortString());
            }
        }
    }

    private static void placeSite(ServerLevel level, Colony colony, ServerPlayer founder) {
        for (int index = -10; index <= 10; index++) {
            level.setBlockAndUpdate(ORIGIN.offset(index, -1, 3), Blocks.GRAVEL.defaultBlockState());
            level.setBlockAndUpdate(ORIGIN.offset(0, -1, index), Blocks.GRAVEL.defaultBlockState());
        }
        for (int row = 0; row < 3; row++) {
            for (int column = 0; column < 4; column++) {
                BlockPos bed = ORIGIN.offset(-9 + column * 5, 0, -2 - row * 3);
                var state = Blocks.RED_BED.defaultBlockState().setValue(BedBlock.FACING, Direction.EAST);
                level.setBlock(bed, state, 2);
                level.setBlock(bed.east(), state.setValue(BedBlock.PART, BedPart.HEAD), 2);
                registerStation(level, colony, founder, bed);
            }
        }
        for (int x = -11; x <= 10; x++) {
            for (int z = -11; z <= -1; z++) {
                if (x % 5 == -1 || x % 5 == 4) {
                    level.setBlockAndUpdate(ORIGIN.offset(x, 4, z), Blocks.STRIPPED_OAK_LOG.defaultBlockState());
                } else {
                    level.setBlockAndUpdate(ORIGIN.offset(x, 4, z), Blocks.OAK_SLAB.defaultBlockState());
                }
            }
        }
        for (int x : new int[] {-11, -1, 10}) {
            for (int z : new int[] {-11, -1}) {
                for (int height = 0; height < 4; height++) {
                    level.setBlockAndUpdate(ORIGIN.offset(x, height, z), Blocks.STRIPPED_OAK_LOG.defaultBlockState());
                }
            }
        }
        level.setBlockAndUpdate(STOCK, Blocks.CHEST.defaultBlockState());
        level.setBlockAndUpdate(FURNACE, Blocks.FURNACE.defaultBlockState());
        level.setBlockAndUpdate(ORIGIN.offset(7, 0, 2), Blocks.CRAFTING_TABLE.defaultBlockState());
        level.setBlockAndUpdate(ORIGIN.offset(9, 0, 2), Blocks.ANVIL.defaultBlockState());
        for (BlockPos cell : Set.of(FARM, FARM.south(), FARM.south(2))) {
            level.setBlockAndUpdate(cell, Blocks.DIRT.defaultBlockState());
            level.setBlockAndUpdate(cell.east(), Blocks.WATER.defaultBlockState());
        }
        level.setBlockAndUpdate(TREE.below(), Blocks.DIRT.defaultBlockState());
        for (int height = 0; height < 4; height++) {
            level.setBlockAndUpdate(TREE.above(height), Blocks.OAK_LOG.defaultBlockState());
        }
        level.setBlockAndUpdate(TREE.above(4), Blocks.OAK_LEAVES.defaultBlockState());
        var stock = (Container) level.getBlockEntity(STOCK);
        stock.setItem(0, new ItemStack(Items.BREAD, 64));
        stock.setItem(1, new ItemStack(Items.WHEAT_SEEDS, 12));
        stock.setItem(2, new ItemStack(Items.COAL, 16));
        stock.setItem(3, new ItemStack(Items.OAK_SAPLING, 16));
        for (int slot = 4; slot < 12; slot++) stock.setItem(slot, new ItemStack(Items.WOODEN_HOE));
        for (int slot = 12; slot < 17; slot++) stock.setItem(slot, new ItemStack(Items.STONE_AXE));
        ((Container) level.getBlockEntity(FURNACE)).setItem(0, new ItemStack(Items.RAW_IRON, 8));
        registerStation(level, colony, founder, STOCK);
        registerStation(level, colony, founder, FURNACE);
    }

    private static void registerStation(ServerLevel level, Colony colony, ServerPlayer founder, BlockPos pos) {
        if (MemberToggle.toggleAt(level, colony, pos, founder).refusal().isPresent()) {
            throw new IllegalStateException("Native station registration rejected at " + pos.toShortString());
        }
    }

    private static void paint(ServerLevel level, Colony colony, String district, Set<BlockPos> cells) {
        var kind = DistrictKinds.find(ResourceLocation.parse("folkways_vanilla:" + district)).orElseThrow();
        var brush = new LinkedHashSet<SurfaceCell>();
        cells.forEach(cell -> brush.add(new SurfaceCell(cell, Direction.UP)));
        UUID districtId = UUID.nameUUIDFromBytes(("qiandengji:folkways/" + district).getBytes(StandardCharsets.UTF_8));
        var result = Districts.paintSurfaces(level, colony, districtId, kind, new CompoundTag(), 1,
                brush, false, false, false, "", false, reason -> LOG.debug("Folkways district: {}", reason));
        if (!result.applied()) throw new IllegalStateException("Native district rejected: " + district + ": " + result.reason());
    }

    private static void preferWork(ResidentEntity body, String role) {
        var nativeBody = Bodies.of(body).orElseThrow();
        var farming = FarmingContent.trade().id();
        var chosen = role.startsWith("farmer") || role.startsWith("forester") ? farming
                : role.startsWith("smith") ? WaresContent.CRAFTING : Vocations.HAULING;
        var allow = Set.of(farming, WaresContent.CRAFTING, Vocations.HAULING);
        for (var vocation : Vocations.all()) {
            nativeBody.licences().trade(vocation).ifPresent(licence -> {
                nativeBody.licences().allow(licence, allow.contains(vocation.id()));
                if (allow.contains(vocation.id())) {
                    nativeBody.licences().setKeenness(licence, vocation.id().equals(chosen) ? Keenness.FIRST : Keenness.THIRD);
                }
            });
        }
    }

    private int report(CommandSourceStack source, ServerLevel level, Colony colony) {
        var residents = new ArrayList<Map<String, Object>>();
        var seen = new LinkedHashSet<String>();
        for (var resident : colony.residents()) {
            if (level.getEntity(resident.id()) instanceof ResidentEntity body) {
                var role = body.getTags().stream().filter(tag -> tag.startsWith(ROLE_TAG))
                        .map(tag -> tag.substring(ROLE_TAG.length())).findFirst().orElse("");
                if (body.getName().getString().equals(roles.get(role)) && seen.add(role)) {
                    residents.add(Map.of("roleId", role, "bodyUuid", body.getUUID().toString(),
                            "name", body.getName().getString(), "x", body.getX(), "y", body.getY(), "z", body.getZ(),
                            "yaw", body.getYRot(), "pitch", body.getXRot()));
                }
            }
        }
        boolean ready = colony.kept(INSTALL).getBoolean("complete") && colony.residents().size() == roles.size() && seen.equals(roles.keySet());
        var data = Map.of("status", ready ? "ready" : "incomplete_or_unloaded", "world", WORLD.location().toString(),
                "colonyId", colony.id().toString(), "registeredCount", colony.residents().size(), "residents", residents);
        source.sendSuccess(() -> Component.literal("QD_FOLKWAYS_SETTLEMENT " + new Gson().toJson(data)), false);
        return ready ? 1 : 0;
    }

    private static Map<String, String> loadRoles() {
        var stream = Settlement.class.getResourceAsStream("/resident-cohort.json");
        if (stream == null) throw new IllegalStateException("Missing settlement roster resource");
        try (var reader = new InputStreamReader(stream, StandardCharsets.UTF_8)) {
            var roles = new LinkedHashMap<String, String>();
            var names = new LinkedHashSet<String>();
            var manifest = JsonParser.parseReader(reader).getAsJsonObject();
            if (manifest.get("schemaVersion").getAsInt() != 1) {
                throw new IllegalStateException("Unexpected resident roster schema");
            }
            for (var entry : manifest.getAsJsonArray("residents")) {
                var row = entry.getAsJsonObject();
                String id = row.get("roleId").getAsString();
                String name = row.get("name").getAsString();
                if (!ROLE_IDS.contains(id) || name.isBlank() || !names.add(name) || roles.putIfAbsent(id, name) != null) {
                    throw new IllegalStateException("Unexpected or duplicate resident role " + id);
                }
            }
            if (!roles.keySet().equals(ROLE_IDS)) throw new IllegalStateException("Incomplete settlement roster");
            return roles;
        } catch (IOException exception) {
            throw new IllegalStateException("Unable to load the settlement roster", exception);
        }
    }
}
