package org.afuhome.agentfriend;

public final class LandNoticeBoardsWorldTest {
    private static void check(boolean ok, String label) {
        if (!ok) throw new AssertionError(label);
    }

    public static void main(String[] args) {
        check(LandNoticeBoards.validWorldName("world", false), "default overworld");
        check(LandNoticeBoards.validWorldName("world_nether", false), "default nether");
        check(LandNoticeBoards.validWorldName("world_the_end", false), "default the end");
        check(LandNoticeBoards.validWorldName("aincrad", false), "configured aincrad world");
        check(LandNoticeBoards.validWorldName("qiandengji:folkways_settlement", true), "loaded namespaced custom world");
        check(!LandNoticeBoards.validWorldName("unknown_unloaded", false), "unloaded unknown world rejected");
        check(!LandNoticeBoards.validWorldName(null, true), "null rejected");
        check(!LandNoticeBoards.validWorldName("", true), "empty rejected");
        check(!LandNoticeBoards.validWorldName("../evil", true), "path traversal rejected");
        check(!LandNoticeBoards.validWorldName("a..b", true), "double dot rejected");
        check(!LandNoticeBoards.validWorldName("WORLD", true), "uppercase rejected");
        System.out.println("LandNoticeBoardsWorldTest passed");
    }
}
