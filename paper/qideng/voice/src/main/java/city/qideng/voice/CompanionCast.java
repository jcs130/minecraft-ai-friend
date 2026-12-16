package city.qideng.voice;

/**
 * Supplies a rendering function for the installed local cast. Resolution is synchronous on the
 * main thread. The returned function has no access to Bukkit and runs on the voice worker.
 */
@FunctionalInterface
public interface CompanionCast {
    SpeechSynthesizer select(String role);
    /** An explicitly routed, one-listener partner reply. Public residents stay on select(). */
    default SpeechSynthesizer personal(String role) { return select(role); }
}
