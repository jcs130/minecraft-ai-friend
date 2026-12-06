package qiandeng.folkways.protection.mixin;

import io.github.izakyl.folkways.core.facility.api.Ports;
import io.github.izakyl.folkways.core.facility.api.control.Port;
import io.github.izakyl.folkways.core.facility.api.control.ResourceKind;
import io.github.izakyl.folkways.core.world.api.WorldPos;
import java.util.List;
import java.util.Optional;
import net.minecraft.server.level.ServerLevel;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfoReturnable;
import qiandeng.folkways.protection.SettlementProtection;

@Mixin(value = Ports.class, remap = false)
abstract class ResourcePorts {
    @Inject(method = "at(Lnet/minecraft/server/level/ServerLevel;Lio/github/izakyl/folkways/core/world/api/WorldPos;Lio/github/izakyl/folkways/core/facility/api/control/ResourceKind;Ljava/lang/String;)Ljava/util/Optional;",
            at = @At("HEAD"), cancellable = true)
    private static <R> void qiandeng$denyOtherPorts(ServerLevel level, WorldPos position, ResourceKind<R> kind,
            String part, CallbackInfoReturnable<Optional<Port<R>>> result) {
        if (!kind.equals(ResourceKind.ITEM) || !SettlementProtection.mayResolveStock(level, position)) {
            result.setReturnValue(Optional.empty());
        }
    }

    @Inject(method = "of", at = @At("HEAD"), cancellable = true)
    private static <R> void qiandeng$denyOtherPortLists(ServerLevel level, WorldPos position, ResourceKind<R> kind,
            CallbackInfoReturnable<List<Port<R>>> result) {
        if (!kind.equals(ResourceKind.ITEM) || !SettlementProtection.mayResolveStock(level, position)) {
            result.setReturnValue(List.of());
        }
    }
}
