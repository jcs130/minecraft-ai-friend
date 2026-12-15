package org.afuhome.agentfriend;

import java.lang.reflect.Method;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.logging.Logger;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.bukkit.Bukkit;
import org.bukkit.Location;
import org.bukkit.entity.Player;
import org.bukkit.plugin.Plugin;

/**
 * Read-only projection of loaded ConditionalEvents public-building cuboids.
 * Does not re-fire an event, infer rules from chat text or grant any permission.
 * Deliberately excludes item, use, container, command and conditional action groups.
 */
final class PublicStructureGuards {
    static final String REASON = "public_structure_guard";
    static final String UNKNOWN = "unknown_public_structure_rule";
    private static final Pattern WORLD = Pattern.compile("%block_world%\\s*==\\s*([A-Za-z0-9_.:/-]{1,128})");
    private static final Pattern AXIS = Pattern.compile("%block_([xyz])%\\s*(==|>=|<=)\\s*(-?\\d{1,9})");
    private static final String PREFIX = "qd_public_structure_";

    record Box(String event, String world, String action, int x1,int y1,int z1, int x2,int y2,int z2) {
        boolean contains(String level, String operation, int x, int y, int z) {
            return action.equals(operation) && world.equals(level) && x >= x1 && x <= x2
                    && y >= y1 && y <= y2 && z >= z1 && z <= z2;
        }

        ProtectionArea area(Location at) {
            return ProtectionArea.box(event, "公共设施", at.getWorld(), x1, y1, z1, x2, y2, z2);
        }
    }

    static Box parse(String name, String type, List<?> conditions) {
        String op = switch (type) {
            case "BLOCK_BREAK" -> "break";
            case "BLOCK_PLACE" -> "place";
            default -> "";
        };
        if (op.isEmpty() || !name.startsWith(PREFIX) || !name.endsWith("_" + op)
                || !name.matches("[a-z0-9_]{1,100}")) return null;
        String world = null;
        int[] low = {Integer.MIN_VALUE, Integer.MIN_VALUE, Integer.MIN_VALUE};
        int[] high = {Integer.MAX_VALUE, Integer.MAX_VALUE, Integer.MAX_VALUE};
        for (Object expression : conditions) {
            if (!(expression instanceof String value)) return null;
            Matcher level = WORLD.matcher(value.trim());
            if (level.matches()) {
                if (world != null) return null;
                world = level.group(1);
                continue;
            }
            Matcher axis = AXIS.matcher(value.trim());
            if (!axis.matches()) return null;
            int index = "xyz".indexOf(axis.group(1));
            int point = Integer.parseInt(axis.group(3));
            if (!axis.group(2).equals("<=")) low[index] = Math.max(low[index],point);
            if (!axis.group(2).equals(">=")) high[index] = Math.min(high[index],point);
        }
        if (world == null) return null;
        for (int i = 0; i < 3; i++)
            if (low[i] == Integer.MIN_VALUE || high[i] == Integer.MAX_VALUE || low[i] > high[i]) return null;
        return new Box(name,world,op,low[0],low[1],low[2],high[0],high[1],high[2]);
    }

    private record Guard(Object event, Method enabled, String exceptPermission, Box box, boolean conditional) {}
    record Match(Box box, String reason) {}
    private static final Match UNREADABLE = new Match(null, UNKNOWN);
    private final Logger logger;
    private Plugin source;
    private Method managerAccess, eventsAccess;
    private Object loaded;
    private int size;
    private List<Guard> guards = List.of();
    private boolean warned;

    PublicStructureGuards(Logger logger) { this.logger = logger; }

    private static Object get(Object object, String method) throws ReflectiveOperationException {
        return object.getClass().getMethod(method).invoke(object);
    }

    private static boolean cancels(Object event) throws ReflectiveOperationException {
        List<?> groups = (List<?>) get(event, "getActionGroups");
        if (groups.size() != 1 || !"default".equals(get(groups.getFirst(), "getName"))) return false;
        List<?> actions = (List<?>) get(groups.getFirst(),"getActions");
        if (actions.isEmpty()) return false;
        Object action = actions.getFirst();
        return "CANCEL_EVENT".equals(((Enum<?>) get(action, "getType")).name())
                && "true".equalsIgnoreCase(String.valueOf(get(action, "getActionLine")).trim());
    }

    // The existing soft dependency is optional in plain Paper installations.
    // Observe the manager's current list rather than reading possibly inactive rules from disk.
    private void refresh(Plugin ce) throws ReflectiveOperationException {
        if (source != ce) {
            managerAccess = ce.getClass().getMethod("getEventsManager");
            eventsAccess = managerAccess.getReturnType().getMethod("getEvents");
            loaded = null;
            source = ce;
        }
        Object manager = managerAccess.invoke(ce);
        List<?> list = (List<?>) eventsAccess.invoke(manager);
        if (list == loaded && size == list.size()) return;
        List<Guard> found = new ArrayList<>();
        for (Object event : list) {
            String name = (String) get(event,"getName");
            if (name == null || !name.startsWith(PREFIX)) continue;
            String type = ((Enum<?>) get(event,"getEventType")).name();
            if (!type.equals("BLOCK_BREAK") && !type.equals("BLOCK_PLACE")) continue;
            Box box = parse(name, type, (List<?>) get(event, "getConditions"));
            if (box == null) {
                warn("unsupported geometry on " + name);
                continue;
            }
            String except = (String) get(event, "getIgnoreWithPermission");
            boolean conditional = !cancels(event) || Boolean.TRUE.equals(get(event,"isOneTime"))
                    || ((Number) get(event,"getCooldown")).longValue() > 0;
            found.add(new Guard(event,event.getClass().getMethod("isEnabled"),except,box,conditional));
        }
        guards = List.copyOf(found);
        loaded = list;
        size = list.size();
        logger.info("Loaded " + guards.size() + " ConditionalEvents public structure checks ("
                + guards.stream().filter(Guard::conditional).count() + " conditional)");
    }

    private void warn(String reason) {
        if (!warned) logger.warning("Public structure guard inspection incomplete: " + reason);
        warned = true;
    }

    Match lookup(Player player, String action, Location at) {
        if (!action.equals("break") && !action.equals("place")) return null;
        Plugin ce = Bukkit.getPluginManager().getPlugin("ConditionalEvents");
        if (ce == null || !ce.isEnabled()) return null;
        try {
            refresh(ce);
            for (Guard guard : guards) {
                Box box = guard.box;
                if (!box.contains(at.getWorld().getName(), action, at.getBlockX(), at.getBlockY(), at.getBlockZ())) continue;
                if (!Boolean.TRUE.equals(guard.enabled.invoke(guard.event))) continue;
                if (guard.exceptPermission != null && !guard.exceptPermission.isBlank()
                        && player.hasPermission(guard.exceptPermission)) continue;
                return guard.conditional ? UNREADABLE : new Match(box,REASON);
            }
        } catch (ReflectiveOperationException | LinkageError | RuntimeException failure) {
            warn(failure.getClass().getSimpleName());
            return UNREADABLE;
        }
        return null;
    }
}
