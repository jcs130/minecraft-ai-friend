package org.afuhome.worldvariety;

import com.olencounters.OlEncountersPlugin;
import com.olencounters.event.MeteorType;
import com.olencounters.encounter.EncounterContext;
import com.olencounters.encounter.EncounterDefinition;
import io.lumine.mythic.bukkit.MythicBukkit;
import java.util.ArrayList;
import java.util.List;
import java.util.Set;
import net.coreprotect.CoreProtect;
import net.coreprotect.CoreProtectAPI;
import org.bukkit.Bukkit;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.World;
import org.bukkit.plugin.Plugin;

/** Read-only search and terrain checks. Patrols never paste or restore a structure. */
final class EncounterSite {
    static final String CLEAR = "clear";
    private static final int RADIUS = 6, BELOW = 2, ABOVE = 13;
    private EncounterSite() {}

    static boolean reviewed(OlEncountersPlugin ol, String profile) {
        var conf = ol.getConfigManager();
        var definition = ol.getEncounterRegistry().get(profile);
        if (definition == null || !definition.enabled() || !ol.getEncounterRegistry().isSystemEnabled()
                || definition.baseType() != MeteorType.SMALL || conf.isLocationChunkGenerationAllowed()
                || !conf.getLocationPreset(MeteorType.SMALL).requireFlat()
                || !definition.allowJoining() || definition.joinRadius() != 96
                || definition.waves().size() != 2) return false;
        for (var lead : EncounterLead.values()) {
            if (!lead.profile.equals(profile)) continue;
            for (int i=0; i<2; i++) {
                var wave = definition.waves().get(i);
                if (wave.mobCount() != lead.count(i) || !wave.mobs().keySet().equals(Set.of(lead.enemy(i)))
                        || wave.delayTicks() < 1 || wave.delayTicks() > 120
                        || MythicBukkit.inst().getAPIHelper().getMythicMob(lead.enemy(i)) == null) return false;
            }
            return true;
        }
        return false;
    }

    static boolean eligible(EncounterDefinition definition, Location point) {
        World w = point.getWorld();
        if (w == null || !w.isChunkLoaded(point.getBlockX()>>4,point.getBlockZ()>>4)) return false;
        String weather = w.isThundering() ? "thunder" : w.hasStorm() ? "rain" : "clear";
        var context = new EncounterContext(Bukkit.getOnlinePlayers().size(), w.getKey().toString(),
                point.getBlock().getBiome().getKey().toString(), weather, w.getTime(),
                java.time.LocalDate.now(), Set.of());
        return definition.conditions().failures(context).isEmpty();
    }

    static CoreProtectAPI history() {
        var logger = Bukkit.getPluginManager().getPlugin("CoreProtect");
        return logger instanceof CoreProtect core && core.isEnabled() ? core.getAPI() : null;
    }

    // Ignore only documented environmental sources strictly below the
    // 24-block safety envelope. Unknown, null, player or machinery always deny.
    private static final Set<String> UNDERGROUND = Set.of(
            "#water", "#lava", "#gravity", "#amethyst", "#vine", "#enderman");
    static boolean incidental(String source, int action, int block, int floor) {
        return action == 1 && source != null && UNDERGROUND.contains(source)
                && (long)block < (long)floor - 24;
    }

    /** Bounded async query. Never retain or log player identity or returned rows. */
    static String placements(CoreProtectAPI history, Location c) {
        if (history == null || !history.isEnabled()) return "history_unavailable";
        var rows = history.performPartialLookup(Integer.MAX_VALUE, null, null, null, null,
                new ArrayList<>(List.of(1)), 24, c, 0, 513);
        if (rows == null || !history.isEnabled()) return "history_unavailable";
        if (rows.size()>512) return "history_limit";
        for (var raw : rows) {
            var row = history.parseResult(raw);
            if (row == null || !incidental(row.getPlayer(),row.getActionId(),row.getY(),c.getBlockY()))
                return "block_history";
        }
        return CLEAR;
    }

    static String chunks(Location center) {
        String status = generated(center);
        if (!CLEAR.equals(status)) return status;
        World w = center.getWorld();
        int x = center.getBlockX(), z = center.getBlockZ();
        for (int cx=(x-RADIUS)>>4; cx<=(x+RADIUS)>>4; cx++)
            for (int cz=(z-RADIUS)>>4; cz<=(z+RADIUS)>>4; cz++)
                if (!w.isChunkLoaded(cx, cz)) return "unloaded";
        return CLEAR;
    }

    static String generated(Location center) {
        World w = center.getWorld();
        int x = center.getBlockX(), y = center.getBlockY(), z = center.getBlockZ();
        if (w == null || y-BELOW < w.getMinHeight() || y+ABOVE >= w.getMaxHeight()) return "bounds";
        // Never generate a missing chunk, even at the edge of the combat area.
        for (int cx=(x-19)>>4; cx<=(x+19)>>4; cx++)
            for (int cz=(z-19)>>4; cz<=(z+19)>>4; cz++)
                if (!w.isChunkGenerated(cx, cz)) return "ungenerated";
        return CLEAR;
    }

    static String check(Location center, boolean initial) throws ReflectiveOperationException {
        String chunks = chunks(center);
        if (!CLEAR.equals(chunks)) return chunks;
        World w = center.getWorld();
        int x = center.getBlockX(), y = center.getBlockY(), z = center.getBlockZ();
        // AF owns the actual rules, village masks, structures and overlays. Do
        // not duplicate policy in this plugin or fall back to a prefix match.
        Plugin af = Bukkit.getPluginManager().getPlugin("AgentFriend");
        if (af == null || !af.isEnabled()) return "protection_unavailable";
        var gate = Class.forName("org.afuhome.agentfriend.EncounterProtection", true, af.getClass().getClassLoader())
                .getMethod("check", Plugin.class, Location.class, int.class, int.class, int.class);
        Object result = gate.invoke(null, af, center, RADIUS, BELOW, ABOVE);
        if (!CLEAR.equals(result)) return result instanceof String reason ? reason : "protection_unavailable";
        if (initial) for (var p : w.getPlayers())
            if (Math.abs(p.getLocation().getX()-x) <= 24 && Math.abs(p.getLocation().getZ()-z) <= 24) return "occupied";
        for (int bx=x-RADIUS; bx<=x+RADIUS; bx++) for (int bz=z-RADIUS; bz<=z+RADIUS; bz++) {
            for (int by=y-BELOW; by<=y+ABOVE; by++) {
                Material type = w.getBlockAt(bx, by, bz).getType();
                // Includes workshop blocks, paths, bridge decks, player
                // structures and unknown/modded material in the patrol area.
                if (!natural(type)) return "built_or_unsafe";
            }
        }
        return CLEAR;
    }

    static boolean natural(Material m) {
        return switch (m) {
            case AIR, CAVE_AIR, GRASS_BLOCK, DIRT, COARSE_DIRT, ROOTED_DIRT, PODZOL, STONE,
                 ANDESITE, DIORITE, GRANITE, SAND, SANDSTONE, GRAVEL, CLAY,
                 SHORT_GRASS, TALL_GRASS, FERN, LARGE_FERN, SNOW, SNOW_BLOCK,
                 POPPY, DANDELION, CORNFLOWER, OXEYE_DAISY, AZURE_BLUET, ALLIUM -> true;
            default -> false;
        };
    }
}
