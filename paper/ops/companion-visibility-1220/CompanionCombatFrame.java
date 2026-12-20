package local.tlmcompat.hybrid;

import com.google.gson.JsonObject;
import java.nio.charset.StandardCharsets;
import java.util.UUID;
import java.util.regex.Pattern;

/** Public presentation only. Never a personal cast, damage credit or quest receipt. */
final class CompanionCombatFrame {
    static final String CHANNEL = "mcagent:event";
    static final double RANGE = 24;
    private static final Pattern SPELL = Pattern.compile("[a-z0-9_]{1,48}");

    record Point(double x, double y, double z) {
        boolean valid() {
            return Math.abs(x) <= 30_000_000 && Math.abs(y) <= 30_000_000 && Math.abs(z) <= 30_000_000;
        }
        boolean near(Point p) {
            double dx = x - p.x, dy = y - p.y, dz = z - p.z;
            return valid() && p.valid() && dx * dx + dy * dy + dz * dz <= RANGE * RANGE;
        }
        JsonObject json() {
            var out = new JsonObject();
            out.addProperty("x", x);
            out.addProperty("y", y);
            out.addProperty("z", z);
            return out;
        }
    }

    // UUID and entityId must describe the same *visible* body on this connection.
    record Body(UUID uuid, int entityId, Point position) {
        boolean valid() { return uuid != null && entityId > 0 && position != null && position.valid(); }
        JsonObject json() {
            var out = new JsonObject();
            out.addProperty("uuid", uuid.toString());
            out.addProperty("entityId", entityId);
            out.add("position", position.json());
            return out;
        }
    }

    enum Action { MELEE, RANGED, CAST }
    enum Effect { HIT, HEAL, CAST_ONLY }

    record Event(UUID id, long at, UUID companion, String world, Action action, Effect effect, String spell) {
        byte[] encode(Point viewer, Body actor, Body target) {
            if (viewer == null || actor == null || !actor.valid() || !viewer.near(actor.position())
                    || companion == null || id == null || at < 1 || world == null || world.length() > 128
                    || !world.matches("[a-z0-9_.-]+:[a-z0-9_./-]+") || action == null || effect == null) return null;
            boolean cast = action == Action.CAST;
            if (cast ? spell == null || !SPELL.matcher(spell).matches() : spell != null || effect != Effect.HIT)
                return null;
            if (target != null && (!target.valid() || !viewer.near(target.position())
                    || effect == Effect.CAST_ONLY)) target = null;
            JsonObject packet = new JsonObject();
            packet.addProperty("schemaVersion", 1);
            packet.addProperty("kind", "combat");
            packet.addProperty("source", "companion");
            packet.addProperty("eventId", id.toString());
            packet.addProperty("occurredAt", at);
            packet.addProperty("world", world);
            packet.addProperty("id", cast ? "companion_cast" : "companion_attack");
            packet.addProperty("action", action.name().toLowerCase(java.util.Locale.ROOT));
            packet.addProperty("title", cast ? "伙伴施法" : "伙伴攻击");
            if (cast) packet.addProperty("spellId", spell);
            if (effect != Effect.CAST_ONLY) packet.addProperty("effect", effect == Effect.HEAL ? "heal" : "hit");
            packet.addProperty("tone", effect == Effect.HEAL ? "healing" : cast ? "arcane" : "neutral");
            packet.addProperty("body", switch (effect) {
                case CAST_ONLY -> "技能发动";
                case HEAL -> "治疗生效";
                case HIT -> cast ? "法术命中" : action == Action.RANGED ? "远程命中" : "近战命中";
            });
            JsonObject rendered = actor.json();
            rendered.addProperty("companionId", companion.toString());
            packet.add("actor", rendered);
            if (target != null) packet.add("target", target.json());
            packet.add("position", (target == null ? actor : target).position().json());
            byte[] bytes = packet.toString().getBytes(StandardCharsets.UTF_8);
            return bytes.length <= 16_384 ? bytes : null;
        }
    }
}
