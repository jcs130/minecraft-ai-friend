package org.afuhome.agentfriend;

import com.google.gson.JsonObject;
import java.util.Arrays;
import java.util.List;
import org.bukkit.Material;
import org.bukkit.inventory.ItemStack;

/** Offline fixtures only. The item registry check runs in the Paper handler. */
public final class PersonalStashFindTest {
    private static int checks;

    private static void check(boolean value, String why) {
        if (!value) throw new AssertionError(why);
        checks++;
    }

    private static ItemStack stack(Material material, int amount) {
        return new ItemStack() {
            @Override public Material getType() { return material; }
            @Override public int getAmount() { return amount; }
            @Override public boolean hasItemMeta() { throw new AssertionError("no metadata reads"); }
        };
    }

    private static PersonalStashFind parse(String s) {
        return PersonalStashFind.parse(s.split(" "));
    }

    private static JsonObject scan(PersonalStashFind query, ItemStack[] items) {
        var out = new JsonObject();
        out.addProperty("playerUuid", "owner");
        out.addProperty("sequence", 7);
        query.appendTo(out, new PagedPersonalStash.Snapshot(items));
        check(out.get("playerUuid").getAsString().equals("owner") && out.get("sequence").getAsInt() == 7,
                "retain the caller envelope");
        return out;
    }

    public static void main(String[] args) {
        String find = "arena stash find ";
        String button = "minecraft:stone_button";
        var query = parse(find + button + " --json");
        check(query.json() && query.material() == Material.STONE_BUTTON, "canonical lookup");
        check(query.equals(parse("--json 试炼 储物 find " + button)), "leading flag");
        check(!parse(find + "minecraft:redstone").json(), "text form");
        for (String bad : List.of("", "stone_button", "minecraft:*", "#minecraft:buttons", "minecraft:air",
                "minecraft:legacy_stone", "minecraft:STONE_BUTTON", "minecraft:not_an_item", "mod:stone_button",
                "minecraft:stone_button{}", button + " other", button + " minecraft:redstone", button + " --json --json",
                "--json " + button, button + " --player=other", button + " 1", "minecraft:stone/../button"))
            check(parse(find + bad) == null, "reject " + bad);
        check(parse("--json " + find + button + " --json") == null, "duplicate flag");
        check(!PersonalStashFind.matchesCommand("arena stash list 7".split(" ")), "old list is separate");
        check(!PersonalStashFind.matchesCommand("arena stash take 7".split(" ")), "take is separate");
        var help = AgentCliCatalog.helpData("arena stash find --help".split(" "), List.of(), true);
        check(help.get("actionReadOnly").getAsBoolean() && help.get("jsonSupported").getAsBoolean()
                && help.get("path").getAsString().equals(PersonalStashFind.COMMAND)
                && help.get("resultPrefix").getAsString().equals("MC_STASH_FIND"), "read-only JSON capability");

        ItemStack[] items = new ItemStack[PagedPersonalStash.CAPACITY];
        items[0] = stack(Material.OAK_BUTTON, 11);
        items[1] = stack(Material.STONE_BUTTON, 0);
        items[2] = stack(Material.STONE_BUTTON, -1);
        var empty = scan(query, items);
        check(empty.get("totalCount").getAsLong() == 0 && empty.get("matchedSlots").getAsInt() == 0
                && empty.getAsJsonArray("slots").isEmpty() && empty.getAsJsonArray("pages").isEmpty()
                && !empty.get("truncated").getAsBoolean(), "definitive zero only on a complete scan");
        items[53] = stack(Material.STONE_BUTTON, 1);
        items[54] = stack(Material.STONE_BUTTON, 2);
        items[324] = stack(Material.STONE_BUTTON, 4);
        items[539] = stack(Material.STONE_BUTTON, 8);
        ItemStack[] before = items.clone();
        var out = scan(query, items);
        check(Arrays.equals(items, before), "no writes");
        check(out.get("scope").getAsString().equals("personal_stash")
                && out.get("itemId").getAsString().equals(button)
                && out.get("matchMode").getAsString().equals("base_material"), "material scope");
        check(out.get("totalCount").getAsLong() == 15 && out.get("matchedSlots").getAsInt() == 4, "counts");
        check(out.get("pages").toString().equals("[1,2,7,10]"), "pages");
        int[] global = {54, 55, 325, 540};
        for (int i = 0; i < global.length; i++) {
            var row = out.getAsJsonArray("slots").get(i).getAsJsonObject();
            check(row.size() == 3 && row.get("slot").getAsInt() == global[i]
                    && row.get("page").getAsInt() == (global[i] - 1) / 54 + 1
                    && row.get("count").getAsInt() == 1 << i, "global slot " + global[i]);
        }
        Arrays.fill(items, null);
        Arrays.fill(items, 0, 16, stack(Material.STONE_BUTTON, 64));
        check(!scan(query, items).get("truncated").getAsBoolean(), "exact limit");
        items[539] = stack(Material.STONE_BUTTON, 1);
        var capped = scan(query, items);
        check(capped.get("limit").getAsInt() == 16 && capped.get("truncated").getAsBoolean()
                && capped.getAsJsonArray("slots").size() == 16 && capped.get("pages").toString().equals("[1,10]")
                && capped.get("matchedSlots").getAsInt() == 17 && capped.get("totalCount").getAsLong() == 1025,
                "limit details only");
        Arrays.fill(items, stack(Material.STONE_BUTTON, 64));
        var full = scan(query, items);
        check(full.get("totalCount").getAsLong() == 34560 && full.get("matchedSlots").getAsInt() == 540
                && full.getAsJsonArray("pages").size() == 10 && full.toString().length() < 1100, "bounded result");
        System.out.println("PASS " + checks + " personal stash find checks");
    }
}
