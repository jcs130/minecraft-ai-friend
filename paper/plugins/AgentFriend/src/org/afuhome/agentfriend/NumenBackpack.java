package org.afuhome.agentfriend;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import it.unimi.dsi.fastutil.ints.Int2ObjectMaps;
import net.minecraft.network.protocol.game.ServerboundContainerClickPacket;
import net.minecraft.server.level.ServerPlayer;
import net.minecraft.world.inventory.AbstractContainerMenu;
import net.minecraft.world.inventory.ClickType;
import net.minecraft.world.inventory.Slot;
import org.bukkit.Bukkit;
import org.bukkit.Material;
import org.bukkit.craftbukkit.entity.CraftPlayer;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.inventory.InventoryOpenEvent;
import org.bukkit.event.inventory.InventoryType;
import org.bukkit.event.player.PlayerQuitEvent;
import org.bukkit.inventory.Inventory;
import org.bukkit.inventory.ItemStack;

import java.io.IOException;
import java.nio.channels.FileChannel;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardOpenOption;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Set;
import java.util.Map;
import java.util.TreeSet;
import java.util.UUID;
import java.util.regex.Pattern;

/** One item per hosted practice request, through the real Minepacks window and click pipeline. */
final class NumenBackpack implements Listener {
    private static final Pattern REQUEST_ID = Pattern.compile("[A-Za-z0-9_-]{8,48}");
    private static final Pattern ITEM_ID = Pattern.compile("minecraft:[a-z0-9_]{1,80}");
    private static final String INTERNAL_PENDING = ".pending.json";
    private final AgentFriendPlugin plugin;
    private final Path root;
    private final Map<UUID, Request> active = new HashMap<>();
    private final Set<Request> applying = new HashSet<>();

    private record Request(Player player, String id, String operation, String item, Material material) {}
    private record Selection(int from, int to) {}

    NumenBackpack(AgentFriendPlugin plugin) {
        this.plugin = plugin;
        root = plugin.getDataFolder().toPath().resolve("numen-backpack");
        Bukkit.getPluginManager().registerEvents(this, plugin);
    }

    void command(Player player, String[] args) {
        String[] words = java.util.Arrays.stream(args).filter(word -> !word.equals("--json")).toArray(String[]::new);
        String action = words.length < 3 ? "status" : words[2];
        if (action.equals("status") && words.length <= 3) {
            status(player);
            return;
        }
        if (action.equals("result") && words.length == 4 && REQUEST_ID.matcher(words[3]).matches()) {
            try {
                JsonObject value = read(receiptFile(player, words[3]));
                if (value == null) {
                    JsonObject pending = read(owner(player).resolve(INTERNAL_PENDING));
                    if (pending != null && words[3].equals(text(pending, "requestId"))) value = pendingView(player, pending);
                }
                send(player, value == null ? reply(player, words[3], "result", "", "unknown", "unrecorded") : value);
            } catch (IOException | RuntimeException error) {
                send(player, reply(player, words[3], "result", "", "unknown", "receipt_unavailable"));
            }
            return;
        }
        if ((!action.equals("deposit") && !action.equals("retrieve")) || words.length != 5
                || !REQUEST_ID.matcher(words[3]).matches() || !ITEM_ID.matcher(words[4]).matches()) {
            send(player, reply(player, "", action, "", "rejected", "invalid_arguments"));
            return;
        }
        String item = words[4];
        Material material = Material.matchMaterial(item);
        if (material == null || !material.getKey().toString().equals(item) || !material.isItem() || material.isAir() || material.getMaxStackSize() < 2) {
            send(player, reply(player, words[3], action, item, "rejected", "ordinary_item_required"));
            return;
        }
        Request request = new Request(player, words[3], action, item, material);
        try {
            if (TextBubbleManager.hostedNpcOwner(player) == null) {
                send(player, reply(request, "rejected", "hosted_body_required"));
                return;
            }
            Path path = owner(player);
            JsonObject prior = read(receiptFile(player, request.id()));
            if (prior != null) {
                send(player, sameIntent(request, prior) ? prior : reply(request, "rejected", "request_id_conflict"));
                return;
            }
            JsonObject pending = read(path.resolve(INTERNAL_PENDING));
            if (pending != null) {
                String priorId = text(pending, "requestId");
                if (!REQUEST_ID.matcher(priorId).matches()) throw new IOException("invalid pending request");
                if (priorId.equals(request.id())) {
                    send(player, sameIntent(request, pending) ? pendingView(player, pending)
                            : reply(request, "rejected", "request_id_conflict"));
                    return;
                }
                if (read(receiptFile(player, priorId)) == null) {
                    JsonObject blocked = reply(request, "rejected", "reconcile_previous_request");
                    blocked.addProperty("previousRequestId", priorId);
                    send(player, blocked);
                    return;
                }
            }
            String unavailable = unavailable(player);
            if (unavailable == null && !ownInventoryMenu(player)) unavailable = "close_current_window";
            if (unavailable == null && !player.getItemOnCursor().getType().isAir()) unavailable = "clear_cursor";
            if (unavailable != null) {
                JsonObject denied = reply(request, "rejected", unavailable);
                write(receiptFile(player, request.id()), denied);
                send(player, denied);
                return;
            }
            JsonObject admitted = reply(request, "accepted", "opening_minepacks");
            write(path.resolve(INTERNAL_PENDING), admitted);
            active.put(player.getUniqueId(), request);
            Bukkit.getScheduler().runTaskLater(plugin, () -> {
                if (live(request)) finish(request, reply(request, "rejected", "minepacks_window_not_opened"));
            }, 60L);
            if (player.performCommand("minepacks:backpack open")) send(player, admitted);
            else finish(request, reply(request, "rejected", "minepacks_open_command_unavailable"));
        } catch (IOException | RuntimeException error) {
            plugin.getLogger().warning("Minepacks practice journal unavailable: " + error.getClass().getSimpleName());
            send(player, reply(request, "unknown", "receipt_unavailable"));
        }
    }

    private void status(Player player) {
        String unavailable = unavailable(player);
        JsonObject out = reply(player, "", "status", "", "completed", "observed");
        out.addProperty("eligible", unavailable == null);
        if (unavailable != null) out.addProperty("blockedBy", unavailable);
        out.addProperty("ownWindowOpen", MinepacksScope.owns(player, player.getOpenInventory().getTopInventory(), false));
        JsonObject proofs = new JsonObject();
        for (String id : new String[]{"backpack_open", "backpack_deposit", "backpack_reopen", "backpack_retrieve"}) {
            proofs.addProperty(id, plugin.featureTutorials().verified(player, id));
        }
        out.add("proofs", proofs);
        TreeSet<String> carried = new TreeSet<>();
        for (ItemStack item : player.getInventory().getStorageContents()) {
            if (ordinary(item)) carried.add(item.getType().getKey().toString());
        }
        JsonArray choices = new JsonArray();
        carried.stream().limit(12).forEach(choices::add);
        out.add("carriedPlainItemIds", choices);
        try {
            JsonObject pending = read(owner(player).resolve(INTERNAL_PENDING));
            if (pending != null) {
                String id = text(pending, "requestId");
                if (REQUEST_ID.matcher(id).matches()) {
                    JsonObject last = read(receiptFile(player, id));
                    if (last == null) out.add("pending", pendingView(player, pending));
                    else out.add("lastPractice", last);
                }
            }
        } catch (IOException | RuntimeException error) {
            out.addProperty("journalAvailable", false);
        }
        send(player, out);
    }

    private String unavailable(Player player) {
        if (TextBubbleManager.hostedNpcOwner(player) == null) return "hosted_body_required";
        if (!plugin.nativeRpgMayAct(player)) return "body_unavailable";
        if (!player.hasPermission("backpack.use")) return "backpack_permission_required";
        if (!plugin.featureTutorials().enrolled(player)) return "practice_enrollment_required";
        if (!Bukkit.getPluginManager().isPluginEnabled("Minepacks")) return "minepacks_unavailable";
        return null;
    }

    @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
    public void opened(InventoryOpenEvent event) {
        if (!(event.getPlayer() instanceof Player player)) return;
        Request request = active.get(player.getUniqueId());
        if (request == null || !MinepacksScope.owns(player, event.getInventory(), true)) return;
        Inventory opened = event.getInventory();
        Bukkit.getScheduler().runTask(plugin, () -> {
            if (!live(request)) return;
            applying.add(request);
            try {
                transfer(request, opened);
            } catch (RuntimeException error) {
                plugin.getLogger().warning("Minepacks practice outcome could not be verified: " + error.getClass().getSimpleName());
                finish(request, reply(request, "unknown", "transfer_not_conserved"));
            } finally {
                applying.remove(request);
            }
        });
    }

    @EventHandler(priority = EventPriority.MONITOR)
    public void disconnected(PlayerQuitEvent event) {
        Request request = active.get(event.getPlayer().getUniqueId());
        if (request == null) return;
        finish(request, applying.contains(request) ? reply(request, "unknown", "body_disconnected_during_transfer")
                : reply(request, "rejected", "body_disconnected_before_transfer"));
    }

    private boolean live(Request request) {
        return active.get(request.player().getUniqueId()) == request;
    }

    private void transfer(Request request, Inventory opened) {
        if (!live(request)) return;
        Player player = request.player();
        if (unavailable(player) != null || !opened.equals(player.getOpenInventory().getTopInventory())
                || !MinepacksScope.owns(player, opened, true) || opened.getViewers().size() != 1
                || opened.getViewers().getFirst() != player || !(player instanceof CraftPlayer craft)) {
            finish(request, reply(request, "rejected", "owner_window_changed"));
            return;
        }
        ServerPlayer handle = craft.getHandle();
        AbstractContainerMenu menu = handle.containerMenu;
        if (menu == handle.inventoryMenu || !menu.getCarried().isEmpty() || handle.connection == null
                || handle.connection.player != handle || !menu.stillValid(handle)) {
            finish(request, reply(request, "rejected", "owner_window_changed"));
            return;
        }
        boolean putting = request.operation().equals("deposit");
        Map<String, Integer> beforeBag = FeatureTutorials.items(opened.getContents());
        Map<String, Integer> beforeBody = FeatureTutorials.playerItems(player);
        String fingerprint = FeatureTutorials.itemFingerprint(new ItemStack(request.material()));
        Selection selection = select(handle, menu, request.material(), putting);
        String denied = selection == null ? "plain_item_or_destination_space_missing" : null;
        if (!putting && !plugin.featureTutorials().hasDepositCredit(player, fingerprint)) denied = "practice_deposit_required";
        boolean attempted = false;
        boolean uncertain = false;
        try {
            if (denied == null) {
                int amount = menu.getSlot(selection.from()).getItem().getCount();
                attempted = true;
                click(handle, menu, selection.from(), 0);
                if (handle.containerMenu == menu && menu.getCarried().getCount() == amount) {
                    click(handle, menu, selection.to(), 1);
                    if (handle.containerMenu == menu && !menu.getCarried().isEmpty()) click(handle, menu, selection.from(), 0);
                }
            }
        } catch (RuntimeException error) {
            uncertain = true;
        }
        if (handle.containerMenu == menu) player.closeInventory();
        else if (attempted) uncertain = true;
        Map<String, Integer> afterBag = FeatureTutorials.items(opened.getContents());
        Map<String, Integer> afterBody = FeatureTutorials.playerItems(player);
        int bagDelta = putting ? 1 : -1;
        boolean conserved = changedExactly(beforeBag, afterBag, fingerprint, bagDelta)
                && changedExactly(beforeBody, afterBody, fingerprint, -bagDelta);
        JsonObject out;
        if (!uncertain && attempted && conserved && ownInventoryMenu(player) && player.getItemOnCursor().getType().isAir()) {
            out = reply(request, "completed", "verified_native_transfer");
            out.addProperty("moved", 1);
            out.addProperty("bagCount", afterBag.getOrDefault(fingerprint, 0));
            out.addProperty("carriedCount", afterBody.getOrDefault(fingerprint, 0));
            out.addProperty("proofVerified", plugin.featureTutorials().verified(player, putting ? "backpack_deposit" : "backpack_retrieve"));
        } else if (!uncertain && beforeBag.equals(afterBag) && beforeBody.equals(afterBody) && player.getItemOnCursor().getType().isAir()) {
            out = reply(request, "rejected", denied == null ? "native_click_denied" : denied);
        } else {
            out = reply(request, "unknown", "transfer_not_conserved");
        }
        finish(request, out);
    }

    private static Selection select(ServerPlayer player, AbstractContainerMenu menu, Material material, boolean putting) {
        var plain = org.bukkit.craftbukkit.inventory.CraftItemStack.asNMSCopy(new ItemStack(material));
        int source = -1, target = -1;
        for (int index = 0; index < menu.slots.size(); index++) {
            Slot slot = menu.getSlot(index);
            boolean body = slot.container == player.getInventory();
            var item = slot.getItem();
            boolean same = !item.isEmpty() && net.minecraft.world.item.ItemStack.isSameItemSameComponents(item, plain);
            if (body == putting && source < 0 && same && slot.mayPickup(player)) source = index;
            if (body != putting && target < 0 && (item.isEmpty() || same)
                    && slot.mayPlace(plain) && item.getCount() < slot.getMaxStackSize(plain)) target = index;
        }
        return source >= 0 && target >= 0 ? new Selection(source, target) : null;
    }

    private static void click(ServerPlayer player, AbstractContainerMenu menu, int slot, int button) {
        if (player.containerMenu != menu) throw new IllegalStateException("owner window changed");
        player.connection.handleContainerClick(new ServerboundContainerClickPacket(menu.containerId, menu.getStateId(),
                slot, button, ClickType.PICKUP, menu.getCarried().copy(), Int2ObjectMaps.emptyMap()));
    }

    static boolean changedExactly(Map<String, Integer> before, Map<String, Integer> after, String item, int delta) {
        int count = before.getOrDefault(item, 0) + delta;
        if (count < 0) return false;
        Map<String, Integer> expected = new HashMap<>(before);
        if (count == 0) expected.remove(item);
        else expected.put(item, count);
        return expected.equals(after);
    }

    private static boolean ordinary(ItemStack item) {
        return item != null && !item.getType().isAir() && item.getType().getMaxStackSize() >= 2
                && item.isSimilar(new ItemStack(item.getType()));
    }

    private static boolean ownInventoryMenu(Player player) {
        InventoryType type = player.getOpenInventory().getTopInventory().getType();
        return type == InventoryType.CRAFTING || type == InventoryType.PLAYER;
    }

    private void finish(Request request, JsonObject out) {
        if (!active.remove(request.player().getUniqueId(), request)) return;
        try {
            if (!text(out, "status").equals("unknown")) write(receiptFile(request.player(), request.id()), out);
        } catch (IOException error) {
            plugin.getLogger().warning("Minepacks practice terminal receipt could not be saved: " + error.getClass().getSimpleName());
            out = reply(request, "unknown", "receipt_unavailable");
        }
        if (request.player().isOnline()) send(request.player(), out);
    }

    private JsonObject pendingView(Player player, JsonObject value) {
        JsonObject out = value.deepCopy();
        Request request = active.get(player.getUniqueId());
        if (request == null || !request.id().equals(text(value, "requestId"))) {
            out.addProperty("status", "unknown");
            out.addProperty("reason", "original_transfer_unverified");
        }
        return out;
    }

    private static boolean sameIntent(Request request, JsonObject value) {
        return request.id().equals(text(value, "requestId")) && request.operation().equals(text(value, "operation"))
                && request.item().equals(text(value, "itemId"));
    }

    private Path owner(Player player) {
        return root.resolve(player.getUniqueId().toString());
    }

    private Path receiptFile(Player player, String id) {
        return owner(player).resolve(DurableConfigFiles.sha(id.getBytes(StandardCharsets.UTF_8)) + ".json");
    }

    private static JsonObject read(Path path) throws IOException {
        if (Files.notExists(path)) return null;
        return JsonParser.parseString(Files.readString(path)).getAsJsonObject();
    }

    private static void write(Path path, JsonObject receipt) throws IOException {
        Files.createDirectories(path.getParent());
        Path temporary = Files.createTempFile(path.getParent(), ".receipt-", ".tmp");
        try {
            Files.writeString(temporary, receipt.toString());
            try (FileChannel channel = FileChannel.open(temporary, StandardOpenOption.WRITE)) {
                channel.force(true);
            }
            DurableFileMove.replace(temporary, path);
        } finally {
            Files.deleteIfExists(temporary);
        }
    }

    private static JsonObject reply(Request request, String status, String reason) {
        return reply(request.player(), request.id(), request.operation(), request.item(), status, reason);
    }

    private static JsonObject reply(Player player, String id, String operation, String item, String status, String reason) {
        JsonObject out = new JsonObject();
        out.addProperty("schemaVersion", 1);
        out.addProperty("scope", "minepacks_self");
        out.addProperty("playerUuid", player.getUniqueId().toString());
        out.addProperty("requestId", id);
        out.addProperty("operation", operation.length() > 20 ? "invalid" : operation);
        out.addProperty("itemId", item);
        out.addProperty("status", status);
        out.addProperty("reason", reason);
        return out;
    }

    private static String text(JsonObject value, String key) {
        return value.has(key) ? value.get(key).getAsString() : "";
    }

    private static void send(Player player, JsonObject value) {
        player.sendMessage("MC_BACKPACK " + value);
    }
}
