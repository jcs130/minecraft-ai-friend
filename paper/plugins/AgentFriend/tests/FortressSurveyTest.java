package org.afuhome.agentfriend;

import com.google.gson.JsonObject;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Arrays;
import java.util.List;

/** Run with the server compile classpath. Optional local input is geometry only, never a player save. */
public final class FortressSurveyTest {
    static final String KEY = "minecraft:fortress", WORLD = "minecraft:the_nether";
    static final ExplorationObjectives.Target TARGET = new ExplorationObjectives.Target(
            GuildManager.Goal.STRUCTURE,"nether",List.of(KEY),4,128,60,4,0,0);
    static final ExplorationGuidance.Landmark REF = new ExplorationGuidance.Landmark(
            "nether_fortress", "要塞", WORLD, -224, -432, KEY, "2026-01-01T00:00:00Z");
    static void check(boolean ok, String message) { if (!ok) throw new AssertionError(message); }
    static JsonObject guide(String state, int x, boolean matches, boolean visited, boolean ready) {
        JsonObject nav = new JsonObject(), evidence = new JsonObject();
        nav.addProperty("requiredDimension", WORLD);
        nav.addProperty("currentDimension", matches ? WORLD : "minecraft:overworld");
        nav.addProperty("dimensionMatches", matches);
        evidence.addProperty("ready", ready);
        evidence.addProperty("validCurrentTarget", "inside_piece".equals(state));
        evidence.addProperty("zoneVisited", visited);
        evidence.addProperty("distinctZones", visited ? 1 : 0);
        evidence.addProperty("structureCheck", state);
        return ExplorationGuidance.guide(TARGET, 12, nav, evidence, "survey_incomplete", List.of(REF), x, -432);
    }
    static void verifyGuide() {
        JsonObject above = guide("above_passage",-224,true,false,false);
        check("find_entrance".equals(above.get("phase").getAsString()) && above.get("summary").getAsString().contains("上方"), "0m above");
        check(!above.has("entryWaypoint") && !above.get("targetMatch").getAsBoolean(), "warp must be verified");
        ExplorationGuidance.publicPassage(above,-224,68,-410);
        JsonObject data=new JsonObject(), compact=new JsonObject();
        data.addProperty("runId","test"); data.addProperty("step",1); data.addProperty("observedAt",1234L);
        ExplorationGuidance.compactSurvey(compact,data,above);
        check("test".equals(compact.get("runId").getAsString()) && compact.get("step").getAsInt()==1 &&
                compact.getAsJsonObject("surveyCheck").get("state").getAsString().equals("above_passage") &&
                compact.getAsJsonObject("entryWaypoint").get("y").getAsInt()==68,"chat-only envelope");
        check(above.getAsJsonObject("entryWaypoint").get("y").getAsInt()==68 && !above.get("ready").getAsBoolean(),"no arrival credit");
        check(guide("below_passage",-224,true,false,false).get("summary").getAsString().contains("下方"), "below");
        check(guide("above_passage",-150,true,false,false).getAsJsonObject("surveyCheck").get("state").getAsString().equals("outside_piece"), "no private hint");
        check(guide("structure_start_unloaded",-224,true,false,false).get("phase").getAsString().equals("wait_for_terrain"),"missing start");
        check(guide("structure_index_limit",-224,true,false,false).get("phase").getAsString().equals("wait_for_terrain"),"bounded");
        check(guide("inside_piece",-224,true,true,false).getAsJsonObject("surveyCheck").get("zonesRemaining").getAsInt()==11,"remaining");
        check(guide("inside_piece",-224,true,true,false).get("summary").getAsString().contains("已记录"),"visited");
        check(guide("inside_piece",-224,false,true,false).getAsJsonObject("surveyCheck").get("state").getAsString().equals("wrong_dimension"),"dimension");
        check(guide("inside_piece",-224,false,true,true).get("phase").getAsString().equals("ready_to_submit"),"return");
    }
    static void verifyLimits() {
        var decor = new SurveyStructureIndex.Box(-224,106,-432,-224,106,-432);
        var hall = new SurveyStructureIndex.Box(-237,57,-445,-211,80,-419);
        var index = SurveyStructureIndex.build(18312,true,i -> i==17377 ? hall : decor);
        check(index.find(-224,106,-432).state().equals("above_passage"),"ignore single block");
        check(index.find(-224,56,-432).state().equals("below_passage"),"floor");
        check(index.find(-211,80,-419).parts().equals(List.of("17377")),"inclusive end and stable ordinal");
        check(index.find(-237,57,-445).parts().size()==1,"inclusive start");
        check(index.find(-238,57,-445).parts().isEmpty(),"not a bounding square");
        check(SurveyStructureIndex.build(65537,true,i->{throw new AssertionError();}).find(0,0,0).state().equals("structure_index_limit"),"cap");
        check(SurveyStructureIndex.build(4097,true,i->hall).find(-224,68,-432).parts().isEmpty(),"bucket cap");
        check(SurveyStructureIndex.build(1,false,i->decor).find(-224,106,-432).parts().size()==1,"other structure");
        check(SurveyStructureIndex.build(1,true,i->new SurveyStructureIndex.Box(Integer.MIN_VALUE,0,0,Integer.MAX_VALUE,80,20))
                .find(0,0,0).state().equals("structure_index_limit"),"reference budget");
    }
    static void verifyConfig() throws Exception {
        var file=Files.createTempFile("fortress-survey-", ".json");
        try {
            var root = new JsonObject();
            root.addProperty("schemaVersion",1);
            root.addProperty("verifiedAt",REF.verifiedAt());
            root.addProperty("source","formal_anvil_structure_and_block_records");
            var row=REF.json();
            var list=new com.google.gson.JsonArray();
            list.add(row); root.add("places",list);
            Files.writeString(file,root.toString());
            check(ExplorationGuidance.load(file).getFirst().entry()==null,"legacy catalog");
            var wp=new JsonObject();
            var uid=java.util.UUID.randomUUID();
            wp.addProperty("worldUid",uid.toString());
            wp.addProperty("fromX",-234); wp.addProperty("fromY",107); wp.addProperty("fromZ",-448);
            wp.addProperty("x",-224); wp.addProperty("y",68); wp.addProperty("z",-410);
            row.add("publicEntry",wp);
            Files.writeString(file,root.toString());
            var ref=ExplorationGuidance.load(file).getFirst();
            check(ref.entry().matches(uid,-233.5,107,-447.5),"actual published location");
            check(!ref.entry().matches(uid,-233.5,106,-447.5),"changed location");
            check(!ref.entry().matches(java.util.UUID.randomUUID(),-233.5,107,-447.5),"changed world");
            check(!ref.json().has("publicEntry") && !ref.json().has("y"),"no internal configuration in response");
            wp.addProperty("x",4000);
            Files.writeString(file,root.toString());
            try { ExplorationGuidance.load(file); throw new AssertionError("unrelated warp accepted"); }
            catch (IllegalArgumentException expected) { check(expected.getMessage().contains("fortress"),"entry bounds"); }
        } finally {
            Files.deleteIfExists(file);
        }
    }
    static void replay(SurveyStructureIndex index, List<int[]> route) {
        var s = new ExplorationObjectives.Survey("run:1","");
        int[] last = route.getFirst();
        int steps=0;
        for(int[] p : route.subList(1,route.size())) {
            check(Math.abs(p[0]-last[0])+Math.abs(p[2]-last[2])==1 && last[1]==p[1],"flat step");
            var parts = index.find(p[0],p[1],p[2]).parts();
            check(!parts.isEmpty(),"no valid component");
            s.track(TARGET,12,"same",p[0],p[1],p[2],"minecraft:nether_wastes",parts,1,500);
            if(++steps==20) {
                var stored = s.json().toString();
                s = new ExplorationObjectives.Survey("run:1",stored);
                check(s.json().toString().equals(stored),"reconnect");
                check(!s.track(TARGET,12,"other",p[0],p[1],p[2],"minecraft:nether_wastes",parts,1,500).credited(),"other instance");
                check(!s.track(TARGET,12,"same",p[0],p[1],p[2],"minecraft:nether_wastes",parts,1,500).credited(),"no repeat");
                check(s.json().toString().equals(stored),"progress unchanged");
                check(new ExplorationObjectives.Survey("another:1",stored).trail.isEmpty(),"other request");
            }
            if (s.ready) break;
            last=p;
        }
        check(s.ready && s.distance>=128 && s.movingMs>=60000 && s.parts.size()>=4 && s.zones.size()>=12,"full rules");
        System.out.println("PASS steps="+steps+" zones="+s.zones.size()+" sections="+s.parts.size()+" distance="+s.distance+" activeMs="+s.movingMs);
    }
    static List<int[]> read(String file) throws Exception {
        try(var stream=Files.lines(Path.of(file))) {
            return stream.map(s->Arrays.stream(s.split(" ")).mapToInt(Integer::parseInt).toArray()).toList();
        }
    }
    public static void main(String[] args) throws Exception {
        verifyLimits();
        verifyConfig();
        verifyGuide();
        var synthetic = SurveyStructureIndex.build(18312,true,i->i<4 ? new SurveyStructureIndex.Box(i*35,66,-1,i*35+34,71,2)
                : new SurveyStructureIndex.Box(0,0,0,0,0,0));
        replay(synthetic,java.util.stream.IntStream.range(0,136).mapToObj(x->new int[]{x,68,0}).toList());
        if (args.length>0) {
            List<int[]> boxes=read(args[0]);
            var real=SurveyStructureIndex.build(boxes.size(),true,i->{
                int[] b=boxes.get(i);return new SurveyStructureIndex.Box(b[0],b[1],b[2],b[3],b[4],b[5]);});
            check(real.find(-224,106,-432).state().equals("above_passage"),"roof");
            check(real.find(-224,68,-410).parts().contains("339"),"bridge");
            replay(real,read(args[1]));
        }
    }
}
