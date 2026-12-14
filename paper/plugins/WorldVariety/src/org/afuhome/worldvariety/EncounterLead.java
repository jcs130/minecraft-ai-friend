package org.afuhome.worldvariety;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import java.util.List;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.event.ClickEvent;
import net.kyori.adventure.text.format.NamedTextColor;
import org.bukkit.entity.Player;

/** A lead is neither an accepted quest nor proof of clearing a dungeon. */
enum EncounterLead {
    PATROL("qd_pillager_patrol","illager_camp","黑旗林营·火堆下的密令"),
    UNDEAD("qd_undead_patrol","undead_crypt","亡灵墓穴·三室封印");

    final String profile, site, title;
    EncounterLead(String profile, String site, String title) {
        this.profile = profile;
        this.site = site;
        this.title = title;
    }

    String enemy(int wave) {
        if (this == PATROL) return wave == 0 ? "QD_PatrolPillager" : "QD_PatrolVindicator";
        return wave == 0 ? "QD_PatrolZombie" : "QD_PatrolSkeleton";
    }

    int count(int wave) { return wave == 0 ? 3 : this == PATROL ? 1 : 2; }

    static List<EncounterLead> options(String verifiedProfile) {
        for (var clue : values()) if (clue.profile.equals(verifiedProfile)) return List.of(clue);
        return List.of(values());
    }

    static void append(Player p, JsonObject receipt, String verifiedProfile) {
        JsonArray leads = new JsonArray();
        Component line = Component.text("可选遗迹 ", NamedTextColor.GOLD);
        for (var clue : options(verifiedProfile)) {
            String command = "/mycli dungeon info " + clue.site;
            line = line.append(Component.text("[" + clue.title + "] ", NamedTextColor.AQUA)
                    .clickEvent(ClickEvent.runCommand(command)));
            var item = new JsonObject();
            item.addProperty("siteId",clue.site);
            item.addProperty("name",clue.title);
            item.addProperty("optional",true);
            item.addProperty("infoCommand", command + " --json");
            leads.add(item);
        }
        receipt.add("optionalDungeons",leads);
        receipt.addProperty("countsAsDungeonCompletion",false);
        receipt.addProperty("requiredForDungeon",false);
        p.sendMessage(line.append(Component.text("点名称查看。遭遇不是入场前置，也不计作通关。", NamedTextColor.GRAY)));
    }
}
