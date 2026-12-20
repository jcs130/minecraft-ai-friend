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
        var check=new city.qideng.voice.CompanionBinding(){
            @Override public long generation(Player p,LivingEntity body){return partners.generation(p,body);}
            @Override public city.qideng.voice.FolkConversation.Nearby nearby(Player owner){
                var s=partners.onboardSeat(owner);
                if(s==null||s.body==null)return null;
                long gen=generation(owner,s.body);
                return gen>0&&Scene.visible(owner,s.body,8)&&s.body.hasLineOfSight(owner)?
                    new city.qideng.voice.FolkConversation.Nearby(s.name(),s.body,gen):null;
            }
            @Override public boolean voice(Player p,LivingEntity body,long lease,String key){
                var s=partners.onboardSeat(p);
                return lease>0&&s!=null&&generation(p,body)==lease&&partners.styles.accepts(s,key);
            }
            @Override public void hear(Player p,LivingEntity body,long lease,String words,java.util.function.Consumer<Runnable> resume){
                var s=partners.onboardSeat(p);
                if(lease<1||s==null||generation(p,body)!=lease||!voice.addressed(p,body))return;
                try{partners.requests.respond(s,words,resume);}
                catch(Exception error){partners.fault(p,error);}
            }
        };
        Bukkit.getServicesManager().register(city.qideng.voice.CompanionBinding.class,check,plugin,ServicePriority.Normal);
        return (owner,body,generation,role,line)->voice!=null&&voice.isEnabled()
            &&voice.replyCompanion(owner,body,generation,role,line);
    }
}
