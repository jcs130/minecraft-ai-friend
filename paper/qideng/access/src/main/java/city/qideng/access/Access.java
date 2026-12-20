package city.qideng.access;

import com.destroystokyo.paper.event.profile.ProfileWhitelistVerifyEvent;
import fr.xephi.authme.api.v3.AuthMeApi;
import fr.xephi.authme.events.LoginEvent;
import fr.xephi.authme.events.LogoutEvent;
import io.papermc.paper.event.player.PlayerTradeEvent;
import java.util.*;
import net.kyori.adventure.text.Component;
import org.bukkit.*;
import org.bukkit.command.*;
import org.bukkit.entity.Player;
import org.bukkit.event.*;
import org.bukkit.event.entity.*;
import org.bukkit.event.inventory.*;
import org.bukkit.event.player.*;
import org.bukkit.event.server.PluginDisableEvent;
import org.bukkit.metadata.FixedMetadataValue;
import org.bukkit.permissions.PermissionAttachment;
import org.bukkit.plugin.java.JavaPlugin;
import city.qideng.session.Session;

/** An empty on-disk whitelist stays closed if this plugin or either dependency fails. */
public final class Access extends JavaPlugin implements Listener {
    private static final String KEY="qideng.session";
    private static final Component CLOSED=Component.text("登录服务未就绪，请稍后重试");
    private final Map<Player,PermissionAttachment> locked=new IdentityHashMap<>();
    private SessionOperator operator;
    private volatile boolean accepting;
    private int denied;

    @Override public void onEnable() {
        if(Bukkit.getOnlineMode() || !Bukkit.hasWhitelist() || !Bukkit.getWhitelistedPlayers().isEmpty()
            || !Bukkit.getOperators().isEmpty() || Bukkit.getServer().spigot().getSpigotConfig().getBoolean("commands.log",true)
            || AuthMeApi.getInstance()==null || !Bukkit.getOnlinePlayers().isEmpty()) {
            getLogger().severe("Access closed: check auth, command log, operators and empty whitelist");
            Bukkit.getPluginManager().disablePlugin(this);
            return;
        }
        operator=new SessionOperator(this);
        Bukkit.getPluginManager().registerEvents(this,this);
        Bukkit.getScheduler().runTaskTimer(this, this::refresh, 1, 5);
        accepting=true;
        getLogger().info("ACCESS ready accounts=local whitelist=empty");
    }

    private boolean authenticated(Player p) {
        return accepting && (!p.isOp() || operator.owns(p)) && AuthMeApi.getInstance().isAuthenticated(p);
    }
    @EventHandler(priority=EventPriority.MONITOR) public void login(LoginEvent e) {
        var p=e.getPlayer();
        if(accepting && e.isLogin() && p.isOnline() && !p.isOp()) operator.login(p);
    }
    private void refresh() {
        try {
            for (Player p:Bukkit.getOnlinePlayers()) {
                if (authenticated(p)) {
                    if (locked.containsKey(p)) {
                        unlockVoice(p);
                        p.setMetadata(KEY,new FixedMetadataValue(this,p));
                        p.sendMessage(Component.text("栖灯云城 · 验证通过。"));
                    }
                    operator.verified(p);
                } else if (!locked.containsKey(p)) {
                    disconnect(p);
                }
            }
        } catch (RuntimeException | LinkageError failure) {
            accepting=false;
            getLogger().severe("Access closed: authentication state unavailable");
            for (Player p:List.copyOf(Bukkit.getOnlinePlayers())) disconnect(p);
        }
    }
    private void unlockVoice(Player p) {
        var attachment=locked.remove(p);
        if(attachment!=null) attachment.remove();
    }
    private void disconnect(Player p) {
        if(operator!=null) operator.revoke(p);
        p.removeMetadata(KEY,this);
        p.closeInventory();
        p.kick(CLOSED);
    }
    @EventHandler public void whitelist(ProfileWhitelistVerifyEvent event) {
        // Only admit profiles to the login stage. Do not override capacity, bans or other login denials.
        event.setWhitelisted(accepting && event.isWhitelistEnabled() && !event.isOp());
    }
    @EventHandler(priority=EventPriority.LOWEST) public void join(PlayerJoinEvent e) {
        Player p=e.getPlayer();
        if(!accepting || p.isOp()) { disconnect(p); return; }
        p.removeMetadata(KEY,this);
        var permissions=p.addAttachment(this);
        locked.put(p,permissions);
        for(String node:List.of("speak","listen","groups","admin","connect"))
            permissions.setPermission("voicechat."+node,false);
        e.joinMessage(null);
        p.sendMessage(Component.text("栖灯云城 · 首次 /register 密码 重复密码，回访 /login 密码。至少 8 位，请用本服专用密码。"));
    }
    @EventHandler(priority=EventPriority.LOWEST) public void quit(PlayerQuitEvent e) {
        var p=e.getPlayer();
        operator.revoke(p);
        if(!Session.ready(p)) e.quitMessage(null);
        p.removeMetadata(KEY,this);
        unlockVoice(p);
    }
    @EventHandler public void logout(LogoutEvent e) {
        var p=e.getPlayer();
        operator.revoke(p);
        if(p.isOnline()) {
            p.removeMetadata(KEY,this);
            p.closeInventory();
            p.kick(Component.text("已退出账号，重新连接后可再次登录。"));
        }
    }
    @EventHandler public void disabled(PluginDisableEvent e) {
        if(Set.of("AuthMe","packetevents").contains(e.getPlugin().getName())) {
            accepting=false;
            for(Player p:List.copyOf(Bukkit.getOnlinePlayers())) disconnect(p);
        }
    }
    @EventHandler(priority=EventPriority.LOWEST) public void command(PlayerCommandPreprocessEvent e) {
        String cmd=e.getMessage().split(" ",2)[0].toLowerCase(Locale.ROOT);
        if(Session.ready(e.getPlayer())) {
            // Do not let the login plugin snapshot an elevated identity for the next session.
            if(Set.of("/logout","/authme:logout").contains(cmd)) operator.revoke(e.getPlayer());
            return;
        }
        if(!Set.of("/register","/reg","/login","/l").contains(cmd)) {
            e.setCancelled(true);
            denied++;
            e.getPlayer().sendMessage(Component.text("请先完成账号验证"));
        }
    }
    @EventHandler(priority=EventPriority.LOWEST) public void open(InventoryOpenEvent e) {
        if(e.getPlayer() instanceof Player p && !Session.ready(p)) e.setCancelled(true);
    }
    @EventHandler(priority=EventPriority.LOWEST) public void click(InventoryClickEvent e) {
        if(e.getWhoClicked() instanceof Player p && !Session.ready(p)) e.setCancelled(true);
    }
    @EventHandler(priority=EventPriority.LOWEST) public void drag(InventoryDragEvent e) {
        if(e.getWhoClicked() instanceof Player p && !Session.ready(p)) e.setCancelled(true);
    }
    @EventHandler(priority=EventPriority.LOWEST) public void trade(PlayerTradeEvent e) {
        if(!Session.ready(e.getPlayer())) e.setCancelled(true);
    }
    @EventHandler(priority=EventPriority.LOWEST) public void hit(EntityDamageEvent e) {
        if(e.getEntity() instanceof Player p && !Session.ready(p)) e.setCancelled(true);
    }
    @EventHandler(priority=EventPriority.LOWEST) public void interact(PlayerInteractEntityEvent e) {
        if(!Session.ready(e.getPlayer())) e.setCancelled(true);
    }
    @EventHandler(priority=EventPriority.LOWEST) public void interactAt(PlayerInteractAtEntityEvent e) {
        if(!Session.ready(e.getPlayer())) e.setCancelled(true);
    }
    @Override public void onDisable() {
        accepting=false;
        if(operator!=null) operator.close();
        for(Player p:List.copyOf(Bukkit.getOnlinePlayers())) disconnect(p);
        locked.clear();
    }
    @Override public boolean onCommand(CommandSender sender,Command cmd,String label,String[] args) {
        if(sender!=Bukkit.getConsoleSender()) return true;
        long users=Bukkit.getOnlinePlayers().stream().filter(Session::ready).count();
        long voice=locked.keySet().stream().filter(p->p.hasPermission("voicechat.speak")||
            p.hasPermission("voicechat.listen")||p.hasPermission("voicechat.groups")).count();
        sender.sendMessage("ACCESS active="+accepting+" verified="+users+" pending="+locked.size()
            +" pendingVoice="+voice+" denied="+denied);
        return true;
    }
}
