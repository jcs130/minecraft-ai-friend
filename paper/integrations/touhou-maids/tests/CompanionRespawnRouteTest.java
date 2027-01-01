package local.tlmcompat.hybrid;

public final class CompanionRespawnRouteTest {
    public static void main(String[] args) {
        int changed = 0;
        for (int bits = 0; bits < 32; bits++) {
            boolean hosted = (bits & 1) != 0;
            boolean present = (bits & 2) != 0;
            boolean online = (bits & 4) != 0;
            boolean dead = (bits & 8) != 0;
            boolean spectator = (bits & 16) != 0;
            var legacy = !present && hosted ? CompanionRespawnRoute.LOCAL
                    : present && online && !dead && !spectator ? CompanionRespawnRoute.OWNER
                    : CompanionRespawnRoute.WAIT;
            var actual = CompanionRespawnRoute.select(hosted, present, online, dead, spectator);
            if (actual == legacy) continue;
            if (!(hosted && present && online && !dead && spectator)
                    || actual != CompanionRespawnRoute.LOCAL)
                throw new AssertionError("Unexpected change at " + bits + ": " + actual);
            changed++;
        }
        if (changed != 1) throw new AssertionError("Expected exactly one new recovery state");
        System.out.println("CompanionRespawnRoute: 32 combinations passed");
    }
}
