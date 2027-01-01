package qiandeng.folkways.settlement;

import static qiandeng.folkways.settlement.FoodRules.*;

public final class FoodRulesTest {
    private static int cases;
    private static void check(boolean pass, String label) {
        if (!pass) throw new AssertionError(label);
        cases++;
    }

    public static void main(String[] args) {
        var city = new Stock(0, 74, 163, 0, 0);
        var village = new Stock(0, 20, 56, 0, 0);
        check(next(city, true, true, false, false, 2, 100, Job.WAIT) == Job.BAKE, "city makes food first");
        check(next(city, true, true, false, false, 2, 100, Job.BAKE) == Job.PLANT, "city alternates");
        check(next(village, false, false, true, true, 2, 100, Job.WAIT) == Job.BAKE, "village makes food");
        check(next(village, false, false, true, true, 2, 100, Job.BAKE) == Job.HARVEST, "village reaps");
        check(!new Stock(0, 14, 0, 0, 0).mayBake(true), "city reserve");
        check(new Stock(0, 15, 0, 0, 0).mayBake(true), "city exact");
        check(!new Stock(0, 8, 0, 0, 0).mayBake(false), "village reserve");
        check(new Stock(0, 9, 0, 0, 0).mayBake(false), "village exact");
        check(!new Stock(60, 74, 0, 0, 0).mayBake(true), "bread cap");
        check(!new Stock(0, 74, 0, 60, 0).mayBake(true), "reserved wheat");
        check(!new Stock(0, 74, 0, Integer.MAX_VALUE, 0).mayBake(true), "whole-bin hold");
        check(new Stock(0, 20, 19, 0, 3).spareSeeds() == 0, "reserved seeds");
        check(new Stock(0, 20, 6, 0, Integer.MAX_VALUE).spareSeeds() == 0, "hold cannot overflow");
        check(new Stock(0, 20, 20, 0, 3).spareSeeds() == 1, "unreserved surplus");
        check(due(1, -1), "first work");
        check(!due(101, 101), "same tick reload");
        check(!due(200, 101), "cooldown survives restart");
        check(due(201, 101), "normal cadence");
        check(!due(98, 101), "clock rollback");
        check(mayStaff("", true), "idle farmer");
        check(mayStaff("folkways_vanilla:strolling", true), "free stroll");
        check(mayStaff("folkways_vanilla:relaxing", true), "free leisure");
        check(!mayStaff("folkways_vanilla:relaxing", false), "occupied hands");
        check(!mayStaff("folkways_core:walking", true), "active journey");
        check(!mayStaff("folkways_vanilla:eating", true), "meal");
        check(!mayStaff("unregistered:strolling", true), "unknown role");
        var reserved = new Stock(0, 20, 56, 12, 40);
        check(next(reserved, false, true, false, false, 2, 50, Job.WAIT) == Job.WAIT, "no borrowing");
        check(next(village, false, false, true, false, 2, 0, Job.BAKE) == Job.COMPOST, "seed pressure");
        check(next(new Stock(5, 6, 56, 0, 0), false, false, false, true, 2, 50, Job.WAIT) == Job.COMPOST,
                "village surplus seeds feed composter");
        check(next(new Stock(5, 6, 32, 0, 0), false, false, false, true, 2, 50, Job.WAIT) == Job.WAIT,
                "village buffer protects seed reserve");
        check(next(city, true, false, false, true, 8, 20, Job.BAKE) == Job.FERTILIZE, "use actual output");
        check(next(city, true, false, false, true, 2, 20, Job.BAKE) == Job.COMPOST, "recycle surplus");
        check(next(city, true, false, false, false, 8, 20, Job.BAKE) == Job.BAKE, "never fertilize air");
        check(next(city, true, false, false, true, -1, 20, Job.BAKE) == Job.BAKE, "no composter");
        var noWheat = new Stock(2, 0, 16, 0, 0);
        check(next(noWheat, true, true, false, false, 2, 100, Job.WAIT) == Job.WAIT, "seed floor");
        check(next(noWheat, true, true, true, false, 2, 100, Job.WAIT) == Job.HARVEST, "harvest can self-seed");
        check(next(noWheat, false, false, true, false, -1, 2, Job.WAIT) == Job.WAIT, "no drop overflow");
        for (boolean main : new boolean[]{false, true}) {
            // Replay from saved stock, including occupied/held slots. Never spend wheat or seeds twice.
            int wheat = main ? 74 : 20, seeds = main ? 163 : 56;
            int start = wheat, originalSeed = seeds, bread = 0, available = main ? 14 : 0, harvest = 0, planted = 0;
            int ready = main ? 0 : 4;
            Job prev = Job.WAIT;
            for (int t = 0; t < 120; t++) {
                var job = next(new Stock(bread, wheat, seeds, 2, 1), main, available > 0, ready > 0, false, -1, 60, prev);
                switch (job) {
                    case BAKE -> { wheat -= 3; bread++; }
                    case PLANT -> { seeds--; available--; planted++; }
                    case HARVEST -> { wheat++; ready--; harvest++; }
                    case WAIT -> {}
                    default -> throw new AssertionError("unexpected work");
                }
                prev = job;
            }
            check(bread > 0 && wheat + 3 * bread == start + harvest, "mass balance");
            check(wheat >= (main ? 12 : 6) + 2, "reserved food survives");
            check(seeds + planted == originalSeed && seeds >= 17, "reserved seed survives");
            check(available == 0 && ready == 0, "all work done");
        }
        System.out.println("FoodRulesTest OK " + cases);
    }
}
