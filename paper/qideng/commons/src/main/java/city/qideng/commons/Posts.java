package city.qideng.commons;

import city.qideng.session.Session;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.NamedTextColor;
import org.bukkit.*;
import org.bukkit.entity.*;
import org.bukkit.event.*;
import org.bukkit.event.entity.*;
import org.bukkit.event.player.*;
import org.bukkit.inventory.EquipmentSlot;
import org.bukkit.persistence.PersistentDataType;

final class Posts implements Listener {
    private final Commons plugin;
    private int born;
    private static final String GUIDE="qd_guide", WATCH="qd_watch";

    Posts(Commons plugin) { this.plugin=plugin; }

    private NamespacedKey key(String role,int i) { return new NamespacedKey(plugin,role+"_"+i); }

    void visit(int i) {
        for(String role:new String[]{GUIDE,WATCH}) {
            boolean guide=role.equals(GUIDE);
            var world=plugin.world;
            var data=world.getPersistentDataContainer();
            var id=key(role,i);
            Location at=new Location(world,Commons.X[i]+(guide?3.5:-3.5),Commons.Y[i],-1.5,guide?60:-60,0);
            if (data.has(id)) {
                if(!guide) {
                    Entity entity=world.getEntity(java.util.UUID.fromString(data.get(id,PersistentDataType.STRING)));
                    if (entity instanceof IronGolem golem && golem.getLocation().distanceSquared(at)>27*27
                            && world.isChunkLoaded(at.getBlockX()>>4,at.getBlockZ()>>4)) {
                        golem.setTarget(null);
                        golem.teleport(at);
                    }
                }
                continue;
            }
            if (!world.isChunkLoaded(at.getBlockX()>>4,at.getBlockZ()>>4) ||
                    !at.getBlock().getRelative(0,-1,0).getType().isSolid()) continue;
            boolean clear=true;
            for(int dy=0;dy<3;dy++) if(!at.getBlock().getRelative(0,dy,0).isEmpty()) clear=false;
            if(!clear) continue;
            if(guide) world.spawn(at,Villager.class,v->{
                v.setAI(false);
                v.setProfession(Villager.Profession.LIBRARIAN);
                v.setSilent(true);
                bind(v,id,role,Commons.TOWNS[i]+" · 问路使〔右键〕");
            });
            else world.spawn(at,IronGolem.class,g->{
                g.setPlayerCreated(true);
                bind(g,id,role,Commons.TOWNS[i]+" · 巡守");
            });
        }
    }

    private void bind(LivingEntity entity,NamespacedKey key,String role,String name) {
        entity.setPersistent(true);
        entity.setRemoveWhenFarAway(false);
        entity.setCollidable(false);
        entity.setInvulnerable(true);
        entity.customName(Component.text(name,NamedTextColor.GOLD));
        entity.setCustomNameVisible(true);
        entity.addScoreboardTag(role);
        plugin.world.getPersistentDataContainer().set(key,PersistentDataType.STRING,entity.getUniqueId().toString());
        born++;
    }

    String status() {
        int count=0;
        for (int i=0;i<3;i++) for(String role:new String[]{GUIDE,WATCH})
            if(plugin.world.getPersistentDataContainer().has(key(role,i))) count++;
        return "posts="+count+" born="+born;
    }

    private static boolean official(Entity e) {
        return e.getScoreboardTags().contains(GUIDE)||e.getScoreboardTags().contains(WATCH);
    }
    @EventHandler public void click(PlayerInteractEntityEvent e) {
        Entity target=e.getRightClicked();
        if(!official(target)) return;
        e.setCancelled(true);
        if (e.getHand()==EquipmentSlot.HAND && target.getScoreboardTags().contains(GUIDE)
                && Session.ready(e.getPlayer()) && target.getWorld()==e.getPlayer().getWorld()
                && target.getLocation().distanceSquared(e.getPlayer().getLocation())<25) plugin.handbook(e.getPlayer());
    }
    @EventHandler public void leash(PlayerLeashEntityEvent e) {
        if (official(e.getEntity())) e.setCancelled(true);
    }
    @EventHandler public void change(EntityTransformEvent e) {
        if(official(e.getEntity())) e.setCancelled(true);
    }
    @EventHandler public void target(EntityTargetLivingEntityEvent e) {
        if(e.getEntity().getScoreboardTags().contains(WATCH) && e.getTarget()!=null
                && !(e.getTarget() instanceof Enemy)) e.setCancelled(true);
    }
}
