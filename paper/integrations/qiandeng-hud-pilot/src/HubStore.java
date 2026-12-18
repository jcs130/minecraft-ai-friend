package org.qiandengji.hudpilot;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Statement;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.Callable;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Abstract progress provider interface decoupling HUD and CLI rendering from
 * underlying storage implementations (local SQLite WAL or future external adapters).
 */
interface PlayerProgressProvider {
    HubStore.PlayerProfile loadOrCreate(UUID uuid, String name);

    HubStore.PlayerProfile getProfile(UUID uuid);

    List<HubStore.CommissionEntry> getCommissions(UUID uuid);

    int getClaimedCount(UUID uuid);

    HubStore.CompanionRecord getCompanion(UUID uuid);

    List<HubStore.ProfessionRecord> getProfessions(UUID uuid);

    int countUnclaimedInbox(UUID uuid);
}

/**
 * Thread-safe 11-table SQLite WAL persistence store for Cloud City P1/P2
 * profiles, 5 professions, 3-choose-2 commissions, atomic economy ledger,
 * pending inbox, marketplace, codex, arena replays, share codes, and MCP tokens.
 */
public final class HubStore implements PlayerProgressProvider {
    public static final int DAILY_ENERGY_GRANT = 120;
    public static final int MAX_DAILY_ENERGY = 360;
    public static final int MAX_DAILY_CLAIMS = 2;
    public static final int MAX_DAILY_FEED = 3;
    public static final int MAX_DAILY_BOND = 100;
    public static final int MAX_DAILY_ARENA_BOND = 60;
    public static final int MAX_PROFESSION_LEVEL = 20;
    public static final String DEFAULT_TACTICS_JSON = "{\"healThreshold\":40,\"openerDelayTicks\":10}";

    public static final List<String> PROFESSION_IDS = List.of(
            "mining", "botany", "smithing_alchemy", "enchanting_runes", "tea_bakery"
    );

    public enum ClaimStatus {
        CLAIMED,
        NOT_READY,
        ALREADY_CLAIMED,
        DAILY_CAP_REACHED
    }

    public enum CurrencyTxStatus {
        SUCCESS,
        DUPLICATE_IDEMPOTENCY,
        INSUFFICIENT_FUNDS
    }

    public enum FeedBondResult {
        SUCCESS,
        DAILY_FEED_CAP,
        DAILY_BOND_CAP
    }

    public record PlayerProfile(
            UUID uuid,
            String name,
            String hudStyle,
            String vfxMode,
            String blessing,
            long blessingExpiresAtMs,
            int dailyEnergy,
            String lastEnergyDay,
            int coins,
            int tokens,
            int ftueStep,
            boolean noSkydive,
            String maidStrategy,
            int dailyBondGained,
            int dailyFeedCount,
            int dailyArenaBondGained,
            String dailyBondDate,
            String lastSeenVersion
    ) {
        public PlayerProfile withName(String nextName) {
            return new PlayerProfile(uuid, nextName, hudStyle, vfxMode, blessing, blessingExpiresAtMs,
                    dailyEnergy, lastEnergyDay, coins, tokens, ftueStep, noSkydive, maidStrategy,
                    dailyBondGained, dailyFeedCount, dailyArenaBondGained, dailyBondDate, lastSeenVersion);
        }

        public PlayerProfile withBlessing(String nextBlessing, long expiresAtMs) {
            return new PlayerProfile(uuid, name, hudStyle, vfxMode, nextBlessing, expiresAtMs,
                    dailyEnergy, lastEnergyDay, coins, tokens, ftueStep, noSkydive, maidStrategy,
                    dailyBondGained, dailyFeedCount, dailyArenaBondGained, dailyBondDate, lastSeenVersion);
        }

        public PlayerProfile withEnergyAndDay(int nextEnergy, String day) {
            return new PlayerProfile(uuid, name, hudStyle, vfxMode, blessing, blessingExpiresAtMs,
                    nextEnergy, day, coins, tokens, ftueStep, noSkydive, maidStrategy,
                    dailyBondGained, dailyFeedCount, dailyArenaBondGained, dailyBondDate, lastSeenVersion);
        }

        public PlayerProfile withCurrency(int nextCoins, int nextTokens) {
            return new PlayerProfile(uuid, name, hudStyle, vfxMode, blessing, blessingExpiresAtMs,
                    dailyEnergy, lastEnergyDay, nextCoins, nextTokens, ftueStep, noSkydive, maidStrategy,
                    dailyBondGained, dailyFeedCount, dailyArenaBondGained, dailyBondDate, lastSeenVersion);
        }

        public PlayerProfile withFtueStep(int nextStep) {
            return new PlayerProfile(uuid, name, hudStyle, vfxMode, blessing, blessingExpiresAtMs,
                    dailyEnergy, lastEnergyDay, coins, tokens, nextStep, noSkydive, maidStrategy,
                    dailyBondGained, dailyFeedCount, dailyArenaBondGained, dailyBondDate, lastSeenVersion);
        }

        public PlayerProfile withSettings(String nextHudStyle, String nextVfxMode,
                                          String nextMaidStrategy, boolean nextNoSkydive) {
            return new PlayerProfile(uuid, name, nextHudStyle, nextVfxMode, blessing, blessingExpiresAtMs,
                    dailyEnergy, lastEnergyDay, coins, tokens, ftueStep, nextNoSkydive, nextMaidStrategy,
                    dailyBondGained, dailyFeedCount, dailyArenaBondGained, dailyBondDate, lastSeenVersion);
        }

        public PlayerProfile withBondCounters(int nextBondGained, int nextFeedCount,
                                              int nextArenaBondGained, String nextBondDate) {
            return new PlayerProfile(uuid, name, hudStyle, vfxMode, blessing, blessingExpiresAtMs,
                    dailyEnergy, lastEnergyDay, coins, tokens, ftueStep, noSkydive, maidStrategy,
                    nextBondGained, nextFeedCount, nextArenaBondGained, nextBondDate, lastSeenVersion);
        }

        public PlayerProfile withLastSeenVersion(String nextVersion) {
            return new PlayerProfile(uuid, name, hudStyle, vfxMode, blessing, blessingExpiresAtMs,
                    dailyEnergy, lastEnergyDay, coins, tokens, ftueStep, noSkydive, maidStrategy,
                    dailyBondGained, dailyFeedCount, dailyArenaBondGained, dailyBondDate, nextVersion);
        }
    }

    public record CommissionEntry(
            int slot,
            String templateId,
            String title,
            String category,
            int targetCount,
            int progress,
            int rewardCoins,
            int rewardTokens,
            boolean claimed
    ) {
        public boolean isCompleted() {
            return progress >= targetCount;
        }

        public CommissionEntry withProgress(int nextProgress) {
            return new CommissionEntry(slot, templateId, title, category, targetCount,
                    Math.min(targetCount, Math.max(progress, nextProgress)), rewardCoins, rewardTokens, claimed);
        }

        public CommissionEntry withClaimed(boolean nextClaimed) {
            return new CommissionEntry(slot, templateId, title, category, targetCount,
                    progress, rewardCoins, rewardTokens, nextClaimed);
        }
    }

    public record CompanionRecord(
            UUID uuid,
            String maidName,
            int bondLevel,
            int bondXp,
            String strategy,
            int elo,
            String skinId,
            String tacticsJson,
            String loadoutJson,
            int revision
    ) {
        public CompanionRecord withBond(int nextLevel, int nextXp) {
            return new CompanionRecord(uuid, maidName, nextLevel, nextXp, strategy, elo,
                    skinId, tacticsJson, loadoutJson, revision);
        }

        public CompanionRecord withStrategy(String nextStrategy) {
            return new CompanionRecord(uuid, maidName, bondLevel, bondXp, nextStrategy, elo,
                    skinId, tacticsJson, loadoutJson, revision);
        }

        public CompanionRecord withStrategyAndTactics(String nextStrategy, String nextTacticsJson, int nextRevision) {
            return new CompanionRecord(uuid, maidName, bondLevel, bondXp, nextStrategy, elo,
                    skinId, nextTacticsJson, loadoutJson, nextRevision);
        }

        public CompanionRecord withElo(int nextElo) {
            return new CompanionRecord(uuid, maidName, bondLevel, bondXp, strategy, nextElo,
                    skinId, tacticsJson, loadoutJson, revision);
        }
    }

    public record ProfessionRecord(
            String professionId,
            int level,
            int exp,
            String unlockedRecipesJson
    ) {}

    public record InboxEntry(
            String inboxId,
            UUID uuid,
            String sourceType,
            String title,
            String itemBlob,
            long createdAt,
            long expireAt
    ) {}

    public record CodexEntry(
            String category,
            String entryId,
            double bestValue,
            long unlockedAt
    ) {}

    public record ShareCodeEntry(
            String shareCode,
            UUID authorUuid,
            String payloadJson,
            int uses,
            long createdAt
    ) {}

    public record GearEnhanceState(
            String itemId,
            int enhanceLevel,
            int pityPct
    ) {}

    public record EnhanceTxResult(
            CurrencyTxStatus txStatus,
            boolean succeeded,
            int previousLevel,
            int nextLevel,
            int nextPity
    ) {}

    public record ArenaMatchRecord(
            String matchId,
            UUID attackerUuid,
            UUID defenderUuid,
            String queueType,
            String winner,
            int eloDelta,
            String replayJson,
            long createdAt
    ) {}

    public record EloRankEntry(
            UUID uuid,
            String playerName,
            int elo
    ) {}

    public record CodexRankEntry(
            UUID uuid,
            String playerName,
            double bestValue,
            long unlockedAt
    ) {}

    private record CommissionTemplate(
            String id,
            String title,
            String category,
            int targetCount,
            int rewardCoins,
            int rewardTokens
    ) {}

    private static final List<CommissionTemplate> M1_TEMPLATES = List.of(
            new CommissionTemplate("m1_arena_dummy", "每日试刀校验", "斗技", 80, 160, 20),
            new CommissionTemplate("m1_stargaze", "观星祈福仪式", "生活", 1, 140, 15),
            new CommissionTemplate("m1_skydive", "云海跃空演练", "探索", 1, 150, 20),
            new CommissionTemplate("m1_tea_bond", "云雾红茶慰伴", "制作", 1, 180, 20)
    );

    private final Path dbPath;
    private final Connection conn;
    private final ExecutorService dbExecutor = Executors.newSingleThreadExecutor(r -> {
        Thread t = new Thread(r, "qiandeng-hub-sqlite");
        t.setDaemon(false);
        return t;
    });
    private final Map<UUID, PlayerProfile> profileCache = new ConcurrentHashMap<>();
    private final Map<UUID, String> commissionDayCache = new ConcurrentHashMap<>();
    private final Map<UUID, List<CommissionEntry>> commissionCache = new ConcurrentHashMap<>();
    private final Map<UUID, CompanionRecord> companionCache = new ConcurrentHashMap<>();
    private final Map<UUID, List<ProfessionRecord>> professionCache = new ConcurrentHashMap<>();
    private final Map<UUID, Map<String, GearEnhanceState>> enhanceCache = new ConcurrentHashMap<>();
    private final Set<String> appliedIdempotencyKeys = ConcurrentHashMap.newKeySet();
    private volatile boolean closed = false;

    private static final java.time.ZoneId SHANGHAI = java.time.ZoneId.of("Asia/Shanghai");
    private static volatile long cachedEpochDay = Long.MIN_VALUE;
    private static volatile String cachedToday = "";

    public HubStore(Path dbPath) throws SQLException, IOException, ClassNotFoundException {
        this.dbPath = dbPath;
        Path parent = dbPath.getParent();
        if (parent != null) {
            Files.createDirectories(parent);
        }
        Class.forName("org.sqlite.JDBC");
        this.conn = DriverManager.getConnection("jdbc:sqlite:" + dbPath.toAbsolutePath());
        initSchema();
    }

    private void initSchema() throws SQLException {
        try (Statement st = conn.createStatement()) {
            st.execute("PRAGMA journal_mode=WAL;");
            st.execute("PRAGMA synchronous=NORMAL;");
            st.execute("PRAGMA busy_timeout=5000;");

            // 1. player_profiles
            st.execute("""
                    CREATE TABLE IF NOT EXISTS player_profiles (
                        uuid TEXT PRIMARY KEY,
                        name TEXT NOT NULL,
                        hud_style TEXT NOT NULL,
                        vfx_mode TEXT NOT NULL,
                        blessing TEXT NOT NULL,
                        blessing_expires_at INTEGER NOT NULL,
                        daily_energy INTEGER NOT NULL,
                        last_energy_day TEXT NOT NULL,
                        coins INTEGER NOT NULL,
                        tokens INTEGER NOT NULL,
                        ftue_step INTEGER NOT NULL,
                        no_skydive INTEGER NOT NULL,
                        maid_strategy TEXT NOT NULL,
                        daily_bond_gained INTEGER NOT NULL DEFAULT 0,
                        daily_feed_count INTEGER NOT NULL DEFAULT 0,
                        daily_arena_bond_gained INTEGER NOT NULL DEFAULT 0,
                        daily_bond_date TEXT NOT NULL DEFAULT '',
                        last_seen_version TEXT NOT NULL DEFAULT '',
                        updated_at INTEGER NOT NULL
                    );
                    """);
            ensureColumn(st, "player_profiles", "daily_bond_gained", "INTEGER NOT NULL DEFAULT 0");
            ensureColumn(st, "player_profiles", "daily_feed_count", "INTEGER NOT NULL DEFAULT 0");
            ensureColumn(st, "player_profiles", "daily_arena_bond_gained", "INTEGER NOT NULL DEFAULT 0");
            ensureColumn(st, "player_profiles", "daily_bond_date", "TEXT NOT NULL DEFAULT ''");
            ensureColumn(st, "player_profiles", "last_seen_version", "TEXT NOT NULL DEFAULT ''");
            // One in-flight exchange and one rollback fence per owner. Normal profile
            // upserts deliberately never copy these fields from the in-memory cache.
            ensureColumn(st, "player_profiles", "recycle_paid", "TEXT");
            ensureColumn(st, "player_profiles", "recycle_pending", "TEXT");
            ensureColumn(st, "player_profiles", "recycle_coins", "INTEGER NOT NULL DEFAULT 0");

            // 2. daily_commissions
            st.execute("""
                    CREATE TABLE IF NOT EXISTS daily_commissions (
                        uuid TEXT NOT NULL,
                        comm_day TEXT NOT NULL,
                        slot INTEGER NOT NULL,
                        template_id TEXT NOT NULL,
                        title TEXT NOT NULL,
                        category TEXT NOT NULL,
                        target_count INTEGER NOT NULL,
                        progress INTEGER NOT NULL,
                        reward_coins INTEGER NOT NULL,
                        reward_tokens INTEGER NOT NULL,
                        claimed INTEGER NOT NULL,
                        PRIMARY KEY (uuid, comm_day, slot)
                    );
                    """);

            // 3. economy_ledger
            st.execute("""
                    CREATE TABLE IF NOT EXISTS economy_ledger (
                        id INTEGER PRIMARY KEY AUTOINCREMENT,
                        uuid TEXT NOT NULL,
                        delta_coins INTEGER NOT NULL,
                        delta_tokens INTEGER NOT NULL,
                        reason TEXT NOT NULL,
                        idempotency_key TEXT,
                        created_at INTEGER NOT NULL
                    );
                    """);
            ensureColumn(st, "economy_ledger", "idempotency_key", "TEXT");
            st.execute("CREATE UNIQUE INDEX IF NOT EXISTS idx_economy_ledger_idem "
                    + "ON economy_ledger(idempotency_key) WHERE idempotency_key IS NOT NULL;");

            // 4. companion_state
            st.execute("""
                    CREATE TABLE IF NOT EXISTS companion_state (
                        uuid TEXT PRIMARY KEY,
                        maid_name TEXT NOT NULL,
                        bond_level INTEGER NOT NULL,
                        bond_xp INTEGER NOT NULL,
                        strategy TEXT NOT NULL,
                        elo INTEGER NOT NULL,
                        skin_id TEXT NOT NULL DEFAULT 'maid_default',
                        tactics_json TEXT NOT NULL DEFAULT '{"healThreshold":40,"openerDelayTicks":10}',
                        loadout_json TEXT NOT NULL DEFAULT '{}',
                        revision INTEGER NOT NULL DEFAULT 1,
                        updated_at INTEGER NOT NULL
                    );
                    """);
            ensureColumn(st, "companion_state", "skin_id", "TEXT NOT NULL DEFAULT 'maid_default'");
            ensureColumn(st, "companion_state", "tactics_json",
                    "TEXT NOT NULL DEFAULT '{\"healThreshold\":40,\"openerDelayTicks\":10}'");
            ensureColumn(st, "companion_state", "loadout_json", "TEXT NOT NULL DEFAULT '{}'");
            ensureColumn(st, "companion_state", "revision", "INTEGER NOT NULL DEFAULT 1");

            // 5. player_professions
            st.execute("""
                    CREATE TABLE IF NOT EXISTS player_professions (
                        uuid TEXT NOT NULL,
                        profession_id TEXT NOT NULL,
                        level INTEGER NOT NULL,
                        exp INTEGER NOT NULL,
                        unlocked_recipes_json TEXT NOT NULL,
                        PRIMARY KEY (uuid, profession_id)
                    );
                    """);

            // 6. arena_matches
            st.execute("""
                    CREATE TABLE IF NOT EXISTS arena_matches (
                        match_id TEXT PRIMARY KEY,
                        attacker_uuid TEXT NOT NULL,
                        defender_uuid TEXT NOT NULL,
                        queue_type TEXT NOT NULL,
                        winner TEXT NOT NULL,
                        elo_delta INTEGER NOT NULL,
                        replay_json TEXT NOT NULL,
                        unseen_by_defender INTEGER NOT NULL DEFAULT 1,
                        created_at INTEGER NOT NULL
                    );
                    """);
            st.execute("CREATE INDEX IF NOT EXISTS idx_arena_matches_def "
                    + "ON arena_matches(defender_uuid, unseen_by_defender);");
            st.execute("CREATE INDEX IF NOT EXISTS idx_arena_matches_att "
                    + "ON arena_matches(attacker_uuid, created_at DESC);");

            // 7. pending_inbox
            st.execute("""
                    CREATE TABLE IF NOT EXISTS pending_inbox (
                        inbox_id TEXT PRIMARY KEY,
                        uuid TEXT NOT NULL,
                        source_type TEXT NOT NULL,
                        title TEXT NOT NULL,
                        item_blob TEXT NOT NULL,
                        created_at INTEGER NOT NULL,
                        expire_at INTEGER NOT NULL,
                        claimed_at INTEGER
                    );
                    """);
            st.execute("CREATE INDEX IF NOT EXISTS idx_pending_inbox_owner "
                    + "ON pending_inbox(uuid, claimed_at, expire_at);");

            // 8. market_listings
            st.execute("""
                    CREATE TABLE IF NOT EXISTS market_listings (
                        listing_id TEXT PRIMARY KEY,
                        seller_uuid TEXT NOT NULL,
                        item_blob TEXT NOT NULL,
                        price_coins INTEGER NOT NULL,
                        status TEXT NOT NULL,
                        created_at INTEGER NOT NULL,
                        expire_at INTEGER NOT NULL
                    );
                    """);
            st.execute("CREATE INDEX IF NOT EXISTS idx_market_listings_status "
                    + "ON market_listings(status, created_at);");

            // 9. player_codex
            st.execute("""
                    CREATE TABLE IF NOT EXISTS player_codex (
                        uuid TEXT NOT NULL,
                        category TEXT NOT NULL,
                        entry_id TEXT NOT NULL,
                        best_value REAL NOT NULL,
                        unlocked_at INTEGER NOT NULL,
                        PRIMARY KEY (uuid, category, entry_id)
                    );
                    """);

            // 10. mcp_tokens
            st.execute("""
                    CREATE TABLE IF NOT EXISTS mcp_tokens (
                        token_hash TEXT PRIMARY KEY,
                        uuid TEXT NOT NULL,
                        issued_at INTEGER NOT NULL,
                        expires_at INTEGER NOT NULL,
                        revoked_at INTEGER
                    );
                    """);
            st.execute("CREATE INDEX IF NOT EXISTS idx_mcp_tokens_uuid ON mcp_tokens(uuid);");

            // 11. strategy_share_codes
            st.execute("""
                    CREATE TABLE IF NOT EXISTS strategy_share_codes (
                        share_code TEXT PRIMARY KEY,
                        author_uuid TEXT NOT NULL,
                        payload_json TEXT NOT NULL,
                        uses INTEGER NOT NULL DEFAULT 0,
                        created_at INTEGER NOT NULL
                    );
                    """);

            // 12. gear_enhancements
            st.execute("""
                    CREATE TABLE IF NOT EXISTS gear_enhancements (
                        uuid TEXT NOT NULL,
                        item_id TEXT NOT NULL,
                        enhance_level INTEGER NOT NULL DEFAULT 0,
                        pity_pct INTEGER NOT NULL DEFAULT 0,
                        updated_at INTEGER NOT NULL,
                        PRIMARY KEY (uuid, item_id)
                    );
                    """);
        }
    }

    private static void ensureColumn(Statement st, String table, String column, String columnDef) throws SQLException {
        Set<String> cols = new HashSet<>();
        try (ResultSet rs = st.executeQuery("PRAGMA table_info(" + table + ");")) {
            while (rs.next()) {
                cols.add(rs.getString("name"));
            }
        }
        if (!cols.contains(column)) {
            st.execute("ALTER TABLE " + table + " ADD COLUMN " + column + " " + columnDef + ";");
        }
    }

    private static String todayString() {
        long day = Math.floorDiv(System.currentTimeMillis() + 28_800_000L, 86_400_000L);
        if (day != cachedEpochDay) {
            cachedToday = LocalDate.now(SHANGHAI).toString();
            cachedEpochDay = day;
        }
        return cachedToday;
    }

    @Override
    public synchronized PlayerProfile loadOrCreate(UUID uuid, String name) {
        String today = todayString();
        PlayerProfile cached = profileCache.get(uuid);
        if (cached != null) {
            if (!cached.name().equals(name)) {
                cached = cached.withName(name);
                profileCache.put(uuid, cached);
                queueProfileUpsert(cached);
            }
            ensureDailyRollover(cached, today);
            return profileCache.get(uuid);
        }

        PlayerProfile loaded = runDbSync(() -> loadOrInsertFromDb(uuid, name, today));
        profileCache.put(uuid, loaded);
        ensureDailyRollover(loaded, today);
        return profileCache.get(uuid);
    }

    private PlayerProfile loadOrInsertFromDb(UUID uuid, String name, String today) throws SQLException {
        PlayerProfile profile = null;
        try (PreparedStatement ps = conn.prepareStatement(
                "SELECT name, hud_style, vfx_mode, blessing, blessing_expires_at, daily_energy, "
                        + "last_energy_day, coins, tokens, ftue_step, no_skydive, maid_strategy, "
                        + "daily_bond_gained, daily_feed_count, daily_arena_bond_gained, daily_bond_date, last_seen_version "
                        + "FROM player_profiles WHERE uuid = ?")) {
            ps.setString(1, uuid.toString());
            try (ResultSet rs = ps.executeQuery()) {
                if (rs.next()) {
                    profile = new PlayerProfile(
                            uuid,
                            rs.getString("name"),
                            rs.getString("hud_style"),
                            rs.getString("vfx_mode"),
                            rs.getString("blessing"),
                            rs.getLong("blessing_expires_at"),
                            rs.getInt("daily_energy"),
                            rs.getString("last_energy_day"),
                            rs.getInt("coins"),
                            rs.getInt("tokens"),
                            rs.getInt("ftue_step"),
                            rs.getInt("no_skydive") != 0,
                            rs.getString("maid_strategy"),
                            rs.getInt("daily_bond_gained"),
                            rs.getInt("daily_feed_count"),
                            rs.getInt("daily_arena_bond_gained"),
                            rs.getString("daily_bond_date"),
                            rs.getString("last_seen_version")
                    );
                }
            }
        }

        long now = System.currentTimeMillis();
        if (profile == null) {
            profile = new PlayerProfile(
                    uuid, name, "CORNER", "SERENE", "MINE", 0L,
                    DAILY_ENERGY_GRANT, today, 100, 0, 0, false, "GUARD_COUNTER",
                    0, 0, 0, today, "");
            upsertProfileSync(profile, now);
        } else if (!profile.name().equals(name)) {
            profile = profile.withName(name);
            upsertProfileSync(profile, now);
        }

        CompanionRecord comp = loadCompanionSync(uuid, profile.maidStrategy(), now);
        companionCache.put(uuid, comp);

        List<ProfessionRecord> profs = ensureProfessionsSync(uuid);
        professionCache.put(uuid, new ArrayList<>(profs));

        List<CommissionEntry> list = loadCommissionsSync(uuid, today);
        if (list.isEmpty()) {
            list = generateDailyCommissions(uuid, today);
            insertCommissionsSync(uuid, today, list);
        }
        commissionDayCache.put(uuid, today);
        commissionCache.put(uuid, new ArrayList<>(list));
        Map<String, GearEnhanceState> enhMap = new ConcurrentHashMap<>();
        try (PreparedStatement ep = conn.prepareStatement(
                "SELECT item_id, enhance_level, pity_pct FROM gear_enhancements WHERE uuid = ?")) {
            ep.setString(1, uuid.toString());
            try (ResultSet rs = ep.executeQuery()) {
                while (rs.next()) {
                    String itemId = rs.getString("item_id");
                    if (itemId != null && !itemId.isBlank()) {
                        enhMap.put(itemId, new GearEnhanceState(
                                itemId,
                                rs.getInt("enhance_level"),
                                rs.getInt("pity_pct")
                        ));
                    }
                }
            }
        }
        enhanceCache.put(uuid, enhMap);
        try (PreparedStatement ik = conn.prepareStatement(
                "SELECT idempotency_key FROM economy_ledger WHERE uuid = ? AND idempotency_key IS NOT NULL")) {
            ik.setString(1, uuid.toString());
            try (ResultSet rs = ik.executeQuery()) {
                while (rs.next()) {
                    String k = rs.getString(1);
                    if (k != null && !k.isBlank()) appliedIdempotencyKeys.add(k);
                }
            }
        }
        return profile;
    }

    private void ensureDailyRollover(PlayerProfile current, String today) {
        UUID uuid = current.uuid();
        boolean changedProfile = false;
        PlayerProfile updated = current;
        if (!today.equals(current.lastEnergyDay())) {
            int rolledEnergy = Math.min(MAX_DAILY_ENERGY, current.dailyEnergy() + DAILY_ENERGY_GRANT);
            updated = updated.withEnergyAndDay(rolledEnergy, today);
            changedProfile = true;
        }
        if (!today.equals(updated.dailyBondDate())) {
            updated = updated.withBondCounters(0, 0, 0, today);
            changedProfile = true;
        }
        if (changedProfile) {
            profileCache.put(uuid, updated);
            queueProfileUpsert(updated);
        }
        String cachedDay = commissionDayCache.get(uuid);
        if (changedProfile || !today.equals(cachedDay) || !commissionCache.containsKey(uuid)) {
            List<CommissionEntry> generated = generateDailyCommissions(uuid, today);
            commissionDayCache.put(uuid, today);
            commissionCache.put(uuid, new ArrayList<>(generated));
            queueDbTask(() -> {
                List<CommissionEntry> existing = loadCommissionsSync(uuid, today);
                if (existing.isEmpty()) {
                    insertCommissionsSync(uuid, today, generated);
                }
            });
        }
    }

    private static List<CommissionEntry> generateDailyCommissions(UUID uuid, String day) {
        int hash = Math.floorMod((uuid.toString() + ":" + day).hashCode(), 4);
        CommissionTemplate lifePrimary = (hash % 2 == 0) ? M1_TEMPLATES.get(1) : M1_TEMPLATES.get(3);
        CommissionTemplate lifeAlt = (hash % 2 == 0) ? M1_TEMPLATES.get(3) : M1_TEMPLATES.get(1);
        List<CommissionTemplate> picked = new ArrayList<>(3);
        picked.add(M1_TEMPLATES.get(0));
        picked.add(lifePrimary);
        picked.add(hash < 2 ? M1_TEMPLATES.get(2) : lifeAlt);

        List<CommissionEntry> out = new ArrayList<>(3);
        for (int i = 0; i < picked.size(); i++) {
            CommissionTemplate t = picked.get(i);
            out.add(new CommissionEntry(i, t.id(), t.title(), t.category(),
                    t.targetCount(), 0, t.rewardCoins(), t.rewardTokens(), false));
        }
        return out;
    }

    @Override
    public synchronized PlayerProfile getProfile(UUID uuid) {
        PlayerProfile p = profileCache.get(uuid);
        if (p != null) {
            String today = todayString();
            if (!today.equals(p.lastEnergyDay()) || !today.equals(p.dailyBondDate())
                    || !today.equals(commissionDayCache.get(uuid))) {
                ensureDailyRollover(p, today);
                p = profileCache.get(uuid);
            }
        }
        return p;
    }

    @Override
    public synchronized List<CommissionEntry> getCommissions(UUID uuid) {
        PlayerProfile p = getProfile(uuid);
        if (p == null) return List.of();
        List<CommissionEntry> list = commissionCache.getOrDefault(uuid, List.of());
        return Collections.unmodifiableList(new ArrayList<>(list));
    }

    @Override
    public synchronized int getClaimedCount(UUID uuid) {
        List<CommissionEntry> list = commissionCache.get(uuid);
        if (list == null) return 0;
        int c = 0;
        for (CommissionEntry e : list) {
            if (e.claimed()) c++;
        }
        return c;
    }

    @Override
    public synchronized CompanionRecord getCompanion(UUID uuid) {
        return companionCache.get(uuid);
    }

    public synchronized GearEnhanceState getGearEnhancement(UUID uuid, String itemId) {
        if (itemId == null || itemId.isBlank()) return new GearEnhanceState("", 0, 0);
        Map<String, GearEnhanceState> map = enhanceCache.get(uuid);
        if (map == null) return new GearEnhanceState(itemId, 0, 0);
        return map.getOrDefault(itemId, new GearEnhanceState(itemId, 0, 0));
    }

    public synchronized Map<String, GearEnhanceState> getGearEnhancements(UUID uuid) {
        Map<String, GearEnhanceState> map = enhanceCache.get(uuid);
        if (map == null || map.isEmpty()) return Map.of();
        return Collections.unmodifiableMap(new java.util.HashMap<>(map));
    }

    @Override
    public synchronized List<ProfessionRecord> getProfessions(UUID uuid) {
        List<ProfessionRecord> list = professionCache.get(uuid);
        if (list == null) return List.of();
        return Collections.unmodifiableList(new ArrayList<>(list));
    }

    @Override
    public int countUnclaimedInbox(UUID uuid) {
        long now = System.currentTimeMillis();
        return runDbSync(() -> {
            try (PreparedStatement ps = conn.prepareStatement(
                    "SELECT COUNT(*) FROM pending_inbox WHERE uuid = ? AND claimed_at IS NULL AND expire_at > ?")) {
                ps.setString(1, uuid.toString());
                ps.setLong(2, now);
                try (ResultSet rs = ps.executeQuery()) {
                    return rs.next() ? rs.getInt(1) : 0;
                }
            }
        });
    }

    public synchronized boolean recordCommissionProgress(UUID uuid, String templateId, int delta) {
        if (delta <= 0) return false;
        PlayerProfile p = getProfile(uuid);
        if (p == null) return false;
        String today = todayString();
        List<CommissionEntry> list = commissionCache.get(uuid);
        if (list == null) return false;

        boolean newlyCompleted = false;
        for (int i = 0; i < list.size(); i++) {
            CommissionEntry e = list.get(i);
            if (!e.templateId().equals(templateId)) continue;
            if (e.progress() >= e.targetCount()) continue;
            int next = Math.min(e.targetCount(), e.progress() + delta);
            CommissionEntry updated = e.withProgress(next);
            list.set(i, updated);
            if (!e.isCompleted() && updated.isCompleted()) {
                newlyCompleted = true;
            }
            final CommissionEntry finalEntry = updated;
            queueDbTask(() -> updateCommissionSync(uuid, today, finalEntry));
        }
        return newlyCompleted;
    }

    public synchronized ClaimStatus claimCommission(UUID uuid, int slot) {
        PlayerProfile p = getProfile(uuid);
        if (p == null) return ClaimStatus.NOT_READY;
        String today = todayString();
        List<CommissionEntry> list = commissionCache.get(uuid);
        if (list == null || slot < 0 || slot >= list.size()) return ClaimStatus.NOT_READY;

        CommissionEntry entry = list.get(slot);
        if (entry.claimed()) return ClaimStatus.ALREADY_CLAIMED;
        if (!entry.isCompleted()) return ClaimStatus.NOT_READY;
        if (getClaimedCount(uuid) >= MAX_DAILY_CLAIMS) return ClaimStatus.DAILY_CAP_REACHED;

        String reason = "commission:" + today + ":" + entry.templateId();
        String idemKey = "commission:" + today + ":" + uuid + ":" + entry.templateId();
        boolean updatedDb = runDbSync(() -> withTransaction(() -> {
            int updatedRows;
            try (PreparedStatement ps = conn.prepareStatement(
                    "UPDATE daily_commissions SET progress = ?, claimed = 1 "
                            + "WHERE uuid = ? AND comm_day = ? AND slot = ? AND claimed = 0")) {
                ps.setInt(1, entry.progress());
                ps.setString(2, uuid.toString());
                ps.setString(3, today);
                ps.setInt(4, entry.slot());
                updatedRows = ps.executeUpdate();
            }
            if (updatedRows == 0) {
                return false;
            }
            long now = System.currentTimeMillis();
            try (PreparedStatement ps = conn.prepareStatement(
                    "UPDATE player_profiles SET coins = coins + ?, tokens = tokens + ?, updated_at = ? WHERE uuid = ?")) {
                ps.setInt(1, entry.rewardCoins());
                ps.setInt(2, entry.rewardTokens());
                ps.setLong(3, now);
                ps.setString(4, uuid.toString());
                ps.executeUpdate();
            }
            insertLedgerSync(uuid, entry.rewardCoins(), entry.rewardTokens(), reason, idemKey, now);
            return true;
        }));
        if (!updatedDb) {
            return ClaimStatus.ALREADY_CLAIMED;
        }

        CommissionEntry claimedEntry = entry.withClaimed(true);
        list.set(slot, claimedEntry);
        profileCache.put(uuid, p.withCurrency(p.coins() + entry.rewardCoins(), p.tokens() + entry.rewardTokens()));
        return ClaimStatus.CLAIMED;
    }

    record RecycleState(String paid, String pending, int coins) {}

    synchronized RecycleState recycleState(UUID uuid) {
        return runDbSync(() -> {
            try (PreparedStatement st = conn.prepareStatement(
                    "SELECT recycle_paid, recycle_pending, recycle_coins FROM player_profiles WHERE uuid=?")) {
                st.setString(1, uuid.toString());
                try (ResultSet rs = st.executeQuery()) {
                    if (!rs.next()) throw new SQLException("Missing recycler profile");
                    return new RecycleState(rs.getString(1), rs.getString(2), rs.getInt(3));
                }
            }
        });
    }

    // A stale preparation may be replaced only if the player still carries
    // the last paid stamp (including null for an account's first exchange).
    synchronized boolean prepareRecycle(UUID uuid, String paid, String receipt, int coins) {
        if (coins <= 0 || receipt == null || receipt.equals(paid)) return false;
        return runDbSync(() -> {
            try (PreparedStatement st = conn.prepareStatement(
                    "UPDATE player_profiles SET recycle_pending=?, recycle_coins=? "
                    + "WHERE uuid=? AND recycle_paid IS ? AND coins <= ?")) {
                st.setString(1, receipt);
                st.setInt(2, coins);
                st.setString(3, uuid.toString());
                st.setString(4, paid);
                st.setInt(5, Integer.MAX_VALUE - coins);
                return st.executeUpdate() == 1;
            }
        });
    }

    synchronized CurrencyTxStatus settleRecycle(UUID uuid, String receipt, int coins) {
        if (coins <= 0 || receipt == null || !receipt.matches("RQ-[0-9A-F]{6}:[0-9a-f-]{36}"))
            throw new IllegalArgumentException("Invalid recycle receipt");
        return applyCurrencyDeltaAtomic(uuid, coins, 0, "atomic_recycle:" + receipt.substring(0, 9),
                "recycle:" + uuid + ":" + receipt, receipt);
    }

    public synchronized CurrencyTxStatus applyCurrencyDeltaAtomic(
            UUID uuid, int deltaCoins, int deltaTokens, String reason, String idempotencyKey) {
        return applyCurrencyDeltaAtomic(uuid, deltaCoins, deltaTokens, reason, idempotencyKey, null);
    }

    private CurrencyTxStatus applyCurrencyDeltaAtomic(
            UUID uuid, int deltaCoins, int deltaTokens, String reason, String idempotencyKey, String receipt) {
        PlayerProfile cached = getProfile(uuid);
        if (cached == null) return CurrencyTxStatus.INSUFFICIENT_FUNDS;
        boolean hasIdem = idempotencyKey != null && !idempotencyKey.isBlank();
        if (hasIdem && appliedIdempotencyKeys.contains(idempotencyKey)) {
            return CurrencyTxStatus.DUPLICATE_IDEMPOTENCY;
        }

        record TxOutcome(CurrencyTxStatus status, int newCoins, int newTokens) {}
        TxOutcome outcome = runDbSync(() -> withTransaction(() -> {
            if (idempotencyKey != null && !idempotencyKey.isBlank()) {
                try (PreparedStatement chk = conn.prepareStatement(
                        "SELECT 1 FROM economy_ledger WHERE idempotency_key = ?")) {
                    chk.setString(1, idempotencyKey);
                    try (ResultSet rs = chk.executeQuery()) {
                        if (rs.next()) {
                            return new TxOutcome(CurrencyTxStatus.DUPLICATE_IDEMPOTENCY, cached.coins(), cached.tokens());
                        }
                    }
                }
            }

            int curCoins;
            int curTokens;
            try (PreparedStatement q = conn.prepareStatement(
                    "SELECT coins, tokens FROM player_profiles WHERE uuid = ?")) {
                q.setString(1, uuid.toString());
                try (ResultSet rs = q.executeQuery()) {
                    if (!rs.next()) {
                        return new TxOutcome(CurrencyTxStatus.INSUFFICIENT_FUNDS, cached.coins(), cached.tokens());
                    }
                    curCoins = rs.getInt("coins");
                    curTokens = rs.getInt("tokens");
                }
            }
            if (curCoins + deltaCoins < 0 || curTokens + deltaTokens < 0) {
                return new TxOutcome(CurrencyTxStatus.INSUFFICIENT_FUNDS, curCoins, curTokens);
            }

            long now = System.currentTimeMillis();
            int updated;
            try (PreparedStatement upd = conn.prepareStatement(
                    "UPDATE player_profiles SET coins = coins + ?, tokens = tokens + ?, updated_at = ? "
                            + "WHERE uuid = ? AND (coins + ?) >= 0 AND (tokens + ?) >= 0")) {
                upd.setInt(1, deltaCoins);
                upd.setInt(2, deltaTokens);
                upd.setLong(3, now);
                upd.setString(4, uuid.toString());
                upd.setInt(5, deltaCoins);
                upd.setInt(6, deltaTokens);
                updated = upd.executeUpdate();
            }
            if (updated == 0) {
                return new TxOutcome(CurrencyTxStatus.INSUFFICIENT_FUNDS, curCoins, curTokens);
            }
            if (receipt != null) {
                try (PreparedStatement st = conn.prepareStatement(
                        "UPDATE player_profiles SET recycle_paid=recycle_pending, recycle_pending=NULL, recycle_coins=0 "
                        + "WHERE uuid=? AND recycle_pending=? AND recycle_coins=?")) {
                    st.setString(1, uuid.toString());
                    st.setString(2, receipt);
                    st.setInt(3, deltaCoins);
                    if (st.executeUpdate() != 1) throw new SQLException("Recycle receipt mismatch");
                }
            }
            insertLedgerSync(uuid, deltaCoins, deltaTokens, reason, idempotencyKey, now);
            return new TxOutcome(CurrencyTxStatus.SUCCESS, curCoins + deltaCoins, curTokens + deltaTokens);
        }));

        if (outcome.status() == CurrencyTxStatus.SUCCESS) {
            profileCache.put(uuid, cached.withCurrency(outcome.newCoins(), outcome.newTokens()));
        }
        if (hasIdem && (outcome.status() == CurrencyTxStatus.SUCCESS
                || outcome.status() == CurrencyTxStatus.DUPLICATE_IDEMPOTENCY)) {
            appliedIdempotencyKeys.add(idempotencyKey);
        }
        return outcome.status();
    }

    public synchronized PlayerProfile grantCurrency(UUID uuid, int deltaCoins, int deltaTokens, String reason) {
        CurrencyTxStatus status = applyCurrencyDeltaAtomic(uuid, deltaCoins, deltaTokens, reason, null);
        return status == CurrencyTxStatus.SUCCESS ? profileCache.get(uuid) : getProfile(uuid);
    }

    public synchronized EnhanceTxResult enhanceGearAtomic(
            UUID uuid, String itemId, int maxLevel, int coinsCost, int successPct, int pityGainPct, double roll01) {
        PlayerProfile cached = getProfile(uuid);
        if (cached == null || itemId == null || itemId.isBlank() || coinsCost < 0 || maxLevel <= 0) {
            return new EnhanceTxResult(CurrencyTxStatus.INSUFFICIENT_FUNDS, false, 0, 0, 0);
        }

        record EnhanceOutcome(EnhanceTxResult result, int newCoins, int newTokens) {}
        EnhanceOutcome outcome = runDbSync(() -> withTransaction(() -> {
            int curLvl = 0;
            int curPity = 0;
            try (PreparedStatement sel = conn.prepareStatement(
                    "SELECT enhance_level, pity_pct FROM gear_enhancements WHERE uuid = ? AND item_id = ?")) {
                sel.setString(1, uuid.toString());
                sel.setString(2, itemId);
                try (ResultSet rs = sel.executeQuery()) {
                    if (rs.next()) {
                        curLvl = rs.getInt("enhance_level");
                        curPity = rs.getInt("pity_pct");
                    }
                }
            }
            if (curLvl >= maxLevel) {
                return new EnhanceOutcome(
                        new EnhanceTxResult(CurrencyTxStatus.DUPLICATE_IDEMPOTENCY, false, curLvl, curLvl, curPity),
                        cached.coins(), cached.tokens());
            }

            int curCoins;
            int curTokens;
            try (PreparedStatement q = conn.prepareStatement(
                    "SELECT coins, tokens FROM player_profiles WHERE uuid = ?")) {
                q.setString(1, uuid.toString());
                try (ResultSet rs = q.executeQuery()) {
                    if (!rs.next()) {
                        return new EnhanceOutcome(
                                new EnhanceTxResult(CurrencyTxStatus.INSUFFICIENT_FUNDS, false, curLvl, curLvl, curPity),
                                cached.coins(), cached.tokens());
                    }
                    curCoins = rs.getInt("coins");
                    curTokens = rs.getInt("tokens");
                }
            }
            if (curCoins < coinsCost) {
                return new EnhanceOutcome(
                        new EnhanceTxResult(CurrencyTxStatus.INSUFFICIENT_FUNDS, false, curLvl, curLvl, curPity),
                        curCoins, curTokens);
            }

            long now = System.currentTimeMillis();
            int updated;
            try (PreparedStatement upd = conn.prepareStatement(
                    "UPDATE player_profiles SET coins = coins - ?, updated_at = ? "
                            + "WHERE uuid = ? AND coins >= ?")) {
                upd.setInt(1, coinsCost);
                upd.setLong(2, now);
                upd.setString(3, uuid.toString());
                upd.setInt(4, coinsCost);
                updated = upd.executeUpdate();
            }
            if (updated == 0) {
                return new EnhanceOutcome(
                        new EnhanceTxResult(CurrencyTxStatus.INSUFFICIENT_FUNDS, false, curLvl, curLvl, curPity),
                        curCoins, curTokens);
            }

            int clampedPity = Math.max(0, Math.min(100, curPity));
            boolean guaranteed = clampedPity >= 100;
            boolean hit = guaranteed || roll01 < (successPct / 100.0);
            int nextLvl = hit ? curLvl + 1 : curLvl;
            int nextPity = hit ? 0 : Math.min(100, clampedPity + Math.max(0, pityGainPct));

            try (PreparedStatement up = conn.prepareStatement("""
                    INSERT INTO gear_enhancements (uuid, item_id, enhance_level, pity_pct, updated_at)
                    VALUES (?, ?, ?, ?, ?)
                    ON CONFLICT(uuid, item_id) DO UPDATE SET
                        enhance_level = excluded.enhance_level,
                        pity_pct = excluded.pity_pct,
                        updated_at = excluded.updated_at
                    """)) {
                up.setString(1, uuid.toString());
                up.setString(2, itemId);
                up.setInt(3, nextLvl);
                up.setInt(4, nextPity);
                up.setLong(5, now);
                up.executeUpdate();
            }
            insertLedgerSync(uuid, -coinsCost, 0,
                    "enhance:" + itemId + ":+" + (curLvl + 1) + (hit ? ":ok" : ":pity"), null, now);
            return new EnhanceOutcome(
                    new EnhanceTxResult(CurrencyTxStatus.SUCCESS, hit, curLvl, nextLvl, nextPity),
                    curCoins - coinsCost, curTokens);
        }));

        if (outcome.result().txStatus() == CurrencyTxStatus.SUCCESS) {
            profileCache.put(uuid, cached.withCurrency(outcome.newCoins(), outcome.newTokens()));
            enhanceCache.computeIfAbsent(uuid, k -> new ConcurrentHashMap<>())
                    .put(itemId, new GearEnhanceState(itemId, outcome.result().nextLevel(), outcome.result().nextPity()));
        }
        return outcome.result();
    }

    public synchronized boolean consumeEnergy(UUID uuid, int amount) {
        if (amount <= 0) return true;
        PlayerProfile p = getProfile(uuid);
        if (p == null || p.dailyEnergy() < amount) return false;
        PlayerProfile updated = p.withEnergyAndDay(p.dailyEnergy() - amount, p.lastEnergyDay());
        profileCache.put(uuid, updated);
        queueProfileUpsert(updated);
        return true;
    }

    public synchronized PlayerProfile setBlessing(UUID uuid, String blessing, long durationMs) {
        PlayerProfile p = getProfile(uuid);
        if (p == null) return null;
        long exp = durationMs > 0 ? (System.currentTimeMillis() + durationMs) : 0L;
        PlayerProfile updated = p.withBlessing(blessing, exp);
        profileCache.put(uuid, updated);
        queueProfileUpsert(updated);
        return updated;
    }

    public synchronized PlayerProfile setFtueStep(UUID uuid, int step) {
        PlayerProfile p = getProfile(uuid);
        if (p == null) return null;
        PlayerProfile updated = p.withFtueStep(step);
        profileCache.put(uuid, updated);
        queueProfileUpsert(updated);
        return updated;
    }

    public synchronized void markVersionSeen(UUID uuid, String version) {
        PlayerProfile p = getProfile(uuid);
        if (p == null || version == null) return;
        if (version.equals(p.lastSeenVersion())) return;
        PlayerProfile updated = p.withLastSeenVersion(version);
        profileCache.put(uuid, updated);
        queueProfileUpsert(updated);
    }

    public synchronized PlayerProfile updateSettings(UUID uuid, String hudStyle, String vfxMode,
                                                   String maidStrategy, boolean noSkydive) {
        PlayerProfile p = getProfile(uuid);
        if (p == null) return null;
        PlayerProfile updated = p.withSettings(hudStyle, vfxMode, maidStrategy, noSkydive);
        profileCache.put(uuid, updated);

        CompanionRecord comp = companionCache.get(uuid);
        final CompanionRecord updatedComp = (comp != null && !comp.strategy().equals(maidStrategy))
                ? comp.withStrategy(maidStrategy)
                : null;
        if (updatedComp != null) {
            companionCache.put(uuid, updatedComp);
        }

        queueDbTask(() -> {
            long now = System.currentTimeMillis();
            upsertProfileSync(updated, now);
            if (updatedComp != null) {
                upsertCompanionSync(updatedComp, now);
            }
        });
        return updated;
    }

    public synchronized FeedBondResult recordFeedBond(UUID uuid, int bondGain) {
        PlayerProfile p = getProfile(uuid);
        if (p == null) return FeedBondResult.DAILY_FEED_CAP;
        if (p.dailyFeedCount() >= MAX_DAILY_FEED) return FeedBondResult.DAILY_FEED_CAP;
        if (p.dailyBondGained() >= MAX_DAILY_BOND) return FeedBondResult.DAILY_BOND_CAP;

        int actualGain = Math.min(Math.max(1, bondGain), MAX_DAILY_BOND - p.dailyBondGained());
        PlayerProfile updatedProf = p.withBondCounters(
                p.dailyBondGained() + actualGain,
                p.dailyFeedCount() + 1,
                p.dailyArenaBondGained(),
                todayString()
        );
        profileCache.put(uuid, updatedProf);

        CompanionRecord comp = companionCache.get(uuid);
        final CompanionRecord updatedComp = comp != null ? applyBondXp(comp, actualGain) : null;
        if (updatedComp != null) {
            companionCache.put(uuid, updatedComp);
        }
        queueDbTask(() -> {
            long now = System.currentTimeMillis();
            upsertProfileSync(updatedProf, now);
            if (updatedComp != null) {
                upsertCompanionSync(updatedComp, now);
            }
        });
        return FeedBondResult.SUCCESS;
    }

    public synchronized CompanionRecord applyArenaOutcome(UUID uuid, int eloDelta, int bondGain) {
        PlayerProfile p = getProfile(uuid);
        CompanionRecord comp = companionCache.get(uuid);
        if (p == null || comp == null) return comp;

        int nextElo = Math.max(800, comp.elo() + eloDelta);
        CompanionRecord nextComp = comp.withElo(nextElo);

        int room = Math.max(0, MAX_DAILY_ARENA_BOND - p.dailyArenaBondGained());
        int actualBond = (bondGain > 0 && room > 0) ? Math.min(bondGain, room) : 0;
        PlayerProfile nextProf = p;
        if (actualBond > 0) {
            nextComp = applyBondXp(nextComp, actualBond);
            nextProf = p.withBondCounters(
                    p.dailyBondGained(),
                    p.dailyFeedCount(),
                    p.dailyArenaBondGained() + actualBond,
                    todayString()
            );
            profileCache.put(uuid, nextProf);
        }
        companionCache.put(uuid, nextComp);
        final PlayerProfile profToSave = nextProf;
        final CompanionRecord compToSave = nextComp;
        queueDbTask(() -> {
            long now = System.currentTimeMillis();
            if (actualBond > 0) {
                upsertProfileSync(profToSave, now);
            }
            upsertCompanionSync(compToSave, now);
        });
        return nextComp;
    }

    private static CompanionRecord applyBondXp(CompanionRecord comp, int xp) {
        int lvl = comp.bondLevel();
        int curXp = comp.bondXp() + xp;
        while (lvl < 10) {
            int req = lvl * 50;
            if (curXp < req) break;
            curXp -= req;
            lvl++;
        }
        if (lvl >= 10) curXp = Math.min(curXp, 500);
        return comp.withBond(lvl, curXp);
    }

    public synchronized boolean updateCompanionStrategyOptimistic(
            UUID uuid, int expectedRevision, String nextStrategy, String nextTacticsJson) {
        CompanionRecord comp = companionCache.get(uuid);
        if (comp == null || comp.revision() != expectedRevision) return false;
        String safeTactics = (nextTacticsJson != null && !nextTacticsJson.isBlank())
                ? nextTacticsJson
                : comp.tacticsJson();
        int updatedRows = runDbSync(() -> {
            try (PreparedStatement ps = conn.prepareStatement(
                    "UPDATE companion_state SET strategy = ?, tactics_json = ?, revision = revision + 1, updated_at = ? "
                            + "WHERE uuid = ? AND revision = ?")) {
                ps.setString(1, nextStrategy);
                ps.setString(2, safeTactics);
                ps.setLong(3, System.currentTimeMillis());
                ps.setString(4, uuid.toString());
                ps.setInt(5, expectedRevision);
                return ps.executeUpdate();
            }
        });
        if (updatedRows == 0) return false;

        companionCache.put(uuid, comp.withStrategyAndTactics(nextStrategy, safeTactics, expectedRevision + 1));
        PlayerProfile prof = profileCache.get(uuid);
        if (prof != null && !prof.maidStrategy().equals(nextStrategy)) {
            PlayerProfile updatedProf = prof.withSettings(
                    prof.hudStyle(), prof.vfxMode(), nextStrategy, prof.noSkydive());
            profileCache.put(uuid, updatedProf);
            queueProfileUpsert(updatedProf);
        }
        return true;
    }

    public synchronized ProfessionRecord addProfessionExp(UUID uuid, String professionId, int expDelta) {
        if (!PROFESSION_IDS.contains(professionId) || expDelta <= 0) return null;
        List<ProfessionRecord> list = professionCache.computeIfAbsent(uuid, k -> new ArrayList<>());
        ProfessionRecord target = null;
        int idx = -1;
        for (int i = 0; i < list.size(); i++) {
            if (list.get(i).professionId().equals(professionId)) {
                target = list.get(i);
                idx = i;
                break;
            }
        }
        if (target == null) {
            target = new ProfessionRecord(professionId, 1, 0, "[]");
            list.add(target);
            idx = list.size() - 1;
        }
        int lvl = target.level();
        int xp = target.exp() + expDelta;
        while (lvl < MAX_PROFESSION_LEVEL) {
            int req = 40 + (lvl - 1) * 25;
            if (xp < req) break;
            xp -= req;
            lvl++;
        }
        if (lvl >= MAX_PROFESSION_LEVEL) xp = 0;
        ProfessionRecord updated = new ProfessionRecord(professionId, lvl, xp, target.unlockedRecipesJson());
        list.set(idx, updated);
        queueDbTask(() -> upsertProfessionSync(uuid, updated));
        return updated;
    }

    public String enqueueInbox(UUID uuid, String sourceType, String title, String itemBlob, long ttlMs) {
        String id = "INB-" + UUID.randomUUID().toString().substring(0, 8).toUpperCase();
        long now = System.currentTimeMillis();
        long expireAt = now + Math.max(60_000L, ttlMs);
        runDbSync(() -> {
            try (PreparedStatement ps = conn.prepareStatement(
                    "INSERT INTO pending_inbox (inbox_id, uuid, source_type, title, item_blob, created_at, expire_at, claimed_at) "
                            + "VALUES (?, ?, ?, ?, ?, ?, ?, NULL)")) {
                ps.setString(1, id);
                ps.setString(2, uuid.toString());
                ps.setString(3, sourceType);
                ps.setString(4, title);
                ps.setString(5, itemBlob);
                ps.setLong(6, now);
                ps.setLong(7, expireAt);
                ps.executeUpdate();
            }
            return null;
        });
        return id;
    }

    public List<InboxEntry> listUnclaimedInbox(UUID uuid, int limit) {
        long now = System.currentTimeMillis();
        return runDbSync(() -> {
            List<InboxEntry> out = new ArrayList<>();
            try (PreparedStatement ps = conn.prepareStatement(
                    "SELECT inbox_id, uuid, source_type, title, item_blob, created_at, expire_at "
                            + "FROM pending_inbox WHERE uuid = ? AND claimed_at IS NULL AND expire_at > ? "
                            + "ORDER BY created_at ASC LIMIT ?")) {
                ps.setString(1, uuid.toString());
                ps.setLong(2, now);
                ps.setInt(3, Math.max(1, limit));
                try (ResultSet rs = ps.executeQuery()) {
                    while (rs.next()) {
                        out.add(new InboxEntry(
                                rs.getString("inbox_id"),
                                UUID.fromString(rs.getString("uuid")),
                                rs.getString("source_type"),
                                rs.getString("title"),
                                rs.getString("item_blob"),
                                rs.getLong("created_at"),
                                rs.getLong("expire_at")
                        ));
                    }
                }
            }
            return Collections.unmodifiableList(out);
        });
    }

    public InboxEntry claimInboxItemAtomic(UUID uuid, String inboxId) {
        long now = System.currentTimeMillis();
        return runDbSync(() -> withTransaction(() -> {
            InboxEntry found = null;
            try (PreparedStatement sel = conn.prepareStatement(
                    "SELECT inbox_id, uuid, source_type, title, item_blob, created_at, expire_at "
                            + "FROM pending_inbox WHERE inbox_id = ? AND uuid = ? AND claimed_at IS NULL AND expire_at > ?")) {
                sel.setString(1, inboxId);
                sel.setString(2, uuid.toString());
                sel.setLong(3, now);
                try (ResultSet rs = sel.executeQuery()) {
                    if (rs.next()) {
                        found = new InboxEntry(
                                rs.getString("inbox_id"),
                                UUID.fromString(rs.getString("uuid")),
                                rs.getString("source_type"),
                                rs.getString("title"),
                                rs.getString("item_blob"),
                                rs.getLong("created_at"),
                                rs.getLong("expire_at")
                        );
                    }
                }
            }
            if (found == null) return null;

            int updated;
            try (PreparedStatement upd = conn.prepareStatement(
                    "UPDATE pending_inbox SET claimed_at = ? WHERE inbox_id = ? AND uuid = ? AND claimed_at IS NULL")) {
                upd.setLong(1, now);
                upd.setString(2, inboxId);
                upd.setString(3, uuid.toString());
                updated = upd.executeUpdate();
            }
            return updated == 1 ? found : null;
        }));
    }

    public void unclaimInboxItem(String inboxId) {
        runDbSync(() -> {
            try (PreparedStatement ps = conn.prepareStatement(
                    "UPDATE pending_inbox SET claimed_at = NULL WHERE inbox_id = ?")) {
                ps.setString(1, inboxId);
                ps.executeUpdate();
            }
            return null;
        });
    }

    public String recordArenaMatch(UUID attacker, UUID defender, String queueType,
                                   String winner, int eloDelta, String replayJson) {
        String id = "MAT-" + UUID.randomUUID().toString().substring(0, 8).toUpperCase();
        long now = System.currentTimeMillis();
        queueDbTask(() -> {
            try (PreparedStatement ps = conn.prepareStatement(
                    "INSERT INTO arena_matches (match_id, attacker_uuid, defender_uuid, queue_type, "
                            + "winner, elo_delta, replay_json, unseen_by_defender, created_at) "
                            + "VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)")) {
                ps.setString(1, id);
                ps.setString(2, attacker.toString());
                ps.setString(3, defender.toString());
                ps.setString(4, queueType);
                ps.setString(5, winner);
                ps.setInt(6, eloDelta);
                ps.setString(7, replayJson != null ? replayJson : "{}");
                ps.setLong(8, now);
                ps.executeUpdate();
            }
        });
        return id;
    }

    public int countUnseenDefenderMatches(UUID defenderUuid) {
        return runDbSync(() -> {
            try (PreparedStatement ps = conn.prepareStatement(
                    "SELECT COUNT(*) FROM arena_matches WHERE defender_uuid = ? AND unseen_by_defender = 1")) {
                ps.setString(1, defenderUuid.toString());
                try (ResultSet rs = ps.executeQuery()) {
                    return rs.next() ? rs.getInt(1) : 0;
                }
            }
        });
    }

    public List<ArenaMatchRecord> listRecentArenaMatches(UUID attackerUuid, int limit) {
        int safeLimit = Math.max(1, Math.min(20, limit));
        return runDbSync(() -> {
            List<ArenaMatchRecord> out = new ArrayList<>();
            try (PreparedStatement ps = conn.prepareStatement(
                    "SELECT match_id, attacker_uuid, defender_uuid, queue_type, winner, elo_delta, replay_json, created_at "
                            + "FROM arena_matches WHERE attacker_uuid = ? ORDER BY created_at DESC LIMIT ?")) {
                ps.setString(1, attackerUuid.toString());
                ps.setInt(2, safeLimit);
                try (ResultSet rs = ps.executeQuery()) {
                    while (rs.next()) {
                        out.add(new ArenaMatchRecord(
                                rs.getString("match_id"),
                                UUID.fromString(rs.getString("attacker_uuid")),
                                UUID.fromString(rs.getString("defender_uuid")),
                                rs.getString("queue_type"),
                                rs.getString("winner"),
                                rs.getInt("elo_delta"),
                                rs.getString("replay_json"),
                                rs.getLong("created_at")
                        ));
                    }
                }
            }
            return Collections.unmodifiableList(out);
        });
    }

    public String createMarketListing(UUID sellerUuid, String itemBlob, int priceCoins, long ttlMs) {
        String id = "MKT-" + UUID.randomUUID().toString().substring(0, 8).toUpperCase();
        long now = System.currentTimeMillis();
        long exp = now + Math.max(60_000L, ttlMs);
        runDbSync(() -> {
            try (PreparedStatement ps = conn.prepareStatement(
                    "INSERT INTO market_listings (listing_id, seller_uuid, item_blob, price_coins, status, created_at, expire_at) "
                            + "VALUES (?, ?, ?, ?, 'ACTIVE', ?, ?)")) {
                ps.setString(1, id);
                ps.setString(2, sellerUuid.toString());
                ps.setString(3, itemBlob);
                ps.setInt(4, Math.max(1, priceCoins));
                ps.setLong(5, now);
                ps.setLong(6, exp);
                ps.executeUpdate();
            }
            return null;
        });
        return id;
    }

    public boolean transitionMarketListingAtomic(String listingId, String expectedStatus, String nextStatus) {
        return runDbSync(() -> {
            try (PreparedStatement ps = conn.prepareStatement(
                    "UPDATE market_listings SET status = ? WHERE listing_id = ? AND status = ?")) {
                ps.setString(1, nextStatus);
                ps.setString(2, listingId);
                ps.setString(3, expectedStatus);
                return ps.executeUpdate() == 1;
            }
        });
    }

    public void upsertCodexBest(UUID uuid, String category, String entryId, double value) {
        long now = System.currentTimeMillis();
        queueDbTask(() -> {
            try (PreparedStatement ps = conn.prepareStatement("""
                    INSERT INTO player_codex (uuid, category, entry_id, best_value, unlocked_at)
                    VALUES (?, ?, ?, ?, ?)
                    ON CONFLICT(uuid, category, entry_id) DO UPDATE SET
                        best_value = MAX(player_codex.best_value, excluded.best_value)
                    """)) {
                ps.setString(1, uuid.toString());
                ps.setString(2, category);
                ps.setString(3, entryId);
                ps.setDouble(4, value);
                ps.setLong(5, now);
                ps.executeUpdate();
            }
        });
    }

    public List<CodexEntry> getCodexEntries(UUID uuid, String category) {
        return runDbSync(() -> {
            List<CodexEntry> out = new ArrayList<>();
            try (PreparedStatement ps = conn.prepareStatement(
                    "SELECT category, entry_id, best_value, unlocked_at FROM player_codex "
                            + "WHERE uuid = ? AND category = ? ORDER BY best_value DESC")) {
                ps.setString(1, uuid.toString());
                ps.setString(2, category);
                try (ResultSet rs = ps.executeQuery()) {
                    while (rs.next()) {
                        out.add(new CodexEntry(
                                rs.getString("category"),
                                rs.getString("entry_id"),
                                rs.getDouble("best_value"),
                                rs.getLong("unlocked_at")
                        ));
                    }
                }
            }
            return Collections.unmodifiableList(out);
        });
    }

    public List<EloRankEntry> listTopElo(int limit) {
        int lim = Math.clamp(limit, 1, 20);
        return runDbSync(() -> {
            List<EloRankEntry> out = new ArrayList<>();
            try (PreparedStatement ps = conn.prepareStatement(
                    "SELECT c.uuid, COALESCE(p.name, substr(c.uuid, 1, 8)) AS player_name, c.elo "
                            + "FROM companion_state c "
                            + "LEFT JOIN player_profiles p ON p.uuid = c.uuid "
                            + "ORDER BY c.elo DESC, c.updated_at ASC LIMIT ?")) {
                ps.setInt(1, lim);
                try (ResultSet rs = ps.executeQuery()) {
                    while (rs.next()) {
                        out.add(new EloRankEntry(
                                UUID.fromString(rs.getString("uuid")),
                                rs.getString("player_name"),
                                rs.getInt("elo")
                        ));
                    }
                }
            }
            return Collections.unmodifiableList(out);
        });
    }

    public List<CodexRankEntry> listTopCodex(String category, String entryId, int limit) {
        int lim = Math.clamp(limit, 1, 20);
        return runDbSync(() -> {
            List<CodexRankEntry> out = new ArrayList<>();
            try (PreparedStatement ps = conn.prepareStatement(
                    "SELECT x.uuid, COALESCE(p.name, substr(x.uuid, 1, 8)) AS player_name, x.best_value, x.unlocked_at "
                            + "FROM player_codex x "
                            + "LEFT JOIN player_profiles p ON p.uuid = x.uuid "
                            + "WHERE x.category = ? AND x.entry_id = ? "
                            + "ORDER BY x.best_value DESC, x.unlocked_at ASC LIMIT ?")) {
                ps.setString(1, category);
                ps.setString(2, entryId);
                ps.setInt(3, lim);
                try (ResultSet rs = ps.executeQuery()) {
                    while (rs.next()) {
                        out.add(new CodexRankEntry(
                                UUID.fromString(rs.getString("uuid")),
                                rs.getString("player_name"),
                                rs.getDouble("best_value"),
                                rs.getLong("unlocked_at")
                        ));
                    }
                }
            }
            return Collections.unmodifiableList(out);
        });
    }

    public void issueMcpTokenHash(UUID uuid, String tokenHashSha256, long expiresAtMs) {
        long now = System.currentTimeMillis();
        runDbSync(() -> {
            try (PreparedStatement ps = conn.prepareStatement(
                    "INSERT INTO mcp_tokens (token_hash, uuid, issued_at, expires_at, revoked_at) "
                            + "VALUES (?, ?, ?, ?, NULL)")) {
                ps.setString(1, tokenHashSha256);
                ps.setString(2, uuid.toString());
                ps.setLong(3, now);
                ps.setLong(4, expiresAtMs);
                ps.executeUpdate();
            }
            return null;
        });
    }

    public UUID resolveMcpTokenOwner(String tokenHashSha256) {
        if (tokenHashSha256 == null || tokenHashSha256.isBlank()) return null;
        long now = System.currentTimeMillis();
        return runDbSync(() -> {
            try (PreparedStatement ps = conn.prepareStatement(
                    "SELECT uuid FROM mcp_tokens WHERE token_hash = ? AND revoked_at IS NULL AND expires_at > ?")) {
                ps.setString(1, tokenHashSha256);
                ps.setLong(2, now);
                try (ResultSet rs = ps.executeQuery()) {
                    return rs.next() ? UUID.fromString(rs.getString("uuid")) : null;
                }
            }
        });
    }

    public int revokeAllMcpTokens(UUID uuid) {
        long now = System.currentTimeMillis();
        return runDbSync(() -> {
            try (PreparedStatement ps = conn.prepareStatement(
                    "UPDATE mcp_tokens SET revoked_at = ? WHERE uuid = ? AND revoked_at IS NULL")) {
                ps.setLong(1, now);
                ps.setString(2, uuid.toString());
                return ps.executeUpdate();
            }
        });
    }

    public void createShareCode(UUID authorUuid, String shareCode, String payloadJson) {
        long now = System.currentTimeMillis();
        runDbSync(() -> {
            try (PreparedStatement ps = conn.prepareStatement(
                    "INSERT OR REPLACE INTO strategy_share_codes (share_code, author_uuid, payload_json, uses, created_at) "
                            + "VALUES (?, ?, ?, 0, ?)")) {
                ps.setString(1, shareCode);
                ps.setString(2, authorUuid.toString());
                ps.setString(3, payloadJson);
                ps.setLong(4, now);
                ps.executeUpdate();
            }
            return null;
        });
    }

    public ShareCodeEntry resolveShareCode(String shareCode, boolean incrementUses) {
        return runDbSync(() -> withTransaction(() -> {
            if (incrementUses) {
                try (PreparedStatement upd = conn.prepareStatement(
                        "UPDATE strategy_share_codes SET uses = uses + 1 WHERE share_code = ?")) {
                    upd.setString(1, shareCode);
                    upd.executeUpdate();
                }
            }
            try (PreparedStatement sel = conn.prepareStatement(
                    "SELECT share_code, author_uuid, payload_json, uses, created_at FROM strategy_share_codes WHERE share_code = ?")) {
                sel.setString(1, shareCode);
                try (ResultSet rs = sel.executeQuery()) {
                    if (rs.next()) {
                        return new ShareCodeEntry(
                                rs.getString("share_code"),
                                UUID.fromString(rs.getString("author_uuid")),
                                rs.getString("payload_json"),
                                rs.getInt("uses"),
                                rs.getLong("created_at")
                        );
                    }
                }
            }
            return null;
        }));
    }

    public synchronized PlayerProfile resetPlayerForDemo(UUID uuid, String name) {
        String today = todayString();
        PlayerProfile fresh = new PlayerProfile(
                uuid, name, "CORNER", "SERENE", "MINE", 0L,
                DAILY_ENERGY_GRANT, today, 100, 0, 0, false, "GUARD_COUNTER",
                0, 0, 0, today, "");
        profileCache.put(uuid, fresh);

        CompanionRecord comp = new CompanionRecord(uuid, "纱织", 1, 0, "GUARD_COUNTER", 1000,
                "maid_default", DEFAULT_TACTICS_JSON, "{}", 1);
        companionCache.put(uuid, comp);

        List<ProfessionRecord> freshProfs = new ArrayList<>();
        for (String pid : PROFESSION_IDS) {
            freshProfs.add(new ProfessionRecord(pid, 1, 0, "[]"));
        }
        professionCache.put(uuid, freshProfs);

        List<CommissionEntry> freshComms = List.of(
                new CommissionEntry(0, M1_TEMPLATES.get(0).id(), M1_TEMPLATES.get(0).title(), M1_TEMPLATES.get(0).category(),
                        M1_TEMPLATES.get(0).targetCount(), 0, M1_TEMPLATES.get(0).rewardCoins(), M1_TEMPLATES.get(0).rewardTokens(), false),
                new CommissionEntry(1, M1_TEMPLATES.get(1).id(), M1_TEMPLATES.get(1).title(), M1_TEMPLATES.get(1).category(),
                        M1_TEMPLATES.get(1).targetCount(), 0, M1_TEMPLATES.get(1).rewardCoins(), M1_TEMPLATES.get(1).rewardTokens(), false),
                new CommissionEntry(2, M1_TEMPLATES.get(2).id(), M1_TEMPLATES.get(2).title(), M1_TEMPLATES.get(2).category(),
                        M1_TEMPLATES.get(2).targetCount(), 0, M1_TEMPLATES.get(2).rewardCoins(), M1_TEMPLATES.get(2).rewardTokens(), false)
        );
        commissionDayCache.put(uuid, today);
        commissionCache.put(uuid, new ArrayList<>(freshComms));
        enhanceCache.put(uuid, new ConcurrentHashMap<>());

        runDbSync(() -> withTransaction(() -> {
            long now = System.currentTimeMillis();
            upsertProfileSync(fresh, now);
            upsertCompanionSync(comp, now);
            for (ProfessionRecord pr : freshProfs) {
                upsertProfessionSync(uuid, pr);
            }
            try (PreparedStatement del = conn.prepareStatement("DELETE FROM daily_commissions WHERE uuid = ?")) {
                del.setString(1, uuid.toString());
                del.executeUpdate();
            }
            try (PreparedStatement clear = conn.prepareStatement(
                    "UPDATE player_profiles SET recycle_pending=NULL, recycle_coins=0 WHERE uuid=?")) {
                clear.setString(1, uuid.toString());
                clear.executeUpdate();
            }
            try (PreparedStatement delLed = conn.prepareStatement("DELETE FROM economy_ledger WHERE uuid = ?")) {
                delLed.setString(1, uuid.toString());
                delLed.executeUpdate();
            }
            try (PreparedStatement delEnh = conn.prepareStatement("DELETE FROM gear_enhancements WHERE uuid = ?")) {
                delEnh.setString(1, uuid.toString());
                delEnh.executeUpdate();
            }
            insertCommissionsSync(uuid, today, freshComms);
            return null;
        }));
        return fresh;
    }

    public Path getDbPath() {
        return dbPath;
    }

    @FunctionalInterface
    private interface SqlWork {
        void run() throws SQLException;
    }

    @FunctionalInterface
    private interface SqlTxWork<T> {
        T run() throws SQLException;
    }

    private <T> T runDbSync(Callable<T> work) {
        if (closed) {
            throw new IllegalStateException("HubStore is closed");
        }
        try {
            return dbExecutor.submit(work).get();
        } catch (Exception ex) {
            throw new IllegalStateException("HubStore SQLite execution failure", ex);
        }
    }

    private <T> T withTransaction(SqlTxWork<T> work) throws SQLException {
        boolean prevAuto = conn.getAutoCommit();
        conn.setAutoCommit(false);
        try {
            T result = work.run();
            conn.commit();
            return result;
        } catch (Throwable t) {
            try {
                conn.rollback();
            } catch (SQLException ignored) {}
            if (t instanceof SQLException sqle) throw sqle;
            if (t instanceof RuntimeException re) throw re;
            throw new SQLException("Transaction aborted", t);
        } finally {
            try {
                conn.setAutoCommit(prevAuto);
            } catch (SQLException ignored) {}
        }
    }

    private void queueProfileUpsert(PlayerProfile profile) {
        queueDbTask(() -> upsertProfileSync(profile, System.currentTimeMillis()));
    }

    private void queueDbTask(SqlWork work) {
        if (closed) return;
        dbExecutor.execute(() -> {
            try {
                work.run();
            } catch (SQLException ex) {
                throw new RuntimeException("HubStore SQLite write failure", ex);
            }
        });
    }

    public void flushAndClose() {
        closed = true;
        dbExecutor.shutdown();
        try {
            if (!dbExecutor.awaitTermination(5, java.util.concurrent.TimeUnit.SECONDS)) {
                dbExecutor.shutdownNow();
            }
        } catch (InterruptedException ignored) {
            Thread.currentThread().interrupt();
        }
        try {
            if (conn != null && !conn.isClosed()) {
                conn.close();
            }
        } catch (SQLException ignored) {}
    }

    private void upsertProfileSync(PlayerProfile p, long now) throws SQLException {
        try (PreparedStatement ps = conn.prepareStatement("""
                INSERT INTO player_profiles (
                    uuid, name, hud_style, vfx_mode, blessing, blessing_expires_at,
                    daily_energy, last_energy_day, coins, tokens, ftue_step, no_skydive,
                    maid_strategy, daily_bond_gained, daily_feed_count, daily_arena_bond_gained,
                    daily_bond_date, last_seen_version, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(uuid) DO UPDATE SET
                    name = excluded.name,
                    hud_style = excluded.hud_style,
                    vfx_mode = excluded.vfx_mode,
                    blessing = excluded.blessing,
                    blessing_expires_at = excluded.blessing_expires_at,
                    daily_energy = excluded.daily_energy,
                    last_energy_day = excluded.last_energy_day,
                    coins = excluded.coins,
                    tokens = excluded.tokens,
                    ftue_step = excluded.ftue_step,
                    no_skydive = excluded.no_skydive,
                    maid_strategy = excluded.maid_strategy,
                    daily_bond_gained = excluded.daily_bond_gained,
                    daily_feed_count = excluded.daily_feed_count,
                    daily_arena_bond_gained = excluded.daily_arena_bond_gained,
                    daily_bond_date = excluded.daily_bond_date,
                    last_seen_version = excluded.last_seen_version,
                    updated_at = excluded.updated_at
                """)) {
            ps.setString(1, p.uuid().toString());
            ps.setString(2, p.name());
            ps.setString(3, p.hudStyle());
            ps.setString(4, p.vfxMode());
            ps.setString(5, p.blessing());
            ps.setLong(6, p.blessingExpiresAtMs());
            ps.setInt(7, p.dailyEnergy());
            ps.setString(8, p.lastEnergyDay());
            ps.setInt(9, p.coins());
            ps.setInt(10, p.tokens());
            ps.setInt(11, p.ftueStep());
            ps.setInt(12, p.noSkydive() ? 1 : 0);
            ps.setString(13, p.maidStrategy());
            ps.setInt(14, p.dailyBondGained());
            ps.setInt(15, p.dailyFeedCount());
            ps.setInt(16, p.dailyArenaBondGained());
            ps.setString(17, p.dailyBondDate());
            ps.setString(18, p.lastSeenVersion());
            ps.setLong(19, now);
            ps.executeUpdate();
        }
    }

    private CompanionRecord loadCompanionSync(UUID uuid, String fallbackStrategy, long now) throws SQLException {
        try (PreparedStatement ps = conn.prepareStatement(
                "SELECT maid_name, bond_level, bond_xp, strategy, elo, skin_id, tactics_json, loadout_json, revision "
                        + "FROM companion_state WHERE uuid = ?")) {
            ps.setString(1, uuid.toString());
            try (ResultSet rs = ps.executeQuery()) {
                if (rs.next()) {
                    return new CompanionRecord(
                            uuid,
                            rs.getString("maid_name"),
                            rs.getInt("bond_level"),
                            rs.getInt("bond_xp"),
                            rs.getString("strategy"),
                            rs.getInt("elo"),
                            rs.getString("skin_id"),
                            rs.getString("tactics_json"),
                            rs.getString("loadout_json"),
                            rs.getInt("revision")
                    );
                }
            }
        }
        CompanionRecord fresh = new CompanionRecord(uuid, "纱织", 1, 0, fallbackStrategy, 1000,
                "maid_default", DEFAULT_TACTICS_JSON, "{}", 1);
        upsertCompanionSync(fresh, now);
        return fresh;
    }

    private void upsertCompanionSync(CompanionRecord c, long now) throws SQLException {
        try (PreparedStatement ps = conn.prepareStatement("""
                INSERT INTO companion_state (
                    uuid, maid_name, bond_level, bond_xp, strategy, elo, skin_id, tactics_json, loadout_json, revision, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(uuid) DO UPDATE SET
                    maid_name = excluded.maid_name,
                    bond_level = excluded.bond_level,
                    bond_xp = excluded.bond_xp,
                    strategy = excluded.strategy,
                    elo = excluded.elo,
                    skin_id = excluded.skin_id,
                    tactics_json = excluded.tactics_json,
                    loadout_json = excluded.loadout_json,
                    revision = excluded.revision,
                    updated_at = excluded.updated_at
                """)) {
            ps.setString(1, c.uuid().toString());
            ps.setString(2, c.maidName());
            ps.setInt(3, c.bondLevel());
            ps.setInt(4, c.bondXp());
            ps.setString(5, c.strategy());
            ps.setInt(6, c.elo());
            ps.setString(7, c.skinId());
            ps.setString(8, c.tacticsJson());
            ps.setString(9, c.loadoutJson());
            ps.setInt(10, c.revision());
            ps.setLong(11, now);
            ps.executeUpdate();
        }
    }

    private List<ProfessionRecord> ensureProfessionsSync(UUID uuid) throws SQLException {
        List<ProfessionRecord> loaded = new ArrayList<>();
        Set<String> seen = new HashSet<>();
        try (PreparedStatement ps = conn.prepareStatement(
                "SELECT profession_id, level, exp, unlocked_recipes_json FROM player_professions WHERE uuid = ?")) {
            ps.setString(1, uuid.toString());
            try (ResultSet rs = ps.executeQuery()) {
                while (rs.next()) {
                    String pid = rs.getString("profession_id");
                    seen.add(pid);
                    loaded.add(new ProfessionRecord(pid, rs.getInt("level"), rs.getInt("exp"),
                            rs.getString("unlocked_recipes_json")));
                }
            }
        }
        for (String pid : PROFESSION_IDS) {
            if (!seen.contains(pid)) {
                ProfessionRecord rec = new ProfessionRecord(pid, 1, 0, "[]");
                upsertProfessionSync(uuid, rec);
                loaded.add(rec);
            }
        }
        return loaded;
    }

    private void upsertProfessionSync(UUID uuid, ProfessionRecord pr) throws SQLException {
        try (PreparedStatement ps = conn.prepareStatement("""
                INSERT INTO player_professions (uuid, profession_id, level, exp, unlocked_recipes_json)
                VALUES (?, ?, ?, ?, ?)
                ON CONFLICT(uuid, profession_id) DO UPDATE SET
                    level = excluded.level,
                    exp = excluded.exp,
                    unlocked_recipes_json = excluded.unlocked_recipes_json
                """)) {
            ps.setString(1, uuid.toString());
            ps.setString(2, pr.professionId());
            ps.setInt(3, pr.level());
            ps.setInt(4, pr.exp());
            ps.setString(5, pr.unlockedRecipesJson());
            ps.executeUpdate();
        }
    }

    private List<CommissionEntry> loadCommissionsSync(UUID uuid, String day) throws SQLException {
        List<CommissionEntry> list = new ArrayList<>();
        try (PreparedStatement ps = conn.prepareStatement(
                "SELECT slot, template_id, title, category, target_count, progress, "
                        + "reward_coins, reward_tokens, claimed FROM daily_commissions "
                        + "WHERE uuid = ? AND comm_day = ? ORDER BY slot ASC")) {
            ps.setString(1, uuid.toString());
            ps.setString(2, day);
            try (ResultSet rs = ps.executeQuery()) {
                while (rs.next()) {
                    list.add(new CommissionEntry(
                            rs.getInt("slot"),
                            rs.getString("template_id"),
                            rs.getString("title"),
                            rs.getString("category"),
                            rs.getInt("target_count"),
                            rs.getInt("progress"),
                            rs.getInt("reward_coins"),
                            rs.getInt("reward_tokens"),
                            rs.getInt("claimed") != 0
                    ));
                }
            }
        }
        return list;
    }

    private void insertCommissionsSync(UUID uuid, String day, List<CommissionEntry> entries) throws SQLException {
        try (PreparedStatement ps = conn.prepareStatement("""
                INSERT OR IGNORE INTO daily_commissions (
                    uuid, comm_day, slot, template_id, title, category,
                    target_count, progress, reward_coins, reward_tokens, claimed
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """)) {
            for (CommissionEntry e : entries) {
                ps.setString(1, uuid.toString());
                ps.setString(2, day);
                ps.setInt(3, e.slot());
                ps.setString(4, e.templateId());
                ps.setString(5, e.title());
                ps.setString(6, e.category());
                ps.setInt(7, e.targetCount());
                ps.setInt(8, e.progress());
                ps.setInt(9, e.rewardCoins());
                ps.setInt(10, e.rewardTokens());
                ps.setInt(11, e.claimed() ? 1 : 0);
                ps.addBatch();
            }
            ps.executeBatch();
        }
    }

    private void updateCommissionSync(UUID uuid, String day, CommissionEntry e) throws SQLException {
        try (PreparedStatement ps = conn.prepareStatement(
                "UPDATE daily_commissions SET progress = ?, claimed = ? "
                        + "WHERE uuid = ? AND comm_day = ? AND slot = ?")) {
            ps.setInt(1, e.progress());
            ps.setInt(2, e.claimed() ? 1 : 0);
            ps.setString(3, uuid.toString());
            ps.setString(4, day);
            ps.setInt(5, e.slot());
            ps.executeUpdate();
        }
    }

    private void insertLedgerSync(UUID uuid, int deltaCoins, int deltaTokens,
                                  String reason, String idempotencyKey, long now) throws SQLException {
        try (PreparedStatement ps = conn.prepareStatement(
                "INSERT INTO economy_ledger (uuid, delta_coins, delta_tokens, reason, idempotency_key, created_at) "
                        + "VALUES (?, ?, ?, ?, ?, ?)")) {
            ps.setString(1, uuid.toString());
            ps.setInt(2, deltaCoins);
            ps.setInt(3, deltaTokens);
            ps.setString(4, reason);
            if (idempotencyKey != null && !idempotencyKey.isBlank()) {
                ps.setString(5, idempotencyKey);
            } else {
                ps.setNull(5, java.sql.Types.VARCHAR);
            }
            ps.setLong(6, now);
            ps.executeUpdate();
        }
    }

    // Standalone offline verification test covering 11 tables and legacy v0.6.0 migration
    public static void main(String[] args) throws Exception {
        Class.forName("org.sqlite.JDBC");
        Path tmp = Files.createTempDirectory("hubstore-v070-test");
        try {
            // 1. Test seamless upgrade of a legacy v0.6.0 4-table database
            Path legacyDb = tmp.resolve("legacy-v060.db");
            UUID legUid = UUID.randomUUID();
            try (Connection lc = DriverManager.getConnection("jdbc:sqlite:" + legacyDb.toAbsolutePath());
                 Statement st = lc.createStatement()) {
                st.execute("""
                        CREATE TABLE player_profiles (
                            uuid TEXT PRIMARY KEY, name TEXT NOT NULL, hud_style TEXT NOT NULL,
                            vfx_mode TEXT NOT NULL, blessing TEXT NOT NULL, blessing_expires_at INTEGER NOT NULL,
                            daily_energy INTEGER NOT NULL, last_energy_day TEXT NOT NULL,
                            coins INTEGER NOT NULL, tokens INTEGER NOT NULL, ftue_step INTEGER NOT NULL,
                            no_skydive INTEGER NOT NULL, maid_strategy TEXT NOT NULL, updated_at INTEGER NOT NULL
                        );""");
                st.execute("""
                        CREATE TABLE daily_commissions (
                            uuid TEXT NOT NULL, comm_day TEXT NOT NULL, slot INTEGER NOT NULL,
                            template_id TEXT NOT NULL, title TEXT NOT NULL, category TEXT NOT NULL,
                            target_count INTEGER NOT NULL, progress INTEGER NOT NULL,
                            reward_coins INTEGER NOT NULL, reward_tokens INTEGER NOT NULL, claimed INTEGER NOT NULL,
                            PRIMARY KEY (uuid, comm_day, slot)
                        );""");
                st.execute("""
                        CREATE TABLE economy_ledger (
                            id INTEGER PRIMARY KEY AUTOINCREMENT, uuid TEXT NOT NULL,
                            delta_coins INTEGER NOT NULL, delta_tokens INTEGER NOT NULL,
                            reason TEXT NOT NULL, created_at INTEGER NOT NULL
                        );""");
                st.execute("""
                        CREATE TABLE companion_state (
                            uuid TEXT PRIMARY KEY, maid_name TEXT NOT NULL, bond_level INTEGER NOT NULL,
                            bond_xp INTEGER NOT NULL, strategy TEXT NOT NULL, elo INTEGER NOT NULL, updated_at INTEGER NOT NULL
                        );""");
                st.executeUpdate("INSERT INTO player_profiles VALUES ('" + legUid
                        + "','LegacyTester','CORNER','SERENE','MINE',0,120,'2020-01-01',250,15,2,0,'GUARD_COUNTER',1000);");
                st.executeUpdate("INSERT INTO companion_state VALUES ('" + legUid
                        + "','纱织',3,20,'GUARD_COUNTER',1080,1000);");
            }
            HubStore migratedStore = new HubStore(legacyDb);
            try {
                PlayerProfile mp = migratedStore.loadOrCreate(legUid, "LegacyTester");
                if (mp.coins() != 250 || mp.tokens() != 15 || mp.dailyEnergy() != 240 || mp.ftueStep() != 2) {
                    throw new AssertionError("Legacy migration profile mismatch: " + mp);
                }
                if (migratedStore.getProfessions(legUid).size() != 5) {
                    throw new AssertionError("Expected 5 auto-initialized professions after migration");
                }
            } finally {
                migratedStore.flushAndClose();
            }

            // 2. Test full 12-table operations on fresh database
            Path db = tmp.resolve("cloud-city-v070.db");
            UUID uid = UUID.randomUUID();
            UUID defUid = UUID.randomUUID();
            HubStore store = new HubStore(db);
            try {
                try (Statement st = store.conn.createStatement();
                     ResultSet rs = st.executeQuery(
                             "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%';")) {
                    if (!rs.next() || rs.getInt(1) != 12) {
                        throw new AssertionError("Expected exactly 12 core tables, got " + rs.getInt(1));
                    }
                }

                PlayerProfile created = store.loadOrCreate(uid, "OfflineTester");
                if (created.dailyEnergy() != 120 || created.coins() != 100 || created.ftueStep() != 0) {
                    throw new AssertionError("Unexpected defaults: " + created);
                }
                if (store.getProfessions(uid).size() != 5) throw new AssertionError("Expected 5 professions");

                // Atomic currency idempotency + non-negative check
                if (store.applyCurrencyDeltaAtomic(uid, 50, 5, "atomic_test", "idem-1") != CurrencyTxStatus.SUCCESS) {
                    throw new AssertionError("Expected atomic currency credit success");
                }
                if (store.applyCurrencyDeltaAtomic(uid, 50, 5, "atomic_test", "idem-1") != CurrencyTxStatus.DUPLICATE_IDEMPOTENCY) {
                    throw new AssertionError("Expected idempotency dedupe");
                }
                if (store.applyCurrencyDeltaAtomic(uid, -9999, 0, "overdraft", "idem-2") != CurrencyTxStatus.INSUFFICIENT_FUNDS) {
                    throw new AssertionError("Expected overdraft rejection");
                }
                if (store.getProfile(uid).coins() != 150) throw new AssertionError("Expected 150 coins");

                // Daily feed cap (max 3/day) and bond XP
                for (int i = 0; i < 3; i++) {
                    if (store.recordFeedBond(uid, 20) != FeedBondResult.SUCCESS) {
                        throw new AssertionError("Feed " + i + " should succeed");
                    }
                }
                if (store.recordFeedBond(uid, 20) != FeedBondResult.DAILY_FEED_CAP) {
                    throw new AssertionError("Expected DAILY_FEED_CAP on 4th feed");
                }
                if (store.getCompanion(uid).bondLevel() < 2) {
                    throw new AssertionError("Expected companion bond level up from 60 XP");
                }

                // Optimistic lock on companion strategy
                if (!store.updateCompanionStrategyOptimistic(uid, 1, "FLANK_BURST", "{\"healThreshold\":35}")) {
                    throw new AssertionError("Optimistic update rev 1 should succeed");
                }
                if (store.updateCompanionStrategyOptimistic(uid, 1, "KITE_RANGED", null)) {
                    throw new AssertionError("Stale revision 1 should be rejected");
                }

                // Pending inbox atomic claim & unclaim
                String inboxId = store.enqueueInbox(uid, "TEST", "Overflow Blade", "BLOB_DATA_1", 86_400_000L);
                if (store.countUnclaimedInbox(uid) != 1) throw new AssertionError("Expected 1 inbox entry");
                InboxEntry claimed = store.claimInboxItemAtomic(uid, inboxId);
                if (claimed == null || store.claimInboxItemAtomic(uid, inboxId) != null) {
                    throw new AssertionError("Atomic inbox double-claim guard failed");
                }
                store.unclaimInboxItem(inboxId);
                if (store.countUnclaimedInbox(uid) != 1) throw new AssertionError("Unclaim rollback failed");
                store.claimInboxItemAtomic(uid, inboxId);

                // Profession XP
                ProfessionRecord pr = store.addProfessionExp(uid, "mining", 45);
                if (pr == null || pr.level() != 2 || pr.exp() != 5) {
                    throw new AssertionError("Expected mining Lv.2 exp 5, got " + pr);
                }

                // Arena match, Elo/arena-bond outcome, market atomic transition, codex MAX, MCP token, share code
                store.recordArenaMatch(uid, defUid, "MIRROR", "ATTACKER", 18, "{\"ticks\":120}");
                CompanionRecord afterWin = store.applyArenaOutcome(uid, 16, 15);
                if (afterWin == null || afterWin.elo() != 1016) {
                    throw new AssertionError("Expected companion Elo 1016 after arena win, got " + afterWin);
                }
                store.applyArenaOutcome(uid, 0, 100);
                if (store.getProfile(uid).dailyArenaBondGained() != MAX_DAILY_ARENA_BOND) {
                    throw new AssertionError("Expected dailyArenaBondGained capped at " + MAX_DAILY_ARENA_BOND);
                }
                String lid = store.createMarketListing(uid, "BLOB_MKT", 220, 86_400_000L);
                if (!store.transitionMarketListingAtomic(lid, "ACTIVE", "SOLD")
                        || store.transitionMarketListingAtomic(lid, "ACTIVE", "SOLD")) {
                    throw new AssertionError("Market atomic transition failed");
                }
                store.upsertCodexBest(uid, "fish", "creek_trout", 42.5);
                store.upsertCodexBest(uid, "fish", "creek_trout", 31.0);
                store.issueMcpTokenHash(uid, "sha256_deadbeef", System.currentTimeMillis() + 60_000L);
                if (!uid.equals(store.resolveMcpTokenOwner("sha256_deadbeef"))) {
                    throw new AssertionError("Expected valid MCP token owner");
                }
                if (store.revokeAllMcpTokens(uid) != 1 || store.resolveMcpTokenOwner("sha256_deadbeef") != null) {
                    throw new AssertionError("MCP token revocation failed");
                }
                store.createShareCode(uid, "QD-TEST-0001", "{\"strategy\":\"FLANK_BURST\"}");
                ShareCodeEntry sc = store.resolveShareCode("QD-TEST-0001", true);
                if (sc == null || sc.uses() != 1) throw new AssertionError("Share code uses mismatch");

                store.markVersionSeen(uid, "0.7.0");

                // Atomic gear enhancement + pity + max cap
                EnhanceTxResult insuf = store.enhanceGearAtomic(uid, "t2_greatsword", 5, 9999, 100, 0, 0.5);
                if (insuf.txStatus() != CurrencyTxStatus.INSUFFICIENT_FUNDS || store.getProfile(uid).coins() != 150) {
                    throw new AssertionError("Expected enhancement overdraft rejection: " + insuf);
                }
                EnhanceTxResult miss1 = store.enhanceGearAtomic(uid, "t2_greatsword", 5, 40, 60, 60, 0.99);
                if (miss1.txStatus() != CurrencyTxStatus.SUCCESS || miss1.succeeded()
                        || miss1.nextLevel() != 0 || miss1.nextPity() != 60) {
                    throw new AssertionError("Expected miss1 pity=60: " + miss1);
                }
                EnhanceTxResult miss2 = store.enhanceGearAtomic(uid, "t2_greatsword", 5, 40, 60, 60, 0.99);
                if (miss2.txStatus() != CurrencyTxStatus.SUCCESS || miss2.succeeded()
                        || miss2.nextLevel() != 0 || miss2.nextPity() != 100) {
                    throw new AssertionError("Expected miss2 pity=100: " + miss2);
                }
                EnhanceTxResult guar = store.enhanceGearAtomic(uid, "t2_greatsword", 5, 40, 10, 20, 0.99);
                if (guar.txStatus() != CurrencyTxStatus.SUCCESS || !guar.succeeded()
                        || guar.nextLevel() != 1 || guar.nextPity() != 0) {
                    throw new AssertionError("Expected guaranteed hit at pity 100: " + guar);
                }
                store.grantCurrency(uid, 500, 0, "enhance_test_topup");
                for (int lv = 1; lv < 5; lv++) {
                    EnhanceTxResult up = store.enhanceGearAtomic(uid, "t2_greatsword", 5, 20, 100, 0, 0.0);
                    if (!up.succeeded() || up.nextLevel() != lv + 1) {
                        throw new AssertionError("Expected enhance step to +" + (lv + 1) + ": " + up);
                    }
                }
                int coinsBeforeCap = store.getProfile(uid).coins();
                EnhanceTxResult capped = store.enhanceGearAtomic(uid, "t2_greatsword", 5, 100, 100, 0, 0.0);
                if (capped.txStatus() != CurrencyTxStatus.DUPLICATE_IDEMPOTENCY
                        || store.getProfile(uid).coins() != coinsBeforeCap) {
                    throw new AssertionError("Expected max-level rejection without coin charge: " + capped);
                }

                UUID uid2 = UUID.randomUUID();
                store.loadOrCreate(uid2, "TopRunner");
                store.applyArenaOutcome(uid2, 120, 0);
                store.upsertCodexBest(uid2, "fish", "creek_trout", 88.0);

                store.flushAndClose();

                HubStore reopened = new HubStore(db);
                try {
                    PlayerProfile reloaded = reopened.loadOrCreate(uid, "OfflineTester");
                    if (!"0.7.0".equals(reloaded.lastSeenVersion()) || reloaded.coins() != coinsBeforeCap) {
                        throw new AssertionError("Reopen profile mismatch: " + reloaded);
                    }
                    if (reopened.countUnseenDefenderMatches(defUid) != 1) {
                        throw new AssertionError("Expected 1 unseen arena match");
                    }
                    List<ArenaMatchRecord> recentMatches = reopened.listRecentArenaMatches(uid, 5);
                    if (recentMatches.size() != 1 || !"ATTACKER".equals(recentMatches.get(0).winner())
                            || recentMatches.get(0).eloDelta() != 18) {
                        throw new AssertionError("Expected 1 recorded attacker match: " + recentMatches);
                    }
                    GearEnhanceState enhState = reopened.getGearEnhancement(uid, "t2_greatsword");
                    if (enhState.enhanceLevel() != 5 || enhState.pityPct() != 0) {
                        throw new AssertionError("Expected persisted +5 enhancement: " + enhState);
                    }
                    List<CodexEntry> codex = reopened.getCodexEntries(uid, "fish");
                    if (codex.size() != 1 || codex.get(0).bestValue() != 42.5) {
                        throw new AssertionError("Expected monotonic max codex 42.5, got " + codex);
                    }
                    List<EloRankEntry> topElo = reopened.listTopElo(5);
                    if (topElo.size() < 2 || !uid2.equals(topElo.get(0).uuid())
                            || !"TopRunner".equals(topElo.get(0).playerName())
                            || topElo.get(0).elo() <= topElo.get(1).elo()) {
                        throw new AssertionError("Expected TopRunner #1 in ELO rank: " + topElo);
                    }
                    List<CodexRankEntry> topCodex = reopened.listTopCodex("fish", "creek_trout", 5);
                    if (topCodex.size() != 2 || !uid2.equals(topCodex.get(0).uuid())
                            || !"TopRunner".equals(topCodex.get(0).playerName())
                            || topCodex.get(0).bestValue() != 88.0
                            || !uid.equals(topCodex.get(1).uuid())) {
                        throw new AssertionError("Expected TopRunner #1 in codex rank: " + topCodex);
                    }
                    if (reopened.getCompanion(uid).revision() != 2) {
                        throw new AssertionError("Expected companion revision 2");
                    }
                } finally {
                    reopened.flushAndClose();
                }
            } finally {
                if (!store.closed) store.flushAndClose();
            }
            System.out.println("HUBSTORE_12TABLE_TESTS_PASSED");
        } finally {
            Files.walk(tmp).sorted((a, b) -> b.compareTo(a)).forEach(p -> {
                try {
                    Files.deleteIfExists(p);
                } catch (IOException ignored) {}
            });
        }
    }
}
