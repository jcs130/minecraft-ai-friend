package city.qideng.workshop;

import java.util.*;
import org.bukkit.*;
import org.bukkit.entity.Player;
import org.bukkit.inventory.ItemStack;
import org.bukkit.inventory.meta.PotionMeta;
import org.bukkit.persistence.PersistentDataType;
import static city.qideng.workshop.Job.*;
import static city.qideng.workshop.Slate.Choice;
import static net.kyori.adventure.text.format.NamedTextColor.*;
import static org.bukkit.Material.*;

/** One explicit hand-off at a time. No public chest view, shift-click path or ground drops. */
final class Stores {
    private static final NamespacedKey COLLECT=new NamespacedKey("qidengworkshop","collect_after");
    private final Counter counter;
    Stores(Counter counter) { this.counter=counter; }

    private static int count(Stock b,Material type) {
        int total=0;
        for(var item:b.items.getStorageContents()) if(item!=null && item.getType()==type) total+=item.getAmount();
        return total;
    }
    private static int room(Stock stock,Material type) {
        // Leave slots free for products, mixed ingredients and returned tools.
        int limit=switch(stock.job) {
            case SHEEP -> 3;
            case FLETCH,ARMOR -> 192;
            case WARD -> 12;
            default -> type.getMaxStackSize();
        };
        return Math.max(0,limit-count(stock,type));
    }
    private static boolean ordinary(ItemStack held,Job job) {
        return !held.isEmpty() && Trades.accepts(job,held.getType()) && held.isSimilar(ItemStack.of(held.getType()));
    }
    private static ItemStack finished(Stock b) {
        if(b.job==SHEEP) {
            for(Material color:List.of(GRAY_WOOL,WHITE_WOOL))
                if(b.has(color,color==GRAY_WOOL?1:7)) return ItemStack.of(color);
        }
        if(b.job==CLERIC) for(var item:b.items.getStorageContents()) {
            if(item==null || item.getType()!=POTION && item.getType()!=SPLASH_POTION
                    || !(item.getItemMeta() instanceof PotionMeta meta)) continue;
            var type=meta.getBasePotionType();
            if(type==null || Formula.describe(type).equals("清水")) continue;
            var actual=Formula.product(item.getType(),type,1);
            if(item.equals(actual)) return actual;
        }
        return ItemStack.empty();
    }
    private static String title(ItemStack item) {
        return (item.getItemMeta() instanceof PotionMeta m?Formula.describe(m.getBasePotionType()):"")+Trades.name(item.getType());
    }
    private static long remaining(Player p) {
        return p.getPersistentDataContainer().getOrDefault(COLLECT,PersistentDataType.LONG,0L)-System.currentTimeMillis();
    }
    void options(Player p,Stock stock,List<Choice> choices,Slate slate) {
        if(p.getGameMode()!=GameMode.SURVIVAL) return;
        Job job=stock.job;
        ItemStack held=p.getInventory().getItemInMainHand().clone();
        if(ordinary(held,job)) {
            int limit=Math.min(held.getAmount(),room(stock,held.getType()));
            if(limit>0) {
                choices.add(new Choice("捐 1 份"+title(held),YELLOW,()->confirm(p,job,held,1,slate)));
                if(limit>1) choices.add(new Choice("捐 "+limit+" 份"+title(held),YELLOW,()->confirm(p,job,held,limit,slate)));
            } else choices.add(new Choice("这种原料已充足",GRAY,()->counter.stock(p,job)));
        }
        var product=finished(stock);
        if(!product.isEmpty()) {
            String action=remaining(p)>0?"冷却 "+(remaining(p)+999)/1000+" 秒":"领取"+title(product);
            choices.add(new Choice(action,GREEN,"空手领一份成品，每人每分钟一次。",()->collect(p,job,product)));
        }
    }
    private void confirm(Player p,Job j,ItemStack held,int n,Slate slate) {
        if(!counter.barrel(p,j)) return;
        slate.show(p,held.getType(),"百工公仓  ·  确认捐料",j.name+"将收下 "+title(held)+" × "+n,
            "从你的主手扣除，交给全渡口使用。交付后无法取回。",2,
            List.of(new Choice("确认捐入",GOLD,()->donate(p,j,held,n)),new Choice("取消",()->counter.stock(p,j))));
    }
    private void donate(Player p,Job job,ItemStack before,int n) {
        if(!counter.barrel(p,job) || p.getGameMode()!=GameMode.SURVIVAL) return;
        var inv=p.getInventory();
        if(n<1 || before.getAmount()<n || !inv.getItemInMainHand().equals(before) || !ordinary(before,job)) {
            p.sendMessage("主手物品变了，未扣除。"); return;
        }
        var bin=counter.bin(job);
        if(room(bin,before.getType())<n || !bin.add(before.asQuantity(n)) || !bin.current()) {
            p.sendMessage("公仓余量有变化，未扣除。"); return;
        }
        inv.setItemInMainHand(n==before.getAmount()?ItemStack.empty():before.asQuantity(before.getAmount()-n));
        try { bin.save(); }
        catch(RuntimeException failure) { inv.setItemInMainHand(before); throw failure; }
        p.sendMessage(job.name+"收到了 "+title(before)+" × "+n+"，谢谢你为渡口添料。");
    }
    private void collect(Player p,Job job,ItemStack item) {
        if(!counter.barrel(p,job) || p.getGameMode()!=GameMode.SURVIVAL) return;
        if(!p.getInventory().getItemInMainHand().isEmpty()) { p.sendMessage("请空出主手再领取。"); return; }
        if(remaining(p)>0) { p.sendMessage("每人每分钟可领一份成品。"); return; }
        var b=counter.bin(job);
        if(item.isEmpty() || !finished(b).equals(item) || !b.items.removeItem(item.clone()).isEmpty()) {
            p.sendMessage("成品已经交给其他旅人，请刷新公仓。"); return;
        }
        b.save();
        p.getPersistentDataContainer().set(COLLECT,PersistentDataType.LONG,System.currentTimeMillis()+60_000);
        p.getInventory().setItemInMainHand(item);
        p.sendMessage("已领取一份"+title(item)+"。");
    }
}
