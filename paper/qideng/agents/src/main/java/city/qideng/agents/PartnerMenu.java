package city.qideng.agents;

import io.papermc.paper.event.player.ChatEvent;
import java.sql.SQLException;
import java.util.*;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.NamedTextColor;
import net.kyori.adventure.text.serializer.plain.PlainTextComponentSerializer;
import org.bukkit.*;
import org.bukkit.command.*;
import org.bukkit.entity.*;
import org.bukkit.event.*;
import org.bukkit.event.inventory.*;
import org.bukkit.event.player.*;
import org.bukkit.inventory.*;

import static city.qideng.agents.PartnerPolicy.*;

/** Every button resolves the same session and role as its typed counterpart. No title matching. */
final class PartnerMenu implements Listener,CommandExecutor,TabCompleter {
    private final Partners partners;
    private final PartnerCard cards;
    private static final class Page implements InventoryHolder {
        final UUID viewer;
        final Player owner;
        final Inventory inventory;
        final long generation;
        final String actor;
        final Map<Integer,String> actions=new HashMap<>();
        Page(Partners.Seat seat,long gen) {
            viewer=seat.owner.getUniqueId();owner=seat.owner;generation=gen;
            actor=seat.profile==null?"":seat.profile.actor();
            inventory=Bukkit.createInventory(this,36,Component.text("伙伴手册 · 一路同行"));
        }
        @Override public Inventory getInventory(){return inventory;}
        void add(int slot,Material material,String title,String detail,String action){
            var stack=new ItemStack(material);
            stack.editMeta(m->{
                m.displayName(Component.text(title,NamedTextColor.AQUA));
                m.lore(Arrays.stream(detail.split("\\|")).map(line->(Component)Component.text(line,NamedTextColor.GRAY)).toList());
            });
            inventory.setItem(slot,stack);
            if(action!=null)actions.put(slot,action);
        }
    }

    PartnerMenu(Partners partners){
        this.partners=partners;
        this.cards=partners.cards;
        var command=Objects.requireNonNull(partners.plugin.getCommand("partner"));
        command.setExecutor(this);command.setTabCompleter(this);
        Bukkit.getPluginManager().registerEvents(this,partners.plugin);
    }

    private void show(Partners.Seat s) throws SQLException {
        if(s.profile!=null){cards.show(s,"travel");return;}
        classic(s);
    }
    private void classic(Partners.Seat s) throws SQLException {
        s.window=null;
        var p=s.owner;
        var q=s.profile;
        long generation=partners.generation(p,s.body);
        var ui=new Page(s,generation);
        boolean active=q!=null&&q.enabled();
        if(q==null){
            ui.add(13,Material.LANTERN,"邀请一位伙伴","与你同行并留意危险|只有你在线时才出现|照护和语音要另外同意","on");
        }else{
            var stats=partners.growth.profile(q.actor());
            var job=q.persona();
            ui.add(4,Material.WRITABLE_BOOK,s.name()+" · "+job.job,job.story+"|同行 "+q.days()+" 天  照护 "+q.care()+
                " 次|"+(generation>0?"已在身边 · 身体代次 "+generation:active?"正在寻找落脚处":"已暂停随行")+
                "|改名可用 /partner name 名字","status");
            ui.add(10,active?Material.RED_BED:Material.LANTERN,active?"暂停随行":"恢复随行",
                active?"身体收回，语音与照护授权同时停止":"保留原来的名字、技能和经历",active?"off":"on");
            if(active)ui.add(11,Material.COMPASS,"召回伙伴","只在附近有安全落脚点时接回","recall");
            if(generation>0&&stats!=null){
                ui.add(12,Material.MAP,"问路","看看眼前有哪些居民","ask direction");
                ui.add(13,Material.APPLE,"周围安全吗","留意危险与视野内的敌人","ask safety");
                ui.add(14,Material.BOOK,"听听我的故事",job.job+" · 聊聊来历","ask work");
                ui.add(15,Material.GLASS_BOTTLE,stats.learned()?"照护已学会":"向药师拜师",
                    stats.learned()?"法力 "+stats.mana()+" / 20   成长 "+stats.xp():"与登记药师相距三格内，互相能看见","study");
                ui.add(16,Material.GOLDEN_CARROT,partners.authorized(s)?"撤销照护":"同意本次照护",
                    "重伤时才治疗，每次消耗 8 法力|换身体、下线或跨世界后重新确认",partners.authorized(s)?"deny":"allow");
                ui.add(22,Material.NAME_TAG,"记得我吗","查看一起走过的日子","ask memory");
            }
            if(active){
                ui.add(18,Material.OAK_FENCE,"在这里等","最多十分钟，换世界就结束","wait");
                ui.add(19,Material.LEAD,"跟我走","停止工作，恢复随行","follow");
                ui.add(20,Material.WHEAT,"照料菜畦","在自己的菜畦收获并补种|最多五分钟或三十二株，收成到伙伴行囊","farm");
            }
            if(Bukkit.getPluginManager().isPluginEnabled("QidengCommons"))
                ui.add(23,Material.PAPER,"伙伴通信","加为好友、聊天、约好一起出发|只与你自己的伙伴联系","letters");
            for(var type:Persona.values()){
                ui.add(27+type.ordinal(),type==job?Material.GLOW_INK_SAC:Material.INK_SAC,
                    (type==job?"已选 · ":"")+type.name+" · "+type.job,type.story+"|切换性格与本机配音，保留手动昵称和技能","role "+(type.ordinal()+1));
            }
        }
        ui.add(34,Material.NOTE_BLOCK,"收听设置","连接 Simple Voice Chat 后|输入 /qdvoice on 同意收听|声音只发给你，退出后重选",null);
        ui.add(35,Material.OAK_DOOR,"合上手册","不改变当前设置","close");
        p.openInventory(ui.getInventory());
    }

    @EventHandler(priority=EventPriority.HIGHEST,ignoreCancelled=true)
    public void click(InventoryClickEvent e){
        if(!(e.getView().getTopInventory().getHolder() instanceof Page page))return;
        e.setCancelled(true);
        if(!(e.getWhoClicked() instanceof Player p)||page.owner!=p||!page.viewer.equals(p.getUniqueId())||
                !Partners.eligible(p)||e.getClickedInventory()!=page.inventory||
                (e.getClick()!=ClickType.LEFT&&e.getClick()!=ClickType.RIGHT))return;
        String command=page.actions.get(e.getRawSlot());
        if(command==null)return;
        Bukkit.getScheduler().runTask(partners.plugin,()->{
            if(!Partners.eligible(p)||p.getOpenInventory().getTopInventory()!=page.inventory)return;
            try {
                var s=partners.player(p);
                if(s==null||page.generation!=partners.generation(p,s.body)||
                        !page.actor.equals(s.profile==null?"":s.profile.actor())){
                    p.closeInventory();p.sendMessage("同行状态已变化，请重新打开伙伴手册。");return;
                }
                if(command.equals("close")){p.closeInventory();return;}
                if(command.equals("letters")){
                    p.closeInventory(); p.performCommand("qidengcommons:menu connect buddy"); return;
                }
                apply(s,command.split(" "));
                if(p.getOpenInventory().getTopInventory()==page.inventory)classic(s);
            }catch(Exception failure){problem(p,failure);}
        });
    }
    @EventHandler public void drag(InventoryDragEvent e){
        if(e.getView().getTopInventory().getHolder() instanceof Page)e.setCancelled(true);
    }
    @EventHandler(priority=EventPriority.HIGH,ignoreCancelled=true)
    public void touch(PlayerInteractEntityEvent e){
        var s=partners.bound(e.getRightClicked().getUniqueId());
        if(s==null)return;
        e.setCancelled(true);
        if(e.getHand()!=EquipmentSlot.HAND||s.owner!=e.getPlayer()||
                partners.generation(s.owner,s.body)<1||!Scene.visible(s.owner,s.body,4))return;
        if(s.owner.getOpenInventory().getTopInventory().getHolder() instanceof Page)return;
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
        if(a.length==0 || a.length==1 && a[0].equals("travel")){show(s);return;}
        if(a.length==1 && a[0].equals("classic")){classic(s);return;}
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
                partners.customize(s,Integer.parseInt(a[1])-1,s.profile.alias());return;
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
