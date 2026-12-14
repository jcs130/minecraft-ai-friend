package org.afuhome.agentfriend;

import com.sk89q.worldguard.protection.regions.ProtectedCuboidRegion;
import com.sk89q.worldguard.protection.regions.ProtectedRegion;
import com.sk89q.worldguard.protection.flags.StateFlag;
import com.sk89q.worldguard.protection.regions.GlobalProtectedRegion;
import java.util.Map;
import java.util.Set;
import org.bukkit.Bukkit;
import org.bukkit.Location;
import org.bukkit.World;
import org.bukkit.plugin.Plugin;

/** Read-only entry point for WorldVariety. No editor rights are used here. */
public final class EncounterProtection {
    private EncounterProtection() {}
    private static final int CLEARANCE = 48;

    static boolean sameGrant(ProtectedRegion expected, ProtectedRegion actual) {
        if (expected == null || actual == null
                || actual.getClass() != ProtectedCuboidRegion.class
                || !expected.getId().equals(actual.getId())
                || expected.getPriority() != actual.getPriority()
                || !expected.getMinimumPoint().equals(actual.getMinimumPoint())
                || !expected.getMaximumPoint().equals(actual.getMaximumPoint())
                || actual.getParent() != null || actual.getOwners().size() != 0
                || !expected.getFlags().equals(actual.getFlags())) return false;
        var ids = expected.getMembers().getUniqueIds();
        return actual.getMembers().size() == ids.size()
                && ids.equals(actual.getMembers().getUniqueIds());
    }

    static String regions(BlockAccessRules rules, String world, int x, int z, int clearance,
                          Map<String, ProtectedRegion> expected, Map<String, ProtectedRegion> live) {
        if (!rules.enabled || expected.isEmpty()) return "policy_unavailable";
        for (var area : rules.villages)
            if (area.world().equals(world) && x >= area.minX()-clearance && x <= area.maxX()+clearance
                    && z >= area.minZ()-clearance && z <= area.maxZ()+clearance) return "retained_area";
        for (var e : expected.entrySet())
            if (!sameGrant(e.getValue(), live.get(e.getKey()))) return "grant_mismatch";
        for (var e : live.entrySet()) {
            var region = e.getValue();
            if (!e.getKey().equals(region.getId())) return "invalid_region";
            if (expected.containsKey(e.getKey())) continue;
            if (region.getId().equals("__global__")) {
                // PvP and enderman grief remain denied independently of a PvE camp.
                if (!(region instanceof GlobalProtectedRegion) || region.getOwners().size() != 0
                        || region.getMembers().size() != 0 || region.getParent() != null
                        || !region.getFlags().entrySet().stream().allMatch(flag ->
                                Set.of("enderman-grief", "pvp").contains(flag.getKey().getName())
                                        && flag.getValue() == StateFlag.State.DENY)) return "global_protection";
                continue;
            }
            var min = region.getMinimumPoint();
            var max = region.getMaximumPoint();
            if (x >= (long)min.x()-clearance && x <= (long)max.x()+clearance
                    && z >= (long)min.z()-clearance && z <= (long)max.z()+clearance) return "region";
        }
        return "clear";
    }

    // The caller has already verified the whole footprint is loaded. Never
    // request a chunk to inspect a structure, including its reference chunk.
    public static String check(Plugin source, Location center, int radius, int below, int above) {
        if (!Bukkit.isPrimaryThread() || !(source instanceof AgentFriendPlugin plugin) || !plugin.isEnabled()
                || radius < 1 || radius > 20 || below < 0 || below > 4 || above < 1 || above > 18)
            return "invalid_context";
        World w = center.getWorld();
        int x = center.getBlockX(), z = center.getBlockZ(), y = center.getBlockY();
        if (w == null || plugin.encounterBlockAccess() == null || plugin.lands() == null
                || !plugin.lands().readyForDungeonEdits(w) || plugin.villageProtection() == null
                || !plugin.villageProtection().isReady() || plugin.trialRoad() == null
                || plugin.siteDungeons() == null || plugin.dungeon() == null || plugin.generatedStructures() == null)
            return "protection_unavailable";
        String region = plugin.encounterBlockAccess().encounterRegion(w, x, z, CLEARANCE);
        if (!"clear".equals(region)) return region;
        var envelope = ProtectionArea.box("encounter", "野外遭遇", w, x-CLEARANCE, w.getMinHeight(), z-CLEARANCE,
                x+CLEARANCE, w.getMaxHeight()-1, z+CLEARANCE);
        if (!plugin.lands().canRegisterWildRuin(envelope)) return "land";
        var sample = new Location(w, x, y, z);
        for (int bx=x-radius; bx<=x+radius; bx++) for (int bz=z-radius; bz<=z+radius; bz++) {
            if (!w.isChunkLoaded(bx >> 4, bz >> 4)) return "unloaded";
            sample.setX(bx);
            sample.setZ(bz);
            for (int by=y-below; by<=y+above; by++) {
                sample.setY(by);
                if (plugin.trialRoad().protectionArea(sample) != null || plugin.villageProtection().protectionArea(sample) != null
                        || plugin.arenaProtectionArea(sample) != null || plugin.pvpProtectionArea(sample) != null
                        || plugin.dungeon().deniesEdit(sample) || plugin.siteDungeons().activityArea(sample)) return "authored_area";
                String structure = plugin.generatedStructures().reason(sample);
                if (structure != null) return structure;
            }
        }
        return "clear";
    }
}
