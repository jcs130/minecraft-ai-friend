package city.qideng.voice;

import java.util.Arrays;
import java.util.UUID;
import java.util.function.Supplier;

/** One authorized SVC session, one decoder. No disk or broadcast access. */
final class VoiceInput {
    interface Decoder {
        short[] decode(byte[] opus);
        void reset();
        void close();
    }

    static final int FRAME = 960, LIMIT = 6 * 48_000;
    static final long LEASE = 250_000_000L, QUIET = 400_000_000L;
    private final Decoder decoder;
    final boolean nearby;
    private double range = Double.POSITIVE_INFINITY;
    private long sequence = Long.MIN_VALUE;
    private UUID target;
    private short[] samples;
    private int used, peak;
    private long checked, last, started;
    private boolean revoked, capped, ending, newUtterance;

    VoiceInput(Decoder decoder) { this(decoder,false); }
    VoiceInput(Decoder decoder,boolean nearby) { this.decoder = decoder; this.nearby=nearby; }

    synchronized boolean revoked() { return revoked; }
    synchronized boolean hasBegun() { return newUtterance; }
    synchronized boolean collecting() { return used!=0; }
    synchronized double range() { return range; }

    synchronized boolean authorized(long now) {
        if(revoked || now<checked) return false;
        if(target!=null && now-checked<=LEASE) return true;
        suppress(now);
        return false;
    }

    synchronized void packet(Supplier<byte[]> payload,long now,long serial,double reach) {
        if(revoked || serial<=sequence) return;
        sequence=serial;
        if(!(reach>0) || !Double.isFinite(reach)) { discard(); suppress(now); return; }
        frame(payload,now);
        if(used!=0) range=Math.min(range,reach);
    }
    synchronized void suppress(long now) {
        capped = true;
        last = now;
    }

    /** Renewal never revives a revoked session. A stale target cannot inherit previous samples. */
    synchronized void renew(UUID body, long now) {
        if (revoked) return;
        if (target != null && (!target.equals(body) || now - checked > LEASE)) {
            boolean suppress = (used != 0 || capped) && now - last < QUIET;
            discard();
            capped = suppress;
        }
        target = body;
        checked = now;
    }

    /** Supplier is deliberately lazy: even the Opus payload is inaccessible without a fresh target. */
    synchronized void frame(Supplier<byte[]> payload, long now) {
        if(!authorized(now)) return;
        if (capped) {
            if (now - last < QUIET) { last = now; return; }
            capped = false;
        }
        if (ending || used == LIMIT) return;
        if (used != 0 && (now - last >= QUIET || now - started >= 6_000_000_000L)) {
            ending = true;
            return;
        }
        byte[] encoded = payload.get();
        if (encoded == null || encoded.length == 0) { ending = used != 0; return; }
        if (encoded.length > 1275) { discard(); return; }
        short[] pcm = decoder.decode(encoded);
        if (pcm == null) { discard(); return; }
        try {
            if (pcm.length != FRAME) { discard(); return; }
            if (used == 0) {
                samples = new short[LIMIT];
                started = now;
                newUtterance = true;
            }
            for (short s : pcm) peak = Math.max(peak, Math.abs((int) s));
            System.arraycopy(pcm, 0, samples, used, FRAME);
            used += FRAME;
            last = now;
        } finally {
            Arrays.fill(pcm, (short) 0);
        }
    }

    synchronized boolean began() {
        boolean value = newUtterance;
        newUtterance = false;
        return value;
    }

    synchronized short[] poll(UUID body, long now) {
        if (revoked || target == null || !target.equals(body) || now - checked > LEASE || used == 0)
            return null;
        boolean limit = used == LIMIT || now - started >= 6_000_000_000L;
        if (!limit && !ending && now - last < QUIET) return null;
        short[] result = used >= FRAME * 6 && peak >= 64 ? Arrays.copyOf(samples, used) : null;
        discard();
        capped = limit;
        return result;
    }

    synchronized void revoke() {
        if (revoked) return;
        revoked = true;
        target = null;
        clear();
        try { decoder.close(); }
        catch (RuntimeException | LinkageError ignored) { /* Already wiped and retired. */ }
    }

    private void discard() {
        clear();
        decoder.reset();
    }

    private void clear() {
        if (samples != null) Arrays.fill(samples, (short) 0);
        samples = null;
        range=Double.POSITIVE_INFINITY;
        used = peak = 0;
        capped = ending = newUtterance = false;
    }
}
