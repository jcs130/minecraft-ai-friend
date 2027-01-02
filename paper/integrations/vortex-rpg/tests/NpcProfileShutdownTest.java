import io.vortexcore.persistence.PlayerDataRepository;
import io.vortexcore.persistence.model.PlayerSnapshot;
import io.vortexcore.player.UnifiedPlayer;
import io.vortexcore.rpg.NativeProfileSnapshots;
import io.vortexcore.rpg.PlayerProfileService;
import io.vortexcore.scheduling.FoliaExecutionFacade;
import java.lang.reflect.Field;
import java.lang.reflect.Proxy;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.*;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CompletionException;
import java.util.logging.Handler;
import java.util.logging.LogRecord;
import java.util.logging.Logger;
import org.bukkit.entity.Player;

/**
 * Verifies both layers of the VortexRPG shutdown revision-conflict fix:
 * 1) NativeProfileSnapshots.queue skips unmodified, unloaded UUIDv2 NPC shells (disk=1, expected=0).
 * 2) NpcProfileGuardPatch on PlayerProfileService.profile(Player) returns a transient profile for
 *    NPC fake-players (hasMetadata("NPC") == true) without caching them in profiles.
 * Genuine players (v4/v3/v0) and modified profiles preserve full atomic save & conflict detection.
 */
public final class NpcProfileShutdownTest {
    private static int checks;

    private static void check(boolean ok, String label) {
        checks++;
        if (!ok) throw new AssertionError("FAILED: " + label);
    }

    private static UUID syntheticUuid(int version) {
        UUID base = UUID.randomUUID();
        long msb = (base.getMostSignificantBits() & ~0xF000L) | ((long) version << 12);
        return new UUID(msb, base.getLeastSignificantBits());
    }

    private static Player fakePlayer(UUID id, String name, boolean isNpc) {
        return (Player) Proxy.newProxyInstance(NpcProfileShutdownTest.class.getClassLoader(),
                new Class<?>[]{Player.class}, (proxy, method, args) -> switch (method.getName()) {
                    case "getUniqueId" -> id;
                    case "getName" -> name;
                    case "hasMetadata" -> isNpc && args != null && args.length == 1 && "NPC".equals(args[0]);
                    case "isOnline" -> true;
                    case "toString" -> "FakePlayer(" + name + ",npc=" + isNpc + ")";
                    case "hashCode" -> id.hashCode();
                    case "equals" -> proxy == args[0];
                    default -> throw new UnsupportedOperationException(method.getName());
                });
    }

    @SuppressWarnings("unchecked")
    public static void main(String[] args) throws Exception {
        UUID npcV2 = syntheticUuid(2);
        UUID realV4 = syntheticUuid(4);
        UUID offlineV3 = syntheticUuid(3);
        UUID bedrockV0 = syntheticUuid(0);

        check(npcV2.version() == 2, "synthetic NPC UUID is version 2");
        check(realV4.version() == 4 && offlineV3.version() == 3 && bedrockV0.version() == 0, "non-NPC UUID versions");

        UnifiedPlayer emptyNpc = new UnifiedPlayer(npcV2, "TestNpc");
        check(NativeProfileSnapshots.isSyntheticNpcSnapshot(npcV2, emptyNpc), "empty unloaded UUIDv2 shell detected");

        UnifiedPlayer loadedNpc = new UnifiedPlayer(npcV2, "TestNpc");
        loadedNpc.qiandengjiSavedRevision(1);
        check(!NativeProfileSnapshots.isSyntheticNpcSnapshot(npcV2, loadedNpc), "saved revision != 0 is not skipped");

        UnifiedPlayer metaNpc = new UnifiedPlayer(npcV2, "TestNpc");
        metaNpc.putMetadata("class", "knight");
        check(!NativeProfileSnapshots.isSyntheticNpcSnapshot(npcV2, metaNpc), "profile with metadata is not skipped");

        UnifiedPlayer emptyReal = new UnifiedPlayer(realV4, "RealPlayer");
        check(!NativeProfileSnapshots.isSyntheticNpcSnapshot(realV4, emptyReal), "real v4 player is never skipped");
        check(!NativeProfileSnapshots.isSyntheticNpcSnapshot(offlineV3, new UnifiedPlayer(offlineV3, "OfflinePlayer")), "offline v3 player is never skipped");
        check(!NativeProfileSnapshots.isSyntheticNpcSnapshot(bedrockV0, new UnifiedPlayer(bedrockV0, "BedrockPlayer")), "bedrock v0 player is never skipped");

        Player npcActor = fakePlayer(npcV2, "TestNpc", true);
        Player realActor = fakePlayer(realV4, "RealPlayer", false);
        check(NativeProfileSnapshots.isNpcPlayer(npcActor), "NPC metadata detected");
        check(!NativeProfileSnapshots.isNpcPlayer(realActor), "real player is not NPC");
        check(!NativeProfileSnapshots.isNpcPlayer(null), "null player is not NPC");

        Path dir = Files.createTempDirectory("qd-npc-shutdown-test-");
        List<String> warnings = Collections.synchronizedList(new ArrayList<>());
        Logger logger = Logger.getLogger("qa-npc-shutdown-" + UUID.randomUUID());
        logger.setUseParentHandlers(false);
        logger.addHandler(new Handler() {
            @Override public void publish(LogRecord r) { warnings.add(r.getMessage()); }
            @Override public void flush() {}
            @Override public void close() {}
        });

        try (var repository = new PlayerDataRepository(logger, dir, Duration.ofMinutes(1))) {
            // Pre-seed disk file at revision=1 for npcV2, simulating the prior shutdown pollution.
            PlayerSnapshot diskNpc = repository.saveAtomically(PlayerSnapshot.create(npcV2)).join();
            check(diskNpc.revision() == 1, "pre-seeded NPC file on disk is rev=1");
            byte[] npcBefore = Files.readAllBytes(dir.resolve(npcV2 + ".json"));

            // Also pre-seed disk file at revision=1 for a real player to verify real conflicts still trigger!
            PlayerSnapshot diskReal = repository.saveAtomically(PlayerSnapshot.create(realV4)).join();
            check(diskReal.revision() == 1, "pre-seeded real file on disk is rev=1");

            // 1) Test NativeProfileSnapshots.queue directly for UUIDv2 empty shell vs disk=1
            var scheduler = (FoliaExecutionFacade) Proxy.newProxyInstance(
                    NpcProfileShutdownTest.class.getClassLoader(),
                    new Class<?>[]{FoliaExecutionFacade.class},
                    (p, m, a) -> { if ("runGlobal".equals(m.getName())) { ((Runnable) a[1]).run(); return null; } throw new UnsupportedOperationException(m.getName()); });
            Map<UUID, CompletableFuture<PlayerSnapshot>> pending = new HashMap<>();
            Set<UUID> loading = new HashSet<>();

            PlayerSnapshot skipped = NativeProfileSnapshots.queue(scheduler, repository, pending, loading, logger, npcV2, new UnifiedPlayer(npcV2, "TestNpc")).join();
            check(skipped.playerId().equals(npcV2), "synthetic NPC save completes cleanly without IO conflict");
            check(warnings.isEmpty(), "synthetic NPC skip emits zero revision-conflict warnings, got: " + warnings);
            check(Arrays.equals(npcBefore, Files.readAllBytes(dir.resolve(npcV2 + ".json"))), "pre-existing file untouched");

            // 2) Test patched PlayerProfileService.profile(Player) if running with patched service on classpath
            if (args.length > 0 && "verify-patched-service".equals(args[0])) {
                var service = new PlayerProfileService(null, logger, scheduler, repository, null, null, null, null, null);
                Field profilesField = PlayerProfileService.class.getDeclaredField("profiles");
                profilesField.setAccessible(true);
                Map<UUID, UnifiedPlayer> profiles = (Map<UUID, UnifiedPlayer>) profilesField.get(service);

                UnifiedPlayer transientProfile = service.profile(npcActor);
                check(transientProfile != null && npcV2.equals(transientProfile.uniqueId()), "NPC still gets a non-null UnifiedPlayer");
                check(!profiles.containsKey(npcV2), "NPC is NOT cached in PlayerProfileService.profiles");

                UnifiedPlayer realProfile = service.profile(realActor);
                check(profiles.containsKey(realV4) && profiles.get(realV4) == realProfile, "real player IS cached in profiles");

                // Real player with stale rev=0 vs disk=1 MUST still detect genuine revision conflict (never silently overwrite!)
                CompletableFuture<PlayerSnapshot> realConflict = repository.saveAtomically(realProfile.toSnapshot());
                boolean conflicted = false;
                try { realConflict.join(); } catch (CompletionException expected) { conflicted = true; }
                check(conflicted, "genuine real-player revision conflict is still enforced");
            }
        } finally {
            try (var walk = Files.walk(dir)) {
                for (Path p : walk.sorted(Comparator.reverseOrder()).toList()) Files.deleteIfExists(p);
            }
        }
        System.out.println("PASS " + checks + " NpcProfileShutdownTest checks");
    }
}
