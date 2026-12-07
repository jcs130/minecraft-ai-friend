package dev.god.godvoice;

import java.util.ArrayList;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.LinkedList;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.function.Predicate;

/** A bounded FIFO per character, shared by all resident body adapters; owned by the game thread. */
final class ResidentTurnQueue<T> {
    record Entry<T>(UUID character, T value) {}
    private final int parallel;
    private final int perResident;
    private final int capacity;
    private final List<Entry<T>> queued = new LinkedList<>();
    private final Map<UUID, Entry<T>> active = new LinkedHashMap<>();

    ResidentTurnQueue(int parallel, int perResident, int capacity) {
        if (parallel < 1 || perResident < 1 || capacity < parallel) throw new IllegalArgumentException("RESIDENT_QUEUE_LIMITS");
        this.parallel = parallel;
        this.perResident = perResident;
        this.capacity = capacity;
    }
    boolean offer(UUID character,T turn) {
        int original = active.containsKey(character) ? 1 : 0;
        if (queued.size() + active.size() >= capacity ||
                original + queued.stream().filter(entry -> entry.character().equals(character)).count() >= perResident) return false;
        queued.add(new Entry<>(character,turn));
        return true;
    }
    Entry<T> poll() {
        if (active.size() >= parallel) return null;
        for (Iterator<Entry<T>> iter=queued.iterator(); iter.hasNext();) {
            var entry=iter.next();
            if (active.containsKey(entry.character())) continue;
            iter.remove();
            active.put(entry.character(),entry);
            return entry;
        }
        return null;
    }
    boolean complete(Entry<T> entry) { return active.remove(entry.character(),entry); }
    List<Entry<T>> remove(Predicate<T> expired) {
        var removed = new ArrayList<Entry<T>>();
        queued.removeIf(entry -> {
            if (!expired.test(entry.value())) return false;
            removed.add(entry);
            return true;
        });
        active.values().removeIf(entry -> {
            if (!expired.test(entry.value())) return false;
            removed.add(entry);
            return true;
        });
        return removed;
    }
}