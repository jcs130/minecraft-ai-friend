package city.qideng.guild;

import city.qideng.frontier.Frontier;
import city.qideng.session.Session;
import java.nio.file.*;
import java.nio.charset.StandardCharsets;
import java.util.*;
import org.bukkit.*;
import org.bukkit.command.*;
import org.bukkit.entity.*;
import org.bukkit.event.*;
import org.bukkit.event.player.*;
import org.bukkit.plugin.java.JavaPlugin;

public final class Guild extends JavaPlugin implements Listener {
    World world;
    Frontier frontier;
    boolean lab,active;
    private volatile Location arrival;
    // Paper resolves first joins off the main thread. Only consult the validated snapshot.
    @EventHandler(priority=EventPriority.LOW,ignoreCancelled=true)
    public void arrival(io.papermc.paper.event.player.AsyncPlayerSpawnLocationEvent e) {
        Location home=arrival;
        if(home==null || !e.isNewPlayer()) return;
        Location random=e.getSpawnLocation();
        if(random.getWorld()==home.getWorld() && Math.abs(random.getBlockX())<=10
            && Math.abs(random.getBlockZ())<=10 && random.getY()>=70 && random.getY()<83)
            e.setSpawnLocation(home.clone());
    }
    @EventHandler
    public void movedSpawn(org.bukkit.event.world.SpawnChangeEvent e) {
        if(e.getWorld()==world) arrival=null;
    }
    private void square() {
        Location center=world.getSpawnLocation();
        Location home=new Location(world,.5,71,.5,90f,5f);
        if(atlas.eastReady && center.getBlockX()==0 && center.getBlockY()==71 && center.getBlockZ()==0
            && world.getBlockAt(0,70,0).getType()==Material.STONE && safe(home,3)) arrival=home;
    }
    volatile boolean installing,held;
    Jobs jobs;
    Atlas atlas;
    Expeditions routes;
    city.qideng.society.Society society;
    Reception reception;
    Gazette newsstand;
    Gate streetGate;
    TowerNotice towerNotice;
    private final CampGuide camps=new CampGuide(this);
    Lanterns lanterns;
    Market market;
    Arcs arcs;
    Parcels parcels;
    Bulletin bulletin;
    Apprentices apprentices;
    Ledger db;
    Charter charter;
    Runs runs;
    Relics relics;
    Vault vault;
    Desk desk;
    final Map<UUID,Long> travel=new HashMap<>();
    final Set<UUID> transit=new HashSet<>(),checked=new HashSet<>();
    @Override public void onEnable() {
        try {
            Bukkit.getPluginManager().registerEvents(this,this);
            frontier=(Frontier)Bukkit.getPluginManager().getPlugin("QidengFrontier");
            world=Objects.requireNonNull(frontier.adventureWorld(),"Frontier must opt in first");
            lab=Boolean.getBoolean("qideng.lab") && Bukkit.getIp().equals("127.0.0.1");
            byte[] raw;
            try(var stream=getResource("expeditions.json")) { raw=Objects.requireNonNull(stream).readAllBytes(); }
            routes=Expeditions.parse(raw);
            charter=Charter.read(this);
            var folder=getDataFolder().toPath();
            Files.createDirectories(folder);
            if(!Files.isRegularFile(folder.resolve(Atlas.FILE))) {
                if(Files.exists(folder.resolve("districts.installed"))) throw new java.io.IOException("Installed atlas missing");
                getLogger().warning("No local atlas. No terrain will change.");
                return;
            }
            atlas=new Atlas(this,frontier,folder,raw);
            installing=true;
            atlas.start();
        } catch(Exception|LinkageError ex) { failure(ex); }
    }
    @EventHandler(priority=EventPriority.HIGHEST)
    public void joining(AsyncPlayerPreLoginEvent event) {
        if(installing || held) event.disallow(AsyncPlayerPreLoginEvent.Result.KICK_OTHER,
            net.kyori.adventure.text.Component.text(held?"公会街正在检修，暂未开放。":"公会街正在铺路，请稍后再来。"));
    }
    boolean allowed(Player p) {
        return p!=null && active && p.isOnline() && p.isValid() && !p.isDead()
            && (p.getGameMode()==GameMode.SURVIVAL || p.getGameMode()==GameMode.ADVENTURE) && Session.ready(p);
    }
    boolean playing(Player p) { return allowed(p) && p.getWorld()==world; }
    Heritage gallery;
    Studio studio;
    CityLink portal;
    Quay quay;
    Waterfront waterfront;
    void ready() {
        if(Heritage.requested(getDataFolder().toPath())) {
            Bukkit.getScheduler().runTask(this,()->{
                try {
                    gallery=new Heritage(this);
                    gallery.enable();
                    finish();
                } catch(Exception | LinkageError ex) { failure(ex); }
            });
        } else finish();
    }
    private void finish() {
        try {
            db=new Ledger(getDataFolder().toPath().resolve("guild.sqlite"));
            vault=new Vault(this); desk=new Desk(this); relics=new Relics(this);
            Bukkit.getPluginManager().registerEvents(relics,this);
            runs=new Runs(this);
            society=getPlugin(city.qideng.society.Society.class);
            market=new Market(this);
            arcs=new Arcs(this);
            parcels=new Parcels(this);
            jobs=new Jobs(this);
            lanterns=new Lanterns(this);
            apprentices=new Apprentices(market.policy,getResource("practices.tsv"));
            for(var lesson:apprentices.courses.values()) {
                parcels.validate(lesson.first());
                parcels.validate(lesson.second());
            }
            bulletin=new Bulletin(this);
            reception=new Reception(this);
            newsstand=new Gazette(this);
            if(atlas.eastReady) {
                streetGate=new Gate(this);
                towerNotice=new TowerNotice(this);
            }
            world.setMetadata("qideng-guild",new org.bukkit.metadata.FixedMetadataValue(this,true));
            Bukkit.getScheduler().runTaskTimer(this,this::checkPlayers,20,20);
            if(gallery!=null) {
                studio=new Studio(this);
                world.setMetadata("qideng-studio",new org.bukkit.metadata.FixedMetadataValue(this,true));
            }
            if(Quay.requested(getDataFolder().toPath())) {
                quay=new Quay(this);
                quay.enable();
                waterfront=new Waterfront(this);
            }
            square();
            active=true;
            portal=CityLink.start(this);
            installing=false;
            getLogger().info("GUILD ready=true guild=1 tower=15 ruins=15 rooms=43");
        } catch(Exception|LinkageError ex) { failure(ex); }
    }
    void failure(Throwable ex) {
        held=Files.exists(getDataFolder().toPath().resolve(Atlas.FILE)) ||
            Files.exists(getDataFolder().toPath().resolve("districts.installed"));
        installing=false;
        arrival=null;
        active=false;
        getLogger().log(java.util.logging.Level.SEVERE,"GUILD inactive; inspect before retrying",ex);
    }
    @Override public void onDisable() {
        if(world!=null) world.removeMetadata("qideng-studio",this);
        if(portal!=null) portal.close();
        if(waterfront!=null) waterfront.close();
        if(quay!=null) quay.stop();
        if(studio!=null) studio.close();
        if(jobs!=null) jobs.stop();
        if(runs!=null) runs.shutdown();
        if(world!=null) world.removeMetadata("qideng-guild",this);
        if(streetGate!=null) streetGate.close();
        if(towerNotice!=null) towerNotice.close();
        camps.close();
        if(newsstand!=null) newsstand.close();
        if(reception!=null) reception.stop();
        arrival=null;
        active=false;
        installing=false;
        if(db!=null) try { db.close(); } catch(java.sql.SQLException e) { getLogger().severe("Failed to close guild ledger"); }
    }
    static String xyz(int[] p) { return p[0]+" "+p[1]+" "+p[2]; }
    Location location(int[] p) { return new Location(world,p[0]+.5,p[1],p[2]+.5); }
    boolean near(Player p,int[] point,double r) {
        return p!=null && p.getWorld()==world && location(point).distanceSquared(p.getLocation())<=r*r;
    }
    boolean hall(Player p) { return near(p,Expeditions.HALL,16) && "guild".equals(atlas.at(p.getLocation())); }
    boolean safe(Location loc,int height) {
        if(loc.getWorld()!=world || !world.getWorldBorder().isInside(loc)) return false;
        var feet=loc.getBlock();
        var floor=feet.getRelative(0,-1,0);
        if(!floor.getType().isSolid() || floor.isLiquid()
            || Set.of(Material.MAGMA_BLOCK,Material.CAMPFIRE,Material.SOUL_CAMPFIRE,Material.CACTUS).contains(floor.getType())) return false;
        for(int i=0;i<height;i++) {
            var b=feet.getRelative(0,i,0);
            if(!b.isPassable() || b.isLiquid() || b.getType()==Material.FIRE || b.getType()==Material.SOUL_FIRE) return false;
        }
        return true;
    }
    boolean transfer(Player p,Location loc) {
        if(!playing(p) || p.isInsideVehicle() || p.isSleeping() || p.getPassengers().size()>0) return false;
        p.setFallDistance(0);
        return p.teleport(loc,PlayerTeleportEvent.TeleportCause.PLUGIN);
    }
    void bearing(Player p,String name,int[] at) {
        if(p.getWorld()!=world) return;
        int dx=at[0]-p.getLocation().getBlockX(),dz=at[2]-p.getLocation().getBlockZ();
        String dir=(dz<-2?"北":dz>2?"南":"")+(dx<-2?"西":dx>2?"东":"");
        if(dir.equals("北西") || dir.equals("南西") || dir.equals("北东") || dir.equals("南东"))
            dir=new StringBuilder(dir).reverse().toString();
        p.sendActionBar(net.kyori.adventure.text.Component.text("◆ "+name+"   "+dir+" "+(int)Math.hypot(dx,dz)+" 格 · 高度 "+at[1],
            net.kyori.adventure.text.format.NamedTextColor.AQUA));
    }
    boolean station(Player p) {
        return hall(p) || routes.sites().stream().anyMatch(s->near(p,s.gate(),s.tower()?14:8));
    }
    void car(Player p,Expeditions.Site site) {
        var id=p.getUniqueId();
        int[] at=site==null?Expeditions.HALL:site.gate();
        boolean trapped=atlas.at(p.getLocation())!=null && (site==null || camps.atRelic(p,site));
        Ledger.check(playing(p) && (station(p) || trapped) && runs.of(p)==null,"请在公会或副本集合点搭乘驿车。");
        Ledger.check(travel.getOrDefault(id,0L)<=System.currentTimeMillis(),"驿车正在掉头，请稍等。");
        Ledger.check(!p.isInsideVehicle() && transit.add(id),"请先下车或稍等一会儿。");
        Location from=p.getLocation();
        p.sendMessage("正在核对驿车落脚点，请留在原地。");
        Location dest=location(at);
        world.getChunkAtAsync(dest,true).whenComplete((chunk,err)->{
            if(!isEnabled()) return;
            Bukkit.getScheduler().runTask(this,()->{
                if(!transit.remove(id) || !playing(p) || runs.of(p)!=null) return;
                if(err!=null || from.distanceSquared(p.getLocation())>9 || !safe(dest,2) || !transfer(p,dest)) {
                    p.sendMessage("驿车未出发，请留在候车处重试。"); return;
                }
                travel.put(id,System.currentTimeMillis()+3000L);
                if(site==null) p.sendMessage("已到公会。");
                else if(site.tower()) p.sendMessage("已到试炼塔。看向标有难度的按钮，右键报名。");
                else camps.arrive(p,site);
            });
        });
    }
    void checkPlayers() {
        if(!active || db.failed()) return;
        relics.prune();
        jobs.tick();
        market.tick();
        reception.tick();
        newsstand.tick();
        if(studio!=null) studio.tick();
        if(waterfront!=null) waterfront.tick();
        if(streetGate!=null) streetGate.tick();
        if(towerNotice!=null) towerNotice.tick();
        camps.tick();
        for(Player p:Bukkit.getOnlinePlayers()) if(allowed(p)) {
            if(checked.add(p.getUniqueId())) {
                vault.enter(p);
                if(playing(p) && !station(p) && atlas.at(p.getLocation())!=null && runs.of(p)==null)
                    p.sendMessage("你停在上一场远征的遗迹中。打开手册的公会页即可返回大厅。");
            }
            TowerKeys.hint(this,p);
            arcs.tick(p);
            jobs.visit(p);
        }
    }
    void guide(Player p,String id) { reception.guide(p,id); }
    void cleared(Ledger.Page u,Ledger.Town town,Expeditions.Site site,int floor,boolean team,Rotation.Room evidence) {
        u.activity.merge(site.id(),1,Integer::sum);
        if(town.day==Ledger.today() && (site.tower() || floor==site.rooms().size()))
            Council.contribute(u,town,"ruin",team?3:2,team?"convoy":site.id().equals(town.pressure)?"watch":"survey");
        arcs.cleared(u,town,site,floor);
        jobs.cleared(u,site,floor,team,evidence);
        lanterns.book.clear(u,town,site,floor);
    }
    void changed(Player p) { arcs.changed(p); jobs.changed(p); }
    void traded(Ledger.Page u,Ledger.Town c,Ledger.Order o) {
        lanterns.book.trade(u,c,o);
        arcs.traded(u,c,o);
        parcels.rules.offered(u,c,o);
        u.activity.merge(Council.sale(o)?"buy":"deliver",1,Integer::sum);
    }
    void rest(Player p) { desk.trial(p); }
    @EventHandler public void quit(PlayerQuitEvent e) {
        UUID id=e.getPlayer().getUniqueId();
        if(waterfront!=null) waterfront.leave(id);
        if(studio!=null) studio.leave(id);
        if(jobs!=null) jobs.drop(id);
        if(db!=null) db.forget(id);
        if(desk!=null) desk.close(id);
        if(reception!=null) reception.leave(id);
        camps.leave(id);
        checked.remove(id); transit.remove(id); travel.remove(id);
    }
    @EventHandler(priority=EventPriority.HIGH)
    public void button(PlayerInteractEvent e) {
        if(!active || e.getHand()!=org.bukkit.inventory.EquipmentSlot.HAND || !e.getAction().isRightClick()
            || e.getClickedBlock()==null || !playing(e.getPlayer())) return;
        var b=e.getClickedBlock();
        String label=atlas.at(b.getLocation());
        if(label==null) return;
        var s=routes.find(label);
        Player p=e.getPlayer();
        if(s!=null && Tag.BUTTONS.isTagged(b.getType())) {
            if(s.tower() && TowerKeys.click(this,p,s,b)) { e.setCancelled(true); return; }
            int[] a=s.button();
            int offset=b.getZ()-a[2];
            if(!s.tower() && camps.relic(s,b)) {
                e.setCancelled(true);
                if(runs.of(p)==null) desk.action(p,()->desk.rendezvous(p,s));
                else p.sendActionBar(net.kyori.adventure.text.Component.text("已在副本中，按本场目标继续。"));
                return;
            }
            if(b.getX()!=a[0] || b.getY()!=a[1] || (s.tower()?offset<0 || offset>6 || offset%3!=0:offset!=0)) {
                if(!s.tower()) { e.setCancelled(true); camps.hint(p,s,true); }
                return;
            }
            e.setCancelled(true);
            desk.site(p,s,offset/3,0);
        } else if(label.equals("guild") && (Tag.ALL_SIGNS.isTagged(b.getType()) || b.getType()==Material.BEACON)) {
            e.setCancelled(true);
            desk.action(p,()->{
                if(b.getX()==-36) market.board(p,0,0);
                else desk.home(p);
            });
        } else if(s!=null && Tag.ALL_SIGNS.isTagged(b.getType())) {
            e.setCancelled(true);
            if(!s.tower()) { camps.hint(p,s,true); return; }
            desk.action(p,()->{
                if(s.tower() && (b.getX()==-35 || b.getX()==-43)) desk.pocket(p,0);
                else if(runs.of(p)!=null) desk.trial(p);
                else desk.site(p,s,0,0);
            });
        } else if(b.getState(false) instanceof org.bukkit.block.Container) {
            if(isPublic(b)) return;
            if(gallery!=null && b.getType()==Material.BARREL && b.getX()==-45 && b.getY()==75 && b.getZ()>=-19 && b.getZ()<=-17) {
                e.setCancelled(true);
                desk.action(p,()->gallery.cabinet(p));
                return;
            }
            if(s!=null && !s.tower()) {
                if(CampGuide.publicBox(s,b)) {
                    p.sendActionBar(net.kyori.adventure.text.Component.text("共用箱 · 放入的东西其他人也能取走。"));
                    return;
                }
                if(CampGuide.furnace(s,b)) return;
                e.setCancelled(true);
                camps.hint(p,s,true);
                return;
            }
            e.setCancelled(true);
            if(runs.of(p)!=null) desk.trial(p); else desk.pocket(p,0);
        }
    }
    boolean isPublic(org.bukkit.block.Block b) {
        return b.getWorld()==world && b.getY()==75 && (b.getX()==-28 || b.getX()==-27)
            && Set.of(-20,-17,-14,-11).contains(b.getZ()) && b.getType()==Material.CHEST;
    }
    @Override public boolean onCommand(CommandSender sender,Command command,String label,String[] args) {
        if(!(sender instanceof Player p)) {
            sender.sendMessage("GUILD ready="+active+" installing="+installing+(active?" "+runs.stats():""));
            return true;
        }
        if(!allowed(p)) return true;
        desk.action(p,()->{
            if(args.length==1 && args[0].equalsIgnoreCase("trial")) desk.trial(p);
            else if(args.length==1 && args[0].equals("box")) desk.pocket(p,0);
            else if(args.length==1 && args[0].equals("status")) desk.diary(p);
            else if(args.length==1 && args[0].equals("board")) market.board(p,0,0);
            else if(args.length==1 && args[0].equals("jobs")) jobs.notices.index(p);
            else if(args.length==1 && args[0].equals("quests")) arcs.index(p,0);
            else if(args.length==1 && args[0].equals("leave")) runs.leave(p);
            else if(args.length==1 && waterfront!=null && waterfront.open(p,args[0])) return;
            else if(args.length==1 && studio!=null && studio.open(p,args[0])) return;
            else if(args.length==1 && routes.find(args[0])!=null) desk.site(p,routes.find(args[0]),0,0);
            else desk.home(p);
        });
        return true;
    }
}
