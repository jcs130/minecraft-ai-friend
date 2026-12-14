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
