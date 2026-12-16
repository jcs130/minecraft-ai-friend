package org.qiandengji.hudpilot;

import io.papermc.paper.datacomponent.DataComponentTypes;
import org.bukkit.Material;
import org.bukkit.Tag;
import org.bukkit.World;
import org.bukkit.block.Block;
import org.bukkit.entity.Player;
import org.bukkit.event.*;
import org.bukkit.event.block.*;
import org.bukkit.event.entity.*;
import org.bukkit.event.hanging.*;
import org.bukkit.event.player.*;
import org.bukkit.event.vehicle.VehicleCreateEvent;
import org.bukkit.event.world.StructureGrowEvent;

/** All policies are local to qideng:sky, including while the blueprint is being loaded. */
final class IslandGuard implements Listener {
    private boolean island(World world) { return SkyCity.KEY.equals(world.getKey()); }
    private void prevent(Cancellable event,Block block) {
        if (island(block.getWorld())) event.setCancelled(true);
    }
    private void prevent(Cancellable event,Player p) {
        if (!island(p.getWorld())) return;
        event.setCancelled(true);
        p.sendMessage("浮空岛已保护。用 /sky warp 探访地标，/sky back 回原地建造。");
    }

    @EventHandler public void dig(BlockBreakEvent e) { prevent(e,e.getPlayer()); }
    @EventHandler public void place(BlockPlaceEvent e) { prevent(e,e.getPlayer()); }
    @EventHandler public void pour(PlayerBucketEmptyEvent e) { prevent(e,e.getPlayer()); }
    @EventHandler public void take(PlayerBucketFillEvent e) { prevent(e,e.getPlayer()); }
    @EventHandler public void action(PlayerInteractEvent e) {
        if (!island(e.getPlayer().getWorld())) return;
        var item = e.getItem();
        switch(e.getAction()) {
            case RIGHT_CLICK_BLOCK -> {
                if (SkyGear.isTempItem(item)) {
                    e.setUseInteractedBlock(Event.Result.DENY);
                    return;
                }
                var clicked = e.getClickedBlock();
                Material type = clicked == null ? Material.AIR : clicked.getType();
                boolean seat = Tag.STAIRS.isTagged(type) || Tag.SLABS.isTagged(type) || Tag.WOOL_CARPETS.isTagged(type);
                if (seat && (item == null || item.isEmpty() || !item.getType().isBlock())) {
                    return;
                }
                if (e.getHand()==org.bukkit.inventory.EquipmentSlot.HAND) prevent(e,e.getPlayer());
                else e.setCancelled(true);
            }
            case RIGHT_CLICK_AIR -> {
                if (!SkyGear.isTempItem(item) && (item == null || !item.hasData(DataComponentTypes.CONSUMABLE))) {
                    e.setCancelled(true);
                }
            }
            case PHYSICAL -> e.setCancelled(true);
            default -> {}
        }
    }
    @EventHandler(priority=EventPriority.HIGHEST) public void interact(PlayerInteractEntityEvent e) {
        if(island(e.getPlayer().getWorld())) e.setCancelled(true);
    }
    @EventHandler(priority=EventPriority.HIGHEST) public void interactAt(PlayerInteractAtEntityEvent e) {
        if(island(e.getPlayer().getWorld())) e.setCancelled(true);
    }
    @EventHandler public void portal(PlayerPortalEvent e) {
        if(island(e.getFrom().getWorld())) e.setCancelled(true);
    }
    @EventHandler public void sign(io.papermc.paper.event.player.PlayerOpenSignEvent e) { prevent(e,e.getPlayer()); }
    @EventHandler public void hanging(HangingBreakEvent e) {
        if(island(e.getEntity().getWorld())) e.setCancelled(true);
    }
    @EventHandler public void vehicle(VehicleCreateEvent e) {
        if(island(e.getVehicle().getWorld())) e.setCancelled(true);
    }
    @EventHandler public void damageSign(SignChangeEvent e) { prevent(e,e.getBlock()); }
    @EventHandler public void launch(ProjectileLaunchEvent e) {
        if(island(e.getEntity().getWorld())) e.setCancelled(true);
    }
    @EventHandler public void spawn(CreatureSpawnEvent e) {
        if(island(e.getEntity().getWorld()) && e.getSpawnReason()!=CreatureSpawnEvent.SpawnReason.CUSTOM)
            e.setCancelled(true);
    }
    @EventHandler(priority=EventPriority.HIGHEST) public void hurt(EntityDamageEvent e) {
        if(island(e.getEntity().getWorld())) e.setCancelled(true);
    }
    @EventHandler public void explode(EntityExplodeEvent e) {
        if(island(e.getLocation().getWorld())) { e.blockList().clear(); e.setCancelled(true); }
    }
    @EventHandler public void explosion(BlockExplodeEvent e) { prevent(e,e.getBlock()); }
    @EventHandler public void trample(EntityChangeBlockEvent e) { prevent(e,e.getBlock()); }
    @EventHandler public void burn(BlockBurnEvent e) { prevent(e,e.getBlock()); }
    @EventHandler public void fire(BlockIgniteEvent e) { prevent(e,e.getBlock()); }
    @EventHandler public void ice(BlockFormEvent e) { prevent(e,e.getBlock()); }
    @EventHandler public void melt(BlockFadeEvent e) { prevent(e,e.getBlock()); }
    @EventHandler public void spread(BlockSpreadEvent e) { prevent(e,e.getBlock()); }
    @EventHandler public void grow(BlockGrowEvent e) { prevent(e,e.getBlock()); }
    @EventHandler public void leaves(LeavesDecayEvent e) { prevent(e,e.getBlock()); }
    @EventHandler public void flow(BlockFromToEvent e) { prevent(e,e.getBlock()); }
    @EventHandler public void extend(BlockPistonExtendEvent e) { prevent(e,e.getBlock()); }
    @EventHandler public void retract(BlockPistonRetractEvent e) { prevent(e,e.getBlock()); }
    @EventHandler public void tree(StructureGrowEvent e) { if(island(e.getWorld())) e.setCancelled(true); }
}
