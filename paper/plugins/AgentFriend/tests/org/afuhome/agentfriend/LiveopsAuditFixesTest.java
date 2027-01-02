package org.afuhome.agentfriend;

import java.io.InterruptedIOException;
import java.lang.reflect.InvocationTargetException;
import java.nio.charset.StandardCharsets;
import java.nio.file.AccessDeniedException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.concurrent.atomic.AtomicInteger;

/** Regressions for liveops-audit stability fixes:
 *  - SiteDungeonManager unknown dungeon ID guard.
 *  - NativeRpg.unwrapCallFailure root-cause preservation (no opaque masking of ABI/NoSuchMethodException).
 *  - AtomicConfigFile.Staged.commitBrief / DurableConfigFiles transient Windows lock retry. */
public final class LiveopsAuditFixesTest {
    private static int checks;

    private static void check(boolean ok, String label) {
        checks++;
        if (!ok) throw new AssertionError("FAILED: " + label);
    }

    public static void main(String[] args) throws Exception {
        testUnknownSiteGuard();
        testNativeRpgCausePreservation();
        testCommitBrief();
        System.out.println("PASS " + checks + " liveops-audit regression checks");
    }

    private static void testNativeRpgCausePreservation() {
        NoSuchMethodException missing = new NoSuchMethodException("residentCombatCheckpoint");
        IllegalStateException wrappedMissing = NativeRpg.unwrapCallFailure(missing);
        check("RPG资料暂不可用；稍后查询 /mycli status，不要重复执行。".equals(wrappedMissing.getMessage()),
                "player-facing message stays identical");
        check(wrappedMissing.getCause() == missing, "NoSuchMethodException root cause is preserved");

        IllegalArgumentException targetFailure = new IllegalArgumentException("vortex_profile_not_ready");
        IllegalStateException wrappedTarget = NativeRpg.unwrapCallFailure(new InvocationTargetException(targetFailure));
        check(wrappedTarget.getCause() == targetFailure, "InvocationTargetException unwraps to target cause");
    }

    private static void testCommitBrief() throws Exception {
        Path root = Files.createTempDirectory("af-commit-brief-").toRealPath();
        try {
            Path target = root.resolve("config.yml");
            Files.writeString(target, "before\n", StandardCharsets.UTF_8);
            try (var staged = AtomicConfigFile.stage(target, "after\n".getBytes(StandardCharsets.UTF_8))) {
                staged.commitBrief();
            }
            check("after\n".equals(Files.readString(target, StandardCharsets.UTF_8)), "commitBrief commits staged image");

            // 1) Transient single AccessDeniedException is absorbed by the 1x 2 ms retry
            AtomicInteger transientAttempts = new AtomicInteger();
            try (var staged = AtomicConfigFile.stage(target, "retried\n".getBytes(StandardCharsets.UTF_8))) {
                staged.commitBrief((src, dst) -> {
                    if (transientAttempts.incrementAndGet() == 1) {
                        throw new AccessDeniedException("transient-lock");
                    }
                    DurableFileMove.replace(src, dst);
                });
            }
            check(transientAttempts.get() == 2, "commitBrief retries once after transient AccessDeniedException");
            check("retried\n".equals(Files.readString(target, StandardCharsets.UTF_8)), "commitBrief succeeds on retry");

            // 2) Permanent AccessDeniedException fails closed after initial attempt + 1 retry
            AtomicInteger permanentAttempts = new AtomicInteger();
            try (var staged = AtomicConfigFile.stage(target, "never\n".getBytes(StandardCharsets.UTF_8))) {
                try {
                    staged.commitBrief((src, dst) -> {
                        permanentAttempts.incrementAndGet();
                        throw new AccessDeniedException("permanent-lock");
                    });
                    throw new AssertionError("expected AccessDeniedException");
                } catch (AccessDeniedException expected) {
                    check(permanentAttempts.get() == 2, "commitBrief stops after 1 retry on permanent denial");
                }
            }
            check("retried\n".equals(Files.readString(target, StandardCharsets.UTF_8)), "permanent denial leaves file intact");

            // 3) Pre-interrupted thread throws InterruptedIOException and preserves interrupt flag
            try (var staged = AtomicConfigFile.stage(target, "interrupted-before\n".getBytes(StandardCharsets.UTF_8))) {
                Thread.currentThread().interrupt();
                try {
                    staged.commitBrief();
                    throw new AssertionError("expected InterruptedIOException");
                } catch (InterruptedIOException expected) {
                    check(Thread.currentThread().isInterrupted(), "pre-interrupt flag remains true");
                } finally {
                    Thread.interrupted();
                }
            }

            // 4) Interruption arriving during the 2 ms backoff throws InterruptedIOException and preserves interrupt flag
            try (var staged = AtomicConfigFile.stage(target, "interrupted-during\n".getBytes(StandardCharsets.UTF_8))) {
                try {
                    staged.commitBrief((src, dst) -> {
                        Thread.currentThread().interrupt();
                        throw new AccessDeniedException("transient-lock-before-interrupt");
                    });
                    throw new AssertionError("expected InterruptedIOException after backoff interrupt");
                } catch (InterruptedIOException expected) {
                    check(Thread.currentThread().isInterrupted(), "interrupt flag remains true after LockSupport backoff");
                } finally {
                    Thread.interrupted();
                }
            }
            check("retried\n".equals(Files.readString(target, StandardCharsets.UTF_8)), "interrupted commit leaves file intact");
        } finally {
            try (var stream = Files.walk(root)) {
                for (Path p : stream.sorted(java.util.Comparator.reverseOrder()).toList()) Files.deleteIfExists(p);
            }
        }
    }

    private static void testUnknownSiteGuard() {
        for (String unknownId : new String[]{"tm_mineshaft_echoes", "pillager_bastion"}) {
            try {
                SiteDungeonManager.requireKnownSite(null);
                throw new AssertionError("expected unknown_dungeon for " + unknownId);
            } catch (IllegalArgumentException expected) {
                check("unknown_dungeon".equals(expected.getMessage()), "null siteView throws unknown_dungeon for " + unknownId);
            }
            ActionFeedback.Advice advice = ActionFeedback.advice("dungeon", "unknown_dungeon", unknownId);
            check(advice != null, "unknown_dungeon has structured advice for " + unknownId);
            check(!advice.commands().isEmpty() && "/mycli dungeon list --json".equals(advice.commands().getFirst()),
                    "unknown_dungeon nextCommand points to /mycli dungeon list --json");
        }
        Object sentinel = new Object();
        check(SiteDungeonManager.requireKnownSite(sentinel) == sentinel, "known site passes through unchanged");
    }
}
