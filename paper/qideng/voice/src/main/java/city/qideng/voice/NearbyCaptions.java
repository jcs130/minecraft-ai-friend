package city.qideng.voice;

import city.qideng.session.Session;
import java.util.IdentityHashMap;
import java.util.Map;
import java.util.UUID;
import net.kyori.adventure.text.Component;
import static net.kyori.adventure.text.format.NamedTextColor.*;
import org.bukkit.Bukkit;
import org.bukkit.NamespacedKey;
import org.bukkit.World;
import org.bukkit.entity.Player;
import org.bukkit.persistence.PersistentDataType;

/** A single nearby utterance. Main thread only. No Bukkit chat event or speech history. */
final class NearbyCaptions {
    private static final NamespacedKey HIDDEN=new NamespacedKey("qideng","hide_voice_captions");
    private final Player speaker;
    private final World world;
    // Keep the concrete session, never look up a new recipient by name or UUID.
    private final Map<Player,Double> audience=new IdentityHashMap<>();
    private double radius=48;
    private boolean sent;

    NearbyCaptions(Player speaker,double range) {
        this.speaker=speaker;
        world=speaker.getWorld();
        for(Player listener:world.getPlayers()) audience.put(listener,0d);
        retain(range);
    }
    private boolean local(Player p) {
        return p.isOnline() && Bukkit.getPlayer(p.getUniqueId())==p && p.getWorld()==world
            && p.hasPermission("qideng.chat.local") && Session.ready(p) && !p.hasMetadata("NPC");
    }
    void retain(double range) {
        if(sent || !Double.isFinite(range) || range<0 || !local(speaker)) { audience.clear(); return; }
        radius=Math.min(radius,range);
        var at=speaker.getLocation();
        audience.entrySet().removeIf(entry->{
            var p=entry.getKey();
            if(!local(p) || hidden(p) || !p.canSee(speaker) || !speaker.canSee(p)) return true;
            double farthest=Math.max(entry.getValue(),p.getLocation().distanceSquared(at));
            if(farthest>radius*radius) return true;
            entry.setValue(farthest);
            return false;
        });
    }
    boolean empty() { return audience.isEmpty(); }
    void send(UUID utterance,String words) {
        if(sent || utterance==null || words==null || words.isBlank() || words.length()>240
                || words.chars().anyMatch(Character::isISOControl)) return;
        retain(radius);
        sent=true;
        Component caption=Component.text("[附近]",DARK_AQUA).append(Component.text("[语音识别] ",AQUA))
            .append(Component.text(speaker.getName()+"：",GOLD)).append(Component.text(words.strip(),WHITE));
        for(Player p:audience.keySet()) p.sendMessage(caption);
        audience.clear();
    }
    static boolean hidden(Player p) {
        return p.getPersistentDataContainer().has(HIDDEN,PersistentDataType.BYTE);
    }
    static boolean command(Player p,String[] args) {
        if(args.length==0 || !args[0].equalsIgnoreCase("captions")) return false;
        if(args.length==2 && args[1].equalsIgnoreCase("on")) p.getPersistentDataContainer().remove(HIDDEN);
        else if(args.length==2 && args[1].equalsIgnoreCase("off"))
            p.getPersistentDataContainer().set(HIDDEN,PersistentDataType.BYTE,(byte)1);
        else { p.sendMessage("用 /qdvoice captions on 或 off 设置是否接收附近语音字幕。"); return true; }
        p.sendMessage(hidden(p)?"已关闭附近语音字幕，仅影响你的聊天栏。":"已开启附近语音字幕。");
        return true;
    }
}
