import com.dwinovo.lua.LuaSandbox;

import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;

/** Pipe test_ladder_survey.py here. Real Numen Lua VM, synthetic native cells.
 * The walk stub records a request, never asserts a pathfinder or movement result. */
public final class VerticalRouteLuaTest {
    private static final String FIXTURE = """
        local calls=0
        local function tick() calls=calls+1 end
        local function air() return {name='minecraft:air',is_air=true,is_solid=false,is_liquid=false} end
        local function solid(b) return {name='minecraft:'..b,is_air=false,is_solid=true,is_liquid=false} end
        local function block(p)
            tick()
            if p.x==-450 and p.z==-410 then
                if p.y>67 then return air() end
                if p.y< -17 and mode~='overlong' then
                    if mode=='drop' then return air() end
                    return solid('deepslate')
                end
                if mode=='gap' and p.y==10 then return air() end
                return {name='minecraft:ladder',is_air=false,is_solid=false,is_liquid=mode=='wet' and p.y==-10,
                    properties={waterlogged=mode=='wet' and p.y==-10 and 'true' or 'false',
                                facing=mode=='turn' and p.y==1 and 'west' or 'east'}}
            end
            if p.x==-450 and p.z==-408 then
                if mode=='tree' then return solid('oak_log') end
                if p.y==67 or p.y==68 then return air() end
                if p.y==66 then return solid('dirt') end
            end
            if p.x==-449 and p.z==-409 then
                if p.y==-17 or p.y==-16 then return air() end
                if p.y==-18 then return solid('deepslate') end
            end
            if p.x==-450 and p.z==-409 then
                if p.y==67 or p.y==68 or p.y==-17 then return air() end
                if p.y==-16 and mode~='blocked' then return air() end
                if p.y==-18 then
                    if mode=='no_exit' then return air() end
                    if mode=='fence' then return solid('oak_fence') end
                    return solid('deepslate')
                end
                if p.y==66 then return solid('oak_planks') end
            end
            return solid('oak_fence')
        end
        local snapshots=0
        local function status()
            tick()
            snapshots=snapshots+1
            return {dimension=(mode=='world' and snapshots==2) and 'minecraft:the_end' or 'minecraft:overworld',
              pos={x=-449.5,y=up and -17 or 67,z=mode=='away' and -411.5 or -408.5}}
        end
        local function reject(kind,message)
            assert(kind=='bad_argument' and string.find(message,'walk_waypoint_required'))
            print('refused '..calls)
            error('guard')
        end
        local function submit(dest,radius)
            tick()
            assert(dest.x==-450 and dest.z==-409 and dest.y==(up and 67 or -17) and radius==nil)
            print('submit '..calls)
        end
        local raise=reject
        local numen_hosted={status={self=status},scan={block=block,blocks=function(_,opts)
            tick()
            assert(opts.radius==12)
            return {{blocks={{pos={x=-450,y=up and -17 or 67,z=-410}}}}}
        end},move={walk_only=submit,walk=function() error('terrain-changing walk prohibited') end}}
        """;

    public static void main(String[] args) throws Exception {
        var scripts = new String(System.in.readAllBytes(), StandardCharsets.UTF_8).replace("\r","").split("\n===NEXT===\n");
        if (scripts.length != 5) throw new AssertionError("Expected five Lua fixtures");
        var limits = new LuaSandbox.Limits(1_000_000, 10_000_000, 16 << 20, Duration.ofSeconds(10));
        int checks = 0, surveyMax = 0, preflightMax = 0;
        for (int i=0; i<scripts.length; i++) {
            for (String mode : List.of("normal","gap","turn","wet","world","away","drop","blocked","no_exit","fence","overlong","tree")) {
                if (i>=3 && !mode.equals("normal")) continue;
                var lines = new ArrayList<String>();
                String code = "local mode='"+mode+"';local up="+(i==2)+"\n"+FIXTURE+
                        "\nlocal function run()\n"+scripts[i]+"\nend\nrun()\n"+(i==0?"print('calls '..calls)":"");
                var result = LuaSandbox.builder(limits).print(lines::add).build()
                        .start("vertical", code, List.of(), ignored -> {}).await();
                String label = mode+" script="+i+" "+lines;
                if (lines.isEmpty()) throw new AssertionError(label+" "+result);
                if (i==0) {
                    boolean valid = lines.contains("QD_LADDER -450 -17 -410 67 east 1 1 other_blocks 1 south south")
                            && lines.contains("QD_LADDERS_END ok");
                    if (!result.finished() || valid != (mode.equals("normal") || mode.equals("away")))
                        throw new AssertionError(label+" "+result);
                    surveyMax = Math.max(surveyMax, Integer.parseInt(lines.getLast().split(" ")[1]));
                } else {
                    boolean allowed = i<=2 && mode.equals("normal");
                    if (lines.size()!=1 || !lines.getFirst().startsWith(allowed?"submit ":"refused ") ||
                            result.finished()!=allowed) throw new AssertionError(label+" "+result);
                    preflightMax = Math.max(preflightMax, Integer.parseInt(lines.getFirst().split(" ")[1]));
                }
                checks++;
            }
        }
        if(surveyMax>171 || preflightMax>132) throw new AssertionError("Exceeded native call budget");
        System.out.println("PASS "+checks+" Lua checks, peak fixture calls survey="+surveyMax+" preflight="+preflightMax);
    }
}
