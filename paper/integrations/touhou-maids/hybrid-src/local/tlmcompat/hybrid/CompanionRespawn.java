package local.tlmcompat.hybrid;

import java.util.*;
import java.util.function.Consumer;
import com.github.tartaricacid.touhoulittlemaid.api.event.MaidDeathEvent;
import com.github.tartaricacid.touhoulittlemaid.entity.passive.EntityMaid;
import net.minecraft.nbt.CompoundTag;
import net.neoforged.neoforge.common.NeoForge;
import net.neoforged.neoforge.event.entity.living.LivingDeathEvent;
import org.bukkit.Bukkit;
import org.bukkit.Location;
import org.bukkit.entity.Player;

/** Player-like recovery for the configured companion, retaining the same native body and inventory. */
final class CompanionRespawn implements AutoCloseable {
    static final String TAG="qiandengji_companion_respawn";
    private final HybridMaidPlugin plugin;
    private final NativeMaidOwnerTravel travel;
    private final Consumer<LivingDeathEvent> death=this::lethal;
    private final Consumer<MaidDeathEvent> maidDeath=this::nativeLethal;
    private record Held(org.bukkit.World world,int x,int z,boolean owned,long until){
        void release(HybridMaidPlugin plugin){if(owned)world.removePluginChunkTicket(x,z,plugin);}
    }
    private final Map<UUID,Held> held=new HashMap<>();
    private long lastWarning;
    CompanionRespawn(HybridMaidPlugin plugin,NativeMaidOwnerTravel travel){
        this.plugin=plugin;this.travel=travel;
        NeoForge.EVENT_BUS.addListener(net.neoforged.bus.api.EventPriority.HIGHEST,false,death);
        NeoForge.EVENT_BUS.addListener(net.neoforged.bus.api.EventPriority.HIGHEST,false,maidDeath);
        Bukkit.getScheduler().runTaskTimer(plugin,this::tick,5,5);
    }
    private boolean protectedPartner(EntityMaid maid){
        return Bukkit.isPrimaryThread()&&maid!=null&&!maid.isRemoved()&&maid.getOwnerUUID()!=null&&plugin.configuredCompanionIdentity(maid);
    }
    private void nativeLethal(MaidDeathEvent event){
        EntityMaid maid=event.getMaid();
        if(!protectedPartner(maid))return;
        event.setCanceled(true); // Cancel before the native maid death/persistence path.
        recover(maid);
    }
    private void lethal(LivingDeathEvent event){
        if(!(event.getEntity() instanceof EntityMaid maid)||!protectedPartner(maid))return;
        event.setCanceled(true);
        recover(maid);
    }
    private void recover(EntityMaid maid){
        // Keep inventory on this original entity; never create a second body or a loot-bearing grave.
        CompoundTag data=maid.getPersistentData();
        boolean first=!data.contains(TAG);
        if(first){
            CompoundTag phase=new CompoundTag();phase.putString("eventId",UUID.randomUUID().toString());
            phase.putLong("readyAt",System.currentTimeMillis()+5000);
            phase.putBoolean("invulnerable",maid.isInvulnerable());phase.putBoolean("noAI",maid.isNoAi());
            data.put(TAG,phase);
        }
        maid.setHealth(1);maid.clearFire();maid.setInvulnerable(true);maid.setNoAi(true);
        maid.getNavigation().stop();maid.setDeltaMovement(net.minecraft.world.phys.Vec3.ZERO);
        if(first){
            // The normal residence finder already persists and reloads this exact original identity.
            try{
                plugin.rememberResidenceDeparture(maid);
                var at=maid.getBukkitEntity().getLocation();var world=at.getWorld();int x=at.getBlockX()>>4,z=at.getBlockZ()>>4;
                Held previous=held.remove(maid.getUUID());if(previous!=null)previous.release(plugin);
                held.put(maid.getUUID(),new Held(world,x,z,world.addPluginChunkTicket(x,z,plugin),System.currentTimeMillis()+12000));
            }catch(RuntimeException unavailable){warn(unavailable);}
            Player partner=Bukkit.getPlayer(maid.getOwnerUUID());
            if(partner!=null)partner.sendMessage("§e[伙伴重生] "+maid.getName().getString()+" 倒下了，5秒后在你附近安全重生，装备保留；无需墓碑、遗物或魂符。");
            plugin.getLogger().info("Companion respawn waiting: maid="+maid.getUUID()+" owner="+maid.getOwnerUUID()+" event="+data.getCompound(TAG).getString("eventId"));
        }
    }
    void describe(EntityMaid maid,com.google.gson.JsonObject context){
        if(!plugin.configuredCompanionIdentity(maid))return;
        com.google.gson.JsonObject recovery=new com.google.gson.JsonObject();
        boolean waiting=maid.getPersistentData().contains(TAG);
        recovery.addProperty("mode","automatic_partner_respawn");
        recovery.addProperty("state",waiting?"waiting_for_safe_respawn":"ready");
        recovery.addProperty("inventoryKept",true);recovery.addProperty("requiresTombstone",false);
        if(waiting){
            CompoundTag phase=maid.getPersistentData().getCompound(TAG);
            recovery.addProperty("eventId",phase.getString("eventId"));
            recovery.addProperty("readyAt",java.time.Instant.ofEpochMilli(phase.getLong("readyAt")).toString());
            context.addProperty("nextStep",plugin.explicitUnifiedBody(maid.getUUID())
                ?"托管伙伴会尝试在绑定玩家附近、或玩家离线时在原位置附近的安全地面重生。找不到安全地面时保留原身份、装备及重生记录。"
                :"伙伴倒下后会在绑定玩家附近安全重生，保留原身份和装备。玩家离线或落点不安全时会等待。");
        }
        context.add("respawn",recovery);
    }
    private void tick(){
        held.entrySet().removeIf(e->{if(System.currentTimeMillis()<e.getValue().until)return false;e.getValue().release(plugin);return true;});
        for(String id:plugin.registeredMaids().keySet()){
            EntityMaid maid;
            try{maid=HybridMaidPlugin.nativeMaid(Bukkit.getEntity(UUID.fromString(id)));}catch(IllegalArgumentException invalid){continue;}
            if(maid==null||!maid.isAlive()||maid.isRemoved()||!maid.getPersistentData().contains(TAG)||!plugin.configuredCompanionIdentity(maid))continue;
            CompoundTag phase=maid.getPersistentData().getCompound(TAG);
            if(System.currentTimeMillis()<phase.getLong("readyAt"))continue;
            UUID owner=maid.getOwnerUUID();
            Player partner=Bukkit.getPlayer(owner);
            if(partner!=null&&(!partner.isOnline()||partner.isDead()||partner.getGameMode()==org.bukkit.GameMode.SPECTATOR))continue;
            if(partner==null&&!plugin.explicitUnifiedBody(maid.getUUID()))continue;
            try{
                // An explicitly hosted companion can belong to a service account
                // that never spawns as a player. Recover on nearby loaded ground.
                var landing=partner!=null?travel.recallLanding(partner):nearbyLoadedLanding(maid.getBukkitEntity().getLocation());
                if(landing==null||!travel.transfer(maid,landing))continue;
                EntityMaid arrived=HybridMaidPlugin.nativeMaid(Bukkit.getEntity(maid.getUUID()));
                if(arrived==null||!owner.equals(arrived.getOwnerUUID()))continue;
                arrived.setHealth(arrived.getMaxHealth());arrived.clearFire();arrived.removeAllEffects();arrived.fallDistance=0;
                arrived.setInvulnerable(phase.getBoolean("invulnerable"));arrived.setNoAi(phase.getBoolean("noAI"));
                arrived.getPersistentData().remove(TAG);plugin.rememberResidenceDeparture(arrived);
                Held ticket=held.remove(arrived.getUUID());if(ticket!=null)ticket.release(plugin);
                if(partner!=null)partner.sendMessage("§a[伙伴重生] "+arrived.getName().getString()+" 已回到你身边，原身份和装备保持，可以继续冒险。");
                plugin.getLogger().info("Companion respawn completed: maid="+arrived.getUUID()+" owner="+owner+" event="+phase.getString("eventId"));
            }catch(local.tlmcompat.core.CompatibilityException noLanding){/* Retain this original body and retry when the partner has a safe landing. */}
            catch(RuntimeException unavailable){warn(unavailable);}
        }
    }
    private static Location nearbyLoadedLanding(Location original){
        Location centre=original.toCenterLocation();
        centre.setY(original.getBlockY());
        for(int drop=0;drop<=4;drop++){
            if(NativeMaidOwnerTravel.safeBlock(centre))return centre;
            Location nearby=NativeMaidOwnerTravel.safe(centre);
            if(nearby!=null)return nearby;
            centre.subtract(0,1,0);
        }
        // A hosted body with an offline owner can fall beside a bank just
        // beyond the adjacent columns. Keep the original landing rules.
        int x=original.getBlockX(),y=original.getBlockY(),z=original.getBlockZ();
        for(int dy:new int[]{0,1,-1,2,-2,-3,-4,-5}){
            for(int dx=-2;dx<=2;dx++){
                for(int dz=-2;dz<=2;dz++){
                    if(Math.max(Math.abs(dx),Math.abs(dz))!=2)continue;
                    var at=new Location(original.getWorld(),x+dx+.5,y+dy,z+dz+.5,original.getYaw(),0);
                    if(NativeMaidOwnerTravel.safeBlock(at))return at;
                }
            }
        }
        return null;
    }
    private void warn(RuntimeException error){long now=System.currentTimeMillis();if(now-lastWarning>=30000){lastWarning=now;plugin.getLogger().warning("Companion respawn retained for retry: "+error.getClass().getSimpleName());}}
    @Override public void close(){NeoForge.EVENT_BUS.unregister(death);NeoForge.EVENT_BUS.unregister(maidDeath);held.values().forEach(h->h.release(plugin));held.clear();}
}
