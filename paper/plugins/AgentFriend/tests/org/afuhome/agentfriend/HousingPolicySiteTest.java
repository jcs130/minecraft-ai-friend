package org.afuhome.agentfriend;

import com.google.gson.JsonObject;
import com.sk89q.worldedit.math.BlockVector3;
import org.bukkit.configuration.file.YamlConfiguration;

public final class HousingPolicySiteTest {
    private static final BlockVector3 MIN = BlockVector3.at(-490, 65, -223);
    private static final BlockVector3 MAX = BlockVector3.at(-476, 115, -209);
    private static int checks;

    public static void main(String[] args) throws Exception {
        var south = site("70", "[-483, 71, -208]");
        check(south != null, "allow the measured entrance one block outside the parcel");
        var reply = new JsonObject();
        south.addTo(reply, MIN, MAX);
        check(reply.get("groundBlockY").getAsInt() == 70 && reply.get("standingY").getAsInt() == 71,
                "do not reuse the protected minimum y");
        var entrance = reply.getAsJsonObject("entrance");
        check(entrance.getAsJsonArray("position").toString().equals("[-483,71,-208]")
                && !entrance.get("insideBounds").getAsBoolean(), "express an exterior access point");

        var inside = site("70", "[-483, 69, -214]");
        reply = new JsonObject();
        inside.addTo(reply, MIN, MAX);
        entrance = reply.getAsJsonObject("entrance");
        check(entrance.getAsJsonArray("position").get(1).getAsInt() == 69
                && reply.get("standingY").getAsInt() == 71 && entrance.get("insideBounds").getAsBoolean(),
                "keep the entrance altitude independent from the recommended ground");

        reply = new JsonObject();
        south.addTo(reply, MIN, BlockVector3.at(-476, 115, -210));
        check(reply.isEmpty(), "omit guidance that no longer fits after a boundary change");
        check(HousingPolicy.parseSite(null, MIN, MAX) == null, "omit guidance for old configuration");
        check(HousingPolicy.parseSite("unverified", MIN, MAX) == null, "omit malformed site guidance");
        check(site("70", "[-475, 71, -208]") == null, "an exterior corner is not an adjacent approach");
        check(site("70", "[-483, 71, -207]") == null, "reject detached entrances");
        check(site("64", "[-483, 71, -208]") == null, "reject ground below protected bounds");
        check(site("115", "[-483, 71, -208]") == null, "ground needs room above it");
        check(site("70", "[-483, 65, -208]") == null, "entrance needs support height within the parcel limits");
        check(site("70", "[-483, 116, -208]") == null, "reject entrance heights outside the bounds");
        check(site("70.0", "[-483, 71, -208]") == null, "reject non-integer ground values");
        check(site("70", "[-483, '71', -208]") == null, "reject quoted coordinate values");
        check(site("70", "[-483, 71]") == null, "require all three entrance coordinates");
        System.out.println(checks + " housing site checks passed");
    }

    private static HousingPolicy.Site site(String ground, String entrance) throws Exception {
        var yaml = new YamlConfiguration();
        yaml.loadFromString("site:\n  ground-block-y: " + ground + "\n  entrance: " + entrance);
        return HousingPolicy.parseSite(yaml.get("site"), MIN, MAX);
    }

    private static void check(boolean condition, String message) {
        if (!condition) throw new AssertionError(message);
        checks++;
    }
}
