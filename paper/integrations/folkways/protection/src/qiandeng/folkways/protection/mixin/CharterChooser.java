package qiandeng.folkways.protection.mixin;

import net.minecraft.network.chat.Component;
import net.minecraft.server.level.ServerPlayer;
import net.minecraft.world.entity.player.Player;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfo;
import qiandeng.folkways.protection.SettlementProtection;

@Mixin(targets = "io.github.izakyl.folkways.core.front.ui.screen.Chooser", remap = false)
abstract class CharterChooser {
    @Inject(method = "found", at = @At("HEAD"), cancellable = true)
    private void qiandeng$restrictCharterFounding(Player player, CallbackInfo call) {
        if (player instanceof ServerPlayer server && !SettlementProtection.mayFound(server)) {
            server.displayClientMessage(Component.literal("当前为官方 Folkways 居民试点。玩家暂不能登记新的聚落。"), true);
            call.cancel();
        }
    }
}
