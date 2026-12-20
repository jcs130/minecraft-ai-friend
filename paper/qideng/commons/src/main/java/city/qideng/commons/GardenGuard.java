package city.qideng.commons;

import java.util.*;
import org.bukkit.*;
import org.bukkit.block.*;
import org.bukkit.block.data.Directional;
import org.bukkit.entity.*;
import org.bukkit.event.*;
import org.bukkit.event.block.*;
import org.bukkit.event.entity.*;
import org.bukkit.event.hanging.*;
import org.bukkit.event.inventory.*;
import org.bukkit.event.player.*;
import org.bukkit.event.world.*;
import org.bukkit.inventory.Inventory;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.NamedTextColor;

/** The key remains protected even if the ledger failed to open. No operator or agent bypass. */
final class GardenGuard implements Listener {
    private final Homesteads homes;
    // One synchronous event instance. Neither a villager tag nor a material grants write access.
    EntityChangeBlockEvent tending;
    private final Map<UUID,Long> warnings=new HashMap<>();
    GardenGuard(Homesteads homes) { this.homes=homes; }
    static boolean garden(World w) { return w!=null && GardenWorld.KEY.equals(w.getKey()); }
    static int cell(Block b) { return Parcel.sector(b.getX(),b.getZ()); }
    static int inside(Block b) { return Parcel.interior(b.getX(),b.getY(),b.getZ()); }
    static boolean locker(Block b) { return Parcel.locker(b.getX(),b.getY(),b.getZ()) && b.getType()==Material.BARREL; }
    static boolean bench(Block b) { return Parcel.bench(b.getX(),b.getY(),b.getZ()) && b.getType()==Material.CRAFTING_TABLE; }
    private boolean owned(Player p,int slot) { return p!=null && homes.present(p) && homes.book.owns(p.getUniqueId(),slot); }
    boolean own(Player p,Block b) { return garden(b.getWorld()) && owned(p,inside(b)); }
    private boolean service(Player p,Block b) { return (locker(b) || bench(b)) && owned(p,cell(b)); }
    private boolean titled(Block b) { return homes.live() && homes.book.occupied(inside(b)); }
    private void deny(Cancellable e,Player p,Block b) {
        e.setCancelled(true);
        long now=System.currentTimeMillis();
        if(p==null || warnings.getOrDefault(p.getUniqueId(),0L)>now) return;
        warnings.put(p.getUniqueId(),now+1800);
        String reason=inside(b)>=0?"这里是别家的宅地，只有主人能动手。":locker(b)||bench(b)?
            "这间门廊只为本户保管物品。":"这里是街坊共用的门廊与巷道。请到院墙内动工。";
        if(Parcel.sample(cell(b))) reason="这里是样板院，只供看房。看好后再入住，或用 /回城 离开。";
        if(!homes.live()) reason="宅地登记暂时不可用，街巷已暂停改动。";
        p.sendMessage(Component.text(reason+"　",NamedTextColor.YELLOW).append(Homesteads.link("我的家园")));
    }
    @EventHandler public void quit(PlayerQuitEvent e) { warnings.remove(e.getPlayer().getUniqueId()); }
    private void check(Cancellable e,Player p,Block b) {
        if(garden(b.getWorld()) && !own(p,b)) deny(e,p,b);
    }
    @EventHandler(priority=EventPriority.HIGH,ignoreCancelled=true)
    public void dig(BlockBreakEvent e) { check(e,e.getPlayer(),e.getBlock()); }
    @EventHandler(priority=EventPriority.HIGH,ignoreCancelled=true)
    public void damage(BlockDamageEvent e) { check(e,e.getPlayer(),e.getBlock()); }
    @EventHandler(priority=EventPriority.HIGH,ignoreCancelled=true)
    public void build(BlockPlaceEvent e) {
        Block b=e.getBlockPlaced();
        if(!garden(b.getWorld())) return;
        check(e,e.getPlayer(),b);
        if(e instanceof BlockMultiPlaceEvent m)
            for(var state:m.getReplacedBlockStates()) check(e,e.getPlayer(),state.getBlock());
    }
    @EventHandler(priority=EventPriority.HIGH,ignoreCancelled=true)
    public void use(PlayerInteractEvent e) {
        Block b=e.getClickedBlock();Player p=e.getPlayer();
        if(b==null || !garden(b.getWorld())) return;
        if(e.getAction()==Action.RIGHT_CLICK_BLOCK && b.getType()==Material.SPRUCE_HANGING_SIGN
            && b.getY()==67 && Parcel.relative(b.getZ())==Parcel.POST && Math.abs(Parcel.relative(b.getX()))==2) {
            e.setCancelled(true);
            if(e.getHand()==org.bukkit.inventory.EquipmentSlot.HAND && homes.present(p))
                homes.menu.open(p,new String[]{"garden"});
            return;
        }
        if(e.getAction()==Action.PHYSICAL) {
            if(!own(p,b) || b.getType()==Material.FARMLAND) e.setCancelled(true);
            return;
        }
        if(e.getAction()==Action.RIGHT_CLICK_BLOCK && Parcel.sample(cell(b)) && Tag.WOODEN_DOORS.isTagged(b.getType())
                && homes.present(p)) {
            e.setUseItemInHand(Event.Result.DENY);
            return;
        }
        if(e.getAction()==Action.RIGHT_CLICK_BLOCK && service(p,b)) return;
        if(!own(p,b)) deny(e,p,b);
    }
    @EventHandler(ignoreCancelled=true) public void harvest(PlayerHarvestBlockEvent e) { check(e,e.getPlayer(),e.getHarvestedBlock()); }
    @EventHandler(ignoreCancelled=true) public void empty(PlayerBucketEmptyEvent e) { check(e,e.getPlayer(),e.getBlock()); }
    @EventHandler(ignoreCancelled=true) public void fill(PlayerBucketFillEvent e) { check(e,e.getPlayer(),e.getBlock()); }
    @EventHandler(ignoreCancelled=true) public void read(PlayerTakeLecternBookEvent e) { check(e,e.getPlayer(),e.getLectern().getBlock()); }
    @EventHandler(ignoreCancelled=true) public void edit(SignChangeEvent e) { check(e,e.getPlayer(),e.getBlock()); }
    @EventHandler(ignoreCancelled=true) public void sleep(PlayerBedEnterEvent e) { check(e,e.getPlayer(),e.getBed()); }
    @EventHandler(ignoreCancelled=true) public void spawn(com.destroystokyo.paper.event.player.PlayerSetSpawnEvent e) {
        var target=e.getLocation();
        if(target!=null && garden(target.getWorld()) &&
                (!target.isChunkLoaded() || !own(e.getPlayer(),target.getBlock()))) e.setCancelled(true);
    }
    @EventHandler(ignoreCancelled=true) public void pot(io.papermc.paper.event.player.PlayerFlowerPotManipulateEvent e) {
        check(e,e.getPlayer(),e.getFlowerpot());
    }
    private static Block location(Inventory inv) {
        var loc=inv.getLocation();
        if(loc==null || !garden(loc.getWorld()) || inv.getHolder(false) instanceof Player) return null;
        return loc.getBlock();
    }
    private void access(Cancellable e,HumanEntity actor,Inventory inv) {
        Block at=location(inv);
        if(at==null) return;
        if(!(actor instanceof Player p)) { e.setCancelled(true);return; }
        if(!own(p,at) && !service(p,at)) deny(e,p,at);
    }
    @EventHandler(priority=EventPriority.HIGH,ignoreCancelled=true)
    public void open(InventoryOpenEvent e) { access(e,e.getPlayer(),e.getInventory()); }
    @EventHandler(priority=EventPriority.HIGH,ignoreCancelled=true)
    public void click(InventoryClickEvent e) { access(e,e.getWhoClicked(),e.getView().getTopInventory()); }
    @EventHandler(priority=EventPriority.HIGH,ignoreCancelled=true)
    public void drag(InventoryDragEvent e) { access(e,e.getWhoClicked(),e.getView().getTopInventory()); }
    @EventHandler(priority=EventPriority.MONITOR,ignoreCancelled=true)
    public void opened(InventoryOpenEvent e) {
        if(!(e.getPlayer() instanceof Player p) || !garden(p.getWorld())) return;
        var b=location(e.getInventory());
        if(b!=null && locker(b) && service(p,b)) homes.unpack(p,b);
    }
    @EventHandler(ignoreCancelled=true) public void transfer(InventoryMoveItemEvent e) {
        var a=location(e.getSource());var b=location(e.getDestination());
        if((a!=null || b!=null) && (a==null || b==null || !titled(a) || inside(a)!=inside(b))) e.setCancelled(true);
    }
    @EventHandler(ignoreCancelled=true) public void collect(InventoryPickupItemEvent e) {
        var item=e.getItem();
        if(!garden(item.getWorld())) return;
        var at=location(e.getInventory());
        if(at==null || !titled(at) || inside(at)!=inside(item.getLocation().getBlock())
                || item.getOwner()!=null && !homes.book.owns(item.getOwner(),inside(at))) e.setCancelled(true);
    }
    @EventHandler(ignoreCancelled=true) public void pickup(EntityPickupItemEvent e) {
        var item=e.getItem(); if(!garden(item.getWorld())) return;
        var b=item.getLocation().getBlock();
        if(!(e.getEntity() instanceof Player p) || !homes.present(p)
            || inside(b)>=0 && !own(p,b) && !p.getUniqueId().equals(item.getThrower())) e.setCancelled(true);
    }
    @EventHandler(ignoreCancelled=true) public void hang(HangingPlaceEvent e) {
        if(!garden(e.getEntity().getWorld())) return;
        check(e,e.getPlayer(),e.getBlock());
        check(e,e.getPlayer(),e.getEntity().getLocation().getBlock());
    }
    @EventHandler(ignoreCancelled=true) public void unhang(HangingBreakEvent e) {
        var h=e.getEntity();
        if(!garden(h.getWorld())) return;
        if(e instanceof HangingBreakByEntityEvent hit && hit.getRemover() instanceof Player p) {
            check(e,p,h.getLocation().getBlock());return;
        }
        if(e.getCause()!=HangingBreakEvent.RemoveCause.PHYSICS && e.getCause()!=HangingBreakEvent.RemoveCause.OBSTRUCTION)
            e.setCancelled(true);
    }
    private void interact(Cancellable e,Player p,Entity target) {
        if(garden(target.getWorld()) && !(target instanceof Player)) check(e,p,target.getLocation().getBlock());
    }
    // An invited companion's HIGH handler consumes the owner's right click first.
    @EventHandler(priority=EventPriority.HIGHEST,ignoreCancelled=true) public void interact(PlayerInteractEntityEvent e) { interact(e,e.getPlayer(),e.getRightClicked()); }
    @EventHandler(priority=EventPriority.HIGHEST,ignoreCancelled=true) public void touch(PlayerInteractAtEntityEvent e) { interact(e,e.getPlayer(),e.getRightClicked()); }
    @EventHandler(ignoreCancelled=true) public void stand(PlayerArmorStandManipulateEvent e) { interact(e,e.getPlayer(),e.getRightClicked()); }
    @EventHandler(ignoreCancelled=true) public void frame(io.papermc.paper.event.player.PlayerItemFrameChangeEvent e) {
        interact(e,e.getPlayer(),e.getItemFrame());
    }
    @EventHandler(ignoreCancelled=true) public void hit(EntityDamageEvent e) {
        Entity target=e.getEntity();
        if(!garden(target.getWorld())) return;
        if(target instanceof Player) { if(e instanceof EntityDamageByEntityEvent) e.setCancelled(true); return; }
        if(e instanceof EntityDamageByEntityEvent hit && hit.getDamager() instanceof Player p) {
            check(e,p,target.getLocation().getBlock());
        } else if(target instanceof Hanging || target instanceof ArmorStand) e.setCancelled(true);
    }
    @EventHandler(ignoreCancelled=true) public void place(EntityPlaceEvent e) {
        if(garden(e.getEntity().getWorld())) {
            check(e,e.getPlayer(),e.getBlock());
            check(e,e.getPlayer(),e.getEntity().getLocation().getBlock());
        }
    }
    @EventHandler(ignoreCancelled=true) public void shoot(ProjectileLaunchEvent e) {
        if(garden(e.getEntity().getWorld())) e.setCancelled(true);
    }
    @EventHandler(ignoreCancelled=true) public void gate(PortalCreateEvent e) { if(garden(e.getWorld())) e.setCancelled(true); }
    @EventHandler(ignoreCancelled=true) public void portal(PlayerPortalEvent e) {
        if(garden(e.getFrom().getWorld()) || e.getTo()!=null && garden(e.getTo().getWorld())) e.setCancelled(true);
    }
    @EventHandler(ignoreCancelled=true) public void entity(EntityChangeBlockEvent e) {
        Block b=e.getBlock();
        if(e!=tending && garden(b.getWorld()) && !(e.getEntity() instanceof FallingBlock && titled(b))) e.setCancelled(true);
    }
    @EventHandler(ignoreCancelled=true) public void trample(EntityInteractEvent e) {
        if(garden(e.getBlock().getWorld())) e.setCancelled(true);
    }
    @EventHandler(ignoreCancelled=true) public void flow(BlockFromToEvent e) {
        var b=e.getBlock();
        if(garden(b.getWorld()) && (!titled(b) || inside(b)!=inside(e.getToBlock()))) e.setCancelled(true);
    }
    @EventHandler(ignoreCancelled=true) public void spread(BlockSpreadEvent e) {
        var b=e.getSource();
        if(garden(b.getWorld()) && (!titled(b) || inside(b)!=inside(e.getBlock()))) e.setCancelled(true);
    }
    @EventHandler(ignoreCancelled=true) public void form(BlockFormEvent e) {
        if(garden(e.getBlock().getWorld()) && !titled(e.getBlock())) e.setCancelled(true);
    }
    @EventHandler(ignoreCancelled=true) public void grow(BlockGrowEvent e) {
        if(garden(e.getBlock().getWorld()) && !titled(e.getBlock())) e.setCancelled(true);
    }
    @EventHandler(ignoreCancelled=true) public void fade(BlockFadeEvent e) {
        var b=e.getBlock();
        if(garden(b.getWorld()) && (!titled(b) || b.getType()==Material.FARMLAND)) e.setCancelled(true);
    }
    private void batch(Cancellable event,Player p,Block start,List<BlockState> blocks) {
        if(!garden(start.getWorld())) return;
        int key=inside(start);
        if(!titled(start) || p!=null && !owned(p,key)
            || blocks.stream().anyMatch(b->inside(b.getBlock())!=key)) event.setCancelled(true);
    }
    @EventHandler(ignoreCancelled=true) public void tree(StructureGrowEvent e) {
        batch(e,e.getPlayer(),e.getLocation().getBlock(),e.getBlocks());
    }
    @EventHandler(ignoreCancelled=true) public void fertilize(BlockFertilizeEvent e) { batch(e,e.getPlayer(),e.getBlock(),e.getBlocks()); }
    @EventHandler(ignoreCancelled=true) public void absorb(SpongeAbsorbEvent e) { batch(e,null,e.getBlock(),e.getBlocks()); }
    @EventHandler(ignoreCancelled=true) public void prime(TNTPrimeEvent e) { if(garden(e.getBlock().getWorld())) e.setCancelled(true); }
    @EventHandler(ignoreCancelled=true) public void fire(BlockIgniteEvent e) { if(garden(e.getBlock().getWorld())) e.setCancelled(true); }
    @EventHandler(ignoreCancelled=true) public void burn(BlockBurnEvent e) { if(garden(e.getBlock().getWorld())) e.setCancelled(true); }
    @EventHandler(ignoreCancelled=true) public void blast(BlockExplodeEvent e) { if(garden(e.getBlock().getWorld())) e.setCancelled(true); }
    @EventHandler(ignoreCancelled=true) public void blast(EntityExplodeEvent e) { if(garden(e.getLocation().getWorld())) e.setCancelled(true); }
    @EventHandler(ignoreCancelled=true) public void dispenser(BlockDispenseEvent e) {
        var b=e.getBlock();
        if(!garden(b.getWorld())) return;
        if(!titled(b) || !(b.getBlockData() instanceof Directional d) || inside(b)!=inside(b.getRelative(d.getFacing())))
            e.setCancelled(true);
    }
    private void piston(BlockPistonEvent event,List<Block> list) {
        var b=event.getBlock(); if(!garden(b.getWorld())) return;
        var direction=event.getDirection(); int key=inside(b);
        if(!titled(b) || inside(b.getRelative(direction))!=key
            || list.stream().anyMatch(block->inside(block)!=key || inside(block.getRelative(direction))!=key))
            event.setCancelled(true);
    }
    @EventHandler(ignoreCancelled=true) public void extend(BlockPistonExtendEvent e) { piston(e,e.getBlocks()); }
    @EventHandler(ignoreCancelled=true) public void retract(BlockPistonRetractEvent e) { piston(e,e.getBlocks()); }
}
