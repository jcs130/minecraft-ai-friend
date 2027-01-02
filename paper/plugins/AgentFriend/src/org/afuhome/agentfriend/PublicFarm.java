package org.afuhome.agentfriend;

import java.util.HashMap;
import java.util.Map;
import java.util.UUID;
import org.bukkit.Bukkit;
import org.bukkit.GameMode;
import org.bukkit.Material;
import org.bukkit.World;
import org.bukkit.block.Block;
import org.bukkit.block.BlockFace;
import org.bukkit.block.data.Ageable;
import org.bukkit.entity.Player;
import org.bukkit.event.block.BlockMultiPlaceEvent;
import org.bukkit.event.block.BlockPlaceEvent;

/** Main-thread, single-use replant evidence. No general place permission or quest credit. */
final class PublicFarm {
    static final int VERSION = 1;
    static final Map<String, String> SEEDS = Map.of(
            "wheat", "wheat_seeds", "carrots", "carrot", "potatoes", "potato", "beetroots", "beetroot_seeds");

    // Crop Y, not soil Y. Mirrors Settlement.MAIN_CITY and SPAWN_VILLAGE rectCells,
    // excluding storage, crafting and irrigation cells even if replaced with farmland.
    static String farm(String world, String key, int x, int y, int z) {
        if (!"world".equals(world) || !"minecraft:overworld".equals(key)) return null;
        if (y == 67 && x >= -560 && x <= -553 && z >= -452 && z <= -446
                && !(z == -452 && x <= -557) && !(x == -556 && z >= -450 && z <= -447)) return "main_city";
        if (y == 64 && x >= -1130 && x <= -1123 && z >= -610 && z <= -604
                && !(z == -610 && x <= -1128) && !(x == -1126 && z >= -609 && z <= -605)) return "spawn_village";
        return null;
    }

    record Cell(UUID world, int x, int y, int z) {}
    private record Harvest(UUID actor, String crop) {}
    private final Map<Cell, Harvest> harvested = new HashMap<>();

    static String farm(Block b) {
        return farm(b.getWorld().getName(), b.getWorld().getKey().toString(), b.getX(), b.getY(), b.getZ());
    }
    static Cell cell(Block b) {
        return farm(b) == null ? null : new Cell(b.getWorld().getUID(), b.getX(), b.getY(), b.getZ());
    }
    static String crop(Material material) {
        return switch (material) {
            case WHEAT -> "wheat";
            case CARROTS -> "carrots";
            case POTATOES -> "potatoes";
            case BEETROOTS -> "beetroots";
            default -> "";
        };
    }
    static boolean immature(Block b) {
        return !crop(b.getType()).isEmpty() && farm(b) != null
                && b.getBlockData() instanceof Ageable age && age.getAge() < age.getMaximumAge();
    }

    // Preflight sees the old block. BlockPlaceEvent already sees the proposed seedling.
    // Both must validate the same original cell and player. Never consume proof on a query.
    String denial(Player actor, Block b, String crop, Material previous) {
        Cell cell = cell(b);
        if (cell == null) return "not_public_farm";
        if (actor.getGameMode() != GameMode.SURVIVAL || actor.isDead()) return "sow_requires_survival";
        if (b.getRelative(BlockFace.DOWN).getType() != Material.FARMLAND) return "sow_requires_farmland";
        if (previous.isAir())
            return canReplant(cell, actor.getUniqueId(), crop) ? null : "sow_no_personal_harvest";
        if (!crop(previous).equals(crop)) return "sow_crop_mismatch";
        return b.getBlockData() instanceof Ageable age && age.getAge() == age.getMaximumAge()
                ? null : "crop_immature";
    }

    boolean permits(BlockPlaceEvent event) {
        if (!event.canBuild() || event.isCancelled() || event instanceof BlockMultiPlaceEvent) return false;
        Block b = event.getBlockPlaced();
        String crop = crop(b.getType());
        if (crop.isEmpty() || !event.getBlockReplacedState().getType().isAir()
                || !event.getBlockAgainst().equals(b.getRelative(BlockFace.DOWN))
                || !(b.getBlockData() instanceof Ageable age) || age.getAge() != 0
                || !event.getItemInHand().getType().getKey().toString().equals("minecraft:" + SEEDS.get(crop))) return false;
        return denial(event.getPlayer(), b, crop, event.getBlockReplacedState().getType()) == null;
    }

    // Only the server's confirmed mature breaks enter this bounded table (96 cells).
    void harvested(Cell cell, UUID actor, String crop) {
        if (cell != null && SEEDS.containsKey(crop)) harvested.put(cell, new Harvest(actor, crop));
    }

    void changed(Cell cell) {
        if (cell != null) harvested.remove(cell);
    }

    // Folkways can plant via level.setBlock without firing Bukkit BlockPlaceEvent.
    // Only check outstanding cells, never load a world or a chunk to retain a claim.
    void discardChangedCells() {
        if (harvested.isEmpty()) return;
        harvested.keySet().removeIf(c -> {
            World world = Bukkit.getWorld(c.world());
            if (world == null || !world.isChunkLoaded(c.x() >> 4, c.z() >> 4)) return true;
            Block target = world.getBlockAt(c.x(), c.y(), c.z());
            return !target.getType().isAir() || target.getRelative(BlockFace.DOWN).getType() != Material.FARMLAND;
        });
    }

    boolean canReplant(Cell cell, UUID actor, String crop) {
        return cell != null && new Harvest(actor, crop).equals(harvested.get(cell));
    }
}
