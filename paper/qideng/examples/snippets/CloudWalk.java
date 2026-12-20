import java.util.UUID;
import org.bukkit.Bukkit;
import org.bukkit.Location;
import org.bukkit.entity.Player;
import me.bill.fakePlayerPlugin.FakePlayerPlugin;

final class CloudWalk {
    static boolean submit(Player owner, UUID botId, Location stand,
                          Runnable arrived, Runnable failed, Runnable cancelled) {
        if (!Bukkit.isPrimaryThread() || !owner.isOnline()) return false;
        var plugin = Bukkit.getPluginManager().getPlugin("FakePlayerPlugin");
        if (!(plugin instanceof FakePlayerPlugin fpp) || !fpp.isEnabled()) return false;
        var api = fpp.getFppApi();
        if (api == null) return false;
        var bot = api.getBot(botId).orElse(null);
        if (bot == null || bot.isBodyless() || bot.isFrozen() || bot.isRespawning()
                || !bot.isOwnedBy(owner.getUniqueId()) || !api.canControlBot(owner, bot)
                || api.isNavigating(bot)) return false;
        var body = bot.getEntity();
        if (body == null || !body.isValid() || !body.isOnline() || body.isDead()
                || !body.getUniqueId().equals(botId)
                || body.getWorld() != stand.getWorld()
                || !body.getWorld().isChunkLoaded(stand.getBlockX() >> 4, stand.getBlockZ() >> 4)
                || body.getLocation().distanceSquared(stand) > 16 * 16) return false;
        bot.setNavBreakBlocks(false);
        bot.setNavPlaceBlocks(false);
        api.navigateTo(bot, stand.clone(), arrived, failed, cancelled, 1.5);
        return true;
    }
}
