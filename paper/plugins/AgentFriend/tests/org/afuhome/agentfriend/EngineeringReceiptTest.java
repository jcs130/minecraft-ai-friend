package org.afuhome.agentfriend;

import com.google.gson.JsonObject;
import java.util.Arrays;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import org.bukkit.Material;
import org.afuhome.agentfriend.EngineeringSites.*;

public final class EngineeringReceiptTest {
    private static int checks;
    private static void check(boolean ok, String label) {
        if (!ok) throw new AssertionError(label);
        checks++;
    }
    private static Cell cell(Material material) { return new Cell(material, false, false); }
    private static GuildManager.Contract contract(GuildManager.Goal goal) {
        return new GuildManager.Contract("tm_fixture", "test", "", Material.PISTON, goal, 1, 0, 0, 0, 0, null, 0);
    }
    private static JsonObject output(Result result, Pos pos) {
        for (var value : result.evidence().getAsJsonArray("signalOutputs"))
            if (value.getAsJsonObject().get("at").getAsString().equals(pos.key())) return value.getAsJsonObject();
        throw new AssertionError("missing output " + pos.key());
    }
    public static void main(String[] args) {
        var a = new Pos(0, 1, 0);
        var b = new Pos(1, 1, 0);
        var c = new Pos(2, 1, 0);
        var d = new Pos(3, 1, 0);
        var box = new Box(a, new Pos(15, 1, 0));
        var parts = Map.of(Material.REDSTONE_LAMP, 2, Material.PISTON, 2, Material.STONE_BUTTON, 1,
                Material.REDSTONE_WIRE, 8);
        var site = new Site("fixture", "world", box, parts.keySet(), 1, null, null, parts,
                Map.of(c, Material.PISTON, b, Material.REDSTONE_LAMP, d, Material.PISTON, a, Material.REDSTONE_LAMP));
        var task = contract(GuildManager.Goal.REDSTONE);
        Material[] baseline = new Material[box.volume()];
        Arrays.fill(baseline, Material.AIR);
        Cell[] cells = new Cell[box.volume()];
        Arrays.fill(cells, cell(Material.AIR));
        cells[0] = cells[1] = cell(Material.REDSTONE_LAMP);
        cells[2] = cells[3] = cell(Material.PISTON);
        cells[4] = cell(Material.STONE_BUTTON);
        Arrays.fill(cells, 5, 11, cell(Material.REDSTONE_WIRE));
        var incomplete = EngineeringSites.evaluate(site, baseline, cells, task,
                Map.of(a, 3, b, 3, c, 1, d, 1, new Pos(80, 9, -4), 3));
        var evidence = incomplete.evidence();
        check(!incomplete.ready() && incomplete.reason().equals("missing_components"), "parts take priority");
        check(evidence.getAsJsonObject("missingComponents").get("REDSTONE_WIRE").getAsInt() == 2, "two more dust");
        check(evidence.get("signalOutputsVerified").getAsInt() == 2 &&
                evidence.get("signalOutputsRequired").getAsInt() == 4, "legacy totals");
        var rows = evidence.getAsJsonArray("signalOutputs");
        check(rows.size() == 4 && rows.get(0).getAsJsonObject().get("at").getAsString().equals(a.key()), "sorted targets only");
        for (Pos pos : Set.of(c, d)) {
            var row = output(incomplete, pos);
            check(row.get("reason").getAsString().equals("missing_on") && row.get("seenOff").getAsBoolean()
                    && !row.get("seenOn").getAsBoolean() && !row.get("verified").getAsBoolean(), "needs extension");
        }
        cells[11] = cells[12] = cell(Material.REDSTONE_WIRE);
        var reset = EngineeringSites.evaluate(site, baseline, cells, task, Map.of());
        check(reset.reason().equals("signal_not_observed") && reset.evidence().get("signalOutputsVerified").getAsInt() == 0
                && output(reset, a).get("reason").getAsString().equals("not_sampled"), "no samples after edit");
        var on = EngineeringSites.evaluate(site, baseline, cells, task, Map.of(a, 3, b, 3, c, 3, d, 2));
        check(!on.ready() && on.evidence().get("signalOutputsVerified").getAsInt() == 3 &&
                output(on, d).get("reason").getAsString().equals("missing_off"), "one needs release");
        var all = Map.of(a, 3, b, 3, c, 3, d, 3);
        var ok = EngineeringSites.evaluate(site, baseline, cells, task, all);
        check(ok.ready() && ok.progress() == 1 && output(ok, d).get("verified").getAsBoolean(), "completed");
        var bad = EngineeringSites.evaluate(site, baseline, cells, task, Map.of(a, 3, b, 3, c, 3, d, 7));
        check(!bad.ready() && output(bad, d).get("reason").getAsString().equals("invalid_sample"), "invalid bits");
        baseline[15] = Material.REDSTONE_WIRE;
        var moved = EngineeringSites.evaluate(site, baseline, cells, task, all);
        check(!moved.ready() && moved.evidence().getAsJsonObject("added").get("REDSTONE_WIRE").getAsInt() == 7, "net delta");
        baseline[2] = Material.PISTON;
        cells[3] = cell(Material.STONE);
        var stale = EngineeringSites.evaluate(site, baseline, cells, task, all);
        check(output(stale, c).get("reason").getAsString().equals("unchanged_baseline"), "preexisting output");
        check(output(stale, d).get("reason").getAsString().equals("wrong_material")
                && !output(stale, d).get("seenOn").getAsBoolean(), "old signal cannot verify replacement");
        var build = EngineeringSites.evaluate(site, baseline, cells, contract(GuildManager.Goal.BUILD), all);
        check(build.ready() && !build.evidence().has("signalOutputs"), "unrelated construction unchanged");
        var receipt = new JsonObject();
        UUID subject = UUID.randomUUID();
        TaskMarketManager.bindEngineeringReceipt(receipt, subject, "", 1);
        TaskMarketManager.bindEngineeringReceipt(receipt, subject, "run", 0);
        check(receipt.size() == 0, "no fabricated binding");
        TaskMarketManager.bindEngineeringReceipt(receipt, subject, "run", 2);
        check(receipt.get("subjectUuid").getAsString().equals(subject.toString())
                && receipt.get("runId").getAsString().equals("run") && receipt.get("step").getAsInt() == 2
                && !receipt.has("allowed"), "correlation does not grant permissions");
        System.out.println("EngineeringReceiptTest passed " + checks + " checks");
    }
}
