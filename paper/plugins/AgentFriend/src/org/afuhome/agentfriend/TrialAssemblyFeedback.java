package org.afuhome.agentfriend;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;
import java.util.HashMap;
import java.util.Map;
import java.util.UUID;

/** Advice only. This snapshot cannot grant admission, perform travel or promise a rescue. */
final class TrialAssemblyFeedback {
    static final String NOTICE = "同队试炼正在集结。如愿参加，请自己到试炼塔围墙内的集合台报到。未到场不会自动入场。";
    static final String RULE = "伙伴只按登记主人的资格随行。跟在队友身边不等于参赛，实际到场和救援另行核验。";
    private static final Map<String,String> DETAILS = Map.ofEntries(
        Map.entry("eligible_to_follow", "具备随行条件，尚未确认到场"),
        Map.entry("no_registered_partner", "没有登记主伙伴"),
        Map.entry("owner_not_checked_in", "主人未签到，不能随本次出发"),
        Map.entry("owner_unavailable", "主人当前不能入场"),
        Map.entry("body_unavailable", "伙伴未加载或不可用"),
        Map.entry("not_authorized", "未通过主人或主伙伴授权"),
        Map.entry("managed_movement", "移动正由其他控制器接管"),
        Map.entry("not_following", "当前任务、驻守或交互状态不允许随行"),
        Map.entry("out_of_range", "不在可随行范围"),
        Map.entry("unverified", "暂时无法核实随行条件")
    );

    static JsonObject companion(String code) {
        if (code == null || !DETAILS.containsKey(code)) code = "unverified";
        var item = new JsonObject();
        item.addProperty("reason", code);
        item.addProperty("detail", DETAILS.get(code));
        item.addProperty("phase", "departure_check");
        if (!code.equals("unverified")) item.addProperty("eligibleToFollow", code.equals("eligible_to_follow"));
        return item;
    }

    static JsonArray absentees(Map<UUID,String> visibleNames) {
        var items = new JsonArray();
        visibleNames.entrySet().stream().sorted(Map.Entry.comparingByKey()).forEach(e -> {
            var row = new JsonObject();
            if (!e.getValue().isBlank()) {
                row.addProperty("name", e.getValue());
                row.addProperty("uuid", e.getKey().toString());
                row.addProperty("reason", "not_on_platform");
                row.addProperty("detail", "已组队，尚未到集合台报到");
            } else {
                row.addProperty("reason", "unavailable");
                row.addProperty("detail", "未签到，可能离线或当前不可用");
            }
            row.addProperty("canEnterOnConfirmation", false);
            row.add("companion", companion("owner_not_checked_in"));
            items.add(row);
        });
        return items;
    }

    static boolean solo(long admitted, int checkedIn, int absent) {
        return admitted == 1 && checkedIn + absent > 1;
    }

    static JsonObject reminder(long until) {
        var event = new JsonObject();
        event.addProperty("schemaVersion", 1);
        event.addProperty("event", "trial_assembly");
        event.addProperty("detail", NOTICE);
        event.addProperty("expiresAtMs", until);
        event.addProperty("statusCommand", "/mycli arena status --json");
        event.addProperty("requiresSelfCheckIn", true);
        return event;
    }

    /** One team notification per recipient, even if several teammates start offers. */
    static final class Reminders {
        private final Map<UUID, Long> after = new HashMap<>();
        boolean reserve(UUID id, long now, long until) {
            after.values().removeIf(t -> t <= now);
            return until > now && after.putIfAbsent(id, until) == null;
        }
    }
}
