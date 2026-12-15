package city.qideng.agents;

import org.bukkit.Bukkit;
import org.bukkit.entity.Player;
import org.bukkit.entity.LivingEntity;
import org.bukkit.plugin.ServicePriority;

/** Keep the optional Voice dependency out of the lifecycle and dialogue classes. */
interface PartnerVoice {
    boolean offer(Player p, LivingEntity body, long generation, String role,String line);
    static PartnerVoice attach(Agents plugin,Partners partners){
        if(Bukkit.getPluginManager().isPluginEnabled("QidengVoice")){
            try { return VoiceLink.open(plugin,partners); }
            catch(LinkageError | RuntimeException unavailable) { plugin.getLogger().warning("Companion voice unavailable. Text only."); }
        }
        return (owner,body,generation,role,line)->false;
    }
}

final class VoiceLink {
    private VoiceLink() {}
    static PartnerVoice open(Agents plugin,Partners partners){
        var voice=(city.qideng.voice.QidengVoice) Bukkit.getPluginManager().getPlugin("QidengVoice");
        city.qideng.voice.CompanionBinding check=partners::generation;
        Bukkit.getServicesManager().register(city.qideng.voice.CompanionBinding.class,check,plugin,ServicePriority.Normal);
        return (owner,body,generation,role,line)->voice!=null&&voice.isEnabled()
            &&voice.replyCompanion(owner,body,generation,role,line);
    }
}
