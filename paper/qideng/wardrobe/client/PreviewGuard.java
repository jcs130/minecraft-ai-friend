package city.qideng.client.mixin;

import city.qideng.client.Closet;
import com.elfmcys.yesstevemodel.client.gui.button.ModelButton;
import org.spongepowered.asm.mixin.Final;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.Shadow;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfo;

/** Pinned 26.3 native widgets reuse ten preview entities across pages and search results. */
@Mixin(value=ModelButton.class, remap=false)
abstract class PreviewGuard {
    @Shadow @Final private String targetModelId;

    @Inject(method="onPress", at=@At("HEAD"), cancellable=true, remap=false)
    private void qideng$press(CallbackInfo callback){
        if(!Closet.checkPreview((ModelButton)(Object)this,targetModelId,true))callback.cancel();
    }

    @Inject(method="extractContents", at=@At("HEAD"), remap=false)
    private void qideng$preview(CallbackInfo callback){
        Closet.checkPreview((ModelButton)(Object)this,targetModelId,false);
    }
}
