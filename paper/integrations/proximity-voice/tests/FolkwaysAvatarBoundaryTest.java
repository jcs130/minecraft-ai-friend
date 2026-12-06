package dev.god.godvoice;

import java.lang.reflect.Proxy;
import java.util.List;
import java.util.UUID;
import org.bukkit.metadata.FixedMetadataValue;
import org.bukkit.plugin.Plugin;

public final class FolkwaysAvatarBoundaryTest {
    private static int checks;

    private static void check(boolean condition) {
        if (!condition) throw new AssertionError("Avatar boundary check " + (checks + 1));
        checks++;
    }

    private static Plugin placeholder() {
        return (Plugin) Proxy.newProxyInstance(Plugin.class.getClassLoader(), new Class<?>[]{Plugin.class},
                (proxy, method, args) -> { throw new AssertionError("No plugin method should be called"); });
    }

    public static void main(String[] args) {
        Plugin trusted = placeholder();
        Plugin foreign = placeholder();
        UUID origin = UUID.randomUUID();
        UUID avatar = UUID.randomUUID();
        var correct = new FixedMetadataValue(trusted, avatar);
        var impostor = new FixedMetadataValue(foreign, avatar);
        var stringValue = new FixedMetadataValue(trusted, avatar.toString());
        check(FolkwaysAvatars.ownedUuid(List.of(correct), trusted).equals(avatar));
        check(FolkwaysAvatars.ownedUuid(List.of(impostor, correct), trusted).equals(avatar));
        check(FolkwaysAvatars.ownedUuid(List.of(impostor), trusted) == null);
        check(FolkwaysAvatars.ownedUuid(List.of(correct, correct), trusted) == null);
        check(FolkwaysAvatars.ownedUuid(List.of(stringValue), trusted) == null);
        check(FolkwaysAvatars.ownedUuid(List.of(), trusted) == null);
        check(FolkwaysAvatars.reciprocal(origin, avatar, avatar, origin, 4.0));
        check(!FolkwaysAvatars.reciprocal(origin, avatar, avatar, origin, 4.001));
        check(!FolkwaysAvatars.reciprocal(origin, avatar, avatar, origin, Double.NaN));
        check(!FolkwaysAvatars.reciprocal(origin, avatar, origin, avatar, 0.0));
        check(!FolkwaysAvatars.reciprocal(origin, origin, origin, origin, 0.0));
        check(!FolkwaysAvatars.reciprocal(origin, avatar, null, origin, 0.0));
        System.out.println("Folkways avatar boundaries passed (" + checks + " checks)");
    }
}
