package city.qideng.voice;

import java.util.HashSet;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;

/** Main-thread decisions. Only interrupt() and current() are also used by SVC callbacks. */
final class VoiceGate {
    static final float RADIUS = 12;
    record Connection(boolean installed, boolean connected, boolean disabled, boolean grouped, double range) {}
    record Ticket(UUID listener, UUID body, long generation) {}

    private final Set<UUID> optedIn = new HashSet<>();
    private final Set<UUID> muted = new HashSet<>();
    private final ConcurrentHashMap<UUID, Ticket> active = new ConcurrentHashMap<>();

    void join(UUID id) { optedIn.add(id); }
    void mute(UUID id) { muted.add(id); interrupt(id); }
    void unmute(UUID id) { muted.remove(id); }
    void leave(UUID id) { optedIn.remove(id); interrupt(id); }
    void forget(UUID id) { leave(id); muted.remove(id); }
    void interrupt(UUID id) { active.remove(id); }
    boolean current(Ticket ticket) { return active.get(ticket.listener()) == ticket; }
    void finish(Ticket ticket) {
        active.computeIfPresent(ticket.listener(), (id, value) -> value == ticket ? null : value);
    }
    void clear() { active.clear(); optedIn.clear(); muted.clear(); }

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
