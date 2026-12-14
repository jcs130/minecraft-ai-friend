package org.qiandengji.hudpilot;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.Locale;
import java.util.Map;
import org.bukkit.configuration.ConfigurationSection;
import org.bukkit.configuration.file.YamlConfiguration;
import org.bukkit.plugin.java.JavaPlugin;

/**
 * Data-driven immutable catalog loaded from content.yml (18 materials,
 * 16 weapons, 12 armor sets, 8 tactical runes, 8 consumables, 5 enhance
 * tiers, and 16 guild commission templates). Supports both Paper runtime
 * hot-reload and standalone file loading for offline tests.
 */
public final class ContentRegistry {
    public record MaterialSpec(String id, String name, String bukkitMaterial, int npcPriceCoins, String source) {}

    public record WeaponSpec(
            String id, int tier, String archetype, String name,
            int atk, int sp, int hp, int crit, int spd,
            int repairCoins, String traitId, String traitName,
            int recipeCoins, Map<String, Integer> recipe
    ) {}

    public record ArmorSetSpec(
            String id, int tier, String family, String name,
            int hp, int arm, int sp, int crit, int spd,
            int repairCoins, String traitName,
            int recipeCoins, Map<String, Integer> recipe
    ) {}

    public record RuneSpec(
            String id, String name, String summary,
            int reforgeCoins, int reforgeDust,
            int recipeCoins, Map<String, Integer> recipe
    ) {}

    public record ConsumableSpec(
            String id, String category, String name, String bukkitMaterial,
            int bondGain, String summary, int recipeCoins, Map<String, Integer> recipe
    ) {}

    public record EnhanceLevelSpec(
            int level, int successPct, int pityGainPct, int statBonusPct,
            int coins, int dust, String materialId, int materialQty
    ) {}

    public record CommissionSpec(
            String id, String pool, String title, String category,
            int targetCount, int rewardCoins, int rewardTokens, boolean m1Hub
    ) {}

    private final JavaPlugin plugin;
    private final Path filePath;

    private volatile String schemaVersion = "1.1";
    private volatile Map<String, MaterialSpec> materials = Map.of();
    private volatile Map<String, WeaponSpec> weapons = Map.of();
    private volatile Map<String, ArmorSetSpec> armors = Map.of();
    private volatile Map<String, RuneSpec> runes = Map.of();
    private volatile Map<String, ConsumableSpec> consumables = Map.of();
    private volatile Map<Integer, EnhanceLevelSpec> enhanceLevels = Map.of();
    private volatile Map<String, CommissionSpec> commissions = Map.of();

    public ContentRegistry(JavaPlugin plugin) {
        this.plugin = plugin;
        this.filePath = plugin.getDataFolder().toPath().resolve("content.yml");
        if (!Files.exists(this.filePath)) {
            plugin.saveResource("content.yml", false);
        }
        reload();
    }

    private ContentRegistry(Path externalPath) {
        this.plugin = null;
        this.filePath = externalPath;
        reload();
    }

    public static ContentRegistry loadFromFile(Path yamlPath) {
        return new ContentRegistry(yamlPath);
    }

    public synchronized void reload() {
        YamlConfiguration cfg = YamlConfiguration.loadConfiguration(filePath.toFile());
        schemaVersion = cfg.getString("schema-version", "1.1");

        Map<String, MaterialSpec> matMap = new LinkedHashMap<>();
        ConfigurationSection matSec = cfg.getConfigurationSection("materials");
        if (matSec != null) {
            for (String id : matSec.getKeys(false)) {
                ConfigurationSection s = matSec.getConfigurationSection(id);
                if (s == null) continue;
                matMap.put(id, new MaterialSpec(
                        id,
                        s.getString("name", id),
                        s.getString("bukkit-material", "PAPER").toUpperCase(Locale.ROOT),
                        s.getInt("npc-price-coins", 0),
                        s.getString("source", "")
                ));
            }
        }
        materials = Collections.unmodifiableMap(matMap);

        Map<String, WeaponSpec> weapMap = new LinkedHashMap<>();
        ConfigurationSection wSec = cfg.getConfigurationSection("weapons");
        if (wSec != null) {
            for (String id : wSec.getKeys(false)) {
                ConfigurationSection s = wSec.getConfigurationSection(id);
                if (s == null) continue;
                weapMap.put(id, new WeaponSpec(
                        id,
                        s.getInt("tier", 1),
                        s.getString("archetype", "GREATSWORD").toUpperCase(Locale.ROOT),
                        s.getString("name", id),
                        s.getInt("atk", 0),
                        s.getInt("sp", 0),
                        s.getInt("hp", 0),
                        s.getInt("crit", 0),
                        s.getInt("spd", 0),
                        s.getInt("repair-coins", 15),
                        s.getString("trait-id", "none"),
                        s.getString("trait-name", "无"),
                        s.getInt("recipe-coins", 40),
                        readRecipe(s.getConfigurationSection("recipe"))
                ));
            }
        }
        weapons = Collections.unmodifiableMap(weapMap);

        Map<String, ArmorSetSpec> armMap = new LinkedHashMap<>();
        ConfigurationSection aSec = cfg.getConfigurationSection("armors");
        if (aSec != null) {
            for (String id : aSec.getKeys(false)) {
                ConfigurationSection s = aSec.getConfigurationSection(id);
                if (s == null) continue;
                armMap.put(id, new ArmorSetSpec(
                        id,
                        s.getInt("tier", 1),
                        s.getString("family", "bulwark").toLowerCase(Locale.ROOT),
                        s.getString("name", id),
                        s.getInt("hp", 0),
                        s.getInt("arm", 0),
                        s.getInt("sp", 0),
                        s.getInt("crit", 0),
                        s.getInt("spd", 0),
                        s.getInt("repair-coins", 15),
                        s.getString("trait-name", "无"),
                        s.getInt("recipe-coins", 80),
                        readRecipe(s.getConfigurationSection("recipe"))
                ));
            }
        }
        armors = Collections.unmodifiableMap(armMap);

        Map<String, RuneSpec> runeMap = new LinkedHashMap<>();
        ConfigurationSection rSec = cfg.getConfigurationSection("runes");
        if (rSec != null) {
            for (String id : rSec.getKeys(false)) {
                ConfigurationSection s = rSec.getConfigurationSection(id);
                if (s == null) continue;
                runeMap.put(id, new RuneSpec(
                        id,
                        s.getString("name", id),
                        s.getString("summary", ""),
                        s.getInt("reforge-coins", 60),
                        s.getInt("reforge-dust", 1),
                        s.getInt("recipe-coins", 90),
                        readRecipe(s.getConfigurationSection("recipe"))
                ));
            }
        }
        runes = Collections.unmodifiableMap(runeMap);

        Map<String, ConsumableSpec> consMap = new LinkedHashMap<>();
        ConfigurationSection cSec = cfg.getConfigurationSection("consumables");
        if (cSec != null) {
            for (String id : cSec.getKeys(false)) {
                ConfigurationSection s = cSec.getConfigurationSection(id);
                if (s == null) continue;
                consMap.put(id, new ConsumableSpec(
                        id,
                        s.getString("category", "tea_bakery"),
                        s.getString("name", id),
                        s.getString("bukkit-material", "POTION").toUpperCase(Locale.ROOT),
                        s.getInt("bond-gain", 0),
                        s.getString("summary", ""),
                        s.getInt("recipe-coins", 10),
                        readRecipe(s.getConfigurationSection("recipe"))
                ));
            }
        }
        consumables = Collections.unmodifiableMap(consMap);

        Map<Integer, EnhanceLevelSpec> enhMap = new LinkedHashMap<>();
        ConfigurationSection eSec = cfg.getConfigurationSection("enhance");
        if (eSec != null) {
            for (String key : eSec.getKeys(false)) {
                ConfigurationSection s = eSec.getConfigurationSection(key);
                if (s == null) continue;
                int lvl = Integer.parseInt(key);
                enhMap.put(lvl, new EnhanceLevelSpec(
                        lvl,
                        s.getInt("success-pct", 100),
                        s.getInt("pity-gain-pct", 0),
                        s.getInt("stat-bonus-pct", lvl * 6),
                        s.getInt("coins", 40),
                        s.getInt("dust", 0),
                        s.getString("material-id", "mat_star_iron"),
                        s.getInt("material-qty", 2)
                ));
            }
        }
        enhanceLevels = Collections.unmodifiableMap(enhMap);

        Map<String, CommissionSpec> commMap = new LinkedHashMap<>();
        ConfigurationSection cmSec = cfg.getConfigurationSection("commissions");
        if (cmSec != null) {
            for (String id : cmSec.getKeys(false)) {
                ConfigurationSection s = cmSec.getConfigurationSection(id);
                if (s == null) continue;
                commMap.put(id, new CommissionSpec(
                        id,
                        s.getString("pool", "arena"),
                        s.getString("title", id),
                        s.getString("category", "斗技"),
                        s.getInt("target-count", 1),
                        s.getInt("reward-coins", 160),
                        s.getInt("reward-tokens", 20),
                        s.getBoolean("m1-hub", false)
                ));
            }
        }
        commissions = Collections.unmodifiableMap(commMap);
    }

    private static Map<String, Integer> readRecipe(ConfigurationSection sec) {
        if (sec == null) return Map.of();
        Map<String, Integer> map = new LinkedHashMap<>();
        for (String key : sec.getKeys(false)) {
            int qty = sec.getInt(key, 0);
            if (qty > 0) map.put(key, qty);
        }
        return Collections.unmodifiableMap(map);
    }

    public String summaryCounts() {
        return String.format(Locale.ROOT,
                "schema=%s weapons=%d armors=%d runes=%d consumables=%d materials=%d enhance=%d commissions=%d",
                schemaVersion, weapons.size(), armors.size(), runes.size(),
                consumables.size(), materials.size(), enhanceLevels.size(), commissions.size());
    }

    public String schemaVersion() { return schemaVersion; }
    public Map<String, MaterialSpec> materials() { return materials; }
    public MaterialSpec material(String id) { return materials.get(id); }
    public Map<String, WeaponSpec> weapons() { return weapons; }
    public WeaponSpec weapon(String id) { return weapons.get(id); }
    public Map<String, ArmorSetSpec> armors() { return armors; }
    public ArmorSetSpec armor(String id) { return armors.get(id); }
    public Map<String, RuneSpec> runes() { return runes; }
    public RuneSpec rune(String id) { return runes.get(id); }
    public Map<String, ConsumableSpec> consumables() { return consumables; }
    public ConsumableSpec consumable(String id) { return consumables.get(id); }
    public Map<Integer, EnhanceLevelSpec> enhanceLevels() { return enhanceLevels; }
    public EnhanceLevelSpec enhanceLevel(int level) { return enhanceLevels.get(level); }
    public Map<String, CommissionSpec> commissions() { return commissions; }
    public CommissionSpec commission(String id) { return commissions.get(id); }
}
