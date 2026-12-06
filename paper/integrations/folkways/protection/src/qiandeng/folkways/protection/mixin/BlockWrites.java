package qiandeng.folkways.protection.mixin;

import net.minecraft.core.BlockPos;
import net.minecraft.server.level.ServerLevel;
import net.minecraft.world.level.Level;
import net.minecraft.world.level.block.state.BlockState;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfoReturnable;
import qiandeng.folkways.protection.SettlementProtection;

@Mixin(Level.class)
abstract class BlockWrites {
    @Inject(method = "setBlock(Lnet/minecraft/core/BlockPos;Lnet/minecraft/world/level/block/state/BlockState;II)Z",
            at = @At("HEAD"), cancellable = true, remap = false)
    private void qiandeng$checkResidentWrite(BlockPos pos, BlockState state, int flags, int recursion,
            CallbackInfoReturnable<Boolean> result) {
        if ((Object) this instanceof ServerLevel level && level.getServer().isSameThread()
                && ResidentScope.active() > 0 && !SettlementProtection.mayWriteResidentBlock(level, pos, state)) {
            result.setReturnValue(false);
        }
    }
}
