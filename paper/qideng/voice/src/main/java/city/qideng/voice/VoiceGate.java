package city.qideng.voice;

import java.util.HashSet;
import java.util.IdentityHashMap;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.function.BooleanSupplier;

/** Consent decisions are main-thread only. SVC callbacks may revoke or query immutable identities. */
final class VoiceGate {
    static final float RADIUS = 12;
    record Connection(boolean installed, boolean connected, boolean disabled, boolean grouped, double range) {}
    record Ticket(UUID listener, UUID body, long generation) {}

    /** Prefer an unambiguous look. A lone, very close companion or resident also hears
     * an unaddressed remark, but only when no other player could be the addressee. */
    static final class Focus<T> {
        private T close, gaze;
        private int withinReach, looking;
        private T companion;
        void consider(T target,double squared,double dot) { consider(target,squared,dot,false); }
        void consider(T target,double squared,double dot,boolean following) {
            if (!(squared>=0 && squared<=16)) return;
            if(squared<=6.25) {
                if(following) companion=target;
                else { withinReach++; close=target; }
            }
            if(dot>=.958) { looking++; gaze=target; }
        }
        T choose(boolean company) {
            if(looking>0) return looking==1?gaze:null;
            if(company || withinReach>1) return null;
            // A player's own trailing companion should not silence the resident they approached.
            return withinReach==1?close:companion;
        }
    }

    private final Set<UUID> optedIn = new HashSet<>();
    private final Set<UUID> muted = new HashSet<>();
    private final ConcurrentHashMap<UUID, Ticket> active = new ConcurrentHashMap<>();
    private final ConcurrentHashMap<UUID, VoiceInput> inputs = new ConcurrentHashMap<>();
    private final IdentityHashMap<Object, UUID> identities = new IdentityHashMap<>();
    private final IdentityHashMap<Object, Long> tails = new IdentityHashMap<>();

    void join(UUID id) { optedIn.add(id); }
    synchronized void bind(Object player, UUID id) { identities.put(player, id); }
    synchronized UUID idOf(Object player) { return identities.get(player); }
    // Suppress a private utterance's tail after revocation, even across world changes.
    // Track only identity and packet time until a pause. Never inspect the revoked payload.
    VoiceInput microphone(Object player, long now, BooleanSupplier cancel) {
        VoiceInput input;
        synchronized (this) {
            UUID id = identities.get(player);
            if (id != null) interrupt(id);
            input = id == null ? null : inputs.get(id);
            Long last = tails.get(player);
            // Normal nearby audio continues through SVC. A private utterance's tail,
            // however, must never cross the mode boundary into chat or recognition.
            if (input == null || input.nearby) {
                if (last == null || now - last >= VoiceInput.QUIET) return input;
                input = null;
            }
            tails.put(player, now);
        }
        if (!cancel.getAsBoolean()) {
            if (input != null) input.revoke();
            return null;
        }
        return input == null || input.revoked() ? null : input;
    }
    synchronized void expire(long now) {
        if (!tails.isEmpty()) tails.values().removeIf(t -> now - t >= VoiceInput.QUIET);
    }
    VoiceInput input(UUID id) { return inputs.get(id); }
    void start(UUID id, VoiceInput input) {
        VoiceInput old;
        synchronized (this) {
            identities.forEach((player, owner) -> {
                Long last = tails.get(player);
                if (last != null && id.equals(owner)) input.suppress(last);
            });
            old = inputs.put(id, input);
        }
        if (old != null) old.revoke();
    }
    void revoke(UUID id) {
        interrupt(id);
        VoiceInput input = inputs.get(id);
        if (input != null) input.revoke();
    }
    void stopInput(UUID id) {
        VoiceInput input = inputs.remove(id);
        if (input != null) input.revoke();
    }
    void resetConnections() {
        active.clear();
        inputs.values().forEach(VoiceInput::revoke);
    }
    void mute(UUID id) { muted.add(id); revoke(id); }
    void unmute(UUID id) { muted.remove(id); }
    void leave(UUID id) {
        optedIn.remove(id);
        stopInput(id);
        interrupt(id);
        synchronized (this) { identities.values().removeIf(id::equals); }
    }
    void forget(UUID id) { leave(id); muted.remove(id); }
    void interrupt(UUID id) { active.remove(id); }
    boolean current(Ticket ticket) { return active.get(ticket.listener()) == ticket; }
    void finish(Ticket ticket) {
        active.computeIfPresent(ticket.listener(), (id, value) -> value == ticket ? null : value);
    }
    void clear() {
        resetConnections();
        inputs.clear();
        optedIn.clear();
        muted.clear();
        synchronized (this) { identities.clear(); tails.clear(); }
    }

    String state(UUID id, Connection c) {
        if (muted.contains(id)) return "MUTED";
        if (!optedIn.contains(id)) return "OPT_OUT";
        if (c == null || !c.installed() || !c.connected()) return "NO_VOICE";
        if (c.disabled()) return "DISABLED";
        if (c.grouped()) return "GROUP";
        return "READY";
    }

    boolean allowed(UUID id, Connection c, double distanceSquared) {
        if (!state(id, c).equals("READY")) return false;
        double r = Math.min(RADIUS, c.range());
        return r > 0 && distanceSquared >= 0 && distanceSquared <= r * r;
    }

    Ticket begin(UUID id, UUID body, long generation, Connection c, double distanceSquared) {
        interrupt(id);
        if (generation < 0 || !allowed(id, c, distanceSquared)) return null;
        var ticket = new Ticket(id, body, generation);
        active.put(id, ticket);
        return ticket;
    }

    boolean stillAllowed(Ticket ticket, UUID listener, UUID body, long generation,
                         Connection c, double distanceSquared) {
        return current(ticket) && ticket.listener().equals(listener) && ticket.body().equals(body)
                && ticket.generation() == generation && allowed(listener, c, distanceSquared);
    }
}
