package org.afuhome.agentfriend;

import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.random.RandomGenerator;
import org.bukkit.Material;
import org.bukkit.NamespacedKey;
import org.bukkit.inventory.ItemStack;
import org.bukkit.persistence.PersistentDataType;

/** One preview and one frozen reward for each authored expedition. */
final class DungeonRelics {
    private static final NamespacedKey ORIGIN = NamespacedKey.fromString("agentfriend:expedition_relic");
    private static final NamespacedKey SPELL = NamespacedKey.fromString("agentfriend:imprint_spell");
    record Relic(String site, String name, Material material, String tactic, int x, int y, int z,
                 ShieldRunes.Rune ward, List<String> spells) {
        boolean melee() { return material.name().endsWith("_SWORD") || material.name().endsWith("_AXE"); }
        String secondary(String main) { return main.equals("frostnova") ? "starbolt" : "frostnova"; }
        String hit(String main) { return main.equals("selfheal") ? "food" : "selfheal"; }

        Map<String,Object> preview(String world, boolean earned, boolean pending) {
            return Map.of("name", name, "itemId", material.getKey().toString(),
                    "unlock", "first_verified_final_room_contribution", "claimed", earned, "pending", pending,
                    "button", Map.of("world",world,"x",x,"y",y,"z",z), "tactic", tactic,
                    "spellOptions", ward == null ? spells : List.of(ward.spell),
                    "trigger", ward != null ? "block_hostile_hit_and_sneak_use"
                            : melee() ? "hit_mainhand_use_mainhand_sneak_use" : "sneak_use_mainhand");
        }
        List<String> instructions() {
            var options = String.join(" 或 ",spells.stream().map(id->SpellGuide.find(id).name()).toList());
            if (ward != null) return ward.hints();
            if (melee()) return List.of("主手装备，副手留空。右键："+options,
                    "潜行右键：霜环或星芒箭", "命中敌怪时可触发圣愈或饱食");
            return List.of("主手装备，潜行＋使用：" + options,
                    "同件装备固定一种刻印；普通攻击或射击照常");
        }
        boolean recognizes(ItemStack stack) {
            return stack != null && stack.getType() == material && stack.getAmount() == 1 && stack.hasItemMeta()
                    && site.equals(stack.getItemMeta().getPersistentDataContainer().get(ORIGIN, PersistentDataType.STRING));
        }
    }

    private static final Map<String,Relic> RELICS = catalog();

    private static Map<String,Relic> catalog() {
        Map<String,Relic> rows = new LinkedHashMap<>();
        add(rows,new Relic("undead_crypt","守墓誓刃",Material.IRON_SWORD,"丧钟回荡，靠近两格内或退出六格。",-593,33,-185,null,List.of("frostnova","selfheal")));
        add(rows,new Relic("creeping_crypt","蔓影毒牙",Material.IRON_AXE,"留出撤离绿圈的空位，别躲进死角。",1163,11,231,null,List.of("frostnova","blink")));
        add(rows,new Relic("bunker","破垒重弩",Material.CROSSBOW,"宽线封门，沿防爆墙左右换位。",-195,-39,-665,null,List.of("starbolt","frostnova")));
        add(rows,new Relic("illager_camp","黑旗守望盾",Material.SHIELD,"沿树干切侧面，躲开斧击扇形。",-1646,64,-2547,ShieldRunes.Rune.STONE,List.of()));
        add(rows,new Relic("aincrad_01","起始层破阵剑",Material.DIAMOND_SWORD,"小步绕到领主身侧，收招后反击。",-321,33,-3,null,List.of("starbolt","blink")));
        add(rows,new Relic("corsair_cove","黑帆甲板弩",Material.CROSSBOW,"离开船长左右两侧的横向炮道。",-1048,66,1184,null,List.of("starbolt","feather")));
        add(rows,new Relic("deep_mineworks","深岩镇守盾",Material.SHIELD,"离开震源，或在蓝灯旁扛过冲击。",-148,-13,991,ShieldRunes.Rune.STONE,List.of()));
        add(rows,new Relic("ember_foundry","熔心护炉盾",Material.SHIELD,"盯住炉钳朝向，绕到监工背后。",-509,22,317,ShieldRunes.Rune.EMBER,List.of()));
        add(rows,new Relic("frost_keep","霜落寒弦",Material.BOW,"从霜线横移到防滑雪砖，避开减速。",-852,31,1686,null,List.of("frostnova","starbolt")));
        add(rows,new Relic("jungle_covenant","翠藤引路刃",Material.IRON_SWORD,"向斜角穿出十字根须，避开毒圈。",-746,15,400,null,List.of("selfheal","frostnova")));
        add(rows,new Relic("sky_watch","云阶流风盾",Material.SHIELD,"躲开贯穿前后的双向风道。",-1015,267,649,ShieldRunes.Rune.WIND,List.of()));
        add(rows,new Relic("sunken_dynasty","沉沙巡夜弓",Material.BOW,"站到沙冕斜十字的空隙。",-263,63,384,null,List.of("night","starbolt")));
        add(rows,new Relic("tide_sanctum","潮门回潮盾",Material.SHIELD,"内圈三格安全，也可以退到七格外。",-112,31,1324,ShieldRunes.Rune.TIDE,List.of()));
        add(rows,new Relic("void_citadel","虚空折锋",Material.DIAMOND_SWORD,"投影和本体分两波，冒险档横移躲贯穿。",-64,66,368,null,List.of("blink","starbolt")));
        add(rows,new Relic("winter_manor","永夜烛影剑",Material.IRON_SWORD,"站在二至四格之间，或远离六格范围。",-468,36,486,null,List.of("night","selfheal")));
        return Collections.unmodifiableMap(rows);
    }

    private static void add(Map<String,Relic> catalogue, Relic relic) {
        if (catalogue.putIfAbsent(relic.site, relic) != null) throw new IllegalStateException(relic.site);
    }

    static Relic at(String site) { return RELICS.get(site); }
    static Map<String,Relic> all() { return RELICS; }

    static ItemStack create(Relic relic, int difficulty, RandomGenerator random) {
        ItemStack stack = new ItemStack(relic.material);
        var meta = stack.getItemMeta();
        meta.setDisplayName("§d" + relic.name);
        var lore = new ArrayList<>(List.of("§7千灯纪 · 遗迹秘宝", "§7挑战档位：" + List.of("普通","冒险","末日").get(difficulty)));
        if (relic.ward == null) {
            String spell = relic.spells.get(random.nextInt(relic.spells.size()));
            if (relic.melee()) {
                WeaponEngravings.inscribeRelic(meta,lore,new WeaponSkillRolls.Binding(relic.hit(spell),spell,relic.secondary(spell)));
            } else {
                meta.getPersistentDataContainer().set(SPELL, PersistentDataType.STRING, spell);
                lore.add("§5✦ 法术刻印：" + ShieldRunes.spellLabel(spell));
                lore.add("§7潜行使用：施放刻印法术（主手）");
            }
        }
        meta.setLore(lore);
        meta.getPersistentDataContainer().set(ORIGIN, PersistentDataType.STRING, relic.site);
        meta.addEnchant(org.bukkit.enchantments.Enchantment.UNBREAKING, difficulty + 1, false);
        switch (relic.material) {
            case BOW -> meta.addEnchant(org.bukkit.enchantments.Enchantment.POWER, difficulty + 1, false);
            case CROSSBOW -> meta.addEnchant(org.bukkit.enchantments.Enchantment.QUICK_CHARGE, difficulty + 1, false);
            case SHIELD -> { if (difficulty > 0) meta.addEnchant(org.bukkit.enchantments.Enchantment.MENDING, 1, false); }
            default -> meta.addEnchant(org.bukkit.enchantments.Enchantment.SHARPNESS, difficulty + 1, false);
        }
        meta.setEnchantmentGlintOverride(true);
        stack.setItemMeta(meta);
        return relic.ward == null ? stack : ShieldRunes.engrave(stack, relic.ward);
    }
}
