package city.qideng.voice;

import java.util.UUID;

public final class VoiceGateTest {
    private static int tests;

    private static void check(boolean ok) {
        if (!ok) throw new AssertionError("gate scenario #" + (tests + 1));
        tests++;
    }

    public static void main(String[] args) {
        var lone = new VoiceGate.Focus<String>();
        lone.consider("伙伴",6.25,-1,true);
        check("伙伴".equals(lone.choose(false)));
        check(lone.choose(true)==null);
        lone.consider("路人",12,.5);
        check("伙伴".equals(lone.choose(false)));
        lone.consider("木槿",3.24,.5);
        check("木槿".equals(lone.choose(false)));
        check(lone.choose(true)==null);
        lone.consider("闻潮",4,.5);
        check(lone.choose(false)==null);
        var aimed = new VoiceGate.Focus<String>();
        aimed.consider("伙伴",1,.2);
        aimed.consider("木槿",16,.958);
        aimed.consider("远处",16.1,1);
        check("木槿".equals(aimed.choose(true)));
        check("木槿".equals(aimed.choose(false)));
        aimed.consider("重叠者",4,.999);
        check(aimed.choose(false)==null && aimed.choose(true)==null);
        var unclear = new VoiceGate.Focus<String>();
        unclear.consider("过路人",6.26,.957);
        unclear.consider("无效",Double.NaN,.999);
        check(unclear.choose(false)==null);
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
