package qiandeng.folkways.settlement;

import static qiandeng.folkways.settlement.FoodRules.Job;

import com.mojang.logging.LogUtils;
import io.github.izakyl.folkways.core.build.district.Districts;
import io.github.izakyl.folkways.core.build.district.SurfaceCell;
import io.github.izakyl.folkways.core.colony.api.Colony;
import io.github.izakyl.folkways.core.inventory.api.InventoryFeedback;
import io.github.izakyl.folkways.core.inventory.api.InventorySnapshot;
import io.github.izakyl.folkways.core.inventory.api.Stash;
import io.github.izakyl.folkways.core.inventory.api.StoreRule;
import io.github.izakyl.folkways.core.item.api.Goods;
import io.github.izakyl.folkways.core.item.api.ItemSpec;
import io.github.izakyl.folkways.core.resident.api.Bodies;
import io.github.izakyl.folkways.core.work.api.ReservedInput;
import io.github.izakyl.folkways.core.world.api.WorldPos;
import io.github.izakyl.folkways.vanilla.farming.FarmingContent;
import io.github.izakyl.folkways.vanilla.person.ResidentEntity;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;
import net.minecraft.core.BlockPos;
import net.minecraft.core.Direction;
import net.minecraft.nbt.CompoundTag;
import net.minecraft.server.level.ServerLevel;
import net.minecraft.world.Container;
import net.minecraft.world.item.BoneMealItem;
import net.minecraft.world.item.Item;
import net.minecraft.world.item.ItemStack;
import net.minecraft.world.item.Items;
import net.minecraft.world.item.crafting.CraftingInput;
import net.minecraft.world.item.crafting.RecipeType;
import net.minecraft.world.level.ChunkPos;
import net.minecraft.world.level.block.Block;
import net.minecraft.world.level.block.Blocks;
import net.minecraft.world.level.block.ComposterBlock;
import net.minecraft.world.level.block.CropBlock;
import net.minecraft.world.level.block.FarmBlock;
import net.minecraft.world.level.block.state.BlockState;
import qiandeng.folkways.protection.SettlementProtection;

/** Runs on the server thread. Operates only inside the primary store's own saving chunk. */
final class FoodCycle {
    private static final String JOURNAL = "qiandengji:food_cycle";
    private static final String ROLE = "qd-folkways-role.";
    private static final String HUB = "qd-folkways-hub.";
    private final Map<String, String> attempts = new HashMap<>();
    private boolean enabled = Boolean.parseBoolean(System.getProperty("qiandeng.folkways.food", "true"));
    boolean enabled() { return enabled; }
    void setEnabled(boolean value) { enabled = value; }

    private static Map<String, Object> state(Map<String, Object> data, String state) {
        data.put("state", state);
        return data;
    }

    private record Farmer(String role, ResidentEntity body) {}

    private static Farmer farmer(ServerLevel level, Colony colony, Settlement.HubSpec hub,
            List<String> roles, List<ReservedInput> reserved) {
        for (var resident : colony.residents()) {
            var id = resident.id();
            if (!(level.getEntity(id) instanceof ResidentEntity body) || !SettlementProtection.ownsBody(level, body)
                    || body.isSleeping() || body.isNoAi() || body.isPassenger() || body.getTarget() != null
                    || !level.isPositionEntityTicking(body.blockPosition()) || colony.isCarriedOff(id)
                    || !body.getTags().contains(HUB + hub.id())) continue;
            var pos = body.blockPosition();
            if (pos.getX() < hub.minX() || pos.getX() > hub.maxX() || pos.getY() < hub.minY()
                    || pos.getY() > hub.maxY() || pos.getZ() < hub.minZ() || pos.getZ() > hub.maxZ()) continue;
            var actor = Bodies.of(body).orElse(null);
            // A holding is keyed by *work node*, not resident. Read the body and actual reserved nodes.
            if (actor == null || !FoodRules.mayStaff(actor.doing().map(d -> d.what().toString()).orElse(""),
                            body.getMainHandItem().isEmpty() && body.getOffhandItem().isEmpty())
                    || actor.licences().trade(FarmingContent.trade()).filter(actor.licences()::allows).isEmpty()
                    || reserved.stream().anyMatch(input -> input.resident().filter(id::equals).isPresent()
                        || colony.holder(input.node()).filter(id::equals).isPresent())) continue;
            for (var role : roles) if (body.getTags().contains(ROLE + role)) return new Farmer(role, body);
        }
        return null;
    }

    private static int held(Colony colony, List<ReservedInput> reserved, WorldPos at, Item item) {
        if (StoreRule.reserves(colony.storeRules(at), ItemSpec.of(item))) return Integer.MAX_VALUE;
        var sample = new ItemStack(item);
        long held = 0;
        for (var r : reserved) {
            if (r.store().isPresent() && !at.equals(r.store().get())) continue;
            if (Goods.matches(sample, r.goods()) && r.count() > 0) {
                held += Math.min(r.count(), Integer.MAX_VALUE);
                if (held >= Integer.MAX_VALUE) return Integer.MAX_VALUE;
            }
        }
        return (int) held;
    }

    /** Role-scoped readback of native bodies, never a simulated meal or a claim of who supplied it. */
    private static Map<String, Object> residentFood(ServerLevel level, Colony colony, String hub) {
        var snapshots = new LinkedHashMap<String, Object>();
        for (var r : colony.residents()) {
            if (!(level.getEntity(r.id()) instanceof ResidentEntity body)
                    || !SettlementProtection.ownsBody(level, body) || !body.getTags().contains(HUB + hub)) continue;
            var role = body.getTags().stream().filter(t -> t.startsWith(ROLE)).findFirst();
            var nativeBody = Bodies.of(body);
            if (role.isEmpty() || nativeBody.isEmpty()) continue;
            snapshots.put(role.get().substring(ROLE.length()), Map.of(
                    "foodLevel", body.foodLevel(),
                    "packBread", nativeBody.get().pack().countMatching(i -> plain(i, Items.BREAD)),
                    "packCarrots", nativeBody.get().pack().countMatching(i -> plain(i, Items.CARROT)),
                    "packApples", nativeBody.get().pack().countMatching(i -> plain(i, Items.APPLE)),
                    "doing", nativeBody.get().doing().map(d -> d.what().toString()).orElse("")));
        }
        return snapshots;
    }

    Map<String, Object> inspect(ServerLevel level, Colony colony, Settlement.HubSpec hub,
            UUID districtId, List<String> roles, boolean execute) {
        var result = cycle(level, colony, hub, districtId, roles, execute);
        if (execute) attempts.put(hub.id(), (String) result.get("state"));
        result.put("lastAttempt", attempts.getOrDefault(hub.id(), "none"));
        return result;
    }

    private Map<String, Object> cycle(ServerLevel level, Colony colony, Settlement.HubSpec hub,
            UUID districtId, List<String> roles, boolean execute) {
        var out = new LinkedHashMap<String, Object>();
        out.put("hub", hub.id());
        BlockPos bin = hub.stores().getFirst();
        long chunk = ChunkPos.asLong(bin);
        if (!level.isLoaded(bin) || !level.shouldTickBlocksAt(chunk)) return state(out, "farm_unloaded");
        var at = WorldPos.of(level, bin);
        if (colony.claimAt(at).filter(c -> c.owner().toString().equals("folkways_vanilla:store")
                && c.site().filter(at::equals).isPresent()).isEmpty()) return state(out, "store_claim_mismatch");
        if (!SettlementProtection.mayResolveStock(level, bin)
                || !(level.getBlockEntity(bin) instanceof Container store)) return state(out, "store_protected");
        var blockEntity = level.getBlockEntity(bin);
        var bench = bin.east();
        if (ChunkPos.asLong(bench) != chunk || !level.getBlockState(bench).is(Blocks.CRAFTING_TABLE)) {
            return state(out, "workbench_missing");
        }
        var district = Districts.all(colony).stream().filter(d -> d.id().equals(districtId)
                && d.kind().toString().equals("folkways_vanilla:farm")
                && d.dimension().equals(level.dimension().location())).findFirst();
        if (district.isEmpty()) return state(out, "farm_unregistered");

        var data = blockEntity.getPersistentData();
        CompoundTag original = data.contains(JOURNAL) ? data.getCompound(JOURNAL) : null;
        var ledger = original == null ? new CompoundTag() : original.copy();
        for (var key : List.of("baked", "planted", "harvested", "composted", "fertilized",
                "carrotsReplanted", "carrotsStored",
                "lastTick", "lastRole", "lastJob")) {
            out.put(key, key.startsWith("last") && !key.equals("lastTick") ? ledger.getString(key) : ledger.getLong(key));
        }
        var observed = colony.inventory().snapshot().stores().get(new Stash(at));
        out.put("observation", observed == null ? "missing" : observed.state().name());
        var rules = colony.storeRules(at);
        var reservedInputs = colony.reservedInputs(level);
        Farmer farmer = farmer(level, colony, hub, roles, reservedInputs);
        String role = farmer == null ? "" : farmer.role();
        out.put("farmer", role);
        long tick = level.getGameTime();
        if (execute) {
            if (observed == null || observed.state() != InventorySnapshot.State.OBSERVED || !observed.storage()
                    || !observed.usability().usable()) return state(out, "store_unavailable");
            if (!StoreRule.stores(rules) || !StoreRule.takes(rules)) return state(out, "store_restricted");
            if (farmer == null) return state(out, "farmer_unavailable");
            if (!enabled) return state(out, "disabled");
            if (!FoodRules.due(tick, ledger.contains("lastTick") ? ledger.getLong("lastTick") : -1)) {
                return state(out, "cooldown");
            }
        }
        var inventory = new Plan(store, rules);
        var stock = new FoodRules.Stock(inventory.count(Items.BREAD), inventory.count(Items.WHEAT),
                inventory.count(Items.WHEAT_SEEDS), held(colony, reservedInputs, at, Items.WHEAT),
                held(colony, reservedInputs, at, Items.WHEAT_SEEDS));
        out.put("wheat", stock.wheat()); out.put("bread", stock.bread()); out.put("seeds", stock.seeds());
        int carrots = inventory.count(Items.CARROT);
        boolean localMenu = LocalProduce.defaultMenu(colony);
        out.put("localMenu", localMenu);
        out.put("carrots", carrots);
        out.put("apples", inventory.count(Items.APPLE));
        out.put("wheatHeld", stock.wheatHeld()); out.put("seedsHeld", stock.seedsHeld());
        if (!execute) {
            int reserved = held(colony, reservedInputs, at, Items.BREAD);
            out.put("breadHeld", reserved);
            out.put("unreservedBread", Math.max(0, stock.bread() - reserved));
            out.put("residentFood", residentFood(level, colony, hub.id()));
        }
        var empty = new ArrayList<BlockPos>();
        var ripe = new ArrayList<BlockPos>();
        var growing = new ArrayList<BlockPos>();
        var ripeCarrots = new ArrayList<BlockPos>();
        int growingCarrots = 0;
        for (var dirt : hub.farmCells()) {
            if (ChunkPos.asLong(dirt) != chunk || !district.get().cells().contains(new SurfaceCell(dirt, Direction.UP))) continue;
            var soil = level.getBlockState(dirt);
            if (!soil.is(Blocks.FARMLAND) || soil.getValue(FarmBlock.MOISTURE) < 1) continue;
            var pos = dirt.above();
            var block = level.getBlockState(pos);
            if (block.is(Blocks.AIR) && Blocks.WHEAT.defaultBlockState().canSurvive(level, pos)) empty.add(pos);
            if (block.is(Blocks.WHEAT)) {
                if (((CropBlock) Blocks.WHEAT).isMaxAge(block)) ripe.add(pos);
                else growing.add(pos);
            } else if (block.is(Blocks.CARROTS)) {
                if (((CropBlock) Blocks.CARROTS).isMaxAge(block)) ripeCarrots.add(pos);
                else growingCarrots++;
            }
        }
        out.put("empty", empty.size()); out.put("ripe", ripe.size()); out.put("growing", growing.size());
        out.put("ripeCarrots", ripeCarrots.size()); out.put("growingCarrots", growingCarrots);
        var compost = bin.west();
        var composter = ChunkPos.asLong(compost) == chunk ? level.getBlockState(compost) : null;
        int compostLevel = composter != null && composter.is(Blocks.COMPOSTER)
                && SettlementProtection.mayWriteResidentBlock(level, compost, composter)
                ? composter.getValue(ComposterBlock.LEVEL) : -1;
        out.put("compostLevel", compostLevel);
        if (!execute) {
            if (observed == null || observed.state() != InventorySnapshot.State.OBSERVED || !observed.storage()
                    || !observed.usability().usable()) return state(out, "store_unavailable");
            if (!StoreRule.stores(inventory.rules) || !StoreRule.takes(inventory.rules)) return state(out, "store_restricted");
            if (farmer == null) return state(out, "farmer_unavailable");
            if (!enabled) return state(out, "disabled");
            if (!FoodRules.due(tick, ledger.contains("lastTick") ? ledger.getLong("lastTick") : -1)) return state(out, "cooldown");
        }
        var previous = "baked".equals(ledger.getString("lastJob")) ? Job.BAKE : Job.WAIT;
        Job job = FoodRules.next(stock, hub.isMain(), !empty.isEmpty(), !ripe.isEmpty(),
                !growing.isEmpty(), compostLevel, inventory.room(Items.WHEAT_SEEDS), previous);
        job = FoodRules.withCarrots(job, localMenu && StoreRule.admits(inventory.rules, new ItemStack(Items.CARROT)),
                !ripeCarrots.isEmpty(), carrots, inventory.room(Items.CARROT),
                "carrotsReplanted".equals(ledger.getString("lastJob")));
        out.put("next", job.name().toLowerCase(Locale.ROOT));
        if (job == Job.WAIT || !execute) return state(out, job == Job.WAIT ? "waiting" : "ready");

        BlockPos target = null;
        int carrotGain = 0;
        String key;
        if (job == Job.BAKE) {
            var input = CraftingInput.of(3, 1, List.of(new ItemStack(Items.WHEAT),
                    new ItemStack(Items.WHEAT), new ItemStack(Items.WHEAT)));
            var recipe = level.getRecipeManager().getRecipeFor(RecipeType.CRAFTING, input, level);
            if (recipe.isEmpty() || !recipe.get().id().toString().equals("minecraft:bread")
                    || !ItemStack.matches(recipe.get().value().assemble(input, level.registryAccess()), new ItemStack(Items.BREAD))
                    || recipe.get().value().getRemainingItems(input).stream().anyMatch(i -> !i.isEmpty())) {
                return state(out, "recipe_unavailable");
            }
            if (!inventory.take(Items.WHEAT, 3) || !inventory.add(Items.BREAD, 1)) return state(out, "storage_full");
            key = "baked";
        } else if (job == Job.PLANT) {
            target = empty.getFirst();
            if (!inventory.take(Items.WHEAT_SEEDS, 1)) return state(out, "seed_unavailable");
            key = "planted";
        } else if (job == Job.COMPOST) {
            if (!inventory.take(Items.WHEAT_SEEDS, 1)) return state(out, "seed_unavailable");
            key = "composted";
        } else if (job == Job.FERTILIZE) {
            target = growing.getFirst();
            key = "fertilized";
        } else if (job == Job.CARROTS) {
            target = ripeCarrots.getFirst();
            int yield = 0;
            for (var item : Block.getDrops(level.getBlockState(target), level, target, null)) {
                if (!plain(item, Items.CARROT) || item.getCount() > 5) return state(out, "nonstandard_harvest");
                yield += item.getCount();
            }
            carrotGain = FoodRules.carrotSurplus(yield);
            if (carrotGain < 1) return state(out, "nonstandard_harvest");
            if (!inventory.add(Items.CARROT, carrotGain)) return state(out, "storage_full");
            key = "carrotsReplanted";
        } else {
            target = ripe.getFirst();
            var drops = Block.getDrops(level.getBlockState(target), level, target, null);
            int grain = 0, seeds = 0;
            for (var item : drops) {
                if (plain(item, Items.WHEAT)) grain += item.getCount();
                else if (plain(item, Items.WHEAT_SEEDS)) seeds += item.getCount();
                else return state(out, "nonstandard_harvest");
            }
            if (grain != 1 || seeds > 4) return state(out, "nonstandard_harvest");
            if (seeds == 0 && (stock.spareSeeds() < 1 || !inventory.take(Items.WHEAT_SEEDS, 1))) {
                return state(out, "seed_unavailable");
            }
            if (!inventory.add(Items.WHEAT, grain)
                    || seeds > 1 && !inventory.add(Items.WHEAT_SEEDS, seeds - 1)) return state(out, "storage_full");
            key = "harvested";
        }

        var crop = (CropBlock) (job == Job.CARROTS ? Blocks.CARROTS : Blocks.WHEAT);
        var replanted = crop.defaultBlockState();
        if (target != null && !SettlementProtection.mayWriteResidentBlock(level, target, replanted)) {
            return state(out, "crop_protected");
        }
        if (!inventory.unchanged()) return state(out, "store_changed");
        BlockState before = target == null ? null : level.getBlockState(target);
        if (job == Job.PLANT && !before.is(Blocks.AIR)
                || (job == Job.HARVEST || job == Job.CARROTS) && (!before.is(crop) || !crop.isMaxAge(before))) {
            return state(out, "field_changed");
        }
        try {
            if (job == Job.COMPOST) {
                // insertItem consumes a seed even when the vanilla growth roll misses. A refusal consumes none.
                var seed = new ItemStack(Items.WHEAT_SEEDS);
                ComposterBlock.insertItem(farmer.body(), composter, level, seed, compost);
                if (!seed.isEmpty()) return state(out, "compost_refused");
            } else if (job == Job.FERTILIZE) {
                // Take the actual output through vanilla's hopper port. Never fabricate bone meal.
                var output = ((ComposterBlock) Blocks.COMPOSTER).getContainer(composter, level, compost);
                if (!plain(output.getItem(0), Items.BONE_MEAL)) return state(out, "compost_not_ready");
                var meal = output.removeItem(0, 1);
                var after = level.getBlockState(compost);
                if (!plain(meal, Items.BONE_MEAL) || !after.is(Blocks.COMPOSTER)
                        || after.getValue(ComposterBlock.LEVEL) != 0) throw new IllegalStateException("compost extraction");
                if (!BoneMealItem.growCrop(meal, level, target) || !meal.isEmpty()) {
                    level.setBlock(compost, composter, Block.UPDATE_CLIENTS);
                    return state(out, "fertilizer_refused");
                }
            } else if (target != null && (!level.setBlock(target, replanted, Block.UPDATE_CLIENTS)
                    || !level.getBlockState(target).equals(replanted))) return state(out, "field_changed");
            if (level.getBlockEntity(bin) != blockEntity || !inventory.unchanged()) {
                throw new IllegalStateException("store changed during farm action");
            }
            inventory.apply();
            ledger.putLong(key, ledger.getLong(key) + 1);
            if (carrotGain > 0) ledger.putLong("carrotsStored", ledger.getLong("carrotsStored") + carrotGain);
            ledger.putString("lastJob", key);
            ledger.putString("lastRole", role);
            ledger.putLong("lastTick", tick);
            data.put(JOURNAL, ledger);
            blockEntity.setChanged();
        } catch (RuntimeException error) {
            if (original == null) data.remove(JOURNAL);
            else data.put(JOURNAL, original);
            if (target != null && level.getBlockState(target).is(crop)) level.setBlock(target, before, Block.UPDATE_CLIENTS);
            if ((job == Job.COMPOST || job == Job.FERTILIZE) && level.getBlockState(compost).is(Blocks.COMPOSTER)) {
                level.setBlock(compost, composter, Block.UPDATE_CLIENTS);
            }
            if (level.getBlockEntity(bin) == blockEntity) inventory.rollback();
            throw error;
        }
        InventoryFeedback.store(level, at);
        LogUtils.getLogger().info("QD_FOLKWAYS_FOOD hub={} farmer={} job={} count={} wheat={} seeds={} bread={} carrots={} carrotGain={}",
                hub.id(), role, key, ledger.getLong(key), inventory.count(Items.WHEAT),
                inventory.count(Items.WHEAT_SEEDS), inventory.count(Items.BREAD), inventory.count(Items.CARROT), carrotGain);
        return state(out, key);
    }

    private static boolean plain(ItemStack stack, Item item) {
        return !stack.isEmpty() && ItemStack.isSameItemSameComponents(stack, new ItemStack(item));
    }

    /** Only plain vanilla stack deltas on the already approved physical container. */
    private static final class Plan {
        final Container store;
        final List<StoreRule> rules;
        final List<ItemStack> old = new ArrayList<>(), next = new ArrayList<>();

        Plan(Container store, List<StoreRule> rules) {
            this.store = store;
            this.rules = rules;
            for (int i = 0; i < store.getContainerSize(); i++) {
                old.add(store.getItem(i).copy());
                next.add(store.getItem(i).copy());
            }
        }

        int count(Item type) {
            return next.stream().filter(i -> plain(i, type)).mapToInt(ItemStack::getCount).sum();
        }

        int room(Item type) {
            var item = new ItemStack(type);
            int space = 0;
            for (int i = 0; i < next.size(); i++) {
                var stack = next.get(i);
                if ((stack.isEmpty() || plain(stack, type)) && store.canPlaceItem(i, item)) {
                    space += Math.max(0, store.getMaxStackSize(item) - stack.getCount());
                }
            }
            return space;
        }

        boolean take(Item type, int amount) {
            for (int i = 0; i < next.size() && amount > 0; i++) {
                var stack = next.get(i);
                if (!plain(stack, type)) continue;
                int delta = Math.min(stack.getCount(), amount);
                stack.shrink(delta);
                amount -= delta;
            }
            return amount == 0;
        }

        boolean add(Item type, int amount) {
            var item = new ItemStack(type);
            if (!StoreRule.admits(rules, item)) return false;
            for (int pass = 0; pass < 2; pass++) {
                for (int i = 0; i < next.size(); i++) {
                    var stack = next.get(i);
                    if (pass == 0 ? !plain(stack, type) : !stack.isEmpty()) continue;
                    if (!store.canPlaceItem(i, item)) continue;
                    int delta = Math.min(amount, store.getMaxStackSize(item) - stack.getCount());
                    if (delta <= 0) continue;
                    next.set(i, item.copyWithCount(stack.getCount() + delta));
                    amount -= delta;
                    if (amount == 0) return true;
                }
            }
            return false;
        }

        boolean unchanged() {
            for (int i = 0; i < old.size(); i++) if (!ItemStack.matches(old.get(i), store.getItem(i))) return false;
            return true;
        }

        private final List<Integer> touched = new ArrayList<>();
        void apply() {
            for (int i = 0; i < next.size(); i++) {
                if (ItemStack.matches(old.get(i), next.get(i))) continue;
                if (!ItemStack.matches(store.getItem(i), old.get(i))) throw new IllegalStateException("slot changed");
                touched.add(i);
                store.setItem(i, next.get(i).copy());
                if (!ItemStack.matches(store.getItem(i), next.get(i))) throw new IllegalStateException("slot refused");
            }
        }
        void rollback() {
            for (int i : touched) {
                if (ItemStack.matches(store.getItem(i), next.get(i))) store.setItem(i, old.get(i).copy());
            }
            if (!touched.isEmpty()) store.setChanged();
        }
    }
}
