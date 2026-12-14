package city.qideng.voice;

import java.util.UUID;

public final class VoiceGateTest {
    private static int tests;

    private static void check(boolean ok) {
        if (!ok) throw new AssertionError("gate scenario #" + (tests + 1));
        tests++;
    }

    public static void main(String[] args) {
        var gate = new VoiceGate();
        var near = new UUID(0, 1);
        var other = new UUID(0, 2);
        var body = new UUID(0, 3);
        var ready = new VoiceGate.Connection(true, true, false, false, 32);

        check(!gate.allowed(near, ready, 1));
        gate.join(near);
        gate.join(other);
        check(gate.allowed(near, ready, 144));
        check(!gate.allowed(near, ready, 145));
        check(!gate.allowed(near, ready, Double.POSITIVE_INFINITY));
        check(!gate.allowed(near, ready, Double.NaN));
        check(!gate.allowed(near, new VoiceGate.Connection(true, true, false, false, 4), 17));
        check(!gate.allowed(near, new VoiceGate.Connection(false, true, false, false, 12), 1));
        check(!gate.allowed(near, new VoiceGate.Connection(true, false, false, false, 12), 1));
        check(!gate.allowed(near, new VoiceGate.Connection(true, true, true, false, 12), 1));
        check(!gate.allowed(near, new VoiceGate.Connection(true, true, false, true, 12), 1));
        check(!gate.allowed(near, null, 1));
        check(gate.begin(near, body, -1, ready, 1) == null);

        var old = gate.begin(near, body, 1, ready, 1);
        check(gate.stillAllowed(old, near, body, 1, ready, 1));
        check(!gate.stillAllowed(old, other, body, 1, ready, 1));
        check(!gate.stillAllowed(old, near, other, 1, ready, 1));
        check(!gate.stillAllowed(old, near, body, 2, ready, 1));
        check(!gate.stillAllowed(old, near, body, 1, ready, 145));
        var next = gate.begin(near, body, 1, ready, 1);
        gate.finish(old);
        check(!gate.current(old) && gate.current(next));
        gate.interrupt(other);
        check(gate.current(next));
        gate.interrupt(near);
        check(!gate.current(next));
        var active = gate.begin(near, body, 1, ready, 1);
        gate.mute(near);
        gate.join(near);
        check(!gate.current(active) && !gate.allowed(near, ready, 1));
        gate.unmute(near);
        check(gate.allowed(near, ready, 1) && !gate.current(active));
        gate.leave(near);
        check(!gate.allowed(near, ready, 1));
        gate.clear();
        check(!gate.allowed(other, ready, 1));
        System.out.println("P3 PASS simulated audience, identity, mute, group, interruption checks=" + tests);
    }
}
