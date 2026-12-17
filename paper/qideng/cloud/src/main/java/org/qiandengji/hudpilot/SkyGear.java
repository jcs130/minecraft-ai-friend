package org.qiandengji.hudpilot;

import city.qideng.session.Session;
import com.destroystokyo.paper.event.player.PlayerPostRespawnEvent;
import io.papermc.paper.datacomponent.DataComponentTypes;
import io.papermc.paper.datacomponent.item.AttackRange;
import io.papermc.paper.datacomponent.item.BlocksAttacks;
import io.papermc.paper.datacomponent.item.Consumable;
import io.papermc.paper.datacomponent.item.Equippable;
import io.papermc.paper.datacomponent.item.KineticWeapon;
import io.papermc.paper.datacomponent.item.PiercingWeapon;
import io.papermc.paper.datacomponent.item.SwingAnimation;
import io.papermc.paper.datacomponent.item.TooltipDisplay;
import io.papermc.paper.datacomponent.item.UseCooldown;
import io.papermc.paper.datacomponent.item.consumable.ItemUseAnimation;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;
import java.util.function.Consumer;
import net.kyori.adventure.key.Key;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.format.NamedTextColor;
import org.bukkit.Bukkit;
import org.bukkit.Color;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.NamespacedKey;
import org.bukkit.Particle;
import org.bukkit.Sound;
import org.bukkit.World;
import org.bukkit.attribute.Attribute;
import org.bukkit.attribute.AttributeModifier;
import org.bukkit.entity.Player;
import org.bukkit.event.Event;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.block.Action;
import org.bukkit.event.entity.EntityPickupItemEvent;
import org.bukkit.event.entity.PlayerDeathEvent;
import org.bukkit.event.inventory.InventoryClickEvent;
import org.bukkit.event.inventory.InventoryDragEvent;
import org.bukkit.event.inventory.InventoryOpenEvent;
import org.bukkit.event.inventory.InventoryType;
import org.bukkit.event.player.PlayerChangedWorldEvent;
import org.bukkit.event.player.PlayerCommandPreprocessEvent;
import org.bukkit.event.player.PlayerDropItemEvent;
import org.bukkit.event.player.PlayerInteractEvent;
import org.bukkit.event.player.PlayerItemConsumeEvent;
import org.bukkit.event.player.PlayerJoinEvent;
import org.bukkit.event.player.PlayerQuitEvent;
import org.bukkit.event.player.PlayerSwapHandItemsEvent;
import org.bukkit.event.player.PlayerTeleportEvent;
import org.bukkit.inventory.EquipmentSlot;
import org.bukkit.inventory.EquipmentSlotGroup;
import org.bukkit.inventory.ItemFlag;
import org.bukkit.inventory.ItemStack;
import org.bukkit.inventory.PlayerInventory;
import org.bukkit.inventory.meta.LeatherArmorMeta;
import org.bukkit.inventory.meta.PotionMeta;
import org.bukkit.metadata.FixedMetadataValue;
import org.bukkit.persistence.PersistentDataType;
import org.bukkit.scheduler.BukkitTask;
import org.bukkit.util.Vector;

/**
 * Crash-safe temporary loadout manager for SkyCourt 2.0, Northwest Spire native gliding,
 * and Suli Teahouse tasting cups. Never alters or leaks survival inventory items.
 */
final class SkyGear implements Listener {
    static final NamespacedKey TEMP_ITEM = new NamespacedKey("qideng", "sky_temp_item");
    static final NamespacedKey TEMP_ROLE = new NamespacedKey("qideng", "sky_temp_role");
    private static final NamespacedKey SAVED_INV = new NamespacedKey("qideng", "sky_saved_inv");
    private static final NamespacedKey SAVED_SLOT = new NamespacedKey("qideng", "sky_saved_slot");
    private static final NamespacedKey CAMERA_MOD = new NamespacedKey("qideng", "arena_camera");
    private static final NamespacedKey SPEED_MOD = new NamespacedKey("qideng", "arena_speed");
    private static final NamespacedKey WEAPON_AS_MOD = new NamespacedKey("qideng", "arena_weapon_as");

    static final Key CD_GREATSWORD = Key.key("qideng:skill_greatsword");
    static final Key CD_SPEAR = Key.key("qideng:skill_spear");
    static final Key CD_STAFF = Key.key("qideng:skill_staff");
    static final Key CD_CROSSBOW = Key.key("qideng:skill_crossbow");
    static final Key CD_DODGE = Key.key("qideng:dodge");
    static final Key CD_GLIDE_BOOST = Key.key("qideng:glide_boost");
    static final Key CD_POTION = Key.key("qideng:arena_potion");

    static final String TEMP_LOADOUT_META = "qideng:sky-temp-loadout";
    private static final long TEA_TIMEOUT_MS = 45_000L;
    private static final TooltipDisplay HIDE_ATTRS_AND_UNBREAKABLE = TooltipDisplay.tooltipDisplay()
        .addHiddenComponents(DataComponentTypes.ATTRIBUTE_MODIFIERS, DataComponentTypes.UNBREAKABLE)
        .build();
    private static final TooltipDisplay HIDE_POTION_TOOLTIP = TooltipDisplay.tooltipDisplay()
        .addHiddenComponents(DataComponentTypes.ATTRIBUTE_MODIFIERS, DataComponentTypes.UNBREAKABLE,
            DataComponentTypes.POTION_CONTENTS)
        .build();

    private record Saved(String mode, ItemStack[] contents, int heldSlot, long startedMs, Location anchor, long featherExpiresAtMs) {}

    private final SkyCity plugin;
    private final World sky;
    private final HubStore store;
    private final ContentRegistry catalog;
    private final Map<UUID, Saved> active = new HashMap<>();
    private final BukkitTask monitor;
    private SkyCourt court;
    private SkyDuel duel;

    SkyGear(SkyCity plugin, World sky, HubStore store, ContentRegistry catalog) {
        this.plugin = plugin;
        this.sky = sky;
        this.store = store;
        this.catalog = catalog;
        this.monitor = Bukkit.getScheduler().runTaskTimer(plugin, this::tickMonitor, 10L, 10L);
    }

    void bindCourt(SkyCourt court) {
        this.court = court;
    }

    void bindDuel(SkyDuel duel) {
        this.duel = duel;
    }

    static boolean isTempItem(ItemStack stack) {
        return stack != null && !stack.isEmpty()
            && stack.getPersistentDataContainer().has(TEMP_ITEM, PersistentDataType.BYTE);
    }

    static String tempRole(ItemStack stack) {
        if (stack == null || stack.isEmpty()) return "";
        return stack.getPersistentDataContainer().getOrDefault(TEMP_ROLE, PersistentDataType.STRING, "");
    }

    static Key cooldownKey(String archetype) {
        return switch (archetype) {
            case "SPEAR" -> CD_SPEAR;
            case "STAFF" -> CD_STAFF;
            case "CROSSBOW" -> CD_CROSSBOW;
            default -> CD_GREATSWORD;
        };
    }

    static ItemStack tagTemp(ItemStack item, String role) {
        item.editMeta(meta -> {
            var pdc = meta.getPersistentDataContainer();
            pdc.set(TEMP_ITEM, PersistentDataType.BYTE, (byte) 1);
            pdc.set(TEMP_ROLE, PersistentDataType.STRING, role);
            meta.addItemFlags(ItemFlag.HIDE_ATTRIBUTES);
        });
        item.setData(DataComponentTypes.UNBREAKABLE);
        return item;
    }

    boolean inMode(Player p, String mode) {
        var saved = active.get(p.getUniqueId());
        return saved != null && saved.mode().equals(mode);
    }

    boolean hasActiveSession(Player p) {
        return active.containsKey(p.getUniqueId());
    }

    private boolean enterSession(Player p, String mode, Location anchor, long featherExpiresAtMs, Consumer<PlayerInventory> equipper) {
        if (!p.getItemOnCursor().isEmpty()) {
            p.sendMessage("请先放下鼠标上的物品再切换体验装。");
            return false;
        }
        var view = p.getOpenInventory();
        var topHolder = view.getTopInventory().getHolder();
        if (view.getType() != InventoryType.CRAFTING) {
            if (topHolder instanceof SkyMenus.Page || topHolder instanceof SkyCourt.Menu) {
                p.closeInventory();
            } else {
                p.sendMessage("请先关闭当前容器后再切换体验装。");
                return false;
            }
        }
        UUID id = p.getUniqueId();
        if (active.containsKey(id) || p.getPersistentDataContainer().has(SAVED_INV, PersistentDataType.BYTE_ARRAY)) {
            exitSession(p);
        }
        ItemStack[] raw = p.getInventory().getContents();
        ItemStack[] snapshot = new ItemStack[raw.length];
        for (int i = 0; i < raw.length; i++) {
            ItemStack item = raw[i];
            snapshot[i] = (item == null || item.isEmpty() || isTempItem(item)) ? null : item.clone();
        }
        int heldSlot = p.getInventory().getHeldItemSlot();
        var pdc = p.getPersistentDataContainer();
        pdc.set(SAVED_INV, PersistentDataType.BYTE_ARRAY, ItemStack.serializeItemsAsBytes(snapshot));
        pdc.set(SAVED_SLOT, PersistentDataType.INTEGER, heldSlot);
        active.put(id, new Saved(mode, snapshot, heldSlot, System.currentTimeMillis(), anchor.clone(), featherExpiresAtMs));
        p.setMetadata(TEMP_LOADOUT_META, new FixedMetadataValue(plugin, Boolean.TRUE));
        p.getInventory().clear();
        equipper.accept(p.getInventory());
        p.getInventory().setHeldItemSlot(0);
        p.updateInventory();
        return true;
    }

    void exitSession(Player p) {
        UUID id = p.getUniqueId();
        Saved saved = active.remove(id);
        p.removeMetadata(TEMP_LOADOUT_META, plugin);
        clearArenaCamera(p);
        clearArenaSpeed(p);
        clearCombatCooldowns(p);
        if (p.isGliding()) {
            p.setGliding(false);
        }
        if (p.isDead()) {
            stripStrayTempItems(p);
            return;
        }
        var pdc = p.getPersistentDataContainer();
        ItemStack[] restored = null;
        int restoreSlot = 0;
        if (saved != null) {
            pdc.remove(SAVED_INV);
            pdc.remove(SAVED_SLOT);
            restored = Arrays.stream(saved.contents())
                .map(s -> s == null ? null : s.clone())
                .toArray(ItemStack[]::new);
            restoreSlot = saved.heldSlot();
        } else {
            byte[] serialized = pdc.get(SAVED_INV, PersistentDataType.BYTE_ARRAY);
            Integer storedSlot = pdc.get(SAVED_SLOT, PersistentDataType.INTEGER);
            pdc.remove(SAVED_INV);
            pdc.remove(SAVED_SLOT);
            if (serialized != null) {
                ItemStack[] raw = ItemStack.deserializeItemsFromBytes(serialized);
                ItemStack[] current = p.getInventory().getContents();
                restored = new ItemStack[current.length];
                System.arraycopy(raw, 0, restored, 0, Math.min(raw.length, restored.length));
                restoreSlot = storedSlot != null ? storedSlot : 0;
            }
        }
        if (restored != null) {
            List<ItemStack> extras = new ArrayList<>();
            for (ItemStack item : p.getInventory().getContents()) {
                if (item != null && !item.isEmpty() && !isTempItem(item)) {
                    extras.add(item.clone());
                }
            }
            p.getInventory().setContents(restored);
            p.getInventory().setHeldItemSlot(Math.clamp(restoreSlot, 0, 8));
            if (!extras.isEmpty()) {
                var overflow = p.getInventory().addItem(extras.toArray(ItemStack[]::new));
                for (ItemStack left : overflow.values()) {
                    p.getWorld().dropItemNaturally(p.getLocation(), left);
                }
            }
            p.updateInventory();
            return;
        }
        stripStrayTempItems(p);
    }

    private void stripStrayTempItems(Player p) {
        boolean changed = false;
        ItemStack[] contents = p.getInventory().getContents();
        for (int i = 0; i < contents.length; i++) {
            if (isTempItem(contents[i])) {
                contents[i] = null;
                changed = true;
            }
        }
        if (changed) {
            p.getInventory().setContents(contents);
            p.updateInventory();
        }
    }

    void recoverIfNeeded(Player p) {
        if (active.containsKey(p.getUniqueId())
                || p.getPersistentDataContainer().has(SAVED_INV, PersistentDataType.BYTE_ARRAY)) {
            exitSession(p);
        } else {
            stripStrayTempItems(p);
        }
    }

    void applyArenaCamera(Player p) {
        var attr = p.getAttribute(Attribute.CAMERA_DISTANCE);
        if (attr == null) return;
        attr.removeModifier(CAMERA_MOD);
        attr.addModifier(new AttributeModifier(CAMERA_MOD, 1.5, AttributeModifier.Operation.ADD_NUMBER));
    }

    void clearArenaCamera(Player p) {
        var attr = p.getAttribute(Attribute.CAMERA_DISTANCE);
        if (attr != null) {
            attr.removeModifier(CAMERA_MOD);
        }
    }

    void applyArenaSpeed(Player p, int spdPct) {
        var attr = p.getAttribute(Attribute.MOVEMENT_SPEED);
        if (attr == null) return;
        attr.removeModifier(SPEED_MOD);
        if (spdPct > 0) {
            attr.addModifier(new AttributeModifier(SPEED_MOD, spdPct / 100.0, AttributeModifier.Operation.MULTIPLY_SCALAR_1));
        }
    }

    void clearArenaSpeed(Player p) {
        var attr = p.getAttribute(Attribute.MOVEMENT_SPEED);
        if (attr != null) {
            attr.removeModifier(SPEED_MOD);
        }
    }

    void clearCombatCooldowns(Player p) {
        p.setCooldown(CD_GREATSWORD, 0);
        p.setCooldown(CD_SPEAR, 0);
        p.setCooldown(CD_STAFF, 0);
        p.setCooldown(CD_CROSSBOW, 0);
        p.setCooldown(CD_DODGE, 0);
        p.setCooldown(CD_GLIDE_BOOST, 0);
        p.setCooldown(CD_POTION, 0);
    }

    void equipArenaLoadout(Player p) {
        equipArenaLoadout(p, SkyMenus.computeStats(p, catalog, store));
    }

    void equipArenaLoadout(Player p, SkyMenus.ArenaStats stats) {
        boolean galeStep = stats.rune() != null && "rune_gale_step".equals(stats.rune().id());
        boolean packLoaded = plugin.pack.active(p);
        if (inMode(p, "arena")) {
            var inv = p.getInventory();
            inv.setItem(0, buildArenaWeapon(stats.weapon(), stats.weaponEnhance(), packLoaded));
            inv.setItem(1, buildSkillCatalyst(stats.weapon().archetype()));
            inv.setItem(2, buildDodgeFeather(galeStep));
            applyArenaAlchemySlots(p, inv, stats.weapon().archetype(), false, false);
            inv.setChestplate(buildArenaArmor(stats.armor(), stats.armorEnhance(), packLoaded));
            p.updateInventory();
            clearCombatCooldowns(p);
            applyArenaCamera(p);
            applyArenaSpeed(p, stats.spdPct());
            return;
        }
        if (!enterSession(p, "arena", p.getLocation(), 0L, inv -> {
            inv.setItem(0, buildArenaWeapon(stats.weapon(), stats.weaponEnhance(), packLoaded));
            inv.setItem(1, buildSkillCatalyst(stats.weapon().archetype()));
            inv.setItem(2, buildDodgeFeather(galeStep));
            applyArenaAlchemySlots(p, inv, stats.weapon().archetype(), false, false);
            inv.setChestplate(buildArenaArmor(stats.armor(), stats.armorEnhance(), packLoaded));
        })) {
            return;
        }
        clearCombatCooldowns(p);
        applyArenaCamera(p);
        applyArenaSpeed(p, stats.spdPct());
    }

    void syncArenaAlchemySlots(Player p, String archetype, boolean usedDew, boolean usedBark) {
        if (!inMode(p, "arena")) return;
        applyArenaAlchemySlots(p, p.getInventory(), archetype, usedDew, usedBark);
        p.updateInventory();
    }

    private void applyArenaAlchemySlots(Player p, PlayerInventory inv, String archetype, boolean usedDew, boolean usedBark) {
        boolean packLoaded = plugin.pack.active(p);
        int dewStock = usedDew ? 0 : SkyMenus.alchemyStock(p, "potion_vital_dew");
        if (dewStock > 0) {
            inv.setItem(3, buildArenaPotion(
                    "活力星露药剂 · 剩余 " + dewStock,
                    "右键瞬回 38% 擂台体力（每局限 1 次）",
                    0xeb4c60,
                    "arena_potion_dew",
                    packLoaded,
                    "potion_vital_dew"));
        } else {
            inv.setItem(3, null);
        }
        int barkStock = usedBark ? 0 : SkyMenus.alchemyStock(p, "potion_iron_bark");
        if (barkStock > 0) {
            inv.setItem(4, buildArenaPotion(
                    "坚壁抗性药剂 · 剩余 " + barkStock,
                    "右键 60 秒内临时 ARM +20（每局限 1 次）",
                    0x6c8ca8,
                    "arena_potion_bark",
                    packLoaded,
                    "potion_iron_bark"));
        } else {
            inv.setItem(4, null);
        }
        int boltStock = "CROSSBOW".equals(archetype) ? SkyMenus.alchemyStock(p, "ammo_arcane_bolt") : 0;
        if (boltStock > 0) {
            ItemStack bolt = ItemStack.of(Material.SPECTRAL_ARROW, Math.min(64, boltStock));
            bolt.editMeta(meta -> {
                meta.displayName(Component.text("能量星矢 · 剩余 " + boltStock, NamedTextColor.LIGHT_PURPLE));
                meta.lore(List.of(
                        Component.text("手弩攻击与战技自动消耗 1 支，伤害 +10% 并附流光尾迹", NamedTextColor.GRAY),
                        Component.text("仅在东斗技场有效，离场自动收回", NamedTextColor.DARK_GRAY)));
            });
            SkyPack.applyGearModel(packLoaded, bolt, "ammo_arcane_bolt");
            bolt.setData(DataComponentTypes.ENCHANTMENT_GLINT_OVERRIDE, true);
            bolt.setData(DataComponentTypes.TOOLTIP_DISPLAY, HIDE_ATTRS_AND_UNBREAKABLE);
            inv.setItem(5, tagTemp(bolt, "arena_arcane_bolt"));
        } else {
            inv.setItem(5, null);
        }
    }

    private static ItemStack buildArenaPotion(String name, String desc, int rgb, String role, boolean packLoaded, String modelId) {
        ItemStack potion = ItemStack.of(Material.POTION);
        potion.editMeta(PotionMeta.class, meta -> {
            meta.setColor(Color.fromRGB(rgb));
            meta.displayName(Component.text(name, NamedTextColor.AQUA));
            meta.lore(List.of(
                    Component.text(desc, NamedTextColor.GRAY),
                    Component.text("仅在东斗技场有效，离场自动收回", NamedTextColor.DARK_GRAY)));
        });
        SkyPack.applyGearModel(packLoaded, potion, modelId);
        potion.setData(DataComponentTypes.USE_COOLDOWN, UseCooldown.useCooldown(1.5f).cooldownGroup(CD_POTION).build());
        potion.setData(DataComponentTypes.TOOLTIP_DISPLAY, HIDE_POTION_TOOLTIP);
        return tagTemp(potion, role);
    }

    static Material weaponMaterial(ContentRegistry.WeaponSpec spec) {
        return switch (spec.archetype()) {
            case "SPEAR" -> spec.tier() >= 4 ? Material.NETHERITE_SPEAR
                : spec.tier() == 3 ? Material.DIAMOND_SPEAR : Material.IRON_SPEAR;
            case "STAFF" -> spec.tier() >= 3 ? Material.BREEZE_ROD : Material.BLAZE_ROD;
            case "CROSSBOW" -> Material.CROSSBOW;
            default -> spec.tier() >= 4 ? Material.NETHERITE_SWORD
                : spec.tier() == 3 ? Material.DIAMOND_SWORD : Material.IRON_SWORD;
        };
    }

    static ItemStack armorIcon(ContentRegistry.ArmorSetSpec spec) {
        Material mat;
        Integer dyeRgb = null;
        switch (spec.family()) {
            case "starweave" -> {
                mat = Material.LEATHER_CHESTPLATE;
                dyeRgb = 0x4f78d8;
            }
            case "gale", "windstride" -> {
                mat = Material.LEATHER_CHESTPLATE;
                dyeRgb = 0x54b8a6;
            }
            default -> mat = spec.tier() >= 4 ? Material.NETHERITE_CHESTPLATE
                : spec.tier() == 3 ? Material.DIAMOND_CHESTPLATE : Material.IRON_CHESTPLATE;
        }
        ItemStack armor = ItemStack.of(mat);
        if (dyeRgb != null) {
            final int color = dyeRgb;
            armor.editMeta(LeatherArmorMeta.class, meta -> meta.setColor(Color.fromRGB(color)));
        }
        return armor;
    }

    private static ItemStack helperItem(Material mat, String name, NamedTextColor color, String lore, String role) {
        ItemStack item = ItemStack.of(mat);
        item.editMeta(meta -> {
            meta.displayName(Component.text(name, color));
            meta.lore(List.of(Component.text(lore, NamedTextColor.GRAY)));
        });
        return tagTemp(item, role);
    }

    ItemStack buildArenaWeapon(ContentRegistry.WeaponSpec spec, int enhanceLevel) {
        return buildArenaWeapon(spec, enhanceLevel, false);
    }

    ItemStack buildArenaWeapon(ContentRegistry.WeaponSpec spec, int enhanceLevel, boolean packLoaded) {
        ItemStack item = ItemStack.of(weaponMaterial(spec));
        String tempoLine = switch (spec.archetype()) {
            case "SPEAR" -> "攻速 0.70s · 连击 1.0/1.0/1.35× · 暴击 1.5×";
            case "STAFF" -> "攻速 0.85s · 远程追踪法球 10.5 格 · 暴击 1.5×";
            case "CROSSBOW" -> "攻速 0.80s · 远程速射星矢 12.5 格 · 暴击 1.5×";
            default -> "攻速 1.10s · 连击 1.0/1.0/1.35× · 暴击 1.5×";
        };
        List<Component> actionHints = switch (spec.archetype()) {
            case "SPEAR" -> List.of(
                Component.text("左键长距连刺 · 右键或 2 号格「穿云突刺」1.45× 破盾 (4.0s)", NamedTextColor.GRAY),
                Component.text("F 键或 3 号格触发 8 向轻风翻滚", NamedTextColor.DARK_GRAY));
            case "STAFF" -> List.of(
                Component.text("左键远程星辉法球 · 右键或 2 号格「星轨秘柱」1.65× (4.5s)", NamedTextColor.GRAY),
                Component.text("F 键或 3 号格触发 8 向轻风翻滚", NamedTextColor.DARK_GRAY));
            case "CROSSBOW" -> List.of(
                Component.text("左键远程速射 · 右键或 2 号格「流星贯矢」1.55× 三连 (3.0s)", NamedTextColor.GRAY),
                Component.text("F 键或 3 号格触发 8 向轻风翻滚", NamedTextColor.DARK_GRAY));
            default -> List.of(
                Component.text("左键重斩连击 · 长按右键举剑格挡与弹反 (0.85×)", NamedTextColor.GRAY),
                Component.text("2 号格「裂地星斩」1.75× 破盾 (5.0s) · F 键 8 向翻滚", NamedTextColor.DARK_GRAY));
        };
        double attackSpeedDelta = switch (spec.archetype()) {
            case "SPEAR" -> -2.57;
            case "STAFF" -> -2.82;
            case "CROSSBOW" -> -2.75;
            default -> -3.09;
        };
        String enhTag = enhanceLevel > 0 ? " +" + enhanceLevel : "";
        List<Component> lore = new java.util.ArrayList<>();
        lore.add(Component.text(SkyMenus.weaponStatSummary(spec, enhanceLevel, catalog), NamedTextColor.GOLD));
        lore.add(Component.text(tempoLine, NamedTextColor.AQUA));
        lore.addAll(actionHints);
        item.editMeta(meta -> {
            meta.displayName(Component.text("[T" + spec.tier() + " " + spec.archetype() + "] " + spec.name() + enhTag, NamedTextColor.GOLD));
            meta.lore(lore);
            meta.addItemFlags(ItemFlag.HIDE_ATTRIBUTES);
            meta.addAttributeModifier(Attribute.ATTACK_SPEED,
                new AttributeModifier(WEAPON_AS_MOD, attackSpeedDelta,
                    AttributeModifier.Operation.ADD_NUMBER, EquipmentSlotGroup.MAINHAND));
        });
        SkyPack.applyGearModel(packLoaded, item, spec.id());
        item.setData(DataComponentTypes.TOOLTIP_DISPLAY, HIDE_ATTRS_AND_UNBREAKABLE);
        switch (spec.archetype()) {
            case "SPEAR" -> {
                item.setData(DataComponentTypes.PIERCING_WEAPON,
                    PiercingWeapon.piercingWeapon().dealsKnockback(false).dismounts(false).build());
                item.setData(DataComponentTypes.KINETIC_WEAPON,
                    KineticWeapon.kineticWeapon()
                        .contactCooldownTicks(10)
                        .delayTicks(2)
                        .damageConditions(KineticWeapon.condition(60, 0.25f, 0.25f))
                        .forwardMovement(0.35f)
                        .damageMultiplier(1.25f)
                        .build());
                item.setData(DataComponentTypes.ATTACK_RANGE,
                    AttackRange.attackRange().minReach(0.4f).maxReach(4.4f).hitboxMargin(0.3f).build());
                // Override vanilla spear's default 1.0f charge lock so rapid thrust combos match SkyCourt's cadence.
                item.setData(DataComponentTypes.MINIMUM_ATTACK_CHARGE, 0.25f);
                item.setData(DataComponentTypes.ATTACK_ANIMATION,
                    SwingAnimation.swingAnimation().type(SwingAnimation.Animation.STAB).duration(7).build());
                item.setData(DataComponentTypes.USE_COOLDOWN,
                    UseCooldown.useCooldown(4.0f).cooldownGroup(CD_SPEAR).build());
            }
            case "STAFF" -> {
                item.setData(DataComponentTypes.ATTACK_RANGE,
                    AttackRange.attackRange().minReach(0f).maxReach(4.0f).hitboxMargin(0.25f).build());
                item.setData(DataComponentTypes.ATTACK_ANIMATION,
                    SwingAnimation.swingAnimation().type(SwingAnimation.Animation.WHACK).duration(8).build());
                item.setData(DataComponentTypes.USE_COOLDOWN,
                    UseCooldown.useCooldown(4.5f).cooldownGroup(CD_STAFF).build());
            }
            case "CROSSBOW" -> {
                item.setData(DataComponentTypes.ATTACK_RANGE,
                    AttackRange.attackRange().minReach(0f).maxReach(3.2f).hitboxMargin(0.2f).build());
                item.setData(DataComponentTypes.USE_COOLDOWN,
                    UseCooldown.useCooldown(3.0f).cooldownGroup(CD_CROSSBOW).build());
            }
            default -> {
                item.setData(DataComponentTypes.BLOCKS_ATTACKS,
                    BlocksAttacks.blocksAttacks()
                        .blockDelaySeconds(0.05f)
                        .disableCooldownScale(1.0f)
                        .blockSound(Key.key("minecraft:item.shield.block"))
                        .build());
                item.setData(DataComponentTypes.ATTACK_RANGE,
                    AttackRange.attackRange().minReach(0f).maxReach(3.4f).hitboxMargin(0.25f).build());
                item.setData(DataComponentTypes.MINIMUM_ATTACK_CHARGE, 0.25f);
                item.setData(DataComponentTypes.ATTACK_ANIMATION,
                    SwingAnimation.swingAnimation().type(SwingAnimation.Animation.WHACK).duration(10).build());
            }
        }
        return tagTemp(item, "arena_weapon");
    }

    ItemStack buildSkillCatalyst(String archetype) {
        Material mat;
        String name;
        String desc;
        float cd;
        Key group = cooldownKey(archetype);
        switch (archetype) {
            case "SPEAR" -> {
                mat = Material.AMETHYST_SHARD;
                name = "战技 · 穿云突刺";
                desc = "向前突进穿刺 6.5 格目标，1.45× ATK 并破盾（CD 4.0s）";
                cd = 4.0f;
            }
            case "STAFF" -> {
                mat = Material.BLAZE_POWDER;
                name = "战技 · 星轨秘柱";
                desc = "12.5 格精准射线，1.65× SP 秘法星柱并破盾（CD 4.5s）";
                cd = 4.5f;
            }
            case "CROSSBOW" -> {
                mat = Material.SPECTRAL_ARROW;
                name = "战技 · 流星贯矢";
                desc = "14.5 格远程三连流星贯矢，1.55× ATK（CD 3.0s）";
                cd = 3.0f;
            }
            default -> {
                mat = Material.NETHER_STAR;
                name = "战技 · 裂地星斩";
                desc = "1.75× ATK 重击破盾并发出星芒震波（CD 5.0s）";
                cd = 5.0f;
            }
        }
        ItemStack item = ItemStack.of(mat);
        item.editMeta(meta -> {
            meta.displayName(Component.text(name, NamedTextColor.LIGHT_PURPLE));
            meta.lore(List.of(
                Component.text(desc, NamedTextColor.GRAY),
                Component.text("仅在东斗技场有效，离场自动收回", NamedTextColor.DARK_GRAY)));
        });
        item.setData(DataComponentTypes.USE_COOLDOWN, UseCooldown.useCooldown(cd).cooldownGroup(group).build());
        return tagTemp(item, "arena_skill");
    }

    ItemStack buildDodgeFeather(boolean galeStep) {
        float cdSec = galeStep ? 1.7f : 2.5f;
        ItemStack feather = ItemStack.of(Material.FEATHER);
        feather.editMeta(meta -> {
            meta.displayName(Component.text("轻风翻滚 · F 键或右键", NamedTextColor.AQUA));
            meta.lore(List.of(
                Component.text("读取当前 WASD 方向 8 向急退翻滚（0.6s 无敌帧）", NamedTextColor.GRAY),
                Component.text(galeStep ? "冷却 1.7s（疾风轻履） · 仅在擂台/星塔有效" : "冷却 2.5s · 仅在擂台/星塔有效", NamedTextColor.DARK_GRAY)));
        });
        feather.setData(DataComponentTypes.USE_COOLDOWN, UseCooldown.useCooldown(cdSec).cooldownGroup(CD_DODGE).build());
        return tagTemp(feather, "arena_dodge");
    }

    ItemStack buildArenaArmor(ContentRegistry.ArmorSetSpec spec, int enhanceLevel) {
        return buildArenaArmor(spec, enhanceLevel, false);
    }

    ItemStack buildArenaArmor(ContentRegistry.ArmorSetSpec spec, int enhanceLevel, boolean packLoaded) {
        ItemStack armor;
        if (spec != null) {
            String enhTag = enhanceLevel > 0 ? " +" + enhanceLevel : "";
            armor = armorIcon(spec);
            armor.editMeta(meta -> {
                meta.displayName(Component.text("擂台战甲 · [T" + spec.tier() + "] " + spec.name() + enhTag, NamedTextColor.GOLD));
                meta.lore(List.of(
                    Component.text(SkyMenus.armorStatSummary(spec, enhanceLevel, catalog), NamedTextColor.AQUA),
                    Component.text("浮空擂台专用护甲，离场自动收回", NamedTextColor.GRAY)));
                meta.addItemFlags(ItemFlag.HIDE_ATTRIBUTES);
            });
            SkyPack.applyGearModel(packLoaded, armor, spec.id());
        } else {
            armor = ItemStack.of(Material.LEATHER_CHESTPLATE);
            armor.editMeta(LeatherArmorMeta.class, meta -> {
                meta.setColor(Color.fromRGB(0x7c8594));
                meta.displayName(Component.text("擂台见习胸甲 · 无额外属性", NamedTextColor.GRAY));
                meta.lore(List.of(
                    Component.text("前往巴顿工坊 (/sky forge) 解锁并穿戴真实战甲", NamedTextColor.AQUA),
                    Component.text("浮空擂台专用护甲，离场自动收回", NamedTextColor.DARK_GRAY)));
                meta.addItemFlags(ItemFlag.HIDE_ATTRIBUTES);
            });
        }
        armor.setData(DataComponentTypes.TOOLTIP_DISPLAY, HIDE_ATTRS_AND_UNBREAKABLE);
        return tagTemp(armor, "arena_armor");
    }

    void toggleGlide(Player p) {
        if (!Session.ready(p) || p.getWorld() != sky || p.isDead()) return;
        if (inMode(p, "glide")) {
            exitSession(p);
            p.sendMessage("已收起星翼披风，背包已恢复。");
            return;
        }
        if (inMode(p, "arena")) {
            p.sendMessage("请先结束当前擂台切磋或测伤后再切换滑翔。");
            return;
        }
        var profile = store.loadOrCreate(p.getUniqueId(), p.getName());
        if (!SkyMenus.active(profile, "FEATHER")) {
            p.sendMessage("请先在西南观瀑亭领取「轻羽赐福」（/sky stargaze），再来展开星翼滑翔。");
            return;
        }
        ItemStack cloak = ItemStack.of(Material.LEATHER_CHESTPLATE);
        cloak.editMeta(LeatherArmorMeta.class, meta -> {
            meta.setColor(Color.fromRGB(0x68c4e8));
            meta.displayName(Component.text("轻羽星翼披风 · 原生滑翔", NamedTextColor.AQUA));
            meta.lore(List.of(
                Component.text("高处起跳按空格即可滑翔，再次 /sky glide 或离岛收回", NamedTextColor.GRAY)));
        });
        cloak.setData(DataComponentTypes.GLIDER);
        cloak.setData(DataComponentTypes.EQUIPPABLE,
            Equippable.equippable(EquipmentSlot.CHEST)
                .swappable(false)
                .dispensable(false)
                .damageOnHurt(false)
                .build());
        tagTemp(cloak, "glider_cloak");
        ItemStack cancel = helperItem(Material.FEATHER, "收起轻羽星翼 · 右键收回", NamedTextColor.AQUA,
            "右键立即收起披风并恢复原背包", "glide_cancel");
        ItemStack boost = helperItem(Material.BREEZE_ROD, "风羽起跃 · 右键借风升空", NamedTextColor.GOLD,
            "右键借星风跃起并展开滑翔（限高 Y135，CD 4.0s）", "glide_boost");
        boost.setData(DataComponentTypes.USE_COOLDOWN,
            UseCooldown.useCooldown(4.0f).cooldownGroup(CD_GLIDE_BOOST).build());
        ItemStack compass = helperItem(Material.RECOVERY_COMPASS, "星光罗盘 · 右键前往高台", NamedTextColor.GOLD,
            "右键打开浮空岛导览，传送圣塔/高台起跳滑翔", "sky_compass");
        if (!enterSession(p, "glide", p.getLocation(), profile.blessingExpiresAtMs(), inv -> {
            inv.setChestplate(cloak);
            inv.setItem(0, cancel);
            inv.setItem(1, boost);
            inv.setItem(8, compass);
        })) {
            return;
        }
        p.sendMessage("轻羽星翼已展开！在圣塔高台或桥边起跳按空格即可无鞘翅滑翔，右键 2 号格「风羽起跃」可随时借风升空，1 号格羽毛收回。");
    }

    void stopGlide(Player p) {
        if (inMode(p, "glide")) {
            exitSession(p);
        }
    }

    void startTeaTaste(Player p, String teaName) {
        if (!Session.ready(p) || p.getWorld() != sky || p.isDead()) return;
        if (inMode(p, "arena")) {
            p.sendMessage("请先离开东斗技场，再来苏璃茶馆品茶。");
            return;
        }
        ItemStack cup = ItemStack.of(Material.HONEY_BOTTLE);
        cup.editMeta(meta -> {
            meta.displayName(Component.text("栖灯试饮茶 · " + teaName, NamedTextColor.GOLD));
            meta.lore(List.of(
                Component.text("岛内限定品茗 · 按住右键品饮（自动归还）", NamedTextColor.GRAY)));
        });
        SkyPack.applyGearModel(plugin.pack.active(p), cup, "tea_cloud_black");
        cup.setData(DataComponentTypes.CONSUMABLE,
            Consumable.consumable()
                .consumeSeconds(1.2f)
                .animation(ItemUseAnimation.DRINK)
                .sound(Key.key("minecraft:entity.generic.drink"))
                .hasConsumeParticles(true)
                .build());
        tagTemp(cup, "tea_cup");
        ItemStack ret = helperItem(Material.GLASS_BOTTLE, "归还茶盏 · 右键提前归还", NamedTextColor.GRAY,
            "不喝完也可随时归还并取回原背包", "tea_return");
        if (!enterSession(p, "tea", p.getLocation(), 0L, inv -> {
            inv.setItem(0, cup);
            inv.setItem(8, ret);
        })) {
            return;
        }
        p.sendMessage("已递上一盏「" + teaName + "」，按住右键即可品饮（岛内限定，饮完、点 9 号格或离开茶馆自动归还）。");
    }

    private void tickMonitor() {
        if (active.isEmpty()) return;
        long now = System.currentTimeMillis();
        for (var entry : List.copyOf(active.entrySet())) {
            Player p = Bukkit.getPlayer(entry.getKey());
            if (p == null || !p.isOnline() || !Session.ready(p) || p.getWorld() != sky) {
                if (p != null) exitSession(p);
                else active.remove(entry.getKey());
                continue;
            }
            Saved saved = entry.getValue();
            if ("glide".equals(saved.mode())) {
                if (p.getY() < 19.5 || now >= saved.featherExpiresAtMs()) {
                    exitSession(p);
                    if (p.getY() >= 19.5) {
                        p.sendMessage("轻羽赐福已到期，星翼披风已收回。");
                    }
                } else if (p.isGliding()) {
                    p.sendActionBar(Component.text(
                        "轻羽滑翔中 · 高度 Y " + (int) Math.floor(p.getY()) + "（低于 Y20 自动星风救援）",
                        NamedTextColor.AQUA));
                }
            } else if ("tea".equals(saved.mode())) {
                if (now - saved.startedMs() > TEA_TIMEOUT_MS
                        || p.getLocation().getWorld() != saved.anchor().getWorld()
                        || p.getLocation().distanceSquared(saved.anchor()) > 196.0) {
                    exitSession(p);
                    p.sendMessage("离开苏璃茶馆，试饮茶盏已自动归还。");
                }
            }
        }
    }

    @EventHandler(priority = EventPriority.NORMAL)
    public void interactTempHelper(PlayerInteractEvent e) {
        if (e.useItemInHand() == Event.Result.DENY || e.getHand() != EquipmentSlot.HAND) return;
        Action act = e.getAction();
        if (act != Action.RIGHT_CLICK_AIR && act != Action.RIGHT_CLICK_BLOCK) return;
        Player p = e.getPlayer();
        if (!Session.ready(p) || p.getWorld() != sky) return;
        ItemStack held = e.getItem();
        if (!isTempItem(held)) return;
        switch (tempRole(held)) {
            case "glide_cancel" -> {
                e.setUseItemInHand(Event.Result.DENY);
                if (inMode(p, "glide")) toggleGlide(p);
            }
            case "glide_boost" -> {
                e.setUseItemInHand(Event.Result.DENY);
                if (!inMode(p, "glide")) return;
                int rem = p.getCooldown(CD_GLIDE_BOOST);
                if (rem > 0) {
                    p.sendActionBar(Component.text("风羽蓄力中 · 剩余 " + String.format(Locale.ROOT, "%.1fs", rem / 20.0), NamedTextColor.GRAY));
                    p.playSound(p, Sound.UI_BUTTON_CLICK, 0.25f, 0.8f);
                    return;
                }
                if (p.getY() >= 135.0) {
                    p.sendActionBar(Component.text("已达云海最高气层，展开双翼滑翔吧", NamedTextColor.AQUA));
                    return;
                }
                Vector dir = p.getLocation().getDirection().setY(0);
                if (dir.lengthSquared() > 1e-4) dir.normalize();
                p.setFallDistance(0);
                p.setVelocity(dir.multiply(0.55).setY(0.88));
                p.setCooldown(CD_GLIDE_BOOST, 80);
                p.playSound(p, Sound.ENTITY_BREEZE_WIND_BURST, 0.7f, 1.25f);
                p.spawnParticle(Particle.CLOUD, p.getLocation(), 14, 0.4, 0.15, 0.4, 0.04);
                p.sendActionBar(Component.text("风羽起跃！按空格展开星翼滑翔", NamedTextColor.AQUA));
            }
            case "sky_compass" -> {
                e.setUseItemInHand(Event.Result.DENY);
                plugin.openMenu(p, "warp");
            }
            case "tea_return" -> {
                e.setUseItemInHand(Event.Result.DENY);
                if (inMode(p, "tea")) {
                    exitSession(p);
                    p.sendMessage("已将试饮茶盏归还苏璃。");
                }
            }
            default -> {}
        }
    }

    @EventHandler(priority = EventPriority.HIGHEST, ignoreCancelled = true)
    public void consume(PlayerItemConsumeEvent e) {
        Player p = e.getPlayer();
        if (!inMode(p, "tea") || !isTempItem(e.getItem())) return;
        e.setCancelled(true);
        Location at = p.getLocation();
        p.spawnParticle(Particle.CAMPFIRE_COSY_SMOKE, at.clone().add(0, 1.3, 0), 6, 0.2, 0.25, 0.2, 0.01);
        p.spawnParticle(Particle.HEART, at.clone().add(0, 1.7, 0), 5, 0.25, 0.2, 0.25, 0.0);
        plugin.pack.flash(p, at.clone().add(0, 0.25, 0), "sr_bloom");
        p.playSound(at, Sound.ENTITY_EXPERIENCE_ORB_PICKUP, 0.6f, 1.25f);
        exitSession(p);
        p.sendMessage("茶香温润，精神一振。杯盏已归还苏璃。");
    }

    @EventHandler public void join(PlayerJoinEvent e) {
        if (!e.getPlayer().isDead()) recoverIfNeeded(e.getPlayer());
    }
    @EventHandler public void respawn(PlayerPostRespawnEvent e) { recoverIfNeeded(e.getPlayer()); }
    @EventHandler public void quit(PlayerQuitEvent e) { exitSession(e.getPlayer()); }

    @EventHandler public void world(PlayerChangedWorldEvent e) {
        if (e.getFrom() == sky) exitSession(e.getPlayer());
    }

    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void teleport(PlayerTeleportEvent e) {
        Player p = e.getPlayer();
        Saved saved = active.get(p.getUniqueId());
        if (saved == null || !"tea".equals(saved.mode())) return;
        Location to = e.getTo();
        if (to == null || to.getWorld() != saved.anchor().getWorld()
                || to.distanceSquared(saved.anchor()) > 196.0) {
            exitSession(p);
        }
    }

    @EventHandler(priority = EventPriority.LOWEST)
    public void death(PlayerDeathEvent e) {
        e.getDrops().removeIf(SkyGear::isTempItem);
        exitSession(e.getEntity());
    }

    @EventHandler(priority = EventPriority.LOWEST, ignoreCancelled = true)
    public void drop(PlayerDropItemEvent e) {
        Player p = e.getPlayer();
        if (active.containsKey(p.getUniqueId()) || isTempItem(e.getItemDrop().getItemStack())) {
            e.setCancelled(true);
        }
    }

    @EventHandler(priority = EventPriority.LOWEST, ignoreCancelled = true)
    public void pickup(EntityPickupItemEvent e) {
        if (e.getEntity() instanceof Player p && active.containsKey(p.getUniqueId())) {
            e.setCancelled(true);
        }
    }

    @EventHandler(priority = EventPriority.LOWEST, ignoreCancelled = true)
    public void invOpen(InventoryOpenEvent e) {
        if (!(e.getPlayer() instanceof Player p) || !active.containsKey(p.getUniqueId())) return;
        var holder = e.getInventory().getHolder();
        if (holder instanceof SkyMenus.Page || holder instanceof SkyCourt.Menu) return;
        e.setCancelled(true);
        p.sendMessage("体验装启用期间请先收起装备再打开容器。");
    }

    @EventHandler(priority = EventPriority.LOWEST, ignoreCancelled = true)
    public void invClick(InventoryClickEvent e) {
        if (!(e.getWhoClicked() instanceof Player p) || !active.containsKey(p.getUniqueId())) return;
        var holder = e.getView().getTopInventory().getHolder();
        if (holder instanceof SkyMenus.Page || holder instanceof SkyCourt.Menu) return;
        e.setCancelled(true);
    }

    @EventHandler(priority = EventPriority.LOWEST, ignoreCancelled = true)
    public void invDrag(InventoryDragEvent e) {
        if (!(e.getWhoClicked() instanceof Player p) || !active.containsKey(p.getUniqueId())) return;
        var holder = e.getView().getTopInventory().getHolder();
        if (holder instanceof SkyMenus.Page || holder instanceof SkyCourt.Menu) return;
        e.setCancelled(true);
    }

    @EventHandler(priority = EventPriority.LOWEST, ignoreCancelled = true)
    public void commandGuard(PlayerCommandPreprocessEvent e) {
        Player p = e.getPlayer();
        if (!active.containsKey(p.getUniqueId())) return;
        String msg = e.getMessage().trim();
        if (!msg.startsWith("/")) return;
        String head = msg.substring(1).split("\\s+", 2)[0].toLowerCase(Locale.ROOT);
        int colon = head.indexOf(':');
        if (colon >= 0) head = head.substring(colon + 1);
        if (head.equals("qdguild") || head.equals("guild") || head.equals("bp") || head.equals("backpack")
                || head.equals("house") || head.equals("家园") || head.equals("backhome") || head.equals("回家")) {
            e.setCancelled(true);
            p.sendMessage("体验装启用期间请先收起装备再使用公会、家园或个人背包指令。");
        }
    }

    @EventHandler(priority = EventPriority.LOWEST, ignoreCancelled = true)
    public void swapHands(PlayerSwapHandItemsEvent e) {
        Player p = e.getPlayer();
        if (p.getWorld() != sky || !active.containsKey(p.getUniqueId())) return;
        if (inMode(p, "arena")) {
            e.setCancelled(true);
            if (duel != null && duel.isInDuel(p)) {
                duel.triggerDodge(p);
            } else if (court != null) {
                court.triggerDodge(p);
            }
            return;
        }
        if (isTempItem(e.getMainHandItem()) || isTempItem(e.getOffHandItem())) {
            e.setCancelled(true);
        }
    }

    void close() {
        monitor.cancel();
        for (UUID id : List.copyOf(active.keySet())) {
            Player p = Bukkit.getPlayer(id);
            if (p != null) exitSession(p);
            else active.remove(id);
        }
    }
}
