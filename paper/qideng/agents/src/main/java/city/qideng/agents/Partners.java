package city.qideng.agents;

import city.qideng.growth.GrowthService;
import city.qideng.residents.Residents;
import city.qideng.session.Session;
import java.sql.SQLException;
import java.util.*;
import java.util.concurrent.TimeUnit;
import java.util.logging.Level;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.NamedTextColor;
import org.bukkit.*;
import org.bukkit.entity.*;
import org.bukkit.event.*;
import org.bukkit.event.entity.*;
import org.bukkit.event.player.*;
import org.bukkit.event.vehicle.VehicleEnterEvent;

import static city.qideng.agents.PartnerPolicy.*;

/** Session-owned leases. No shared inventory, fake player, permanent chunk ticket or other role adoption. */
final class Partners implements Listener,AutoCloseable {
    final Agents plugin;
    final CompanionBook book;
    final GrowthService growth;
    final Residents residents;
    final AgentChannel channel;
    final PartnerVoice voice;
    final CompanionStyles styles;
    final ModelRoles models;
    final PartnerRequests requests;
    final Counsel counsel;
    final boolean enabled, welcome;
    final CompanionDuty duty;
    final SatchelLedger stores;
    final Luggage luggage;
    final Cookbook craft;
    final WorkshopOrder workshop;
    final HomeBin bins;
    final Ward guard;
    final PartnerCard cards;
    private boolean closed;
    private final Map<UUID,Seat> onboard=new HashMap<>();
    private final Map<UUID,Seat> live=new HashMap<>();
    private final Map<UUID,Seat> held=new HashMap<>();
    private long nextReport=0;

    static final class Seat {
        final Player owner;
        final Reminders reminders=new Reminders();
        CompanionBook.Profile profile;
        CompanionStyles.Style style;
        ModelRoles.Lines lines=ModelRoles.Lines.EMPTY;
        ModelRoles.Setting link;
        CharacterSheet character=CharacterSheet.DEFAULT;
        String interests="";
        Counsel.Advice advice;
        long exchange,panels;
        String sample;
        CompanionStyles.Fitting fitting;
        long sampleTime;
        SatchelLedger.Account stock;
        HomeBin.Key bin;
        HomeBin.Delivery delivery;
        GrowthService.Lease lease;
        Villager body;
        boolean disclosed, gift, ward;
        CompanionBook.Journal notes=CompanionBook.Journal.EMPTY;
        final CompanionDuty.Task task=new CompanionDuty.Task();
        long revision,nextCraft;
        UUID window;
        long lastCheck, staleSince, nextBuild, nextQuestion, nextSpeech, nextHint, nextCare;
        int batches;
        String name(){return link==null?profile.display(owner.getName()):link.name(this);}
        String alias(){return link==null?profile.alias():link.alias();}
        Persona visual(){return link!=null?link.visual():style==null?profile.persona():Persona.values()[style.outfit()];}
        Seat(Player p,CompanionBook.Profile profile){this.owner=p;this.profile=profile;}
    }
    Partners(Agents plugin, Residents residents,GrowthService growth,AgentChannel channel) throws SQLException {
        this.plugin=plugin;this.growth=growth;this.residents=residents;this.channel=channel;
        this.enabled=plugin.getConfig().getBoolean("partners",true);
        welcome=plugin.getConfig().getBoolean("welcome-partner",true);
        book=new CompanionBook(plugin.getDataFolder().toPath().resolve("partners.sqlite"));
        styles=new CompanionStyles(this);
        models=new ModelRoles(this);
        requests=new PartnerRequests(this);
        counsel=new Counsel(this);
        voice=PartnerVoice.attach(plugin,this);
        stores=book.storage(plugin);
        duty=new CompanionDuty(this);
        luggage=new Luggage(this);
        cards=new PartnerCard(this);
        craft=new Cookbook(this);
        workshop=new WorkshopOrder(this);
        bins=new HomeBin(this);
        guard=new Ward(this);
        if(Boolean.getBoolean("qideng.lab"))Bukkit.getScheduler().runTaskLater(plugin,()->craft.check(Bukkit.getWorlds().getFirst()),10);
        Bukkit.getPluginManager().registerEvents(this,plugin);
        Bukkit.getScheduler().runTaskTimer(plugin,this::tick,10,10);
    }

    static boolean usable(Player p) {
        return p!=null&&Bukkit.isPrimaryThread()&&p.isOnline()&&p.isValid()&&p==Bukkit.getPlayer(p.getUniqueId())
            && !p.hasMetadata("NPC")&&Session.ready(p)&&!p.isDead()&&p.getGameMode()!=GameMode.SPECTATOR;
    }
    static boolean eligible(Player p){return usable(p)&&p.hasPermission("qideng.agents.partner");}

    Seat onboardSeat(Player p){
        var s=onboard.get(p.getUniqueId());
        return s!=null&&s.owner==p?s:null;
    }
    Seat player(Player p) throws SQLException {
        if(closed||!enabled||!eligible(p))return null;
        var id=p.getUniqueId();
        Seat s=onboard.get(id);
        if(s!=null&&s.owner!=p){leave(s);s=null;}
        if(s==null){
            var entry=book.meet(id,welcome);
            s=new Seat(p,entry.profile());
            if(s.profile!=null){
                s.notes=book.journal(s.profile.actor());
                s.interests=book.interests(s.profile.actor());
                models.load(s);
                openStore(s);
            }
            s.gift=entry.gift();
            onboard.put(id,s);
            if(s.gift){
                p.sendMessage(Component.text("行旅赠礼  ·  ",NamedTextColor.GOLD)
                    .append(Component.text("我是你的伙伴，擅长"+s.profile.persona().job+"的工作。右键见面，给我取个名字吧！ ",NamedTextColor.AQUA))
                    .append(openCard("认识伙伴")));
            }
        }
        return s;
    }

    private void openStore(Seat s){
        try{s.stock=stores.load(s.owner,s.profile);}
        catch(SQLException | RuntimeException issue){
            s.stock=null;
            plugin.getLogger().severe("Partner storage held for review ("+issue.getClass().getSimpleName()+"). Preserve partners.sqlite and player data.");
            s.owner.sendMessage("伙伴行囊在等核对，没有改动里面的物品。请联系服主。");
        }
    }
    boolean stocked(Seat s){
        return s!=null && s.stock!=null && !s.stock.frozen && s.profile!=null &&
            s.profile.actor().equals(s.stock.actor) && s.owner.getUniqueId().equals(s.stock.owner) &&
            onboardSeat(s.owner)==s && eligible(s.owner) && s.owner.getGameMode()==GameMode.SURVIVAL;
    }
    static Component openCard(String title) {
        return Component.text("〔"+title+"〕",NamedTextColor.YELLOW)
            .clickEvent(net.kyori.adventure.text.event.ClickEvent.runCommand("/qidengagents:partner travel"));
    }
    void note(Seat s,CompanionBook.Mark event) throws SQLException {
        if((event==CompanionBook.Mark.HOME&&s.notes.home()!=0)||(event==CompanionBook.Mark.ANSWER&&s.notes.answer()!=0))return;
        s.notes=book.mark(s.profile.actor(),event);
    }
    private static boolean physical(Seat s){
        return s.body!=null&&s.body.isValid()&&!s.body.isDead()&&!s.body.isPersistent()&&
            s.body.getScoreboardTags().contains(PartnerBody.TAG)&&Bukkit.getEntity(s.body.getUniqueId())==s.body&&
            s.lease!=null&&s.body.getUniqueId().equals(s.lease.body())&&s.lease.actor().equals(s.profile.actor());
    }
    /** Called on each voice enqueue and subsequent packet gate. No IO or entity lookup by name. */
    long generation(Player p,LivingEntity body){
        if(closed||body==null||!eligible(p))return -1;
        var s=live.get(p.getUniqueId());
        if(s==null||s!=onboard.get(p.getUniqueId())||s.owner!=p||!s.profile.enabled()||s.body!=body||
           held.get(body.getUniqueId())!=s||!physical(s)||p.getWorld()!=body.getWorld()||
           !p.canSee(body)||System.nanoTime()-s.lastCheck>TimeUnit.SECONDS.toNanos(2))return -1;
        return s.lease.generation();
    }

    Map<String,Object> view(Player p) {
        Seat s=onboard.get(p.getUniqueId());
        if(s==null||s.owner!=p||s.profile==null||!eligible(p))return Map.of();
        if(!s.profile.enabled())return Map.of("state","paused","actorId",s.profile.actor());
        long gen=generation(p,s.body);
        if(gen<=0||!Scene.visible(p,s.body,12))return Map.of("state","not_in_sight","actorId",s.profile.actor());
        return Map.of("state","present","actorId",s.profile.actor(),"bodyUuid",s.body.getUniqueId(),
            "generation",gen,"name",s.name(),"position",Scene.xyz(s.body.getLocation()),
            "role",s.profile.persona().job,"careConsent",authorized(s));
    }
    boolean authorized(Seat s){
        if(s.lease==null||s.profile==null)return false;
        var permit=growth.authorization(s.profile.actor(),s.owner.getUniqueId());
        return permit!=null&&permit.lease().equals(s.lease);
    }

    private void detach(Seat s){
        duty.reset(s);
        luggage.leave(s);
        s.bin=null;s.ward=false;s.sample=null;
        live.remove(s.owner.getUniqueId(),s);
        Villager body=s.body;
        s.body=null;s.lease=null;s.lastCheck=0;s.staleSince=0;
        if(body==null)return;
        held.remove(body.getUniqueId(),s);
        try{growth.revoke(s.profile.actor(),s.owner.getUniqueId());}
        finally{PartnerBody.retire(body);}
    }
    private void leave(Seat s){
        onboard.remove(s.owner.getUniqueId(),s);
        detach(s);
    }

    boolean arrive(Seat s,boolean recall) throws SQLException {
        if(!eligible(s.owner)||s.profile==null||!s.profile.enabled()||onboard.get(s.owner.getUniqueId())!=s)return false;
        if(physical(s)&&s.body.getWorld()==s.owner.getWorld()&&s.body.getLocation().distanceSquared(s.owner.getLocation())<=16
                &&s.owner.hasLineOfSight(s.body))return true;
        long now=System.currentTimeMillis();
        if(now<s.nextBuild)return false;
        s.nextBuild=now+3000;
        var spot=PartnerBody.safeSpot(s.owner);
        if(spot==null)return false;
        detach(s);
        var body=PartnerBody.create(spot,s.profile,s.name());
        if(body==null)return false;
        try{
            var lease=growth.bind(s.profile.actor(),body);
            if(lease.generation()<1||!lease.body().equals(body.getUniqueId())||!eligible(s.owner)
                ||s.owner.getWorld()!=body.getWorld()||onboard.get(s.owner.getUniqueId())!=s)return false;
            s.body=body;s.lease=lease;s.lastCheck=System.nanoTime();
            live.put(s.owner.getUniqueId(),s);
            held.put(body.getUniqueId(),s);
            s.owner.showEntity(plugin,body);
            luggage.dress(s);
            if(!s.disclosed||recall){
                if(!s.gift||recall)s.owner.sendMessage(Component.text("伙伴 "+s.name()+" 已抵达，右键查看伙伴手册。",NamedTextColor.AQUA)
                    .append(openCard("同行手册")));
                else s.owner.sendMessage(Component.text("伙伴 "+s.name()+" 已抵达，右键查看伙伴手册。",NamedTextColor.GRAY)
                    .append(Component.text("〔先休息〕",NamedTextColor.AQUA)
                        .clickEvent(net.kyori.adventure.text.event.ClickEvent.runCommand("/qidengagents:partner off"))));
                s.gift=false;
                s.disclosed=true;
            }
            return true;
        } finally { if(s.body!=body)PartnerBody.retire(body); }
    }

    void active(Seat s,boolean value) throws SQLException {
        if(value&&s.profile!=null&&s.profile.enabled()){recall(s);return;}
        s.profile=book.setActive(s.owner.getUniqueId(),value);
        s.revision++;
        if(value&&s.style==null)models.load(s);
        if(value&&s.stock==null)openStore(s);
        if(!value){detach(s);s.owner.sendMessage("已暂停伙伴随行与照护。");return;}
        s.nextBuild=0;
        if(!arrive(s,true))s.owner.sendMessage("已登记伙伴。请到脚下有实地的开阔处，我会再试。");
    }
    void recall(Seat s) throws SQLException {
        duty.follow(s);
        if(generation(s.owner,s.body)>0&&Scene.visible(s.owner,s.body,4)){
            s.owner.sendMessage("伙伴 "+s.name()+" 就在身边。");return;
        }
        if(!arrive(s,true))s.owner.sendMessage("附近暂时没有安全空位，过几秒再试。");
    }
    void customize(Seat s,int role,String alias) throws SQLException {
        if(s.profile==null)return;
        if(!alias.isEmpty()&&(!validName(alias)||conflict(s.owner,alias))){
            s.owner.sendMessage("请选 2 至 6 个汉字，避免系统称谓和附近居民的名字。");return;
        }
        if((role!=s.profile.role()||!alias.equals(s.alias()))&&physical(s)){
            // Already queued audio is bound to the old voice and the old body lease.
            boolean requiredConsent=authorized(s);
            detach(s);
            s.nextBuild=0;
            if(requiredConsent)s.owner.sendMessage("伙伴换了身份，请重新确认是否允许照护。");
        }
        if(s.link!=null&&!alias.equals(s.alias()))models.edit(s,s.link.edit(alias,s.character,s.style.voice()));
        s.profile=book.identity(s.owner.getUniqueId(),role,s.link==null?alias:s.profile.alias());
        models.load(s);
        s.revision++;
        if(physical(s))PartnerBody.name(s.body,s.profile,s.name());
        else if(s.profile.enabled())arrive(s,false);
        s.owner.sendMessage("伙伴手册已更新。"+s.name()+" · "+s.profile.persona().job);
    }
    void refit(Seat s) throws SQLException {
        boolean active=s.profile.enabled();
        if(active&&(s.ward||authorized(s)||s.bin!=null||s.task.mode!=CompanionDuty.Mode.FOLLOW))
            s.owner.sendMessage("换装后工作已结束，照护、守护和家用箱需要重新确认。");
        detach(s);s.revision++;s.nextBuild=0;
        if(active)arrive(s,false);
    }
    boolean conflict(Player p,String alias){
        for(var e:p.getNearbyEntities(8,8,8))
            if(e instanceof Villager&&alias.equals(residents.residentName(e.getUniqueId())))return true;
        return false;
    }
    private void tick(){
        if(closed||!enabled)return;
        for(Seat s:List.copyOf(onboard.values()))if(!eligible(s.owner))leave(s);
        long now=System.currentTimeMillis();
        for(Player p:Bukkit.getOnlinePlayers()){
            try{
                var s=player(p);
                if(s==null||s.profile==null||!s.profile.enabled())continue;
                if(!physical(s)||s.body.getWorld()!=p.getWorld()){
                    detach(s);
                    if(!arrive(s,false))continue;
                }
                s.lastCheck=System.nanoTime();
                if((s.batches++&1)==0)pulse(s,now);
            }catch(Exception failure){fault(p,failure);}
        }
    }
    void fault(Player p,Exception failure) {
        var s=onboard.get(p.getUniqueId());
        if(s!=null){
            s.nextBuild=System.currentTimeMillis()+15000;
            detach(s);
        }
        long now=System.currentTimeMillis();
        if(now>=nextReport){
            nextReport=now+30000;
            plugin.getLogger().log(Level.WARNING,"Partner update suspended",failure);
        }
    }

    private void pulse(Seat s,long now) throws SQLException {
        var p=s.owner;var body=s.body;
        double distance2=p.getLocation().distanceSquared(body.getLocation());
        boolean busy=duty.pulse(s,now,distance2);
        if(!busy&&(distance2>18*18||s.staleSince!=0&&now-s.staleSince>6000)){
            if(arrive(s,false))s.staleSince=0;
            return;
        }
        if(body.isSleeping())body.wakeup();
        if(busy){s.staleSince=0;}
        else if(distance2>4.5*4.5){
            if(s.staleSince==0)s.staleSince=now;
            if(Scene.withinLoaded(body.getLocation(),p.getLocation())){
                CompanionDuty.walk(body);
                body.getPathfinder().moveTo(p,1.06);
            }
        }else{
            s.staleSince=0;
            if(distance2<=2.75*2.75||!body.getPathfinder().hasPath()){
                CompanionDuty.still(body);
                if(body.hasLineOfSight(p))body.lookAt(p);
            }
        }
        if(!Scene.visible(p,body,8)||!body.hasLineOfSight(p))return;
        if(!authorized(s)&&now<s.nextHint)return;
        var learned=growth.profile(s.profile.actor());
        if(learned==null||!s.lease.equals(learned.lease())){
            // No automatic claim after an external handoff.
            active(s,false);
            return;
        }
        if(now>=s.nextCare&&p.getHealth()<=p.getAttribute(org.bukkit.attribute.Attribute.MAX_HEALTH).getValue()*.6
                &&learned.learned()&&authorized(s)&&learned.mana()>=8&&learned.readyAt()<=now) {
            s.nextCare=now+3000;
            var granted=growth.authorization(s.profile.actor(),p.getUniqueId());
            String result=growth.care(granted,UUID.randomUUID().toString());
            if("APPLIED".equals(result)){
                s.profile=book.remember(p.getUniqueId(),false);
                say(s,"照护生效了，先缓一缓，再决定下一步。","care",false);
                s.nextHint=now+8000;return;
            }
            if(Set.of("CANCELLED","RECONCILE","BUSY","STALE").contains(result)){
                growth.revoke(s.profile.actor(),p.getUniqueId());
                p.sendMessage("这次照护未获确认，已暂停。先查看身体状态。");return;
            }
        }
        if(now<s.nextHint||now<s.nextSpeech)return;
        s.nextHint=now+4000;
        var facts=sense(s,learned);
        long night=p.getWorld().getFullTime()/24000;
        var need=s.reminders.choose(facts,now,night);
        if(need!=Need.QUIET&&say(s,warning(need,facts),need.name().toLowerCase(Locale.ROOT),false))
            s.reminders.accepted(need,now,night);
    }

    Villager teacher(Seat s){
        if(generation(s.owner,s.body)<1)return null;
        return s.body.getNearbyEntities(3,3,3).stream().filter(Villager.class::isInstance).map(Villager.class::cast)
            .filter(v->v!=s.body&&v.getProfession()==Villager.Profession.CLERIC&&!v.isSleeping()&&!v.isTrading()
                &&v.getLocation().distanceSquared(s.body.getLocation())<=9&&Scene.visible(s.owner,v,6)
                &&s.body.hasLineOfSight(v)&&!held.containsKey(v.getUniqueId())&&residents.characterId(v.getUniqueId())!=null)
            .min(Comparator.comparingDouble(v->v.getLocation().distanceSquared(s.body.getLocation()))).orElse(null);
    }
    void study(Seat s) throws SQLException {
        var teacher=teacher(s);
        if(teacher==null){s.owner.sendMessage("请和伙伴一起靠近登记药师，三格以内、能互相看见再拜师。");return;}
        String result=growth.study(s.lease,UUID.randomUUID().toString(),teacher);
        if("LEARNED".equals(result)){
            s.profile=book.remember(s.owner.getUniqueId(),true);
            say(s,"我学会照护了。你同意后，我才能在你受重伤时帮忙。","study",false);
        }else s.owner.sendMessage("ALREADY_LEARNED".equals(result)?"伙伴已经学会照护。":"现在不方便拜师，等药师有空再来。");
    }
    void care(Seat s,boolean enabled) throws SQLException {
        if(!enabled){growth.revoke(s.profile.actor(),s.owner.getUniqueId());s.owner.sendMessage("照护已关闭。");return;}
        if(generation(s.owner,s.body)<1||!growth.profile(s.profile.actor()).learned()){
            s.owner.sendMessage("请先在药师身边学习照护。");return;
        }
        if(growth.consent(s.lease,s.owner)==null)s.owner.sendMessage("请先靠近伙伴，确保彼此能看见。");
        else s.owner.sendMessage("已同意本次随行照护。生命不高于六成时可治疗，每次消耗 8 点法力。");
    }

    Sight sense(Seat s,GrowthService.Profile g){
        var p=s.owner;
        int armor=0;
        for(var item:p.getInventory().getArmorContents())if(item!=null&&!item.isEmpty())armor++;
        int threats=0;
        double distance=Double.MAX_VALUE;
        String closest="";
        for(var e:p.getNearbyEntities(10,7,10)){
            if(!(e instanceof Enemy mob)||!Scene.visible(p,mob,10)||!s.body.hasLineOfSight(mob))continue;
            threats++;
            double d2=mob.getLocation().distanceSquared(p.getLocation());
            if(d2<distance){distance=d2;closest=PartnerBody.relative(p,mob);}
        }
        boolean food=Arrays.stream(p.getInventory().getStorageContents()).anyMatch(i->i!=null&&i.getType().isEdible());
        return new Sight(p.getHealth(),p.getAttribute(org.bukkit.attribute.Attribute.MAX_HEALTH).getValue(),
                p.getFoodLevel(),p.getFireTicks()>0,!p.getWorld().isDayTime(),armor,threats,closest,food,
                g.learned(),authorized(s),g.mana(),teacher(s)!=null,s.profile.care(),s.profile.days());
    }

    String nearby(Player p){
        var v=p.getNearbyEntities(12,8,12).stream().filter(Villager.class::isInstance).map(Villager.class::cast)
            .filter(x->Scene.visible(p,x,12)&&residents.residentName(x.getUniqueId())!=null)
            .min(Comparator.comparingDouble(x->x.getLocation().distanceSquared(p.getLocation()))).orElse(null);
        return v==null?"我没看见附近有登记居民。到开阔处再看一眼吧。":
            "我瞧见"+residents.residentName(v.getUniqueId())+"了，在"+PartnerBody.relative(p,v)+"。";
    }

    boolean answer(Seat s,Intent intent) throws SQLException {
        return answer(s,intent,null);
    }
    boolean answer(Seat s,Intent intent,String operationId) throws SQLException {
        if(generation(s.owner,s.body)<1||!Scene.visible(s.owner,s.body,8)||!s.body.hasLineOfSight(s.owner))return false;
        long now=System.currentTimeMillis();
        if(now<s.nextQuestion)return false;
        var g=growth.profile(s.profile.actor());
        if(!s.lease.equals(g.lease()))return false;
        Sight scene=sense(s,g);
        String text=line(s.profile.persona(),intent,scene,s.profile.days()>1||s.profile.care()>0,
                         intent==Intent.DIRECTION?nearby(s.owner):"");
        text=models.reply(s,intent,text);
        if(intent==Intent.MEMORY&&s.notes.harvests()>0)text+="在你家，我收过"+s.notes.harvests()+"株庄稼。";
        boolean sent=say(s,text,intent.name().toLowerCase(Locale.ROOT),true,operationId);
        if(sent)note(s,CompanionBook.Mark.ANSWER);
        return sent;
    }

    boolean say(Seat s,String line,String intent,boolean direct){
        return say(s,line,intent,direct,null);
    }
    private boolean say(Seat s,String line,String intent,boolean direct,String operationId){
        long gen=generation(s.owner,s.body);
        if(gen<1||line.isBlank()||line.length()>96||!Scene.visible(s.owner,s.body,8)||!s.body.hasLineOfSight(s.owner))return false;
        var now=System.currentTimeMillis();
        s.body.lookAt(s.owner);
        s.owner.sendMessage(Component.text("〔伙伴〕"+s.name()+"  ",NamedTextColor.AQUA).append(Component.text(line,NamedTextColor.WHITE)));
        s.exchange++;
        s.nextSpeech=now+6000;
        if(direct){s.nextQuestion=now+1600;s.reminders.afterConversation(now);}
        boolean queued=false;
        try { queued=voice.offer(s.owner,s.body,gen,s.style.voice(),line); }
        catch(RuntimeException | LinkageError problem) { plugin.getLogger().fine("Voice declined. Text delivered."); }
        channel.reply(s.owner,s.body,s.profile.actor(),gen,line,intent,queued,operationId);
        return true;
    }

    @EventHandler(priority=EventPriority.MONITOR) public void pack(PlayerResourcePackStatusEvent e){
        var s=onboardSeat(e.getPlayer());
        if(s!=null && s.body!=null)luggage.dress(s);
    }
    @EventHandler public void quit(PlayerQuitEvent e){
        var s=onboard.get(e.getPlayer().getUniqueId());
        if(s!=null&&s.owner==e.getPlayer())leave(s);
    }
    @EventHandler public void died(PlayerDeathEvent e){
        var s=onboard.get(e.getEntity().getUniqueId());
        if(s!=null&&s.owner==e.getEntity())leave(s);
    }
    @EventHandler public void crossWorld(PlayerChangedWorldEvent e){
        var s=onboard.get(e.getPlayer().getUniqueId());
        if(s!=null&&s.owner==e.getPlayer()){detach(s);s.nextBuild=0;}
    }
    @EventHandler public void removed(EntityRemoveEvent e){
        Seat s=held.get(e.getEntity().getUniqueId());
        if(s!=null&&s.body==e.getEntity()){
            held.remove(e.getEntity().getUniqueId(),s);
            s.body=null;
            detach(s);
            growth.revoke(s.profile.actor(),s.owner.getUniqueId());
        }
    }
    @EventHandler public void blockItems(EntityPickupItemEvent e){if(held.containsKey(e.getEntity().getUniqueId()))e.setCancelled(true);}
    @EventHandler public void blockFarm(EntityChangeBlockEvent e){var s=held.get(e.getEntity().getUniqueId());if(s!=null && s.task.changing!=e)e.setCancelled(true);}
    @EventHandler public void transform(EntityTransformEvent e){if(held.containsKey(e.getEntity().getUniqueId()))e.setCancelled(true);}
    @EventHandler public void vehicle(VehicleEnterEvent e){if(held.containsKey(e.getEntered().getUniqueId()))e.setCancelled(true);}
    @EventHandler public void noLeash(PlayerLeashEntityEvent e){if(held.containsKey(e.getEntity().getUniqueId()))e.setCancelled(true);}
    @EventHandler public void damage(EntityDamageEvent e){if(held.containsKey(e.getEntity().getUniqueId()))e.setCancelled(true);}
    @EventHandler public void target(EntityTargetLivingEntityEvent e){
        if(e.getTarget()!=null&&held.containsKey(e.getTarget().getUniqueId()))e.setCancelled(true);
    }
    Seat bound(UUID body){return held.get(body);}
    @Override public void close() throws SQLException {
        closed=true;
        for(var s:List.copyOf(onboard.values()))leave(s);
        book.close();
    }
}
