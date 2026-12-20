package city.qideng.growth;

import city.qideng.session.Session;
import java.nio.file.Files;
import java.sql.SQLException;
import java.util.logging.Level;
import org.bukkit.Bukkit;
import org.bukkit.command.*;
import org.bukkit.entity.Player;
import org.bukkit.plugin.ServicePriority;
import org.bukkit.plugin.java.JavaPlugin;

public final class Growth extends JavaPlugin {
    private Book book;
    private GrowthService service;
    private Probe probe;

    @Override public void onEnable() {
        try {
            Files.createDirectories(getDataFolder().toPath());
            book = new Book(getDataFolder().toPath().resolve("growth.sqlite"));
            service = new GrowthService(book);
            getServer().getPluginManager().registerEvents(service, this);
            getServer().getServicesManager().register(GrowthService.class, service, this, ServicePriority.Normal);
            if (Boolean.getBoolean("qideng.lab") && "127.0.0.1".equals(Bukkit.getIp())) {
                probe = new Probe(this, service);
                getServer().getPluginManager().registerEvents(probe, this);
            }
            getLogger().info("P4 ready unresolved=" + book.unresolved() + " lab=" + (probe != null));
        } catch (Exception e) {
            getLogger().log(Level.SEVERE, "P4 storage unavailable", e);
            Bukkit.getPluginManager().disablePlugin(this);
        }
    }

    @Override public void onDisable() {
        Bukkit.getScheduler().cancelTasks(this);
        Bukkit.getServicesManager().unregisterAll(this);
        if (service != null) service.close();
        if (probe != null) probe.cleanup();
        if (book == null) return;
        try (Book b = book) {
            getLogger().info("P4 closed unresolved=" + b.unresolved() + " fixtures="
                + (probe == null ? 0 : probe.remaining()));
        } catch (SQLException e) {
            getLogger().log(Level.SEVERE, "P4 close failed", e);
        }
    }

    @Override public boolean onCommand(CommandSender sender, Command command, String alias, String[] args) {
        if (sender instanceof Player p && !Session.ready(p)) return true;
        if (sender == Bukkit.getConsoleSender() && probe != null && args.length == 1) {
            if ("probe".equals(args[0])) probe.start();
            else if ("replay".equals(args[0])) probe.replay();
            else return false;
            return true;
        }
        if (!(sender instanceof Player player) || args.length != 2) return false;
        try {
            String id = args[1];
            if ("deny".equals(args[0])) {
                service.revoke(id, player.getUniqueId());
                player.sendMessage("已撤销该伙伴的照护权限。");
            } else if ("allow".equals(args[0])) {
                var profile = service.profile(id);
                boolean accepted = profile != null && service.consent(profile.lease(), player) != null;
                player.sendMessage(accepted ? "已同意该伙伴在附近照护你。" : "未找到可照护的附近伙伴。");
            } else return false;
        } catch (SQLException e) {
            getLogger().log(Level.SEVERE, "P4 storage error", e);
            player.sendMessage("照护服务暂时不可用。");
        }
        return true;
    }
}
