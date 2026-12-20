package city.qideng.commons;

import city.qideng.session.Session;
import java.util.StringJoiner;
import java.util.logging.Level;
import org.bukkit.Bukkit;
import org.bukkit.GameMode;
import org.bukkit.Material;
import org.bukkit.NamespacedKey;
import org.bukkit.entity.Player;
import org.bukkit.event.inventory.InventoryType;
import org.bukkit.inventory.ItemStack;
import org.bukkit.persistence.PersistentDataType;

/** One per player. The receipt and items live in the same saved player data. */
final class StarterKit {
    private StarterKit() {}
    private static final NamespacedKey RECEIPT=new NamespacedKey("qidengcommons","starter_v1");
    private record Gift(Material kind,int amount,String name) {}
    // Receipt = length of the delivered prefix. Keep this order stable across updates.
    private static final Gift[] GIFTS={
        new Gift(Material.LEATHER_CHESTPLATE,1,"皮革胸甲"),
        new Gift(Material.STONE_PICKAXE,1,"石镐"),
        new Gift(Material.BAKED_POTATO,6,"烤马铃薯×6"),
        new Gift(Material.LANTERN,2,"灯笼×2")
    };

    static void offer(Commons plugin,Player p) { deliver(plugin,p,false); }

    private static void deliver(Commons plugin,Player p,boolean notified) {
        if(!plugin.isEnabled() || !p.isOnline() || Bukkit.getPlayer(p.getUniqueId())!=p
                || p.hasMetadata("NPC") || !Session.ready(p)) return;
        try {
            var data=p.getPersistentDataContainer();
            int next=data.getOrDefault(RECEIPT,PersistentDataType.INTEGER,0);
            if(next<0 || next>GIFTS.length) throw new IllegalStateException("unconfirmed starter receipt");
            if(next==GIFTS.length) return;
            var view=p.getOpenInventory();
            // Never interfere with a crafting sequence, open container, cursor, equipment or hotbar.
            if(!p.isDead() && p.getGameMode()!=GameMode.SPECTATOR && view.getType()==InventoryType.CRAFTING
                    && view.getTopInventory().isEmpty() && p.getItemOnCursor().isEmpty()) {
                var bag=p.getInventory();
                int start=next;
                var names=new StringJoiner("、");
                for(int slot=35;slot>=9 && next<GIFTS.length;slot--) {
                    var before=bag.getItem(slot);
                    if(before!=null && !before.isEmpty()) continue;
                    var gift=GIFTS[next];
                    var item=new ItemStack(gift.kind(),gift.amount());
                    // A synchronous listener failure must not make an ambiguous write replayable.
                    data.set(RECEIPT,PersistentDataType.INTEGER,-(next+1));
                    bag.setItem(slot,item);
                    if(!item.equals(bag.getItem(slot))) throw new IllegalStateException("starter slot changed");
                    data.set(RECEIPT,PersistentDataType.INTEGER,++next);
                    names.add(gift.name());
                }
                if(next>start) p.saveData();
                if(!notified || next>start) {
                    String received=next>start?"已放入背包后排："+names+"。":"";
                    String left=next<GIFTS.length?"主背包腾出空格后自动补齐，剩 "+(GIFTS.length-next)+" 份。":"";
                    p.sendMessage("〔启程礼〕"+received+left);
                    notified=true;
                }
            }
            if(next<GIFTS.length) {
                boolean quiet=notified;
                Bukkit.getScheduler().runTaskLater(plugin,()->deliver(plugin,p,quiet),60L);
            }
        } catch(RuntimeException failure) {
            plugin.getLogger().log(Level.SEVERE,"Starter kit held for review "+p.getUniqueId(),failure);
            p.sendMessage("〔启程礼〕发放暂缓，请联系管理员核对。");
        }
    }
}
