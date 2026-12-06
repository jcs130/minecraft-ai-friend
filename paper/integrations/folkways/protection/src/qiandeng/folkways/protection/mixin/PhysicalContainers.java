package qiandeng.folkways.protection.mixin;

import io.github.izakyl.folkways.core.item.api.Containers;
import java.util.Optional;
import net.minecraft.core.BlockPos;
import net.minecraft.server.level.ServerLevel;
import net.minecraft.world.Container;
import net.minecraft.world.level.Level;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfoReturnable;
import qiandeng.folkways.protection.SettlementProtection;

@Mixin(value = Containers.class, remap = false)
abstract class PhysicalContainers {
    @Inject(method = "at", at = @At("HEAD"), cancellable = true)
    private static void qiandeng$allowDedicatedStockOnly(Level level, BlockPos pos,
            CallbackInfoReturnable<Optional<Container>> result) {
        if (level instanceof ServerLevel server && !SettlementProtection.mayResolveStock(server, pos)) {
            result.setReturnValue(Optional.empty());
        }
    }
}
