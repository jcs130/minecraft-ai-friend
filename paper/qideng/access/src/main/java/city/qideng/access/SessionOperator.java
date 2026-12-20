package city.qideng.access;

import fr.xephi.authme.api.v3.AuthMeApi;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.util.Collections;
import java.util.IdentityHashMap;
import java.util.Set;
import net.kyori.adventure.text.Component;
import org.bukkit.entity.Player;

/** A local binding is not an OP list. Only an existing account's authenticated connection can own it. */
final class SessionOperator {
    private final Access plugin;
    private final Path binding, active;
    private final Set<Player> candidates=Collections.newSetFromMap(new IdentityHashMap<>());
    private Player holder, retiring;

    SessionOperator(Access plugin) {
        this.plugin=plugin;
        Path dir=plugin.getDataFolder().toPath();
        binding=dir.resolve("operator.txt");
        active=dir.resolve("operator.active");
    }

    void login(Player p) {
        if (Files.isRegularFile(binding, LinkOption.NOFOLLOW_LINKS)) candidates.add(p);
    }

    boolean owns(Player p) { return holder==p; }

    void verified(Player p) {
        if (!candidates.remove(p)) return;
        if(holder!=null || retiring!=null || p.isOp() || !p.isOnline()) return;
        try {
            String line=Files.readString(binding, StandardCharsets.US_ASCII).strip();
            String id=p.getName()+" "+p.getUniqueId()+" ";
            if(!line.startsWith(id)) return;
            var info=AuthMeApi.getInstance().getPlayerInfo(p.getName()).orElseThrow();
            if(!p.getName().equalsIgnoreCase(info.getName()) ||
                !line.equals(id+info.getRegistrationDate().toEpochMilli())) {
                plugin.getLogger().warning("Session OP denied: registration no longer matches");
                return;
            }
            // The supervisor can recognize this one transient entry after a process crash.
            Files.writeString(active,line,StandardCharsets.US_ASCII,StandardOpenOption.CREATE_NEW);
            holder=p;
            p.setOp(true);
            if (!p.isOp()) throw new IllegalStateException("OP not effective");
            p.updateCommands();
            p.sendMessage(Component.text("栖灯云城 · 本次登录已获得 OP 权限，退出后自动收回。"));
            plugin.getLogger().info("Session OP granted after authentication");
        } catch (IOException | RuntimeException | LinkageError ex) {
            revoke(p);
            plugin.getLogger().warning("Session OP unavailable: "+ex.getClass().getSimpleName());
        }
    }

    void revoke(Player p) {
        candidates.remove(p);
        if(holder!=p) return;
        holder=null;
        retiring=p;
        if(p.isOp()) p.setOp(false);
        // AuthMe restores the pre-limbo state at quit. Recheck after all its listeners.
        if(plugin.isEnabled()) plugin.getServer().getScheduler().runTask(plugin,this::finish);
        else finish();
    }

    private void finish() {
        if(retiring==null) return;
        var p=retiring;
        try {
            if(p.isOp()) p.setOp(false);
            if(p.isOp()) throw new IllegalStateException("OP not cleared");
            Files.deleteIfExists(active);
            retiring=null;
            plugin.getLogger().info("Session OP revoked");
        } catch (IOException | RuntimeException | LinkageError ex) {
            plugin.getLogger().severe("Check temporary operator revocation: "+ex.getClass().getSimpleName());
        }
    }

    void close() {
        candidates.clear();
        if(holder!=null) revoke(holder);
        finish();
    }
}
