package org.qiandengji.hudpilot;

import java.io.ByteArrayInputStream;
import java.io.DataInputStream;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.Path;
import java.util.UUID;
import java.util.zip.GZIPInputStream;

/**
 * Player.saveData() returns void, including on some write failures. Confirm
 * the receipt in the player's actual root BukkitValues before issuing coins.
 * Match neither similarly named item PDC nor text in books, chat or lore.
 */
final class SavedRecycleReceipt {
    private static final int MAX_BYTES = 16 * 1024 * 1024;

    private SavedRecycleReceipt() {}

    static boolean matches(Path level, UUID owner, String key, String stamp) throws IOException {
        Path file = level.resolve("players/data").resolve(owner + ".dat");
        try (var input = Files.newInputStream(file, LinkOption.NOFOLLOW_LINKS);
             var gzip = new GZIPInputStream(input)) {
            byte[] data = gzip.readNBytes(MAX_BYTES + 1);
            if (data.length > MAX_BYTES) throw new IOException("Oversized player snapshot");
            var nbt = new DataInputStream(new ByteArrayInputStream(data));
            if (nbt.readUnsignedByte() != 10) return false;
            nbt.readUTF();
            boolean found = false;
            for (int type; (type = nbt.readUnsignedByte()) != 0;) {
                if (!nbt.readUTF().equals("BukkitValues")) {
                    skip(nbt, type, 1);
                    continue;
                }
                if (type != 10 || found) return false;
                for (int tag; (tag = nbt.readUnsignedByte()) != 0;) {
                    if (!nbt.readUTF().equals(key)) {
                        skip(nbt, tag, 2);
                        continue;
                    }
                    if (found || tag != 8 || !nbt.readUTF().equals(stamp)) return false;
                    found = true;
                }
                if (!found) return false;
            }
            return found && nbt.read() == -1;
        }
    }

    private static void skip(DataInputStream in, int type, int depth) throws IOException {
        if (depth > 128) throw new IOException("Excessive NBT nesting");
        switch (type) {
            case 1 -> in.skipNBytes(1);
            case 2 -> in.skipNBytes(2);
            case 3, 5 -> in.skipNBytes(4);
            case 4, 6 -> in.skipNBytes(8);
            case 7, 11, 12 -> {
                int n = in.readInt();
                if (n < 0) throw new IOException("Negative NBT array size");
                in.skipNBytes((long) n * (type == 7 ? 1 : type == 11 ? 4 : 8));
            }
            case 8 -> in.skipNBytes(in.readUnsignedShort());
            case 9 -> {
                int child = in.readUnsignedByte(), n = in.readInt();
                if (n < 0 || n > in.available()) throw new IOException("Invalid NBT list size");
                for (int i = 0; i < n; i++) skip(in, child, depth + 1);
            }
            case 10 -> {
                for (int child; (child = in.readUnsignedByte()) != 0;) {
                    in.skipNBytes(in.readUnsignedShort());
                    skip(in, child, depth + 1);
                }
            }
            default -> throw new IOException("Unknown NBT type");
        }
    }
}
