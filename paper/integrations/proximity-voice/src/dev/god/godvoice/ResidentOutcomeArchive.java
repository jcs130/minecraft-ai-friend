package dev.god.godvoice;

import com.google.gson.JsonObject;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.nio.file.attribute.FileTime;
import java.time.Duration;
import java.util.Comparator;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;

/** Durable terminal metadata. Loaded off the game thread and scoped to the original player. */
final class ResidentOutcomeArchive {
    private static final Set<String> FIELDS=Set.of("schemaVersion","eventId","characterId","bodyUuid","speakerUuid","outcome");
    private static final Set<String> OUTCOMES=Set.of("reply_delivered","observed_reply","continued","no_reply","timed_out","audience_changed",
            "resident_unavailable","resting","disconnected","backend_unavailable","stopped");
    private static final long RETENTION=Duration.ofDays(7).toMillis();
    private static final int MAX_COMPLETED=4096;

    record Receipt(UUID speaker,UUID character,UUID body,String event,String outcome,long savedAt) {}
    private record FileEntry(Path path,long savedAt) {}
    private final ConcurrentHashMap<UUID,Receipt> known=new ConcurrentHashMap<>();
    private final Path directory;
    private int sincePrune;

    ResidentOutcomeArchive(Path directory) { this.directory=directory; }

    Receipt lookup(UUID speaker,UUID id) {
        var receipt=known.get(id);
        return receipt!=null && receipt.speaker().equals(speaker) && !expired(receipt.savedAt())?receipt:null;
    }

    void load() throws IOException {
        if (!Files.isDirectory(directory)) return;
        pruneCompleted();
        try (var files=Files.list(directory)) {
            for (var path:files.filter(file->file.getFileName().toString().matches("[a-f0-9-]{36}\\.(json|done|rejected)"))
                    .map(this::entry).filter(java.util.Objects::nonNull)
                    .sorted(Comparator.comparingLong(FileEntry::savedAt).reversed()).limit(MAX_COMPLETED).toList()) {
                if (expired(path.savedAt())) continue;
                try { if (Files.size(path.path())<=4096) remember(path,ResidentDialogueRoster.json(path.path())); }
                catch (IOException | RuntimeException invalid) { /* A malformed file grants no receipt access. */ }
            }
        }
    }

    boolean remember(Path pending,JsonObject payload) {
        var file=entry(pending);
        return file!=null && remember(file,payload);
    }

    private boolean remember(FileEntry file,JsonObject payload) {
        if (!payload.keySet().equals(FIELDS) || payload.get("schemaVersion").getAsInt()!=1) return false;
        UUID speaker=UUID.fromString(ResidentDialogueRoster.string(payload,"speakerUuid"));
        UUID character=UUID.fromString(ResidentDialogueRoster.string(payload,"characterId"));
        UUID body=UUID.fromString(ResidentDialogueRoster.string(payload,"bodyUuid"));
        String outcome=ResidentDialogueRoster.string(payload,"outcome");
        String event=ResidentDialogueRoster.string(payload,"eventId");
        if (!OUTCOMES.contains(outcome) || !event.matches("[A-Za-z0-9._:~-]{1,200}")) return false;
        var id=ResidentConversationTurns.receipt(character,speaker,event);
        if (!file.path().getFileName().toString().startsWith(id+".")) return false;
        known.putIfAbsent(id,new Receipt(speaker,character,body,event,outcome,file.savedAt()));
        if (known.size()>MAX_COMPLETED) known.entrySet().stream()
                .min(java.util.Map.Entry.comparingByValue(Comparator.comparingLong(Receipt::savedAt)))
                .ifPresent(entry->known.remove(entry.getKey(),entry.getValue()));
        return true;
    }

    synchronized void finish(Path pending,boolean rejected) throws IOException {
        String original=pending.getFileName().toString();
        String name=original.substring(0,original.length()-5)+(rejected?".rejected":".done");
        Files.move(pending,pending.resolveSibling(name),StandardCopyOption.ATOMIC_MOVE,StandardCopyOption.REPLACE_EXISTING);
        if (++sincePrune>=64) pruneCompleted();
    }

    private void pruneCompleted() throws IOException {
        try (var files=Files.list(directory)) {
            var completed=files.filter(path->path.getFileName().toString().matches("[a-f0-9-]{36}\\.(done|rejected)"))
                    .map(this::entry).filter(java.util.Objects::nonNull)
                    .sorted(Comparator.comparingLong(FileEntry::savedAt).reversed()).toList();
            int index=0;
            for (var file:completed) {
                if (index++<MAX_COMPLETED && !expired(file.savedAt())) continue;
                if (Files.deleteIfExists(file.path())) {
                    var name=file.path().getFileName().toString();
                    try { known.remove(UUID.fromString(name.substring(0,36))); }
                    catch (IllegalArgumentException ignored) { /* Not a valid receipt name. */ }
                }
            }
        }
        known.values().removeIf(receipt->expired(receipt.savedAt()));
        sincePrune=0;
    }

    private FileEntry entry(Path path) {
        try {
            FileTime time=Files.getLastModifiedTime(path,java.nio.file.LinkOption.NOFOLLOW_LINKS);
            return Files.isRegularFile(path,java.nio.file.LinkOption.NOFOLLOW_LINKS)?new FileEntry(path,time.toMillis()):null;
        } catch (IOException unavailable) { return null; }
    }

    private static boolean expired(long at) {
        long now=System.currentTimeMillis();
        return at>now || now-at>RETENTION;
    }
}