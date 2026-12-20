package city.qideng.workshop;

import io.papermc.paper.event.entity.EntityKnockbackEvent;
import org.bukkit.*;
import org.bukkit.block.Block;
import org.bukkit.entity.*;
import org.bukkit.event.*;
import org.bukkit.event.block.*;
import org.bukkit.event.entity.*;
import org.bukkit.event.inventory.*;
import org.bukkit.event.player.*;
import org.bukkit.inventory.*;

/** Restrict only the registered pier and its actors. Leave ordinary barrels and villagers alone. */
final class Safety implements Listener {
    private final Workshop plugin;
    private final Pier pier;

    Safety(Workshop plugin) { this.plugin=plugin; pier=plugin.pier; }
    private boolean installed() { return pier.world.getPersistentDataContainer().has(Pier.STAMP); }
    private boolean store(Inventory inv) {
        Location pos=inv.getLocation();
        return pier.footprint(pos) && installed() && pier.bin(pos.getBlock())!=null;
    }
    @EventHandler public void open(InventoryOpenEvent e) {
        if(store(e.getInventory())) e.setCancelled(true);
    }
    @EventHandler public void transfer(InventoryMoveItemEvent e) {
        if(store(e.getSource()) || store(e.getDestination())) e.setCancelled(true);
    }
    @EventHandler public void scoop(InventoryPickupItemEvent e) {
        if(store(e.getInventory())) e.setCancelled(true);
    }
    @EventHandler public void kettle(CauldronLevelChangeEvent e) {
        if(pier.footprint(e.getBlock().getLocation()) && installed() && e.getBlock().equals(pier.block(Job.VAT))) e.setCancelled(true);
    }
    @EventHandler public void breakStation(BlockBreakEvent e) {
        if(installed() && pier.footprint(e.getBlock().getLocation()) && pier.bin(e.getBlock())!=null)
            e.setCancelled(true);
    }
    @EventHandler(priority=EventPriority.LOW)
    public void use(PlayerInteractEvent e) {
        Block b=e.getClickedBlock();
        if(b==null || e.getAction()!=Action.RIGHT_CLICK_BLOCK || !pier.footprint(b.getLocation()) || !installed()) return;
        Job bin=pier.bin(b);
        boolean bell=b.equals(pier.block(Job.BELL));
        Job desk=null;
        for(Job j:Job.values()) if(b.equals(pier.block(j.desk))) desk=j;
        if(bin==null && !bell && desk==null) return;
        boolean denied=e.useInteractedBlock()==Event.Result.DENY;
        e.setCancelled(true);
        if(denied || e.getHand()!=EquipmentSlot.HAND || !Workshop.visitor(e.getPlayer())
                || e.getPlayer().getLocation().distanceSquared(b.getLocation().add(.5,.5,.5))>36) return;
        if(!plugin.active()) { e.getPlayer().sendMessage("工匠正在开门，请稍候。"); return; }
        plugin.counter.block(e.getPlayer(),bin==null?desk:bin,bin!=null);
    }

    @EventHandler(priority=EventPriority.LOW)
    public void click(PlayerInteractEntityEvent e) {
        if(!Actors.own(e.getRightClicked())) return;
        boolean denied=e.isCancelled();
        e.setCancelled(true);
        if(denied || e.getHand()!=EquipmentSlot.HAND || !Workshop.visitor(e.getPlayer()) || !plugin.active()) return;
        Crew.Worker worker=plugin.crew.identify(e.getRightClicked());
        if(worker!=null) plugin.counter.visit(e.getPlayer(),worker);
    }
    @EventHandler(priority=EventPriority.LOW)
    public void locate(PlayerInteractAtEntityEvent e) { click(e); }
    @EventHandler public void ignite(EntityCombustEvent e) {
        if(Actors.own(e.getEntity())) e.setCancelled(true);
    }
    @EventHandler public void hurt(EntityDamageEvent e) {
        if(Actors.own(e.getEntity()) || Actors.own(e.getDamageSource().getCausingEntity())
                || Actors.own(e.getDamageSource().getDirectEntity())) e.setCancelled(true);
    }
    @EventHandler public void target(EntityTargetLivingEntityEvent e) {
        if(Actors.own(e.getEntity()) || Actors.own(e.getTarget())) e.setCancelled(true);
    }
    @EventHandler public void shear(PlayerShearEntityEvent e) {
        if(Actors.own(e.getEntity())) e.setCancelled(true);
    }
    @EventHandler public void automate(BlockShearEntityEvent e) {
        if(Actors.own(e.getEntity())) e.setCancelled(true);
    }
    @EventHandler public void equip(BlockDispenseArmorEvent e) {
        if(Actors.own(e.getTargetEntity())) e.setCancelled(true);
    }
    @EventHandler public void lead(PlayerLeashEntityEvent e) {
        if(Actors.own(e.getEntity())) e.setCancelled(true);
    }
    @EventHandler public void mount(EntityMountEvent e) {
        if(Actors.own(e.getEntity()) || Actors.own(e.getMount())) e.setCancelled(true);
    }
    @EventHandler public void knock(EntityKnockbackEvent e) {
        if(Actors.own(e.getEntity())) e.setCancelled(true);
    }
    @EventHandler public void transform(EntityTransformEvent e) {
        if(Actors.own(e.getEntity())) e.setCancelled(true);
    }
    @EventHandler public void leave(EntityPortalEvent e) {
        if(Actors.own(e.getEntity())) e.setCancelled(true);
    }
    @EventHandler public void relocate(EntityTeleportEvent e) {
        if(Actors.own(e.getEntity()) && e.getEntity() instanceof Mob) e.setCancelled(true);
    }
    @EventHandler public void drop(EntityDeathEvent e) {
        if(Actors.own(e.getEntity())) { e.getDrops().clear(); e.setDroppedExp(0); }
    }
    @EventHandler public void pickup(EntityPickupItemEvent e) {
        if(Actors.own(e.getEntity())) e.setCancelled(true);
    }
    @EventHandler public void meddle(EntityPotionEffectEvent e) {
        if(Actors.own(e.getEntity()) && e.getNewEffect()!=null && e.getCause()!=EntityPotionEffectEvent.Cause.PLUGIN)
            e.setCancelled(true);
    }
}
