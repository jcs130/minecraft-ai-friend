package city.qideng.workshop;

import java.util.*;
import org.bukkit.Material;
import org.bukkit.NamespacedKey;
import org.bukkit.block.Barrel;
import org.bukkit.inventory.Inventory;
import org.bukkit.inventory.ItemStack;
import org.bukkit.persistence.PersistentDataContainer;
import static org.bukkit.Material.*;
import static org.bukkit.persistence.PersistentDataType.*;
import static org.bukkit.persistence.PersistentDataType.STRING;

/** Isolated main-thread snapshot. Inventory and its work record travel in the same tile save. */
final class Stock {
    private final Pier pier;
    final Job job;
    private final Barrel tile;
    private final PersistentDataContainer data;
    final Inventory items;
    private final long revision;
    private boolean done;

    private static NamespacedKey key(String key) { return new NamespacedKey("qidengworkshop",key); }

    static Stock read(Pier pier,Job job) {
        if(!pier.loaded() || !(pier.block(job.barrel).getState() instanceof Barrel b) || !pier.matched(job,b))
            throw new IllegalStateException("unavailable stockroom "+job.id);
        return new Stock(pier,job,b);
    }

    private Stock(Pier pier,Job job,Barrel tile) {
        this.pier=pier; this.job=job; this.tile=tile;
        data=tile.getPersistentDataContainer();
        items=tile.getSnapshotInventory();
        revision=time("revision");
    }

    String get(String name,String fallback) { return data.getOrDefault(key(name),STRING,fallback); }
    int n(String name) { return data.getOrDefault(key(name),INTEGER,0); }
    boolean paused() { return time("pause_until")>System.currentTimeMillis(); }
    long time(String name) { return data.getOrDefault(key(name),LONG,0L); }
    void put(String name,String value) { data.set(key(name),STRING,value); }
    void set(String name,int value) { data.set(key(name),INTEGER,value); }
    void deadline(String name,long value) { data.set(key(name),LONG,value); }
    ItemStack gear(String name) {
        byte[] bytes=data.get(key(name),BYTE_ARRAY);
        return bytes==null?ItemStack.empty():ItemStack.deserializeBytes(bytes);
    }
    void gear(String name,ItemStack item) {
        if(item.isEmpty()) data.remove(key(name));
        else data.set(key(name),BYTE_ARRAY,item.serializeAsBytes());
    }

    boolean has(Material type,int amount) { return items.containsAtLeast(ItemStack.of(type),amount); }
    boolean spend(Material type,int amount) {
        return amount>0 && has(type,amount) && items.removeItem(ItemStack.of(type,amount)).isEmpty();
    }
    boolean add(ItemStack value) { return items.addItem(value.clone()).isEmpty(); }
    boolean current() {
        return !done && pier.loaded() && tile.getBlock().getState() instanceof Barrel b
            && pier.matched(job,b) && b.getPersistentDataContainer().getOrDefault(key("revision"),LONG,0L)==revision
            && b.getInventory().getViewers().isEmpty();
    }
    void save() {
        if(!current()) throw new IllegalStateException("stale stock "+job.id);
        done=true;
        deadline("revision",revision+1);
        if(!tile.update(false,false)) throw new IllegalStateException("stock write "+job.id);
    }
    // Only neighbouring pairs in the very same chunk can hand off. No callbacks or async work in between.
    void handoff(Stock destination) {
        if (destination.job==job || destination.pier!=pier
                || tile.getX()>>4 != destination.tile.getX()>>4 || tile.getZ()>>4 != destination.tile.getZ()>>4
                || !current() || !destination.current()) throw new IllegalStateException("stock transfer");
        var original=tile.getBlock().getState();
        save();
        try { destination.save(); }
        catch(RuntimeException failure) {
            if (!original.update(false,false)) throw new IllegalStateException("stock recovery needed",failure);
            throw failure;
        }
    }

    static void seed(Job job,Barrel tile) {
        Inventory bin=tile.getSnapshotInventory();
        if(!bin.isEmpty()) throw new IllegalStateException("stockroom not empty");
        ItemStack[] supply=switch(job) {
            case SMITH -> new ItemStack[]{ItemStack.of(IRON_INGOT,16),ItemStack.of(STICK,12),
                    ItemStack.of(Material.STRING,12),ItemStack.of(DIAMOND,2),ItemStack.of(PRISMARINE_SHARD,12)};
            case ARMOR -> new ItemStack[]{ItemStack.of(IRON_INGOT,64),ItemStack.of(IRON_INGOT,32)};
            case CLERIC -> new ItemStack[]{ItemStack.of(BLAZE_POWDER,12),ItemStack.of(NETHER_WART,12),
                    ItemStack.of(SUGAR,8),ItemStack.of(FERMENTED_SPIDER_EYE,8),ItemStack.of(SPIDER_EYE,8),
                    ItemStack.of(REDSTONE,8),ItemStack.of(GLOWSTONE_DUST,8),ItemStack.of(GLASS_BOTTLE,12),
                    ItemStack.of(GLISTERING_MELON_SLICE,8),ItemStack.of(MAGMA_CREAM,4)};
            case FLETCH -> new ItemStack[]{ItemStack.of(ARROW,64),ItemStack.of(ARROW,64)};
            case SHEEP -> new ItemStack[]{ItemStack.of(SHEARS)};
            case FLAG -> new ItemStack[]{ItemStack.of(STICK,8),ItemStack.of(CYAN_DYE,18),
                    ItemStack.of(ORANGE_DYE,18),ItemStack.of(WHITE_DYE,18),ItemStack.of(RED_DYE,18)};
            case WARD -> new ItemStack[]{ItemStack.of(EMERALD,3)};
        };
        if(!bin.addItem(supply).isEmpty()) throw new IllegalStateException("initial stock");
    }
}
