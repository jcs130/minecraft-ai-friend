package city.qideng.growth;

import java.nio.file.Path;
import java.sql.*;
import java.util.UUID;

/** The paper world and SQLite have separate commit points. Never replay unknown effects. */
final class Book implements AutoCloseable {
    private final Connection db;

    Book(Path file) throws SQLException {
        db = DriverManager.getConnection("jdbc:sqlite:" + file.toAbsolutePath());
        update("""
            CREATE TABLE IF NOT EXISTS pupils (
              id TEXT PRIMARY KEY, body TEXT NOT NULL UNIQUE, generation INTEGER NOT NULL,
              mentor TEXT, learned_at INTEGER, mana INTEGER NOT NULL DEFAULT 20 CHECK(mana BETWEEN 0 AND 20),
              ready INTEGER NOT NULL DEFAULT 0, xp INTEGER NOT NULL DEFAULT 0
            )""");
        update("""
            CREATE TABLE IF NOT EXISTS operations (
              actor TEXT NOT NULL, request TEXT NOT NULL, fingerprint TEXT NOT NULL,
              target TEXT, state TEXT NOT NULL, evidence TEXT, PRIMARY KEY(actor,request)
            )""");
        update("""
            CREATE TABLE IF NOT EXISTS outfitted (
              instance TEXT PRIMARY KEY, actor TEXT NOT NULL, request TEXT NOT NULL
            )""");
        update("UPDATE operations SET state='RECONCILE' WHERE state='PENDING'");
    }

    private PreparedStatement statement(String sql, Object... params) throws SQLException {
        var st = db.prepareStatement(sql);
        for (int i = 0; i < params.length; i++) st.setObject(i + 1, params[i]);
        return st;
    }

    private void update(String sql, Object... params) throws SQLException {
        try (var st = statement(sql, params)) { st.executeUpdate(); }
    }

    private String value(String sql, Object... params) throws SQLException {
        try (var st = statement(sql, params); var rs = st.executeQuery()) {
            return rs.next() ? rs.getString(1) : null;
        }
    }

    private interface Work { void run() throws SQLException; }

    private void atomic(Work work) throws SQLException {
        db.setAutoCommit(false);
        try {
            work.run();
            db.commit();
        } catch (SQLException | RuntimeException e) {
            db.rollback();
            throw e;
        } finally {
            db.setAutoCommit(true);
        }
    }

    GrowthService.Lease bind(String actor, UUID body) throws SQLException {
        update("""
            INSERT INTO pupils(id,body,generation) VALUES(?,?,1)
            ON CONFLICT(id) DO UPDATE SET body=excluded.body, generation=generation+1
            """, actor, body.toString());
        return profile(actor).lease();
    }

    GrowthService.Profile profile(String actor) throws SQLException {
        try (var st = statement("SELECT * FROM pupils WHERE id=?", actor); var rs = st.executeQuery()) {
            if (!rs.next()) return null;
            var lease = new GrowthService.Lease(actor, UUID.fromString(rs.getString("body")), rs.getLong("generation"));
            return new GrowthService.Profile(lease, rs.getString("mentor") != null, rs.getInt("mana"),
                rs.getLong("ready"), rs.getInt("xp"));
        }
    }

    String lookup(String actor, String req, String fingerprint) throws SQLException {
        return value("""
            SELECT CASE WHEN fingerprint=? THEN state ELSE 'CONFLICT' END
            FROM operations WHERE actor=? AND request=?
            """, fingerprint, actor, req);
    }

    boolean held(String actor, UUID target) throws SQLException {
        return value("""
            SELECT 1 FROM operations WHERE state IN ('PENDING','RECONCILE')
            AND (actor=? OR target=?) LIMIT 1
            """, actor, target.toString()) != null;
    }

    private void record(String actor, String req, String fp, UUID target, String state, String evidence)
            throws SQLException {
        update("INSERT INTO operations VALUES(?,?,?,?,?,?)", actor, req, fp, target.toString(), state, evidence);
    }

    void learn(String actor, String req, String fp, UUID mentor, String lesson) throws SQLException {
        atomic(() -> {
            update("UPDATE pupils SET mentor=?,learned_at=? WHERE id=?", mentor.toString(), System.currentTimeMillis(), actor);
            record(actor, req, fp, mentor, "LEARNED", lesson);
        });
    }

    void begin(String actor, String req, String fp, UUID target, int cost, String evidence) throws SQLException {
        atomic(() -> {
            record(actor, req, fp, target, "PENDING", evidence);
            update("UPDATE pupils SET mana=mana-? WHERE id=?", cost, actor);
        });
    }

    boolean reserveItem(String actor, String req, String fp, UUID body, UUID item, String before)
            throws SQLException {
        // A garment that already left the approved source cannot be equipped again,
        // even if another inventory still exposes its PDC after an interrupted save.
        if (value("SELECT 1 FROM outfitted WHERE instance=?", item.toString()) != null) return false;
        atomic(() -> {
            update("INSERT INTO outfitted VALUES(?,?,?)", item.toString(), actor, req);
            record(actor, req, fp, body, "PENDING", before);
        });
        return true;
    }

    void finish(String actor, String req, String state, String evidence) throws SQLException {
        atomic(() -> {
            if ("APPLIED".equals(state)) {
                update("UPDATE pupils SET xp=xp+1,ready=? WHERE id=?", System.currentTimeMillis() + 2000, actor);
            } else if ("CANCELLED".equals(state)) {
                update("UPDATE pupils SET mana=mana+? WHERE id=?", GrowthService.COST, actor);
            }
            update("UPDATE operations SET state=?,evidence=evidence||? WHERE actor=? AND request=?",
                state, evidence, actor, req);
        });
    }

    int unresolved() throws SQLException {
        return Integer.parseInt(value("SELECT count(*) FROM operations WHERE state IN ('RECONCILE','PENDING')"));
    }

    @Override public void close() throws SQLException { db.close(); }
}
