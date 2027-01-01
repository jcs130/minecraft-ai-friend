package qiandeng.folkways.settlement.mixin;

import io.github.izakyl.folkways.core.colony.api.Asking;
import io.github.izakyl.folkways.core.colony.api.Sweep;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.gen.Accessor;

/** Read the original live work IDs. Never withdraw or resubmit a native order. */
@Mixin(value = Sweep.class, remap = false)
public interface MealSweepAccess {
    @Accessor("asking") Asking qiandeng$asking();
}
