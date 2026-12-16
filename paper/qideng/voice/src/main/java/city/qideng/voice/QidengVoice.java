package city.qideng.voice;

import city.qideng.session.Session;
import java.util.Arrays;
import java.util.Comparator;
import java.util.HashMap;
import java.util.List;
import java.util.Objects;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.Future;
import java.util.function.LongSupplier;
import net.kyori.adventure.text.Component;
import city.qideng.voice.FolkConversation.Nearby;
import org.bukkit.Bukkit;
import org.bukkit.NamespacedKey;
import org.bukkit.command.Command;
import org.bukkit.command.CommandSender;
import org.bukkit.entity.LivingEntity;
import org.bukkit.entity.Player;
import org.bukkit.entity.Villager;
import org.bukkit.event.EventHandler;
import org.bukkit.event.Listener;
import org.bukkit.event.player.PlayerChangedWorldEvent;
import org.bukkit.event.player.PlayerQuitEvent;
import org.bukkit.plugin.java.JavaPlugin;
import org.bukkit.permissions.Permission;
import org.bukkit.permissions.PermissionDefault;

public final class QidengVoice extends JavaPlugin implements Listener {
    private static final NamespacedKey SKY = new NamespacedKey("qideng", "sky");
    private static final Permission SPEAK = new Permission("voicechat.speak",PermissionDefault.TRUE);
    private static final Permission LISTEN = new Permission("voicechat.listen",PermissionDefault.TRUE);
    private final VoiceGate gate = new VoiceGate();
    private final Map<UUID, Turn> turns = new HashMap<>();
    private final Map<UUID, Talk> talks = new HashMap<>();
    private final VoicePanel panel = new VoicePanel(this);
    private int promptTick;
    private NamespacedKey preference;
    private boolean automatic;
    // Absent = normal play, 1 = listen only, 2 = disabled.
    private byte preference(Player p) {
        return p.getPersistentDataContainer().getOrDefault(preference,org.bukkit.persistence.PersistentDataType.BYTE,(byte)0);
    }
    private void prefer(Player p,int mode) {
        if(mode==0)p.getPersistentDataContainer().remove(preference);
        else p.getPersistentDataContainer().set(preference,org.bukkit.persistence.PersistentDataType.BYTE,(byte)mode);
    }
    private boolean listen(Player p) {
        if(!automatic || !ready() || !Session.ready(p) || p.isDead() || p.getGameMode()==org.bukkit.GameMode.SPECTATOR
                || !p.hasPermission("qideng.voice.use") || !p.hasPermission(LISTEN)
                || preference(p)==2 || !connected(p)) return false;
        UUID id=p.getUniqueId();
        gate.bind(p,id);
        gate.join(id);
        return gate.allowed(id,connection(id),0);
    }
    /** Only a registered body actually clicked in reach. No input for passers-by or trade windows. */
    public boolean greet(Player p,LivingEntity body,long generation) {
        if(Thread.currentThread()!=serverThread || !isEnabled() || !listen(p) || preference(p)!=0
                || !p.hasPermission(SPEAK) || generation<=0 || distance(p,body)>16) return false;
        var id=p.getUniqueId();
        var old=talks.get(id);
        if(old!=null && !old.nearby && old.direct==null) return false;
        var service=provider(SkySpeech.class,"QidengSkyVoice");
        try {
            var here=scene(p,service,false);
            var target=here.gaze;
            if(target==null || target.body()!=body || target.generation()!=generation) return false;
            if(old!=null)cancel(id);
            var call=new Talk(p,service,new Scene(List.of(target),target,null),false);
            call.direct=target;
            call.until=System.nanoTime()+30_000_000_000L;
            service.prepareInput();
            service.prepareOutput();
            gate.start(id,call.input);
            talks.put(id,call);
            p.sendMessage(Component.text("正在和"+target.name()+"私聊，30 秒内仅本机转写，不留录音。转身退出。",VoicePanel.TEXT)
                .append(VoicePanel.stop()));
            return true;
        } catch(RuntimeException | LinkageError unavailable) {
            cancel(id); return false;
        }
    }
    public boolean greeting(Player p,LivingEntity speaker,long generation) {
        if(Thread.currentThread()!=serverThread || !isEnabled()) return false;
        var t=talks.get(p.getUniqueId());
        return t!=null && t.direct!=null && t.direct.body()==speaker && t.direct.generation()==generation
            && t.player==p && t.eligible() && System.nanoTime()<t.until;
    }
    public void finishGreeting(Player p) {
        var t=talks.get(p.getUniqueId());
        if(t!=null && t.direct!=null)cancel(p.getUniqueId());
    }
    private Thread serverThread;
    private Audio audio;
    private boolean replies;
    private long submitted, stopped, failed, clauses;
    private long firstFrameMs = -1;

    @Override public void onEnable() {
        serverThread = Thread.currentThread();
        preference=new NamespacedKey(this,"resident_audio");
        automatic=getConfig().getBoolean("automatic",true);
        var plugins = getServer().getPluginManager();
        plugins.registerEvents(this, this);
        if (plugins.isPluginEnabled("voicechat")) {
            try {
                audio = new Svc(gate);
            } catch (RuntimeException | LinkageError e) {
                getLogger().warning("QDVOICE SVC unavailable, keeping text");
            }
        }
        if (plugins.isPluginEnabled("QidengResidents")) {
            try {
                plugins.registerEvents(new ResidentReplies(this, plugins.getPlugin("QidengResidents")), this);
                replies = true;
            } catch (RuntimeException | LinkageError e) {
                getLogger().warning("QDVOICE resident API unavailable, keeping text");
            }
        }
        if (audio != null) Bukkit.getScheduler().runTaskTimer(this, this::tick, 1, 1);
        getLogger().info("QDVOICE registered=" + (audio != null) + " residents=" + replies
                + " opt_in=false capture=false text=true automatic="+automatic);
    }

    @Override public void onDisable() {
        Bukkit.getScheduler().cancelTasks(this);
        for (UUID id : List.copyOf(talks.keySet())) cancel(id);
        for (UUID id : List.copyOf(turns.keySet())) stop(id);
        gate.clear();
        panel.clear();
        if (audio != null) audio.close();
        getLogger().info("QDVOICE closed active=" + turns.size());
    }

    @EventHandler public void quit(PlayerQuitEvent event) {
        var id = event.getPlayer().getUniqueId();
        cancel(id);
        gate.forget(id);
        panel.leave(id);
    }

    @EventHandler public void world(PlayerChangedWorldEvent event) {
        var id = event.getPlayer().getUniqueId();
        if (talking(event.getPlayer())) event.getPlayer().sendMessage("已离开居民私聊。请停顿半秒后再使用普通语音。");
        cancel(id);
        gate.leave(id);
        panel.leave(id);
    }

    private boolean ready() { return audio != null && audio.ready(); }

    private VoiceGate.Connection connection(UUID id) {
        try {
            return ready() ? audio.connection(id) : null;
        } catch (RuntimeException | LinkageError error) {
            return null;
        }
    }

    @Override public boolean onCommand(CommandSender sender, Command cmd, String label, String[] args) {
        if (sender instanceof Player player && !Session.ready(player)) return true;
        if (sender instanceof Player player && NearbyCaptions.command(player,args)) return true;
        String op = args.length == 0 ? "status" : args[0];
        if (args.length > 1) return false;
        if (op.equals("codec") && sender.hasPermission("qideng.voice.codec")) {
            if (!ready()) sender.sendMessage("QDVOICE codec=UNAVAILABLE text=true");
            else {
                try {
                    audio.probe(message -> getLogger().info(message));
                    sender.sendMessage("QDVOICE codec=QUEUED");
                } catch (RuntimeException e) {
                    sender.sendMessage("QDVOICE codec=BUSY");
                }
            }
            return true;
        }
        if (!(sender instanceof Player p)) {
            sender.sendMessage("QDVOICE ready=" + ready() + " residents=" + replies + " active=" + turns.size()
                    + " submitted=" + submitted + " stopped=" + stopped + " failed=" + failed
                    + " last_first_frame_ms=" + firstFrameMs + " capture=" + !talks.isEmpty() + " text=true clauses="+clauses
                    + " private="+talks.values().stream().filter(t->!t.nearby).count()
                    + " focused="+talks.values().stream().filter(t->t.nearby && t.scene.gaze!=null).count());
            return true;
        }
        var id = p.getUniqueId();
        if(op.equals("panel")) { openPanel(p); return true; }
        if(op.equals("pause")) { panel.invalidate(id); select(p,"stop"); return true; }
        if(List.of("on","off","mute","unmute","talk","stop").contains(op)) panel.invalidate(id);
        if (talking(p) && List.of("on", "off", "mute", "stop").contains(op))
            p.sendMessage("已结束居民私聊。请停顿半秒后再使用普通语音。");
        switch (op) {
            case "on" -> {
                prefer(p,1);
                cancel(id);
                if (!p.hasPermission("qideng.voice.use")) { gate.leave(id); break; }
                gate.bind(p, id);
                gate.join(id);
                if (p.hasPermission(LISTEN) && gate.allowed(id, connection(id), 0)) {
                    SkySpeech local = provider(SkySpeech.class, "QidengSkyVoice");
                    if (local != null) local.prepareOutput();
                }
                p.sendMessage(Component.text("本次会话只听居民与已绑定伙伴的私人语音。", VoicePanel.TEXT)
                    .append(VoicePanel.entry(" 〔语音交谈〕")));
            }
            case "talk" -> talk(p,true);
            case "off" -> { prefer(p,2); cancel(id); gate.leave(id); }
            case "mute" -> { cancel(id); gate.mute(id); }
            case "unmute" -> gate.unmute(id);
            case "stop" -> cancel(id);
            case "test" -> {
                p.sendMessage("【文字】茶摊的铃响了。");
                if (gate.allowed(id, connection(id), 0)) {
                    Villager nearest = p.getNearbyEntities(12, 12, 12).stream()
                            .filter(Villager.class::isInstance).map(Villager.class::cast)
                            .filter(v -> p.canSee(v) && distance(p, v) <= 144)
                            .min(Comparator.comparingDouble(v -> distance(p, v))).orElse(null);
                    if (nearest == null || !play(p, nearest, 0, () -> 0, "", true)) {
                        p.sendMessage("附近没有可用的村民声源，保留文字。");
                    }
                }
            }
            case "status" -> {}
            default -> { return false; }
        }
        p.sendMessage("QDVOICE state=" + gate.state(id, connection(id)) + " active="
                + turns.containsKey(id) + " text=true talk=" + talking(p));
        return true;
    }

    public boolean talking(Player player) {
        if(Thread.currentThread()!=serverThread) return false;
        var t=talks.get(player.getUniqueId());
        return t!=null && !t.nearby;
    }

    /** A passive SVC connection must not block spontaneous lines or text dialogue. */
    public boolean inConversation(Player p) {
        if(Thread.currentThread()!=serverThread || !isEnabled()) return false;
        UUID id=p.getUniqueId();
        return turns.containsKey(id) || engaged(id)!=null;
    }

    private Talk engaged(UUID id) {
        var t=talks.get(id);
        return t!=null && (!t.nearby || t.input.collecting() || System.nanoTime()<t.busyUntil) ? t:null;
    }

    public void openPanel(Player p) {
        if(Thread.currentThread()!=serverThread || !isEnabled() || !Session.ready(p)) return;
        var c=connection(p.getUniqueId());
        String state=gate.state(p.getUniqueId(),c);
        if(state.equals("OPT_OUT") && !connected(p)) state=c!=null && c.grouped()?"GROUP":"NO_VOICE";
        panel.show(p,state,talking(p),automatic,preference(p));
    }

    void select(Player p,String choice) {
        var id=p.getUniqueId();
        if(choice.equals("captions")) {
            NearbyCaptions.command(p,new String[]{"captions",NearbyCaptions.hidden(p)?"on":"off"});
            openPanel(p);
            return;
        }
        if(choice.equals("unmute")) {
            gate.unmute(id);
            openPanel(p);
            return;
        }
        if(choice.equals("stop") || choice.equals("off")) {
            cancel(id);
            if(choice.equals("off")) {prefer(p,2);gate.leave(id);}
            p.sendMessage(Component.text("已结束居民私聊。请停顿半秒后再使用普通语音。", VoicePanel.TEXT)
                .append(VoicePanel.entry(" 〔语音设置〕")));
            return;
        }
        if(!p.hasPermission("qideng.voice.use") || !p.hasPermission(LISTEN) || p.isDead()
                || p.getGameMode()==org.bukkit.GameMode.SPECTATOR || !connected(p)) {
            p.sendMessage(Component.text("请先连接语音、退出小组并解除静音。",VoicePanel.TEXT)
                .append(VoicePanel.entry(" 〔重新查看〕")));
            return;
        }
        var service=provider(SkySpeech.class,"QidengSkyVoice");
        if(service==null || !ready()) {
            p.sendMessage("本机语音暂不可用。看向居民或叫名字打字就能聊天。");
            return;
        }
        String previous=gate.state(id,connection(id));
        prefer(p,choice.equals("listen")?1:0);
        gate.bind(p,id);
        gate.join(id);
        if(choice.equals("auto")) {
            cancel(id);p.sendMessage("已恢复附近语音、字幕和角色播报。");return;
        }
        if(choice.equals("talk")) {
            talk(p,false);
            if(!talks.containsKey(id) && !previous.equals("READY")) gate.leave(id);
        } else {
            cancel(id);
            service.prepareOutput();
            p.sendMessage(Component.text("仅收听居民和伙伴的回答。没有开启转写。",VoicePanel.TEXT)
                .append(VoicePanel.entry(" 〔语音设置〕")));
        }
    }

    private boolean connected(Player p) {
        var c=connection(p.getUniqueId());
        return c!=null && c.installed() && c.connected() && !c.disabled() && !c.grouped() && c.range()>0
                && !gate.state(p.getUniqueId(),c).equals("MUTED");
    }

    private void talk(Player player,boolean legacy) {
        UUID id = player.getUniqueId();
        cancel(id);
        if (!gate.allowed(id, connection(id), 0) || !player.hasPermission("qideng.voice.use")) {
            player.sendMessage(Component.text("请先连接语音、退出小组并解除静音。", VoicePanel.TEXT)
                .append(VoicePanel.entry(" 〔语音交谈〕")));
            return;
        }
        if (!player.hasPermission(SPEAK) || !player.hasPermission(LISTEN)) {
            player.sendMessage("当前账号缺少语音发言或收听权限。未开启转写，仍可打字交谈。");
            return;
        }
        try {
            SkySpeech service = provider(SkySpeech.class,"QidengSkyVoice");
            Scene scene = scene(player,service,legacy);
            if (scene.nearby.isEmpty()) {
                player.sendMessage(Component.text("本机对话暂不可用，或身边没有可见居民。未开启转写。",VoicePanel.TEXT)
                    .append(VoicePanel.entry(" 〔重新查看〕")));
                return;
            }
            service.prepareOutput();
            service.prepareInput();
            var talk = new Talk(player,service,scene,legacy);
            gate.start(id,talk.input);
            talks.put(id,talk);
            player.sendMessage(Component.text((player.getWorld().getKey().equals(SKY)?"已同意本次浮岛私聊。":"已同意本次居民私聊与本机推理。")
                    + "看向居民或自己的伙伴，也可以先叫名字。每句最多 6 秒，仅本机转写，不保存录音。"
                    + "私聊期间不发给附近玩家。说“结束私聊”或点这里",VoicePanel.TEXT)
                    .append(VoicePanel.stop()));
        } catch (RuntimeException | LinkageError error) {
            cancel(id);
            player.sendMessage("无法开启私人语音，保留文字。");
        }
    }

    private record Scene(List<Nearby> nearby,Nearby gaze,Nearby companion) {
        static final Scene EMPTY = new Scene(List.of(),null,null);
        Scene retain(Scene next) {
            if(this.equals(next)) return this;
            return new Scene(nearby.stream().filter(next.nearby::contains).toList(),
                    Objects.equals(gaze,next.gaze)?gaze:null,
                    Objects.equals(companion,next.companion)?companion:null);
        }
        Scene within(Player player,double range) {
            if(range>=8 || nearby.isEmpty()) return this;
            var heard=nearby.stream().filter(n->distance(player,n.body())<=range*range).toList();
            return new Scene(heard,gaze!=null && heard.contains(gaze)?gaze:null,
                    companion!=null && heard.contains(companion)?companion:null);
        }
        Nearby speaker(VoiceAddress address) {
            if(address.name().isEmpty()) return gaze;
            if(address.name().equals("伙伴")) return companion;
            Nearby result=null;
            for(var n:nearby) if(n.name().equals(address.name())) {
                if(result!=null) return null;
                result=n;
            }
            return result;
        }
    }

    private Scene scene(Player p,SkySpeech service,boolean legacy) {
        return scene(p,service,legacy,false);
    }

    private Scene scene(Player p,SkySpeech service,boolean legacy,boolean nearby) {
        if(service==null || !Session.ready(p) || p.isDead()
                || p.getGameMode()==org.bukkit.GameMode.SPECTATOR) return Scene.EMPTY;
        var c=connection(p.getUniqueId());
        if(c==null || c.grouped() || !(c.range()>0)) return Scene.EMPTY;
        double range=Math.min(8,c.range());
        var speakers=new java.util.ArrayList<>(service.nearbySpeakers(p));
        var binding=provider(CompanionBinding.class,"QidengAgents");
        var own=binding==null?null:binding.nearby(p);
        if(own!=null&&own.generation()>0&&own.body()!=null&&own.name()!=null&&own.body().getWorld()==p.getWorld()
                &&p.canSee(own.body())&&binding.generation(p,own.body())==own.generation())speakers.add(own);
        var candidates=speakers.stream()
            .filter(n->n.generation()>0 && !(n.body() instanceof Player) && n.body().isTrackedBy(p)
                && distance(p,n.body())<=range*range && p.hasLineOfSight(n.body()))
            .sorted(Comparator.comparing(n->n.body().getUniqueId())).toList();
        if(candidates.isEmpty()) return Scene.EMPTY;
        var eye=p.getEyeLocation();
        var forward=eye.getDirection();
        var known=legacy?service.nearest(p):null;
        double best=Double.MAX_VALUE;
        Nearby focus=null;
        var natural=new VoiceGate.Focus<Nearby>();
        for(var n:candidates) {
            if(known==n.body()) { focus=n; break; }
            var ray=n.body().getEyeLocation().toVector().subtract(eye.toVector());
            double d=ray.lengthSquared();
            double dot=d<.001?-1:ray.normalize().dot(forward);
            if(nearby) {
                natural.consider(n,distance(p,n.body()),dot,n.equals(own));
                continue;
            }
            double score=(1-dot)*400+d*.03;
            if(dot>=.958 && score<best) { best=score; focus=n; }
        }
        if(nearby) {
            var feet=p.getLocation();
            boolean company=!p.getWorld().getNearbyPlayers(feet,8,other->
                    other!=p && !other.hasMetadata("NPC") && !other.isDead()
                    && other.getGameMode()!=org.bukkit.GameMode.SPECTATOR && p.canSee(other)
                    && feet.distanceSquared(other.getLocation())<=64).isEmpty();
            focus=natural.choose(company);
        }
        return new Scene(candidates,focus,own!=null&&candidates.contains(own)?own:null);
    }

    private void cancel(UUID id) {
        panel.invalidate(id);
        Talk talk = talks.remove(id);
        gate.stopInput(id);
        stop(id);
        if (talk != null) {
            talk.clearWaiting();
            try { talk.service.cancel(id); }
            catch (RuntimeException | LinkageError ignored) { failed++; }
        }
    }

    public record Address(LivingEntity speaker,String words) {}

    public boolean pending(Player p,SkySpeech origin,UUID utterance) {
        if(Thread.currentThread()!=serverThread || !isEnabled() || utterance==null) return false;
        var t=talks.get(p.getUniqueId());
        return t!=null && t.player==p && t.service==origin && utterance.equals(t.pending)
                && (t.nearby || !t.input.hasBegun() && !t.captured.nearby.isEmpty()) && t.eligible();
    }

    /** Called by the registered local recognizer on the main thread, at most once per utterance. */
    public Address resolve(Player p,SkySpeech origin,UUID utterance,String words) {
        if(!pending(p,origin,utterance)) return null;
        var t=talks.get(p.getUniqueId());
        t.pending=null;
        t.deferred=null;
        var recipients=t.recipients;
        t.recipients=null;
        if(t.nearby) t.busyUntil=0;
        if(words==null || words.isBlank() || words.length()>240
                || words.chars().anyMatch(Character::isISOControl)) return null;
        // Plain system messages only. No Player.chat(), commands, TTS loop or log copy.
        if(recipients!=null) recipients.send(utterance,words);
        if(t.nearby && !t.input.collecting()) {
            var town=provider(FolkConversation.class,"QidengSociety");
            if(town!=null && town.askDirections(p,words))return null;
        }
        if(t.nearby && (t.captured.nearby.isEmpty() || t.input.collecting())) return null;
        var names=new java.util.HashSet<>(origin.speakerNames());
        var personal=t.captured.companion();
        names.add("伙伴");
        if(personal!=null)names.add(personal.name());
        var address=VoiceAddress.parse(words,names);
        if(address.stop()) {
            panel.invalidate(p.getUniqueId());
            select(p,address.off()?"off":"stop");
            return null;
        }
        var speaker=t.captured.speaker(address);
        if(speaker==null || address.question().isBlank()) {
            if(t.nearby) return null;
            p.sendMessage(Component.text("没认出你在叫谁。请看向身边的居民，或先说出名字。",VoicePanel.TEXT)
                .append(VoicePanel.stop()));
            return null;
        }
        t.selected=speaker;
        t.named=!address.name().isEmpty();
        if(!addressed(p,speaker.body()))return null;
        if(t.nearby) t.busyUntil=System.nanoTime()+12_000_000_000L;
        else p.sendMessage(Component.text("「近聊 · 我 → "+speaker.name()+"」",VoicePanel.TEAL)
                .append(Component.text(words,VoicePanel.TEXT)));
        if(speaker.equals(personal)){
            var binding=provider(CompanionBinding.class,"QidengAgents");
            if(binding!=null&&speaker.generation()==binding.generation(p,speaker.body())){
                // No second dispatch into a public resident or an island role.
                t.responding=true;
                t.deferred=utterance;
                long expiry=System.nanoTime()+6_500_000_000L;
                try{binding.hear(p,speaker.body(),speaker.generation(),address.question(),reply->{
                    if(Thread.currentThread()!=serverThread||!isEnabled()||!utterance.equals(t.deferred))return;
                    t.deferred=null;
                    if(System.nanoTime()>=expiry||talks.get(p.getUniqueId())!=t||t.input.hasBegun()
                            ||t.selected!=speaker||!addressed(p,speaker.body())
                            ||binding!=provider(CompanionBinding.class,"QidengAgents")
                            ||binding.generation(p,speaker.body())!=speaker.generation())return;
                    boolean previous=t.responding;
                    t.responding=true;
                    try{reply.run();}finally{t.responding=previous;}
                });}
                finally{t.responding=false;}
            }
            return null;
        }
        return new Address(speaker.body(),address.question());
    }

    /** Dialogue providers recheck the same authorized, visible body on deferred replies. */
    public boolean addressed(Player p, LivingEntity speaker) {
        if(Thread.currentThread()!=serverThread || !isEnabled() || speaker==null) return false;
        var t=talks.get(p.getUniqueId());
        if(t==null || t.player!=p || t.selected==null || t.selected.body()!=speaker || !t.eligible()) return false;
        var now=scene(p,t.service,t.legacy,t.nearby);
        return t.named?now.nearby.contains(t.selected):t.selected.equals(now.gaze);
    }

    private final class Talk {
        final Player player;
        final SkySpeech service;
        final VoiceInput input;
        final boolean legacy, nearby;
        Scene scene, captured=Scene.EMPTY;
        Nearby selected, direct;
        long until;
        boolean named,responding;
        UUID epoch, pending, deferred;
        long nextRecognition, nextHint;
        long busyUntil;
        NearbyCaptions audience, recipients;
        Scene receiving=Scene.EMPTY;
        record Heard(short[] pcm, NearbyCaptions audience, Scene scene, long expires) {}
        Heard waiting;
        long deadline;

        void clearWaiting() {
            if(waiting!=null) Arrays.fill(waiting.pcm,(short)0);
            waiting=null;
            audience=recipients=null;
        }

        Talk(Player player, SkySpeech service, Scene scene, boolean legacy) {
            this(player,service,scene,legacy,false);
        }
        Talk(Player player, SkySpeech service, Scene scene, boolean legacy,boolean nearby) {
            this.player = player;
            this.service = service;
            this.legacy = legacy;
            this.nearby = nearby;
            this.scene = scene;
            this.input = new VoiceInput(audio.decoder(),nearby);
            this.epoch = UUID.randomUUID();
            input.renew(epoch,System.nanoTime());
        }
        boolean matches(LivingEntity speaker) {
            var chosen=selected!=null?selected:scene.gaze;
            return chosen!=null && chosen.body()==speaker;
        }
        boolean eligible() {
            var id=player.getUniqueId();
            return !input.revoked() && player.isOnline() && !player.isDead() && player==Bukkit.getPlayer(id)
                && player.getGameMode()!=org.bukkit.GameMode.SPECTATOR && Session.ready(player)
                && (!nearby || automatic && preference(player)==0)
                && player.hasPermission("qideng.voice.use") && player.hasPermission(SPEAK)
                && player.hasPermission(LISTEN) && service==provider(SkySpeech.class,"QidengSkyVoice")
                && gate.allowed(id,connection(id),0);
        }

        private void attend(Nearby n) {
            if(n==null || !(n.body() instanceof Villager)) return;
            var folk=provider(FolkConversation.class,"QidengSociety");
            if(folk!=null) folk.attending(player,n.body(),n.generation());
        }

        /** Ordinary SVC delivery stays live. A single recognition supplies the subtitle
         * and (only for a stable addressee) one game response. No ambient audio replay. */
        private boolean nearbyTurn(UUID id,long now) {
            var c=connection(id);
            if(c==null || c.grouped() || !(c.range()>0)) return false;
            boolean busy=input.collecting() || pending!=null || waiting!=null || now<busyUntil;
            Scene next=busy || promptTick%5==0 ? scene(player,service,false,true):scene;
            if(!busy && !turns.containsKey(id) && next.gaze!=null
                    && (!next.gaze.equals(scene.gaze) || now>=nextHint)) {
                nextHint=now+2_500_000_000L;
                player.sendActionBar(Component.text("附近语音 · "+next.gaze.name()+" 在听",VoicePanel.TEAL));
            }
            if(selected!=null && !(named?next.nearby.contains(selected):selected.equals(next.gaze))) {
                selected=null;
                deferred=null;
                busyUntil=0;
            }
            if(pending!=null) {
                captured=captured.retain(next);
                if(recipients!=null) recipients.retain(c.range());
                if(now>=deadline) {
                    pending=null;
                    recipients=null;
                    busyUntil=0;
                    service.cancel(id);
                }
            }
            if(waiting!=null) {
                waiting.audience.retain(c.range());
                if(now>=waiting.expires) {
                    Arrays.fill(waiting.pcm,(short)0);
                    waiting=null;
                } else if(!waiting.scene.equals(next)) {
                    waiting=new Heard(waiting.pcm,waiting.audience,waiting.scene.retain(next),waiting.expires);
                }
            }
            boolean began;
            double range;
            synchronized(input) {
                if(input.revoked() || talks.get(id)!=this) return false;
                input.renew(epoch,now);
                began=input.began();
                range=Math.min(c.range(),input.range());
            }
            if(began) {
                selected=null;
                deferred=null;
                captured=Scene.EMPTY; // Never answer the previous question over the new one.
                busyUntil=0;
                if(waiting!=null) waiting=new Heard(waiting.pcm,waiting.audience,Scene.EMPTY,waiting.expires);
                audience=new NearbyCaptions(player,range);
                receiving=scene.retain(next).within(player,range);
                stop(id);
                if(!audience.empty() || !receiving.nearby.isEmpty()) service.prepareInput();
                if(!receiving.nearby.isEmpty()) service.prepareOutput();
                attend(receiving.gaze);
            }
            scene=next;
            if(audience!=null) {
                // The SVC thread can publish a quieter frame between ticks. Read
                // the final radius and seal the PCM in one critical section.
                short[] pcm;
                boolean collecting;
                synchronized(input) {
                    if(input.revoked() || input.hasBegun()) return !input.revoked();
                    range=Math.min(range,input.range());
                    pcm=input.poll(epoch,now);
                    collecting=input.collecting();
                }
                try {
                    receiving=receiving.retain(next).within(player,range);
                    audience.retain(range);
                    if(pcm!=null && pcm.length>=9600 && (!audience.empty() || !receiving.nearby.isEmpty()) && waiting==null) {
                        waiting=new Heard(pcm,audience,receiving,now+14_000_000_000L);
                        pcm=null;
                    } else if(!collecting && !audience.empty() && (pcm==null || waiting!=null || pcm.length<9600)) {
                        player.sendActionBar(Component.text("刚才没听清，请再说一次。",VoicePanel.MUTED));
                    }
                } finally {
                    if(pcm!=null) Arrays.fill(pcm,(short)0);
                }
                if(!collecting) audience=null;
            }
            if(waiting!=null && pending==null) {
                synchronized(input) {
                    if(input.revoked()) return false;
                    var segment=waiting;
                    waiting=null;
                    captured=segment.scene;
                    recipients=segment.audience;
                    pending=UUID.randomUUID();
                    deadline=now+14_000_000_000L;
                    busyUntil=deadline;
                    try { service.listen(player,pending,segment.pcm); }
                    catch(RuntimeException | LinkageError error) {
                        Arrays.fill(segment.pcm,(short)0);
                        throw error;
                    }
                }
            }
            return !input.revoked();
        }

        boolean refresh() {
            UUID id = player.getUniqueId();
            if (!eligible()) return false;
            if (nearby) return nearbyTurn(id,System.nanoTime());
            var next=scene(player,service,legacy);
            long now = System.nanoTime();
            if(direct!=null) {
                if(now>=until || !direct.equals(next.gaze) || distance(player,direct.body())>16) return false;
                next=scene;
            }
            // An utterance can only lose possible addressees. A passer-by can neither steal
            // the answer nor interrupt a conversation between two other people.
            boolean began, lost;
            synchronized(input) {
                began=input.began();
                if(began) captured=scene;
                boolean hadTarget=!captured.nearby.isEmpty();
                if(hadTarget && !scene.equals(next)) captured=captured.retain(next);
                lost=hadTarget && captured.nearby.isEmpty();
                if(lost || scene.nearby.isEmpty()!=next.nearby.isEmpty())
                    epoch=next.nearby.isEmpty()?null:UUID.randomUUID();
                input.renew(epoch,now);
            }
            if (began || lost || selected!=null && !(named?next.nearby.contains(selected):selected.equals(next.gaze))) {
                selected=null;
                deferred=null;
                named=false;
                pending=null;
                stop(id);
                service.cancel(id);
            }
            scene=next;
            if(now>=nextHint) {
                nextHint=now+5_000_000_000L;
                String hint=scene.nearby.isEmpty()?"身边没有居民，未转写":scene.gaze==null?"请先叫名字":scene.gaze.name();
                player.sendActionBar(Component.text("居民私聊 · "+hint+"　说「结束私聊」退出",VoicePanel.MUTED));
            }
            // Serialize handoff against the network thread revoking this single listener.
            synchronized (input) {
                if (input.revoked() || talks.get(id) != this) return false;
                if (input.hasBegun()) return true;
                short[] pcm = input.poll(epoch, now);
                if (pcm != null) {
                    try {
                        if(now>=nextRecognition) {
                            nextRecognition=now+500_000_000L;
                            pending=UUID.randomUUID();
                            service.listen(player,pending,pcm);
                            pcm=null; // The local provider owns the array after a successful handoff.
                        }
                    } finally {
                        if (pcm != null) Arrays.fill(pcm, (short) 0);
                    }
                }
            }
            return !input.revoked();
        }
    }

    private static double distance(Player p, LivingEntity body) {
        if (!p.isOnline() || !Session.ready(p) || !p.hasPermission("qideng.voice.use") || !p.hasPermission(LISTEN)
                || !body.isValid() || body.isDead() || (body instanceof Player speaker && !Session.ready(speaker))
                || p.getWorld() != body.getWorld() || !p.canSee(body)) return Double.POSITIVE_INFINITY;
        return p.getLocation().distanceSquared(body.getLocation());
    }

    boolean play(Player p, LivingEntity body, long generation, LongSupplier liveGeneration,
                 String line, boolean test) {
        // Native greetings and private chat must use the same registered body and voice.
        if (!test && Thread.currentThread()==serverThread && body instanceof org.bukkit.entity.Villager
                && liveGeneration.getAsLong()==generation) {
            var folk=provider(FolkConversation.class,"QidengSociety");
            if (folk!=null && provider(CompanionCast.class,"QidengSkyVoice")!=null) {
                long epoch=folk.generation(p,body);
                return epoch>0 && replyFolk(p,body,epoch,folk.voiceFor(p,body,epoch),line);
            }
        }
        if (Thread.currentThread() != serverThread) return false;
        SpeechSynthesizer synth = test ? null : Bukkit.getServicesManager().load(SpeechSynthesizer.class);
        return play(p, body, generation, liveGeneration, synth == null ? "" : line,
                synth == null ? Audio::chime : synth, 3_000);
    }

    /** Private island response. Only the supplied local renderer runs on a worker. */
    public boolean reply(Player p, LivingEntity npc, String line, SpeechSynthesizer synth) {
        if (Thread.currentThread() != serverThread || !isEnabled() || p == null || npc == null
                || !p.getWorld().getKey().equals(SKY) || npc instanceof Player
                || synth == null || line == null || line.isBlank()) return false;
        return play(p, npc, 0, () -> npc.isValid() ? 0 : -1, line, synth, 12_000);
    }

    /** Read one complete island story on a single revocable channel. */
    public boolean replyIslandStory(Player p, LivingEntity npc, String line, SpeechSynthesizer synth) {
        if (Thread.currentThread() != serverThread || !isEnabled() || p == null || npc == null
                || !p.getWorld().getKey().equals(SKY) || !(npc instanceof org.bukkit.entity.Mannequin)
                || npc.getWorld() != p.getWorld() || !npc.isValid() || !npc.isTrackedBy(p)
                || !p.canSee(npc) || !p.hasLineOfSight(npc)
                || synth == null || line == null || line.isBlank() || line.length() > 96) return false;
        LongSupplier current=()-> {
            var talk=engaged(p.getUniqueId());
            if(talk!=null && !talk.matches(npc)) return -1;
            return p.isOnline() && !p.isDead() && p.getGameMode()!=org.bukkit.GameMode.SPECTATOR
                && p.hasPermission("qideng.travel") && npc.isValid() && npc.getWorld()==p.getWorld()
                && npc.isTrackedBy(p) && distance(p,npc)<=64 && p.hasLineOfSight(npc) ? 0 : -1;
        };
        return play(p, npc, 0, current, Phrases.split(line), synth, 12_000);
    }

    private static <T> T provider(Class<T> type, String pluginName) {
        var registration = Bukkit.getServicesManager().getRegistration(type);
        if (registration == null || !registration.getPlugin().isEnabled()
                || registration.getPlugin() != Bukkit.getPluginManager().getPlugin(pluginName)) return null;
        return registration.getProvider();
    }

    /**
     * A short local line for one consenting owner. No nearby broadcast, microphone or remote renderer.
     * True means accepted by the encoder. The binding and voice ticket must remain live through playback.
     */
    public boolean replyCompanion(Player owner, LivingEntity companion, long generation, String role, String line) {
        if (Thread.currentThread() != serverThread || !isEnabled() || !ready() || owner == null
                || !(companion instanceof org.bukkit.entity.Mob) || generation <= 0
                || role == null || !role.matches("[a-z][a-z0-9_]{1,15}")
                || line == null || line.isBlank() || line.length() > 96 || line.chars().anyMatch(Character::isISOControl)
                || turns.containsKey(owner.getUniqueId())) return false;
        var privateTalk=engaged(owner.getUniqueId());
        // During capture only a direct, resolved answer may start playback. Never a reminder.
        if(privateTalk!=null&&(!privateTalk.responding||!addressed(owner,companion)))return false;
        var binding = provider(CompanionBinding.class, "QidengAgents");
        var cast = provider(CompanionCast.class, "QidengSkyVoice");
        if (binding == null || cast == null) return false;
        LongSupplier current = () -> {
            if (binding != provider(CompanionBinding.class, "QidengAgents")
                    || cast != provider(CompanionCast.class, "QidengSkyVoice")
                    || owner != Bukkit.getPlayer(owner.getUniqueId()) || companion != Bukkit.getEntity(companion.getUniqueId())
                    || owner.isDead() || owner.getGameMode() == org.bukkit.GameMode.SPECTATOR
                    || owner.hasMetadata("NPC") || !Session.ready(owner)
                    || owner.getWorld() != companion.getWorld() || !owner.canSee(companion)
                    || !owner.hasLineOfSight(companion)
                    || (privateTalk!=null?talks.get(owner.getUniqueId()):engaged(owner.getUniqueId()))!=privateTalk
                    || privateTalk!=null&&!addressed(owner,companion)
                    || !binding.voice(owner,companion,generation,role)) return -1;
            return binding.generation(owner, companion);
        };
        try {
            if (current.getAsLong() != generation) return false;
            var synth = cast.personal(role);
            return synth != null && play(owner, companion, generation, current, Phrases.split(line), synth, 12_000);
        } catch (RuntimeException | LinkageError unavailable) {
            return false;
        }
    }

    /** Single listener and local cast only. Text never goes to an unregistered synthesizer. */
    public boolean replyFolk(Player p, LivingEntity speaker, long generation, String role, String line) {
        if (Thread.currentThread()!=serverThread || !isEnabled() || !ready() || p==null || generation<=0
                || !(speaker instanceof org.bukkit.entity.Villager) || line==null || line.isBlank()
                || line.length()>96 || line.chars().anyMatch(Character::isISOControl)) return false;
        var folk=provider(FolkConversation.class,"QidengSociety");
        var cast=provider(CompanionCast.class,"QidengSkyVoice");
        if(folk==null || cast==null || role==null || folk.playbackGeneration(p,speaker,role)!=generation) return false;
        LongSupplier current=()-> {
            if(folk!=provider(FolkConversation.class,"QidengSociety") || cast!=provider(CompanionCast.class,"QidengSkyVoice"))
                return -1;
            var turn=engaged(p.getUniqueId());
            if(turn!=null && !turn.matches(speaker)) return -1;
            return folk.playbackGeneration(p,speaker,role);
        };
        if(current.getAsLong()!=generation) return false;
        var synth=cast.select(role);
        return synth!=null && play(p,speaker,generation,current,Phrases.split(line),synth,12_000);
    }

    private boolean play(Player p, LivingEntity body, long generation, LongSupplier liveGeneration,
                         String line, SpeechSynthesizer synth, int synthesisLimitMs) {
        return play(p,body,generation,liveGeneration,List.of(line),synth,synthesisLimitMs);
    }

    private boolean play(Player p, LivingEntity body, long generation, LongSupplier liveGeneration,
                         List<String> lines, SpeechSynthesizer synth, int synthesisLimitMs) {
        var id = p.getUniqueId();
        stop(id);
        if (!ready() || turns.size() >= 12 || generation != liveGeneration.getAsLong()) return false;
        var ticket = gate.begin(id, body.getUniqueId(), generation, connection(id), distance(p, body));
        if (ticket == null) return false;
        try {
            var turn = new Turn(p, body, ticket, liveGeneration, synthesisLimitMs, lines, synth);
            turn.channel = audio.open(body, id, turn::authorized);
            turn.work = audio.encode(synth, lines.getFirst());
            turns.put(id, turn);
            return true;
        } catch (RuntimeException | LinkageError e) {
            gate.finish(ticket);
            failed++;
            return false;
        }
    }

    private void stop(UUID id) {
        Turn turn = turns.remove(id);
        if (turn != null) {
            gate.finish(turn.ticket);
            turn.work.cancel(true);
            stopped++;
        }
    }

    private void tick() {
        gate.expire(System.nanoTime());
        if(++promptTick>=40) promptTick=0;
        if(promptTick==0 || automatic && promptTick%5==0) {
            var service=provider(SkySpeech.class,"QidengSkyVoice");
            if(service!=null && ready()) for(var p:Bukkit.getOnlinePlayers()) {
                if(automatic) {
                    var id=p.getUniqueId();
                    if(talks.containsKey(id) || !listen(p)) continue;
                    if(!panel.prompted(p)) panel.welcome(p,preference(p)==1);
                    if(preference(p)!=0 || !p.hasPermission(SPEAK)) continue;
                    try {
                        var t=new Talk(p,service,scene(p,service,false,true),false,true);
                        gate.start(id,t.input);
                        talks.put(id,t);
                    } catch(RuntimeException | LinkageError unavailable) { failed++; }
                    continue;
                }
                if(!panel.prompted(p) && !talking(p) && Session.ready(p) && connected(p)
                        && p.hasPermission("qideng.voice.use") && p.hasPermission(LISTEN)
                        && gate.state(p.getUniqueId(),connection(p.getUniqueId())).equals("OPT_OUT"))
                    panel.prompt(p);
            }
        }
        for (Talk talk : List.copyOf(talks.values())) {
            try {
                if (talk.refresh()) continue;
            } catch (RuntimeException | LinkageError error) { failed++; }
            UUID id = talk.player.getUniqueId();
            if (talks.get(id) == talk) {
                cancel(id);
                if (!talk.nearby && talk.player.isOnline() && Session.ready(talk.player))
                    talk.player.sendMessage("居民私聊已结束。请停顿半秒后再使用普通语音。");
            }
        }
        if (turns.isEmpty()) return;
        for (Turn turn : List.copyOf(turns.values())) {
            try {
                if (turn.advance()) continue;
            } catch (Exception | LinkageError e) {
                failed++;
            }
            if (turns.get(turn.ticket.listener()) == turn) stop(turn.ticket.listener());
        }
    }

    private final class Turn {
        final Player listener;
        final LivingEntity body;
        final VoiceGate.Ticket ticket;
        final LongSupplier generation;
        final int synthesisLimitMs;
        final List<String> lines;
        final SpeechSynthesizer synth;
        int clause;
        long queued;
        final long start = System.nanoTime();
        Audio.Channel channel;
        Future<byte[][]> work;
        byte[][] frames;
        int index;
        boolean halfTick;
        long playbackStart;

        Turn(Player listener, LivingEntity body, VoiceGate.Ticket ticket, LongSupplier generation, int synthesisLimitMs,
             List<String> lines, SpeechSynthesizer synth) {
            this.listener = listener;
            this.body = body;
            this.ticket = ticket;
            this.generation = generation;
            this.synthesisLimitMs = synthesisLimitMs;
            this.lines=lines;
            this.synth=synth;
        }

        boolean authorized() {
            // The SVC channel filter may also be invoked off-thread. Do not query Bukkit there.
            return Thread.currentThread() == serverThread && gate.stillAllowed(ticket, listener.getUniqueId(),
                    body.getUniqueId(), generation.getAsLong(), connection(ticket.listener()),
                    distance(listener, body));
        }

        boolean advance() throws Exception {
            long elapsed = (System.nanoTime() - start) / 1_000_000;
            if (!authorized() || elapsed > 40000) return false;
            if (frames == null) {
                if (elapsed - queued > synthesisLimitMs) { failed++; return false; }
                if (!work.isDone()) return true;
                frames = work.get();
                playbackStart = elapsed;
                // Start at most one next phrase. Revocation cancels even prefetched audio.
                if(clause+1<lines.size()) {
                    queued=elapsed;
                    work=audio.encode(synth,lines.get(clause+1));
                }
            }
            if (elapsed - playbackStart > 7_000) return false;
            // 50 frames/second at 20 TPS. SVC's channel accesses Bukkit entities on send.
            int count = (halfTick = !halfTick) ? 3 : 2;
            for (int i = 0; i < count && index < frames.length; i++) {
                if (!gate.current(ticket)) return false;
                channel.send(frames[index]);
                if (index++ == 0) {
                    clauses++;
                    if(clause==0) {
                        submitted++;
                        firstFrameMs = elapsed;
                    }
                }
            }
            if (index < frames.length) return true;
            if(++clause<lines.size()) {
                index=0;
                frames=null;
                return true;
            }
            channel.flush();
            return false;
        }
    }
}
