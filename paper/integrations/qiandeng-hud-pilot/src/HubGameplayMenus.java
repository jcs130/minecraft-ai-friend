package org.qiandengji.hudpilot;

import io.papermc.paper.datacomponent.DataComponentTypes;
import io.papermc.paper.datacomponent.item.TooltipDisplay;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.NamedTextColor;
import net.kyori.adventure.text.format.TextDecoration;
import net.kyori.adventure.title.Title;
import org.bukkit.Bukkit;
import org.bukkit.Color;
import org.bukkit.Difficulty;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.NamespacedKey;
import org.bukkit.Particle;
import org.bukkit.Sound;
import org.bukkit.World;
import org.bukkit.attribute.Attribute;
import org.bukkit.block.Block;
import org.bukkit.entity.AbstractSkeleton;
import org.bukkit.entity.Entity;
import org.bukkit.entity.LivingEntity;
import org.bukkit.entity.Mob;
import org.bukkit.entity.Player;
import org.bukkit.entity.Skeleton;
import org.bukkit.entity.WitherSkeleton;
import org.bukkit.entity.Zombie;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.block.Action;
import org.bukkit.event.entity.EntityDamageEvent;
import org.bukkit.event.entity.EntityDeathEvent;
import org.bukkit.event.inventory.InventoryClickEvent;
import org.bukkit.event.player.PlayerInteractEvent;
import org.bukkit.event.player.PlayerItemConsumeEvent;
import org.bukkit.event.player.PlayerQuitEvent;
import org.bukkit.inventory.EntityEquipment;
import org.bukkit.inventory.EquipmentSlot;
import org.bukkit.inventory.Inventory;
import org.bukkit.inventory.InventoryHolder;
import org.bukkit.inventory.ItemStack;
import org.bukkit.inventory.meta.ItemMeta;
import org.bukkit.persistence.PersistentDataContainer;
import org.bukkit.persistence.PersistentDataType;
import org.bukkit.potion.PotionEffect;
import org.bukkit.potion.PotionEffectType;
import org.bukkit.scheduler.BukkitTask;

/**
 * Pure Paper closed-loop Chest GUIs and interactive gameplay listeners:
 * - Blacksmith Barton workshop (forge 16 weapons / 12 armor sets, 8 runes, +1..+5 enhance, full repair, atomic recycle)
 * - Teahouse Suli & 8 real consumable items (buy/craft, right-click consume, companion feed bond & dialogue bubbles)
 * - East Arena 4-Guardian 1v1 duels (Elo + match replay logging + non-lethal safe defeat)
 * - 8-zone Hub Quick Warp directory
 */
public final class HubGameplayMenus implements Listener {

    private record BlacksmithHolder(UUID owner) implements InventoryHolder {
        @Override
        public Inventory getInventory() { return null; }
    }

    private record ForgeWeaponHolder(UUID owner, List<String> weaponIds) implements InventoryHolder {
        @Override
        public Inventory getInventory() { return null; }
    }

    private record ForgeArmorHolder(UUID owner, List<String> armorIds) implements InventoryHolder {
        @Override
        public Inventory getInventory() { return null; }
    }

    private record RuneHolder(UUID owner, Map<Integer, String> slotRunes) implements InventoryHolder {
        @Override
        public Inventory getInventory() { return null; }
    }

    private record TeahouseHolder(UUID owner, Map<Integer, String> slotConsumables) implements InventoryHolder {
        @Override
        public Inventory getInventory() { return null; }
    }

    private record ArenaHolder(UUID owner) implements InventoryHolder {
        @Override
        public Inventory getInventory() { return null; }
    }

    private record WarpHolder(UUID owner) implements InventoryHolder {
        @Override
        public Inventory getInventory() { return null; }
    }

    private record GuardianTemplate(
            String id,
            String displayName,
            String strategy,
            Material icon,
            Material chestplate,
            Material weapon,
            double maxHp,
            int eloReward,
            String hint
    ) {}

    private static final List<GuardianTemplate> GUARDIANS = List.of(
            new GuardianTemplate(
                    "heavy_greatsword", "重剑猛攻傀儡", "AGGRESSIVE_CHASE",
                    Material.NETHERITE_SWORD, Material.IRON_CHESTPLATE, Material.IRON_SWORD,
                    58.0, 14, "高额重击压近，可用 Crouch 完美盾反反制"),
            new GuardianTemplate(
                    "iron_counter", "盾反铁壁傀儡", "GUARD_COUNTER",
                    Material.SHIELD, Material.DIAMOND_CHESTPLATE, Material.TRIDENT,
                    68.0, 16, "高护甲持久战，建议配合法杖或穿云矛破防"),
            new GuardianTemplate(
                    "star_kite", "星法风筝傀儡", "KITE_RANGED",
                    Material.BLAZE_ROD, Material.GOLDEN_CHESTPLATE, Material.BOW,
                    48.0, 14, "远程持续施压，F 键闪避近身后连续三段压制"),
            new GuardianTemplate(
                    "shadow_flank", "暗影背刺傀儡", "FLANK_BURST",
                    Material.CROSSBOW, Material.LEATHER_CHESTPLATE, Material.DIAMOND_SWORD,
                    52.0, 18, "机动突袭爆发，保持满血并善用轻风翻滚规避爆发")
    );

    private static final class ActiveDuel {
        final UUID owner;
        final UUID entityId;
        final GuardianTemplate template;
        final long startedAtMs;
        BukkitTask expiryTask;

        ActiveDuel(UUID owner, UUID entityId, GuardianTemplate template, long startedAtMs) {
            this.owner = owner;
            this.entityId = entityId;
            this.template = template;
            this.startedAtMs = startedAtMs;
        }
    }

    private final QiandengHudPlugin plugin;
    private final HubConfig config;
    private final ContentRegistry registry;
    private final HubStore store;
    private final SafeDeliveryService safeDelivery;
    private final CombatEngine combatEngine;
    private final HubWorldController hubWorld;

    private final NamespacedKey keyDuelOwner;
    private final NamespacedKey keyDuelGuardian;
    private final Map<UUID, ActiveDuel> duelsByPlayer = new LinkedHashMap<>();
    private final Map<UUID, ActiveDuel> duelsByEntity = new LinkedHashMap<>();

    public HubGameplayMenus(
            QiandengHudPlugin plugin,
            HubConfig config,
            ContentRegistry registry,
            HubStore store,
            SafeDeliveryService safeDelivery,
            CombatEngine combatEngine,
            HubWorldController hubWorld
    ) {
        this.plugin = plugin;
        this.config = config;
        this.registry = registry;
        this.store = store;
        this.safeDelivery = safeDelivery;
        this.combatEngine = combatEngine;
        this.hubWorld = hubWorld;
        this.keyDuelOwner = new NamespacedKey(plugin, "arena_duel_owner");
        this.keyDuelGuardian = new NamespacedKey(plugin, "arena_guardian_id");
    }

    // ==================== Blacksmith Barton Workshop GUIs ====================

    public void openBlacksmithMenu(Player player) {
        HubStore.PlayerProfile profile = store.loadOrCreate(player.getUniqueId(), player.getName());
        ItemStack held = player.getInventory().getItemInMainHand();
        ItemMeta heldMeta = !held.getType().isAir() ? held.getItemMeta() : null;
        String heldInfo = "§7未持有云城可强化/可维修装备";
        String enhanceLore = "§c请先主手持有云城武器或防具";
        if (heldMeta != null) {
            PersistentDataContainer pdc = heldMeta.getPersistentDataContainer();
            String itemId = pdc.get(WeaponArchetype.key(plugin, "item_id"), PersistentDataType.STRING);
            if (itemId != null && (registry.weapon(itemId) != null || registry.armor(itemId) != null)) {
                int enh = pdcGetInt(pdc, "enhance_level", 0);
                int pity = pdcGetInt(pdc, "enhance_pity", 0);
                int dur = pdcGetInt(pdc, "soft_durability", 100);
                heldInfo = "§e当前主手: §f" + itemId + " §6+" + enh + " §7(软耐久 " + dur + "/100)";
                if (enh >= 5) {
                    enhanceLore = "§6当前已达最高强化 +5（保底 " + pity + "%）";
                } else {
                    ContentRegistry.EnhanceLevelSpec nextSpec = registry.enhanceLevel(enh + 1);
                    enhanceLore = nextSpec != null
                            ? String.format(Locale.ROOT, "§e尝试 +%d（成功率 %d%% | 费用 %d 灯币 | 保底 %d%%）",
                            nextSpec.level(), nextSpec.successPct(), nextSpec.coins(), pity)
                            : "§7暂无强化阶配置";
                }
            }
        }

        SafeDeliveryService.RecycleQuoteSummary quote = safeDelivery.getActiveRecycleQuote(player.getUniqueId());
        HubStore.ProfessionRecord smithProf = findProfession(player.getUniqueId(), "smithing_alchemy");
        int smithLv = smithProf != null ? smithProf.level() : 1;
        int smithXp = smithProf != null ? smithProf.exp() : 0;

        Inventory inv = Bukkit.createInventory(new BlacksmithHolder(player.getUniqueId()), 27,
                Component.text("巴顿铁匠工坊 · 锻造 / 强化 / 铭刻", NamedTextColor.GOLD));
        fillGlass(inv, Material.GRAY_STAINED_GLASS_PANE);

        inv.setItem(10, icon(Material.DIAMOND_SWORD, "§6✦ 武器锻造台 (16 款) ✦", List.of(
                "§7消耗灯币打造 T1-T4 巨剑 / 骑枪 / 法杖 / 连弩",
                "§7全系列带 Unbreakable 软耐久与云城词条",
                "§e» 点击进入武器锻造目录")));
        inv.setItem(11, icon(Material.DIAMOND_CHESTPLATE, "§b✦ 防具套装台 (12 套) ✦", List.of(
                "§7铁壁 / 轻风 / 星织三系 40/30/15/15 拆甲",
                "§7一键铸造头胸腿靴全套四件并防吞溢出入邮箱",
                "§e» 点击进入防具锻造目录")));
        inv.setItem(12, icon(Material.AMETHYST_SHARD, "§d✦ 战术符文铭刻 (8 枚) ✦", List.of(
                "§7主手持有云城武器可直接铭刻或重铸符文",
                "§7未持武器时也可购买独立符文石备用",
                "§e» 点击打开符文铭刻台")));
        inv.setItem(14, icon(Material.ANVIL, "§e✦ 主手装备强化 (+1..+5) ✦", List.of(
                heldInfo,
                enhanceLore,
                "§a承诺: 失败绝不碎装不掉级，累计 100% 保底必成",
                "§e» 点击立即强化主手装备")));
        inv.setItem(15, icon(Material.GRINDSTONE, "§a✦ 整套软耐久维修 ✦", List.of(
                "§7自动检测主手武器与身上四件防具",
                "§7软耐久归零仅降效 30%，不会损坏消失",
                "§e» 点击一键满修穿戴/手持云城装备")));
        if (quote != null) {
            inv.setItem(16, icon(Material.EMERALD_BLOCK, "§a✔ 确认原子回收 [" + quote.quoteId() + "]", List.of(
                    "§7已核验主背包 " + quote.slotCount() + " 格非绑定物资",
                    "§6确认结算将获得 +" + quote.totalCoins() + " 灯币",
                    "§e» 点击立即完成原子回收结算")));
        } else {
            inv.setItem(16, icon(Material.HOPPER, "§6✦ 原子物资回收 (/recycle) ✦", List.of(
                    "§7扫描主背包 10-36 格富余矿石/战利品估价",
                    "§7自动跳过快捷栏、罗盘与 Unbreakable 装备",
                    "§e» 点击生成 60 秒 SHA-256 锁定报价单")));
        }

        inv.setItem(22, icon(Material.GOLD_INGOT, "§6工坊档案 · 锻造 Lv." + smithLv, List.of(
                "§7锻造熟练 XP: §f" + smithXp + "  |  当前灯币: §e" + profile.coins(),
                "§7星徽余额: §d" + profile.tokens() + "  |  快捷指令: /hub enhance / /hub repair")));
        inv.setItem(24, icon(Material.RECOVERY_COMPASS, "§b主城快捷传送", List.of("§7一键直达 8 大功能区")));
        inv.setItem(26, icon(Material.BARRIER, "§c关闭", List.of("§7返回主城")));
        player.openInventory(inv);
    }

    public void openForgeWeaponMenu(Player player) {
        HubStore.PlayerProfile profile = store.loadOrCreate(player.getUniqueId(), player.getName());
        List<String> ids = new ArrayList<>(registry.weapons().keySet());
        Inventory inv = Bukkit.createInventory(new ForgeWeaponHolder(player.getUniqueId(), ids), 27,
                Component.text("铁匠工坊 · 选择锻造武器", NamedTextColor.GOLD));
        fillGlass(inv, Material.BLACK_STAINED_GLASS_PANE);

        for (int i = 0; i < Math.min(ids.size(), 16); i++) {
            ContentRegistry.WeaponSpec ws = registry.weapon(ids.get(i));
            WeaponArchetype arch = parseArchetype(ws.archetype());
            Material iconMat = arch != null ? arch.material : Material.IRON_SWORD;
            String color = switch (ws.tier()) {
                case 4 -> "§d";
                case 3 -> "§6";
                case 2 -> "§a";
                default -> "§f";
            };
            inv.setItem(i, icon(iconMat, color + "[T" + ws.tier() + "] " + ws.name(), List.of(
                    String.format(Locale.ROOT, "§7ATK %d | SP %d | HP %d | 暴击 %d%% | 移速 %d%%",
                            ws.atk(), ws.sp(), ws.hp(), ws.crit(), ws.spd()),
                    "§d特质: " + ws.traitName() + " §8| §7维修 " + ws.repairCoins() + " 灯币",
                    "§6铸造费用: §e" + ws.recipeCoins() + " 灯币 §7(持有 " + profile.coins() + ")",
                    "§e» 点击铸造（满包自动入待领邮箱）")));
        }
        inv.setItem(18, icon(Material.ARROW, "§7« 返回工坊主页", List.of()));
        inv.setItem(22, icon(Material.GOLD_INGOT, "§6当前灯币: " + profile.coins(), List.of("§7可通过日常委托、斗技场与回收获取")));
        inv.setItem(26, icon(Material.BARRIER, "§c关闭", List.of()));
        player.openInventory(inv);
    }

    public void openForgeArmorMenu(Player player) {
        HubStore.PlayerProfile profile = store.loadOrCreate(player.getUniqueId(), player.getName());
        List<String> ids = new ArrayList<>(registry.armors().keySet());
        Inventory inv = Bukkit.createInventory(new ForgeArmorHolder(player.getUniqueId(), ids), 27,
                Component.text("铁匠工坊 · 锻造整套护甲", NamedTextColor.AQUA));
        fillGlass(inv, Material.BLACK_STAINED_GLASS_PANE);

        for (int i = 0; i < Math.min(ids.size(), 12); i++) {
            ContentRegistry.ArmorSetSpec set = registry.armor(ids.get(i));
            Material iconMat = switch (set.tier()) {
                case 4 -> Material.NETHERITE_CHESTPLATE;
                case 3 -> Material.DIAMOND_CHESTPLATE;
                case 2 -> "gale".equals(set.family()) ? Material.LEATHER_CHESTPLATE : Material.GOLDEN_CHESTPLATE;
                default -> Material.IRON_CHESTPLATE;
            };
            String color = set.tier() >= 4 ? "§d" : (set.tier() == 3 ? "§6" : (set.tier() == 2 ? "§a" : "§f"));
            inv.setItem(i, icon(iconMat, color + "[T" + set.tier() + "] " + set.name() + " (全套4件)", List.of(
                    String.format(Locale.ROOT, "§7整套总计: HP+%d | ARM+%d | SP+%d | 暴击+%d%% | 移速+%d%%",
                            set.hp(), set.arm(), set.sp(), set.crit(), set.spd()),
                    "§a套装特质: " + set.traitName() + " §8(40/30/15/15 拆甲)",
                    "§6整套铸造费: §e" + set.recipeCoins() + " 灯币 §7(持有 " + profile.coins() + ")",
                    "§e» 点击铸造头胸腿靴全套四件")));
        }
        inv.setItem(18, icon(Material.ARROW, "§7« 返回工坊主页", List.of()));
        inv.setItem(22, icon(Material.GOLD_INGOT, "§6当前灯币: " + profile.coins(), List.of("§7满包件将自动转入待领邮箱")));
        inv.setItem(26, icon(Material.BARRIER, "§c关闭", List.of()));
        player.openInventory(inv);
    }

    public void openRuneMenu(Player player) {
        HubStore.PlayerProfile profile = store.loadOrCreate(player.getUniqueId(), player.getName());
        ItemStack held = player.getInventory().getItemInMainHand();
        ItemMeta heldMeta = !held.getType().isAir() ? held.getItemMeta() : null;
        String heldWeaponId = null;
        String currentRuneId = null;
        if (heldMeta != null) {
            PersistentDataContainer pdc = heldMeta.getPersistentDataContainer();
            if ("weapon".equals(pdc.get(WeaponArchetype.key(plugin, "item_kind"), PersistentDataType.STRING))) {
                heldWeaponId = pdc.get(WeaponArchetype.key(plugin, "item_id"), PersistentDataType.STRING);
                currentRuneId = pdc.get(WeaponArchetype.key(plugin, "rune_id"), PersistentDataType.STRING);
            }
        }

        Map<Integer, String> slotRunes = new LinkedHashMap<>();
        Inventory inv = Bukkit.createInventory(new RuneHolder(player.getUniqueId(), slotRunes), 27,
                Component.text("铁匠工坊 · 战术符文铭刻台", NamedTextColor.LIGHT_PURPLE));
        fillGlass(inv, Material.PURPLE_STAINED_GLASS_PANE);

        int slot = 10;
        for (ContentRegistry.RuneSpec rs : registry.runes().values()) {
            if (slot > 17) break;
            slotRunes.put(slot, rs.id());
            boolean equipped = rs.id().equals(currentRuneId);
            int cost = (heldWeaponId != null && currentRuneId != null) ? rs.reforgeCoins() : rs.recipeCoins();
            String actionLine = heldWeaponId != null
                    ? (equipped ? "§a✔ 当前武器已铭刻" : "§e» 点击铭刻至当前手持武器 (" + cost + " 灯币)")
                    : "§e» 未持云城武器：点击花费 " + rs.recipeCoins() + " 灯币购入符文石";
            inv.setItem(slot, icon(equipped ? Material.NETHER_STAR : Material.AMETHYST_SHARD,
                    (equipped ? "§a★ " : "§d") + rs.name(), List.of(
                            "§7效果: §f" + rs.summary(),
                            "§7当前灯币: §e" + profile.coins(),
                            actionLine)));
            slot++;
        }
        inv.setItem(18, icon(Material.ARROW, "§7« 返回工坊主页", List.of()));
        inv.setItem(22, icon(Material.BOOK, "§b当前武器状态", List.of(
                heldWeaponId != null ? "§f主手武器: §a" + heldWeaponId : "§7当前未主手持有云城武器",
                currentRuneId != null ? "§d已铭刻符文: " + currentRuneId : "§8尚未铭刻符文")));
        inv.setItem(26, icon(Material.BARRIER, "§c关闭", List.of()));
        player.openInventory(inv);
    }

    // ==================== Teahouse Suli & Real Consumables ====================

    public void openTeahouseMenu(Player player) {
        HubStore.PlayerProfile profile = store.loadOrCreate(player.getUniqueId(), player.getName());
        HubStore.CompanionRecord comp = store.getCompanion(player.getUniqueId());
        int bondLv = comp != null ? comp.bondLevel() : 1;
        int bondXp = comp != null ? comp.bondXp() : 0;

        Map<Integer, String> slotConsumables = new LinkedHashMap<>();
        Inventory inv = Bukkit.createInventory(new TeahouseHolder(player.getUniqueId(), slotConsumables), 27,
                Component.text("苏璃茶饮烘焙屋 · 茶点与炼金", NamedTextColor.GREEN));
        fillGlass(inv, Material.LIME_STAINED_GLASS_PANE);

        boolean isFtue = profile.ftueStep() < 5;
        inv.setItem(4, icon(Material.HONEY_BOTTLE, "§a✦ 现泡云雾红茶慰伴 (快捷直喂) ✦", List.of(
                isFtue ? "§a新手期免精力！直接冲泡并喂给「纱织」" : "§7消耗 15 点高产精力（当前 " + profile.dailyEnergy() + "/360）",
                "§d羁绊 +15 XP · 推进「云雾红茶慰伴」日常委托",
                "§e» 点击立即冲泡并弹伴侣气泡")));

        int slot = 10;
        for (ContentRegistry.ConsumableSpec cs : registry.consumables().values()) {
            if (slot > 17) break;
            slotConsumables.put(slot, cs.id());
            int price = consumableShopPrice(cs);
            int qty = "ammo_arcane_bolt".equals(cs.id()) ? 32 : 1;
            Material mat = parseMaterial(cs.bukkitMaterial(), Material.POTION);
            inv.setItem(slot, icon(mat, "§b" + cs.name() + (qty > 1 ? "" : " x1"), List.of(
                    "§7分类: " + ("tea_bakery".equals(cs.category()) ? "茶饮烘焙" : "炼金战备"),
                    "§f效果: §7" + cs.summary(),
                    "§6售价: §e" + price + " 灯币 §7(持有 " + profile.coins() + ")",
                    "§e» 点击购买至背包（手持右键即可饮用/喂伴）")));
            slot++;
        }

        inv.setItem(22, icon(Material.CAKE, "§d伴侣「纱织」羁绊 Lv." + bondLv, List.of(
                "§7好感 XP: §f" + bondXp + "  |  今日喂食: §a" + profile.dailyFeedCount() + "/3",
                "§7高产精力: §b" + profile.dailyEnergy() + "/360  |  灯币: §e" + profile.coins())));
        inv.setItem(24, icon(Material.RECOVERY_COMPASS, "§b主城快捷传送", List.of("§7一键直达 8 大功能区")));
        inv.setItem(26, icon(Material.BARRIER, "§c关闭", List.of("§7返回主城")));
        player.openInventory(inv);
    }

    @EventHandler(priority = EventPriority.HIGH)
    public void onConsumableUse(PlayerInteractEvent event) {
        if (event.getHand() != EquipmentSlot.HAND) return;
        Action action = event.getAction();
        if (action != Action.RIGHT_CLICK_AIR && action != Action.RIGHT_CLICK_BLOCK) return;
        ItemStack held = event.getItem();
        if (held == null || held.getType().isAir() || !held.hasItemMeta()) return;
        PersistentDataContainer pdc = held.getItemMeta().getPersistentDataContainer();
        String kind = pdc.get(WeaponArchetype.key(plugin, "item_kind"), PersistentDataType.STRING);
        String itemId = pdc.get(WeaponArchetype.key(plugin, "item_id"), PersistentDataType.STRING);
        if (itemId == null) return;
        boolean isConsumable = "consumable".equals(kind) || (kind == null && registry.consumable(itemId) != null);
        if (!isConsumable) return;
        ContentRegistry.ConsumableSpec spec = registry.consumable(itemId);
        if (spec == null) return;

        // Arcane bolt serves as crossbow ammo stockpile; do not consume on air click
        if ("ammo_arcane_bolt".equals(spec.id())) return;

        event.setCancelled(true);
        Player player = event.getPlayer();

        if (held.getAmount() > 1) {
            held.setAmount(held.getAmount() - 1);
        } else {
            player.getInventory().setItemInMainHand(null);
        }

        applyConsumableEffect(player, spec);
    }

    @EventHandler(priority = EventPriority.HIGH, ignoreCancelled = true)
    public void onConsumableVanillaConsume(PlayerItemConsumeEvent event) {
        ItemStack item = event.getItem();
        if (!item.hasItemMeta()) return;
        PersistentDataContainer pdc = item.getItemMeta().getPersistentDataContainer();
        String kind = pdc.get(WeaponArchetype.key(plugin, "item_kind"), PersistentDataType.STRING);
        String itemId = pdc.get(WeaponArchetype.key(plugin, "item_id"), PersistentDataType.STRING);
        if ("consumable".equals(kind) || (kind == null && itemId != null && registry.consumable(itemId) != null)) {
            event.setCancelled(true);
        }
    }

    private void applyConsumableEffect(Player player, ContentRegistry.ConsumableSpec spec) {
        var maxAttr = player.getAttribute(Attribute.MAX_HEALTH);
        double maxHp = maxAttr != null ? maxAttr.getValue() : 20.0;
        switch (spec.id()) {
            case "tea_cloud_black" -> {
                player.setFoodLevel(Math.min(20, player.getFoodLevel() + 4));
                player.setSaturation(Math.min(20f, player.getSaturation() + 4.0f));
                player.addPotionEffect(new PotionEffect(PotionEffectType.HASTE, 10 * 60 * 20, 0, true, false, false));
                player.playSound(player.getLocation(), Sound.ENTITY_GENERIC_DRINK, 0.85f, 1.25f);
            }
            case "pastry_starberry" -> {
                player.setFoodLevel(Math.min(20, player.getFoodLevel() + 6));
                player.setSaturation(Math.min(20f, player.getSaturation() + 6.0f));
                player.addPotionEffect(new PotionEffect(PotionEffectType.REGENERATION, 8 * 60 * 20, 0, true, false, false));
                player.playSound(player.getLocation(), Sound.ENTITY_GENERIC_EAT, 0.85f, 1.15f);
            }
            case "tea_moonlight_oolong" -> {
                player.setFoodLevel(Math.min(20, player.getFoodLevel() + 2));
                player.addPotionEffect(new PotionEffect(PotionEffectType.NIGHT_VISION, 12 * 60 * 20, 0, true, false, false));
                player.addPotionEffect(new PotionEffect(PotionEffectType.SPEED, 12 * 60 * 20, 0, true, false, false));
                player.playSound(player.getLocation(), Sound.ENTITY_GENERIC_DRINK, 0.85f, 1.35f);
            }
            case "stew_creek_fish" -> {
                player.setFoodLevel(20);
                player.setSaturation(14.0f);
                player.addPotionEffect(new PotionEffect(PotionEffectType.ABSORPTION, 15 * 60 * 20, 0, true, false, false));
                player.playSound(player.getLocation(), Sound.ENTITY_GENERIC_EAT, 0.85f, 1.0f);
            }
            case "cake_starlight_honey" -> {
                player.setFoodLevel(20);
                player.setSaturation(16.0f);
                player.addPotionEffect(new PotionEffect(PotionEffectType.STRENGTH, 15 * 60 * 20, 0, true, false, false));
                player.playSound(player.getLocation(), Sound.ENTITY_GENERIC_EAT, 0.85f, 1.25f);
            }
            case "potion_vital_dew" -> {
                player.setHealth(Math.min(maxHp, player.getHealth() + maxHp * 0.38));
                player.addPotionEffect(new PotionEffect(PotionEffectType.REGENERATION, 10 * 20, 1, true, false, false));
                player.playSound(player.getLocation(), Sound.ENTITY_GENERIC_DRINK, 0.9f, 1.4f);
            }
            case "potion_iron_bark" -> {
                player.addPotionEffect(new PotionEffect(PotionEffectType.RESISTANCE, 60 * 20, 0, true, false, false));
                player.addPotionEffect(new PotionEffect(PotionEffectType.ABSORPTION, 60 * 20, 1, true, false, false));
                player.playSound(player.getLocation(), Sound.ENTITY_SPLASH_POTION_BREAK, 0.8f, 1.2f);
            }
            default -> player.playSound(player.getLocation(), Sound.ENTITY_GENERIC_EAT, 0.8f, 1.1f);
        }

        player.getWorld().spawnParticle(Particle.HEART, player.getLocation().add(0, 1.4, 0), 6, 0.35, 0.3, 0.35, 0.02);

        String bondMsg = "";
        if (spec.bondGain() > 0) {
            HubStore.PlayerProfile profile = store.loadOrCreate(player.getUniqueId(), player.getName());
            HubStore.FeedBondResult feedRes = store.recordFeedBond(player.getUniqueId(), spec.bondGain());
            store.recordCommissionProgress(player.getUniqueId(), "m1_tea_bond", 1);
            if (profile.ftueStep() == 2 || profile.ftueStep() == 3) {
                store.setFtueStep(player.getUniqueId(), 4);
            }
            HubStore.CompanionRecord comp = store.getCompanion(player.getUniqueId());
            int bondLv = comp != null ? comp.bondLevel() : 1;
            if (feedRes == HubStore.FeedBondResult.SUCCESS) {
                bondMsg = " · 纱织羁绊 +" + spec.bondGain() + " XP (Lv." + bondLv + ")";
                hubWorld.spawnCompanionBubble(player, "§d[纱织] §f" + spec.name() + "真美味！能量满满！(Lv." + bondLv + ")");
            } else {
                bondMsg = " · 今日喂食上限已满，已仅生效个人增益";
            }
        }
        plugin.refreshPlayerFromStore(player);
        player.sendMessage(Component.text("✦ 享用「" + spec.name() + "」" + bondMsg, NamedTextColor.GREEN));
    }

    // ==================== East Arena 4-Guardian 1v1 Duel Loop ====================

    public void openArenaMenu(Player player) {
        HubStore.CompanionRecord comp = store.getCompanion(player.getUniqueId());
        int elo = comp != null ? comp.elo() : 1000;
        String strat = comp != null ? comp.strategy() : "GUARD_COUNTER";
        boolean activeDuel = duelsByPlayer.containsKey(player.getUniqueId());

        Inventory inv = Bukkit.createInventory(new ArenaHolder(player.getUniqueId()), 27,
                Component.text("东斗技场 · 4 守卫 1v1 擂台与试炼", NamedTextColor.RED));
        fillGlass(inv, Material.RED_STAINED_GLASS_PANE);

        for (int i = 0; i < GUARDIANS.size(); i++) {
            GuardianTemplate g = GUARDIANS.get(i);
            inv.setItem(10 + i, icon(g.icon(), "§c⚔ 挑战 " + g.displayName(), List.of(
                    "§7战术流派: §f" + g.strategy() + "  |  体力: §c" + (int) g.maxHp() + " HP",
                    "§7胜出奖励: §6+35 灯币 +5 星徽  §b+" + g.eloReward() + " Elo",
                    "§e提示: " + g.hint(),
                    "§a✦ 主城擂台绝不真实死亡（战败自动满血收刀）",
                    "§e» 点击在东斗技场中心召唤并开战")));
        }

        inv.setItem(15, icon(Material.DIAMOND_SWORD, "§6✦ 领取全套免费试挥 T3 武器与防具 ✦", List.of(
                "§7立即装配四系试挥武器 + 星辉圣盾铠 + 轻风羽符",
                "§e» 点击装配试炼装备")));
        inv.setItem(16, icon(Material.ARMOR_STAND, "§b✦ 刷新木桩与演武矿傀 ✦", List.of(
                "§7重刷 0/100 ARM 双木桩并在前方生成失控矿傀",
                activeDuel ? "§c注意: 当前有未结束 1v1 守卫" : "§7测试连击、盾反与 DPS 面板",
                "§e» 点击立即刷新试炼场")));

        inv.setItem(22, icon(Material.NETHER_STAR, "§d女仆「纱织」擂台 Elo " + elo, List.of(
                "§7当前共斗策略: §b" + strat,
                "§7每场胜负均记录至 arena_matches 供 MCP 复盘")));
        inv.setItem(24, icon(Material.RECOVERY_COMPASS, "§b主城快捷传送", List.of("§7一键直达 8 大功能区")));
        inv.setItem(26, icon(Material.BARRIER, "§c关闭", List.of("§7返回斗技场")));
        player.openInventory(inv);
    }

    private void startGuardianDuel(Player player, GuardianTemplate tpl) {
        cleanupPlayerDuel(player.getUniqueId());
        World world = player.getWorld();
        if (world.getDifficulty() == Difficulty.PEACEFUL) {
            world.setDifficulty(Difficulty.NORMAL);
        }
        HubConfig.BoundsSpec b = config.arenaBounds();
        double cx = (b.minX() + b.maxX()) * 0.5 + 0.5;
        double cz = (b.minZ() + b.maxZ()) * 0.5 + 0.5;
        Location spawnLoc = snapSurface(new Location(world, cx, 97.0, cz, 90f, 0f));

        // Put challenger nearby inside East Arena if far away
        if (player.getLocation().distanceSquared(spawnLoc) > 16.0 * 16.0) {
            Location playerSpot = snapSurface(new Location(world, b.minX() + 3.5, 97.0, cz, -90f, 0f));
            player.teleport(playerSpot);
        }

        var maxAttr = player.getAttribute(Attribute.MAX_HEALTH);
        if (maxAttr != null) {
            player.setHealth(maxAttr.getValue());
        }

        Class<? extends LivingEntity> entityClass = switch (tpl.id()) {
            case "iron_counter" -> WitherSkeleton.class;
            case "star_kite" -> Skeleton.class;
            default -> Zombie.class;
        };

        LivingEntity boss = world.spawn(spawnLoc, entityClass, mob -> {
            mob.customName(Component.text("§c[" + tpl.strategy() + "] " + tpl.displayName()));
            mob.setCustomNameVisible(true);
            mob.setPersistent(false);
            if (mob instanceof Zombie z) {
                z.setShouldBurnInDay(false);
                z.setAdult();
            } else if (mob instanceof AbstractSkeleton sk) {
                sk.setShouldBurnInDay(false);
            }
            if (mob instanceof Mob m) {
                m.setPersistenceRequired(false);
                m.setTarget(player);
            }
            var attr = mob.getAttribute(Attribute.MAX_HEALTH);
            if (attr != null) {
                attr.setBaseValue(tpl.maxHp());
                mob.setHealth(tpl.maxHp());
            }
            EntityEquipment eq = mob.getEquipment();
            if (eq != null) {
                eq.setHelmet(new ItemStack(Material.DIAMOND_HELMET));
                eq.setChestplate(new ItemStack(tpl.chestplate()));
                eq.setLeggings(new ItemStack(Material.IRON_LEGGINGS));
                eq.setBoots(new ItemStack(Material.IRON_BOOTS));
                eq.setItemInMainHand(new ItemStack(tpl.weapon()));
                if ("iron_counter".equals(tpl.id())) {
                    eq.setItemInOffHand(new ItemStack(Material.SHIELD));
                }
                eq.setHelmetDropChance(0f);
                eq.setChestplateDropChance(0f);
                eq.setLeggingsDropChance(0f);
                eq.setBootsDropChance(0f);
                eq.setItemInMainHandDropChance(0f);
                eq.setItemInOffHandDropChance(0f);
            }
            PersistentDataContainer pdc = mob.getPersistentDataContainer();
            pdc.set(keyDuelOwner, PersistentDataType.STRING, player.getUniqueId().toString());
            pdc.set(keyDuelGuardian, PersistentDataType.STRING, tpl.id());
        });

        ActiveDuel duel = new ActiveDuel(player.getUniqueId(), boss.getUniqueId(), tpl, System.currentTimeMillis());
        duel.expiryTask = Bukkit.getScheduler().runTaskLater(plugin, () -> {
            if (duelsByEntity.containsKey(boss.getUniqueId())) {
                cleanupPlayerDuel(player.getUniqueId());
                if (player.isOnline()) {
                    player.sendMessage(Component.text("✦ 东斗技场 1v1 切磋超时（90 秒），守卫傀儡已自动退场。", NamedTextColor.GRAY));
                }
            }
        }, 90L * 20L);
        duelsByPlayer.put(player.getUniqueId(), duel);
        duelsByEntity.put(boss.getUniqueId(), duel);

        world.spawnParticle(Particle.SOUL_FIRE_FLAME, spawnLoc.clone().add(0, 1.0, 0), 24, 0.6, 0.6, 0.6, 0.04);
        player.playSound(player.getLocation(), Sound.EVENT_RAID_HORN, 0.7f, 1.2f);
        player.showTitle(Title.title(
                Component.text("§c⚔ 1v1 守卫切磋开始", NamedTextColor.RED),
                Component.text("§f" + tpl.displayName() + " §7· 限时 90 秒", NamedTextColor.WHITE),
                Title.Times.times(java.time.Duration.ofMillis(100), java.time.Duration.ofMillis(1500), java.time.Duration.ofMillis(300))
        ));
        player.sendMessage(Component.text("✦ 挑战「" + tpl.displayName() + "」已就位！(" + tpl.hint() + ")", NamedTextColor.GOLD));
    }

    @EventHandler
    public void onDuelGuardianDeath(EntityDeathEvent event) {
        ActiveDuel duel = duelsByEntity.remove(event.getEntity().getUniqueId());
        if (duel == null) return;
        duelsByPlayer.remove(duel.owner, duel);
        if (duel.expiryTask != null) {
            duel.expiryTask.cancel();
        }
        event.getDrops().clear();
        event.setDroppedExp(0);

        long elapsedSec = Math.max(1L, (System.currentTimeMillis() - duel.startedAtMs) / 1000L);
        UUID guardianUuid = UUID.nameUUIDFromBytes(("guardian:" + duel.template.id()).getBytes(StandardCharsets.UTF_8));
        String replayJson = String.format(Locale.ROOT,
                "{\"guardian\":\"%s\",\"strategy\":\"%s\",\"durationSec\":%d,\"result\":\"WIN\"}",
                duel.template.id(), duel.template.strategy(), elapsedSec);

        HubStore.CompanionRecord updatedComp = store.applyArenaOutcome(duel.owner, duel.template.eloReward(), 10);
        store.grantCurrency(duel.owner, 35, 5, "arena_win:" + duel.template.id());
        store.recordArenaMatch(duel.owner, guardianUuid, "GUARDIAN_1V1", "ATTACKER", duel.template.eloReward(), replayJson);
        boolean commDone = store.recordCommissionProgress(duel.owner, "m1_arena_dummy", 60);

        Player owner = Bukkit.getPlayer(duel.owner);
        if (owner != null && owner.isOnline()) {
            plugin.refreshPlayerFromStore(owner);
            owner.playSound(owner.getLocation(), Sound.UI_TOAST_CHALLENGE_COMPLETE, 0.85f, 1.25f);
            int elo = updatedComp != null ? updatedComp.elo() : 1000;
            owner.showTitle(Title.title(
                    Component.text("§6✦ 擂台胜出！", NamedTextColor.GOLD),
                    Component.text(String.format(Locale.ROOT, "Elo +%d (%d)  |  +35 灯币 +5 星徽", duel.template.eloReward(), elo), NamedTextColor.AQUA),
                    Title.Times.times(java.time.Duration.ofMillis(100), java.time.Duration.ofMillis(1800), java.time.Duration.ofMillis(400))
            ));
            owner.sendMessage(Component.text(String.format(Locale.ROOT,
                    "✦ 击败「%s」（用时 %ds）！获 +35 灯币、+5 星徽、Elo +%d（当前 %d），战报已写入档案。",
                    duel.template.displayName(), elapsedSec, duel.template.eloReward(), elo), NamedTextColor.GOLD));
            if (commDone) {
                owner.sendMessage(Component.text("✦ 今日委托「每日试刀校验」已达成！前往东商铺找米娅或从罗盘提交领奖。", NamedTextColor.GREEN));
            }
        }
    }

    @EventHandler(priority = EventPriority.HIGHEST, ignoreCancelled = true)
    public void onDuelPlayerLethalDamage(EntityDamageEvent event) {
        if (!(event.getEntity() instanceof Player victim)) return;
        ActiveDuel duel = duelsByPlayer.get(victim.getUniqueId());
        if (duel == null) return;
        if ((victim.getHealth() - event.getFinalDamage()) > 0.5) return;

        event.setCancelled(true);
        var maxAttr = victim.getAttribute(Attribute.MAX_HEALTH);
        victim.setHealth(maxAttr != null ? maxAttr.getValue() : 20.0);
        victim.setFireTicks(0);

        long elapsedSec = Math.max(1L, (System.currentTimeMillis() - duel.startedAtMs) / 1000L);
        cleanupPlayerDuel(victim.getUniqueId());

        UUID guardianUuid = UUID.nameUUIDFromBytes(("guardian:" + duel.template.id()).getBytes(StandardCharsets.UTF_8));
        String replayJson = String.format(Locale.ROOT,
                "{\"guardian\":\"%s\",\"strategy\":\"%s\",\"durationSec\":%d,\"result\":\"SAFE_STOP\"}",
                duel.template.id(), duel.template.strategy(), elapsedSec);
        HubStore.CompanionRecord updatedComp = store.applyArenaOutcome(victim.getUniqueId(), -8, 4);
        store.recordArenaMatch(victim.getUniqueId(), guardianUuid, "GUARDIAN_1V1", "DEFENDER", -8, replayJson);
        plugin.refreshPlayerFromStore(victim);

        victim.playSound(victim.getLocation(), Sound.BLOCK_BEACON_DEACTIVATE, 0.8f, 1.1f);
        int elo = updatedComp != null ? updatedComp.elo() : 1000;
        victim.showTitle(Title.title(
                Component.text("§e✦ 安全收刀 · 切磋惜败", NamedTextColor.YELLOW),
                Component.text("无死亡损耗！Elo -8 (" + elo + ") · 羁绊 +4 XP", NamedTextColor.WHITE),
                Title.Times.times(java.time.Duration.ofMillis(100), java.time.Duration.ofMillis(1800), java.time.Duration.ofMillis(400))
        ));
        victim.sendMessage(Component.text("✦ 擂台安全保护已触发！战败不掉装不掉级，可通过 MCP 复盘调整战术后再战。", NamedTextColor.YELLOW));
    }

    @EventHandler
    public void onPlayerQuit(PlayerQuitEvent event) {
        cleanupPlayerDuel(event.getPlayer().getUniqueId());
    }

    public synchronized void cleanupPlayerDuel(UUID playerUuid) {
        ActiveDuel duel = duelsByPlayer.remove(playerUuid);
        if (duel == null) return;
        duelsByEntity.remove(duel.entityId);
        if (duel.expiryTask != null) {
            duel.expiryTask.cancel();
        }
        Entity mob = Bukkit.getEntity(duel.entityId);
        if (mob != null && mob.isValid()) {
            mob.remove();
        }
    }

    public synchronized void cleanupAll() {
        for (UUID owner : new ArrayList<>(duelsByPlayer.keySet())) {
            cleanupPlayerDuel(owner);
        }
    }

    // ==================== Hub 8-Zone Quick Warp Menu ====================

    public void openWarpMenu(Player player) {
        Inventory inv = Bukkit.createInventory(new WarpHolder(player.getUniqueId()), 27,
                Component.text("栖灯云城 · 主城快捷传送", NamedTextColor.AQUA));
        fillGlass(inv, Material.CYAN_STAINED_GLASS_PANE);

        inv.setItem(10, icon(Material.BEACON, "§b中心星泉广场", List.of("§7回到云城中轴与喷泉集散点", "§e» 点击立即传送")));
        inv.setItem(11, icon(Material.LANTERN, "§6南引桥 · 林汐 (新手接引)", List.of("§7对话领取伙伴「纱织」与引导线索", "§e» 点击传送到林汐面前")));
        inv.setItem(12, icon(Material.ANVIL, "§6西商铺 · 巴顿 (铁匠工坊)", List.of("§7锻造 16 武器/12 护甲 · 强化 · 维修 · 符文", "§e» 点击传送到巴顿面前")));
        inv.setItem(13, icon(Material.HONEY_BOTTLE, "§a西商铺 · 苏璃 (茶饮烘焙)", List.of("§7泡茶喂伴侣 · 购买 8 种增益茶点药剂", "§e» 点击传送到苏璃面前")));
        inv.setItem(14, icon(Material.BOOK, "§e东商铺 · 米娅 (冒险者公会)", List.of("§7每日 3 选 2 委托板领奖与新人赏金", "§e» 点击传送到米娅面前")));
        inv.setItem(15, icon(Material.IRON_SWORD, "§c东斗技场 · 艾伦 (擂台/木桩)", List.of("§74 守卫 1v1 擂台挑战 · ARM0/100 测伤木桩", "§e» 点击传送到东斗技场")));
        inv.setItem(16, icon(Material.NETHER_STAR, "§b西南观瀑亭 · 观星祈愿台", List.of("§7切换 30 分钟星矿/溪风/轻羽/锋芒赐福", "§e» 点击传送到观瀑亭")));
        inv.setItem(21, icon(Material.AMETHYST_CLUSTER, "§d西北星环圣塔入口", List.of("§7星塔外环观景台（P3 肉鸽爬塔副本入口）", "§e» 点击传送到圣塔桥台")));
        inv.setItem(22, icon(Material.COMPASS, "§f返回星光罗盘界面", List.of("§e» 点击打开云城罗盘")));
        inv.setItem(26, icon(Material.BARRIER, "§c关闭", List.of()));
        player.openInventory(inv);
    }

    private void warpToLandmark(Player player, String landmarkId, String displayName) {
        World hub = config.resolveHubWorld();
        if (hub == null) return;
        HubConfig.LandmarkSpec spec = config.landmarks().get(landmarkId);
        Location dst;
        if (spec == null) {
            dst = hubWorld.getPlazaSpawn(hub);
        } else {
            Location npcLoc = spec.point().toLocation(hub);
            double rad = Math.toRadians(npcLoc.getYaw());
            double frontX = -Math.sin(rad) * 2.0;
            double frontZ = Math.cos(rad) * 2.0;
            Location candidate = snapSurface(npcLoc.clone().add(frontX, 0.0, frontZ));
            candidate.setYaw((npcLoc.getYaw() + 180f) % 360f);
            candidate.setPitch(0f);
            dst = candidate;
        }
        player.setFallDistance(0f);
        player.teleport(dst);
        player.playSound(dst, Sound.ENTITY_ENDERMAN_TELEPORT, 0.65f, 1.35f);
        hub.spawnParticle(Particle.END_ROD, dst.clone().add(0, 1.0, 0), 16, 0.4, 0.5, 0.4, 0.03);
        player.sendMessage(Component.text("✦ 已传送至「" + displayName + "」。", NamedTextColor.AQUA));
    }

    // ==================== Inventory Click Routing ====================

    @EventHandler
    public void onGameplayMenuClick(InventoryClickEvent event) {
        InventoryHolder holder = event.getView().getTopInventory().getHolder();
        boolean ours = holder instanceof BlacksmithHolder
                || holder instanceof ForgeWeaponHolder
                || holder instanceof ForgeArmorHolder
                || holder instanceof RuneHolder
                || holder instanceof TeahouseHolder
                || holder instanceof ArenaHolder
                || holder instanceof WarpHolder;
        if (!ours) return;

        event.setCancelled(true);
        if (!(event.getWhoClicked() instanceof Player player)) return;
        int slot = event.getRawSlot();
        if (slot < 0 || slot >= event.getView().getTopInventory().getSize()) return;

        Bukkit.getScheduler().runTask(plugin, () -> {
            if (holder instanceof BlacksmithHolder) {
                switch (slot) {
                    case 10 -> { playClick(player); openForgeWeaponMenu(player); }
                    case 11 -> { playClick(player); openForgeArmorMenu(player); }
                    case 12 -> { playClick(player); openRuneMenu(player); }
                    case 14 -> {
                        EquipmentEngine.enhanceHeldEquipment(plugin, store, registry, player);
                        plugin.refreshPlayerFromStore(player);
                        openBlacksmithMenu(player);
                    }
                    case 15 -> {
                        EquipmentEngine.repairAllEquipped(plugin, store, registry, player);
                        plugin.refreshPlayerFromStore(player);
                        openBlacksmithMenu(player);
                    }
                    case 16 -> {
                        SafeDeliveryService.RecycleQuoteSummary q = safeDelivery.getActiveRecycleQuote(player.getUniqueId());
                        if (q != null) {
                            safeDelivery.confirmRecycleQuote(player, q.quoteId());
                        } else {
                            safeDelivery.createRecycleQuote(player);
                        }
                        plugin.refreshPlayerFromStore(player);
                        openBlacksmithMenu(player);
                    }
                    case 24 -> { playClick(player); openWarpMenu(player); }
                    case 26 -> player.closeInventory();
                    default -> {}
                }
                return;
            }

            if (holder instanceof ForgeWeaponHolder fw) {
                if (slot == 18) { playClick(player); openBlacksmithMenu(player); return; }
                if (slot == 26) { player.closeInventory(); return; }
                if (slot >= 0 && slot < fw.weaponIds().size()) {
                    craftWeapon(player, fw.weaponIds().get(slot));
                    openForgeWeaponMenu(player);
                }
                return;
            }

            if (holder instanceof ForgeArmorHolder fa) {
                if (slot == 18) { playClick(player); openBlacksmithMenu(player); return; }
                if (slot == 26) { player.closeInventory(); return; }
                if (slot >= 0 && slot < fa.armorIds().size()) {
                    craftArmorSet(player, fa.armorIds().get(slot));
                    openForgeArmorMenu(player);
                }
                return;
            }

            if (holder instanceof RuneHolder rh) {
                if (slot == 18) { playClick(player); openBlacksmithMenu(player); return; }
                if (slot == 26) { player.closeInventory(); return; }
                String runeId = rh.slotRunes().get(slot);
                if (runeId != null) {
                    applyOrBuyRune(player, runeId);
                    openRuneMenu(player);
                }
                return;
            }

            if (holder instanceof TeahouseHolder th) {
                if (slot == 4) {
                    hubWorld.handleSuliTea(player);
                    openTeahouseMenu(player);
                    return;
                }
                if (slot == 24) { playClick(player); openWarpMenu(player); return; }
                if (slot == 26) { player.closeInventory(); return; }
                String consId = th.slotConsumables().get(slot);
                if (consId != null) {
                    buyConsumable(player, consId);
                    openTeahouseMenu(player);
                }
                return;
            }

            if (holder instanceof ArenaHolder) {
                switch (slot) {
                    case 10, 11, 12, 13 -> {
                        GuardianTemplate tpl = GUARDIANS.get(slot - 10);
                        player.closeInventory();
                        startGuardianDuel(player, tpl);
                    }
                    case 15 -> {
                        WeaponArchetype.equipShowcaseKit(plugin, player);
                        hubWorld.ensureCloudCompass(player);
                        plugin.setLiveMode(player, true);
                        plugin.refreshPlayerFromStore(player);
                        player.playSound(player.getLocation(), Sound.ITEM_ARMOR_EQUIP_DIAMOND, 0.8f, 1.25f);
                        player.sendMessage(Component.text("✦ 已装配全套四系 T3 免费试挥武器与星辉圣盾铠！", NamedTextColor.GOLD));
                        player.closeInventory();
                    }
                    case 16 -> {
                        combatEngine.spawnArenaDummies(
                                player.getWorld(),
                                config.dummyArm0().toLocation(player.getWorld()),
                                config.dummyArm100().toLocation(player.getWorld())
                        );
                        combatEngine.spawnArenaSparringMob(player);
                        player.playSound(player.getLocation(), Sound.BLOCK_ANVIL_USE, 0.7f, 1.3f);
                        player.closeInventory();
                    }
                    case 24 -> { playClick(player); openWarpMenu(player); }
                    case 26 -> player.closeInventory();
                    default -> {}
                }
                return;
            }

            if (holder instanceof WarpHolder) {
                switch (slot) {
                    case 10 -> {
                        player.closeInventory();
                        Location plaza = hubWorld.getPlazaSpawn(config.resolveHubWorld());
                        player.setFallDistance(0f);
                        player.teleport(plaza);
                        player.playSound(plaza, Sound.ENTITY_ENDERMAN_TELEPORT, 0.65f, 1.35f);
                        player.sendMessage(Component.text("✦ 已传送至「中心星泉广场」。", NamedTextColor.AQUA));
                    }
                    case 11 -> { player.closeInventory(); warpToLandmark(player, "npc_linxi", "南引桥 · 林汐"); }
                    case 12 -> { player.closeInventory(); warpToLandmark(player, "npc_barton", "西商铺 · 巴顿工坊"); }
                    case 13 -> { player.closeInventory(); warpToLandmark(player, "npc_suli", "西商铺 · 苏璃茶馆"); }
                    case 14 -> { player.closeInventory(); warpToLandmark(player, "npc_mia", "东商铺 · 米娅公会"); }
                    case 15 -> { player.closeInventory(); warpToLandmark(player, "npc_allen", "东斗技场 · 艾伦"); }
                    case 16 -> { player.closeInventory(); warpToLandmark(player, "stargaze_altar", "西南观瀑亭 · 观星台"); }
                    case 21 -> { player.closeInventory(); warpToLandmark(player, "nw_spire_seal", "西北星环圣塔入口"); }
                    case 22 -> plugin.openCompassMenu(player);
                    case 26 -> player.closeInventory();
                    default -> {}
                }
            }
        });
    }

    // ==================== Crafting & Purchasing Helpers ====================

    private void craftWeapon(Player player, String weaponId) {
        ContentRegistry.WeaponSpec ws = registry.weapon(weaponId);
        if (ws == null) return;
        HubStore.CurrencyTxStatus tx = store.applyCurrencyDeltaAtomic(
                player.getUniqueId(), -ws.recipeCoins(), 0, "forge_weapon:" + weaponId, null);
        if (tx != HubStore.CurrencyTxStatus.SUCCESS) {
            player.playSound(player.getLocation(), Sound.BLOCK_NOTE_BLOCK_BASS, 0.6f, 0.8f);
            player.sendMessage(Component.text("§c灯币不足！锻造「" + ws.name() + "」需要 " + ws.recipeCoins() + " 灯币。", NamedTextColor.RED));
            return;
        }
        ItemStack crafted = EquipmentEngine.mintWeapon(plugin, registry, weaponId, 0, 0, 100);
        int inboxOverflow = safeDelivery.giveOrInbox(player, crafted, "forge_weapon", "[T" + ws.tier() + "] " + ws.name());
        store.addProfessionExp(player.getUniqueId(), "smithing_alchemy", ws.tier() * 15);
        plugin.refreshPlayerFromStore(player);
        player.playSound(player.getLocation(), Sound.BLOCK_ANVIL_USE, 0.85f, 1.2f);
        player.sendMessage(Component.text(String.format(Locale.ROOT,
                "✦ 锻造完成「%s」！消耗 %d 灯币%s。",
                ws.name(), ws.recipeCoins(), inboxOverflow > 0 ? "（已自动转入待领邮箱）" : ""), NamedTextColor.GOLD));
    }

    private void craftArmorSet(Player player, String setId) {
        ContentRegistry.ArmorSetSpec set = registry.armor(setId);
        if (set == null) return;
        HubStore.CurrencyTxStatus tx = store.applyCurrencyDeltaAtomic(
                player.getUniqueId(), -set.recipeCoins(), 0, "forge_armor:" + setId, null);
        if (tx != HubStore.CurrencyTxStatus.SUCCESS) {
            player.playSound(player.getLocation(), Sound.BLOCK_NOTE_BLOCK_BASS, 0.6f, 0.8f);
            player.sendMessage(Component.text("§c灯币不足！锻造「" + set.name() + "」整套需要 " + set.recipeCoins() + " 灯币。", NamedTextColor.RED));
            return;
        }
        int overflowTotal = 0;
        for (EquipmentEngine.ArmorSlot slot : EquipmentEngine.ArmorSlot.values()) {
            ItemStack piece = EquipmentEngine.mintArmorPiece(plugin, registry, setId, slot, 0, 0, 100);
            overflowTotal += safeDelivery.giveOrInbox(player, piece, "forge_armor", set.name() + "·" + slot.cnLabel);
        }
        store.addProfessionExp(player.getUniqueId(), "smithing_alchemy", set.tier() * 18);
        plugin.refreshPlayerFromStore(player);
        player.playSound(player.getLocation(), Sound.BLOCK_ANVIL_USE, 0.85f, 1.15f);
        player.sendMessage(Component.text(String.format(Locale.ROOT,
                "✦ 锻造完成全套 4 件「%s」！消耗 %d 灯币%s。",
                set.name(), set.recipeCoins(), overflowTotal > 0 ? "（溢出件已入待领邮箱）" : ""), NamedTextColor.AQUA));
    }

    private void applyOrBuyRune(Player player, String runeId) {
        ItemStack held = player.getInventory().getItemInMainHand();
        ItemMeta meta = !held.getType().isAir() ? held.getItemMeta() : null;
        if (meta != null && "weapon".equals(meta.getPersistentDataContainer()
                .get(WeaponArchetype.key(plugin, "item_kind"), PersistentDataType.STRING))) {
            if (EquipmentEngine.socketRuneOnHeldWeapon(plugin, store, registry, player, runeId)) {
                store.addProfessionExp(player.getUniqueId(), "enchanting_runes", 14);
            }
            plugin.refreshPlayerFromStore(player);
            return;
        }
        ContentRegistry.RuneSpec rs = registry.rune(runeId);
        if (rs == null) return;
        HubStore.CurrencyTxStatus tx = store.applyCurrencyDeltaAtomic(
                player.getUniqueId(), -rs.recipeCoins(), 0, "buy_rune:" + runeId, null);
        if (tx != HubStore.CurrencyTxStatus.SUCCESS) {
            player.playSound(player.getLocation(), Sound.BLOCK_NOTE_BLOCK_BASS, 0.6f, 0.8f);
            player.sendMessage(Component.text("§c灯币不足！购买「" + rs.name() + "」需要 " + rs.recipeCoins() + " 灯币。", NamedTextColor.RED));
            return;
        }
        safeDelivery.giveOrInbox(player, EquipmentEngine.mintRune(plugin, registry, runeId), "rune_shop", rs.name());
        plugin.refreshPlayerFromStore(player);
        player.playSound(player.getLocation(), Sound.BLOCK_AMETHYST_BLOCK_RESONATE, 0.75f, 1.4f);
        player.sendMessage(Component.text("✦ 已购入独立符文石「" + rs.name() + "」（消耗 " + rs.recipeCoins() + " 灯币）。", NamedTextColor.LIGHT_PURPLE));
    }

    private void buyConsumable(Player player, String consId) {
        ContentRegistry.ConsumableSpec cs = registry.consumable(consId);
        if (cs == null) return;
        int price = consumableShopPrice(cs);
        HubStore.CurrencyTxStatus tx = store.applyCurrencyDeltaAtomic(
                player.getUniqueId(), -price, 0, "teahouse:" + consId, null);
        if (tx != HubStore.CurrencyTxStatus.SUCCESS) {
            player.playSound(player.getLocation(), Sound.BLOCK_NOTE_BLOCK_BASS, 0.6f, 0.8f);
            player.sendMessage(Component.text("§c灯币不足！购买「" + cs.name() + "」需要 " + price + " 灯币。", NamedTextColor.RED));
            return;
        }
        int qty = "ammo_arcane_bolt".equals(cs.id()) ? 32 : 1;
        ItemStack item = EquipmentEngine.mintConsumable(plugin, registry, consId, qty);
        int overflow = safeDelivery.giveOrInbox(player, item, "teahouse", cs.name());
        store.addProfessionExp(player.getUniqueId(), "tea_bakery", 10);
        plugin.refreshPlayerFromStore(player);
        player.playSound(player.getLocation(), Sound.ENTITY_EXPERIENCE_ORB_PICKUP, 0.7f, 1.3f);
        player.sendMessage(Component.text(String.format(Locale.ROOT,
                "✦ 已购入「%s」x%d（消耗 %d 灯币，右键即可饮用/喂伴）%s。",
                cs.name(), qty, price, overflow > 0 ? " [溢出入邮箱]" : ""), NamedTextColor.GREEN));
    }

    // ==================== Utilities ====================

    private static int consumableShopPrice(ContentRegistry.ConsumableSpec cs) {
        if (cs.recipeCoins() > 0) return cs.recipeCoins();
        return Math.max(12, cs.bondGain());
    }

    private HubStore.ProfessionRecord findProfession(UUID uuid, String profId) {
        for (HubStore.ProfessionRecord pr : store.getProfessions(uuid)) {
            if (profId.equalsIgnoreCase(pr.professionId())) return pr;
        }
        return null;
    }

    private int pdcGetInt(PersistentDataContainer pdc, String key, int defVal) {
        Integer v = pdc.get(WeaponArchetype.key(plugin, key), PersistentDataType.INTEGER);
        return v != null ? v : defVal;
    }

    private static WeaponArchetype parseArchetype(String s) {
        try {
            return WeaponArchetype.valueOf(s);
        } catch (Exception ignored) {
            return null;
        }
    }

    private static Material parseMaterial(String name, Material fallback) {
        if (name == null) return fallback;
        Material m = Material.matchMaterial(name.toUpperCase(Locale.ROOT));
        return m != null ? m : fallback;
    }

    private static Location snapSurface(Location base) {
        World w = base.getWorld();
        if (w == null) return base.clone();
        int bx = base.getBlockX();
        int bz = base.getBlockZ();
        int cy = base.getBlockY();
        for (int dy = 3; dy >= -3; dy--) {
            int y = cy + dy;
            Block below = w.getBlockAt(bx, y - 1, bz);
            Block feet = w.getBlockAt(bx, y, bz);
            Block head = w.getBlockAt(bx, y + 1, bz);
            if (!below.isPassable() && feet.isPassable() && head.isPassable()) {
                return new Location(w, base.getX(), y, base.getZ(), base.getYaw(), base.getPitch());
            }
        }
        return base.clone();
    }

    private static void playClick(Player player) {
        player.playSound(player.getLocation(), Sound.UI_BUTTON_CLICK, 0.7f, 1.3f);
    }

    private static void fillGlass(Inventory inv, Material mat) {
        ItemStack pane = icon(mat, " ", List.of());
        for (int i = 0; i < inv.getSize(); i++) {
            inv.setItem(i, pane);
        }
    }

    private static ItemStack icon(Material mat, String name, List<String> loreLines) {
        ItemStack is = new ItemStack(mat);
        ItemMeta meta = is.getItemMeta();
        if (meta != null) {
            meta.displayName(Component.text(name).decoration(TextDecoration.ITALIC, false));
            List<Component> lore = new ArrayList<>();
            for (String ln : loreLines) {
                lore.add(Component.text(ln).decoration(TextDecoration.ITALIC, false));
            }
            meta.lore(lore);
            is.setItemMeta(meta);
            // Keep the icon's title and lore visible while suppressing vanilla item details.
            is.setData(DataComponentTypes.TOOLTIP_DISPLAY, TooltipDisplay.tooltipDisplay()
                    .addHiddenComponents(DataComponentTypes.ATTRIBUTE_MODIFIERS, DataComponentTypes.ENCHANTMENTS,
                            DataComponentTypes.POTION_CONTENTS, DataComponentTypes.CHARGED_PROJECTILES,
                            DataComponentTypes.FOOD));
        }
        return is;
    }
}
