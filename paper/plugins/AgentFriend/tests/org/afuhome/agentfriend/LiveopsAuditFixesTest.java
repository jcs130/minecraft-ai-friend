package org.afuhome.agentfriend;

/** Regressions for SiteDungeonManager unknown dungeon ID guard:
 *  NullPointerException in SiteDungeonManager.info/start when siteView(id) is null for unknown dungeon IDs. */
public final class LiveopsAuditFixesTest {
    private static int checks;

    private static void check(boolean ok, String label) {
        checks++;
        if (!ok) throw new AssertionError("FAILED: " + label);
    }

    public static void main(String[] args) {
        testUnknownSiteGuard();
        System.out.println("PASS " + checks + " liveops-audit regression checks");
    }

    private static void testUnknownSiteGuard() {
        for (String unknownId : new String[]{"tm_mineshaft_echoes", "pillager_bastion"}) {
            try {
                SiteDungeonManager.requireKnownSite(null);
                throw new AssertionError("expected unknown_dungeon for " + unknownId);
            } catch (IllegalArgumentException expected) {
                check("unknown_dungeon".equals(expected.getMessage()), "null siteView throws unknown_dungeon for " + unknownId);
            }
            ActionFeedback.Advice advice = ActionFeedback.advice("dungeon", "unknown_dungeon", unknownId);
            check(advice != null, "unknown_dungeon has structured advice for " + unknownId);
            check(!advice.commands().isEmpty() && "/mycli dungeon list --json".equals(advice.commands().getFirst()),
                    "unknown_dungeon nextCommand points to /mycli dungeon list --json");
        }
        Object sentinel = new Object();
        check(SiteDungeonManager.requireKnownSite(sentinel) == sentinel, "known site passes through unchanged");
    }
}
