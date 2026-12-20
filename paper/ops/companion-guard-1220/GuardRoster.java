package local.tlmcompat.hybrid;

import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.UUID;
import java.util.function.BiConsumer;
import java.util.function.Function;
import java.util.function.Predicate;
import java.util.function.Supplier;

/** Server thread only. A reloaded body or a new owner must never inherit a pending decision. */
final class GuardRoster<B, S> {
    private record Slot<B, S>(B body, UUID owner, S state) {}
    private final Map<UUID, Slot<B, S>> slots = new LinkedHashMap<>();
    private final Function<B, UUID> id;
    private final Function<B, UUID> owner;
    private final Supplier<S> create;

    GuardRoster(Function<B, UUID> id, Function<B, UUID> owner, Supplier<S> create) {
        this.id = id;
        this.owner = owner;
        this.create = create;
    }

    S current(B body) {
        var slot = slots.get(id.apply(body));
        return slot != null && slot.body == body && Objects.equals(slot.owner, owner.apply(body))
            ? slot.state : null;
    }

    S acquire(B body) {
        S existing = current(body);
        if (existing != null) return existing;
        S state = create.get();
        slots.put(id.apply(body), new Slot<>(body, owner.apply(body), state));
        return state;
    }

    void pulse(Predicate<B> loaded, BiConsumer<B, S> tick) {
        // Native callbacks may unload or replace another body during this pass.
        for (var slot : List.copyOf(slots.values())) {
            B body = slot.body;
            UUID key = id.apply(body);
            if (slots.get(key) != slot) continue;
            if (!Objects.equals(slot.owner, owner.apply(body)) || !loaded.test(body)) {
                slots.remove(key, slot);
            } else if (slots.get(key) == slot) {
                tick.accept(body, slot.state);
            }
        }
    }

    void release(B body) {
        UUID key = id.apply(body);
        var slot = slots.get(key);
        if (slot != null && slot.body == body) slots.remove(key);
    }

    void clear() { slots.clear(); }
}
