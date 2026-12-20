package city.qideng.society;

import com.github.retrooper.packetevents.PacketEvents;
import com.github.retrooper.packetevents.event.*;
import com.github.retrooper.packetevents.protocol.component.builtin.item.ItemProfile;
import com.github.retrooper.packetevents.protocol.entity.data.*;
import com.github.retrooper.packetevents.protocol.entity.type.EntityTypes;
import com.github.retrooper.packetevents.protocol.item.ItemStack;
import com.github.retrooper.packetevents.protocol.player.*;
import com.github.retrooper.packetevents.resources.ResourceLocation;
import com.github.retrooper.packetevents.wrapper.play.server.*;
import com.github.retrooper.packetevents.wrapper.play.server.WrapperPlayServerPlayerInfoUpdate.Action;
import com.github.retrooper.packetevents.wrapper.play.server.WrapperPlayServerPlayerInfoUpdate.PlayerInfo;
import com.github.retrooper.packetevents.wrapper.play.server.WrapperPlayServerTeams.*;
import com.github.retrooper.packetevents.util.Vector3d;
import io.github.retrooper.packetevents.util.SpigotConversionUtil;
import java.util.*;
import java.util.concurrent.*;
import java.util.concurrent.atomic.LongAdder;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.NamedTextColor;
import org.bukkit.Bukkit;
import org.bukkit.Color;
import org.bukkit.entity.LivingEntity;
import org.bukkit.entity.Mannequin;
import org.bukkit.Material;
import org.bukkit.entity.Player;
import org.bukkit.entity.Villager;
import org.bukkit.inventory.meta.LeatherArmorMeta;
import static com.github.retrooper.packetevents.protocol.packettype.PacketType.Play.Server.*;
import static java.nio.charset.StandardCharsets.UTF_8;

/** Protocol 777 only. One entity ID, one server-side villager, one set of interaction and voice checks. */
final class Faces extends PacketListenerAbstract {
    private record Face(UUID body,Cast.Person person,ItemProfile plain,ItemProfile custom,ItemStack coat,ItemStack boots) {}
    private static final String[] BASE={"alex","ari","efe","kai","makena","noor","steve","sunny","zuri"};
    private final Map<Integer,Face> issued=new ConcurrentHashMap<>();
    private final Map<User,Map<Integer,Face>> seen=new ConcurrentHashMap<>();
    private record Mask(UUID body,boolean island,boolean decorated,String attire) {}
    private final Map<User,Map<Integer,Mask>> models=new ConcurrentHashMap<>();
    private final Set<User> skins=ConcurrentHashMap.newKeySet();
    private final LongAdder avatars=new LongAdder(), profiles=new LongAdder(), requests=new LongAdder();
    Faces() { super(PacketListenerPriority.HIGH); }
    void start() { PacketEvents.getAPI().getEventManager().registerListener(this); }
    void close() {
        PacketEvents.getAPI().getEventManager().unregisterListener(this);
        issued.clear(); seen.clear(); skins.clear(); models.clear();
    }
    String status() { return "shown="+avatars+" profiles="+profiles+" redressed="+requests+" packs="+skins.size(); }
    private static ItemStack dyed(Material type,int rgb) {
        var stack=org.bukkit.inventory.ItemStack.of(type);
        stack.editMeta(LeatherArmorMeta.class,m->m.setColor(Color.fromRGB(rgb)));
        return SpigotConversionUtil.fromBukkitItemStack(stack);
    }
    private static ItemProfile profile(Cast.Person p,String texture) {
        var patch=new ItemProfile.SkinPatch(new ResourceLocation(texture),null,null,PlayerModelType.WIDE);
        return new ItemProfile("qd_"+p.key(),UUID.nameUUIDFromBytes(("qideng:face/"+p.id()).getBytes(UTF_8)),List.of(),patch);
    }
    /** Main thread only. All packet data is prepared before initial tracking. */
    void issue(Villager v,Cast.Person p) {
        var current=issued.get(v.getEntityId());
        if(current!=null && current.body.equals(v.getUniqueId()) && current.person.equals(p)) return;
        issued.put(v.getEntityId(),new Face(v.getUniqueId(),p,
            profile(p,"minecraft:entity/player/wide/"+BASE[p.index()%BASE.length]),
            profile(p,"qideng:entity/resident/"+p.key()),dyed(Material.LEATHER_CHESTPLATE,p.coat()),
            dyed(Material.LEATHER_BOOTS,p.trim())));
    }
    void retire(Villager v) {
        var f=issued.get(v.getEntityId());
        if(f!=null && f.body.equals(v.getUniqueId())) issued.remove(v.getEntityId(),f);
        // Keep old viewers until their ordered destroy packet. They still expect Mannequin metadata.
    }
    void pack(Player p,boolean custom) {
        User u=PacketEvents.getAPI().getPlayerManager().getUser(p);
        if(u==null || !(custom?skins.add(u):skins.remove(u))) return;
        for(var e:seen.getOrDefault(u,Map.of()).entrySet()) {
            int id=e.getKey(); var f=e.getValue();
            if(issued.get(id)==f && !models.getOrDefault(u,Map.of()).containsKey(id)) {
                u.sendPacketSilently(new WrapperPlayServerEntityMetadata(id,look(f,custom)));
                equipment(u,id,f,custom);
                requests.increment();
            }
        }
    }
    boolean loaded(Player p) {
        User u=PacketEvents.getAPI().getPlayerManager().getUser(p);
        return u!=null && skins.contains(u);
    }
    private List<EntityData<?>> look(Face f,boolean custom) {
        var list=new ArrayList<EntityData<?>>();
        var title=Component.text(f.person.title(),NamedTextColor.GOLD);
        list.add(new EntityData<>(2,EntityDataTypes.OPTIONAL_ADV_COMPONENT,Optional.of(title)));
        list.add(new EntityData<>(3,EntityDataTypes.BOOLEAN,true));
        // Entity 0..7, LivingEntity 8..14, Avatar 15..16, Mannequin 17..19 on Paper 26.3.
        list.add(new EntityData<>(16,EntityDataTypes.BYTE,(byte)127));
        list.add(new EntityData<>(17,EntityDataTypes.RESOLVABLE_PROFILE,custom?f.custom:f.plain));
        list.add(new EntityData<>(19,EntityDataTypes.OPTIONAL_ADV_COMPONENT,Optional.empty()));
        return list;
    }
    private static void equipment(User u,int id,Face f,boolean custom) {
        // Foreign branches of a profession get a site-specific color even when using its uniform.
        var coat=custom && !f.person.distant()?ItemStack.EMPTY:f.coat;
        u.sendPacketSilently(new WrapperPlayServerEntityEquipment(id,List.of(
            new Equipment(EquipmentSlot.CHEST_PLATE,coat),
            new Equipment(EquipmentSlot.BOOTS,custom?ItemStack.EMPTY:f.boots))));
    }
    /** Only change a tracked appearance. The original villager still handles every interaction.
     * A client-only, unlisted profile lets ModernYSM attach to the same UUID and entity ID.
     * Do not present extra houses sharing a template as the original character. */
    Map<Integer,String> update(Society plugin,Player p,boolean show,Map<UUID,Society.Actor> bodies) {
        User u=PacketEvents.getAPI().getPlayerManager().getUser(p);
        if(u==null || u.getClientVersion()==null || u.getClientVersion().getProtocolVersion()!=777 || !show && !models.containsKey(u)) return Map.of();
        var current=models.computeIfAbsent(u,ignored->new ConcurrentHashMap<>());
        var changes=new LinkedHashMap<Integer,String>();
        for(var entry:seen.getOrDefault(u,Map.of()).entrySet()) {
            int id=entry.getKey();
            var f=entry.getValue();
            if(issued.get(id)!=f || f.person.distant()) continue;
            var a=bodies.get(f.body);
            boolean personal=f.person.companion();
            if(!personal&&(a==null||!a.person().equals(f.person)))continue;
            boolean want=show && (!f.person.dock() || p.hasPermission("qideng.workshop.use"));
            var prior=current.get(id);
            if(want==(prior!=null)&&!(personal&&want))continue;
            Villager v=personal?(Bukkit.getEntity(f.body) instanceof Villager own?own:null):a.body();
            var appearance=personal?plugin.companion(p,v,prior==null):f.person;
            if(appearance==null||!appearance.key().equals(f.person.key())||!appearance.name().equals(f.person.name())
                    ||!appearance.job().equals(f.person.job()))continue;
            if(v==null || v.getEntityId()!=id || v.getWorld()!=p.getWorld()
                    || !v.isTrackedBy(p) || !p.canSee(v)) continue;
            if(want&&prior!=null){
                // The local catalog can arrive after the companion. Update only the outfit on
                // the same tracked body, never its generation, player profile or active job.
                if(prior.body.equals(f.body)&&!prior.attire.equals(appearance.attire())&&
                        current.replace(id,prior,new Mask(f.body,false,prior.decorated,appearance.attire())))
                    changes.put(id,appearance.attire());
                continue;
            }
            if(want) {
                String name=f.person.name()+"·"+f.person.job();
                current.put(id,new Mask(f.body,false,name.length()>16,appearance.attire()));
                model(u,v,name);
            } else {
                var old=current.remove(id);
                if(old!=null&&old.decorated)removeTeam(u,old);
                mannequin(u,id,f,v);
            }
            if(want) changes.put(id,appearance.attire());
        }
        if(p.getWorld().getKey().toString().equals("qideng:sky")) {
            var sky=Bukkit.getPluginManager().getPlugin("QidengSky");
            if(sky!=null && sky.isEnabled()) Island.change(plugin,sky,p,u,show,current,changes);
        }
        if(current.isEmpty()) models.remove(u,current);
        return changes;
    }
    private static void spawn(User u,LivingEntity v,boolean playerView) {
        var pos=v.getLocation();
        var location=new com.github.retrooper.packetevents.protocol.world.Location(
            pos.getX(),pos.getY(),pos.getZ(),pos.getYaw(),pos.getPitch());
        int id=v.getEntityId();
        u.sendPacketSilently(new WrapperPlayServerSpawnEntity(id,v.getUniqueId(),
            playerView?EntityTypes.PLAYER:EntityTypes.MANNEQUIN,location,pos.getYaw(),0,new Vector3d()));
        u.sendPacketSilently(new WrapperPlayServerEntityHeadLook(id,pos.getYaw()));
    }
    private static void model(User u,LivingEntity v,String name) {
        int id=v.getEntityId();
        u.sendPacketSilently(new WrapperPlayServerDestroyEntities(id));
        // Profile strings are capped at 16. Preserve the full owner-visible label with a private prefix.
        int split=Math.max(0,name.length()-16);
        String entry=name.substring(split);
        var profile=new UserProfile(v.getUniqueId(),entry);
        var info=new PlayerInfo(profile,false,0,GameMode.ADVENTURE,null,null,0,true);
        u.sendPacketSilently(new WrapperPlayServerPlayerInfoUpdate(
            EnumSet.of(Action.ADD_PLAYER,Action.UPDATE_LISTED,Action.UPDATE_GAME_MODE,Action.UPDATE_HAT),info));
        // The island's permanent TextDisplay already supplies a title and an interaction hint.
        // Keep this profile name out of the label only for this client. No Bukkit team edits.
        if(v instanceof Mannequin||split>0) {
            var infoLine=new ScoreBoardTeamInfo(Component.empty(),Component.text(name.substring(0,split)),Component.empty(),
                v instanceof Mannequin?NameTagVisibility.NEVER:NameTagVisibility.ALWAYS,
                CollisionRule.NEVER,NamedTextColor.WHITE,OptionData.NONE);
            u.sendPacketSilently(new WrapperPlayServerTeams(team(v.getUniqueId()),TeamMode.CREATE,infoLine,List.of(entry)));
        }
        spawn(u,v,true);
        u.sendPacketSilently(new WrapperPlayServerEntityMetadata(id,
            List.of(new EntityData<>(16,EntityDataTypes.BYTE,(byte)127))));
    }
    private static String team(UUID id) {return "qdsk"+id.toString().replace("-","").substring(0,12);}
    private static void removeTeam(User u,Mask mask) {
        u.sendPacketSilently(new WrapperPlayServerTeams(team(mask.body),TeamMode.REMOVE,
            (ScoreBoardTeamInfo)null,List.of()));
    }
    private static void remove(User u,Mask mask) {
        if(mask.decorated)removeTeam(u,mask);
        u.sendPacketSilently(new WrapperPlayServerPlayerInfoRemove(List.of(mask.body)));
    }
    private void mannequin(User u,int id,Face f,Villager v) {
        u.sendPacketSilently(new WrapperPlayServerDestroyEntities(id));
        u.sendPacketSilently(new WrapperPlayServerPlayerInfoRemove(List.of(f.body)));
        spawn(u,v,false);
        boolean custom=skins.contains(u);
        u.sendPacketSilently(new WrapperPlayServerEntityMetadata(id,look(f,custom)));
        equipment(u,id,f,custom);
    }
    /** Stage props already have a real Mannequin as their owner. Let Paper replay the exact
     * immovable flag, profile, equipment and other metadata on return to the normal appearance. */
    private static final class Island {
        static void change(Society plugin,org.bukkit.plugin.Plugin source,Player p,User u,boolean show,
                           Map<Integer,Mask> current,Map<Integer,String> changes) {
            if(!(source instanceof org.qiandengji.hudpilot.SkyCity sky)) return;
            Set<Integer> allowed=new HashSet<>();
            if(show) for(var role:sky.visibleCast(p)) {
                Mannequin m=role.body();
                int id=m.getEntityId();
                allowed.add(id);
                if(current.putIfAbsent(id,new Mask(m.getUniqueId(),true,true,""))!=null) continue;
                model(u,m,role.name());
                var prop=SpigotConversionUtil.fromBukkitItemStack(m.getEquipment().getItemInMainHand());
                u.sendPacketSilently(new WrapperPlayServerEntityEquipment(id,
                    List.of(new Equipment(EquipmentSlot.MAIN_HAND,prop))));
                changes.put(id,role.key());
            }
            for(var row:List.copyOf(current.entrySet())) {
                int id=row.getKey();
                var old=row.getValue();
                if(!old.island || allowed.contains(id))continue;
                if(!(Bukkit.getEntity(old.body) instanceof Mannequin m) || m.getEntityId()!=id ||
                        m.getWorld()!=p.getWorld() || !p.canSee(m) || !m.isTrackedBy(p))continue;
                if(!current.remove(id,old))continue;
                remove(u,old);
                p.hideEntity(plugin,m);
                p.showEntity(plugin,m);
            }
        }
    }
    private void forget(PacketSendEvent e,User u,int id) {
        var current=models.get(u);
        if(current==null) return;
        var f=current.remove(id);
        if(f!=null) e.getTasksAfterSend().add(()->remove(u,f));
    }
    @Override public void onUserDisconnect(UserDisconnectEvent e) {
        seen.remove(e.getUser());
        models.remove(e.getUser());
        skins.remove(e.getUser());
    }
    @Override public void onPacketSend(PacketSendEvent e) {
        var type=e.getPacketType();
        if(e.isCancelled() || type!=SPAWN_ENTITY && type!=ENTITY_METADATA && type!=DESTROY_ENTITIES && type!=RESPAWN) return;
        User u=e.getUser();
        if(u==null || u.getClientVersion()==null || u.getClientVersion().getProtocolVersion()!=777) return;
        if(type==RESPAWN) {
            var old=models.remove(u);
            if(old!=null && !old.isEmpty()) {
                var masks=List.copyOf(old.values());
                e.getTasksAfterSend().add(()->masks.forEach(m->remove(u,m)));
            }
            seen.remove(u);
            return;
        }
        if(type==SPAWN_ENTITY) {
            if(issued.isEmpty() && !seen.containsKey(u) && !models.containsKey(u)) return;
            var original=new WrapperPlayServerSpawnEntity(e);
            int n=original.getEntityId();
            forget(e,u,n);
            var f=issued.get(n);
            if(f==null || !EntityTypes.VILLAGER.equals(original.getEntityType())
                    || !f.body.equals(original.getUUID().orElse(null))) {
                var previous=seen.get(u);
                if(previous!=null) previous.remove(n);
                return;
            }
            original.setEntityType(EntityTypes.MANNEQUIN);
            e.markForReEncode(true);
            var map=seen.computeIfAbsent(u,k->new ConcurrentHashMap<>());
            map.put(n,f);
            avatars.increment();
            e.getTasksAfterSend().add(()->{
                if(map.get(n)!=f || models.getOrDefault(u,Map.of()).containsKey(n)) return;
                boolean custom=skins.contains(u);
                u.sendPacketSilently(new WrapperPlayServerEntityMetadata(n,look(f,custom)));
                equipment(u,n,f,custom);
                profiles.increment();
            });
            return;
        }
        var mine=seen.get(u);
        if((mine==null || mine.isEmpty()) && !models.containsKey(u)) return;
        if(type==DESTROY_ENTITIES) {
            for(int n:new WrapperPlayServerDestroyEntities(e).getEntityIds()) {
                if(mine!=null) mine.remove(n);
                forget(e,u,n);
            }
        } else {
            var data=new WrapperPlayServerEntityMetadata(e);
            int id=data.getEntityId();
            if((mine==null || !mine.containsKey(id)) && !models.getOrDefault(u,Map.of()).containsKey(id)) return;
            // Discard Mob/Villager-only fields. Never forward their incompatible codecs to a Mannequin.
            var common=new ArrayList<EntityData<?>>();
            for(var field:data.getEntityMetadata()) {
                int k=field.getIndex();
                if(k<15 && k!=2 && k!=3) common.add(field);
            }
            if(common.isEmpty()) { e.setCancelled(true); return; }
            data.setEntityMetadata(common);
            e.markForReEncode(true);
        }
    }
}
