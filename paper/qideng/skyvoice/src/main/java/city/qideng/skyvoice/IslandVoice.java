package city.qideng.skyvoice;

import city.qideng.voice.QidengVoice;
import city.qideng.voice.CompanionCast;
import city.qideng.voice.SkySpeech;
import city.qideng.voice.FolkConversation;
import java.io.*;
import java.nio.*;
import java.nio.file.*;
import java.util.*;
import java.util.concurrent.*;
import java.util.concurrent.atomic.AtomicBoolean;
import org.bukkit.*;
import org.bukkit.command.*;
import org.bukkit.entity.*;
import org.bukkit.plugin.ServicePriority;
import org.bukkit.plugin.java.JavaPlugin;
import org.qiandengji.hudpilot.SkyCity;
import org.qiandengji.hudpilot.SkyNarrator;
import static java.nio.charset.StandardCharsets.UTF_8;

/** Bukkit services bridge. Local ASR and TTS are optional, independent of login and world state. */
public final class IslandVoice extends JavaPlugin implements SkySpeech, SkyNarrator {
    private final ScheduledExecutorService timer=Executors.newSingleThreadScheduledExecutor(
            Thread.ofPlatform().daemon().name("skyvoice-timeout").factory());
    private final ThreadPoolExecutor input=new ThreadPoolExecutor(1,1,0,TimeUnit.SECONDS,
            new ArrayBlockingQueue<>(3),Thread.ofPlatform().daemon().name("skyvoice-asr").factory());
    private final Map<UUID,Request> pending=new HashMap<>();
    private final AtomicBoolean probing=new AtomicBoolean();
    private long nextOutput=Long.MIN_VALUE, nextInput=Long.MIN_VALUE;
    private SkyCity sky;
    private QidengVoice voice;
    private LocalPipe asr,tts;
    private PartnerStudio studio;
    private volatile boolean active;

    @Override public void onEnable() {
        Path dir=getDataFolder().toPath().toAbsolutePath();
        Path config=dir.resolve("local.properties");
        if (!Files.isRegularFile(config)) { getLogger().info("SKYVOICE local=false text=true"); return; }
        try (var file=Files.newBufferedReader(config,UTF_8)) {
            var paths=new Properties();
            paths.load(file);
            saveResource("server.py",true);
            saveResource("cast.tsv",true);
            asr=new LocalPipe(dir,paths,"asr",timer);
            tts=new LocalPipe(dir,paths,"tts",timer);
        } catch (IOException | RuntimeException ex) {
            getLogger().warning("SKYVOICE local=false check runtime paths, text=true");
            return;
        }
        sky=JavaPlugin.getPlugin(SkyCity.class);
        voice=JavaPlugin.getPlugin(QidengVoice.class);
        active=true;
        var services=Bukkit.getServicesManager();
        services.register(SkySpeech.class,this,this,ServicePriority.Normal);
        services.register(SkyNarrator.class,this,this,ServicePriority.Normal);
        if ("qiandeng".equals(tts.cast())) {
            studio=PartnerStudio.open(this,dir);
            services.register(CompanionCast.class,new CompanionCast(){
                @Override public city.qideng.voice.SpeechSynthesizer select(String role){
                    if (!active || role==null || !role.matches("linxi|suli|vera|mia|barton|allen|"
                            +"r(?:0[1-9]|1[0-2])|s[0-2][0-4](?:_[0-9a-f]{1,8})?|smith|armor|cleric|fletch|ward|flag|sheep")) return null;
                    return text->{
                        if(!active)throw new IOException("cast offline");
                        return speak(role,excerpt(text));
                    };
                }
                @Override public city.qideng.voice.SpeechSynthesizer personal(String role){
                    var fallback=select(role);
                    if(studio==null||fallback==null)return fallback;
                    return text->{
                        if(!active)throw new IOException("cast offline");
                        byte[] data=studio.render(role,text);
                        return data!=null?samples(data):fallback.render(text);
                    };
                }
            },this,ServicePriority.Normal);
        }
        getLogger().info("SKYVOICE local=true capture=false text=true cast="+tts.cast());
    }

    @Override public void onDisable() {
        active=false;
        Bukkit.getServicesManager().unregisterAll(this);
        for (UUID id:List.copyOf(pending.keySet())) cancel(id);
        input.shutdownNow();
        if (asr!=null) asr.close();
        if (studio!=null) studio.close();
        if (tts!=null) tts.close();
        timer.shutdownNow();
    }

    private FolkConversation folk() {
        var r=Bukkit.getServicesManager().getRegistration(FolkConversation.class);
        return r!=null && r.getPlugin().isEnabled()
            && r.getPlugin()==Bukkit.getPluginManager().getPlugin("QidengSociety")?r.getProvider():null;
    }
    // Main-thread gates select a worker. Start only the existing local process and let
    // server.py prepare its CPU sessions. No waveform, input request or synthetic line.
    private long prepare(LocalPipe worker,long after) {
        long now=System.nanoTime();
        if(!active || worker==null || now<after || worker.running()) return after;
        try {
            input.execute(()->{
                if(!active || worker.running()) return;
                try { worker.startWorker(); }
                catch(IOException | RuntimeException ignored) { /* Retry on the real utterance. */ }
            });
        } catch(RejectedExecutionException ignored) { /* No user work waits for a warmup slot. */ }
        return now+15_000_000_000L;
    }
    @Override public void prepareOutput() { nextOutput=prepare(tts,nextOutput); }
    @Override public void prepareInput() { nextInput=prepare(asr,nextInput); }
    @Override public LivingEntity nearest(Player p) {
        if(!active) return null;
        if(p.getWorld().getKey().equals(new NamespacedKey("qideng","sky"))) return sky.nearestActor(p);
        var service=folk();
        return service!=null?service.focus(p):null;
    }

    @Override public Collection<FolkConversation.Nearby> nearbySpeakers(Player p) {
        if(!active) return List.of();
        if(p.getWorld().getKey().equals(new NamespacedKey("qideng","sky"))) {
            var result=new ArrayList<FolkConversation.Nearby>();
            for(var role:sky.visibleCast(p)) {
                var entity=role.body();
                if(p.getLocation().distanceSquared(entity.getLocation())<=64 && p.hasLineOfSight(entity))
                    result.add(new FolkConversation.Nearby(role.name(),entity,entity.getEntityId()));
            }
            return result;
        }
        var service=folk();
        return service!=null?service.nearbySpeakers(p):List.of();
    }
    @Override public Collection<String> speakerNames() {
        var names=new HashSet<String>();
        var service=folk();
        if(service!=null) names.addAll(service.speakerNames());
        for(var person:sky.portraits()) names.add(person.name());
        return names;
    }
    @Override public boolean addressed(Player listener,LivingEntity source) {
        return active && voice.addressed(listener,source);
    }

    @Override public void listen(Player player,UUID utterance,short[] pcm) {
        if (!active || !voice.pending(player,this,utterance) || pcm.length<9600 || pcm.length>288000) {
            Arrays.fill(pcm,(short)0); return;
        }
        UUID id=player.getUniqueId();
        cancel(id);
        Request job=new Request(player,utterance,id,pcm);
        pending.put(id,job);
        try { input.execute(job); }
        catch (RejectedExecutionException e) {
            pending.remove(id);
            voice.resolve(player,this,utterance,"");
            Arrays.fill(pcm,(short)0);
            player.sendMessage("附近问话的人有点多，稍后再试，或看向居民打字。");
        }
    }

    @Override public void cancel(UUID id) {
        var service=folk();
        if(service!=null) service.withdraw(id);
        Request job=pending.remove(id);
        if (job==null) return;
        job.cancelled=true;
        if (input.remove(job)) Arrays.fill(job.pcm,(short)0);
    }

    private final class Request implements Runnable {
        final Player player;
        final UUID utterance;
        final UUID id;
        final short[] pcm;
        final long deadline=System.nanoTime()+TimeUnit.SECONDS.toNanos(14);
        volatile boolean cancelled;
        Request(Player p,UUID utterance,UUID id,short[] pcm) {
            this.player=p; this.utterance=utterance; this.id=id; this.pcm=pcm;
        }
        public void run() {
            String words="";
            try {
                if (!cancelled && System.nanoTime()<deadline) words=recognize(pcm);
            } catch (Exception ignored) {
                // Never include player speech, audio, or worker errors in logs.
            } finally { Arrays.fill(pcm,(short)0); }
            String result=words;
            if (!cancelled && active) Bukkit.getScheduler().runTask(IslandVoice.this,()->{
                if (!pending.remove(id,this) || cancelled || !active || !player.isOnline()
                          || player!=Bukkit.getPlayer(id) || !voice.pending(player,IslandVoice.this,utterance)) return;
                if (result.isBlank() || System.nanoTime()>=deadline) {
                    voice.resolve(player,IslandVoice.this,utterance,"");
                    player.sendMessage("刚才没听清，再说一次，或看向居民打字。");
                    return;
                }
                var addressed=voice.resolve(player,IslandVoice.this,utterance,result);
                if(addressed==null) return;
                if(player.getWorld().getKey().equals(new NamespacedKey("qideng","sky"))) {
                    sky.hear(player,addressed.speaker(),addressed.words());
                } else {
                    var service=folk();
                    if(service!=null) service.hear(player,addressed.speaker(),addressed.words());
                }
            });
        }
    }

    private String recognize(short[] pcm) throws IOException {
        byte[] raw=new byte[pcm.length*2];
        ByteBuffer.wrap(raw).order(ByteOrder.LITTLE_ENDIAN).asShortBuffer().put(pcm);
        try {
            byte[] answer=asr.exchange("",raw);
            try { return new String(answer,UTF_8).strip(); }
            finally { Arrays.fill(answer,(byte)0); }
        } finally { Arrays.fill(raw,(byte)0); }
    }

    private short[] speak(String role,String line) throws IOException {
        return samples(tts.exchange(role+" ",line.getBytes(UTF_8)));
    }
    private static short[] samples(byte[] raw) throws IOException {
        try {
            if (raw.length<19200 || raw.length>576000 || raw.length%2!=0) throw new IOException("empty audio");
            short[] pcm=new short[raw.length/2];
            ByteBuffer.wrap(raw).order(ByteOrder.LITTLE_ENDIAN).asShortBuffer().get(pcm);
            // A decoded Opus peak can exceed the TTS limiter. Keep equal headroom across
            // the local voices and between clauses. Microphone audio never passes here.
            for(int i=0;i<pcm.length;i++) pcm[i]=(short)(pcm[i]*4/5);
            return pcm;
        } finally { Arrays.fill(raw,(byte)0); }
    }

    // Speak a complete short clause, with the full actionable guidance left in the subtitle.
    static String excerpt(String line) {
        String text=line.replace("/sky back","返程指令").replace("/spawn","回城指令");
        if (text.length()<=22) return text;
        for (int i=21;i>=5;i--) if ("。！？".indexOf(text.charAt(i))>=0) return text.substring(0,i+1);
        for (int i=21;i>=5;i--) if ("，、".indexOf(text.charAt(i))>=0) return text.substring(0,i)+"。";
        return text.split("[。！？]",2)[0]+"。";
    }

    @Override public void say(Player p,LivingEntity source,String role,String text) {
        if (!active || !role.matches("linxi|suli|vera|mia|barton|allen")) return;
        cancel(p.getUniqueId());
        voice.reply(p,source,excerpt(text),line->speak(role,line));
    }

    @Override public void converse(Player p,LivingEntity source,String role,String text) {
        if (!active || !role.matches("linxi|suli|vera|mia|barton|allen")) return;
        cancel(p.getUniqueId());
        voice.replyIslandStory(p,source,text,line->speak(role,line));
    }

    @Override public boolean onCommand(CommandSender sender,Command command,String alias,String[] args) {
        if (!(sender instanceof ConsoleCommandSender)) return true;
        if (active && args.length==1 && args[0].equals("probe") && probing.compareAndSet(false,true)) {
            try {
                input.execute(()->{
                    boolean ok=false;
                    try {
                        short[] sample=speak("mia","你好，请问今天有什么任务？");
                        try { ok=recognize(sample).contains("任务"); }
                        finally { Arrays.fill(sample,(short)0); }
                    } catch (Exception ignored) {}
                    finally { probing.set(false); }
                    getLogger().info("SKYVOICE probe="+(ok?"PASS":"FAIL")+" synthetic=true packets=0");
                });
            } catch (RejectedExecutionException e) { probing.set(false); }
        }
        sender.sendMessage("SKYVOICE local="+active+" asr="+(active && asr.running())+" tts="+
                (active && tts.running())+" pending="+pending.size()+" text=true cast="+(active?tts.cast():"off")+" "+(studio==null?"partner=moss":studio.stats()));
        return true;
    }
}
