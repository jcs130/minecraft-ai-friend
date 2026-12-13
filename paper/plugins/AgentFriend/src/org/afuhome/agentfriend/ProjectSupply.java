package org.afuhome.agentfriend;

import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.channels.FileChannel;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardOpenOption;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import org.bukkit.Bukkit;
import org.bukkit.GameMode;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.configuration.ConfigurationSection;
import org.bukkit.entity.Player;
import org.bukkit.inventory.ItemStack;

/** Voluntary deposits to project escrow. The registered public chest is the in-game delivery point. */
final class ProjectSupply {
    private static final int MAX_RECEIPTS = 256;
    private static final long MAX_BYTES = 512 * 1024;
    private static final String DESTINATION = "project_escrow";

    record Config(String category, int x, int y, int z, Material material) {
        static Config parse(ConfigurationSection task) {
            if (!task.contains("supply")) return null;
            ConfigurationSection row = task.getConfigurationSection("supply");
            if (row == null || !row.getKeys(false).equals(Set.of("category", "at", "material"))
                    || !"project".equals(task.getString("scope")))
                throw new IllegalArgumentException("supply requires a project and category/at/material");
            String category = row.getString("category", "");
            Material material = Material.matchMaterial(row.getString("material", ""));
            List<?> points = row.getList("at", List.of());
            if (!GuildSharedStorage.IDS.contains(category) || material != Material.COBBLESTONE || points.size() != 3)
                throw new IllegalArgumentException("supply requires one registered chest and COBBLESTONE");
            return new Config(category, coordinate(points.get(0)), coordinate(points.get(1)),
                    coordinate(points.get(2)), material);
        }

        private static int coordinate(Object value) {
            if (!(value instanceof Number n) || !Double.isFinite(n.doubleValue()) || n.doubleValue() != n.intValue())
                throw new IllegalArgumentException("supply at requires three block integers");
            return n.intValue();
        }
    }

    record Active(Config config, String runId, String site) { }

    private final AgentFriendPlugin plugin;
    private final Path directory;

    ProjectSupply(AgentFriendPlugin plugin) {
        this.plugin = plugin;
        directory = plugin.getDataFolder().toPath().resolve("project-supply");
    }

    void command(Player player, TaskMarketManager market, String[] args) {
        String action = args.length > 3 ? args[3] : "";
        String task = args.length > 4 ? args[4] : "";
        int expectedLength = switch (action) {
            case "status" -> 5;
            case "receipt" -> 6;
            case "deliver" -> 7;
            default -> 0;
        };
        if (args.length != expectedLength || !task.matches("tm_[a-z0-9_]{2,40}")) {
            send(player, response(action, "denied", "invalid_request"));
            return;
        }
        UUID actor = player.getUniqueId();
        if (!Bukkit.isPrimaryThread() || Bukkit.getPlayer(actor) != player || ResidentCli.isResident(actor)
                || plugin.isObserver(player)) {
            send(player, response(action, "denied", "player_connection_required"));
            return;
        }

        UUID request = expectedLength >= 6 ? uuid(args[expectedLength - 1]) : null;
        UUID requestedRun = expectedLength == 7 ? uuid(args[5]) : null;
        if ((expectedLength >= 6 && request == null) || (expectedLength == 7 && requestedRun == null)) {
            send(player, response(action, "denied", "invalid_request_id"));
            return;
        }

        try {
            Path file = directory.resolve(actor + ".json");
            JsonObject receipts = load(file);
            String key = request == null ? "" : request.toString();
            if (request != null && receipts.has(key)) {
                JsonObject previous = receipts.getAsJsonObject(key);
                if (!task.equals(string(previous, "taskId"))
                        || requestedRun != null && !requestedRun.toString().equals(string(previous, "runId"))) {
                    send(player, response(action, "denied", "request_conflict"));
                    return;
                }
                send(player, forClient(previous, action));
                return;
            }
            if (action.equals("receipt")) {
                JsonObject absent = response(action, "unknown", "original_request_not_found");
                absent.addProperty("taskId", task);
                absent.addProperty("requestId", key);
                send(player, absent);
                return;
            }

            Active active = market.activeSupply(player, task);
            if (active == null || requestedRun != null && !requestedRun.toString().equals(active.runId())) {
                send(player, response(action, "denied", "active_site_reservation_required"));
                return;
            }
            Config config = active.config();
            GuildSharedStorage.RegisteredChest chest = plugin.guildShared().projectSupplyChest(
                    config.category(), config.x(), config.y(), config.z());
            if (chest == null) {
                send(player, response(action, "denied", "registered_delivery_box_unavailable"));
                return;
            }
            if (!plugin.lands().allows(player, "container", chest.left())
                    || !plugin.lands().allows(player, "container", chest.right())) {
                send(player, response(action, "denied", "delivery_box_access_denied"));
                return;
            }

            int balance = balance(receipts, active.runId());
            JsonObject row = response(action, "available", "project_delivery_point");
            row.addProperty("taskId", task);
            row.addProperty("runId", active.runId());
            row.addProperty("siteId", active.site());
            row.addProperty("actorUuid", actor.toString());
            row.addProperty("itemId", config.material().getKey().toString());
            row.addProperty("quantity", 1);
            row.addProperty("destination", DESTINATION);
            row.addProperty("escrowBalance", balance);
            location(row, chest.anchor());
            if (action.equals("status")) {
                if (unresolved(receipts)) result(row, "unknown", "original_supply_unresolved");
                send(player, row);
                return;
            }

            row.addProperty("requestId", key);
            String denial = deliveryDenial(player, chest, receipts);
            if (denial != null) {
                send(player, result(row, "denied", denial));
                return;
            }
            deliver(player, file, receipts, row, config.material(), balance);
        } catch (IOException | IllegalStateException | IllegalArgumentException error) {
            plugin.getLogger().warning("Project supply receipt unavailable actor=" + actor + " request=" + request
                    + " error=" + error.getClass().getSimpleName());
            JsonObject unavailable = response(action, "unknown", "receipt_or_save_unverified");
            unavailable.addProperty("taskId", task);
            if (request != null) unavailable.addProperty("requestId", request.toString());
            send(player, unavailable);
        }
    }

    private String deliveryDenial(Player player, GuildSharedStorage.RegisteredChest chest, JsonObject receipts) {
        if (player.getGameMode() != GameMode.SURVIVAL) return "survival_required";
        Location anchor = chest.anchor();
        if (!anchor.getWorld().equals(player.getWorld())
                || player.getLocation().distanceSquared(anchor.clone().add(0.5, 0.5, 0.5)) > 36)
            return "approach_delivery_box";
        String blocker = plugin.inventoryTidy().blocker(player);
        if (blocker != null) return blocker;
        if (InventoryBatch.unresolved(plugin, player.getUniqueId())) return "inventory_transfer_unresolved";
        if (unresolved(receipts)) return "original_supply_unresolved";
        if (receipts.size() >= MAX_RECEIPTS) return "supply_receipt_capacity";
        return null;
    }

    private void deliver(Player player, Path file, JsonObject receipts, JsonObject row, Material material, int balance) throws IOException {
        ItemStack plain = new ItemStack(material);
        ItemStack[] storage = player.getInventory().getStorageContents();
        int first = -1, total = 0;
        for (int i = 0; i < storage.length; i++) {
            ItemStack stack = storage[i];
            if (stack == null || !stack.isSimilar(plain) || stack.getAmount() <= 0) continue;
            if (first < 0) first = i;
            total += stack.getAmount();
        }
        if (first < 0) {
            send(player, result(row, "denied", "plain_material_missing"));
            return;
        }
        ItemStack before = storage[first];
        ItemStack after = before.getAmount() == 1 ? null : before.asQuantity(before.getAmount() - 1);
        String request = string(row, "requestId");
        String witness = UUID.randomUUID().toString();
        JsonObject prepared = result(row.deepCopy(), "prepared", "waiting_for_player_save");
        prepared.addProperty("sourceSlot", first);
        prepared.addProperty("sourceStackBefore", before.getAmount());
        prepared.addProperty("sourceStackAfter", after == null ? 0 : after.getAmount());
        prepared.addProperty("sourceBefore", total);
        prepared.addProperty("escrowBefore", balance);
        prepared.addProperty("saveWitness", witness);
        receipts.add(request, prepared);
        persist(file, receipts);

        player.getInventory().setItem(first, after);
        ItemStack live = player.getInventory().getItem(first);
        boolean matches = after == null ? live == null || live.getType().isAir() : after.equals(live);
        if (!matches) throw new IOException("source_slot_readback_mismatch");
        try {
            InventoryTidy.saveBag(plugin, player, witness);
        } catch (Exception failure) {
            throw new IOException("player_save_unverified", failure);
        }

        JsonObject completed = result(prepared.deepCopy(), "completed", "durable_escrow_received");
        completed.addProperty("sourceAfter", total - 1);
        completed.addProperty("escrowAfter", balance + 1);
        completed.addProperty("escrowBalance", balance + 1);
        completed.addProperty("completedAtMs", System.currentTimeMillis());
        receipts.add(request, completed);
        persist(file, receipts);
        player.updateInventory();
        send(player, forClient(completed, "deliver"));
    }

    private static boolean unresolved(JsonObject receipts) {
        return receipts.entrySet().stream()
                .anyMatch(e -> "prepared".equals(string(e.getValue().getAsJsonObject(), "status")));
    }

    private static int balance(JsonObject receipts, String run) {
        return (int) receipts.entrySet().stream().map(e -> e.getValue().getAsJsonObject())
                .filter(row -> "completed".equals(string(row, "status")) && run.equals(string(row, "runId"))).count();
    }

    private static JsonObject load(Path file) throws IOException {
        if (Files.notExists(file)) return new JsonObject();
        if (Files.size(file) > MAX_BYTES) throw new IOException("project_supply_ledger_too_large");
        JsonElement parsed;
        try {
            parsed = JsonParser.parseString(Files.readString(file, StandardCharsets.UTF_8));
        } catch (RuntimeException invalid) {
            throw new IOException("project_supply_ledger_invalid", invalid);
        }
        if (!parsed.isJsonObject()) throw new IOException("project_supply_ledger_invalid");
        JsonObject receipts = parsed.getAsJsonObject();
        if (receipts.size() > MAX_RECEIPTS) throw new IOException("project_supply_ledger_too_large");
        for (var item : receipts.entrySet()) {
            if (!item.getValue().isJsonObject()) throw new IOException("project_supply_ledger_invalid");
            JsonObject row = item.getValue().getAsJsonObject();
            if (uuid(item.getKey()) == null || !item.getKey().equals(string(row, "requestId"))
                    || uuid(string(row, "runId")) == null || !Set.of("prepared", "completed").contains(string(row, "status")))
                throw new IOException("project_supply_ledger_invalid");
        }
        return receipts;
    }

    private static void persist(Path file, JsonObject receipts) throws IOException {
        Files.createDirectories(file.getParent());
        Path temp = Files.createTempFile(file.getParent(), "supply-", ".tmp");
        try {
            try (var out = FileChannel.open(temp, StandardOpenOption.WRITE)) {
                ByteBuffer bytes = StandardCharsets.UTF_8.encode(receipts.toString());
                while (bytes.hasRemaining()) out.write(bytes);
                out.force(true);
            }
            DurableFileMove.replace(temp, file);
        } finally {
            Files.deleteIfExists(temp);
        }
    }

    private static JsonObject forClient(JsonObject stored, String action) {
        JsonObject row = stored.deepCopy();
        row.remove("saveWitness");
        row.addProperty("action", action);
        if ("prepared".equals(string(stored, "status"))) result(row, "unknown", "original_supply_unresolved");
        return row;
    }

    private static void location(JsonObject row, Location at) {
        row.addProperty("world", at.getWorld().getKey().toString());
        row.addProperty("x", at.getBlockX());
        row.addProperty("y", at.getBlockY());
        row.addProperty("z", at.getBlockZ());
    }

    private static JsonObject response(String action, String status, String reason) {
        JsonObject row = new JsonObject();
        row.addProperty("schemaVersion", 1);
        row.addProperty("type", "project_supply");
        row.addProperty("action", action);
        return result(row, status, reason);
    }

    private static JsonObject result(JsonObject row, String status, String reason) {
        row.addProperty("status", status);
        row.addProperty("reason", reason);
        return row;
    }

    private static String string(JsonObject row, String field) {
        JsonElement value = row.get(field);
        return value != null && value.isJsonPrimitive() && value.getAsJsonPrimitive().isString() ? value.getAsString() : "";
    }

    private static UUID uuid(String raw) {
        try {
            UUID value = UUID.fromString(raw);
            return value.toString().equalsIgnoreCase(raw) ? value : null;
        } catch (IllegalArgumentException invalid) {
            return null;
        }
    }

    private static void send(Player player, JsonObject receipt) {
        player.sendMessage("MC_PROJECT_SUPPLY " + receipt);
    }
}
