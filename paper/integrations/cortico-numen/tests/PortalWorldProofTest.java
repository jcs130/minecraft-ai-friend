import com.dwinovo.lua.LuaSandbox;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;

/** Run the shipped transit code in Numen Lua with scripted, non-mutating world samples. */
public final class PortalWorldProofTest {
    private record Case(String before, String after, String failure, String expect) {}
    public static void main(String[] args) throws Exception {
        String source = Files.readString(Path.of("toolkit/travel.lua"));
        String home = "'minecraft:overworld'", other = "'minecraft:the_nether'";
        String changed = "error({kind='interrupted',message='move_world_changed: expected old, now in new'},0)";
        var cases = List.of(
            new Case(home, other, "", "OK"),
            new Case(home, other, changed, "OK"),
            new Case(home, home, changed, "PARTIAL"),
            new Case(home, "nil", changed, "PARTIAL"),
            new Case(home, "''", "", "PARTIAL"),
            new Case("nil", other, "", "BLOCKED"),
            new Case(home, other, "error({kind='interrupted',message='cancelled'},0)", "REFUSED"),
            new Case(home, other, "error('unrelated')", "REFUSED")
        );
        var limits = new LuaSandbox.Limits(1_000_000, 10_000_000, 16 << 20, Duration.ofSeconds(10));
        for (Case c: cases) {
            var lines = new ArrayList<String>();
            String code = "local travel=(function()\n" + source + "\nend)()\n" + """
                local at={x=3,y=64,z=1}
                local world=%s
                local n={status={self=function() return {pos=at,dimension=world} end},
                         move={walk=function() world=%s; %s end},time={wait=function() end},
                         scan={block=function() return {name='minecraft:nether_portal'} end}}
                local ok,result=pcall(travel,n,{operation='transit',at=at})
                if not ok then print('QD_TOOLKIT_REFUSED') end
                if result and ok then assert(result.worldKey==world and result.dimension==world) end
                print('checked')
                """.formatted(c.before(), c.after(), c.failure());
            var result = LuaSandbox.builder(limits).print(lines::add).build()
                    .start("transit", code, List.of(), ignored -> {}).await();
            if (lines.size()!=2 || !lines.getFirst().startsWith("QD_TOOLKIT_"+c.expect())
                    || !lines.getLast().equals("checked")) throw new AssertionError(c+" "+lines+" "+result);
        }
        System.out.println("Portal world proof: "+cases.size()+" passed");
    }
}
