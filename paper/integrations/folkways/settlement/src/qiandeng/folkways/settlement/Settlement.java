package qiandeng.folkways.settlement;

import com.google.gson.Gson;
import com.google.gson.JsonParser;
import com.mojang.authlib.GameProfile;
import com.mojang.logging.LogUtils;
import io.github.izakyl.folkways.core.build.district.DistrictKinds;
import io.github.izakyl.folkways.core.build.district.Districts;
import io.github.izakyl.folkways.core.build.district.SurfaceCell;
import io.github.izakyl.folkways.core.colony.api.Claim;
import io.github.izakyl.folkways.core.colony.api.ClaimRelease;
import io.github.izakyl.folkways.core.colony.api.Colonies;
import io.github.izakyl.folkways.core.colony.api.Colony;
import io.github.izakyl.folkways.core.colony.charter.Charters;
import io.github.izakyl.folkways.core.front.engine.colony.Endorsements;
import io.github.izakyl.folkways.core.front.engine.colony.MemberToggle;
import io.github.izakyl.folkways.core.resident.api.Bodies;
import io.github.izakyl.folkways.core.vocation.api.Keenness;
import io.github.izakyl.folkways.core.vocation.api.Vocations;
import io.github.izakyl.folkways.core.world.api.WorldPos;
import io.github.izakyl.folkways.vanilla.farming.FarmingContent;
import io.github.izakyl.folkways.vanilla.person.PersonBody;
import io.github.izakyl.folkways.vanilla.person.ResidentEntity;
import io.github.izakyl.folkways.vanilla.wares.WaresContent;
import java.io.IOException;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import net.minecraft.commands.CommandSourceStack;
import net.minecraft.commands.Commands;
import net.minecraft.core.BlockPos;
import net.minecraft.core.Direction;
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
import net.neoforged.neoforge.event.tick.ServerTickEvent;
import org.slf4j.Logger;
import qiandeng.folkways.protection.SettlementProtection;

@Mod("qiandeng_folkways_settlement")
public final class Settlement {
    private static final Logger LOG = LogUtils.getLogger();
    private static final ResourceKey<Level> WORLD = Level.OVERWORLD;
    private static final UUID FOUNDER = UUID.fromString("c7c6793d-1b47-4c67-99d9-f232d80c0ecb");
    private static final ResourceLocation INSTALL = ResourceLocation.fromNamespaceAndPath("qiandengji", "folkways_settlement");
    private static final String ROLE_TAG = "qd-folkways-role.";
    private static final String HUB_TAG = "qd-folkways-hub.";
    private static final Set<String> ROLE_IDS = Set.of(
            "farmer-01", "farmer-02", "farmer-03", "farmer-04",
            "forester-01", "forester-02", "forester-03",
            "smith-01", "smith-02",
            "porter-01", "porter-02", "quartermaster-01");

    private record ResidentSpec(String roleId, String name, String hubId) {}

    record HubSpec(
            String id,
            String title,
            BlockPos origin,
            int minX,
            int maxX,
            int minY,
            int maxY,
            int minZ,
            int maxZ,
            List<BlockPos> stores,
            List<BlockPos> stations,
            List<BlockPos> bedFeet,
            Set<BlockPos> farmCells,
            Set<BlockPos> forestryCells) {
        boolean isMain() { return "main_city".equals(id); }
    }

    private static Set<BlockPos> rectCells(int x1, int x2, int y, int z1, int z2, Set<BlockPos> exclude) {
        var out = new LinkedHashSet<BlockPos>();
        for (int z = z1; z <= z2; z++) {
            for (int x = x1; x <= x2; x++) {
                var pos = new BlockPos(x, y, z);
                if (!exclude.contains(pos)) {
                    out.add(pos);
                }
            }
        }
        return Set.copyOf(out);
    }

    private static final HubSpec MAIN_CITY = new HubSpec(
            "main_city",
            "千灯主城工坊",
            new BlockPos(-557, 67, -451),
            -598, -483, 62, 78, -495, -404,
            List.of(
                    new BlockPos(-559, 67, -452),
                    new BlockPos(-553, 67, -423),
                    new BlockPos(-580, 65, -426),
                    new BlockPos(-586, 64, -434),
                    new BlockPos(-569, 68, -488),
                    new BlockPos(-527, 68, -463),
                    new BlockPos(-519, 65, -419),
                    new BlockPos(-520, 65, -419)),
            List.of(
                    new BlockPos(-568, 68, -482),
                    new BlockPos(-568, 68, -481),
                    new BlockPos(-569, 68, -482),
                    new BlockPos(-526, 68, -462),
                    new BlockPos(-525, 68, -462),
                    new BlockPos(-560, 67, -421),
                    new BlockPos(-579, 65, -428),
                    new BlockPos(-588, 64, -431)),
            List.of(
                    new BlockPos(-556, 67, -430),
                    new BlockPos(-579, 65, -431),
                    new BlockPos(-591, 64, -431),
                    new BlockPos(-573, 68, -486),
                    new BlockPos(-526, 68, -458),
                    new BlockPos(-524, 65, -421)),
            rectCells(-560, -553, 66, -452, -446, Set.of(
                    new BlockPos(-560, 66, -452),
                    new BlockPos(-559, 66, -452),
                    new BlockPos(-558, 66, -452),
                    new BlockPos(-557, 66, -452),
                    new BlockPos(-556, 66, -450),
                    new BlockPos(-556, 66, -449),
                    new BlockPos(-556, 66, -448),
                    new BlockPos(-556, 66, -447))),
            Set.of(
                    new BlockPos(-555, 66, -455),
                    new BlockPos(-552, 66, -455),
                    new BlockPos(-549, 66, -455)));

    private static final HubSpec SPAWN_VILLAGE = new HubSpec(
            "spawn_village",
            "千灯新村工坊",
            new BlockPos(-1127, 64, -607),
            -1146, -1084, 62, 78, -638, -570,
            List.of(
                    new BlockPos(-1129, 64, -610),
                    new BlockPos(-1137, 64, -595),
                    new BlockPos(-1142, 64, -615),
                    new BlockPos(-1102, 64, -573),
                    new BlockPos(-1088, 64, -615),
                    new BlockPos(-1142, 64, -631),
                    new BlockPos(-1142, 64, -630),
                    new BlockPos(-1118, 64, -613),
                    new BlockPos(-1110, 64, -608)),
            List.of(
                    new BlockPos(-1092, 64, -613),
                    new BlockPos(-1090, 64, -614),
                    new BlockPos(-1141, 64, -596),
                    new BlockPos(-1114, 64, -613)),
            List.of(
                    new BlockPos(-1141, 64, -599),
                    new BlockPos(-1118, 64, -615),
                    new BlockPos(-1114, 64, -615),
                    new BlockPos(-1105, 64, -579),
                    new BlockPos(-1141, 64, -609),
                    new BlockPos(-1139, 64, -609)),
            rectCells(-1130, -1123, 63, -610, -604, Set.of(
                    new BlockPos(-1130, 63, -610),
                    new BlockPos(-1129, 63, -610),
                    new BlockPos(-1128, 63, -610),
                    new BlockPos(-1126, 63, -609),
                    new BlockPos(-1126, 63, -608),
                    new BlockPos(-1126, 63, -607),
                    new BlockPos(-1126, 63, -606),
                    new BlockPos(-1126, 63, -605))),
            Set.of(
                    new BlockPos(-1118, 63, -607),
                    new BlockPos(-1114, 63, -607),
                    new BlockPos(-1118, 63, -604),
                    new BlockPos(-1114, 63, -604)));

    private static final List<HubSpec> HUBS = List.of(MAIN_CITY, SPAWN_VILLAGE);

    private static final Map<String, Vec3> ROLE_HOME_SPOTS = Map.ofEntries(
            Map.entry("farmer-04", new Vec3(-1139.5, 64.0, -595.5)),
            Map.entry("forester-01", new Vec3(-1116.5, 64.0, -612.5)),
            Map.entry("forester-02", new Vec3(-1115.5, 64.0, -609.5)),
            Map.entry("forester-03", new Vec3(-1104.5, 64.0, -576.5)),
            Map.entry("porter-01", new Vec3(-1140.5, 64.0, -612.5)),
            Map.entry("porter-02", new Vec3(-1139.5, 64.0, -629.5)),
            Map.entry("farmer-01", new Vec3(-555.5, 67.0, -427.5)),
            Map.entry("farmer-02", new Vec3(-577.5, 65.0, -428.5)),
            Map.entry("farmer-03", new Vec3(-589.5, 64.0, -431.5)),
            Map.entry("smith-01", new Vec3(-570.5, 68.0, -482.5)),
            Map.entry("smith-02", new Vec3(-525.5, 68.0, -460.5)),
            Map.entry("quartermaster-01", new Vec3(-521.5, 65.0, -418.5)));

    private final Map<String, ResidentSpec> specs = loadSpecs();
    private static final FoodCycle food = new FoodCycle();
    private static final boolean SMALL_MEALS = Boolean.parseBoolean(
            System.getProperty("qiandeng.folkways.meals", "true"));
    private static final boolean FRESH_FOOD = Boolean.parseBoolean(
            System.getProperty("qiandeng.folkways.fresh", "true"));
    private static final Map<String, Map<String, Object>> mealPlans = new LinkedHashMap<>();
    private static final FoodRules.TickMemo<MinecraftServer, Map<String, Colony>> verifiedHubCache =
            new FoodRules.TickMemo<>();

    public Settlement() {
        NeoForge.EVENT_BUS.addListener(this::register);
        NeoForge.EVENT_BUS.addListener(this::restoreProtection);
        NeoForge.EVENT_BUS.addListener(this::foodTick);
    }

    private void register(RegisterCommandsEvent event) {
        event.getDispatcher().register(Commands.literal("qd-folkways-settlement")
                .requires(source -> source.hasPermission(4) && source.getEntity() == null)
                .then(Commands.literal("food")
                        .executes(context -> foodReport(context.getSource(), null))
                        .then(Commands.literal("on").executes(context -> foodReport(context.getSource(), true)))
                        .then(Commands.literal("off").executes(context -> foodReport(context.getSource(), false))))
                .then(Commands.literal("status").executes(context -> run(context.getSource(), false, false)))
                .then(Commands.literal("init").executes(context -> run(context.getSource(), true, false)))
                .then(Commands.literal("sync").executes(context -> run(context.getSource(), false, true))));
    }

    private void foodTick(ServerTickEvent.Post event) {
        var server = event.getServer();
        if (!food.enabled() || server.getTickCount() % FoodRules.PERIOD != 0) return;
        inspectFood(server, true);
    }

    private int foodReport(CommandSourceStack source, Boolean enabled) {
        if (enabled != null) food.setEnabled(enabled);
        var report = Map.of("world", WORLD.location().toString(), "enabled", food.enabled(),
                "smallMeals", food.enabled() && SMALL_MEALS, "freshFood", freshFood(),
                "lastMealPlan", Map.copyOf(mealPlans),
                "hubs", inspectFood(source.getServer(), false));
        source.sendSuccess(() -> Component.literal("QD_FOLKWAYS_FOOD " + new Gson().toJson(report)), false);
        return 1;
    }

    private static Map<String, Colony> verifiedHubs(MinecraftServer server) {
        return verifiedHubCache.get(server, server.getTickCount(), () -> computeVerifiedHubs(server));
    }

    private static Map<String, Colony> computeVerifiedHubs(MinecraftServer server) {
        var byHub = new LinkedHashMap<String, Colony>();
        for (var colony : Colonies.all(server)) {
            var install = colony.kept(INSTALL);
            if (!install.getBoolean("complete") || !Charters.founder(server, colony, FOUNDER)
                    || colony.residents().size() != 6 || byHub.put(install.getString("hub"), colony) != null) {
                return Map.of();
            }
        }
        return byHub.keySet().equals(Set.of(MAIN_CITY.id(), SPAWN_VILLAGE.id())) ? Map.copyOf(byHub) : Map.of();
    }

    public static String mealHub(ServerLevel level, Colony colony) {
        if (!food.enabled() || !SMALL_MEALS || level.dimension() != WORLD
                || !level.getServer().isSameThread()) return null;
        String hub = colony.kept(INSTALL).getString("hub");
        return verifiedHubs(level.getServer()).get(hub) == colony ? hub : null;
    }

    static boolean freshFood() { return food.enabled() && SMALL_MEALS && FRESH_FOOD; }

    public static boolean mealResident(ServerLevel level, Colony colony, String hub, ResidentEntity body) {
        return SettlementProtection.ownsBody(level, body) && body.getTags().contains(HUB_TAG + hub)
                && colony.residents().stream().anyMatch(r -> r.id().equals(body.getUUID()));
    }

    public static void noteMealPlan(String hub, long tick, int singles, int deferred, int existing, long largest) {
        mealPlans.put(hub, Map.of("tick", tick, "newSingles", singles, "deferred", deferred,
                "existing", existing, "largestOriginal", largest));
    }

    private List<Map<String, Object>> inspectFood(MinecraftServer server, boolean execute) {
        var level = server.getLevel(WORLD);
        if (level == null || !server.isSameThread()) return List.of();
        var byHub = verifiedHubs(server);
        if (byHub.isEmpty()) {
            return List.of(Map.of("state", "binding_mismatch"));
        }
        var results = new ArrayList<Map<String, Object>>();
        for (var hub : HUBS) {
            try {
                var colony = byHub.get(hub.id());
                var farmers = specs.values().stream().filter(spec -> hub.id().equals(spec.hubId())
                            && spec.roleId().startsWith("farmer-")).map(ResidentSpec::roleId).toList();
                results.add(food.inspect(level, colony, hub, districtUuid(hub.id() + "/farm"), farmers, execute));
            } catch (RuntimeException failure) {
                if (execute) food.setEnabled(false);
                LOG.error("Folkways food cycle stopped at {}", hub.id(), failure);
                results.add(Map.of("hub", hub.id(), "state", "error"));
                break;
            }
        }
        return results;
    }

    private int run(CommandSourceStack source, boolean initialize, boolean sync) {
        try {
            MinecraftServer server = source.getServer();
            ServerLevel level = server.getLevel(WORLD);
            if (level == null) {
                throw new IllegalStateException("Overworld level is unavailable");
            }
            var owned = Colonies.all(server).stream()
                    .filter(colony -> Charters.founder(server, colony, FOUNDER)).toList();
            if (!owned.isEmpty() && owned.size() != HUBS.size()) {
                throw new IllegalStateException("Expected " + HUBS.size() + " Overworld Folkways colonies, found " + owned.size());
            }
            if (owned.isEmpty() && initialize) {
                verifiedHubCache.invalidate();
                Map<String, Colony> seeded = SettlementProtection.provisioning(level, () -> seedAll(server, level));
                bindAll(level, seeded.values().stream().toList());
                for (var entry : seeded.entrySet()) {
                    var installation = new CompoundTag();
                    installation.putBoolean("complete", true);
                    installation.putString("hub", entry.getKey());
                    entry.getValue().keep(INSTALL, installation);
                }
                verifiedHubCache.invalidate();
                return report(source, level, seeded.values().stream().toList());
            }
            if (owned.isEmpty()) {
                source.sendSuccess(() -> Component.literal("QD_FOLKWAYS_SETTLEMENT {\"status\":\"uninitialized\"}"), false);
                return 1;
            }
            if (sync) {
                verifiedHubCache.invalidate();
                syncAll(server, level, owned);
                verifiedHubCache.invalidate();
            }
            return report(source, level, owned);
        } catch (RuntimeException failure) {
            LOG.error("Folkways settlement command failed", failure);
            source.sendFailure(Component.literal("QD_FOLKWAYS_SETTLEMENT blocked: " + failure.getMessage()));
            return 0;
        }
    }

    private void restoreProtection(ServerStartedEvent event) {
        verifiedHubCache.invalidate();
        var server = event.getServer();
        var level = server.getLevel(WORLD);
        if (level == null) return;
        var colonies = Colonies.all(server).stream()
                .filter(colony -> Charters.founder(server, colony, FOUNDER))
                .toList();
        if (colonies.size() == HUBS.size() && colonies.stream().allMatch(c -> c.kept(INSTALL).getBoolean("complete"))) {
            try {
                bindAll(level, colonies);
            } catch (RuntimeException failure) {
                LOG.error("Folkways settlement could not restore its Overworld protection binding", failure);
            }
        }
    }

    private void bindAll(ServerLevel level, List<Colony> colonies) {
        var byColony = new LinkedHashMap<UUID, Set<UUID>>();
        int total = 0;
        for (var colony : colonies) {
            var residents = new LinkedHashSet<UUID>();
            colony.residents().forEach(resident -> residents.add(resident.id()));
            byColony.put(colony.id(), residents);
            total += residents.size();
        }
        if (total != specs.size()) {
            throw new IllegalStateException("Unexpected native resident count for protection binding: " + total);
        }
        SettlementProtection.bindAll(level, byColony);
    }

    private static ServerPlayer founderActor(MinecraftServer server, ServerLevel level) {
        return new ServerPlayer(server, level, new GameProfile(FOUNDER, "QDSettlement"),
                ClientInformation.createDefault()) {
            @Override public boolean isCreative() { return true; }
            @Override public void sendSystemMessage(Component message, boolean actionBar) {
                LOG.debug("Folkways settlement setup: {}", message.getString());
            }
        };
    }

    private void syncAll(MinecraftServer server, ServerLevel level, List<Colony> colonies) {
        var byHub = new LinkedHashMap<String, Colony>();
        for (var colony : colonies) {
            String hubId = colony.kept(INSTALL).getString("hub");
            if (!hubId.isBlank()) {
                byHub.put(hubId, colony);
            }
        }
        var founder = founderActor(server, level);
        for (HubSpec hub : HUBS) {
            Colony colony = byHub.get(hub.id());
            if (colony == null) {
                throw new IllegalStateException("Missing colony for hub: " + hub.id());
            }
            var desiredPositions = new HashSet<BlockPos>();
            desiredPositions.addAll(hub.bedFeet());
            desiredPositions.addAll(hub.stores());
            desiredPositions.addAll(hub.stations());

            for (Claim claim : List.copyOf(colony.claims())) {
                String owner = claim.owner().toString();
                if (!owner.equals("folkways_vanilla:bed")
                        && !owner.equals("folkways_vanilla:store")
                        && !owner.equals("folkways_vanilla:station")
                        && !owner.equals("folkways_vanilla:farm")
                        && !owner.equals("folkways_vanilla:forestry")) {
                    continue;
                }
                if (owner.equals("folkways_vanilla:farm") || owner.equals("folkways_vanilla:forestry")) {
                    colony.release(claim.id(), ClaimRelease.LET_GO);
                    continue;
                }
                BlockPos at = claim.site().map(WorldPos::cell)
                        .or(() -> claim.what().singleCell().map(WorldPos::cell))
                        .orElse(null);
                if (at == null || !desiredPositions.contains(at)) {
                    LOG.info("Releasing legacy {} claim {} at {}", owner, claim.id(), at);
                    colony.release(claim.id(), ClaimRelease.LET_GO);
                }
            }

            for (BlockPos bed : hub.bedFeet()) {
                ensureClaimed(level, colony, founder, bed, true);
            }
            for (BlockPos store : hub.stores()) {
                ensureClaimed(level, colony, founder, store, true);
            }
            for (BlockPos station : hub.stations()) {
                ensureClaimed(level, colony, founder, station, false);
            }

            UUID farmDistrictId = districtUuid(hub.id() + "/farm");
            UUID forestryDistrictId = districtUuid(hub.id() + "/forestry");
            Districts.delete(colony, farmDistrictId);
            Districts.delete(colony, forestryDistrictId);
            paint(level, colony, hub.id() + "/farm", hub.farmCells());
            paint(level, colony, hub.id() + "/forestry", hub.forestryCells());

            stockHubContainers(level, hub);

            for (var resident : colony.residents()) {
                if (level.getEntity(resident.id()) instanceof ResidentEntity body) {
                    var role = body.getTags().stream().filter(t -> t.startsWith(ROLE_TAG))
                            .map(t -> t.substring(ROLE_TAG.length())).findFirst().orElse("");
                    if (!role.isEmpty()) {
                        preferWork(body, role);
                        Vec3 homeSpot = ROLE_HOME_SPOTS.get(role);
                        if (homeSpot != null) {
                            body.setDeltaMovement(Vec3.ZERO);
                            body.setPos(homeSpot.x, homeSpot.y, homeSpot.z);
                        }
                    }
                }
            }
        }
    }

    private static void ensureClaimed(ServerLevel level, Colony colony, ServerPlayer founder, BlockPos pos, boolean required) {
        if (!level.isLoaded(pos)) {
            if (required) throw new IllegalStateException("Block chunk not loaded at " + pos.toShortString());
            return;
        }
        WorldPos wp = WorldPos.of(level, pos);
        if (colony.claimAt(wp).isPresent()) {
            return;
        }
        founder.setPos(Vec3.atBottomCenterOf(pos));
        var attempt = MemberToggle.toggleAt(level, colony, pos, founder);
        if (attempt.refusal().isPresent()) {
            String msg = "Station claim rejected at " + pos.toShortString() + " (" + level.getBlockState(pos).getBlock() + "): " + attempt.refusal().get();
            if (required) {
                throw new IllegalStateException(msg);
            }
            LOG.warn(msg);
        }
    }

    private static void stockHubContainers(ServerLevel level, HubSpec hub) {
        if (!hub.stores().isEmpty()) {
            BlockPos primary = hub.stores().getFirst();
            if (level.getBlockEntity(primary) instanceof Container farmStock) {
                ensureMinItem(farmStock, 0, Items.WHEAT_SEEDS, 32);
                ensureMinItem(farmStock, 1, Items.CARROT, 24);
                ensureMinItem(farmStock, 2, Items.POTATO, 24);
                ensureMinItem(farmStock, 3, Items.OAK_SAPLING, 16);
                ensureMinItem(farmStock, 4, Items.BIRCH_SAPLING, 16);
                ensureMinItem(farmStock, 5, Items.BREAD, 64);
                ensureMinItem(farmStock, 6, Items.COAL, 32);
                for (int s = 7; s <= 10; s++) ensureEmptySlotItem(farmStock, s, Items.IRON_HOE);
                for (int s = 11; s <= 14; s++) ensureEmptySlotItem(farmStock, s, Items.IRON_AXE);
            }
        }
        for (int i = 1; i < hub.stores().size(); i++) {
            BlockPos pos = hub.stores().get(i);
            if (level.getBlockEntity(pos) instanceof Container stock) {
                ensureEmptySlotItem(stock, 0, Items.BREAD, 32);
                ensureEmptySlotItem(stock, 1, Items.COAL, 16);
                ensureEmptySlotItem(stock, 2, Items.RAW_IRON, 8);
                ensureEmptySlotItem(stock, 3, Items.WHEAT_SEEDS, 16);
                ensureEmptySlotItem(stock, 4, Items.OAK_SAPLING, 12);
                ensureEmptySlotItem(stock, 5, Items.IRON_AXE, 1);
            }
        }
        for (BlockPos st : hub.stations()) {
            if (level.getBlockEntity(st) instanceof Container furnace) {
                if (furnace.getContainerSize() >= 2) {
                    if (furnace.getItem(0).isEmpty()) furnace.setItem(0, new ItemStack(Items.RAW_IRON, 8));
                    if (furnace.getItem(1).isEmpty()) furnace.setItem(1, new ItemStack(Items.COAL, 8));
                }
            }
        }
    }

    private static void ensureMinItem(Container c, int slot, net.minecraft.world.item.Item item, int minCount) {
        if (slot >= c.getContainerSize()) return;
        ItemStack cur = c.getItem(slot);
        if (cur.isEmpty() || (cur.is(item) && cur.getCount() < minCount)) {
            c.setItem(slot, new ItemStack(item, minCount));
        }
    }

    private static void ensureEmptySlotItem(Container c, int slot, net.minecraft.world.item.Item item) {
        ensureEmptySlotItem(c, slot, item, 1);
    }

    private static void ensureEmptySlotItem(Container c, int slot, net.minecraft.world.item.Item item, int count) {
        if (slot < c.getContainerSize() && c.getItem(slot).isEmpty()) {
            c.setItem(slot, new ItemStack(item, count));
        }
    }

    private Map<String, Colony> seedAll(MinecraftServer server, ServerLevel level) {
        for (HubSpec hub : HUBS) {
            requireEmptySite(level, hub);
        }
        var founder = founderActor(server, level);
        var result = new LinkedHashMap<String, Colony>();
        for (HubSpec hub : HUBS) {
            founder.setPos(Vec3.atBottomCenterOf(hub.origin()));
            Colony colony = Charters.found(founder, hub.title());
            placeSite(level, colony, founder, hub);
            var knownBodies = new LinkedHashSet<UUID>();
            int placed = 0;
            for (var spec : specs.values()) {
                if (!hub.id().equals(spec.hubId())) continue;
                var admitted = Endorsements.called(level, colony, founder, PersonBody.ID);
                if (admitted.refusal().isPresent() || colony.residents().size() != knownBodies.size() + 1) {
                    throw new IllegalStateException("Native admission incomplete at " + spec.roleId());
                }
                var resident = colony.residents().stream()
                        .filter(value -> !knownBodies.contains(value.id()))
                        .findFirst().orElseThrow();
                if (!(level.getEntity(resident.id()) instanceof ResidentEntity body)) {
                    throw new IllegalStateException("Native resident did not load: " + spec.roleId());
                }
                knownBodies.add(body.getUUID());
                body.setPos(hub.origin().getX() + 0.5 + (placed % 3), hub.origin().getY(), hub.origin().getZ() + 0.5 + (placed / 3));
                body.addTag(ROLE_TAG + spec.roleId());
                body.addTag(HUB_TAG + hub.id());
                body.setNames(spec.name(), "");
                preferWork(body, spec.roleId());
                placed++;
            }
            paint(level, colony, hub.id() + "/farm", hub.farmCells());
            paint(level, colony, hub.id() + "/forestry", hub.forestryCells());
            result.put(hub.id(), colony);
        }
        return result;
    }

    private static void requireEmptySite(ServerLevel level, HubSpec hub) {
        AABB box = new AABB(hub.minX() - 2, hub.minY() - 2, hub.minZ() - 2,
                hub.maxX() + 3, hub.maxY() + 3, hub.maxZ() + 3);
        if (!level.getEntitiesOfClass(ResidentEntity.class, box).isEmpty()) {
            throw new IllegalStateException("Hub site already contains native residents: " + hub.id());
        }
    }

    private static void placeSite(ServerLevel level, Colony colony, ServerPlayer founder, HubSpec hub) {
        for (BlockPos bed : hub.bedFeet()) {
            var state = Blocks.RED_BED.defaultBlockState().setValue(BedBlock.FACING, Direction.EAST);
            level.setBlock(bed, state, 2);
            level.setBlock(bed.east(), state.setValue(BedBlock.PART, BedPart.HEAD), 2);
            registerStation(level, colony, founder, bed);
        }
        for (BlockPos st : hub.stores()) {
            registerStation(level, colony, founder, st);
        }
        for (BlockPos f : hub.stations()) {
            registerStation(level, colony, founder, f);
        }
        stockHubContainers(level, hub);
    }

    private static void registerStation(ServerLevel level, Colony colony, ServerPlayer founder, BlockPos pos) {
        founder.setPos(Vec3.atBottomCenterOf(pos));
        if (MemberToggle.toggleAt(level, colony, pos, founder).refusal().isPresent()) {
            throw new IllegalStateException("Native station registration rejected at " + pos.toShortString());
        }
    }

    private static UUID districtUuid(String districtKey) {
        return UUID.nameUUIDFromBytes(("qiandengji:folkways/" + districtKey).getBytes(StandardCharsets.UTF_8));
    }

    private static void paint(ServerLevel level, Colony colony, String districtKey, Set<BlockPos> cells) {
        String kindName = districtKey.endsWith("/farm") ? "farm" : "forestry";
        var kind = DistrictKinds.find(ResourceLocation.parse("folkways_vanilla:" + kindName)).orElseThrow();
        var brush = new LinkedHashSet<SurfaceCell>();
        cells.forEach(cell -> brush.add(new SurfaceCell(cell, Direction.UP)));
        UUID districtId = districtUuid(districtKey);
        var result = Districts.paintSurfaces(level, colony, districtId, kind, new CompoundTag(), 1,
                brush, false, false, false, "", false, reason -> LOG.debug("Folkways district: {}", reason));
        if (!result.applied()) {
            throw new IllegalStateException("Native district rejected: " + districtKey + ": " + result.reason());
        }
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

    private int report(CommandSourceStack source, ServerLevel level, List<Colony> colonies) {
        var residents = new ArrayList<Map<String, Object>>();
        var seen = new LinkedHashSet<String>();
        var colonyMap = new LinkedHashMap<String, String>();
        int totalRegistered = 0;
        boolean allComplete = colonies.size() == HUBS.size();
        for (var colony : colonies) {
            var tag = colony.kept(INSTALL);
            if (!tag.getBoolean("complete")) allComplete = false;
            String hub = tag.getString("hub");
            if (!hub.isBlank()) colonyMap.put(hub, colony.id().toString());
            totalRegistered += colony.residents().size();
            for (var resident : colony.residents()) {
                if (level.getEntity(resident.id()) instanceof ResidentEntity body) {
                    var role = body.getTags().stream().filter(t -> t.startsWith(ROLE_TAG))
                            .map(t -> t.substring(ROLE_TAG.length())).findFirst().orElse("");
                    ResidentSpec spec = specs.get(role);
                    if (spec != null && body.getName().getString().equals(spec.name()) && seen.add(role)) {
                        residents.add(Map.of(
                                "roleId", role,
                                "hub", spec.hubId(),
                                "colonyId", colony.id().toString(),
                                "bodyUuid", body.getUUID().toString(),
                                "name", body.getName().getString(),
                                "x", body.getX(),
                                "y", body.getY(),
                                "z", body.getZ(),
                                "yaw", body.getYRot(),
                                "pitch", body.getXRot()));
                    }
                }
            }
        }
        boolean ready = allComplete && totalRegistered == specs.size() && seen.equals(specs.keySet());
        String primaryColony = colonyMap.getOrDefault("main_city", colonies.getFirst().id().toString());
        var data = new LinkedHashMap<String, Object>();
        data.put("status", ready ? "ready" : "incomplete_or_unloaded");
        data.put("world", WORLD.location().toString());
        data.put("colonyId", primaryColony);
        data.put("colonies", colonyMap);
        data.put("registeredCount", totalRegistered);
        data.put("residents", residents);
        source.sendSuccess(() -> Component.literal("QD_FOLKWAYS_SETTLEMENT " + new Gson().toJson(data)), false);
        return ready ? 1 : 0;
    }

    private static Map<String, ResidentSpec> loadSpecs() {
        var stream = Settlement.class.getResourceAsStream("/resident-cohort.json");
        if (stream == null) throw new IllegalStateException("Missing settlement roster resource");
        try (var reader = new InputStreamReader(stream, StandardCharsets.UTF_8)) {
            var result = new LinkedHashMap<String, ResidentSpec>();
            var names = new LinkedHashSet<String>();
            for (var row : JsonParser.parseReader(reader).getAsJsonObject().getAsJsonArray("residents")) {
                var obj = row.getAsJsonObject();
                String id = obj.get("roleId").getAsString();
                String name = obj.get("name").getAsString();
                String hub = obj.has("hub") ? obj.get("hub").getAsString() : "main_city";
                if (!ROLE_IDS.contains(id) || name.isBlank() || !names.add(name)
                        || (!"main_city".equals(hub) && !"spawn_village".equals(hub))
                        || result.putIfAbsent(id, new ResidentSpec(id, name, hub)) != null) {
                    throw new IllegalStateException("Invalid settlement role entry: " + id);
                }
            }
            if (!result.keySet().equals(ROLE_IDS)) {
                throw new IllegalStateException("Incomplete settlement role design");
            }
            return Map.copyOf(result);
        } catch (IOException | RuntimeException error) {
            throw new IllegalStateException("Cannot load settlement roster resource", error);
        }
    }
}
