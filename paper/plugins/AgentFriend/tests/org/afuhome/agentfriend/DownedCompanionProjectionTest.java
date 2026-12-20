package org.afuhome.agentfriend;

import java.lang.reflect.Proxy;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import java.util.function.BiFunction;
import org.bukkit.Bukkit;
import org.bukkit.Server;
import org.bukkit.World;
import org.bukkit.entity.Entity;
import org.bukkit.entity.LivingEntity;
import org.bukkit.entity.Player;
import org.bukkit.metadata.MetadataValue;
import org.bukkit.plugin.Plugin;
import org.bukkit.plugin.PluginManager;

/** Isolated Bukkit API doubles, no plugin startup, server or connected player. */
public final class DownedCompanionProjectionTest {
    private static final UUID BODY = new UUID(0, 20), VIEWER = new UUID(0, 21);
    private static int checks;
    private static boolean showBody, tracked = true, hidden, wrongWorld, invisible;
    private static List<Entity> near = List.of();
    private static Player viewer;
    private static World world;
    private static Plugin bridge;

    @SuppressWarnings("unchecked")
    private static <T> T api(Class<T> type, BiFunction<String,Object[],Object> call) {
        return (T) Proxy.newProxyInstance(type.getClassLoader(), new Class<?>[]{type}, (proxy, method, args) ->
            switch (method.getName()) {
                case "hashCode" -> System.identityHashCode(proxy);
                case "equals" -> proxy == args[0];
                case "toString" -> type.getSimpleName();
                default -> call.apply(method.getName(), args);
            });
    }

    private static Player avatar(int number, UUID origin, Plugin issuer) {
        var tag = api(MetadataValue.class, (method,args) -> switch (method) {
            case "getOwningPlugin" -> issuer;
            case "value" -> origin;
            default -> throw new AssertionError(method);
        });
        return api(Player.class, (method,args) -> switch (method) {
            case "isValid" -> true;
            case "isInvisible", "isDead" -> false;
            case "getWorld" -> wrongWorld ? null : world;
            case "getTrackedBy" -> tracked ? Set.of(viewer) : Set.of();
            case "getUniqueId" -> new UUID(0, number);
            case "getEntityId" -> number;
            case "getMetadata" -> "qd-companion-avatar-origin".equals(args[0]) ? List.of(tag) : List.of();
            default -> throw new AssertionError(method);
        });
    }

    private static void expect(int id, String label) {
        var p = DownedCompanionProjection.tracked(viewer, BODY);
        if (id == 0 ? p != null : p == null || p.entityId() != id || !p.uuid().equals(new UUID(0,id)))
            throw new AssertionError(label);
        checks++;
    }

    public static void main(String[] args) throws Exception {
        world = api(World.class, (method,a) -> { throw new AssertionError(method); });
        bridge = api(Plugin.class, (method,a) -> method.equals("isEnabled"));
        var manager = api(PluginManager.class, (method,a) -> "QiandengjiMaidBridge".equals(a[0]) ? bridge : null);
        var body = api(LivingEntity.class, (method,a) -> switch (method) {
            case "getUniqueId" -> BODY;
            case "getEntityId" -> 20;
            case "getWorld" -> world;
            case "isValid" -> true;
            case "isInvisible" -> invisible;
            case "isDead" -> false;
            case "getTrackedBy" -> Set.of(viewer);
            case "getNearbyEntities" -> near;
            default -> throw new AssertionError(method);
        });
        viewer = api(Player.class, (method,a) -> switch (method) {
            case "getUniqueId" -> VIEWER;
            case "getWorld" -> world;
            case "isOnline" -> true;
            case "canSee" -> a[0] == body ? showBody : !hidden;
            default -> throw new AssertionError(method);
        });
        var server = api(Server.class, (method,a) -> switch (method) {
            case "isPrimaryThread" -> true;
            case "getPlayer" -> viewer;
            case "getEntity" -> BODY.equals(a[0]) ? body : null;
            case "getPluginManager" -> manager;
            default -> throw new AssertionError(method);
        });
        var field = Bukkit.class.getDeclaredField("server");
        field.setAccessible(true);
        Object previous = field.get(null);
        field.set(null, server);
        try {
            showBody = true;
            expect(20,"native");
            showBody = false;
            expect(0,"no projection");
            near = List.of(avatar(22,BODY,bridge),avatar(23,new UUID(0,99),bridge));
            expect(22,"one matching verified origin");
            tracked = false; expect(0,"untracked");
            tracked = true; hidden = true; expect(0,"hidden");
            hidden = false; wrongWorld = true; expect(0,"cross-world");
            wrongWorld = false; invisible = true; expect(0,"invisible body");
            invisible = false;
            near = List.of(avatar(22,BODY,null)); expect(0,"foreign metadata");
            near = List.of(avatar(22,BODY,bridge),avatar(24,BODY,bridge)); expect(0,"ambiguous");
            near = List.of(avatar(24,BODY,bridge)); expect(24,"fresh projection");
            near = List.of(); expect(0,"projection removed");
        } finally {
            field.set(null,previous);
        }
        System.out.println("DownedCompanionProjectionTest: " + checks + " passed");
    }
}
