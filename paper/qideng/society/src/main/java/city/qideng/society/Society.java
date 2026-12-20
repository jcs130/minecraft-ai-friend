package city.qideng.society;

import city.qideng.frontier.Frontier;
import city.qideng.residents.Residents;
import city.qideng.residents.ResidentSpeechEvent;
import city.qideng.session.Session;
import city.qideng.voice.*;
import city.qideng.workshop.Workshop;
import com.destroystokyo.paper.event.entity.EntityAddToWorldEvent;
import com.destroystokyo.paper.event.entity.EntityRemoveFromWorldEvent;
import io.papermc.paper.event.player.PlayerTrackEntityEvent;
import java.util.*;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.event.ClickEvent;
import net.kyori.adventure.text.format.NamedTextColor;
import org.bukkit.*;
import org.bukkit.command.*;
import org.bukkit.entity.*;
import org.bukkit.event.*;
import org.bukkit.event.player.*;
import org.bukkit.inventory.EquipmentSlot;
import org.bukkit.plugin.ServicePriority;
import org.bukkit.plugin.java.JavaPlugin;
import static city.qideng.society.Cast.Person;

/** Authoritative identities and player/observer boundary. No duplicate NPCs or world scans. */
public final class Society extends JavaPlugin implements Listener,FolkConversation {
    record Actor(Person person,UUID uuid,long generation,long nativeGeneration) {
        String id() { return person.id(); }
        String peer() { return "a:"+id(); }
        String name() { return person.name(); }
        Villager body() { return Bukkit.getEntity(uuid) instanceof Villager v && v.isValid() && !v.isDead()?v:null; }
    }
    final Map<String,Actor> actors=new LinkedHashMap<>();
    final Map<UUID,Actor> bodies=new HashMap<>();
    private long serial=System.currentTimeMillis();
    Cast cast;
    Residents residents;
    Workshop yard;
    Frontier frontier;
    QidengVoice voice;
    Diary diary;
    Faces faces;
    Brain brain;
    Life life;
    Almanac book;
    Stories stories;
    IslandBook island;

    GuildDoor guild() {
        var registration=Bukkit.getServicesManager().getRegistration(GuildDoor.class);
        return registration!=null && registration.getPlugin().isEnabled()
            && registration.getPlugin().getName().equals("QidengGuild")?registration.getProvider():null;
    }
    public List<GuildDoor.Resident> guildResidents() {
        if(!Bukkit.isPrimaryThread() || !isEnabled()) return List.of();
        return cast.directory.values().stream().filter(x->!x.distant() && !x.clerk()).map(x->
            new GuildDoor.Resident(x.id(),x.name(),x.job(),x.district(),life.director.goal(x),x.friend(),book.locate(x))).toList();
    }
    public GuildDoor.Presence present(Player p,String id) {
        if(!Bukkit.isPrimaryThread() || !ready(p)) return null;
        var x=cast.directory.get(id);
        LivingEntity v=stories.seen(p,x);
        if(v==null || !v.isTrackedBy(p)) return null;
        long n=x.island()?0:generation(p,v);
        return n<0?null:new GuildDoor.Presence(id,v.getUniqueId(),n);
    }
    public GuildDoor.Memory remembered(Player p,String id) {
        if(!Bukkit.isPrimaryThread() || !ready(p)) return null;
        for(var c:Chapter.ALL) if(c.lead().equals(id)) {
            int n=stories.state(p,c);
            if(n>=5) return new GuildDoor.Memory(n-4,c.title(),c.choice(n).memory());
        }
        return null;
    }
    public boolean guildArt(Player p) {
        return Bukkit.isPrimaryThread() && ready(p) && faces!=null && faces.loaded(p);
    }
    public void guildLine(Player p,String id,String line) {
        var proof=present(p,id);
        if(proof==null || line==null || line.isBlank() || line.length()>96 || line.chars().anyMatch(Character::isISOControl)) return;
        var who=cast.directory.get(id);
        p.sendMessage(Component.text(who.name()+"　",NamedTextColor.GOLD).append(Component.text(line,NamedTextColor.WHITE)));
        if(who.island()) island.narrate(p,who,line);
        else voice.replyFolk(p,actors.get(id).body(),proof.generation(),who.voice(),line);
    }
    public void guildGreeting(Player p,String id,String line) { guildGreeting(p,id,line,Component.empty()); }
    public void guildGreeting(Player p,String id,String line,Component extra) {
        var proof=present(p,id);
        if(proof==null || line==null || line.isBlank() || line.length()>96 || line.chars().anyMatch(Character::isISOControl)) return;
        Actor a=actors.get(id);
        if(a==null || !a.person().clerk() || !visible(p,a.body(),4)) return;
        life.said(p,a,line);
        voice.greet(p,a.body(),a.generation());
        p.sendMessage(Component.text(a.name()+"　",NamedTextColor.GOLD).append(Component.text(line,NamedTextColor.WHITE)).append(extra));
        heard(p,a);
        voice.replyFolk(p,a.body(),a.generation(),a.person().voice(),line);
    }
    public void guildStory(Player p,String id) {
        if(!Bukkit.isPrimaryThread() || !ready(p)) return;
        for(var c:Chapter.ALL) if(c.lead().equals(id)) { stories.open(p,c); return; }
    }
    public boolean registerClerk(Villager v,String id) {
        if(!Bukkit.isPrimaryThread() || !isEnabled() || !id.matches("alia|qiyue")) return false;
        var gate=guild();
        if(gate==null || !gate.assigned(id,v)) return false;
        var role=cast.directory.get(id);
        if(role==null || !role.clerk()) return false;
        var old=actors.get(id);
        if(old!=null) return old.body()==v;
        v.setSilent(true);
        var a=new Actor(role,v.getUniqueId(),++serial,0);
        actors.put(id,a);
        bodies.put(v.getUniqueId(),a);
        if(faces!=null) faces.issue(v,role);
        return true;
    }
    public void clerkDirectory(boolean active) {
        if(!Bukkit.isPrimaryThread() || guild()==null) return;
        if(!active) {
            cast.directory.remove("alia"); cast.directory.remove("qiyue");
            return;
        }
        // Stable, reviewed selectors from the existing 111-voice bank. Neither replaces a lead actor.
        cast.directory.put("alia",new Person("alia","alia","阿莉娅","公会文书","公会西街","清楚又耐心",
            "在前线受过伤，转到公会做文书。她总给第一次来的人留一张空白回执。","等祁岳把昨夜的归队名单捎来",
            "qiyue","seal",0x175a62,0xe3b961,40,"s24_0"));
        cast.directory.put("qiyue",new Person("qiyue","qiyue","祁岳","试炼管理员","公会西街","沉着，先点人再出发",
            "退役前跟过最早的登塔队。他记得有人没领补给就进了第八层。","给阿莉娅留一份完整的归队名单",
            "alia","keep",0x35425c,0xd47c45,41,"s23_1"));
    }

    @Override public void onEnable() {
        try {
            saveDefaultConfig();
            residents=getPlugin(Residents.class);
            frontier=getPlugin(Frontier.class);
            yard=getPlugin(Workshop.class);
            voice=getPlugin(QidengVoice.class);
            cast=new Cast(this);
            if(Bukkit.getPluginManager().isPluginEnabled("QidengSky")) {
                try { island=IslandLife.connect(this); }
                catch(LinkageError incompatible) { getLogger().warning("Island book unavailable, use paired QidengSky"); }
            }
            var config=getConfig();
            var routes=new HashMap<String,String>();
            var models=config.getConfigurationSection("models");
            if(models!=null) for(String key:models.getKeys(false)) {
                if(!cast.directory.containsKey(key)) throw new IllegalArgumentException("role");
                routes.put(key,models.getString(key));
            }
            diary=new Diary(getDataFolder().toPath(),getLogger());
            brain=new Brain(config.getBoolean("local-model",false),routes);
            life=new Life(this,Math.clamp(config.getInt("ambient-seconds",35),15,300));
            if(config.getBoolean("visuals",true) && Bukkit.getUnsafe().getProtocolVersion()==777) {
                faces=new Faces();
                faces.start();
            }
            book=new Almanac(this);
            if(island!=null) island.start();
            stories=new Stories(this);
            if(Bukkit.getPluginManager().isPluginEnabled("QidengCommons")) {
                try { Confidant.start(this); }
                catch(LinkageError old) { getLogger().warning("Local companion dialogue needs paired QidengCommons"); }
                try { ResidentPost.start(this); }
                catch(LinkageError old) { getLogger().warning("Resident letters need QidengCommons 0.3"); }
            }
            if(!residents.socialVisits(this,true)) throw new IllegalStateException("requires town-life");
            Bukkit.getPluginManager().registerEvents(this,this);
            Bukkit.getPluginManager().registerEvents(book,this);
            Bukkit.getPluginManager().registerEvents(new Greetings(this),this);
            if(faces!=null && config.getBoolean("offer-art-on-login",true))
                Bukkit.getScheduler().runTaskTimer(this,book::welcome,40L,20L);
            Bukkit.getPluginManager().registerEvents(new NaturalChat(this),this);
            Bukkit.getServicesManager().register(FolkConversation.class,this,this,ServicePriority.Normal);
            Bukkit.getScheduler().runTaskTimer(this,life::tick,5,5);
            getLogger().info("FOLK ready=true cast="+cast.people.size()+" visuals="+(faces!=null)
                +" voices=local-only overrides="+routes.size()+" "+brain.status()
                +" island="+(cast.directory.size()-cast.people.size())+" directory="+cast.directory.size());
        } catch(Exception | LinkageError err) {
            getLogger().severe("FOLK disabled, check prerequisites, roster and local storage: "+err.getClass().getSimpleName());
            Bukkit.getPluginManager().disablePlugin(this);
        }
    }
    @Override public void onDisable() {
        Bukkit.getServicesManager().unregisterAll(this);
        if(residents!=null) residents.socialVisits(this,false);
        if(stories!=null) stories.marks.close();
        if(brain!=null) brain.close();
        if(faces!=null) faces.close();
        if(diary!=null) diary.close();
        bodies.clear(); actors.clear();
    }
    /**
     * Optional ModernYSM viewer. Return only newly presented bodies, never a world directory.
     * The caller supplies no entity IDs, skin names, positions, or profile data.
     */
    public Map<Integer,String> updateResidentLooks(Player p,boolean show) {
        if(!Bukkit.isPrimaryThread() || !isEnabled() || faces==null || p==null
                || !p.isOnline() || Bukkit.getPlayer(p.getUniqueId())!=p) return Map.of();
        return faces.update(this,p,show && ready(p) && p.hasPermission("qideng.wardrobe.use"),bodies);
    }
    boolean ready(Player p) {
        return p!=null && p.isOnline() && p==Bukkit.getPlayer(p.getUniqueId()) && !p.isDead()
            && p.isValid() && p.getGameMode()!=GameMode.SPECTATOR && !p.hasMetadata("NPC")
            && Session.ready(p) && p.hasPermission("qideng.residents.talk") && p.hasPermission("qideng.society.use");
    }
    @EventHandler public void added(EntityAddToWorldEvent e) {
        if(e.getEntity() instanceof Villager v) bind(v);
    }
    @EventHandler(priority=EventPriority.LOWEST) public void tracking(PlayerTrackEntityEvent e) {
        if(!(e.getEntity() instanceof Villager v))return;
        if(v.getScoreboardTags().contains("qd_private_companion")){
            if(faces!=null){
                Person p=companion(e.getPlayer(),v,true);
                if(p!=null)faces.issue(v,p);
            }
            return;
        }
        bind(v);
    }
    Person companion(Player viewer,Villager body,boolean dress){
        if(body==null||body.isPersistent()||!body.isValid()||body.getWorld()!=viewer.getWorld()||
                !body.getScoreboardTags().contains("qd_private_companion")||!Bukkit.getPluginManager().isPluginEnabled("QidengCommons"))return null;
        try{return CompanionLooks.read(viewer,body,dress);}
        catch(LinkageError incompatible){return null;}
    }
    private Actor bind(Villager v) {
        if(v.getScoreboardTags().contains("qd_private_companion"))return null;
        UUID uuid=v.getUniqueId();
        var current=bodies.get(uuid);
        if(current!=null) return current;
        Person p;
        long nativeGen=0;
        var tags=v.getScoreboardTags();
        if(tags.contains("qd_pier")) {
            p=cast.people.get(yard.job(v));
            if(p==null || !p.dock()) return null;
        } else if(tags.contains("qd_worker")) {
            String home=frontier.registeredHouse(v);
            if(home==null || residents.registerShop(v)==null) return null;
            p=cast.merchant(v,home,residents.residentName(uuid));
            nativeGen=residents.bodyGeneration(uuid);
        } else if(tags.contains("qd_resident")) {
            p=cast.people.get(residents.characterId(uuid));
            if(p==null || !p.walker() || !p.name().equals(residents.residentName(uuid))) return null;
            nativeGen=residents.bodyGeneration(uuid);
        } else return null;
        if(p==null || nativeGen<0 || actors.containsKey(p.id())) return null;
        v.setSilent(true);
        var a=new Actor(p,uuid,++serial,nativeGen);
        actors.put(a.id(),a);
        bodies.put(uuid,a);
        if(faces!=null) faces.issue(v,p);
        return a;
    }
    @EventHandler public void removed(EntityRemoveFromWorldEvent e) {
        if(!(e.getEntity() instanceof Villager v)) return;
        if(faces!=null) faces.retire(v);
        var a=bodies.remove(v.getUniqueId());
        if(a==null) return;
        actors.remove(a.id(),a);
        life.retire(a);
    }
    boolean valid(Actor a) { return valid(a,null); }
    private boolean valid(Actor a,Player tradingListener) {
        if(a==null || actors.get(a.id())!=a) return false;
        var v=a.body();
        if(v==null || !v.isTicking() || v.isSleeping() || v.isInsideVehicle()
                || (v.isTrading() && (tradingListener==null || v.getTrader()!=tradingListener))
                || Boolean.TRUE.equals(v.getMemory(org.bukkit.entity.memory.MemoryKey.IS_PANICKING))) return false;
        if(a.person.clerk()) { var gate=guild(); return gate!=null && gate.assigned(a.id(),v); }
        if(a.person.dock()) return a.id().equals(yard.job(v));
        return a.nativeGeneration==residents.bodyGeneration(a.uuid)
            && (!a.person.shop() || frontier.registeredHouse(v)!=null);
    }
    boolean visible(Player p,Villager v,int meters) {
        return v!=null && p.getWorld()==v.getWorld() && p.getLocation().distanceSquared(v.getLocation())<=meters*meters
            && p.canSee(v) && p.hasLineOfSight(v);
    }
    boolean near(Player p,Actor a) {
        return near(p,a,false);
    }
    private boolean near(Player p,Actor a,boolean playback) {
        return ready(p) && valid(a,playback?p:null) && (!a.person.dock() || p.hasPermission("qideng.workshop.use"))
            && visible(p,a.body(),a.person.shop()?4:a.person.dock()?6:8) && a.body().hasLineOfSight(p);
    }
    Actor target(Player p,boolean looking) {
        if(!ready(p)) return null;
        double best=Double.MAX_VALUE;
        Actor choice=null;
        var eye=p.getEyeLocation();
        for(Actor a:actors.values()) {
            var v=a.body();
            if(v==null || v.getWorld()!=p.getWorld()) continue;
            var delta=v.getEyeLocation().toVector().subtract(eye.toVector());
            double d=delta.lengthSquared();
            if(d>81 || d<.001) continue;
            double dot=delta.normalize().dot(eye.getDirection());
            if(looking && dot<.958) continue;
            double score=looking?(1-dot)*400+d*.03:d;
            if(score<best && near(p,a)) { best=score; choice=a; }
        }
        return choice;
    }
    @Override public boolean askDirections(Player p,String words){
        return Bukkit.isPrimaryThread() && AskDirections.spoken(this,p,words);
    }
    void heard(Player p,Actor a){
        if(!Bukkit.getPluginManager().isPluginEnabled("QidengCommons") || a==null || !near(p,a))return;
        var v=a.body();
        if(v!=null)ResidentPost.answered(p,a.id(),v.getEntityId(),a.generation());
    }
    @Override public LivingEntity focus(Player p) {
        Actor a=target(p,true);
        return a==null?null:a.body();
    }
    @Override public long generation(Player p,LivingEntity v) {
        Actor a=bodies.get(v.getUniqueId());
        return near(p,a) && a.body()==v?a.generation:-1;
    }
    @Override public Collection<FolkConversation.Nearby> nearbySpeakers(Player p) {
        if(!ready(p)) return List.of();
        var result=new ArrayList<FolkConversation.Nearby>();
        var here=p.getLocation();
        for(Actor a:actors.values()) {
            Villager v=a.body();
            if(v!=null && v.getWorld()==here.getWorld() && v.getLocation().distanceSquared(here)<=64 && near(p,a))
                result.add(new FolkConversation.Nearby(a.name(),v,a.generation()));
        }
        return result;
    }
    @Override public Collection<String> speakerNames() {
        Set<String> names=new LinkedHashSet<>();
        for(Person person:cast.directory.values()) names.add(person.name());
        for(Actor a:actors.values()) names.add(a.name());
        return names;
    }
    @Override public long playbackGeneration(Player p,LivingEntity v,String role) {
        Actor a=bodies.get(v.getUniqueId());
        return a!=null && a.body()==v && a.person().voice().equals(role) && near(p,a,true)?a.generation():-1;
    }
    @Override public String voiceFor(Player p,LivingEntity body,long generation) {
        if(generation<=0 || generation(p,body)!=generation) return null;
        return bodies.get(body.getUniqueId()).person().voice();
    }
    @Override public void attending(Player p,LivingEntity v,long generation) {
        if(generation<=0 || generation(p,v)!=generation || !v.isTrackedBy(p)) return;
        Actor a=bodies.get(v.getUniqueId());
        if(a.person().walker()) residents.attend(a.uuid(),a.nativeGeneration(),p);
    }
    @Override public void hear(Player p,LivingEntity v,String words) {
        if(voice.addressed(p,v) && generation(p,v)>0) life.speak(p,bodies.get(v.getUniqueId()),words,true);
    }
    @Override public void withdraw(UUID id) {
        life.cancel(id,true);
        if(island!=null) island.withdraw(id,true);
    }

    private void leave(Player p) {
        life.cancel(p.getUniqueId(),false);
        if(island!=null) island.withdraw(p.getUniqueId(),false);
        stories.marks.leave(p);
        book.leave(p);
    }
    @EventHandler public void quit(PlayerQuitEvent e) { leave(e.getPlayer()); }
    @EventHandler(priority=EventPriority.MONITOR) public void answered(ResidentSpeechEvent e) {
        var v=e.getSpeaker();
        var a=bodies.get(v.getUniqueId());
        if(a!=null && a.person.shop() && a.body()==v && a.nativeGeneration()==e.getGeneration()
                && near(e.getListener(),a)) frontier.acknowledgeVisitor(v,e.getListener());
    }
    @EventHandler public void change(PlayerChangedWorldEvent e) {
        life.cancel(e.getPlayer().getUniqueId(),false);
        if(island!=null) island.withdraw(e.getPlayer().getUniqueId(),false);
        stories.marks.leave(e.getPlayer());
        book.invalidate(e.getPlayer().getUniqueId());
    }
    @EventHandler(priority=EventPriority.MONITOR) public void hint(PlayerInteractAtEntityEvent e) {
        Player p=e.getPlayer();
        if(e.getHand()!=EquipmentSlot.HAND || !p.isSneaking() || !(e.getRightClicked() instanceof Villager v)) return;
        var a=bodies.get(v.getUniqueId());
        if(a==null || a.person.dock() || !near(p,a)) return;
        p.sendMessage(Component.text("「和"+a.name()+"聊聊」",NamedTextColor.AQUA)
            .clickEvent(ClickEvent.runCommand("/folk "+a.id())));
    }

    @Override public boolean onCommand(CommandSender sender,Command command,String label,String[] args) {
        if(sender==Bukkit.getConsoleSender()) {
            String info="FOLK ready=true cast="+cast.people.size()+" bound="+actors.size()+" bonds="+diary.size()
                +" db="+diary.state()+" "+brain.status()+" "+life.status()+" "+(faces==null?"visuals=false":faces.status())
                +(island==null?" island=0":" "+island.status());
            if(args.length==2 && args[0].equals("where")) {
                var a=actors.get(args[1]);
                if(a!=null && a.body()!=null) {
                    var pos=a.body().getLocation();
                    info+=" actor="+a.id()+" eid="+a.body().getEntityId()+" x="+pos.getBlockX()
                        +" y="+pos.getBlockY()+" z="+pos.getBlockZ()+" gen="+a.generation();
                }
            }
            sender.sendMessage(info);
        } else if(sender instanceof Player p && ready(p)) book.command(p,args);
        return true;
    }
    @Override public List<String> onTabComplete(CommandSender s,Command c,String label,String[] args) {
        if(!(s instanceof Player p) || !ready(p) || args.length==0 || args.length>2) return List.of();
        var values=new ArrayList<String>();
        if(args.length==1) values.addAll(List.of("near","list","talk","pack","news","memory","forget"));
        if(args.length==2 && args[0].equals("pack")) return List.of("off");
        if(args.length==1 || Set.of("talk","memory","forget").contains(args[0])) values.addAll(cast.directory.keySet());
        return values.stream().filter(v->v.startsWith(args[args.length-1])).toList();
    }
}
