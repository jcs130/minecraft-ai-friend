package city.qideng.residents;

import org.bukkit.entity.Player;
import org.bukkit.entity.Villager;
import org.bukkit.event.Event;
import org.bukkit.event.HandlerList;

/** Notification after a private text reply. Only this listener may receive optional audio. */
public final class ResidentSpeechEvent extends Event {
    private static final HandlerList HANDLERS = new HandlerList();
    private final Villager speaker;
    private final Player listener;
    private final String line;
    private final long generation;

    ResidentSpeechEvent(Villager speaker, Player listener, String line, long generation) {
        this.speaker = speaker;
        this.listener = listener;
        this.line = line;
        this.generation = generation;
    }

    public Villager getSpeaker() { return speaker; }
    public Player getListener() { return listener; }
    public String getLine() { return line; }
    public long getGeneration() { return generation; }
    public HandlerList getHandlers() { return HANDLERS; }
    public static HandlerList getHandlerList() { return HANDLERS; }
}
