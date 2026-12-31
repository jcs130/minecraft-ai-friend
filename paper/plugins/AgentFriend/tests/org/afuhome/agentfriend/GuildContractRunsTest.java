package org.afuhome.agentfriend;

import com.google.gson.JsonObject;
import org.bukkit.configuration.file.YamlConfiguration;
import java.util.UUID;

public final class GuildContractRunsTest {
    static int count;
    static void check(boolean condition, String name) {
        if (!condition) throw new AssertionError(name);
        count++;
    }
    static JsonObject snapshot(YamlConfiguration yaml, UUID who, String id) {
        var data = new JsonObject();
        GuildContractRuns.identify(yaml, who, id, data);
        data.addProperty("status", "ready_to_submit");
        return TaskJournalModel.item("guild", "contract", id, "协力", data, "/mycli guild status", "/mycli guild claim");
    }
    private static void donations() {
        String id = "db_20261231_supply_engineering_stone";
        String run = UUID.randomUUID().toString();
        JsonObject accepted = new JsonObject();
        accepted.addProperty("activeId", id);
        accepted.addProperty("status", "active");
        accepted.addProperty("taskKey", "contract:" + id + ":" + run);
        accepted.addProperty("runId", run);
        for (int count : new int[]{0, 7, 24}) {
            JsonObject source = accepted.deepCopy();
            source.addProperty("progress", count);
            source.addProperty("target", 24);
            if (count == 24) source.addProperty("status", "ready_to_submit");
            GuildContractRuns.describeDonation(source, id, "minecraft:stone_bricks", 24, count);
            var need = source.getAsJsonObject("deliveryRequirement");
            check(need.get("itemId").getAsString().equals("minecraft:stone_bricks")
                    && need.get("plainOnly").getAsBoolean() && need.get("inventory").getAsString().equals("player_storage"), "storage and plain material");
            check(need.get("progress").getAsInt() == count && need.get("quantity").getAsInt() == 24
                    && need.get("remaining").getAsInt() == 24 - count, "current, not cumulative");
            var row = TaskJournalModel.item("guild", "contract", id, "石砖", source, "/mycli guild status", "/mycli guild claim");
            check(need.equals(row.get("deliveryRequirement")), "journal requirement projection");
            row.addProperty("large", "夜".repeat(3000));
            var page = TaskJournalModel.page(java.util.List.of(row), "mine", 1);
            var compact = page.getAsJsonArray("items").get(0).getAsJsonObject();
            check(compact.get("detailsOmitted").getAsBoolean() && run.equals(compact.get("runId").getAsString())
                    && need.equals(compact.get("deliveryRequirement")), "bounded mine page preserves requirement and run");
            check(page.getAsJsonObject("counts").get("accepted").getAsInt() == 1, "requirement not a second task");
            check(!TaskJournalModel.item("guild", "contract_history", id, "石砖", source, "", "").has("deliveryRequirement"), "no history reservation");
            source.addProperty("runId", UUID.randomUUID().toString());
            check(!TaskJournalModel.item("guild", "contract", id, "石砖", source, "", "").has("deliveryRequirement"), "no other run");
        }
        for (var key : java.util.List.of("activeId", "taskKey", "runId", "status")) {
            JsonObject missing = accepted.deepCopy();
            missing.remove(key);
            GuildContractRuns.describeDonation(missing, id, "minecraft:stone_bricks", 24, 1);
            check(!missing.has("deliveryRequirement"), "no unbound requirement " + key);
        }
        for (String terminal : java.util.List.of("expired", "completed", "cancelled", "paused", "unavailable", "withdrawn_offer")) {
            JsonObject closed = accepted.deepCopy();
            closed.addProperty("status", terminal);
            GuildContractRuns.describeDonation(closed, id, "minecraft:stone_bricks", 24, 1);
            check(!closed.has("deliveryRequirement"), "no closed requirement " + terminal);
        }
        GuildContractRuns.describeDonation(accepted, "another", "minecraft:stone_bricks", 24, 1);
        check(!accepted.has("deliveryRequirement"), "mismatched frozen contract");
        GuildContractRuns.describeDonation(accepted, id, "minecraft:stone_bricks", 24, 25);
        check(!accepted.has("deliveryRequirement"), "invalid count");
    }

    public static void main(String[] args) throws Exception {
        donations();
        var yaml = new YamlConfiguration();
        UUID a = UUID.randomUUID(), b = UUID.randomUUID(), other = UUID.randomUUID();
        String id = "db_20261215_team_day";
        String base = "guild-players." + a + ".active";
        String market = UUID.randomUUID().toString();
        for (UUID who : java.util.List.of(a,b)) {
            yaml.set("guild-players." + who + ".active.id", id);
            yaml.set("guild-players." + who + ".active.accepted", "2026-12-15");
            yaml.set("guild-players." + who + ".active.progress", 0);
        }
        yaml.set("guild-players." + other + ".active.id", "tm_camp");
        yaml.set("guild-players." + other + ".active.market.run", market);
        String original = yaml.saveToString();
        check(GuildContractRuns.migrate(yaml), "legacy slot upgraded");
        check(!GuildContractRuns.migrate(yaml), "no edits on second boot");
        String run = GuildContractRuns.run(yaml,a,id);
        check(!run.isEmpty() && !run.equals(GuildContractRuns.run(yaml,b,id)), "owner scoped");
        check(!GuildContractRuns.matches(yaml,b,id,run), "no transfer");
        check(!GuildContractRuns.matches(yaml,a,"db_other",run), "not another id");
        check(!yaml.contains("guild-players." + other + ".active.runId")
                && market.equals(GuildContractRuns.run(yaml,other,"tm_camp")), "use actual market id");
        check(!yaml.contains(base+".acceptedAt"),"no fake clock for legacy");
        var retry = new YamlConfiguration();
        retry.loadFromString(original);
        check(GuildContractRuns.migrate(retry) && run.equals(GuildContractRuns.run(retry,a,id)), "restart before save");
        for (String contract : java.util.List.of(id, "party_oath", "pair_deep", "pair_teach", "tm_some_market")) {
            var data = new JsonObject();
            data.addProperty("status", "active");
            data.addProperty("runId", run);
            data.addProperty("nextAction", "同一册".repeat(1200));
            GuildContractRuns.partyRequirement(data, contract, 2);
            var entry = TaskJournalModel.item("guild","contract",contract,"考核",data,"/mycli guild status","");
            var mine = TaskJournalModel.page(java.util.List.of(entry),"mine",1).getAsJsonArray("items").get(0).getAsJsonObject();
            boolean allowed = !contract.startsWith("tm_") && !contract.equals("pair_teach");
            check(mine.get("detailsOmitted").getAsBoolean() && mine.get("requiredFloor").getAsInt() == 2 &&
                    mine.get("companionEligible").getAsBoolean()==allowed &&
                    mine.get("partyRequirement").getAsString().equals(allowed ? "teammate_or_companion_combat"
                            : contract.equals("pair_teach") ? "novice_teammate" : "teammate"),
                    "trusted party terms survive long-row reduction for " + contract);
        }
        for (int floor : java.util.List.of(1,2)) {
            String old = "旧提示，须邀请两位玩家";
            var legacy = new DailyBoardManager.Card(id,"team_day","old-entry","20261215","结伴向前",
                    old,"",org.bukkit.Material.SHIELD,"party_floor",null,1,floor,7,3,org.bukkit.Material.GOLDEN_APPLE,1,0);
            String line = legacy.contract().description();
            check(line.contains("玩家队友") && line.contains("伙伴无需组队邀请") && line.contains("第 " + floor + " 层"),
                    "loaded board describes both eligibility paths and actual floor");
            check(legacy.description().equals(old) && old.equals(legacy.save().get("description"))
                    && legacy.signature().equals("old-entry"), "loading does not rewrite an active board");
        }
        var one = snapshot(yaml,a,id);
        String key = "contract:" + id + ":" + run;
        check(one.get("taskKey").getAsString().equals(key), "batch key");
        check(one.get("itemId").getAsString().equals("contract:"+id),"stable item id");
        check(one.get("journalSubmitCommand").getAsString().equals("/mycli journal submit "+key),"bound submit");
        for(int i=0;i<17;i++){
            String saved = yaml.saveToString();
            yaml.loadFromString(saved);
            check(!GuildContractRuns.migrate(yaml) && snapshot(yaml,a,id).equals(one), "identical after reconnect "+i);
        }
        check(!GuildContractRuns.finish(yaml,b,id,run,"协力","completed",1,1,99), "foreign settlement refused");
        check(GuildContractRuns.finish(yaml,a,id,run,"协力","cancelled",0,1,100), "abandon");
        check(!GuildContractRuns.finish(yaml,a,id,run,"协力","completed",1,1,101), "terminal not replaceable");
        yaml.set(base,null);
        yaml.set(base+".id",id);
        yaml.set(base+".accepted","2026-12-15");
        GuildContractRuns.start(yaml,a,id,102);
        var two = snapshot(yaml,a,id);
        String current = two.get("runId").getAsString();
        check(!current.equals(run) && two.get("acceptedAt").getAsLong()==102,"new on same day");
        check(!GuildContractRuns.finish(yaml,a,id,run,"协力","completed",1,1,103),"stale callback");
        check(!TaskJournalModel.submitKey(two).equals(TaskJournalModel.submitKey(one)),"old menu stale");
        two.addProperty("stage",1);
        String stage = TaskJournalModel.submitKey(two);
        two.addProperty("stage",2);
        check(!TaskJournalModel.submitKey(two).equals(stage),"same run different stage");
        String clearedRoom = UUID.randomUUID() + ":2";
        yaml.set(base + ".trialRoom", clearedRoom);
        yaml.set(base + ".partyProof","companion_in_combat");
        check(!one.has("partyProof") && snapshot(yaml,a,id).get("partyProof").getAsString().equals("companion_in_combat"),
                "party evidence belongs to the new attempt");
        check(GuildContractRuns.finish(yaml,a,id,current,"协力","completed",1,1,104), "delivered");
        yaml.set(base,null);
        yaml.set(base+".id",id);
        GuildContractRuns.start(yaml,a,id,105);
        check(GuildContractRuns.finish(yaml,a,id,GuildContractRuns.run(yaml,a,id),"协力","expired",0,1,107), "daily expiry");
        yaml.set(base,null);
        yaml.loadFromString(yaml.saveToString());
        var rows = GuildContractRuns.history(yaml,a);
        check(rows.size()==3 && GuildContractRuns.history(yaml,b).isEmpty(),"private history");
        check(!rows.get(2).has("acceptedAt") && rows.get(2).get("reason").getAsString().equals("abandoned"), "old slot");
        check(rows.get(0).get("state").getAsString().equals("expired"), "expiry evidence");
        check(!rows.get(0).has("partyProof") && !rows.get(2).has("partyProof") &&
                rows.get(1).get("trialRoom").getAsString().equals(clearedRoom) &&
                rows.get(1).get("partyProof").getAsString().equals("companion_in_combat"),"room and source survive a restart");
        check(rows.get(1).get("runId").getAsString().equals(current) &&
                rows.get(1).get("rewardStatus").getAsString().equals("settled"),"completed original run");
        var done = TaskJournalModel.item("guild","contract_history",id,"协力",rows.get(1),"/mycli journal history","");
        check(!done.has("submitCommand") && done.get("taskKey").equals(two.get("taskKey")),"history uses identical key");
        System.out.println("GuildContractRunsTest PASS " + count);
    }
}
