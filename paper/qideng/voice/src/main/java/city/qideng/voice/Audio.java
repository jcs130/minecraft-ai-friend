package city.qideng.voice;

import java.util.UUID;
import java.util.concurrent.Future;
import java.util.function.BooleanSupplier;
import java.util.function.Consumer;
import org.bukkit.entity.LivingEntity;

/** Keep every SVC type out of the plugin entry point. */
interface Audio {
    interface Channel {
        void send(byte[] opus);
        void flush();
    }

    boolean ready();
    VoiceGate.Connection connection(UUID id);
    VoiceInput.Decoder decoder();
    Channel open(LivingEntity body, UUID listener, BooleanSupplier authorized);
    Future<byte[][]> encode(SpeechSynthesizer renderer, String line);
    void probe(Consumer<String> result);
    void close();

    static short[] chime(String ignored) {
        short[] samples = new short[48_000];
        for (int i = 0; i < samples.length; i++) {
            int t = i % 24_000;
            double envelope = Math.min(1, t / 480.0) * Math.exp(-t / 7800.0);
            int frequency = i < 24_000 ? 440 : 660;
            samples[i] = (short) (2400 * envelope * Math.sin(2 * Math.PI * t * frequency / 48_000));
        }
        return samples;
    }
}
