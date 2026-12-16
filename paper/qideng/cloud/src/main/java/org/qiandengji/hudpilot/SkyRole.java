package org.qiandengji.hudpilot;

import io.papermc.paper.datacomponent.item.ResolvableProfile;
import java.nio.charset.StandardCharsets;
import java.util.*;
import net.kyori.adventure.key.Key;
import org.bukkit.*;
import org.bukkit.entity.Mannequin;
import org.bukkit.inventory.ItemStack;
import org.bukkit.inventory.meta.LeatherArmorMeta;
import org.bukkit.profile.PlayerTextures;

/** Stable IDs survive new display bodies on restart. Built-in skin textures work without a pack. */
enum SkyRole {
    LINXI("林汐","云城接引官","warp","alex",true,0xf0b454,Material.LANTERN,
            "风很大，先踩稳桥面。","我守着这盏灯，让第一次走上南桥的人知道，回头还有路。"),
    SULI("苏璃","茶饮与烘焙店主","tea","sunny",true,0x70bca2,Material.HONEY_BOTTLE,
            "先暖暖手，茶刚好。","我喜欢把第一块松饼掰成两半。和纱织分着吃，甜味留得久。"),
    VERA("薇拉","星光附魔与图书学者","profile","efe",true,0x8c7ccc,Material.ENCHANTED_BOOK,
            "书签还夹在星图里。","我替云城记下星象、符文和旅伴的故事。缺一页也不能靠猜。"),
    MIA("米娅","冒险者公会主管","commissions","ari",true,0xbb556d,Material.WRITABLE_BOOK,
            "来，咱们对一下今天的单子。","我管公会的委托。做完再领，一天两笔，我一笔也不会漏。"),
    BARTON("巴顿","锻造与炼金宗师","forge","makena",false,0x805038,Material.COPPER_INGOT,
            "站到风箱这边，别让火星烫着。","我是巴顿。锻炉里出来的是擂台配装，带回野外可挡不住箭。"),
    ALLEN("艾伦","东斗技场首席裁判官","arena","kai",false,0x426b91,Material.SHIELD,
            "先看脚下，再看对手。","我盯着场上的每一次出手。出了金砖圈就算离场，安全第一。");

    final String name, title, service, skin, greeting, identity, id;
    final boolean slim;
    final int tint;
    final Material prop;

    SkyRole(String name,String title,String service,String skin,boolean slim,int tint,Material prop,
            String greeting,String identity) {
        this.name=name; this.title=title; this.service=service; this.skin=skin; this.slim=slim;
        this.tint=tint; this.prop=prop; this.greeting=greeting; this.identity=identity;
        id=name().toLowerCase(Locale.ROOT);
    }

    static SkyRole find(String token) {
        for (SkyRole r:values()) if (token.equals(r.name) || token.equalsIgnoreCase(r.id)) return r;
        return null;
    }

    SkyDialogue.Portrait portrait() {
        return switch(this) {
            case LINXI -> portrait("南桥灯台","温和沉静，习惯先问清来路",
                "第一次独自当值时，一阵雾把桥吞了。我把灯芯剪短，才看清脚边那排旧桥钉。",
                "给南桥的旧灯画一张雾中也看得懂的归途图",VERA,"桥灯");
            case SULI -> portrait("苏璃茶馆","热心细致，喜欢拿香气和口感打比方",
                "初来时风大，茶杯总凉得快。我把杯子藏进刚出炉的松饼篮里，才送出第一杯热茶。",
                "试一份放凉了也松软的桂花饼，给晚归的朋友留着",MIA,"茶盏");
            case VERA -> portrait("星光书阁","爱追问细节，遇到没把握的事会明说",
                "我在旧书背面发现半幅手绘星图，顺着背面的水痕，才认出画图的人坐在桥边。",
                "和守桥人补完泛黄星图上的引路星",LINXI,"星签");
            case MIA -> portrait("星泉委托所","利落爽朗，习惯先听清对方想做什么",
                "最早的委托簿上有张茶渍，是我第一次熬夜核账时苏璃留下的印记。我一直没舍得换掉。",
                "让回城的人都有地方坐下说一说路上的见闻",SULI,"信笺");
            case BARTON -> portrait("云城工坊","话少实在，说起材料会耐心解释",
                "我入行时做的第一件活儿是补风箱。风声一稳，师傅就知道我没偷懒。",
                "修好那枚只在顺风时才会响的报时铃",ALLEN,"风箱");
            case ALLEN -> portrait("东斗技场","公正坦率，尤其关照第一次登台的人",
                "我第一次做裁判，开场铃没响。巴顿用铜杯敲了三下，从此我每场都会先听铃。",
                "给第一次上场的人留出从容热身的时间",BARTON,"铜铃");
        };
    }
    private SkyDialogue.Portrait portrait(String place,String nature,String tale,String wish,SkyRole friend,String mark) {
        return new SkyDialogue.Portrait(id,name,title,place,nature,identity+tale,wish,friend.id,mark,tint);
    }

    void dress(Mannequin body) {
        UUID skinId=UUID.nameUUIDFromBytes(("qideng:sky:"+id).getBytes(StandardCharsets.UTF_8));
        var profile=ResolvableProfile.resolvableProfile().name("qd_"+id).uuid(skinId)
            .skinPatch(b->b.body(Key.key("minecraft:entity/player/"+(slim?"slim/":"wide/")+skin))
                .model(slim?PlayerTextures.SkinModel.SLIM:PlayerTextures.SkinModel.CLASSIC)).build();
        body.setProfile(profile);
        body.setDescription(null);
        body.setImmovable(true);
        body.setSilent(true);
        body.setCollidable(false);
        body.addScoreboardTag("qd_sky_"+id);
        var jacket=ItemStack.of(Material.LEATHER_CHESTPLATE);
        jacket.editMeta(LeatherArmorMeta.class,m->m.setColor(Color.fromRGB(tint)));
        body.getEquipment().setChestplate(jacket);
        body.getEquipment().setItemInMainHand(ItemStack.of(prop));
    }
}
