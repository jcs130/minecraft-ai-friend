package org.afuhome.agentfriend;

import java.util.HashMap;
import java.util.IdentityHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.bukkit.Bukkit;
import org.bukkit.GameMode;
import org.bukkit.Material;
import org.bukkit.NamespacedKey;
import org.bukkit.Sound;
import org.bukkit.entity.Player;
import org.bukkit.entity.Villager;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.inventory.InventoryClickEvent;
import org.bukkit.event.inventory.InventoryCloseEvent;
import org.bukkit.event.inventory.InventoryDragEvent;
import org.bukkit.event.player.PlayerInteractEntityEvent;
import org.bukkit.inventory.EquipmentSlot;
import org.bukkit.inventory.Inventory;
import org.bukkit.inventory.ItemStack;
import org.bukkit.persistence.PersistentDataType;

/** Zero-command right-click RPG dialog menus for the 4 spawn voice guides. */
final class SpawnGuideMenu implements Listener {
    private static final NamespacedKey RESIDENT_KEY = NamespacedKey.fromString("qiandeng-villager-quests:resident-id");
    private static final Map<String, String> STORY_MAP = Map.of(
            "spawn-welcome-guide", "dengya",
            "spawn-quest-guide", "shuheng",
            "spawn-skill-guide", "xinglan",
            "spawn-trade-guide", "mihe");

    private record MenuState(UUID owner, String residentId, Inventory inventory, Map<Integer, String> actions) { }

    private final AgentFriendPlugin plugin;
    private final Map<Inventory, MenuState> openMenus = new IdentityHashMap<>();

    SpawnGuideMenu(AgentFriendPlugin plugin) {
        this.plugin = plugin;
    }

    @EventHandler(priority = EventPriority.HIGH, ignoreCancelled = true)
    public void onRightClickGuide(PlayerInteractEntityEvent event) {
        if (event.getHand() != EquipmentSlot.HAND) return;
        if (!(event.getRightClicked() instanceof Villager villager)) return;
        Player player = event.getPlayer();
        if (player.isSneaking() || plugin.isObserver(player)) return;
        if (player.getGameMode() != GameMode.SURVIVAL && player.getGameMode() != GameMode.ADVENTURE) return;
        if (!plugin.isHumanPlayer(player)) return;
        String residentId = RESIDENT_KEY == null ? null : villager.getPersistentDataContainer().get(RESIDENT_KEY, PersistentDataType.STRING);
        if (residentId == null || !STORY_MAP.containsKey(residentId)) return;

        event.setCancelled(true);
        player.playSound(villager.getLocation(), Sound.ENTITY_VILLAGER_AMBIENT, 0.7f, 1.05f);
        var story = plugin.worldLife() != null ? plugin.worldLife().story() : null;
        if (story != null) story.recordNpcTalk(player, STORY_MAP.get(residentId));
        openMenu(player, residentId);
    }

    private void openMenu(Player player, String residentId) {
        String title = switch (residentId) {
            case "spawn-welcome-guide" -> "灯芽 · 新手引路人";
            case "spawn-quest-guide" -> "书衡 · 任务向导";
            case "spawn-skill-guide" -> "星岚 · 技能与职业导师";
            case "spawn-trade-guide" -> "米禾 · 商旅与补给向导";
            default -> "千灯纪向导";
        };
        Inventory inv = Bukkit.createInventory(null, 27, title);
        ItemStack pane = item(Material.CYAN_STAINED_GLASS_PANE, " ");
        for (int i = 0; i < 27; i++) inv.setItem(i, pane);
        Map<Integer, String> actions = new HashMap<>();

        var story = plugin.worldLife() != null ? plugin.worldLife().story() : null;
        String chapterTitle = story != null && !story.activeChapterShortTitle(player).isEmpty()
                ? story.activeChapterShortTitle(player) : "千灯纪冒险";
        String goalText = story != null && !story.activeGoalSummary(player).isEmpty()
                ? story.activeGoalSummary(player) : "打开主线冒险查看当前目标";

        inv.setItem(4, item(Material.LANTERN, "§6" + title,
                "§f当前主线：§e" + chapterTitle,
                "§f当前目标：§a" + goalText,
                "§7（装有语音 Mod 可直接靠近开麦对话）"));

        switch (residentId) {
            case "spawn-welcome-guide" -> {
                inv.setItem(10, item(Material.IRON_SWORD, "§a领取千灯新兵启程包",
                        "立即获得石剑、盾牌、面包与火把", "同时自动登记成为冒险者"));
                actions.put(10, "starter_kit");
                inv.setItem(12, item(Material.EMERALD, "§d我的专属 AI 伙伴",
                        "她有独立记忆与专属外观，随时语音或文字指引主线", "靠近喊她的名字即可对话，也可在罗盘为她选职学法术"));
                actions.put(12, "companion");
                inv.setItem(14, item(Material.COMPASS, "§e查看主线进度与光粒指路",
                        "开启脚下光粒指引当前主线目标", "或打开主线冒险面板"));
                actions.put(14, "onboarding");
                inv.setItem(16, item(Material.ENDER_PEARL, "§b新手免费马车 · 直达千灯主城",
                        "免魔力直达主城广场、集市、矿洞与城门"));
                actions.put(16, "express_village");
            }
            case "spawn-quest-guide" -> {
                inv.setItem(10, item(Material.WRITTEN_BOOK, "§e打开主线冒险编年史",
                        "查看六章主线进度、剧情序章、分步清单与奖励"));
                actions.put(10, "story_journal");
                inv.setItem(12, item(Material.BOOK, "§b打开居民支线连载",
                        "工匠锻造、近郊探索、试炼塔与遗迹远征四条连载"));
                actions.put(12, "story_sides");
                inv.setItem(14, item(Material.COMPASS, "§a推进当前主线目标",
                        "一键跳转到当前阶段行动或开启光粒指引"));
                actions.put(14, "onboarding");
                inv.setItem(16, item(Material.LECTERN, "§6打开公会悬赏委托板",
                        "自由接取讨伐、探索、制造与远征委托"));
                actions.put(16, "contracts");
            }
            case "spawn-skill-guide" -> {
                inv.setItem(10, item(Material.IRON_CHESTPLATE, "§e选择六大战斗职业",
                        "骑士、法师、游侠、牧师、驯兽师、工程师"));
                actions.put(10, "choose_class");
                inv.setItem(12, item(Material.ENCHANTED_BOOK, "§b学习与装配职业技能",
                        "消耗学习点解锁主动/被动技能"));
                actions.put(12, "class_skills");
                inv.setItem(14, item(Material.END_CRYSTAL, "§d打开 8 槽施法轮盘",
                        "点击释放通用生存技与职业战斗技"));
                actions.put(14, "wheel");
                inv.setItem(16, item(Material.LANTERN, "§a培养专属伙伴职业与技能",
                        "为你的专属 AI 伙伴选择战斗职业并学习法术"));
                actions.put(16, "companion");
            }
            case "spawn-trade-guide" -> {
                inv.setItem(10, item(Material.ENDER_PEARL, "§b新手免费马车 · 直达主城集市",
                        "直接传到千灯主城集市、补给商与公会大厅"));
                actions.put(10, "express_village");
                inv.setItem(12, item(Material.GOLD_INGOT, "§6打开随身金币商城",
                        "直接购买补给、装备，或进行装备回收"));
                actions.put(12, "trade");
                inv.setItem(14, item(Material.CHEST, "§e随身大背包与个人仓库",
                        "打开 54 格大背包或 10 页个人仓库"));
                actions.put(14, "storage");
                inv.setItem(16, item(Material.IRON_SWORD, "§a领取千灯新兵启程包",
                        "广场西北 (-1137,64,-629) 还有旅人互助仓可自取补给"));
                actions.put(16, "starter_kit");
            }
            default -> { }
        }

        inv.setItem(22, item(Material.BARRIER, "§7关闭"));
        actions.put(22, "close");

        player.openInventory(inv);
        if (player.getOpenInventory().getTopInventory() == inv) {
            openMenus.put(inv, new MenuState(player.getUniqueId(), residentId, inv, Map.copyOf(actions)));
        }
    }

    @EventHandler(priority = EventPriority.HIGH)
    public void onClick(InventoryClickEvent event) {
        MenuState state = openMenus.get(event.getView().getTopInventory());
        if (state == null) return;
        event.setCancelled(true);
        if (!(event.getWhoClicked() instanceof Player player) || !state.owner.equals(player.getUniqueId())) return;
        String action = state.actions.get(event.getRawSlot());
        if (action == null) return;
        Bukkit.getScheduler().runTask(plugin, () -> {
            if (!player.isOnline() || player.getOpenInventory().getTopInventory() != state.inventory) return;
            player.closeInventory();
            dispatch(player, action);
        });
    }

    private void dispatch(Player player, String action) {
        switch (action) {
            case "starter_kit" -> plugin.claimStarterKit(player);
            case "express_village" -> plugin.expressTravelToVillage(player);
            case "onboarding" -> {
                var story = plugin.worldLife() != null ? plugin.worldLife().story() : null;
                if (story != null) story.triggerTargetGuide(player);
                plugin.openAdventurePage(player, AdventureMenuModel.Page.ONBOARDING, "");
            }
            case "companion" -> {
                if (!plugin.hasGuideCompanion(player)) plugin.trySummonGuideCompanion(player, true);
                plugin.openAdventurePage(player, AdventureMenuModel.Page.GUIDE_COMPANION, "");
            }
            case "story_journal" -> {
                var story = plugin.worldLife() != null ? plugin.worldLife().story() : null;
                if (story != null) story.openJournal(player);
            }
            case "story_sides" -> {
                var story = plugin.worldLife() != null ? plugin.worldLife().story() : null;
                if (story != null) story.openSides(player);
            }
            case "contracts" -> plugin.taskMarket().openMenu(player);
            case "choose_class" -> plugin.executePlayerMenuAction(player, AdventureMenuModel.Action.CLASS_MENU, "");
            case "class_skills" -> plugin.executePlayerMenuAction(player, AdventureMenuModel.Action.SKILL_MENU, "");
            case "wheel" -> plugin.openAdventurePage(player, AdventureMenuModel.Page.WHEEL, "");
            case "trade" -> plugin.openAdventurePage(player, AdventureMenuModel.Page.TRADE, "");
            case "storage" -> plugin.openAdventurePage(player, AdventureMenuModel.Page.STORAGE, "");
            default -> { }
        }
    }

    @EventHandler
    public void onDrag(InventoryDragEvent event) {
        if (openMenus.containsKey(event.getView().getTopInventory())) event.setCancelled(true);
    }

    @EventHandler
    public void onClose(InventoryCloseEvent event) {
        openMenus.remove(event.getInventory());
    }

    private static ItemStack item(Material mat, String name, String... lore) {
        ItemStack stack = new ItemStack(mat);
        var meta = stack.getItemMeta();
        if (meta != null) {
            meta.setDisplayName(name);
            if (lore.length > 0) meta.setLore(List.of(lore));
            stack.setItemMeta(meta);
        }
        return stack;
    }
}
