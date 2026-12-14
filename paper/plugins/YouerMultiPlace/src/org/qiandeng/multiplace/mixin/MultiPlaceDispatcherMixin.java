package org.qiandeng.multiplace.mixin;

import com.mohistmc.youer.eventhandler.dispatcher.BlockEventDispatcher;
import java.util.List;
import net.neoforged.neoforge.event.level.BlockEvent;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfo;
import org.bukkit.block.Block;
import org.bukkit.block.BlockState;
import org.bukkit.entity.Player;
import org.bukkit.inventory.EquipmentSlot;
import org.bukkit.inventory.ItemStack;
import org.qiandeng.multiplace.MultiPlaceSnapshots;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.ModifyArg;

@Mixin(value = BlockEventDispatcher.class, remap = false)
abstract class MultiPlaceDispatcherMixin {
    // Patch only Youer's worldless preimages at the original event construction site.
    // All normal Bukkit/Forge checks, cancellation, order and inventory handling stay intact.
    @ModifyArg(
        method = "onMultiPlace(Lnet/neoforged/neoforge/event/level/BlockEvent$EntityMultiPlaceEvent;)V",
        at = @At(value = "INVOKE", target = "Lorg/bukkit/event/block/BlockMultiPlaceEvent;<init>(Lorg/bukkit/block/Block;Ljava/util/List;Lorg/bukkit/block/Block;Lorg/bukkit/inventory/ItemStack;Lorg/bukkit/entity/Player;ZLorg/bukkit/inventory/EquipmentSlot;)V"),
        index = 1, require = 1, allow = 1, remap = false
    )
    private List<BlockState> qiandeng$bindSnapshots(Block placed, List<BlockState> replaced,
            Block against, ItemStack hand, Player player, boolean canBuild, EquipmentSlot slot) {
        return MultiPlaceSnapshots.bind(placed.getWorld(), replaced);
    }

    // NeoForge calls both parent and child subscribers. The multi event already
    // extends Bukkit BlockPlaceEvent, so normal listeners still run exactly once.
    // Only skip Youer's second Bukkit dispatch; never cancel the NeoForge event here.
    @Inject(
        method = "onBlockPlace(Lnet/neoforged/neoforge/event/level/BlockEvent$EntityPlaceEvent;)V",
        at = @At("HEAD"), cancellable = true, require = 1, allow = 1, remap = false
    )
    private void qiandeng$skipDuplicate(BlockEvent.EntityPlaceEvent event, CallbackInfo callback) {
        if (event instanceof BlockEvent.EntityMultiPlaceEvent) callback.cancel();
    }
}
