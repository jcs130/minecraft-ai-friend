package qiandeng.folkways.settlement;

/** One physical action per settlement per interval. No catch-up, credits or inferred harvest. */
final class FoodRules {
    static final int PERIOD = 100;
    static final int MIN_SEEDS = 16;
    static final int MAX_BREAD = 60;
    private FoodRules() {}

    enum Job { BAKE, PLANT, HARVEST, COMPOST, FERTILIZE, WAIT }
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
