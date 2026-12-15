package city.qideng.agents;

import com.google.gson.*;
import io.papermc.paper.connection.PlayerLoginConnection;
import java.io.IOException;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.util.*;
import java.util.concurrent.*;
import java.util.concurrent.atomic.*;
import net.kyori.adventure.text.Component;
import org.bukkit.*;
import org.bukkit.entity.Player;
import org.bukkit.event.*;
import org.bukkit.event.player.*;
import org.bukkit.plugin.java.JavaPlugin;

/**
 * An optional one-shot local reservation *before* login. It gives no gameplay
 * authority. Only configured, dedicated characters may be reserved. Normal
 * authentication still applies. No listener socket or management port.
 */
final class Seats implements Listener, AutoCloseable {
    static final Gson JSON = new Gson();
    record Role(String id,String account,UUID body,Set<String> storage,boolean nearbyChat,boolean personalCompanion) {}
    record Offer(Role role,UUID id,int port,long created,long expires) {}
    record Taken(Offer offer,long generation,UUID lease) {}
    private final Map<String,Role> roles = new HashMap<>();
    private final Map<String,Role> accounts = new HashMap<>();
    private final Map<UUID,Role> ids = new HashMap<>();
    private final ConcurrentMap<UUID,Offer> offers = new ConcurrentHashMap<>();
    private final ConcurrentMap<UUID,Taken> logins = new ConcurrentHashMap<>();
    private final Map<UUID,Player> connections = new HashMap<>();
    private final Map<String,UUID> handled = new HashMap<>();
    private final AtomicLong generation = new AtomicLong(System.currentTimeMillis());
    private final AtomicBoolean polling = new AtomicBoolean();
    private final JavaPlugin plugin;
    private final Path root;
    private final UUID bootId = UUID.randomUUID();
    private volatile boolean closed;
    private boolean warned;
    final String realm;

    Seats(JavaPlugin plugin) throws IOException {
        this.plugin=plugin;
        realm=plugin.getConfig().getString("realm","");
        if(!key(realm)) throw new IllegalArgumentException("Invalid realm");
        root=plugin.getDataFolder().toPath().resolve("host");
        var roster=plugin.getConfig().getConfigurationSection("hosted");
        if(roster==null || roster.getKeys(false).isEmpty()) return;
        if(roster.getKeys(false).size()>32) throw new IllegalArgumentException("Hosted account limit");
        for(String id:roster.getKeys(false)){
            var account=roster.getString(id+".account","");
            var uuid=UUID.fromString(roster.getString(id+".uuid",""));
            var actual=UUID.nameUUIDFromBytes(("OfflinePlayer:"+account).getBytes(StandardCharsets.UTF_8));
            if(!key(id)||!account.matches("[A-Za-z0-9_]{1,16}")||!actual.equals(uuid)) throw new IllegalArgumentException("Check hosted account binding "+id);
            Set<String> storage=Set.copyOf(roster.getStringList(id+".storage"));
            if(storage.size()>32||storage.stream().anyMatch(k->!k.matches(
                    "[a-z0-9_.-]{1,32}:[a-z0-9_/.-]{1,96}@-?[0-9]{1,8},-?[0-9]{1,4},-?[0-9]{1,8}")))
                throw new IllegalArgumentException("Invalid storage binding "+id);
            var r=new Role(id,account,uuid,storage,Boolean.TRUE.equals(roster.get(id+".nearby-chat")),
                    Boolean.TRUE.equals(roster.get(id+".personal-companion")));
            if(roles.put(id,r)!=null||accounts.put(account.toLowerCase(Locale.ROOT),r)!=null||ids.put(uuid,r)!=null)
                throw new IllegalArgumentException("Duplicate hosted role binding");
            if(Bukkit.getPlayer(uuid)!=null)throw new IllegalStateException("Managed character already online");
        }
        if(Bukkit.getOnlineMode() || !Bukkit.getPluginManager().isPluginEnabled("QidengAccess")
                || Bukkit.getServer().spigot().getSpigotConfig().getBoolean("commands.log",true))
            throw new IllegalStateException("Hosted profile requires the local QidengAccess account service");
        Files.createDirectories(root);
        Files.deleteIfExists(root.resolve("active.json"));
        // No secret or account password here. This local file announces the current boot, never a login proof.
        publish(root.resolve("active.json"),Map.of("schemaVersion",1,"protocol",777,"bootId",bootId,
                "realm",realm,"port",Bukkit.getPort()));
        Bukkit.getPluginManager().registerEvents(this,plugin);
        Bukkit.getScheduler().runTaskTimerAsynchronously(plugin,this::poll,1,6);
    }

    private static boolean key(String id){return id.matches("[a-z][a-z0-9_-]{1,39}");}
    private static void publish(Path file,Object row) throws IOException {
        Path tmp=Files.createTempFile(file.getParent(),"publish-",".tmp");
        try{
            Files.writeString(tmp,JSON.toJson(row));
            Files.move(tmp,file,StandardCopyOption.ATOMIC_MOVE,StandardCopyOption.REPLACE_EXISTING);
        }finally{Files.deleteIfExists(tmp);}
    }
    // Only this worker reads files. The main thread never waits on an IPC client.
    private void poll(){
        if(closed||!polling.compareAndSet(false,true))return;
        try{
            long now=System.currentTimeMillis();
            for(var r:roles.values()){
                try {
                    Path f=root.resolve(r.id()+".reserve");
                    if(!Files.isRegularFile(f,LinkOption.NOFOLLOW_LINKS)||Files.size(f)>2048)continue;
                    var o=JsonParser.parseString(Files.readString(f)).getAsJsonObject();
                    if(!bootId.toString().equals(o.get("bootId").getAsString()) || !realm.equals(o.get("realm").getAsString())
                            || !r.body().toString().equals(o.get("bodyUuid").getAsString()) || !r.account().equals(o.get("account").getAsString())
                            || !r.id().equals(o.get("actorId").getAsString()))continue;
                    UUID req=UUID.fromString(o.get("requestId").getAsString());
                    int port=o.get("port").getAsInt();
                    long when=o.get("issuedAt").getAsLong();
                    if(when>now+500 || when<now-10000 || port<1024 || port>65535 || req.equals(handled.get(r.id())))continue;
                    var offer=new Offer(r,req,port,when,when+15000);
                    String result;
                    synchronized(this){
                        if(closed)return;
                        var prior=offers.get(r.body());
                        boolean busy=logins.containsKey(r.body()) || prior!=null&&prior.expires()>now;
                        if(!busy)offers.put(r.body(),offer);
                        result=busy?"occupied":"reserved";
                    }
                    publish(root.resolve(r.id()+"."+req+".result"),Map.of("status",result,"requestId",req,
                            "bootId",bootId,"bodyUuid",r.body(),"expiresAt",offer.expires()));
                    handled.put(r.id(),req);
                } catch (Exception badFile) {
                    if(!warned){warned=true;plugin.getLogger().warning("Invalid or unavailable local player reservation");}
                }
            }
        } finally { polling.set(false); }
    }

    @EventHandler(priority=EventPriority.HIGH, ignoreCancelled=false)
    public void login(AsyncPlayerPreLoginEvent e) {
        Role role=accounts.get(e.getName().toLowerCase(Locale.ROOT));
        if(role==null)role=ids.get(e.getUniqueId());
        if(role==null || e.getLoginResult()!=AsyncPlayerPreLoginEvent.Result.ALLOWED)return;
        PlayerLoginConnection c=e.getConnection();
        var address=c==null?null:c.getAddress();
        synchronized(this){
            Offer o=offers.get(role.body());
            if(!closed&&o!=null&&o.expires()>System.currentTimeMillis()&&role.body().equals(e.getUniqueId())
                    &&role.account().equals(e.getName())&&address instanceof InetSocketAddress remote
                    &&remote.getAddress().isLoopbackAddress()&&remote.getPort()==o.port()
                    &&e.getRawAddress().isLoopbackAddress() && !logins.containsKey(role.body())){
                offers.remove(role.body());
                logins.put(role.body(),new Taken(o,generation.incrementAndGet(),UUID.randomUUID()));
                return;
            }
        }
        e.disallow(AsyncPlayerPreLoginEvent.Result.KICK_OTHER,Component.text("托管角色正在使用或未预约。"));
    }

    @EventHandler(priority=EventPriority.MONITOR)
    public void join(PlayerJoinEvent e){
        Player p=e.getPlayer();
        Taken t=logins.get(p.getUniqueId());
        if(t!=null&&p.getAddress()!=null&&p.getAddress().getPort()==t.offer().port()&&
                p.getAddress().getAddress().isLoopbackAddress()&&p.getName().equals(t.offer().role().account()))
            connections.put(p.getUniqueId(),p);
    }
    @EventHandler(priority=EventPriority.MONITOR)
    public void quit(PlayerQuitEvent e){
        UUID uuid=e.getPlayer().getUniqueId();
        if(connections.remove(uuid,e.getPlayer()))logins.remove(uuid);
    }
    void sweep(){
        // A pre-login denied later by another plugin has no quit event.
        long now=System.currentTimeMillis();
        logins.entrySet().removeIf(e->e.getValue().offer().expires()+60000<now
                && !connections.containsKey(e.getKey()) && Bukkit.getPlayer(e.getKey())==null);
    }
    Taken seat(Player p){
        return !closed && connections.get(p.getUniqueId())==p && Bukkit.getPlayer(p.getUniqueId())==p
                && p.isOnline()&&!p.isOp()&&p.getGameMode()==GameMode.SURVIVAL
                && p.hasPermission("qideng.agents.local")?logins.get(p.getUniqueId()):null;
    }
    boolean managed(UUID id){return ids.containsKey(id);}
    UUID boot(){return bootId;}
    @Override public synchronized void close(){
        closed=true;
        offers.clear();
        connections.clear();
        logins.clear();
        if(!roles.isEmpty())try{Files.deleteIfExists(root.resolve("active.json"));}catch(IOException ignored){}
    }
}
