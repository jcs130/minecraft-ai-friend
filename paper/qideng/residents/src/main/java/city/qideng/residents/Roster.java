package city.qideng.residents;

import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.channels.Channels;
import java.nio.channels.FileChannel;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.nio.file.StandardOpenOption;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.Locale;
import java.util.Map;
import java.util.Properties;
import java.util.UUID;
import org.bukkit.Bukkit;
import org.bukkit.Location;
import org.bukkit.NamespacedKey;
import org.bukkit.Registry;
import org.bukkit.World;
import org.bukkit.entity.Player;
import org.bukkit.entity.Villager;
import org.bukkit.event.entity.CreatureSpawnEvent;
import org.bukkit.persistence.PersistentDataType;
import net.kyori.adventure.text.Component;
import static city.qideng.residents.Town.*;

/** A data directory holds either the lab cohort or one frontier population. Never respawn a missing body. */
final class Roster {
    static final class Resident {
        final Profile profile;
        final UUID bodyId;
        final Memory memory = new Memory();
        long generation = System.currentTimeMillis();
        Plan pending;

        Resident(Profile profile, UUID bodyId) {
            this.profile = profile;
            this.bodyId = bodyId;
        }
    }

    final Map<String, Resident> people = new LinkedHashMap<>();
    private final Path file;
    private final NamespacedKey tag, population;
    private final boolean town;
    private UUID worldId;

    Roster(Residents plugin, boolean town) throws IOException {
        this.town = town;
        tag = new NamespacedKey(plugin, "resident");
        population = new NamespacedKey(plugin, "population");
        file = plugin.getDataFolder().toPath().resolve("roster.properties");
        if (!Files.exists(file)) return;
        var saved = new Properties();
        try (var in = Files.newInputStream(file)) { saved.load(in); }
        if (town != "town-life".equals(saved.getProperty("mode")))
            throw new IOException("Cannot mix town and lab registrations");
        if (town) {
            worldId = UUID.fromString(saved.getProperty("world", ""));
            if (saved.size() < 4) throw new IOException("Empty town registration");
        }
        var seen = new HashSet<UUID>();
        for (var p : PEOPLE) {
            String id = saved.getProperty(p.id());
            if (id == null && town) continue;
            if (id == null) throw new IOException("Incomplete registration; inspect isolated world");
            UUID uuid = UUID.fromString(id);
            if (!seen.add(uuid)) throw new IOException("Duplicate body");
            people.put(p.id(), new Resident(p, uuid));
        }
        if (town && (people.size() != Integer.parseInt(saved.getProperty("count", "-1"))
                || saved.size() != people.size() + 3)) throw new IOException("Incomplete town registration");
    }

    Villager body(Resident r) {
        if (r != null && Bukkit.getEntity(r.bodyId) instanceof Villager v && v.isValid()
            && (!town || v.getWorld().getUID().equals(worldId))
            && r.profile.id().equals(v.getPersistentDataContainer().get(tag, PersistentDataType.STRING))) {
            return v;
        }
        return null;
    }

    int loaded() {
        return (int) people.values().stream().filter(r -> body(r) != null).count();
    }

    Resident identify(Villager v) {
        var id = v.getPersistentDataContainer().get(tag, PersistentDataType.STRING);
        var resident = people.get(id);
        return resident != null && resident.bodyId.equals(v.getUniqueId())
            && (!town || v.getWorld().getUID().equals(worldId)) ? resident : null;
    }

    // The world counter also refuses an accidental reset or rollback of just the plugin file.
    private void reserve(World world, Profile profile, UUID id) throws IOException {
        var saved = new Properties();
        saved.setProperty("mode", "town-life");
        saved.setProperty("world", world.getUID().toString());
        saved.setProperty("count", Integer.toString(people.size() + 1));
        people.forEach((key, value) -> saved.setProperty(key, value.bodyId.toString()));
        saved.setProperty(profile.id(), id.toString());
        Files.createDirectories(file.getParent());
        Path next = file.resolveSibling("roster.tmp");
        try (var channel = FileChannel.open(next, StandardOpenOption.WRITE, StandardOpenOption.CREATE,
                StandardOpenOption.TRUNCATE_EXISTING)) {
            saved.store(Channels.newOutputStream(channel), "Qideng town");
            channel.force(true);
        }
        Files.move(next, file, StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING);
        worldId = world.getUID();
        people.put(profile.id(), new Resident(profile, id));
        world.getPersistentDataContainer().set(population, PersistentDataType.INTEGER, people.size());
    }

    Villager settle(Profile profile, Location spot) {
        World world = spot.getWorld();
        if (!town || people.containsKey(profile.id()) || worldId != null && !worldId.equals(world.getUID())
                || world.getPersistentDataContainer().getOrDefault(population, PersistentDataType.INTEGER, 0) > people.size())
            throw new IllegalStateException("Inconsistent town registration");
        return world.spawn(spot, Villager.class, CreatureSpawnEvent.SpawnReason.CUSTOM, false, v -> {
            v.getPersistentDataContainer().set(tag, PersistentDataType.STRING, profile.id());
            v.addScoreboardTag("qd_resident");
            v.addScoreboardTag("qd_resident_" + profile.id());
            v.setAdult();
            v.setBreed(false);
            v.setAgeLock(true);
            v.setPersistent(true);
            v.setPersistenceRequired(true);
            v.setInvulnerable(true);
            v.setCanPickupItems(false);
            v.setCollidable(false);
            // Keep vanilla trading and physics. The short market walk must not claim an artisan's workstation.
            v.setAware(false);
            v.setProfession(Registry.VILLAGER_PROFESSION.getOrThrow(
                NamespacedKey.minecraft(profile.trade().toLowerCase(Locale.ROOT))));
            v.setVillagerExperience(1);
            v.customName(Component.text(profile.name() + " · " + profile.role()));
            v.setCustomNameVisible(true);
            // Paper invokes this initializer before insertion. A veto leaves the identity reserved.
            try { reserve(world, profile, v.getUniqueId()); }
            catch (IOException e) { throw new UncheckedIOException(e); }
        });
    }

    String spawn(Player anchor) throws IOException {
        if (town) return "TOWN_LIFE";
        if (!people.isEmpty() || Files.exists(file)) return "ALREADY registered=" + people.size();
        var center = anchor.getLocation().toBlockLocation().add(0.5, 0, 0.5);
        var spots = new ArrayList<Location>();
        var world = anchor.getWorld();
        for (int i = 0; i < PEOPLE.size(); i++) {
            var l = center.clone().add(2 * (i % 4) - 3, 0, 2 * (i / 4) - 2);
            if (!world.isChunkLoaded(l.getBlockX() >> 4, l.getBlockZ() >> 4)
                || !l.getBlock().isEmpty() || !l.getBlock().getRelative(0, 1, 0).isEmpty()
                || !l.getBlock().getRelative(0, -1, 0).isSolid()) return "NEED_FLAT_GROUND";
            spots.add(l);
        }
        Files.createDirectories(file.getParent());
        // Reserve before spawning. A process failure midway leaves a visible, closed registration.
        Files.createFile(file);
        var saved = new Properties();
        for (var profile : PEOPLE) {
            Villager v = world.spawn(spots.get(saved.size()), Villager.class, entity -> {
                entity.getPersistentDataContainer().set(tag, PersistentDataType.STRING, profile.id());
                entity.setAdult();
                entity.setProfession(Registry.VILLAGER_PROFESSION.getOrThrow(
                    NamespacedKey.minecraft(profile.trade().toLowerCase(Locale.ROOT))));
                entity.setVillagerExperience(1);
                entity.customName(Component.text(profile.name() + " · " + profile.role()));
            });
            if (!v.isValid()) throw new IOException("Spawn cancelled");
            saved.setProperty(profile.id(), v.getUniqueId().toString());
        }
        Path next = file.resolveSibling("roster.tmp");
        try (var out = Files.newOutputStream(next)) { saved.store(out, "Qideng lab"); }
        Files.move(next, file, StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING);
        for (var p : PEOPLE) people.put(p.id(), new Resident(p, UUID.fromString(saved.getProperty(p.id()))));
        return "SPAWN loaded=" + loaded();
    }
}
