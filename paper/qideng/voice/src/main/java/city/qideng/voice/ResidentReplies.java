package city.qideng.voice;

import city.qideng.residents.ResidentSpeechEvent;
import city.qideng.residents.Residents;
import org.bukkit.event.EventHandler;
import org.bukkit.event.Listener;
import org.bukkit.plugin.Plugin;

/** Loaded only when the residents module is present. Text was already sent privately. */
final class ResidentReplies implements Listener {
    private final QidengVoice voice;
    private final Residents residents;

    ResidentReplies(QidengVoice voice, Plugin residents) {
        this.voice = voice;
        this.residents = (Residents) residents;
    }

    @EventHandler
    public void reply(ResidentSpeechEvent event) {
        var body = event.getSpeaker();
        var id = body.getUniqueId();
        voice.play(event.getListener(), body, event.getGeneration(),
                () -> residents.isEnabled() ? residents.bodyGeneration(id) : -1,
                event.getLine(), false);
    }
}
