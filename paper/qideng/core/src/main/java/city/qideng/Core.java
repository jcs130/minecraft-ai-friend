package city.qideng;

import java.util.UUID;
import org.bukkit.Bukkit;
import org.bukkit.command.Command;
import org.bukkit.command.CommandSender;
import org.bukkit.entity.Mob;
import org.bukkit.event.EventHandler;
import org.bukkit.event.Listener;
import org.bukkit.event.world.EntitiesUnloadEvent;
import org.bukkit.plugin.java.JavaPlugin;
import org.bukkit.scheduler.BukkitTask;

public final class Core extends JavaPlugin implements Listener {
    private BukkitTask timer;
    private UUID controlled;
    private long generation;
    private int releases;

    @Override public void onEnable() {
        Bukkit.getPluginManager().registerEvents(this, this);
        timer = Bukkit.getScheduler().runTaskTimer(this, this::tick, 4, 4);
        getLogger().info(status());
    }

    @Override public void onDisable() {
        if (timer != null) timer.cancel();
        release("DISABLE");
        getLogger().info("closed " + status());
    }

    private void tick() {
        if (controlled != null && !(Bukkit.getEntity(controlled) instanceof Mob mob && mob.isValid())) {
            release("BODY_UNAVAILABLE");
        }
    }

    private void release(String reason) {
        if (controlled == null) return;
        if (Bukkit.getEntity(controlled) instanceof Mob mob) mob.getPathfinder().stopPathfinding();
        controlled = null;
        generation++;
        releases++;
        getLogger().info("release=" + reason + " generation=" + generation);
    }

    @EventHandler public void unload(EntitiesUnloadEvent event) {
        if (controlled == null) return;
        for (var entity : event.getEntities()) {
            if (entity.getUniqueId().equals(controlled)) release("UNLOAD");
        }
    }

    private String status() {
        long tasks = Bukkit.getScheduler().getPendingTasks().stream()
            .filter(task -> task.getOwner() == this && !task.isCancelled()).count();
        return "QD version=" + getPluginMeta().getVersion() + " tasks=" + tasks
            + " active=" + (controlled == null ? 0 : 1) + " releases=" + releases;
    }

    @Override public boolean onCommand(CommandSender sender, Command command, String label, String[] args) {
        sender.sendMessage(status());
        return true;
    }
}
