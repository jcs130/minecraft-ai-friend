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
import io.github.retrooper.packetevents.util.SpigotConversionUtil;
import java.util.*;
import java.util.concurrent.*;
import java.util.concurrent.atomic.LongAdder;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.NamedTextColor;
import org.bukkit.Color;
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
    private final Set<User> skins=ConcurrentHashMap.newKeySet();
    private final LongAdder avatars=new LongAdder(), profiles=new LongAdder(), requests=new LongAdder();
    Faces() { super(PacketListenerPriority.HIGH); }
    void start() { PacketEvents.getAPI().getEventManager().registerListener(this); }
    void close() {
        PacketEvents.getAPI().getEventManager().unregisterListener(this);
        issued.clear(); seen.clear(); skins.clear();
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
            if(issued.get(id)==f) {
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
    @Override public void onUserDisconnect(UserDisconnectEvent e) {
        seen.remove(e.getUser());
        skins.remove(e.getUser());
    }
    @Override public void onPacketSend(PacketSendEvent e) {
        var type=e.getPacketType();
        if(e.isCancelled() || type!=SPAWN_ENTITY && type!=ENTITY_METADATA && type!=DESTROY_ENTITIES) return;
        User u=e.getUser();
        if(u==null || u.getClientVersion()==null || u.getClientVersion().getProtocolVersion()!=777) return;
        if(type==SPAWN_ENTITY) {
            if(issued.isEmpty() && !seen.containsKey(u)) return;
            var original=new WrapperPlayServerSpawnEntity(e);
            int n=original.getEntityId();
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
                if(map.get(n)!=f) return;
                boolean custom=skins.contains(u);
                u.sendPacketSilently(new WrapperPlayServerEntityMetadata(n,look(f,custom)));
                equipment(u,n,f,custom);
                profiles.increment();
            });
            return;
        }
        var mine=seen.get(u);
        if(mine==null || mine.isEmpty()) return;
        if(type==DESTROY_ENTITIES) {
            for(int n:new WrapperPlayServerDestroyEntities(e).getEntityIds()) mine.remove(n);
        } else {
            var data=new WrapperPlayServerEntityMetadata(e);
            var f=mine.get(data.getEntityId());
            if(f==null) return;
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
