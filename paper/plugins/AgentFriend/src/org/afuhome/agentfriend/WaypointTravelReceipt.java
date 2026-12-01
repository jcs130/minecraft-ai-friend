package org.afuhome.agentfriend;

import com.google.gson.Gson;
import com.google.gson.JsonObject;
import com.google.gson.JsonParseException;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.NoSuchFileException;
import java.nio.file.Path;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;
import java.util.regex.Pattern;

/** Main-thread journal for explicit waypoint requests. A persisted pending row is never replayed. */
final class WaypointTravelReceipt {
    private static final Gson GSON = new Gson();
    private static final Pattern UUID_TEXT = Pattern.compile(
            "[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}");

    enum State { PENDING, ARRIVED, DENIED, UNKNOWN }
    record Arrival(String dimension, double x, double y, double z) {
        Arrival {
            if (dimension == null || !Double.isFinite(x) || !Double.isFinite(y) || !Double.isFinite(z)) {
                throw new IllegalArgumentException("Invalid travel arrival");
            }
        }
    }
    record Receipt(UUID requestId, String target, State state, String reason, Integer spentMana,
                   Arrival arrival, UUID activeRequestId) {
        JsonObject message() {
            JsonObject message = new JsonObject();
            message.addProperty("schemaVersion", 1);
            message.addProperty("requestId", requestId.toString());
            if (target != null) message.addProperty("target", target);
            message.addProperty("status", state.name().toLowerCase(Locale.ROOT));
            message.addProperty("reason", reason);
            message.addProperty("terminal", state == State.ARRIVED || state == State.DENIED);
            if (spentMana != null) message.addProperty("spentMana", spentMana);
            if (arrival != null) message.add("arrival", GSON.toJsonTree(arrival));
            if (activeRequestId != null) message.addProperty("activeRequestId", activeRequestId.toString());
            return message;
        }
    }
    record Admission(Receipt receipt, boolean dispatch) { }

    private final Path directory;
    private final Map<UUID, UUID> active = new HashMap<>();

    WaypointTravelReceipt(Path directory) { this.directory = directory; }

    static UUID id(String input) {
        if (!UUID_TEXT.matcher(input).matches()) throw new IllegalArgumentException("Invalid travel request ID");
        return UUID.fromString(input);
    }

    static Receipt unknown(UUID id, String target, String reason) {
        return new Receipt(id, target, State.UNKNOWN, reason, null, null, null);
    }

    private Path path(UUID owner, UUID id) {
        return directory.resolve(owner.toString()).resolve(id + ".json");
    }

    private Receipt read(UUID owner, UUID id) throws IOException {
        final String raw;
        try { raw = Files.readString(path(owner, id), StandardCharsets.UTF_8); }
        catch (NoSuchFileException missing) { return null; }
        try {
            Receipt saved = GSON.fromJson(raw, Receipt.class);
            if (saved == null || !id.equals(saved.requestId()) || saved.target() == null
                    || saved.state() == null || saved.reason() == null
                    || (saved.state() == State.ARRIVED && (saved.arrival() == null || saved.spentMana() == null))
                    || (saved.state() == State.DENIED && !Integer.valueOf(0).equals(saved.spentMana()))) {
                throw new IOException("Invalid waypoint receipt");
            }
            return saved;
        } catch (JsonParseException malformed) {
            throw new IOException("Invalid waypoint receipt", malformed);
        }
    }

    private void write(UUID owner, Receipt receipt) throws IOException {
        Path target = path(owner, receipt.requestId());
        Files.createDirectories(target.getParent());
        try (var image = AtomicConfigFile.stage(target, GSON.toJson(receipt).getBytes(StandardCharsets.UTF_8))) {
            image.commit();
        }
    }

    Receipt get(UUID owner, UUID id) throws IOException {
        Receipt saved = read(owner, id);
        if (saved == null) return unknown(id, null, "request_not_found");
        return observed(owner, saved);
    }

    private Receipt observed(UUID owner, Receipt saved) {
        UUID id = saved.requestId();
        return saved.state() == State.PENDING && !id.equals(active.get(owner))
                ? unknown(id, saved.target(), "interrupted") : saved;
    }

    Admission begin(UUID owner, UUID id, String target) throws IOException {
        Receipt prior = read(owner, id);
        if (prior != null) {
            Receipt known = target.equals(prior.target()) ? observed(owner, prior)
                    : new Receipt(id, target, State.DENIED, "request_id_conflict", 0, null, null);
            return new Admission(known, false);
        }
        UUID waiting = active.get(owner);
        if (waiting != null) {
            Receipt busy = new Receipt(id, target, State.DENIED, "busy", 0, null, waiting);
            write(owner, busy);
            return new Admission(busy, false);
        }
        Receipt pending = new Receipt(id, target, State.PENDING, "loading", 0, null, null);
        write(owner, pending);
        active.put(owner, id);
        return new Admission(pending, true);
    }

    Receipt finish(UUID owner, UUID id, State state, String reason, Integer spentMana, Arrival arrival) throws IOException {
        if (state == State.PENDING) throw new IllegalArgumentException("Cannot settle travel to pending");
        if (!id.equals(active.get(owner))) return get(owner, id);
        try {
            Receipt prior = read(owner, id);
            if (prior == null || prior.state() != State.PENDING) throw new IOException("Original travel admission missing");
            Receipt result = new Receipt(id, prior.target(), state, reason, spentMana, arrival, null);
            write(owner, result);
            return result;
        } finally {
            active.remove(owner, id);
        }
    }

    void disconnect(UUID owner, boolean stillLoading) throws IOException {
        UUID id = active.get(owner);
        if (id == null) return;
        if (stillLoading) finish(owner, id, State.DENIED, "disconnected", 0, null);
        else active.remove(owner);
    }
    void shutdown() { active.clear(); }
}
