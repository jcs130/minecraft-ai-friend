package city.qideng.society;

import city.qideng.commons.Correspondents;
import org.bukkit.Bukkit;
import org.bukkit.entity.Player;
import org.bukkit.entity.Villager;

/** A presentation on an existing tracked body. No entry in either public roster or diary. */
final class CompanionLooks {
    private static final int[] COAT={0xb36b35,0xb85943,0x2a7770,0x69588b,0x555877,0x345f54};
    private static final int[] TRIM={0xffda75,0xf4c36c,0xa4d87e,0xe4a7d3,0xf49354,0x76bfce};
    private static final int[] DEFAULT={0,1,4,5,6,7};
    static Cast.Person read(Player p,Villager v,boolean dress){
        for(var reg:Bukkit.getServicesManager().getRegistrations(Correspondents.class)){
            if(!reg.getPlugin().isEnabled()||reg.getPlugin()!=Bukkit.getPluginManager().getPlugin("QidengAgents"))continue;
            var provider=reg.getProvider();
            var look=provider.outfit(p,v);
            if(look==null||look.generation()<=0||look.style()<0||look.style()>=COAT.length)return null;
            int i=look.style();
            String key="buddy"+i;
            if(dress)provider.redress(p,v,look.generation());
            return new Cast.Person(key,key,look.name(),look.job(),"同行伙伴","","","","",look.model(),
                COAT[i],TRIM[i],DEFAULT[i],"");
        }
        return null;
    }
    private CompanionLooks(){}
}
