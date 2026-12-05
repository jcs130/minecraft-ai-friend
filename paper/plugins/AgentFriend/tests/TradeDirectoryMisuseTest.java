package org.afuhome.agentfriend;

/** Checks trade-board command misuse detection without requiring a live server. */
public final class TradeDirectoryMisuseTest {
    private static int checks;

    private static void check(boolean value, String message) {
        checks++;
        if (!value) throw new AssertionError(message);
    }

    public static void main(String[] args) {
        String merchantHint = TradeDirectory.misuseHint("buy", "s-0ca8e5d5");
        check(merchantHint != null && merchantHint.contains("/mycli trade info s-0ca8e5d5")
                && merchantHint.contains("/mycli trade shop buy"),
                "merchant ID passed to trade buy should redirect to info/locate/shop buy");

        String villagerHint = TradeDirectory.misuseHint("find", "v-1a2b3c4d 面包");
        check(villagerHint != null && villagerHint.contains("/mycli trade info v-1a2b3c4d"),
                "villager ID passed to trade find should redirect to info/locate");

        String repeatedNumberHint = TradeDirectory.misuseHint("buy", "面包 1 1 1");
        check(repeatedNumberHint != null && repeatedNumberHint.contains("不接受购买数量")
                && repeatedNumberHint.contains("/mycli trade shop buy"),
                "trailing quantity arguments should be rejected with clear usage");

        String uuidHint = TradeDirectory.misuseHint("buy", "0ca8e5d5-7ec0-48d6-94fc-5ec19c72e044");
        check(uuidHint != null && uuidHint.contains("/mycli trade info s-0ca8e5d5")
                && uuidHint.contains("numen_trade"),
                "full UUID passed to trade buy should redirect to item query / info / numen_trade");

        String uuidQtyHint = TradeDirectory.misuseHint("buy", "0ca8e5d5-7ec0-48d6-94fc-5ec19c72e044 1");
        check(uuidQtyHint != null && uuidQtyHint.contains("/mycli trade info s-0ca8e5d5"),
                "full UUID + trailing number passed to trade buy should be rejected");

        check(TradeDirectory.misuseHint("buy", "emerald") == null, "English item query allowed");

        check(TradeDirectory.misuseHint("buy", "面包") == null, "normal Chinese item query allowed");
        check(TradeDirectory.misuseHint("buy", "minecraft:enchanted_book") == null, "namespaced item query allowed");
        check(TradeDirectory.misuseHint("sell", "小麦") == null, "sell item query allowed");
        check(TradeDirectory.misuseHint("find", "地图#1") == null, "map label query allowed");
        check(TradeDirectory.misuseHint("buy", "") == null, "empty query handled by normal flow");
        System.out.println("PASS " + checks + " TradeDirectory misuse checks");
    }
}
