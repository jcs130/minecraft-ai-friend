package city.qideng;

import com.google.gson.Gson;
import java.io.File;
import java.sql.*;
import java.util.*;
import org.bukkit.Bukkit;
import org.bukkit.Location;
import org.bukkit.World;
import org.bukkit.inventory.ItemStack;

/** Main-thread, one counter and one courier. SQLite commits before any inventory mutation. */
final class Ledger implements AutoCloseable {
    enum Phase { RESERVED, TAKING, IN_TRANSIT, GIVING, DELIVERED, CANCELLED, RECONCILE }
    record Station(UUID world, int x, int y, int z) {
        Location loaded() {
            World w = Bukkit.getWorld(world);
            return w != null && w.isChunkLoaded(x >> 4, z >> 4) ? new Location(w, x, y, z) : null;
        }
    }

    static final class Resident {
        final String characterId = "medic";
        String profession = "apothecary";
        List<String> skills = new ArrayList<>(List.of("herbalism"));
        UUID body, keeper, partner;
        Station stall;
        long generation, laterUntil;
        boolean together;
        String open, lastTaken;
        int meetings, departures, credit;
    }

    static final class Order {
        String request, fingerprint, token;
        UUID recipient;
        Phase phase = Phase.RESERVED;
        String before, parcel;
        int slot = -1, settledCredit;
        String reason = "ACCEPT";
        double pickup = -1, arrival = -1;
        boolean uncertain;
        static String encode(ItemStack item) {
            return Base64.getEncoder().encodeToString(item.serializeAsBytes());
        }
        ItemStack stack() {
            return ItemStack.deserializeBytes(Base64.getDecoder().decode(parcel));
        }
    }

    private final Connection db;
    private final Gson gson = new Gson();
    final Resident resident;
    Order open;

    Ledger(File data) throws SQLException {
        db = DriverManager.getConnection("jdbc:sqlite:" + data.getAbsolutePath());
        try (Statement s = db.createStatement()) {
            s.execute("PRAGMA synchronous=FULL");
            s.execute("CREATE TABLE IF NOT EXISTS states (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
        }
        Resident loaded = read("resident:medic", Resident.class);
        resident = loaded == null ? new Resident() : loaded;
        if (resident.open != null) open = Objects.requireNonNull(get(resident.open));
    }

    private <T> T read(String key, Class<T> type) {
        try (var stmt = db.prepareStatement("SELECT value FROM states WHERE key=?")) {
            stmt.setString(1, key);
            try (var result = stmt.executeQuery()) {
                return result.next() ? gson.fromJson(result.getString(1), type) : null;
            }
        } catch (SQLException e) {
            throw new IllegalStateException(e);
        }
    }

    Order get(String id) {
        return read("order:medic:" + id, Order.class);
    }

    private void store(String key, Object value) throws SQLException {
        try (var stmt = db.prepareStatement("INSERT OR REPLACE INTO states VALUES (?,?)")) {
            stmt.setString(1, key);
            stmt.setString(2, gson.toJson(value));
            stmt.executeUpdate();
        }
    }

    void commit() {
        boolean finished = open != null && (open.phase == Phase.DELIVERED || open.phase == Phase.CANCELLED);
        resident.open = finished || open == null ? null : open.request;
        try {
            db.setAutoCommit(false);
            if (open != null) store("order:medic:" + open.request, open);
            store("resident:medic", resident);
            db.commit();
            db.setAutoCommit(true);
            if (finished) open = null;
        } catch (SQLException e) {
            try { db.rollback(); } catch (SQLException suppressed) { e.addSuppressed(suppressed); }
            throw new IllegalStateException("ledger unavailable", e);
        }
    }

    @Override public void close() throws SQLException { db.close(); }
}
