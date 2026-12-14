package dev.god.godvoice;

import java.lang.reflect.Proxy;
import java.util.List;
import java.util.UUID;
import net.kyori.adventure.text.TextComponent;
import org.bukkit.GameMode;
import org.bukkit.Location;
import org.bukkit.NamespacedKey;
import org.bukkit.World;
import org.bukkit.entity.Player;

/** Two synthetic sessions. No LAN traffic, body operation, live account or voice. */
public final class NpcNearbyMessageTest {
    private static final UUID BODY = UUID.randomUUID(), RECEIVER = UUID.randomUUID(), REQUEST = UUID.randomUUID();
    private static final NpcDialoguePolicy.Profile PROFILE = new NpcDialoguePolicy.Profile(
            BODY, UUID.randomUUID(), "numen", "Test", "qa", 8, List.of("向导"));
    private static int checks;
    private static void check(boolean ok) {
        if (!ok) throw new AssertionError("nearby check " + (checks + 1));
        checks++;
    }
    private static World world() {
        UUID id = UUID.randomUUID();
        return (World) Proxy.newProxyInstance(World.class.getClassLoader(), new Class<?>[]{World.class},
            (self, method, args) -> switch (method.getName()) {
                case "equals" -> self == args[0];
                case "getUID" -> id;
                case "getKey" -> NamespacedKey.minecraft("aincrad");
                default -> throw new AssertionError(method.getName());
            });
    }
    private static Player actor(UUID id, World w, double x, boolean visible) {
        return (Player) Proxy.newProxyInstance(Player.class.getClassLoader(), new Class<?>[]{Player.class},
            (self, method, args) -> switch (method.getName()) {
                case "getWorld" -> w;
                case "getUniqueId" -> id;
                case "getLocation" -> new Location(w, x, 71, -8.25);
                case "getGameMode" -> GameMode.SURVIVAL;
                case "isValid", "isOnline", "hasLineOfSight" -> true;
                case "isInvisible", "isDead" -> false;
                case "canSee" -> visible;
                default -> throw new AssertionError(method.getName());
            });
    }
    private static NpcNearbyMessage sample(Player observer, Player actor, long start) {
        return NpcNearbyMessage.sample(observer, actor, PROFILE, REQUEST, false, true, "看这边", start, 20_000);
    }
    public static void main(String[] args) {
        World w = world();
        Player body = actor(BODY, w, .5, true);
        Player viewer = actor(RECEIVER, w, 8.5, true);
        var sample = sample(viewer, body, 19_999);
        var row = sample.payload();
        check(row.get("type").getAsString().equals("npc_nearby_message"));
        check(row.get("speakerUuid").getAsString().equals(BODY.toString()));
        check(row.get("speakerKind").getAsString().equals("numen"));
        check(row.get("recipientUuid").getAsString().equals(RECEIVER.toString()));
        check(row.get("requestId").getAsString().equals(REQUEST.toString()));
        check(row.get("speechRequestId").getAsString().equals(REQUEST.toString()));
        check(row.get("worldKey").getAsString().equals("minecraft:aincrad"));
        check(row.get("worldUuid").getAsString().equals(w.getUID().toString()));
        check(row.getAsJsonObject("position").get("x").getAsDouble() == .5);
        check(row.getAsJsonObject("position").get("z").getAsDouble() == -8.25);
        check(row.get("observedAt").getAsLong() == 20_000 && row.get("occurredAt").getAsLong() == 19_999);
        check(!row.get("trusted").getAsBoolean() && !row.has("ownerId") && !row.has("operationId"));
        check(sample.caption().insertion().equals(row.get("messageId").getAsString()));
        check(((TextComponent)sample.caption()).content().equals("[附近] 向导：看这边"));
        check(sample(actor(UUID.randomUUID(), w, 5, true), body, 19_999).messageId().equals(sample.messageId()));
        check(sample(viewer, actor(UUID.randomUUID(), w, .5, true), 19_999) == null);
        check(sample(viewer, body, 4_999) == null && sample(viewer, body, 20_001) == null);
        check(sample(actor(RECEIVER, w, 8.51, true), body, 19_999) == null);
        check(sample(actor(RECEIVER, world(), 8.5, true), body, 19_999) == null);
        check(sample(actor(RECEIVER, w, 1, false), body, 19_999) == null);
        check(sample(body, body, 19_999) == null);
        var answer = NpcNearbyMessage.sample(viewer, body, PROFILE, REQUEST, true, true, "看这边", 20_000, 20_000);
        check(answer.speechRequestId().equals(NpcDialoguePolicy.speechId(BODY, "social_" + REQUEST)));
        check(!answer.messageId().equals(sample.messageId()));
        check(!NpcNearbyMessage.sample(viewer, body, PROFILE, REQUEST, true, false,
                "看这边", 20_000, 20_000).payload().has("speechRequestId"));
        System.out.println("Nearby Numen captions: " + checks + " checks passed");
    }
}
