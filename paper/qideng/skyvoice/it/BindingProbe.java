package city.qideng.lab;

import city.qideng.residents.Residents;
import city.qideng.residents.ResidentSpeechEvent;
import city.qideng.voice.CompanionBinding;
import city.qideng.voice.QidengVoice;
import java.util.UUID;
import org.bukkit.Bukkit;
import org.bukkit.command.*;
import org.bukkit.entity.*;
import org.bukkit.event.*;
import org.bukkit.plugin.ServicePriority;
import org.bukkit.plugin.java.JavaPlugin;

/** Isolated client of the public APIs. Compiled only inside the disposable protocol test. */
public final class BindingProbe extends JavaPlugin implements Listener {
    private Player owner;
    private Wolf wolf;
    private int delivered;
    private long generation=7;
    private Residents residents;
    private QidengVoice voice;

    @Override public void onEnable() {
        if(!Boolean.getBoolean("qideng.lab") || !Bukkit.getIp().equals("127.0.0.1")
                || !Bukkit.hasWhitelist() || !Bukkit.getWorlds().getFirst().getName().equals("lab"))
            throw new IllegalStateException("disposable loopback lab required");
        residents=JavaPlugin.getPlugin(Residents.class);
        voice=JavaPlugin.getPlugin(QidengVoice.class);
        Bukkit.getPluginManager().registerEvents(this,this);
        Bukkit.getServicesManager().register(CompanionBinding.class,(p,body)->
            owner==p && wolf==body && wolf.isValid()?generation:-1L,this,ServicePriority.Normal);
    }
    @Override public void onDisable() {
        Bukkit.getServicesManager().unregisterAll(this);
        if(wolf!=null) wolf.remove();
    }
    @EventHandler public void spoke(ResidentSpeechEvent e) {
        if (e.getListener()==owner && "木槿".equals(residents.residentName(e.getSpeaker().getUniqueId()))
                && e.getGeneration()==residents.bodyGeneration(e.getSpeaker().getUniqueId())) delivered++;
    }

    private void check(boolean value) {
        if(!value) throw new IllegalStateException("binding assertion");
    }
    @Override public boolean onCommand(CommandSender sender,Command cmd,String label,String[] args) {
        if(sender!=Bukkit.getConsoleSender() || args.length!=1) return true;
        String action=args[0];
        if(action.equals("setup")) {
            owner=Bukkit.getPlayerExact("QdCity");
            check(owner!=null && wolf==null);
            wolf=owner.getWorld().spawn(owner.getLocation().add(-1,0,0),Wolf.class,v->{
                v.setPersistent(false); v.setAware(false); v.setInvulnerable(true);
                v.addScoreboardTag("qd_binding_lab");
            });
        }
        UUID id=residents.bodyId("r01");
        check(id!=null && "木槿".equals(residents.residentName(id)));
        long epoch=residents.bodyGeneration(id);
        switch(action) {
            case "setup" -> {
                check(epoch>0 && residents.residentName(wolf.getUniqueId())==null);
                check(!residents.requestConversation(owner,id,epoch+1,"hello"));
                check(!residents.requestConversation(owner,id,epoch,"visit"));
                check(!residents.requestConversation(owner,wolf.getUniqueId(),epoch,"hello"));
                check(!residents.requestConversation(owner,id,epoch,null));
            }
            case "far" -> check(!residents.requestConversation(owner,id,epoch,"hello"));
            case "near" -> {
                check(residents.requestConversation(owner,id,epoch,"hello"));
                check(!residents.requestConversation(owner,id,epoch,"work"));
            }
            case "delivered" -> check(delivered==1);
            case "silent" -> check(!voice.replyCompanion(owner,wolf,generation,"suli","我们回渡口吧。"));
            case "guard" -> {
                check(!voice.replyCompanion(owner,wolf,generation-1,"suli","这是旧的。"));
                check(!voice.replyCompanion(owner,wolf,generation,"other","音色无效。"));
                check(!voice.replyCompanion(owner,wolf,generation,"suli","第一行\n第二行"));
                check(!voice.replyCompanion(owner,owner,generation,"suli","玩家。"));
                check(!voice.replyCompanion(owner,(LivingEntity) Bukkit.getEntity(id),generation,"suli","其他居民。"));
            }
            case "cancel" -> {
                check(voice.replyCompanion(owner,wolf,generation,"suli","作废的回复。"));
                generation++;
            }
            case "play" -> check(voice.replyCompanion(owner,wolf,generation,"suli","沿着灯河走，我们回渡口吧。"));
            case "again" -> check(voice.replyCompanion(owner,wolf,generation,"suli","我们到了，一起去看看渡口的工匠吧。"));
            default -> { return false; }
        }
        sender.sendMessage("BINDING pass="+action+" delivered="+delivered);
        return true;
    }
}
