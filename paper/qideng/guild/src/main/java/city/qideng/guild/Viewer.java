package city.qideng.guild;

import java.io.IOException;
import java.nio.file.*;
import java.util.*;
import org.bukkit.*;
import org.bukkit.block.BlockFace;
import org.bukkit.entity.*;
import org.bukkit.event.*;
import org.bukkit.event.entity.EntityDamageEvent;
import org.bukkit.event.hanging.HangingBreakEvent;
import org.bukkit.event.player.PlayerInteractEntityEvent;
import org.bukkit.inventory.*;
import org.bukkit.inventory.meta.MapMeta;
import org.bukkit.map.MapView;
import static city.qideng.guild.Ledger.*;
import static net.kyori.adventure.text.Component.text;

/** Four reusable contextual maps. Only the reader tracks these short-lived invisible mounts.
 * The displays carry no photo data, owner, caption or player item. */
@SuppressWarnings("deprecation")
final class Viewer implements Listener {
    private final Guild g;
    private record Copy(UUID world,List<Integer> maps) {}
    private record View(Player reader,Location start,long expires,List<ItemFrame> bodies,AlbumStore.Work work,byte[][] pixels) {}
    private final List<MapView> sheets=new ArrayList<>();
    private final Map<UUID,View> active=new HashMap<>();
    private final Map<UUID,UUID> owners=new HashMap<>();
    Viewer(Guild guild) throws IOException {
        this.g=guild;
        var receipt=g.getDataFolder().toPath().resolve("viewer.installed");
        if(!Files.exists(receipt,LinkOption.NOFOLLOW_LINKS)) {
            check(Bukkit.getOnlinePlayers().isEmpty(),"Viewer setup on empty server only");
            for(int i=0;i<4;i++) sheets.add(Bukkit.createMap(g.world));
            g.world.save();
            var c=new Copy(g.world.getUID(),sheets.stream().map(MapView::getId).toList());
            Files.writeString(receipt,JSON.toJson(c)+"\n",StandardOpenOption.CREATE_NEW);
        } else {
            check(Files.isRegularFile(receipt,LinkOption.NOFOLLOW_LINKS) && Files.size(receipt)<1024,"Invalid viewer receipt");
            var saved=JSON.fromJson(Files.readString(receipt),Copy.class);
            check(g.world.getUID().equals(saved.world) && saved.maps.size()==4 && new HashSet<>(saved.maps).size()==4,
                "Different viewer world");
            for(int id:saved.maps) {
                var m=Bukkit.getMap(id);
                check(m!=null && m.getWorld()==g.world && !g.gallery.registered(m),"Missing viewer map");
                sheets.add(m);
            }
        }
        for(int i=0;i<4;i++) {
            int index=i;
            new PaperPrint(PaperPrint.inlay(0,i),p->pixels(p,index)).bind(sheets.get(i));
        }
        Bukkit.getPluginManager().registerEvents(this,g);
        Bukkit.getScheduler().runTaskTimer(g,this::tick,2,2);
    }
    private boolean still(View v) {
        Player p=v.reader;
        return g.allowed(p) && p.getWorld()==v.start.getWorld() && p.getLocation().distanceSquared(v.start)<.81 &&
            v.expires>System.currentTimeMillis() && v.bodies.stream().allMatch(Entity::isValid);
    }
    private byte[] pixels(Player p,int i) {
        if(!Bukkit.isPrimaryThread()) return null;
        View a=active.get(p.getUniqueId());
        return a!=null && p==a.reader && still(a)?a.pixels[i]:null;
    }
    void verify(AlbumStore store) {
        for(var v:List.copyOf(active.values())) {
            var who=v.reader.getUniqueId();
            try {
                if(store.get(who,v.work.id()).revision()!=v.work.revision()) end(who);
            } catch(Refused ex) { end(who); }
        }
    }
    private void tick() {
        for(var v:List.copyOf(active.values())) {
            if(!still(v) || v.reader.isSneaking()) { end(v.reader.getUniqueId()); continue; }
            if(Bukkit.getCurrentTick()%20<2)
                v.reader.sendActionBar(text("《"+v.work.title()+"》    ·    潜行收起    ·    点照片翻回手账",Desk.IVORY));
        }
    }
    void end(UUID who) {
        View v=active.remove(who);
        if(v==null) return;
        for(var item:v.bodies) {
            owners.remove(item.getUniqueId());
            item.remove();
        }
        if(g.allowed(v.reader)) for(MapView m:sheets) v.reader.sendMap(m);
    }
    void close() { List.copyOf(active.keySet()).forEach(this::end); }
    private record Stand(List<Location> spots,BlockFace face) {}
    private Stand spot(Player p) {
        var eye=p.getEyeLocation();
        var w=p.getWorld();
        var ahead=p.getFacing();
        int dx=ahead.getModX(),dz=ahead.getModZ();
        if(Math.abs(dx)+Math.abs(dz)!=1) return null;
        var ray=eye.getDirection();
        if(Math.abs(ray.getY())>.68) return null;
        var right=new org.bukkit.util.Vector(-dz,0,dx);
        for(double distance:new double[]{2.35,1.7,2.95}) {
            Location mid=eye.clone().add(ray.clone().multiply(distance));
            int x=dx==0?(int)Math.round(mid.getX()):mid.getBlockX();
            int z=dz==0?(int)Math.round(mid.getZ()):mid.getBlockZ();
            int y=(int)Math.round(mid.getY());
            var result=new ArrayList<Location>();
            for(int i=0;i<4;i++) {
                Location loc=new Location(w,x+(dx==0?0:.5),y+(i<2?.5:-.5),z+(dz==0?0:.5))
                    .add(right.clone().multiply(i%2==0?-.5:.5));
                if(loc.getY()<w.getMinHeight() || loc.getY()>=w.getMaxHeight() ||
                    !w.isChunkLoaded(loc.getBlockX()>>4,loc.getBlockZ()>>4) ||
                    !p.isChunkSent(Chunk.getChunkKey(loc.getBlockX()>>4,loc.getBlockZ()>>4)) ||
                    !loc.getBlock().getType().isAir()) break;
                var facing=loc.toVector().subtract(eye.toVector());
                if(w.rayTraceBlocks(eye,facing,facing.length(),FluidCollisionMode.NEVER,true)!=null) break;
                result.add(loc);
            }
            if(result.size()==4) return new Stand(result,ahead.getOppositeFace());
        }
        return null;
    }
    void show(Player p,AlbumStore.Work work,byte[][] pixels) {
        UUID id=p.getUniqueId();
        end(id);
        check(g.allowed(p) && !p.isSneaking() && !p.isInsideVehicle(),"请站好，松开潜行键。");
        Stand stand=spot(p);
        check(stand!=null,"请平视前方，给相片留出两格宽的空间。也可以在公会西墙查看。");
        var items=new ArrayList<ItemFrame>();
        var view=new View(p,p.getLocation(),System.currentTimeMillis()+20_000,items,work,pixels);
        active.put(id,view);
        try {
            for(int i=0;i<4;i++) {
                var stack=new ItemStack(Material.FILLED_MAP);
                var meta=(MapMeta)stack.getItemMeta();
                meta.setMapView(sheets.get(i));
                stack.setItemMeta(meta);
                var body=p.getWorld().spawn(stand.spots.get(i),GlowItemFrame.class,false,f->{
                    f.setVisibleByDefault(false);
                    f.setVisible(false);
                    f.setFixed(true);
                    f.setPersistent(false);
                    f.setFacingDirection(stand.face,true);
                    f.setInvulnerable(true);
                    f.setItemDropChance(0);
                    f.setItem(stack,false);
                });
                items.add(body);
                check(body.isValid() && body.isFixed() && !body.isVisibleByDefault(),"这里暂时无法查看照片。");
                owners.put(body.getUniqueId(),id);
            }
            for(var frame:items) p.showEntity(g,frame);
            for(var tile:sheets) p.sendMap(tile);
            g.gallery.caption(p,work.title(),sheets);
        } catch(RuntimeException failure) {
            end(id);
            throw failure;
        }
    }
    @EventHandler(priority=EventPriority.HIGHEST)
    public void damage(EntityDamageEvent e) {
        if(e.getEntity() instanceof ItemFrame f && owners.containsKey(f.getUniqueId())) e.setCancelled(true);
    }
    @EventHandler(priority=EventPriority.HIGHEST)
    public void broken(HangingBreakEvent e) { if(owners.containsKey(e.getEntity().getUniqueId())) e.setCancelled(true); }
    @EventHandler(priority=EventPriority.HIGHEST)
    public void returnToBook(PlayerInteractEntityEvent e) {
        var id=owners.get(e.getRightClicked().getUniqueId());
        if(id==null) return;
        e.setCancelled(true);
        var view=active.get(id);
        if(view!=null && e.getHand()==EquipmentSlot.HAND && e.getPlayer()==view.reader) {
            end(id);
            g.desk.action(view.reader,()->g.studio.read(view.reader,view.work.id(),0));
        }
    }
}
