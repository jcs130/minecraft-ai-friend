package dev.god.godvoice;

import java.util.Optional;
import java.util.UUID;
import net.minecraft.resources.ResourceLocation;
import net.minecraft.server.MinecraftServer;
import net.minecraft.server.level.ServerLevel;
import org.bukkit.entity.Entity;

/** Read-only bridge to native Folkways work, rest and worksite facts. */
final class FolkwaysTurns {
    private static final String BODY = "io.github.izakyl.folkways.vanilla.person.ResidentEntity";
    private static final String CORE = "io.github.izakyl.folkways.core.";
    private static final ResourceLocation LIVING = ResourceLocation.fromNamespaceAndPath("folkways_vanilla", "living");

    private FolkwaysTurns() {}

    static boolean isFolkwaysBody(Entity body) { return nativeBody(body) != null; }

    static boolean resting(Entity body) {
        var nativeBody = nativeBody(body);
        return nativeBody != null && nativeBody.isSleeping();
    }

    private static net.minecraft.world.entity.LivingEntity nativeBody(Entity body) {
        if (body == null || !body.isValid() || body.isDead() || body.isInvisible()) return null;
        try {
            Object handle = body.getClass().getMethod("getHandle").invoke(body);
            return handle instanceof net.minecraft.world.entity.LivingEntity living &&
                living.getClass().getName().equals(BODY) && living.getUUID().equals(body.getUniqueId()) &&
                living.isAlive() ? living : null;
        } catch (ReflectiveOperationException unavailable) {
            return null;
        }
    }

    static FolkwaysWorksiteFacts worksites(Entity body) {
        var resident=nativeBody(body);
        return resident!=null && resident.level() instanceof ServerLevel level
                ? FolkwaysWorksiteFacts.observe(level,resident.position()) : FolkwaysWorksiteFacts.EMPTY;
    }

    static Optional<String> nativeJob(Entity body,UUID bodyId,UUID colonyId) {
        var nativeBody = nativeBody(body);
        if (nativeBody == null || !(nativeBody.level() instanceof ServerLevel level)) return Optional.empty();
        try {
            var loader = nativeBody.getClass().getClassLoader();
            Class<?> colonies = loader.loadClass(CORE + "colony.api.Colonies");
            Class<?> colonyType = loader.loadClass(CORE + "colony.api.Colony");
            var coloniesAtServer = (Optional<?>) colonies.getMethod("of",MinecraftServer.class,UUID.class)
                .invoke(null,level.getServer(),colonyId);
            if (coloniesAtServer.isEmpty()) return Optional.empty();
            Object colony = coloniesAtServer.get();
            Class<?> recordType = loader.loadClass(CORE + "resident.api.Resident");
            var known = (Iterable<?>) colonyType.getMethod("residents").invoke(colony);
            boolean listed = false;
            for (Object entry : known) {
                if (bodyId.equals(recordType.getMethod("id").invoke(entry))) {
                    listed = true;
                    break;
                }
            }
            if (!listed) return Optional.empty();
            Class<?> residents = loader.loadClass(CORE + "front.api.read.Residents");
            Class<?> sourceType = loader.loadClass(CORE + "front.api.read.Residents$Source");
            var source = (Optional<?>) residents.getMethod("source",ResourceLocation.class).invoke(null,LIVING);
            if (source.isEmpty()) return Optional.empty();
            var snapshot = (Optional<?>) sourceType.getMethod("snapshot",ServerLevel.class,colonyType,UUID.class)
                .invoke(source.get(),level,colony,bodyId);
            if (snapshot.isEmpty()) return Optional.empty();
            Class<?> facts = loader.loadClass(CORE + "front.api.read.Residents$Snapshot");
            if (!bodyId.equals(facts.getMethod("id").invoke(snapshot.get()))) return Optional.empty();
            var job = (Optional<?>) facts.getMethod("doing").invoke(snapshot.get());
            return job.map(Object::toString).or(() -> Optional.of("folkways_vanilla:resident"));
        } catch (ReflectiveOperationException | LinkageError absent) {
            return Optional.empty();
        }
    }

}
