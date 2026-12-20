package city.qideng.frontier;

import city.qideng.session.Session;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.util.*;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.NamedTextColor;
import org.bukkit.*;
import org.bukkit.attribute.Attribute;
import org.bukkit.entity.*;
import org.bukkit.event.*;
import org.bukkit.event.entity.*;
import org.bukkit.inventory.ItemStack;
import org.bukkit.plugin.java.JavaPlugin;
import org.bukkit.potion.PotionEffect;
import org.bukkit.potion.PotionEffectType;
import org.bukkit.scheduler.BukkitTask;

/** One live group per site. Only a live group grants authority to target players or award loot. */
final class Encounters implements Listener {
    private record Theme(String leader, String guard, Class<? extends Mob> chief, Class<? extends Mob> escort,
                         double health, double speed, Particle signal, Material prize, Material loot) {}

    private static final Theme[] VAULTS = {
        new Theme("潮汐司祭", "沉船守卫", Drowned.class, Zombie.class, 48, .25,
                Particle.SPLASH, Material.NAUTILUS_SHELL, Material.PRISMARINE_SHARD),
        new Theme("琥珀炉主", "余烬巡工", Husk.class, Husk.class, 60, .21,
                Particle.FLAME, Material.BLAZE_ROD, Material.COPPER_INGOT),
        new Theme("紫曜织梦者", "星尘潜蛛", CaveSpider.class, Endermite.class, 38, .30,
                Particle.PORTAL, Material.ENDER_PEARL, Material.AMETHYST_SHARD)
    };
    private static final Theme NIGHT = new Theme("", "断烽游魂", Zombie.class, Zombie.class, 16, .23,
            Particle.ASH, Material.AIR, Material.IRON_NUGGET);

    private static final class Group {
        final World world;
        final Site site;
        final boolean night;
        final Theme theme;
        final Map<UUID, Mob> bodies = new HashMap<>();
        UUID leader;
        int age;

        Group(World world, Site site) {
            this.world = world;
            this.site = site;
            night = site.kind() == Kind.TOWER;
            theme = night ? NIGHT : VAULTS[site.style()];
        }

        boolean contains(Entity e) {
            if (e.getWorld() != world || !Frontier.managed(world)) return false;
            var loc = e.getLocation();
            return inside(site, loc) && !refuge(loc);
        }

        boolean eligible(Entity e) {
            return e instanceof Player p && survivor(p) && contains(p);
        }
    }

    private final JavaPlugin plugin;
    private final Path file;
    private final Map<String, Group> groups = new HashMap<>();
    private final Map<UUID, Group> owners = new HashMap<>();
    private final Properties cooldowns = new Properties();
    private BukkitTask timer;
    private int waves, clears, rewards;

    Encounters(JavaPlugin plugin) {
        this.plugin = plugin;
        file = plugin.getDataFolder().toPath().resolve("encounter-cooldowns.properties");
    }

    void start() {
        if (timer != null) return;
        try {
            Files.createDirectories(file.getParent());
            if (Files.exists(file)) {
                try (var in = Files.newInputStream(file)) { cooldowns.load(in); }
            }
            prune();
        } catch (IOException | IllegalArgumentException e) {
            plugin.getLogger().severe("Encounters disabled: invalid cooldown store");
            return;
        }
        Bukkit.getPluginManager().registerEvents(this, plugin);
        timer = Bukkit.getScheduler().runTaskTimer(plugin, this::tick, 20, 20);
    }

    void close() {
        if (timer != null) timer.cancel();
        timer = null;
        HandlerList.unregisterAll(this);
        groups.values().forEach(this::clear);
        groups.clear();
    }

    String status() {
        long bosses = groups.values().stream().filter(g -> g.leader != null && owners.containsKey(g.leader)).count();
        long ambushes = groups.values().stream().filter(g -> g.night).count();
        return "encounters=" + groups.size() + " mobs=" + owners.size() + " bosses=" + bosses
                + " ambushes=" + ambushes + " waves=" + waves + " clears=" + clears
                + " cooldowns=" + cooldowns.size() + " rewards=" + rewards;
    }

    private void prune() {
        long now = System.currentTimeMillis();
        cooldowns.values().removeIf(value -> Long.parseLong((String) value) <= now);
    }

    // Persist the admission first. A crash can cost a wave but cannot reopen its reward window.
    private boolean reserve(String key, boolean night) {
        cooldowns.setProperty(key, Long.toString(System.currentTimeMillis() + (night ? 5 : 15) * 60_000L));
        var tmp = file.resolveSibling(file.getFileName() + ".new");
        try {
            try (var out = Files.newOutputStream(tmp)) { cooldowns.store(out, "Site cooldowns (UTC ms)"); }
            Files.move(tmp, file, StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING);
            return true;
        } catch (IOException e) {
            plugin.getLogger().severe("Encounter admission skipped: cannot persist cooldown");
            return false;
        }
    }

    private static boolean survivor(Player p) {
        return p.getGameMode() == GameMode.SURVIVAL && p.isOnline() && p.isValid() && !p.isDead()
                && p.getAddress() != null && !p.hasMetadata("NPC") && Session.ready(p);
    }

    private static boolean inside(Site site, Location loc) {
        int x = loc.getBlockX() - site.x(), y = loc.getBlockY() - site.y(), z = loc.getBlockZ() - site.z();
        return switch (site.kind()) {
            case VAULT -> Math.abs(x) <= 20 && z >= -22 && z <= 14 && y >= -30 && y <= -5;
            case TOWER -> Math.hypot(x, z) <= 16 && Math.abs(y) <= 5
                    && loc.getWorld().getTime() >= 13000 && loc.getWorld().getTime() < 23000;
            default -> false;
        };
    }

    private static boolean safe(Site site, Location loc) {
        int radius = switch (site.kind()) {
            case INN -> 16;
            case MARKET -> 15;
            case HOME -> 9;
            case HALL -> 17;
            default -> -1;
        };
        return radius > 0 && Math.abs(loc.getBlockX() - site.x()) <= radius
                && Math.abs(loc.getBlockZ() - site.z()) <= radius && loc.getBlockY() >= site.y() - 3;
    }

    private static boolean refuge(Location loc) {
        for (Site s : Layout.near(loc.getWorld().getSeed(), loc.getBlockX(), loc.getBlockZ())) {
            if (safe(s, loc)) return true;
        }
        return false;
    }

    @EventHandler(ignoreCancelled = true)
    public void natural(CreatureSpawnEvent event) {
        switch (event.getSpawnReason()) {
            case NATURAL, CHUNK_GEN, REINFORCEMENTS -> {}
            default -> { return; }
        }
        var loc = event.getLocation();
        if (!(event.getEntity() instanceof Enemy) || !Frontier.managed(loc.getWorld())) return;
        for (Site s : Layout.near(loc.getWorld().getSeed(), loc.getBlockX(), loc.getBlockZ())) {
            int y = loc.getBlockY() - s.y();
            if (safe(s, loc) || (s.kind() == Kind.VAULT && Math.abs(loc.getBlockX() - s.x()) <= 20
                    && Math.abs(loc.getBlockZ() - s.z()) <= 20 && y >= -30 && y <= 0)) {
                event.setCancelled(true);
                return;
            }
        }
    }

    private void tick() {
        prune();
        groups.values().removeIf(g -> {
            g.bodies.values().removeIf(m -> {
                if (m.isValid() && g.contains(m)) return false;
                owners.remove(m.getUniqueId());
                if (m.isValid()) m.remove();
                return true;
            });
            if (g.bodies.isEmpty() || ++g.age >= (g.night ? 180 : 600)
                    || g.world.getDifficulty() == Difficulty.PEACEFUL
                    || g.world.getPlayers().stream().noneMatch(g::eligible)) {
                clear(g);
                return true;
            }
            if (!g.night && g.age % 6 == 0) skill(g);
            return false;
        });
        for (Player p : Bukkit.getOnlinePlayers()) {
            var w = p.getWorld();
            if (!Frontier.managed(w) || w.getDifficulty() == Difficulty.PEACEFUL || !survivor(p)) continue;
            var loc = p.getLocation();
            for (Site site : Layout.near(w.getSeed(), loc.getBlockX(), loc.getBlockZ())) {
                if (groups.size() >= 16) return;
                if (!inside(site, loc) || refuge(loc)) continue;
                String key = w.getUID() + ":" + site.id();
                if (!groups.containsKey(key) && !cooldowns.containsKey(key)) spawn(w, site, key);
            }
        }
    }

    private void spawn(World w, Site site, String key) {
        Group group = new Group(w, site);
        if (group.night) {
            for (Site s : Layout.near(w.getSeed(), site.x(), site.z())) {
                if (s.kind() == Kind.INN && Math.hypot(site.x() - s.x(), site.z() - s.z()) < 60) return;
            }
        }
        List<Location> feet = new ArrayList<>();
        for (int[] pos : Layout.spawns(site)) {
            if (feet.size() >= (group.night ? 2 : 3)) break;
            int x = pos[0], y = pos[1], z = pos[2];
            if (!w.isChunkLoaded(x >> 4, z >> 4)) return;
            var loc = new Location(w, x + .5, y, z + .5);
            if (!inside(site, loc) || refuge(loc) || !w.getBlockAt(x, y - 1, z).isSolid()
                    || !w.getBlockAt(x, y, z).isPassable() || !w.getBlockAt(x, y + 1, z).isPassable()) return;
            feet.add(loc);
        }
        if (feet.isEmpty() || !reserve(key, group.night)) return;
        groups.put(key, group);
        for (int i = 0; i < feet.size(); i++) {
            boolean leader = i == 0 && !group.night;
            Theme t = group.theme;
            var type = leader ? t.chief() : t.escort();
            Mob mob = w.spawn(feet.get(i), type, CreatureSpawnEvent.SpawnReason.CUSTOM, false, m -> {
                m.setPersistent(false);
                m.setCanPickupItems(false);
                m.setPersistenceRequired(true);
                m.addScoreboardTag("qd_frontier");
                if (leader) m.addScoreboardTag("qd_boss");
                if (m instanceof Zombie z) {
                    z.setAdult();
                    z.setCanBreakDoors(false);
                    z.getAttribute(Attribute.SPAWN_REINFORCEMENTS).setBaseValue(0);
                }
                m.customName(Component.text(leader ? t.leader() : t.guard(),
                        leader ? NamedTextColor.GOLD : NamedTextColor.GRAY));
                m.setCustomNameVisible(leader);
                double hp = leader ? t.health() : 16;
                m.getAttribute(Attribute.MAX_HEALTH).setBaseValue(hp);
                m.setHealth(hp);
                m.getAttribute(Attribute.MOVEMENT_SPEED).setBaseValue(t.speed());
                m.getAttribute(Attribute.FOLLOW_RANGE).setBaseValue(16);
            });
            if (!mob.isValid()) {
                clear(group);
                groups.remove(key);
                return;
            }
            group.bodies.put(mob.getUniqueId(), mob);
            owners.put(mob.getUniqueId(), group);
            if (leader) group.leader = mob.getUniqueId();
        }
        waves++;
    }

    private void skill(Group group) {
        Mob leader = group.bodies.get(group.leader);
        if (leader == null) return;
        var pos = leader.getLocation();
        group.world.spawnParticle(group.theme.signal(), pos.clone().add(0, 1, 0), 22, .9, .6, .9, .04);
        if (group.site.style() == 1) {
            for (Mob m : group.bodies.values()) {
                var effect = m == leader ? PotionEffectType.RESISTANCE : PotionEffectType.SPEED;
                m.addPotionEffect(new PotionEffect(effect, 60, 0));
            }
        } else {
            var effect = group.site.style() == 0 ? PotionEffectType.SLOWNESS : PotionEffectType.DARKNESS;
            for (Player p : group.world.getPlayers()) {
                if (group.eligible(p) && p.getLocation().distanceSquared(pos) <= 36 && leader.hasLineOfSight(p)) {
                    p.addPotionEffect(new PotionEffect(effect, 40, 0));
                }
            }
        }
    }

    private void clear(Group group) {
        for (Mob m : group.bodies.values()) {
            owners.remove(m.getUniqueId());
            if (m.isValid()) m.remove();
        }
        group.bodies.clear();
        clears++;
    }

    @EventHandler(ignoreCancelled = true, priority = EventPriority.HIGH)
    public void target(EntityTargetLivingEntityEvent event) {
        var g = owners.get(event.getEntity().getUniqueId());
        if (g != null && event.getTarget() != null
                && (!g.contains(event.getEntity()) || !g.eligible(event.getTarget()))) event.setCancelled(true);
    }

    @EventHandler(ignoreCancelled = true, priority = EventPriority.HIGH)
    public void damage(EntityDamageByEntityEvent event) {
        Entity source = event.getDamageSource().getCausingEntity();
        if (source == null) source = event.getDamager();
        if (source instanceof Player p && owners.containsKey(event.getEntity().getUniqueId())
                && !Session.ready(p)) event.setCancelled(true);
        var g = owners.get(source.getUniqueId());
        if (g != null && (!g.contains(source) || !g.eligible(event.getEntity()))) event.setCancelled(true);
    }

    @EventHandler(ignoreCancelled = true)
    public void transform(EntityTransformEvent event) {
        if (owners.containsKey(event.getEntity().getUniqueId())) event.setCancelled(true);
    }

    @EventHandler(ignoreCancelled = true)
    public void portal(EntityPortalEvent event) {
        if (owners.containsKey(event.getEntity().getUniqueId())) event.setCancelled(true);
    }

    @EventHandler(ignoreCancelled = true, priority = EventPriority.HIGHEST)
    public void loot(EntityDeathEvent event) {
        var mob = event.getEntity();
        var g = owners.get(mob.getUniqueId());
        if (g == null) return;
        event.getDrops().clear();
        event.setDroppedExp(0);
        if (!g.contains(mob) || !g.eligible(event.getDamageSource().getCausingEntity())) return;
        boolean leader = mob.getUniqueId().equals(g.leader);
        var item = leader ? g.theme.prize() : g.theme.loot();
        event.getDrops().add(ItemStack.of(item, leader ? 2 : 1));
        event.setDroppedExp(leader ? 18 : 3);
        rewards++;
    }
}
