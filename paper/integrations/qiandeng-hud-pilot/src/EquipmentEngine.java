package org.qiandengji.hudpilot;

import com.google.gson.Gson;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.SecureRandom;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.UUID;
import java.util.concurrent.ThreadLocalRandom;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.NamedTextColor;
import net.kyori.adventure.text.format.TextDecoration;
import org.bukkit.Material;
import org.bukkit.Sound;
import org.bukkit.entity.Player;
import org.bukkit.inventory.ItemFlag;
import org.bukkit.inventory.ItemStack;
import org.bukkit.inventory.meta.ItemMeta;
import org.bukkit.persistence.PersistentDataContainer;
import org.bukkit.persistence.PersistentDataType;
import org.bukkit.plugin.Plugin;

/**
 * Equipment minting, 40/30/15/15 armor splitting, Unbreakable soft-durability
 * (0.7x multiplier at 0 durability), no-break pity enhancement (+1..+5), and
 * 10-character strategy share code encoding/inspection.
 */
public final class EquipmentEngine {
    private static final Gson JSON = new Gson();
    private static final SecureRandom CODE_RNG = new SecureRandom();
    private static final int MAX_SOFT_DURABILITY = 100;
    private static final int MAX_ENHANCE_LEVEL = 5;

    public enum ArmorSlot {
        HELMET(15, "头盔"),
        CHESTPLATE(40, "胸甲"),
        LEGGINGS(30, "护腿"),
        BOOTS(15, "战靴");

        public final int weightPct;
        public final String cnLabel;

        ArmorSlot(int weightPct, String cnLabel) {
            this.weightPct = weightPct;
            this.cnLabel = cnLabel;
        }
    }

    public record ArmorPieceStats(int hp, int arm, int sp, int crit, int spd) {}

    public record EnhanceRollResult(boolean succeeded, int nextLevel, int nextPity) {}

    public record DecodedShareCode(
            String shareCode,
            UUID authorUuid,
            String weaponId,
            String runeId,
            String strategy,
            int healThreshold,
            int openerDelayTicks,
            int uses
    ) {}

    private EquipmentEngine() {}

    // Order of tie-break priority when distributing largest integer remainders across 4 pieces
    private static final ArmorSlot[] ALLOC_ORDER = {
            ArmorSlot.CHESTPLATE, ArmorSlot.LEGGINGS, ArmorSlot.HELMET, ArmorSlot.BOOTS
    };

    public static int splitScalar(int total, ArmorSlot targetSlot) {
        if (total == 0) return 0;
        boolean negative = total < 0;
        int absTotal = Math.abs(total);
        int[] base = new int[4];
        int[] rem = new int[4];
        int sum = 0;
        for (int i = 0; i < ALLOC_ORDER.length; i++) {
            int num = absTotal * ALLOC_ORDER[i].weightPct;
            base[i] = num / 100;
            rem[i] = num % 100;
            sum += base[i];
        }
        int left = absTotal - sum;
        while (left > 0) {
            int bestIdx = 0;
            for (int i = 1; i < ALLOC_ORDER.length; i++) {
                if (rem[i] > rem[bestIdx]) {
                    bestIdx = i;
                }
            }
            base[bestIdx]++;
            rem[bestIdx] = -1;
            left--;
        }
        for (int i = 0; i < ALLOC_ORDER.length; i++) {
            if (ALLOC_ORDER[i] == targetSlot) {
                return negative ? -base[i] : base[i];
            }
        }
        return 0;
    }

    public static ArmorPieceStats splitArmorPieceStats(ContentRegistry.ArmorSetSpec set, ArmorSlot slot) {
        return new ArmorPieceStats(
                splitScalar(set.hp(), slot),
                splitScalar(set.arm(), slot),
                splitScalar(set.sp(), slot),
                splitScalar(set.crit(), slot),
                splitScalar(set.spd(), slot)
        );
    }

    public static int effectiveStat(int baseStat, int enhanceLevel, int softDurability, ContentRegistry registry) {
        if (baseStat == 0) return 0;
        int clampedEnhance = Math.max(0, Math.min(MAX_ENHANCE_LEVEL, enhanceLevel));
        int bonusPct = 0;
        if (clampedEnhance > 0 && registry != null) {
            ContentRegistry.EnhanceLevelSpec spec = registry.enhanceLevel(clampedEnhance);
            if (spec != null) {
                bonusPct = spec.statBonusPct();
            }
        }
        double val = baseStat * (1.0 + bonusPct / 100.0);
        if (softDurability <= 0) {
            val *= 0.70;
        }
        return (int) Math.round(val);
    }

    public static EnhanceRollResult rollEnhance(int currentLevel, int currentPity, double roll01,
                                                ContentRegistry.EnhanceLevelSpec nextTier) {
        int clampedLvl = Math.max(0, currentLevel);
        int clampedPity = Math.max(0, Math.min(100, currentPity));
        if (clampedLvl >= MAX_ENHANCE_LEVEL || nextTier == null) {
            return new EnhanceRollResult(false, clampedLvl, 0);
        }
        boolean guaranteed = clampedPity >= 100;
        boolean hit = guaranteed || roll01 < (nextTier.successPct() / 100.0);
        if (hit) {
            return new EnhanceRollResult(true, clampedLvl + 1, 0);
        }
        int nextPity = Math.min(100, clampedPity + nextTier.pityGainPct());
        return new EnhanceRollResult(false, clampedLvl, nextPity);
    }

    public static String encodeShareCode(HubStore store, UUID authorUuid, String weaponId, String runeId,
                                         String strategy, int healThreshold, int openerDelayTicks) {
        String normStrat = strategy != null ? strategy.toUpperCase(Locale.ROOT) : "GUARD_COUNTER";
        String tag = switch (normStrat) {
            case "AGGRESSIVE_CHASE" -> "AGGR";
            case "KITE_RANGED" -> "KITE";
            case "FLANK_BURST" -> "FLNK";
            default -> "GUAR";
        };
        String hex = String.format(Locale.ROOT, "%04X", CODE_RNG.nextInt(0x10000));
        // 10 alphanumeric characters (QD + 4-char strategy tag + 4-char hex)
        String code = "QD-" + tag + "-" + hex;

        JsonObject obj = new JsonObject();
        obj.addProperty("weaponId", weaponId != null ? weaponId : "t3_greatsword");
        obj.addProperty("runeId", runeId != null ? runeId : "rune_frost_edge");
        obj.addProperty("strategy", normStrat);
        obj.addProperty("healThreshold", Math.max(10, Math.min(80, healThreshold)));
        obj.addProperty("openerDelayTicks", Math.max(0, Math.min(60, openerDelayTicks)));
        store.createShareCode(authorUuid, code, JSON.toJson(obj));
        return code;
    }

    public static DecodedShareCode inspectShareCode(HubStore store, String rawCode, boolean incrementUses) {
        if (rawCode == null || rawCode.isBlank()) return null;
        HubStore.ShareCodeEntry entry = store.resolveShareCode(rawCode.trim().toUpperCase(Locale.ROOT), incrementUses);
        if (entry == null) return null;
        try {
            JsonObject obj = JsonParser.parseString(entry.payloadJson()).getAsJsonObject();
            return new DecodedShareCode(
                    entry.shareCode(),
                    entry.authorUuid(),
                    obj.has("weaponId") ? obj.get("weaponId").getAsString() : "t3_greatsword",
                    obj.has("runeId") ? obj.get("runeId").getAsString() : "rune_frost_edge",
                    obj.has("strategy") ? obj.get("strategy").getAsString() : "GUARD_COUNTER",
                    obj.has("healThreshold") ? obj.get("healThreshold").getAsInt() : 40,
                    obj.has("openerDelayTicks") ? obj.get("openerDelayTicks").getAsInt() : 10,
                    entry.uses()
            );
        } catch (Exception ex) {
            return null;
        }
    }

    // ==================== Bukkit Item Minting & Maintenance ====================

    public static ItemStack mintWeapon(Plugin plugin, ContentRegistry registry, String weaponId,
                                       int enhanceLevel, int pity, int softDurability) {
        return mintWeapon(plugin, registry, weaponId, enhanceLevel, pity, softDurability, null);
    }

    public static ItemStack mintWeapon(Plugin plugin, ContentRegistry registry, String weaponId,
                                       int enhanceLevel, int pity, int softDurability, String runeId) {
        ContentRegistry.WeaponSpec spec = registry.weapon(weaponId);
        if (spec == null) return null;
        WeaponArchetype arch;
        try {
            arch = WeaponArchetype.valueOf(spec.archetype());
        } catch (IllegalArgumentException ex) {
            return null;
        }
        int clampedEnhance = Math.max(0, Math.min(MAX_ENHANCE_LEVEL, enhanceLevel));
        int clampedDur = Math.max(0, Math.min(MAX_SOFT_DURABILITY, softDurability));
        int clampedPity = Math.max(0, Math.min(100, pity));
        ContentRegistry.RuneSpec runeSpec = (runeId != null && !runeId.isBlank()) ? registry.rune(runeId) : null;

        ItemStack stack = new ItemStack(arch.material);
        ItemMeta meta = stack.getItemMeta();
        if (meta == null) return stack;

        String color = tierColor(spec.tier());
        String enhSuffix = clampedEnhance > 0 ? " +" + clampedEnhance : "";
        meta.displayName(Component.text(color + "[T" + spec.tier() + "] " + spec.name() + enhSuffix)
                .decoration(TextDecoration.ITALIC, false));

        int atk = effectiveStat(spec.atk(), clampedEnhance, clampedDur, registry);
        int sp = effectiveStat(spec.sp(), clampedEnhance, clampedDur, registry);
        int hp = effectiveStat(spec.hp(), clampedEnhance, clampedDur, registry);
        int crit = effectiveStat(spec.crit(), clampedEnhance, clampedDur, registry);
        int spd = effectiveStat(spec.spd(), clampedEnhance, clampedDur, registry);

        String runeLine = runeSpec != null ? ("§b符文: " + runeSpec.name() + " (" + runeSpec.summary() + ")") : null;
        meta.lore(buildWeaponLore(spec, atk, sp, hp, crit, spd, clampedDur, clampedPity, runeLine));
        meta.setUnbreakable(true);
        meta.addItemFlags(ItemFlag.HIDE_ATTRIBUTES, ItemFlag.HIDE_UNBREAKABLE, ItemFlag.HIDE_ENCHANTS);

        PersistentDataContainer pdc = meta.getPersistentDataContainer();
        pdc.set(WeaponArchetype.key(plugin, "item_id"), PersistentDataType.STRING, spec.id());
        pdc.set(WeaponArchetype.key(plugin, "item_kind"), PersistentDataType.STRING, "weapon");
        pdc.set(WeaponArchetype.key(plugin, "weapon_archetype"), PersistentDataType.STRING, arch.name());
        pdc.set(WeaponArchetype.key(plugin, "tier"), PersistentDataType.INTEGER, spec.tier());
        pdc.set(WeaponArchetype.key(plugin, "enhance_level"), PersistentDataType.INTEGER, clampedEnhance);
        pdc.set(WeaponArchetype.key(plugin, "enhance_pity"), PersistentDataType.INTEGER, clampedPity);
        pdc.set(WeaponArchetype.key(plugin, "soft_durability"), PersistentDataType.INTEGER, clampedDur);
        pdc.set(WeaponArchetype.key(plugin, "item_trait"), PersistentDataType.STRING, spec.traitName());
        pdc.set(WeaponArchetype.key(plugin, "stat_hp"), PersistentDataType.INTEGER, hp);
        pdc.set(WeaponArchetype.key(plugin, "stat_atk"), PersistentDataType.INTEGER, atk);
        pdc.set(WeaponArchetype.key(plugin, "stat_sp"), PersistentDataType.INTEGER, sp);
        pdc.set(WeaponArchetype.key(plugin, "stat_crit"), PersistentDataType.INTEGER, crit);
        pdc.set(WeaponArchetype.key(plugin, "stat_spd"), PersistentDataType.INTEGER, spd);
        if (runeSpec != null) {
            pdc.set(WeaponArchetype.key(plugin, "rune_id"), PersistentDataType.STRING, runeSpec.id());
        }

        WeaponArchetype.applyNativeWeaponAttributes(plugin, meta, arch);
        stack.setItemMeta(meta);
        return stack;
    }

    public static ItemStack mintArmorPiece(Plugin plugin, ContentRegistry registry, String setId, ArmorSlot slot,
                                           int enhanceLevel, int pity, int softDurability) {
        ContentRegistry.ArmorSetSpec set = registry.armor(setId);
        if (set == null || slot == null) return null;

        int clampedEnhance = Math.max(0, Math.min(MAX_ENHANCE_LEVEL, enhanceLevel));
        int clampedDur = Math.max(0, Math.min(MAX_SOFT_DURABILITY, softDurability));
        int clampedPity = Math.max(0, Math.min(100, pity));

        Material mat = armorMaterial(set.family(), set.tier(), slot);
        ItemStack piece = new ItemStack(mat);
        ItemMeta meta = piece.getItemMeta();
        if (meta == null) return piece;

        String color = tierColor(set.tier());
        String enhSuffix = clampedEnhance > 0 ? " +" + clampedEnhance : "";
        meta.displayName(Component.text(color + "[T" + set.tier() + "] " + set.name() + " · " + slot.cnLabel + enhSuffix)
                .decoration(TextDecoration.ITALIC, false));

        ArmorPieceStats base = splitArmorPieceStats(set, slot);
        int hp = effectiveStat(base.hp(), clampedEnhance, clampedDur, registry);
        int arm = effectiveStat(base.arm(), clampedEnhance, clampedDur, registry);
        int sp = effectiveStat(base.sp(), clampedEnhance, clampedDur, registry);
        int crit = effectiveStat(base.crit(), clampedEnhance, clampedDur, registry);
        int spd = effectiveStat(base.spd(), clampedEnhance, clampedDur, registry);

        meta.lore(buildArmorLore(set, hp, arm, sp, crit, spd, clampedDur, clampedPity));
        meta.setUnbreakable(true);
        meta.addItemFlags(ItemFlag.HIDE_ATTRIBUTES, ItemFlag.HIDE_UNBREAKABLE);

        PersistentDataContainer pdc = meta.getPersistentDataContainer();
        pdc.set(WeaponArchetype.key(plugin, "item_id"), PersistentDataType.STRING, set.id());
        pdc.set(WeaponArchetype.key(plugin, "item_kind"), PersistentDataType.STRING, "armor");
        pdc.set(WeaponArchetype.key(plugin, "armor_set"), PersistentDataType.STRING, set.id());
        pdc.set(WeaponArchetype.key(plugin, "armor_family"), PersistentDataType.STRING, set.family());
        pdc.set(WeaponArchetype.key(plugin, "armor_slot"), PersistentDataType.STRING, slot.name());
        pdc.set(WeaponArchetype.key(plugin, "tier"), PersistentDataType.INTEGER, set.tier());
        pdc.set(WeaponArchetype.key(plugin, "enhance_level"), PersistentDataType.INTEGER, clampedEnhance);
        pdc.set(WeaponArchetype.key(plugin, "enhance_pity"), PersistentDataType.INTEGER, clampedPity);
        pdc.set(WeaponArchetype.key(plugin, "soft_durability"), PersistentDataType.INTEGER, clampedDur);
        pdc.set(WeaponArchetype.key(plugin, "stat_hp"), PersistentDataType.INTEGER, hp);
        pdc.set(WeaponArchetype.key(plugin, "stat_arm"), PersistentDataType.INTEGER, arm);
        pdc.set(WeaponArchetype.key(plugin, "stat_sp"), PersistentDataType.INTEGER, sp);
        pdc.set(WeaponArchetype.key(plugin, "stat_crit"), PersistentDataType.INTEGER, crit);
        pdc.set(WeaponArchetype.key(plugin, "stat_spd"), PersistentDataType.INTEGER, spd);

        piece.setItemMeta(meta);
        return piece;
    }

    public static ItemStack mintMaterial(Plugin plugin, ContentRegistry registry, String matId, int amount) {
        ContentRegistry.MaterialSpec spec = registry.material(matId);
        if (spec == null) return null;
        Material mat = Material.matchMaterial(spec.bukkitMaterial());
        if (mat == null) mat = Material.PAPER;
        ItemStack stack = new ItemStack(mat, Math.max(1, Math.min(64, amount)));
        ItemMeta meta = stack.getItemMeta();
        if (meta != null) {
            meta.displayName(Component.text("§b[材料] " + spec.name()).decoration(TextDecoration.ITALIC, false));
            List<Component> lore = new ArrayList<>();
            lore.add(Component.text("§7编号: " + spec.id() + "  来源: " + spec.source()).decoration(TextDecoration.ITALIC, false));
            if (spec.npcPriceCoins() > 0) {
                lore.add(Component.text("§6NPC 指导价: " + spec.npcPriceCoins() + " 灯币").decoration(TextDecoration.ITALIC, false));
            }
            meta.lore(lore);
            PersistentDataContainer pdc = meta.getPersistentDataContainer();
            pdc.set(WeaponArchetype.key(plugin, "item_id"), PersistentDataType.STRING, spec.id());
            pdc.set(WeaponArchetype.key(plugin, "item_kind"), PersistentDataType.STRING, "material");
            stack.setItemMeta(meta);
        }
        return stack;
    }

    public static ItemStack mintRune(Plugin plugin, ContentRegistry registry, String runeId) {
        ContentRegistry.RuneSpec spec = registry.rune(runeId);
        if (spec == null) return null;
        ItemStack stack = new ItemStack(Material.AMETHYST_SHARD);
        ItemMeta meta = stack.getItemMeta();
        if (meta != null) {
            meta.displayName(Component.text("§d[战术符文] " + spec.name()).decoration(TextDecoration.ITALIC, false));
            meta.lore(List.of(
                    Component.text("§7" + spec.summary()).decoration(TextDecoration.ITALIC, false),
                    Component.text("§8编号: " + spec.id() + " · 支持西商铺重铸 (" + spec.reforgeCoins() + "币+" + spec.reforgeDust() + "晶粉)")
                            .decoration(TextDecoration.ITALIC, false)
            ));
            meta.addItemFlags(ItemFlag.HIDE_ENCHANTS);
            PersistentDataContainer pdc = meta.getPersistentDataContainer();
            pdc.set(WeaponArchetype.key(plugin, "item_id"), PersistentDataType.STRING, spec.id());
            pdc.set(WeaponArchetype.key(plugin, "item_kind"), PersistentDataType.STRING, "rune");
            pdc.set(WeaponArchetype.key(plugin, "special_item"), PersistentDataType.STRING, "tactical_rune");
            stack.setItemMeta(meta);
        }
        return stack;
    }

    public static ItemStack mintConsumable(Plugin plugin, ContentRegistry registry, String itemId, int amount) {
        ContentRegistry.ConsumableSpec spec = registry.consumable(itemId);
        if (spec == null) return null;
        Material mat = Material.matchMaterial(spec.bukkitMaterial());
        if (mat == null) mat = Material.POTION;
        ItemStack stack = new ItemStack(mat, Math.max(1, Math.min(64, amount)));
        ItemMeta meta = stack.getItemMeta();
        if (meta != null) {
            meta.displayName(Component.text("§a[" + spec.category() + "] " + spec.name()).decoration(TextDecoration.ITALIC, false));
            List<Component> lore = new ArrayList<>();
            lore.add(Component.text("§7" + spec.summary()).decoration(TextDecoration.ITALIC, false));
            if (spec.bondGain() > 0) {
                lore.add(Component.text("§d喂食女仆羁绊 +" + spec.bondGain() + " XP").decoration(TextDecoration.ITALIC, false));
            }
            meta.lore(lore);
            PersistentDataContainer pdc = meta.getPersistentDataContainer();
            pdc.set(WeaponArchetype.key(plugin, "item_id"), PersistentDataType.STRING, spec.id());
            pdc.set(WeaponArchetype.key(plugin, "item_kind"), PersistentDataType.STRING, "consumable");
            if ("ammo_arcane_bolt".equals(spec.id())) {
                pdc.set(WeaponArchetype.key(plugin, "special_item"), PersistentDataType.STRING, "arcane_bolt");
            }
            stack.setItemMeta(meta);
        }
        return stack;
    }

    public static boolean degradeSoftDurability(Plugin plugin, ContentRegistry registry, ItemStack item, int delta) {
        if (item == null || item.getType().isAir() || delta <= 0) return false;
        ItemMeta meta = item.getItemMeta();
        if (meta == null) return false;
        PersistentDataContainer pdc = meta.getPersistentDataContainer();
        String itemId = pdc.get(WeaponArchetype.key(plugin, "item_id"), PersistentDataType.STRING);
        if (itemId == null) return false;

        int curDur = pdcGetInt(pdc, plugin, "soft_durability", MAX_SOFT_DURABILITY);
        int nextDur = Math.max(0, curDur - delta);
        if (nextDur == curDur) return false;

        int enhanceLevel = pdcGetInt(pdc, plugin, "enhance_level", 0);
        int pity = pdcGetInt(pdc, plugin, "enhance_pity", 0);
        ItemStack rebuilt = rebuildItemWithState(plugin, registry, pdc, itemId, enhanceLevel, pity, nextDur);
        if (rebuilt == null) return false;
        item.setItemMeta(rebuilt.getItemMeta());
        return true;
    }

    public static void repairHeldEquipment(Plugin plugin, HubStore store, ContentRegistry registry, Player player) {
        ItemStack held = player.getInventory().getItemInMainHand();
        ItemMeta meta = !held.getType().isAir() ? held.getItemMeta() : null;
        if (meta == null) {
            player.sendMessage(Component.text("§c请主手持有可维修的云城装备（Unbreakable 软耐久机制）。", NamedTextColor.RED));
            return;
        }
        PersistentDataContainer pdc = meta.getPersistentDataContainer();
        String itemId = pdc.get(WeaponArchetype.key(plugin, "item_id"), PersistentDataType.STRING);
        if (itemId == null || (registry.weapon(itemId) == null && registry.armor(itemId) == null)) {
            player.sendMessage(Component.text("§c当前手持物品不支持云城工坊维修。", NamedTextColor.RED));
            return;
        }
        int curDur = pdcGetInt(pdc, plugin, "soft_durability", MAX_SOFT_DURABILITY);
        if (curDur >= MAX_SOFT_DURABILITY) {
            player.sendMessage(Component.text("§7该装备软耐久已为 100/100，无需维修。", NamedTextColor.GRAY));
            return;
        }
        int repairCost = repairCostCoins(registry, itemId);
        HubStore.CurrencyTxStatus tx = store.applyCurrencyDeltaAtomic(
                player.getUniqueId(), -repairCost, 0, "repair:" + itemId, null);
        if (tx != HubStore.CurrencyTxStatus.SUCCESS) {
            player.playSound(player.getLocation(), Sound.BLOCK_NOTE_BLOCK_BASS, 0.6f, 0.8f);
            player.sendMessage(Component.text("§c灯币不足！维修需要 " + repairCost + " 灯币。", NamedTextColor.RED));
            return;
        }
        int enhanceLevel = pdcGetInt(pdc, plugin, "enhance_level", 0);
        int pity = pdcGetInt(pdc, plugin, "enhance_pity", 0);
        ItemStack rebuilt = rebuildItemWithState(plugin, registry, pdc, itemId, enhanceLevel, pity, MAX_SOFT_DURABILITY);
        if (rebuilt != null) {
            held.setItemMeta(rebuilt.getItemMeta());
        }
        player.playSound(player.getLocation(), Sound.BLOCK_ANVIL_USE, 0.75f, 1.3f);
        player.sendMessage(Component.text(String.format(Locale.ROOT,
                "✦ 维修完成！消耗 %d 灯币，软耐久恢复 100/100，词条倍率已还原为 100%%。", repairCost), NamedTextColor.GREEN));
    }

    public static int repairAllEquipped(Plugin plugin, HubStore store, ContentRegistry registry, Player player) {
        ItemStack held = player.getInventory().getItemInMainHand();
        ItemStack[] armor = player.getInventory().getArmorContents();

        List<ItemStack> toRepair = new ArrayList<>();
        int totalCoins = 0;

        for (int i = -1; i < armor.length; i++) {
            ItemStack item = (i < 0) ? held : armor[i];
            if (item == null || item.getType().isAir()) continue;
            ItemMeta meta = item.getItemMeta();
            if (meta == null) continue;
            PersistentDataContainer pdc = meta.getPersistentDataContainer();
            String itemId = pdc.get(WeaponArchetype.key(plugin, "item_id"), PersistentDataType.STRING);
            if (itemId == null || (registry.weapon(itemId) == null && registry.armor(itemId) == null)) continue;
            int curDur = pdcGetInt(pdc, plugin, "soft_durability", MAX_SOFT_DURABILITY);
            if (curDur < MAX_SOFT_DURABILITY) {
                toRepair.add(item);
                totalCoins += repairCostCoins(registry, itemId);
            }
        }

        if (toRepair.isEmpty()) {
            player.sendMessage(Component.text("§7手持与身上穿着的云城装备软耐久均为 100/100，无需维修。", NamedTextColor.GRAY));
            return 0;
        }

        HubStore.CurrencyTxStatus tx = store.applyCurrencyDeltaAtomic(
                player.getUniqueId(), -totalCoins, 0, "repair_all:" + toRepair.size(), null);
        if (tx != HubStore.CurrencyTxStatus.SUCCESS) {
            player.playSound(player.getLocation(), Sound.BLOCK_NOTE_BLOCK_BASS, 0.6f, 0.8f);
            player.sendMessage(Component.text("§c灯币不足！整套维修共需 " + totalCoins + " 灯币。", NamedTextColor.RED));
            return 0;
        }

        for (ItemStack item : toRepair) {
            PersistentDataContainer pdc = item.getItemMeta().getPersistentDataContainer();
            String itemId = pdc.get(WeaponArchetype.key(plugin, "item_id"), PersistentDataType.STRING);
            int enhanceLevel = pdcGetInt(pdc, plugin, "enhance_level", 0);
            int pity = pdcGetInt(pdc, plugin, "enhance_pity", 0);
            ItemStack rebuilt = rebuildItemWithState(plugin, registry, pdc, itemId, enhanceLevel, pity, MAX_SOFT_DURABILITY);
            if (rebuilt != null) {
                item.setItemMeta(rebuilt.getItemMeta());
            }
        }
        player.getInventory().setArmorContents(armor);
        player.playSound(player.getLocation(), Sound.BLOCK_ANVIL_USE, 0.75f, 1.3f);
        player.sendMessage(Component.text(String.format(Locale.ROOT,
                "✦ 已整修 %d 件穿戴/手持云城装备！消耗 %d 灯币，软耐久恢复 100/100。",
                toRepair.size(), totalCoins), NamedTextColor.GREEN));
        return toRepair.size();
    }

    public static boolean socketRuneOnHeldWeapon(Plugin plugin, HubStore store, ContentRegistry registry,
                                                 Player player, String runeId) {
        ContentRegistry.RuneSpec runeSpec = registry.rune(runeId);
        if (runeSpec == null) {
            player.sendMessage(Component.text("§c未知符文 ID: " + runeId, NamedTextColor.RED));
            return false;
        }
        ItemStack held = player.getInventory().getItemInMainHand();
        ItemMeta meta = !held.getType().isAir() ? held.getItemMeta() : null;
        if (meta == null) {
            player.sendMessage(Component.text("§c请主手持有云城武器后再进行符文铭刻。", NamedTextColor.RED));
            return false;
        }
        PersistentDataContainer pdc = meta.getPersistentDataContainer();
        String kind = pdc.get(WeaponArchetype.key(plugin, "item_kind"), PersistentDataType.STRING);
        String itemId = pdc.get(WeaponArchetype.key(plugin, "item_id"), PersistentDataType.STRING);
        if (!"weapon".equals(kind) || itemId == null || registry.weapon(itemId) == null) {
            player.sendMessage(Component.text("§c只有云城工坊武器可以铭刻战术符文。", NamedTextColor.RED));
            return false;
        }
        String existingRune = pdc.get(WeaponArchetype.key(plugin, "rune_id"), PersistentDataType.STRING);
        if (runeSpec.id().equals(existingRune)) {
            player.sendMessage(Component.text("§7该武器已铭刻「" + runeSpec.name() + "」。", NamedTextColor.GRAY));
            return false;
        }
        int cost = (existingRune != null && !existingRune.isBlank()) ? runeSpec.reforgeCoins() : runeSpec.recipeCoins();
        HubStore.CurrencyTxStatus tx = store.applyCurrencyDeltaAtomic(
                player.getUniqueId(), -cost, 0, "rune:" + itemId + ":" + runeSpec.id(), null);
        if (tx != HubStore.CurrencyTxStatus.SUCCESS) {
            player.playSound(player.getLocation(), Sound.BLOCK_NOTE_BLOCK_BASS, 0.6f, 0.8f);
            player.sendMessage(Component.text("§c灯币不足！铭刻需要 " + cost + " 灯币。", NamedTextColor.RED));
            return false;
        }
        int enhanceLevel = pdcGetInt(pdc, plugin, "enhance_level", 0);
        int pity = pdcGetInt(pdc, plugin, "enhance_pity", 0);
        int dur = pdcGetInt(pdc, plugin, "soft_durability", MAX_SOFT_DURABILITY);
        ItemStack rebuilt = mintWeapon(plugin, registry, itemId, enhanceLevel, pity, dur, runeSpec.id());
        if (rebuilt != null) {
            held.setItemMeta(rebuilt.getItemMeta());
        }
        player.playSound(player.getLocation(), Sound.BLOCK_ENCHANTMENT_TABLE_USE, 0.85f, 1.35f);
        player.sendMessage(Component.text(String.format(Locale.ROOT,
                "✦ 已为手持武器铭刻符文「%s」（%s），消耗 %d 灯币。",
                runeSpec.name(), runeSpec.summary(), cost), NamedTextColor.AQUA));
        return true;
    }

    public static void enhanceHeldEquipment(Plugin plugin, HubStore store, ContentRegistry registry, Player player) {
        ItemStack held = player.getInventory().getItemInMainHand();
        ItemMeta meta = !held.getType().isAir() ? held.getItemMeta() : null;
        if (meta == null) {
            player.sendMessage(Component.text("§c请主手持有需要强化的云城武器或防具。", NamedTextColor.RED));
            return;
        }
        PersistentDataContainer pdc = meta.getPersistentDataContainer();
        String itemId = pdc.get(WeaponArchetype.key(plugin, "item_id"), PersistentDataType.STRING);
        if (itemId == null || (registry.weapon(itemId) == null && registry.armor(itemId) == null)) {
            player.sendMessage(Component.text("§c当前手持物品不支持 +1..+5 工坊强化。", NamedTextColor.RED));
            return;
        }
        int curLvl = pdcGetInt(pdc, plugin, "enhance_level", 0);
        if (curLvl >= MAX_ENHANCE_LEVEL) {
            player.sendMessage(Component.text("§e该装备已达到最高强化等级 (+5)！", NamedTextColor.YELLOW));
            return;
        }
        ContentRegistry.EnhanceLevelSpec tierSpec = registry.enhanceLevel(curLvl + 1);
        if (tierSpec == null) {
            player.sendMessage(Component.text("§c未找到强化阶位 +" + (curLvl + 1) + " 配置。", NamedTextColor.RED));
            return;
        }
        HubStore.CurrencyTxStatus tx = store.applyCurrencyDeltaAtomic(
                player.getUniqueId(), -tierSpec.coins(), 0,
                "enhance:" + itemId + ":+" + tierSpec.level(), null);
        if (tx != HubStore.CurrencyTxStatus.SUCCESS) {
            player.playSound(player.getLocation(), Sound.BLOCK_NOTE_BLOCK_BASS, 0.6f, 0.8f);
            player.sendMessage(Component.text("§c灯币不足！尝试 +" + tierSpec.level()
                    + " 需要 " + tierSpec.coins() + " 灯币。", NamedTextColor.RED));
            return;
        }

        int curPity = pdcGetInt(pdc, plugin, "enhance_pity", 0);
        int curDur = pdcGetInt(pdc, plugin, "soft_durability", MAX_SOFT_DURABILITY);
        EnhanceRollResult roll = rollEnhance(curLvl, curPity, ThreadLocalRandom.current().nextDouble(), tierSpec);

        ItemStack rebuilt = rebuildItemWithState(plugin, registry, pdc, itemId, roll.nextLevel(), roll.nextPity(), curDur);
        if (rebuilt != null) {
            held.setItemMeta(rebuilt.getItemMeta());
        }
        if (roll.succeeded()) {
            player.playSound(player.getLocation(), Sound.ENTITY_PLAYER_LEVELUP, 0.85f, 1.35f);
            player.sendMessage(Component.text(String.format(Locale.ROOT,
                    "✦ 强化成功！装备升至 +%d（全属性 +%d%%），消耗 %d 灯币。",
                    roll.nextLevel(), tierSpec.statBonusPct(), tierSpec.coins()), NamedTextColor.GOLD));
        } else {
            player.playSound(player.getLocation(), Sound.BLOCK_ANVIL_LAND, 0.65f, 0.9f);
            player.sendMessage(Component.text(String.format(Locale.ROOT,
                    "✦ 强化未成功（不碎装不掉级！），已累计保底 %d%%/100%%（满 100%% 下次必成）。",
                    roll.nextPity()), NamedTextColor.YELLOW));
        }
    }

    private static ItemStack rebuildItemWithState(Plugin plugin, ContentRegistry registry,
                                                    PersistentDataContainer pdc, String itemId,
                                                    int enhanceLevel, int pity, int softDurability) {
        String kind = pdc.get(WeaponArchetype.key(plugin, "item_kind"), PersistentDataType.STRING);
        if ("weapon".equals(kind)) {
            String runeId = pdc.get(WeaponArchetype.key(plugin, "rune_id"), PersistentDataType.STRING);
            return mintWeapon(plugin, registry, itemId, enhanceLevel, pity, softDurability, runeId);
        }
        if ("armor".equals(kind)) {
            String slotName = pdc.get(WeaponArchetype.key(plugin, "armor_slot"), PersistentDataType.STRING);
            if (slotName != null) {
                try {
                    return mintArmorPiece(plugin, registry, itemId, ArmorSlot.valueOf(slotName),
                            enhanceLevel, pity, softDurability);
                } catch (IllegalArgumentException ignored) {}
            }
        }
        return null;
    }

    private static int repairCostCoins(ContentRegistry registry, String itemId) {
        ContentRegistry.WeaponSpec ws = registry.weapon(itemId);
        if (ws != null) return ws.repairCoins();
        ContentRegistry.ArmorSetSpec as = registry.armor(itemId);
        return as != null ? as.repairCoins() : 30;
    }

    private static List<Component> buildWeaponLore(ContentRegistry.WeaponSpec spec,
                                                   int atk, int sp, int hp, int crit, int spd,
                                                   int dur, int pity, String runeLine) {
        List<Component> lore = new ArrayList<>();
        if (atk > 0) lore.add(Component.text("§7攻击力 +" + atk).decoration(TextDecoration.ITALIC, false));
        if (sp > 0) lore.add(Component.text("§7法术强度 +" + sp).decoration(TextDecoration.ITALIC, false));
        if (hp > 0) lore.add(Component.text("§7生命上限 +" + hp).decoration(TextDecoration.ITALIC, false));
        if (crit > 0) lore.add(Component.text("§7暴击率 +" + crit + "%").decoration(TextDecoration.ITALIC, false));
        if (spd > 0) lore.add(Component.text("§7移速 +" + spd + "%").decoration(TextDecoration.ITALIC, false));
        String durTag = dur <= 0 ? "§c0/100 (词条降效30%, 可 /hub repair)" : "§8" + dur + "/100";
        lore.add(Component.text("§d特质: " + spec.traitName() + "  " + durTag).decoration(TextDecoration.ITALIC, false));
        if (runeLine != null && !runeLine.isBlank()) {
            lore.add(Component.text(runeLine).decoration(TextDecoration.ITALIC, false));
        }
        if (pity > 0) {
            lore.add(Component.text("§e强化保底进度: " + pity + "%/100%").decoration(TextDecoration.ITALIC, false));
        }
        return lore;
    }

    private static List<Component> buildArmorLore(ContentRegistry.ArmorSetSpec set,
                                                  int hp, int arm, int sp, int crit, int spd,
                                                  int dur, int pity) {
        List<Component> lore = new ArrayList<>();
        lore.add(Component.text("§7生命值 +" + hp + "  护甲值 +" + arm).decoration(TextDecoration.ITALIC, false));
        if (sp > 0 || crit > 0 || spd > 0) {
            lore.add(Component.text("§7法强 +" + sp + "  暴击 +" + crit + "%  移速 +" + spd + "%")
                    .decoration(TextDecoration.ITALIC, false));
        }
        String durTag = dur <= 0 ? "§c0/100 (词条降效30%, 可 /hub repair)" : "§8" + dur + "/100";
        lore.add(Component.text("§a套装特质 (≥3件): " + set.traitName() + "  " + durTag).decoration(TextDecoration.ITALIC, false));
        if (pity > 0) {
            lore.add(Component.text("§e强化保底进度: " + pity + "%/100%").decoration(TextDecoration.ITALIC, false));
        }
        return lore;
    }

    private static String tierColor(int tier) {
        return switch (tier) {
            case 4 -> "§d";
            case 3 -> "§6";
            case 2 -> "§a";
            default -> "§f";
        };
    }

    private static Material armorMaterial(String family, int tier, ArmorSlot slot) {
        if (tier >= 4) {
            return switch (slot) {
                case HELMET -> Material.NETHERITE_HELMET;
                case CHESTPLATE -> Material.NETHERITE_CHESTPLATE;
                case LEGGINGS -> Material.NETHERITE_LEGGINGS;
                case BOOTS -> Material.NETHERITE_BOOTS;
            };
        }
        if (tier == 3) {
            return switch (slot) {
                case HELMET -> Material.DIAMOND_HELMET;
                case CHESTPLATE -> Material.DIAMOND_CHESTPLATE;
                case LEGGINGS -> Material.DIAMOND_LEGGINGS;
                case BOOTS -> Material.DIAMOND_BOOTS;
            };
        }
        if ("gale".equals(family) || ("starweave".equals(family) && tier == 1)) {
            return switch (slot) {
                case HELMET -> Material.LEATHER_HELMET;
                case CHESTPLATE -> Material.LEATHER_CHESTPLATE;
                case LEGGINGS -> Material.LEATHER_LEGGINGS;
                case BOOTS -> Material.LEATHER_BOOTS;
            };
        }
        if ("starweave".equals(family) && tier == 2) {
            return switch (slot) {
                case HELMET -> Material.GOLDEN_HELMET;
                case CHESTPLATE -> Material.GOLDEN_CHESTPLATE;
                case LEGGINGS -> Material.GOLDEN_LEGGINGS;
                case BOOTS -> Material.GOLDEN_BOOTS;
            };
        }
        return switch (slot) {
            case HELMET -> Material.IRON_HELMET;
            case CHESTPLATE -> Material.IRON_CHESTPLATE;
            case LEGGINGS -> Material.IRON_LEGGINGS;
            case BOOTS -> Material.IRON_BOOTS;
        };
    }

    private static int pdcGetInt(PersistentDataContainer pdc, Plugin plugin, String keyName, int defVal) {
        Integer v = pdc.get(WeaponArchetype.key(plugin, keyName), PersistentDataType.INTEGER);
        return v != null ? v : defVal;
    }

    // Standalone offline test verifying content.yml counts, 40/30/15/15 conservation, soft durability, pity, and share codes
    public static void main(String[] args) throws Exception {
        Path contentPath = Path.of(args.length > 0 ? args[0] : "content.yml");
        ContentRegistry registry = ContentRegistry.loadFromFile(contentPath);
        if (registry.weapons().size() != 16 || registry.armors().size() != 12
                || registry.runes().size() != 8 || registry.consumables().size() != 8
                || registry.materials().size() != 18 || registry.enhanceLevels().size() != 5
                || registry.commissions().size() != 16) {
            throw new AssertionError("Catalog counts mismatch: " + registry.summaryCounts());
        }

        // Verify exact 40/30/15/15 piece sum conservation across all 12 armor sets
        for (ContentRegistry.ArmorSetSpec set : registry.armors().values()) {
            int sumHp = 0, sumArm = 0, sumSp = 0, sumCrit = 0, sumSpd = 0;
            for (ArmorSlot slot : ArmorSlot.values()) {
                ArmorPieceStats st = splitArmorPieceStats(set, slot);
                sumHp += st.hp();
                sumArm += st.arm();
                sumSp += st.sp();
                sumCrit += st.crit();
                sumSpd += st.spd();
            }
            if (sumHp != set.hp() || sumArm != set.arm() || sumSp != set.sp()
                    || sumCrit != set.crit() || sumSpd != set.spd()) {
                throw new AssertionError("Armor split did not conserve totals for " + set.id());
            }
        }

        // Soft durability penalty (0 -> 0.7x) & restore (100 -> 1.0x)
        if (effectiveStat(100, 0, 0, registry) != 70 || effectiveStat(100, 0, 100, registry) != 100) {
            throw new AssertionError("Soft durability scaling mismatch");
        }
        if (effectiveStat(100, 5, 100, registry) != 132) {
            throw new AssertionError("Expected +5 enhance scaling to 132");
        }

        // Deterministic worst-case pity roll (roll01 = 0.999) reaches +5 with zero breaks/downgrades
        int lvl = 0, pity = 0, attempts = 0;
        while (lvl < MAX_ENHANCE_LEVEL) {
            int prevLvl = lvl;
            EnhanceRollResult r = rollEnhance(lvl, pity, 0.999, registry.enhanceLevel(lvl + 1));
            lvl = r.nextLevel();
            pity = r.nextPity();
            if (lvl < prevLvl) throw new AssertionError("Enhancement must never downgrade");
            attempts++;
            if (attempts > 40) throw new AssertionError("Pity loop exceeded safety bound");
        }

        // 10-char strategy share code round-trip via HubStore SQLite
        Path tmp = Files.createTempDirectory("equip-share-test");
        HubStore store = new HubStore(tmp.resolve("equip.db"));
        try {
            UUID uid = UUID.randomUUID();
            store.loadOrCreate(uid, "EquipTester");
            String code = encodeShareCode(store, uid, "t4_greatsword", "rune_ember_spark", "GUARD_COUNTER", 35, 15);
            String alnum = code.replace("-", "");
            if (alnum.length() != 10 || !code.startsWith("QD-")) {
                throw new AssertionError("Unexpected share code format: " + code);
            }
            DecodedShareCode decoded = inspectShareCode(store, code, true);
            if (decoded == null || !"t4_greatsword".equals(decoded.weaponId())
                    || !"rune_ember_spark".equals(decoded.runeId()) || decoded.uses() != 1) {
                throw new AssertionError("Share code decode mismatch: " + decoded);
            }
        } finally {
            store.flushAndClose();
            Files.walk(tmp).sorted((a, b) -> b.compareTo(a)).forEach(p -> {
                try {
                    Files.deleteIfExists(p);
                } catch (IOException ignored) {}
            });
        }
        System.out.println("CONTENT_AND_EQUIPMENT_TESTS_PASSED");
    }
}
