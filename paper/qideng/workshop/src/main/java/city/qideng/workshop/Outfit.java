package city.qideng.workshop;

import org.bukkit.Material;
import org.bukkit.inventory.EquipmentSlot;
import org.bukkit.inventory.ItemStack;
import org.bukkit.inventory.meta.Damageable;
import static city.qideng.workshop.Job.*;
import static org.bukkit.Material.*;

/** Only the registered escorts have fittings. No player, wild mob or shop inventory is a target. */
final class Outfit {
    private final Crew crew;
    int reconciled;
    Outfit(Crew crew) { this.crew=crew; }
    private Watch watch() { return crew.plugin.watch; }

    static Order plan(Stock bin,int member) {
        return member==1 ? Order.BOWKIT : member==2 ? Order.FORK : Order.valueOf(bin.get("order","SWORD"));
    }
    static Order kind(ItemStack item) {
        for(Order order:Order.values()) if(order.result==item.getType()) return order;
        throw new IllegalStateException("unknown escort item");
    }
    private static String rack(Order order) { return "rack_"+order.name().toLowerCase(java.util.Locale.ROOT); }
    static String key(int member,EquipmentSlot slot) { return "member"+member+"_"+slot.name().toLowerCase(java.util.Locale.ROOT); }
    static int wear(ItemStack item) {
        return item.getItemMeta() instanceof Damageable m?m.getDamage():0;
    }
    static String coverage(Stock bin) { return pieces(bin)+"/"+(Watch.SIZE*Plate.values().length); }
    static int pieces(Stock bin) {
        int total=0;
        for(int i=0;i<Watch.SIZE;i++) for(Plate p:Plate.values()) if(!bin.gear(key(i,p.slot)).isEmpty()) total++;
        return total;
    }

    static void equip(Watch watch,int member,EquipmentSlot slot,ItemStack item) {
        watch.escort(member).getEquipment().setItem(slot,item.clone(),true);
    }

    void dress() {
        Stock forge=crew.read(SMITH),armor=crew.read(ARMOR);
        for(int i=0;i<Watch.SIZE;i++) {
            equip(watch(),i,EquipmentSlot.HAND,forge.gear(key(i,EquipmentSlot.HAND)));
            for(var p:Plate.values()) equip(watch(),i,p.slot,armor.gear(key(i,p.slot)));
        }
    }

    void wearDown(int member,EquipmentSlot slot,int amount) {
        Stock store=crew.read(slot==EquipmentSlot.HAND?SMITH:ARMOR);
        String key=key(member,slot);
        var item=store.gear(key);
        if(item.isEmpty()) return;
        int damage=wear(item)+amount;
        if(damage>=item.getType().getMaxDurability()) item=ItemStack.empty();
        else item.editMeta(Damageable.class,m->m.setDamage(damage));
        store.gear(key,item);
        store.save();
        equip(watch(),member,slot,item);
    }

    private Crew.Task supply(int member,EquipmentSlot slot,String action,Material mat,int cost,Order order,ItemStack item) {
        Job job=slot==EquipmentSlot.HAND?SMITH:ARMOR;
        String key=key(member,slot);
        var recipient=watch().escort(member);
        Spot delivery=Watch.HOME[member].by(-1,0);
        var before=crew.read(job).gear(key);
        var arriving=recipient.getEquipment().getItem(slot);
        // Only the barrel owns the equipment. A temporary body is a non-looting mirror of that
        // record. Resync only our own, same-type visual copy before preparing an order.
        if(!arriving.equals(before)) {
            if(!Actors.own(recipient) || !recipient.isValid() || arriving.getType()!=before.getType())
                throw new IllegalStateException("outfit mismatch "+member+" "+slot+" "+arriving.getType()+" vs "+before.getType());
            if(++reconciled<=3) crew.plugin.getLogger().info("YARD mirror member="+member+" slot="+slot+" type="
                +arriving.getType()+" damage="+wear(arriving)+" recorded="+wear(before));
            equip(watch(),member,slot,before);
            if(!recipient.getEquipment().getItem(slot).equals(before)) throw new IllegalStateException("equipment mirror failed");
        }
        boolean fixing=order==null && !before.isEmpty();
        return new Crew.Task(Watch.NAMES[member]+" · "+action,job.stock,job.work,delivery,ItemStack.of(mat),item,()->{
            if(!watch().accepts(member) || !recipient.getEquipment().getItem(slot).equals(before)
                    || !recipient.hasLineOfSight(crew.workers.get(job).mob)) return false;
            var bin=crew.read(job);
            if(!bin.gear(key).equals(before) || fixing && bin.n("no_repair")==1) return false;
            if(order!=null) {
                if(plan(bin,member)!=order || bin.n("skip"+member)==1) return false;
                var reserve=bin.gear(rack(order));
                if(!reserve.isEmpty()) {
                    if(!reserve.equals(item)) return false;
                    bin.gear(rack(order),ItemStack.empty());
                } else if(!order.take(bin)) return false;
                if(!before.isEmpty()) {
                    var home=rack(kind(before));
                    if(!bin.gear(home).isEmpty()) return false;
                    bin.gear(home,before);
                }
            } else if(!bin.spend(mat,cost)) return false;
            bin.gear(key,item);
            bin.set(fixing?"mended":"made",bin.n(fixing?"mended":"made")+1);
            bin.save();
            equip(watch(),member,slot,item);
            Actors.flash(recipient.getLocation(),org.bukkit.Particle.POOF);
            return true;
        });
    }

    private Crew.Task mend(Crew.Worker w,Stock bin,int member,EquipmentSlot slot,Material cost,String label) {
        ItemStack old=bin.gear(key(member,slot));
        if(old.isEmpty() || wear(old)==0 || !watch().accepts(member)) return null;
        if(!bin.has(cost,1)) return Trades.wait(w,"修补要一份"+Trades.name(cost));
        ItemStack item=old.clone();
        item.editMeta(Damageable.class,m->m.setDamage(0));
        return supply(member,slot,"修好"+label,cost,1,null,item);
    }

    Crew.Task forge(Crew.Worker w,Stock bin) {
        // Empty hands first. A requested change keeps the worn item, including its current damage.
        String shortage=null;
        for(int pass=0;pass<2;pass++) for(int i=0;i<Watch.SIZE;i++) {
            if(!watch().accepts(i) || bin.n("skip"+i)==1) continue;
            Order order=plan(bin,i);
            ItemStack now=bin.gear(key(i,EquipmentSlot.HAND));
            if(now.isEmpty()!=(pass==0) || now.getType()==order.result) continue;
            ItemStack spare=bin.gear(rack(order));
            if(spare.isEmpty() && !order.take(crew.read(SMITH))) {
                shortage="等"+order.title+"的材料 · "+recipe(order);
                continue;
            }
            return supply(i,EquipmentSlot.HAND,(pass==0?"配":"换上")+order.title,
                spare.isEmpty()?order.main():order.result,0,order,spare.isEmpty()?ItemStack.of(order.result):spare);
        }
        if(bin.n("no_repair")==0) for(int i=0;i<Watch.SIZE;i++) {
            ItemStack now=bin.gear(key(i,EquipmentSlot.HAND));
            if(now.isEmpty()) continue;
            Order order=kind(now);
            var repair=mend(w,bin,i,EquipmentSlot.HAND,order.main(),order.title);
            if(repair!=null) return repair;
        }
        return Trades.wait(w,shortage!=null?shortage:watch().away()?"等守渡队回营":"配装齐备，等候新单");
    }

    static String recipe(Order pick) {
        if(pick==Order.FORK) return "海晶碎片×6、钻石×2";
        if(pick==Order.BOWKIT) return "木棍×3、线×3";
        return "铁锭×"+pick.iron+"、木棍×"+pick.sticks;
    }

    Crew.Task armor(Crew.Worker w,Stock bin) {
        // Across all escorts choose the least expensive eligible slot first.
        if(bin.n("no_fit")==0) for(Plate plate:Plate.values()) for(int i=0;i<Watch.SIZE;i++) {
            if(watch().accepts(i) && bin.gear(key(i,plate.slot)).isEmpty()) {
                if(!bin.has(IRON_INGOT,plate.cost)) return Trades.wait(w,"下一件"+plate.title+"需 "+plate.cost+" 枚铁锭");
                // Sunlight can consume helmet durability on an undead body even with no combat.
                // Mark only our non-dropping helmets; the drill still records explicit wearDown().
                var item=ItemStack.of(plate.material);
                if(plate.slot==EquipmentSlot.HEAD) item.editMeta(meta->meta.setUnbreakable(true));
                return supply(i,plate.slot,"补"+plate.title,IRON_INGOT,plate.cost,null,item);
            }
        }
        if(bin.n("no_repair")==0) for(Plate plate:Plate.values()) for(int i=0;i<Watch.SIZE;i++) {
            var repair=mend(w,bin,i,plate.slot,IRON_INGOT,plate.title);
            if(repair!=null) return repair;
        }
        return Trades.wait(w,watch().away()?"等守渡队回营":"守渡队护甲 "+coverage(bin));
    }
}
