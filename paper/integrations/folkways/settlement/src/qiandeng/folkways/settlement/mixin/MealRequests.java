package qiandeng.folkways.settlement.mixin;

import io.github.izakyl.folkways.core.colony.api.Colony;
import io.github.izakyl.folkways.core.colony.api.ColonyView;
import io.github.izakyl.folkways.core.colony.api.Sweep;
import io.github.izakyl.folkways.core.facility.api.control.SlotSnapshot;
import io.github.izakyl.folkways.core.inventory.api.InventorySnapshot;
import io.github.izakyl.folkways.core.item.api.ItemSpec;
import io.github.izakyl.folkways.core.plan.api.Delivery;
import io.github.izakyl.folkways.core.plan.api.Grown;
import io.github.izakyl.folkways.core.work.api.Need;
import io.github.izakyl.folkways.core.work.api.WorkSite;
import io.github.izakyl.folkways.vanilla.person.ResidentEntity;
import io.github.izakyl.folkways.vanilla.person.living.LivingContent;
import java.util.ArrayList;
import java.util.List;
import java.util.TreeMap;
import java.util.UUID;
import net.minecraft.world.entity.LivingEntity;
import net.minecraft.world.food.FoodProperties;
import net.minecraft.world.item.ItemStack;
import org.spongepowered.asm.mixin.Final;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.Shadow;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfoReturnable;
import qiandeng.folkways.settlement.FoodRules;
import qiandeng.folkways.settlement.LocalProduce;
import qiandeng.folkways.settlement.Settlement;

@Mixin(targets = "io.github.izakyl.folkways.vanilla.person.living.LivingPresence", remap = false)
abstract class MealRequests {
    @Shadow @Final private Colony colony;
    @Shadow @Final private Sweep sweep;
    @Shadow private static UUID idOf(UUID resident, ItemSpec spec) { throw new AssertionError(); }
    @Shadow private int nourishing(List<SlotSnapshot> pack, ItemSpec spec, LivingEntity entity) {
        throw new AssertionError();
    }

    // This call site follows FoodSafety.usable and Hunger.canEatMeal, immediately before
    // the whitelist test. Keep all vanilla and Folkways eligibility checks in place.
    @Inject(method = "wouldEat(Ljava/util/UUID;Lnet/minecraft/world/item/ItemStack;Lnet/minecraft/world/food/FoodProperties;)Z",
            at = @At(value = "INVOKE", target = "Lio/github/izakyl/folkways/vanilla/person/living/FoodSafety;matches(Lio/github/izakyl/folkways/core/front/api/Settings;Lnet/minecraft/world/item/ItemStack;)Z"),
            cancellable = true)
    private void qiandeng$localFood(UUID recipient, ItemStack stack, FoodProperties food,
            CallbackInfoReturnable<Boolean> callback) {
        if (LocalProduce.accepts(colony, recipient, stack)) callback.setReturnValue(true);
    }

    @Inject(method = "goals", at = @At("RETURN"), cancellable = true)
    private void qiandeng$portion(ColonyView view, CallbackInfoReturnable<List<Grown>> callback) {
        var goals = callback.getReturnValue();
        if (goals.isEmpty()) return;
        var level = view.level();
        String hub = Settlement.mealHub(level, colony);
        if (hub == null) return;
        var live = ((MealSweepAccess) (Object) sweep).qiandeng$asking().live();
        var inventory = colony.inventory().snapshot();
        var unchanged = new ArrayList<Grown>();
        var singles = new TreeMap<Long, Grown>();
        int deferred = 0, existing = 0;
        long largest = 0;
        long now = level.getGameTime();
        for (int i = 0; i < goals.size(); i++) {
            var goal = goals.get(i);
            // Dining table service and non-personal work are never part of this policy.
            if (goal.nodes().size() != 1 || !goal.links().isEmpty() || !goal.follows().isEmpty()
                    || !goal.workerGroups().isEmpty() || goal.facility().isPresent()
                    || !(goal.nodes().getFirst() instanceof Delivery order)
                    || order.source().isPresent() || order.destination().isPresent()
                    || !order.goods().carried() || !LivingContent.ID.equals(order.spec().owner())
                    || !(order.spec().site() instanceof WorkSite.AtEntity to) || !to.where().in(level)
                    || !order.spec().id().equals(idOf(to.entity(), order.goods().spec()))
                    || !(level.getEntity(to.entity()) instanceof ResidentEntity body)
                    || !Settlement.mealResident(level, colony, hub, body)) {
                unchanged.add(goal);
                continue;
            }
            var resident = inventory.residents().get(to.entity());
            boolean observed = resident != null && resident.state() == InventorySnapshot.State.OBSERVED;
            boolean pending = live.contains(order.spec().id());
            if (pending) existing++;
            var goods = order.goods();
            var choices = observed && !pending ? LocalProduce.choices(colony, goods.spec()) : goods.spec();
            int packed = observed && !pending ? nourishing(resident.pack(), choices, body) : -1;
            largest = Math.max(largest, goods.count());
            switch (FoodRules.meal(observed, pending, goods.count(), body.foodLevel(), packed)) {
                case ORIGINAL -> unchanged.add(goal);
                case DEFER -> deferred++;
                case SINGLE -> {
                    // Keep the exact worker constraints, location, original ID and callback.
                    var meal = new Delivery(order.spec(), new Need(choices, 1L, goods.carried()),
                            order.arrived(), order.source(), order.destination());
                    singles.put(FoodRules.mealOrder(body.foodLevel(), i, goals.size(), now), Grown.of(meal));
                }
            }
        }
        Settlement.noteMealPlan(hub, now, singles.size(), deferred, existing, largest);
        if (!singles.isEmpty() || deferred > 0) {
            unchanged.addAll(singles.values());
            callback.setReturnValue(List.copyOf(unchanged));
        }
    }
}
