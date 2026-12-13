import com.dwinovo.lua.LuaSandbox;

import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;

/** Checks native menu refusal and post-close observation in Numen's Lua VM. */
public final class ContainerLuaTest {
    private static final String FIXTURE = """
        local function window(menu, count, side)
            local slots={}
            for _=1,count do slots[#slots+1]={side=side} end
            return {menu=menu,slots=slots}
        end
        local function inventory()
            local current=window('InventoryMenu',4,'grid')
            current.slots[#current.slots+1]={side='result'}
            return current
        end
        local guardedCalls, legacyCalls=0,0
        local current=window('ContainerMerchant',3,'container')
        local n={gui={view=function() return current end, close=function()
            legacyCalls=legacyCalls+1; error('the legacy close must never be called')
        end}}
        local nativeOutcome, nativeMenu, nativeReason='closed','InventoryMenu','closed'
        local nativeCursor, nativeTemporary, nativeSafe=false,false,false
        n.gui.close_if_safe=function(expected)
            assert(type(expected)=='string')
            guardedCalls=guardedCalls+1
            if nativeOutcome=='exception' then error('native callback interrupted') end
            if nativeOutcome=='closed' then current=inventory() end
            return {outcome=nativeOutcome,menu=nativeMenu,open=nativeMenu~='InventoryMenu',
                cursor_occupied=nativeCursor,temporary_slots_occupied=nativeTemporary,
                can_close=nativeSafe,reason=nativeReason}
        end
        local function legacyLookup()
            n.gui.close_if_safe=nil
            setmetatable(n.gui, {__index=function(_, field)
                assert(field=='close_if_safe')
                error('no_function')
            end})
        end
        local function close(menu) method(n,{operation='close',expectedMenu=menu}) end
        """;

    private static void check(String method, String scenario, String expected) throws InterruptedException {
        var printed = new ArrayList<String>();
        var limits = new LuaSandbox.Limits(1_000_000, 10_000_000, 16 << 20, Duration.ofSeconds(10));
        var result = LuaSandbox.builder(limits).print(printed::add).build()
                .start("container", "local method=(function()\n" + method + "\nend)()\n" + FIXTURE + scenario + "\nassert(legacyCalls==0)",
                        List.of(), ignored -> {}).await();
        if (!result.finished() || !printed.equals(List.of("QD_CONTAINER " + expected))) {
            throw new AssertionError(result + " " + printed);
        }
    }

    public static void main(String[] args) throws Exception {
        String method = Files.readString(Path.of(args[0]));
        check(method, "method(n,{operation='status'}); assert(guardedCalls==0)",
                "status observed ContainerMerchant 1 0 0 1 ready_to_close");
        check(method, "close('ContainerMerchant'); assert(guardedCalls==1 and current.menu=='InventoryMenu')",
                "close closed InventoryMenu 0 0 0 0 closed");
        check(method, "nativeOutcome,nativeMenu,nativeReason,nativeSafe='refused','ContainerMerchant','menu_changed',true; close('CraftingMenu'); assert(guardedCalls==1 and current.menu=='ContainerMerchant')",
                "close refused ContainerMerchant 1 0 0 1 menu_changed");
        check(method, "nativeOutcome,nativeMenu,nativeReason,nativeCursor='refused','ContainerMerchant','cursor_occupied',true; current.cursor='minecraft:stone x1'; close('ContainerMerchant'); assert(guardedCalls==1 and current.cursor)",
                "close refused ContainerMerchant 1 1 0 0 cursor_occupied");
        check(method, "nativeOutcome,nativeMenu,nativeReason,nativeTemporary='refused','ContainerMerchant','temporary_slots_occupied',true; local slot=current.slots[1]; slot.item='minecraft:emerald'; slot.count=1; close('ContainerMerchant'); assert(guardedCalls==1 and slot.count==1)",
                "close refused ContainerMerchant 1 0 1 0 temporary_slots_occupied");
        check(method, "current=window('CraftingMenu',9,'grid'); current.slots[10]={side='result',count=1};method(n,{operation='status'}); assert(guardedCalls==0 and current.slots[10].count==1)",
                "status observed CraftingMenu 1 0 1 0 temporary_slots_occupied");
        check(method, "current.slots[3].side='future-slot'; method(n,{operation='status'}); assert(guardedCalls==0)",
                "status observed ContainerMerchant 1 0 0 0 menu_unavailable");
        check(method, "n.gui.close_if_safe=nil; method(n,{operation='status'}); assert(guardedCalls==0)",
                "status observed ContainerMerchant 1 0 0 0 safe_close_unavailable");
        check(method, "n.gui.close_if_safe=nil; close('ContainerMerchant'); assert(guardedCalls==0 and current.menu=='ContainerMerchant')",
                "close refused ContainerMerchant 1 0 0 0 safe_close_unavailable");
        check(method, "legacyLookup(); method(n,{operation='status'}); assert(guardedCalls==0)",
                "status observed ContainerMerchant 1 0 0 0 safe_close_unavailable");
        check(method, "legacyLookup(); close('ContainerMerchant'); assert(guardedCalls==0 and current.menu=='ContainerMerchant')",
                "close refused ContainerMerchant 1 0 0 0 safe_close_unavailable");
        check(method, "current=inventory(); nativeOutcome,nativeReason='unchanged','already_closed'; close('InventoryMenu'); assert(guardedCalls==1)",
                "close unchanged InventoryMenu 0 0 0 0 already_closed");
        check(method, "nativeOutcome='exception'; close('ContainerMerchant'); assert(guardedCalls==1 and current.menu=='ContainerMerchant')",
                "close unconfirmed UnknownMenu 0 0 0 0 close_unconfirmed");
        check(method, "current=window('CraftContainer',45,'container'); method(n,{operation='status'}); assert(guardedCalls==0)",
                "status observed CraftContainer 1 0 0 1 ready_to_close");
        check(method, "current=window('CraftContainer',45,'container'); close('CraftContainer'); assert(guardedCalls==1 and current.menu=='InventoryMenu')",
                "close closed InventoryMenu 0 0 0 0 closed");
        check(method, "current=window('CraftContainer',45,'container'); current.cursor='minecraft:bread x1'; method(n,{operation='status'}); assert(guardedCalls==0)",
                "status observed CraftContainer 1 1 0 0 cursor_occupied");
        check(method, "current=window('CraftContainer',45,'container'); current.slots[1].item='minecraft:bread'; current.slots[1].count=1; method(n,{operation='status'}); assert(guardedCalls==0)",
                "status observed CraftContainer 1 0 0 1 ready_to_close");
        check(method, "current=window('CraftContainer',5,'container'); method(n,{operation='status'}); assert(guardedCalls==0)",
                "status observed CraftContainer 1 0 0 0 unsupported_menu");
        check(method, "current=window('CraftContainer',9,'grid'); method(n,{operation='status'}); assert(guardedCalls==0)",
                "status observed CraftContainer 1 0 0 0 unsupported_menu");
        System.out.println("Native container: 19 Lua sandbox checks passed");
    }
}
