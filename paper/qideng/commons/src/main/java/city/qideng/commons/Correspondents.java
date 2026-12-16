package city.qideng.commons;

import java.util.Collection;
import java.util.function.Predicate;
import org.bukkit.entity.Player;

/**
 * Local, main-thread-only service. The provider owns identity, character and presence.
 * The mailbox owns consent, delivery and progress. No private player chat crosses this boundary.
 */
public interface Correspondents {
    /** The stable working role still selects trip rules. Only the thumbnail changes on a refit. */
    record Card(String id,String name,String job,String place,int face,String revision,boolean available,
                int outfit,int portrait) {
        public Card(String id,String name,String job,String place,int face,String revision,boolean available){
            this(id,name,job,place,face,revision,available,face<0?-1-face:-1,-1);
        }
        public boolean companion() { return face<0; }
    }
    /** Optional owner-only projection. Does not adopt the body or grant any right to act as it. */
    record Outfit(String name,String job,int style,long generation,String model) {
        public Outfit(String name,String job,int style,long generation){this(name,job,style,generation,"");}
    }
    record Garment(String digest,String key,String title,String sex,String credit) {}
    /** Immutable server catalog. Never accepts a path, model bytes or an arbitrary client selection. */
    interface PersonalWardrobe {
        java.util.List<Garment> collection(Player owner);
        /** Identity metadata for restoring a saved role before client capabilities arrive.
         * This is never evidence that a model can be selected, previewed or transmitted. */
        default Garment remembered(Player owner,String digest){
            return collection(owner).stream().filter(g->g.digest().equals(digest)).findFirst().orElse(null);
        }
        boolean active(Player owner);
        /** A temporary owner-only projection. No changes to persisted outfits or entity identity. */
        default boolean preview(Player owner,org.bukkit.entity.Villager body,long generation,String digest){return false;}
    }
    default Outfit outfit(Player owner,org.bukkit.entity.Villager body){return null;}
    default void redress(Player owner,org.bukkit.entity.Villager body,long generation){}
    /** Explicit, private conversation only. Every proposal leads to an existing read-only
     * screen. No permissions, world objects, account identifiers or command strings. */
    interface CompanionMind {
        record Preferences(String next,String known,boolean mentioned) {}
        record Prompt(String job,String manner,String origin,String wish,String words,String interests,
                      String situation,java.util.List<String> suggestions){
            public Prompt{suggestions=java.util.List.copyOf(suggestions);}
        }
        record Answer(String suggestion,String sentence) {}
        Preferences preferences(String previous,String words);
        /** Completion always occurs on the main thread. Null means use the scripted answer. */
        boolean consider(Prompt prompt,java.util.function.Consumer<Answer> complete);
    }
    record Plan(String route,String title,String letter,String meet,String thanks) {}
    /** A public landmark or midpoint of an authored patrol. Never a live entity or player coordinate. */
    /** A named public role, projected for a single observer. Null when there is no
     * live, tracked body. Static district hints are a separate source. */
    record Sighting(String role,java.util.UUID world,int networkId,long generation,double x,double y,double z,boolean reachable) {}
    record District(String role,String name,String job,String town,String hint,String route,double x,double y,double z) {}
    default Sighting observe(Player viewer,String role) { return null; }
    default Collection<String> guideRoles(Player viewer){
        return roster(viewer).stream().filter(c->!c.companion()).map(Card::id).toList();
    }
    default District district(Player viewer,String role) { return null; }
    /** Starts only a private direction display. This service cannot transport or act for a player. */
    interface Guidance {
        boolean seek(Player viewer,String role);
        /** An actual private answer was displayed, never a nearby idle sound. */
        void answered(Player viewer,String role,int networkId,long generation);
    }

    record StoryGoal(String lead,int stage,String title,String route,String name,String place,int shiftX,int shiftZ) {}
    default StoryGoal chapter(Player owner,String lead) { return null; }
    Collection<Card> roster(Player owner);
    Card find(Player owner,String id);
    String greeting(Player owner,Card card);
    Plan plan(Player owner,Card card);
    boolean together(Player owner,Card card);
    /** A single asynchronous reply must be offered on the server thread. False means discarded. */
    boolean write(Player owner,Card card,String words,Predicate<String> deliver);
}
