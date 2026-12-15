package city.qideng.workshop;

import com.destroystokyo.paper.event.entity.ProjectileCollideEvent;
import java.util.*;
import java.util.concurrent.ThreadLocalRandom;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.NamedTextColor;
import org.bukkit.*;
import org.bukkit.attribute.Attribute;
import org.bukkit.entity.*;
import org.bukkit.event.*;
import org.bukkit.event.entity.*;
import org.bukkit.inventory.*;
import org.bukkit.inventory.meta.PotionMeta;
import org.bukkit.potion.*;
import static city.qideng.workshop.Job.*;
import static city.qideng.workshop.PatternGoal.*;

/** A bounded bell drill. Its participants cannot damage bystanders or award loot. */
final class Watch implements Listener {
    static final Spot[] HOME={new Spot(-2,-6),new Spot(2,-4),new Spot(-2,-3)};
    private static final Spot[] FIELD={new Spot(1,8),new Spot(3,6),new Spot(3,8)};
    static final String[] NAMES={"阿砾","弦星","泊青"};
    static final int SIZE=NAMES.length;
    private final Workshop plugin;
    private final Pier pier;
    private final Mob[] team=new Mob[SIZE];
    private final List<Pillager> rivals=new ArrayList<>();
    private final Map<Arrow,Integer> shots=new HashMap<>();
    private final List<Deque<Spot>> paths=List.of(new ArrayDeque<>(),new ArrayDeque<>(),new ArrayDeque<>());
    private final boolean[] returned=new boolean[SIZE];
    private enum Round { BERTH, OUT, FIELD, IN }
    private Round round=Round.BERTH;
    private int deadline,cooldown,age,drills,fired,tinted,hits,pulses,healed,marked;

    Watch(Workshop plugin) { this.plugin=plugin; pier=plugin.pier; }
    Mob escort(int i) { return team[i]; }
    boolean away() { return round!=Round.BERTH; }
    boolean accepts(int i) { return !away() && team[i]!=null && Actors.at(team[i],pier.at(HOME[i])); }
    private Trades trades() { return plugin.crew.trades; }
    private boolean flag(PatternGoal goal) { return trades().cloth.has(goal); }

    void start() {
        team[0]=Actors.create(pier,HOME[0],Zombie.class,"porter","守渡前卫 · "+NAMES[0],NamedTextColor.AQUA,v->{
            v.setAdult(); v.setShouldBurnInDay(false); v.setCanBreakDoors(false); v.setRotation(90,0);
        });
        team[1]=Actors.create(pier,HOME[1],Skeleton.class,"archer","守渡弓手 · "+NAMES[1],NamedTextColor.AQUA,v->{
            v.setShouldBurnInDay(false); v.setRotation(-90,0);
        });
        team[2]=Actors.create(pier,HOME[2],Drowned.class,"diver","水路巡哨 · "+NAMES[2],NamedTextColor.AQUA,v->{
            v.setAdult(); v.setShouldBurnInDay(false); v.setCanBreakDoors(false); v.setRotation(90,0);
        });
        trades().outfit.dress();
        quiver(plugin.crew.read(FLETCH).gear("quiver"));
    }
    void close() {
        clearField();
        for(int i=0;i<SIZE;i++) {
            if(team[i]!=null) team[i].remove();
            team[i]=null;
        }
        round=Round.BERTH;
    }

    private void clearField() {
        rivals.forEach(Entity::remove); rivals.clear();
        shots.keySet().forEach(Entity::remove); shots.clear();
    }

    void quiver(ItemStack item) {
        team[1].getEquipment().setItemInOffHand(item.clone(),true);
    }

    String status() {
        int supplies=plugin.crew.read(FLETCH).gear("quiver").getAmount();
        return "round="+round+" drills="+drills+" shots="+fired+" tipped="+tinted+" hits="+hits
            +" doses="+plugin.crew.read(CLERIC).n("doses")+" quiver="+supplies
            +" hands="+Arrays.stream(team).filter(m->!m.getEquipment().getItemInMainHand().isEmpty()).count()
            +" plates="+Outfit.pieces(plugin.crew.read(ARMOR))+" layers="+plugin.crew.read(FLAG).n("layers")
            +" ward_seconds="+trades().seconds()+" pulses="+pulses+" healed="+healed+" marked="+marked;
    }

    private void announce(String line) {
        for(Player p:pier.world.getPlayers()) if(plugin.nearby(p,18))
            p.sendMessage(Component.text("〔守渡〕"+line,NamedTextColor.GOLD));
    }

    void drill(Player player) {
        if(!plugin.nearby(player,6) || !plugin.active() || pier.block(Job.BELL).getType()!=Material.BELL) {
            player.sendMessage("请站到百工渡的铜钟旁再试。"); return;
        }
        if(away() || plugin.step<cooldown) {
            player.sendMessage(away()?"演练进行中，等守渡队归营。":"正在整队，还需 "+((cooldown-plugin.step+9)/10)+" 秒。");
            return;
        }
        if(!accepts(0) || !accepts(1) || !accepts(2) || team[0].getEquipment().getItemInMainHand().isEmpty()
                || team[1].getEquipment().getItemInMainHand().getType()!=Material.BOW) {
            player.sendMessage("等武器匠配好前卫和弓手的主手，再敲钟。"); return;
        }
        if(plugin.crew.read(FLETCH).gear("quiver").isEmpty()) {
            player.sendMessage("弓手还没收到药箭，先让牧师留锅，再找制箭师。"); return;
        }
        if(!Actors.clear(pier.at(new Spot(2,10))) || !Actors.clear(pier.at(new Spot(4,10)))) {
            player.sendMessage("演练场被挡住，暂不开场。"); return;
        }
        paths.forEach(Deque::clear);
        round=Round.OUT;
        deadline=plugin.step+160;
        Arrays.fill(returned,false);
        pier.world.playSound(pier.at(Job.BELL),Sound.BLOCK_BELL_USE,.65f,1);
        announce("南场开练！跟上阿砾、弦星与泊青。演练只影响场上的队员。");
    }

    private boolean route(boolean out) {
        boolean arrived=true;
        for(int i=0;i<SIZE;i++) {
            Mob mob=team[i];
            Spot end=out?FIELD[i]:HOME[i];
            Deque<Spot> path=paths.get(i);
            if(Actors.at(mob,pier.at(end))) { path.clear(); continue; }
            arrived=false;
            if(path.isEmpty() && !Actors.plan(pier,mob,end,path)) continue;
            if(Actors.move(mob,pier.at(path.getFirst()))) path.removeFirst();
        }
        return arrived;
    }

    void tick() {
        if(!team[0].isValid() || !team[1].isValid()) throw new IllegalStateException("escort missing");
        if(plugin.step%10==0) aura();
        shots.entrySet().removeIf(entry->{
            Arrow arrow=entry.getKey();
            if(arrow.isValid() && plugin.step-entry.getValue()<14 && pier.footprint(arrow.getLocation())) return false;
            arrow.remove(); return true;
        });
        switch(round) {
            case BERTH -> {
                if(plugin.step%30==0) for(int i=0;i<SIZE;i++)
                    Actors.face(team[i],pier.at(i==1?FLETCH.desk:i==2?ARMOR.desk:SMITH.desk));
            }
            case OUT -> {
                if(route(true)) begin();
                else if(plugin.step>deadline) retreat("道路不通，收队。");
            }
            case FIELD -> fight();
            case IN -> {
                if(route(false)) {
                    round=Round.BERTH;
                    announce("守渡队已归营，工匠可以检查装备了。");
                } else if(plugin.step>deadline) throw new IllegalStateException("return route obstructed");
            }
        }
    }

    private void begin() {
        for(int x:new int[]{2,4}) {
            Pillager opponent=Actors.create(pier,new Spot(x,10),Pillager.class,"drill","水寨假想敌",NamedTextColor.RED,p->{
                p.setRotation(180,0);
                p.setCanJoinRaid(false);
                // Paper skips projectile hit tests on non-collidable mobs. Only the two targets opt in.
                p.setCollidable(true);
                p.getEquipment().setItemInMainHand(ItemStack.of(Material.CROSSBOW),true);
            });
            rivals.add(opponent);
        }
        age=0;
        drills++;
        round=Round.FIELD;
    }

    private void retreat(String notice) {
        clearField();
        paths.forEach(Deque::clear);
        round=Round.IN;
        deadline=plugin.step+170;
        cooldown=plugin.step+450;
        announce(notice);
    }

    private void fight() {
        rivals.removeIf(m->!m.isValid());
        if(rivals.stream().anyMatch(m->!pier.footprint(m.getLocation()))) {
            retreat("演练队员已离开场地，暂停整队。"); return;
        }
        if(rivals.isEmpty() || ++age>=220) { retreat("演练结束，沿灯路回营。"); return; }
        Pillager enemy=rivals.getFirst();
        for(var mate:team) Actors.face(mate,enemy.getLocation());
        Actors.face(enemy,team[0].getLocation());
        if(age%14==1) loose(enemy);
        if(age%(flag(DASH)?11:17)==5 && team[0].getLocation().distanceSquared(enemy.getLocation())<=16) {
            team[0].swingMainHand();
            if(!team[0].getEquipment().getItemInMainHand().isEmpty()) {
                strike(enemy,flag(POWER)?5:3);
                trades().outfit.wearDown(0,EquipmentSlot.HAND,1);
            }
        }
        if(age%23==11 && enemy.isValid() && team[2].getLocation().distanceSquared(enemy.getLocation())<=16
                && team[2].getEquipment().getItemInMainHand().getType()==Material.TRIDENT) {
            team[2].swingMainHand();
            strike(enemy,flag(POWER)?4:2);
            trades().outfit.wearDown(2,EquipmentSlot.HAND,1);
        }
        if(age%(flag(SLOW)?26:18)==3 && enemy.isValid()) {
            enemy.swingMainHand();
            int i=age/18%2==0?0:2;
            if(flag(SWITCH)) for(int j=0;j<SIZE;j++) if(team[j].getHealth()>team[i].getHealth()) i=j;
            Mob ally=team[i];
            var plate=Plate.values()[(age/18)%4];
            boolean clothed=!ally.getEquipment().getItem(plate.slot).isEmpty();
            double drain=Math.max(.5,(clothed?3:5)-(enemy.hasPotionEffect(PotionEffectType.WEAKNESS)?1:0)
                -(flag(WEAK)?1:0)-(enemy.hasPotionEffect(PotionEffectType.SLOWNESS)?1:0));
            double left=ally.getHealth()-drain;
            if(left<5 && flag(RETURN) && !returned[i]) { left+=8; returned[i]=true; }
            ally.setHealth(Math.max(1,Math.min(max(ally),left)));
            Actors.flash(ally.getLocation(),Particle.CRIT);
            if(clothed) trades().outfit.wearDown(i,plate.slot,2);
            if(left<=1) retreat("队员需要休整，提前归营。");
        }
    }

    private void strike(Pillager mob,double amount) {
        if(!mob.isValid() || !rivals.contains(mob)) return;
        Actors.flash(mob.getLocation(),Particle.CRIT);
        if(mob.getHealth()<=amount) {
            Actors.flash(mob.getLocation(),Particle.POOF); rivals.remove(mob); mob.remove();
        } else {
            mob.setHealth(mob.getHealth()-amount);
            mob.playHurtAnimation(0);
        }
    }

    private void loose(Pillager target) {
        Mob archer=team[1];
        if(archer.getEquipment().getItemInMainHand().getType()!=Material.BOW || !archer.hasLineOfSight(target)) return;
        Stock bin=plugin.crew.read(FLETCH);
        ItemStack ammo=bin.gear("quiver");
        boolean use=!ammo.isEmpty() && ThreadLocalRandom.current().nextBoolean();
        PotionType effect=use?((PotionMeta)ammo.getItemMeta()).getBasePotionType():null;
        var start=archer.getEyeLocation();
        var flight=target.getLocation().add(0,1.1,0).toVector().subtract(start.toVector()).normalize();
        Arrow arrow=pier.world.spawn(start,Arrow.class,a->{
            a.addScoreboardTag(Actors.MARK);
            a.setPersistent(false);
            a.setShooter(archer);
            a.setPickupStatus(AbstractArrow.PickupStatus.DISALLOWED);
            a.setDamage(0);
            a.setGravity(false);
            a.setVelocity(flight.multiply(1.2));
            if(effect!=null) a.setBasePotionType(effect);
        });
        if(!arrow.isValid()) return;
        shots.put(arrow,plugin.step);
        fired++;
        if(use) {
            ammo.setAmount(ammo.getAmount()-1);
            bin.gear("quiver",ammo);
            bin.save();
            quiver(ammo);
            tinted++;
        }
        trades().outfit.wearDown(1,EquipmentSlot.HAND,1);
        pier.world.playSound(start,Sound.ENTITY_ARROW_SHOOT,.65f,1);
    }

    @EventHandler(priority=EventPriority.HIGH)
    public void pass(ProjectileCollideEvent event) {
        if(Actors.own(event.getEntity()) && !rivals.contains(event.getCollidedWith())) event.setCancelled(true);
    }
    @EventHandler(priority=EventPriority.HIGH)
    public void land(ProjectileHitEvent event) {
        if(!(event.getEntity() instanceof Arrow arrow) || !Actors.own(arrow)) return;
        boolean allowed=!event.isCancelled();
        event.setCancelled(true);
        boolean active=shots.remove(arrow)!=null;
        var potion=arrow.getBasePotionType();
        arrow.remove();
        if(!allowed || !active || !(event.getHitEntity() instanceof Pillager foe) || !rivals.contains(foe)) return;
        hits++;
        if(potion!=null) {
            // Never delegate hazardous on-death effects (spawns, webs) to vanilla in a protected town.
            for(var effect:potion.getPotionEffects()) {
                var type=effect.getType();
                if(type.equals(PotionEffectType.SLOWNESS) || type.equals(PotionEffectType.WEAKNESS)
                        || type.equals(PotionEffectType.POISON))
                    foe.addPotionEffect(new PotionEffect(type,60,effect.getAmplifier(),false,true));
            }
            Actors.flash(foe.getLocation(),Particle.WITCH);
        }
        strike(foe,potion==null?2:4);
    }

    private static double max(LivingEntity e) { return e.getAttribute(Attribute.MAX_HEALTH).getValue(); }
    private static void buff(LivingEntity target,PotionEffectType type) {
        var old=target.getPotionEffect(type);
        if(old==null || !old.isInfinite() && old.getAmplifier()==0 && old.getDuration()<=22)
            target.addPotionEffect(new PotionEffect(type,32,0,true,false,true));
    }

    private void aura() {
        boolean ward=trades().lit();
        boolean glow=flag(GLOW),speed=flag(HASTE),fall=flag(FEATHER),regen=flag(REGEN),frost=flag(FROST);
        if(!ward && !glow && !speed && !fall && !regen && !frost) return;
        if(ward) {
            pulses++;
            for(int i=0;i<12;i++) {
                double a=(i+plugin.step*.003)*Math.PI/6;
                var point=pier.at(Job.BELL).add(5*Math.sin(a),.15,5*Math.cos(a));
                pier.world.spawnParticle(Particle.END_ROD,point,1,0,0,0,0);
            }
        }
        for(LivingEntity e:pier.world.getNearbyLivingEntities(pier.at(Job.BELL),14,5,14)) {
            if(e.isDead() || !pier.region(e.getLocation())) continue;
            boolean escort=e==team[0] || e==team[1] || e==team[2];
            boolean friendly=escort || e instanceof Villager && Actors.own(e)
                || e instanceof IronGolem && e.getScoreboardTags().contains("qd_watch")
                || e instanceof Player p && Workshop.visitor(p);
            if(friendly) {
                if((ward || regen && escort) && e.getHealth()<max(e)) {
                    double before=e.getHealth();
                    e.heal(regen && escort?2:1,EntityRegainHealthEvent.RegainReason.CUSTOM);
                    if(e.getHealth()>before) { healed++; Actors.flash(e.getLocation(),Particle.HEART); }
                }
                if(e instanceof Player) {
                    if(speed) buff(e,PotionEffectType.SPEED);
                    if(fall) buff(e,PotionEffectType.SLOW_FALLING);
                }
            } else if(e instanceof Enemy && (!Actors.own(e) || rivals.contains(e))) {
                if(frost && rivals.contains(e)) buff(e,PotionEffectType.SLOWNESS);
                if(ward) buff(e,PotionEffectType.WEAKNESS);
                if(glow || ward && e instanceof Raider) {
                    buff(e,PotionEffectType.GLOWING);
                    if(e.hasPotionEffect(PotionEffectType.GLOWING)) marked++;
                }
            }
        }
    }
}
