package city.qideng.lab;

import dev.isxander.sdl.*;
import static dev.isxander.sdl.SdlGamepad.*;
import java.nio.file.*;
import java.util.ServiceLoader;
import java.security.MessageDigest;
import java.util.HexFormat;

/** In-process SDL device. Connect to the pinned mod's own SDL, distinct from the game's SDL. */
public final class TestGamepad implements LabPad {
    private Sdl api;
    private SdlJoystickId id;
    private int held=-1,ticks;
    private SdlJoystickHandle device;
    public void connect() {
        if(device!=null || !Boolean.getBoolean("lab.controller")) throw new IllegalStateException();
        try(var dlls=Files.list(Path.of(System.getProperty("java.io.tmpdir")))) {
            var matches=dlls.filter(p->p.getFileName().toString().matches("controlify-native-[0-9]+SDL3[.]dll")).toList();
            if(matches.size()!=1) throw new IllegalStateException("expected pinned SDL");
            var dll=matches.getFirst();
            var hash=MessageDigest.getInstance("SHA-256").digest(Files.readAllBytes(dll));
            if(!"1e693a6aad0915e84a0595c26e1fde9f98343128db81d7bfaf62843e7edb2112".equals(HexFormat.of().formatHex(hash)))
                throw new IllegalStateException("unexpected SDL");
            api=ServiceLoader.load(SdlLoader.class).findFirst().orElseThrow().create(dll);
        } catch(Exception e) { throw new IllegalStateException(e); }
        var desc=new SdlVirtualJoystickDesc(SdlJoystick.SDL_JOYSTICK_TYPE_GAMEPAD,0,0,6,15,0,0,32767,63,
            "Qideng Lab Gamepad",null,null,null,null,null,null,null,null,null,null,null);
        id=api.joystick().SDL_AttachVirtualJoystick(desc);
        if(id==null || !api.gamepad().SDL_IsGamepad(id) || (device=api.joystick().SDL_OpenJoystick(id))==null)
            throw new IllegalStateException("unrecognized virtual gamepad");
        api.joystick().SDL_SetJoystickVirtualAxis(device,4,Short.MIN_VALUE);
        api.joystick().SDL_SetJoystickVirtualAxis(device,5,Short.MIN_VALUE);
    }
    public void press(String choice) {
        if(device==null || held!=-1 || !api.joystick().SDL_IsJoystickVirtual(id)) throw new IllegalStateException();
        held=switch(choice) {
            case "joy-up" -> SDL_GAMEPAD_BUTTON_DPAD_UP;
            case "joy-down" -> SDL_GAMEPAD_BUTTON_DPAD_DOWN;
            case "joy-left" -> SDL_GAMEPAD_BUTTON_DPAD_LEFT;
            case "joy-right" -> SDL_GAMEPAD_BUTTON_DPAD_RIGHT;
            case "joy-x" -> SDL_GAMEPAD_BUTTON_WEST;
            case "joy-a" -> SDL_GAMEPAD_BUTTON_SOUTH;
            case "joy-b" -> SDL_GAMEPAD_BUTTON_EAST;
            default -> throw new IllegalArgumentException();
        };
        if(!api.joystick().SDL_SetJoystickVirtualButton(device,held,true)) throw new IllegalStateException("button");
        ticks=2;
    }
    public void tick() {
        if(held!=-1 && --ticks<=0) {
            api.joystick().SDL_SetJoystickVirtualButton(device,held,false);
            held=-1;
        }
    }
    public void close() {
        if(device==null) return;
        api.joystick().SDL_CloseJoystick(device);
        api.joystick().SDL_DetachVirtualJoystick(id);
        device=null;
    }
}
