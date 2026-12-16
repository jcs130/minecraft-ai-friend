package city.qideng.agents;

import io.papermc.paper.event.player.ChatEvent;
import java.sql.SQLException;
import java.util.*;
import net.kyori.adventure.text.serializer.plain.PlainTextComponentSerializer;
import org.bukkit.*;
import org.bukkit.command.*;
import org.bukkit.entity.*;
import org.bukkit.event.*;
import org.bukkit.event.player.*;
import org.bukkit.inventory.EquipmentSlot;

import static city.qideng.agents.PartnerPolicy.*;

/** Every button resolves the same session and role as its typed counterpart. No title matching. */
final class PartnerMenu implements Listener,CommandExecutor,TabCompleter {
    private final Partners partners;
    private final PartnerCard cards;

    PartnerMenu(Partners partners){
        this.partners=partners;
        this.cards=partners.cards;
        var command=Objects.requireNonNull(partners.plugin.getCommand("partner"));
        command.setExecutor(this);command.setTabCompleter(this);
        Bukkit.getPluginManager().registerEvents(this,partners.plugin);
    }

    private void show(Partners.Seat s) throws SQLException {
        if(!partners.luggage.opened(s))cards.show(s,"travel");
    }
    @EventHandler(priority=EventPriority.HIGH,ignoreCancelled=true)
    public void touch(PlayerInteractEntityEvent e){
        var s=partners.bound(e.getRightClicked().getUniqueId());
        if(s==null)return;
        e.setCancelled(true);
        if(e.getHand()!=EquipmentSlot.HAND||s.owner!=e.getPlayer()||
                partners.generation(s.owner,s.body)<1||!Scene.visible(s.owner,s.body,4))return;
        if(partners.luggage.opened(s))return;
        try{
            if(s.owner.isSneaking()&&partners.luggage.canTrade(s))partners.luggage.open(s);
            else {
                var fitting=partners.styles.fitting(s);
                if(fitting!=null)cards.show(s,fitting);
                else show(s);
            }
        }catch(Exception failure){problem(s.owner,failure);}
    }
    @EventHandler(priority=EventPriority.MONITOR,ignoreCancelled=true)
    public void chat(ChatEvent e) {
        if(!Bukkit.isPrimaryThread())return;
        Player p=e.getPlayer();
        if(!Partners.usable(p)||!p.hasPermission("qideng.chat.local")||!e.viewers().contains(p))return;
        String line=PlainTextComponentSerializer.plainText().serialize(e.message()).strip();
        String original=e.signedMessage().message().strip();
        if(!line.equals(original)||!line.equals(PlainTextComponentSerializer.plainText().serialize(e.originalMessage()).strip())
                ||NearbyChat.addressesAccount(line)||line.length()>128||line.isBlank()||line.startsWith("!")||
            line.startsWith("！")||line.startsWith("/")||line.indexOf('§')!=-1||line.chars().anyMatch(Character::isISOControl))return;
        // The final audience is already limited by QidengCommons. Never consume global or private messages.
        UUID origin=p.getWorld().getUID();
        var intent=intent(line);
        var s=partners.onboardSeat(p);
        List<Villager> named=new ArrayList<>();
        for(Entity entity:p.getNearbyEntities(8,6,8)) {
            if(!(entity instanceof Villager v)||!Scene.visible(p,v,8))continue;
            if(s!=null&&s.body==v&&partners.generation(p,v)>0&&(called(line,s.name())||called(line,"伙伴"))){
                named.add(v);continue;
            }
            String name=partners.residents.residentName(v.getUniqueId());
            if(name!=null&&called(line,name))named.add(v);
        }
        Villager v=null;
        if(named.size()==1)v=named.getFirst();
        else if(named.isEmpty()&&(intent!=Intent.NONE||PartnerRequests.parse(line)!=PartnerRequests.Request.NONE||Counsel.openEnded(line))){
            var result=p.rayTraceEntities(5);
            if(result!=null&&result.getHitEntity() instanceof Villager face&&Scene.visible(p,face,5))v=face;
            // Some Paper builds omit non-colliding bodies in the entity query.
            // Preserve the exact ray and reject any nearer block, entity or other owner.
            else if(result==null&&s!=null&&s.body!=null&&partners.generation(p,s.body)>0
                    &&Scene.visible(p,s.body,5)){
                var eye=p.getEyeLocation();
                var hit=s.body.getBoundingBox().rayTrace(eye.toVector(),eye.getDirection(),5);
                var barrier=p.rayTraceBlocks(5,FluidCollisionMode.NEVER);
                if(hit!=null&&(barrier==null||hit.getHitPosition().distanceSquared(eye.toVector())
                        <barrier.getHitPosition().distanceSquared(eye.toVector())))v=s.body;
            }
        }
        if(v==null||intent==Intent.NONE&&named.isEmpty()&&(s==null||v!=s.body))return;
        UUID body=v.getUniqueId();
        boolean personal=s!=null&&s.body==v;
        long gen=personal?partners.generation(p,v):partners.residents.bodyGeneration(body);
        if(gen<1)return;
        // Recheck cancellation and the exact participants on the next tick. No message is retained.
        Bukkit.getScheduler().runTask(partners.plugin,()->{
            if(e.isCancelled()||!e.viewers().contains(p)||!Partners.usable(p)||!p.getWorld().getUID().equals(origin)||
                !p.hasPermission("qideng.chat.local")||!(Bukkit.getEntity(body) instanceof Villager live)||
                !Scene.visible(p,live,named.isEmpty()?5:8))return;
            try{
                if(personal){
                    if(partners.generation(p,live)==gen&&s.body==live)partners.requests.respond(s,line,Runnable::run);
                }else if(partners.residents.bodyGeneration(body)==gen){
                    boolean queued=partners.residents.requestConversation(p,body,gen,intent==Intent.HELLO?"hello":"work");
                    if(!queued&&!named.isEmpty())p.sendMessage("对方暂时不方便交谈。请靠近，等他有空再试。");
                }
            }catch(Exception failure){problem(p,failure);}
        });
    }

    private void apply(Partners.Seat s,String[] a) throws SQLException {
        Player p=s.owner;
        if(a.length==0 || a.length==1 && (a[0].equals("travel")||a[0].equals("classic"))){show(s);return;}
        if(a.length==1&&a[0].equals("on")){partners.active(s,true);return;}
        if(s.profile==null){p.sendMessage("打开伙伴手册，先邀请一位伙伴。");return;}
        if(a.length==1){
            switch(a[0]){
                case "status" -> {
                    var v=partners.view(p);
                    p.sendMessage("伙伴 "+s.name()+" · "+s.profile.persona().job+" · "+
                        (v.get("state").equals("present")?"已在身边":s.profile.enabled()?"暂时不在视野内":"已暂停"));
                    return;
                }
                case "bin","仓库" -> {cards.show(s,"bins");return;}
                case "make","合成" -> {cards.show(s,"make");return;}
                case "bag","行囊" -> {partners.luggage.open(s);return;}
                case "dress","换装" -> {partners.luggage.autoDress(s);return;}
                case "follow","同行" -> {partners.duty.begin(s,CompanionDuty.Mode.FOLLOW);return;}
                case "wait","等候" -> {partners.duty.begin(s,CompanionDuty.Mode.WAIT);return;}
                case "farm","务农" -> {partners.duty.begin(s,CompanionDuty.Mode.FIELD);return;}
                case "off" -> {partners.active(s,false);return;}
                case "recall" -> {partners.recall(s);return;}
                case "allow","deny" -> {partners.care(s,a[0].equals("allow"));return;}
                case "study" -> {partners.study(s);return;}
            }
        }else if(a.length==2){
            if(a[0].equals("role")&&a[1].matches("[1-6]")){
                partners.customize(s,Integer.parseInt(a[1])-1,s.alias());return;
            }
            if(a[0].equals("name")){
                partners.customize(s,s.profile.role(),a[1].equals("默认")?"":a[1]);return;
            }
            if(a[0].equals("ask")){
                for(var topic:Intent.values())if(topic!=Intent.NONE&&topic.name().equalsIgnoreCase(a[1])){
                    if(!partners.answer(s,topic))p.sendMessage("请靠近伙伴，等上一句说完再问。");
                    return;
                }
            }
        }
        p.sendMessage("用 /partner 打开手册，或 /partner name 萤草 修改名字。");
    }
    private void problem(Player p,Exception error){partners.fault(p,error);p.sendMessage("伙伴服务暂停，未确认的请求请先查看状态。");}
    @Override public boolean onCommand(CommandSender sender,Command cmd,String label,String[] args){
        if(!(sender instanceof Player p)||!Partners.usable(p))return true;
        if(args.length==6&&args[0].equals("consult")){
            try{partners.channel.consult(p,args);}
            catch(SQLException failure){problem(p,failure);}
            return true;
        }
        if(args.length==5&&args[0].equals("visit")){
            partners.channel.visit(p,args);
            return true;
        }
        if(!Partners.eligible(p))return true;
        try{
            var s=partners.player(p);
            if(s==null){p.sendMessage("本世界暂未开放伙伴。");return true;}
            apply(s,args);
        }catch(Exception failure){problem(p,failure);}
        return true;
    }
    @Override public List<String> onTabComplete(CommandSender sender,Command cmd,String label,String[] a){
        if(!(sender instanceof Player p)||!Partners.eligible(p))return List.of();
        return a.length==1?List.of("status","on","off","recall","name","role","study","allow","deny","ask","wait","follow","farm","bag","make","bin","dress","classic"):
            a.length==2&&a[0].equals("ask")?List.of("hello","work","health","safety","food","care","direction","memory","teach"):List.of();
    }
}
