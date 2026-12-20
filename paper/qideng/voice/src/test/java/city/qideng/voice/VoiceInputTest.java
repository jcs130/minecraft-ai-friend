package city.qideng.voice;

import java.util.Arrays;
import java.util.UUID;
import java.util.function.BooleanSupplier;

/** No SVC or server needed. The fake decoder emits a synthetic constant signal. */
public final class VoiceInputTest {
    private static final long MS = 1_000_000L;
    private static final UUID BODY = new UUID(1, 1), OTHER = new UUID(2, 2);
    private static int checks;
    private static void check(boolean value) {
        if (!value) throw new AssertionError("mic check " + checks);
        checks++;
    }

    private static final class Fake implements VoiceInput.Decoder {
        int closes, resets;
        short[] last;
        public short[] decode(byte[] b) {
            last = new short[VoiceInput.FRAME];
            Arrays.fill(last, (short) (b[0] * 256));
            return last;
        }
        public void reset() { resets++; }
        public void close() { closes++; }
    }

    private static byte[] forbidden() { throw new AssertionError("payload accessed without consent"); }
    private static void speech(VoiceInput input, long start, int count, byte signal) {
        for (int i = 0; i < count; i++) {
            long now = start + i * 20 * MS;
            if ((i & 1) == 0) input.renew(BODY, now);
            input.frame(() -> new byte[]{signal}, now);
        }
    }

    public static void main(String[] args) throws InterruptedException {
        var decoder = new Fake();
        var input = new VoiceInput(decoder);
        var stale = new VoiceInput(new Fake());
        stale.frame(VoiceInputTest::forbidden, 1);
        stale.renew(BODY, 2);
        stale.frame(VoiceInputTest::forbidden, VoiceInput.LEASE + 3);
        stale.revoke();
        speech(input, 300 * MS, 10, (byte) 3);
        check(input.began() && !input.began());
        check(decoder.last[0] == 0 && decoder.last[959] == 0);
        input.renew(BODY, 600 * MS);
        check(input.poll(BODY, 600 * MS) == null);
        input.renew(BODY, 800 * MS);
        check(input.poll(BODY, 879 * MS) == null);
        short[] result = input.poll(BODY, 880 * MS);
        check(result.length == 9600 && result[0] == 768 && result[9599] == 768);
        check(input.poll(BODY, 881 * MS) == null);

        speech(input, 1000 * MS, 10, (byte) 1);
        input.renew(OTHER, 1200 * MS);
        check(input.poll(OTHER, 1200 * MS) == null);
        input.frame(VoiceInputTest::forbidden, 1210 * MS);
        input.renew(null, 1300 * MS);
        input.frame(VoiceInputTest::forbidden, 1300 * MS);
        input.renew(BODY, 1350 * MS);
        input.frame(VoiceInputTest::forbidden, 1360 * MS);
        check(!input.began());
        speech(input, 1800 * MS, 5, (byte) 3);
        input.frame(() -> new byte[0], 1900 * MS);
        check(input.began() && input.poll(BODY, 1900 * MS) == null); // too short
        speech(input, 2000 * MS, 8, (byte) 0);
        input.frame(() -> new byte[0], 2160 * MS);
        check(input.began() && input.poll(BODY, 2160 * MS) == null); // silent
        speech(input, 2200 * MS, 8, (byte) 1);
        input.renew(BODY, 2800 * MS);
        check(input.poll(BODY, 2800 * MS) == null); // missed authorization refresh

        speech(input, 3000 * MS, 300, (byte) 2);
        input.frame(VoiceInputTest::forbidden, 9000 * MS);
        check(input.poll(BODY, 9000 * MS).length == 288_000);
        input.frame(VoiceInputTest::forbidden, 9100 * MS);
        input.renew(BODY, 9200 * MS);
        input.renew(BODY, 9400 * MS);
        speech(input, 9600 * MS, 6, (byte) 1);
        input.frame(() -> new byte[0], 9720 * MS);
        input.frame(VoiceInputTest::forbidden, 9721 * MS); // same tick, already ended
        check(input.poll(BODY, 9720 * MS).length == 5760);
        speech(input, 9740 * MS, 6, (byte) 2);
        input.frame(() -> new byte[0], 9860 * MS);
        check(input.poll(BODY, 9860 * MS)[0] == 512);

        var gate = new VoiceGate();
        var id = new UUID(9, 1);
        var second = new UUID(9, 2);
        Object player = new Object() {
            @Override public int hashCode() { throw new AssertionError("player method on callback"); }
            @Override public boolean equals(Object o) { throw new AssertionError("player method on callback"); }
        };
        gate.bind(player, id);
        gate.join(id);
        check(gate.idOf(player).equals(id) && gate.idOf(new Object()) == null && gate.input(id) == null);
        int[] cancels = {0};
        BooleanSupplier cancel = () -> { cancels[0]++; return true; };
        var ready = new VoiceGate.Connection(true, true, false, false, 12);
        var ticket = gate.begin(id, BODY, 1, ready, 1);
        check(gate.microphone(player, 9900 * MS, cancel) == null && cancels[0] == 0);
        check(!gate.current(ticket)); // listen-only: interrupt, no packet read or cancellation
        gate.start(id, input);
        ticket = gate.begin(id, BODY, 1, ready, 1);
        check(gate.microphone(new Object(), 9910 * MS, cancel) == null && cancels[0] == 0 && gate.current(ticket));
        check(gate.microphone(player, 9920 * MS, cancel) == input && cancels[0] == 1 && !gate.current(ticket));
        var separate = new VoiceInput(new Fake());
        gate.start(second, separate);
        speech(input, 10000 * MS, 10, (byte) 2);
        Thread network = Thread.ofPlatform().start(() -> gate.revoke(gate.idOf(player)));
        network.join();
        input.renew(BODY, 10300 * MS);
        input.frame(VoiceInputTest::forbidden, 10300 * MS);
        check(input.revoked() && input.poll(BODY, 10300 * MS) == null);
        check(!separate.revoked() && decoder.closes == 1 && decoder.resets > 0);
        check(gate.microphone(player, 10300 * MS, cancel) == null && cancels[0] == 2);
        gate.stopInput(id);
        check(gate.input(id) == null && decoder.closes == 1);
        var again = new VoiceInput(new Fake());
        again.renew(BODY, 10310 * MS);
        gate.start(id, again);
        gate.microphone(player, 10320 * MS, cancel).frame(VoiceInputTest::forbidden, 10320 * MS);
        check(!again.began() && cancels[0] == 3);
        check(gate.microphone(player, 10321 * MS, () -> false) == null && again.revoked());
        gate.stopInput(id);
        gate.expire(11000 * MS);
        for (String action : new String[]{"stop", "mute", "leave", "quit", "server-stop"}) {
            gate.bind(player, id);
            gate.join(id);
            VoiceInput current = new VoiceInput(new Fake());
            gate.start(id, current);
            int before = cancels[0];
            check(gate.microphone(player, 1, cancel) == current);
            speech(current, 1, 10, (byte) 2);
            check(current.began());
            switch (action) {
                case "stop" -> gate.stopInput(id);
                case "mute" -> { gate.mute(id); gate.unmute(id); }
                case "leave" -> gate.leave(id);
                case "quit" -> gate.forget(id);
                case "server-stop" -> gate.resetConnections();
            }
            current.renew(BODY, 300 * MS);
            current.frame(VoiceInputTest::forbidden, 300 * MS);
            check(current.revoked() && current.poll(BODY, 300 * MS) == null);
            gate.stopInput(id);
            check(gate.microphone(player, 300 * MS, cancel) == null && cancels[0] == before + 2);
            check(gate.microphone(player, 699 * MS, cancel) == null && cancels[0] == before + 3);
            gate.expire(1099 * MS);
            check(gate.microphone(player, 1099 * MS, cancel) == null && cancels[0] == before + 3);
        }
        gate.clear();
        check(gate.idOf(player) == null && separate.revoked());
        // A live nearby utterance goes to ordinary SVC and one local recognition.
        // Duplicate frames, including the delimiter, do not start a second utterance.
        gate.bind(player,id);
        gate.join(id);
        var open=new VoiceInput(new Fake(),true);
        gate.start(id,open);
        int before=cancels[0];
        for(int i=0;i<10;i++) {
            long now=(12000+i*20)*MS;
            open.renew(BODY,now);
            check(gate.microphone(player,now,cancel)==open && cancels[0]==before);
            open.packet(()->new byte[]{2},now,i,i==4?8:48);
            open.packet(VoiceInputTest::forbidden,now,i,48);
        }
        open.packet(()->new byte[0],12200*MS,10,48);
        open.packet(VoiceInputTest::forbidden,12200*MS,10,48);
        check(open.began() && open.collecting() && open.range()==8);
        check(open.poll(BODY,12200*MS).length==9600 && !open.collecting());
        check(!open.began() && open.poll(BODY,12201*MS)==null);
        open.packet(VoiceInputTest::forbidden,12202*MS,9,48);
        open.packet(()->new byte[]{2},12203*MS,11,48);
        check(open.range()==48 && open.began());
        open.packet(VoiceInputTest::forbidden,12204*MS,12,Double.NaN);
        check(!open.collecting());
        // A newly resumed ordinary connection must neither expose nor decode a private tail.
        gate.start(id,new VoiceInput(new Fake()));
        check(open.revoked() && gate.microphone(player,14000*MS,cancel)!=null);
        var resumed=new VoiceInput(new Fake(),true);
        gate.start(id,resumed);
        check(gate.microphone(player,14399*MS,cancel)==null && cancels[0]==before+2);
        check(gate.microphone(player,14798*MS,cancel)==null && cancels[0]==before+3);
        check(gate.microphone(player,15198*MS,cancel)==resumed && cancels[0]==before+3);
        gate.clear();
        System.out.println("P3 PASS simulated private speech, segmentation, stale target and revocation checks=" + checks);
    }
}
