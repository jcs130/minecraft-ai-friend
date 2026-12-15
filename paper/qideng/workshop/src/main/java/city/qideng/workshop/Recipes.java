package city.qideng.workshop;

import java.util.*;
import org.bukkit.*;
import org.bukkit.block.banner.Pattern;
import org.bukkit.block.banner.PatternType;
import org.bukkit.inventory.*;
import org.bukkit.inventory.meta.*;
import org.bukkit.potion.PotionType;
import static org.bukkit.Material.*;

enum Formula {
    NIGHT("夜视",PotionType.NIGHT_VISION,GOLDEN_CARROT),
    HIDE("隐身",PotionType.INVISIBILITY,GOLDEN_CARROT,FERMENTED_SPIDER_EYE),
    FIRE("抗火",PotionType.FIRE_RESISTANCE,MAGMA_CREAM),
    LEAP("跳跃",PotionType.LEAPING,RABBIT_FOOT),
    SLOW("缓慢",PotionType.SLOWNESS,SUGAR,FERMENTED_SPIDER_EYE),
    SPEED("迅捷",PotionType.SWIFTNESS,SUGAR),
    WATER("水肺",PotionType.WATER_BREATHING,PUFFERFISH),
    HEAL("治疗",PotionType.HEALING,GLISTERING_MELON_SLICE),
    HARM("伤害",PotionType.HARMING,GLISTERING_MELON_SLICE,FERMENTED_SPIDER_EYE),
    POISON("剧毒",PotionType.POISON,SPIDER_EYE),
    REGEN("再生",PotionType.REGENERATION,GHAST_TEAR),
    POWER("力量",PotionType.STRENGTH,BLAZE_POWDER),
    WEAK("虚弱",PotionType.WEAKNESS,FERMENTED_SPIDER_EYE),
    FALL("缓降",PotionType.SLOW_FALLING,PHANTOM_MEMBRANE),
    TURTLE("神龟",PotionType.TURTLE_MASTER,TURTLE_HELMET),
    WIND("蓄风",PotionType.WIND_CHARGED,BREEZE_ROD),
    SLIME("渗浆",PotionType.OOZING,SLIME_BLOCK),
    BUG("虫蚀",PotionType.INFESTED,STONE),
    WEB("织网",PotionType.WEAVING,COBWEB);

    final String title;
    final PotionType type;
    final List<Material> ingredients;
    Formula(String title,PotionType type,Material... reagents) {
        this.title=title; this.type=type;
        ingredients=List.of(reagents);
    }
    List<Material> steps(String strength) {
        List<Material> list=new ArrayList<>();
        list.add(BLAZE_POWDER);
        if(this!=WEAK) list.add(NETHER_WART);
        list.addAll(ingredients);
        if(strength.equals("long")) list.add(REDSTONE);
        if(strength.equals("strong")) list.add(GLOWSTONE_DUST);
        return list;
    }
    PotionType type(String strength) {
        return switch(strength) {
            case "plain"->type;
            case "long","strong"->PotionType.valueOf(strength.toUpperCase(Locale.ROOT)+"_"+type.name());
            default->throw new IllegalArgumentException("brew option");
        };
    }
    boolean allows(String mode) {
        try { type(mode); return true; } catch(IllegalArgumentException ex) { return false; }
    }
    static Formula choice(Stock b) { return valueOf(b.get("formula","SLOW")); }
    static String describe(PotionType type) {
        for(var f:values()) if(type==f.type || type.name().equals("LONG_"+f.type.name())
                || type.name().equals("STRONG_"+f.type.name())) {
            return f.title+(type.name().startsWith("STRONG_")?"Ⅱ":type.name().startsWith("LONG_")?"·延时":"");
        }
        return "清水";
    }
    static ItemStack product(Material item,PotionType type,int count) {
        ItemStack made=ItemStack.of(item,count);
        made.editMeta(PotionMeta.class,m->m.setBasePotionType(type));
        return made;
    }
}

enum PatternGoal {
    SWITCH("易手",PatternType.DIAGONAL_LEFT,"换防时为受伤较重的队员分担伤害"),
    FROST("霜冻",PatternType.CROSS,"减慢靠近的演练对手"),
    POWER("力量",PatternType.STRIPE_CENTER,"守渡队命中时增加伤害"),
    REGEN("再生",PatternType.FLOWER,"守渡队在渡口持续恢复"),
    DASH("瞬行",PatternType.STRIPE_DOWNRIGHT,"缩短前卫出手间隔"),
    WEAK("虚弱",PatternType.HALF_HORIZONTAL,"降低对手造成的损耗"),
    RETURN("瞬回",PatternType.RHOMBUS,"低血量队员每场可紧急恢复一次"),
    FEATHER("羽化",PatternType.TRIANGLES_TOP,"让附近旅人获得缓降"),
    SLOW("迟缓",PatternType.STRIPE_BOTTOM,"延长演练对手的行动间隔"),
    HASTE("急行",PatternType.STRAIGHT_CROSS,"让附近旅人获得速度"),
    GLOW("发光",PatternType.CIRCLE,"标亮靠近渡口的怪物");

    final String title,description;
    final PatternType pattern;
    PatternGoal(String title,PatternType pattern,String description) {
        this.title=title; this.pattern=pattern; this.description=description;
    }
    static PatternGoal choice(Stock b) { return valueOf(b.get("goal","HASTE")); }
    Pattern layer(DyeColor dye) { return new Pattern(dye,pattern); }

    static PatternGoal pick(PatternGoal chosen, Random rng) {
        if(rng.nextInt(5)!=0) return chosen;
        return values()[(chosen.ordinal()+1+rng.nextInt(values().length-1))%values().length];
    }
}

enum Order {
    SWORD("剑",IRON_SWORD,2,1,0),
    AXE("斧",IRON_AXE,3,2,0),
    SPEAR("长矛",IRON_SPEAR,1,2,0),
    BOWKIT("弓",BOW,0,3,3),
    FORK("三叉戟",TRIDENT,0,0,0);
    final String title;
    final Material result;
    final int iron,sticks,strings;
    Order(String title,Material result,int iron,int sticks,int strings) {
        this.title=title; this.result=result; this.iron=iron; this.sticks=sticks; this.strings=strings;
    }
    Material main() { return this==BOWKIT?STRING:this==FORK?PRISMARINE_SHARD:IRON_INGOT; }
    boolean take(Stock bin) {
        if (this==FORK) return bin.spend(PRISMARINE_SHARD,6) && bin.spend(DIAMOND,2);
        return (iron==0 || bin.spend(IRON_INGOT,iron)) && bin.spend(STICK,sticks)
                && (strings==0 || bin.spend(STRING,strings));
    }
}

enum Plate {
    BOOTS(EquipmentSlot.FEET,IRON_BOOTS,"铁靴",4),
    HELM(EquipmentSlot.HEAD,IRON_HELMET,"铁盔",5),
    LEGS(EquipmentSlot.LEGS,IRON_LEGGINGS,"护腿",7),
    CHEST(EquipmentSlot.CHEST,IRON_CHESTPLATE,"胸甲",8);
    final EquipmentSlot slot;
    final Material material;
    final String title;
    final int cost;
    Plate(EquipmentSlot slot,Material material,String title,int cost) {
        this.slot=slot; this.material=material; this.title=title; this.cost=cost;
    }
}
