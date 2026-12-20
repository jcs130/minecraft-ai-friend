package org.afuhome.agentfriend;

import java.util.*;

/** No synthetic party entries. A native body may supply one shared, server-observed
 * encounter fact. It can never be credited as an additional reward recipient. */
final class CompanionTrial {
    static final long LAST_STAND_MS = 25_000L;
    static final String COOP = "cooperation_basic", CLEAR = "conquest_basic";
    static final String COOP_HINT="带本人伙伴或队友打过一层试炼。伙伴要和你同场作战、共同留到清层。遗迹也可在同一室实际配合清敌。或亲自救起队友。无需让伙伴倒地。";
    static final String CLEAR_HINT="开考后新开遗迹，逐室实际参战并完整通关。只到入口、只清一室、领旧奖励都不算。";
    static final String RESCUE_HINT="有人站立时伙伴无敌。全员倒地才会扣伙伴战斗生命，归零则战败。伙伴有血时可在4格内可见守护10秒，每场全队一次。";
    // A resident can also have a Player adapter. Only a verified participant/body pair
    // for this run is one seat. An independent resident or a different run is unaffected.
    private record Pair(String run, UUID owner) {}
    private final Map<UUID,Pair> attached=new HashMap<>();
    void attach(String run,UUID owner,UUID body){
        if(run!=null&&!run.isBlank()&&owner!=null&&body!=null&&!owner.equals(body))
            attached.put(body,new Pair(run,owner));
    }
    UUID owner(String run,UUID body){
        Pair pair=attached.get(body);
        return pair!=null&&pair.run.equals(run)?pair.owner:null;
    }
    Set<UUID> seats(String run,Set<UUID> members){
        if(attached.isEmpty())return Set.copyOf(members);
        var people=new HashSet<>(members);
        people.removeIf(id->{UUID partner=owner(run,id);return partner!=null&&members.contains(partner);});
        return Set.copyOf(people);
    }
    /** A cooperative floor is a feat, not a second payout seat. Only these
     * owner-authored contracts accept a native companion. Mentoring and market
     * steps still require the specified players. Never match a display name. */
    static boolean permitsCompanion(String id) {
        return "party_oath".equals(id) || "pair_deep".equals(id)
                || (id != null && id.matches("db_[0-9]{8}_team_day"));
    }
    static String partyHint(int floor) {
        return "和玩家队友一同清完试炼第 " + floor + " 层，或带自己的伙伴同场战斗并一起留到清层。伙伴无需组队邀请。";
    }
    static String qualification(String id, int target, int floor, boolean withPlayer, boolean withNovice,
                                long acceptedAt, long witnessedAt, long now) {
        if (floor < 1 || (target != 0 && target != floor)) return "";
        if ("pair_teach".equals(id)) return withPlayer && withNovice ? "novice_teammate" : "";
        if (withPlayer) return "teammate";
        return permitsCompanion(id) && witnessedAt > 0 && witnessedAt >= acceptedAt && witnessedAt <= now
                ? "companion_in_combat" : "";
    }
    private record Witness(String room, UUID maid, long at) {}
    private final Map<UUID,Witness> hit = new HashMap<>();
    private final Set<String> spent = new HashSet<>();

    static boolean combatExam(String exam){return COOP.equals(exam)||CLEAR.equals(exam);}
    static String hint(String exam){return COOP.equals(exam)?COOP_HINT:CLEAR_HINT;}
    static String phase(String state, boolean granted, String exam) {
        if(granted)return "issued";
        return switch(state){
            case "ready" -> "awaiting_submission";
            case "active" -> COOP.equals(exam)?"awaiting_team_clear":"awaiting_full_run";
            default -> state;
        };
    }
    void record(UUID participant,UUID maid,String room,long at){
        if(room==null||room.isBlank()||participant==null||maid==null||participant.equals(maid)||at<=0)return;
        hit.put(participant,new Witness(room,maid,at));
    }
    long witnessed(UUID participant,String room,UUID maid){
        var w=hit.get(participant);
        return w!=null&&w.room.equals(room)&&w.maid.equals(maid)?w.at:0;
    }
    UUID witness(UUID participant,String room){
        var w=hit.get(participant);
        return w!=null&&w.room.equals(room)?w.maid:null;
    }
    boolean spent(String team){return spent.contains(team);}
    boolean charge(String team){return team!=null&&!team.isBlank()&&spent.add(team);}
    List<String> save(){return spent.stream().sorted().toList();}
    void restore(List<String> teams){spent.addAll(teams);}
    // Damage originates at the native maid attack hook before vanilla rejects invulnerable entities.
    private record Hurt(String team,int tick) {}
    private final Map<UUID,Hurt> recent = new HashMap<>();
    private final Map<String,UUID> fallen = new HashMap<>();
    boolean exposed(String team,int members,int confirmedDown,boolean openWindow){
        return members>0 && confirmedDown==members && openWindow && !spent(team) && !fallen(team);
    }
    boolean fallen(String team){return fallen.containsKey(team);}
    UUID fallenBody(String team) { return fallen.get(team); }
    double hit(String team, UUID maid, double hp, double damage, int tick){
        if (maid==null||team==null||team.isBlank()||!Double.isFinite(damage)||damage<=0
                ||!Double.isFinite(hp)||hp<=0||fallen(team)) return -1;
        var previous=recent.get(maid);
        if(previous!=null&&previous.team.equals(team)&&Integer.compareUnsigned(tick-previous.tick,10)<0)return -1;
        recent.put(maid,new Hurt(team,tick));
        if(damage>=hp){fallen.put(team,maid);return 0;}
        return hp-damage;
    }
    void checkpoint(String team){
        fallen.remove(team);
        attached.values().removeIf(p->p.run.equals(team));
        recent.values().removeIf(h->team.equals(h.team));
        hit.values().removeIf(w->w.room.startsWith(team+":"));
    }
    void end(String team){
        spent.remove(team);
        checkpoint(team);
    }
    static boolean withinWindow(long start,long now){
        return start>0&&now>=start&&now-start<LAST_STAND_MS;
    }
}
