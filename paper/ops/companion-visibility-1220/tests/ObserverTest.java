package local.tlmcompat.hybrid;

import com.github.tartaricacid.touhoulittlemaid.entity.passive.EntityMaid;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import java.nio.charset.StandardCharsets;
import java.util.*;
import net.minecraft.world.damagesource.DamageSource;
import net.minecraft.world.entity.projectile.Projectile;
import org.bukkit.*;
import org.bukkit.craftbukkit.entity.CraftEntity;
import org.bukkit.entity.Entity;
import org.bukkit.entity.Player;
import org.bukkit.plugin.Plugin;

public class ObserverTest {
    static int checks;
    static void check(boolean ok) {
        checks++;
        if (!ok) throw new AssertionError("observer check " + checks);
    }
    static class Observer extends CraftEntity implements Player {
        final Set<Entity> blocked = new HashSet<>(), hiddenByPlugin = new HashSet<>();
        final List<JsonObject> messages = new ArrayList<>();
        boolean listens = true, online = true, broken;
        Observer(int id, World w) { super(id, 0, w); }
        public boolean isOnline() { return online; }
        public boolean canSee(Entity body) { return !hiddenByPlugin.contains(body); }
        public boolean hasLineOfSight(Entity body) { return !blocked.contains(body); }
        public Set<String> getListeningPluginChannels() { return listens ? Set.of("mcagent:event") : Set.of(); }
        public void sendPluginMessage(Plugin sender, String channel, byte[] bytes) {
            if (broken) throw new IllegalStateException("simulated send failure");
            if (!"mcagent:event".equals(channel) || bytes.length > 16_384 || bytes[0] != '{')
                throw new AssertionError("wire format");
            messages.add(JsonParser.parseString(new String(bytes, StandardCharsets.UTF_8)).getAsJsonObject());
        }
        JsonObject last() { return messages.getLast(); }
    }

    static boolean text(JsonObject frame, String key, String value) {
        return frame.has(key) && frame.get(key).getAsString().equals(value);
    }
    static MaidVoiceSpeakerBinding.Projection projection(CraftEntity body) {
        return new MaidVoiceSpeakerBinding.Projection(body.id, body.eid, "player", "PRIVATE_NAME");
    }

    public static void main(String[] ignored) {
        List<Player> viewers = new ArrayList<>();
        World w = () -> viewers;
        World elsewhere = List::of;
        var host = new HybridMaidPlugin();
        var nativeActor = new CraftEntity(101, 1, w);
        var maid = new EntityMaid(nativeActor);
        HybridMaidPlugin.nativeBody = maid;
        var avatar = new CraftEntity(202, 1, w);
        var enemy = new CraftEntity(303, 4, w);
        var main = new Observer(11, w);
        var proxy = new Observer(12, w);
        var events = new CompanionCombatEvents(host);
        check(host.registered);
        viewers.add(main);
        viewers.add(proxy);
        nativeActor.tracking.add(main);
        avatar.tracking.add(proxy);
        enemy.tracking.addAll(viewers);
        host.visible.put(main, projection(nativeActor));
        host.visible.put(proxy, projection(avatar));
        var weapon = new DamageSource(maid, true);
        Runnable strike = () -> events.hit(maid, enemy, weapon, 4);
        strike.run();
        check(main.messages.size() == 1 && proxy.messages.size() == 1);
        JsonObject hit = main.last();
        check(text(hit, "kind", "combat") && text(hit, "id", "companion_attack"));
        check(text(hit, "source", "companion") && text(hit, "action", "melee") && !hit.has("spellId"));
        check(hit.get("eventId").equals(proxy.last().get("eventId")) && hit.get("occurredAt").getAsLong() > 0);
        check(hit.get("schemaVersion").getAsInt() == 1 && text(hit, "world", "minecraft:overworld"));
        check(text(hit.getAsJsonObject("actor"), "uuid", nativeActor.id.toString()));
        JsonObject model = proxy.last().getAsJsonObject("actor");
        check(text(model, "uuid", avatar.id.toString()) && model.get("entityId").getAsInt() == 202);
        check(text(model, "companionId", nativeActor.id.toString()));
        check(text(hit.getAsJsonObject("target"), "uuid", enemy.id.toString()));
        check(hit.getAsJsonObject("position").get("x").getAsDouble() == 4 && !hit.toString().contains("PRIVATE_NAME"));
        proxy.blocked.add(enemy);
        events.hit(maid, enemy, new DamageSource(new Projectile(), false), 1);
        check(text(proxy.last(), "action", "ranged") && !proxy.last().has("target"));
        check(proxy.last().getAsJsonObject("position").get("x").getAsDouble() == 1);
        check(!proxy.last().toString().contains(enemy.id.toString()));
        check(!hit.get("eventId").equals(main.last().get("eventId")));
        viewers.remove(proxy);
        int count = main.messages.size();
        main.listens = false; strike.run(); main.listens = true;
        main.online = false; strike.run(); main.online = true;
        main.world = elsewhere; strike.run(); main.world = w;
        main.x = 25.01; strike.run();
        main.x = Double.NaN; strike.run(); main.x = 0;
        main.hiddenByPlugin.add(nativeActor); strike.run(); main.hiddenByPlugin.clear();
        main.blocked.add(nativeActor); strike.run(); main.blocked.clear();
        host.visible.remove(main); strike.run(); host.visible.put(main, projection(nativeActor));
        nativeActor.eid++; strike.run(); nativeActor.eid--;
        nativeActor.tracking.clear(); strike.run(); nativeActor.tracking.add(main);
        nativeActor.hidden = true; strike.run(); nativeActor.hidden = false;
        host.configured = false; strike.run(); host.configured = true;
        check(main.messages.size() == count);
        main.x = 25; strike.run(); main.x = 0;
        check(main.messages.size() == ++count);
        enemy.hidden = true; strike.run(); enemy.hidden = false;
        check(!main.last().has("target"));
        enemy.x = 24.1; strike.run(); enemy.x = 4;
        check(!main.last().has("target"));
        enemy.world = elsewhere; strike.run(); enemy.world = w;
        check(!main.last().has("target"));
        count = main.messages.size();
        events.hit(maid, enemy, weapon, 0);
        events.hit(maid, enemy, weapon, Float.NaN);
        events.hit(maid, enemy, new DamageSource(maid, false), 4);
        events.staffCast(maid, enemy, true, "private data");
        check(main.messages.size() == count);
        Bukkit.tick += 20;
        enemy.onDamage = strike;
        events.staffDamage(maid, enemy, 4, nativeActor);
        check(main.messages.size() == count);
        events.staffCast(maid, enemy, true, "starbolt");
        check(main.messages.size() == ++count && text(main.last(), "spellId", "starbolt"));
        check(text(main.last(), "id", "companion_cast") && text(main.last(), "action", "cast")
                && text(main.last(), "effect", "hit"));
        events.staffCast(maid, main, false, "heal");
        check(text(main.last(), "effect", "heal") && main.last().has("target"));
        enemy.onDamage = () -> { throw new IllegalArgumentException("game refusal"); };
        try { events.staffDamage(maid, enemy, 1, nativeActor); throw new AssertionError("must propagate"); }
        catch (IllegalArgumentException expected) { }
        strike.run();
        check(text(main.last(), "action", "melee"));
        var facade = new Observer(888, w);
        facade.id = nativeActor.id;
        count = main.messages.size();
        events.residentCast(main, "fortify");
        check(main.messages.size() == count);
        Bukkit.main = false;
        events.residentCast(facade, "fortify");
        check(main.messages.size() == count && Bukkit.pending != null);
        Bukkit.main = true;
        Bukkit.pending.run();
        check(main.messages.size() == count + 1 && text(main.last(), "spellId", "fortify"));
        check(!main.last().has("effect") && !main.last().has("target"));
        main.broken = true; viewers.add(proxy); count = proxy.messages.size(); strike.run();
        check(proxy.messages.size() == count + 1);
        Bukkit.tick += 20;
        main.broken = false;
        count = main.messages.size();
        for (int i = 0; i < 40; i++) strike.run();
        check(main.messages.size() == count + 24);
        Bukkit.tick += 20; strike.run();
        check(main.messages.size() == count + 25);
        events.close(); strike.run(); events.residentCast(facade, "fortify");
        check(!host.registered && main.messages.size() == count + 25);
        System.out.println("PASS " + checks + " observer checks");
    }
}
