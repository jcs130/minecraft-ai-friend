package city.qideng.commons;

import city.qideng.session.Session;
import io.papermc.paper.datacomponent.DataComponentTypes;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.nio.file.StandardOpenOption;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.Arrays;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import net.kyori.adventure.text.Component;
import org.bukkit.Bukkit;
import org.bukkit.GameMode;
import org.bukkit.Tag;
import org.bukkit.command.Command;
import org.bukkit.command.CommandExecutor;
import org.bukkit.command.CommandSender;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.inventory.*;
import org.bukkit.event.player.PlayerGameModeChangeEvent;
import org.bukkit.event.player.PlayerQuitEvent;
import org.bukkit.inventory.Inventory;
import org.bukkit.inventory.InventoryHolder;
import org.bukkit.inventory.ItemStack;
import org.bukkit.plugin.java.JavaPlugin;

/** One synchronous, owner-only inventory per connection. No item names or player names as keys. */
final class Packs implements Listener, CommandExecutor {
    private static final int SIZE = 54;
    private static final int DIGEST = 32;
    private static final int MAX_BYTES = 64 * 1024 * 1024;
    private static final String UNAVAILABLE = "大背包暂不可用，请联系管理员";
    private static final String NESTED = "大背包不接受嵌套容器";
    private final JavaPlugin plugin;
    private final Path folder;
    private final Map<UUID, Pack> active = new HashMap<>();
    private boolean stopping;

    Packs(JavaPlugin plugin) {
        this.plugin = plugin;
        folder = plugin.getDataFolder().toPath().resolve("packs");
    }

    private static boolean nested(ItemStack item) {
        if (item == null || item.isEmpty()) return false;
        if (Tag.ITEMS_SHULKER_BOXES.isTagged(item.getType()) || Tag.ITEMS_BUNDLES.isTagged(item.getType())
                || item.hasData(DataComponentTypes.BUNDLE_CONTENTS)
                || item.hasData(DataComponentTypes.CONTAINER_LOOT)) return true;
        var container = item.getData(DataComponentTypes.CONTAINER);
        return container != null && !container.contents().isEmpty();
    }

    private static final class Pack implements InventoryHolder {
        final Player owner;
        final UUID id;
        final Path file, pending;
        final Inventory inventory;
        byte[] previous;
        boolean opening;

        Pack(Player owner, Path folder) {
            this.owner = owner;
            id = owner.getUniqueId();
            file = folder.resolve(id + ".pack");
            pending = folder.resolve(id + ".pending");
            inventory = Bukkit.createInventory(this, SIZE, Component.text("栖灯大背包"));
        }

        @Override public Inventory getInventory() { return inventory; }

        private byte[] read() throws IOException {
            if (Files.notExists(file, LinkOption.NOFOLLOW_LINKS)) return null;
            if (!Files.isRegularFile(file, LinkOption.NOFOLLOW_LINKS) || Files.size(file) > MAX_BYTES)
                throw new IOException("invalid pack file");
            return Files.readAllBytes(file);
        }

        // Bind the native item array (including slot positions and all components) to this UUID.
        private byte[] hash(byte[] items) throws NoSuchAlgorithmException {
            var sha = MessageDigest.getInstance("SHA-256");
            sha.update(("QDP1/" + id).getBytes(java.nio.charset.StandardCharsets.US_ASCII));
            return sha.digest(items);
        }

        void load() throws IOException, NoSuchAlgorithmException {
            previous = read();
            if (previous == null) return;
            if (previous.length <= DIGEST) throw new IOException("truncated pack");
            var data = Arrays.copyOf(previous, previous.length - DIGEST);
            if (!MessageDigest.isEqual(hash(data), Arrays.copyOfRange(previous, data.length, previous.length)))
                throw new IOException("invalid pack checksum");
            var items = ItemStack.deserializeItemsFromBytes(data);
            if (items.length != SIZE || Arrays.stream(items).anyMatch(Packs::nested))
                throw new IOException("invalid pack contents");
            inventory.setContents(items);
        }

        void save() throws IOException, NoSuchAlgorithmException {
            var items = inventory.getContents();
            if (items.length != SIZE || Arrays.stream(items).anyMatch(Packs::nested))
                throw new IOException("invalid pack contents");
            var data = ItemStack.serializeItemsAsBytes(items);
            if (data.length > MAX_BYTES - DIGEST) throw new IOException("pack too large");
            var record = Arrays.copyOf(data, data.length + DIGEST);
            System.arraycopy(hash(data), 0, record, data.length, DIGEST);
            // A crash or failed write leaves .pending in place. Never replay the stale original.
            Files.write(pending, record, StandardOpenOption.WRITE, StandardOpenOption.TRUNCATE_EXISTING,
                StandardOpenOption.SYNC, LinkOption.NOFOLLOW_LINKS);
            if (!Arrays.equals(previous, read())) throw new IOException("pack changed while open");
            Files.move(pending, file, StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING);
        }
    }

    private boolean allowed(Player p) {
        return !stopping && Session.ready(p) && p.hasPermission("qideng.pack.use")
            && p.getGameMode() != GameMode.SPECTATOR;
    }

    private boolean current(Pack pack, Object viewer) {
        return viewer == pack.owner && active.get(pack.id) == pack && allowed(pack.owner);
    }

    private void failure(Player p, String operation, Exception error) {
        plugin.getLogger().severe("Pack " + operation + " failed for " + p.getUniqueId()
            + " (" + error.getClass().getSimpleName() + "). Preserve .pack and .pending for inspection.");
        if (p.isOnline()) p.sendMessage(UNAVAILABLE);
    }

    @Override public boolean onCommand(CommandSender sender, Command command, String label, String[] args) {
        if (!(sender instanceof Player p) || !allowed(p)) {
            sender.sendMessage("当前不能使用大背包");
        } else if (args.length > 1 || (args.length == 1 && !args[0].equalsIgnoreCase("open"))) {
            p.sendMessage("用法 /backpack [open]");
        } else if (active.containsKey(p.getUniqueId())) {
            p.sendMessage("大背包已经打开");
        } else if (p.getOpenInventory().getType() != InventoryType.CRAFTING || !p.getItemOnCursor().isEmpty()) {
            p.sendMessage("请先关闭其他界面并清空光标");
        } else {
            try {
                Files.createDirectories(folder);
                var pack = new Pack(p, folder);
                // Exclusive reservation, including across process restarts. Never truncate an old marker.
                Files.createFile(pack.pending);
                try {
                    pack.load();
                } catch (Exception error) {
                    Files.delete(pack.pending);
                    throw error;
                }
                active.put(pack.id, pack);
                pack.opening = true;
                try {
                    var view = p.openInventory(pack.inventory);
                    if (view == null || view.getTopInventory().getHolder() != pack) {
                        if (active.remove(pack.id, pack)) Files.delete(pack.pending);
                        p.sendMessage("大背包未能打开");
                    } else {
                        p.sendMessage("大背包已打开");
                    }
                } catch (Exception error) {
                    active.remove(pack.id, pack);
                    throw error;
                } finally {
                    pack.opening = false;
                }
            } catch (Exception error) {
                failure(p, "open", error);
            }
        }
        return true;
    }

    @EventHandler(priority = EventPriority.HIGHEST, ignoreCancelled = true)
    public void opened(InventoryOpenEvent e) {
        if (e.getInventory().getHolder() instanceof Pack pack && (!pack.opening || !current(pack, e.getPlayer())))
            e.setCancelled(true);
    }

    @EventHandler(priority = EventPriority.HIGHEST, ignoreCancelled = true)
    public void click(InventoryClickEvent e) {
        if (!(e.getInventory().getHolder() instanceof Pack pack)) return;
        if (!current(pack, e.getWhoClicked()) || e.getAction() == InventoryAction.CLONE_STACK
                || e.getAction() == InventoryAction.UNKNOWN || e.getClick().isCreativeAction()) {
            e.setCancelled(true);
            return;
        }
        int key = e.getHotbarButton();
        var inv = pack.owner.getInventory();
        if (nested(e.getCursor()) || nested(e.getCurrentItem()) || (key >= 0 && nested(inv.getItem(key)))
                || (e.getClick() == ClickType.SWAP_OFFHAND && nested(inv.getItemInOffHand()))) {
            e.setCancelled(true);
            pack.owner.sendMessage(NESTED);
        }
    }

    @EventHandler(priority = EventPriority.HIGHEST, ignoreCancelled = true)
    public void drag(InventoryDragEvent e) {
        if (!(e.getInventory().getHolder() instanceof Pack pack)) return;
        if (!current(pack, e.getWhoClicked())) e.setCancelled(true);
        else if (nested(e.getOldCursor()) || e.getNewItems().values().stream().anyMatch(Packs::nested)) {
            e.setCancelled(true);
            pack.owner.sendMessage(NESTED);
        }
    }

    @EventHandler(ignoreCancelled = true)
    public void move(InventoryMoveItemEvent e) {
        if (e.getSource().getHolder() instanceof Pack || e.getDestination().getHolder() instanceof Pack)
            e.setCancelled(true);
    }

    private void finish(Pack pack) {
        if (!active.remove(pack.id, pack)) return;
        try {
            pack.save();
            if (!stopping && pack.owner.isOnline()) pack.owner.sendMessage("大背包已保存");
        } catch (Exception error) {
            failure(pack.owner, "save", error);
        }
    }

    @EventHandler(priority = EventPriority.MONITOR)
    public void closed(InventoryCloseEvent e) {
        if (e.getInventory().getHolder() instanceof Pack pack && pack.owner == e.getPlayer()) finish(pack);
    }

    @EventHandler(priority = EventPriority.MONITOR)
    public void quit(PlayerQuitEvent e) {
        var pack = active.get(e.getPlayer().getUniqueId());
        if (pack != null && pack.owner == e.getPlayer()) finish(pack);
    }

    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void mode(PlayerGameModeChangeEvent e) {
        if (e.getNewGameMode() == GameMode.SPECTATOR && active.containsKey(e.getPlayer().getUniqueId()))
            e.getPlayer().closeInventory();
    }

    void shutdown() {
        stopping = true;
        for (var pack : List.copyOf(active.values())) {
            try {
                if (pack.owner.getOpenInventory().getTopInventory().getHolder() == pack)
                    pack.owner.closeInventory();
            } catch (RuntimeException error) {
                failure(pack.owner, "close", error);
            } finally {
                finish(pack);
            }
        }
    }
}
