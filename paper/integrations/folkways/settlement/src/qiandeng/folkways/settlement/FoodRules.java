package qiandeng.folkways.settlement;

import java.util.function.Supplier;

/** One physical action per settlement per interval. No catch-up, credits or inferred harvest. */
public final class FoodRules {
    static final int PERIOD = 100;
    static final int MIN_SEEDS = 16;
    static final int MAX_BREAD = 60;
    private FoodRules() {}

    /** Single-thread per-tick cache keyed by owner identity and tick count. */
    static final class TickMemo<K, V> {
        private K owner;
        private long tick = Long.MIN_VALUE;
        private V value;
        private boolean valid;

        V get(K currentOwner, long currentTick, Supplier<V> loader) {
            if (valid && owner == currentOwner && tick == currentTick) {
                return value;
            }
            V computed = loader.get();
            owner = currentOwner;
            tick = currentTick;
            value = computed;
            valid = true;
            return computed;
        }

        void invalidate() {
            owner = null;
            tick = Long.MIN_VALUE;
            value = null;
            valid = false;
        }
    }

    public enum Meal { ORIGINAL, DEFER, SINGLE }

    /** Only reduce fresh ration goals. Removing an existing goal would cancel its reservation. */
    public static Meal meal(boolean scoped, boolean live, long quantity, float fullness, int packedNutrition) {
        if (!scoped || live || quantity < 1 || !Float.isFinite(fullness)
                || fullness < 0 || fullness > 20 || packedNutrition < 0) return Meal.ORIGINAL;
        // Vanilla bread restores five points. Don't order another until the last portion was eaten.
        return packedNutrition == 0 && fullness <= 15 ? Meal.SINGLE : Meal.DEFER;
    }

    /** The hungriest go first. Rotate ties between native planning sweeps. */
    public static long mealOrder(float fullness, int slot, int size, long tick) {
        return ((long) Float.floatToIntBits(fullness) << 32) | Math.floorMod(slot - tick / PERIOD, size);
    }

    enum Job { BAKE, PLANT, HARVEST, COMPOST, FERTILIZE, CARROTS, WAIT }

    static Job withCarrots(Job planned, boolean enabled, boolean ripe, int stored, int space, boolean lastCarrots) {
        // An unenchanted vanilla crop drops at most five; one goes back into the same cell.
        if (!enabled || !ripe || stored < 0 || stored > 60 || space < 4) return planned;
        return lastCarrots && planned != Job.WAIT ? planned : Job.CARROTS;
    }

    static int carrotSurplus(int drops) {
        return drops >= 2 && drops <= 5 ? drops - 1 : -1;
    }
    record Stock(int bread, int wheat, int seeds, int wheatHeld, int seedsHeld) {
        int spareSeeds() { return (int) Math.max(0L, (long) seeds - MIN_SEEDS - seedsHeld); }
        int reserve(boolean main) { return main ? 12 : 6; }
        boolean mayBake(boolean main) {
            return bread < MAX_BREAD && wheat - wheatHeld >= reserve(main) + 3;
        }
    }

    static boolean due(long now, long last) {
        return last < 0 || now >= last && now - last >= PERIOD;
    }

    static boolean mayStaff(String activity, boolean freeHands) {
        return "".equals(activity) || freeHands && ("folkways_vanilla:strolling".equals(activity)
                || "folkways_vanilla:relaxing".equals(activity));
    }

    static Job next(Stock stock, boolean main, boolean empty, boolean ripe,
                    boolean growing, int compostLevel, int seedRoom, Job previous) {
        boolean bake = stock.mayBake(main);
        if (bake && previous != Job.BAKE) return Job.BAKE;
        if (empty && stock.spareSeeds() > 0) return Job.PLANT;
        if (stock.bread() < MAX_BREAD) {
            // Use a full composter only on our own wheat. Keep enough room for all vanilla seed drops.
            if (growing && compostLevel == 8) return Job.FERTILIZE;
            if (ripe && stock.wheat() < 96 && seedRoom >= 3) return Job.HARVEST;
            if (compostLevel >= 0 && compostLevel < 7 && (ripe || growing)
                    && stock.spareSeeds() > (seedRoom >= 3 ? MIN_SEEDS : 0)) return Job.COMPOST;
        }
        return bake ? Job.BAKE : Job.WAIT;
    }
}
