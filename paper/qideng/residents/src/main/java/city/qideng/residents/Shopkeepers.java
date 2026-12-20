package city.qideng.residents;

import java.util.LinkedHashMap;
import java.util.Locale;
import java.util.UUID;
import java.util.regex.Pattern;
import net.kyori.adventure.text.TextComponent;
import org.bukkit.Bukkit;
import org.bukkit.NamespacedKey;
import org.bukkit.Registry;
import org.bukkit.entity.Villager;
import org.bukkit.persistence.PersistentDataType;
import static city.qideng.residents.Roster.Resident;
import static city.qideng.residents.Town.Profile;

/** Read-only bridge. Do not enumerate worlds or retain entity references. */
final class Shopkeepers {
    private static final NamespacedKey HOME = new NamespacedKey("qidengfrontier", "worker");
    private static final Pattern SLOT = Pattern.compile("qd_worker_[0-2]_[0-4]");
    private static final Pattern SITE = Pattern.compile("-?\\d+:-?\\d+");
    // Match the authored names exactly. A renamed villager cannot supply arbitrary model input.
    private record Craft(String label, String line) {}
    private static final Craft[][] SHOPS = {
        {
            new Craft("沈穗 · 稻香铺掌柜", "新米摊在竹席上，翻过两回，晒得就匀了。"),
            new Craft("柳墨 · 藏书楼校书", "松烟烛再短也别搁书边，上回烫掉了半个潮字。"),
            new Craft("陆川 · 绘舆坊图师", "青泥笔筒里最细的那支，专给河上的小桥描边。"),
            new Craft("江舟 · 鱼行东家", "挑张宽荷叶包鱼，走到书院门口还能闻见清香。"),
            new Craft("温兰 · 药庐郎中", "露华兰只开在湿地，今早那一枝还沾着雾。")
        }, {
            new Craft("千代 · 染织屋织手", "这匹浅葱色，是照着雨后神社的屋檐染的。"),
            new Craft("青岚 · 矢铺匠人", "做完箭杆剩下的竹片，拼起来正好是一扇小窗。"),
            new Craft("汐子 · 鱼市仲买", "把潮间灯草放回水里，夜里就知道哪儿靠船了。"),
            new Craft("雪乃 · 革屋职人", "把头一张远行地图装进枫纹框里，别忘了来时的路。"),
            new Craft("枫太 · 锻冶屋师傅", "炉子凉下来，我就替邻居刻两块樱木门牌。")
        }, {
            new Craft("艾妲 · 甲胄工坊主", "暮钟堂那扇铁花窗，弯角用的也是做肩甲的手法。"),
            new Craft("奥托 · 熏肉坊主", "炉火刚好。等晚钟敲过三声，第一排熏肉就能挂起来了。"),
            new Craft("伊莎 · 石刻师", "旧城的雕砖要迎着斜阳看，凿痕里藏着一圈麦穗。"),
            new Craft("鲁本 · 铁匠铺师傅", "把风灯挂在门廊外，赶夜路的人就认得工坊街了。"),
            new Craft("莉娅 · 书院典藏员", "白烛烧到铜托，我就收起借阅簿，去听最后一声钟。")
        }
    };

    private record Entry(String home, Resident talker) {}
    private final LinkedHashMap<String, Entry> active = new LinkedHashMap<>();
    private long serial = System.currentTimeMillis();

    static String id(UUID body) { return "shop-" + body; }

    private static Craft craft(Villager v) {
        if (!Bukkit.getPluginManager().isPluginEnabled("QidengFrontier")
                || !(v.customName() instanceof TextComponent name)) return null;
        Craft found = null;
        for (String tag : v.getScoreboardTags()) {
            if (!SLOT.matcher(tag).matches()) continue;
            if (found != null) return null;
            found = SHOPS[tag.charAt(10) - '0'][tag.charAt(12) - '0'];
        }
        return found != null && found.label.equals(name.content()) ? found : null;
    }

    private static String job(Villager v) {
        return Registry.VILLAGER_PROFESSION.getKeyOrThrow(v.getProfession()).getKey().toUpperCase(Locale.ROOT);
    }

    private static String home(Villager v) {
        var data = v.getPersistentDataContainer();
        if (!data.has(HOME, PersistentDataType.STRING)) return null;
        String marker = data.get(HOME, PersistentDataType.STRING);
        String prefix = v.getWorld().getUID() + ":";
        return marker != null && marker.startsWith(prefix) && SITE.matcher(marker.substring(prefix.length())).matches()
            ? marker : null;
    }

    Resident approach(Villager v) {
        String marker = home(v);
        if (marker == null) return null;
        Craft shop = craft(v);
        if (shop == null) return null;
        String id = id(v.getUniqueId());
        String[] label = shop.label.split(" · ", 2);
        Profile profile = new Profile(id, label[0], label[1], job(v), shop.line);
        var old = active.get(id);
        if (old != null && old.home.equals(marker) && old.talker.profile.equals(profile)) return old.talker;
        var talker = new Resident(profile, v.getUniqueId());
        talker.generation = ++serial;
        active.putLast(id, new Entry(marker, talker));
        if (active.size() > 128) active.pollFirstEntry();
        return talker;
    }

    Resident get(String id) {
        Entry e = active.get(id);
        return e == null ? null : e.talker;
    }

    boolean matches(Resident talker, Villager v) {
        String id = talker.profile.id();
        Entry e = active.get(id);
        if (e == null || e.talker != talker || !e.home.equals(home(v))) return false;
        Craft present = craft(v);
        return present != null && present.line.equals(talker.profile.specialty())
            && job(v).equals(talker.profile.trade());
    }

    void invalidate(UUID removed) {
        active.remove(id(removed));
        for (var e : active.values()) {
            var task = e.talker.pending;
            if (task != null && task.peer().equals(removed)) e.talker.pending = null;
        }
    }

    int pending() { return (int) active.values().stream().filter(e -> e.talker.pending != null).count(); }
    int size() { return active.size(); }
    void forget(UUID id) {
        for (var e : active.values()) e.talker.memory.forget(id);
    }
    void clear() { active.clear(); }
}
