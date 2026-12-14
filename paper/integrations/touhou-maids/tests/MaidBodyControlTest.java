package local.tlmcompat.hybrid;

import com.google.gson.*;
import java.nio.file.*;
import java.util.*;

/** Lifecycle/idempotency regression tests. No server, production files or network access. */
public final class MaidBodyControlTest {
    private static int checks;
    private static final UUID OWNER=UUID.fromString("20000000-0000-0000-0000-000000000021");
    private static final UUID MAID=UUID.fromString("10000000-0000-0000-0000-000000000011");
    private static final UUID FIRST=UUID.randomUUID(), SECOND=UUID.randomUUID();
    private static void check(boolean condition,String title){if(!condition)throw new AssertionError(title);checks++;}
    @FunctionalInterface private interface Call{void run()throws Exception;}
    private static void fault(String code,Call call)throws Exception{try{call.run();throw new AssertionError("missing "+code);}catch(MaidBodyControl.Fault e){check(e.code.equals(code),code+" received "+e.code);}}
    private static JsonObject json(String raw){return JsonParser.parseString(raw).getAsJsonObject();}
    private static void verifyWalkProof(MaidBodyControl control,MaidBodyControl restarted,MaidBodyControl.Lease lease,
                                        JsonObject walk,JsonObject origin,JsonObject observation,JsonObject done)throws Exception {
        String key="minecraft:aincrad", uid=FIRST.toString();
        var announced=walk.deepCopy();
        announced.addProperty("dimension",key);
        announced.addProperty("worldKey",key);
        announced.addProperty("worldUuid",uid);
        MaidBodyControl.validateShape(announced);
        MaidBodyControl.checkWalkWorld(announced,key,uid);
        check(MaidBodyControl.fields("walk").containsAll(Set.of("worldKey","worldUuid"))
                && Collections.disjoint(MaidBodyControl.requiredFields("walk"),Set.of("worldKey","worldUuid")),
                "legacy coordinates remain accepted, explicit identities are supported");
        for(String field:List.of("dimension","worldKey","worldUuid")) {
            var changed=announced.deepCopy();
            String request="bad-"+field;
            changed.addProperty("requestId",request);
            changed.addProperty(field,field.equals("worldUuid")?SECOND.toString():"minecraft:overworld");
            fault("DIMENSION_MISMATCH",()->control.reserve(OWNER,MAID,request,changed,origin));
            check(control.read(MAID,request)==null,"invalid target fails before movement admission");
        }
        fault("DIMENSION_MISMATCH",()->MaidBodyControl.checkWalkWorld(walk,null,uid));
        fault("DIMENSION_MISMATCH",()->MaidBodyControl.checkWalkWorld(walk,key,null));
        check(key.equals(done.get("targetWorldKey").getAsString())&&uid.equals(done.get("targetWorldUuid").getAsString()),
                "a legacy walk retains its admitted world identity");
        String fingerprint=MaidBodyControl.generationSha256(lease);
        check(fingerprint.matches("[a-f0-9]{64}")&&fingerprint.equals(done.get("admissionGenerationSha256").getAsString())
                && !done.toString().contains(lease.generation())&&!done.has("controllerId"),"receipt contains only a lease fingerprint");
        check(done.equals(control.finish(MAID,"walk-1","cancelled",new JsonObject())),"late cancellation cannot rewrite terminal evidence");

        for(String mismatch:List.of("worldKey","worldUuid","alias","missingKey","missingWorldUuid","nullKey",
                "noPosition","missingY","wrongX","unconfirmed","legacyOrigin")) {
            var target=announced.deepCopy();
            String request="walk-"+mismatch;
            target.addProperty("requestId",request);
            control.reserve(OWNER,MAID,request,target,mismatch.equals("legacyOrigin")?null:origin);
            var sample=observation.deepCopy();
            var at=sample.getAsJsonObject("actualPosition");
            switch(mismatch) {
                case "worldKey" -> at.addProperty("worldKey","minecraft:overworld");
                case "worldUuid" -> at.addProperty("worldUuid",SECOND.toString());
                case "alias" -> at.addProperty("dimension","minecraft:overworld");
                case "missingKey" -> at.remove("worldKey");
                case "missingWorldUuid" -> at.remove("worldUuid");
                case "nullKey" -> at.add("worldKey",JsonNull.INSTANCE);
                case "noPosition" -> sample.remove("actualPosition");
                case "missingY" -> at.remove("y");
                case "wrongX" -> at.addProperty("x",11);
                case "unconfirmed" -> sample.addProperty("arrived",false);
            }
            var row=control.finish(MAID,request,"completed",sample);
            check("unknown".equals(row.get("status").getAsString())&&!row.get("goalCompleted").getAsBoolean()
                    &&!row.get("terminal").getAsBoolean()&&!row.get("retryAllowed").getAsBoolean()
                    &&!row.getAsJsonObject("observation").get("arrived").getAsBoolean(),"reject unverified completion "+mismatch);
            check(row.equals(restarted.reserve(OWNER,MAID,request,target)),"retry only returns the original "+mismatch+" evidence");
        }
        var stop=announced.deepCopy();stop.addProperty("requestId","walk-stop");
        control.reserve(OWNER,MAID,"walk-stop",stop,origin);
        var stopped=control.finish(MAID,"walk-stop","cancelled",json("{\"reason\":\"stopped\"}"));
        check(stopped.get("terminal").getAsBoolean()&&!stopped.get("goalCompleted").getAsBoolean()
                &&stopped.equals(control.finish(MAID,"walk-stop","completed",observation)),"late arrival cannot overwrite cancellation");
        var other=announced.deepCopy();other.addProperty("requestId","walk-failed");
        control.reserve(OWNER,MAID,"walk-failed",other,origin);
        var failed=control.finish(MAID,"walk-failed","failed",json("{\"reason\":\"dimension_changed\"}"));
        check(failed.get("terminal").getAsBoolean()&&!failed.get("goalCompleted").getAsBoolean(),"dimension change can explicitly fail a walk");

        MaidBodyControl.checkIdentity(done,OWNER,MAID,"walk-1","walk",false);
        fault("NOT_AUTHORIZED",()->MaidBodyControl.checkIdentity(done,FIRST,MAID,"walk-1","walk",false));
        fault("RECEIPT_UNAVAILABLE",()->MaidBodyControl.checkIdentity(done,OWNER,FIRST,"walk-1","walk",false));
        fault("OPERATION_ACTION_MISMATCH",()->MaidBodyControl.checkIdentity(done,OWNER,MAID,"walk-1","task",false));
        for(String field:List.of("requestId","operationId")){
            var wrong=done.deepCopy();wrong.addProperty(field,"other");
            fault("RECEIPT_UNAVAILABLE",()->MaidBodyControl.checkIdentity(wrong,OWNER,MAID,"walk-1","walk",false));
        }
        var legacy=done.deepCopy();legacy.remove("requestId");legacy.remove("ownerId");legacy.addProperty("actorId",OWNER.toString());
        MaidBodyControl.checkIdentity(legacy,OWNER,MAID,"walk-1","walk",true);
        fault("NOT_AUTHORIZED",()->MaidBodyControl.checkIdentity(legacy,SECOND,MAID,"walk-1","walk",true));
        control.release(MAID);
        var next=control.bind(OWNER,MAID,FIRST,150_000);
        check(!fingerprint.equals(MaidBodyControl.generationSha256(next))
                &&done.equals(control.reserve(OWNER,MAID,"walk-1",walk)),"handoff cannot restamp or redispatch a finished request");
    }
    public static void main(String[] args)throws Exception {
        Path root=Path.of(args[0]);var bindings=Map.of(MAID,OWNER);var control=new MaidBodyControl(root,bindings);
        fault("NOT_AUTHORIZED",()->control.bind(SECOND,MAID,FIRST,1000));
        check(!control.active(MAID),"authorization refusal has no side effect");
        var first=control.bind(OWNER,MAID,FIRST,1000);check(control.active(MAID),"binding activates one controller");
        check(first.generation().equals(control.bind(OWNER,MAID,FIRST,2000).generation()),"bind response retry preserves generation");
        fault("CONTROL_BUSY",()->control.bind(OWNER,MAID,SECOND,3000));
        fault("CONTROL_CHANGED",()->control.require(OWNER,MAID,SECOND,first.generation(),3000));
        check(control.lease(MAID).controller().equals(FIRST),"conflicting controller cannot acquire body");
        var live=control.require(OWNER,MAID,FIRST,first.generation(),10_000);
        check(live.expiresAt()==130_000,"authorized read can renew lease");
        check(control.expired(129_999).isEmpty(),"no premature expiry");
        check(control.expired(130_000).equals(List.of(MAID)),"expiry boundary is exact");
        fault("CONTROL_EXPIRED",()->control.bind(OWNER,MAID,FIRST,130_000));
        check(control.active(MAID),"expired lease held until host stops original body");
        long oldEpoch=control.epoch(MAID);control.release(MAID);
        check(!control.active(MAID)&&control.epoch(MAID)>oldEpoch,"release invalidates delayed native callbacks");
        var second=control.bind(OWNER,MAID,SECOND,140_000);
        check(!second.generation().equals(first.generation()),"handoff issues different generation");
        fault("CONTROL_CHANGED",()->control.require(OWNER,MAID,FIRST,first.generation(),140_001));
        var restarted=new MaidBodyControl(root,bindings);
        check(!restarted.active(MAID),"restart never restores an in-memory controller lease");
        fault("CONTROL_CHANGED",()->restarted.require(OWNER,MAID,SECOND,second.generation(),140_002));
        fault("INVALID_ownerId",()->MaidBodyControl.uuid(json("{\"ownerId\":\"1-1-1-1-1\"}"),"ownerId"));
        fault("INVALID_ownerId",()->MaidBodyControl.uuid(json("{\"ownerId\":42}"),"ownerId"));
        fault("INVALID_requestId",()->control.read(MAID,"../../escape"));
        var walk=json("{\"action\":\"walk\",\"requestId\":\"walk-1\",\"x\":10,\"y\":64,\"z\":20}");
        var origin=json("{\"worldKey\":\"minecraft:aincrad\",\"worldUuid\":\""+FIRST+"\"}");
        check(control.reserve(OWNER,MAID,"walk-1",walk,origin)==null,"first request persisted before world dispatch");
        var accepted=restarted.read(MAID,"walk-1");
        check(accepted.get("status").getAsString().equals("accepted")&&!accepted.get("terminal").getAsBoolean(),"second instance sees durable acceptance without inventing completion");
        var reordered=json("{\"z\":20,\"action\":\"walk\",\"y\":64,\"x\":10,\"requestId\":\"walk-1\"}");
        check(control.reserve(OWNER,MAID,"walk-1",reordered)!=null,"JSON key order does not redispatch a write");
        check(control.reserve(OWNER,MAID,"walk-1",json("{\"action\":\"walk\",\"requestId\":\"walk-1\",\"x\":1e1,\"y\":64.0,\"z\":20.00}"))!=null,"equivalent integer, decimal and exponent coordinates share the original receipt");
        check(!MaidBodyControl.canonical(json("{\"text\":\"81.0\"}")).equals(MaidBodyControl.canonical(json("{\"text\":\"81\"}"))),"numeric-looking dialogue strings are never normalized");
        try {
            check(MaidBodyControl.canonical(json("{\"x\":1e1000000}")).length()<40,"canonical exponent does not allocate an unbounded decimal expansion");
        } catch(MaidBodyControl.Fault rejected) {
            check("INVALID_NUMBER".equals(rejected.code),"recent Gson rejects very large exponents before expansion");
        }
        var changed=walk.deepCopy();changed.addProperty("x",11);
        fault("REQUEST_CONFLICT",()->control.reserve(OWNER,MAID,"walk-1",changed));
        check(restarted.read(MAID,"walk-1").get("arguments").getAsString().equals(MaidBodyControl.canonical(walk)),"conflict preserves original target");
        var observation=json("{\"arrived\":false,\"actualPosition\":{\"x\":9,\"y\":64,\"z\":20}}");
        var at=observation.getAsJsonObject("actualPosition");
        at.addProperty("worldKey","minecraft:aincrad");
        at.addProperty("worldUuid",FIRST.toString());
        at.addProperty("dimensionType","minecraft:overworld");
        var running=control.finish(MAID,"walk-1","running",observation);
        check(!running.get("goalCompleted").getAsBoolean()&&!running.get("terminal").getAsBoolean(),"movement started is not arrival");
        var unknown=control.finish(MAID,"walk-1","unknown",json("{\"reason\":\"restart_or_execution_interrupted\"}"));
        check(!unknown.get("retryAllowed").getAsBoolean()&&!unknown.get("goalCompleted").getAsBoolean(),"unknown execution never authorizes replay");
        check(!unknown.has("actualPosition"),"interrupted receipt cannot inherit coordinates from an old tick");
        at.addProperty("x",10);
        observation.addProperty("arrived",true);var done=control.finish(MAID,"walk-1","completed",observation);
        check(done.get("goalCompleted").getAsBoolean()&&done.get("terminal").getAsBoolean()&&done.has("actualPosition"),"arrival includes measured location");
        check(restarted.reserve(OWNER,MAID,"walk-1",walk).get("status").getAsString().equals("completed"),"duplicate after restart returns original terminal receipt");
        verifyWalkProof(control,restarted,second,walk,origin,observation,done);
        var setting=json("{\"action\":\"task\",\"requestId\":\"task-1\",\"taskId\":\"touhou_little_maid:idle\"}");control.reserve(OWNER,MAID,"task-1",setting);
        check(!control.finish(MAID,"task-1","applied",json("{\"effectsApplied\":true}")).get("goalCompleted").getAsBoolean(),"selecting task does not claim work complete");
        check(control.read(MAID,"missing")==null,"missing history stays missing");
        var admitted=new java.util.concurrent.atomic.AtomicReference<UUID>(OWNER);
        var dynamic=new MaidBodyControl(root.resolve("dynamic"),Map.of(),id->MAID.equals(id)?admitted.get():null);
        fault("NOT_AUTHORIZED",()->dynamic.bind(SECOND,MAID,FIRST,1000));
        var dynamicLease=dynamic.bind(OWNER,MAID,FIRST,1000);
        admitted.set(SECOND);
        fault("NOT_AUTHORIZED",()->dynamic.require(OWNER,MAID,FIRST,dynamicLease.generation(),1001));
        check(dynamic.active(MAID),"failed live identity recheck does not silently release the original lease");
        admitted.set(OWNER);
        check(dynamic.require(OWNER,MAID,FIRST,dynamicLease.generation(),1002).generation().equals(dynamicLease.generation()),"restored admitted owner keeps the fenced generation");
        Files.writeString(root.resolve(MAID.toString()).resolve("broken.json"),"{}");
        fault("RECEIPT_UNAVAILABLE",()->control.read(MAID,"broken"));
        fault("RECEIPT_UNAVAILABLE",()->control.reserve(OWNER,MAID,"broken",walk));
        var tool=MaidBodyControl.tool();var schema=tool.getAsJsonObject("inputSchema");var names=schema.getAsJsonObject("properties").getAsJsonObject("action").getAsJsonArray("enum");
        check(names.size()==MaidBodyControl.READS.size()+MaidBodyControl.WRITES.size(),"advertised action set matches executor policy");
        check(!schema.getAsJsonObject("properties").has("choice")&&!schema.get("additionalProperties").getAsBoolean(),"brain reads cannot advertise brain mutation");
        check(!MaidBodyControl.WRITES.contains("craft")&&!MaidBodyControl.WRITES.contains("transfer"),"unsupported native operations are not promised");
        check(MaidBodyControl.WRITES.containsAll(Set.of("companion","cast"))&&MaidBodyControl.READS.contains("spells"),"delegated native behaviour and original spells discoverable");
        fault("INVALID_spellId",()->MaidBodyControl.validateShape(json("{\"action\":\"cast\",\"requestId\":\"spell-1\"}")));
        fault("UNEXPECTED_FIELD",()->MaidBodyControl.validateShape(json("{\"action\":\"companion\",\"requestId\":\"c-1\",\"ownerId\":\"fake\"}")));
        long epoch=control.epoch(MAID);control.invalidateCallbacks(MAID);
        check(control.epoch(MAID)>epoch,"external mode transition invalidates old native brain callbacks");
        fault("INVALID_y",()->MaidBodyControl.validateShape(json("{\"action\":\"walk\",\"requestId\":\"x\",\"x\":1,\"z\":2}")));
        fault("UNEXPECTED_FIELD",()->MaidBodyControl.validateShape(json("{\"action\":\"brain\",\"choice\":\"native\"}")));
        check(schema.getAsJsonArray("oneOf").size()==names.size(),"per-action required fields and accepted fields share the runtime contract");
        var join = json("{\"action\":\"join_dungeon\",\"requestId\":\"join-1\",\"siteId\":\"aincrad_01\",\"targetUuid\":\""+FIRST+"\"}");
        fault("INVALID_runId",()->MaidBodyControl.validateShape(join));
        join.addProperty("runId",SECOND.toString());
        MaidBodyControl.validateShape(join);
        check(control.reserve(OWNER,MAID,"join-1",join)==null,"original dungeon admission is recorded before dispatch");
        check(!control.finish(MAID,"join-1","running",json("{\"goalCompleted\":true}")).get("goalCompleted").getAsBoolean(),"pending dungeon admission is not the same as joining");
        check(control.finish(MAID,"join-1","completed",json("{\"goalCompleted\":true}")).get("goalCompleted").getAsBoolean(),"verified same-run admission reaches the external terminal receipt");
        join.addProperty("runId",FIRST.toString());
        fault("REQUEST_CONFLICT",()->control.reserve(OWNER,MAID,"join-1",join));
        check(MaidBodyControl.WRITES.contains("dismount"),"a seated body advertises an explicit dismount action");
        MaidBodyControl.validateShape(json("{\"action\":\"dismount\",\"requestId\":\"dismount-1\"}"));
        fault("UNEXPECTED_FIELD",()->MaidBodyControl.validateShape(json("{\"action\":\"dismount\",\"requestId\":\"dismount-1\",\"enabled\":true}")));
        fault("UNEXPECTED_FIELD",()->MaidBodyControl.validateShape(json("{\"action\":\"guard\",\"requestId\":\"guard-1\",\"enabled\":true}")));
        var meet = new JsonObject();
        meet.addProperty("action", "rendezvous");
        meet.addProperty("requestId", "meet-1");
        fault("INVALID_targetUuid", () -> MaidBodyControl.validateShape(meet));
        meet.addProperty("targetUuid", "1-1-1-1-1");
        fault("INVALID_targetUuid", () -> MaidBodyControl.validateShape(meet));
        meet.addProperty("targetUuid", FIRST.toString());
        MaidBodyControl.validateShape(meet);
        var injected = meet.deepCopy();
        injected.addProperty("x", 1);
        fault("UNEXPECTED_FIELD", () -> MaidBodyControl.validateShape(injected));
        check(control.reserve(OWNER, MAID, "meet-1", meet) == null, "reserve the original skill cast once");
        var effect = new JsonObject();
        effect.addProperty("arrived", true);
        effect.addProperty("manaCost", 8);
        var settled = control.finish(MAID, "meet-1", "completed", effect);
        check(settled.equals(restarted.reserve(OWNER, MAID, "meet-1", meet)), "retry returns original arrival and cost");
        meet.addProperty("targetUuid", SECOND.toString());
        fault("REQUEST_CONFLICT", () -> control.reserve(OWNER, MAID, "meet-1", meet));
        var release = new JsonObject();
        release.addProperty("action", "release_rendezvous");
        release.addProperty("requestId", "release-1");
        fault("INVALID_targetUuid", () -> MaidBodyControl.validateShape(release));
        release.addProperty("targetUuid", "1-1-1-1-1");
        fault("INVALID_targetUuid", () -> MaidBodyControl.validateShape(release));
        release.addProperty("targetUuid", FIRST.toString());
        MaidBodyControl.validateShape(release);
        var socialWalk = walk.deepCopy();
        socialWalk.addProperty("targetUuid", FIRST.toString());
        MaidBodyControl.validateShape(socialWalk);
        check(MaidBodyControl.requiredFields("release_rendezvous").contains("targetUuid")
                && !MaidBodyControl.requiredFields("walk").contains("targetUuid"), "releasing requires the selected identity; ordinary walks keep their existing shape");
        System.out.println("Native body control: "+checks+" checks passed");
    }
}
