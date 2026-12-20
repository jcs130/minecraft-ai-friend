package city.qideng.guild;

import java.util.*;
import java.io.*;
import java.nio.charset.StandardCharsets;
import org.bukkit.*;
import org.bukkit.entity.EntityType;
import org.bukkit.entity.Mob;
import com.google.gson.Gson;

record Expeditions(List<Site> sites,int[] grades,List<Shortage> board) {
    record Shortage(String id,String title,Material kind,int threshold,int count,int fame,int coins) {}
    record Enemy(EntityType kind,int count,int hp,String name) {}
    record Prize(Material kind,int count) {}
    record Room(String name,String tip,int[] center,int radius,List<int[]> spawns,List<Enemy> mobs,
                List<Enemy> elite,List<Prize> loot) {
        boolean near(Location where,int pad) {
            return Math.abs(where.getBlockX()-center[0])<=radius+pad
                && Math.abs(where.getBlockZ()-center[2])<=radius+pad
                && Math.abs(where.getBlockY()-center[1])<=6;
        }
    }
    record Site(String id,String name,int[] gate,int[] button,Material icon,List<Room> rooms,int coins,
                String relic,Material material) {
        boolean tower() { return id.equals("trial"); }
        String shortName() { return name.split("·")[0]; }
    }
    static final int[] HALL={-40,75,-12};
    Site find(String id) { return sites.stream().filter(s->s.id.equals(id)).findFirst().orElse(null); }
    static Expeditions parse(byte[] data) throws IOException {
        var file=new Gson().fromJson(new String(data,StandardCharsets.UTF_8),Expeditions.class);
        if(file.sites.size()!=16 || file.grades.length!=18 || file.board.size()!=8 || !file.sites.getFirst().tower())
            throw new IOException("incomplete guild data");
        Set<String> ids=new HashSet<>();
        int count=0;
        for(Site site:file.sites) {
            if(!ids.add(site.id) || site.icon==null || !site.icon.isItem() || site.gate.length!=3 ||
                site.button.length!=3 || (site.tower()?site.rooms.size()!=15:site.material==null))
                throw new IOException("invalid site "+site.id);
            int index=0;
            for(Room room:site.rooms) {
                ++count; ++index;
                if(room.center.length!=3 || room.radius<4 || room.radius>26 || room.spawns.isEmpty()
                    || room.mobs.isEmpty()!=(site.tower() && index==7)) throw new IOException("invalid room "+room.name);
                for(var wave:List.of(room.mobs,room.elite)) for(Enemy e:wave)
                    if(e.kind==null || e.kind.getEntityClass()==null || !Mob.class.isAssignableFrom(e.kind.getEntityClass())
                        || e.count<1 || e.count>12 || e.hp<0 || e.hp>512) throw new IOException("invalid mob "+e);
                for(Prize prize:room.loot) if(prize.kind==null || !prize.kind.isItem() || prize.count<1)
                    throw new IOException("invalid grant");
            }
        }
        if(count!=58) throw new IOException("room count");
        return file;
    }
}
