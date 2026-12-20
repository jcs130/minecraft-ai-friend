package org.afuhome.agentfriend;

final class TrialEntryPromptTest {
    private static int checks;
    private static void check(boolean ok, String message) {
        if (!ok) throw new AssertionError(message);
        checks++;
    }
    public static void main(String[] args) {
        String command = "/mycli arena start confirm 01234567-1234-1234-1234-0123456789ab";
        long until = 45_000;
        String first = DungeonManager.entryPrompt(until, 0, command, false, false);
        check(first.contains("45 秒") && first.contains("二次确认") && first.contains("先去补给"), "first review offers both choices");
        check(first.contains(command) && !first.contains("重复开场"), "original command");
        String retry = DungeonManager.entryPrompt(until, 22_000, command, true, false);
        check(retry.contains("23 秒") && retry.contains("重复开场不会确认或延时"), "retry does not advertise a new deadline");
        check(retry.contains(command) && retry.contains("确认入场"), "retry retains command and menu");
        check(DungeonManager.entryPrompt(until, 42_000, command, true, false).contains("3 秒"), "third review");
        check(DungeonManager.entryPrompt(until, 44_999, command, true, false).contains("1 秒"), "round up fractional seconds");
        String expired = DungeonManager.entryPrompt(until, until, command, true, false);
        check(expired.contains("过期") && !expired.contains(command), "no expired command in the prompt");
        String rest = command.replace("start", "rest");
        String stale = DungeonManager.entryPrompt(until, 30_000, rest, true, true);
        check(stale.contains("不匹配") && stale.contains("15 秒") && stale.contains(rest), "stale token shows current checkpoint offer");
        System.out.println("TrialEntryPromptTest: " + checks + " checks passed");
    }
}
