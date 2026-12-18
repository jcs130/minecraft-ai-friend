import java.util.*;
import java.nio.charset.StandardCharsets;
import org.bukkit.*;
import org.bukkit.plugin.java.JavaPlugin;
import org.bukkit.entity.*;
import org.bukkit.event.*;
import org.bukkit.event.player.PlayerJoinEvent;
import net.kyori.adventure.key.Key;
import net.kyori.adventure.nbt.api.BinaryTagHolder;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.event.ClickEvent;
import net.kyori.adventure.text.event.HoverEvent;
public final class SignalProbe extends JavaPlugin implements Listener {
  public void onEnable(){
    if(Bukkit.getPort()!=29765||!"127.0.0.1".equals(Bukkit.getIp())||Bukkit.getOnlineMode())return;
    getServer().getPluginManager().registerEvents(this,this);
  }
  @EventHandler public void join(PlayerJoinEvent event) {
    var p=event.getPlayer();
    if(!List.of("ag_QAHover","QAHoverHuman").contains(p.getName()))return;
    Bukkit.getScheduler().runTaskLater(this,()->run(p),90L);
  }
  private void run(Player p){
    if(!p.isOnline())return;
    try {
        var v=getServer().getPluginManager().getPlugin("QiandengjiRpg");
        var method=v.getClass().getMethod("residentCombatCheckpoint",UUID.class);
        UUID actor=UUID.nameUUIDFromBytes("isolated-not-a-resident".getBytes(StandardCharsets.UTF_8));
        Object unregistered=method.invoke(v,actor);
        if(!Map.of("state","inactive").equals(unregistered)||!unregistered.equals(method.invoke(v,actor)))
           throw new IllegalStateException("unexpected profile");
        getLogger().info("PROBE_INACTIVE_NO_PROFILE");
        // Plain text and a hover item must survive. The simulated registry item uses Adventure data.
        p.sendMessage(Component.text("QA_HOVER_ITEM_MESSAGE").hoverEvent(HoverEvent.showItem(
            Key.key("minecraft:bread"),1,BinaryTagHolder.binaryTagHolder("{CustomModelData:12}"))));
        p.sendMessage(Component.text("QA_DECOY").append(Component.text("/skin notification ignore-cracked-client https://skinsrestorer.net/docs/troubleshooting/launcher-issues")));
        p.sendMessage(Component.text("QA_LAUNCHER_NOTICE").append(Component.text("launcher")
          .clickEvent(ClickEvent.openUrl("https://skinsrestorer.net/docs/troubleshooting/launcher-issues")))
          .append(Component.text("ignore").clickEvent(ClickEvent.runCommand("/skin notification ignore-cracked-client"))));
        p.sendMessage(Component.text("MC_STATUS {\"qa\":\"hover\",\"sequence\":8765,\"value\":\"ok\"}"));
        getLogger().info("PROBE_SENT "+p.getName());
    }catch(Exception error){getLogger().log(java.util.logging.Level.SEVERE,"PROBE_FAILED",error);}
  }
}
