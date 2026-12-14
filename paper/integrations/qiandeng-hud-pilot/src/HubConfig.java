package org.qiandengji.hudpilot;

import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import org.bukkit.Bukkit;
import org.bukkit.Location;
import org.bukkit.World;
import org.bukkit.configuration.ConfigurationSection;
import org.bukkit.configuration.file.FileConfiguration;
import org.bukkit.plugin.java.JavaPlugin;

/**
 * Externalized, hot-reloadable configuration manager for Cloud City worlds,
 * spawns, arena bounds, interactive landmarks, resource pack HTTP server,
 * and MCP pairing settings. Supports saving in-map coordinate adjustments.
 */
public final class HubConfig {
    public static final Set<String> VALID_SPAWN_KEYS = Set.of("south-bridge", "plaza");
    public static final String DUMMY_ARM0_KEY = "dummy_arm0";
    public static final String DUMMY_ARM100_KEY = "dummy_arm100";

    public record PointSpec(double x, double y, double z, float yaw, float pitch) {
        public Location toLocation(World world) {
            return new Location(world, x, y, z, yaw, pitch);
        }
    }

    public record BoundsSpec(int minX, int maxX, int minY, int maxY, int minZ, int maxZ) {
        public boolean contains(Location loc) {
            if (loc == null) return false;
            int bx = loc.getBlockX();
            int by = loc.getBlockY();
            int bz = loc.getBlockZ();
            return bx >= minX && bx <= maxX
                    && by >= minY && by <= maxY
                    && bz >= minZ && bz <= maxZ;
        }
    }

    public record LandmarkSpec(
            String id,
            boolean enabled,
            String kind,
            String appearance,
            String title,
            String subtitle,
            float scale,
            PointSpec point
    ) {}

    private final JavaPlugin plugin;

    private volatile String serverVersion = "0.8.0";
    private volatile String serverPhase = "M1";
    private volatile List<String> changelog = List.of();
    private volatile String hubWorldName = "qiandeng-stage1";
    private volatile String wildWorldName = "";
    private volatile boolean manageGamerules = true;
    private volatile PointSpec southBridgeSpawn = new PointSpec(0.5, 97.0, 104.5, 180f, 0f);
    private volatile PointSpec plazaSpawn = new PointSpec(0.5, 97.0, 10.5, 180f, 0f);
    private volatile double skydiveTriggerY = 20.0;
    private volatile String skydiveMode = "HUB_RETURN";
    private volatile PointSpec wildDropPoint = new PointSpec(0.5, 128.0, 0.5, 0f, 0f);
    private volatile BoundsSpec arenaBounds = new BoundsSpec(40, 60, 95, 115, -6, 14);
    private volatile PointSpec dummyArm0 = new PointSpec(50.5, 97.0, 2.0, 90f, 0f);
    private volatile PointSpec dummyArm100 = new PointSpec(50.5, 97.0, 7.0, 90f, 0f);
    private volatile Map<String, LandmarkSpec> landmarks = Map.of();
    private volatile boolean resourcePackAutoPush = true;
    private volatile String resourcePackBindHost = "127.0.0.1";
    private volatile int resourcePackPort = 25974;
    private volatile String resourcePackPublicUrl = "";
    private volatile int mcpPairCodeTtlSeconds = 300;
    private volatile int mcpTokenTtlDays = 30;
    private volatile boolean mcpEnabled = true;
    private volatile String mcpBindHost = "127.0.0.1";
    private volatile int mcpPort = 25975;
    private volatile String mcpPublicUrl = "";
    private volatile boolean warnedFallbackWorld = false;

    public HubConfig(JavaPlugin plugin) {
        this.plugin = plugin;
        plugin.saveDefaultConfig();
        reload();
    }

    public synchronized void reload() {
        plugin.reloadConfig();
        FileConfiguration cfg = plugin.getConfig();

        serverVersion = cfg.getString("server.version", plugin.getDescription().getVersion());
        serverPhase = cfg.getString("server.phase", "M1");
        List<String> notes = cfg.getStringList("server.changelog");
        changelog = notes.isEmpty() ? List.of() : List.copyOf(notes);

        hubWorldName = cfg.getString("worlds.hub", "qiandeng-stage1");
        wildWorldName = cfg.getString("worlds.wild", "");
        manageGamerules = cfg.getBoolean("worlds.manage-gamerules", true);
        warnedFallbackWorld = false;

        southBridgeSpawn = readPoint(cfg, "spawns.south-bridge", 0.5, 97.0, 104.5, 180f, 0f);
        plazaSpawn = readPoint(cfg, "spawns.plaza", 0.5, 97.0, 10.5, 180f, 0f);

        skydiveTriggerY = cfg.getDouble("skydive.trigger-y", 20.0);
        skydiveMode = cfg.getString("skydive.mode", "HUB_RETURN").toUpperCase(Locale.ROOT);
        wildDropPoint = readPoint(cfg, "skydive.wild-drop", 0.5, 128.0, 0.5, 0f, 0f);

        arenaBounds = new BoundsSpec(
                cfg.getInt("arena.bounds.min-x", 40),
                cfg.getInt("arena.bounds.max-x", 60),
                cfg.getInt("arena.bounds.min-y", 95),
                cfg.getInt("arena.bounds.max-y", 115),
                cfg.getInt("arena.bounds.min-z", -6),
                cfg.getInt("arena.bounds.max-z", 14)
        );
        dummyArm0 = readPoint(cfg, "arena.dummy-arm0", 50.5, 97.0, 2.0, 90f, 0f);
        dummyArm100 = readPoint(cfg, "arena.dummy-arm100", 50.5, 97.0, 7.0, 90f, 0f);

        Map<String, LandmarkSpec> parsedLandmarks = new LinkedHashMap<>();
        ConfigurationSection lmSection = cfg.getConfigurationSection("landmarks");
        if (lmSection != null) {
            for (String key : lmSection.getKeys(false)) {
                ConfigurationSection sub = lmSection.getConfigurationSection(key);
                if (sub == null) continue;
                PointSpec pt = readPoint(sub, 0.0, 97.0, 0.0, 0f, 0f);
                parsedLandmarks.put(key, new LandmarkSpec(
                        key,
                        sub.getBoolean("enabled", true),
                        sub.getString("kind", "PEDESTAL").toUpperCase(Locale.ROOT),
                        sub.getString("appearance", "AMETHYST_CLUSTER").toUpperCase(Locale.ROOT),
                        sub.getString("title", "§b" + key),
                        sub.getString("subtitle", ""),
                        (float) sub.getDouble("scale", 0.7),
                        pt
                ));
            }
        }
        landmarks = Collections.unmodifiableMap(parsedLandmarks);

        resourcePackAutoPush = cfg.getBoolean("resource-pack.auto-push", true);
        resourcePackBindHost = cfg.getString("resource-pack.bind-host", "127.0.0.1");
        resourcePackPort = cfg.getInt("resource-pack.port", 25974);
        resourcePackPublicUrl = cfg.getString("resource-pack.public-url", "");

        mcpEnabled = cfg.getBoolean("mcp.enabled", true);
        mcpBindHost = cfg.getString("mcp.bind-host", "127.0.0.1");
        mcpPort = cfg.getInt("mcp.port", 25975);
        mcpPublicUrl = cfg.getString("mcp.public-url", "");
        mcpPairCodeTtlSeconds = Math.max(30, cfg.getInt("mcp.pair-code-ttl-seconds", 300));
        mcpTokenTtlDays = Math.max(1, cfg.getInt("mcp.token-ttl-days", 30));
    }

    public World resolveHubWorld() {
        World configured = (hubWorldName != null && !hubWorldName.isBlank())
                ? Bukkit.getWorld(hubWorldName)
                : null;
        if (configured != null) {
            return configured;
        }
        List<World> all = Bukkit.getWorlds();
        if (all.isEmpty()) return null;
        World fallback = all.get(0);
        if (!warnedFallbackWorld) {
            warnedFallbackWorld = true;
            plugin.getLogger().warning("Configured worlds.hub='" + hubWorldName
                    + "' not found; falling back to default world '" + fallback.getName() + "'");
        }
        return fallback;
    }

    public World resolveWildWorld() {
        if (wildWorldName == null || wildWorldName.isBlank()) return null;
        return Bukkit.getWorld(wildWorldName);
    }

    public boolean isHubWorld(World world) {
        World hub = resolveHubWorld();
        return world != null && hub != null && hub.getUID().equals(world.getUID());
    }

    public boolean isInsideArena(Location loc) {
        if (loc == null || !isHubWorld(loc.getWorld())) return false;
        return arenaBounds.contains(loc);
    }

    public synchronized boolean saveLandmarkPoint(String id, Location loc) {
        if (id == null || loc == null) return false;
        String basePath;
        if (DUMMY_ARM0_KEY.equalsIgnoreCase(id)) {
            basePath = "arena.dummy-arm0";
        } else if (DUMMY_ARM100_KEY.equalsIgnoreCase(id)) {
            basePath = "arena.dummy-arm100";
        } else if (landmarks.containsKey(id)) {
            basePath = "landmarks." + id;
        } else {
            return false;
        }
        writePoint(plugin.getConfig(), basePath, loc);
        plugin.saveConfig();
        reload();
        return true;
    }

    public synchronized boolean saveSpawnPoint(String spawnKey, Location loc) {
        if (spawnKey == null || loc == null) return false;
        String norm = spawnKey.toLowerCase(Locale.ROOT);
        if (!VALID_SPAWN_KEYS.contains(norm)) return false;
        writePoint(plugin.getConfig(), "spawns." + norm, loc);
        plugin.saveConfig();
        reload();
        return true;
    }

    private static PointSpec readPoint(FileConfiguration cfg, String path,
                                       double dx, double dy, double dz, float dyaw, float dpitch) {
        ConfigurationSection sec = cfg.getConfigurationSection(path);
        return readPoint(sec, dx, dy, dz, dyaw, dpitch);
    }

    private static PointSpec readPoint(ConfigurationSection sec,
                                       double dx, double dy, double dz, float dyaw, float dpitch) {
        if (sec == null) return new PointSpec(dx, dy, dz, dyaw, dpitch);
        return new PointSpec(
                sec.getDouble("x", dx),
                sec.getDouble("y", dy),
                sec.getDouble("z", dz),
                (float) sec.getDouble("yaw", dyaw),
                (float) sec.getDouble("pitch", dpitch)
        );
    }

    private static void writePoint(FileConfiguration cfg, String path, Location loc) {
        cfg.set(path + ".x", round2(loc.getX()));
        cfg.set(path + ".y", round2(loc.getY()));
        cfg.set(path + ".z", round2(loc.getZ()));
        cfg.set(path + ".yaw", round1(loc.getYaw()));
        cfg.set(path + ".pitch", round1(loc.getPitch()));
    }

    private static double round2(double v) {
        return Math.round(v * 100.0) / 100.0;
    }

    private static double round1(double v) {
        return Math.round(v * 10.0) / 10.0;
    }

    public String serverVersion() { return serverVersion; }
    public String serverPhase() { return serverPhase; }
    public List<String> changelog() { return changelog; }
    public String hubWorldName() { return hubWorldName; }
    public String wildWorldName() { return wildWorldName; }
    public boolean manageGamerules() { return manageGamerules; }
    public PointSpec southBridgeSpawn() { return southBridgeSpawn; }
    public PointSpec plazaSpawn() { return plazaSpawn; }
    public double skydiveTriggerY() { return skydiveTriggerY; }
    public String skydiveMode() { return skydiveMode; }
    public PointSpec wildDropPoint() { return wildDropPoint; }
    public BoundsSpec arenaBounds() { return arenaBounds; }
    public PointSpec dummyArm0() { return dummyArm0; }
    public PointSpec dummyArm100() { return dummyArm100; }
    public Map<String, LandmarkSpec> landmarks() { return landmarks; }
    public LandmarkSpec landmark(String id) { return landmarks.get(id); }
    public boolean resourcePackAutoPush() { return resourcePackAutoPush; }
    public String resourcePackBindHost() { return resourcePackBindHost; }
    public int resourcePackPort() { return resourcePackPort; }
    public String resourcePackPublicUrl() { return resourcePackPublicUrl; }
    public int mcpPairCodeTtlSeconds() { return mcpPairCodeTtlSeconds; }
    public int mcpTokenTtlDays() { return mcpTokenTtlDays; }
    public boolean mcpEnabled() { return mcpEnabled; }
    public String mcpBindHost() { return mcpBindHost; }
    public int mcpPort() { return mcpPort; }
    public String mcpPublicUrl() { return mcpPublicUrl; }
}
