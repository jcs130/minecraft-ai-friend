package qiandeng.folkways.protection;

import com.mojang.logging.LogUtils;
import io.github.izakyl.folkways.core.colony.api.Colonies;
import io.github.izakyl.folkways.core.colony.charter.Charters;
import io.github.izakyl.folkways.core.world.api.WorldPos;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.function.Supplier;
import net.minecraft.core.BlockPos;
import net.minecraft.network.chat.Component;
import net.minecraft.server.level.ServerLevel;
import net.minecraft.server.level.ServerPlayer;
import net.minecraft.world.Container;
import net.minecraft.world.InteractionHand;
import net.minecraft.world.InteractionResult;
import net.minecraft.world.SimpleContainer;
import net.minecraft.world.SimpleMenuProvider;
import net.minecraft.world.entity.Entity;
import net.minecraft.world.entity.player.Inventory;
import net.minecraft.world.entity.player.Player;
import net.minecraft.world.inventory.ChestMenu;
import net.minecraft.world.inventory.ClickType;
import net.minecraft.world.inventory.ContainerLevelAccess;
import net.minecraft.world.inventory.CraftingMenu;
import net.minecraft.world.inventory.FurnaceMenu;
import net.minecraft.world.inventory.MenuType;
import net.minecraft.world.inventory.SimpleContainerData;
import net.minecraft.world.item.ItemStack;
import net.minecraft.world.item.crafting.RecipeHolder;
import net.minecraft.world.level.Level;
import net.minecraft.world.level.block.BedBlock;
import net.minecraft.world.level.block.Blocks;
import net.minecraft.world.level.block.ChestBlock;
import net.minecraft.world.level.block.CropBlock;
import net.minecraft.world.level.block.NetherWartBlock;
import net.minecraft.world.level.block.SweetBerryBushBlock;
import net.minecraft.world.level.block.entity.AbstractFurnaceBlockEntity;
import net.minecraft.world.level.block.entity.BarrelBlockEntity;
import net.minecraft.world.level.block.entity.ChestBlockEntity;
import net.minecraft.world.level.block.state.BlockState;
import net.minecraft.world.level.block.state.properties.ChestType;
import net.neoforged.bus.api.EventPriority;
import net.neoforged.fml.common.Mod;
import net.neoforged.neoforge.common.NeoForge;
import net.neoforged.neoforge.event.entity.EntityMobGriefingEvent;
import net.neoforged.neoforge.event.entity.EntityTravelToDimensionEvent;
import net.neoforged.neoforge.event.entity.living.LivingIncomingDamageEvent;
import net.neoforged.neoforge.event.entity.player.PlayerInteractEvent;
import net.neoforged.neoforge.event.level.BlockEvent;
import net.neoforged.neoforge.event.level.ExplosionEvent;
import net.neoforged.neoforge.event.server.ServerStoppedEvent;
import org.slf4j.Logger;
import qiandeng.folkways.protection.mixin.FurnaceReadback;

@Mod("qiandeng_folkways_protection")
public final class SettlementProtection {
    private static final Logger LOGGER = LogUtils.getLogger();
    private static final UUID FOUNDER = UUID.fromString("c7c6793d-1b47-4c67-99d9-f232d80c0ecb");
    private static final int TOTAL_RESIDENTS = 12;
    private static final long NOTICE_COOLDOWN_MS = 3000L;
    private static final Map<UUID, Long> LAST_NOTICE_MS = new ConcurrentHashMap<>();

    private record Binding(ServerLevel level, Map<UUID, Set<UUID>> colonyBodies, Set<UUID> allBodies) {}

    private static volatile Binding binding;
    private static ServerLevel provisioning;

    public SettlementProtection() {
        NeoForge.EVENT_BUS.addListener(EventPriority.HIGHEST, SettlementProtection::breakBlock);
        NeoForge.EVENT_BUS.addListener(EventPriority.HIGHEST, SettlementProtection::placeBlock);
        NeoForge.EVENT_BUS.addListener(EventPriority.HIGHEST, SettlementProtection::openFacility);
        NeoForge.EVENT_BUS.addListener(EventPriority.HIGHEST, SettlementProtection::mobGrief);
        NeoForge.EVENT_BUS.addListener(EventPriority.HIGHEST, SettlementProtection::protectResidents);
        NeoForge.EVENT_BUS.addListener(EventPriority.HIGHEST, SettlementProtection::protectDimension);
        NeoForge.EVENT_BUS.addListener(EventPriority.HIGHEST, SettlementProtection::explode);
        NeoForge.EVENT_BUS.addListener(SettlementProtection::stopped);
    }

    public static <T> T provisioning(ServerLevel level, Supplier<T> work) {
        requireSettlementThread(level);
        if (binding != null || provisioning != null) {
            throw new IllegalStateException("Settlement provisioning is already active or complete");
        }
        provisioning = level;
        try {
            return work.get();
        } finally {
            provisioning = null;
        }
    }

    public static void bind(ServerLevel level, UUID colonyId, Set<UUID> residentIds) {
        bindAll(level, Map.of(colonyId, residentIds));
    }

    public static void bindAll(ServerLevel level, Map<UUID, Set<UUID>> expectedByColony) {
        requireSettlementThread(level);
        int total = expectedByColony.values().stream().mapToInt(Set::size).sum();
        if (binding != null || expectedByColony.isEmpty() || total != TOTAL_RESIDENTS) {
            throw new IllegalStateException("Expected twelve-resident Folkways settlement binding");
        }
        var colonies = Colonies.all(level.getServer());
        if (colonies.size() != expectedByColony.size()) {
            throw new IllegalStateException("Colony count does not match Folkways hubs: " + colonies.size());
        }
        var allBodies = new HashSet<UUID>();
        var copied = new HashMap<UUID, Set<UUID>>();
        for (var colony : colonies) {
            Set<UUID> expectedIds = expectedByColony.get(colony.id());
            if (expectedIds == null) {
                throw new IllegalStateException("Unexpected Folkways colony: " + colony.id());
            }
            Set<UUID> actual = new HashSet<>();
            colony.residents().forEach(resident -> actual.add(resident.id()));
            var charter = Charters.of(level.getServer(), colony);
            if (!actual.equals(expectedIds) || charter.members().size() != 1
                    || !charter.members().contains(FOUNDER) || charter.founder().filter(FOUNDER::equals).isEmpty()
                    || charter.team().isPresent()) {
                throw new IllegalStateException("Colony roster or keeper policy does not match: " + colony.id());
            }
            for (UUID id : actual) {
                if (!allBodies.add(id)) {
                    throw new IllegalStateException("Duplicate resident body across Folkways colonies: " + id);
                }
            }
            copied.put(colony.id(), Set.copyOf(actual));
        }
        binding = new Binding(level, Map.copyOf(copied), Set.copyOf(allBodies));
    }

    public static boolean mayFound(ServerPlayer player) {
        return player.level() == provisioning && player.getServer().isSameThread() && FOUNDER.equals(player.getUUID())
            && player.getServer().getPlayerList().getPlayer(player.getUUID()) == null;
    }

    public static boolean ownsBody(ServerLevel level, Entity body) {
        Binding current = binding;
        return current != null && current.level == level && body.level() == level
            && body.isAlive() && !body.isRemoved() && current.allBodies.contains(body.getUUID());
    }

    public static boolean mayWriteResidentBlock(ServerLevel level, BlockPos block, BlockState replacement) {
        Binding current = binding;
        if (current == null || current.level != level || !level.getServer().isSameThread()
                || !Site.workCell(block.getX(), block.getY(), block.getZ())
                || !level.isLoaded(block) || stockCell(block)) {
            return false;
        }
        if (level.getBlockEntity(block) == null) {
            return !replacement.hasBlockEntity();
        }
        var prior = level.getBlockState(block);
        return prior.getBlock() instanceof BedBlock && replacement.is(prior.getBlock())
            && prior.setValue(BedBlock.OCCUPIED, replacement.getValue(BedBlock.OCCUPIED)).equals(replacement);
    }

    public static boolean mayResolveStock(ServerLevel level, WorldPos position) {
        return position.in(level.dimension()) && mayResolveStock(level, position.cell());
    }

    public static boolean mayResolveStock(ServerLevel level, BlockPos block) {
        if (!level.getServer().isSameThread() || !level.isLoaded(block)) {
            return false;
        }
        Binding current = binding;
        if (level != provisioning && (current == null || current.level != level)) {
            return false;
        }
        var state = level.getBlockState(block);
        var blockEntity = level.getBlockEntity(block);
        if (Site.chest(block.getX(), block.getY(), block.getZ())) {
            if (state.is(Blocks.CHEST) && state.getValue(ChestBlock.TYPE) == ChestType.SINGLE
                    && blockEntity instanceof ChestBlockEntity chest && chest.getLootTable() == null) {
                return true;
            }
            return state.is(Blocks.BARREL) && blockEntity instanceof BarrelBlockEntity barrel && barrel.getLootTable() == null;
        }
        return Site.furnace(block.getX(), block.getY(), block.getZ())
                && (state.is(Blocks.FURNACE) || state.is(Blocks.BLAST_FURNACE) || state.is(Blocks.SMOKER))
                && blockEntity instanceof AbstractFurnaceBlockEntity;
    }

    private static boolean settlementLevel(Level level) {
        return level instanceof ServerLevel && level.dimension().location().toString().equals(Site.LEVEL);
    }

    private static boolean inProtectedWorkyard(Object level, BlockPos pos) {
        return level instanceof Level l && settlementLevel(l) && Site.protectedCell(pos.getX(), pos.getY(), pos.getZ());
    }

    private static boolean stockCell(BlockPos block) {
        int x = block.getX(), y = block.getY(), z = block.getZ();
        return Site.chest(x, y, z) || Site.furnace(x, y, z);
    }

    private static void requireSettlementThread(ServerLevel level) {
        if (!settlementLevel(level) || !level.getServer().isSameThread()) {
            throw new IllegalStateException("Folkways requires the Overworld level and server thread");
        }
    }

    private static void notifyDenied(Player player, String message) {
        if (!(player instanceof ServerPlayer sp)) return;
        long now = System.currentTimeMillis();
        Long prev = LAST_NOTICE_MS.get(sp.getUUID());
        if (prev != null && now - prev < NOTICE_COOLDOWN_MS) return;
        if (LAST_NOTICE_MS.size() > 256) LAST_NOTICE_MS.clear();
        LAST_NOTICE_MS.put(sp.getUUID(), now);
        sp.sendSystemMessage(Component.literal(message));
    }

    private static boolean isMatureHarvestableCrop(BlockState state) {
        if (state.getBlock() instanceof CropBlock crop) return crop.isMaxAge(state);
        if (state.getBlock() instanceof NetherWartBlock) return state.getValue(NetherWartBlock.AGE) >= NetherWartBlock.MAX_AGE;
        if (state.getBlock() instanceof SweetBerryBushBlock) return state.getValue(SweetBerryBushBlock.AGE) >= SweetBerryBushBlock.MAX_AGE;
        return false;
    }

    private static boolean isImmatureCrop(BlockState state) {
        if (state.getBlock() instanceof CropBlock crop) return !crop.isMaxAge(state);
        if (state.getBlock() instanceof NetherWartBlock) return state.getValue(NetherWartBlock.AGE) < NetherWartBlock.MAX_AGE;
        if (state.getBlock() instanceof SweetBerryBushBlock) return state.getValue(SweetBerryBushBlock.AGE) < SweetBerryBushBlock.MAX_AGE;
        return false;
    }

    private static void breakBlock(BlockEvent.BreakEvent event) {
        if (!inProtectedWorkyard(event.getLevel(), event.getPos())) {
            return;
        }
        BlockState state = event.getState();
        if (isMatureHarvestableCrop(state)) {
            return; // Option A: allow harvesting mature crops in village farms
        }
        event.setCanceled(true);
        if (isImmatureCrop(state)) {
            notifyDenied(event.getPlayer(), "§e【农田保护】作物尚未成熟，请等待成熟后再收割；成熟后可直接采收并补种。");
        } else {
            notifyDenied(event.getPlayer(), "§e【工坊保护】建筑、箱子、耕地与工坊设施受保护；农田仅允许采收成熟作物并补种，自由采挖或建家请前往村外或 /warp homestead（先用 /mycli protect 查询）。");
        }
    }

    private static void placeBlock(BlockEvent.EntityPlaceEvent event) {
        if (!inProtectedWorkyard(event.getLevel(), event.getPos())) {
            return;
        }
        BlockState placed = event.getPlacedBlock();
        BlockState below = event.getLevel().getBlockState(event.getPos().below());
        if (placed.getBlock() instanceof CropBlock && below.is(Blocks.FARMLAND)) {
            return; // Option A: allow replanting crops on existing farmland
        }
        event.setCanceled(true);
        if (event.getEntity() instanceof Player player) {
            notifyDenied(player, "§e【工坊保护】此处仅允许在耕地上补种作物；自由建造请前往村外或 /warp homestead（先用 /mycli protect 查询）。");
        }
    }

    private static void openFacility(PlayerInteractEvent.RightClickBlock event) {
        if (!(event.getLevel() instanceof ServerLevel level) || !settlementLevel(level)) {
            return;
        }
        BlockPos at = event.getPos();
        Site.Bounds site = Site.facilityAt(at.getX(), at.getY(), at.getZ());
        if (site == null) {
            return;
        }
        boolean stock = site.stockCell(at.getX(), at.getY(), at.getZ());
        boolean workbench = site.workbench(at.getX(), at.getY(), at.getZ())
                && level.getBlockState(at).is(Blocks.CRAFTING_TABLE);
        if (!stock && !workbench) {
            return;
        }

        // The colony's inventories stay closed. Only a detached display leaves this guard.
        event.setCancellationResult(InteractionResult.SUCCESS);
        event.setCanceled(true);
        if (event.getHand() != InteractionHand.MAIN_HAND
                || !(event.getEntity() instanceof ServerPlayer player) || player.isSpectator()) {
            return;
        }
        Binding current = binding;
        if (current == null || current.level != level || !level.getServer().isSameThread() || !level.isLoaded(at)) {
            player.sendSystemMessage(Component.literal(site.title() + "的设施尚未就绪。"));
            return;
        }
        if (workbench) {
            player.openMenu(new SimpleMenuProvider(
                    (id, inventory, ignored) -> new CraftingMenu(id, inventory, ContainerLevelAccess.create(level, at)),
                    Component.literal(site.title() + "工作台")));
            return;
        }
        if (!mayResolveStock(level, at) || !(level.getBlockEntity(at) instanceof Container inventory)) {
            player.sendSystemMessage(Component.literal(site.title() + "的生产库存暂时无法查看。"));
            return;
        }
        if (inventory instanceof AbstractFurnaceBlockEntity furnace) {
            var snapshot = new SimpleContainer(3);
            for (int slot = 0; slot < Math.min(inventory.getContainerSize(), 3); slot++) {
                snapshot.setItem(slot, inventory.getItem(slot).copy());
            }
            var progress = new SimpleContainerData(FurnaceMenu.DATA_COUNT);
            var active = ((FurnaceReadback) furnace).qiandengji$furnaceProgress();
            for (int index = 0; index < progress.getCount(); index++) {
                progress.set(index, active.get(index));
            }
            player.openMenu(new SimpleMenuProvider(
                    (id, slots, ignored) -> new FurnaceSnapshotMenu(id, slots, snapshot, progress, level, at),
                    Component.literal(site.title() + "熔炉 · 仅查看")));
            return;
        }
        var snapshot = new SimpleContainer(27);
        for (int slot = 0; slot < Math.min(inventory.getContainerSize(), snapshot.getContainerSize()); slot++) {
            snapshot.setItem(slot, inventory.getItem(slot).copy());
        }
        player.openMenu(new SimpleMenuProvider(
                (id, slots, ignored) -> new StockSnapshotMenu(id, slots, snapshot, level, at),
                Component.literal(site.title() + "生产仓 · 仅查看")));
    }

    private static final class StockSnapshotMenu extends ChestMenu {
        private final ServerLevel level;
        private final BlockPos at;
        private boolean explained;

        StockSnapshotMenu(int id, Inventory slots, Container snapshot, ServerLevel level, BlockPos at) {
            super(MenuType.GENERIC_9x3, id, slots, snapshot, 3);
            this.level = level;
            this.at = at.immutable();
        }

        @Override
        public boolean stillValid(Player player) {
            return player.level() == level && player.distanceToSqr(at.getCenter()) <= 64 && mayResolveStock(level, at);
        }

        @Override
        public void clicked(int slot, int button, ClickType type, Player player) {
            if (!explained) {
                explained = true;
                player.displayClientMessage(Component.literal("生产库存仅供查看，不能取放物品。"), false);
            }
            broadcastFullState();
        }

        @Override
        public ItemStack quickMoveStack(Player player, int slot) {
            return ItemStack.EMPTY;
        }
    }

    private static final class FurnaceSnapshotMenu extends FurnaceMenu {
        private final ServerLevel level;
        private final BlockPos at;
        private boolean explained;

        FurnaceSnapshotMenu(int id, Inventory slots, Container snapshot, SimpleContainerData progress,
                            ServerLevel level, BlockPos at) {
            super(id, slots, snapshot, progress);
            this.level = level;
            this.at = at.immutable();
        }

        @Override
        public boolean stillValid(Player player) {
            return player.level() == level && player.distanceToSqr(at.getCenter()) <= 64 && mayResolveStock(level, at);
        }

        @Override
        public void clicked(int slot, int button, ClickType type, Player player) {
            if (!explained) {
                explained = true;
                player.displayClientMessage(Component.literal("生产库存仅供查看，不能取放物品。"), false);
            }
            broadcastFullState();
        }

        @Override
        public ItemStack quickMoveStack(Player player, int slot) {
            return ItemStack.EMPTY;
        }

        @Override
        public void handlePlacement(boolean max, RecipeHolder<?> recipe, ServerPlayer player) {
            broadcastFullState();
        }
    }

    private static void mobGrief(EntityMobGriefingEvent event) {
        var entity = event.getEntity();
        if (entity != null && settlementLevel(entity.level())
                && Site.nearWorkyard(entity.getX(), entity.getY(), entity.getZ(), 24.0)) {
            event.setCanGrief(false);
        }
    }

    private static void protectResidents(LivingIncomingDamageEvent event) {
        var resident = event.getEntity();
        if (resident.level() instanceof ServerLevel level && ownsBody(level, resident)) {
            event.setCanceled(true);
        }
    }

    private static void protectDimension(EntityTravelToDimensionEvent event) {
        var resident = event.getEntity();
        if (resident.level() instanceof ServerLevel level && ownsBody(level, resident)) {
            event.setCanceled(true);
        }
    }

    private static void explode(ExplosionEvent.Detonate event) {
        if (settlementLevel(event.getLevel())) {
            event.getAffectedBlocks().removeIf(pos -> Site.protectedCell(pos.getX(), pos.getY(), pos.getZ()));
        }
    }

    private static void stopped(ServerStoppedEvent event) {
        binding = null;
        provisioning = null;
        LAST_NOTICE_MS.clear();
    }
}
