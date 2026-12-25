package org.afuhome.agentfriend;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import java.util.Locale;
import java.util.regex.Pattern;
import org.bukkit.Material;
import org.bukkit.inventory.ItemStack;

/** One base material across the calling player's existing pages. Never a withdrawal receipt. */
record PersonalStashFind(Material material, boolean json) {
    static final String COMMAND = "/mycli arena stash find";
    static final String USAGE = COMMAND + " <minecraft:item> [--json]";
    static final int LIMIT = 16;
    private static final Pattern ID = Pattern.compile("minecraft:[a-z0-9_]{1,64}");

    static boolean matchesCommand(String[] args) {
        int start = args.length > 0 && args[0].equals("--json") ? 1 : 0;
        return args.length >= start + 3
                && (args[start].equalsIgnoreCase("arena") || args[start].equals("试炼"))
                && (args[start + 1].equalsIgnoreCase("stash") || args[start + 1].equals("储物"))
                && args[start + 2].equalsIgnoreCase("find");
    }

    // The live handler also checks Paper's item registry to reject block-only materials.
    static PersonalStashFind parse(String[] args) {
        if (!matchesCommand(args)) return null;
        boolean leading = args[0].equals("--json");
        boolean trailing = args[args.length - 1].equals("--json");
        if (leading && trailing || args.length != (leading || trailing ? 5 : 4)) return null;
        String id = args[leading ? 4 : 3];
        if (!ID.matcher(id).matches()) return null;
        String path = id.substring("minecraft:".length());
        if (path.startsWith("legacy_")) return null;
        Material material = Material.getMaterial(path.toUpperCase(Locale.ROOT));
        if (material == null || material == Material.AIR || !material.getKey().toString().equals(id)) return null;
        return new PersonalStashFind(material, leading || trailing);
    }

    void appendTo(JsonObject out, PagedPersonalStash.Snapshot snapshot) {
        out.addProperty("scope", "personal_stash");
        out.addProperty("itemId", material.getKey().toString());
        out.addProperty("matchMode", "base_material");
        JsonArray slots = new JsonArray();
        JsonArray pages = new JsonArray();
        ItemStack[] items = snapshot.items();
        int matches = 0, lastPage = 0;
        long total = 0;
        for (int index = 0; index < items.length; index++) {
            ItemStack stack = items[index];
            if (stack == null || stack.getType() != material) continue;
            int amount = stack.getAmount();
            if (amount <= 0) continue;
            int page = index / PagedPersonalStash.PAGE_SIZE + 1;
            if (page != lastPage) {
                pages.add(page);
                lastPage = page;
            }
            total += amount;
            matches++;
            if (slots.size() >= LIMIT) continue;
            JsonObject row = new JsonObject();
            row.addProperty("slot", index + 1);
            row.addProperty("page", page);
            row.addProperty("count", amount);
            slots.add(row);
        }
        out.addProperty("totalCount", total);
        out.addProperty("matchedSlots", matches);
        out.add("pages", pages);
        out.add("slots", slots);
        out.addProperty("limit", LIMIT);
        out.addProperty("truncated", matches > LIMIT);
    }
}
