package city.qideng.guild;

import static city.qideng.guild.Ledger.*;
import static net.kyori.adventure.text.Component.text;
import static net.kyori.adventure.text.format.NamedTextColor.*;
import city.qideng.guild.Expeditions.*;
import city.qideng.guild.Expeditions.Enemy;
import city.qideng.guild.DungeonEnemyMoves.Move;
import com.destroystokyo.paper.event.entity.EntityRemoveFromWorldEvent;
import com.destroystokyo.paper.event.entity.EntityAddToWorldEvent;
import java.util.*;
import java.util.concurrent.CompletableFuture;
import org.bukkit.*;
import org.bukkit.attribute.Attribute;
import org.bukkit.entity.*;
import org.bukkit.event.*;
import org.bukkit.event.entity.*;
import org.bukkit.event.player.*;
import org.bukkit.inventory.ItemStack;
import org.bukkit.persistence.PersistentDataType;

final class Runs implements Listener {
    static final String[] MODES={"普通","冒险","末日"};
    static final String MOB="qd_guild_wave";
    private static final Map<String,Move> FINAL=Map.ofEntries(
        Map.entry("undead_crypt",Move.BELL),Map.entry("creeping_crypt",Move.CRYPT_MIASMA),
        Map.entry("bunker",Move.BREACH),Map.entry("illager_camp",Move.GRAVE_CLEAVE),
        Map.entry("aincrad_01",Move.DUEL),Map.entry("corsair_cove",Move.BROADSIDE),
        Map.entry("deep_mineworks",Move.QUAKE),Map.entry("ember_foundry",Move.FORGE_SWEEP),
        Map.entry("frost_keep",Move.FROST_LINE),Map.entry("jungle_covenant",Move.ROOTS),
        Map.entry("sky_watch",Move.GALE),Map.entry("sunken_dynasty",Move.SUNDIAL),
        Map.entry("tide_sanctum",Move.SURGE),Map.entry("void_citadel",Move.ECHO_BEAM),
        Map.entry("winter_manor",Move.WALTZ));
    private static final Map<String,Move> MIDDLE=Map.of("undead_crypt",Move.CRYPT_BARRAGE,
        "creeping_crypt",Move.CRYPT_MIASMA,"corsair_cove",Move.BROADSIDE,"ember_foundry",Move.QUAKE,
        "frost_keep",Move.FROST_LINE,"sky_watch",Move.GALE,"winter_manor",Move.BELL);
    enum Phase { MUSTER, ARRIVING, FIGHT, PASSAGE, REST, DONE }
    static final class Member {
        final UUID id;
        final int recommended;
        int victories;
        boolean helped,hit,finished,passedSix;
        Member(UUID id,Page page) {
            this.id=id;
            recommended=TrialChallenge.recommended(page.grade/3,page.towerHigh);
        }
        Player player() { return Bukkit.getPlayer(id); }
    }
    final class Run {
        final UUID id=UUID.randomUUID();
        final Site site;
        final int diff;
        final LinkedHashMap<UUID,Member> members=new LinkedHashMap<>();
        final Map<UUID,Mob> mobs=new LinkedHashMap<>();
        final Set<UUID> projectiles=new HashSet<>();
        final Set<Long> tickets=new HashSet<>();
        Phase phase=Phase.MUSTER;
        int stage,firstStage,tier,waiting,round,kills,witches;
        UUID standard;
        TrialChallenge.Tactic tactic=TrialChallenge.Tactic.NONE;
        long deadline=clock+20*60;
        boolean changedMove,opening;
        Run(Site site,int diff,int stage) {
            this.site=site; this.diff=diff; firstStage=this.stage=stage;
        }
        Room room() { return site.rooms().get(stage); }
        boolean last() { return stage+1==site.rooms().size(); }
        UUID lead() { return members.isEmpty()?null:members.firstEntry().getKey(); }
        String title() { return site.shortName()+" · "+MODES[diff]+" · "+(stage+1)+"/"+site.rooms().size(); }
        String status() {
            return switch(phase) {
                case MUSTER -> "等候入队 · "+members.size()+"/4";
                case ARRIVING -> "确认落点";
                case FIGHT -> room().name()+" · 剩余 "+mobs.size();
                case PASSAGE -> site.tower()?"下一层 · "+Math.max(0,(deadline-clock+19)/20)+" 秒":
                    "下一间 · "+site.rooms().get(stage+1).name()+"  "+Guild.xyz(site.rooms().get(stage+1).center());
                case REST -> "第七层 · 灯火驿站";
                case DONE -> "旅程结束";
            };
        }
        List<Player> players() {
            return members.values().stream().map(Member::player).filter(g::playing).toList();
        }
        void say(String msg) { for(Player p:players()) p.sendMessage(text(msg,GOLD)); }
        boolean inside(Location l) {
            if(l.getWorld()!=g.world) return false;
            return room().near(l,2) && site.id().equals(g.atlas.at(l));
        }
        boolean present(Player p) {
            return p!=null && members.containsKey(p.getUniqueId()) && g.playing(p) && inside(p.getLocation());
        }
        boolean live() { return active.get(site.id())==this && !members.isEmpty(); }
    }
    final Guild g;
    private final DungeonEnemyMoves moves;
    private final Map<String,Run> active=new HashMap<>();
    private final Map<UUID,Run> players=new HashMap<>(),mobs=new HashMap<>(),shots=new HashMap<>();
    private final Map<Long,Integer> tickets=new HashMap<>();
    private final NamespacedKey tag;
    private long clock;

    Runs(Guild guild) {
        g=guild; moves=new DungeonEnemyMoves(g); tag=new NamespacedKey(g,"encounter");
        Bukkit.getPluginManager().registerEvents(this,g);
        Bukkit.getScheduler().runTaskTimer(g,this::tick,5,5);
    }
    Run of(Player p) { return players.get(p.getUniqueId()); }
    Run at(Site s) { return active.get(s.id()); }
    boolean fighting(Player p) {
        var r=of(p);
        return r!=null && r.phase==Phase.FIGHT && r.present(p);
    }
    List<Map<String,Object>> hazards(Player p) {
        return fighting(p)?moves.hazards(p):List.of();
    }
    int size() { return active.size(); }
    String stats() { return "runs="+size()+" members="+players.size()+" mobs="+mobs.size()+" tickets="+tickets.size(); }
    private void requireGate(Player p,Site s,int start) {
        check(g.playing(p) && g.near(p,s.gate(),s.tower()?14:8),"请先到"+s.shortName()+"的集合点 "+Guild.xyz(s.gate())+"。");
        Page u=g.db.page(p.getUniqueId());
        check(start==0 || (s.tower() && start==6 && u.towerHigh>=6),"先亲自完成前六层，才能使用驿站记录。");
        long wait=u.cooldown.getOrDefault("run:"+s.id(),0L)-System.currentTimeMillis();
        check(wait<=0,"先休息 "+((wait+999)/1000)+" 秒，给下一队留些时间。");
    }
    void create(Player p,Site site,int diff,int start,boolean together) {
        check(diff>=0 && diff<3 && !active.containsKey(site.id()) && of(p)==null,"这里已有队伍，或你已经报名。");
        requireGate(p,site,start);
        var r=new Run(site,diff,start);
        active.put(site.id(),r);
        add(p,r);
        if(!together) launch(p,r);
        else r.say("集合一分钟。请同伴在同一块路牌或按钮上选择「加入队伍」，队长再确认出发。");
    }
    void add(Player p,Run r) {
        check(of(p)==null && at(r.site)==r && r.phase==Phase.MUSTER && r.members.size()<4,"这支队伍已出发或人满了。");
        requireGate(p,r.site,r.stage);
        UUID id=p.getUniqueId();
        r.members.put(id,new Member(id,g.db.page(id))); players.put(id,r);
        r.say(p.getName()+"已到 · "+r.title()+" · "+r.members.size()+"/4");
    }
    void launch(Player p,Run r) {
        check(r.live() && r.phase==Phase.MUSTER && p.getUniqueId().equals(r.lead()),"请当前队长在集合点确认。");
        int weakest=15;
        for(Member m:r.members.values()) {
            requireGate(m.player(),r.site,r.stage);
            weakest=Math.min(weakest,g.db.page(m.id).towerHigh);
        }
        r.tier=r.site.tower()?TrialChallenge.tier(r.diff,weakest):0;
        enter(r,r.stage);
    }
    private void hold(Run r,int x,int z) {
        long key=((long)x<<32)|(z&0xffffffffL);
        if(!r.tickets.add(key)) return;
        if(tickets.merge(key,1,Integer::sum)==1) g.world.addPluginChunkTicket(x,z,g);
    }
    private void free(Run r) {
        for(long key:r.tickets) if(tickets.merge(key,-1,Integer::sum)==0) {
            tickets.remove(key); g.world.removePluginChunkTicket((int)(key>>32),(int)key,g);
        }
        r.tickets.clear();
    }
    private void enter(Run r,int stage) {
        r.phase=Phase.ARRIVING;
        r.stage=stage;
        r.kills=r.witches=0;
        r.deadline=clock+20*25;
        r.waiting=0;
        r.changedMove=false;
        r.standard=null;
        r.round=0;
        for(Member m:r.members.values()) { m.hit=false; m.helped=false; }
        var center=r.room().center();
        int d=r.room().radius()+2;
        List<CompletableFuture<Chunk>> futures=new ArrayList<>();
        for(int i=(center[0]-d)>>4;i<=(center[0]+d)>>4;i++) for(int j=(center[2]-d)>>4;j<=(center[2]+d)>>4;j++) {
            int x=i,z=j;
            futures.add(g.world.getChunkAtAsync(i,j,true).thenApply(c->{
                if(!Bukkit.isPrimaryThread()) throw new IllegalStateException("chunk not on main");
                if(r.live() && r.phase==Phase.ARRIVING && r.stage==stage) hold(r,x,z);
                return c;
            }));
        }
        CompletableFuture.allOf(futures.toArray(CompletableFuture[]::new)).whenComplete((ignored,ex)->{
            if(!g.isEnabled()) return;
            Bukkit.getScheduler().runTask(g,()->{
                if(!r.live() || r.phase!=Phase.ARRIVING || r.stage!=stage) return;
                try {
                    if(ex!=null) throw new IllegalStateException("area unavailable",ex);
                    arrive(r);
                } catch(RuntimeException err) { fault(r,err); }
            });
        });
    }

    private void arrive(Run r) {
        Location destination=g.location(r.room().center());
        if(!g.safe(destination,2)) { stop(r,"落脚点被挡住，先回集合点。"); return; }
        for(Member m:List.copyOf(r.members.values())) {
            Player p=m.player();
            boolean stillHere=g.playing(p) && (r.stage==r.firstStage?g.near(p,r.site.gate(),r.site.tower()?14:8):
                r.site.tower()?r.site.rooms().get(r.stage-1).near(p.getLocation(),3):
                g.near(p,r.room().center(),r.room().radius()+3) || r.site.rooms().get(r.stage-1).near(p.getLocation(),3));
            if(!stillHere || !g.transfer(p,destination)) remove(r,m.id,false,"你已离开集合范围。");
        }
        if(!r.live()) return;
        for(Player p:r.players()) {
            p.sendTitle(r.room().name(),r.title(),5,40,8);
            p.sendMessage(text(r.room().tip(),AQUA));
        }
        if(r.site.tower() && r.stage==6) {
            r.phase=Phase.REST;
            r.deadline=clock+20*240;
            r.say("驿站停留四分钟。点补给箱或公会手册，可以整备、领取物资、继续或返城。");
            for(Player p:r.players()) {
                if(r.members.get(p.getUniqueId()).passedSix) g.jobs.rest(p);
                g.rest(p);
            }
            return;
        }
        r.phase=Phase.FIGHT;
        r.deadline=clock+20*480;
        r.tactic=r.site.tower()?TrialChallenge.tactic(r.stage+1,r.tier):TrialChallenge.Tactic.NONE;
        summon(r);
    }
    private boolean echo(Run r) { return r.site.id().equals("void_citadel") && r.last(); }
    private void summon(Run r) {
        var room=r.room();
        List<Enemy> wave=r.diff>0 && !room.elite().isEmpty()?room.elite():room.mobs();
        if(echo(r) && r.round==0)
            wave=List.of(new Enemy(EntityType.WITHER_SKELETON,1,52,"回响投影"));
        int n=0;
        var points=room.spawns().stream().map(g::location).filter(p->g.safe(p,2)).toList();
        int number=wave.stream().mapToInt(Enemy::count).sum();
        if(points.size()<number) throw new IllegalStateException("insufficient positions "+r.title());
        for(Enemy spec:wave) for(int i=0;i<spec.count();i++) {
            int slot=n++;
            boolean special=r.tactic!=TrialChallenge.Tactic.NONE && slot==number-1;
            var loc=points.get(slot);
            var mob=(Mob)g.world.spawnEntity(loc,spec.kind(),CreatureSpawnEvent.SpawnReason.CUSTOM);
            if(!mob.isValid() || mob.isDead()) throw new IllegalStateException("spawn refused "+spec.kind());
            UUID id=mob.getUniqueId();
            mobs.put(id,r); r.mobs.put(id,mob);
            mob.addScoreboardTag(MOB);
            mob.getPersistentDataContainer().set(tag,PersistentDataType.STRING,r.id.toString());
            mob.setPersistent(false); mob.setRemoveWhenFarAway(false);
            mob.setCanPickupItems(false);
            mob.setLootTable(null);
            if(mob instanceof Slime cube) cube.setSize(1);
            if(mob instanceof Zombie z) z.setAdult();
            if(mob instanceof Raider raider) { raider.setPatrolLeader(false); raider.setCanJoinRaid(false); }
            if(mob instanceof AbstractSkeleton || mob instanceof Pillager) {
                mob.getEquipment().setItemInMainHand(new ItemStack(mob instanceof Pillager?Material.CROSSBOW:Material.BOW));
            }
            mob.setFireTicks(0);
            boolean tower=r.site.tower();
            double mult=tower?new double[]{1.15,1.7,2.5}[r.diff]:new double[]{1,1.5,2.1}[r.diff];
            double power=tower?new double[]{1.1,1.4,1.85}[r.diff]:new double[]{1,1.25,1.6}[r.diff];
            var hp=Objects.requireNonNull(mob.getAttribute(Attribute.MAX_HEALTH));
            double base=spec.hp()>0?spec.hp():hp.getBaseValue();
            hp.setBaseValue(Math.clamp(base*mult*(1+.08*r.tier),1,1024));
            mob.setHealth(hp.getValue());
            scale(mob,Attribute.ATTACK_DAMAGE,power,0);
            if(tower) {
                scale(mob,Attribute.MOVEMENT_SPEED,1,.025*r.diff);
                scale(mob,Attribute.ARMOR,1,2*r.diff);
            }
            String name=spec.name().isBlank()?room.name()+" · 守卫":spec.name();
            if(special) { r.standard=id; name=r.tactic.name+" · "+name; r.say(r.tactic.hint); }
            mob.customName(text(name,slot==number-1?GOLD:RED)); mob.setCustomNameVisible(true);
            Move move=null;
            if(tower) {
                if(r.diff>0 && r.stage==2 && slot==0) move=Move.FROST_LINE;
                if(mob instanceof Ravager) move=r.stage==14?Move.FORGE_SWEEP:Move.QUAKE;
            } else if(r.last() && slot==number-1) {
                move=echo(r) && r.round==0?Move.ECHO_NOVA:FINAL.get(r.site.id());
            } else if(r.stage==1 && !r.last() && slot==0) move=MIDDLE.get(r.site.id());
            if(move!=null) moves.register(mob,move,scope(r));
            var participants=r.players();
            if(!participants.isEmpty()) mob.setTarget(participants.get(slot%participants.size()));
        }
        r.say(r.title()+" · "+room.name()+" · "+r.mobs.size()+" 名守卫");
    }
    private DungeonEnemyMoves.Scope scope(Run r) {
        int stage=r.stage,round=r.round;
        return new DungeonEnemyMoves.Scope(()->r.live() && r.phase==Phase.FIGHT && stage==r.stage && round==r.round,
            r::players,r::inside);
    }
    static void scale(Mob mob,Attribute attribute,double times,double plus) {
        var value=mob.getAttribute(attribute);
        if(value!=null) value.setBaseValue(value.getBaseValue()*times+plus);
    }
    boolean canHit(Player p,LivingEntity entity) {
        Run r=mobs.get(entity.getUniqueId());
        if(r==null) return of(p)==null;
        return r.phase==Phase.FIGHT && r.present(p) && r.inside(entity.getLocation());
    }
    @EventHandler(priority=EventPriority.HIGHEST,ignoreCancelled=true)
    public void target(EntityTargetLivingEntityEvent e) {
        Run r=mobs.get(e.getEntity().getUniqueId());
        if(r!=null && e.getTarget()!=null && (!(e.getTarget() instanceof Player p) || !r.present(p))) e.setCancelled(true);
    }
    @EventHandler(priority=EventPriority.MONITOR,ignoreCancelled=true)
    public void shot(ProjectileLaunchEvent e) {
        if(!(e.getEntity().getShooter() instanceof Entity shooter)) return;
        Run r=mobs.get(shooter.getUniqueId());
        if(r==null) return;
        UUID id=e.getEntity().getUniqueId();
        r.projectiles.add(id); shots.put(id,r);
        e.getEntity().setPersistent(false);
        if(e.getEntity() instanceof AbstractArrow arrow) arrow.setPickupStatus(AbstractArrow.PickupStatus.DISALLOWED);
    }
    @EventHandler(priority=EventPriority.HIGHEST,ignoreCancelled=true)
    public void splash(PotionSplashEvent e) {
        Run r=shots.get(e.getPotion().getUniqueId());
        for(var target:e.getAffectedEntities()) {
            if(r!=null && (!(target instanceof Player p) || !r.present(p))) e.setIntensity(target,0);
            if(mobs.containsKey(target.getUniqueId()) && (!(e.getPotion().getShooter() instanceof Player p)
                || !canHit(p,target))) e.setIntensity(target,0);
        }
    }
    @EventHandler(priority=EventPriority.HIGH,ignoreCancelled=true)
    public void hurt(EntityDamageEvent e) {
        Entity src=e.getDamageSource().getCausingEntity();
        Run victim=mobs.get(e.getEntity().getUniqueId());
        if(victim!=null) {
            if(!(src instanceof Player p) || !canHit(p,(LivingEntity)e.getEntity())) { e.setCancelled(true); return; }
            if(victim.tactic==TrialChallenge.Tactic.WARD && victim.mobs.containsKey(victim.standard)
                && !victim.standard.equals(e.getEntity().getUniqueId())) e.setDamage(e.getDamage()*.7);
        }
        Run attacker=src==null?null:mobs.get(src.getUniqueId());
        if(attacker==null && e.getDamageSource().getDirectEntity() instanceof Projectile shot) attacker=shots.get(shot.getUniqueId());
        if(attacker!=null) {
            if(!(e.getEntity() instanceof Player p) || !attacker.present(p)) { e.setCancelled(true); return; }
            if(attacker.tactic==TrialChallenge.Tactic.RALLY && attacker.mobs.containsKey(attacker.standard)
                && (src==null || !attacker.standard.equals(src.getUniqueId()))) e.setDamage(e.getDamage()*1.2);
        }
    }
    @EventHandler(priority=EventPriority.MONITOR,ignoreCancelled=true)
    public void credit(EntityDamageEvent e) {
        Run r=mobs.get(e.getEntity().getUniqueId());
        if(r!=null && e.getFinalDamage()>0 && e.getDamageSource().getCausingEntity() instanceof Player p && r.present(p)) {
            r.members.get(p.getUniqueId()).hit=true;
        }
    }
    @EventHandler(ignoreCancelled=true)
    public void combustion(EntityCombustEvent e) {
        if(mobs.containsKey(e.getEntity().getUniqueId())) e.setCancelled(true);
    }
    @EventHandler(ignoreCancelled=true)
    public void transform(EntityTransformEvent e) {
        if(mobs.containsKey(e.getEntity().getUniqueId())) e.setCancelled(true);
    }
    @EventHandler(ignoreCancelled=true)
    public void breakBlock(EntityChangeBlockEvent e) {
        if(mobs.containsKey(e.getEntity().getUniqueId())) e.setCancelled(true);
    }
    @EventHandler(priority=EventPriority.MONITOR,ignoreCancelled=true)
    public void killed(EntityDeathEvent e) {
        UUID id=e.getEntity().getUniqueId();
        Run r=mobs.remove(id);
        if(r==null) return;
        e.getDrops().clear(); e.setDroppedExp(0);
        r.mobs.remove(id);
        if(!(e.getDamageSource().getCausingEntity() instanceof Player p) || !r.present(p)) {
            stop(r,"守卫意外消失，本间不结算。"); return;
        }
        ++r.kills;
        if(e.getEntity() instanceof Witch) ++r.witches;
        if(id.equals(r.standard)) r.say(r.tactic.name+"已退场，阵势解除。");
        if(r.mobs.isEmpty()) {
            r.phase=Phase.ARRIVING;
            r.deadline=clock+20*15;
            Bukkit.getScheduler().runTask(g,()->{
                if(!r.live()) return;
                try {
                    if(echo(r) && r.round==0) {
                        r.round=1; r.phase=Phase.FIGHT; r.deadline=clock+20*480;
                        r.say("投影破碎，回响执政官现身。");
                        summon(r);
                    } else settle(r);
                } catch(RuntimeException err) { fault(r,err); }
            });
        }
    }

    private void settle(Run r) {
        clearShots(r);
        List<Member> helpers=r.members.values().stream().filter(m->(m.hit || m.helped) && r.present(m.player())).toList();
        if(helpers.isEmpty()) { stop(r,"本场没有可确认的在场贡献。"); return; }
        // Snapshot grades once, so a teammate's promotion never depends on settlement order.
        var novices=helpers.stream().filter(m->g.db.page(m.id).grade<6).toList();
        boolean signal=true;
        for(Member m:helpers) {
            Player p=m.player();
            boolean team=helpers.size()>=2;
            boolean lead=signal;
            var evidence=Rotation.Room.sample(p,r.kills,r.witches,novices.stream().anyMatch(n->n!=m));
            boolean qualify=r.site.tower() || !r.last() || m.victories>=Math.max(1,r.stage);
            if(!qualify) { p.sendMessage("本次缺少前面房间的参与记录。"); continue; }
            String[] line={""};
            boolean paid=g.db.apply(m.id,r.id+"/"+r.stage+"/"+m.id,"room",(u,c)->{
                line[0]=Prizes.floor(u,c,r.stage+1,r.diff,r.tier,m.recommended,r.site,team,lead,m.id,
                    new Random(Objects.hash(r.id,m.id,r.stage)));
                List<String> proof=new ArrayList<>(List.of("combat_basic"));
                if(team) proof.add("cooperation_basic");
                if(r.last()) {
                    proof.add("conquest_basic");
                    u.cooldown.put("run:"+r.site.id(),System.currentTimeMillis()+45_000);
                }
                g.charter.record(u,proof.toArray(String[]::new));
                g.cleared(u,c,r.site,r.stage+1,team,evidence);
            });
            if(paid) {
                signal=false;
                ++m.victories;
                if(r.site.tower() && r.stage==5) m.passedSix=true;
                p.sendMessage(text("结算 · "+line[0],GREEN));
                g.changed(p);
                if(r.last() || r.site.tower() && Set.of(2,5,9).contains(r.stage)) g.lanterns.changed(p);
            }
        }
        for(Member m:r.members.values()) if(!helpers.contains(m) && g.playing(m.player()))
            m.player().sendMessage("本间没有核实到你的实际贡献。");
        if(r.last()) { stop(r,"远征结束 · 请到个人箱领取。"); return; }
        r.phase=Phase.PASSAGE;
        r.deadline=clock+20*(r.site.tower()?10:180);
        if(r.site.tower()) r.say("本层已清。十秒后前往"+r.site.rooms().get(r.stage+1).name()+"，也可打开手册提前出发。");
        else r.say("守卫已退。沿原路灯前行，全队靠近下一间中心即可开门。"+r.status()+"。也可在手册确认集合。");
    }
    void advance(Player p,Run r) {
        check(r.live() && r.members.containsKey(p.getUniqueId()) && r.lead().equals(p.getUniqueId()),"请队长确认。");
        check((r.phase==Phase.PASSAGE || r.phase==Phase.REST) && !r.last(),"尚未到出发时间。");
        if(!r.site.tower()) for(Player m:r.players()) check(r.present(m) || g.near(m,r.site.rooms().get(r.stage+1).center(),
            r.site.rooms().get(r.stage+1).radius()+2),"请先让同伴走出连廊。");
        enter(r,r.stage+1);
    }
    private void tick() {
        clock+=5;
        for(Run r:List.copyOf(active.values())) try {
            if(!r.live()) continue;
            for(Member m:List.copyOf(r.members.values())) {
                Player p=m.player();
                if(!g.playing(p)) { remove(r,m.id,false,""); continue; }
                if(r.phase==Phase.MUSTER && !g.near(p,r.site.gate(),r.site.tower()?14:8)) {
                    remove(r,m.id,false,"走出集合区，已离队。");
                } else if(r.phase!=Phase.ARRIVING && r.phase!=Phase.MUSTER && !r.present(p)
                        && !(r.phase==Phase.PASSAGE && !r.site.tower() && (r.site.id().equals(g.atlas.at(p.getLocation()))
                            || g.near(p,r.site.rooms().get(r.stage+1).center(),r.site.rooms().get(r.stage+1).radius()+2)))) {
                    remove(r,m.id,false,"已离开本场范围。");
                }
            }
            if(!r.live()) continue;
            if(r.phase==Phase.PASSAGE && !r.site.tower()) {
                Room next=r.site.rooms().get(r.stage+1);
                for(Player p:r.players()) {
                    if(clock%20==0) g.bearing(p,next.name(),next.center());
                }
                if(r.players().stream().allMatch(p->g.near(p,next.center(),Math.min(7,next.radius())))) {
                    enter(r,r.stage+1);
                    continue;
                }
            }
            if(r.phase==Phase.PASSAGE && r.site.tower() && clock>=r.deadline) { enter(r,r.stage+1); continue; }
            if(clock>=r.deadline) { stop(r,r.phase==Phase.MUSTER?"集合已结束。":"本场时间已到，返回集合点。"); continue; }
            if(r.phase!=Phase.FIGHT) continue;
            int n=0;
            for(Mob mob:List.copyOf(r.mobs.values())) {
                if(mob.isDead() || !mob.isValid()) { stop(r,"守卫意外消失，本间不结算。"); break; }
                if(!r.inside(mob.getLocation())) {
                    if(!mob.teleport(g.location(r.room().center()))) { stop(r,"场地异常，本间暂停。"); break; }
                }
                if(mob.getFireTicks()>0) mob.setFireTicks(0);
                if(mob.getTarget()==null && !r.players().isEmpty()) mob.setTarget(r.players().get(n++%r.players().size()));
                if(echo(r) && r.round>0 && !r.changedMove && mob.getHealth()<mob.getAttribute(Attribute.MAX_HEALTH).getValue()*.5) {
                    moves.changeMove(mob,Move.ECHO_NOVA,scope(r));
                    r.changedMove=true;
                }
            }
            if(clock%40==0) for(Player p:r.players()) p.sendActionBar(text(r.title()+"  ·  "+r.status(),GOLD));
        } catch(RuntimeException ex) { fault(r,ex); }
    }
    private void fault(Run r,RuntimeException ex) {
        g.getLogger().log(java.util.logging.Level.SEVERE,"Encounter interrupted "+r.site.id()+" room "+r.stage,ex);
        stop(r,"本场暂停，已结算的物资在个人箱中。");
    }
    private void clearShots(Run r) {
        for(UUID id:r.projectiles) {
            shots.remove(id);
            Entity entity=Bukkit.getEntity(id);
            if(entity instanceof Projectile) entity.remove();
        }
        r.projectiles.clear();
    }
    private void stop(Run r,String why) {
        if(!active.remove(r.site.id(),r)) return;
        boolean returnHome=r.phase!=Phase.MUSTER;
        r.phase=Phase.DONE;
        for(Mob mob:List.copyOf(r.mobs.values())) {
            mobs.remove(mob.getUniqueId()); mob.remove();
        }
        r.mobs.clear();
        clearShots(r);
        for(UUID id:List.copyOf(r.members.keySet())) remove(r,id,returnHome,why);
        free(r);
    }
    private void remove(Run r,UUID id,boolean back,String why) {
        if(r.members.remove(id)==null) return;
        players.remove(id,r);
        Player p=Bukkit.getPlayer(id);
        if(p!=null && g.playing(p)) {
            if(!why.isBlank()) p.sendMessage(text(why,YELLOW));
            if(back && (r.site.id().equals(g.atlas.at(p.getLocation())) || r.room().near(p.getLocation(),2))) {
                Location gate=g.location(r.site.gate());
                if(g.safe(gate,2)) g.transfer(p,gate);
            }
        }
        if(r.members.isEmpty() && r.phase!=Phase.DONE) stop(r,"");
    }
    void leave(Player p) {
        Run r=of(p);
        if(r!=null) remove(r,p.getUniqueId(),r.phase!=Phase.MUSTER,"你已退出本次远征。");
    }
    @EventHandler public void quit(PlayerQuitEvent e) {
        var p=e.getPlayer();
        Run r=of(p); if(r!=null) remove(r,p.getUniqueId(),false,"");
    }
    @EventHandler public void death(PlayerDeathEvent e) {
        Player p=e.getEntity();
        Run r=of(p);
        if(r!=null) {
            if(r.phase==Phase.FIGHT && r.inside(p.getLocation())) {
                e.setKeepInventory(true); e.getDrops().clear();
                e.setKeepLevel(true); e.setDroppedExp(0);
            }
            remove(r,p.getUniqueId(),false,"");
        }
    }
    @EventHandler public void remove(EntityRemoveFromWorldEvent e) {
        UUID id=e.getEntity().getUniqueId();
        Run r=shots.remove(id); if(r!=null) r.projectiles.remove(id);
    }
    @EventHandler public void add(EntityAddToWorldEvent e) {
        Entity entity=e.getEntity();
        if(entity instanceof Mob && entity.getWorld()==g.world && entity.getPersistentDataContainer().has(tag)
            && !mobs.containsKey(entity.getUniqueId())) {
            Bukkit.getScheduler().runTask(g,()->{ if(!mobs.containsKey(entity.getUniqueId())) entity.remove(); });
        }
    }
    @EventHandler(priority=EventPriority.HIGHEST,ignoreCancelled=true)
    public void natural(CreatureSpawnEvent e) {
        if(e.getLocation().getWorld()!=g.world || !(e.getEntity() instanceof org.bukkit.entity.Enemy)) return;
        if(e.getSpawnReason()==CreatureSpawnEvent.SpawnReason.CUSTOM) return;
        if(g.atlas.at(e.getLocation())!=null) e.setCancelled(true);
    }
    void shutdown() {
        moves.shutdown();
        for(Run r:List.copyOf(active.values())) stop(r,"公会收队，已结算的记录保留。");
    }
}
