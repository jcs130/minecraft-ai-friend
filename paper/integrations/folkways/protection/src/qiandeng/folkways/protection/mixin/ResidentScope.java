package qiandeng.folkways.protection.mixin;

import io.github.izakyl.folkways.core.world.api.ChangeCauses;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.gen.Accessor;

@Mixin(value = ChangeCauses.class, remap = false)
public interface ResidentScope {
    @Accessor("residentWrites")
    static int active() {
        throw new AssertionError("Folkways resident-scope accessor absent");
    }
}
