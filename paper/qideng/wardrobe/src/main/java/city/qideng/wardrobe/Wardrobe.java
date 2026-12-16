package city.qideng.wardrobe;

import city.qideng.session.Session;
import city.qideng.society.Society;
import io.papermc.paper.event.player.PlayerUntrackEntityEvent;
import java.io.IOException;
import java.util.*;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.event.ClickEvent;
import net.kyori.adventure.text.format.NamedTextColor;
import org.bukkit.*;
import org.bukkit.command.*;
import org.bukkit.entity.Player;
import org.bukkit.event.*;
import org.bukkit.event.player.*;
import org.bukkit.persistence.PersistentDataType;
import org.bukkit.plugin.java.JavaPlugin;
import org.bukkit.plugin.messaging.PluginMessageListener;
import static city.qideng.wardrobe.Rack.Look;

/** Paper owns accounts and permissions. Only authenticated observers can opt in to these local looks. */
public final class Wardrobe extends JavaPlugin implements Listener,PluginMessageListener {
    private enum Phase { VERSION, KEY, REQUEST, SENDING, LOADING, READY, STOPPED }
    static final String LOCAL="qideng:closet";
    private record Shown(int entity,UUID world,String key,String texture) {}
    private static final class Viewer {
        final Player player;
        final Wire.Link channel=new Wire.Link();
        final Map<UUID,Shown> seen=new HashMap<>();
        final Deque<byte[]> pending=new ArrayDeque<>();
        Phase phase=Phase.VERSION;
        long deadline,cooldown,notice;
        int bits;
        long invitation;
        boolean localRequested,restore;
        Object trial;
        Rack.Fitting mirror;
        long until,mirrorOpened;
        Viewer(Player p,long now){player=p;deadline=now+400;}
    }
    private final Map<UUID,Viewer> viewers=new LinkedHashMap<>();
    private final Map<UUID,Long> next=new HashMap<>();
    private final Set<UUID> invited=new HashSet<>();
    private final Map<UUID,Long> attempted=new HashMap<>();
    private NamespacedKey enabled,wear,plain,variant;
    private Society society;
    private Rack outfits;
    private final OutfitRoom room=new OutfitRoom(this);
    private int cycles;
    private long uniforms;
    private long versions,answers,catalogs,requests,models,rejected,applied,resets,timeouts;

    @Override public void onEnable(){
        try {
            if(Bukkit.getUnsafe().getProtocolVersion()!=777) throw new IllegalStateException("requires protocol 777");
            enabled=new NamespacedKey(this,"listen");
            wear=new NamespacedKey(this,"wear");
            plain=new NamespacedKey(this,"plain");
            variant=new NamespacedKey(this,"variant");
            society=getPlugin(Society.class);
            Society.class.getMethod("updateResidentLooks",Player.class,boolean.class);
            outfits=new Rack(getDataFolder().toPath());
            if(outfits.skipped!=null) getLogger().warning("Skipped incomplete companion models ("+outfits.skipped+").");
            if(Bukkit.getPluginManager().isPluginEnabled("QidengCommons"))
                Costumes.publish(this);
            var messenger=getServer().getMessenger();
            messenger.registerOutgoingPluginChannel(this,Wire.CHANNEL);
            messenger.registerIncomingPluginChannel(this,Wire.CHANNEL,this);
            messenger.registerOutgoingPluginChannel(this,LOCAL);
            messenger.registerIncomingPluginChannel(this,LOCAL,this);
            getServer().getPluginManager().registerEvents(this,this);
            getServer().getScheduler().runTaskTimer(this,this::tick,10,2);
            getLogger().info("WARDROBE ready=true outfits="+outfits.items.size()+" uploads=false automatic=true");
        } catch(Exception ex) {
            getLogger().severe("Wardrobe startup failed: "+ex.getClass().getSimpleName()+" "+ex.getMessage());
            Bukkit.getPluginManager().disablePlugin(this);
        }
    }
    @Override public void onDisable(){
        for(var view:viewers.values()) finish(view);
        Bukkit.getServicesManager().unregisterAll(this);
        viewers.clear();next.clear();invited.clear();attempted.clear();
        Bukkit.getScheduler().cancelTasks(this);
        HandlerList.unregisterAll((Listener)this);
        getServer().getMessenger().unregisterIncomingPluginChannel(this);
        getServer().getMessenger().unregisterOutgoingPluginChannel(this);
    }
    private static final class Costumes implements city.qideng.commons.Correspondents.PersonalWardrobe {
        final Wardrobe plugin;
        final List<city.qideng.commons.Correspondents.Garment> catalog;
        private Costumes(Wardrobe plugin){
            this.plugin=plugin;
            catalog=java.util.stream.Stream.concat(plugin.outfits.local.values().stream(),plugin.localShelf()).map(g->new city.qideng.commons.Correspondents.Garment(
                    g.digest(),g.key(),g.title(),g.sex(),g.credit())).toList();
        }
        static void publish(Wardrobe w){
            Bukkit.getServicesManager().register(city.qideng.commons.Correspondents.PersonalWardrobe.class,
                new Costumes(w),w,org.bukkit.plugin.ServicePriority.Normal);
        }
        @Override public List<city.qideng.commons.Correspondents.Garment> collection(Player player){
            if(!valid(player))return List.of();
            int bits=plugin.bits(player);
            return catalog.stream().filter(g->plugin.outfits.available(g.key(),bits)).toList();
        }
        @Override public city.qideng.commons.Correspondents.Garment remembered(Player player,String digest){
            if(!valid(player))return null;
            return catalog.stream().filter(g->g.digest().equals(digest)).findFirst().orElse(null);
        }
        private static city.qideng.commons.Correspondents.Outfit outfit(Player player,org.bukkit.entity.Villager body,long generation){
            if(body==null||generation<=0||body.isDead()||!body.isValid()||player.getWorld()!=body.getWorld()
                    ||!body.isTrackedBy(player)||!player.canSee(body))return null;
            var agents=Bukkit.getPluginManager().getPlugin("QidengAgents");
            if(agents==null||!agents.isEnabled())return null;
            for(var row:Bukkit.getServicesManager().getRegistrations(city.qideng.commons.Correspondents.class)){
                if(row.getPlugin()!=agents)continue;
                var attire=row.getProvider().outfit(player,body);
                if(attire!=null&&attire.generation()==generation)return attire;
            }
            return null;
        }
        @Override public boolean preview(Player player,org.bukkit.entity.Villager body,long generation,String digest){
            if(!Bukkit.isPrimaryThread()||!active(player)||outfit(player,body,generation)==null
                    ||player.getLocation().distanceSquared(body.getLocation())>36||!player.hasLineOfSight(body))return false;
            var item=collection(player).stream().filter(g->g.digest().equals(digest)).findFirst().orElse(null);
            if(item==null)return false;
            var viewer=plugin.viewers.get(player.getUniqueId());
            int id=body.getEntityId();
            Object ticket=new Object();
            try{plugin.send(viewer,Wire.uniform(id,item.key(),plugin.outfits));}
            catch(IOException ex){return false;}
            viewer.trial=ticket;
            Bukkit.getScheduler().runTaskLater(plugin,()->{
                if(viewer.trial!=ticket)return;
                viewer.trial=null;
                if(!active(player)||plugin.viewers.get(player.getUniqueId())!=viewer||body.getEntityId()!=id)return;
                var current=outfit(player,body,generation);
                if(current==null)return;
                String restore=current.model().isEmpty()?"buddy"+current.style():current.model();
                try{plugin.send(viewer,Wire.uniform(id,restore,plugin.outfits));}
                catch(IOException ex){plugin.stop(viewer);}
            },240L);
            return true;
        }
        @Override public boolean active(Player player){
            if(!eligible(player)||!plugin.opted(player)||!plugin.residents(player))return false;
            var v=plugin.viewers.get(player.getUniqueId());
            return v!=null&&v.player==player&&v.phase==Phase.READY;
        }
    }
    static boolean valid(Player p) {
        return p!=null&&p.isOnline()&&Session.ready(p)&&p.hasPermission("qideng.wardrobe.use");
    }
    static boolean present(Player p) {
        return p.getListeningPluginChannels().contains(Wire.CHANNEL);
    }
    private static boolean eligible(Player p) {return valid(p)&&present(p);}
    Look choice(Player p) {
        return Look.find(p.getPersistentDataContainer().get(wear,PersistentDataType.STRING));
    }
    // Only full owner-installed digests identify persistent local outfits. A short network key
    // must never silently select a different item after a catalog update.
    private int bits(Player p){
        var v=viewers.get(p.getUniqueId());
        return v!=null&&v.player==p&&v.phase==Phase.READY?v.bits:0;
    }
    List<Rack.Fitting> collection(){return List.copyOf(outfits.local.values());}
    private java.util.stream.Stream<Rack.Fitting> localShelf(){
        // Display order is independent of the stable capability bit order.
        return outfits.client.values().stream().sorted(java.util.Comparator.comparingInt(f->switch(f.title()){
            case "大酒狐"->0;
            case "小酒狐"->1;
            case "蓝红少年"->2;
            case "汉服","樱花嫁衣","九尾"->3;
            case "雪鸢"->9;
            default->4;
        }));
    }
    List<Rack.Fitting> builtins(Player p){
        int bits=bits(p);
        return localShelf().filter(f->outfits.available(f.key(),bits)).toList();
    }
    boolean builtin(Rack.Fitting f){return f!=null&&outfits.client.get(f.key())==f;}
    List<String> variants(Rack.Fitting f){return outfits.textures.getOrDefault(f.key(),List.of(f.texture()));}
    String texture(Player p,Rack.Fitting f){
        if(f==null)return "cloth";
        String chosen=p.getPersistentDataContainer().getOrDefault(variant,PersistentDataType.STRING,f.texture());
        return outfits.allows(f,chosen)?chosen:f.texture();
    }
    private boolean selectable(Player p,Rack.Fitting item){
        return item!=null&&outfits.fitting(item.key())==item&&outfits.available(item.key(),bits(p));
    }
    Rack.Fitting special(Player p) {
        String value=p.getPersistentDataContainer().get(wear,PersistentDataType.STRING);
        return outfits.installed(value);
    }
    boolean ready(Player p){
        var v=viewers.get(p.getUniqueId());
        return eligible(p)&&opted(p)&&v!=null&&v.player==p&&v.phase==Phase.READY&&p.getGameMode()!=GameMode.SPECTATOR;
    }
    Rack.Fitting mirror(Player p){
        if(!ready(p))return null;
        var v=viewers.get(p.getUniqueId());
        if(Bukkit.getCurrentTick()>=v.until)v.mirror=null;
        return v.mirror;
    }
    void tryOn(Player p,Rack.Fitting item) {
        if(!ready(p)||!selectable(p,item))return;
        var v=viewers.get(p.getUniqueId());
        v.mirror=item;
        v.until=Bukkit.getCurrentTick()+240L;
        v.mirrorOpened=0;
        p.sendActionBar(Component.text("试穿 12 秒   ·   双手空着按换手键返回试衣间",NamedTextColor.GOLD));
    }
    // A temporary return gesture only while looking in the mirror. Leave normal swaps,
    // the crouching shortcuts and the rest of the handbook untouched.
    @EventHandler(priority=EventPriority.LOW,ignoreCancelled=true)
    public void returnToMirror(PlayerSwapHandItemsEvent event){
        var p=event.getPlayer();
        if(p.isSneaking()||p.isDead()||!p.getInventory().getItemInMainHand().getType().isAir()
                ||!p.getInventory().getItemInOffHand().getType().isAir()||mirror(p)==null)return;
        event.setCancelled(true);
        var v=viewers.get(p.getUniqueId());
        long tick=Bukkit.getCurrentTick();
        if(tick<v.mirrorOpened)return;
        v.mirrorOpened=tick+4;
        room.show(p,null);
    }
    void cancelTrial(Player p) {
        var v=viewers.get(p.getUniqueId());
        if(v!=null&&v.player==p)v.mirror=null;
    }
    void wearSpecial(Player p,Rack.Fitting item){
        wearSpecial(p,item,item.texture());
    }
    void wearSpecial(Player p,Rack.Fitting item,String color){
        if(!valid(p)||!selectable(p,item)||!outfits.allows(item,color))return;
        cancelTrial(p);
        p.getPersistentDataContainer().set(wear,PersistentDataType.STRING,"local:"+item.digest());
        p.getPersistentDataContainer().set(variant,PersistentDataType.STRING,color);
        p.sendMessage("穿好了「"+item.title()+"」。开启衣装同步的朋友能看见，伙伴的行装没变。");
    }
    private String visibleKey(Viewer v,Player body){
        if(v.player==body){
            var trying=mirror(body);
            if(trying!=null)return trying.key();
        }
        var base=choice(body);
        if(base!=null)return base.key;
        var item=special(body);
        return item!=null&&outfits.available(item.key(),v.bits)?item.key():null;
    }
    boolean opted(Player p) {
        return p.getPersistentDataContainer().getOrDefault(enabled,PersistentDataType.BYTE,(byte)1)==1;
    }
    boolean residents(Player p) {
        return !p.getPersistentDataContainer().has(plain,PersistentDataType.BYTE);
    }
    private void send(Viewer v,byte[] bytes) throws IOException {
        var p=v.player;
        Wire.require(viewers.get(p.getUniqueId())==v&&eligible(p)&&opted(p));
        p.sendPluginMessage(this,Wire.CHANNEL,bytes);
    }
    private void start(Player p,long now) {
        if(attempted.getOrDefault(p.getUniqueId(),0L)>now)return;
        attempted.put(p.getUniqueId(),now+600);
        var v=new Viewer(p,now);
        viewers.put(p.getUniqueId(),v);
        try {send(v,Wire.version());versions++;}
        catch(Exception ex) {stop(v);}
    }
    private void stop(Viewer v) {
        finish(v);
        rejected++;
        if(valid(v.player))v.player.sendMessage(Component.text("模型同步中断，保留普通皮肤。").append(Component.text("〔稍后重试〕",NamedTextColor.AQUA).clickEvent(ClickEvent.runCommand("/qdysm on"))));
    }
    @Override public void onPluginMessageReceived(String channel,Player p,byte[] raw) {
        if(!Bukkit.isPrimaryThread()||raw.length>Wire.LIMIT)return;
        var v=viewers.get(p.getUniqueId());
        if(v==null||v.player!=p||v.phase==Phase.STOPPED||!eligible(p)||!opted(p))return;
        long now=Bukkit.getCurrentTick();
        try {
            if(LOCAL.equals(channel)){
                if(v.phase!=Phase.READY||!v.localRequested||v.invitation==0||raw.length!=13||
                        !p.getListeningPluginChannels().contains(LOCAL))return;
                var reply=java.nio.ByteBuffer.wrap(raw);
                if(reply.get()!=1||reply.getLong()!=v.invitation)return;
                int bits=reply.getInt();
                if((bits&~outfits.mask())!=0)return;
                v.invitation=0;v.bits=bits;
                if(bits!=0)p.sendMessage(Component.text("本机衣橱已就绪   ·   新增 "+Integer.bitCount(bits)+" 套   ",NamedTextColor.GOLD)
                    .append(Component.text("〔选一套〕",NamedTextColor.AQUA).clickEvent(ClickEvent.runCommand("/qdysm local"))));
                return;
            }
            if(!Wire.CHANNEL.equals(channel))return;
            var message=Wire.read(raw);
            if(message.id()==52&&v.phase==Phase.VERSION) {
                Wire.require(Wire.supported(message));
                answers++;v.phase=Phase.KEY;
                send(v,v.channel.begin());
            } else if(message.id()==2&&v.phase==Phase.KEY) {
                var data=v.channel.index(outfits,message,p.getListeningPluginChannels().contains(LOCAL));
                v.phase=Phase.REQUEST;send(v,data);catalogs++;
            } else if(message.id()==2&&v.phase==Phase.REQUEST) {
                v.pending.addAll(v.channel.request(outfits,message));
                v.phase=Phase.SENDING;v.deadline=now+400;
                requests++;
            } else if(message.id()==5) {
                if(v.phase!=Phase.READY||v.cooldown>now){
                    if(v.phase==Phase.READY)v.restore=true;
                    explain(v,now,v.phase==Phase.READY?"请稍等片刻再换装。":"衣装还在加载，稍后再选一次。");
                    return;
                }
                v.cooldown=now+4;
                try{
                    var picked=Wire.choose(message,outfits,v.bits);
                    if(picked.item()!=null)wearSpecial(p,picked.item(),picked.texture());
                    else change(p,picked.look());
                    // A client may already have changed its own appearance optimistically.
                    // Echo even an unchanged pick or a reset from an empty selection.
                    reflect(v);
                }catch(IOException denied){
                    rejected++;
                    explain(v,now,"这套衣装或配色不可选。街坊的专用模型只供浏览。");
                    reflect(v);
                }
            }
        } catch(Exception ex) {
            if(v.phase==Phase.READY||v.phase==Phase.LOADING||v.phase==Phase.SENDING) rejected++;
            else stop(v);
        }
    }
    private void explain(Viewer v,long now,String reason){
        if(v.notice>now)return;
        v.notice=now+40;
        v.player.sendMessage(Component.text(reason+"  ",NamedTextColor.YELLOW)
            .append(Component.text("〔我的衣橱〕",NamedTextColor.AQUA).clickEvent(ClickEvent.runCommand("/qdysm"))));
    }
    private void reflect(Viewer v)throws IOException{
        var p=v.player;
        v.seen.remove(p.getUniqueId());
        if(visibleKey(v,p)==null||p.getGameMode()==GameMode.SPECTATOR){
            send(v,Wire.show(p.getEntityId(),null));resets++;
        }
    }
    private void invite(Viewer v){
        if(v.localRequested||!v.player.getListeningPluginChannels().contains(LOCAL))return;
        v.localRequested=true;
        v.invitation=java.util.concurrent.ThreadLocalRandom.current().nextLong()|1;
        v.player.sendPluginMessage(this,LOCAL,java.nio.ByteBuffer.allocate(9).put((byte)1).putLong(v.invitation).array());
    }
    private static boolean tracked(Player listener,Player body) {
        return listener==body || listener.getWorld()==body.getWorld()&&listener.canSee(body)
                &&body.isTrackedBy(listener);
    }
    private static boolean same(Player body,Shown previous) {
        return body!=null&&body.getEntityId()==previous.entity()
            &&body.getWorld().getUID().equals(previous.world());
    }
    private void finish(Viewer v){
        v.trial=null;v.mirror=null;
        if(v.phase==Phase.READY) society.updateResidentLooks(v.player,false);
        if(v.phase==Phase.READY && eligible(v.player)&&opted(v.player)) {
            for(var entry:v.seen.entrySet()) {
                var body=Bukkit.getPlayer(entry.getKey());
                if(same(body,entry.getValue())&&tracked(v.player,body))try {
                    send(v,Wire.show(body.getEntityId(),null));resets++;
                } catch(Exception ignored) { break; }
            }
        }
        v.pending.clear();v.seen.clear();v.phase=Phase.STOPPED;
    }
    private void sync(Viewer v) throws IOException {
        var p=v.player;
        // Player outfits cannot take a resident ID. Resident appearances only come from Society.
        for(var it=v.seen.entrySet().iterator();it.hasNext();){
            var e=it.next();
            var body=Bukkit.getPlayer(e.getKey());
            if(!same(body,e.getValue())||!tracked(p,body))it.remove();
            else if(!valid(body)||body.getGameMode()==GameMode.SPECTATOR||visibleKey(v,body)==null) {
                send(v,Wire.show(body.getEntityId(),null));resets++;it.remove();
            }
        }
        for(Player body:Bukkit.getOnlinePlayers()) {
            if(!valid(body)||!tracked(p,body)||body.getGameMode()==GameMode.SPECTATOR)continue;
            var l=visibleKey(v,body);
            if(l==null)continue;
            var item=outfits.fitting(l);
            String color=item!=null&&v.player==body&&v.mirror==item?item.texture():texture(body,item);
            var show=new Shown(body.getEntityId(),body.getWorld().getUID(),l,color);
            if(!show.equals(v.seen.get(body.getUniqueId()))){
                var selected=Look.find(l);
                if(selected!=null)send(v,Wire.show(show.entity(),selected));
                else if(item!=null)send(v,Wire.wear(show.entity(),item,color,outfits));
                else continue;
                v.seen.put(body.getUniqueId(),show);
                applied++;
            }
        }
        for(var row:society.updateResidentLooks(p,residents(p)).entrySet()) {
            send(v,Wire.uniform(row.getKey(),row.getValue(),outfits));
            uniforms++;
        }
    }
    private void tick(){
        long now=Bukkit.getCurrentTick();
        // At most three small frames per viewer and twelve in total per two ticks.
        int budget=12;
        for(var v:viewers.values()) {
            if(budget==0)break;
            if(v.phase!=Phase.SENDING||!eligible(v.player)||!opted(v.player))continue;
            if(v.deadline<=now){timeouts++;stop(v);continue;}
            try {
                for(int n=0;n<3&&budget>0&&!v.pending.isEmpty();n++) {
                    send(v,v.pending.removeFirst());models++;budget--;
                }
                if(v.pending.isEmpty()){v.phase=Phase.LOADING;v.deadline=now+60;}
            } catch(Exception ex){stop(v);}
        }
        if(cycles++%5!=0)return;
        for(Player p:Bukkit.getOnlinePlayers()) {
            UUID id=p.getUniqueId();
            var v=viewers.get(id);
            if(!eligible(p)||!opted(p)) {
                if(v!=null){finish(v);viewers.remove(id);}
                if(eligible(p)&&invited.add(id))p.sendMessage(Component.text(
                    "模型同步已关闭  ",NamedTextColor.GOLD)
                    .append(Component.text("〔同步居民和伙伴模型〕",NamedTextColor.AQUA)
                        .clickEvent(ClickEvent.runCommand("/qdysm on")))
                    .append(Component.text("  〔我的衣橱〕",NamedTextColor.YELLOW)
                        .clickEvent(ClickEvent.runCommand("/qdysm"))));
                continue;
            }
            if(v==null||v.player!=p){start(p,now);continue;}
            if(v.phase==Phase.STOPPED)continue;
            if(v.phase==Phase.LOADING&&v.deadline<=now){
                v.phase=Phase.READY;
                p.sendMessage(Component.text("栖灯衣装目录已发送。",NamedTextColor.GOLD)
                    .append(Component.text("〔我的衣橱〕",NamedTextColor.AQUA).clickEvent(ClickEvent.runCommand("/qdysm")))
                    .append(Component.text(" 〔关闭同步〕",NamedTextColor.GRAY).clickEvent(ClickEvent.runCommand("/qdysm off"))));
            }
            if(v.phase==Phase.READY) {
                try {invite(v);if(v.restore){v.restore=false;reflect(v);}sync(v);}catch(Exception ex){stop(v);}
            } else if(v.deadline<=now) {
                timeouts++;stop(v);
            }
        }
    }
    @EventHandler public void untracked(PlayerUntrackEntityEvent e){
        var v=viewers.get(e.getPlayer().getUniqueId());
        if(v!=null&&e.getEntity() instanceof Player other)v.seen.remove(other.getUniqueId());
    }
    @EventHandler public void channelGone(PlayerUnregisterChannelEvent e){
        if(LOCAL.equals(e.getChannel())){
            var current=viewers.get(e.getPlayer().getUniqueId());
            if(current!=null){current.bits=0;current.invitation=0;current.localRequested=false;}
            return;
        }
        if(!Wire.CHANNEL.equals(e.getChannel()))return;
        var v=viewers.remove(e.getPlayer().getUniqueId());
        if(v!=null)finish(v);
    }
    @EventHandler public void quit(PlayerQuitEvent e){
        var id=e.getPlayer().getUniqueId();
        room.close(id);viewers.remove(id);next.remove(id);invited.remove(id);attempted.remove(id);
        for(var v:viewers.values())v.seen.remove(id);
    }
    @EventHandler public void changeWorld(PlayerChangedWorldEvent e){forget(e.getPlayer());}
    @EventHandler public void spawn(PlayerRespawnEvent e){forget(e.getPlayer());}
    private void forget(Player p) {
        room.close(p.getUniqueId());
        for(var v:viewers.values())if(v.player==p){v.seen.clear();v.trial=null;v.mirror=null;}else v.seen.remove(p.getUniqueId());
    }
    void change(Player p,Look selected) {
        if(!valid(p))return;
        cancelTrial(p);
        var d=p.getPersistentDataContainer();
        d.remove(variant);
        if(selected==null)d.remove(wear);
        else d.set(wear,PersistentDataType.STRING,selected.key);
        p.sendMessage(selected==null?"已收起栖灯衣装。":"已选择「"+selected.name+"」。只对开启同步的兼容客户端展示。");
    }
    private void menu(Player p) { room.show(p,null); }
    @Override public boolean onCommand(CommandSender sender,Command cmd,String alias,String[] args) {
        if(sender instanceof ConsoleCommandSender) {
            long visible=Bukkit.getOnlinePlayers().stream().filter(Wardrobe::eligible).count();
            sender.sendMessage("WARDROBE ready=true outfits="+outfits.items.size()+" clients="+visible+
                " versions="+versions+" answers="+answers+" catalogs="+catalogs+" requests="+requests+
                " models="+models+" rejected="+rejected+" timeouts="+timeouts+
                " active="+viewers.values().stream().filter(v->v.phase==Phase.READY).count()+
                " applied="+applied+" resets="+resets+" uniforms="+uniforms+
                " player="+(Look.values().length+outfits.local.size())+" personal="+outfits.client.size()+
                " bridges="+viewers.values().stream().filter(v->v.phase==Phase.READY&&v.bits!=0).count());
            return true;
        }
        if(!(sender instanceof Player p)||!valid(p))return true;
        long now=Bukkit.getCurrentTick();
        UUID id=p.getUniqueId();
        if(next.getOrDefault(id,0L)>now)return true;
        next.put(id,now+8);room.close(id);
        if(args.length==1 && args[0].equalsIgnoreCase("on")){
            if(!present(p)){menu(p);return true;}
            if(opted(p)){
                var active=viewers.get(id);
                if(active!=null && active.phase==Phase.STOPPED) {
                    if(attempted.getOrDefault(id,0L)>now) {
                        p.sendMessage("同步中断，稍等半分钟再试。");return true;
                    }
                    viewers.remove(id);
                    p.sendMessage("正在重新同步模型。");return true;
                }
                if(!residents(p)){
                    p.sendMessage(Component.text("居民外观已关闭。").append(Component.text("〔恢复立体外观〕",NamedTextColor.AQUA)
                        .clickEvent(ClickEvent.runCommand("/qdysm residents on"))));return true;
                }
                p.sendMessage(ready(p)?"模型已同步。":"模型同步中，请稍候。");
                return true;
            }
            if(attempted.getOrDefault(id,0L)>now){
                p.sendMessage("刚刚切换过目录，请稍后再试。");return true;
            }
            p.getPersistentDataContainer().set(enabled,PersistentDataType.BYTE,(byte)1);
            invited.add(id);
            p.sendMessage("已同意切换至栖灯模型目录。正在与本机客户端连接。");
        } else if(args.length==1&&args[0].equalsIgnoreCase("off")){
            var v=viewers.get(id);
            if(v!=null)finish(v);
            viewers.remove(id);
            invited.add(id);
            p.getPersistentDataContainer().set(enabled,PersistentDataType.BYTE,(byte)0);
            change(p,null);
            p.sendMessage("已关闭同步。重连可回到客户端独立模式。");
        } else if(args.length==2&&args[0].equalsIgnoreCase("residents")&&
                (args[1].equalsIgnoreCase("on")||args[1].equalsIgnoreCase("off"))){
            if(!opted(p)||!present(p)){menu(p);return true;}
            if(args[1].equalsIgnoreCase("on"))p.getPersistentDataContainer().remove(plain);
            else p.getPersistentDataContainer().set(plain,PersistentDataType.BYTE,(byte)1);
            var current=viewers.get(id);
            if(!residents(p)&&current!=null){
                current.trial=null;
                if(current.phase==Phase.READY)society.updateResidentLooks(p,false);
            }
            p.sendMessage(residents(p)?"居民将显示立体衣装。":"居民已切回普通外观。");
        } else if(args.length==1&&args[0].equalsIgnoreCase("local"))room.local(p);
        else if(args.length==1&&args[0].equalsIgnoreCase("clear"))change(p,null);
        else if(args.length==2&&args[0].equalsIgnoreCase("wear")&&Look.find(args[1])!=null)change(p,Look.find(args[1]));
        else menu(p);
        return true;
    }
    @Override public List<String> onTabComplete(CommandSender s,Command c,String alias,String[] args){
        if(!(s instanceof Player p)||!valid(p))return List.of();
        if(args.length==1)return List.of("on","wear","residents","clear","local","off");
        if(args.length==2&&"residents".equalsIgnoreCase(args[0]))return List.of("on","off");
        if(args.length==2&&"wear".equalsIgnoreCase(args[0]))return List.of("jade","dusk","maple");
        return List.of();
    }
}
