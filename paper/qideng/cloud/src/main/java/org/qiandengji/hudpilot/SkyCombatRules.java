package org.qiandengji.hudpilot;

/**
 * Pure deterministic combat engine for QidengSky tactical runes and T3/T4 equipment traits.
 * Kept free of runtime Bukkit world/entity dependencies so every rune and trait invariant
 * can be verified offline via {@link #main(String[])}.
 */
final class SkyCombatRules {

    static final int COLOR_STAR_CYAN = 0x83E3CC;
    static final int COLOR_BRASS_GOLD = 0xEFBF7A;
    static final int COLOR_FROST_ICE = 0x7DE2FF;
    static final int COLOR_EMBER_RED = 0xFF7B6B;
    static final int COLOR_STAR_VIOLET = 0xB388FF;

    record CombatProfile(
            String archetype,
            int atk,
            int sp,
            int maxHp,
            int arm,
            int critPct,
            String weaponTraitId,
            String armorTraitName,
            String runeId
    ) {
        int primaryOffense() {
            return "STAFF".equals(archetype) ? sp : atk;
        }

        boolean hasQuakeEdge() {
            return "trait_quake_edge".equals(weaponTraitId) || "trait_quake_edge_plus".equals(weaponTraitId);
        }

        boolean hasStarChain() {
            return "trait_star_chain".equals(weaponTraitId) || "trait_star_chain_plus".equals(weaponTraitId);
        }

        boolean hasOrbitEcho() {
            return "trait_orbit_echo".equals(weaponTraitId) || "trait_orbit_echo_plus".equals(weaponTraitId);
        }

        boolean hasAegisArmor() {
            return armorTraitName != null && armorTraitName.startsWith("护壁生辉");
        }

        boolean hasShadowCloak() {
            return armorTraitName != null && armorTraitName.startsWith("遁影披风");
        }

        boolean hasStarWeave() {
            return armorTraitName != null && armorTraitName.startsWith("星幕护盾");
        }

        static CombatProfile from(SkyMenus.ArenaStats stats) {
            String armorTrait = stats.armor() != null ? stats.armor().traitName() : "无";
            String rune = stats.rune() != null ? stats.rune().id() : "";
            return new CombatProfile(
                    stats.weapon().archetype(),
                    stats.atk(),
                    stats.sp(),
                    stats.maxHp(),
                    stats.arm(),
                    stats.critPct(),
                    stats.weapon().traitId(),
                    armorTrait,
                    rune);
        }
    }

    static final class CombatState {
        long frostUntilMs, nextVampMs, bulwarkUntilMs, pierceUntilMs;
        int bulwarkShield, bulwarkHitsLeft, emberStacks, pierceStacks;
        boolean manaSurgeReady;

        long quakeSlowUntilMs;
        double quakeSlowFactor = 1.0;
        int starChainStacks;
        long starChainWindowEndMs, starPierceUntilMs;
        long aegisHaloUntilMs, aegisNextHoTMs;
        double aegisDrFactor = 1.0;
        boolean aegisPlus;
        long cloakUntilMs, cloakCdUntilMs;
        boolean cloakGuaranteedCrit;
        int veilShield;
        long veilUntilMs, veilCdUntilMs;
        boolean veilPlus;

        void initForMatch(CombatProfile p, long nowMs) {
            resetAll();
            if ("rune_bulwark_start".equals(p.runeId())) {
                bulwarkShield = Math.max(1, (int) Math.round(p.maxHp() * 0.18));
                bulwarkUntilMs = nowMs + 4_000L;
                bulwarkHitsLeft = 2;
            }
            if (p.hasStarWeave()) {
                activateStarWeaveShield(p, nowMs);
            }
        }

        void resetTargetDebuffs() {
            frostUntilMs = 0L;
            pierceUntilMs = 0L;
            pierceStacks = 0;
            quakeSlowUntilMs = 0L;
            quakeSlowFactor = 1.0;
            starChainStacks = 0;
            starChainWindowEndMs = 0L;
            starPierceUntilMs = 0L;
        }

        void resetAll() {
            frostUntilMs = 0L;
            nextVampMs = 0L;
            bulwarkUntilMs = 0L;
            pierceUntilMs = 0L;
            bulwarkShield = 0;
            bulwarkHitsLeft = 0;
            emberStacks = 0;
            pierceStacks = 0;
            manaSurgeReady = false;
            quakeSlowUntilMs = 0L;
            quakeSlowFactor = 1.0;
            starChainStacks = 0;
            starChainWindowEndMs = 0L;
            starPierceUntilMs = 0L;
            aegisHaloUntilMs = 0L;
            aegisNextHoTMs = 0L;
            aegisDrFactor = 1.0;
            aegisPlus = false;
            cloakUntilMs = 0L;
            cloakCdUntilMs = 0L;
            cloakGuaranteedCrit = false;
            veilShield = 0;
            veilUntilMs = 0L;
            veilCdUntilMs = 0L;
            veilPlus = false;
        }

        private void activateStarWeaveShield(CombatProfile p, long nowMs) {
            boolean plus = p.armorTraitName() != null && p.armorTraitName().contains("强");
            veilShield = Math.max(1, (int) Math.round(p.maxHp() * (plus ? 0.24 : 0.18)));
            veilUntilMs = nowMs + 4_000L;
            veilCdUntilMs = nowMs + (plus ? 18_000L : 20_000L);
            veilPlus = plus;
        }
    }

    record StrikeResult(
            int mainDamage,
            boolean crit,
            boolean frostConsumed,
            boolean frostApplied,
            boolean manaSurgeConsumed,
            int vampHeal,
            int emberBurn,
            boolean pierceProcced,
            int quakeDamage,
            boolean quakePlus,
            int starChainDamage,
            boolean starChainPierce,
            boolean starChainCdRefund,
            int orbitEchoDamage,
            int orbitEchoHits
    ) {
        int extraDamageTotal() {
            return emberBurn + quakeDamage + starChainDamage + orbitEchoDamage;
        }
    }

    record IncomingResult(
            int finalHpLoss,
            boolean dodgedByCloak,
            boolean absorbedAll,
            boolean cloakTriggered,
            boolean veilBroke,
            int veilBurstDamage
    ) {}

    record DefensiveProc(int revengeTrueDamage, boolean aegisHaloActivated) {}

    private SkyCombatRules() {}

    static int dodgeCooldownTicks(CombatProfile p) {
        return "rune_gale_step".equals(p.runeId()) ? 34 : 50;
    }

    static double enemyMoveFactor(CombatState st, long nowMs) {
        double f = nowMs < st.frostUntilMs ? 0.80 : 1.0;
        double q = nowMs < st.quakeSlowUntilMs ? st.quakeSlowFactor : 1.0;
        return Math.min(f, q);
    }

    static int effectiveTargetArm(int baseArm, CombatState st, long nowMs) {
        double arm = Math.max(0, baseArm);
        if (nowMs < st.pierceUntilMs) arm *= 0.75;
        if (nowMs < st.starPierceUntilMs) arm *= 0.85;
        return (int) Math.round(arm);
    }

    static int activeShield(CombatState st, long nowMs) {
        int total = 0;
        if (nowMs < st.bulwarkUntilMs && st.bulwarkShield > 0) total += st.bulwarkShield;
        if (nowMs < st.veilUntilMs && st.veilShield > 0) total += st.veilShield;
        return total;
    }

    static int mitigateIncoming(int rawDamage, int defenderArm) {
        return Math.max(1, (int) Math.round(rawDamage * (100.0 / (100.0 + Math.max(0, defenderArm)))));
    }

    static boolean onSkillCast(CombatProfile p, CombatState st, long nowMs) {
        if ("rune_mana_surge".equals(p.runeId())) {
            st.manaSurgeReady = true;
        }
        if (p.hasStarWeave() && nowMs >= st.veilCdUntilMs) {
            st.activateStarWeaveShield(p, nowMs);
            return true;
        }
        return false;
    }

    static StrikeResult resolveOffensiveStrike(
            CombatProfile p,
            CombatState st,
            int targetBaseArm,
            double baseMult,
            boolean isPrimary,
            boolean isFinisher,
            boolean isSkill,
            boolean blocked,
            boolean canHealPlayer,
            double extraMult,
            long nowMs,
            double critRoll01
    ) {
        int effArm = effectiveTargetArm(targetBaseArm, st, nowMs);
        if (blocked) {
            int chip = Math.max(1, (int) Math.round(p.primaryOffense() * 0.25 * (100.0 / (100.0 + effArm))));
            return new StrikeResult(chip, false, false, false, false, 0, 0, false, 0, false, 0, false, false, 0, 0);
        }

        double mult = baseMult;
        boolean frostConsumed = false;
        if ("rune_frost_edge".equals(p.runeId()) && nowMs < st.frostUntilMs) {
            frostConsumed = true;
            st.frostUntilMs = 0L;
            mult *= 1.15;
        }

        boolean manaSurgeConsumed = false;
        double flatBonus = 0.0;
        if (isPrimary && st.manaSurgeReady) {
            manaSurgeConsumed = true;
            st.manaSurgeReady = false;
            flatBonus = p.sp() * 0.20;
        }

        boolean crit = st.cloakGuaranteedCrit || (critRoll01 * 100.0 < p.critPct());
        if (st.cloakGuaranteedCrit) {
            st.cloakGuaranteedCrit = false;
        }

        double mitigated = (p.primaryOffense() + flatBonus) * mult * extraMult * (100.0 / (100.0 + effArm));
        if (crit) mitigated *= 1.5;
        int mainDamage = Math.max(1, (int) Math.round(mitigated));

        boolean frostApplied = false;
        if ("rune_frost_edge".equals(p.runeId()) && (isSkill || isFinisher)) {
            st.frostUntilMs = nowMs + 2_000L;
            frostApplied = true;
        }

        int vampHeal = 0;
        if (canHealPlayer && "rune_vampiric_dew".equals(p.runeId()) && nowMs >= st.nextVampMs) {
            vampHeal = Math.min(10, Math.max(1, (int) Math.round(mainDamage * 0.08)));
            st.nextVampMs = nowMs + 1_000L;
        }

        int emberBurn = 0;
        if ("rune_ember_spark".equals(p.runeId()) && (crit || isFinisher || isSkill)) {
            st.emberStacks++;
            if (st.emberStacks >= 3) {
                st.emberStacks = 0;
                emberBurn = Math.max(1, (int) Math.round(p.primaryOffense() * 0.35 * extraMult));
            }
        }

        boolean pierceProcced = false;
        if ("rune_pierce_mark".equals(p.runeId()) && nowMs >= st.pierceUntilMs) {
            st.pierceStacks++;
            if (st.pierceStacks >= 4) {
                st.pierceStacks = 0;
                st.pierceUntilMs = nowMs + 4_000L;
                pierceProcced = true;
            }
        }

        int quakeDamage = 0;
        boolean quakePlus = false;
        if (p.hasQuakeEdge() && (isFinisher || isSkill)) {
            quakePlus = "trait_quake_edge_plus".equals(p.weaponTraitId());
            st.quakeSlowUntilMs = nowMs + (quakePlus ? 2_000L : 1_500L);
            st.quakeSlowFactor = quakePlus ? 0.70 : 0.75;
            quakeDamage = Math.max(1, (int) Math.round(p.primaryOffense() * (quakePlus ? 0.25 : 0.15) * extraMult));
        }

        int starChainDamage = 0;
        boolean starChainPierce = false;
        boolean starChainCdRefund = false;
        if (p.hasStarChain()) {
            if (nowMs > st.starChainWindowEndMs) {
                st.starChainStacks = 0;
            }
            st.starChainStacks++;
            st.starChainWindowEndMs = nowMs + 4_000L;
            if (st.starChainStacks >= 3) {
                st.starChainStacks = 0;
                boolean plus = "trait_star_chain_plus".equals(p.weaponTraitId());
                double ratio = "CROSSBOW".equals(p.archetype()) ? (plus ? 0.55 : 0.40) : (plus ? 0.60 : 0.45);
                starChainDamage = Math.max(1, (int) Math.round(p.primaryOffense() * ratio * extraMult));
                if (plus) {
                    if ("CROSSBOW".equals(p.archetype())) {
                        starChainCdRefund = true;
                    } else {
                        st.starPierceUntilMs = nowMs + 2_000L;
                        starChainPierce = true;
                    }
                }
            }
        }

        int orbitEchoDamage = 0;
        int orbitEchoHits = 0;
        if (p.hasOrbitEcho() && isSkill) {
            boolean plus = "trait_orbit_echo_plus".equals(p.weaponTraitId());
            orbitEchoHits = plus ? 2 : 1;
            int effArmAfter = effectiveTargetArm(targetBaseArm, st, nowMs);
            int single = Math.max(1, (int) Math.round(p.sp() * 0.35 * extraMult * (100.0 / (100.0 + effArmAfter))));
            orbitEchoDamage = single * orbitEchoHits;
        }

        return new StrikeResult(
                mainDamage, crit, frostConsumed, frostApplied, manaSurgeConsumed,
                vampHeal, emberBurn, pierceProcced,
                quakeDamage, quakePlus, starChainDamage, starChainPierce, starChainCdRefund,
                orbitEchoDamage, orbitEchoHits);
    }

    static IncomingResult resolveIncomingDamage(
            CombatProfile p,
            CombatState st,
            int currentHp,
            int rawMitigatedDamage,
            long nowMs,
            double dodgeRoll01
    ) {
        if (nowMs < st.cloakUntilMs && dodgeRoll01 < 0.35) {
            return new IncomingResult(0, true, false, false, false, 0);
        }
        int cost = Math.max(0, rawMitigatedDamage);
        if (cost > 0 && nowMs < st.aegisHaloUntilMs) {
            cost = Math.max(1, (int) Math.round(cost * st.aegisDrFactor));
        }
        if (cost > 0 && st.bulwarkHitsLeft > 0) {
            cost = Math.max(1, (int) Math.round(cost * 0.80));
            st.bulwarkHitsLeft--;
        }
        if (cost > 0 && nowMs < st.bulwarkUntilMs && st.bulwarkShield > 0) {
            int absorbed = Math.min(st.bulwarkShield, cost);
            st.bulwarkShield -= absorbed;
            cost -= absorbed;
        }
        boolean veilBroke = false;
        int veilBurstDamage = 0;
        if (cost > 0 && nowMs < st.veilUntilMs && st.veilShield > 0) {
            int absorbed = Math.min(st.veilShield, cost);
            st.veilShield -= absorbed;
            cost -= absorbed;
            if (st.veilShield == 0) {
                veilBroke = true;
                st.veilUntilMs = 0L;
                if (st.veilPlus) {
                    veilBurstDamage = Math.max(1, (int) Math.round(p.sp() * 0.15));
                }
            }
        }
        boolean absorbedAll = (cost == 0);
        int nextHp = Math.max(0, currentHp - cost);
        boolean cloakTriggered = false;
        if (p.hasShadowCloak() && nextHp > 0 && nextHp < (int) Math.ceil(p.maxHp() * 0.30) && nowMs >= st.cloakCdUntilMs) {
            boolean plus = p.armorTraitName().contains("强");
            st.cloakUntilMs = nowMs + 2_500L;
            st.cloakCdUntilMs = nowMs + (plus ? 22_000L : 25_000L);
            if (plus) {
                st.cloakGuaranteedCrit = true;
            }
            cloakTriggered = true;
        }
        return new IncomingResult(cost, false, absorbedAll, cloakTriggered, veilBroke, veilBurstDamage);
    }

    static DefensiveProc onGuardOrParry(CombatProfile p, CombatState st, int effectiveArm, long nowMs) {
        int revenge = "rune_guard_revenge".equals(p.runeId())
                ? Math.max(1, (int) Math.round(p.primaryOffense() * 0.25 + effectiveArm * 0.15))
                : 0;
        boolean aegis = activateAegisHalo(p, st, nowMs);
        return new DefensiveProc(revenge, aegis);
    }

    static boolean onEnemyDefeated(CombatProfile p, CombatState st, long nowMs) {
        return activateAegisHalo(p, st, nowMs);
    }

    static int tickRegen(CombatProfile p, CombatState st, int currentHp, long nowMs) {
        if (st.aegisPlus && nowMs < st.aegisHaloUntilMs && nowMs >= st.aegisNextHoTMs
                && currentHp > 0 && currentHp < p.maxHp()) {
            st.aegisNextHoTMs = nowMs + 1_000L;
            return Math.max(1, (int) Math.round(p.maxHp() * 0.02));
        }
        return 0;
    }

    private static boolean activateAegisHalo(CombatProfile p, CombatState st, long nowMs) {
        if (!p.hasAegisArmor()) return false;
        boolean plus = p.armorTraitName().contains("强");
        st.aegisHaloUntilMs = nowMs + 3_000L;
        st.aegisDrFactor = plus ? 0.80 : 0.85;
        st.aegisPlus = plus;
        st.aegisNextHoTMs = nowMs + 1_000L;
        return true;
    }

    static int spireWaveHitDamage(int baseDamage, String affix, int enemyHp, int enemyMaxHp) {
        if ("FRENZY".equals(affix) && enemyMaxHp > 0 && enemyHp * 2 <= enemyMaxHp) {
            return Math.max(1, (int) Math.round(baseDamage * 1.20));
        }
        return baseDamage;
    }

    static int spireNextAttackTicks(String affix, int enemyHp, int enemyMaxHp) {
        if ("HASTE".equals(affix)) return 16;
        if ("FRENZY".equals(affix)) {
            return (enemyMaxHp > 0 && enemyHp * 2 <= enemyMaxHp) ? 16 : 20;
        }
        return 24;
    }

    private static void require(boolean cond, String msg) {
        if (!cond) throw new AssertionError(msg);
    }

    public static void main(String[] args) {
        long t0 = 10_000L;

        // 1. rune_frost_edge: finisher slows by 20% and boosts next strike +15%
        CombatProfile frostP = new CombatProfile("GREATSWORD", 36, 8, 120, 10, 0, "none", "无", "rune_frost_edge");
        CombatState st = new CombatState();
        st.initForMatch(frostP, t0);
        StrikeResult f1 = resolveOffensiveStrike(frostP, st, 0, 1.35, true, true, false, false, false, 1.0, t0, 0.99);
        require(f1.frostApplied() && !f1.frostConsumed(), "frost_edge should apply frost on finisher");
        require(Math.abs(enemyMoveFactor(st, t0 + 500L) - 0.80) < 1e-6, "frost_edge should apply 20% slow");
        StrikeResult f2 = resolveOffensiveStrike(frostP, st, 0, 1.0, true, false, false, false, false, 1.0, t0 + 600L, 0.99);
        require(f2.frostConsumed() && f2.mainDamage() == 41, "frost_edge should consume for +15% (36*1.15=41), got " + f2.mainDamage());

        // 2. rune_bulwark_start: 18% HP shield + first 2 hits -20%
        CombatProfile bulwarkP = new CombatProfile("GREATSWORD", 20, 6, 200, 0, 0, "none", "无", "rune_bulwark_start");
        st.initForMatch(bulwarkP, t0);
        require(activeShield(st, t0) == 36, "bulwark_start 18% of 200 = 36");
        IncomingResult b1 = resolveIncomingDamage(bulwarkP, st, 200, 30, t0 + 100L, 0.99);
        require(b1.absorbedAll() && st.bulwarkShield == 12 && st.bulwarkHitsLeft == 1, "bulwark hit 1 should take 24 from 36");
        IncomingResult b2 = resolveIncomingDamage(bulwarkP, st, 200, 20, t0 + 200L, 0.99);
        require(b2.finalHpLoss() == 4 && st.bulwarkShield == 0 && st.bulwarkHitsLeft == 0, "bulwark hit 2 overflows 16-12=4");

        // 3. rune_ember_spark: 3 stacks of crit/finisher/skill -> 35% Attack AoE burn
        CombatProfile emberP = new CombatProfile("GREATSWORD", 40, 6, 120, 0, 0, "none", "无", "rune_ember_spark");
        st.initForMatch(emberP, t0);
        require(resolveOffensiveStrike(emberP, st, 0, 1.35, true, true, false, false, false, 1.0, t0, 0.99).emberBurn() == 0, "ember 1");
        require(resolveOffensiveStrike(emberP, st, 0, 1.35, true, true, false, false, false, 1.0, t0 + 100L, 0.99).emberBurn() == 0, "ember 2");
        StrikeResult e3 = resolveOffensiveStrike(emberP, st, 0, 1.35, true, true, false, false, false, 1.0, t0 + 200L, 0.99);
        require(e3.emberBurn() == 14, "ember 3 should burn 35% of 40 = 14, got " + e3.emberBurn());

        // 4. rune_gale_step: dodge CD 34 ticks vs 50 ticks
        CombatProfile galeP = new CombatProfile("SPEAR", 20, 6, 120, 0, 0, "none", "无", "rune_gale_step");
        require(dodgeCooldownTicks(galeP) == 34 && dodgeCooldownTicks(frostP) == 50, "gale_step CD 34 vs 50");

        // 5. rune_vampiric_dew: 8% heal capped at 10 HP with 1.0s CD
        CombatProfile vampP = new CombatProfile("GREATSWORD", 200, 6, 120, 0, 0, "none", "无", "rune_vampiric_dew");
        st.initForMatch(vampP, t0);
        StrikeResult v1 = resolveOffensiveStrike(vampP, st, 0, 1.0, true, false, false, false, true, 1.0, t0, 0.99);
        StrikeResult v2 = resolveOffensiveStrike(vampP, st, 0, 1.0, true, false, false, false, true, 1.0, t0 + 500L, 0.99);
        StrikeResult v3 = resolveOffensiveStrike(vampP, st, 0, 1.0, true, false, false, false, true, 1.0, t0 + 1_100L, 0.99);
        require(v1.vampHeal() == 10 && v2.vampHeal() == 0 && v3.vampHeal() == 10, "vamp_dew 10 cap + 1.0s CD");

        // 6. rune_guard_revenge: 25% Attack + 15% ARM true damage
        CombatProfile revP = new CombatProfile("GREATSWORD", 40, 6, 120, 60, 0, "none", "无", "rune_guard_revenge");
        st.initForMatch(revP, t0);
        DefensiveProc rp = onGuardOrParry(revP, st, 60, t0);
        require(rp.revengeTrueDamage() == 19, "guard_revenge 40*0.25 + 60*0.15 = 19, got " + rp.revengeTrueDamage());

        // 7. rune_pierce_mark: 4 strikes reduce target ARM by 25% for 4s
        CombatProfile pierceP = new CombatProfile("SPEAR", 30, 6, 120, 0, 0, "none", "无", "rune_pierce_mark");
        st.initForMatch(pierceP, t0);
        for (int i = 0; i < 3; i++) {
            require(!resolveOffensiveStrike(pierceP, st, 100, 1.0, true, false, false, false, false, 1.0, t0 + i * 100L, 0.99).pierceProcced(), "pierce buildup");
        }
        require(resolveOffensiveStrike(pierceP, st, 100, 1.0, true, false, false, false, false, 1.0, t0 + 400L, 0.99).pierceProcced(), "pierce proc on 4th hit");
        require(effectiveTargetArm(100, st, t0 + 500L) == 75, "pierce reduces 100 ARM -> 75");

        // 8. rune_mana_surge: skill cast empowers next primary by +20% SP
        CombatProfile manaP = new CombatProfile("STAFF", 6, 50, 120, 0, 0, "none", "无", "rune_mana_surge");
        st.initForMatch(manaP, t0);
        onSkillCast(manaP, st, t0);
        StrikeResult m1 = resolveOffensiveStrike(manaP, st, 0, 1.0, true, false, false, false, false, 1.0, t0 + 100L, 0.99);
        StrikeResult m2 = resolveOffensiveStrike(manaP, st, 0, 1.0, true, false, false, false, false, 1.0, t0 + 200L, 0.99);
        require(m1.manaSurgeConsumed() && m1.mainDamage() == 60 && !m2.manaSurgeConsumed() && m2.mainDamage() == 50, "mana_surge +20% SP once");

        // 9. Weapon traits T3 & T4: Quake Edge, Star Chain (Spear/Crossbow), Orbit Echo
        CombatProfile q3 = new CombatProfile("GREATSWORD", 40, 6, 120, 0, 0, "trait_quake_edge", "无", "");
        CombatProfile q4 = new CombatProfile("GREATSWORD", 40, 6, 120, 0, 0, "trait_quake_edge_plus", "无", "");
        st.initForMatch(q3, t0);
        StrikeResult qr3 = resolveOffensiveStrike(q3, st, 0, 1.75, false, false, true, false, false, 1.0, t0, 0.99);
        require(qr3.quakeDamage() == 6 && !qr3.quakePlus() && Math.abs(enemyMoveFactor(st, t0 + 1_000L) - 0.75) < 1e-6, "t3 quake");
        st.initForMatch(q4, t0);
        StrikeResult qr4 = resolveOffensiveStrike(q4, st, 0, 1.75, false, false, true, false, false, 1.0, t0, 0.99);
        require(qr4.quakeDamage() == 10 && qr4.quakePlus() && Math.abs(enemyMoveFactor(st, t0 + 1_800L) - 0.70) < 1e-6, "t4 quake plus");

        CombatProfile sp4 = new CombatProfile("SPEAR", 40, 6, 120, 0, 0, "trait_star_chain_plus", "无", "");
        st.initForMatch(sp4, t0);
        resolveOffensiveStrike(sp4, st, 100, 1.0, true, false, false, false, false, 1.0, t0, 0.99);
        resolveOffensiveStrike(sp4, st, 100, 1.0, true, false, false, false, false, 1.0, t0 + 200L, 0.99);
        StrikeResult spProc = resolveOffensiveStrike(sp4, st, 100, 1.0, true, false, false, false, false, 1.0, t0 + 400L, 0.99);
        require(spProc.starChainDamage() == 24 && spProc.starChainPierce() && effectiveTargetArm(100, st, t0 + 500L) == 85, "t4 spear star chain");

        CombatProfile cb4 = new CombatProfile("CROSSBOW", 40, 6, 120, 0, 0, "trait_star_chain_plus", "无", "");
        st.initForMatch(cb4, t0);
        for (int i = 0; i < 2; i++) resolveOffensiveStrike(cb4, st, 0, 1.0, true, false, false, false, false, 1.0, t0 + i * 100L, 0.99);
        StrikeResult cbProc = resolveOffensiveStrike(cb4, st, 0, 1.0, true, false, false, false, false, 1.0, t0 + 300L, 0.99);
        require(cbProc.starChainDamage() == 22 && cbProc.starChainCdRefund(), "t4 crossbow star chain");

        CombatProfile st3 = new CombatProfile("STAFF", 6, 40, 120, 0, 0, "trait_orbit_echo", "无", "");
        CombatProfile st4 = new CombatProfile("STAFF", 6, 40, 120, 0, 0, "trait_orbit_echo_plus", "无", "");
        st.initForMatch(st3, t0);
        StrikeResult sr3 = resolveOffensiveStrike(st3, st, 0, 1.65, false, false, true, false, false, 1.0, t0, 0.99);
        st.initForMatch(st4, t0);
        StrikeResult sr4 = resolveOffensiveStrike(st4, st, 0, 1.65, false, false, true, false, false, 1.0, t0, 0.99);
        require(sr3.orbitEchoHits() == 1 && sr3.orbitEchoDamage() == 14 && sr4.orbitEchoHits() == 2 && sr4.orbitEchoDamage() == 28, "staff orbit echo T3/T4");

        // 10. Armor traits T3 & T4: Bulwark Halo, Shadow Cloak, StarWeave Veil
        CombatProfile ab4 = new CombatProfile("GREATSWORD", 20, 6, 200, 80, 0, "none", "护壁生辉（强）", "");
        st.initForMatch(ab4, t0);
        DefensiveProc abProc = onGuardOrParry(ab4, st, 80, t0);
        require(abProc.aegisHaloActivated() && resolveIncomingDamage(ab4, st, 150, 20, t0 + 500L, 0.99).finalHpLoss() == 16, "aegis halo -20% DR");
        require(tickRegen(ab4, st, 150, t0 + 1_100L) == 4 && tickRegen(ab4, st, 150, t0 + 1_200L) == 0, "aegis plus 2%/s HoT");

        CombatProfile gc4 = new CombatProfile("SPEAR", 30, 6, 100, 0, 0, "none", "遁影披风（强）", "");
        st.initForMatch(gc4, t0);
        IncomingResult gTrig = resolveIncomingDamage(gc4, st, 40, 15, t0, 0.99); // drops 40->25 (<30%)
        require(gTrig.cloakTriggered() && st.cloakGuaranteedCrit, "gale cloak triggers below 30% HP");
        IncomingResult gDodge = resolveIncomingDamage(gc4, st, 25, 15, t0 + 200L, 0.20);
        require(gDodge.dodgedByCloak(), "gale cloak 35% evasion while active");
        StrikeResult gCrit = resolveOffensiveStrike(gc4, st, 0, 1.0, true, false, false, false, false, 1.0, t0 + 300L, 0.99);
        require(gCrit.crit() && !st.cloakGuaranteedCrit, "gale cloak plus guarantees next crit");

        CombatProfile sw4 = new CombatProfile("STAFF", 6, 40, 100, 0, 0, "none", "星幕护盾（强）", "");
        st.initForMatch(sw4, t0); // initial 24% shield = 24
        require(activeShield(st, t0) == 24, "starweave plus starts with 24 shield");
        IncomingResult swBreak = resolveIncomingDamage(sw4, st, 100, 30, t0 + 100L, 0.99);
        require(swBreak.veilBroke() && swBreak.veilBurstDamage() == 6 && swBreak.finalHpLoss() == 6, "starweave break deals burst 6 and overflows 6");
        require(!onSkillCast(sw4, st, t0 + 5_000L) && onSkillCast(sw4, st, t0 + 18_500L) && activeShield(st, t0 + 18_500L) == 24, "starweave 18s CD refresh");

        // 11. Spire Act 2 affixes: HASTE & FRENZY
        require(spireNextAttackTicks("HASTE", 200, 260) == 16, "HASTE attack cadence 16 ticks");
        require(spireWaveHitDamage(32, "FRENZY", 200, 320) == 32 && spireNextAttackTicks("FRENZY", 200, 320) == 20, "FRENZY >50% HP");
        require(spireWaveHitDamage(32, "FRENZY", 160, 320) == 38 && spireNextAttackTicks("FRENZY", 160, 320) == 16, "FRENZY <=50% HP");
        require(spireWaveHitDamage(28, "BULWARK", 100, 230) == 28 && spireNextAttackTicks("BULWARK", 100, 230) == 24, "BULWARK baseline");
        require((COLOR_STAR_CYAN & 0xFFFFFF) == COLOR_STAR_CYAN && COLOR_EMBER_RED != COLOR_FROST_ICE, "palette rgb distinct");

        System.out.println("SKY_COMBAT_RULES_TESTS_PASSED");
    }
}
