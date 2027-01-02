package qiandeng.folkways.settlement;

import static qiandeng.folkways.settlement.FoodRules.*;
import java.util.Arrays;
import java.util.Comparator;
import java.util.stream.IntStream;

public final class FoodRulesTest {
    private static int cases;
    private static void check(boolean pass, String label) {
        if (!pass) throw new AssertionError(label);
        cases++;
    }

    public static void main(String[] args) {
        check(meal(false, false, 11, 0, 0) == Meal.ORIGINAL, "outside scope or disabled");
        check(meal(true, true, 11, 0, 0) == Meal.ORIGINAL, "active order unchanged");
        check(meal(true, true, 11, 20, 5) == Meal.ORIGINAL, "never withdraw an existing order");
        check(meal(true, false, 11, 0, 0) == Meal.SINGLE, "empty pack in shortage");
        check(meal(true, false, 11, 15, 0) == Meal.SINGLE, "full portion fits");
        check(meal(true, false, 11, 16, 0) == Meal.DEFER, "full portion would not fit");
        check(meal(true, false, 11, 0, 1) == Meal.DEFER, "use existing food before reordering");
        check(meal(true, false, 11, 20, 0) == Meal.DEFER, "no stockpiling at full hunger");
        check(meal(true, false, 11, 0, -1) == Meal.ORIGINAL, "unknown pack");
        check(meal(true, false, 11, Float.NaN, 0) == Meal.ORIGINAL, "missing hunger");
        check(meal(true, false, 0, 0, 0) == Meal.ORIGINAL, "no new orders");
        // Replay five empty packs plus one well-stocked porter. Only the fake planner in this test
        // settles orders. The production hook must never call submit/withdraw or adjust inventory.
        int[] fullness = {0, 0, 0, 0, 0, 19};
        int[] packed = {0, 0, 0, 0, 0, 45};
        int[] roster = new int[6];
        int supply = 5;
        for (int round = 0; round < 6; round++) {
            long tick = 100L * round;
            var byHunger = Comparator.<Integer>comparingLong(i -> mealOrder(fullness[i], i, 6, tick));
            var order = IntStream.range(0, 6).boxed().sorted(byHunger)
                    .filter(i -> meal(true, false, 11, fullness[i], packed[i]) == Meal.SINGLE).findFirst();
            check(order.isPresent(), "eligible resident");
            if (supply > 0) {
                supply--;
                fullness[order.get()] += 5;
            }
            roster[round] = IntStream.range(0, 6).boxed().min(
                    Comparator.comparingLong(i -> mealOrder(0, i, 6, tick))).orElseThrow();
        }
        check(Arrays.equals(fullness, new int[]{5,5,5,5,5,19}) && supply == 0, "five meals, five people");
        check(Arrays.stream(roster).distinct().count() == 6, "no fixed first resident");
        check(mealOrder(0, 0, 6, 101) < mealOrder(5, 1, 6, 101), "hungrier before turn");

        check(withCarrots(Job.WAIT, false, true, 24, 40, false) == Job.WAIT, "fresh extension disabled");
        check(withCarrots(Job.COMPOST, true, false, 24, 40, false) == Job.COMPOST, "immature crop");
        check(withCarrots(Job.WAIT, true, true, 24, 40, false) == Job.CARROTS, "harvest ripe carrots");
        check(withCarrots(Job.BAKE, true, true, 24, 40, true) == Job.BAKE, "preserve bread production");
        check(withCarrots(Job.WAIT, true, true, 61, 40, false) == Job.WAIT, "cap crop inventory");
        check(withCarrots(Job.WAIT, true, true, 24, 3, false) == Job.WAIT, "full storage refuses");
        check(withCarrots(Job.WAIT, true, true, 60, 4, false) == Job.CARROTS, "exact room sufficient");
        for (int drops : new int[]{-1, 0, 1, 6, Integer.MAX_VALUE}) {
            check(carrotSurplus(drops) == -1, "reject empty or nonstandard harvest");
        }
        int raw = 0, stored = 0, replanted = 0;
        for (int drops : new int[]{2, 3, 4, 5}) {
            raw += drops;
            stored += carrotSurplus(drops);
            replanted++;
            check(raw == stored + replanted, "replant from actual yield, no extra carrots");
        }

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
        var memo = new TickMemo<Object, Integer>();
        var serverA = new Object();
        var serverB = new Object();
        int[] loads = {0};
        check(memo.get(serverA, 100L, () -> ++loads[0]) == 1, "first tick loads");
        check(memo.get(serverA, 100L, () -> ++loads[0]) == 1 && loads[0] == 1, "same tick reuses cache");
        check(memo.get(serverA, 101L, () -> ++loads[0]) == 2 && loads[0] == 2, "next tick refreshes");
        check(memo.get(serverB, 101L, () -> ++loads[0]) == 3 && loads[0] == 3, "distinct server refreshes");
        memo.invalidate();
        check(memo.get(serverB, 101L, () -> ++loads[0]) == 4 && loads[0] == 4, "invalidate forces reload");
        System.out.println("FoodRulesTest OK " + cases);
    }
}
