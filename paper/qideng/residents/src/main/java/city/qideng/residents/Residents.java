package city.qideng.residents;

import city.qideng.session.Session;
import com.destroystokyo.paper.event.server.ServerTickEndEvent;
import java.io.IOException;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.ConcurrentLinkedQueue;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import net.kyori.adventure.text.Component;
import org.bukkit.Bukkit;
import org.bukkit.GameMode;
import org.bukkit.command.Command;
import org.bukkit.command.CommandSender;
import org.bukkit.entity.Entity;
import org.bukkit.entity.Player;
import org.bukkit.entity.Villager;
import org.bukkit.entity.memory.MemoryKey;
import org.bukkit.event.EventHandler;
import org.bukkit.event.Listener;
import org.bukkit.event.entity.EntityRemoveEvent;
import org.bukkit.event.player.PlayerChangedWorldEvent;
import org.bukkit.event.player.PlayerInteractAtEntityEvent;
import org.bukkit.event.player.PlayerQuitEvent;
import org.bukkit.inventory.EquipmentSlot;
import org.bukkit.plugin.java.JavaPlugin;
import static city.qideng.residents.Town.*;
import static city.qideng.residents.Roster.Resident;

public final class Residents extends JavaPlugin implements Listener {
    private static final String TALK = "qideng.residents.talk";
    private final ConcurrentLinkedQueue<Selector.Answer> answers = new ConcurrentLinkedQueue<>();
    private Roster roster;
    private Shopkeepers shops;
    private TownLife town;
    private ThreadPoolExecutor workers;
    private Selector selector;
    private Trial trial;
    private boolean lab;
    private int turn, tick;
    private org.bukkit.plugin.Plugin society;

    /** Keep the private hello/work selector. Yield only ambient visits while Society owns them. */
    public boolean socialVisits(org.bukkit.plugin.Plugin owner, boolean attached) {
        if (!Bukkit.isPrimaryThread() || trial != null || town == null || owner == null
                || owner != Bukkit.getPluginManager().getPlugin("QidengSociety")) return false;
        society = attached ? owner : null;
        return true;
    }

    public void forgetVisitor(Player p) {
        if (!Bukkit.isPrimaryThread() || !Session.ready(p) || roster == null) return;
        UUID peer = p.getUniqueId();
        invalidate(peer);
        for (var r : roster.people.values()) r.memory.forget(peer);
        if (shops != null) shops.forget(peer);
    }

    /** Forget a single public identity's acquaintance without erasing the visitor's other contacts. */
    public void forgetVisitor(Player p,String character) {
        if (!Bukkit.isPrimaryThread() || !Session.ready(p) || roster == null || character == null) return;
        var r=find(character);
        if (r == null) return;
        UUID peer=p.getUniqueId();
        if (r.pending != null && r.pending.peer().equals(peer)) r.pending=null;
        r.memory.forget(peer);
    }

    public String registerShop(Villager body) {
        if (!Bukkit.isPrimaryThread() || shops == null || trial != null || body == null
                || !isEnabled() || !body.isValid()) return null;
        var resident = shops.approach(body);
        return resident == null ? null : resident.profile.id();
    }

    /** Pause only a registered speaker, for a nearby authenticated listener and a bounded turn. */
    public boolean attend(UUID body,long generation,Player p){
        if(!Bukkit.isPrimaryThread()||p==null||!Session.ready(p)||p.getGameMode()==GameMode.SPECTATOR||p.isDead()
            ||town==null||trial!=null)return false;
        String id=characterId(body);
        var r=id==null?null:roster.people.get(id);
        if(r==null||r.generation!=generation)return false;
        var v=roster.body(r);
        if(!near(v,p,8)||!p.canSee(v)||!v.hasLineOfSight(p))return false;
        town.face(r,p,148);
        return true;
    }

    /** Named walking destinations only. No coordinates from the model. */
    public boolean takeWalk(UUID body, long generation, String choice) {
        String id = characterId(body);
        var r = id == null ? null : roster.people.get(id);
        return r != null && r.generation == generation && town != null && trial == null
            && r.pending == null && town.intent(r, choice);
    }

    @Override public void onEnable() {
        lab = Boolean.getBoolean("qideng.lab") && "127.0.0.1".equals(getServer().getIp());
        try {
            saveDefaultConfig();
            boolean living = getConfig().getBoolean("town-life", false);
            roster = new Roster(this, living);
            if (living) town = new TownLife(this, roster);
            if (getConfig().getBoolean("frontier-shops", false)) shops = new Shopkeepers();
            selector = new Selector(Boolean.getBoolean("qideng.qwen") ? System.getenv() : Map.of());
        } catch (IOException | IllegalArgumentException bad) {
            getLogger().severe("P2 configuration or registration invalid; inspect locally before continuing");
            getServer().getPluginManager().disablePlugin(this);
            return;
        }
        workers = new ThreadPoolExecutor(2, 2, 0L, TimeUnit.MILLISECONDS, new ArrayBlockingQueue<>(12),
            Thread.ofPlatform().daemon().name("qideng-decide-", 1).factory());
        getServer().getPluginManager().registerEvents(this, this);
        if (town != null) town.start();
        getLogger().info("P2 ready lab=" + lab + " qwen=" + selector.onlineMode()
            + " registered=" + roster.people.size() + " shops=" + (shops != null) + " townLife=" + (town != null));
    }

    @Override public void onDisable() {
        if (workers != null) workers.shutdownNow();
        if (selector != null) selector.close();
        if (roster != null) {
            getLogger().info("P2 cancelling=" + pending());
            roster.people.values().forEach(r -> { r.generation++; r.pending = null; });
        }
        answers.clear();
        if (shops != null) shops.clear();
        trial = null;
    }

    private Resident find(String id) {
        var resident = roster.people.get(id);
        return resident == null && shops != null ? shops.get(id) : resident;
    }

    private Villager resolve(Resident r) {
        if (r == null) return null;
        if (shops == null || !r.profile.id().startsWith("shop-")) return roster.body(r);
        return Bukkit.getEntity(r.bodyId) instanceof Villager v && v.isValid() && shops.matches(r, v) ? v : null;
    }

    /** Read-only, server thread only. Never loads chunks. */
    public String characterId(UUID body) {
        if (!Bukkit.isPrimaryThread() || !isEnabled() || roster == null || body == null) return null;
        for (var r : roster.people.values()) {
            if (r.bodyId.equals(body) && roster.body(r) != null) return r.profile.id();
        }
        if (shops != null) {
            var worker = shops.get(Shopkeepers.id(body));
            if (resolve(worker) != null) return worker.profile.id();
        }
        return null;
    }

    public UUID bodyId(String id) {
        if (!Bukkit.isPrimaryThread() || !isEnabled() || roster == null || id == null) return null;
        var v = resolve(find(id));
        return v == null ? null : v.getUniqueId();
    }

    public long bodyGeneration(UUID body) {
        String id = characterId(body);
        return id == null ? -1 : find(id).generation;
    }

    /** A registered, currently loaded body's display name. No discovery or chunk loads. */
    public String residentName(UUID body) {
        String id = characterId(body);
        return id == null ? null : find(id).profile.name();
    }

    /** Request an existing topic. True means queued, never a promise of delivery or sound. */
    public boolean requestConversation(Player listener, UUID body, long generation, String topic) {
        if (!Bukkit.isPrimaryThread() || trial != null || generation <= 0 || listener == null
                || listener != Bukkit.getPlayer(listener.getUniqueId()) || listener.hasMetadata("NPC")) return false;
        Topic intent = "hello".equals(topic) ? Topic.HELLO : "work".equals(topic) ? Topic.WORK : null;
        if (intent == null) return false;
        String id = characterId(body);
        if (id == null) return false;
        var r = find(id);
        var v = resolve(r);
        return r != null && r.generation == generation && v != null && body.equals(v.getUniqueId())
            && submit(r, v, listener, intent, Fault.NONE, id.startsWith("shop-") ? 4 : 8);
    }

    @EventHandler public void removed(EntityRemoveEvent event) {
        if (event.getEntity() instanceof Villager v) invalidate(v.getUniqueId());
    }
    @EventHandler public void quit(PlayerQuitEvent event) { invalidate(event.getPlayer().getUniqueId()); }
    @EventHandler public void changed(PlayerChangedWorldEvent event) { invalidate(event.getPlayer().getUniqueId()); }

    private void invalidate(UUID id) {
        if (shops != null) shops.invalidate(id);
        for (var r : roster.people.values()) {
            if (r.bodyId.equals(id)) r.generation++;
            if (r.pending != null && (r.bodyId.equals(id) || r.pending.peer().equals(id))) {
                r.pending = null;
                if (trial != null) trial.count(Result.STALE);
            }
        }
    }

    private int pending() {
        return (int) roster.people.values().stream().filter(r -> r.pending != null).count()
            + (shops == null ? 0 : shops.pending());
    }

    private static boolean near(Villager v, Entity peer, int range) {
        return v != null && peer != null && peer.isValid() && peer.getWorld() == v.getWorld()
            && peer.getLocation().distanceSquared(v.getLocation()) <= range * range;
    }

    private boolean allowed(Villager v, Entity peer, Topic topic) {
        if (!near(v, peer, 10) || !v.isTicking() || v.isSleeping() || v.isTrading()
            || Boolean.TRUE.equals(v.getMemory(MemoryKey.IS_PANICKING)) || !v.hasLineOfSight(peer)) return false;
        if (topic == Topic.VISIT) return peer instanceof Villager && characterId(peer.getUniqueId()) != null;
        if (!(peer instanceof Player p) || !p.isOnline() || p.isDead() || p.getGameMode() == GameMode.SPECTATOR
            || !Session.ready(p) || !p.hasPermission(TALK) || !p.canSee(v) || !p.hasLineOfSight(v)) return false;
        String id = characterId(v.getUniqueId());
        return id != null && (!id.startsWith("shop-") || near(v, p, 4));
    }

    private boolean submit(Resident r, Villager v, Entity peer, Topic topic, Fault fault) {
        return submit(r, v, peer, topic, fault, 10);
    }

    private boolean submit(Resident r, Villager v, Entity peer, Topic topic, Fault fault, int range) {
        if (r.pending != null || !near(v, peer, range) || !allowed(v, peer, topic)) return false;
        var world = v.getWorld();
        var input = new Context(r.profile, topic, r.memory.knows(peer.getUniqueId()),
            world.hasStorm(), !world.isDayTime());
        long now = System.nanoTime();
        var plan = new Plan(input, r.bodyId, world.getUID(), peer.getUniqueId(), r.generation,
            now, fault == Fault.EXPIRED ? now - 1 : now + TimeUnit.SECONDS.toNanos(4), fault, range);
        try {
            workers.execute(() -> answers.add(selector.select(plan)));
        } catch (RejectedExecutionException busy) {
            if (trial != null) trial.count(Result.BUSY);
            return false;
        }
        if (trial != null) trial.submitted++;
        r.pending = plan;
        if (fault == Fault.REBOUND) r.generation++;
        return true;
    }

    private void receive(Selector.Answer reply) {
        var plan = reply.plan();
        var r = find(plan.input().self().id());
        if (r == null || r.pending != plan) return;
        r.pending = null;
        var v = resolve(r);
        var target = Bukkit.getEntity(plan.peer());
        boolean shop = r.profile.id().startsWith("shop-");
        if (plan.range() < 10 && !near(v, target, plan.range())) return;
        if (shop && (!near(v, target, 4) || !(target instanceof Player p)
                || p.getGameMode() == GameMode.SPECTATOR)) return;
        Result result = reply.result();
        if (result == Result.OK) result = plan.check(System.nanoTime(), r.generation, reply.candidate());
        if (result == Result.OK && (v == null || !v.getUniqueId().equals(plan.body())
            || !v.getWorld().getUID().equals(plan.world()) || !allowed(v, target, plan.input().topic()))) {
            result = Result.AWAY;
        }
        if (trial != null) {
            trial.queue.add(reply.queueNanos() / 1e6);
            if (reply.requested()) trial.requests++;
            trial.count(result);
        }
        if (result != Result.OK) {
            if (target instanceof Player p && allowed(v, p, plan.input().topic())) {
                p.sendMessage(Component.text("对方正忙，稍后再试。"));
            }
            return;
        }
        String line = plan.input().line(reply.candidate());
        if (line.isEmpty()) return;
        if (trial != null) trial.spoken++;
        if (!shop) v.lookAt(target);
        r.memory.remember(plan.peer());
        if (target instanceof Player p) {
            if(town!=null&&!shop)town.face(r,p,64);
            p.sendMessage(Component.text(r.profile.name() + "　" + line));
            new ResidentSpeechEvent(v, p, line, r.generation).callEvent();
        } else {
            var listener = roster.people.get(characterId(plan.peer()));
            listener.memory.remember(r.bodyId);
            // Only public resident-to-resident exchanges may be overheard.
            if (trial == null) {
                for (var p : Bukkit.getOnlinePlayers()) {
                    if (Session.ready(p) && p.hasPermission(TALK) && near(v, p, 8) && p.canSee(v) && p.canSee(target)
                        && p.hasLineOfSight(v)) {
                        p.sendMessage(Component.text(r.profile.name() + " 对 " + listener.profile.name() + "　" + line));
                    }
                }
            }
        }
    }

    private void visit(Resident r, List<Villager> crowd, Fault fault) {
        var v = roster.body(r);
        if (v == null) return;
        var peer = crowd.stream().filter(other -> !other.equals(v) && near(v, other, 10))
            .min(Comparator.comparingDouble(other -> v.getLocation().distanceSquared(other.getLocation())));
        peer.ifPresent(other -> submit(r, v, other, Topic.VISIT, fault));
    }

    private List<Villager> crowd() {
        var nearby = new ArrayList<Villager>();
        for (var r : roster.people.values()) {
            var v = roster.body(r);
            if (v != null && Bukkit.getOnlinePlayers().stream().anyMatch(p -> near(v, p, 32) && Session.ready(p)))
                nearby.add(v);
        }
        return nearby;
    }

    @EventHandler public void tick(ServerTickEndEvent event) {
        for (Selector.Answer answer; (answer = answers.poll()) != null;) receive(answer);
        if (trial == null) {
            if (society != null && society.isEnabled()) return;
            if (++tick % 200 == 0 && !roster.people.isEmpty() && !Bukkit.getOnlinePlayers().isEmpty()) {
                var nearby = crowd();
                if (nearby.size() >= 2) {
                    Villager v = nearby.get(Math.floorMod(turn++, nearby.size()));
                    visit(roster.people.get(characterId(v.getUniqueId())), nearby, Fault.NONE);
                }
            }
            return;
        }
        var nearby = crowd();
        trial.sample(event.getTickDuration(), roster.loaded(), nearby.size(), Bukkit.getOnlinePlayers().size());
        if (trial.mode == Trial.Mode.ACTIVE && trial.ticks.size() % 40 == 1) {
            for (var r : roster.people.values()) {
                if (nearby.contains(roster.body(r))) visit(r, nearby, Fault.NONE);
            }
        }
        if (trial.ticks.size() >= trial.duration) {
            getLogger().info(trial.summary(pending(), selector.onlineMode()));
            roster.people.values().forEach(r -> r.pending = null);
            trial = null;
        }
    }

    @EventHandler(ignoreCancelled = true)
    public void greet(PlayerInteractAtEntityEvent event) {
        if (trial != null || !(event.getRightClicked() instanceof Villager v)) return;
        Player p = event.getPlayer();
        if (!Session.ready(p) || !p.isSneaking() || p.getGameMode() == GameMode.SPECTATOR || !p.hasPermission(TALK)
                || !p.getInventory().getItemInMainHand().isEmpty()
                || !p.getInventory().getItemInOffHand().isEmpty() || !near(v, p, 4)) return;
        var worker = roster.identify(v);
        if (worker == null && shops != null) worker = shops.approach(v);
        if (worker == null) return;
        // Consume both hands only for this gesture; never turn a normal trade into a chat.
        event.setCancelled(true);
        if (event.getHand() != EquipmentSlot.HAND) return;
        Topic topic = worker.memory.knows(p.getUniqueId()) ? Topic.WORK : Topic.HELLO;
        if (!submit(worker, v, p, topic, Fault.NONE))
            p.sendMessage(Component.text(worker.profile.id().startsWith("shop-") ? "店主正忙，稍后再来。" : "对方正忙，稍后再试。"));
    }

    @Override public boolean onCommand(CommandSender sender, Command cmd, String label, String[] args) {
        if (sender instanceof Player p && !Session.ready(p)) return true;
        if ((args.length == 0 || args.length == 1 && args[0].equals("list"))
                && sender instanceof Player p && p.hasPermission(TALK)) {
            if (town != null) town.directory(p);
            else p.sendMessage(Component.text("本世界没有开放灯河居民簿。"));
            return true;
        }
        if (args.length == 3 && args[0].equals("talk") && sender instanceof Player p && p.hasPermission(TALK)) {
            var r = roster.people.get(args[1]);
            if (r == null || !(args[2].equals("hello") || args[2].equals("work"))) return false;
            Topic topic = args[2].equals("hello") ? Topic.HELLO : Topic.WORK;
            if (trial != null || !submit(r, roster.body(r), p, topic, Fault.NONE)) {
                p.sendMessage(Component.text("请靠近居民，等对方有空再聊。"));
            }
            return true;
        }
        if (args.length == 0 || !sender.hasPermission("qideng.residents.admin")) return false;
        if (args[0].equals("status")) {
            sender.sendMessage("P2 STATUS registered=" + roster.people.size() + " loaded=" + roster.loaded()
                + " nearby=" + crowd().size() + " pending=" + pending() + " lab=" + lab
                + (shops == null ? "" : " shops=" + shops.size())
                + (town == null ? "" : " townLife=true born=" + town.born()+town.status()));
            return true;
        }
        if (!lab || town != null || trial != null || pending() > 0) {
            sender.sendMessage("P2 unavailable or busy");
            return true;
        }
        if (args[0].equals("spawn") && args.length == 2) {
            var p = Bukkit.getPlayerExact(args[1]);
            try {
                sender.sendMessage("P2 " + (p == null || !Session.ready(p) ? "NO_PLAYER" : roster.spawn(p)));
            } catch (IOException ex) {
                getLogger().severe("P2 registration failed; inspect isolated world");
            }
            return true;
        }
        if (crowd().size() != PEOPLE.size()) {
            sender.sendMessage("P2 need all twelve residents near players");
            return true;
        }
        if (args[0].equals("bench") && args.length == 3 && args[2].matches("[0-9]{2,4}")) {
            int duration = Integer.parseInt(args[2]);
            if (duration < 40 || duration > 2400 || !List.of("idle", "active").contains(args[1])) return false;
            trial = new Trial(Trial.Mode.valueOf(args[1].toUpperCase(Locale.ROOT)), duration);
        } else if (args[0].equals("faults")) {
            trial = new Trial(Trial.Mode.FAULTS, 30);
            var nearby = crowd();
            int i = 1;
            for (var r : roster.people.values()) {
                if (i == Fault.values().length) break;
                visit(r, nearby, Fault.values()[i++]);
            }
        } else return false;
        sender.sendMessage("P2 START " + trial.mode);
        return true;
    }
}
