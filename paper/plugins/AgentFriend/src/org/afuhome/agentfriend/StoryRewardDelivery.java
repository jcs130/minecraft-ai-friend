package org.afuhome.agentfriend;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.function.BooleanSupplier;
import org.bukkit.configuration.file.FileConfiguration;

final class StoryRewardDelivery {
    record Receipt(String state, long queuedAt) {
        Receipt(String state) { this(state, 0); }
    }

    @FunctionalInterface
    interface Commit {
        void persist() throws IOException;
    }

    private StoryRewardDelivery() { }

    static String fingerprint(List<String> intent) {
        return DurableConfigFiles.sha(String.join("\n", intent).getBytes(StandardCharsets.UTF_8));
    }

    static Receipt observe(FileConfiguration config, String receipt, List<String> intent, boolean unknown) {
        if (intent.isEmpty()) return new Receipt("not_configured");
        if (config.contains(receipt)) {
            long queuedAt = config.getLong(receipt + ".queued-at");
            if (queuedAt <= 0 || !fingerprint(intent).equals(config.getString(receipt + ".sha256")))
                return new Receipt("receipt_conflict");
            return new Receipt("queued", queuedAt);
        }
        return new Receipt(unknown ? "commit_unknown" : "pending");
    }

    static Receipt append(FileConfiguration config, String queue, String receipt, List<String> intent,
                          List<?> items, int limit, long now, BooleanSupplier unknown, Commit commit) {
        Receipt current = observe(config, receipt, intent, unknown.getAsBoolean());
        if (!current.state().equals("pending")) return current;
        if (items.isEmpty() || now <= 0) return new Receipt("invalid_intent");
        Object previous = config.get(queue);
        if (previous != null && !(previous instanceof List<?>)) return new Receipt("receipt_conflict");
        List<?> existing = previous instanceof List<?> saved ? saved : List.of();
        if (items.size() > limit - existing.size()) return new Receipt("pending");
        var next = new ArrayList<Object>(existing);
        next.addAll(items);
        config.set(queue, next);
        config.set(receipt + ".sha256", fingerprint(intent));
        config.set(receipt + ".queued-at", now);
        try {
            commit.persist();
            return new Receipt("queued", now);
        } catch (IOException failed) {
            config.set(queue, previous);
            config.set(receipt, null);
            return new Receipt(unknown.getAsBoolean() ? "commit_unknown" : "pending");
        }
    }
}
