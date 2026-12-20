package city.qideng.session;

import org.bukkit.Bukkit;
import org.bukkit.entity.Player;

/** Synchronous guard for the local-account deployment. No dependency on a particular plugin loader. */
public final class Session {
    private Session() {}
    public static boolean ready(Player player) {
        if (player == null) return false;
        if (!Boolean.getBoolean("qideng.access") && Bukkit.getPluginManager().getPlugin("QidengAccess")==null)
            return true;
        if (!Bukkit.isPrimaryThread()) return false;
        var owner = Bukkit.getPluginManager().getPlugin("QidengAccess");
        return owner!=null && owner.isEnabled() && player.isOnline()
            && player.getMetadata("qideng.session").stream().anyMatch(value ->
                value.getOwningPlugin()==owner && value.value()==player);
    }
}
