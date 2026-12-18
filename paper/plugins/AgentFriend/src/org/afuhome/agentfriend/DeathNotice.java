package org.afuhome.agentfriend;

/** Death receipts own inventory claims. Respawn routing must work without that receipt. */
final class DeathNotice {
    private DeathNotice() {}

    static String result(boolean kept, boolean drops) {
        if (drops) return "本次死亡确有物品掉落，请重生后核对背包；不要在危险处盲目找回。";
        if (kept) return "本次死亡背包和已穿装备保留，不必返回寻找掉落物。";
        return "本次死亡没有记录到物品掉落，请重生后核对背包。";
    }

    static String route(boolean bedOrAnchor, Integer distance) {
        String place = bedOrAnchor ? "你已在床或重生锚附近重生" : "你已重生";
        String note = distance == null ? "" : distance < 0 ? "（阵亡点在另一个世界）"
                : "（距阵亡点约 " + distance + " 格）";
        return place + note + "。随身物品请核对背包和本次[死亡结果]。";
    }
}
