package org.afuhome.agentfriend;

import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import java.util.List;

public final class RpgCampaignJournalTreeTest {
    private static int checks;

    public static void main(String[] args) {
        var act1 = chapter("act1", "第一章", List.of());
        var act2 = chapter("act2", "第二章", List.of("act1"));
        var act3 = chapter("act3", "第三章", List.of("act2"));
        var catalogue = List.of(act1, act2, act3);
        var snapshot = parse("""
                {"enabled":true,"tracking":true,"status":"active","acceptedAt":100,
                 "completedChapters":["act1"],"chapterRewards":[{"chapter":"act1","rewardState":"pending","completedAt":80}],
                 "verifiedSteps":1,"eligibleSteps":2,"totalSteps":3,
                 "blockedReason":"exam_contract_incompatible","contractState":"blocked_by_exam",
                 "nextCommand":"/mycli guild exam status",
                 "stages":[{"id":"join","title":"加入公会","kind":"member","done":true},
                           {"id":"catalog","title":"浏览目录","kind":"catalog","done":true},
                           {"id":"contract","title":"完成委托","kind":"contract","current":true,"contractId":"tm_field_camp_report"}]}
                """);
        var original = snapshot.deepCopy();
        var tree = RpgCampaign.journalTree(catalogue, act2, snapshot, true);
        var nodes = tree.getAsJsonArray("nodes");
        check(nodes.size() == 6 && tree.get("readOnly").getAsBoolean(), "all chapters, only enrolled stages");
        check(tree.get("progress").getAsInt() == 1 && tree.get("target").getAsInt() == 3, "progress uses ledger completion");
        check(tree.get("enrolled").getAsBoolean() && tree.get("tracking").getAsBoolean(), "root enrollment and tracking");
        check(field(nodes.get(0).getAsJsonObject(), "id").equals("act1") && field(node(tree, "act1"), "state").equals("complete"), "completed chapter order and state");
        check(field(node(tree, "act1"), "rewardState").equals("pending"), "pending reward is separate from completion");
        check(field(node(tree, "act2"), "parentId").equals("mainline") && node(tree, "act2").getAsJsonArray("requires").get(0).getAsString().equals("act1"), "chapter prerequisite");
        check(field(node(tree, "act2:join"), "state").equals("complete") && node(tree, "act2:join").get("verified").getAsBoolean(), "verified step");
        check(field(node(tree, "act2:catalog"), "state").equals("verification_pending") && !node(tree, "act2:catalog").get("verified").getAsBoolean(), "eligible step awaits persisted verification");
        var current = node(tree, "act2:contract");
        check(field(current, "state").equals("blocked") && field(current, "blockedReason").equals("exam_contract_incompatible"), "keep prerequisite blocker");
        check(field(current, "parentId").equals("act2") && current.getAsJsonArray("requires").get(0).getAsString().equals("act2:catalog"), "stage ancestry and order");
        check(field(current, "contractId").equals("tm_field_camp_report") && field(current, "sourceState").equals("blocked_by_exam"), "original required commission and state");
        check(field(tree, "nextCommand").equals("/mycli guild exam status") && field(current, "nextCommand").equals(field(tree, "nextCommand")), "preserve original safe next command");
        check(!current.has("runId") && current.get("acceptedAt").getAsInt() == 100, "no invented run or timestamp");
        check(field(node(tree, "act3"), "state").equals("locked") && !node(tree, "act3").has("nextCommand"), "future chapter has no action");
        check(original.equals(snapshot), "export does not mutate facts");

        var idle = parse("{\"enabled\":true,\"status\":\"not_started\"}");
        var idleTree = RpgCampaign.journalTree(catalogue, null, idle, true);
        check(field(idleTree, "nextCommand").equals("/mycli world story start act1") && !idleTree.get("enrolled").getAsBoolean(), "eligible idle reader sees optional start");
        var ineligibleTree = RpgCampaign.journalTree(catalogue, null, idle, false);
        check(!node(ineligibleTree, "act1").has("nextCommand") && field(ineligibleTree, "nextCommand").endsWith("story status"), "ineligible reader sees no start command");
        var side = chapter("side_weekly", "独立支线", List.of());
        var busyTree = RpgCampaign.journalTree(catalogue, side, idle, true);
        check(field(busyTree, "blockingStoryChapter").equals("side_weekly") && !node(busyTree, "act1").has("nextCommand"), "occupied story slot does not advertise another start");
        idle.addProperty("enabled", false);
        var unavailableTree = RpgCampaign.journalTree(catalogue, null, idle, true);
        check(field(unavailableTree, "state").equals("unavailable") && !node(unavailableTree, "act1").has("nextCommand"), "disabled catalogue is read-only");
        var frozenTree = RpgCampaign.journalTree(List.of(act1, act3), act2, snapshot, true);
        check(field(node(frozenTree, "act2"), "state").equals("active") && node(frozenTree, "act2:contract").get("current").getAsBoolean(), "enrolled chapter survives removal from catalogue");
        check(field(node(frozenTree, "act2"), "detailsCommand").equals("/mycli world story status"), "frozen chapter uses surviving details route");
        System.out.println(checks + " RpgCampaign journal checks passed");
        System.out.println(tree);
    }

    private static RpgStoryRules.Chapter chapter(String id, String title, List<String> requires) {
        return new RpgStoryRules.Chapter(id, title, "测试章节", requires, List.of(
                new RpgStoryRules.Stage("join", "加入公会", RpgStoryRules.Kind.MEMBER, "", "加入公会", "/mycli guild status"),
                new RpgStoryRules.Stage("catalog", "浏览目录", RpgStoryRules.Kind.CATALOG, "", "浏览目录", "/mycli tasks list"),
                new RpgStoryRules.Stage("contract", "完成委托", RpgStoryRules.Kind.CONTRACT, "tm_field_camp_report", "完成委托", "/mycli guild status")));
    }

    private static JsonObject node(JsonObject tree, String id) {
        for (var entry : tree.getAsJsonArray("nodes")) {
            var row = entry.getAsJsonObject();
            if (field(row, "id").equals(id)) return row;
        }
        throw new AssertionError("Missing node: " + id);
    }

    private static JsonObject parse(String json) { return JsonParser.parseString(json).getAsJsonObject(); }
    private static String field(JsonObject json, String field) { return json.get(field).getAsString(); }
    private static void check(boolean pass, String name) {
        if (!pass) throw new AssertionError(name);
        checks++;
    }
}
