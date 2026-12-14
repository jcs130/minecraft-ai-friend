package city.qideng.frontier;

import city.qideng.session.Session;
import java.util.List;
import org.bukkit.block.Block;
import org.bukkit.block.BlockFace;
import org.bukkit.entity.Player;
import org.bukkit.event.*;
import org.bukkit.event.block.*;
import org.bukkit.event.entity.*;
import org.bukkit.event.player.*;

/** The public starting district only. Distant settlements and the deep caves are buildable. */
final class TownGuard implements Listener {
    static boolean inside(int x,int y,int z) {
        return x>=-146 && x<=146 && z>=-161 && z<=57 && y>=45;
    }
    private static boolean town(Block b) {
        return Frontier.managed(b.getWorld()) && inside(b.getX(),b.getY(),b.getZ());
    }
    private static boolean deny(Player p,Block b) {
        if(!town(b)) return false;
        if(!Session.ready(p)) return true;
        if(p.hasPermission("qideng.frontier.build")) return false;
        p.sendActionBar(net.kyori.adventure.text.Component.text("灯河保护区 · 向南走到 Z 58 即可建造"));
        return true;
    }
    private static boolean moves(List<Block> blocks,BlockFace direction) {
        return blocks.stream().anyMatch(b -> town(b) || town(b.getRelative(direction)));
    }
    @EventHandler(ignoreCancelled=true) public void dig(BlockBreakEvent e) {
        if(deny(e.getPlayer(),e.getBlock())) e.setCancelled(true);
    }
    @EventHandler(ignoreCancelled=true) public void build(BlockPlaceEvent e) {
        if(deny(e.getPlayer(),e.getBlock())) e.setCancelled(true);
    }
    @EventHandler(ignoreCancelled=true) public void pour(PlayerBucketEmptyEvent e) {
        if(deny(e.getPlayer(),e.getBlock())) e.setCancelled(true);
    }
    @EventHandler(ignoreCancelled=true) public void take(PlayerBucketFillEvent e) {
        if(deny(e.getPlayer(),e.getBlock())) e.setCancelled(true);
    }
    @EventHandler(ignoreCancelled=true) public void light(BlockIgniteEvent e) {
        if(town(e.getBlock())) e.setCancelled(true);
    }
    @EventHandler(ignoreCancelled=true) public void burn(BlockBurnEvent e) {
        if(town(e.getBlock())) e.setCancelled(true);
    }
    @EventHandler(ignoreCancelled=true) public void blast(EntityExplodeEvent e) {
        e.blockList().removeIf(TownGuard::town);
    }
    @EventHandler(ignoreCancelled=true) public void blast(BlockExplodeEvent e) {
        e.blockList().removeIf(TownGuard::town);
    }
    @EventHandler(ignoreCancelled=true) public void flow(BlockFromToEvent e) {
        if(town(e.getToBlock()) && !town(e.getBlock())) e.setCancelled(true);
    }
    @EventHandler(ignoreCancelled=true) public void mob(EntityChangeBlockEvent e) {
        if(town(e.getBlock())) e.setCancelled(true);
    }
    @EventHandler(ignoreCancelled=true) public void push(BlockPistonExtendEvent e) {
        if(town(e.getBlock()) || moves(e.getBlocks(),e.getDirection())) e.setCancelled(true);
    }
    @EventHandler(ignoreCancelled=true) public void pull(BlockPistonRetractEvent e) {
        if(town(e.getBlock()) || moves(e.getBlocks(),e.getDirection())) e.setCancelled(true);
    }
}
