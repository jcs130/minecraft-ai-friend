package city.qideng.guild;

import java.util.*;
import city.qideng.guild.Charter.*;
import org.bukkit.Material;
import org.bukkit.entity.Player;
import org.bukkit.inventory.ItemStack;
import static city.qideng.guild.Ledger.*;

/** The daily shortlist changes with the city. Archive entries and a signed card survive a refresh. */
final class Rotation {
    static final List<String> NAMES=List.of("踏查","试炼","筹备","同行","解谜","自律");
    static final Set<String> FLOORS=Set.of("floor","party_floor","light_floor","stone_floor","no_death","fast_floor");
    static final Set<String> TOWER=Set.of("floor","party_floor","light_floor","stone_floor","no_death","fast_floor",
        "kills","witch_kills");
    final Charter charter;
    Rotation(Charter charter) { this.charter=charter; }
    static int family(Job j) {
        if(j.duty()) return j.dim();
        if(j.project()) return 2;
        // The legacy market used the step being handed in, not the opening step.
        return switch(j.steps().getLast().goal()) {
            case "party_floor" -> 3;
            case "craft","donate","fish","lanterns" -> 2;
            case "dimension","biome","structure","map_hunt","return","explore","peak" -> 0;
            default -> 1;
        };
    }
    private Set<Integer> known(Page u,boolean daily,long day) {
        Set<Integer> types=new HashSet<>();
        if(!daily || u.day==day) for(String key:(daily?u.daily:u.repeat).keySet()) {
            if(daily && !key.startsWith("job:")) continue;
            Job j=charter.find(daily?key.substring(4):key);
            if(j!=null) types.add(family(j));
        }
        return types;
    }
    int history(Page u) { return known(u,false,0).size(); }
    int now(Page u,long day) { return known(u,true,day).size(); }
    int bonus(Page u,Job j,long day) {
        Set<Integer> types=known(u,true,day);
        types.add(family(j));
        return types.size()>=3?(j.fame()+4)/5:0;
    }
    int[] focus(Town c,long day) {
        int fixed=Math.floorMod(day,NAMES.size());
        int need=switch(c.situation) {
            case "survey" -> 0;
            case "watch" -> 1;
            case "relief","lantern" -> 2;
            case "convoy","bridge" -> 3;
            case "archive" -> 4;
            default -> 5;
        };
        if(need==fixed) need=(fixed+1+(int)Math.floorMod(day/6,5))%6;
        return new int[]{need,fixed};
    }
    List<Job> picks(Town c,Page u,long day) {
        int[] focus=focus(c,day);
        Comparator<Job> weight=Comparator.comparingInt((Job j)->j.rank()>u.grade/3 ||
                j.id().equals("erudite") && history(u)<3?2:
                u.day==day && u.daily.containsKey("job:"+j.id())?1:0)
            .thenComparingInt(j->j.dim()==focus[0] || j.dim()==focus[1]?0:1)
            .thenComparingInt(j->j.at(0).site()!=null && j.at(0).site().equals(c.pressure)?0:1)
            .thenComparingInt(j->u.repeat.getOrDefault(j.id(),0))
            .thenComparingInt(j->Objects.hash(day,j.id())^Integer.rotateLeft((int)(day*j.id().hashCode()),17));
        List<Job> eligible=charter.duties().stream().sorted(weight).toList();
        List<Job> preferred=new ArrayList<>();
        for(int dim:new int[]{focus[0],focus[1]})
            eligible.stream().filter(j->j.dim()==dim && j.rank()<=u.grade/3).findFirst().ifPresent(preferred::add);
        for(var j:eligible) if(preferred.size()<6 && !preferred.contains(j)) preferred.add(j);
        preferred.sort(weight);
        return preferred;
    }

    static boolean limited(ItemStack item) {
        if(Vault.empty(item)) return false;
        String name=item.getType().name();
        return (name.endsWith("_SWORD") || name.endsWith("_AXE")) &&
            (name.startsWith("IRON_") || name.startsWith("DIAMOND_") || name.startsWith("NETHERITE_"));
    }
    record Room(int kills,int witches,boolean novice,int slots,boolean simple) {
        static Room sample(Player p,int kills,int witches,boolean novice) {
            var bag=p.getInventory();
            var slots=bag.getStorageContents();
            return new Room(kills,witches,novice,(int)Arrays.stream(slots).filter(i->!Vault.empty(i)).count(),
                !limited(bag.getItemInOffHand()) && Arrays.stream(slots).noneMatch(Rotation::limited));
        }
        int score(Goal s,Field f,int layer,boolean team) {
            if(s.floor()!=0 && s.floor()!=layer) return 0;
            return switch(s.goal()) {
                case "floor" -> 1;
                case "fast_floor","no_death" -> f.broken?0:1;
                case "stone_floor" -> simple?1:0;
                case "light_floor" -> slots<=10?1:0;
                case "party_floor" -> team && (s.floor()!=0 || novice)?1:0;
                case "witch_kills" -> witches;
                case "kills" -> kills;
                default -> 0;
            };
        }
    }
}
