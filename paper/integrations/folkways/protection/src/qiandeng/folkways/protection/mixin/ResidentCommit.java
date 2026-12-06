package qiandeng.folkways.protection.mixin;

import io.github.izakyl.folkways.core.work.api.LaborRefusal;
import io.github.izakyl.folkways.core.work.api.Outcome;
import io.github.izakyl.folkways.core.work.api.WorkAction;
import io.github.izakyl.folkways.core.work.api.Worker;
import io.github.izakyl.folkways.core.work.internal.Commit;
import net.minecraft.server.level.ServerLevel;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfoReturnable;
import qiandeng.folkways.protection.SettlementProtection;

@Mixin(value = Commit.class, remap = false)
abstract class ResidentCommit {
    @Inject(method = "run", at = @At("HEAD"), cancellable = true)
    private static void qiandeng$checkWorker(ServerLevel level, WorkAction action, Worker worker,
            CallbackInfoReturnable<Outcome> result) {
        if (!level.getServer().isSameThread() || !SettlementProtection.ownsBody(level, worker.body())) {
            result.setReturnValue(Outcome.failed(LaborRefusal.PROTECTED_FACILITY));
        }
    }
}
