package org.qiandengji.hudpilot;

import city.qideng.session.Session;
import java.util.*;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.NamedTextColor;
import net.kyori.adventure.text.serializer.legacy.LegacyComponentSerializer;
import org.bukkit.*;
import org.bukkit.entity.*;
import org.bukkit.event.*;
import org.bukkit.event.player.PlayerInteractEntityEvent;
import org.bukkit.inventory.*;
import org.bukkit.plugin.java.JavaPlugin;
import org.bukkit.util.Transformation;
import org.joml.Quaternionf;
import org.joml.Vector3f;

/** Non-persistent actors in ten ticketed landmark locations. No world-wide entity sweep. */
final class SkyLandmarks implements Listener {
    private final JavaPlugin plugin;
    private final World world;
    private final List<Entity> actors=new ArrayList<>();
    private final Map<UUID,String> actions=new HashMap<>();
    final Map<SkyRole,Mannequin> cast=new EnumMap<>(SkyRole.class);
    private final Map<SkyRole,SkyWalks> tours=new EnumMap<>(SkyRole.class);
    private final List<Display> station=new ArrayList<>();
    private org.bukkit.scheduler.BukkitTask task;
    SkyAgents agents;
    SkyGear gear;
    private final Map<String,Location> arrivals=new LinkedHashMap<>();
    private final Map<String,String> labels=new LinkedHashMap<>();
    private SkyMenus menus;

    SkyLandmarks(JavaPlugin plugin, World world) { this.plugin=plugin; this.world=world; }

    private Location landing(Location loc,boolean visitor) {
        int[] heights={0,-1,1,-2,2,-3,3,-4,4,-5,5};
        int[] distances=visitor?new int[]{2,1,3}:new int[]{0,1,2,3};
        for (int dy:heights) for(int d:distances) for(int a:new int[]{0,90,-90,180}) {
            Location at=loc.clone();
            at.setYaw(loc.getYaw()+a);
            at.add(at.getDirection().multiply(d));
            at.setX(at.getBlockX()+.5);
            at.setZ(at.getBlockZ()+.5);
            at.add(0,dy,0);
            if(visitor) at.setYaw(at.getYaw()+180);
            if(SkyCity.safe(at)) return at;
        }
        throw new IllegalStateException("No landing near "+loc);
    }

    void spawn(SkyMenus menus) {
        this.menus=menus;
        var cfg=Objects.requireNonNull(plugin.getConfig().getConfigurationSection("landmarks"));
        var text=LegacyComponentSerializer.legacySection();
        for(String id:cfg.getKeys(false)) {
            var s=Objects.requireNonNull(cfg.getConfigurationSection(id));
            // saveDefaultConfig() preserves the pre-trial sign on upgraded instances.
            // Resolve the original pair against the bundled defaults without writing operator settings.
            var sign=s;
            if(id.equals("nw_spire_seal") && "§d✦ 西北星环圣塔 · 封印中 ✦".equals(s.getString("title"))
                    && "§7星塔尚未开启 · 右键返回导览".equals(s.getString("subtitle"))
                    && s.getDefaultSection()!=null) sign=s.getDefaultSection();
            String heading=sign.getString("title",id);
            String hint=sign.getString("subtitle","");
            String plainTitle=heading.replaceAll("§.","").trim();
            labels.put(id,plainTitle.isEmpty()?id:plainTitle);
            var at=new Location(world,s.getDouble("x"),s.getDouble("y"),s.getDouble("z"),(float)s.getDouble("yaw"),0);
            world.addPluginChunkTicket(at.getBlockX()>>4,at.getBlockZ()>>4,plugin);
            at=landing(at,false);
            arrivals.put(id,landing(at,true));
            world.addPluginChunkTicket(at.getBlockX()>>4,at.getBlockZ()>>4,plugin);
            String appearance=s.getString("appearance");
            String action=switch(id) {
                case "npc_mia" -> "commissions";
                case "npc_barton", "arena_weapon_rack" -> "forge";
                case "npc_suli" -> "tea";
                case "npc_vera" -> "profile";
                case "npc_allen","arena_spar_pedestal" -> "arena";
                case "stargaze_altar" -> "stargaze";
                case "nw_spire_seal" -> "spire";
                default -> "warp";
            };
            boolean npc=id.startsWith("npc_");
            Entity target;
            if(npc) {
                var role=Objects.requireNonNull(SkyRole.find(id.substring(4)));
                Mannequin actor=world.spawn(at,Mannequin.class,role::dress);
                cast.put(role,actor);
                target=actor;
            } else {
                target=world.spawn(at,Interaction.class,h->{ h.setInteractionHeight(1.6f); h.setInteractionWidth(1.2f); });
                remember(world.spawn(at.clone().add(0,.88,0),ItemDisplay.class,d->{
                    d.setItemStack(new ItemStack(Material.valueOf(appearance)));
                    d.setBillboard(Display.Billboard.VERTICAL);
                    d.setTransformation(new Transformation(new Vector3f(),new Quaternionf(),
                            new Vector3f((float)s.getDouble("scale")),new Quaternionf()));
                }));
            }
            remember(target);
            actions.put(target.getUniqueId(),action);
            var title=world.spawn(at.clone().add(0,npc?2.15:1.65,0),TextDisplay.class,d->{
                d.setBillboard(Display.Billboard.CENTER);
                d.setShadowed(true);
                d.setViewRange(.4f);
                d.text(text.deserialize(heading+"\n"+hint
                        +(npc?"\n§f潜行右键交谈":"")));
            });
            remember(title);
            if(npc) {
                var role=Objects.requireNonNull(SkyRole.find(id.substring(4)));
                title.addScoreboardTag("qd_banner_"+role.id);
                tours.put(role,new SkyWalks(role,cast.get(role),title));
                if(role==SkyRole.LINXI){
                    world.addPluginChunkTicket((at.getBlockX()-5)>>4,at.getBlockZ()>>4,plugin);
                    SouthDesk.place(at,station);
                }
            }
            SkyDecor.place(id,at,station);
        }
        task=Bukkit.getScheduler().runTaskTimer(plugin,()->{
            var viewers=world.getPlayers().stream().filter(SkyWalks::visitor).toList();
            for(var tour:tours.values())tour.step(viewers);
        },2,2);
        if(actions.size()!=10 || actors.stream().anyMatch(e->!e.isValid()))
            throw new IllegalStateException("Missing landmark actor");
    }

    void greet(SkyRole role, Player p) {
        if(role!=null && tours.containsKey(role)) tours.get(role).greet(p);
    }
    boolean walking(SkyRole role){return tours.containsKey(role)&&tours.get(role).walking();}
    String patrolStatus(){
        return " patrol="+tours.values().stream().mapToInt(SkyWalks::visits).sum()
            +" desk="+station.stream().filter(Entity::isValid).count();
    }

    private void remember(Entity entity) {
        entity.setPersistent(false);
        entity.setInvulnerable(true);
        entity.setGravity(false);
        entity.addScoreboardTag("qd_sky_landmark");
        actors.add(entity);
    }

    @EventHandler public void interact(PlayerInteractEntityEvent e) {
        String action=actions.get(e.getRightClicked().getUniqueId());
        if(action==null) return;
        e.setCancelled(true);
        var p=e.getPlayer();
        if(e.getHand()==EquipmentSlot.HAND && p.getWorld()==world && Session.ready(p)
                && p.getLocation().distanceSquared(e.getRightClicked().getLocation())<36) {
            if(gear!=null && gear.inMode(p,"tea") && !p.isSneaking()) {
                p.sendActionBar(Component.text("移开视线按住右键品饮试饮茶，或切换 9 号格归还",NamedTextColor.AQUA));
                return;
            }
            for(var pair:cast.entrySet()) if(pair.getValue()==e.getRightClicked()) greet(pair.getKey(),p);
            if(p.isSneaking() && e.getRightClicked() instanceof Mannequin m && agents!=null)
                agents.talk(p,m,"",true);
            else menus.open(p,action);
        }
    }

    void warp(Player p,String id) {
        Location loc=arrivals.get(id);
        if(loc!=null && SkyCity.safe(loc) && p.teleport(loc)) {
            p.setFallDistance(0);
            p.playSound(p,Sound.ENTITY_ENDERMAN_TELEPORT,0.35f,1.45f);
            p.spawnParticle(Particle.END_ROD,loc.clone().add(0,0.4,0),8,0.35,0.3,0.35,0.02);
            p.sendActionBar(Component.text("✦ 已抵达 · "+labels.getOrDefault(id,id),NamedTextColor.AQUA));
            if(id.startsWith("npc_")) greet(SkyRole.find(id.substring(4)),p);
        } else {
            p.sendMessage("地标落点暂不可用。请用 /sky plaza 回广场。");
        }
    }

    String status() {
        return "npcs="+cast.values().stream().filter(Entity::isValid).count()
            +" pedestals="+actors.stream().filter(e->e instanceof Interaction && e.isValid()).count()
            +" actors="+actors.stream().filter(Entity::isValid).count();
    }

    void close() {
        if(task!=null)task.cancel();
        station.forEach(Entity::remove);
        actors.forEach(Entity::remove);
        world.removePluginChunkTickets(plugin);
    }
}
