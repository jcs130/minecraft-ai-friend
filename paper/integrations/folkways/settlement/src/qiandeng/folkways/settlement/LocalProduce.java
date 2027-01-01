package qiandeng.folkways.settlement;

import io.github.izakyl.folkways.core.colony.api.Colony;
import io.github.izakyl.folkways.core.front.api.Fronts;
import io.github.izakyl.folkways.core.item.api.ItemSpec;
import io.github.izakyl.folkways.vanilla.person.ResidentEntity;
import io.github.izakyl.folkways.vanilla.person.living.LivingContent;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import net.minecraft.core.component.DataComponents;
import net.minecraft.core.registries.Registries;
import net.minecraft.resources.ResourceLocation;
import net.minecraft.tags.TagKey;
import net.minecraft.world.item.Item;
import net.minecraft.world.item.ItemStack;
import net.minecraft.world.item.Items;
import net.neoforged.neoforge.server.ServerLifecycleHooks;

/** Never change world tags, user settings or the identity of the native delivery. */
public final class LocalProduce {
    private static final ResourceLocation DEFAULT_MENU =
            ResourceLocation.fromNamespaceAndPath("folkways_vanilla", "resident_food");
    private static final TagKey<Item> UNSAFE = TagKey.create(Registries.ITEM,
            ResourceLocation.fromNamespaceAndPath("folkways_vanilla", "unsafe_food"));
    private LocalProduce() {}

    static boolean defaultMenu(Colony colony) {
        if (!Settlement.freshFood()) return false;
        var settings = Fronts.of(colony).settings(LivingContent.ID);
        return LivingContent.WHITELIST.equals(settings.choice(LivingContent.FOOD_MODE.key()))
                && settings.items(LivingContent.FOOD.key()).flatMap(ItemSpec::tag)
                        .filter(tag -> DEFAULT_MENU.equals(tag.location())).isPresent();
    }

    private static boolean safe(ItemStack stack) {
        var properties = stack.getFoodProperties(null);
        // Require unmodified, effect-free produce before proposing a delivery. On consumption the
        // original FoodSafety.usable and Hunger.canEatMeal both still run on the actual stack.
        return properties != null && properties.nutrition() > 0 && properties.effects().isEmpty()
                && !stack.is(UNSAFE) && !stack.has(DataComponents.SUSPICIOUS_STEW_EFFECTS);
    }

    /** Called only after the original order, settlement and recipient have all been verified. */
    public static ItemSpec choices(Colony colony, ItemSpec original) {
        if (!defaultMenu(colony)) return original;
        var choices = new ArrayList<ItemSpec>();
        choices.add(original);
        for (Item item : List.of(Items.CARROT, Items.APPLE)) {
            var stack = new ItemStack(item);
            if (safe(stack)) choices.add(ItemSpec.exact(stack));
        }
        return ItemSpec.anyOf(choices);
    }

    public static boolean accepts(Colony colony, UUID recipient, ItemStack stack) {
        if (!Settlement.freshFood() || !(stack.is(Items.CARROT) || stack.is(Items.APPLE))
                || !ItemStack.isSameItemSameComponents(stack, new ItemStack(stack.getItem()))) return false;
        var server = ServerLifecycleHooks.getCurrentServer();
        if (server == null || !server.isSameThread()) return false;
        var level = server.overworld();
        if (level == null || !(level.getEntity(recipient) instanceof ResidentEntity body)) return false;
        String hub = Settlement.mealHub(level, colony);
        return hub != null && Settlement.mealResident(level, colony, hub, body) && defaultMenu(colony) && safe(stack);
    }
}
