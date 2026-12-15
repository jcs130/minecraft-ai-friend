package org.afuhome.worldvariety;

import com.olencounters.OlEncountersPlugin;
import com.olencounters.config.ConfigManager;
import com.olencounters.compat.YouerChunks;
import java.util.concurrent.atomic.AtomicInteger;
import com.olencounters.event.MeteorType;
import com.olencounters.event.RadiusShape;
import com.olencounters.location.LocationFinder;
import java.lang.reflect.Constructor;
import java.lang.reflect.Method;
import java.util.Optional;
import java.util.concurrent.CompletableFuture;
import org.bukkit.Bukkit;
import org.bukkit.Location;
import org.bukkit.World;

/**
 * Isolated adapter for OlEncounters 1.7.0-qd-youer1. Its public API only takes
 * random coordinates. Replace just that choice and call the very same async
 * candidate validator. It still owns cooldown, terrain, claims, chunk snapshots
 * and the per-search shared budget. No direct world load or generation fallback.
 */
final class NativePatrolSearch implements AutoCloseable {
    private static final MeteorType TYPE = MeteorType.SMALL;
    private final LocationFinder finder;
    private final World world;
    private final int min, max, margin;
    private final Constructor<?> candidate;
    private final Method validate, accepted, location;
    private final Object context;
    private final CompletableFuture<?> stop;
    private final long deadlineNanos;
    private final AtomicInteger requests;
    private final int budget;
    private boolean exhausted;
    final int limit;
    final long delayTicks;

    NativePatrolSearch(OlEncountersPlugin ol, World w) throws ReflectiveOperationException {
        if (!Bukkit.isPrimaryThread() || !"1.7.0-qd-youer1".equals(ol.getDescription().getVersion()))
            throw new IllegalStateException("unverified_native_finder");
        finder = ol.getLocationFinder();
        world = w;
        var config = ol.getConfigManager();
        int maxAttempts = config.getMaxLocationAttempts(TYPE);
        long timeout = config.getLocationSearchTimeoutMillis();
        min = config.getMinEventDistance(TYPE);
        max = config.getMaxEventDistance(TYPE);
        margin = Math.max(19,config.getLocationSearchWorldBorderMargin());
        limit = Math.min(5, maxAttempts);
        delayTicks = Math.max(1L,config.getLocationSearchBatchDelayTicks());
        if (config.isLocationChunkGenerationAllowed() || config.getLocationSearchBatchSize()!=1
                || limit<1 || timeout<1 || timeout>60_000L
                || config.getLocationSearchChunkBudget()<1
                || config.getTypeConfig(TYPE).impactRadius()>18)
            throw new IllegalStateException("incompatible_finder_policy");
        deadlineNanos = System.nanoTime() + timeout*1_000_000L;
        Class<?> search = part("SearchContext"), point = part("Candidate"), outcome = part("CandidateOutcome");
        Constructor<?> create = search.getDeclaredConstructor(LocationFinder.class,World.class,MeteorType.class,
                ConfigManager.LocationPreset.class,int.class,int.class,RadiusShape.class,
                int.class,int.class,int.class,int.class,long.class,boolean.class);
        candidate = point.getDeclaredConstructor(int.class,int.class,int.class);
        validate = LocationFinder.class.getDeclaredMethod("validateCandidate",search,point);
        accepted = outcome.getDeclaredMethod("accepted");
        location = outcome.getDeclaredMethod("location");
        var result = search.getDeclaredField("result");
        var requestField = search.getDeclaredField("snapshotRequests");
        var budgetField = search.getDeclaredField("chunkBudget");
        for (var member : new java.lang.reflect.AccessibleObject[]{create,candidate,validate,accepted,location,result,requestField,budgetField})
            member.setAccessible(true);
        context = create.newInstance(finder,w,TYPE,config.getLocationPreset(TYPE),min,max,RadiusShape.CIRCLE,
                maxAttempts,1,config.getLocationSearchExpansionStages(),
                config.getLocationSearchChunkBudget(),timeout,false);
        stop = (CompletableFuture<?>)result.get(context);
        requests = (AtomicInteger)requestField.get(context);
        budget = budgetField.getInt(context);
        if (budget!=config.getLocationSearchChunkBudget()) throw new IllegalStateException("budget_mismatch");
    }

    private static Class<?> part(String name) throws ReflectiveOperationException {
        return Class.forName(LocationFinder.class.getName()+"$"+name,false,LocationFinder.class.getClassLoader());
    }

    boolean inBounds(PatrolSites.Site site) {
        var origin = world.getSpawnLocation();
        var border = world.getWorldBorder();
        var center = border.getCenter();
        return site.y()-2>=world.getMinHeight() && site.y()+13<world.getMaxHeight()
                && site.eligible(origin.getBlockX(),origin.getBlockZ(),min,max,
                        center.getX(),center.getZ(),border.getSize()/2-margin);
    }

    boolean current() { return !stop.isDone() && System.nanoTime()-deadlineNanos<0; }

    boolean mayTryNext() { return !exhausted && current() && requests.get()<budget; }

    // Native terrain samples use expiring chunk tickets. Between the snapshot
    // and CoreProtect's asynchronous reply the *same* chunk may unload. Read
    // that one full column once more with generation off and the same budget.
    // Never load neighbouring chunks here or hold tickets while players travel.
    CompletableFuture<Boolean> confirm(SiteCheck check) {
        if (!Bukkit.isPrimaryThread() || !current() || !inBounds(check.site())
                || !check.site().readyToProbe(world)) return CompletableFuture.completedFuture(false);
        int x = check.site().x()>>4, z = check.site().z()>>4;
        if (world.isChunkLoaded(x,z)) return CompletableFuture.completedFuture(check.verify());
        if (!check.site().contained() || !world.isChunkGenerated(x,z) || requests.get()>=budget)
            return CompletableFuture.completedFuture(false);
        requests.incrementAndGet();
        return YouerChunks.load(world,x,z,false,stop).thenApply(chunk ->
                Bukkit.isPrimaryThread() && current() && chunk!=null && chunk.getWorld()==world
                        && chunk.getX()==x && chunk.getZ()==z && world.isChunkLoaded(x,z) && check.verify());
    }

    record SiteCheck(PatrolSites.Site site, java.util.function.BooleanSupplier live) {
        boolean verify(){ return live.getAsBoolean(); }
    }

    CompletableFuture<Optional<Location>> test(PatrolSites.Site site, int attempt)
            throws ReflectiveOperationException {
        if (!Bukkit.isPrimaryThread() || !current() || attempt<1 || attempt>limit || !inBounds(site))
            throw new IllegalStateException("patrol_search_inactive");
        Object p = candidate.newInstance(site.x(),site.z(),attempt);
        var stage = (CompletableFuture<?>)validate.invoke(finder,context,p);
        // The native completion may run off the Bukkit thread. Only unwrap
        // its record here. Match location and re-check permissions on main.
        return stage.handle((value,error) -> {
            if (error!=null) {
                Throwable cause = error;
                while (cause instanceof java.util.concurrent.CompletionException && cause.getCause()!=null)
                    cause = cause.getCause();
                if (cause.getClass().getName().equals(LocationFinder.class.getName()+"$ChunkBudgetExceededException")) {
                    exhausted = true;
                    return Optional.empty();
                }
                throw new java.util.concurrent.CompletionException(cause);
            }
            try {
                if (!Boolean.TRUE.equals(accepted.invoke(value))) return Optional.empty();
                return Optional.of((Location)location.invoke(value));
            } catch (ReflectiveOperationException e) {
                throw new IllegalStateException("invalid_native_result",e);
            }
        });
    }

    // This is our own search context, never a shared chunk future.
    @Override public void close() { stop.complete(null); }
}
