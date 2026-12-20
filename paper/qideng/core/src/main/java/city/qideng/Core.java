package city.qideng;

import city.qideng.Ledger.*;
import city.qideng.session.Session;
import static city.qideng.Ledger.Phase.*;
import java.io.File;
import java.util.*;
import java.util.logging.Level;
import org.bukkit.*;
import org.bukkit.block.Barrel;
import org.bukkit.command.*;
import org.bukkit.entity.*;
import org.bukkit.entity.memory.MemoryKey;
import org.bukkit.event.*;
import org.bukkit.event.entity.EntityDamageEvent;
import org.bukkit.event.block.BlockBreakEvent;
import org.bukkit.event.block.BlockExplodeEvent;
import org.bukkit.event.entity.EntityExplodeEvent;
import org.bukkit.event.inventory.InventoryMoveItemEvent;
import org.bukkit.event.inventory.InventoryOpenEvent;
import org.bukkit.event.player.*;
import org.bukkit.event.world.EntitiesUnloadEvent;
import org.bukkit.inventory.ItemStack;
import org.bukkit.persistence.PersistentDataType;
import org.bukkit.plugin.java.JavaPlugin;
import org.bukkit.scheduler.BukkitTask;

public final class Core extends JavaPlugin implements Listener {
    private BukkitTask timer;
    private Ledger book;
    private Resident r;
    private NamespacedKey packageId, role, epoch, withdrawn;
    private Lease lease;
    private int releases, ticks, stalled;
    private double best;
    private boolean failed, lab;
    private String fault = "";
    private record Lease(UUID body, long generation, String request) {}

    @Override public void onEnable() {
        packageId = new NamespacedKey(this, "parcel");
        withdrawn = new NamespacedKey(this, "last_withdrawal");
        role = new NamespacedKey(this, "resident");
        epoch = new NamespacedKey(this, "generation");
        lab = Boolean.getBoolean("qideng.lab") && "127.0.0.1".equals(Bukkit.getIp());
        try {
            getDataFolder().mkdirs();
            book = new Ledger(new File(getDataFolder(), "tea.db"));
            r = book.resident;
            r.generation++;
            if (book.open != null && (book.open.phase == IN_TRANSIT || book.open.phase == GIVING))
                book.open.uncertain = true;
            book.commit();
        } catch (Exception e) {
            fail(e);
            return;
        }
        Bukkit.getPluginManager().registerEvents(this, this);
        timer = Bukkit.getScheduler().runTaskTimer(this, () -> {
            try { if (lease != null) tick(lease); }
            catch (Exception e) { fail(e); }
        }, 4, 4);
        getLogger().info(status());
    }

    private void fail(Exception e) {
        failed = true;
        getLogger().log(Level.SEVERE, "Stopped to protect pending orders", e);
        Bukkit.getPluginManager().disablePlugin(this);
    }

    @Override public void onDisable() {
        if (timer != null) timer.cancel();
        try {
            stop("DISABLE");
            getLogger().info("closed " + status());
        } finally {
            if (book != null) try { book.close(); }
            catch (Exception e) { getLogger().log(Level.SEVERE, "Closing ledger", e); }
        }
    }

    private String status() {
        long tasks = Bukkit.getScheduler().getPendingTasks().stream()
            .filter(task -> task.getOwner() == this && !task.isCancelled()).count();
        return "QD version=" + getPluginMeta().getVersion() + " tasks=" + tasks
            + " active=" + (lease == null ? 0 : 1) + " releases=" + releases
            + " pending=" + (book == null || book.open == null ? "none" : book.open.phase);
    }

    private Villager citizen(UUID id) {
        return id != null && Bukkit.getEntity(id) instanceof Villager v && v.isValid() ? v : null;
    }

    private void mark(Villager v) {
        var pdc = v.getPersistentDataContainer();
        pdc.set(role, PersistentDataType.STRING, r.characterId);
        pdc.set(epoch, PersistentDataType.LONG, r.generation);
    }

    private boolean current(Lease expected) {
        return expected != null && expected.equals(lease) && expected.body.equals(r.body)
            && expected.generation == r.generation && book.open != null
            && expected.request.equals(book.open.request);
    }

    private void stop(String reason) {
        if (lease == null) return;
        Villager v = citizen(lease.body);
        boolean ours = owns(v, lease);
        lease = null;
        releases++;
        r.generation++;
        if (ours) {
            v.getPathfinder().stopPathfinding();
            mark(v);
        }
        if (!failed) {
            if (book.open != null) book.open.reason = reason;
            book.commit();
        }
        getLogger().info("release=" + reason + " generation=" + r.generation
            + " active=0 schedule=" + (v != null && v.hasAI() && v.isAware() ? "vanilla" : "unavailable"));
    }

    private boolean owns(Villager v, Lease expected) {
        return v != null && expected.body.equals(v.getUniqueId())
            && r.characterId.equals(v.getPersistentDataContainer().get(role, PersistentDataType.STRING))
            && v.getPersistentDataContainer().getOrDefault(epoch, PersistentDataType.LONG, -1L) == expected.generation;
    }

    private boolean atStall(Location l) {
        return l != null && r.stall != null && l.getWorld().getUID().equals(r.stall.world())
            && l.getBlockX() == r.stall.x() && l.getBlockY() == r.stall.y() && l.getBlockZ() == r.stall.z();
    }

    @EventHandler(ignoreCancelled=true) public void open(InventoryOpenEvent e) {
        if (atStall(e.getInventory().getLocation())
                && (book.open != null || !(e.getPlayer() instanceof Player p) || !Session.ready(p)
                    || !p.hasPermission("qideng.admin"))) e.setCancelled(true);
    }
    @EventHandler(ignoreCancelled=true) public void hopper(InventoryMoveItemEvent e) {
        if (atStall(e.getSource().getLocation()) || atStall(e.getDestination().getLocation())) e.setCancelled(true);
    }
    @EventHandler(ignoreCancelled=true) public void protect(BlockBreakEvent e) {
        if (atStall(e.getBlock().getLocation())) e.setCancelled(true);
    }
    @EventHandler(ignoreCancelled=true) public void protect(EntityExplodeEvent e) {
        e.blockList().removeIf(block -> atStall(block.getLocation()));
    }
    @EventHandler(ignoreCancelled=true) public void protect(BlockExplodeEvent e) {
        e.blockList().removeIf(block -> atStall(block.getLocation()));
    }

    @EventHandler public void unload(EntitiesUnloadEvent event) {
        if (lease == null && !lab) return;
        for (Entity e : event.getEntities()) {
            if (e.getUniqueId().equals(r.body)) {
                if (lease != null) stop("UNLOAD");
                getLogger().info("QD body unloaded active=0");
                break;
            }
        }
    }

    @EventHandler(priority=EventPriority.MONITOR, ignoreCancelled=true)
    public void hurt(EntityDamageEvent e) {
        if (lease != null && e.getEntity().getUniqueId().equals(r.body) && e.getFinalDamage() > 0)
            stop("DANGER");
    }

    @EventHandler public void quit(PlayerQuitEvent e) {
        if (e.getPlayer().getUniqueId().equals(r.partner)) stop("OFFLINE");
    }

    @EventHandler public void world(PlayerChangedWorldEvent e) {
        if (e.getPlayer().getUniqueId().equals(r.partner)) stop("WORLD");
    }

    private static double distance(Entity e, Location pos) {
        return e.getWorld().equals(pos.getWorld()) ? e.getLocation().distance(pos) : Double.POSITIVE_INFINITY;
    }

    private String invite(Player p, String who) {
        if (!p.getUniqueId().equals(r.partner)) return "DENIED";
        boolean keeper = who.equals("keeper");
        if (!keeper && !who.equals("medic")) return "UNKNOWN";
        Villager v = citizen(keeper ? r.keeper : r.body);
        if (v == null || distance(v, p.getLocation()) > 8) return "NOT_NEAR";
        if (keeper) return "REFUSED 我今晚要看守渡口。";
        if (r.together) return "TOGETHER";
        long now = System.currentTimeMillis();
        if (r.meetings == 0 && r.laterUntil == 0) {
            r.laterUntil = now + 2000;
            book.commit();
        }
        if (now < r.laterUntil) return "LATER 等我配完这剂药，两秒后再来吧。";
        r.together = true;
        r.meetings++;
        book.commit();
        return "ACCEPTED 我去茶摊，稍后回来找你。";
    }

    private String player(Player p, String[] a) {
        if (a.length == 2 && a[0].equals("invite")) return invite(p, a[1]);
        if (!p.getUniqueId().equals(r.partner) || !r.together) return "DENIED";
        if (a.length == 1 && a[0].equals("part")) {
            r.together = false;
            r.departures++;
            if (book.open != null && book.open.phase == RESERVED) {
                book.open.phase = CANCELLED;
                book.open.settledCredit = r.credit;
            }
            stop("REVOKED");
            book.commit();
            return "PARTED";
        }
        if (a.length != 3 || !a[0].equals("order") || !a[1].matches("[A-Za-z0-9_-]{1,36}"))
            return "USAGE /qd order <request> <recipient>";
        String id = a[1];
        String fingerprint = "medic/tea/bread/2/" + r.stall + "/" + p.getUniqueId();
        Order o = book.get(id);
        if (!a[2].equals(p.getName()) || (o != null && !o.fingerprint.equals(fingerprint)))
            return o != null ? "CONFLICT" : "DENIED";
        if (o != null && (o.phase == DELIVERED || o.phase == CANCELLED)) return receipt(o);
        if (lease != null || (book.open != null && !book.open.request.equals(id)))
            return o == null ? "BUSY" : receipt(o);
        if (!p.getWorld().getUID().equals(r.stall.world())) return "WORLD";
        if (r.stall.loaded() == null) return "UNLOADED";
        if (o == null) {
            if (!counterMatches(r.lastTaken)) return "COUNTER_CHANGED";
            ItemStack stock = source();
            if (!ItemStack.of(Material.BREAD, 2).equals(stock)) return "STOCK";
            o = new Order();
            o.request = id;
            o.recipient = p.getUniqueId();
            o.token = UUID.randomUUID().toString();
            o.fingerprint = fingerprint;
            o.before = Order.encode(stock);
            ItemStack tagged = stock.clone();
            String token = o.token;
            tagged.editPersistentDataContainer(data -> data.set(packageId, PersistentDataType.STRING, token));
            o.parcel = Order.encode(tagged);
            book.open = o;
            book.commit();
            audit(o, p);
        } else {
            o = Objects.requireNonNull(book.open);
            if (o.uncertain && (!counterMatches(o.token) || !empty(source()))) {
                reconcile(o);
                return receipt(o);
            }
            if (o.phase == GIVING && count(o, p) == 2 && exact(o.stack(), p.getInventory().getItem(o.slot))) {
                finish(o, p);
                return receipt(o);
            }
            if (o.phase == RECONCILE || o.phase == TAKING || o.phase == GIVING
                    || (o.phase == IN_TRANSIT && o.uncertain && count(o,p) != 0)) {
                reconcile(o);
                return receipt(o);
            }
            o.uncertain = false;
        }
        Villager v = citizen(r.body);
        if (v == null) return "BODY_UNAVAILABLE";
        r.generation++;
        mark(v);
        lease = new Lease(r.body, r.generation, id);
        ticks = stalled = 0;
        best = Double.MAX_VALUE;
        book.commit();
        if (pause("before")) return "PAUSED";
        return receipt(o);
    }

    private String receipt(Order o) {
        return "order=" + o.request + " phase=" + o.phase
            + " credit=" + (o.phase == DELIVERED || o.phase == CANCELLED ? o.settledCredit : r.credit);
    }

    private Barrel barrel() {
        Location loc = r.stall.loaded();
        return loc != null && loc.getBlock().getState() instanceof Barrel b ? b : null;
    }
    private ItemStack source() {
        Barrel b = barrel();
        return b == null ? null : b.getInventory().getItem(0);
    }

    private boolean counterMatches(String token) {
        Barrel b = barrel();
        return b != null && Objects.equals(token, b.getPersistentDataContainer().get(withdrawn, PersistentDataType.STRING));
    }
    private boolean empty(ItemStack item) { return item == null || item.isEmpty(); }
    private boolean exact(ItemStack expected, ItemStack item) {
        return expected.equals(item) && expected.getAmount() == 2;
    }

    private int count(Order o, Player p) {
        int total = 0;
        for (ItemStack s : p.getInventory().getContents()) {
            if (!empty(s) && o.token.equals(s.getPersistentDataContainer().get(packageId, PersistentDataType.STRING)))
                total += s.getAmount();
        }
        return total;
    }

    private void audit(Order o, Player p) {
        ItemStack s = source();
        int n = barrel() == null ? -1 : empty(s) ? 0 : s.getAmount();
        int transit = o.phase == IN_TRANSIT ? o.stack().getAmount() : 0;
        getLogger().info(String.format(Locale.ROOT,
            "QD %s stock=%d/%d/%d pickup=%.2f arrival=%.2f", receipt(o), n, transit, count(o,p), o.pickup, o.arrival));
    }

    private boolean pause(String window) {
        if (!lab || !window.equals(fault)) return false;
        fault = "";
        stop("INTERRUPT_" + window);
        return true;
    }

    private void reconcile(Order o) {
        o.phase = RECONCILE;
        book.commit();
        stop("RECONCILE");
    }

    private void take(Order o, Player p, double d) {
        Barrel b = barrel();
        if (b == null || !counterMatches(r.lastTaken) || !exact(ItemStack.deserializeBytes(
                Base64.getDecoder().decode(o.before)), source()) || !b.getInventory().getViewers().isEmpty()) {
            stop("STOCK_CHANGED");
            return;
        }
        o.pickup = d;
        o.phase = TAKING;
        book.commit();
        // Mutate the item and its withdrawal marker in the same block entity snapshot.
        b.getSnapshotInventory().setItem(0, null);
        b.getPersistentDataContainer().set(withdrawn, PersistentDataType.STRING, o.token);
        if (!b.update(false, false) || !empty(source()) || !counterMatches(o.token)) { reconcile(o); return; }
        // Single-counter pilot. Flush the source before enabling a separate player save.
        long start = System.nanoTime();
        b.getWorld().save(true);
        if (lab) getLogger().info("QD source flush_ms=" + (System.nanoTime() - start) / 1_000_000);
        if (!empty(source()) || !counterMatches(o.token)) { reconcile(o); return; }
        r.lastTaken = o.token;
        o.phase = IN_TRANSIT;
        book.commit();
        audit(o, p);
        best = Double.MAX_VALUE;
        stalled = 0;
        pause("transit");
    }

    private void give(Order o, Player p, double d) {
        if (count(o,p) != 0) { reconcile(o); return; }
        int slot = p.getInventory().firstEmpty();
        if (slot < 0) { stop("FULL"); return; }
        o.slot = slot;
        o.arrival = d;
        o.phase = GIVING;
        book.commit();
        p.getInventory().setItem(slot, o.stack());
        p.saveData();
        if (pause("after")) return;
        if (count(o,p) != 2 || !exact(o.stack(), p.getInventory().getItem(slot))) { reconcile(o); return; }
        finish(o,p);
    }

    private void finish(Order o, Player p) {
        if (o != book.open || o.phase != GIVING) throw new IllegalStateException("stale settlement");
        o.phase = DELIVERED;
        o.reason = "CONFIRMED";
        o.settledCredit = ++r.credit;
        book.commit();
        audit(o, p);
        stop("DELIVERED");
        p.sendMessage("药师送来了两份面包。订单 " + o.request + " 已签收。");
    }

    private void tick(Lease expected) {
        if (!current(expected)) return;
        Order o = book.open;
        Villager v = citizen(r.body);
        Player p = Bukkit.getPlayer(o.recipient);
        if (!r.together || !o.recipient.equals(r.partner)) { stop("REVOKED"); return; }
        if (p == null || !p.isOnline() || p.isDead() || !Session.ready(p)) { stop("OFFLINE"); return; }
        if (!owns(v, expected)) {
            stop("BODY_UNAVAILABLE"); return;
        }
        if (!v.getWorld().equals(p.getWorld()) || !v.getWorld().getUID().equals(r.stall.world())) {
            stop("WORLD"); return;
        }
        if (v.isTrading() || v.isSleeping() || !v.isAware() || !v.hasAI()) { stop("VANILLA_BUSY"); return; }
        if (v.getMemory(MemoryKey.HEARD_BELL_TIME) != null || v.getMemory(MemoryKey.HIDING_PLACE) != null) {
            stop("VANILLA_ALARM"); return;
        }
        if (v.getFireTicks() > 0 || Boolean.TRUE.equals(v.getMemory(MemoryKey.IS_PANICKING))
                || v.getNoDamageTicks() > 0) { stop("DANGER"); return; }
        if (++ticks > 150) { stop("TIMEOUT"); return; }
        boolean collect = o.phase == RESERVED;
        Location destination = collect ? r.stall.loaded() : p.getLocation();
        if (destination == null) { stop("UNLOADED"); return; }
        if (distance(v, p.getLocation()) > 48) { stop("OUT_OF_RANGE"); return; }
        if (collect) destination.add(.5, 0, .5);
        double d = distance(v, destination);
        if (d <= 1.5) {
            v.getPathfinder().stopPathfinding();
            if (collect) take(o, p, d);
            else if (o.phase == IN_TRANSIT) give(o, p, d);
            else reconcile(o);
            return;
        }
        if (d > 48) { stop("OUT_OF_RANGE"); return; }
        if (d + .1 < best) { best = d; stalled = 0; }
        else if (++stalled >= 25) { stop("STALLED"); return; }
        var path = v.getPathfinder();
        if (!path.hasPath() || ticks % 3 == 1) {
            boolean started = path.moveTo(destination, 1.0);
            if (ticks == 1 || !started && stalled == 10)
                getLogger().info(String.format(Locale.ROOT,"QD path started=%s distance=%.2f", started, d));
            if (!started && stalled >= 10) stop("NO_PATH");
        }
    }

    private Villager selected(CommandSender sender, String selector) {
        var list = Bukkit.selectEntities(sender, selector);
        if (list.size() != 1 || !(list.getFirst() instanceof Villager v) || !v.isValid())
            throw new IllegalArgumentException("one loaded villager required");
        if (v.getPersistentDataContainer().has(new NamespacedKey("qidengresidents", "resident")))
            throw new IllegalArgumentException("already managed by residents");
        return v;
    }

    private String admin(CommandSender sender, String[] a) {
        if (!sender.hasPermission("qideng.admin")) return "DENIED";
        if (a[0].equals("bind") && a.length == 8 && book.open == null && !r.together) {
            Villager v = selected(sender, a[1]);
            Villager k = selected(sender, a[2]);
            Player p = Bukkit.getPlayerExact(a[3]);
            Station station = new Station(v.getWorld().getUID(), Integer.parseInt(a[4]),
                Integer.parseInt(a[5]), Integer.parseInt(a[6]));
            if (p == null || !Session.ready(p) || !v.getWorld().equals(p.getWorld()) || !v.getWorld().equals(k.getWorld())
                    || v.equals(k) || station.loaded() == null || !(station.loaded().getBlock().getState() instanceof Barrel)
                    || !a[7].equals("confirm")) return "INVALID_BIND";
            if (r.partner != null && !p.getUniqueId().equals(r.partner)) return "DIFFERENT_PARTNER";
            if (r.stall != null && !r.stall.equals(station)) return "DIFFERENT_STALL";
            r.stall = station;
            r.keeper = k.getUniqueId();
            r.partner = p.getUniqueId();
            replace(v);
            return "BOUND";
        }
        if (a[0].equals("switch") && a.length == 2 && r.body != null) {
            Villager v = selected(sender, a[1]);
            if (!v.getWorld().getUID().equals(r.stall.world()) || v.getUniqueId().equals(r.keeper)) return "INVALID_BODY";
            Lease old = lease;
            stop("HANDOFF");
            replace(v);
            if (lab && old != null) Bukkit.getScheduler().runTaskLater(this, () -> {
                tick(old);
                getLogger().info("QD stale rejected=" + !current(old));
            }, 10);
            return "SWITCHED";
        }
        if (a[0].equals("inspect") && a.length == 1) {
            var v = citizen(r.body);
            return "profile=" + r.profession + " skills=" + r.skills + " meetings=" + r.meetings
                + " departures=" + r.departures + " permission=" + r.together + " credit=" + r.credit
                + " loaded=" + (v != null) + " stall=" + (r.stall != null && r.stall.loaded() != null)
                + " active=" + (lease != null) + " vanilla=" + (v != null && v.hasAI() && v.isAware())
                + " panic=" + (v != null && Boolean.TRUE.equals(v.getMemory(MemoryKey.IS_PANICKING)));
        }
        if (lab && a[0].equals("pause") && a.length == 2 && Set.of("before","transit","after").contains(a[1])) {
            fault = a[1];
            return "ARMED";
        }
        return "USAGE /qd invite medic|keeper, /qd order <id> <recipient>, /qd part";
    }

    private void replace(Villager v) {
        Villager old = citizen(r.body);
        if (old != null) {
            old.getPersistentDataContainer().remove(role);
            old.getPersistentDataContainer().remove(epoch);
        }
        r.body = v.getUniqueId();
        r.generation++;
        mark(v);
        book.commit();
    }

    @Override public boolean onCommand(CommandSender sender, Command command, String label, String[] args) {
        if (sender instanceof Player p && !Session.ready(p)) return true;
        String response;
        try {
            if (args.length == 0 || args[0].equals("status")) response = status();
            else if (sender instanceof Player p && Set.of("invite","part","order").contains(args[0]))
                response = player(p, args);
            else response = admin(sender, args);
        } catch (IllegalArgumentException e) {
            response = "INVALID_ARGUMENT";
        } catch (Exception e) {
            fail(e);
            response = "UNAVAILABLE";
        }
        if (lab && sender instanceof Player) getLogger().info("QD reply " + response);
        sender.sendMessage(response);
        return true;
    }
}
