package org.afuhome.agentfriend;

import java.util.UUID;

public final class PublicFarmTest {
    private static int checks;
    private static void check(boolean condition, String message) {
        if (!condition) throw new AssertionError(message);
        checks++;
    }
    private static String farm(int x, int y, int z) {
        return PublicFarm.farm("world", "minecraft:overworld", x, y, z);
    }
    public static void main(String[] args) {
        for (int[] point : new int[][]{{-553,67,-449},{-560,67,-451},{-560,67,-449},{-558,67,-449}}) {
            check("main_city".equals(farm(point[0],point[1],point[2])), "reported crop cell");
            check(farm(point[0],point[1]-1,point[2]) == null, "soil is never a crop cell");
        }
        check("spawn_village".equals(farm(-1123,64,-604)), "spawn edge");
        check(farm(-1129,64,-610) == null && farm(-559,67,-452) == null, "storage");
        check(farm(-1126,64,-607) == null && farm(-556,67,-449) == null, "irrigation");
        check(farm(-552,67,-449) == null && farm(-561,67,-449) == null, "outside");
        check(PublicFarm.farm("world","minecraft:aincrad",-560,67,-449) == null, "wrong dimension");
        check(PublicFarm.farm("other","minecraft:overworld",-560,67,-449) == null, "wrong world");
        var ledger = new PublicFarm();
        UUID world = UUID.randomUUID(), a = UUID.randomUUID(), b = UUID.randomUUID();
        var cell = new PublicFarm.Cell(world,-560,67,-449);
        check(!ledger.canReplant(cell, a, "wheat"), "empty field without evidence");
        ledger.harvested(cell, a, "wheat");
        check(ledger.canReplant(cell, a, "wheat") && ledger.canReplant(cell, a, "wheat"), "read-only");
        check(!ledger.canReplant(cell, b, "wheat"), "other actor");
        check(!ledger.canReplant(cell, a, "potatoes"), "other crop");
        check(!ledger.canReplant(new PublicFarm.Cell(world,-560,67,-450), a, "wheat"), "other block");
        check(!ledger.canReplant(new PublicFarm.Cell(UUID.randomUUID(),-560,67,-449), a, "wheat"), "other world identity");
        ledger.changed(cell);
        check(!ledger.canReplant(cell, a, "wheat"), "replay");
        ledger.harvested(cell, b, "stone");
        check(!ledger.canReplant(cell, b, "stone"), "non-crop");
        System.out.println("PASS " + checks + " public farm checks");
    }
}
