package org.afuhome.agentfriend;

import java.util.*;
import org.afuhome.agentfriend.RuinAdventure.Boon;
import org.afuhome.agentfriend.RuinAdventure.Step;
import org.afuhome.agentfriend.RuinAdventure.Trial;

/** No Bukkit, world or clock. One tick is one complete team sample. */
public final class RuinAdventureTest {
    private static final UUID A = new UUID(0, 1), B = new UUID(0, 2), C = new UUID(0, 3);
    private static final Set<UUID> PARTY = Set.of(A, B);
    private static final String RUN = "60db08d1-6251-4ba0-ac43-8fb20e092902";
    private static final Step CENTER = pos(0, 0), EAST = pos(3, 0), WEST = pos(-3, 0);
    private static final Step NORTH = pos(0, -3), SOUTH = pos(0, 3), CROUCH = sneak(0, 0);
    private static int checks;

    private static Step pos(int x, int z) { return new Step(x, z, false, false); }
    private static Step sneak(int x, int z) { return new Step(x, z, true, false); }

    private static void check(boolean ok, String context) {
        if (!ok) throw new AssertionError(context);
        checks++;
    }

    private static void equal(Object expected, Object actual) {
        check(Objects.equals(expected, actual), "expected " + expected + ", got " + actual);
    }

    private static void reject(Runnable invalid) {
        try { invalid.run(); }
        catch (IllegalArgumentException expected) { checks++; return; }
        throw new AssertionError("invalid checkpoint accepted");
    }

    private static RuinAdventure start(Trial trial) {
        var a = RuinAdventure.create(trial.site);
        equal(trial, a.trial);
        a.beginAttempt();
        return a;
    }

    @SuppressWarnings("unchecked")
    private static RuinAdventure restart(RuinAdventure a, int stage) {
        var v = a.save();
        return RuinAdventure.restore(a.trial.site, stage, (int) v.get("v"), (String) v.get("site"),
                (boolean) v.get("won"), (String) v.get("route"), (boolean) v.get("bridge"),
                (Map<String, ?>) v.get("votes"));
    }

    private static void pending(RuinAdventure a, Step... team) {
        check(!a.tick(List.of(team)) && !a.won(), "early success " + a.trial);
    }

    private static boolean tick(RuinAdventure a, Step... team) {
        return a.tick(List.of(team));
    }

    private static boolean solve(RuinAdventure a) {
        switch (a.trial) {
            case BELL -> {
                pending(a, EAST, pos(5, 0));
                pending(a, pos(2, 0), pos(5, 0)); // enter + leave cannot skip a sample
                pending(a, pos(4, 2));
                return tick(a, pos(3, 4));
            }
            case SPORES -> {
                check(!a.defeat("SPIDER", false) && !a.defeat("BOGGED", false), "first kill matters");
                equal("skipped", a.view(0, RUN, A, PARTY, true).get("state"));
                a.beginAttempt();
                return a.defeat("BOGGED", false);
            }
            case CROSSFIRE -> {
                pending(a, WEST, pos(2, 0));
                check(!a.defeat("PILLAGER", false), "no eastern approach");
                pending(a, EAST);
                check(!a.defeat("WITCH", false), "wrong enemy");
                return a.defeat("PILLAGER", false);
            }
            case FLAG -> {
                pending(a, EAST, sneak(-3, 0));
                pending(a, CENTER);
                pending(a, sneak(3, 0), CENTER);
                pending(a, pos(2, 1));
                return tick(a, pos(0, 2));
            }
            case DUEL -> {
                Step husk = new Step(0, 0, false, true);
                pending(a, husk, pos(-4, 2));
                pending(a, pos(-5, 0), husk);
                pending(a, CENTER);
                return tick(a, husk);
            }
            case MOOR -> {
                pending(a, EAST, EAST);
                check(!restart(a, 0).tick(List.of(WEST)), "half cable survived restart");
                pending(a, pos(-2, 0));
                check(tick(start(a.trial), WEST, EAST), "two players can split up");
                return tick(a, WEST);
            }
            case RAIL -> {
                pending(a, EAST, WEST, pos(0, 4));
                check(!a.defeat("CAVE_SPIDER", false), "too close to track");
                pending(a, pos(-4, 0));
                check(!a.defeat("SPIDER", false), "wrong spider");
                return a.defeat("CAVE_SPIDER", false);
            }
            case QUENCH -> {
                check(!a.defeat("BLAZE", false) && !a.defeat("BLAZE", true), "missing magma");
                a.beginAttempt();
                check(!a.defeat("MAGMA_CUBE", true), "no blaze yet");
                return a.defeat("BLAZE", true);
            }
            case MIRROR -> {
                pending(a, NORTH, sneak(0, -2));
                pending(a, SOUTH);
                pending(a, sneak(0, -3), SOUTH);
                return tick(a, SOUTH);
            }
            case POLLEN -> {
                check(!a.defeat("BOGGED", false), "kill order");
                check(!a.defeat("SPIDER", false), "missing second kill");
                return a.defeat("BOGGED", false);
            }
            case WIND -> {
                pending(a, WEST, SOUTH);
                pending(a, EAST, SOUTH, WEST);
                pending(a, WEST);
                pending(a, SOUTH, WEST);
                return tick(a, WEST);
            }
            case TIDE -> {
                pending(a, sneak(2, 1));
                pending(a, CROUCH, CROUCH);
                pending(a);
                pending(a, CROUCH);
                pending(a, CENTER);
                pending(a, sneak(2, 0));
                return tick(a, CROUCH);
            }
            case ECHO -> {
                pending(a, CENTER);
                check(!a.defeat("SKELETON", false), "wrong archer");
                pending(a, CENTER);
                check(!a.defeat("STRAY", false), "missing return");
                pending(a, EAST);
                return tick(a, CENTER);
            }
            case DANCE -> {
                pending(a, sneak(3, 0), CENTER);
                pending(a, CROUCH, CENTER);
                pending(a, CROUCH);
                pending(a, CENTER, CROUCH);
                pending(a, CENTER);
                return tick(a, CROUCH);
            }
            case VOTE -> throw new AssertionError("separate ballot test");
        }
        throw new AssertionError("unhandled trial " + a.trial);
    }

    private static void trials() {
        var sites = new HashSet<String>();
        var endings = new HashSet<String>();
        for (Trial trial : Trial.values()) {
            var a = start(trial);
            sites.add(trial.site);
            var preview = a.view(0, null, A, PARTY, true);
            equal("preview", preview.get("state"));
            equal(trial.site, preview.get("id"));
            equal(true, preview.get("optional"));
            equal("open", a.view(0, RUN, A, PARTY, true).get("state"));
            equal(Boon.NONE, a.boon(0));
            pending(a);
            if (trial == Trial.VOTE) continue;
            equal("route_closed", a.vote(A, "escort"));
            var skipped = restart(a, 1);
            equal("skipped", skipped.view(1, RUN, A, PARTY, true).get("state"));
            equal(Boon.NONE, skipped.boon(1));
            check(solve(a) && a.won(), "missing success " + trial);
            check(!tick(a, CROUCH, EAST, WEST) && !a.defeat("BOGGED", true), "duplicate success " + trial);
            equal("achieved", a.view(0, RUN, A, PARTY, true).get("state"));
            equal(trial.boon, a.boon(0));
            equal(trial.boon, restart(a, 1).boon(1));
            equal(Boon.NONE, restart(a, 2).boon(2));
            check(!restart(a, 0).won(), "new first wave needs new evidence");
            check(!a.ending().equals(skipped.ending()), "same ending on failure " + trial);
            endings.add(a.ending());
        }
        equal(15, sites.size());
        equal(14, endings.size());
        equal(null, RuinAdventure.create("custom_map"));
    }

    @SuppressWarnings("unchecked")
    private static List<Map<String, Object>> options(RuinAdventure a, int stage, UUID viewer,
                                                     String run, boolean allowed) {
        return (List<Map<String, Object>>) a.view(stage, run, viewer, PARTY, allowed).get("routes");
    }

    private static void ballot() {
        var a = start(Trial.VOTE);
        pending(a, CENTER, CROUCH, EAST, WEST);
        check(!a.defeat("SKELETON", false), "kills cannot vote");
        for (var list : List.of(options(a, 0, A, null, true), options(a, 0, C, RUN, true),
                options(a, 1, B, RUN, true), options(a, 0, B, RUN, false))) {
            check(list.stream().noneMatch(row -> row.containsKey("command")), "ineligible voter");
        }
        for (var row : options(a, 0, A, RUN, true)) {
            equal("/mycli dungeon choose " + row.get("id") + " " + RUN, row.get("command"));
        }
        equal("route_closed", a.vote(A, "invented"));
        equal("recorded", a.vote(A, "escort"));
        equal("unchanged", a.vote(A, "escort"));
        equal("vote_locked", a.vote(A, "seal"));
        check(options(a, 0, A, RUN, true).stream().noneMatch(r -> r.containsKey("command")), "already voted");
        a.undoVote(A);
        equal("", a.voteOf(A));
        equal("recorded", a.vote(A, "seal"));
        equal("recorded", a.vote(B, "escort"));
        equal("recorded", a.vote(C, "escort"));
        a = restart(a, 0);
        equal("seal", a.voteOf(A));
        equal("escort", a.voteOf(C));
        for (var row : options(a, 0, A, RUN, true)) equal(1, row.get("votes"));
        a.lock(PARTY); // C left, so the remaining votes tie.
        equal("direct", a.route());
        a.lock(Set.of(B));
        equal("direct", a.route());
        equal("route_closed", a.vote(A, "seal"));
        check(!a.atBridge(1) && !a.bridgeTick(List.of(EAST, WEST)), "tie has no bridge");
        equal(Boon.NONE, restart(a, 1).boon(1));
        a.unlock(); // rollback a failed checkpoint
        a.lock(Set.of(A));
        equal("seal", a.route());
        var none = start(Trial.VOTE);
        none.lock(PARTY);
        equal("direct", none.route());
    }

    private static void bridge(String route) {
        var a = start(Trial.VOTE);
        a.vote(B, route);
        a.lock(PARTY);
        a = restart(a, 1);
        equal(route, a.route());
        check(!a.atBridge(0) && a.atBridge(1) && !a.atBridge(2), "wrong room");
        a.startBridge();
        String partial = a.ending();
        if ("escort".equals(route)) {
            equal(Boon.BRAKE, a.boon(1));
            equal(Boon.NONE, a.boon(2));
            check(!a.bridgeTick(List.of(pos(3, 2), pos(-2, 0))), "outside lock");
            check(!a.bridgeTick(List.of(WEST, WEST)), "two west locks");
            check(!restart(a, 1).bridgeTick(List.of(EAST)), "old lock replayed");
            check(restart(a, 1).bridgeTick(List.of(EAST, WEST)), "team unlock");
            check(a.bridgeTick(List.of(pos(3, 1))), "east lock");
        } else {
            equal(Boon.NONE, a.boon(1));
            equal(Boon.BLIGHT, a.boon(2));
            a.bridgeDefeat("STRAY");
            check(!a.bridgeTick(List.of(sneak(0, -3))), "wrong messenger");
            a.bridgeDefeat("SKELETON");
            check(!a.bridgeTick(List.of(NORTH, sneak(2, -3))), "wrong stance");
            check(!restart(a, 1).bridgeTick(List.of(sneak(0, -3))), "old seal replayed");
            check(a.bridgeTick(List.of(sneak(-1, -3))), "seal check");
        }
        check(a.bridge() && !a.bridgeTick(List.of(CENTER)), "bridge repeated");
        check(!partial.equals(a.ending()), "bridge ending unchanged");
        check(!restart(a, 1).bridge(), "must replay fresh wave");
        var end = restart(a, 2);
        check(end.bridge(), "lost bridge result");
        equal(a.ending(), end.ending());
        equal(true, end.view(2, RUN, A, PARTY, false).get("bridgeComplete"));
    }

    private static void malformed() {
        String site = Trial.VOTE.site;
        String field = Trial.FLAG.site;
        // v1 before the bridge flag defaulted to false. Old saves must not gain a bridge result.
        var old = RuinAdventure.restore(site, 2, 1, site, false, "escort", false, Map.of());
        check(!old.bridge(), "old bridge fabricated");
        reject(() -> RuinAdventure.restore(site, 0, 2, site, false, "", false, Map.of()));
        reject(() -> RuinAdventure.restore(site, 1, 1, field, false, "escort", false, Map.of()));
        reject(() -> RuinAdventure.restore(site, 0, 1, site, true, "", false, Map.of()));
        reject(() -> RuinAdventure.restore(site, 0, 1, site, false, "escort", false, Map.of()));
        reject(() -> RuinAdventure.restore(site, 2, 1, site, false, "direct", true, Map.of()));
        reject(() -> RuinAdventure.restore(site, 1, 1, site, false, "", false, Map.of()));
        reject(() -> RuinAdventure.restore(field, 1, 1, field, false, "seal", false, Map.of()));
        reject(() -> RuinAdventure.restore(field, 0, 1, field, false, "", false, Map.of(A.toString(), "escort")));
        reject(() -> RuinAdventure.restore(site, 0, 1, site, false, "", false, Map.of("no-id", "seal")));
        reject(() -> RuinAdventure.restore(site, 0, 1, site, false, "", false, Map.of(A.toString(), "direct")));
        var tooMany = new HashMap<String, String>();
        for (int i = 0; i < 257; i++) tooMany.put(new UUID(0, i).toString(), "seal");
        reject(() -> RuinAdventure.restore(site, 0, 1, site, false, "", false, tooMany));
    }

    private static void workingInstallations() {
        var a=RuinAdventure.create("deep_mineworks").installed(true);
        check(a.needsCart(), "physical cart required");
        check(!a.tick(List.of(pos(5,3))) && !a.defeat("CAVE_SPIDER", false), "standing cannot replace rail travel");
        check(a.step().contains("已清蜘蛛"),"death before arrival retained");
        check(a.arrived() && !a.arrived() && !a.needsCart(), "one terminal arrival");
        equal(Boon.REVEAL,a.boon(1));
        equal(Boon.NONE,a.boon(2));
        a.beginAttempt();
        check(!a.arrived() && !a.needsCart() && !a.won(),"cart alone gives no benefit");
        check(!a.defeat("SPIDER",false) && a.defeat("CAVE_SPIDER",false),"only the matching mob counts");
        a.beginAttempt();
        check(a.needsCart() && !a.won(),"replacement attempt requires new evidence");
        check(!RuinAdventure.create("deep_mineworks").arrived(),"legacy gallery cannot claim physical evidence");
        for(String option:List.of("seal","escort","direct")){
            var ballot=RuinAdventure.create("sunken_dynasty").installed(true);
            if(!option.equals("direct"))equal("recorded",ballot.vote(A,option));
            ballot.lock(PARTY);
            var restored=restart(ballot,1).installed(true);
            equal(option,restored.route());
            check(restored.procession().contains(option.equals("seal")?"北门":"东门"),"route survives original checkpoint");
        }
    }

    public static void main(String[] args) {
        workingInstallations();
        trials();
        ballot();
        bridge("escort");
        bridge("seal");
        malformed();
        System.out.println("RuinAdventureTest PASS " + checks + " checks");
    }
}
