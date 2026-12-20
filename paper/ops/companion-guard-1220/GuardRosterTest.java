package local.tlmcompat.hybrid;

import java.lang.reflect.Field;
import java.util.UUID;

/** Exercise the actual candidate Guard fields without booting a world or sending an action. */
public final class GuardRosterTest {
    private static final class Body {
        final UUID id;
        UUID owner;
        boolean alive = true;
        Body(UUID id, UUID owner) { this.id = id; this.owner = owner; }
    }

    private static int checks;
    private static void check(boolean ok, String label) {
        if (!ok) throw new AssertionError(label);
        checks++;
    }

    private static Object fresh() {
        try {
            var type = Class.forName("local.tlmcompat.hybrid.NativeMaidCompanionSupport$Guard");
            var ctor = type.getDeclaredConstructor();
            ctor.setAccessible(true);
            return ctor.newInstance();
        } catch (ReflectiveOperationException e) {
            throw new AssertionError(e);
        }
    }

    private static Field field(Object state, String name) throws ReflectiveOperationException {
        Field result = state.getClass().getDeclaredField(name);
        result.setAccessible(true);
        return result;
    }

    public static void main(String[] args) throws Exception {
        var roster = new GuardRoster<Body, Object>(b -> b.id, b -> b.owner, GuardRosterTest::fresh);
        var sameOwner = UUID.randomUUID();
        Body a = new Body(UUID.randomUUID(), sameOwner), b = new Body(UUID.randomUUID(), sameOwner);
        check(roster.current(a) == null, "no allocation from query");
        Object first = roster.acquire(a), second = roster.acquire(b);
        check(first != second, "same owner has separate body state");
        var hits = field(first, "hits");
        var target = field(first, "target");
        var rescue = field(first, "rescuing");
        var poll = field(first, "lastPoll");
        var closing = field(first, "closingIn");
        UUID left = UUID.randomUUID(), right = UUID.randomUUID();
        target.set(first, left);
        target.set(second, right);
        rescue.setBoolean(first, true);
        closing.setBoolean(second, true);
        for (int i = 0; i < 1000; i++) {
            hits.setInt(roster.acquire(a), i + 1);
            poll.setInt(roster.acquire(b), i);
        }
        check(hits.getInt(first) == 1000 && hits.getInt(second) == 0, "no shared damage counter");
        check(poll.getInt(first) == -1 && poll.getInt(second) == 999, "poll tick is independent");
        check(left.equals(target.get(roster.current(a))) && right.equals(target.get(roster.current(b))),
                "targets survive interleaving");
        check(rescue.getBoolean(first) && !rescue.getBoolean(second) && !closing.getBoolean(first)
                && closing.getBoolean(second), "rescue does not block another body's approach");
        rescue.setBoolean(second, true);
        check(rescue.getBoolean(first) && rescue.getBoolean(second), "two rescue observations coexist");
        int[] pulses = {0, 0};
        roster.pulse(body -> body.alive, (body, state) -> {
            check(state == roster.current(body), "pulse sees the correct state");
            pulses[body == a ? 0 : 1]++;
        });
        check(pulses[0] == 1 && pulses[1] == 1, "one pulse per body");
        Body next = new Body(b.id, b.owner);
        roster.pulse(body -> body.alive, (body, state) -> {
            if (body == a) roster.acquire(next);
            if (body == b) throw new AssertionError("pulse hit stale body");
        });
        check(roster.current(b) == null && roster.current(next) != second, "same UUID reload retires old body");
        roster.release(b);
        check(roster.current(next) != null && !rescue.getBoolean(roster.current(next)), "late release cannot evict replacement");
        a.owner = UUID.randomUUID();
        check(roster.current(a) == null, "owner transfer hides original state");
        check(roster.acquire(a) != first && target.get(roster.current(a)) == null, "no inherited target");
        next.alive = false;
        roster.pulse(body -> body.alive, (body, state) -> check(body == a, "no unloaded pulse"));
        check(roster.current(next) == null, "unloaded body dropped");
        roster.release(a);
        check(roster.current(a) == null, "handoff drops pending decisions");
        roster.acquire(a);
        roster.clear();
        check(roster.current(a) == null, "plugin close clears registry");
        System.out.println("Guard checks passed: " + checks);
    }
}
