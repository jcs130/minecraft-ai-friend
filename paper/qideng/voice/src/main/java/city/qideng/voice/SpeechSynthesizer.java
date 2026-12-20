package city.qideng.voice;

/**
 * Optional local renderer registered with Bukkit ServicesManager.
 * Called on a worker thread, without player or world access. Never retain dialog or its samples. A fixed public asset may be reused.
 * Return mono 48 kHz signed PCM (at most 6 seconds) and respect interruption.
 */
@FunctionalInterface
public interface SpeechSynthesizer {
    short[] render(String line) throws Exception;
}
