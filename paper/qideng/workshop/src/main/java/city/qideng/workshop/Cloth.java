package city.qideng.workshop;

import java.util.*;
import org.bukkit.*;
import org.bukkit.block.Banner;
import org.bukkit.inventory.ItemStack;
import org.bukkit.inventory.meta.BannerMeta;
import org.bukkit.inventory.meta.Damageable;
import static org.bukkit.Material.*;
import static city.qideng.workshop.Job.*;

final class Cloth {
    static final long LAYER_MS=120_000;
    static final long GRAZE_MS=90_000;
    private final Crew crew;
    private final Pier pier;
    private final Random rng=new Random();
    private Set<PatternGoal> live=Set.of();

    Cloth(Crew crew) { this.crew=crew; pier=crew.pier; }

    private static int shears(Stock bin) {
        for(int i=0;i<bin.items.getSize();i++) {
            ItemStack item=bin.items.getItem(i);
            if(item!=null && item.getType()==SHEARS) return i;
        }
        return -1;
    }

    void graze() {
        Stock stock=crew.read(SHEEP);
        for(int i=0;i<crew.flock.size();i++) {
            var animal=crew.flock.get(i);
            if(!animal.isSheared()) continue;
            long left=stock.time("graze"+i)-System.currentTimeMillis();
            if(left>0) {
                if(left<=2000 && left>1000) animal.playEffect(EntityEffect.SHEEP_EAT_GRASS);
                continue;
            }
            if(animal.getLocation().getBlock().getRelative(0,-1,0).getType()!=GRASS_BLOCK) continue;
            animal.setSheared(false);
            Actors.flash(animal.getLocation(),Particle.HAPPY_VILLAGER);
        }
    }

    // The shears and cut wool remain in escrow on the sheep barrel if the player walks away
    // mid-trip. A new body finishes the same delivery instead of shearing that sheep twice.
    private boolean returnWool(ItemStack fleece) {
        var b=crew.read(SHEEP);
        ItemStack tool=b.gear("issued");
        if(!b.gear("fleece").equals(fleece) || !tool.isEmpty() && !b.add(tool) || !b.add(fleece)) return false;
        b.gear("fleece",ItemStack.empty());
        b.gear("issued",ItemStack.empty());
        b.set("wool",b.n("wool")+fleece.getAmount());
        b.save();
        return true;
    }

    Crew.Task shear(Crew.Worker worker,Stock bin) {
        var pending=bin.gear("fleece");
        if(!pending.isEmpty())
            return new Crew.Task("送回上次的羊毛与剪刀",SHEEP.work,SHEEP.work,SHEEP.stock,pending,pending,
                    ()->returnWool(pending));
        if(shears(bin)<0) return Trades.wait(worker,"料桶里少一把剪刀");
        for(int i=0;i<crew.flock.size();i++) {
            var animal=crew.flock.get(i);
            if(!animal.isAdult() || animal.isSheared()) continue;
            int slot=i;
            Material color=animal.getColor()==DyeColor.GRAY?GRAY_WOOL:WHITE_WOOL;
            int quantity=1+rng.nextInt(3);
            ItemStack fleece=ItemStack.of(color,quantity);
            if(!bin.add(fleece)) return Trades.wait(worker,"木桶满了，先整理羊毛");
            Spot stand=Crew.pasture(i).by(0,-1);
            return new Crew.Task("入仓 · "+Trades.name(color)+" × "+quantity,SHEEP.stock,stand,SHEEP.stock,
                    bin.items.getItem(shears(bin)).clone(),fleece,()->{
                Stock actual=crew.read(SHEEP);
                int tool=shears(actual);
                if(tool<0 || !animal.isValid() || animal.isSheared() || !animal.isAdult()
                    || !Actors.at(animal,pier.at(Crew.pasture(slot)))) return false;
                ItemStack scissors=actual.items.getItem(tool);
                Actors.face(worker.mob,animal.getLocation());
                Damageable damage=(Damageable)scissors.getItemMeta();
                actual.items.setItem(tool,null);
                if(damage.getDamage()+1<scissors.getType().getMaxDurability()) {
                    damage.setDamage(damage.getDamage()+1);
                    scissors.setItemMeta(damage);
                    actual.gear("issued",scissors);
                }
                actual.gear("fleece",fleece);
                actual.deadline("graze"+slot,System.currentTimeMillis()+GRAZE_MS);
                actual.save();
                animal.setSheared(true);
                pier.world.playSound(animal.getLocation(),Sound.ENTITY_SHEEP_SHEAR,.65f,1);
                Actors.flash(animal.getLocation(),Particle.CLOUD);
                return true;
            },()->returnWool(fleece));
        }
        return Trades.wait(worker,"羊群在吃草，等羊毛长好");
    }

    void hang(Stock flags) {
        live=Set.of();
        if(!(pier.block(POLE).getState() instanceof Banner pole)) return;
        var item=flags.gear("banner");
        var patterns=item.isEmpty()?List.<org.bukkit.block.banner.Pattern>of():((BannerMeta)item.getItemMeta()).getPatterns();
        if(!pole.getPatterns().equals(patterns)) {
            pole.setPatterns(patterns);
            if(!pole.update(false,false)) return;
        }
        EnumSet<PatternGoal> effects=EnumSet.noneOf(PatternGoal.class);
        for(var p:patterns) for(var g:PatternGoal.values()) if(g.pattern.equals(p.getPattern())) effects.add(g);
        live=effects;
    }

    boolean has(PatternGoal effect) {
        return live.contains(effect) && pier.station(FLAG) && pier.block(POLE).getType()==WHITE_BANNER;
    }

    static String list(Stock stock) {
        ItemStack flag=stock.gear("banner");
        if(flag.isEmpty()) return "等六团白羊毛和一根木棍";
        var patterns=((BannerMeta)flag.getItemMeta()).getPatterns();
        StringJoiner title=new StringJoiner(" · ");
        for(var layer:patterns) for(var g:PatternGoal.values()) if(g.pattern.equals(layer.getPattern())) title.add(g.title);
        return patterns.size()+"/6 层"+(patterns.size()<6?"，下层约 "+Math.max(0,(stock.time("next")-System.currentTimeMillis()+999)/1000)+" 秒":"")
            +(patterns.isEmpty()?"":"\n"+title);
    }

    static Material dye(Stock flags) {
        var colors=List.of(CYAN_DYE,ORANGE_DYE,RED_DYE,WHITE_DYE);
        for(int i=0;i<colors.size();i++) {
            Material next=colors.get((flags.n("layers")+i)%colors.size());
            if(flags.has(next,1)) return next;
        }
        return null;
    }

    Crew.Task sew(Crew.Worker w,Stock bin) {
        if(pier.block(POLE).getType()!=WHITE_BANNER) return Trades.wait(w,"旗座不在原位");
        var cloth=bin.gear("banner");
        if(cloth.isEmpty() || bin.n("replace")==1) {
            if(!bin.has(STICK,1)) return Trades.wait(w,"缺一根木棍");
            boolean prepared=bin.has(WHITE_WOOL,6);
            if(!prepared && !crew.read(SHEEP).has(WHITE_WOOL,6)) return Trades.wait(w,"等牧羊人的料桶攒够六团白羊毛");
            return new Crew.Task("接过羊毛，立好素旗",prepared?FLAG.stock:SHEEP.stock,FLAG.work,POLE.by(-1,0),
                ItemStack.of(WHITE_WOOL),ItemStack.of(WHITE_BANNER),()->{
                    Stock wool=crew.read(SHEEP),flag=crew.read(FLAG);
                    if(!pier.station(SHEEP) || pier.block(POLE).getType()!=WHITE_BANNER
                            || !(prepared?flag:wool).spend(WHITE_WOOL,6) || !flag.spend(STICK,1)) return false;
                    flag.gear("banner",ItemStack.of(WHITE_BANNER));
                    flag.set("layers",0);
                    flag.set("replace",0);
                    flag.deadline("next",System.currentTimeMillis()+LAYER_MS);
                    if(prepared) flag.save(); else wool.handoff(flag);
                    hang(flag);
                    return true;
                });
        }
        if(bin.n("layers")>=6) return Trades.wait(w,"六层旗已成 · 可选择重织");
        if(System.currentTimeMillis()<bin.time("next")) return Trades.wait(w,"染料晾干中 · 已织 "+bin.n("layers")+" 层");
        var raw=dye(bin);
        if(raw==null) return Trades.wait(w,"缺青、橙、红或白色染料");
        var goal=PatternGoal.choice(bin);
        var actual=PatternGoal.pick(goal,rng);
        var layer=actual.layer(DyeColor.valueOf(raw.name().replace("_DYE","")));
        cloth.editMeta(BannerMeta.class,meta->meta.addPattern(layer));
        return new Crew.Task("旗纹 · "+actual.title+(goal==actual?"":"（异纹）"),FLAG.stock,FLAG.work,POLE.by(-1,0),
                ItemStack.of(raw),cloth,()->{
            Stock flags=crew.read(FLAG);
            if(pier.block(POLE).getType()!=WHITE_BANNER || flags.n("layers")!=bin.n("layers")
                    || flags.time("next")>System.currentTimeMillis() || !flags.spend(raw,1)) return false;
            flags.gear("banner",cloth);
            flags.set("layers",flags.n("layers")+1);
            flags.deadline("next",System.currentTimeMillis()+LAYER_MS);
            flags.save();
            hang(flags);
            Actors.flash(pier.at(POLE),Particle.END_ROD);
            return true;
        });
    }
}
