package city.qideng.frontier;

import city.qideng.session.Session;
import io.papermc.paper.event.player.PlayerTradeEvent;
import java.io.IOException;
import java.nio.file.Files;
import java.sql.*;
import java.util.*;
import java.util.function.BooleanSupplier;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.NamedTextColor;
import org.bukkit.*;
import org.bukkit.entity.Player;
import org.bukkit.entity.Villager;
import org.bukkit.entity.Villager.Profession;
import org.bukkit.entity.memory.MemoryKey;
import org.bukkit.event.*;
import org.bukkit.event.entity.CreatureSpawnEvent;
import org.bukkit.inventory.ItemStack;
import org.bukkit.inventory.MerchantRecipe;
import org.bukkit.persistence.PersistentDataType;
import org.bukkit.plugin.java.JavaPlugin;
import org.bukkit.scheduler.BukkitTask;

/** Persistent, single-assignment village homes. A missing resident is never a request to respawn. */
final class Villages implements Listener {
    private record Artisan(String name, Material product, String speciality) {}
    private static final Artisan[][] ROSTER = {
        {
            new Artisan("沈穗 · 稻香铺掌柜", Material.BAMBOO_MOSAIC, "稻香竹席"),
            new Artisan("柳墨 · 藏书楼校书", Material.BROWN_CANDLE, "松烟书烛"),
            new Artisan("陆川 · 绘舆坊图师", Material.FLOWER_POT, "青泥笔筒"),
            new Artisan("江舟 · 鱼行东家", Material.LILY_PAD, "清塘荷叶"),
            new Artisan("温兰 · 药庐郎中", Material.BLUE_ORCHID, "露华兰")
        },
        {
            new Artisan("千代 · 染织屋织手", Material.CYAN_CARPET, "浅葱织毯"),
            new Artisan("青岚 · 矢铺匠人", Material.BAMBOO_TRAPDOOR, "竹格小窗"),
            new Artisan("汐子 · 鱼市仲买", Material.SEA_PICKLE, "潮间灯草"),
            new Artisan("雪乃 · 革屋职人", Material.ITEM_FRAME, "枫纹挂框"),
            new Artisan("枫太 · 锻冶屋师傅", Material.CHERRY_SIGN, "樱木铭牌")
        },
        {
            new Artisan("艾妲 · 甲胄工坊主", Material.IRON_BARS, "钟楼花窗"),
            new Artisan("奥托 · 熏肉坊主", Material.CAMPFIRE, "山毛榉炉火"),
            new Artisan("伊莎 · 石刻师", Material.CHISELED_STONE_BRICKS, "旧城雕砖"),
            new Artisan("鲁本 · 铁匠铺师傅", Material.LANTERN, "工坊风灯"),
            new Artisan("莉娅 · 书院典藏员", Material.WHITE_CANDLE, "圣堂白烛")
        }
    };

    private final JavaPlugin plugin;
    private final NamespacedKey home, craft, stockDay;
    private final Map<String, UUID> homes = new HashMap<>();
    private record Room(String key,int x,int z) {
        boolean inside(Location pos) {
            return Math.abs(pos.getBlockX()-x)<=3 && Math.abs(pos.getBlockZ()-z)<=3;
        }
    }
    private final Map<UUID,Room> rooms = new HashMap<>();
    private record Greeting(Villager body,Player visitor,int start,BooleanSupplier pending) {}
    private final Map<UUID,Greeting> listening = new HashMap<>();
    private final Set<String> registeredJobs = new HashSet<>();
    private Connection db;
    private BukkitTask timer;
    private int born, tradeEvents, refills;

    Villages(JavaPlugin plugin) {
        this.plugin = plugin;
        home = new NamespacedKey(plugin, "worker");
        craft = new NamespacedKey(plugin, "speciality");
        stockDay = new NamespacedKey(plugin, "stock_day");
    }

    void start() {
        if (timer != null) return;
        try {
            var folder = Files.createDirectories(plugin.getDataFolder().toPath());
            db = DriverManager.getConnection("jdbc:sqlite:" + folder.resolve("workers.db").toAbsolutePath());
            try (var stmt = db.createStatement()) {
                stmt.execute("PRAGMA synchronous=FULL");
                stmt.execute("CREATE TABLE IF NOT EXISTS homes (site TEXT PRIMARY KEY, body TEXT UNIQUE NOT NULL,"
                        + " profession TEXT NOT NULL)");
                try (var rows = stmt.executeQuery("SELECT site,body,profession FROM homes")) {
                    while (rows.next()) {
                        index(rows.getString(1), UUID.fromString(rows.getString(2)));
                        registeredJobs.add(rows.getString(3));
                    }
                }
            }
        } catch (SQLException | IOException | IllegalArgumentException e) {
            plugin.getLogger().severe("Village registry unavailable, no villagers will be created");
            close();
            return;
        }
        Bukkit.getPluginManager().registerEvents(this, plugin);
        timer = Bukkit.getScheduler().runTaskTimer(plugin, this::visit, 20, 20);
    }

    void close() {
        if (timer != null) timer.cancel();
        timer = null;
        listening.clear();
        HandlerList.unregisterAll(this);
        if (db != null) {
            try { db.close(); }
            catch (SQLException ex) { plugin.getLogger().warning("Village registry close failed"); }
            db = null;
        }
    }

    private static Profession job(Material block) {
        return switch (block) {
            case COMPOSTER -> Profession.FARMER;
            case LECTERN -> Profession.LIBRARIAN;
            case CARTOGRAPHY_TABLE -> Profession.CARTOGRAPHER;
            case BARREL -> Profession.FISHERMAN;
            case BREWING_STAND -> Profession.CLERIC;
            case LOOM -> Profession.SHEPHERD;
            case FLETCHING_TABLE -> Profession.FLETCHER;
            case CAULDRON -> Profession.LEATHERWORKER;
            case SMITHING_TABLE -> Profession.TOOLSMITH;
            case BLAST_FURNACE -> Profession.ARMORER;
            case SMOKER -> Profession.BUTCHER;
            case STONECUTTER -> Profession.MASON;
            case GRINDSTONE -> Profession.WEAPONSMITH;
            default -> throw new IllegalArgumentException("Unsupported workstation");
        };
    }

    String house(Villager body) {
        if (timer == null || !body.getScoreboardTags().contains("qd_worker")) return null;
        String key = body.getPersistentDataContainer().get(home, PersistentDataType.STRING);
        String prefix = body.getWorld().getUID() + ":";
        return key != null && key.startsWith(prefix) && body.getUniqueId().equals(homes.get(key))
            ? key.substring(prefix.length()) : null;
    }

    private void index(String key,UUID id) {
        var parts=key.split(":");
        if(parts.length!=3) throw new IllegalArgumentException("invalid workshop key");
        rooms.put(id,new Room(key,Integer.parseInt(parts[1]),Integer.parseInt(parts[2])));
        homes.put(key,id);
    }
    private boolean attentive(Villager v,Player p) {
        var room=rooms.get(v.getUniqueId());
        return room!=null && v.isValid() && v.isTicking() && !v.isDead()
            && !v.isTrading() && !v.isSleeping() && !v.isInsideVehicle() && v.getNoDamageTicks()==0
            && !Boolean.TRUE.equals(v.getMemory(MemoryKey.IS_PANICKING))
            && room.inside(v.getLocation()) && house(v)!=null
            && p.isOnline() && !p.isDead() && p.getWorld()==v.getWorld()
            && p.getGameMode()!=GameMode.SPECTATOR && Session.ready(p)
            && p.getLocation().distanceSquared(v.getLocation())<=16
            && p.canSee(v) && p.hasLineOfSight(v) && v.hasLineOfSight(p);
    }
    boolean listen(Villager v,Player p,BooleanSupplier pending) {
        if(!attentive(v,p)) return false;
        var pause=new Greeting(v,p,Bukkit.getCurrentTick(),pending);
        listening.put(v.getUniqueId(),pause);
        faceVisitor(pause);
        return listening.get(v.getUniqueId())==pause;
    }
    private boolean keepListening(Greeting pause) {
        // Maximum six seconds of local inference. A delivered greeting has its own three-second window.
        return Bukkit.getCurrentTick()-pause.start<(pause.pending==null?60:120)
            && attentive(pause.body,pause.visitor)
            && (pause.pending==null || pause.pending.getAsBoolean());
    }
    // Suppress only new paths. No frozen AI flag, teleport or persisted villager state.
    private void faceVisitor(Greeting pause) {
        var v=pause.body;
        var key=v.getUniqueId();
        if(listening.get(key)!=pause) return;
        if(!keepListening(pause)) {
            listening.remove(key,pause);
            return;
        }
        if(v.getPathfinder().hasPath()) v.getPathfinder().stopPathfinding();
        v.lookAt(pause.visitor);
        Bukkit.getScheduler().runTaskLater(plugin,()->faceVisitor(pause),2);
    }
    // The vanilla brain still owns trading, work, sleeping and POIs. A distant bell, empty bed
    // or another shop must not lure a keeper away from the only registered site for that UUID.
    @EventHandler(ignoreCancelled=true)
    public void shopPath(com.destroystokyo.paper.event.entity.EntityPathfindEvent event) {
        if(!(event.getEntity() instanceof Villager v) || !Frontier.managed(v.getWorld())) return;
        var room=rooms.get(v.getUniqueId());
        var pause=listening.get(v.getUniqueId());
        if(pause!=null && (pause.body!=v || !keepListening(pause))) listening.remove(v.getUniqueId(),pause);
        if(room!=null && room.key.equals(v.getPersistentDataContainer().get(home,PersistentDataType.STRING))
                && (!room.inside(event.getLoc()) || listening.containsKey(v.getUniqueId()))) event.setCancelled(true);
    }
    boolean attend(Villager v,boolean counter) {
        var room=rooms.get(v.getUniqueId());
        if(room==null || v.isTrading() || !v.isTicking() || v.isSleeping() || v.isInsideVehicle()) return false;
        for(Site site:Layout.near(v.getWorld().getSeed(),room.x,room.z)) {
            if(site.kind()!=Kind.HOME || site.x()!=room.x || site.z()!=room.z) continue;
            int[] cell=counter?site.at(-1,1,0):Layout.worker(site);
            if(!loaded(v.getWorld(),cell)) return false;
            var to=new Location(v.getWorld(),cell[0]+.5,cell[1],cell[2]+.5);
            if(!to.getBlock().isEmpty() || !to.getBlock().getRelative(0,1,0).isEmpty()
                    || !to.getBlock().getRelative(0,-1,0).getType().isSolid()) return false;
            listening.remove(v.getUniqueId());
            return v.getLocation().distanceSquared(to)<1 || v.getPathfinder().moveTo(to,.65);
        }
        return false;
    }
    private void visit() {
        for (var player : Bukkit.getOnlinePlayers()) {
            World w = player.getWorld();
            if (!Frontier.managed(w) || !player.isValid() || player.isDead()
                    || player.getGameMode() == GameMode.SPECTATOR || player.hasMetadata("NPC")
                    || !Session.ready(player)) continue;
            var loc = player.getLocation();
            for (Site site : Layout.near(w.getSeed(), loc.getBlockX(), loc.getBlockZ())) {
                if (site.kind() != Kind.HOME) continue;
                String key = w.getUID() + ":" + site.x() + ":" + site.z();
                int[] feet = Layout.worker(site), station = Layout.station(site);
                var pos = new Location(w, feet[0] + .5, feet[1], feet[2] + .5);
                if (pos.distanceSquared(loc) > 3600 || !loaded(w, feet) || !loaded(w, station)) continue;
                Material block = Homes.station(site.style(), site.job());
                var desk = w.getBlockAt(station[0], station[1], station[2]);
                if (homes.containsKey(key)) {
                    if(desk.getType()==block && Bukkit.getEntity(homes.get(key)) instanceof Villager v
                            && v.getWorld()==w && v.isValid()
                            && key.equals(v.getPersistentDataContainer().get(home, PersistentDataType.STRING))) {
                        if(v.isCollidable()) v.setCollidable(false);
                        if(rooms.get(v.getUniqueId()).inside(v.getLocation())) replenish(v);
                        else if(v.getLocation().distanceSquared(pos)<32*32 && !v.getPathfinder().hasPath())
                            attend(v,false);
                    }
                    continue;
                }
                if (desk.getType() == Material.WAXED_CHISELED_COPPER) {
                    var data = block.createBlockData();
                    if (data instanceof org.bukkit.block.data.Directional d
                            && d.getFaces().contains(org.bukkit.block.BlockFace.EAST))
                        d.setFacing(org.bukkit.block.BlockFace.EAST);
                    desk.setBlockData(data,false);
                }
                if (desk.getType() != block
                        || !w.getBlockAt(feet[0], feet[1] - 1, feet[2]).isSolid()
                        || !pos.getBlock().getType().isAir()
                        || !w.getBlockAt(feet[0], feet[1] + 1, feet[2]).getType().isAir()) continue;
                try {
                    create(site, key, pos, job(block));
                } catch (RuntimeException e) {
                    plugin.getLogger().severe("Village creation stopped for reconciliation: " + e.getClass().getSimpleName());
                    close();
                    return;
                }
            }
        }
    }

    private static boolean loaded(World w, int[] pos) {
        return w.isChunkLoaded(pos[0] >> 4, pos[2] >> 4);
    }

    private void create(Site site, String key, Location pos, Profession profession) {
        Artisan artisan = ROSTER[site.style()][site.job()];
        Villager v = pos.getWorld().spawn(pos, Villager.class, CreatureSpawnEvent.SpawnReason.CUSTOM, false, worker -> {
            worker.setAdult();
            worker.setInvulnerable(true);
            worker.setCollidable(false);
            worker.setPersistent(true);
            worker.setPersistenceRequired(true);
            worker.setProfession(profession);
            worker.setVillagerExperience(1);
            worker.customName(Component.text(artisan.name(), NamedTextColor.YELLOW));
            worker.getPersistentDataContainer().set(home, PersistentDataType.STRING, key);
            worker.addScoreboardTag("qd_worker");
            worker.addScoreboardTag("qd_worker_" + site.style() + "_" + site.job());
            // Spawn initializers run before insertion into the world. Commit first, including on crash:
            // cancelled spawns, missing chunks, conversions and deaths never cause a second allocation.
            register(key, worker.getUniqueId(), profession.getKey().getKey());
        });
        if (!v.isValid()) {
            plugin.getLogger().warning("Village spawn cancelled; reservation retained for reconciliation");
            return;
        }
        born++;
        // The vanilla brain is free to release this memory and seek a different POI.
        int[] station = Layout.station(site);
        v.setMemory(MemoryKey.JOB_SITE, new Location(pos.getWorld(),station[0],station[1],station[2]));
        var offers = new ArrayList<>(v.getRecipes());
        var result = ItemStack.of(artisan.product());
        result.editMeta(meta -> {
            meta.customName(Component.text(artisan.speciality(), NamedTextColor.AQUA));
            meta.getPersistentDataContainer().set(craft, PersistentDataType.STRING, site.style() + "/" + site.job());
        });
        var local = new MerchantRecipe(result, 0, 4, false, 0, 0f, true);
        local.addIngredient(ItemStack.of(Material.EMERALD));
        offers.add(local);
        v.setRecipes(offers);
        v.getPersistentDataContainer().set(stockDay, PersistentDataType.LONG, v.getWorld().getFullTime()/24000);
    }

    // Vanilla owns normal trades. If POI memory was released, protect the daily local supply
    // without changing other recipes, prices or an open menu. No catch-up for missed days.
    private void replenish(Villager v) {
        long today = v.getWorld().getFullTime()/24000;
        var data = v.getPersistentDataContainer();
        if (v.isTrading() || data.getOrDefault(stockDay, PersistentDataType.LONG, -1L)>=today) return;
        data.set(stockDay, PersistentDataType.LONG, today);
        for(int i=0;i<v.getRecipeCount();i++) {
            var offer=v.getRecipe(i);
            if (!offer.getResult().getPersistentDataContainer().has(craft, PersistentDataType.STRING)) continue;
            if (offer.getUses()>0) {
                offer.setUses(0);
                v.setRecipe(i,offer);
                refills++;
            }
            return;
        }
    }

    private void register(String key, UUID id, String profession) {
        try (var insert = db.prepareStatement("INSERT INTO homes(site,body,profession) VALUES(?,?,?)")) {
            insert.setString(1, key);
            insert.setString(2, id.toString());
            insert.setString(3, profession);
            insert.executeUpdate();
        } catch (SQLException e) {
            throw new IllegalStateException("No village reservation", e);
        }
        index(key,id);
        registeredJobs.add(profession);
    }

    @EventHandler(priority = EventPriority.HIGHEST, ignoreCancelled = true)
    public void checkTrade(PlayerTradeEvent event) {
        if (Frontier.managed(event.getMerchant().getWorld()) && !Session.ready(event.getPlayer()))
            event.setCancelled(true);
    }

    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void traded(PlayerTradeEvent event) {
        if (!(event.getMerchant() instanceof Villager v) || !Frontier.managed(v.getWorld())) return;
        String key = v.getPersistentDataContainer().get(home, PersistentDataType.STRING);
        if (key != null && v.getUniqueId().equals(homes.get(key))) tradeEvents++;
    }

    String status() {
        int loaded = 0, offers = 0, special = 0, working = 0;
        Set<Profession> jobs = new HashSet<>();
        for (var record : homes.entrySet()) {
            if (!(Bukkit.getEntity(record.getValue()) instanceof Villager v) || !v.isValid()
                    || !Frontier.managed(v.getWorld()) || !record.getKey().equals(
                    v.getPersistentDataContainer().get(home, PersistentDataType.STRING))) continue;
            loaded++;
            jobs.add(v.getProfession());
            if (v.getMemory(MemoryKey.JOB_SITE) != null) working++;
            for (var recipe : v.getRecipes()) {
                offers++;
                if (recipe.getResult().getPersistentDataContainer().has(craft, PersistentDataType.STRING)) special++;
            }
        }
        return "homes=" + homes.size() + " workers=" + loaded + " professions=" + jobs.size()
                + " offers=" + offers + " specialties=" + special + " jobsites=" + working
                + " born=" + born + " tradeEvents=" + tradeEvents + " registeredJobs=" + registeredJobs.size()
                + " refills=" + refills + " listening=" + listening.size()
                + " awaiting=" + listening.values().stream().filter(p->p.pending!=null).count();
    }
}
