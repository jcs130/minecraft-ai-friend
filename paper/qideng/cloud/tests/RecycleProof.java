package org.qiandengji.hudpilot;

import java.io.DataOutputStream;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.UUID;
import java.util.zip.GZIPOutputStream;

/** Offline checks for the persisted inventory witness and owner-scoped payments. */
public final class RecycleProof {
    private static final String KEY = "qidengsky:recycle_receipt";
    private static final UUID OWNER = UUID.randomUUID();
    private static final String A = "RQ-ABC123:" + UUID.randomUUID();
    private static final String B = "RQ-ABC123:" + UUID.randomUUID();

    private static void check(boolean ok) {
        if (!ok) throw new AssertionError();
    }

    private static void tag(DataOutputStream out, String key, String value) throws IOException {
        out.writeByte(8); out.writeUTF(key); out.writeUTF(value);
    }

    private static void write(Path file, boolean duplicate) throws IOException {
        try (var out = new DataOutputStream(new GZIPOutputStream(Files.newOutputStream(file)))) {
            out.writeByte(10); out.writeUTF("");
            tag(out, KEY, A);
            out.writeByte(9); out.writeUTF("Inventory"); out.writeByte(10); out.writeInt(1);
            out.writeByte(10); out.writeUTF("BukkitValues"); tag(out, KEY, A); out.writeByte(0);
            out.writeByte(0);
            out.writeByte(10); out.writeUTF("BukkitValues");
            tag(out, "other:receipt", A); tag(out, KEY, B);
            if (duplicate) tag(out, KEY, B);
            out.writeByte(0); out.writeByte(0);
        }
    }

    public static void main(String[] args) throws Exception {
        Path level = Files.createTempDirectory("recycle-proof");
        try {
            Path file = Files.createDirectories(level.resolve("players/data")).resolve(OWNER + ".dat");
            write(file, false);
            check(!SavedRecycleReceipt.matches(level, OWNER, KEY, A));
            check(SavedRecycleReceipt.matches(level, OWNER, KEY, B));
            write(file, true);
            check(!SavedRecycleReceipt.matches(level, OWNER, KEY, B));
            var broken = Files.readAllBytes(file);
            broken[broken.length - 8] ^= 1;
            Files.write(file, broken);
            try {
                SavedRecycleReceipt.matches(level, OWNER, KEY, B);
                throw new AssertionError("Invalid CRC accepted");
            } catch (IOException expected) {}
            Path db = level.resolve("sky.db");
            HubStore store = new HubStore(db);
            try {
                int start = store.loadOrCreate(OWNER, "TestOwner").coins();
                check(store.prepareRecycle(OWNER, null, A, 10));
                // Before saving a player mutation, a stale reservation is replaceable.
                check(store.prepareRecycle(OWNER, null, B, 15));
                for (String rejected : new String[]{A, B}) {
                    try {
                        store.settleRecycle(OWNER, rejected, 10);
                        throw new AssertionError("Wrong receipt or amount accepted");
                    } catch (IllegalStateException expected) {}
                }
                check(store.getProfile(OWNER).coins() == start);
                check(store.recycleState(OWNER).equals(new HubStore.RecycleState(null, B, 15)));
                check(store.settleRecycle(OWNER, B, 15) == HubStore.CurrencyTxStatus.SUCCESS);
                check(!store.prepareRecycle(OWNER, null, A, 10));
                // Ordinary profile saves must not restore an old receipt.
                store.loadOrCreate(OWNER, "RenamedOwner");
            } finally {
                store.flushAndClose();
            }
            store = new HubStore(db);
            try {
                int balance = store.loadOrCreate(OWNER, "RenamedOwner").coins();
                check(balance == 115);
                check(store.recycleState(OWNER).equals(new HubStore.RecycleState(B, null, 0)));
                check(store.settleRecycle(OWNER, B, 15) == HubStore.CurrencyTxStatus.DUPLICATE_IDEMPOTENCY);
                check(store.getProfile(OWNER).coins() == balance);
                check(store.prepareRecycle(OWNER, B, A, 10));
                check(store.settleRecycle(OWNER, A, 10) == HubStore.CurrencyTxStatus.SUCCESS);
                check(store.getProfile(OWNER).coins() == balance + 10);
            } finally {
                store.flushAndClose();
            }
            System.out.println("PASS recycle NBT scope, duplicate tags, CRC, stale preparation, receipt, amount, replay, rollback fence");
        } finally {
            try (var paths = Files.walk(level)) {
                for (Path p : paths.sorted(java.util.Comparator.reverseOrder()).toList()) Files.delete(p);
            }
        }
    }
}
