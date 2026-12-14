package city.qideng.residents;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.Locale;
import java.util.Map;
import java.util.Properties;
import java.util.UUID;
import org.bukkit.Bukkit;
import org.bukkit.Location;
import org.bukkit.NamespacedKey;
import org.bukkit.Registry;
import org.bukkit.entity.Player;
import org.bukkit.entity.Villager;
import org.bukkit.persistence.PersistentDataType;
import net.kyori.adventure.text.Component;
import static city.qideng.residents.Town.*;

/** One explicit lab population per data directory. Missing bodies are never auto-replaced. */
final class Roster {
    static final class Resident {
        final Profile profile;
        final UUID bodyId;
        final Memory memory = new Memory();
        long generation;
        Plan pending;

        Resident(Profile profile, UUID bodyId) {
            this.profile = profile;
            this.bodyId = bodyId;
        }
    }

    final Map<String, Resident> people = new LinkedHashMap<>();
    private final Path file;
    private final NamespacedKey tag;

    Roster(Residents plugin) throws IOException {
        tag = new NamespacedKey(plugin, "resident");
        file = plugin.getDataFolder().toPath().resolve("roster.properties");
        if (!Files.exists(file)) return;
        var saved = new Properties();
        try (var in = Files.newInputStream(file)) { saved.load(in); }
        for (var p : PEOPLE) {
            String id = saved.getProperty(p.id());
            if (id == null) throw new IOException("Incomplete registration; inspect isolated world");
            people.put(p.id(), new Resident(p, UUID.fromString(id)));
        }
    }

    Villager body(Resident r) {
        if (r != null && Bukkit.getEntity(r.bodyId) instanceof Villager v && v.isValid()
            && r.profile.id().equals(v.getPersistentDataContainer().get(tag, PersistentDataType.STRING))) {
            return v;
        }
        return null;
    }

    int loaded() {
        return (int) people.values().stream().filter(r -> body(r) != null).count();
    }

    String spawn(Player anchor) throws IOException {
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
