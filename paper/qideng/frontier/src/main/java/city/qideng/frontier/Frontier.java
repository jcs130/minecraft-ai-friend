package city.qideng.frontier;

import city.qideng.session.Session;
import java.util.*;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.NamedTextColor;
import org.bukkit.*;
import org.bukkit.command.*;
import org.bukkit.entity.Player;
import org.bukkit.event.*;
import org.bukkit.event.player.PlayerJoinEvent;
import org.bukkit.event.world.*;
import org.bukkit.plugin.java.JavaPlugin;

public final class Frontier extends JavaPlugin implements Listener {
    private static World active;
    private Valley terrain;
    private Encounters encounters;
    private Villages villages;
    private Repairs repairs;
    private boolean lab;

    public World adventureWorld() { return active; }
    /** Read-only site preview for the guild. Grants no permission and never loads an unvisited chunk. */
    public boolean outsideEstate(Location at) {
        return Bukkit.isPrimaryThread() && at!=null && managed(at.getWorld()) && at.isChunkLoaded()
            && !Heritage.protectedAt(at.getWorld(),at.getBlockX(),at.getBlockY(),at.getBlockZ());
    }
    public void registerEstate(World target,String title,int[] box,int[] entrance) {
        if (!Bukkit.isPrimaryThread() || !managed(target)) throw new IllegalStateException("unmanaged estate");
        Estates.add(title,box,entrance);
    }

    static boolean managed(World w) { return w != null && w==active; }

    /** A registered store, even if its original worker is off duty. Never discovers or loads a site. */
    public String registeredHouse(org.bukkit.entity.Villager body) {
        if (!Bukkit.isPrimaryThread() || !isEnabled() || villages == null || body == null
                || !managed(body.getWorld())) return null;
        return villages.house(body);
    }

    public boolean attendStore(org.bukkit.entity.Villager body,boolean counter) {
        return registeredHouse(body)!=null && villages.attend(body,counter);
    }
    /** A brief pause after the registered shopkeeper has actually replied to this visitor. */
    public boolean acknowledgeVisitor(org.bukkit.entity.Villager body,Player visitor) {
        return registeredHouse(body)!=null && visitor!=null && villages.listen(body,visitor,null);
    }
    /** The caller owns a specific queued question. Its validity is checked only on the server thread. */
    public boolean awaitReply(org.bukkit.entity.Villager body,Player visitor,java.util.function.BooleanSupplier pending) {
        return registeredHouse(body)!=null && visitor!=null && pending!=null && villages.listen(body,visitor,pending);
    }
    static boolean scoped(World w) {
        if (w==null || active==null) return false;
        return w==active || w.getKey().equals(NamespacedKey.minecraft("the_nether"))
            || w.getKey().equals(NamespacedKey.minecraft("the_end"));
    }

    @Override public void onEnable() {
        if (!getConfig().getBoolean("enabled") || !getConfig().contains("seed")
            || getConfig().getString("world","").isBlank()) {
            getLogger().warning("Missing explicit fresh-world configuration. Frontier inactive.");
            return;
        }
        lab=Boolean.getBoolean("qideng.lab") && Bukkit.getIp().equals("127.0.0.1");
        encounters=new Encounters(this);
        villages=new Villages(this);
        Bukkit.getPluginManager().registerEvents(this,this);
        Bukkit.getPluginManager().registerEvents(new TownGuard(),this);
        int delay=getConfig().getInt("creeper-repair-seconds",0);
        if(delay<0 || delay>86400) throw new IllegalArgumentException("creeper-repair-seconds must be 0..86400");
        repairs=new Repairs(this,delay);
    }

    @EventHandler public void init(WorldInitEvent event) {
        World w=event.getWorld();
        if (w.getEnvironment()!=World.Environment.NORMAL || w.getKey().toString().equals("qideng:sky")
            || w.getKey().toString().equals("qideng:homestead")) return;
        if (active!=null || !w.getName().equals(getConfig().getString("world"))
            || w.getSeed()!=getConfig().getLong("seed")) {
            getLogger().warning("World or seed mismatch; not generating frontier in "+w.getName());
            return;
        }
        active=w;
        terrain=new Valley(w.getSeed());
        w.getPopulators().add(terrain);
        getLogger().info("FRONTIER enabled lab="+lab);
    }

    @EventHandler public void load(WorldLoadEvent event) {
        if (!managed(event.getWorld())) return;
        World w=event.getWorld();
        var key=new NamespacedKey(this,"landing");
        if (!w.getPersistentDataContainer().has(key)) {
            w.setSpawnLocation(0,Layout.grade(0,0)+1,0,180);
            w.getPersistentDataContainer().set(key,org.bukkit.persistence.PersistentDataType.BYTE,(byte)1);
        }
        villages.start();
        encounters.start();
        repairs.start(w);
        long biomes=Registry.BIOME.stream().filter(b -> b.getKey().getNamespace().equals("terralith")).count();
        long sites=Registry.STRUCTURE.stream().filter(b -> Registry.STRUCTURE.getKeyOrThrow(b).getNamespace().equals("nova_structures")).count();
        getLogger().info("FRONTIER ready biomes="+biomes+" structures="+sites);
    }

    @EventHandler public void hello(PlayerJoinEvent event) {
        Player p=event.getPlayer();
        if (managed(p.getWorld()) && !p.hasPlayedBefore() && Session.ready(p)) {
            p.sendMessage(Component.text("欢迎来到灯河。北行探遗迹，南行访工坊。输入 /trail 查阅驿路。",NamedTextColor.GOLD));
            p.sendMessage(Component.text("空手潜行右键和店主聊聊，直接右键交易。向南走到 Z 58 即可建造。",NamedTextColor.AQUA));
        }
    }

    @Override public void onDisable() {
        Estates.clear();
        Heritage.clear();
        if (active!=null) {
            encounters.close();
            villages.close();
            // Paper drains chunk workers after disabling plugins. They may still be
            // iterating this list. Valley is stateless and may finish with its world.
            if (!org.bukkit.Bukkit.isStopping()) active.getPopulators().remove(terrain);
            active=null;
        }
    }

    @Override public boolean onCommand(CommandSender sender, Command command,String label,String[] args) {
        if (sender instanceof Player p && !Session.ready(p)) return true;
        if (active==null) { sender.sendMessage("FRONTIER inactive"); return true; }
        if (sender.hasPermission("qideng.frontier.inspect") && args.length>0) {
            if (args[0].equals("status")) {
                sender.sendMessage("FRONTIER "+villages.status()+" "+encounters.status()+" "+repairs.status());
                return true;
            }
            if (lab && sender==Bukkit.getConsoleSender() && args[0].equals("audit")) {
                Survey.run(active,args,sender);
                return true;
            }
        }
        Location from=sender instanceof Player p ? p.getLocation() : active.getSpawnLocation();
        if (sender instanceof Player p && args.length==1 && args[0].equalsIgnoreCase("entrance")) {
            var target=p.getTargetBlockExact(6);
            String hint=target==null?null:Heritage.hint(p,target);
            if(hint==null) hint=Heritage.hint(p,from.getBlock());
            if(hint==null && managed(from.getWorld())) {
                Landmark nearest=null;
                double best=72;
                for(Site s:Layout.near(active.getSeed(),from.getBlockX(),from.getBlockZ())) {
                    Landmark a=Landmark.of(s);
                    if (a==null) continue;
                    double d=Math.hypot(from.getX()-a.doorX(),from.getZ()-a.doorZ());
                    if(d<best) { best=d; nearest=a; }
                }
                if(nearest!=null) hint="最近地标 · "+Heritage.entrance(from,nearest);
            }
            p.sendMessage(Component.text(hint==null?"请靠近遗迹并对准墙面，再用 /trail entrance。":hint,NamedTextColor.GOLD));
            return true;
        }
        if (!managed(from.getWorld())) { sender.sendMessage("请回到灯河所在的主世界再查阅。"); return true; }
        List<Site> sites=Layout.near(active.getSeed(),from.getBlockX(),from.getBlockZ());
        String query=args.length==0?"":args[0];
        sender.sendMessage(Component.text("灯河驿路   ·   对准遗迹用 /trail entrance 查入口",NamedTextColor.GOLD));
        for (Site s:sites) {
            if (query.isEmpty() ? s.kind()!=Kind.MARKET && s.kind()!=Kind.INN && s.kind()!=Kind.VAULT
                : !s.kind().name().equalsIgnoreCase(query)) continue;
            Landmark a=Landmark.of(s);
            if(a!=null) {
                sender.sendMessage(Component.text("  "+Heritage.entrance(from,a),
                    s.kind()==Kind.VAULT?NamedTextColor.LIGHT_PURPLE:NamedTextColor.AQUA));
                continue;
            }
            int dist=(int)Math.round(Math.hypot(from.getX()-s.x(),from.getZ()-s.z()));
            sender.sendMessage(Component.text("  "+s.title()+"  "+s.x()+" / "+s.z()+"   "+dist+" 格",
                s.kind()==Kind.VAULT?NamedTextColor.LIGHT_PURPLE:NamedTextColor.AQUA));
        }
        return true;
    }
}
