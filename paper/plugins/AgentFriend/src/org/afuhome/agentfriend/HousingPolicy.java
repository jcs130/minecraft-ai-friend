package org.afuhome.agentfriend;

import com.google.gson.JsonArray;
import com.google.gson.JsonNull;
import com.google.gson.JsonObject;
import com.sk89q.worldedit.bukkit.BukkitAdapter;
import com.sk89q.worldedit.math.BlockVector3;
import com.sk89q.worldguard.WorldGuard;
import com.sk89q.worldguard.protection.managers.RegionManager;
import com.sk89q.worldguard.protection.regions.ProtectedRegion;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import org.bukkit.Location;
import org.bukkit.World;
import org.bukkit.command.CommandSender;
import org.bukkit.configuration.ConfigurationSection;
import org.bukkit.configuration.file.YamlConfiguration;
import org.bukkit.entity.Player;

/** Owner-bound residential scope, enforced ahead of the wilderness build bypass. */
final class HousingPolicy {
    private static final String HOMESTEAD_DISTRICT = "qd_homestead_district";
    private static final String HOMESTEAD_ROAD = "homestead_avenue";
    private static final String STATUS_COMMAND = "/mycli housing status";
    private static final Set<String> EDITS = Set.of("place", "break", "bucket", "damage", "harvest", "fertilize");

    private record Assignment(String plotId, String regionId, Long validUntil, Site site) { }
    private record Residence(String status, Assignment assignment, LandManager.Land land) { }
    record Site(int groundBlockY, BlockVector3 entrance) {
        boolean fits(BlockVector3 min, BlockVector3 max) {
            long xOutside = Math.max(0L, Math.max((long) min.x() - entrance.x(), (long) entrance.x() - max.x()));
            long zOutside = Math.max(0L, Math.max((long) min.z() - entrance.z(), (long) entrance.z() - max.z()));
            return groundBlockY >= min.y() && groundBlockY < max.y()
                    && entrance.y() > min.y() && entrance.y() <= max.y()
                    && xOutside + zOutside <= 1;
        }

        void addTo(JsonObject payload, BlockVector3 min, BlockVector3 max) {
            if (!fits(min, max)) return;
            payload.addProperty("groundBlockY", groundBlockY);
            payload.addProperty("standingY", groundBlockY + 1);
            JsonObject access = new JsonObject();
            access.add("position", coordinates(entrance));
            access.addProperty("insideBounds", entrance.containedWithin(min, max));
            payload.add("entrance", access);
        }
    }

    private final AgentFriendPlugin plugin;
    private final Path file;
    private Map<UUID, Assignment> assignments = Map.of();
    private Set<String> residentialPlots = Set.of();

    HousingPolicy(AgentFriendPlugin plugin) {
        this.plugin = plugin;
        file = plugin.getDataFolder().toPath().resolve("housing.yml");
        if (!Files.notExists(file)) reload(null);
    }

    boolean reload(CommandSender sender) {
        try {
            if (Files.notExists(file)) throw new IOException("housing.yml missing");
            if (Files.size(file) > 65_536) throw new IOException("housing.yml exceeds 64 KiB");
            YamlConfiguration yaml = new YamlConfiguration();
            yaml.load(file.toFile());
            ConfigurationSection entries = yaml.getConfigurationSection("assignments");
            if (yaml.getInt("schema-version", -1) != 1 || entries == null || entries.getKeys(false).size() > 128
                    || !yaml.getKeys(false).equals(Set.of("schema-version", "assignments")))
                throw new IllegalArgumentException("expected schema-version and assignments");
            Map<UUID, Assignment> proposed = new HashMap<>();
            Set<String> plots = new HashSet<>();
            for (String id : entries.getKeys(false)) {
                UUID owner = UUID.fromString(id);
                if (!owner.toString().equals(id) || owner.equals(new UUID(0, 0)))
                    throw new IllegalArgumentException("assignment key must be a canonical nonzero UUID");
                ConfigurationSection row = entries.getConfigurationSection(id);
                if (row == null || !Set.of("plot-id", "region-id", "valid-until", "site").containsAll(row.getKeys(false)))
                    throw new IllegalArgumentException("expected plot-id, region-id, valid-until and/or site");
                String plot = row.getString("plot-id", "");
                String region = row.getString("region-id", "");
                Long until = expiry(row.get("valid-until"));
                Site site = null;
                if (row.getKeys(false).stream().anyMatch(key -> !key.equals("site"))) {
                    if (!plot.matches("[a-z0-9][a-z0-9_-]{0,39}") || !plots.add(plot)
                            || !region.isEmpty() && !region.matches("qd_homestead_0[1-6]"))
                        throw new IllegalArgumentException("invalid or duplicate plot for " + id);
                    LandManager.Land land = resolve(owner, new Assignment(plot, region, until, null));
                    if (land == null)
                        throw new IllegalArgumentException("plot ownership or registered homestead bounds do not match " + id);
                    if (row.contains("site")) {
                        site = parseSite(row.get("site"), land.min(), land.max());
                        if (site == null) plugin.getLogger().warning("Ignored invalid housing site guidance for plot " + plot);
                    }
                } else if (row.contains("site")) {
                    plugin.getLogger().warning("Ignored housing site guidance without a plot assignment");
                }
                proposed.put(owner, new Assignment(plot, region, until, site));
            }
            assignments = Map.copyOf(proposed);
            residentialPlots = Set.copyOf(plots);
            if (sender != null) sender.sendMessage("MC_HOUSING_ADMIN {\"schemaVersion\":1,\"status\":\"loaded\",\"managedCount\":" + assignments.size() + "}");
            return true;
        } catch (Exception invalid) {
            plugin.getLogger().warning("Housing config rejected; prior assignments retained: " + invalid.getMessage());
            if (sender != null) sender.sendMessage("MC_HOUSING_ADMIN {\"schemaVersion\":1,\"status\":\"denied\",\"reason\":\"invalid_assignment\"}");
            return false;
        }
    }

    private static Long expiry(Object raw) {
        if (raw == null) return null;
        if (!(raw instanceof Integer || raw instanceof Long) || ((Number) raw).longValue() <= 0)
            throw new IllegalArgumentException("valid-until must be positive epoch milliseconds");
        return ((Number) raw).longValue();
    }

    static Site parseSite(Object raw, BlockVector3 min, BlockVector3 max) {
        if (!(raw instanceof ConfigurationSection section)
                || !section.getKeys(false).equals(Set.of("ground-block-y", "entrance"))
                || !(section.get("ground-block-y") instanceof Integer groundY)
                || !(section.get("entrance") instanceof List<?> values) || values.size() != 3
                || !(values.get(0) instanceof Integer x) || !(values.get(1) instanceof Integer y)
                || !(values.get(2) instanceof Integer z)) return null;
        Site site = new Site(groundY, BlockVector3.at(x, y, z));
        return site.fits(min, max) ? site : null;
    }

    private LandManager.Land resolve(UUID owner, Assignment assignment) {
        if (assignment.plotId().isEmpty()) return null;
        LandManager.Land land = plugin.lands().definition(assignment.plotId());
        if (land == null || !owner.equals(land.owner()) || land.guild() || land.publicFacility()
                || !land.projectTask().isEmpty() || HOMESTEAD_ROAD.equals(land.id())) return null;
        RegionManager manager = regions(land.world());
        if (manager == null) return null;
        ProtectedRegion district = manager.getRegion(HOMESTEAD_DISTRICT);
        if (district != null && assignment.regionId().isEmpty()
                && overlaps(land.min(), land.max(), district.getMinimumPoint(), district.getMaximumPoint())) return null;
        if (!assignment.regionId().isEmpty()) {
            ProtectedRegion original = manager.getRegion(assignment.regionId());
            if (original == null || !land.min().equals(original.getMinimumPoint())
                    || !land.max().equals(original.getMaximumPoint())) return null;
        }
        return land;
    }

    private Residence residence(UUID owner) {
        Assignment assignment = assignments.get(owner);
        if (assignment == null) return new Residence("unmanaged", null, null);
        LandManager.Land land = resolve(owner, assignment);
        if (land == null) return new Residence("unassigned", assignment, null);
        if (assignment.validUntil() != null && assignment.validUntil() <= System.currentTimeMillis())
            return new Residence("expired", assignment, land);
        return new Residence("assigned", assignment, land);
    }

    HouseEvidence.Plot examPlot(UUID owner) {
        Residence r=residence(owner);
        if(!"assigned".equals(r.status()))return null;
        LandManager.Land land=r.land();
        return new HouseEvidence.Plot(land.world().getUID(),land.min().x(),land.min().y(),land.min().z(),
                land.max().x(),land.max().y(),land.max().z());
    }

    void command(Player player, String[] args) {
        if (args.length > 3 || args.length >= 2 && !args[1].equalsIgnoreCase("status")
                || args.length == 3 && !args[2].equals("--json")) {
            player.sendMessage("§e用法：" + STATUS_COMMAND + " [--json]");
            return;
        }
        Residence result = residence(player.getUniqueId());
        JsonObject payload = new JsonObject();
        payload.addProperty("schemaVersion", 1);
        payload.addProperty("status", result.status());
        payload.addProperty("ownerUuid", player.getUniqueId().toString());
        payload.addProperty("purpose", "residence");
        payload.addProperty("sowVersion", PublicFarm.VERSION);
        payload.addProperty("boundsInclusive", true);
        // This describes only the housing gate, never a grant to modify blocks.
        // A block may also be subject to region, project, event and item checks.
        boolean managed = assignments.containsKey(player.getUniqueId());
        payload.addProperty("placementScope", managed
                ? "assigned_plot_or_active_project_or_editable_dungeon" : "not_housing_managed");
        if (managed) {
            payload.addProperty("placementAcrossWorlds", true);
            payload.addProperty("tillTarget", "soil");
            payload.addProperty("sowTarget", "above_soil");
            payload.addProperty("checkCommand", "/mycli protect place <x> <y> <z> --verbose --json");
        }
        LandManager.Land land = result.land();
        if (land == null) {
            for (String key : List.of("worldKey", "plotId", "min", "max")) payload.add(key, JsonNull.INSTANCE);
        } else {
            payload.addProperty("worldKey", land.world().getKey().toString());
            payload.addProperty("plotId", land.id());
            payload.add("min", coordinates(land.min()));
            payload.add("max", coordinates(land.max()));
            Site site = result.assignment().site();
            if (site != null && result.status().equals("assigned")) site.addTo(payload, land.min(), land.max());
        }
        Long until = result.assignment() == null ? null : result.assignment().validUntil();
        if (until == null) payload.add("validUntil", JsonNull.INSTANCE);
        else payload.addProperty("validUntil", until);
        player.sendMessage("MC_HOUSING " + payload);
    }

    String denial(Player player, String action, Location at) {
        return denial(player, action, at, false);
    }

    String denial(Player player, String action, Location at, boolean publicReplant) {
        if (!EDITS.contains(action)) return null;
        UUID actor = player.getUniqueId();
        boolean managed = assignments.containsKey(actor);
        if (road(at) && !plugin.trustedBlockEditor(player)) return "housing_public_road";
        if (!managed && residentialPlots.isEmpty()) return null;
        LandManager.Land target = plugin.lands().landAt(at);
        if (target != null && (managed || residentialPlots.contains(target.id()))
                && !actor.equals(target.owner()) && !target.members().contains(actor)) return "housing_land_permission_denied";

        if (!managed || !action.equals("place") && !action.equals("bucket")) return null;
        Residence residence = residence(actor);
        LandManager.Land land = residence.land();
        if ("assigned".equals(residence.status()) && contains(land, at)) return null;
        if ("assigned".equals(residence.status()) && action.equals("place") && publicReplant) return null;
        if (plugin.taskMarket() != null && plugin.taskMarket().authorizedProjectBuild(player, at)) return null;
        if (plugin.dungeonParticipant(player) && plugin.editableDungeon(player, at)) return null;
        return switch (residence.status()) {
            case "assigned" -> "housing_outside_assigned_plot";
            case "expired" -> "housing_assignment_expired";
            default -> "housing_plot_unassigned";
        };
    }

    boolean enforce(Player player, String action, Location at) {
        return enforce(player, action, at, false);
    }

    boolean enforce(Player player, String action, Location at, boolean publicReplant) {
        String reason = denial(player, action, at, publicReplant);
        if (reason == null) return false;
        plugin.protectionAdvisor().denied(player, action, at, reason);
        return true;
    }

    private boolean road(Location at) {
        if (!at.getWorld().getName().equals("world")) return false;
        LandManager.Land avenue = plugin.lands().definition(HOMESTEAD_ROAD);
        if (avenue != null && contains(avenue, at)) return true;
        RegionManager manager = regions(at.getWorld());
        if (manager == null) return false;
        ProtectedRegion district = manager.getRegion(HOMESTEAD_DISTRICT);
        if (district == null || !district.contains(point(at))) return false;
        for (int lot = 1; lot <= 6; lot++) {
            ProtectedRegion parcel = manager.getRegion("qd_homestead_0" + lot);
            if (parcel != null && parcel.contains(point(at))) return false;
        }
        return true;
    }

    private static RegionManager regions(World world) {
        return WorldGuard.getInstance().getPlatform().getRegionContainer().get(BukkitAdapter.adapt(world));
    }

    private static BlockVector3 point(Location at) {
        return BlockVector3.at(at.getBlockX(), at.getBlockY(), at.getBlockZ());
    }

    private static boolean contains(LandManager.Land land, Location at) {
        return land.world().equals(at.getWorld()) && point(at).containedWithin(land.min(), land.max());
    }

    private static boolean overlaps(BlockVector3 min, BlockVector3 max, BlockVector3 otherMin, BlockVector3 otherMax) {
        return min.x() <= otherMax.x() && max.x() >= otherMin.x()
                && min.y() <= otherMax.y() && max.y() >= otherMin.y()
                && min.z() <= otherMax.z() && max.z() >= otherMin.z();
    }

    private static JsonArray coordinates(BlockVector3 point) {
        JsonArray row = new JsonArray();
        row.add(point.x());
        row.add(point.y());
        row.add(point.z());
        return row;
    }
}
