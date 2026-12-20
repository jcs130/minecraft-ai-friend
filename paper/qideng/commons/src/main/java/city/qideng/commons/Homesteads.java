package city.qideng.commons;

import java.util.*;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.event.ClickEvent;
import net.kyori.adventure.text.format.NamedTextColor;
import org.bukkit.*;
import org.bukkit.block.Barrel;
import org.bukkit.block.Block;
import org.bukkit.entity.Player;
import org.bukkit.event.*;
import org.bukkit.event.block.BlockPlaceEvent;
import org.bukkit.event.entity.EntityDamageEvent;
import org.bukkit.event.player.*;
import org.bukkit.inventory.ItemStack;
import org.bukkit.persistence.PersistentDataType;
import static city.qideng.commons.Titles.*;

/** Both people and ordinary protocol agents enter through the authenticated player session. */
final class Homesteads implements Listener {
    final Commons plugin;
    final Handbook menu;
    final GardenGuard guard;
    final FirstDay tutorial;
    final GardenPages pages;
    private final HomeGuide guide;
    private final NamespacedKey seal;
    World world;
    Titles book;
    private boolean closed;

    Homesteads(Commons plugin,Handbook menu) {
        this.plugin=plugin;this.menu=menu;
        guard=new GardenGuard(this);
        tutorial=new FirstDay(this);
        pages=new GardenPages(this);
        guide=new HomeGuide(this);
        seal=new NamespacedKey(plugin,"home-kit-1");
    }
    void start() {
        var manager=Bukkit.getPluginManager();
        manager.registerEvents(guard,plugin);
        manager.registerEvents(this,plugin);
        try {
            var estate=GardenWorld.open(plugin);
            world=estate.world();
            book=new Titles(estate,()->plugin.getLogger().severe("HOME registration paused; check registry and disk"));
            Bukkit.getMessenger().registerOutgoingPluginChannel(plugin,HomeGuide.CHANNEL);
            if(manager.isPluginEnabled("QidengResidents")) manager.registerEvents(new Reply(),plugin);
            Bukkit.getServicesManager().register(GardenCare.class,new Tending(this),plugin,org.bukkit.plugin.ServicePriority.Normal);
            plugin.getLogger().info(status());
        } catch(Exception | LinkageError e) {
            closed=true;
            plugin.getLogger().log(java.util.logging.Level.SEVERE,"HOME unavailable; refusing new deeds",e);
        }
    }
    String status() {
        return "HOME ready="+live()+" plots="+(book==null?0:book.count())+" grid=40 pitch=64";
    }
    boolean live() { return !closed && world!=null && book!=null && book.ready(); }
    boolean ready(Player p) {
        return live() && menu.ready(p) && (p.getGameMode()==GameMode.SURVIVAL || p.getGameMode()==GameMode.ADVENTURE);
    }
    boolean present(Player p) { return ready(p) && p.getWorld()==world; }
    Card card(Player p) { return book.card(p.getUniqueId()); }
    static Component link(String title) {
        return Component.text("〔"+title+"〕",NamedTextColor.AQUA).clickEvent(ClickEvent.runCommand("/qidengcommons:house"));
    }
    void tick() {
        if(!live()) { tutorial.clear(); guide.clear();return; }
        for(var p:Bukkit.getOnlinePlayers()) {
            if(ready(p)) {
                tutorial.tick(p,card(p));
                if(live()) guide.publish(p,card(p));
            } else { tutorial.leave(p);guide.leave(p); }
        }
    }
    void close() {
        closed=true;tutorial.clear();guide.clear();
        if(book!=null) try { book.close(); } catch(Exception e) { plugin.getLogger().warning("Check homestead journal"); }
    }
    void open(Player p) {
        if(!ready(p)) { p.sendMessage("家园暂时无法登记，请稍后再来。");return; }
        pages.home(p);
    }
    boolean canGo(Player p) {
        return ready(p) && p.hasPermission("qideng.travel") && !p.isInsideVehicle() && !p.isSleeping()
                && !p.isGliding() && !tutorial.inCombat(p) && (p.getWorld()==plugin.world || p.getWorld()==world);
    }
    void tour(Player p,Parcel.Style style) {
        if(!ready(p)) return;
        if(card(p).site()!=null) { open(p);return; }
        if(!canGo(p)) { p.sendMessage("请回主世界，离开战斗、坐骑和床后再看房。");return; }
        var model=Parcel.tour(style);
        Location gate=GardenWorld.gate(world,model);
        plugin.ride(p,gate,model.address(),()->canGo(p) && card(p).site()==null && GardenWorld.safe(gate),()->{
            letter(model);
            p.sendMessage(Component.text("这是样板院。可以进屋看，不占宅地。点吊牌或输入 /家园 再选，/回城 离开。",NamedTextColor.GOLD)
                .append(link("挑选住处")));
        });
    }
    void issue(Player p,Parcel.Style style) {
        if(!ready(p)) return;
        if(card(p).site()!=null) { open(p);return; }
        if(!canGo(p) || p.getGameMode()!=GameMode.SURVIVAL) {
            p.sendMessage("请在主世界的安全地面，以生存模式办理入住。受伤后稍等片刻。");return;
        }
        var site=book.next(style);
        if(site==null) { p.sendMessage("这种院落已经住满，请看看其他样式。"); open(p);return; }
        if(!book.issue(p.getUniqueId(),site)) { p.sendMessage("登记未完成，请稍后查阅家园。");return; }
        p.sendMessage(Component.text("地契已收好  ·  "+site.address()+"  "+style.title+"。下次点手册的「回家」，或用 /回家。",NamedTextColor.GOLD));
        travel(p);
    }
    void travel(Player p) {
        if(!ready(p)) { p.sendMessage("家园暂时无法使用，请稍后再来。");return; }
        var site=card(p).site();
        if(site==null) { open(p); return; }
        if(!canGo(p)) { p.sendMessage("请先回到主世界或樱渡里，离开战斗、坐骑和床后再回家。");return; }
        Location gate=GardenWorld.gate(world,site);
        if(p.getWorld()==world && p.getLocation().distanceSquared(gate)<.3) {
            tutorial.arrive(p);return;
        }
        plugin.ride(p,gate,site.address(),()->canGo(p) && book.owns(p.getUniqueId(),site.slot()) && GardenWorld.safe(gate),
            ()->tutorial.arrive(p));
    }
    void toTown(Player p) {
        if(!canGo(p)) { p.sendMessage("暂时无法乘车，请回到主世界或家园的安全地面再试。");return; }
        plugin.travel(p,0);
    }
    void pause(Player p,boolean quiet) {
        if(!ready(p)) return;
        if(book.update(card(p).pause(quiet))) {
            tutorial.hide(p);
            p.sendMessage(quiet?"引导已暂停，宅地和实际进度照常保留。用 /家园 可继续。":"引导已继续。");
            open(p);
        }
    }
    /** First real inventory open, confirmed in the next tick. Never drop leftovers onto the street. */
    void unpack(Player p,Block barrel) {
        Bukkit.getScheduler().runTask(plugin,()->{
            if(!present(p) || !barrel.getLocation().isChunkLoaded() || !book.owns(p.getUniqueId(),GardenGuard.cell(barrel))
                    || !GardenGuard.locker(barrel)) return;
            var inv=p.getOpenInventory().getTopInventory();
            if(!(inv.getHolder(false) instanceof Barrel open) || !open.getBlock().equals(barrel)
                    || !(barrel.getState() instanceof Barrel box)) return;
            var c=card(p);
            if(!c.has(STOCK)) {
                if(box.getPersistentDataContainer().has(seal) || !inv.isEmpty()) {
                    p.sendMessage("木桶已有物品，未覆盖。请取出物品再打开，若仍无补给请联系管理员。");return;
                }
                // Consume the right once, even when a crash or an old chunk backup loses the chest.
                if(!book.update(c.advance(STOCK))) return;
                box.getPersistentDataContainer().set(seal,PersistentDataType.INTEGER,c.site().slot());
                if(!box.update(false,false)) {
                    plugin.getLogger().severe("HOME kit seal failed, check cold backup");return;
                }
                inv.setItem(0,new ItemStack(Material.TORCH,8));
                inv.setItem(1,new ItemStack(Material.WHEAT_SEEDS,8));
                inv.setItem(2,new ItemStack(Material.STONE_HOE));
                inv.setItem(3,new ItemStack(Material.BREAD,4));
                inv.setItem(4,new ItemStack(Material.OAK_PLANKS,24));
                inv.setItem(5,new ItemStack(Material.WHITE_BED));
                inv.setItem(6,new ItemStack(Material.GLASS_PANE,8));
                p.sendMessage("拿上火把和小麦种子。床和建材可以留在这里，门廊木桶只有你能开。");
            }
            tutorial.prove(p,OPEN);
        });
    }
    // The street is shared. Never put player names, assignment status or private coordinates on signs.
    void letter(Parcel s) {
        for(int dx:new int[]{-2,2}) {
            var b=world.getBlockAt(s.x()+dx,67,s.z()+Parcel.POST);
            if(b.getType()!=Material.SPRUCE_HANGING_SIGN || !(b.getState() instanceof org.bukkit.block.Sign sign)
                || sign.isWaxed()) continue;
            for(var side:org.bukkit.block.sign.Side.values()) {
                var face=sign.getSide(side);
                face.setColor(DyeColor.WHITE);
                face.setGlowingText(true);
                face.line(0,Component.text(s.sample()?"样板院":"· "+(s.slot()+1)+" ·"));
                face.line(1,Component.text(dx<0?(s.sample()?"仅供参观":"私人木桶"):"工作台"));
                face.line(2,Component.text(dx<0?(s.sample()?"点击本牌":"取用补给"):"点击本牌"));
                face.line(3,Component.text(dx<0?(s.sample()?"选择宅地":"↓"):"家园 回城"));
            }
            sign.setWaxed(true);
            sign.update(false,false);
        }
    }
    private static int proof(Material m) {
        return switch(m) {
            case TORCH,WALL_TORCH,SOUL_TORCH,SOUL_WALL_TORCH,LANTERN,SOUL_LANTERN,GLOWSTONE,
                SEA_LANTERN,SHROOMLIGHT,JACK_O_LANTERN,OCHRE_FROGLIGHT,PEARLESCENT_FROGLIGHT,VERDANT_FROGLIGHT -> LIGHT;
            case WHEAT,POTATOES,CARROTS,BEETROOTS,PUMPKIN_STEM,MELON_STEM,TORCHFLOWER_CROP,PITCHER_CROP -> PLANT;
            default -> 0;
        };
    }
    @EventHandler(priority=EventPriority.MONITOR,ignoreCancelled=true)
    public void built(BlockPlaceEvent e) {
        Player p=e.getPlayer(); Block block=e.getBlockPlaced();
        if(!present(p) || !e.canBuild() || !guard.own(p,block)) return;
        int mark=proof(block.getType());
        if(mark==0 || card(p).has(mark)) return;
        Bukkit.getScheduler().runTask(plugin,()->{
            if(!e.isCancelled() && e.canBuild() && present(p) && guard.own(p,block) && block.getLocation().isChunkLoaded()
                && proof(block.getType())==mark) tutorial.prove(p,mark);
        });
    }
    private final class Reply implements Listener {
        @EventHandler(priority=EventPriority.MONITOR)
        public void heard(city.qideng.residents.ResidentSpeechEvent e) {
            var p=e.getListener();var v=e.getSpeaker();
            if(ready(p) && p.getWorld()==plugin.world && v.isValid() && v.getWorld()==plugin.world
                    && p.getLocation().distanceSquared(v.getLocation())<=81 && p.canSee(v)) tutorial.prove(p,HELLO);
        }
    }
    @EventHandler(priority=EventPriority.MONITOR,ignoreCancelled=true)
    public void hurt(EntityDamageEvent e) {
        if(e.getEntity() instanceof Player p && e.getFinalDamage()>0) tutorial.hurt(p,e);
    }
    @EventHandler public void changed(PlayerChangedWorldEvent e) { tutorial.hide(e.getPlayer());guide.leave(e.getPlayer()); }
    @EventHandler public void born(PlayerRespawnEvent e) { guide.leave(e.getPlayer()); }
    @EventHandler public void quit(PlayerQuitEvent e) { tutorial.leave(e.getPlayer());guide.leave(e.getPlayer()); }
    @EventHandler public void register(PlayerRegisterChannelEvent e) {
        if(HomeGuide.CHANNEL.equals(e.getChannel())) guide.leave(e.getPlayer());
    }
    @EventHandler public void unsubscribe(PlayerUnregisterChannelEvent e) {
        if(HomeGuide.CHANNEL.equals(e.getChannel())) guide.leave(e.getPlayer());
    }
}
