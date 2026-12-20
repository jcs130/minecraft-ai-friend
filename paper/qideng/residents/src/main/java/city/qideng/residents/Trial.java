package city.qideng.residents;

import java.util.ArrayList;
import java.util.Collections;
import java.util.EnumMap;
import java.util.List;
import java.util.Locale;
import static city.qideng.residents.Town.*;

/** Event-reported tick duration in milliseconds. Wall time includes the gaps between ticks. */
final class Trial {
    enum Mode { IDLE, ACTIVE, FAULTS }
    final Mode mode;
    final int duration;
    final long start = System.nanoTime();
    final List<Double> ticks = new ArrayList<>();
    final List<Double> queue = new ArrayList<>();
    final EnumMap<Result, Integer> results = new EnumMap<>(Result.class);
    int minLoaded = PEOPLE.size(), minPresent = PEOPLE.size();
    int minPlayers = Integer.MAX_VALUE, maxPlayers;
    int submitted, requests, spoken;

    Trial(Mode mode, int duration) {
        this.mode = mode;
        this.duration = duration;
    }

    void count(Result result) { results.merge(result, 1, Integer::sum); }

    void sample(double mspt, int loaded, int present, int players) {
        ticks.add(mspt);
        minLoaded = Math.min(minLoaded, loaded);
        minPresent = Math.min(minPresent, present);
        minPlayers = Math.min(minPlayers, players);
        maxPlayers = Math.max(maxPlayers, players);
    }

    static double percentile(List<Double> samples, double p) {
        if (samples.isEmpty()) return 0;
        var sorted = new ArrayList<>(samples);
        Collections.sort(sorted);
        int n = sorted.size();
        if (p == 0.5 && n % 2 == 0) return (sorted.get(n / 2 - 1) + sorted.get(n / 2)) / 2;
        return sorted.get((int) Math.ceil(n * p) - 1);
    }

    String summary(int pending, boolean real) {
        if (mode == Mode.FAULTS) {
            var expected = List.of(Result.OFFLINE, Result.TIMEOUT, Result.INVALID, Result.EXPIRED, Result.STALE);
            boolean ok = pending == 0 && spoken == 0 && submitted == expected.size()
                && expected.stream().allMatch(r -> results.getOrDefault(r, 0) == 1);
            return "P2 FAULTS simulated=" + (ok ? "PASS" : "FAIL") + " pending=" + pending
                + " spoken=" + spoken + " results=" + results;
        }
        return String.format(Locale.ROOT,
            "P2 BENCH mode=%s backend=%s ticks=%d seconds=%.3f loadedMin=%d within32Min=%d players=%d..%d "
            + "msptMedian=%.3f msptP95=%.3f queueMedianMs=%.3f queueP95Ms=%.3f plans=%d "
            + "modelRequests=%d spoken=%d pending=%d results=%s",
            mode, real ? "qwen" : "replay", ticks.size(), (System.nanoTime() - start) / 1e9,
            minLoaded, minPresent, minPlayers, maxPlayers, percentile(ticks, .5), percentile(ticks, .95),
            percentile(queue, .5), percentile(queue, .95), submitted, requests, spoken, pending, results);
    }
}
