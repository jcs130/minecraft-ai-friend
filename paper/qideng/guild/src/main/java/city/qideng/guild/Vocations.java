package city.qideng.guild;

import java.util.*;
import org.bukkit.*;
import org.bukkit.entity.*;
import org.bukkit.event.*;
import org.bukkit.event.entity.*;
import org.bukkit.event.player.PlayerSwapHandItemsEvent;
import org.bukkit.potion.PotionEffect;
import org.bukkit.potion.PotionEffectType;
import static city.qideng.guild.Desk.*;
import static city.qideng.guild.Ledger.*;

/** The three field courses run only in survival. Consenting to care is separate from enrolling. */
final class Vocations implements Listener {
    private final Jobs jobs;
    private final Guild g;
    private record Wound(long end,double remaining) {}
    private record Permission(UUID medic,long end) {}
    private record Star(UUID caster,long end,String evidence) {}
    private record Guard(long end,String evidence) {}
    private final Map<UUID,Deque<Wound>> wounds=new HashMap<>();
    private final Map<UUID,Permission> willing=new HashMap<>();
    private final Map<UUID,Star> marked=new HashMap<>();
    private final Map<UUID,Guard> ready=new HashMap<>();
    private final Map<UUID,Long> riposte=new HashMap<>();
    private final Map<EntityDamageByEntityEvent,Guard> deflected=new IdentityHashMap<>();
    Vocations(Jobs jobs) { this.jobs=jobs; g=jobs.g; }
    static String title(String school) {
        return switch(school) {
            case "warrior" -> "剑士";
            case "priest" -> "药师";
            case "mage" -> "星术师";
            default -> "未选修";
        };
    }
    static String help(String school) {
        return switch(school) {
            case "warrior" -> "主手持剑。两秒内迎面一次近战减伤 60%，消耗 4 点，间隔 12 秒。";
            case "priest" -> "手持蜂蜜瓶，看向六格内同意照护的同伴，治疗近期的怪物伤。消耗 4 点，间隔 5 秒。";
            case "mage" -> "手持紫水晶碎片，看向十二格内的敌对生物。标记八秒，消耗 3 点，间隔 4 秒。";
            default -> "在西街大厅或试炼塔平台选修一门。研修、装备和浮空岛职业分别保存。";
        };
    }
    static int mana(Page u,long now) {
        if(u.recovery<=0) return 20;
        return Math.min(20,u.mana+(int)Math.clamp((now-u.recovery)/3000L,0,20));
    }
    static boolean focus(Player p,String school) {
        var item=p.getInventory().getItemInMainHand().getType();
        return switch(school) {
            case "warrior" -> Tag.ITEMS_SWORDS.isTagged(item);
            case "priest" -> item==Material.HONEY_BOTTLE;
            case "mage" -> item==Material.AMETHYST_SHARD;
            default -> false;
        };
    }
    void page(Player p) {
        var u=g.desk.data(p);
        var b=g.desk.new Panel(p);
        b.badge(Material.ENCHANTED_BOOK,"祁岳的研修簿    "+title(u.school),
            "魔力 "+mana(u,System.currentTimeMillis())+" / 20    每三秒恢复一点");
        b.line(help(u.school));
        if(!u.school.isEmpty()) {
            b.line("持对应物品潜行并交换副手即可施展。道具保留。",MUTED);
            b.key("施展",null,TEAL,this::cast);
            b.key(u.gestures?"关闭快捷施展":"开启快捷施展",q->{
                g.db.update(q.getUniqueId(),"gesture",(page,c)->page.gestures=!page.gestures);
                page(q);
            });
        }
        for(String kind:List.of("warrior","priest","mage")) b.key(title(kind),q->course(q,kind));
        b.key("同伴照护",this::carePage);
        b.key("公会委托",jobs.notices::index).back().open("西街  /  研修");
    }
    private void course(Player p,String kind) {
        var b=g.desk.new Panel(p);
        var u=g.desk.data(p);
        b.line("祁岳   /   "+title(kind),GOLDEN).line(help(kind));
        b.line(switch(kind) {
            case "warrior" -> "格挡入门 → 剑弧（格挡后一次反击）→ 疾步（格挡后加速）→ 双剑传承（双持反击加成）。";
            case "priest" -> "药师能让同伴恢复四点生命。完成灯火同行后升至六点。接受者须亲自在同伴照护页选择你。";
            default -> "星标让目标发光，利于同队辨认。完成元素之路后，星标附带两秒迟缓。";
        },TEAL);
        if(!kind.equals(u.school)) {
            b.line("选修后开启快捷施展。可在研修簿关闭。换课保留已学内容，魔力与冷却共享。",MUTED);
            b.key("确认选修",q->{
                check(jobs.eligible(q) && g.runs.of(q)==null && (g.hall(q) || g.near(q,g.routes.find("trial").gate(),14)),
                    "请到西街公会或试炼平台找祁岳选修。");
                g.db.update(q.getUniqueId(),"course",(data,c)->{
                    check(data.field==null || g.charter.find(data.field.job).discipline().isEmpty(),"请先完成或退回当前职业委托。");
                    data.school=kind;
                    data.gestures=true;
                    if(kind.equals("warrior")) data.lessons.add("sword_parry");
                });
                forget(q.getUniqueId());
                page(q);
            });
        }
        for(var j:g.charter.quests()) if(kind.equals(j.discipline())) b.key(noticeLabel(u,j),q->jobs.notices.show(q,j));
        b.key("返回研修簿",this::page).open("行会  /  "+title(kind));
    }
    private String noticeLabel(Page u,Charter.Job j) {
        return (u.repeat.containsKey(j.id())?"✓ ":"")+Notices.shorter(j);
    }
    private boolean near(Player a,Player b) {
        if(a==b || !jobs.eligible(a) || !jobs.eligible(b) || a.getWorld()!=b.getWorld() ||
            a.getLocation().distanceSquared(b.getLocation())>36 || !a.canSee(b) || !b.canSee(a) ||
            !a.hasLineOfSight(b) || !b.hasLineOfSight(a)) return false;
        var run=g.runs.of(a);
        return g.runs.of(b)==run && (run==null || run.phase==Runs.Phase.FIGHT && run.present(a) && run.present(b));
    }
    private void carePage(Player p) {
        var b=g.desk.new Panel(p);
        b.line("选择一位身边的药师。你允许对方在六格内照护你，两分钟后失效。换世界、死亡或离线时撤销。",TEAL);
        int shown=0;
        var current=willing.get(p.getUniqueId());
        if(current!=null) b.key("立即撤销",null,ROSE,q->{ willing.remove(q.getUniqueId()); carePage(q); });
        for(Player healer:p.getWorld().getPlayers()) if(near(healer,p) && g.desk.data(healer).school.equals("priest")) {
            boolean active=current!=null && current.medic().equals(healer.getUniqueId());
            b.key((active?"已允许 ":"允许 ")+healer.getName(),q->{
                check(near(healer,q) && g.desk.data(healer).school.equals("priest"),"这位药师已经离开。");
                willing.put(q.getUniqueId(),new Permission(healer.getUniqueId(),System.currentTimeMillis()+120_000));
                healer.sendMessage(q.getName()+"同意你在两分钟内照护。");
                page(q);
            });
            if(++shown>=8) break;
        }
        if(shown==0) b.line("六格内还没有可以照护你的药师。");
        b.key("返回研修簿",this::page).open("同伴照护  /  自愿");
    }
    @EventHandler(priority=EventPriority.HIGH,ignoreCancelled=true)
    public void shortcut(PlayerSwapHandItemsEvent e) {
        Player p=e.getPlayer();
        if(!p.isSneaking() || !jobs.eligible(p)) return;
        var u=g.desk.data(p);
        if(!u.gestures || !focus(p,u.school)) return;
        e.setCancelled(true);
        g.desk.action(p,()->cast(p));
    }
    private void cost(Player p,int amount,int wait,String expected) {
        long now=System.currentTimeMillis();
        g.db.update(p.getUniqueId(),"cast "+expected,(u,c)->{
            int has=mana(u,now);
            check(u.school.equals(expected) && has>=amount,"先歇一歇，魔力还不足。");
            long left=u.cooldown.getOrDefault("cast",0L)-now;
            check(left<=0,"再等 "+Math.ceilDiv(left,1000L)+" 秒。");
            u.mana=has-amount;
            u.recovery=has==20?now:Math.max(0,now-Math.floorMod(now-u.recovery,3000L));
            u.cooldown.put("cast",now+wait*1000L);
        });
    }
    private String evidence(Player p,String goal) {
        Field f=jobs.matches(p,goal);
        return f==null?"":f.key();
    }
    private boolean monster(Player p,LivingEntity m) {
        return m instanceof Enemy && m.isValid() && !m.isDead() && !m.isInvulnerable() && !m.hasMetadata("NPC") &&
            p.getWorld()==m.getWorld() && g.runs.canHit(p,m);
    }
    private void cast(Player p) {
        check(jobs.eligible(p) && (p.getWorld()==g.world || Survey.nativeWorld(p.getWorld(),g.world,"nether")
            || Survey.nativeWorld(p.getWorld(),g.world,"end")),"请以生存身份在主世界、下界或末地研修。");
        Page u=g.desk.data(p);
        check(focus(p,u.school),help(u.school));
        switch(u.school) {
            case "warrior" -> {
                cost(p,4,12,"warrior");
                ready.put(p.getUniqueId(),new Guard(System.currentTimeMillis()+2000,evidence(p,"parry")));
                p.sendActionBar(net.kyori.adventure.text.Component.text("✧ 架势  ·  两秒",GOLDEN));
            }
            case "mage" -> {
                Entity seen=p.getTargetEntity(12);
                check(seen instanceof LivingEntity && monster(p,(LivingEntity)seen) && p.hasLineOfSight(seen),"看向十二格内可见的敌对生物。");
                LivingEntity target=(LivingEntity)seen;
                var star=marked.get(target.getUniqueId());
                check(star==null || star.end()<=System.currentTimeMillis(),"已经有人标记了它。");
                cost(p,3,4,"mage");
                if(!target.addPotionEffect(new PotionEffect(PotionEffectType.GLOWING,160,0,false,false,true))) {
                    p.sendMessage("目标没有接受星标。"); return;
                }
                if(u.lessons.contains("star_master")) target.addPotionEffect(new PotionEffect(PotionEffectType.SLOWNESS,40,0));
                marked.put(target.getUniqueId(),new Star(p.getUniqueId(),System.currentTimeMillis()+8000,evidence(p,"mark_kills")));
                p.sendMessage("✧ 星标亮起，八秒内有效。");
            }
            case "priest" -> {
                var target=p.getTargetEntity(6);
                check(target instanceof Player && near(p,(Player)target),"请看向六格内的同行者。");
                Player q=(Player)target;
                Permission permission=willing.get(q.getUniqueId());
                check(permission!=null && permission.medic().equals(p.getUniqueId()) && permission.end()>System.currentTimeMillis(),
                    "先请对方在公会研修簿的「同伴照护」里选择你。");
                double before=q.getHealth();
                double need=Math.min(missing(q),wounded(q));
                double amount=Math.min(need,u.lessons.contains("care_master")?6:4);
                check(amount>0.01,"这位同伴最近没有可照护的怪物伤。");
                cost(p,4,5,"priest");
                q.heal(amount,EntityRegainHealthEvent.RegainReason.CUSTOM);
                double earned=Math.min(amount,q.getHealth()-before);
                if(earned<=0) { p.sendMessage("本次没有实际恢复。"); return; }
                p.sendMessage("✦ 同伴实际恢复 "+String.format(Locale.ROOT,"%.1f",earned)+" 点。");
                var field=jobs.matches(p,"healing");
                if(field!=null) {
                    g.db.update(p.getUniqueId(),"aided",(data,c)->{
                        data.aided+=earned;
                        int delta=(int)Math.floor(data.aided+1e-6)-data.field.points;
                        if(delta>0) JobRules.progress(data,g.charter.find(field.job),delta);
                    });
                    jobs.changed(p);
                }
                var r=g.runs.of(p);
                if(r!=null && r.phase==Runs.Phase.FIGHT && r.present(p) && r.present(q)) r.members.get(p.getUniqueId()).helped=true;
            }
            default -> throw new Refused("请到公会选修。");
        }
    }
    private static double missing(Player p) {
        return Math.max(0,p.getAttribute(org.bukkit.attribute.Attribute.MAX_HEALTH).getValue()-p.getHealth());
    }
    double wounded(Player p) {
        var queue=wounds.get(p.getUniqueId());
        if(queue==null) return 0;
        long now=System.currentTimeMillis();
        while(!queue.isEmpty() && queue.peek().end()<now) queue.remove();
        return queue.stream().mapToDouble(Wound::remaining).sum();
    }
    @EventHandler(priority=EventPriority.MONITOR,ignoreCancelled=true)
    public void healed(EntityRegainHealthEvent e) {
        if(!(e.getEntity() instanceof Player p)) return;
        var queue=wounds.get(p.getUniqueId());
        if(queue==null) return;
        double restored=Math.min(e.getAmount(),missing(p));
        while(restored>0 && !queue.isEmpty()) {
            var loss=queue.remove();
            if(loss.remaining()>restored) queue.addFirst(new Wound(loss.end(),loss.remaining()-restored));
            restored-=loss.remaining();
        }
    }
    @EventHandler(priority=EventPriority.HIGHEST,ignoreCancelled=true)
    public void defend(EntityDamageByEntityEvent e) {
        if(e.getFinalDamage()<=0 || e.getCause()!=EntityDamageEvent.DamageCause.ENTITY_ATTACK) return;
        if(e.getDamager() instanceof Player p && jobs.eligible(p) && focus(p,"warrior") &&
            riposte.getOrDefault(p.getUniqueId(),0L)>=System.currentTimeMillis() &&
            e.getEntity() instanceof LivingEntity m && monster(p,m)) {
            var u=g.desk.data(p);
            if(u.school.equals("warrior") && u.lessons.contains("sword_arc")) {
                boolean twin=u.lessons.contains("twin_legacy") && Tag.ITEMS_SWORDS.isTagged(p.getInventory().getItemInOffHand().getType());
                e.setDamage(e.getDamage()+(twin?4:2)); riposte.remove(p.getUniqueId());
            }
        }
        if(!(e.getEntity() instanceof Player q) || !jobs.eligible(q) || !focus(q,"warrior")
            || !(e.getDamager() instanceof Enemy m) || !monster(q,m) || q.getLocation().distanceSquared(m.getLocation())>16) return;
        var pose=ready.get(q.getUniqueId());
        if(pose==null || pose.end()<System.currentTimeMillis()) return;
        var dir=m.getLocation().toVector().subtract(q.getLocation().toVector()).setY(0);
        if(dir.lengthSquared()<0.0001 || q.getLocation().getDirection().setY(0).dot(dir.normalize())<0.35) return;
        double before=e.getFinalDamage();
        e.setDamage(e.getDamage()*.4);
        if(e.getFinalDamage()<before) deflected.put(e,pose);
    }
    @EventHandler(priority=EventPriority.MONITOR)
    public void observed(EntityDamageByEntityEvent e) {
        var pose=deflected.remove(e);
        if(e.isCancelled() || !(e.getEntity() instanceof Player p) || !jobs.eligible(p)) return;
        long now=System.currentTimeMillis();
        if(pose!=null && ready.remove(p.getUniqueId(),pose)) {
            p.sendMessage("✧ 正面格挡生效。");
            if(!pose.evidence().isEmpty()) jobs.credit(p,pose.evidence(),1);
            var u=g.desk.data(p);
            if(u.lessons.contains("sword_arc")) riposte.put(p.getUniqueId(),now+4000);
            if(u.lessons.contains("sword_step")) p.addPotionEffect(new PotionEffect(PotionEffectType.SPEED,60,0));
        }
        if(e.getFinalDamage()>0 && e.getDamageSource().getCausingEntity() instanceof Enemy) {
            var queue=wounds.computeIfAbsent(p.getUniqueId(),k->new ArrayDeque<>());
            if(queue.size()>=64) queue.remove();
            queue.add(new Wound(now+120_000,Math.min(e.getFinalDamage(),p.getHealth())));
        }
    }
    @EventHandler(priority=EventPriority.MONITOR,ignoreCancelled=true)
    public void defeated(EntityDeathEvent e) {
        if(!(e.getEntity() instanceof Enemy m)) return;
        var star=marked.remove(m.getUniqueId());
        if(!(e.getDamageSource().getCausingEntity() instanceof Player p) || !jobs.eligible(p)) return;
        if(star!=null && star.end()>=System.currentTimeMillis() && !star.evidence().isEmpty()) {
            var caster=Bukkit.getPlayer(star.caster());
            if(caster!=null && jobs.eligible(caster) && caster.getWorld()==m.getWorld() &&
                caster.getLocation().distanceSquared(m.getLocation())<=1024 &&
                (p==caster || g.runs.of(p)!=null && g.runs.of(p)==g.runs.of(caster) && g.runs.of(p).present(caster))) {
                jobs.credit(caster,star.evidence(),1);
                var run=g.runs.of(caster);
                if(run!=null && run.present(caster)) run.members.get(star.caster()).helped=true;
            }
        }
        var f=jobs.matches(p,"melee_kills");
        if(f!=null && e.getDamageSource().getDirectEntity()==p && focus(p,"warrior") &&
            p.getWorld()==m.getWorld() && p.getLocation().distanceSquared(m.getLocation())<=16 &&
            !m.hasMetadata("NPC") && e.getDamageSource().getDamageType()==org.bukkit.damage.DamageType.PLAYER_ATTACK)
            jobs.credit(p,f.key(),1);
    }
    @EventHandler public void death(PlayerDeathEvent e) { forget(e.getEntity().getUniqueId()); }
    void forget(UUID id) {
        willing.remove(id);
        willing.values().removeIf(permit->permit.medic().equals(id));
        wounds.remove(id); ready.remove(id); riposte.remove(id);
        marked.values().removeIf(star->star.caster().equals(id));
    }
    void prune() {
        long now=System.currentTimeMillis();
        ready.values().removeIf(v->v.end()<now);
        marked.values().removeIf(v->v.end()<now);
        willing.values().removeIf(v->v.end()<now);
        riposte.values().removeIf(v->v<now);
        wounds.values().removeIf(q->q.isEmpty() || q.getLast().end()<now);
    }
    void close() { willing.clear(); wounds.clear(); ready.clear(); riposte.clear(); marked.clear(); }
}
