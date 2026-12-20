package city.qideng.residents;

import java.util.LinkedHashMap;
import java.util.List;
import java.util.UUID;

/** No server objects cross the decision boundary. */
final class Town {
    record Profile(String id, String name, String role, String trade, String specialty) {}

    static final List<Profile> PEOPLE = List.of(
        new Profile("r01", "木槿", "码头药师", "CLERIC", "我把晾好的薄荷分给了夜航的人。"),
        new Profile("r02", "闻潮", "摆渡人", "FISHERMAN", "看桥墩的水线，午后还要涨潮。"),
        new Profile("r03", "雨笺", "抄书人", "LIBRARIAN", "我在校对旧灯塔的值夜簿。"),
        new Profile("r04", "山栀", "茶农", "FARMER", "茶青要摊薄些，才能留下花香。"),
        new Profile("r05", "归帆", "绘图师", "CARTOGRAPHER", "我在图上补了一条退潮才有的小路。"),
        new Profile("r06", "素织", "染匠", "SHEPHERD", "今年的靛蓝很像清早的云影。"),
        new Profile("r07", "石榴", "修桥人", "MASON", "桥栏上的鱼纹是老师傅刻的。"),
        new Profile("r08", "砚秋", "制靴匠", "LEATHERWORKER", "在湿木板上走，鞋底得刻深纹。"),
        new Profile("r09", "竹声", "修灯匠", "TOOLSMITH", "灯座修好了，等日落再来试亮。"),
        new Profile("r10", "阿禾", "面包师", "FARMER", "新麦刚磨好，出炉时记得来。"),
        new Profile("r11", "弦月", "织网人", "FISHERMAN", "潮声很轻，正好在岸边补网。"),
        new Profile("r12", "槐安", "说书人", "LIBRARIAN", "今天要讲的是一盏忘了熄灭的灯。")
    );

    enum Topic { HELLO, WORK, VISIT }
    enum Fault { NONE, OFFLINE, TIMEOUT, INVALID, EXPIRED, REBOUND }
    enum Result { OK, OFFLINE, TIMEOUT, INVALID, EXPIRED, STALE, AWAY, BUSY }
    record Context(Profile self, Topic topic, boolean met, boolean rain, boolean night) {
        List<String> candidates() {
            return switch (topic) {
                case HELLO -> List.of(met ? "again" : "hello", "work");
                case WORK -> List.of("work", "weather");
                case VISIT -> List.of("work", "weather", "wait");
            };
        }

        String line(String choice) {
            return switch (choice) {
                case "hello" -> "初次见面，我是" + self.role + self.name + "。";
                case "again" -> "又见面了，今天过得好吗？";
                case "work" -> self.specialty;
                case "weather" -> rain ? "下雨了，来屋檐下歇会儿吧。" :
                    night ? "天色晚了，回程沿着灯走吧。" : "天晴，去桥上看看水色吧。";
                case "wait" -> "";
                default -> throw new IllegalArgumentException("unknown candidate");
            };
        }
    }

    // A resident remembers only direct encounters. No utterance or global chat history.
    static final class Memory {
        private final LinkedHashMap<UUID, Boolean> met = new LinkedHashMap<>();
        boolean knows(UUID peer) { return met.containsKey(peer); }
        void forget(UUID peer) { met.remove(peer); }
        void remember(UUID peer) {
            met.putLast(peer, true);
            if (met.size() > 32) met.pollFirstEntry();
        }
    }

    record Plan(Context input, UUID body, UUID world, UUID peer, long generation,
                long submitted, long deadline, Fault fault, int range) {
        Result check(long now, long current, String choice) {
            if (generation != current) return Result.STALE;
            if (now - deadline >= 0) return Result.EXPIRED;
            return input.candidates().contains(choice) ? Result.OK : Result.INVALID;
        }
    }

    static String replay(Context input) {
        if (input.topic != Topic.VISIT) return input.candidates().getFirst();
        if (input.night) return "wait";
        return input.met || input.rain ? "weather" : "work";
    }
}
