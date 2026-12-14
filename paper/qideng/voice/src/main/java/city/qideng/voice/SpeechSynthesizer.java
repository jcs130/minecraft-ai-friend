package city.qideng.voice;

/**
 * Optional local CPU renderer registered with Bukkit ServicesManager.
 * Called on a worker thread, without player or world access. Never retain a line or its samples.
 * Return mono 48 kHz signed PCM (at most 6 seconds) and respect interruption.
 */
@FunctionalInterface
public interface SpeechSynthesizer {
    short[] render(String line) throws Exception;
}
