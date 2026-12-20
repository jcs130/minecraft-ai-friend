package city.qideng.agents;

import city.qideng.session.Session;
import com.google.gson.JsonObject;
import io.papermc.paper.event.player.ChatEvent;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.*;
import java.util.regex.Pattern;
import net.kyori.adventure.text.serializer.plain.PlainTextComponentSerializer;
import org.bukkit.Bukkit;
import org.bukkit.GameMode;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.plugin.Plugin;

/** An expectation is only a checksum, never a transport. Only ordinary signed-message
 * chat packets passing the real Commons audience and filters can satisfy a turn. */
final class NearbyChat implements Listener {
    private static final long RETAIN_MS = 30_000;
    private static final String LOCAL = "qideng.chat.local";
    private static final PlainTextComponentSerializer TEXT = PlainTextComponentSerializer.plainText();
    private static final Pattern NAME = Pattern.compile("^@([A-Za-z0-9_]{1,16})(?:\\s|[,，:：、！!？?]|$)");
    private final Seats seats;
    private final AgentChannel channel;
    private final Map<UUID,Mailbox> boxes = new HashMap<>();
    private final Map<ChatEvent,Expectation> processing = new IdentityHashMap<>();
    private record Expectation(String operation, Player target, UUID world, long generation, long until,
                               String digest, String replyTo, int depth) {}
    private record Heard(UUID speaker, UUID world, long when, int depth, long generation) {}
    private static final class Mailbox {
        Expectation pending;
        long nextCall, nextReply;
        final Map<String,Heard> received = new LinkedHashMap<>();
        void expire(long now){
            received.values().removeIf(h -> now-h.when()>RETAIN_MS || h.when()>now);
            if(pending!=null&&pending.until()<=now)pending=null;
        }
    }
    NearbyChat(Plugin plugin, Seats seats, AgentChannel channel) {
        this.seats=seats;
        this.channel=channel;
        Bukkit.getPluginManager().registerEvents(this,plugin);
    }
    void clear(Player player){
        var id=player.getUniqueId();
        boxes.remove(id);
        for(var box:boxes.values()){
            if(box.pending!=null&&box.pending.target().getUniqueId().equals(id))box.pending=null;
            box.received.values().removeIf(item->item.speaker().equals(id));
        }
        channel.forgetSpeaker(id);
    }
    boolean enabled(Player p) {
        var seat=seats.seat(p);
        return seat!=null && seat.offer().role().nearbyChat() && Session.ready(p)
                && Bukkit.getPluginManager().isPluginEnabled("QidengCommons") && p.hasPermission(LOCAL);
    }
    private static boolean allowed(Player p){
        return p!=null&&p.isOnline()&&Session.ready(p)&&p.hasPermission(LOCAL)
                &&!p.isDead()&&p.getGameMode()!=GameMode.SPECTATOR;
    }
    private static boolean nearby(Player speaker,Player other) {
        return allowed(speaker)&&allowed(other)&&speaker!=other&&speaker.getWorld()==other.getWorld()
                && speaker.canSee(other)&&other.canSee(speaker)
                && speaker.getLocation().distanceSquared(other.getLocation())<=48*48;
    }
    private static boolean visible(Player p,Player target){
        return nearby(p,target)&&Scene.visible(p,target,12);
    }
    private static String digest(String s) {
        try {
            return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(s.getBytes(StandardCharsets.UTF_8)));
        } catch(NoSuchAlgorithmException e){throw new AssertionError(e);}
    }
    String expect(Player p, JsonObject q,long now) {
        if(!enabled(p))return "nearby_disabled";
        try {
            String operation=q.get("operationId").getAsString();
            String hash=q.get("digest").getAsString(),reply=q.get("replyTo").getAsString();
            UUID world=p.getWorld().getUID();
            long expires=q.get("expiresAt").getAsLong();
            if(!operation.matches("[a-zA-Z0-9_-]{8,48}")||!hash.matches("[a-f0-9]{64}")
                    ||!world.toString().equals(q.get("worldUuid").getAsString())
                    ||!p.getWorld().getKey().toString().equals(q.get("worldKey").getAsString())
                    ||expires<=now||expires>now+30000)return "invalid_chat_expectation";
            var other=Bukkit.getPlayer(UUID.fromString(q.get("listenerUuid").getAsString()));
            if(!visible(p,other))return "target_not_visible";
            var box=boxes.computeIfAbsent(p.getUniqueId(),unused->new Mailbox());
            box.expire(now);
            if(box.pending!=null)return "chat_in_flight";
            int depth=0;
            if(!reply.isEmpty()){
                Heard heard=box.received.get(reply);
                if(heard==null||!heard.speaker().equals(other.getUniqueId())||!heard.world().equals(world))
                    return "not_addressed_or_stale";
                var speakerSeat=seats.seat(other);
                if(heard.generation()!=(speakerSeat==null?0:speakerSeat.generation()))return "speaker_changed";
                if(heard.depth()>=2)return "conversation_rest";
                depth=1+heard.depth();
            }
            if(now<box.nextReply||reply.isEmpty()&&now<box.nextCall)return "nearby_cooldown";
            box.pending=new Expectation(operation,other,world,seats.seat(p).generation(),
                    Math.min(expires,now+3000),hash,reply,depth);
            return "expected";
        }catch(RuntimeException invalid){return "invalid_chat_expectation";}
    }

    static boolean addressesAccount(String line){return NAME.matcher(line).find();}
    private static String original(ChatEvent e){return TEXT.serialize(e.originalMessage()).strip();}
    private static String raw(ChatEvent e){return e.signedMessage().message().strip();}
    private static String plain(ChatEvent e){return TEXT.serialize(e.message()).strip();}
    private static boolean local(String s) {
        return !s.isBlank()&&s.codePointCount(0,s.length())<=160&&!s.startsWith("!")&&!s.startsWith("！")
            &&!s.startsWith("/")&&!s.startsWith("／")&&s.codePoints().noneMatch(ch ->
                Character.isISOControl(ch)||Character.getType(ch)==Character.FORMAT||ch=='§');
    }

    // Runs after QidengCommons. Never add a viewer, un-cancel or send the message here.
    @EventHandler(priority=EventPriority.HIGHEST)
    public void guard(ChatEvent e) {
        Player p=e.getPlayer();
        if(!seats.managed(p.getUniqueId()))return;
        var box=boxes.get(p.getUniqueId());
        Expectation plan=box==null?null:box.pending;
        if(plan==null){e.setCancelled(true);return;}
        box.pending=null;
        processing.put(e,plan);
        if(e.isCancelled()||!matches(e,plan))e.setCancelled(true);
    }
    private boolean matches(ChatEvent e,Expectation plan){
        var p=e.getPlayer();
        if(!enabled(p)||seats.seat(p).generation()!=plan.generation()||plan.until()<=System.currentTimeMillis()
                ||!p.getWorld().getUID().equals(plan.world())||!visible(p,plan.target())||!e.viewers().contains(plan.target()))
            return false;
        String line=raw(e);
        return local(line)&&line.equals(original(e))&&line.equals(plain(e))&&line.startsWith("@"+plan.target().getName()+" ")
                &&digest(line).equals(plan.digest());
    }
    @EventHandler(priority=EventPriority.MONITOR)
    public void observe(ChatEvent e) {
        var p=e.getPlayer();
        Expectation plan=processing.remove(e);
        if(!Bukkit.isPrimaryThread()||!Bukkit.getPluginManager().isPluginEnabled("QidengCommons"))return;
        if(seats.managed(p.getUniqueId())&&plan==null)return;
        if(e.isCancelled()||plan!=null&&!matches(e,plan)){
            if(plan!=null&&e.isCancelled())
                channel.record(p,"chat_sent",true,Map.of("operationId",plan.operation(),"listenerUuid",plan.target().getUniqueId()));
            return;
        }
        // Commons strips ! and ！ from shouts. A modified or rerouted line must never wake a model.
        String line=plain(e);
        if(!local(line)||!line.equals(raw(e))||!line.equals(original(e)))return;
        final long now=System.currentTimeMillis();
        var message=UUID.randomUUID().toString();
        var matcher=NAME.matcher(line);
        String mention=matcher.find()?matcher.group(1):"";
        if(mention.isEmpty())return;
        if(plan!=null){
            var box=boxes.get(p.getUniqueId());
            if(box==null)return;
            if(!plan.replyTo().isEmpty())box.received.remove(plan.replyTo());
            box.nextReply=now+4000;
            box.nextCall=now+15000;
            channel.record(p,"chat_sent",false,Map.of("operationId",plan.operation(),"messageId",message,
                    "listenerUuid",plan.target().getUniqueId(),"scope","nearby","replyTo",plan.replyTo()));
        }
        for(var audience:e.viewers()){
            if(!(audience instanceof Player listener)||listener==p||!enabled(listener)||!nearby(p,listener))continue;
            boolean addressed=plan==null?listener.getName().equalsIgnoreCase(mention):listener==plan.target();
            if(!addressed)continue; // Other listeners see their normal public chat only.
            var data=new LinkedHashMap<String,Object>();
            data.put("scope","nearby");
            data.put("messageId",message);
            data.put("speakerUuid",p.getUniqueId());
            data.put("speakerName",p.getName());
            data.put("speakerKind",plan==null?"player":"hosted_player");
            data.put("listenerUuid",listener.getUniqueId());
            data.put("worldKey",p.getWorld().getKey().toString());
            data.put("worldUuid",p.getWorld().getUID());
            data.put("addressed",addressed);
            data.put("text",line);
            data.put("expiresAt",now+RETAIN_MS);
            // Only expose position already visible in the same player's ordinary scene.
            if(Scene.visible(listener,p,12))data.put("position",Scene.xyz(p.getLocation()));
            int depth=plan==null?0:plan.depth();
            data.put("depth",depth);
            if(plan!=null&&!plan.replyTo().isEmpty())data.put("replyTo",plan.replyTo());
            channel.record(listener,"nearby_chat",false,data);
            Mailbox box=boxes.computeIfAbsent(listener.getUniqueId(),unused->new Mailbox());
            box.expire(now);
            while(box.received.size()>=16)box.received.remove(box.received.keySet().iterator().next());
            box.received.put(message,new Heard(p.getUniqueId(),listener.getWorld().getUID(),now,depth,plan==null?0:plan.generation()));
        }
    }
}
