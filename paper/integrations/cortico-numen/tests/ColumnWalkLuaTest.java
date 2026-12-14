import com.dwinovo.lua.LuaSandbox;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;

/** Pipe test_column_walk.py here. A real Numen Lua VM and a recording-only movement endpoint. */
public final class ColumnWalkLuaTest {
    private static final String FIXTURE = """
        local numen_hosted={status={self=function()
            return {dimension=dimension,pos={x=x,y=y,z=z}}
        end},move={walk_only=function(dest,radius)
            assert(dest.x==-441 and dest.z==-393 and dest.y==nil and radius==2)
            print('submitted')
        end}}
        local function raise(kind,reason)
            assert(kind=='bad_argument')
            print(reason:match('^([a-z_]+)'))
            error('blocked')
        end
        """;

    record Case(double x, double y, double z, String world, String expected) {}
    public static void main(String[] args) throws Exception {
        String src = new String(System.in.readAllBytes(), StandardCharsets.UTF_8);
        var limits = new LuaSandbox.Limits(1_000_000, 10_000_000, 16 << 20, Duration.ofSeconds(10));
        String world = "minecraft:overworld";
        int checks = 0;
        for (Case c : List.of(
                new Case(-502,67,-442,world,"submitted"),
                new Case(-483,82,-430,world,"submitted"),
                new Case(-505,-48,-329,world,"submitted"),
                new Case(-377,240,-457,world,"submitted"),
                new Case(-505.01,67,-393,world,"walk_waypoint_required"),
                new Case(-376.99,67,-393,world,"walk_waypoint_required"),
                new Case(-441,67,-457.01,world,"walk_waypoint_required"),
                new Case(-441,67,-328.99,world,"walk_waypoint_required"),
                new Case(-441,67,-393,"minecraft:aincrad","column_dimension_changed"),
                new Case(-441,67,-393,"","column_dimension_changed"))) {
            var lines = new ArrayList<String>();
            String code = "local x,y,z,dimension="+c.x()+","+c.y()+","+c.z()+",'"+c.world()+"'\n"+FIXTURE+src;
            var result = LuaSandbox.builder(limits).print(lines::add).build()
                    .start("column", code, List.of(), ignored -> {}).await();
            if (!lines.equals(List.of(c.expected()))) throw new AssertionError(c+" "+lines+" "+result);
            checks++;
        }
        System.out.println("Column walk checks: "+checks);
    }
}
