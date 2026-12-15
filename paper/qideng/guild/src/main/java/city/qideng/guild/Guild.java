package city.qideng.guild;

import city.qideng.frontier.Frontier;
import city.qideng.session.Session;
import java.nio.file.*;
import java.nio.charset.StandardCharsets;
import java.util.*;
import org.bukkit.*;
import org.bukkit.command.*;
import org.bukkit.entity.*;
import org.bukkit.event.*;
import org.bukkit.event.player.*;
import org.bukkit.plugin.java.JavaPlugin;

public final class Guild extends JavaPlugin implements Listener {
    World world;
    boolean lab,active;
    volatile boolean installing;
    Atlas atlas;
    Expeditions routes;
    @Override public void onEnable() {
        try {
            Frontier frontier=(Frontier)Bukkit.getPluginManager().getPlugin("QidengFrontier");
            world=Objects.requireNonNull(frontier.adventureWorld(),"Frontier must opt in first");
            lab=Boolean.getBoolean("qideng.lab") && Bukkit.getIp().equals("127.0.0.1");
            byte[] raw;
            try(var stream=getResource("expeditions.json")) { raw=Objects.requireNonNull(stream).readAllBytes(); }
            routes=Expeditions.parse(raw);
            var folder=getDataFolder().toPath();
            Files.createDirectories(folder);
            if(!Files.isRegularFile(folder.resolve(Atlas.FILE))) {
                getLogger().warning("No local atlas. No terrain will change.");
                return;
            }
            atlas=new Atlas(this,frontier,folder,raw);
            Bukkit.getPluginManager().registerEvents(this,this);
            installing=true;
            atlas.start();
        } catch(Exception|LinkageError ex) { failure(ex); }
    }
    @EventHandler(priority=EventPriority.HIGHEST)
    public void joining(AsyncPlayerPreLoginEvent event) {
        if(installing) event.disallow(AsyncPlayerPreLoginEvent.Result.KICK_OTHER,
            net.kyori.adventure.text.Component.text("公会街正在铺路，请稍后再来。"));
    }
    void ready() {
        active=true;
        installing=false;
        getLogger().info("GUILD ready=true guild=1 tower=15 ruins=15 rooms=43");
    }
    void failure(Throwable ex) {
        installing=false;
        active=false;
        getLogger().log(java.util.logging.Level.SEVERE,"GUILD inactive; inspect before retrying",ex);
    }
    @Override public void onDisable() {
        active=false;
        installing=false;
    }
    @Override public boolean onCommand(CommandSender sender,Command command,String label,String[] args) {
        if(!(sender instanceof Player p)) {
            sender.sendMessage("GUILD ready="+active+" installing="+installing);
            return true;
        }
        if(active && Session.ready(p)) p.sendMessage("冒险者公会 · 云津里西街 -40 75 -12");
        return true;
    }
}
