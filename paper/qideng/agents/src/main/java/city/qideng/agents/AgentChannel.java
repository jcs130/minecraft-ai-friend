package city.qideng.agents;

import city.qideng.residents.Residents;
import city.qideng.residents.ResidentSpeechEvent;
import city.qideng.session.Session;
import com.google.gson.*;
import java.nio.charset.StandardCharsets;
import java.util.*;
import org.bukkit.*;
import org.bukkit.entity.*;
import org.bukkit.event.*;
import org.bukkit.event.block.*;
import org.bukkit.event.entity.*;
import org.bukkit.event.player.*;
import org.bukkit.event.inventory.*;
import io.papermc.paper.event.player.PlayerTradeEvent;
import org.bukkit.inventory.EquipmentSlot;
import org.bukkit.plugin.java.JavaPlugin;
import org.bukkit.plugin.messaging.PluginMessageListener;

/** Observation and one-shot speech correlation. Never performs gameplay or dispatches chat. */
final class AgentChannel implements PluginMessageListener, Listener {
    static final String CHANNEL="qideng:agent";
    Partners partners;
    private final Seats seats;
    private final NearbyChat nearby;
    private final JavaPlugin plugin;
    private final Residents residents;
    private final Map<UUID,Watch> watches=new HashMap<>();
    private record Conversation(UUID entity,long generation,String requestId,String topic,long expires){}
    private static final class Watch {
        Conversation waiting;
        long seq,bucket,revision;
        int reads;
        UUID world;
        long generation;
        final ArrayDeque<Map<String,Object>> events=new ArrayDeque<>();
    }
    AgentChannel(JavaPlugin plugin,Seats seats,Residents residents){
        this.plugin=plugin; this.seats=seats; this.residents=residents;
        plugin.getServer().getMessenger().registerOutgoingPluginChannel(plugin,CHANNEL);
        plugin.getServer().getMessenger().registerIncomingPluginChannel(plugin,CHANNEL,this);
        plugin.getServer().getPluginManager().registerEvents(this,plugin);
        nearby=new NearbyChat(plugin,seats,this);
    }
    @Override public void onPluginMessageReceived(String channel,Player p,byte[] data){
        if(!CHANNEL.equals(channel)||data.length<2||data.length>768||!Bukkit.isPrimaryThread()
                || !Session.ready(p)||!p.getListeningPluginChannels().contains(CHANNEL))return;
        var seat=seats.seat(p);
        if(seat==null)return;
        var role=seat.offer().role();
        JsonObject q;
        String op,id;
        try{
            q=JsonParser.parseString(new String(data,StandardCharsets.UTF_8)).getAsJsonObject();
            op=q.get("op").getAsString();
            id=q.get("requestId").getAsString();
            if(!id.matches("[a-zA-Z0-9_-]{8,64}")||q.get("schemaVersion").getAsInt()!=1
                    ||!seat.offer().id().toString().equals(q.get("reservation").getAsString()))return;
            if(!op.equals("hello")&&(!Set.of("read","listen","chatIntent").contains(op)||
                    !seat.lease().toString().equals(q.get("leaseId").getAsString())||
                    seat.generation()!=q.get("generation").getAsLong()))return;
        }catch(RuntimeException invalid){return;}
        long now=System.currentTimeMillis();
        var view=watches.computeIfAbsent(role.body(),key->new Watch());
        if(view.bucket!=now/1000){view.reads=0;view.bucket=now/1000;}
        if(++view.reads>14)return;
        var world=p.getWorld();
        if(!world.getUID().equals(view.world)||view.generation!=seat.generation()){
            view.events.clear();
            view.waiting=null;
            view.revision++;
            view.world=world.getUID();
            view.generation=seat.generation();
        }
        var row=new LinkedHashMap<String,Object>();
        row.put("type",op.equals("hello")?"session":"snapshot");row.put("schemaVersion",1);
        row.put("requestId",id);row.put("serverId",seats.realm);row.put("bootId",seats.boot());
        row.put("actorId",role.id());row.put("account",role.account());row.put("bodyUuid",role.body());
        row.put("leaseId",seat.lease());row.put("generation",seat.generation());
        row.put("worldKey",world.getKey().toString());row.put("worldUuid",world.getUID());
        row.put("sequence",++view.seq);row.put("sampledAt",now);
        if(op.equals("chatIntent")){
            row.put("type","chat_expectation");
            row.put("reason",nearby.expect(p,q,now));
            if(q.has("operationId") && q.get("operationId").isJsonPrimitive())
                row.put("operationId",q.get("operationId").getAsString());
        }
        if(op.equals("read")||op.equals("listen")) {
            boolean detail=q.has("detail")&&q.get("detail").isJsonPrimitive()&&q.get("detail").getAsBoolean();
            view.events.removeIf(r->now-(long)r.get("occurredAt")>30000);
            var facts=new LinkedHashMap<String,Object>();
            if(op.equals("listen")){
                facts.put("position",Scene.xyz(p.getLocation()));
                facts.put("alive",!p.isDead()&&p.getHealth()>0);
            }else{
                facts.putAll(Scene.observe(p,residents,detail,role,view.revision));
                if(partners!=null)facts.put("companion",partners.view(p));
            }
            boolean available=nearby.enabled(p);
            facts.put("nearbyChat",available);
            boolean questions=partners!=null && partners.enabled && role.personalCompanion() && Partners.eligible(p);
            facts.put("canConsultCompanion",questions);
            if(questions && op.equals("listen"))facts.put("companion",partners.view(p));
            if(!available)view.events.removeIf(e->e.get("type").equals("nearby_chat"));
            row.put("facts",facts);
            row.put("events",List.copyOf(view.events));
        }
        byte[] raw=Seats.JSON.toJson(row).getBytes(StandardCharsets.UTF_8);
        if(raw.length>30000){
            // Keep recent receipts and own inventory intact in a dense crowd.
            // A missing visible-entity list must never be read as an empty scene.
            if(row.get("facts") instanceof Map<?,?> scene){
                scene.remove("entities");
                row.put("sceneIncomplete",true);
                raw=Seats.JSON.toJson(row).getBytes(StandardCharsets.UTF_8);
            }
            while(raw.length>30000&&row.get("events") instanceof List<?> ev&&ev.size()>1){
                row.put("events",ev.subList(1,ev.size()));
                row.put("eventHistoryPartial",true);
                raw=Seats.JSON.toJson(row).getBytes(StandardCharsets.UTF_8);
            }
            if(raw.length>30000){
                row.remove("facts");
                row.remove("events");
                row.put("type","error");
                row.put("reason","snapshot_too_large");
                raw=Seats.JSON.toJson(row).getBytes(StandardCharsets.UTF_8);
            }
        }
        p.sendPluginMessage(plugin,CHANNEL,raw);
    }
    void reply(Player p,LivingEntity body,String actor,long generation,String line,String intent,
               boolean queued,String operationId){
        if(partners==null||partners.generation(p,body)!=generation)return;
        var detail=new LinkedHashMap<String,Object>();
        detail.put("uuid",body.getUniqueId());detail.put("actorId",actor);
        detail.put("bodyGeneration",generation);detail.put("intent",intent);
        detail.put("text",line);detail.put("voiceQueued",queued);
        if(operationId!=null)detail.put("operationId",operationId);
        record(p,"partner_reply",false,detail);
    }

    // An ordinary authenticated command, with no authority to create, recall,
    // enable or grant consent. A previous generation must never answer.
    void consult(Player p,String[] a)throws java.sql.SQLException {
        var watch=watches.get(p.getUniqueId());
        var seat=seats.seat(p);
        if(partners==null || !partners.enabled || !Partners.eligible(p) || watch==null || seat==null
                || !seat.offer().role().personalCompanion() || watch.generation!=seat.generation()
                || !p.getWorld().getUID().equals(watch.world) || !a[5].matches("[A-Za-z0-9_-]{8,48}")
                || !a[1].matches("buddy_[a-f0-9]{32}") || !a[4].matches("[a-z]{3,10}"))return;
        PartnerPolicy.Intent intent;
        UUID body;
        long gen;
        try{
            intent=PartnerPolicy.Intent.valueOf(a[4].toUpperCase(Locale.ROOT));
            body=UUID.fromString(a[2]);gen=Long.parseLong(a[3]);
        }catch(IllegalArgumentException invalid){return;}
        if(gen<1 || intent==PartnerPolicy.Intent.NONE || !body.toString().equals(a[2]))return;
        var s=partners.onboardSeat(p);
        if(s!=null && s.profile!=null && s.profile.actor().equals(a[1]) && s.body!=null
                && s.body.getUniqueId().equals(body) && partners.generation(p,s.body)==gen
                && partners.answer(s,intent,a[5]))return;
        // Return no profile or coordinates on failure, even to other hosted players.
        record(p,"partner_reply",true,Map.of("operationId",a[5],"intent",a[4]));
    }
    void record(Player p,String type,boolean cancelled,Map<String,Object> detail){
        var view=watches.get(p.getUniqueId());
        if(view==null||!Session.ready(p)||seats.seat(p)==null||!p.getWorld().getUID().equals(view.world))return;
        var row=new LinkedHashMap<>(detail);
        row.put("seq",++view.seq);row.put("type",type);row.put("cancelled",cancelled);
        if(row.put("occurredAt",System.currentTimeMillis())!=null)
            throw new IllegalArgumentException("duplicate event timestamp");
        while(view.events.size()>=16)view.events.removeFirst();
        view.events.addLast(row);
    }
    @EventHandler(priority=EventPriority.MONITOR)
    public void opening(InventoryOpenEvent e){
        if(!(e.getPlayer() instanceof Player p))return;
        var w=watches.get(p.getUniqueId());
        if(w==null)return;
        if(!e.isCancelled())w.revision++;
        record(p,"menu_open",e.isCancelled(),Map.of("menu",e.getView().getType().name(),"revision",w.revision));
    }
    @EventHandler(priority=EventPriority.MONITOR)
    public void closing(InventoryCloseEvent e){
        if(!(e.getPlayer() instanceof Player p))return;
        var w=watches.get(p.getUniqueId());
        if(w==null)return;
        record(p,"menu_close",false,Map.of("menu",e.getView().getType().name(),"revision",w.revision++));
    }
    @EventHandler(priority=EventPriority.MONITOR)
    public void click(InventoryClickEvent e){
        if(!(e.getWhoClicked() instanceof Player p))return;
        var w=watches.get(p.getUniqueId());
        if(w==null)return;
        record(p,e instanceof CraftItemEvent?"craft":"click",e.isCancelled(),
            Map.of("menu",e.getView().getType().name(),"revision",w.revision,"slot",e.getRawSlot(),
                   "button",e.getClick().name(),"action",e.getAction().name()));
    }
    @EventHandler(priority=EventPriority.MONITOR)
    public void purchase(PlayerTradeEvent e){
        var w=watches.get(e.getPlayer().getUniqueId());
        if(w==null)return;
        record(e.getPlayer(),"trade",e.isCancelled(),Map.of("uuid",e.getVillager().getUniqueId(),
                "revision",w.revision,"item",Scene.stack(e.getTrade().getResult(),2)));
    }

    void forgetSpeaker(UUID id){
        for(var view:watches.values()){
            view.events.removeIf(row->"nearby_chat".equals(row.get("type"))&&id.equals(row.get("speakerUuid")));
        }
    }
    @EventHandler public void quit(PlayerQuitEvent e){nearby.clear(e.getPlayer());watches.remove(e.getPlayer().getUniqueId());}
    private void changed(Player player){
        nearby.clear(player);
        // Sequence numbers order the connection. Clear stale spatial facts but
        // never reset the sequence on respawn or a same-connection world change.
        var watch=watches.get(player.getUniqueId());
        if(watch!=null){
            watch.events.clear();
            watch.waiting=null;
            watch.world=null;
        }
    }
    @EventHandler public void world(PlayerChangedWorldEvent e){changed(e.getPlayer());}
    @EventHandler public void spawn(PlayerRespawnEvent e){changed(e.getPlayer());}
    @EventHandler(priority=EventPriority.MONITOR)
    public void use(PlayerInteractEvent e){
        if(e.getHand()!=EquipmentSlot.HAND||!watches.containsKey(e.getPlayer().getUniqueId())
                || e.getClickedBlock()==null)return;
        record(e.getPlayer(),"use",e.isCancelled(),Map.of("at",Scene.cell(e.getClickedBlock()),
                "face",e.getBlockFace().name(),"intent",e.getAction().name(),
                "itemUse",e.useItemInHand().name(),"blockUse",e.useInteractedBlock().name()));
    }
    @EventHandler(priority=EventPriority.MONITOR)
    public void place(BlockPlaceEvent e){
        if(!watches.containsKey(e.getPlayer().getUniqueId()))return;
        record(e.getPlayer(),"place",e.isCancelled()||!e.canBuild(),Map.of("at",Scene.cell(e.getBlockPlaced()),
                "block",e.getBlockPlaced().getType().getKey().toString()));
    }
    @EventHandler(priority=EventPriority.MONITOR)
    public void dig(BlockBreakEvent e){
        if(!watches.containsKey(e.getPlayer().getUniqueId()))return;
        record(e.getPlayer(),"break",e.isCancelled(),Map.of("at",Scene.cell(e.getBlock()),"block",e.getBlock().getType().getKey().toString()));
    }
    @EventHandler(priority=EventPriority.MONITOR)
    public void eat(PlayerItemConsumeEvent e){
        if(!watches.containsKey(e.getPlayer().getUniqueId()))return;
        record(e.getPlayer(),"consume",e.isCancelled(),Map.of("itemId",e.getItem().getType().getKey().toString()));
    }
    @EventHandler(priority=EventPriority.MONITOR)
    public void attack(EntityDamageByEntityEvent e){
        if(e.getDamager() instanceof Player p&&watches.containsKey(p.getUniqueId())&&e.getEntity() instanceof Enemy enemy
                &&p.canSee(enemy)&&!enemy.isInvisible()&&p.getWorld()==enemy.getWorld())
            record(p,"hit",e.isCancelled(),Map.of("uuid",enemy.getUniqueId(),"damage",e.getFinalDamage()));
    }
    // A normal player command. The resident service remains the only producer and
    // allows at most one pending conversation per resident. A ticket is local to
    // this receiver, world and live lease. A queued request is not a reply.
    void visit(Player p, String[] args){
        var watch=watches.get(p.getUniqueId());
        if(watch==null||!Session.ready(p)||seats.seat(p)==null
                ||!p.hasPermission("qideng.residents.talk")||!p.getWorld().getUID().equals(watch.world)
                ||!args[4].matches("[A-Za-z0-9_-]{8,48}")||!Set.of("hello","work").contains(args[3]))return;
        UUID body;
        long gen;
        try{
            body=UUID.fromString(args[1]);gen=Long.parseLong(args[2]);
        }catch(IllegalArgumentException invalid){return;}
        long now=System.currentTimeMillis();
        var v=Bukkit.getEntity(body);
        boolean accepted=gen>0 && v instanceof LivingEntity live && Scene.visible(p,live,8)
            && (watch.waiting==null||now>watch.waiting.expires())
            && residents.requestConversation(p,body,gen,args[3]);
        if(accepted)watch.waiting=new Conversation(body,gen,args[4],args[3],now+4250);
        record(p,"resident_queue",!accepted,Map.of("uuid",body,"bodyGeneration",gen,
            "operationId",args[4],"topic",args[3],"queued",accepted));
    }
    @EventHandler(priority=EventPriority.MONITOR)
    public void speech(ResidentSpeechEvent e){
        var p=e.getListener();
        if(!watches.containsKey(p.getUniqueId()))return;
        var who=e.getSpeaker();
        var id=residents.characterId(who.getUniqueId());
        if(id!=null&&Scene.visible(p,who,10)&&e.getGeneration()==residents.bodyGeneration(who.getUniqueId())){
            var watch=watches.get(p.getUniqueId());
            Map<String,Object> detail=new HashMap<>(Map.of("uuid",who.getUniqueId(),"characterId",id,
                    "bodyGeneration",e.getGeneration(),"text",e.getLine()));
            var ticket=watch.waiting;
            if(ticket!=null&&ticket.entity().equals(who.getUniqueId())&&ticket.generation()==e.getGeneration()
                    &&ticket.expires()>=System.currentTimeMillis()){
                watch.waiting=null;
                detail.put("operationId",ticket.requestId());
                detail.put("topic",ticket.topic());
            }
            record(p,"resident_reply",false,detail);
        }
    }
    @EventHandler(priority=EventPriority.MONITOR)
    public void interact(PlayerInteractEntityEvent e){
        if(e.getHand()==EquipmentSlot.HAND&&e.getRightClicked() instanceof Villager v&&watches.containsKey(e.getPlayer().getUniqueId())
                &&Scene.visible(e.getPlayer(),v,5))record(e.getPlayer(),"interact",e.isCancelled(),Map.of("uuid",v.getUniqueId()));
    }
}
