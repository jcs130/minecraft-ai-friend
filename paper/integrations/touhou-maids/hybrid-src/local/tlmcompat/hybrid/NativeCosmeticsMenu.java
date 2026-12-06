package local.tlmcompat.hybrid;

import java.util.Arrays;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import com.github.tartaricacid.touhoulittlemaid.entity.passive.EntityMaid;
import local.tlmcompat.core.CompatibilityException;
import local.tlmcompat.numen.MaidCosmetics;
import net.kyori.adventure.text.Component;
import org.bukkit.Bukkit;
import org.bukkit.Material;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.inventory.ClickType;
import org.bukkit.event.inventory.InventoryClickEvent;
import org.bukkit.event.inventory.InventoryCloseEvent;
import org.bukkit.event.inventory.InventoryDragEvent;
import org.bukkit.inventory.Inventory;
import org.bukkit.inventory.InventoryHolder;
import org.bukkit.inventory.ItemStack;

public final class NativeCosmeticsMenu implements Listener {
    private static final int ITEMS_PER_PAGE = 45;
    private final HybridMaidPlugin plugin;
    private final NativeMaidCosmetics cosmetics;
    private final Map<UUID, View> views = new HashMap<>();

    public NativeCosmeticsMenu(HybridMaidPlugin plugin, NativeMaidCosmetics cosmetics) {
        this.plugin = plugin;
        this.cosmetics = cosmetics;
    }

    private static ItemStack icon(Material material, String name, String... description) {
        var stack = new ItemStack(material);
        var meta = stack.getItemMeta();
        meta.displayName(Component.text(name));
        meta.lore(Arrays.stream(description).map(Component::text).toList());
        stack.setItemMeta(meta);
        return stack;
    }

    public void open(Player player, EntityMaid maid, boolean voices, int requestedPage) {
        plugin.ownedLoaded(player, maid.getUUID());
        plugin.requireNearby(player, maid, 8);
        List<String> ids = voices ? MaidCosmetics.voices() : cosmetics.skins();
        int lastPage = Math.max(0, (ids.size() - 1) / ITEMS_PER_PAGE);
        int page = Math.clamp(requestedPage, 0, lastPage);
        int start = page * ITEMS_PER_PAGE;
        var view = new View(maid.getUUID(), voices, page, List.copyOf(ids.subList(start, Math.min(start + ITEMS_PER_PAGE, ids.size()))));
        String kind = voices ? "音色" : "皮肤";
        String title = maid.getName().getString() + " · " + kind + " " + (page + 1) + "/" + (lastPage + 1);
        view.inventory = Bukkit.createInventory(view, 54, Component.text(title));
        String selected = voices ? maid.getSoundPackId() : maid.getModelId();

        for (int slot = 0; slot < view.ids.size(); slot++) {
            String id = view.ids.get(slot);
            var row = voices ? MaidCosmetics.voice(id) : MaidCosmetics.model(id);
            String label = (id.equals(selected) ? "✓ " : "") + (row == null ? id : row.get("name").getAsString());
            var item = voices ? icon(Material.NOTE_BLOCK, label, id, "左键应用 · 右键试听")
                    : icon(Material.PLAYER_HEAD, label, id, "点击应用到原生伙伴",
                            MaidCosmetics.bedrockModel(id) ? "已有基岩版模型映射" : "使用客户端可用的外观");
            view.inventory.setItem(slot, item);
        }
        if (page > 0) view.inventory.setItem(45, icon(Material.ARROW, "上一页"));
        if (page < lastPage) view.inventory.setItem(46, icon(Material.ARROW, "下一页"));
        if (voices) view.inventory.setItem(47, icon(Material.JUKEBOX, "试听当前音色", "只播给你", "声音素材加载后自动播放"));
        view.inventory.setItem(48, icon(Material.LEVER,
                maid.getConfigManager().getSoundFreq() == 0 ? "开启自动语音" : "关闭自动语音"));
        view.inventory.setItem(49, icon(Material.CHEST, "返回伙伴背包"));
        view.inventory.setItem(50, icon(Material.PLAYER_HEAD, "皮肤列表"));
        view.inventory.setItem(51, icon(Material.NOTE_BLOCK, "音色列表 · " + MaidCosmetics.voices().size() + " 款"));
        view.inventory.setItem(52, icon(Material.BOOK, "加载试听素材", "原版和 NeoForge 都可用"));
        views.put(player.getUniqueId(), view);
        player.openInventory(view.inventory);
    }

    @EventHandler(priority = EventPriority.HIGHEST, ignoreCancelled = true)
    public void click(InventoryClickEvent event) {
        if (!(event.getView().getTopInventory().getHolder() instanceof View view)) return;
        event.setCancelled(true);
        if (!(event.getWhoClicked() instanceof Player player)) return;
        var click = event.getClick();
        if (click != ClickType.LEFT && click != ClickType.RIGHT) return;
        int slot = event.getRawSlot();
        Bukkit.getScheduler().runTask(plugin, () -> {
            if (!player.isOnline() || player.getOpenInventory().getTopInventory().getHolder() != view) return;
            try {
                handleClick(player, view, slot, click);
            } catch (CompatibilityException refused) {
                player.sendMessage("§e操作未完成：" + refused.getMessage());
            } catch (Exception failure) {
                player.sendMessage("§e操作暂时失败，请靠近伙伴后重试。");
                plugin.getLogger().warning("Maid cosmetics action failed: " + failure.getClass().getSimpleName());
            }
        });
    }

    private void handleClick(Player player, View view, int slot, ClickType click) throws Exception {
        var maid = plugin.ownedLoaded(player, view.maid);
        plugin.requireNearby(player, maid, 8);
        if (slot >= 0 && slot < view.ids.size()) {
            String id = view.ids.get(slot);
            if (view.voices && click == ClickType.RIGHT) {
                cosmetics.packs.preview(player, view.maid, id);
            } else {
                if (view.voices && ownGuide(player, view)) plugin.playerGuideAction(player, "voice-select", id);
                else dispatch(player, view, view.voices ? "voice" : "skin", id);
                open(player, maid, view.voices, view.page);
            }
            return;
        }
        switch (slot) {
            case 45 -> { if (view.inventory.getItem(45) != null) open(player, maid, view.voices, view.page - 1); }
            case 46 -> { if (view.inventory.getItem(46) != null) open(player, maid, view.voices, view.page + 1); }
            case 47 -> { if (view.voices) cosmetics.packs.preview(player, view.maid, maid.getSoundPackId()); }
            case 48 -> {
                String mute = Boolean.toString(maid.getConfigManager().getSoundFreq() != 0);
                if (ownGuide(player, view)) {
                    cosmetics.validate(player, maid, "mute", mute);
                    cosmetics.apply(player, maid, "mute", mute);
                } else {
                    dispatch(player, view, "mute", mute);
                }
                open(player, maid, view.voices, view.page);
            }
            case 49 -> plugin.openCommonMenu(player, maid);
            case 50 -> open(player, maid, false, 0);
            case 51 -> open(player, maid, true, 0);
            case 52 -> {
                var found = cosmetics.packs.offer(player);
                player.sendMessage(found.get("javaPackReady").getAsBoolean()
                        ? "§a试听素材已加载。" : "§e请接受「千灯纪伙伴试听素材」。");
            }
            default -> {}
        }
    }

    private boolean ownGuide(Player player, View view) {
        return view.maid.equals(plugin.playerGuide(player.getUniqueId()));
    }

    private void dispatch(Player player, View view, String action, String value) throws Exception {
        plugin.dispatch(player, action, view.maid, UUID.randomUUID().toString(), value);
    }

    @EventHandler(priority = EventPriority.HIGHEST, ignoreCancelled = true)
    public void drag(InventoryDragEvent event) {
        if (event.getView().getTopInventory().getHolder() instanceof View) event.setCancelled(true);
    }

    @EventHandler
    public void close(InventoryCloseEvent event) {
        var id = event.getPlayer().getUniqueId();
        var view = views.get(id);
        if (view != null && view.inventory == event.getInventory()) views.remove(id);
    }

    public void closeAll() {
        for (var id : List.copyOf(views.keySet())) {
            var player = Bukkit.getPlayer(id);
            if (player != null) player.closeInventory();
        }
        views.clear();
    }

    private static final class View implements InventoryHolder {
        final UUID maid;
        final boolean voices;
        final int page;
        final List<String> ids;
        Inventory inventory;

        View(UUID maid, boolean voices, int page, List<String> ids) {
            this.maid = maid;
            this.voices = voices;
            this.page = page;
            this.ids = ids;
        }

        @Override
        public Inventory getInventory() { return inventory; }
    }
}
