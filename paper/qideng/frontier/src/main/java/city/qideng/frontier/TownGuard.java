package city.qideng.frontier;

import city.qideng.session.Session;
import io.papermc.paper.event.player.PlayerOpenSignEvent;
import java.util.List;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.Tag;
import org.bukkit.block.Block;
import org.bukkit.block.BlockFace;
import org.bukkit.block.BlockState;
import org.bukkit.block.data.Directional;
import org.bukkit.entity.*;
import org.bukkit.event.*;
import org.bukkit.event.block.*;
import org.bukkit.event.entity.*;
import org.bukkit.event.hanging.*;
import org.bukkit.event.player.*;
import org.bukkit.event.vehicle.*;
import org.bukkit.event.world.PortalCreateEvent;
import org.bukkit.event.world.StructureGrowEvent;

/**
 * In Frontier's opted-in world the three towns and their roads are protected at every height.
 * Outside the core, only individual landmarks are reserved. Check affected blocks, not the
 * player's position. Only verified builders may edit directly. Never infer trust from a name.
 */
final class TownGuard implements Listener {
    static boolean inside(int x,int y,int z) {
        return x>=-146 && x<=146 && z>=-88 && z<=57;
    }
    static boolean inside(Location loc) {
        return loc!=null && Heritage.protectedAt(loc.getWorld(),loc.getBlockX(),loc.getBlockY(),loc.getBlockZ());
    }
    private static boolean town(Block b) {
        return Heritage.protectedAt(b.getWorld(),b.getX(),b.getY(),b.getZ());
    }
    private static boolean adjacent(Block b,BlockFace face) {
        return Heritage.protectedAt(b.getWorld(),b.getX()+face.getModX(),
            b.getY()+face.getModY(),b.getZ()+face.getModZ());
    }
    private static boolean affects(List<BlockState> changes) {
        return changes.stream().anyMatch(s -> inside(s.getLocation()));
    }
    private static boolean builder(Entity entity) {
        return entity instanceof Player p && Session.ready(p) && p.hasPermission("qideng.frontier.build");
    }
    private final java.util.Map<java.util.UUID,Long> hints=new java.util.HashMap<>();
    @EventHandler public void quit(PlayerQuitEvent e) { hints.remove(e.getPlayer().getUniqueId()); }
    @EventHandler public void unload(org.bukkit.event.world.ChunkUnloadEvent e) { Heritage.unload(e.getChunk()); }
    private boolean deny(Player p,Block b) {
        if(!town(b) || builder(p)) return false;
        long now=System.nanoTime();
        Long previous=hints.get(p.getUniqueId());
        if(Session.ready(p) && (previous==null || now-previous>=750_000_000L)) {
            hints.put(p.getUniqueId(),now);
            String message=Heritage.hint(p,b);
            if(message==null) message="灯河保护区 · 南行至 Z 58 后在遗迹外建造";
            p.sendActionBar(net.kyori.adventure.text.Component.text(message,net.kyori.adventure.text.format.NamedTextColor.GOLD));
        }
        return true;
    }
    private static boolean moves(BlockPistonEvent event,List<Block> blocks) {
        Block base=event.getBlock();
        if(!Frontier.scoped(base.getWorld())) return false;
        // A head may cross the boundary even when there are no blocks to push.
        if(town(base) || (base.getBlockData() instanceof Directional d && adjacent(base,d.getFacing()))) return true;
        return blocks.stream().anyMatch(b -> town(b) || adjacent(b,event.getDirection()));
    }
    @EventHandler(ignoreCancelled=true) public void start(BlockDamageEvent e) {
        if(deny(e.getPlayer(),e.getBlock())) e.setCancelled(true);
    }
    @EventHandler(ignoreCancelled=true) public void dig(BlockBreakEvent e) {
        if(deny(e.getPlayer(),e.getBlock())) e.setCancelled(true);
    }
    @EventHandler(ignoreCancelled=true) public void build(BlockPlaceEvent e) {
        if(deny(e.getPlayer(),e.getBlock())) e.setCancelled(true);
        else if(e instanceof BlockMultiPlaceEvent multi && affects(multi.getReplacedBlockStates())
                && !builder(e.getPlayer())) e.setCancelled(true);
    }
    @EventHandler(ignoreCancelled=true) public void pour(PlayerBucketEmptyEvent e) {
        if(deny(e.getPlayer(),e.getBlock())) e.setCancelled(true);
    }
    @EventHandler(ignoreCancelled=true) public void take(PlayerBucketFillEvent e) {
        if(deny(e.getPlayer(),e.getBlock())) e.setCancelled(true);
    }
    @EventHandler(ignoreCancelled=true) public void capture(PlayerBucketEntityEvent e) {
        if(inside(e.getEntity().getLocation()) && !builder(e.getPlayer())) e.setCancelled(true);
    }
    @EventHandler(ignoreCancelled=true) public void sponge(SpongeAbsorbEvent e) {
        if(town(e.getBlock()) || affects(e.getBlocks())) e.setCancelled(true);
    }
    @EventHandler(ignoreCancelled=true) public void prime(TNTPrimeEvent e) {
        if(town(e.getBlock())) e.setCancelled(true);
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
        if(!town(e.getBlock()) || builder(e.getEntity())) return;
        if(e.getEntity() instanceof Villager && (Tag.CROPS.isTagged(e.getBlock().getType())
                || Tag.CROPS.isTagged(e.getTo()))) return;
        e.setCancelled(true);
    }
    @EventHandler(ignoreCancelled=true) public void push(BlockPistonExtendEvent e) {
        if(moves(e,e.getBlocks())) e.setCancelled(true);
    }
    @EventHandler(ignoreCancelled=true) public void pull(BlockPistonRetractEvent e) {
        if(moves(e,e.getBlocks())) e.setCancelled(true);
    }
    @EventHandler(ignoreCancelled=true) public void form(BlockFormEvent e) {
        if(town(e.getBlock())) e.setCancelled(true);
    }
    @EventHandler(ignoreCancelled=true) public void spread(BlockSpreadEvent e) {
        if(town(e.getBlock())) e.setCancelled(true);
    }
    @EventHandler(ignoreCancelled=true) public void tree(StructureGrowEvent e) {
        if((inside(e.getLocation()) || affects(e.getBlocks())) && !builder(e.getPlayer())) e.setCancelled(true);
    }
    @EventHandler(ignoreCancelled=true) public void fertilize(BlockFertilizeEvent e) {
        if((town(e.getBlock()) || affects(e.getBlocks())) && !builder(e.getPlayer())) e.setCancelled(true);
    }
    @EventHandler(ignoreCancelled=true) public void portal(PortalCreateEvent e) {
        if(affects(e.getBlocks()) && !builder(e.getEntity())) e.setCancelled(true);
    }
    @EventHandler(ignoreCancelled=true) public void dispense(BlockDispenseEvent e) {
        Block b=e.getBlock();
        if(!Frontier.scoped(b.getWorld()) || !mutator(e.getItem().getType())) return;
        if(town(b) || (b.getBlockData() instanceof Directional d && adjacent(b,d.getFacing()))) e.setCancelled(true);
    }
    private static boolean mutator(Material item) {
        if(item.isAir()) return false;
        String name=item.name();
        return Tag.ITEMS_AXES.isTagged(item) || Tag.ITEMS_HOES.isTagged(item) || Tag.ITEMS_SHOVELS.isTagged(item)
            || name.endsWith("BUCKET") || name.endsWith("_DYE") || name.endsWith("_SPAWN_EGG")
            || name.endsWith("MINECART") || name.endsWith("_BOAT") || name.endsWith("_RAFT")
            || switch(item) {
                case BONE_MEAL, FLINT_AND_STEEL, FIRE_CHARGE, TNT, SHEARS, BRUSH, HONEYCOMB,
                     GLOW_INK_SAC, INK_SAC, END_CRYSTAL, ENDER_EYE, ARMOR_STAND, WRITTEN_BOOK,
                     WRITABLE_BOOK, GLASS_BOTTLE, DEBUG_STICK -> true;
                default -> false;
            };
    }
    private static boolean fragile(Material type) {
        return type==Material.FARMLAND || type==Material.TURTLE_EGG || type==Material.FROGSPAWN;
    }
    @EventHandler(ignoreCancelled=true) public void trample(EntityInteractEvent e) {
        if(town(e.getBlock()) && fragile(e.getBlock().getType())) e.setCancelled(true);
    }
    @EventHandler(ignoreCancelled=true) public void use(PlayerInteractEvent e) {
        Block b=e.getClickedBlock();
        if(b==null || !town(b) || builder(e.getPlayer())) return;
        Material type=b.getType();
        if(e.getAction()==Action.PHYSICAL && fragile(type)) e.setCancelled(true);
        if(e.getAction()!=Action.RIGHT_CLICK_BLOCK) return;
        // Leave doors, seats, buttons, shops, loot and ordinary item use alone.
        Material item=e.getMaterial();
        if(type==Material.END_PORTAL_FRAME && item==Material.ENDER_EYE) return;
        if(mutator(item)) {
            e.setUseItemInHand(Event.Result.DENY);
            // These blocks process the supplied item before the item's own use callback.
            if(Tag.ALL_SIGNS.isTagged(type) || type==Material.PUMPKIN || type==Material.END_PORTAL_FRAME
                    || type==Material.LECTERN && (item==Material.WRITABLE_BOOK || item==Material.WRITTEN_BOOK))
                e.setUseInteractedBlock(Event.Result.DENY);
        }
        if(Tag.FLOWER_POTS.isTagged(type) || type.name().endsWith("CAKE")
                || type.name().endsWith("CANDLE") || type.name().endsWith("CAULDRON")
                || switch(type) {
                    case CHISELED_BOOKSHELF, DECORATED_POT, NOTE_BLOCK, JUKEBOX, RESPAWN_ANCHOR,
                         CAMPFIRE, SOUL_CAMPFIRE, COMPOSTER, BEEHIVE, BEE_NEST -> true;
                    default -> false;
                }) e.setCancelled(true);
    }
    @EventHandler(ignoreCancelled=true) public void harvest(PlayerHarvestBlockEvent e) {
        if(deny(e.getPlayer(),e.getHarvestedBlock())) e.setCancelled(true);
    }
    @EventHandler(ignoreCancelled=true) public void sign(PlayerOpenSignEvent e) {
        if(deny(e.getPlayer(),e.getSign().getBlock())) e.setCancelled(true);
    }
    @EventHandler(ignoreCancelled=true) public void write(SignChangeEvent e) {
        if(deny(e.getPlayer(),e.getBlock())) e.setCancelled(true);
    }
    @EventHandler(ignoreCancelled=true) public void book(PlayerTakeLecternBookEvent e) {
        if(deny(e.getPlayer(),e.getLectern().getBlock())) e.setCancelled(true);
    }
    @EventHandler(ignoreCancelled=true) public void hang(HangingPlaceEvent e) {
        if((town(e.getBlock()) || inside(e.getEntity().getLocation())) && !builder(e.getPlayer())) e.setCancelled(true);
    }
    @EventHandler(ignoreCancelled=true) public void unhang(HangingBreakEvent e) {
        if(inside(e.getEntity().getLocation())
                && !(e instanceof HangingBreakByEntityEvent hit && builder(hit.getRemover()))) e.setCancelled(true);
    }
    @EventHandler(ignoreCancelled=true) public void frame(PlayerInteractEntityEvent e) {
        if(e.getRightClicked() instanceof ItemFrame frame && inside(frame.getLocation())
                && !builder(e.getPlayer())) e.setCancelled(true);
    }
    @EventHandler(ignoreCancelled=true) public void display(PlayerArmorStandManipulateEvent e) {
        if(inside(e.getRightClicked().getLocation()) && !builder(e.getPlayer())) e.setCancelled(true);
    }
    @EventHandler(ignoreCancelled=true) public void place(EntityPlaceEvent e) {
        if(inside(e.getEntity().getLocation()) && !builder(e.getPlayer())) e.setCancelled(true);
    }
    @EventHandler(ignoreCancelled=true) public void hurt(EntityDamageEvent e) {
        Entity victim=e.getEntity();
        if((victim instanceof Hanging || victim instanceof ArmorStand || victim instanceof AbstractVillager)
                && inside(victim.getLocation()) && !builder(e.getDamageSource().getCausingEntity())) e.setCancelled(true);
    }
    @EventHandler(ignoreCancelled=true) public void vehicle(VehicleDamageEvent e) {
        if(inside(e.getVehicle().getLocation()) && !builder(e.getAttacker())) e.setCancelled(true);
    }
    @EventHandler(ignoreCancelled=true) public void destroy(VehicleDestroyEvent e) {
        if(inside(e.getVehicle().getLocation()) && !builder(e.getAttacker())) e.setCancelled(true);
    }
    @EventHandler(ignoreCancelled=true) public void abduct(VehicleEnterEvent e) {
        if(e.getEntered() instanceof AbstractVillager && inside(e.getEntered().getLocation())) e.setCancelled(true);
    }
}
