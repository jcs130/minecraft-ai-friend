package city.qideng.guild;

import java.util.*;
import org.bukkit.*;
import org.bukkit.entity.Player;
import org.bukkit.inventory.*;
import org.bukkit.persistence.PersistentDataType;
import static city.qideng.guild.Ledger.*;

/** Only plain vanilla items may leave a backpack. Personal rewards never drop on the ground. */
final class Vault {
    private final Guild guild;
    private final Ledger db;
    private final NamespacedKey stamp;
    private final Set<UUID> blocked=new HashSet<>();

    Vault(Guild g) {
        guild=g; db=g.db; stamp=new NamespacedKey(g,"transfer");
    }
    void enter(Player p) {
        if(blocked.contains(p.getUniqueId())) return;
        db.reconcile(p.getUniqueId(),p.getPersistentDataContainer().get(stamp,PersistentDataType.STRING));
    }
    static int plain(Player p,Material m) {
        ItemStack compare=new ItemStack(m);
        int count=0;
        for(ItemStack item:p.getInventory().getStorageContents())
            if(compare.isSimilar(item)) count+=item.getAmount();
        return count;
    }
    static boolean empty(ItemStack item) { return item==null || item.getType().isAir() || item.getAmount()==0; }

    // Build a complete replacement storage array before any change. Never touch offhand, cursor or armour.
    static ItemStack[] plan(ItemStack[] current,ItemStack item,int delta) {
        ItemStack[] contents=current.clone();
        if(delta>0) {
            int needed=delta;
            for(int i=contents.length-1;i>=0 && needed>0;i--) {
                ItemStack s=contents[i];
                if(!item.isSimilar(s)) continue;
                int n=Math.min(s.getAmount(),needed);
                needed-=n;
                contents[i]=n==s.getAmount()?null:s.asQuantity(s.getAmount()-n);
            }
            check(needed==0,"背包里的普通物资不够。改过名或带特殊资料的物品会保留。");
        } else {
            int adding=-delta;
            for(int pass=0;pass<2;pass++) for(int i=0;i<contents.length && adding>0;i++) {
                ItemStack s=contents[i];
                if(pass==0?!item.isSimilar(s):!empty(s)) continue;
                int present=empty(s)?0:s.getAmount();
                int n=Math.min(adding,item.getMaxStackSize()-present);
                if(n<=0) continue;
                contents[i]=item.asQuantity(n+present);
                adding-=n;
            }
            check(adding==0,"背包里放不下，这份物资继续留在个人箱里。");
        }
        return contents;
    }
    void deposit(Player p,String kind,int total) {
        int need=total-db.page(p.getUniqueId()).count(kind);
        if(need>0) move(p,kind,need);
    }
    int claim(Player p,String kind) {
        int n=Math.min(db.page(p.getUniqueId()).count(kind),item(kind).getMaxStackSize());
        check(n>0,"这份物资已领完。");
        move(p,kind,-n);
        return n;
    }
    private void move(Player p,String kind,int amount) {
        UUID id=p.getUniqueId();
        check(guild.allowed(p) && !blocked.contains(id),"请稍后再来公会柜台核账。");
        check(amount<0 || !kind.contains(":"),"秘宝不能抵交货款。");
        check(empty(p.getItemOnCursor()) && (p.getOpenInventory().getType()==org.bukkit.event.inventory.InventoryType.CRAFTING ||
            p.getOpenInventory().getType()==org.bukkit.event.inventory.InventoryType.CREATIVE),"请先合上容器，放好手里的物品。");
        check(db.pending(id)==null,"上一笔物品还在核对。");
        var next=plan(p.getInventory().getStorageContents(),item(kind),amount);
        var t=db.prepare(id,kind,amount);
        try {
            p.getInventory().setStorageContents(next);
            p.getPersistentDataContainer().set(stamp,PersistentDataType.STRING,t.stamp());
            p.saveData();
            db.reconcile(id,t.stamp());
        } catch(RuntimeException ex) {
            blocked.add(id);
            guild.getLogger().log(java.util.logging.Level.SEVERE,"Guild transfer held for recovery",ex);
            throw new Refused("物资已暂停结算，请联系管理员核对。");
        }
    }
    ItemStack item(String kind) {
        if(kind.contains(":")) return guild.relics.item(kind);
        return new ItemStack(Material.valueOf(kind));
    }
    String label(String kind) {
        if(kind.contains(":")) return guild.relics.label(kind);
        return LABELS.getOrDefault(kind,kind);
    }
    private static final Map<String,String> LABELS=new HashMap<>();
    static {
        String[][] rows={
            {"AMETHYST_SHARD","紫水晶碎片"},{"ARROW","箭"},{"BLAZE_POWDER","烈焰粉"},{"BREAD","面包"},
            {"COPPER_INGOT","铜锭"},{"DIAMOND","钻石"},{"EMERALD","绿宝石"},{"ENDER_PEARL","末影珍珠"},
            {"EXPERIENCE_BOTTLE","附魔之瓶"},{"GLOW_BERRIES","发光浆果"},{"GOLDEN_APPLE","金苹果"},
            {"GOLD_INGOT","金锭"},{"IRON_INGOT","铁锭"},{"LAPIS_LAZULI","青金石"},{"NAUTILUS_SHELL","鹦鹉螺壳"},
            {"PACKED_ICE","浮冰"},{"PHANTOM_MEMBRANE","幻翼膜"},{"PRISMARINE_SHARD","海晶碎片"},
            {"TORCH","火把"},{"STONE_BRICKS","石砖"},{"OAK_PLANKS","橡木木板"},{"REDSTONE","红石粉"},
            {"GLASS_BOTTLE","玻璃瓶"},{"HONEY_BOTTLE","蜂蜜瓶"},{"GLASS","玻璃"},{"SUGAR","糖"},
            {"OAK_LOG","橡木原木"},{"OAK_BOAT","橡木船"},{"STICK","木棍"},{"COAL","煤炭"},
            {"PAPER","纸"},{"BOOK","书"},{"INK_SAC","墨囊"},{"FEATHER","羽毛"},{"LEATHER","皮革"},
            {"WHEAT","小麦"},{"WHEAT_SEEDS","小麦种子"},{"APPLE","苹果"},{"SWEET_BERRIES","甜浆果"},
            {"COMPASS","指南针"},{"MAP","空地图"},{"BLUE_DYE","蓝色染料"},{"WHITE_WOOL","白色羊毛"},
            {"CYAN_WOOL","青色羊毛"},{"BLUE_WOOL","蓝色羊毛"},{"STRING","线"},{"LEAD","拴绳"},
            {"SPRUCE_PLANKS","云杉木板"},{"BAMBOO","竹子"},{"BAMBOO_PLANKS","竹板"},{"LANTERN","灯笼"},
            {"LEATHER_BOOTS","皮革靴子"},{"LEATHER_HELMET","皮革帽子"},{"RABBIT_HIDE","兔子皮"},
            {"HANGING_ROOTS","垂根"},{"COD","鳕鱼"},{"COOKED_COD","熟鳕鱼"},{"SALMON","鲑鱼"},
            {"COOKED_SALMON","熟鲑鱼"},{"KELP","海带"},{"DRIED_KELP","干海带"},{"CARROT","胡萝卜"},
            {"POTATO","马铃薯"},{"BAKED_POTATO","烤马铃薯"},{"GOLDEN_CARROT","金胡萝卜"},{"COOKIE","曲奇"},
            {"SUGAR_CANE","甘蔗"},{"RED_DYE","红色染料"},{"WHITE_CARPET","白色地毯"},{"CYAN_CARPET","青色地毯"},
            {"STONE","石头"},{"COBBLESTONE","圆石"},{"POLISHED_ANDESITE","磨制安山岩"},{"ANDESITE","安山岩"},
            {"SAND","沙子"},{"GLASS_PANE","玻璃板"},{"CLAY_BALL","黏土球"},{"BRICK","红砖"},{"FLINT","燧石"},
            {"IRON_NUGGET","铁粒"},{"IRON_BARS","铁栏杆"},{"IRON_CHAIN","铁链"},{"SHEARS","剪刀"},
            {"BEEF","生牛肉"},{"COOKED_BEEF","牛排"},{"PORKCHOP","生猪排"},{"COOKED_PORKCHOP","熟猪排"},
            {"HAY_BLOCK","干草捆"},{"BONE_MEAL","骨粉"},{"DANDELION","蒲公英"},{"POPPY","虞美人"},
            {"CHERRY_PLANKS","樱花木板"},{"CRAFTING_TABLE","工作台"},{"CANDLE","蜡烛"},{"SNOWBALL","雪球"},
            {"SNOW_BLOCK","雪块"},{"POINTED_DRIPSTONE","滴水石锥"},{"WHITE_BANNER","白色旗帜"},
            {"OAK_SAPLING","橡树树苗"},{"SHIELD","盾牌"},{"GLOWSTONE","荧石"},{"NETHERITE_SCRAP","下界合金碎片"},
            {"IRON_SWORD","铁剑"},{"HONEY_BLOCK","蜂蜜块"},{"STONE_PICKAXE","石镐"},{"OAK_SIGN","橡木告示牌"},{"FLOWER_POT","花盆"},{"GLOWSTONE_DUST","荧石粉"},{"WATER","水面"},{"BOOKSHELF","书架"},{"FURNACE","熔炉"},{"LOOM","织布机"},{"GRASS_BLOCK","草方块"},{"LECTERN","讲台"},{"CAMPFIRE","营火"},{"SPRUCE_LOG","云杉原木"}
        };
        for(String[] row:rows) LABELS.put(row[0],row[1]);
    }
}
