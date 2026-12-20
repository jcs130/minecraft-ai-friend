"""Exercise the packaged observer bytecode with isolated, in-memory API doubles. No game connection."""
import argparse
import os
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory

HY = 'local.tlmcompat.hybrid.'
TLM = 'com.github.tartaricacid.touhoulittlemaid.entity.passive.'
MC = 'net.minecraft.world.'
API = {
    'org.bukkit.Location': 'public record Location(double x) { public double getX(){return x;} public double getY(){return 65;} public double getZ(){return 0;} }',
    'org.bukkit.NamespacedKey': 'public class NamespacedKey { public String toString(){return "minecraft:overworld";} }',
    'org.bukkit.World': 'public interface World { List<Player> getPlayers(); default NamespacedKey getKey(){return new NamespacedKey();} }',
    'org.bukkit.plugin.Plugin': 'public interface Plugin {}',
    'org.bukkit.plugin.messaging.Messenger': """public interface Messenger {
        void registerOutgoingPluginChannel(Plugin p, String channel);
        void unregisterOutgoingPluginChannel(Plugin p, String channel);
    }""",
    'org.bukkit.Server': 'public interface Server { org.bukkit.plugin.messaging.Messenger getMessenger(); }',
    'org.bukkit.scheduler.BukkitTask': 'public interface BukkitTask {}',
    'org.bukkit.scheduler.BukkitScheduler': 'public interface BukkitScheduler { BukkitTask runTask(Plugin p, Runnable work); }',
    'org.bukkit.Bukkit': """public class Bukkit {
        public static boolean main = true;
        public static int tick = 100;
        public static Runnable pending;
        public static final Map<UUID,Entity> entities = new HashMap<>();
        public static boolean isPrimaryThread(){return main;}
        public static int getCurrentTick(){return tick;}
        public static Entity getEntity(UUID id){return entities.get(id);}
        public static org.bukkit.scheduler.BukkitScheduler getScheduler(){return (p, work)->{pending=work;return null;};}
    }""",
    'org.bukkit.entity.Entity': """public interface Entity {
        int getEntityId(); UUID getUniqueId(); Location getLocation(); World getWorld(); Set<Player> getTrackedBy();
    }""",
    'org.bukkit.entity.LivingEntity': """public interface LivingEntity extends Entity {
        boolean isInvisible(); void damage(double amount, Entity source);
    }""",
    'org.bukkit.entity.Player': """public interface Player extends LivingEntity {
        boolean canSee(Entity e); boolean isOnline(); boolean hasLineOfSight(Entity e);
        Set<String> getListeningPluginChannels(); void sendPluginMessage(Plugin p,String channel,byte[] data);
    }""",
    'org.bukkit.craftbukkit.entity.CraftEntity': """public class CraftEntity implements LivingEntity {
        public UUID id = UUID.randomUUID();
        public int eid;
        public double x;
        public World world;
        public boolean hidden;
        public Runnable onDamage;
        public Set<Player> tracking = new HashSet<>();
        public CraftEntity(int eid, double x, World world) {
            this.eid=eid;this.x=x;this.world=world; Bukkit.entities.put(id,this);
        }
        public World getWorld(){return world;}
        public int getEntityId(){return eid;}
        public UUID getUniqueId(){return id;}
        public Location getLocation(){return new Location(x);}
        public boolean isInvisible(){return hidden;}
        public Set<Player> getTrackedBy(){return tracking;}
        public void damage(double amount,Entity source){onDamage.run();}
    }""",
    'net.minecraft.resources.ResourceKey': 'public class ResourceKey {}',
    MC+'entity.Entity': 'public class Entity {}',
    MC+'entity.projectile.Projectile': 'public class Projectile extends net.minecraft.world.entity.Entity {}',
    MC+'damagesource.DamageTypes': """public class DamageTypes {
        public static final net.minecraft.resources.ResourceKey MOB_ATTACK=new net.minecraft.resources.ResourceKey();
    }""",
    MC+'damagesource.DamageSource': """public record DamageSource(net.minecraft.world.entity.Entity direct,boolean melee) {
        public net.minecraft.world.entity.Entity getDirectEntity(){return direct;}
        public boolean is(net.minecraft.resources.ResourceKey key){return melee && key==DamageTypes.MOB_ATTACK;}
    }""",
    TLM+'EntityMaid': """public class EntityMaid extends net.minecraft.world.entity.Entity {
        public final CraftEntity body;
        public EntityMaid(CraftEntity body){this.body=body;}
        public UUID getUUID(){return body.id;}
        public boolean isAlive(){return true;}
        public boolean isInvisible(){return body.hidden;}
        public CraftEntity getBukkitEntity(){return body;}
    }""",
    HY+'MaidVoiceSpeakerBinding': """class MaidVoiceSpeakerBinding {
        record Projection(UUID uuid, Integer entityId, String kind, String speakerName) {}
    }""",
    HY+'HybridMaidPlugin': """class HybridMaidPlugin implements Plugin, org.bukkit.plugin.messaging.Messenger {
        static EntityMaid nativeBody;
        boolean registered, configured=true;
        Map<Player,MaidVoiceSpeakerBinding.Projection> visible=new HashMap<>();
        public Server getServer(){return () -> this;}
        public boolean isEnabled(){return true;}
        public java.util.logging.Logger getLogger(){return java.util.logging.Logger.getGlobal();}
        public boolean configuredCompanionIdentity(EntityMaid m){return configured;}
        public static EntityMaid nativeMaid(Entity b){return nativeBody.body==b?nativeBody:null;}
        public MaidVoiceSpeakerBinding.Projection trackedVoiceProjection(Player p,EntityMaid maid){return visible.get(p);}
        public void registerOutgoingPluginChannel(Plugin p,String c){registered=c.equals("mcagent:event");}
        public void unregisterOutgoingPluginChannel(Plugin p,String c){registered=false;}
    }""",
}


def main():
    ap = argparse.ArgumentParser()
    for arg in ('jdk', 'gson', 'candidate'):
        ap.add_argument('--'+arg, type=Path, required=True)
    args = ap.parse_args()
    with TemporaryDirectory() as folder:
        dest = Path(folder)
        files = []
        for key, body in API.items():
            path = dest / (key.replace('.', '/')+'.java')
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text('package '+key.rsplit('.',1)[0]+';\n'
                            'import java.util.*;import org.bukkit.*;import org.bukkit.plugin.Plugin;'
                            'import org.bukkit.entity.*;import org.bukkit.craftbukkit.entity.CraftEntity;'
                            'import '+TLM+'EntityMaid;\n'+body, encoding='utf8')
            files.append(path)
        cp = os.pathsep.join(map(str, (dest, args.gson, args.candidate)))
        test = Path(__file__).with_name('ObserverTest.java')
        subprocess.run([args.jdk/'javac', '-proc:none', '-encoding', 'UTF-8', '-classpath', cp,
                        '-d', dest, *files, test], check=True)
        subprocess.run([args.jdk/'java', '-ea', '-classpath', cp, HY+'ObserverTest'], check=True)


if __name__ == '__main__':
    main()
