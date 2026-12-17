package org.qiandengji.hudpilot;

import io.papermc.paper.dialog.Dialog;
import io.papermc.paper.registry.data.dialog.ActionButton;
import io.papermc.paper.registry.data.dialog.DialogBase;
import io.papermc.paper.registry.data.dialog.type.DialogType;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.List;
import java.util.Locale;
import java.util.UUID;
import java.util.logging.Level;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.event.ClickEvent;
import net.kyori.adventure.text.format.NamedTextColor;
import net.kyori.adventure.title.Title;
import org.bukkit.Difficulty;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.NamespacedKey;
import org.bukkit.Particle;
import org.bukkit.Sound;
import org.bukkit.World;
import org.bukkit.entity.Mannequin;
import org.bukkit.entity.Player;
import org.bukkit.persistence.PersistentDataType;

/**
 * Northwest Spire (Y=110 north Sanctuary hall) solo 3-wave speedrun coordinator (Act 1 & Act 2).
 * Zero block edits to qideng:sky; relies on SkyCourt for active combat loop & loadout teardown.
 */
final class SkySpire {
    static final int LIMIT = 180, LIMIT_ACT2 = 210;
    static final double CX = -65.5, CZ = -69.5, Y = 110.0, BOUNDARY_RADIUS = 9.2;
    private static final double MIN_X = -69.5, MAX_X = -61.5, MIN_Z = -74.5, MAX_Z = -70.5;
    private static final NamespacedKey WIN_DAY_KEY_ACT1 = new NamespacedKey("qideng", "sky_win_spire_act1");
    private static final NamespacedKey WIN_DAY_KEY_ACT2 = new NamespacedKey("qideng", "sky_win_spire_act2");

    record WaveSpec(
            String name,
            SkyCourt.Guardian behavior,
            String skin,
            boolean slim,
            Material hand,
            Material armor,
            Integer armorDye,
            int hp,
            int arm,
            int hitDamage,
            double scale,
            String affix,
            String affixLabel
    ) {}

    private static final WaveSpec[] ACT1_WAVES = {
            new WaveSpec("星环哨卫", SkyCourt.Guardian.HEAVY, "zuri", false, Material.IRON_SWORD, Material.IRON_CHESTPLATE, null, 180, 15, 24, 1.0, "", ""),
            new WaveSpec("星轨游影", SkyCourt.Guardian.STAR, "ari", true, Material.BREEZE_ROD, Material.LEATHER_CHESTPLATE, 0x7c5cd8, 210, 25, 22, 1.0, "", ""),
            new WaveSpec("星环镇塔使", SkyCourt.Guardian.SHADOW, "noor", false, Material.NETHERITE_SWORD, Material.DIAMOND_CHESTPLATE, null, 260, 35, 26, 1.20, "", "")
    };

    private static final WaveSpec[] ACT2_WAVES = {
            new WaveSpec("星冕重盾卫", SkyCourt.Guardian.IRON, "noor", false, Material.SHIELD, Material.NETHERITE_CHESTPLATE, null, 230, 35, 28, 1.05, "BULWARK", "铁壁"),
            new WaveSpec("星冕曜法使", SkyCourt.Guardian.STAR, "ari", true, Material.BREEZE_ROD, Material.LEATHER_CHESTPLATE, 0xd8a832, 260, 40, 27, 1.08, "HASTE", "疾星"),
            new WaveSpec("星冕裁决主", SkyCourt.Guardian.SHADOW, "kai", false, Material.NETHERITE_SWORD, Material.NETHERITE_CHESTPLATE, null, 320, 50, 32, 1.28, "FRENZY", "狂澜")
    };

    static int limitForAct(int act) {
        return act == 2 ? LIMIT_ACT2 : LIMIT;
    }

    private static NamespacedKey winDayKey(int act) {
        return act == 2 ? WIN_DAY_KEY_ACT2 : WIN_DAY_KEY_ACT1;
    }

    private static WaveSpec waveSpec(int act, int waveNum) {
        WaveSpec[] list = act == 2 ? ACT2_WAVES : ACT1_WAVES;
        return list[Math.clamp(waveNum - 1, 0, list.length - 1)];
    }

    private final SkyCourt court;
    private final SkyCity plugin;
    private final World sky;
    private final HubStore store;
    private final ContentRegistry catalog;
    private final SkyGear gear;

    SkySpire(SkyCourt court, SkyCity plugin, World sky, HubStore store, ContentRegistry catalog, SkyGear gear) {
        this.court = court;
        this.plugin = plugin;
        this.sky = sky;
        this.store = store;
        this.catalog = catalog;
        this.gear = gear;
    }

    static boolean inside(World sky, Location loc) {
        return loc != null && loc.getWorld() == sky && loc.getY() >= 108.5 && loc.getY() < 125.0
                && Math.hypot(loc.getX() - CX, loc.getZ() - CZ) <= BOUNDARY_RADIUS;
    }

    static double clampX(double x) {
        return Math.clamp(x, MIN_X, MAX_X);
    }

    static double clampZ(double z) {
        return Math.clamp(z, MIN_Z, MAX_Z);
    }

    void openDialog(Player p) {
        if (!court.isReadyPlayer(p)) return;
        UUID id = p.getUniqueId();
        UUID token = court.registerDialogToken(id);
        SkyMenus.ArenaStats stats = SkyMenus.computeStats(p, catalog, store);
        String today = court.energyDay(p);
        boolean cleared1 = !today.isEmpty()
                && today.equals(p.getPersistentDataContainer().get(WIN_DAY_KEY_ACT1, PersistentDataType.STRING));
        boolean cleared2 = !today.isEmpty()
                && today.equals(p.getPersistentDataContainer().get(WIN_DAY_KEY_ACT2, PersistentDataType.STRING));
        Double best1 = null, best2 = null;
        for (HubStore.CodexEntry entry : store.getCodexEntries(id, "spire_speedrun")) {
            if ("act1_solo".equals(entry.entryId())) best1 = Math.max(0.1, 1000.0 - entry.bestValue());
            else if ("act2_solo".equals(entry.entryId())) best2 = Math.max(0.1, 1000.0 - entry.bestValue());
        }
        String best1Label = best1 != null ? String.format(Locale.ROOT, "%.1fs", best1) : "尚未通关";
        String best2Label = best2 != null ? String.format(Locale.ROOT, "%.1fs", best2) : "尚未通关";

        String summary = "当前配装：[" + stats.weapon().archetype() + "] " + stats.weaponDisplayName()
                + "  |  护甲：" + stats.armorDisplayName() + "\n"
                + "· 第 1 幕「星环初试」（" + LIMIT + "s）：最佳 " + best1Label
                + (cleared1 ? " [今日首通已领]" : " [首通 +50币/+10徽/+20分]") + "\n"
                + "· 第 2 幕「星冕深层」（" + LIMIT_ACT2 + "s · 铁壁/疾星/狂澜）：最佳 " + best2Label
                + (cleared2 ? " [今日首通已领]" : " [首通 +75币/+15徽/+28分]")
                + "\n\n清除第 1、2 波后可选择星芒锐锋 / 圣塔壁垒 / 星辉疾奏临时赐福迎战首领。";

        List<ActionButton> buttons = List.of(
                court.dialogButton(id, token, "第 1 幕 · 星环初试", () -> start(p, 1)),
                court.dialogButton(id, token, "第 2 幕 · 星冕深层", () -> start(p, 2)),
                court.dialogButton(id, token, "荣誉双榜", () -> plugin.openBoard(p, "act1")),
                court.dialogButton(id, token, "流派换装", () -> plugin.openMenu(p, "forge_dialog")),
                court.dialogButton(id, token, "擂台战报", () -> court.openReport(p)),
                court.dialogButton(id, token, "稍后再来", () -> {}));
        p.showDialog(Dialog.create(factory -> factory.empty()
                .base(DialogBase.builder(Component.text("西北星环圣塔 · 极速试炼", NamedTextColor.LIGHT_PURPLE))
                        .pause(false).canCloseWithEscape(true)
                        .body(SkyUiCards.glazedOrNative(p, plugin.pack.active(p), SkyUiCards.BANNER_SPIRE,
                                "西北星环圣塔 · 极速试炼", Material.AMETHYST_SHARD, summary))
                        .build())
                .type(DialogType.multiAction(buttons, null, 2))));
    }

    private void openBlessDialog(SkyCourt.Match m) {
        Player p = m.player;
        if (!court.isReadyPlayer(p) || court.getActiveMatch(p.getUniqueId()) != m || !m.awaitingBlessing) return;
        UUID id = p.getUniqueId();
        UUID token = court.registerDialogToken(id);
        int nextWave = m.spireWave + 1;
        String summary = "第 " + m.spireWave + "/3 波已清除！请选择一项临时星塔赐福以迎战第 " + nextWave + " 波：\n\n"
                + "· 星芒锐锋：本场圣塔全伤害 +18%\n"
                + "· 圣塔壁垒：护甲 ARM +25 并恢复 30% 体力\n"
                + "· 星辉疾奏：主动战技冷却缩短 25%";
        List<ActionButton> buttons = List.of(
                court.dialogButton(id, token, "星芒锐锋 (+18% 伤害)", () -> {
                    if (court.getActiveMatch(id) == m && m.awaitingBlessing) applyBlessing(m, "edge");
                }),
                court.dialogButton(id, token, "圣塔壁垒 (+25 ARM & 回血)", () -> {
                    if (court.getActiveMatch(id) == m && m.awaitingBlessing) applyBlessing(m, "aegis");
                }),
                court.dialogButton(id, token, "星辉疾奏 (-25% 战技CD)", () -> {
                    if (court.getActiveMatch(id) == m && m.awaitingBlessing) applyBlessing(m, "haste");
                }));
        p.showDialog(Dialog.create(factory -> factory.empty()
                .base(DialogBase.builder(Component.text("西北星环圣塔 · 波次赐福", NamedTextColor.LIGHT_PURPLE))
                        .pause(false).canCloseWithEscape(true)
                        .body(SkyUiCards.glazedOrNative(p, plugin.pack.active(p), SkyUiCards.BANNER_SPIRE,
                                "西北星环圣塔 · 波次赐福", Material.AMETHYST_SHARD, summary))
                        .build())
                .type(DialogType.multiAction(buttons, null, 1))));
    }

    private Mannequin spawnWaveBody(int act, int waveNum, WaveSpec wave) {
        return court.spawnMannequinBody(
                new Location(sky, -63.5, Y, -73.5, 90f, 0f),
                "spire_act" + act + "_w" + waveNum,
                wave.skin(), wave.slim(), wave.hand(), null, wave.armor(), wave.armorDye(),
                false, "qd_sky_guardian", wave.scale());
    }

    void start(Player p) {
        start(p, 1);
    }

    void start(Player p, int rawAct) {
        int act = rawAct == 2 ? 2 : 1;
        var profile = store.getProfile(p.getUniqueId());
        if (!court.isEligiblePlayer(p) || sky.getDifficulty() == Difficulty.PEACEFUL || profile == null) {
            p.sendMessage("请以生存或冒险模式步行入场，和平难度暂停试炼。");
            return;
        }
        sky.getChunkAt(-69 >> 4, -74 >> 4);
        sky.getChunkAt(-64 >> 4, -74 >> 4);
        if (!court.clear(-69, 110, -74) || !court.clear(-64, 110, -74)) {
            p.sendMessage("西北星环圣塔尚未就绪，请靠近晶柱后重试。");
            return;
        }
        var oldDummy = court.getActiveDummy(p.getUniqueId());
        if (oldDummy != null) court.stopDummySession(oldDummy, null);
        var oldMatch = court.getActiveMatch(p.getUniqueId());
        if (oldMatch != null) court.stopMatch(oldMatch, null);

        Location startLoc = new Location(sky, -68.5, Y, -73.5, -90f, 0f);
        if (!p.teleport(startLoc) || !court.isEligiblePlayer(p) || !inside(sky, p.getLocation())) return;

        WaveSpec wave = waveSpec(act, 1);
        Mannequin body = spawnWaveBody(act, 1, wave);
        if (!body.isValid() || !court.isEligiblePlayer(p)) {
            court.removeMannequinBody(body);
            p.sendMessage("圣塔守卫未能入场，本次试炼已取消。");
            return;
        }
        SkyMenus.ArenaStats stats = SkyMenus.computeStats(p, catalog, store);
        var m = new SkyCourt.Match(
                p, body, wave.behavior(), stats, false, true, act,
                wave.name(), wave.hp(), wave.arm(), wave.hitDamage(), 1, wave.affix(), wave.affixLabel());
        court.putMatch(p.getUniqueId(), m);
        court.registerGuardian(body, m);
        gear.equipArenaLoadout(p, stats);
        court.labelMatch(m);
        p.showEntity(plugin, body);
        spawnAffixHalo(p, body, wave.affix());
        p.showBossBar(m.bar);
        p.playSound(p, Sound.BLOCK_AMETHYST_BLOCK_RESONATE, 0.8f, act == 2 ? 1.0f : 1.15f);
        String prefix = act == 2 ? "西北星环圣塔·星冕深层" : "西北星环圣塔";
        String suffix = wave.affixLabel().isEmpty() ? "入场！" : (" [" + wave.affixLabel() + "] 入场！");
        p.sendMessage(Component.text(prefix + " · 第 1/3 波「" + wave.name() + "」" + suffix, NamedTextColor.LIGHT_PURPLE));
        p.sendMessage("已配发隔离试炼武装（[" + stats.weapon().archetype() + "] " + stats.shortSummary() + "），离开圣塔大厅自动退出并归还背包。");
    }

    void advanceWave(SkyCourt.Match m) {
        if (court.getActiveMatch(m.player.getUniqueId()) != m) return;
        if (SkyCombatRules.onEnemyDefeated(m.combatProfile, m.combat, System.currentTimeMillis())) {
            court.playAegisHaloFeedback(m.player);
        }
        if (m.body != null) {
            court.unregisterGuardian(m.body, m);
            court.removeMannequinBody(m.body);
            m.body = null;
        }
        m.impact = 0;
        m.second = false;
        m.combat.resetTargetDebuffs();
        int waveHeal = Math.max(1, (int) Math.round(m.maxHp * 0.25));
        m.hp = Math.min(m.maxHp, m.hp + waveHeal);
        m.awaitingBlessing = true;
        m.blessingDeadlineMs = System.currentTimeMillis() + 15_000L;
        Player p = m.player;
        p.playSound(p, Sound.BLOCK_AMETHYST_CLUSTER_BREAK, 0.8f, 1.3f);
        p.spawnParticle(Particle.END_ROD, p.getLocation().add(0, 1.2, 0), 16, 0.5, 0.4, 0.5, 0.03);
        p.sendMessage(Component.text(
                "✦ 第 " + m.spireWave + "/3 波清除！体力 +" + waveHeal + "，请选择波次赐福（15 秒后默认星芒锐锋）。",
                NamedTextColor.LIGHT_PURPLE)
                .append(Component.text(" 〔星芒锐锋〕", NamedTextColor.GOLD).clickEvent(ClickEvent.runCommand("/sky spire bless edge")))
                .append(Component.text(" 〔圣塔壁垒〕", NamedTextColor.AQUA).clickEvent(ClickEvent.runCommand("/sky spire bless aegis")))
                .append(Component.text(" 〔星辉疾奏〕", NamedTextColor.GREEN).clickEvent(ClickEvent.runCommand("/sky spire bless haste"))));
        openBlessDialog(m);
    }

    void chooseBlessing(Player p, String rawChoice) {
        SkyCourt.Match m = court.getActiveMatch(p.getUniqueId());
        if (m == null || !m.spire || !m.awaitingBlessing || !court.isReadyPlayer(p)) {
            p.sendMessage("当前不在圣塔波次赐福选择阶段。");
            return;
        }
        String choice = rawChoice == null ? "" : rawChoice.toLowerCase(Locale.ROOT);
        if (!choice.equals("edge") && !choice.equals("aegis") && !choice.equals("haste")) {
            p.sendMessage("可选赐福：edge（星芒锐锋）、aegis（圣塔壁垒）、haste（星辉疾奏）。");
            return;
        }
        applyBlessing(m, choice);
    }

    void applyBlessing(SkyCourt.Match m, String choice) {
        if (court.getActiveMatch(m.player.getUniqueId()) != m || !m.awaitingBlessing) return;
        Player p = m.player;
        if (!court.isValidMatch(m)) {
            court.stopMatch(m, "离开西北星环圣塔，试炼已结束。");
            return;
        }
        String blessName;
        switch (choice) {
            case "aegis" -> {
                m.spireArmBonus += 25;
                int extraHeal = Math.max(1, (int) Math.round(m.maxHp * 0.30));
                m.hp = Math.min(m.maxHp, m.hp + extraHeal);
                blessName = "圣塔壁垒 (ARM +25, 体力 +" + extraHeal + ")";
            }
            case "haste" -> {
                m.spireCdScale *= 0.75;
                blessName = "星辉疾奏 (战技 CD -25%)";
            }
            default -> {
                m.spireDmgBonus += 0.18;
                blessName = "星芒锐锋 (全伤害 +18%)";
            }
        }
        m.spireWave++;
        WaveSpec wave = waveSpec(m.spireAct, m.spireWave);
        Mannequin nextBody = spawnWaveBody(m.spireAct, m.spireWave, wave);
        if (!nextBody.isValid()) {
            court.removeMannequinBody(nextBody);
            court.stopMatch(m, "下一波圣塔守卫未能入场，试炼已安全结束。");
            return;
        }
        m.body = nextBody;
        m.opponent = wave.behavior();
        m.enemyName = wave.name();
        m.enemyMaxHp = wave.hp();
        m.enemyHp = wave.hp();
        m.enemyArm = wave.arm();
        m.enemyHitDamage = wave.hitDamage();
        m.spireAffix = wave.affix();
        m.spireAffixLabel = wave.affixLabel();
        m.awaitingBlessing = false;
        m.impact = 0;
        m.second = false;
        m.nextAttack = m.age + 24;
        court.registerGuardian(nextBody, m);
        court.labelMatch(m);
        p.showEntity(plugin, nextBody);
        spawnAffixHalo(p, nextBody, wave.affix());
        p.playSound(p, Sound.BLOCK_BEACON_ACTIVATE, 0.75f, 1.25f);
        String suffix = wave.affixLabel().isEmpty() ? "入场！" : (" [" + wave.affixLabel() + "] 入场！");
        p.sendMessage(Component.text("✦ 已激活赐福「" + blessName + "」· 第 " + m.spireWave + "/3 波「" + wave.name() + "」" + suffix,
                NamedTextColor.GOLD));
    }

    private void spawnAffixHalo(Player p, Mannequin body, String affix) {
        if (affix == null || affix.isEmpty()) return;
        int rgb = switch (affix) {
            case "BULWARK" -> SkyCombatRules.COLOR_BRASS_GOLD;
            case "HASTE" -> SkyCombatRules.COLOR_STAR_VIOLET;
            case "FRENZY" -> SkyCombatRules.COLOR_EMBER_RED;
            default -> SkyCombatRules.COLOR_STAR_CYAN;
        };
        court.spawnAccentDust(p, body.getLocation().add(0, 1.15, 0), rgb, 1.4f, 8, 0.55);
    }

    void finish(SkyCourt.Match m, boolean won) {
        if (!court.isValidMatch(m) || court.getActiveMatch(m.player.getUniqueId()) != m) {
            court.stopMatch(m, "圣塔试炼已结束。");
            return;
        }
        double elapsedSec = Math.max(0.1, (System.nanoTime() - m.started) / 1_000_000_000.0);
        int sec = Math.max(1, (int) Math.round(elapsedSec));
        boolean act2 = m.spireAct == 2;
        court.stopMatch(m, null);
        Player p = m.player;
        UUID id = p.getUniqueId();
        String codexEntry = act2 ? "act2_solo" : "act1_solo";
        String guardianId = act2 ? "spire_act2" : "spire_act1";
        String queueType = act2 ? "SPIRE_ACT2" : "SPIRE_SOLO";
        String areaPrefix = act2 ? "西北星环圣塔·星冕深层" : "西北星环圣塔";
        int rewardCoins = act2 ? 75 : 50;
        int rewardTokens = act2 ? 15 : 10;
        int rewardElo = act2 ? 28 : 20;
        UUID spireRival = UUID.nameUUIDFromBytes((act2 ? "spire:act2" : "spire:act1").getBytes(StandardCharsets.UTF_8));
        int delta = -8;
        try {
            String bestTag = "";
            if (won) {
                Double prevBestSec = null;
                for (HubStore.CodexEntry entry : store.getCodexEntries(id, "spire_speedrun")) {
                    if (codexEntry.equals(entry.entryId())) {
                        prevBestSec = Math.max(0.1, 1000.0 - entry.bestValue());
                        break;
                    }
                }
                double codexScore = Math.max(1.0, 1000.0 - elapsedSec);
                store.upsertCodexBest(id, "spire_speedrun", codexEntry, codexScore);
                boolean newRecord = prevBestSec == null || elapsedSec < prevBestSec - 0.05;
                double displayBest = (prevBestSec == null || elapsedSec < prevBestSec) ? elapsedSec : prevBestSec;
                bestTag = (newRecord ? "★新纪录 " : "最佳 ") + String.format(Locale.ROOT, "%.1fs", displayBest);

                var profile = store.getProfile(id);
                String day = profile.lastEnergyDay();
                p.getPersistentDataContainer().set(winDayKey(act2 ? 2 : 1), PersistentDataType.STRING, day);
                String key = "spire:first:" + day + ":" + id + (act2 ? ":act2" : ":act1");
                var payment = store.applyCurrencyDeltaAtomic(id, rewardCoins, rewardTokens, "spire_clear:" + (act2 ? "act2" : "act1"), key);
                if (payment == HubStore.CurrencyTxStatus.INSUFFICIENT_FUNDS)
                    throw new IllegalStateException("spire payment unavailable");
                delta = payment == HubStore.CurrencyTxStatus.SUCCESS ? rewardElo : 0;
                court.progressCommission(p, 80);
            }
            if (delta != 0) store.applyArenaOutcome(id, delta, won ? 15 : 0);
            String result = won ? "WIN" : "SAFE_STOP";
            String replay = "{\"guardian\":\"" + guardianId + "\",\"strategy\":\"SPIRE_3WAVE\",\"durationSec\":" + sec
                    + ",\"hits\":" + m.hits + ",\"wave\":" + m.spireWave + ",\"result\":\"" + result + "\"}";
            store.recordArenaMatch(id, spireRival, queueType, won ? "ATTACKER" : "DEFENDER", delta, replay);
            String message = !won
                    ? "第 " + m.spireWave + "/3 波体力耗尽，安全撤出圣塔。积分 -8。"
                    : (delta == 0
                            ? String.format(Locale.ROOT, "再次通关（%.1fs · %s）。今日已领首通奖励。", elapsedSec, bestTag)
                            : String.format(Locale.ROOT, "首通达成（%.1fs · %s）！+%d 灯币，+%d 星徽，积分 +%d。",
                                    elapsedSec, bestTag, rewardCoins, rewardTokens, delta));
            p.sendMessage(Component.text(areaPrefix + "通关 · " + message, won ? NamedTextColor.LIGHT_PURPLE : NamedTextColor.RED)
                    .append(Component.text(" 〔再战圣塔〕", NamedTextColor.AQUA).clickEvent(ClickEvent.runCommand(act2 ? "/sky spire start act2" : "/sky spire")))
                    .append(Component.text(" 〔荣誉双榜〕", NamedTextColor.GOLD).clickEvent(ClickEvent.runCommand("/sky board " + (act2 ? "act2" : "act1")))));
            var times = Title.Times.times(Duration.ofMillis(200), Duration.ofMillis(1800), Duration.ofMillis(400));
            p.showTitle(Title.title(
                    Component.text(won ? "圣塔速通达成！" : "安全撤离圣塔", won ? NamedTextColor.LIGHT_PURPLE : NamedTextColor.RED),
                    Component.text(message, NamedTextColor.WHITE),
                    times));
            if (won) {
                p.playSound(p, Sound.UI_TOAST_CHALLENGE_COMPLETE, 0.8f, 1.15f);
                p.spawnParticle(Particle.END_ROD, p.getLocation().add(0, 1.2, 0), 28, 0.6, 0.7, 0.6, 0.05);
            } else {
                p.playSound(p, Sound.BLOCK_NOTE_BLOCK_BASS, 0.7f, 0.7f);
            }
        } catch (RuntimeException ex) {
            plugin.getLogger().log(Level.SEVERE, "Spire settlement needs review", ex);
            p.sendMessage("圣塔试炼结算未能确认，请联系管理员核对。");
        }
    }
}
