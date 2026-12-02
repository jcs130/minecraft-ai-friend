import com.dwinovo.lua.LuaSandbox;

import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;

/** Runs the reviewed method in the same Lua sandbox as the Numen hosted API. */
public final class CraftTableLuaTest {
    private static final String FIXTURE = """
        local slots, width, name, cursor = {}, 2, 'InventoryMenu', ''
        local opens, crafts, closes, finds = 0, 0, 0, 0
        local reachable, visible, opensTable, canClose = true, true, true, true
        local hands, requiredWidth = {}, 3
        local function view()
            local slots = {{side='result',count=0}}
            for _=1,width*width do slots[#slots+1] = {side='grid',count=0} end
            return {menu=name,slots=slots,cursor=cursor}
        end
        local n = {
            gui={view=view, close=function()
                closes=closes+1
                if not canClose then error('could not close') end
                width,name=2,'InventoryMenu'
            end},
            inv={craftable=function() return {{id='minecraft:paper',grid=requiredWidth}} end,
                 craft=function(recipe, opts)
                     assert(recipe=='minecraft:paper' and opts.count==3)
                     assert(width>=requiredWidth,'real recipe needs a 3x3 window')
                     crafts=crafts+1
                     return {crafted=3,carrying=3,more=false}
                 end},
            scan={blocks=function(id, opts)
                     assert(id=='minecraft:crafting_table' and opts.radius==5)
                     finds=finds+1
                     return {{nearest={x=1}},{nearest={x=2}}}
                  end,
                  block=function() return {name='minecraft:crafting_table',in_reach=reachable} end,
                  sight=function(at) return {visible=visible and at.x==2} end},
            status={self=function() return {hands=hands} end},
            use={block=function(at)
                assert(at.x==2,'do not click the table behind the wall')
                opens=opens+1
                if opensTable then width,name=3,'CraftingMenu' end
            end},
        }
        local function craft(allow)
            return method(n,{recipe='minecraft:paper',count=3,use_nearby_table=allow})
        end
        """;

    private static void check(String method, String code, String expected) throws InterruptedException {
        var printed = new ArrayList<String>();
        var limits = new LuaSandbox.Limits(1_000_000, 10_000_000, 16 << 20, Duration.ofSeconds(10));
        var result = LuaSandbox.builder(limits).print(printed::add).build()
                .start("craft-table", "local method=(function()\n" + method + "\nend)()\n" + FIXTURE + code,
                        List.of(), ignored -> {}).await();
        if (!result.finished() || !printed.contains(expected)) throw new AssertionError(result + " " + printed);
    }

    public static void main(String[] args) throws Exception {
        String method = Files.readString(Path.of(args[0]));
        String crafted = "QD_CRAFT minecraft:paper 3 3 3 0";
        check(method, "local made=craft(true); assert(made.crafted==3 and opens==1 and crafts==1 and closes==1 and name=='InventoryMenu')", crafted);
        check(method, "visible=false; craft(true); assert(opens==0 and crafts==0 and closes==0)", "QD_CRAFT_REJECT crafting_table_not_reachable");
        check(method, "reachable=false; craft(true); assert(opens==0 and crafts==0 and closes==0)", "QD_CRAFT_REJECT crafting_table_not_reachable");
        check(method, "opensTable=false; craft(true); assert(opens==1 and crafts==0 and closes==0)", "QD_CRAFT_REJECT crafting_table_not_opened");
        check(method, "cursor='minecraft:crafting_table'; craft(true); assert(opens==0 and crafts==0 and closes==0)", "QD_CRAFT_REJECT grid_and_cursor_must_be_empty");
        check(method, "width,name=0,'ChestMenu'; craft(true); assert(opens==0 and crafts==0 and closes==0)", "QD_CRAFT_REJECT crafting_grid_required");
        check(method, "hands.offhand={item='minecraft:crafting_table'}; craft(true); assert(opens==0 and crafts==0)", "QD_CRAFT_REJECT crafting_table_requires_empty_hands");
        check(method, "requiredWidth=2; craft(true); assert(opens==0 and crafts==1 and finds==0)", crafted);
        check(method, "width,name=3,'CraftingMenu'; craft(false); assert(opens==0 and crafts==1 and closes==0)", crafted);
        check(method, "canClose=false; craft(true); assert(opens==1 and crafts==1 and closes==1)", crafted);
        System.out.println("Existing crafting table: 10 Lua sandbox checks passed");
    }
}
