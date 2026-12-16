package city.qideng.guild;

import java.util.*;
import org.bukkit.*;
import org.bukkit.attribute.Attribute;
import org.bukkit.entity.*;
import org.bukkit.event.*;
import org.bukkit.event.entity.*;
import org.bukkit.event.player.*;
import net.kyori.adventure.bossbar.BossBar;
import static city.qideng.guild.Boatyard.*;
import static city.qideng.guild.Ledger.check;
import static net.kyori.adventure.text.Component.text;

/** An opt-in field encounter. Its single body is transient. The ledger, not chunk state,
 * owns the shared tide, contribution, health and rewards. */
final class Reef implements Listener {
    private final Guild g;
    private final Map<UUID,Player> crew=new LinkedHashMap<>();
    private final Map<UUID,Long> hits=new HashMap<>(),care=new HashMap<>();
    private final Map<UUID,UUID> flight=new LinkedHashMap<>();
    private final BossBar bar=BossBar.bossBar(text("雾礁"),1,BossBar.Color.BLUE,BossBar.Overlay.NOTCHED_10);
    private Ravager body;
    private int timer,wave;
    private Location danger;
    private int pattern;
    private boolean fault;
    Reef(Guild g) {
        this.g=g;
        Bukkit.getPluginManager().registerEvents(this,g);
        Bukkit.getScheduler().runTaskTimer(g,this::cycle,10,5);
    }
    private Tide.Harbor h() { return g.db.town().harbor; }
    boolean inside(Player p) { return crew.get(p.getUniqueId())==p; }
    private boolean onSite(Player p) {
        if(!g.playing(p) || g.runs.of(p)!=null || p.isInsideVehicle()) return false;
        var at=p.getLocation();
        return at.getY()>=62 && at.getY()<71 && (g.near(p,RING,12.6) || g.near(p,RETREAT,5.5));
    }
    private boolean onStone(Player p) {
        return inside(p) && onSite(p) && g.near(p,RING,11.25) && p.getY()>=63.8 && p.getY()<69;
    }
    private boolean lit(Player p) {
        return body!=null && body.isValid() && p.canSee(body) && body.isTrackedBy(p) && p.hasLineOfSight(body);
    }
    void join(Player p,int round) {
        Tide.present(h(),round);
        check(!fault && onSite(p) && h().prepared() && !inside(p),"到西边的引潮门下会合。要先备齐三盏灯和干粮。");
        check(!p.isGliding() && !p.isInvisible() && !p.isSleeping() && !g.transit.contains(p.getUniqueId()),"请先在引潮门下站稳。");
        crew.put(p.getUniqueId(),p);
        p.showBossBar(bar);
        display();
        p.sendMessage(text("你已加入第 "+round+" 潮。走上南边的石台，看蓝色水纹避开危险区域。",Desk.TEAL));
        if(body==null && h().health==0 && timer==0) timer=100;
    }
    void quit(Player p,boolean tell) {
        if(!inside(p)) return;
        leave(p.getUniqueId());
        if(tell) p.sendMessage("已经退到岸边队伍之外。已做的贡献会保留。");
    }
    void leave(UUID id) {
        Player p=crew.remove(id);
        if(p!=null) p.hideBossBar(bar);
        flight.values().removeIf(id::equals);
        if(crew.isEmpty() && body!=null) remove();
    }
    private void remove() {
        if(body!=null) { body.remove();body=null; }
        danger=null;timer=0;wave=0;flight.clear();
    }
    void close() {
        remove();
        for(Player p:crew.values()) p.hideBossBar(bar);
        crew.clear();care.clear();hits.clear();
    }
    private void awaken() {
        var start=g.location(RING);
        if(!start.isChunkLoaded() || !g.safe(start,3) || crew.isEmpty()) return;
        int round=h().round;
        var mob=g.world.spawn(start,Ravager.class,false,m->{
            m.setAI(false);m.setAware(false);m.setPersistent(false);m.setRemoveWhenFarAway(false);
            m.setCanPickupItems(false);m.setSilent(true);m.setGravity(false);
            m.setCollidable(false);m.setGlowing(true);
            m.addScoreboardTag("qideng_tide");
            m.customName(text(h().foe()+"    /    第 "+round+" 潮",Desk.GOLDEN));
            m.setCustomNameVisible(true);
        });
        if(!mob.isValid()) { mob.remove();throw new IllegalStateException("reef body vetoed"); }
        body=mob;
        if(h().health==0) {
            g.db.apply(null,"reef:begin:"+round,"tide awakens",(u,c)->Tide.awaken(c,round,crew.size()));
            if(h().health<=0) throw new IllegalStateException("reef missing encounter");
        }
        sync();
        timer=55;
        for(var p:crew.values()) p.playSound(start,Sound.ENTITY_RAVAGER_CELEBRATE,.65f,.8f);
    }
    private void sync() {
        double hp=(double)h().health/h().maximum;
        if(hp>0 && body!=null && body.isValid()) {
            double max=body.getAttribute(Attribute.MAX_HEALTH).getValue();
            body.setHealth(Math.clamp(max*hp,.1,max));
        }
        display();
    }
    private void display() {
        var h=h();
        bar.name(text(h.foe()+"   /   "+(h.maximum>0?h.health+" · "+h.maximum:"等候同伴 "+Math.max(1,(timer+19)/20)+" 秒")+
            "     "+crew.size()+" 人守潮",Desk.IVORY));
        float fraction=h.maximum==0?1:(float)h.health/h.maximum;
        bar.progress(Math.clamp(fraction,0,1));
        bar.color(fraction>.66?BossBar.Color.BLUE:fraction>.33?BossBar.Color.YELLOW:BossBar.Color.RED);
    }
    private void cycle() {
        if(fault || !g.active || g.db.failed()) return;
        try {
            long now=System.currentTimeMillis();
            hits.values().removeIf(t->t<=now);
            care.values().removeIf(t->t<=now);
            for(Player p:List.copyOf(crew.values())) if(!onSite(p)) quit(p,false);
            if(crew.isEmpty() || h().quiet()) { if(body!=null || timer>0) close();return; }
            if(body==null || !body.isValid()) {
                if(body!=null) remove();
                display();
                if((timer-=5)<=0) awaken();
                return;
            }
            Location center=g.location(RING);
            if(body.getWorld()!=center.getWorld() || body.getLocation().distanceSquared(center)>1) {
                remove();return;
            }
            var line=crew.values().stream().filter(this::onStone).toList();
            if(line.isEmpty()) { danger=null;timer=30;return; }
            var lead=line.get(wave%line.size());
            var face=lead.getLocation().subtract(center).toVector().setY(0);
            if(face.lengthSquared()>.001) body.setRotation(center.setDirection(face).getYaw(),0);
            timer-=5;
            if(timer>0 && danger==null) return;
            if(danger==null) {
                int phase=h().health*3>h().maximum*2?0:h().health*3>h().maximum?1:2;
                pattern=(wave+phase+h().round-1)%3;
                danger=pattern==0?lead.getLocation():g.location(RING);
                danger.setY(64.14);
                timer=phase==2?35:50;
                for(var p:line) {
                    p.sendActionBar(text(switch(pattern) {
                        case 0 -> "浪花将落    ·    走出脚下的蓝圈";
                        case 1 -> "四向涌流    ·    离开十字水纹";
                        default -> "内潮将起    ·    退到蓝圈以外";
                    },Desk.ROSE));
                    p.playSound(p.getLocation(),Sound.BLOCK_NOTE_BLOCK_BELL,.6f,.65f);
                }
                ++wave;
            }
            trace(line);
            if(timer<=0) {
                for(var p:line) if(exposed(p) && onStone(p) && body!=null && body.isValid()) {
                    p.spawnParticle(Particle.SPLASH,p.getLocation().add(0,1,0),32,.45,.5,.45);
                    p.damage(h().health*3<h().maximum?5:3,body);
                }
                danger=null;timer=h().health*3<h().maximum?25:40;
            }
        } catch(RuntimeException ex) {
            fault=true;close();g.getLogger().log(java.util.logging.Level.SEVERE,"Reef encounter paused",ex);
        }
    }
    private boolean exposed(Player p) {
        double x=p.getX()-danger.getX(),z=p.getZ()-danger.getZ();
        return pattern==1?Math.abs(x)<1.6 || Math.abs(z)<1.6:Math.hypot(x,z)<(pattern==0?3.3:5.7);
    }
    private void trace(List<Player> line) {
        if(pattern==1) {
            for(int step=-10;step<=10;step++) for(double d:new double[]{-1.55,1.55}) {
                particle(line,step,d);
                particle(line,d,step);
            }
        } else {
            double radius=pattern==0?3.3:5.7;
            for(int i=0;i<52;i++) particle(line,radius*Math.cos(i*Math.PI/26),radius*Math.sin(i*Math.PI/26));
        }
    }
    private void particle(List<Player> line,double x,double z) {
        for(Player p:line) p.spawnParticle(Particle.SOUL_FIRE_FLAME,danger.getX()+x,danger.getY(),danger.getZ()+z,
            1,0,.01,0,.002);
    }
    private void celebrate() {
        var point=g.location(RING).add(0,1,0);
        g.world.spawnParticle(Particle.END_ROD,point,60,2,1,2,.04);
        for(var p:crew.values()) {
            p.playSound(point,Sound.UI_TOAST_CHALLENGE_COMPLETE,.65f,1.3f);
            p.sendMessage(text("退潮了。世界任务里可以查自己的谢礼，明早五点后是下一潮。",Desk.GOLDEN));
        }
        close();
    }
    void aid(Player p) {
        check(onStone(p) && body!=null && body.isValid() && h().health>0,"先上潮台，等守潮队伍集齐。");
        long now=System.currentTimeMillis();
        check(care.getOrDefault(p.getUniqueId(),0L)<=now,"稍作休息再照料同伴。");
        Player b=crew.values().stream().filter(q->p!=q && onStone(q) && p.canSee(q) && p.hasLineOfSight(q) &&
            q.getLocation().distanceSquared(p.getLocation())<=16 &&
            q.getHealth()<q.getAttribute(Attribute.MAX_HEALTH).getValue()-.01)
            .min(Comparator.comparingDouble(Player::getHealth)).orElse(null);
        check(b!=null,"四格内没有需要照料的守潮同伴。");
        int round=h().round;
        double before=b.getHealth();
        b.heal(3,EntityRegainHealthEvent.RegainReason.CUSTOM);
        check(b.getHealth()>before,"同伴暂时没有恢复。");
        care.put(p.getUniqueId(),now+15_000L);
        g.db.update(p.getUniqueId(),"reef aid",(u,c)->Tide.assist(u,c,round));
        p.sendMessage(text("你照料了 "+b.getName()+"。",Desk.TEAL));
        b.sendMessage(text(p.getName()+" 替你换了绷带。",Desk.TEAL));
        g.world.spawnParticle(Particle.HEART,b.getLocation().add(0,1.6,0),3,.25,.1,.25);
    }
    @EventHandler(priority=EventPriority.MONITOR,ignoreCancelled=true)
    public void fired(ProjectileLaunchEvent e) {
        if(e.getEntity() instanceof AbstractArrow a && a.getShooter() instanceof Player p && onStone(p) &&
            body!=null && body.isValid() && flight.size()<256) flight.put(a.getUniqueId(),p.getUniqueId());
    }
    @EventHandler(priority=EventPriority.MONITOR)
    public void landed(ProjectileHitEvent e) {
        UUID id=e.getEntity().getUniqueId();
        if(flight.containsKey(id)) Bukkit.getScheduler().runTask(g,()->flight.remove(id));
    }
    @EventHandler(priority=EventPriority.HIGHEST,ignoreCancelled=true)
    public void contact(EntityDamageEvent e) {
        if(body==null) return;
        var src=e.getDamageSource().getCausingEntity();
        if(src==body && (!(e.getEntity() instanceof Player q) || !onStone(q))) {
            e.setCancelled(true);return;
        }
        if(e.getEntity()!=body) return;
        e.setCancelled(true);
        if(!(src instanceof Player p) || !(e instanceof EntityDamageByEntityEvent hit) || !onStone(p) || !lit(p)
            || h().health<1 || !Double.isFinite(e.getFinalDamage()) || e.getFinalDamage()<=0) return;
        if(hit.getDamager()==p) {
            if(e.getCause()!=EntityDamageEvent.DamageCause.ENTITY_ATTACK ||
                p.getLocation().distanceSquared(body.getLocation())>30.25) return;
        } else if(!(hit.getDamager() instanceof AbstractArrow a) || !p.getUniqueId().equals(flight.remove(a.getUniqueId()))) return;
        long now=System.currentTimeMillis();
        if(hits.getOrDefault(p.getUniqueId(),0L)>now) return;
        hits.put(p.getUniqueId(),now+540);
        int before=h().health,round=h().round;
        int amount=Math.clamp(Math.round(e.getFinalDamage()),1,20);
        g.desk.action(p,()->{
            g.db.update(p.getUniqueId(),"reef impact",(u,c)->Tide.hit(u,c,round,amount,Ledger.today()));
            if(h().quiet()) { celebrate();return; }
            sync();
            body.playHurtAnimation(0);
            p.playSound(body.getLocation(),Sound.ENTITY_RAVAGER_HURT,.45f,1.2f);
            if(before*3>h().maximum*2 && h().health*3<=h().maximum*2 ||
                before*3>h().maximum && h().health*3<=h().maximum)
                for(Player member:crew.values()) member.sendMessage(text("雾色变浓，留意脚下的水纹。",Desk.ROSE));
        });
    }
    @EventHandler(ignoreCancelled=true)
    public void transform(EntityTransformEvent e) { if(e.getEntity()==body) e.setCancelled(true); }
    @EventHandler(ignoreCancelled=true)
    public void block(EntityChangeBlockEvent e) { if(e.getEntity()==body) e.setCancelled(true); }
    @EventHandler(ignoreCancelled=true)
    public void burn(EntityCombustEvent e) { if(e.getEntity()==body) e.setCancelled(true); }
    @EventHandler(ignoreCancelled=true)
    public void spell(EntityPotionEffectEvent e) { if(e.getEntity()==body) e.setCancelled(true); }
    @EventHandler(ignoreCancelled=true)
    public void target(EntityTargetLivingEntityEvent e) {
        if(body!=null && (e.getTarget()==body || e.getEntity()==body)) e.setCancelled(true);
    }
    @EventHandler public void death(EntityDeathEvent e) {
        if(e.getEntity()==body) { e.getDrops().clear();e.setDroppedExp(0);body=null; }
        if(e.getEntity() instanceof Player p) quit(p,false);
    }
    @EventHandler public void changed(PlayerChangedWorldEvent e) { quit(e.getPlayer(),false); }
}
