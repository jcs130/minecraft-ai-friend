package city.qideng.workshop;

import java.util.*;
import org.bukkit.*;
import org.bukkit.entity.Villager;
import org.bukkit.inventory.ItemStack;
import static org.bukkit.Material.*;
import static city.qideng.workshop.Job.*;

final class Trades {
    static final long HOUR=3_600_000;
    final Crew crew;
    final Pier pier;
    final Cloth cloth;
    final Brewery brewery;
    final Outfit outfit;
    long wardUntil;

    Trades(Crew crew) {
        this.crew=crew; pier=crew.pier;
        cloth=new Cloth(crew); brewery=new Brewery(crew); outfit=new Outfit(crew);
    }
    void restore() {
        cloth.hang(crew.read(FLAG));
        brewery.surface(crew.read(CLERIC));
        wardUntil=crew.read(WARD).time("until");
    }
    void environment() {
        cloth.graze();
        brewery.steam();
        if(crew.plugin.step%100==0) {
            cloth.hang(crew.read(FLAG));
            brewery.surface(crew.read(CLERIC));
        }
    }

    static Crew.Task wait(Crew.Worker worker,String note) { worker.note=note; return null; }

    Crew.Task next(Crew.Worker worker,Stock bin) {
        return switch(worker.job) {
            case SMITH->outfit.forge(worker,bin);
            case ARMOR->outfit.armor(worker,bin);
            case CLERIC->brewery.brew(worker,bin);
            case FLETCH->brewery.fletch(worker,bin);
            case SHEEP->cloth.shear(worker,bin);
            case FLAG->cloth.sew(worker,bin);
            case WARD->light(worker,bin);
        };
    }

    boolean lit() {
        return wardUntil>System.currentTimeMillis() && pier.station(WARD)
                && pier.block(Job.BELL).getType()==Material.BELL;
    }
    long seconds() { return Math.max(0,(wardUntil-System.currentTimeMillis()+999)/1000); }
    private Crew.Task light(Crew.Worker w,Stock bin) {
        if (lit()) return wait(w,"结界尚余 "+(seconds()+59)/60+" 分钟");
        if (pier.block(Job.BELL).getType()!=Material.BELL) return wait(w,"钟未归位，暂停续灯");
        if (!bin.has(EMERALD,1)) return wait(w,"缺一颗绿宝石");
        return new Crew.Task("渡灯已亮 · 守护一小时",WARD.stock,WARD.work,WARD.work,
                ItemStack.of(EMERALD),ItemStack.of(BOOK),()->{
            Stock actual=crew.read(WARD);
            if (actual.time("until")>System.currentTimeMillis() || pier.block(Job.BELL).getType()!=Material.BELL
                    || !actual.spend(EMERALD,1)) return false;
            long until=System.currentTimeMillis()+HOUR;
            actual.deadline("until",until);
            actual.save();
            wardUntil=until;
            Actors.flash(pier.at(WARD.desk),Particle.ENCHANT);
            pier.world.playSound(pier.at(Job.BELL),Sound.BLOCK_BELL_RESONATE,.65f,1.15f);
            return true;
        });
    }

    void cue(Job job,Villager mob) {
        Sound sound=switch(job) {
            case SMITH->Sound.ENTITY_VILLAGER_WORK_WEAPONSMITH;
            case ARMOR->Sound.ENTITY_VILLAGER_WORK_ARMORER;
            case CLERIC->Sound.ENTITY_VILLAGER_WORK_CLERIC;
            case FLETCH->Sound.ENTITY_VILLAGER_WORK_FLETCHER;
            case SHEEP->Sound.ENTITY_VILLAGER_WORK_SHEPHERD;
            case FLAG->Sound.ENTITY_VILLAGER_WORK_CARTOGRAPHER;
            case WARD->Sound.ENTITY_VILLAGER_WORK_LIBRARIAN;
        };
        pier.world.playSound(mob.getLocation(),sound,.38f,1.05f);
        if(job==SMITH || job==ARMOR) Actors.flash(pier.at(job.desk),Particle.ELECTRIC_SPARK);
        if(job==FLAG || job==WARD) Actors.flash(pier.at(job.desk),Particle.ENCHANT);
    }

    static String name(Material material) {
        return switch(material) {
            case IRON_INGOT -> "铁锭";
            case STICK -> "木棍";
            case STRING -> "线";
            case DIAMOND -> "钻石";
            case PRISMARINE_SHARD -> "海晶碎片";
            case EMERALD -> "绿宝石";
            case SHEARS -> "剪刀";
            case WHEAT -> "小麦";
            case WHITE_WOOL -> "白羊毛";
            case GRAY_WOOL -> "灰羊毛";
            case CYAN_DYE -> "青色染料";
            case RED_DYE -> "红色染料";
            case WHITE_DYE -> "白色染料";
            case ORANGE_DYE -> "橙色染料";
            case ARROW -> "普通箭";
            case TIPPED_ARROW -> "药箭";
            case POTION -> "药水";
            case SPLASH_POTION -> "喷溅药水";
            case GLASS_BOTTLE -> "玻璃瓶";
            case GUNPOWDER -> "火药";
            case BLAZE_POWDER -> "烈焰粉";
            case NETHER_WART -> "下界疣";
            case GLOWSTONE_DUST -> "荧石粉";
            case REDSTONE -> "红石粉";
            case SUGAR -> "糖";
            case GOLDEN_CARROT -> "金胡萝卜";
            case SPIDER_EYE -> "蜘蛛眼";
            case FERMENTED_SPIDER_EYE -> "发酵蛛眼";
            case GLISTERING_MELON_SLICE -> "闪烁的西瓜片";
            case RABBIT_FOOT -> "兔子脚";
            case PUFFERFISH -> "河豚";
            case GHAST_TEAR -> "恶魂之泪";
            case PHANTOM_MEMBRANE -> "幻翼膜";
            case MAGMA_CREAM -> "岩浆膏";
            case TURTLE_HELMET -> "海龟壳";
            case BREEZE_ROD -> "旋风棒";
            case SLIME_BLOCK -> "黏液块";
            case COBWEB -> "蜘蛛网";
            case STONE -> "石头";
            default -> material.getKey().getKey();
        };
    }

    static boolean accepts(Job job,Material m) {
        return switch(job) {
            case SMITH->Set.of(IRON_INGOT,STRING,STICK,DIAMOND,PRISMARINE_SHARD).contains(m);
            case ARMOR->m==IRON_INGOT;
            case SHEEP->m==SHEARS;
            case FLAG->Set.of(STICK,CYAN_DYE,ORANGE_DYE,RED_DYE,WHITE_DYE).contains(m);
            case WARD->m==EMERALD;
            case FLETCH->m==ARROW;
            case CLERIC->Set.of(BLAZE_POWDER,NETHER_WART,REDSTONE,GLOWSTONE_DUST,GLASS_BOTTLE,GUNPOWDER).contains(m)
                || Arrays.stream(Formula.values()).anyMatch(f->f.ingredients.contains(m));
        };
    }
}
