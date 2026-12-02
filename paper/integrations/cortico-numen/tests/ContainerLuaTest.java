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
        local closes=0
        local current=window('ContainerMerchant',3,'container')
        local closeReturns=false
        local n={gui={view=function() return current end, close=function()
            closes=closes+1
            if closeReturns then return false end
            current=inventory()
            return true
        end}}
        local function close(menu) method(n,{operation='close',expectedMenu=menu}) end
        """;

    private static void check(String method, String scenario, String expected) throws InterruptedException {
        var printed = new ArrayList<String>();
        var limits = new LuaSandbox.Limits(1_000_000, 10_000_000, 16 << 20, Duration.ofSeconds(10));
        var result = LuaSandbox.builder(limits).print(printed::add).build()
                .start("container", "local method=(function()\n" + method + "\nend)()\n" + FIXTURE + scenario,
                        List.of(), ignored -> {}).await();
        if (!result.finished() || !printed.equals(List.of("QD_CONTAINER " + expected))) {
            throw new AssertionError(result + " " + printed);
        }
    }

    public static void main(String[] args) throws Exception {
        String method = Files.readString(Path.of(args[0]));
        check(method, "method(n,{operation='status'}); assert(closes==0)",
                "status observed ContainerMerchant 1 0 0 1 ready_to_close");
        check(method, "close('ContainerMerchant'); assert(closes==1 and current.menu=='InventoryMenu')",
                "close closed InventoryMenu 0 0 0 0 closed");
        check(method, "close('CraftingMenu'); assert(closes==0 and current.menu=='ContainerMerchant')",
                "close refused ContainerMerchant 1 0 0 1 menu_changed");
        check(method, "current.cursor='minecraft:stone x1'; close('ContainerMerchant'); assert(closes==0 and current.cursor)",
                "close refused ContainerMerchant 1 1 0 0 cursor_occupied");
        check(method, "local slot=current.slots[1]; slot.item='minecraft:emerald'; slot.count=1; close('ContainerMerchant'); assert(closes==0 and slot.count==1)",
                "close refused ContainerMerchant 1 0 1 0 temporary_slots_occupied");
        check(method, "current=window('CraftingMenu',9,'grid'); current.slots[10]={side='result',count=1}; close('CraftingMenu'); assert(closes==0 and current.slots[10].count==1)",
                "close refused CraftingMenu 1 0 1 0 temporary_slots_occupied");
        check(method, "current.slots[3].side='future-slot'; close('ContainerMerchant'); assert(closes==0)",
                "close refused ContainerMerchant 1 0 0 0 menu_unavailable");
        check(method, "current=window('OtherMenu',3,'container'); close('OtherMenu'); assert(closes==0)",
                "close refused OtherMenu 1 0 0 0 unsupported_menu");
        check(method, "current=window('ContainerChest',27,'container'); local slot=current.slots[1]; slot.item='minecraft:stone'; slot.count=2; close('ContainerChest'); assert(closes==1 and slot.count==2)",
                "close closed InventoryMenu 0 0 0 0 closed");
        check(method, "current=inventory(); close('InventoryMenu'); assert(closes==0)",
                "close unchanged InventoryMenu 0 0 0 0 already_closed");
        check(method, "closeReturns=true; close('ContainerMerchant'); assert(closes==1 and current.menu=='ContainerMerchant')",
                "close unconfirmed ContainerMerchant 1 0 0 1 close_unconfirmed");
        System.out.println("Native container: 11 Lua sandbox checks passed");
    }
}
