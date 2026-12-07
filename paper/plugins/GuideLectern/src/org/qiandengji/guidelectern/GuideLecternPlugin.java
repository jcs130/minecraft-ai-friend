package org.qiandengji.guidelectern;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.List;
import net.kyori.adventure.text.Component;
import org.bukkit.ChatColor;
import org.bukkit.Material;
import org.bukkit.NamespacedKey;
import org.bukkit.block.Block;
import org.bukkit.block.Lectern;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.block.Action;
import org.bukkit.event.player.PlayerInteractEvent;
import org.bukkit.event.player.PlayerTakeLecternBookEvent;
import org.bukkit.inventory.EquipmentSlot;
import org.bukkit.inventory.ItemStack;
import org.bukkit.inventory.meta.BookMeta;
import org.bukkit.plugin.java.JavaPlugin;

public final class GuideLecternPlugin extends JavaPlugin implements Listener {
    private static final NamespacedKey WORLD = NamespacedKey.minecraft("overworld");
    private static final int X = -1101;
    private static final int Y = 65;
    private static final int Z = -601;
    private static final String TITLE = "千灯纪新手指引";
    private static final String AUTHOR = "千灯纪";
    private List<String> fallbackPages;

    @Override
    public void onEnable() {
        try (var source = getResource("guide-pages.txt")) {
            if (source == null) throw new IOException("Missing written guide");
            var content = new String(source.readAllBytes(), StandardCharsets.UTF_8).strip();
            fallbackPages = List.of(content.split("\\R---\\R"));
            if (fallbackPages.size() < 2 || fallbackPages.stream().anyMatch(String::isBlank)) {
                throw new IOException("Invalid written guide pages");
            }
        } catch (IOException error) {
            throw new IllegalStateException("Cannot load the public beginner guide", error);
        }
        getServer().getPluginManager().registerEvents(this, this);
    }

    @EventHandler(priority = EventPriority.HIGHEST)
    public void read(PlayerInteractEvent event) {
        if (event.getAction() != Action.RIGHT_CLICK_BLOCK || event.getHand() != EquipmentSlot.HAND
                || event.getPlayer().isSneaking() || !isGuideLectern(event.getClickedBlock())) return;
        if (!(event.getClickedBlock().getState() instanceof Lectern desk)) return;
        ItemStack original = desk.getInventory().getItem(0);
        if (!isGuideBook(original)) return;
        event.setCancelled(true);
        openGuide(event.getPlayer(), original);
    }

    private void openGuide(Player player, ItemStack original) {
        ItemStack readingCopy = original.clone();
        BookMeta meta = (BookMeta) readingCopy.getItemMeta();
        meta.setTitle(TITLE);
        meta.setAuthor(AUTHOR);
        meta.displayName(Component.text(TITLE));
        boolean staleGuide = !meta.hasPages()
                || meta.getPages().stream().anyMatch(page -> page != null && page.contains("阿晴"));
        if (staleGuide) meta.setPages(fallbackPages);
        readingCopy.setItemMeta(meta);
        getServer().getScheduler().runTask(this, () -> {
            if (player.isOnline() && player.getWorld().getKey().equals(WORLD)) player.openBook(readingCopy);
        });
    }

    @EventHandler(priority = EventPriority.HIGHEST)
    public void preventTakingGuide(PlayerTakeLecternBookEvent event) {
        if (event.getLectern() instanceof Lectern desk
                && isGuideLectern(desk.getBlock()) && isGuideBook(desk.getInventory().getItem(0))) {
            event.setCancelled(true);
        }
    }

    private static boolean isGuideLectern(Block block) {
        return block != null && block.getType() == Material.LECTERN
                && block.getWorld().getKey().equals(WORLD)
                && block.getX() == X && block.getY() == Y && block.getZ() == Z;
    }

    private static boolean isGuideBook(ItemStack book) {
        return book != null && book.getType() == Material.WRITTEN_BOOK && book.getAmount() == 1
                && book.getItemMeta() instanceof BookMeta meta
                && meta.hasTitle() && meta.hasAuthor()
                && TITLE.equals(ChatColor.stripColor(meta.getTitle()))
                && AUTHOR.equals(ChatColor.stripColor(meta.getAuthor()));
    }
}
