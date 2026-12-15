package city.qideng.lab.mixin;

import com.mojang.blaze3d.platform.Window;
import org.lwjgl.sdl.SDLVideo;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.ModifyArg;

/** Keep the isolated integration test window hidden and unfocused from creation. */
@Mixin(Window.class)
abstract class Offscreen {
    @ModifyArg(method="createWindow", at=@At(value="INVOKE",
        target="Lcom/mojang/renderpearl/api/device/GpuBackend;createWindow(Ljava/lang/String;IIJ)J"),
        index=3, require=1)
    private long labFlags(long flags) {
        return flags | SDLVideo.SDL_WINDOW_HIDDEN | SDLVideo.SDL_WINDOW_NOT_FOCUSABLE;
    }
}
