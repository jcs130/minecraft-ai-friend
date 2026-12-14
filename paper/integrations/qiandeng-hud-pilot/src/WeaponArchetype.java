package org.qiandengji.hudpilot;

import java.util.List;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.TextDecoration;
import org.bukkit.Color;
import org.bukkit.Material;
import org.bukkit.NamespacedKey;
import org.bukkit.attribute.Attribute;
import org.bukkit.attribute.AttributeModifier;
import org.bukkit.entity.Player;
import org.bukkit.inventory.EquipmentSlotGroup;
import org.bukkit.inventory.ItemFlag;
import org.bukkit.inventory.ItemStack;
import org.bukkit.inventory.PlayerInventory;
import org.bukkit.inventory.meta.CrossbowMeta;
import org.bukkit.inventory.meta.ItemMeta;
import org.bukkit.persistence.PersistentDataContainer;
import org.bukkit.persistence.PersistentDataType;
import org.bukkit.plugin.Plugin;

/**
 * Defines Qiandeng Cloud City's four zero-mod weapon archetypes, T3 gear stats,
 * native 1.21.1 attributes, and PDC metadata helpers aligned with CONTENT-TABLES-AND-FTUE v1.1.
 */
public enum WeaponArchetype {
    GREATSWORD(
            "t3_greatsword",
            "重剑 · 星辉裁决剑 +3",
            Material.DIAMOND_SWORD,
            33, 0, 25, 0, 0,
            7000L, "裂地弧斩", 1.75, "震荡重锋",
            '\uE400', Color.fromRGB(0xF59E0B),
            "三段", "裂地弧斩", "闪避"),
    SPEAR(
            "t3_spear",
            "长枪 · 星辉穿云矛 +3",
            Material.TRIDENT,
            18, 0, 0, 10, 0,
            5000L, "疾风突刺", 1.45, "星芒连星",
            '\uE402', Color.fromRGB(0x38BDF8),
            "三段", "疾风突刺", "闪避"),
    STAFF(
            "t3_staff",
            "法杖 · 星辉织星权杖 +3",
            Material.BLAZE_ROD,
            0, 23, 0, 8, 0,
            8000L, "星环爆裂", 1.60, "星轨回响",
            '\uE404', Color.fromRGB(0xA855F7),
            "法球", "星环爆裂", "闪避"),
    CROSSBOW(
            "t3_crossbow",
            "手弩 · 星辉流星弩 +3",
            Material.CROSSBOW,
            19, 0, 0, 8, 6,
            6000L, "三连齐射", 0.75, "星芒连星",
            '\uE406', Color.fromRGB(0x2DD4BF),
            "速射", "能量星矢", "三连");

    public static final int BASE_HP = 100;
    public static final int BASE_ATK = 6;
    public static final int BASE_SP = 6;
    public static final int BASE_ARM = 0;
    public static final int BASE_CRIT_PCT = 5;
    public static final int MAX_CRIT_PCT = 60;
    public static final double CRIT_MULTIPLIER = 1.5;

    public final String configId;
    public final String displayName;
    public final Material material;
    public final int attackBonus;
    public final int spellPowerBonus;
    public final int hpBonus;
    public final int critBonusPct;
    public final int speedBonusPct;
    public final long cooldownMs;
    public final String skillName;
    public final double skillMultiplier;
    public final String traitName;
    public final char actionBarTileLeft;
    public final Color accentColor;
    public final String lmbShort;
    public final String rmbShort;
    public final String fShort;

    WeaponArchetype(
            String configId, String displayName, Material material,
            int attackBonus, int spellPowerBonus, int hpBonus, int critBonusPct, int speedBonusPct,
            long cooldownMs, String skillName, double skillMultiplier, String traitName,
            char actionBarTileLeft, Color accentColor,
            String lmbShort, String rmbShort, String fShort) {
        this.configId = configId;
        this.displayName = displayName;
        this.material = material;
        this.attackBonus = attackBonus;
        this.spellPowerBonus = spellPowerBonus;
        this.hpBonus = hpBonus;
        this.critBonusPct = critBonusPct;
        this.speedBonusPct = speedBonusPct;
        this.cooldownMs = cooldownMs;
        this.skillName = skillName;
        this.skillMultiplier = skillMultiplier;
        this.traitName = traitName;
        this.actionBarTileLeft = actionBarTileLeft;
        this.accentColor = accentColor;
        this.lmbShort = lmbShort;
        this.rmbShort = rmbShort;
        this.fShort = fShort;
    }

    public boolean isMagicWeapon() {
        return this == STAFF;
    }

    public record StatSnapshot(
            int maxHp,
            int attack,
            int spellPower,
            int armor,
            int critChancePct,
            int moveSpeedPct,
            String activeWeaponTrait,
            String activeArmorTrait) {}

    public static NamespacedKey key(Plugin plugin, String name) {
        return new NamespacedKey(plugin, name);
    }

    public static WeaponArchetype identify(Plugin plugin, ItemStack item) {
        if (item == null || item.getType().isAir()) return null;
        ItemMeta meta = item.getItemMeta();
        if (meta != null) {
            String tag = meta.getPersistentDataContainer().get(key(plugin, "weapon_archetype"), PersistentDataType.STRING);
            if (tag != null) {
                try {
                    return WeaponArchetype.valueOf(tag);
                } catch (IllegalArgumentException ignored) {}
            }
        }
        return switch (item.getType()) {
            case DIAMOND_SWORD, NETHERITE_SWORD, IRON_SWORD -> GREATSWORD;
            case TRIDENT -> SPEAR;
            case BLAZE_ROD -> STAFF;
            case CROSSBOW -> CROSSBOW;
            default -> null;
        };
    }

    public static boolean isCustomItem(Plugin plugin, ItemStack item, String expectedTag) {
        if (item == null || item.getType().isAir()) return false;
        ItemMeta meta = item.getItemMeta();
        if (meta == null) return false;
        String tag = meta.getPersistentDataContainer().get(key(plugin, "special_item"), PersistentDataType.STRING);
        return expectedTag.equals(tag);
    }

    public static ItemStack createWeaponItem(Plugin plugin, WeaponArchetype arch) {
        ItemStack stack = new ItemStack(arch.material);
        ItemMeta meta = stack.getItemMeta();
        if (meta == null) return stack;

        String colorPrefix = switch (arch) {
            case GREATSWORD -> "§6[T3] ";
            case SPEAR -> "§b[T3] ";
            case STAFF -> "§d[T3] ";
            case CROSSBOW -> "§a[T3] ";
        };
        meta.displayName(Component.text(colorPrefix + arch.displayName.substring(arch.displayName.indexOf('·') + 2))
                .decoration(TextDecoration.ITALIC, false));

        String statLine = arch.isMagicWeapon()
                ? ("§7法术强度 +" + arch.spellPowerBonus + "  暴击率 +" + arch.critBonusPct + "%")
                : ("§7攻击力 +" + arch.attackBonus
                        + (arch.hpBonus > 0 ? "  生命值 +" + arch.hpBonus : "")
                        + (arch.critBonusPct > 0 ? "  暴击率 +" + arch.critBonusPct + "%" : "")
                        + (arch.speedBonusPct > 0 ? "  移速 +" + arch.speedBonusPct + "%" : ""));
        String actionHint = switch (arch) {
            case GREATSWORD -> "§e左键三段连击  |  右键: 裂地弧斩 (7s)  |  F: 闪避";
            case SPEAR -> "§e左键三段刺击  |  右键: 疾风突刺 (5s)  |  F: 闪避";
            case STAFF -> "§e左键追踪法球  |  右键: 星环爆裂 (8s)  |  F: 闪避";
            case CROSSBOW -> "§e右键射击  |  F: 切换三连齐射 (6s)";
        };
        meta.lore(List.of(
                Component.text(statLine).decoration(TextDecoration.ITALIC, false),
                Component.text("§d特质: " + arch.traitName + "  §8(软耐久 100/100)").decoration(TextDecoration.ITALIC, false),
                Component.text(actionHint).decoration(TextDecoration.ITALIC, false)
        ));

        meta.setUnbreakable(true);
        meta.addItemFlags(ItemFlag.HIDE_ATTRIBUTES, ItemFlag.HIDE_UNBREAKABLE, ItemFlag.HIDE_ENCHANTS);

        PersistentDataContainer pdc = meta.getPersistentDataContainer();
        pdc.set(key(plugin, "weapon_archetype"), PersistentDataType.STRING, arch.name());
        pdc.set(key(plugin, "stat_hp"), PersistentDataType.INTEGER, arch.hpBonus);
        pdc.set(key(plugin, "stat_atk"), PersistentDataType.INTEGER, arch.attackBonus);
        pdc.set(key(plugin, "stat_sp"), PersistentDataType.INTEGER, arch.spellPowerBonus);
        pdc.set(key(plugin, "stat_crit"), PersistentDataType.INTEGER, arch.critBonusPct);
        pdc.set(key(plugin, "stat_spd"), PersistentDataType.INTEGER, arch.speedBonusPct);
        pdc.set(key(plugin, "soft_durability"), PersistentDataType.INTEGER, 100);

        applyNativeWeaponAttributes(plugin, meta, arch);

        stack.setItemMeta(meta);
        return stack;
    }

    static void applyNativeWeaponAttributes(Plugin plugin, ItemMeta meta, WeaponArchetype arch) {
        switch (arch) {
            case GREATSWORD -> {
                meta.addAttributeModifier(Attribute.PLAYER_SWEEPING_DAMAGE_RATIO,
                        new AttributeModifier(key(plugin, "gs_sweep"), 0.65,
                                AttributeModifier.Operation.ADD_NUMBER, EquipmentSlotGroup.MAINHAND));
                meta.addAttributeModifier(Attribute.GENERIC_ATTACK_KNOCKBACK,
                        new AttributeModifier(key(plugin, "gs_kb"), 0.60,
                                AttributeModifier.Operation.ADD_NUMBER, EquipmentSlotGroup.MAINHAND));
                meta.addAttributeModifier(Attribute.GENERIC_ATTACK_SPEED,
                        new AttributeModifier(key(plugin, "gs_as"), -3.09,
                                AttributeModifier.Operation.ADD_NUMBER, EquipmentSlotGroup.MAINHAND));
            }
            case SPEAR -> {
                meta.addAttributeModifier(Attribute.PLAYER_ENTITY_INTERACTION_RANGE,
                        new AttributeModifier(key(plugin, "sp_reach"), 0.75,
                                AttributeModifier.Operation.ADD_NUMBER, EquipmentSlotGroup.MAINHAND));
                meta.addAttributeModifier(Attribute.GENERIC_ATTACK_SPEED,
                        new AttributeModifier(key(plugin, "sp_as"), -2.57,
                                AttributeModifier.Operation.ADD_NUMBER, EquipmentSlotGroup.MAINHAND));
            }
            case CROSSBOW -> {
                meta.addAttributeModifier(Attribute.GENERIC_MOVEMENT_SPEED,
                        new AttributeModifier(key(plugin, "cb_spd"), 0.05,
                                AttributeModifier.Operation.MULTIPLY_SCALAR_1, EquipmentSlotGroup.MAINHAND));
                if (meta instanceof CrossbowMeta cm) {
                    cm.addChargedProjectile(new ItemStack(Material.ARROW));
                }
            }
            default -> {}
        }
    }

    public static ItemStack createShieldItem(Plugin plugin) {
        ItemStack shield = new ItemStack(Material.SHIELD);
        ItemMeta meta = shield.getItemMeta();
        if (meta != null) {
            meta.displayName(Component.text("§b[T3] 星辉圣盾").decoration(TextDecoration.ITALIC, false));
            meta.lore(List.of(
                    Component.text("§7置入副手 · 潜行举盾格挡 70% 伤害").decoration(TextDecoration.ITALIC, false),
                    Component.text("§6受击前 0.35s 精准举盾触发「完美盾反」").decoration(TextDecoration.ITALIC, false),
                    Component.text("§a特质: 护壁生辉 (3s 减伤 15%)").decoration(TextDecoration.ITALIC, false)
            ));
            meta.setUnbreakable(true);
            meta.addItemFlags(ItemFlag.HIDE_ATTRIBUTES, ItemFlag.HIDE_UNBREAKABLE);
            meta.getPersistentDataContainer().set(key(plugin, "special_item"), PersistentDataType.STRING, "shield");
            shield.setItemMeta(meta);
        }
        return shield;
    }

    public static ItemStack createDodgeFeather(Plugin plugin) {
        ItemStack feather = new ItemStack(Material.FEATHER);
        ItemMeta meta = feather.getItemMeta();
        if (meta != null) {
            meta.displayName(Component.text("§b[通用] 轻风羽符").decoration(TextDecoration.ITALIC, false));
            meta.lore(List.of(
                    Component.text("§7右键或 Java 按 F 键消耗 15 体力触发闪避翻滚").decoration(TextDecoration.ITALIC, false),
                    Component.text("§7提供 0.3s 闪避无敌帧 (CD 4.0s)").decoration(TextDecoration.ITALIC, false)
            ));
            meta.getPersistentDataContainer().set(key(plugin, "special_item"), PersistentDataType.STRING, "dodge_feather");
            feather.setItemMeta(meta);
        }
        return feather;
    }

    public static ItemStack createArcaneBoltStack(Plugin plugin, int amount) {
        ItemStack arrow = new ItemStack(Material.ARROW, amount);
        ItemMeta meta = arrow.getItemMeta();
        if (meta != null) {
            meta.displayName(Component.text("§b[炼金] 能量星矢").decoration(TextDecoration.ITALIC, false));
            meta.lore(List.of(
                    Component.text("§7手弩装填触发高纯流光尾迹，额外附加 +10% Attack").decoration(TextDecoration.ITALIC, false)
            ));
            meta.getPersistentDataContainer().set(key(plugin, "special_item"), PersistentDataType.STRING, "arcane_bolt");
            arrow.setItemMeta(meta);
        }
        return arrow;
    }

    public static ItemStack createArmorPiece(Plugin plugin, Material mat, String partLabel, int hp, int arm) {
        ItemStack piece = new ItemStack(mat);
        ItemMeta meta = piece.getItemMeta();
        if (meta != null) {
            meta.displayName(Component.text("§b[T3] 星辉圣盾" + partLabel).decoration(TextDecoration.ITALIC, false));
            meta.lore(List.of(
                    Component.text("§7生命值 +" + hp + "  护甲值 +" + arm).decoration(TextDecoration.ITALIC, false),
                    Component.text("§a套装特质 (≥3件): 护壁生辉 (3s 减伤 15%)").decoration(TextDecoration.ITALIC, false)
            ));
            meta.setUnbreakable(true);
            meta.addItemFlags(ItemFlag.HIDE_ATTRIBUTES, ItemFlag.HIDE_UNBREAKABLE);
            PersistentDataContainer pdc = meta.getPersistentDataContainer();
            pdc.set(key(plugin, "armor_set"), PersistentDataType.STRING, "t3_bulwark");
            pdc.set(key(plugin, "stat_hp"), PersistentDataType.INTEGER, hp);
            pdc.set(key(plugin, "stat_arm"), PersistentDataType.INTEGER, arm);
            piece.setItemMeta(meta);
        }
        return piece;
    }

    public static void equipShowcaseKit(Plugin plugin, Player player) {
        PlayerInventory inv = player.getInventory();
        inv.setItem(0, createWeaponItem(plugin, GREATSWORD));
        inv.setItem(1, createWeaponItem(plugin, SPEAR));
        inv.setItem(2, createWeaponItem(plugin, STAFF));
        inv.setItem(3, createWeaponItem(plugin, CROSSBOW));
        inv.setItem(4, createDodgeFeather(plugin));
        inv.setItem(7, createArcaneBoltStack(plugin, 64));
        inv.setItemInOffHand(createShieldItem(plugin));

        inv.setHelmet(createArmorPiece(plugin, Material.DIAMOND_HELMET, "头盔", 16, 11));
        inv.setChestplate(createArmorPiece(plugin, Material.DIAMOND_CHESTPLATE, "铠甲", 42, 30));
        inv.setLeggings(createArmorPiece(plugin, Material.DIAMOND_LEGGINGS, "护腿", 31, 23));
        inv.setBoots(createArmorPiece(plugin, Material.DIAMOND_BOOTS, "战靴", 16, 11));
        inv.setHeldItemSlot(0);
    }

    public static StatSnapshot computeStats(Plugin plugin, Player player) {
        int hp = BASE_HP;
        int atk = BASE_ATK;
        int sp = BASE_SP;
        int arm = BASE_ARM;
        int crit = BASE_CRIT_PCT;
        int spd = 100;
        String weaponTrait = "无";

        PlayerInventory inv = player.getInventory();
        ItemStack main = inv.getItemInMainHand();
        WeaponArchetype arch = identify(plugin, main);
        if (arch != null) {
            ItemMeta meta = main.getItemMeta();
            if (meta != null && (meta.getPersistentDataContainer().has(key(plugin, "stat_atk"), PersistentDataType.INTEGER)
                    || meta.getPersistentDataContainer().has(key(plugin, "stat_sp"), PersistentDataType.INTEGER))) {
                PersistentDataContainer pdc = meta.getPersistentDataContainer();
                hp += pdcInt(pdc, plugin, "stat_hp");
                atk += pdcInt(pdc, plugin, "stat_atk");
                sp += pdcInt(pdc, plugin, "stat_sp");
                crit += pdcInt(pdc, plugin, "stat_crit");
                spd += pdcInt(pdc, plugin, "stat_spd");
                String customTrait = pdc.get(key(plugin, "item_trait"), PersistentDataType.STRING);
                weaponTrait = (customTrait != null && !customTrait.isBlank()) ? customTrait : arch.traitName;
            } else {
                hp += arch.hpBonus;
                atk += arch.attackBonus;
                sp += arch.spellPowerBonus;
                crit += arch.critBonusPct;
                spd += arch.speedBonusPct;
                weaponTrait = arch.traitName;
            }
        }

        int bulwarkPieces = 0;
        int galePieces = 0;
        int starweavePieces = 0;
        for (ItemStack armor : inv.getArmorContents()) {
            if (armor == null || armor.getType().isAir()) continue;
            ItemMeta meta = armor.getItemMeta();
            if (meta == null) continue;
            PersistentDataContainer pdc = meta.getPersistentDataContainer();
            hp += pdcInt(pdc, plugin, "stat_hp");
            arm += pdcInt(pdc, plugin, "stat_arm");
            sp += pdcInt(pdc, plugin, "stat_sp");
            crit += pdcInt(pdc, plugin, "stat_crit");
            spd += pdcInt(pdc, plugin, "stat_spd");
            String family = pdc.get(key(plugin, "armor_family"), PersistentDataType.STRING);
            String set = pdc.get(key(plugin, "armor_set"), PersistentDataType.STRING);
            int tier = pdcInt(pdc, plugin, "tier");
            if (tier >= 3 || "t3_bulwark".equals(set)) {
                if ("gale".equals(family)) {
                    galePieces++;
                } else if ("starweave".equals(family)) {
                    starweavePieces++;
                } else if ("bulwark".equals(family) || "t3_bulwark".equals(set)) {
                    bulwarkPieces++;
                }
            }
        }
        String armorTrait = bulwarkPieces >= 3 ? "护壁生辉"
                : (galePieces >= 3 ? "遁影披风" : (starweavePieces >= 3 ? "星幕护盾" : "无"));
        return new StatSnapshot(hp, atk, sp, arm, Math.min(MAX_CRIT_PCT, crit), spd, weaponTrait, armorTrait);
    }

    private static int pdcInt(PersistentDataContainer pdc, Plugin plugin, String keyName) {
        Integer v = pdc.get(key(plugin, keyName), PersistentDataType.INTEGER);
        return v != null ? v : 0;
    }
}
