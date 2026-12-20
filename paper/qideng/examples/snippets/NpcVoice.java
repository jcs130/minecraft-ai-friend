package city.demo;

import java.util.UUID;
import java.util.function.Predicate;
import java.util.function.Supplier;
import de.maxhenkel.voicechat.api.VoicechatServerApi;
import de.maxhenkel.voicechat.api.audiochannel.AudioPlayer;

final class NpcVoice {
    static AudioPlayer play(VoicechatServerApi api, org.bukkit.entity.Entity body,
                            Predicate<UUID> audible, Supplier<short[]> frames) {
        var ch = api.createEntityAudioChannel(UUID.randomUUID(), api.fromEntity(body));
        if (ch == null) throw new IllegalStateException("channel unavailable");
        ch.setDistance(12.0f);
        ch.setFilter(listener -> audible.test(listener.getUuid()));
        var encoder = api.createEncoder();
        var player = api.createAudioPlayer(ch, encoder, frames);
        player.setOnStopped(encoder::close);
        player.startPlaying();
        return player;
    }
}
