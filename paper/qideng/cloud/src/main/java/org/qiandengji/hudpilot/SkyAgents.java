package org.qiandengji.hudpilot;

import city.qideng.session.Session;
import io.papermc.paper.dialog.Dialog;
import io.papermc.paper.registry.data.dialog.ActionButton;
import io.papermc.paper.registry.data.dialog.DialogBase;
import io.papermc.paper.registry.data.dialog.action.DialogAction;
import io.papermc.paper.registry.data.dialog.body.DialogBody;
import io.papermc.paper.registry.data.dialog.input.DialogInput;
import io.papermc.paper.registry.data.dialog.type.DialogType;
import java.time.Duration;
import java.util.*;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.event.ClickCallback;
import net.kyori.adventure.text.event.ClickEvent;
import net.kyori.adventure.text.format.NamedTextColor;
import org.bukkit.*;
import org.bukkit.entity.*;
import org.bukkit.event.*;
import org.bukkit.event.player.*;
import org.bukkit.persistence.PersistentDataType;
import static org.qiandengji.hudpilot.IslandMind.*;
import static org.qiandengji.hudpilot.SkyRole.*;

/** One controller for each service body. All state and game-side actions are main-thread only. */
final class SkyAgents implements Listener {
    private static final Map<String,String> TASKS=Map.of(
        "warp","地标","profile","档案","commissions","委托","tea","茶点","arena","擂台","forge","工坊","stargaze","观星");
    private final SkyCity plugin;
    private final SkyLandmarks sites;
    private final HubStore db;
    private final SkyMenus menus;
    private final Map<UUID,Long> cooldown=new HashMap<>(), greetings=new HashMap<>();
    private final Map<SkyRole,Float> home=new EnumMap<>(SkyRole.class);
    private final Map<UUID,Offer> offers=new HashMap<>();
    private record Offer(SkyRole speaker, String action, String description, int state, long until) {}
    private final Map<UUID,UUID> windows=new HashMap<>();
    private final Map<SkyRole,NamespacedKey> memoryKeys=new EnumMap<>(SkyRole.class);
    private final Map<SkyRole,Long> pointing=new EnumMap<>(SkyRole.class);

    SkyAgents(SkyCity plugin,SkyLandmarks sites,HubStore db,SkyMenus menus) {
        this.plugin=plugin; this.sites=sites; this.db=db; this.menus=menus;
        for(var r:SkyRole.values()) memoryKeys.put(r,new NamespacedKey(plugin,"met_"+r.id));
        sites.cast.forEach((role,npc)->home.put(role,npc.getYaw()));
        Bukkit.getScheduler().runTaskTimer(plugin,this::observe,40,20);
    }

    private boolean reachable(Player p,Mannequin npc) {
        return npc!=null && npc.isValid() && !npc.isDead() && p.getWorld()==npc.getWorld() && !plugin.returning(p)
            && p.getLocation().distanceSquared(npc.getLocation())<=64
            && !p.isDead() && p.getGameMode()!=GameMode.SPECTATOR && Session.ready(p)
            && p.canSee(npc)
            && p.hasLineOfSight(npc) && p.hasPermission("qideng.travel");
    }

    Mannequin nearest(Player p) {
        if(!SkyCity.KEY.equals(p.getWorld().getKey())) return null;
        return sites.cast.values().stream().filter(n->reachable(p,n))
                .min(Comparator.comparingDouble(n->n.getLocation().distanceSquared(p.getLocation()))).orElse(null);
    }

    private SkyRole owner(Mannequin npc) {
        for(var e:sites.cast.entrySet()) if(e.getValue()==npc) return e.getKey();
        return null;
    }

    private SkyDialogue stories() {
        var reg=Bukkit.getServicesManager().getRegistration(SkyDialogue.class);
        return reg!=null && reg.getPlugin().isEnabled()
            && reg.getPlugin()==Bukkit.getPluginManager().getPlugin("QidengSociety")?reg.getProvider():null;
    }

    boolean fromBook(Player p,SkyCity.StageRole person,String words,boolean dialog) {
        var r=owner(person.body());
        if(r==null || !person.key().equals(r.id) || !reachable(p,person.body())) return false;
        talk(p,person.body(),words,dialog);
        return true;
    }

    void forgetService(Player p,String key) {
        var id=p.getUniqueId();
        for(var r:SkyRole.values()) if(key==null || key.equals(r.id)) {
            p.getPersistentDataContainer().remove(memory(r));
            var offer=offers.get(id);
            if(offer!=null && offer.speaker()==r) offers.remove(id);
        }
        windows.remove(id);
    }

    void command(Player p,String[] args) {
        SkyRole named=args.length>=2?SkyRole.find(args[1]):null;
        Mannequin npc=named==null?nearest(p):sites.cast.get(named);
        String q=String.join(" ",Arrays.copyOfRange(args,named==null?1:2,args.length));
        if(!reachable(p,npc)) {
            p.sendMessage("请走到对方面前八格内，或用 /sky warp 找人。");
            return;
        }
        talk(p,npc,q,q.isBlank());
    }

    private Scene sense(Player p) {
        UUID id=p.getUniqueId();
        var profile=db.loadOrCreate(id,p.getName());
        var comp=db.getCompanion(id);
        var pending=db.getCommissions(id).stream().filter(q->!q.claimed())
                .min(Comparator.comparingInt(q->q.isCompleted()?0:q.progress()>0?1:2)).orElseThrow();
        String duty=switch(pending.templateId()) {
            case "m1_arena_dummy" -> "擂台进度"+pending.progress()+"比"+pending.targetCount();
            case "m1_stargaze" -> "去观瀑亭祈愿";
            case "m1_skydive" -> "走到岛边跃入云海";
            default -> "找苏璃分享茶点";
        };
        return new Scene(profile.coins(),profile.tokens(),profile.dailyFeedCount(),comp.bondLevel(),
            comp.elo(),db.getClaimedCount(id),menus.offenseBonus(p),profile.ftueStep(),
            profile.blessingExpiresAtMs()>System.currentTimeMillis(),!p.getWorld().isDayTime(),
            pending.title(),pending.isCompleted(),duty,profile.dailyFeedCount()>=HubStore.MAX_DAILY_FEED
                || profile.dailyBondGained()>=HubStore.MAX_DAILY_BOND);
    }

    private NamespacedKey memory(SkyRole role) { return memoryKeys.get(role); }

    private static boolean isGuildHandoff(String q) {
        for(String k:new String[]{"西街","货单","小票","收购","捎货","手艺","归灯","公会单","街坊","学徒","纸条"}) {
            if(q.contains(k)) return true;
        }
        return false;
    }

    private Intent advice(SkyRole role,Scene s) {
        SkyAdvisor advisor=Bukkit.getServicesManager().load(SkyAdvisor.class);
        if(advisor==null) return Intent.NEXT;
        var options=new LinkedHashMap<String,Intent>();
        options.put("arena",Intent.COURT);
        options.put("forge",Intent.FORGE);
        if(s.claims()<2) options.put("commissions",Intent.GUILD);
        if(!s.full() && s.coins()>=5) options.put("tea",Intent.TEA);
        if(!s.blessed()) options.put("stargaze",Intent.STARS);
        var scene=new SkyAdvisor.Context(role.id,s.coins(),s.bond(),s.feeds(),s.training()>=2,
                s.canClaim() && s.claims()<2,s.blessed(),s.night());
        try { return options.getOrDefault(advisor.recommend(scene,List.copyOf(options.keySet())),Intent.NEXT); }
        catch(RuntimeException | LinkageError ignored) { return Intent.NEXT; }
    }

    void talk(Player p,Mannequin npc,String question,boolean withDialog) {
        talk(p,npc,question,withDialog,false);
    }

    void talk(Player p,Mannequin npc,String question,boolean withDialog,boolean voice) {
        SkyRole role=owner(npc);
        if(role==null || !reachable(p,npc)) return;
        UUID id=p.getUniqueId();
        if(question==null || question.length()>144 || question.codePoints().anyMatch(Character::isISOControl)) {
            p.sendMessage("一次请说一两句，最多 144 字。"); return;
        }
        long now=System.nanoTime();
        if(now<cooldown.getOrDefault(id,Long.MIN_VALUE)) { p.sendMessage("请等我说完这一句。"); return; }
        cooldown.put(id,now+400_000_000L);
        sites.greet(role,p);
        var service=stories();
        if(service!=null) service.cancel(id);
        windows.remove(id);
        var data=p.getPersistentDataContainer();
        String last=data.getOrDefault(memory(role),PersistentDataType.STRING,"");
        Intent topic=intent(question);
        Intent origTopic=topic;
        boolean small=switch(topic) {
            case GREET, STORY, CARE, THANKS, OTHER -> true;
            default -> false;
        };
        // "还记得我喜欢什么颜色吗" and "还记得上次吗" share the same prefix.
        // Let Society recognize personal memory first. Passing small=false keeps
        // ordinary follow-ups on the last island service when it declines.
        if(service!=null && !question.isBlank() && (small || topic==Intent.AGAIN || isGuildHandoff(question))) {
            var person=new SkyCity.StageRole(role.id,role.name,npc);
            if(service.ask(p,person,question.strip(),voice,small,line->{
                if(!Bukkit.isPrimaryThread() || !plugin.isEnabled() || stories()!=service
                        || !p.isOnline() || Bukkit.getPlayer(id)!=p || owner(npc)!=role || !reachable(p,npc)
                        || voice && !plugin.voiceTarget(p,npc)) return false;
                return personal(p,npc,role,line,withDialog);
            })) {
                greetings.put(id,now+120_000_000_000L);
                return;
            }
        }
        Scene s=sense(p);
        if(topic==Intent.NEXT) topic=advice(role,s);
        if(topic==Intent.AGAIN) {
            for(var item:TASKS.entrySet()) if(item.getValue().equals(last)) {
                topic=switch(item.getKey()) {
                    case "arena" -> Intent.COURT;
                    case "tea" -> Intent.TEA;
                    case "forge" -> Intent.FORGE;
                    case "stargaze" -> Intent.STARS;
                    case "commissions" -> Intent.GUILD;
                    case "profile" -> Intent.PROFILE;
                    default -> Intent.TRAVEL;
                };
            }
        }
        Plan plan=decide(role,topic,s,!last.isEmpty(),last);
        if(origTopic==Intent.AGAIN && !last.isEmpty())
            plan=new Plan("上回聊的是"+last+"。"+plan.words(),plan.task());
        String task=TASKS.get(plan.task());
        if(last.isEmpty() || switch(topic) {
            case WHO,GREET,STORY,CARE,THANKS,OTHER -> false;
            default -> true;
        }) data.set(memory(role),PersistentDataType.STRING,task);
        windows.remove(id);
        offers.put(id,new Offer(role,plan.task(),task,progress(p,plan.task(),s),now+180_000_000_000L));
        greetings.put(id,now+120_000_000_000L);
        npc.swingMainHand();
        deliver(p,npc,role,plan,withDialog);
    }

    private boolean personal(Player p,Mannequin npc,SkyRole role,SkyDialogue.Line line,boolean withDialog) {
        if(line==null || line.words()==null || line.words().isBlank() || line.words().length()>144
                || line.words().codePoints().anyMatch(Character::isISOControl)) return false;
        String task=role.service;
        if(line.gesture()==SkyDialogue.Gesture.WAVE) npc.swingMainHand();
        if(line.gesture()==SkyDialogue.Gesture.POINT) {
            var friend=SkyRole.find(role.portrait().friend());
            var other=sites.cast.get(friend);
            if(other==null || !other.isValid() || other.getWorld()!=npc.getWorld()) return false;
            var to=other.getLocation();
            var dir=npc.getLocation().setDirection(to.toVector().subtract(npc.getLocation().toVector()));
            npc.setRotation(dir.getYaw(),0);
            npc.swingMainHand();
            pointing.put(role,System.nanoTime()+2_500_000_000L);
            p.sendMessage(Component.text(role.name+"指向"+friend.name+"所在的"+friend.portrait().place()
                +"　X "+to.getBlockX()+"　Z "+to.getBlockZ(),NamedTextColor.AQUA));
            task="warp";
        }
        send(p,npc,role,new Plan(line.words(),task),withDialog);
        plugin.narrate(p,npc,role.id,line.words());
        return true;
    }
    private void deliver(Player p,Mannequin npc,SkyRole role,Plan plan,boolean withDialog) {
        send(p,npc,role,plan,withDialog);
        plugin.say(p,npc,role.id,plan.words());
    }
    private void send(Player p,Mannequin npc,SkyRole role,Plan plan,boolean withDialog) {
        String task=TASKS.get(plan.task());
        String output=plan.words();
        var link=Component.text(" 〔"+task+"〕",NamedTextColor.AQUA)
                .clickEvent(ClickEvent.runCommand("/sky "+plan.task()));
        p.sendMessage(Component.text("【"+role.name+"】",NamedTextColor.GOLD).append(Component.text(output,NamedTextColor.WHITE)).append(link));
        if(withDialog) window(p,role,npc,plan);
    }

    private int progress(Player p,String task,Scene s) {
        return switch(task) {
            case "tea" -> s.feeds();
            case "stargaze" -> Long.hashCode(db.getProfile(p.getUniqueId()).blessingExpiresAtMs());
            case "commissions" -> s.claims();
            case "forge" -> {
                var data=p.getPersistentDataContainer();
                yield Objects.hash(data.get(SkyMenus.KEY_WEAPON_ID,PersistentDataType.STRING),
                        data.get(SkyMenus.KEY_ARMOR_ID,PersistentDataType.STRING),
                        data.get(SkyMenus.KEY_RUNE_ID,PersistentDataType.STRING));
            }
            case "arena" -> Objects.hash(s.elo(),s.training());
            default -> 0;
        };
    }

    private int offerState(Player p,String action) {
        UUID id=p.getUniqueId();
        return switch(action) {
            case "tea" -> {
                var prof=db.getProfile(id);
                yield prof==null?0:prof.dailyFeedCount();
            }
            case "stargaze" -> {
                var prof=db.getProfile(id);
                yield prof==null?0:Long.hashCode(prof.blessingExpiresAtMs());
            }
            case "commissions" -> db.getClaimedCount(id);
            case "forge" -> {
                var data=p.getPersistentDataContainer();
                yield Objects.hash(data.get(SkyMenus.KEY_WEAPON_ID,PersistentDataType.STRING),
                        data.get(SkyMenus.KEY_ARMOR_ID,PersistentDataType.STRING),
                        data.get(SkyMenus.KEY_RUNE_ID,PersistentDataType.STRING));
            }
            case "arena" -> {
                var prof=db.getProfile(id);
                var comp=db.getCompanion(id);
                yield Objects.hash(comp==null?0:comp.elo(),prof==null?0:prof.ftueStep());
            }
            default -> 0;
        };
    }

    private void observe() {
        long now=System.nanoTime();
        var cast=new ArrayList<SkyCity.StageRole>();
        List<Player> worldPlayers=null;
        for(var entry:sites.cast.entrySet()) {
            SkyRole role=entry.getKey();
            Mannequin npc=entry.getValue();
            if(!npc.isValid()) continue;
            cast.add(new SkyCity.StageRole(role.id,role.name,npc));
            if(worldPlayers==null) worldPlayers=npc.getWorld().getPlayers();
            if(worldPlayers.isEmpty()) {
                if(npc.getYaw()!=home.get(role)) npc.setRotation(home.get(role),0);
                continue;
            }
            Player focus=null;
            double bestDistSq=Double.MAX_VALUE;
            List<Player> visible=new ArrayList<>();
            for(Player p:worldPlayers) {
                if(!reachable(p,npc)) continue;
                visible.add(p);
                double d2=p.getLocation().distanceSquared(npc.getLocation());
                if(d2<bestDistSq) { bestDistSq=d2; focus=p; }
            }
            if(focus==null) {
                if(!sites.walking(role) && npc.getYaw()!=home.get(role)) npc.setRotation(home.get(role),0);
                continue;
            }
            var delta=focus.getEyeLocation().toVector().subtract(npc.getEyeLocation().toVector());
            if(!sites.walking(role) && delta.lengthSquared()>.05 && now>=pointing.getOrDefault(role,Long.MIN_VALUE)) {
                var direction=npc.getLocation().setDirection(delta);
                npc.setRotation(direction.getYaw(),Math.clamp(direction.getPitch(),-24f,24f));
            }
            for(Player p:visible) {
                UUID id=p.getUniqueId();
                var offer=offers.get(id);
                if(offer!=null && offer.until()<now) { offers.remove(id); offer=null; }
                if(offer!=null && offer.speaker()==role) {
                    if(offerState(p,offer.action())!=offer.state()) {
                        Scene live=sense(p);
                        offers.remove(id);
                        String line=switch(offer.action()) {
                            case "tea" -> "纱织收到了！今天已分享"+live.feeds()+"次。";
                            case "stargaze" -> "星光亮起来了，赐福能维持半小时。";
                            case "commissions" -> "款项对上了。今天已领"+live.claims()+"单。";
                            case "forge" -> "装备换好了。擂台加成现在是"+live.bonus()+"。";
                            case "arena" -> "擂台有了新纪录，积分"+live.elo()+"。";
                            default -> "我看到了"+offer.description()+"的新进展。";
                        }+
                            (live.canClaim() && live.claims()<2?"米娅那儿有一份报酬等你领。":"等你想继续，再来找我。");
                        p.sendMessage(Component.text("【"+role.name+"】"+line,NamedTextColor.YELLOW));
                        plugin.say(p,npc,role.id,line);
                    }
                } else if(p==focus && bestDistSq<=16
                        && now>=greetings.getOrDefault(id,Long.MIN_VALUE)) {
                    greetings.put(id,now+90_000_000_000L);
                    boolean met=p.getPersistentDataContainer().has(memory(role));
                    p.sendActionBar(Component.text(role.name+" · "+(met?"又见面了。":role.greeting)+"  潜行右键交谈",NamedTextColor.GOLD));
                }
            }
        }
        var stories=stories();
        if(stories!=null) stories.observe(List.copyOf(cast));
    }

    private void window(Player p,SkyRole role,Mannequin npc,Plan plan) {
        var id=p.getUniqueId();
        UUID token=UUID.randomUUID();
        windows.put(id,token);
        ActionButton ask=button(id,token,npc,"问一句",true,null);
        ActionButton duty=button(id,token,npc,"打开"+TASKS.get(plan.task()),false,plan.task());
        ActionButton idea=button(id,token,npc,"接下来做什么",true,"下一步");
        ActionButton bye=button(id,token,npc,"稍后再来",false,null);
        p.showDialog(Dialog.create(factory->factory.empty()
            .base(DialogBase.builder(Component.text(role.name+"  ·  "+role.title,NamedTextColor.GOLD))
                .pause(false).canCloseWithEscape(true)
                .body(List.of(DialogBody.item(org.bukkit.inventory.ItemStack.of(role.prop),null,false,false,24,24),
                        DialogBody.plainMessage(Component.text(plan.words()),290)))
                .inputs(List.of(DialogInput.text("words",280,Component.text("想问什么？"),false,"",144,null))).build())
            .type(DialogType.multiAction(List.of(ask,duty,idea,bye),null,2))));
    }

    private ActionButton button(UUID id,UUID token,Mannequin npc,String title,boolean chat,String fixed) {
        var action=DialogAction.customClick((view,audience)->{
            if(!(audience instanceof Player player) || !player.getUniqueId().equals(id)) return;
            String input=chat && fixed==null?view.getText("words"):fixed;
            if(!plugin.isEnabled()) return;
            Bukkit.getScheduler().runTask(plugin,()->{
                if(!windows.remove(id,token) || !reachable(player,npc)) return;
                if(chat) talk(player,npc,input,true);
                else if(fixed!=null) menus.open(player,fixed);
            });
        }, ClickCallback.Options.builder().uses(1).lifetime(Duration.ofSeconds(90)).build());
        return ActionButton.create(Component.text(title),null,135,action);
    }

    void depart(Player p) {
        var service=stories();
        if(service!=null) service.cancel(p.getUniqueId());
        forget(p);
    }
    private void forget(Player p) {
        UUID id=p.getUniqueId();
        cooldown.remove(id); greetings.remove(id); offers.remove(id); windows.remove(id);
    }
    @EventHandler public void quit(PlayerQuitEvent e) { forget(e.getPlayer()); }
    @EventHandler public void change(PlayerChangedWorldEvent e) { forget(e.getPlayer()); }
}
