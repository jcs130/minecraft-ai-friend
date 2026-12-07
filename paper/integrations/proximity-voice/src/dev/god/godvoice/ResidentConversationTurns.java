package dev.god.godvoice;

import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.Future;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.event.HoverEvent;
import org.bukkit.Bukkit;
import org.bukkit.entity.Entity;
import org.bukkit.entity.LivingEntity;
import org.bukkit.entity.Monster;
import org.bukkit.entity.Player;

final class ResidentConversationTurns implements AutoCloseable {
    private static final long DEADLINE_MS = 18_000;
    private static final int MAX_RECEIPTS = 512;
    private final PaperVoicePlugin plugin;
    private final NpcConversations npcs;
    private final ResidentDialogueContract gateway;
    private final Path outbox;
    private final ResidentOutcomeArchive archive;
    private final ResidentTurnQueue<Turn> queue = new ResidentTurnQueue<>(3,3,48);
    private final ThreadPoolExecutor decisions = workers(3,3,"qiandeng-resident-dialogue");
    private final ThreadPoolExecutor reports = workers(1,256,"qiandeng-resident-outbox");
    private final ThreadPoolExecutor delivery = workers(1,1,"qiandeng-resident-outcomes");
    private final AtomicBoolean delivering = new AtomicBoolean();
    private long nextOutcomeSweep;
    private final Map<ResidentTurnQueue.Entry<Turn>,Future<?>> pending = new LinkedHashMap<>();
    private final Map<UUID,Receipt> receipts = new LinkedHashMap<>();
    private final Map<UUID,Long> busyNotices = new LinkedHashMap<>();
    private boolean closed;
    private volatile boolean restored;

    private record Turn(ResidentDialogueContract.Request request, UUID id, Entity body, Player speaker,
                        NpcDialoguePolicy.Profile profile, boolean direct, long deadline) {}
    private record Receipt(UUID speaker, UUID character, UUID body, String event, String outcome) {}
    private record Decision(String text, String outcome, ResidentDialogueContract.AudioReuse reuseAudio) {
        Decision(String text,String outcome) { this(text,outcome,ResidentDialogueContract.AudioReuse.NONE); }
    }

    static ResidentConversationTurns configured(PaperVoicePlugin plugin, NpcConversations npcs, Path config) {
        if (npcs.roles().isEmpty()) return null;
        try {
            var row=ResidentDialogueRoster.json(config);
            if (row.get("schema").getAsInt()!=1) throw new IllegalArgumentException("RESIDENT_DIALOGUE_SCHEMA");
            var gateway=new ResidentDialogueContract(ResidentDialogueRoster.string(row,"decideEndpoint"),
                    Path.of(ResidentDialogueRoster.string(row,"decideTokenFile")));
            var turns=new ResidentConversationTurns(plugin,npcs,gateway,config.resolveSibling("resident-dialogue-outcomes"));
            turns.reports.execute(turns::restoreReceipts);
            Bukkit.getScheduler().runTaskTimer(plugin,turns::renew,1,10);
            return turns;
        } catch (IOException | RuntimeException ex) {
            plugin.getLogger().warning("Unified resident dialogue unavailable ("+ex.getClass().getSimpleName()+")");
            return null;
        }
    }

    private ResidentConversationTurns(PaperVoicePlugin plugin,NpcConversations npcs,ResidentDialogueContract gateway,Path outbox) {
        this.plugin=plugin;
        this.npcs=npcs;
        this.gateway=gateway;
        this.outbox=outbox;
        this.archive=new ResidentOutcomeArchive(outbox);
    }

    private void restoreReceipts() {
        try {
            archive.load();
            restored=true;
        } catch (IOException | RuntimeException unavailable) {
            plugin.getLogger().warning("Resident terminal receipts unavailable; dialogue paused");
        }
    }

    private static ThreadPoolExecutor workers(int count,int queue,String name) {
        return new ThreadPoolExecutor(count,count,0,TimeUnit.MILLISECONDS,new ArrayBlockingQueue<>(queue),task->{
            var thread=new Thread(task,name);
            thread.setDaemon(true);
            return thread;
        });
    }

    boolean explainUnavailable(Player player,Entity body,NpcDialoguePolicy.Profile profile) {
        if (!resting(body)) return false;
        notifyBusy(player,profile.display()+"正在休息，醒来后再聊吧。");
        return true;
    }

    private void notifyBusy(Player player,String text) {
        var id=player.getUniqueId();
        long now=System.currentTimeMillis();
        if (now-busyNotices.getOrDefault(id,0L)<3_000) return;
        busyNotices.put(id,now);
        while (busyNotices.size()>64) busyNotices.remove(busyNotices.keySet().iterator().next());
        player.sendMessage(Component.text("[居民] "+text));
    }

    private void renew() {
        if (closed || !restored) return;
        for (var role:npcs.roles().values()) {
            Entity body=npcs.live(role.body());
            if (role.dialogue() && body!=null && (!role.folkways() || FolkwaysTurns.nativeJob(body,role.body(),role.colony()).isPresent()))
                npcs.bindSharedResident(role.body(),input->receive(role,input));
        }
        long now=System.nanoTime();
        if (now-nextOutcomeSweep>=0) {
            nextOutcomeSweep=now+TimeUnit.SECONDS.toNanos(15);
            sweepOutcomes();
        }
        for (var entry:queue.remove(turn->now-turn.deadline()>=0)) {
            var task=pending.remove(entry);
            if (task!=null) task.cancel(true);
            finish(entry.value(),new Decision("","timed_out"));
        }
        decisions.purge();
        for (var entry=queue.poll();entry!=null;entry=queue.poll()) start(entry);
    }

    private boolean receive(ResidentDialogueRoster.Role role,String input) {
        if (closed) return false;
        try {
            var row=JsonParser.parseString(input).getAsJsonObject();
            var body=npcs.live(role.body());
            var speaker=Bukkit.getPlayer(UUID.fromString(ResidentDialogueRoster.string(row,"speakerId")));
            var profile=npcs.profile(role.body());
            String scope=ResidentDialogueRoster.string(row,"deliveryScope");
            String event=ResidentDialogueRoster.string(row,"eventId");
            String channel=ResidentDialogueRoster.string(row,"channel");
            if (!role.body().toString().equals(ResidentDialogueRoster.string(row,"listenerId"))
                    || !role.id().equals(ResidentDialogueRoster.string(row,"residentId"))
                    || !"player".equals(ResidentDialogueRoster.string(row,"speakerKind"))
                    || !event.matches("[A-Za-z0-9._:~-]{1,200}") || !(channel.equals("voice")||channel.equals("chat"))
                    || !(scope.equals("nearby")||scope.equals("private"))
                    || body==null || speaker==null || profile==null || !body.getWorld().getKey().toString().equals(ResidentDialogueRoster.string(row,"world")))
                return false;
            long at=row.get("occurredAt").getAsLong();
            String message=FolkwaysDialogueContract.checkedText(ResidentDialogueRoster.string(row,"text"),400);
            boolean direct=scope.equals("private");
            var accepted=admit(role,profile,body,speaker,event,message,channel,at,direct);
            return !direct || accepted!=null;
        } catch (IllegalArgumentException | IllegalStateException malformed) {
            return false;
        }
    }

    UUID admit(ResidentDialogueRoster.Role role,NpcDialoguePolicy.Profile profile,Entity body,Player speaker,
               String event,String text,String channel,long at,boolean direct) {
        if (closed || !restored || !role.dialogue() || channel.equals("voice") && !role.voice() || !FolkwaysDialogueContract.fresh(at,System.currentTimeMillis())
            || Bukkit.getPlayer(speaker.getUniqueId())!=speaker || !speaker.isOnline()
            || (!direct && (!npcs.hears(speaker,body,profile) || !NpcConversations.seesBody(speaker,body,profile)))) return null;
        if (resting(body)) {
            explainUnavailable(speaker,body,profile);
            return null;
        }
        String profession;
        if (role.folkways()) {
            profession=FolkwaysTurns.nativeJob(body,role.body(),role.colony()).orElse(null);
            if (profession==null) return null;
        } else if (body instanceof org.bukkit.entity.Villager villager) {
            profession=villager.getProfession().getKey().toString();
        } else return null;
        var id=receipt(role.character(),speaker.getUniqueId(),event);
        if (receipts.containsKey(id) || archive.lookup(speaker.getUniqueId(),id)!=null) return id;
        String world=body.getWorld().getKey().toString();
        int threats=(int)body.getNearbyEntities(8,8,8).stream().filter(entity->entity instanceof Monster&&!entity.isDead()).count();
        var request=new ResidentDialogueContract.Request(event,role.character(),role.body(),speaker.getUniqueId(),channel,
                at,text,world,profession,(int)Math.floorMod(body.getWorld().getTime(),24_000),threats,
                role.folkways()?FolkwaysTurns.worksites(body):FolkwaysWorksiteFacts.EMPTY);
        long window=Math.min(DEADLINE_MS,FolkwaysDialogueContract.TURN_MS-(System.currentTimeMillis()-at));
        if (window<=0) return null;
        var turn=new Turn(request,id,body,speaker,profile,direct,System.nanoTime()+TimeUnit.MILLISECONDS.toNanos(window));
        if (!queue.offer(role.character(),turn)) {
            notifyBusy(speaker,profile.display()+"收到的问题较多，请稍后再问。");
            return null;
        }
        remember(turn,"accepted");
        if (!direct) speaker.sendMessage(receiptNotice(profile.display()+"已收到。",id));
        plugin.getLogger().info("Resident dialogue accepted receipt="+id+" body="+role.body()+" channel="+channel);
        return id;
    }

    private void start(ResidentTurnQueue.Entry<Turn> entry) {
        var turn=entry.value();
        String rejection=audienceFailure(turn);
        if (rejection!=null) {
            queue.complete(entry);
            finish(turn,new Decision("",rejection));
            return;
        }
        try {
            pending.put(entry,decisions.submit(()->{
                Decision result;
                try {
                    var answer=gateway.decide(turn.request());
                    result=new Decision(answer.text(),answer.text().isBlank()?"continued":"reply_delivered",answer.reuseAudio());
                } catch (java.net.http.HttpTimeoutException failure) {
                    result=new Decision("","timed_out");
                } catch (InterruptedException cancelled) {
                    Thread.currentThread().interrupt();
                    return;
                } catch (IOException | RuntimeException failure) {
                    result=new Decision("","backend_unavailable");
                }
                var finished=result;
                if (plugin.isEnabled()) Bukkit.getScheduler().runTask(plugin,()->{
                    if (!queue.complete(entry)) return;
                    pending.remove(entry);
                    finish(turn,finished);
                });
            }));
        } catch (RejectedExecutionException busy) {
            queue.complete(entry);
            finish(turn,new Decision("","backend_unavailable"));
        }
    }

    private String audienceFailure(Turn turn) {
        var request=turn.request();
        if (Bukkit.getPlayer(request.speaker())!=turn.speaker() || !turn.speaker().isOnline()) return "disconnected";
        if (npcs.live(request.body())!=turn.body()) return "resident_unavailable";
        if (npcs.villagerListener(request.body(),request.speaker(),request.event())!=turn.speaker()) return "audience_changed";
        return resting(turn.body())?"resting":null;
    }

    private void finish(Turn turn,Decision decision) {
        var receipt=receipts.get(turn.id());
        if (receipt==null || !receipt.outcome().equals("accepted")) return;
        String outcome=decision.outcome(), reply=decision.text();
        if (!outcome.equals("stopped")) {
            String unavailable=audienceFailure(turn);
            if (unavailable!=null) { outcome=unavailable; reply=""; }
            else if (System.nanoTime()-turn.deadline()>=0) { outcome="timed_out"; reply=""; }
        }
        if (reply.isBlank() && turn.profile().folkways() && (outcome.equals("continued") || outcome.equals("backend_unavailable"))) {
            reply=FolkwaysTurns.worksites(turn.body()).replyToStatusQuestion(turn.request().utterance()).orElse("");
        }
        boolean observedReply=!reply.isBlank() && !outcome.equals("reply_delivered");
        String terminalOutcome=observedReply?"observed_reply":outcome;
        String speech=null;
        if (!reply.isBlank()) {
            turn.speaker().sendMessage(Component.text(turn.profile().display()+"："+reply));
            plugin.folkwaysNpcBubble(turn.request().body(),turn.speaker(),turn.request().event(),reply);
            try {
                speech=plugin.submitUnifiedResidentSpeech(turn.request().body(),turn.request().speaker(),
                        turn.request().event(),reply,turn.direct(),
                        outcome.equals("reply_delivered")?decision.reuseAudio():ResidentDialogueContract.AudioReuse.NONE);
            } catch (IllegalArgumentException unavailable) { /* Native text delivery is independent of SVC. */ }
        } else if (!outcome.equals("disconnected") && !turn.direct()) {
            String label=switch (outcome) {
                case "timed_out" -> "等待回复超时，请稍后再问。";
                case "resting" -> "已经休息，请醒来后再问。";
                case "audience_changed" -> "请回到居民身边再问。";
                case "resident_unavailable" -> "居民暂不在场。";
                case "backend_unavailable" -> "对话服务暂不可用，请稍后再问。";
                case "stopped" -> "对话服务正在停止。";
                default -> "这次没有回复。";
            };
            turn.speaker().sendMessage(receiptNotice(turn.profile().display()+" "+label,turn.id()));
        }
        if (turn.direct() && !outcome.equals("disconnected"))
            plugin.finishUnifiedPrivate(turn.request().body(),turn.request().speaker(),turn.request().event(),reply,speech,outcome);
        remember(turn,terminalOutcome);
        var payload=turn.request().identity();
        payload.addProperty("outcome",terminalOutcome);
        report(turn.id(),payload);
        plugin.getLogger().info("Resident dialogue finished receipt="+turn.id()+" body="+turn.request().body()+" outcome="+terminalOutcome);
    }

    String status(Player speaker,UUID id) {
        var row=new JsonObject();
        row.addProperty("schemaVersion",1);
        UUID owner=speaker.getUniqueId();
        if (Bukkit.getPlayer(owner)!=speaker) {
            row.addProperty("status","unknown");
            return row.toString();
        }
        var found=receipts.get(id);
        if (found!=null && found.speaker().equals(owner)) {
            writeStatus(row,id,found.event(),found.character(),found.body(),found.outcome());
        } else {
            var preserved=archive.lookup(owner,id);
            if (preserved!=null) writeStatus(row,id,preserved.event(),preserved.character(),preserved.body(),preserved.outcome());
            else row.addProperty("status",restored?"unknown":"unavailable");
        }
        return row.toString();
    }

    private static void writeStatus(JsonObject row,UUID id,String event,UUID character,UUID body,String outcome) {
        row.addProperty("status",outcome);
        row.addProperty("requestId",id.toString());
        row.addProperty("eventId",event);
        row.addProperty("characterId",character.toString());
        row.addProperty("bodyId",body.toString());
    }

    private void remember(Turn turn,String status) {
        var request=turn.request();
        receipts.put(turn.id(),new Receipt(request.speaker(),request.character(),request.body(),request.event(),status));
        if (receipts.size()>MAX_RECEIPTS)
            receipts.entrySet().stream().filter(entry->!entry.getValue().outcome().equals("accepted"))
                    .findFirst().ifPresent(entry->receipts.remove(entry.getKey()));
    }

    private void report(UUID id,JsonObject payload) {
        try {
            reports.execute(()->{
                try {
                    Files.createDirectories(outbox);
                    Path target=outbox.resolve(id+".json");
                    Path stage=Files.createTempFile(outbox,"outcome-",".tmp");
                    try {
                        Files.writeString(stage,payload.toString(),StandardCharsets.UTF_8);
                        Files.move(stage,target,StandardCopyOption.ATOMIC_MOVE,StandardCopyOption.REPLACE_EXISTING);
                    } finally { Files.deleteIfExists(stage); }
                    archive.remember(target,payload);
                    sweepOutcomes();
                } catch (IOException failure) {
                    plugin.getLogger().warning("Resident outcome persistence unavailable receipt="+id);
                }
            });
        } catch (RejectedExecutionException saturated) {
            plugin.getLogger().warning("Resident outcome queue saturated receipt="+id);
        }
    }

    private void sweepOutcomes() {
        if (!delivering.compareAndSet(false,true)) return;
        try {
            delivery.execute(()->{
                try { recoverReports(); }
                finally { delivering.set(false); }
            });
        } catch (RejectedExecutionException stopped) {
            delivering.set(false);
        }
    }

    private void recoverReports() {
        if (!Files.isDirectory(outbox)) return;
        try (var files=Files.list(outbox)) {
            for (Path path:files.filter(file->file.getFileName().toString().matches("[a-f0-9-]{36}\\.json")).limit(12).toList()) {
                try {
                    if (Files.size(path)>4096) continue;
                    var payload=ResidentDialogueRoster.json(path);
                    if (archive.remember(path,payload)) deliverReport(path,payload);
                } catch (IOException | RuntimeException malformed) {
                    plugin.getLogger().warning("Unreadable pending resident outcome "+path.getFileName());
                }
            }
        } catch (IOException unavailable) { plugin.getLogger().warning("Resident outcomes directory unavailable"); }
    }

    private void deliverReport(Path path,JsonObject payload) {
        try {
            gateway.outcome(payload);
            archive.finish(path,false);
        } catch (InterruptedException stopping) {
            Thread.currentThread().interrupt();
        } catch (FolkwaysDialogueContract.HttpFailure rejected) {
            if (rejected.status()>=400 && rejected.status()<500 && rejected.status()!=408 && rejected.status()!=429) {
                try {
                    archive.finish(path,true);
                    plugin.getLogger().warning("Resident outcome rejected for original receipt "+path.getFileName()+" HTTP "+rejected.status());
                } catch (IOException unavailable) {
                    plugin.getLogger().fine("Resident outcome retained for delivery "+path.getFileName());
                }
            }
        } catch (IOException | RuntimeException unavailable) {
            plugin.getLogger().fine("Resident outcome retained for delivery "+path.getFileName());
        }
    }

    static UUID receipt(UUID character,UUID speaker,String event) {
        return UUID.nameUUIDFromBytes((character+"\u0000"+speaker+"\u0000"+event).getBytes(StandardCharsets.UTF_8));
    }

    static Component receiptNotice(String text,UUID receipt) {
        return Component.text("[居民] "+text+"（"+receipt.toString().substring(0,8)+"）")
                .hoverEvent(HoverEvent.showText(Component.text(receipt.toString())));
    }

    static boolean resting(Entity body) {
        return body instanceof LivingEntity living && (FolkwaysTurns.resting(body) || living.isSleeping());
    }

    @Override public void close() {
        closed=true;
        for (var entry:queue.remove(turn->true)) finish(entry.value(),new Decision("","stopped"));
        pending.clear();
        decisions.shutdownNow();
        reports.shutdown();
        delivery.shutdownNow();
    }
}
