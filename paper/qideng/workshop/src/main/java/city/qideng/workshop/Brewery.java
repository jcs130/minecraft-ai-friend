package city.qideng.workshop;

import java.util.*;
import org.bukkit.*;
import org.bukkit.block.data.Levelled;
import org.bukkit.inventory.ItemStack;
import org.bukkit.inventory.meta.PotionMeta;
import org.bukkit.potion.PotionType;
import static org.bukkit.Material.*;
import static city.qideng.workshop.Job.*;

/** The sealed batch is kept with the cleric's barrel, not deduced from a water block. */
final class Brewery {
    static final Spot LIP=VAT.by(-1,0);
    final Crew crew;
    final Pier pier;

    Brewery(Crew crew) { this.crew=crew; pier=crew.pier; }

    private boolean kettle() {
        Material type=pier.block(VAT).getType();
        return type==CAULDRON || type==WATER_CAULDRON;
    }

    void surface(Stock b) {
        if (!kettle()) return;
        int dose=b.n("doses");
        var cauldron=pier.block(VAT);
        int level=dose>0?dose:3; // river intake refills with clear water after the last serving
        if (cauldron.getBlockData() instanceof Levelled l && l.getLevel()==level) return;
        var water=(Levelled)WATER_CAULDRON.createBlockData();
        water.setLevel(level);
        cauldron.setBlockData(water,false);
    }

    void steam() {
        var b=crew.read(CLERIC);
        if(!kettle() || b.n("doses")==0 && b.n("stage")==0) return;
        var loc=pier.at(VAT).add(0,.95,0);
        if(b.n("doses")==0) {
            pier.world.spawnParticle(Particle.CAMPFIRE_COSY_SMOKE,loc,2,.12,.08,.12,.005);
        } else {
            var effects=liquid(b).getPotionEffects();
            var color=effects.isEmpty()?Color.AQUA:effects.getFirst().getType().getColor();
            pier.world.spawnParticle(Particle.DUST,loc,12,.18,.08,.18,0,new Particle.DustOptions(color,1.1f));
        }
    }

    static PotionType liquid(Stock b) { return PotionType.valueOf(b.get("liquid","WATER")); }
    static String vessel(Stock b) { return b.get("bottling","vat"); }

    static String report(Stock b) {
        var formula=Formula.choice(b);
        int n=b.n("doses");
        if (n>0) return Formula.describe(liquid(b))+" · 锅中还剩 "+n+" 份";
        var cost=formula.steps(b.get("strength","plain"));
        return "已投 "+b.n("stage")+"/"+cost.size()+" · 下一味 "+Trades.name(cost.get(b.n("stage")));
    }

    Crew.Task brew(Crew.Worker w,Stock bin) {
        if(!kettle()) return Trades.wait(w,"缺少配套炼药锅");
        int dose=bin.n("doses");
        String vessel=vessel(bin);
        if(dose>0) {
            if(vessel.equals("vat")) return Trades.wait(w,report(bin)+"，等制箭师来取");
            boolean splash=vessel.equals("splash");
            if(!bin.has(GLASS_BOTTLE,1) || splash && !bin.has(GUNPOWDER,1))
                return Trades.wait(w,"缺玻璃瓶"+(splash?"或火药":""));
            ItemStack potion=Formula.product(splash?SPLASH_POTION:POTION,liquid(bin),1);
            if(!bin.spend(GLASS_BOTTLE,1) || splash && !bin.spend(GUNPOWDER,1) || !bin.add(potion))
                return Trades.wait(w,"料桶已满，请先取走药水");
            return new Crew.Task("收好一瓶"+Formula.describe(liquid(bin)),CLERIC.stock,LIP,CLERIC.stock,
                ItemStack.of(GLASS_BOTTLE),potion,()->{
                    Stock actual=crew.read(CLERIC);
                    if(!kettle() || actual.n("doses")!=dose || liquid(actual)!=liquid(bin)
                            || !vessel(actual).equals(vessel) || !actual.spend(GLASS_BOTTLE,1)
                            || splash && !actual.spend(GUNPOWDER,1) || !actual.add(potion)) return false;
                    actual.set("doses",dose-1);
                    actual.save();
                    surface(actual);
                    return true;
                });
        }
        Formula formula=Formula.choice(bin);
        String strength=bin.get("strength","plain");
        List<Material> cost=formula.steps(strength);
        int stage=bin.n("stage");
        Material raw=cost.get(stage);
        if(!bin.has(raw,1)) return Trades.wait(w,"第 "+(stage+1)+" 步缺"+Trades.name(raw)+"，已投材料保留");
        if(stage==0) {
            // Check a disposable snapshot for the entire bill, including duplicate reagents.
            for(Material ingredient:cost) if(!bin.spend(ingredient,1))
                return Trades.wait(w,"等"+Trades.name(ingredient)+"凑齐再开锅，可改选其他方子");
        }
        PotionType product=formula.type(strength);
        boolean finish=stage+1==cost.size();
        String receipt=finish?Formula.describe(product)+"出锅 · 三份":"入锅 · "+Trades.name(raw);
        return new Crew.Task(receipt,CLERIC.stock,CLERIC.work,LIP,ItemStack.of(raw),ItemStack.of(raw),()->{
            Stock actual=crew.read(CLERIC);
            if(!kettle() || actual.n("doses")!=0 || actual.n("stage")!=stage
                    || formula!=Formula.choice(actual) || !strength.equals(actual.get("strength","plain"))
                    || !actual.spend(raw,1)) return false;
            actual.set("stage",finish?0:stage+1);
            if(finish) {
                actual.put("liquid",product.name());
                actual.set("doses",3);
                actual.set("batches",actual.n("batches")+1);
                if(actual.n("queued")==1) {
                    actual.put("formula",actual.get("next","SLOW"));
                    actual.put("strength",actual.get("next_strength","plain"));
                    actual.set("queued",0);
                }
            }
            actual.save();
            surface(actual);
            Actors.face(w.mob,pier.at(VAT));
            Actors.flash(pier.at(VAT),Particle.BUBBLE_POP);
            pier.world.playSound(pier.at(VAT),Sound.BLOCK_BREWING_STAND_BREW,.45f,1.35f);
            return true;
        });
    }

    static ItemStack bundle(Stock bin) {
        for (ItemStack item:bin.items.getContents())
            if(item!=null && item.getType()==TIPPED_ARROW && item.getAmount()>=8) return item.asQuantity(8);
        return null;
    }

    Crew.Task fletch(Crew.Worker w,Stock bin) {
        Watch watch=crew.plugin.watch;
        ItemStack arrows=bundle(bin);
        if(arrows!=null && bin.gear("quiver").isEmpty() && watch.accepts(1)
                && watch.escort(1).getEquipment().getItemInMainHand().getType()==BOW) {
            var to=Watch.HOME[1].by(1,0);
            return new Crew.Task("弓手收到八支药箭",FLETCH.stock,FLETCH.work,to,
                    arrows,arrows,()->{
                Stock actual=crew.read(FLETCH);
                if(!watch.accepts(1) || watch.escort(1).getEquipment().getItemInMainHand().getType()!=BOW
                    || !actual.gear("quiver").isEmpty() || !actual.items.removeItem(arrows.clone()).isEmpty()) return false;
                actual.gear("quiver",arrows);
                actual.save();
                watch.quiver(arrows);
                Actors.flash(watch.escort(1).getLocation(),Particle.ENCHANT);
                return true;
            });
        }
        if(arrows!=null) return Trades.wait(w,"八支药箭已备，等弓手空囊回渡");
        var kettle=crew.read(CLERIC);
        if(!kettle() || !pier.station(CLERIC) || kettle.n("doses")<1 || !vessel(kettle).equals("vat"))
            return Trades.wait(w,"等牧师留锅 · 一份浸八支");
        if(!bin.has(ARROW,8)) return Trades.wait(w,"还需要八支普通箭");
        PotionType type=liquid(kettle);
        var tipped=Formula.product(TIPPED_ARROW,type,8);
        if(!bin.spend(ARROW,8) || !bin.add(tipped)) return Trades.wait(w,"料桶没有空位");
        return new Crew.Task("浸好八支"+Formula.describe(type)+"箭",FLETCH.stock,LIP,FLETCH.stock,
                ItemStack.of(ARROW),tipped,()->{
            Stock actual=crew.read(FLETCH),vat=crew.read(CLERIC);
            if(!kettle() || !pier.station(CLERIC) || vat.n("doses")<1 || !vessel(vat).equals("vat")
                    || liquid(vat)!=type || !actual.spend(ARROW,8) || !actual.add(tipped)) return false;
            vat.set("doses",vat.n("doses")-1);
            actual.set("dyed",actual.n("dyed")+8);
            vat.handoff(actual);
            surface(vat);
            return true;
        });
    }
}
