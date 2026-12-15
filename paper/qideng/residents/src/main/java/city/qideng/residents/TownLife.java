package city.qideng.residents;

import city.qideng.session.Session;
import io.papermc.paper.event.entity.EntityKnockbackEvent;
import java.util.List;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.event.ClickEvent;
import net.kyori.adventure.text.format.NamedTextColor;
import org.bukkit.Bukkit;
import org.bukkit.GameMode;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.NamespacedKey;
import org.bukkit.World;
import org.bukkit.entity.Entity;
import org.bukkit.entity.Player;
import org.bukkit.entity.Villager;
import org.bukkit.event.EventHandler;
import org.bukkit.event.Listener;
import org.bukkit.event.entity.*;
import org.bukkit.event.player.PlayerInteractEntityEvent;
import org.bukkit.persistence.PersistentDataType;
import org.bukkit.util.Vector;
import static city.qideng.residents.Town.*;

/** Only the original three markets. Each flat walk, including its shelter, fits inside one chunk. */
final class TownLife implements Listener {
    private static final NamespacedKey LANDING = new NamespacedKey("qidengfrontier", "landing");
    private static final List<String> TOWNS = List.of("云津里", "杉岚宿", "白石镇");
    private static final int[] CENTRES = {0, -112, 112};
    private static final int[] FEET = {71, 85, 78};
    private final Residents plugin;
    private final Roster roster;
    private boolean suspended;
    private int born;
    private record Intent(long generation, int until, int z) {}
    private final java.util.Map<String, Intent> intents = new java.util.HashMap<>();

    boolean intent(Roster.Resident r, String choice) {
        int index = PEOPLE.indexOf(r.profile);
        var body = roster.body(r);
        if (index < 0 || body == null || !body.isTicking() || body.isTrading()) return false;
        var walk = Walk.of(index);
        int goal = switch (choice) {
            case "shelter" -> walk.shelter;
            case "market" -> walk.start;
            case "wait" -> body.getLocation().getBlockZ();
            default -> -1;
        };
        if (!walk.clear(body.getWorld(), goal)) return false;
        intents.put(r.profile.id(), new Intent(r.generation, Bukkit.getCurrentTick() + 300, goal));
        return true;
    }

    private record Walk(int x, int y, int start, int shelter) {
        static Walk of(int index) {
            int town = index / 4, side = index % 2 == 0 ? 1 : -1;
            return index % 4 < 2
                ? new Walk(CENTRES[town] + side * 4, FEET[town], 5, 13)
                : new Walk(CENTRES[town] + side * 5, FEET[town], 28, 22);
        }

        Location at(World world, int z) { return new Location(world, x + .5, y, z + .5); }

        int destination(World w) {
            long time = w.getTime();
            if ((time >= 12000 && time < 23000) || w.hasStorm()) return shelter;
            if (time / 1000 % 2 != 0) return start;
            return start < shelter ? 8 : 26;
        }

        boolean clear(World w, int z) {
            if (z < Math.min(start, shelter) || z > Math.max(start, shelter)
                    || !w.isChunkLoaded(x >> 4, z >> 4)) return false;
            Material floor = w.getBlockAt(x, y - 1, z).getType();
            return (floor == Material.GRASS_BLOCK || floor == Material.ANDESITE || floor == Material.STONE_BRICKS)
                && w.getBlockAt(x, y, z).isEmpty() && w.getBlockAt(x, y + 1, z).isEmpty();
        }

        boolean safe(World w) {
            for (int z = Math.min(start, shelter); z <= Math.max(start, shelter); z++)
                if (!clear(w, z)) return false;
            // Check the roof of this specific market, not just a flat patch in a different world.
            return switch (w.getBlockAt(x, y + 4, shelter).getType()) {
                case WHITE_WOOL, RED_WOOL, CYAN_WOOL, BLUE_WOOL -> true;
                default -> false;
            };
        }

        void step(Villager v, int goal) {
            if (!v.isTicking() || !v.isOnGround() || v.isTrading() || v.isInsideVehicle()) return;
            Location pos = v.getLocation();
            World w = v.getWorld();
            double delta = goal + .5 - pos.getZ();
            if (Math.abs(delta) < .15 || pos.getBlockX() != x || pos.getBlockY() != y) return;
            int dir = delta > 0 ? 1 : -1;
            if (!clear(w, pos.getBlockZ()) || !clear(w, pos.getBlockZ() + dir)) return;
            v.setRotation(dir > 0 ? 0 : 180, 0);
            // One short step with ground friction, no teleport and no path search outside this lane.
            v.setVelocity(new Vector(0, 0, Math.clamp(delta * .45, -.16, .16)));
        }
    }

    TownLife(Residents plugin, Roster roster) {
        this.plugin = plugin;
        this.roster = roster;
    }

    void start() {
        Bukkit.getPluginManager().registerEvents(this, plugin);
        Bukkit.getScheduler().runTaskTimer(plugin, this::pulse, 20, 4);
    }

    int born() { return born; }

    private boolean visitor(Player p) {
        return p.isValid() && !p.isDead() && p.getGameMode() != GameMode.SPECTATOR
            && !p.hasMetadata("NPC") && Session.ready(p)
            && p.getWorld().getEnvironment() == World.Environment.NORMAL
            && p.getWorld().getPersistentDataContainer().has(LANDING, PersistentDataType.BYTE);
    }

    private void pulse() {
        if (!Bukkit.getPluginManager().isPluginEnabled("QidengFrontier")) return;
        var visitors = Bukkit.getOnlinePlayers().stream().filter(this::visitor).map(Player::getLocation).toList();
        if (visitors.isEmpty()) return;
        for (int i = 0; i < PEOPLE.size(); i++) {
            Walk walk = Walk.of(i);
            Profile profile = PEOPLE.get(i);
            for (Location pos : visitors) {
                World w = pos.getWorld();
                if (pos.distanceSquared(walk.at(w, walk.start)) > 48 * 48
                        || !w.isChunkLoaded(walk.x >> 4, walk.start >> 4)) continue;
                var resident = roster.people.get(profile.id());
                if (resident == null) {
                    if (!suspended && walk.safe(w)) settle(profile, walk.at(w, walk.destination(w)));
                } else if (resident.pending == null) {
                    var v = roster.body(resident);
                    var wish = intents.get(profile.id());
                    if (wish != null && (wish.generation != resident.generation || wish.until - Bukkit.getCurrentTick() <= 0)) {
                        intents.remove(profile.id());
                        wish = null;
                    }
                    if (v != null && v.getWorld() == w) walk.step(v, wish == null ? walk.destination(w) : wish.z);
                }
                break;
            }
        }
    }

    private void settle(Profile profile, Location spot) {
        try {
            Villager v = roster.settle(profile, spot);
            if (v.isValid() && roster.identify(v) != null) born++;
            else plugin.getLogger().warning("Town spawn cancelled, reservation retained: " + profile.id());
        } catch (RuntimeException ex) {
            suspended = true;
            plugin.getLogger().severe("Town registration halted for reconciliation: " + profile.id()
                + " (" + ex.getClass().getSimpleName() + ")");
        }
    }

    void directory(Player p) {
        p.sendMessage(Component.text("灯河居民簿  ·  近处可点话题，也可双手空着潜行右键", NamedTextColor.GOLD));
        for (int i = 0; i < PEOPLE.size(); i++) {
            var profile = PEOPLE.get(i);
            if (i % 4 == 0) p.sendMessage(Component.text("「" + TOWNS.get(i / 4) + "」", NamedTextColor.AQUA));
            var v = roster.body(roster.people.get(profile.id()));
            Walk walk = Walk.of(i);
            String where = "常驻 " + walk.x + " / " + walk.y + " / " + walk.start;
            if (v != null && p.getWorld() == v.getWorld() && p.canSee(v)) {
                Location loc = v.getLocation();
                where = "现处 " + loc.getBlockX() + " / " + loc.getBlockY() + " / " + loc.getBlockZ();
            }
            String cmd = "/qdr talk " + profile.id();
            p.sendMessage(Component.text(profile.id() + " " + profile.name() + " · " + profile.role() + "  ")
                .append(Component.text(where, NamedTextColor.GRAY))
                .append(Component.text("  [问好]", NamedTextColor.GREEN).clickEvent(ClickEvent.runCommand(cmd + " hello")))
                .append(Component.text(" [手艺]", NamedTextColor.YELLOW).clickEvent(ClickEvent.runCommand(cmd + " work")))
                .append(Bukkit.getPluginManager().isPluginEnabled("QidengSociety")
                    ? Component.text(" [小传]", NamedTextColor.AQUA).clickEvent(ClickEvent.runCommand("/folk " + profile.id()))
                    : Component.empty()));
        }
    }

    private boolean ours(Entity e) { return e instanceof Villager v && roster.identify(v) != null; }

    @EventHandler(ignoreCancelled = true) public void damage(EntityDamageEvent e) {
        if (ours(e.getEntity())) e.setCancelled(true);
    }
    @EventHandler(ignoreCancelled = true) public void push(EntityKnockbackEvent e) {
        if (ours(e.getEntity())) e.setCancelled(true);
    }
    @EventHandler(ignoreCancelled = true) public void transform(EntityTransformEvent e) {
        if (ours(e.getEntity())) e.setCancelled(true);
    }
    @EventHandler(ignoreCancelled = true) public void mount(EntityMountEvent e) {
        if (ours(e.getEntity())) e.setCancelled(true);
    }
    @EventHandler(ignoreCancelled = true) public void portal(EntityPortalEvent e) {
        if (ours(e.getEntity())) e.setCancelled(true);
    }
    @EventHandler(ignoreCancelled = true) public void rename(PlayerInteractEntityEvent e) {
        if (ours(e.getRightClicked()) && e.getPlayer().getInventory().getItem(e.getHand()).getType() == Material.NAME_TAG)
            e.setCancelled(true);
    }
}
