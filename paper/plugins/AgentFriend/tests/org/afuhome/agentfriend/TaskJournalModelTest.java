package org.afuhome.agentfriend;

import com.google.gson.*;
import java.util.*;

public final class TaskJournalModelTest {
    static int checks;
    static void check(boolean value, String label) { checks++; if (!value) throw new AssertionError(label); }
    static JsonObject source(String state) { var out=new JsonObject();out.addProperty("state",state);out.addProperty("runId","same-original-run");out.addProperty("nextCommand","/mycli guild exam status");return out; }
    static JsonObject item(String group, String id, String state) { return TaskJournalModel.item(group,"assessment",id,id,source(state),"/mycli guild exam status","/mycli guild exam submit"); }
    static void rejects(Runnable operation) { boolean rejected=false;try{operation.run();}catch(IllegalArgumentException expected){rejected=true;}check(rejected,"must reject"); }
    private static void checkReceipt() {
        UUID subject = UUID.randomUUID();
        String run = UUID.randomUUID().toString(), id = "tm_test";
        JsonObject row = source("completed");
        row.addProperty("id", id);
        row.addProperty("runId", run);
        row.addProperty("endedAt", 12345L);
        var history = List.of(row);
        var out = TaskJournalModel.receipt(subject, id, run, history, false);
        check(out.get("readOnly").getAsBoolean() && out.get("historical").getAsBoolean()
                && !out.has("committed") && !out.has("goalCompleted") && !out.has("nextCommand"), "no new claim");
        check(out.get("subjectUuid").getAsString().equals(subject.toString()) && out.get("scope").getAsString().equals("self")
                && out.get("taskKey").getAsString().equals("contract:" + id + ":" + run)
                && out.get("state").getAsString().equals("completed") && out.get("endedAt").getAsLong() == 12345L,
                "complete original identity");
        var item = TaskJournalModel.item("guild", "contract_history", id, "test", row, "/mycli journal history", "");
        var page = TaskJournalModel.page(List.of(item), "history", 1);
        var hit = page.getAsJsonArray("items").get(0).getAsJsonObject();
        check(hit.get("taskKey").equals(out.get("taskKey")) && hit.get("journalState").equals(out.get("state"))
                && hit.get("state").getAsString().equals("complete") && hit.get("sourceId").equals(out.get("contractId"))
                && hit.get("runId").equals(out.get("runId")), "legacy page reconciliation");
        for (JsonObject result : List.of(TaskJournalModel.receipt(subject, id, run, List.of(), false),
                TaskJournalModel.receipt(subject, id, UUID.randomUUID().toString(), history, false),
                TaskJournalModel.receipt(subject, "tm_other", run, history, false),
                TaskJournalModel.receipt(subject, id, run, List.of(row, row), false),
                TaskJournalModel.receipt(subject, id, run, history, true)))
            check(result.get("state").getAsString().equals("unknown") && !result.has("endedAt"), "fail closed");
        check(!TaskJournalModel.marketKey("tm_test.other", run) && !TaskJournalModel.marketKey("tm_test", run.substring(0, 8))
                && !TaskJournalModel.marketKey("not_market", run), "reject non-market and abbreviated identifiers");
        row.addProperty("state", "cancelled");
        check(TaskJournalModel.receipt(subject, id, run, history, false).get("state").getAsString().equals("cancelled"),
                "abandonment cannot resolve as a completion");
    }
    public static void main(String[] ignored) {
        checkReceipt();
        for(String state:List.of("submitted","completed","claimed","complete","won")) check(TaskJournalModel.state(state).equals("complete"),"confirmed terminal mapping "+state);
        for(String state:List.of("active","paused","needs_verification","sampling")) check(TaskJournalModel.state(state).equals("active"),"live phase retains active "+state);
        for(String state:List.of("unknown","unavailable"))check(TaskJournalModel.state(state).equals("unavailable"),"unknown never complete");
        for(String state:List.of("cancelled","expired","failed")) {
            var raw=source(state);raw.addProperty("ready",true);
            var row=TaskJournalModel.item("guild","assessment","shelter_basic","小屋",raw,"/mycli guild exam status","/mycli guild exam submit");
            check(row.get("state").getAsString().equals(state),"stale ready cannot override terminal");
            check(!row.has("submitCommand"),"terminal has no resubmission");
        }
        interruptedAssessments();
        var raw=source("active");raw.addProperty("readOnly",false);var missing=new JsonArray();missing.add("roof");raw.add("missingProofs",missing);
        JsonObject before=raw.deepCopy();var row=TaskJournalModel.item("guild","assessment","shelter_basic","小屋",raw,"/mycli guild exam status","/mycli guild exam submit");
        check(raw.equals(before),"query does not mutate source");check(row.get("readOnly").getAsBoolean(),"raw action metadata cannot turn a query into a write");
        check(row.get("runId").getAsString().equals("same-original-run"),"original run retained");
        check(row.getAsJsonArray("missingProofs").get(0).getAsString().equals("roof"),"exact missing proof retained");
        row.getAsJsonArray("missingProofs").add("walls");check(raw.getAsJsonArray("missingProofs").size()==1,"source lists are not shared");
        check(row.get("journalSubmitCommand").getAsString().equals("/mycli journal submit assessment:shelter_basic"),"one authoritative submit route");
        raw.addProperty("canSubmit",false);check(!TaskJournalModel.item("guild","assessment","shelter_basic","小屋",raw,"/mycli guild exam status","/mycli guild exam submit").has("submitCommand"),"missing native proofs cannot offer premature submission");raw.remove("canSubmit");
        raw.addProperty("available",false);var unknown=TaskJournalModel.item("guild","assessment","shelter_basic","小屋",raw,"/mycli guild exam status","/mycli guild exam submit");
        check(unknown.get("state").getAsString().equals("unavailable")&&!unknown.has("submitCommand"),"unavailable snapshot never offers a write");
        raw.addProperty("nextCommand","/mycli guild claim\nstop");check(TaskJournalModel.item("guild","assessment","shelter_basic","小屋",raw,"/mycli guild exam status","").get("nextCommand").getAsString().equals("/mycli guild exam status"),"command injection rejected");
        List<JsonObject> rows=new ArrayList<>();for(int i=0;i<19;i++)rows.add(item(i%2==0?"guild":"skills","topic_"+i,"active"));rows.add(rows.getFirst().deepCopy());
        check(TaskJournalModel.unique(rows).size()==19,"same source identity deduplicated");
        for(int page=1;page<=3;page++){var out=TaskJournalModel.page(rows,"all",page);check(out.getAsJsonArray("items").size()<=7,"max seven rows");check(out.get("total").getAsInt()==19,"page totals stable");check(out.getAsJsonArray("groups").size()==2,"only two progress groups");}
        check(TaskJournalModel.page(rows,"guild",1).get("total").getAsInt()==10,"guild filter");check(TaskJournalModel.page(rows,"skills",1).get("total").getAsInt()==9,"skills filter");
        check(TaskJournalModel.page(List.of(),"all",1).getAsJsonArray("items").isEmpty(),"empty is empty, not fabricated completion");
        int pages=TaskJournalModel.page(rows,"all",1).get("pages").getAsInt();
        rejects(()->TaskJournalModel.page(rows,"old_life",1));rejects(()->TaskJournalModel.page(rows,"all",0));rejects(()->TaskJournalModel.page(rows,"all",pages+1));
        rejects(()->TaskJournalModel.item("guild","assessment","invalid\ncommand","x",source("active"),"/mycli journal",""));
        categorizedCounts();
        completeWirePages();
        historyKeepsOriginalOutcome();
        System.out.println("PASS "+checks+" task journal projection checks");
    }

    private static JsonObject record(String system, String id, JsonObject value) {
        return TaskJournalModel.item("guild", system, id, id, value, "/mycli journal", "");
    }

    private static void categorizedCounts() {
        JsonObject accepted = source("active");
        JsonObject story = source("active");
        story.addProperty("enrolled", true);
        story.addProperty("linkedTaskKey", "contract:tm_field_camp_report:same-original-run");
        var guidance = RpgStoryRules.contractGuidance("tm_field_camp_report", "tm_field_camp_report", "available");
        check(guidance.inProgress() && guidance.nextCommand().equals("/mycli guild status"), "camp story reads the already accepted original commission");
        story.addProperty("nextCommand", guidance.nextCommand());
        JsonObject promotion = new JsonObject();
        JsonObject publisher = source("open");
        publisher.addProperty("isRunner", false);
        JsonObject academy = source("ready");
        academy.addProperty("examId", "inventory_basic");
        academy.addProperty("graduated", true);
        JsonObject closed = source("completed");
        JsonObject offer = source("available");
        List<JsonObject> records = List.of(record("contract", "tm_field_camp_report", accepted), record("story", "act3_black_banner", story),
                record("assessment", "promotion", promotion), record("commission", "owner_offer", publisher), record("assessment", "inventory_basic", academy),
                record("dungeon", "crypt", source("active")), record("site_reward", "crypt", source("ready")),
                record("contract_history", "gourmet_bread", closed), record("offer", "tm_intro", offer), record("native_task", "unavailable", source("unavailable")));
        var page = TaskJournalModel.page(records, "mine", 1);
        var counts = page.getAsJsonObject("counts");
        check(counts.get("accepted").getAsInt() == 3, "own tasks only, linked mainline and dungeon reward deduplicated");
        check(counts.get("in_progress").getAsInt() == 1, "existing field commission counted once");
        check(counts.get("ready_to_turn_in").getAsInt() == 1, "earlier graduation cannot complete a newer exam");
        check(counts.get("ready_to_claim").getAsInt() == 1, "dungeon remains claimable after clear");
        check(counts.get("closed").getAsInt() == 1, "known original-life settlement is history");
        check(counts.get("available").getAsInt() == 1 && counts.get("sourcesPending").getAsInt() == 1, "offers and unavailable sources are separate");
        var storyItem = TaskJournalModel.page(records, "story", 1).getAsJsonArray("items").get(0).getAsJsonObject();
        check(storyItem.get("nextCommand").getAsString().equals("/mycli guild status"), "linked story does not offer a second acceptance");
    }

    private static void completeWirePages() {
        List<JsonObject> rows = new ArrayList<>();
        for (int i = 0; i < 8; i++) {
            JsonObject source = source("active");
            source.addProperty("nextAction", "很长的中文任务说明".repeat(128));
            rows.add(record("contract", "long_route_" + i, source));
        }
        int pages = TaskJournalModel.page(rows, "all", 1).get("pages").getAsInt();
        int received = 0;
        for (int i = 1; i <= pages; i++) {
            JsonObject wire = TaskJournalModel.page(rows, "all", i);
            wire.addProperty("subjectUuid", "822d173a-7181-3b9b-be60-804f29b24ecc");
            wire.addProperty("scope", "self");
            wire.addProperty("sessionId", "e83bc27e-f763-4943-8d0d-f7d4490d845a");
            wire.addProperty("sequence", i);
            check(TaskJournalModel.wireBytes("MC_JOURNAL " + wire) < TaskJournalModel.MAX_WIRE_BYTES, "multibyte journal line fits");
            var decoded = JsonParser.parseString(wire.toString()).getAsJsonObject();
            check(decoded.has("subjectUuid") && decoded.has("scope"), "the identity at the end remains intact");
            received += decoded.getAsJsonArray("items").size();
        }
        check(received == rows.size(), "metadata pagination never loses a task");
    }

    private static void historyKeepsOriginalOutcome() {
        JsonObject trial = new JsonObject();
        trial.addProperty("outcome", "practice_completed");
        check(TaskJournalModel.trialEnding(trial).equals("completed"), "the finished first trial is not a failure");
        trial.addProperty("outcome", "failed");
        trial.addProperty("reason", "reconnect_timeout");
        check(TaskJournalModel.trialEnding(trial).equals("expired"), "original reconnect timeout is an expiry");
        trial.addProperty("reason", "party_defeated");
        check(TaskJournalModel.trialEnding(trial).equals("failed"), "party defeat stays a failure");
        trial.addProperty("outcome", "cancelled");
        trial.addProperty("reason", "player_left");
        check(TaskJournalModel.trialEnding(trial).equals("cancelled"), "leaving is not a party wipe");
        var archived = record("dungeon_history", "crypt", source("completed"));
        var reward = record("site_reward", "crypt", source("ready"));
        var separate = source("expired");
        separate.addProperty("runId", "older-original-run");
        var counts = TaskJournalModel.page(List.of(archived, reward, record("dungeon_history", "crypt_old", separate)), "history", 1).getAsJsonObject("counts");
        check(counts.get("closed").getAsInt() == 1 && counts.get("ready_to_claim").getAsInt() == 1,
                "one original dungeon run cannot count twice after rewards become claimable");
    }

    private static JsonObject assessment(JsonObject source) {
        return TaskJournalModel.item("guild", "assessment", "inventory_basic", "行囊考试", source,
                "/mycli guild exam status", "/mycli guild exam submit");
    }

    private static void interruptedAssessments() {
        var source = source("interrupted");
        source.addProperty("reason", "timeout");
        source.addProperty("nextCommand", "/mycli guild exam start inventory_basic");
        var proofs = new JsonArray();
        proofs.add("cli_list");
        proofs.add("door_passage");
        source.add("currentPracticeProofs", proofs);

        var expired = assessment(source);
        check(expired.get("state").getAsString().equals("interrupted"), "expired assessment is interrupted");
        check(expired.get("sourceState").getAsString().equals("interrupted"), "original assessment state survives projection");
        check(expired.get("runId").getAsString().equals("same-original-run"), "original assessment run is retained");
        check(expired.get("nextCommand").getAsString().equals("/mycli guild exam start inventory_basic"), "new-start guidance is retained");
        check(!expired.get("canSubmit").getAsBoolean() && !expired.has("submitCommand")
                && !expired.has("journalSubmitCommand"), "reusable proof never authorizes submission from an old run");
        check(expired.getAsJsonArray("currentPracticeProofs").equals(proofs), "current reusable proof is available to journal readers");
        expired.getAsJsonArray("currentPracticeProofs").add("ladder_ascent");
        check(proofs.size() == 2, "projected proof list cannot mutate its source");

        source.addProperty("reason", "server_restart");
        source.addProperty("nextCommand", "/mycli guild exam resume");
        source.addProperty("ready", true);
        source.addProperty("canSubmit", true);
        source.addProperty("done", true);
        var resumable = assessment(source);
        check(resumable.get("state").getAsString().equals("interrupted"), "stale ready cannot override interrupted");
        check(resumable.get("nextCommand").getAsString().equals("/mycli guild exam resume"), "resume stays the original next command");
        check(!resumable.get("canSubmit").getAsBoolean() && !resumable.has("submitCommand"), "stale submit permission is not advertised");

        var empty = new JsonArray();
        source.add("currentPracticeProofs", empty);
        check(assessment(source).getAsJsonArray("currentPracticeProofs").isEmpty(), "empty current proof is explicit");
        source.addProperty("currentPracticeProofs", "door_passage");
        check(!assessment(source).has("currentPracticeProofs"), "non-array proof is omitted");
        var invalid = new JsonArray();
        invalid.add(true);
        source.add("currentPracticeProofs", invalid);
        check(!assessment(source).has("currentPracticeProofs"), "non-string proof IDs are omitted");
        invalid.set(0, new JsonPrimitive("x".repeat(41)));
        check(!assessment(source).has("currentPracticeProofs"), "oversized proof ID is omitted");
        invalid.set(0, new JsonPrimitive("not a proof ID"));
        check(!assessment(source).has("currentPracticeProofs"), "malformed proof ID is omitted");
        var oversized = new JsonArray();
        for (int index = 0; index < 8; index++) oversized.add("proof_" + index);
        source.add("currentPracticeProofs", oversized);
        check(assessment(source).getAsJsonArray("currentPracticeProofs").size() == 8, "all eight permitted proof IDs survive");
        var nonAssessment = TaskJournalModel.item("guild", "dungeon", "inventory_basic", "遗迹", source,
                "/mycli dungeon status", "");
        check(!nonAssessment.has("currentPracticeProofs"), "assessment proofs stay on assessment rows");
        oversized.add("proof_8");
        check(!assessment(source).has("currentPracticeProofs"), "unbounded proof arrays are omitted");
    }
}
