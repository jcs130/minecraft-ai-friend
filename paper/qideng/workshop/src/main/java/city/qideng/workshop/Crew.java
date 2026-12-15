package city.qideng.workshop;

import java.util.*;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.NamedTextColor;
import org.bukkit.*;
import org.bukkit.entity.*;
import org.bukkit.inventory.ItemStack;

/** Fetch -> work -> delivery. Each trip carries a visual preview only until the receipt is committed. */
final class Crew {
    interface Receipt { boolean complete(); }
    record Task(String label,Spot pick,Spot desk,Spot drop,ItemStack raw,ItemStack result,
                Receipt process,Receipt receipt) {
        Task(String label,Spot pick,Spot desk,Spot drop,ItemStack raw,ItemStack result,Receipt receipt) {
            this(label,pick,desk,drop,raw,result,()->true,receipt);
        }
    }

    final Workshop plugin;
    final Pier pier;
    final EnumMap<Job,Worker> workers=new EnumMap<>(Job.class);
    final List<Sheep> flock=new ArrayList<>();
    final Trades trades;
    boolean active;
    Villager entering;
    Job issued;
    private int completed,walks,stalls,rounds;

    Crew(Workshop plugin) {
        this.plugin=plugin; pier=plugin.pier;
        trades=new Trades(this);
    }

    void start() {
        active=true;
        for(Job j:Job.values()) {
            Villager body=Actors.create(pier,j.work,Villager.class,j.id,j.name+" · "+j.title,NamedTextColor.GOLD,v->{
                v.setAdult(); v.setAgeLock(true); v.setBreed(false);
                v.setProfession(j.profession);
                v.setVillagerExperience(1);
                v.setRotation(j.work.x()<0?-90:90,0);
                entering=v;
                issued=j;
            });
            workers.put(j,new Worker(j,body));
            entering=null;
        }
        Stock wool=read(Job.SHEEP);
        for(int i=0;i<3;i++) {
            int slot=i;
            var animal=Actors.create(pier,pasture(i),Sheep.class,"flock"+i,"渡口绵羊",NamedTextColor.WHITE,s->{
                s.setAdult(); s.setBreed(false); s.setAgeLock(true);
                s.setColor(slot==2?DyeColor.GRAY:DyeColor.WHITE);
                s.setSheared(wool.time("graze"+slot)>System.currentTimeMillis());
                s.setRotation(slot%2==0?135:-55,0);
            });
            flock.add(animal);
        }
        trades.restore();
    }

    static Spot pasture(int slot) {
        return switch(slot) { case 0->new Spot(-4,6);case 1->new Spot(-2,7);default->new Spot(-4,9); };
    }
    void close() {
        for(Worker w:workers.values()) {
            if(w.bubble!=null) w.bubble.remove();
            w.mob.remove();
        }
        flock.forEach(Entity::remove);
        flock.clear();
        workers.clear();
        entering=null;
        active=false;
    }
    void tick() {
        if(plugin.step%10==0) {
            trades.environment();
            if(flock.stream().anyMatch(s->!s.isValid())) throw new IllegalStateException("lost flock");
        }
        for(Worker w:workers.values()) w.tick();
    }
    Stock read(Job j) { return Stock.read(pier,j); }
    Worker identify(Entity who) {
        for(Worker w:workers.values()) if(who.equals(w.mob)) return w;
        return null;
    }

    String status() {
        StringBuilder out=new StringBuilder("workers="+workers.size()+" flock="+flock.size()+
                " trips="+walks+" rounds="+rounds+" receipts="+completed+" stalled="+stalls);
        for(Worker w:workers.values()) out.append(' ').append(w.job.id).append('=').append(w.success);
        Stock forge=read(Job.SMITH),armor=read(Job.ARMOR),herbs=read(Job.CLERIC),wool=read(Job.SHEEP);
        int healing=0;
        for(ItemStack item:herbs.items.getStorageContents())
            if(item!=null && item.getType()==Material.POTION && item.getItemMeta() instanceof org.bukkit.inventory.meta.PotionMeta potion
                && potion.getBasePotionType()==org.bukkit.potion.PotionType.STRONG_HEALING) healing++;
        return out+" reconciled="+trades.outfit.reconciled+" healing="+healing+" mended="+(forge.n("mended")+armor.n("mended"))+" batches="+herbs.n("batches")
            +" formula="+Formula.choice(herbs)+" dyed="+read(Job.FLETCH).n("dyed")+" wool="+wool.n("wool")
            +" bundle="+wool.gear("fleece").getAmount()+" goal="+PatternGoal.choice(read(Job.FLAG));
    }

    final class Worker {
        final Job job;
        final Villager mob;
        private TextDisplay bubble;
        private int spoken=-120,waitUntil,expires,phase,hold,success;
        private final Deque<Spot> route=new ArrayDeque<>();
        private Task task;
        private int nextVisit,stay;
        private Spot visit;
        private Villager companion;
        private boolean social;
        boolean free() { return task==null && !mob.isTrading() && mob.isValid(); }
        void social(Spot target,Villager peer) {
            if(bubble!=null) { bubble.remove(); bubble=null; }
            visit=target; companion=peer; social=true;
            route.clear(); stay=0; expires=plugin.step+158;
        }
        String note="开铺备料";
        String last="";
        Worker(Job job,Villager mob) {
            this.job=job; this.mob=mob;
            waitUntil=plugin.step+3+job.ordinal()*4;
            nextVisit=plugin.step+90+job.ordinal()*43;
        }

        String status() {
            if(task==null) return note;
            return switch(phase) {case 0->"取料"; case 1->"加工"; default->"交接";}+" · "+task.label;
        }

        void say(String text) {
            if(plugin.step-spoken<80) return;
            spoken=plugin.step;
            if(bubble!=null) bubble.remove();
            bubble=pier.world.spawn(mob.getLocation().add(0,2.19,0),TextDisplay.class,d->{
                d.setPersistent(false);
                d.addScoreboardTag(Actors.MARK);
                d.setBillboard(Display.Billboard.CENTER);
                d.text(Component.text(text,NamedTextColor.YELLOW));
                d.setBackgroundColor(Color.fromARGB(160,18,40,46));
                d.setViewRange(.22f);
                d.setShadowed(true);
                d.setTeleportDuration(2);
            });
        }

        private void hand(ItemStack item) { mob.getEquipment().setItemInMainHand(item,true); }

        void reset(String reason,int delay) {
            task=null; phase=0; hold=0; route.clear();
            visit=null; stay=0; social=false; companion=null;
            hand(ItemStack.empty());
            waitUntil=plugin.step+delay;
            note=reason;
        }
        private boolean reach(Spot to) {
            if(route.isEmpty() && !Actors.plan(pier,mob,to,route)) {
                stalls++;
                reset("路被挡住，稍后再走",60);
                return false;
            }
            if(!Actors.move(mob,pier.at(route.getFirst()))) return false;
            route.removeFirst();
            if(!route.isEmpty()) return false;
            walks++;
            return Actors.at(mob,pier.at(to));
        }

        // Non-consuming rounds keep a supplied workshop busy between orders. They yield immediately
        // to paid work. Reaching a checkpoint never changes a balance or claims a receipt.
        private Spot checkpoint() {
            return switch(job) {
                case SMITH -> Watch.HOME[0].by(0,1);
                case ARMOR -> Watch.HOME[2].by(1,0);
                case CLERIC -> Brewery.LIP;
                case FLETCH -> Watch.HOME[1].by(1,0);
                case SHEEP -> pasture(0).by(0,-1);
                case FLAG -> Job.POLE.by(-1,0);
                case WARD -> Job.BELL.by(-1,0);
            };
        }

        private void idle() {
            if(visit!=null) {
                if(plugin.step>=expires) {
                    visit=null; route.clear(); stay=0; social=false; companion=null;
                } else if(stay>0) {
                    if(social && companion!=null && companion.isValid()) Actors.face(mob,companion.getLocation());
                    if(--stay==0) { visit=null; rounds++; social=false; companion=null; }
                    return;
                } else {
                    if(reach(visit)) {
                        if(social) {
                            Actors.face(mob,companion==null?pier.at(job.barrel):companion.getLocation());
                            if(companion==null) mob.swingMainHand();
                            stay=companion==null?32:90;
                            return;
                        }
                        var focus=switch(job) {
                            case SMITH -> Watch.HOME[0];
                            case ARMOR -> Watch.HOME[2];
                            case CLERIC -> Job.VAT;
                            case FLETCH -> Watch.HOME[1];
                            case SHEEP -> pasture(0);
                            case FLAG -> Job.POLE;
                            case WARD -> Job.BELL;
                        };
                        Actors.face(mob,pier.at(focus));
                        if(job==Job.SHEEP) flock.getFirst().playEffect(EntityEffect.SHEEP_EAT_GRASS);
                        if(job==Job.WARD && trades.lit()) Actors.flash(pier.at(Job.BELL),Particle.ENCHANT);
                        if(!pier.world.getNearbyPlayers(mob.getLocation(),6,Workshop::visitor).isEmpty()) say(note);
                        stay=20;
                    }
                    return;
                }
            }
            if(!route.isEmpty() || !Actors.at(mob,pier.at(job.work))) {
                if(plugin.step>=expires) {
                    route.clear();
                    expires=plugin.step+100;
                }
                reach(job.work);
                return;
            }
            if(plugin.step%12==job.ordinal()) {
                var visitor=pier.world.getNearbyPlayers(mob.getLocation(),4).stream()
                        .filter(Workshop::visitor).findFirst().orElse(null);
                Actors.face(mob,visitor!=null?visitor.getLocation():pier.at(job.desk));
            }
        }

        void tick() {
            if(!mob.isValid() || !pier.footprint(mob.getLocation())) throw new IllegalStateException("lost worker "+job.id);
            if(bubble!=null) {
                if(plugin.step-spoken>=24) { bubble.remove(); bubble=null; }
                else if(plugin.step%2==0) bubble.teleport(mob.getLocation().add(0,2.19,0));
            }
            if(task==null) {
                if(plugin.step<waitUntil) { idle(); return; }
                if(!pier.station(job)) { reset("工作方块不在原位",50); return; }
                Stock bin=read(job);
                if(bin.paused()) { reset("小憩中，潜行右键复工",30); return; }
                task=trades.next(this,bin);
                waitUntil=plugin.step+30;
                if(task==null) {
                    if(visit==null && plugin.step>=nextVisit) {
                        nextVisit=plugin.step+330+job.ordinal()*17;
                        if(!plugin.watch.away() || job!=Job.SMITH && job!=Job.FLETCH && job!=Job.ARMOR) {
                            route.clear(); visit=checkpoint(); expires=plugin.step+100;
                        }
                    }
                    idle(); return;
                }
                visit=null; stay=0; social=false; companion=null;
                route.clear();
                expires=plugin.step+240;
                phase=0;
            }
            if(plugin.step>expires) {
                stalls++;
                reset("没有抵达，未扣料",40);
                return;
            }
            Spot dest=switch(phase) {case 0->task.pick; case 1->task.desk; default->task.drop;};
            if(hold==0) {
                if(!reach(dest)) return;
                if(!pier.station(job)) { reset("工作方块暂不可用",30); return; }
                if(phase==0) {
                    hand(task.raw);
                    Actors.face(mob,pier.at(job.barrel));
                    hold=6;
                } else if(phase==1) {
                    Actors.face(mob,pier.at(job.desk));
                    mob.swingMainHand();
                    trades.cue(job,mob);
                    hold=12;
                } else hold=4;
                return;
            }
            if(!Actors.at(mob,pier.at(dest))) { hold=0; return; }
            if(--hold>0) return;
            if(phase==1) {
                if(!pier.station(job) || !task.process.complete()) { reset("材料有变，稍后再试",30); return; }
                hand(task.result);
            }
            if(++phase<=2) return;
            if(pier.station(job) && task.receipt.complete()) {
                last=task.label; success++; completed++;
                say(last);
                Actors.flash(mob.getLocation(),Particle.HAPPY_VILLAGER);
                reset("已完成 · "+last,12);
            } else reset("条件变化，重新核对",30);
        }
    }
}
