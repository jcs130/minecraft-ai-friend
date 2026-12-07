package org.afuhome.agentfriend;

/** Pure situational guidance signal builder for player Guide Fairy companions. */
final class GuideFairySignals {
    record Signal(String key, String priority, String summary) { }

    private static final String[] BEARINGS = {
            "正东", "东南", "正南", "西南", "正西", "西北", "正北", "东北"
    };
    private static final String[] GUIDE_BEARINGS = {
            "正东", "东偏南", "东南", "南偏东", "正南", "南偏西", "西南", "西偏南",
            "正西", "西偏北", "西北", "北偏西", "正北", "北偏东", "东北", "东偏北"
    };

    private GuideFairySignals() { }

    static String areaName(String world, double x, double z) {
        if ("world".equals(world) || "minecraft:overworld".equals(world)) {
            if (distSq(x, z, -1112.0, -600.0) <= 90 * 90) return "千灯新村";
            if (distSq(x, z, -590.0, -314.0) <= 55 * 55) return "村庄练习塔";
            if (distSq(x, z, -543.0, -439.0) <= 140 * 140) return "千灯主城";
            if (distSq(x, z, -1072.0, -1120.0) <= 80 * 80) return "北方黑旗林营";
            return "主世界野外";
        }
        if ("aincrad".equals(world) || "minecraft:aincrad".equals(world)) {
            if (distSq(x, z, -547.0, 911.0) <= 180 * 180) return "艾恩葛朗特·起始之城";
            if (distSq(x, z, 856.0, -1144.0) <= 150 * 150) return "艾恩葛朗特第一层前哨";
            return "艾恩葛朗特";
        }
        if ("folkways_settlement".equals(world) || "qiandengji:folkways_settlement".equals(world)) return "青穗里";
        if ("world_nether".equals(world) || "minecraft:the_nether".equals(world)) return "下界";
        if ("world_the_end".equals(world) || "minecraft:the_end".equals(world)) return "末地";
        return world == null || world.isBlank() ? "未知区域" : world;
    }

    static String supplyHint(String areaName, boolean inDungeon) {
        if (inDungeon) return "先脱战，安全离场后再补给";
        return switch (areaName) {
            case "千灯新村" -> "到新村广场西北的旅人互助仓补给";
            case "千灯主城" -> "到主城公会门前的公共补给箱";
            case "村庄练习塔" -> "到练习塔入口找试炼管理员打开补给商店";
            case "青穗里" -> "回新村旅人互助仓补给";
            default -> "先回最近的安全点补给";
        };
    }

    static boolean armorWarningTime(long dayTime) {
        return dayTime >= 12000 && dayTime < 23000;
    }

    static String worldLabel(String world) {
        return switch (world == null ? "" : world) {
            case "world", "minecraft:overworld" -> "千灯主世界";
            case "aincrad", "minecraft:aincrad" -> "艾恩葛朗特";
            case "world_nether", "minecraft:the_nether" -> "下界";
            case "world_the_end", "minecraft:the_end" -> "末地";
            case "folkways_settlement", "qiandengji:folkways_settlement" -> "青穗里";
            default -> world == null || world.isBlank() ? "目标世界" : world;
        };
    }

    static String directionHint(String playerWorld, double px, double pz,
                                String targetWorld, double tx, double tz) {
        return directionHint(playerWorld, px, 0.0, pz, targetWorld, tx, 0.0, tz, 6.0);
    }

    static String directionHint(String playerWorld, double px, double py, double pz,
                                String targetWorld, double tx, double ty, double tz,
                                double arrivalRadius) {
        return directionHint(BEARINGS, playerWorld, px, py, pz, targetWorld, tx, ty, tz, arrivalRadius);
    }

    static String guideDirectionHint(String playerWorld, double px, double py, double pz,
                                     String targetWorld, double tx, double ty, double tz) {
        return directionHint(GUIDE_BEARINGS, playerWorld, px, py, pz, targetWorld, tx, ty, tz, 6.0);
    }

    private static String directionHint(String[] bearings, String playerWorld, double px, double py, double pz,
                                         String targetWorld, double tx, double ty, double tz, double arrivalRadius) {
        if (targetWorld == null || targetWorld.isBlank()) return "";
        if (!sameWorld(playerWorld, targetWorld)) {
            return "在「" + worldLabel(targetWorld) + "」，可通过城门或打开指南针传送";
        }
        double dx = tx - px;
        double dy = ty - py;
        double dz = tz - pz;
        double horiz = Math.hypot(dx, dz);
        double dist3d = Math.sqrt(dx * dx + dy * dy + dz * dz);
        double absDy = Math.abs(dy);
        double deg = Math.toDegrees(Math.atan2(dz, dx));
        double sectorWidth = 360.0 / bearings.length;
        int idx = Math.floorMod((int) Math.floor((deg + sectorWidth / 2.0) / sectorWidth), bearings.length);
        if (absDy >= 5.0) {
            String vertical = dy > 0
                    ? "上方约 " + Math.round(dy) + " 格（需向上层或找阶梯/入口）"
                    : "下方约 " + Math.round(-dy) + " 格（需向下层或找阶梯/入口）";
            if (horiz <= 6.0) return vertical;
            return bearings[idx] + "方向约 " + Math.round(horiz) + " 格、" + vertical;
        }
        if (dist3d <= 6.0) return "就在身旁";
        if (arrivalRadius > 6.0 && dist3d <= arrivalRadius) {
            return "已抵达目标区域附近（约 " + Math.round(dist3d) + " 格）";
        }
        return bearings[idx] + "方向约 " + Math.round(horiz) + " 格";
    }

    static Signal selectSignal(boolean downed, boolean lowHealth, double health, double maxHealth,
                               boolean hungry, boolean hasFoodInBag, boolean inDungeon,
                               boolean isNightOutdoors, int armorPieces, boolean hasStarterKit,
                               String areaName, String chapterTitle, String stageId,
                               String stageTitle, String stageDescription, String directionHint,
                               int progressCurrent, int progressTarget) {
        return selectSignal(downed, lowHealth, health, maxHealth, hungry, hasFoodInBag,
                false, inDungeon, isNightOutdoors, armorPieces, hasStarterKit, areaName,
                "", true, chapterTitle, "", stageId, stageTitle, stageDescription, directionHint,
                progressCurrent, progressTarget);
    }

    static Signal selectSignal(boolean downed, boolean lowHealth, double health, double maxHealth,
                               boolean hungry, boolean hasFoodInBag, boolean canCastSelfHeal,
                               boolean inDungeon, boolean isNightOutdoors, int armorPieces,
                               boolean hasStarterKit, String areaName, String dengyaHint,
                               boolean dengyaNearby, String chapterTitle, String chapterId,
                               String stageId, String stageTitle, String stageDescription,
                               String directionHint, int progressCurrent, int progressTarget) {
        if (downed) {
            return new Signal("urgent:downed", "urgent",
                    "伙伴已倒地，安抚对方保持冷静并等待队友或伙伴救援");
        }
        if (lowHealth) {
            int hp = Math.max(0, (int) Math.round(health));
            int maxHp = Math.max(1, (int) Math.round(maxHealth));
            String advice;
            if (hasFoodInBag && canCastSelfHeal) {
                advice = "生命值偏低（" + hp + "/" + maxHp + "），提醒吃背包里的食物或施放圣愈术回血";
            } else if (hasFoodInBag) {
                advice = "生命值偏低（" + hp + "/" + maxHp + "），提醒先拉开距离吃背包里的食物回血";
            } else if (canCastSelfHeal) {
                advice = "生命值偏低（" + hp + "/" + maxHp + "），提醒拉开距离施放圣愈术回血";
            } else {
                advice = "生命值偏低（" + hp + "/" + maxHp + "）且暂无食物与可用治疗技，提醒立刻后撤脱战、向队友或伙伴求助并回安全点补给";
            }
            return new Signal("urgent:low_health", "urgent", advice);
        }
        if (hungry) {
            if (hasFoodInBag) {
                return new Signal("urgent:hungry", "urgent",
                        "饱食度偏低，提醒吃点背包里的食物补充体力");
            }
            return new Signal("urgent:hungry_no_food", "urgent",
                    "饱食度偏低且背包没有食物，提醒" + supplyHint(areaName, inDungeon));
        }
        if (isNightOutdoors && armorPieces < 2 && !inDungeon) {
            return new Signal("urgent:night_no_armor", "urgent",
                    "天色转暗且护甲较少，提醒先在安全处照明、穿上护甲，再外出冒险");
        }
        if (inDungeon) {
            return new Signal("guide:in_dungeon", "guide",
                    "正在试炼或副本战斗中，简短鼓劲并提醒留意走位与回复");
        }
        if (!hasStarterKit && "千灯新村".equals(areaName)) {
            String where = dengyaNearby
                    ? "身旁向导「灯芽」"
                    : ((dengyaHint == null || dengyaHint.isBlank() ? "新村广场" : dengyaHint) + "的向导「灯芽」");
            return new Signal("guide:starter_kit", "guide",
                    "还在千灯新村且未领新兵装，提醒用罗盘主线页领取新兵启程包；可了解" + where + "的迎新指引");
        }
        if (stageId != null && !stageId.isBlank()) {
            String chapterPrefix = chapterId != null && !chapterId.isBlank() ? chapterId + ":" : "";
            String key = "stage:" + chapterPrefix + stageId;
            String progress = progressTarget > 0 ? "（进度 " + progressCurrent + "/" + progressTarget + "）" : "";
            String dir = directionHint != null && !directionHint.isBlank() ? "，目标" + directionHint : "";
            String desc = stageDescription == null ? "" : stageDescription;
            String chapter = chapterTitle == null || chapterTitle.isBlank() ? "主线" : chapterTitle;
            return new Signal(key, "guide",
                    "当前「" + chapter + " · " + stageTitle + "」" + progress + dir + "；" + desc);
        }
        return null;
    }

    private static boolean sameWorld(String a, String b) {
        if (a == null || b == null) return false;
        return normalizeWorld(a).equals(normalizeWorld(b));
    }

    private static String normalizeWorld(String w) {
        return switch (w) {
            case "minecraft:overworld" -> "world";
            case "minecraft:the_nether" -> "world_nether";
            case "minecraft:the_end" -> "world_the_end";
            case "minecraft:aincrad" -> "aincrad";
            case "folkways_settlement" -> "qiandengji:folkways_settlement";
            default -> w;
        };
    }

    private static double distSq(double x1, double z1, double x2, double z2) {
        double dx = x1 - x2, dz = z1 - z2;
        return dx * dx + dz * dz;
    }
}
