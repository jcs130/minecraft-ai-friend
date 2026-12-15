package org.afuhome.agentfriend;

import java.util.*;

/** Pure story conditions. Facts come from server ledgers or a nearby NPC action,
 * never from a player's chat, menu browsing or an NPC model's generated answer. */
final class RpgStoryRules {
    enum Kind { TALK, TALK_OR_GRADUATE, MEMBER, ENROLLED, CATALOG, CAST, COMMISSION, ROUTE, CONTRACT, COMBAT_ROLE, COMBAT_READY, COMBAT_LEVEL, CONQUEST_CLEAR, HAS_COMPANION, VISIT_AREA, KILL_HOSTILE, TRIAL_FLOOR, SITE_CLEAR }
    static final Set<String> ROUTES=Set.of("combat","crafting","exploration","supply","engineering","life");
    record Target(String world, double x, double y, double z, String label) {
        Target {
            world=text(world,64);
            if(!Double.isFinite(x)||!Double.isFinite(y)||!Double.isFinite(z)||Math.abs(x)>29999984||Math.abs(z)>29999984||y< -64||y>319)
                throw new IllegalArgumentException("target coordinates out of bounds");
            label=label==null?"":label.strip();
            if(label.length()>60||label.chars().anyMatch(Character::isISOControl))throw new IllegalArgumentException("invalid target label");
        }
    }
    record RewardItem(String material, int amount) {
        RewardItem {
            if(material==null||!material.matches("[A-Z0-9_]{2,48}"))throw new IllegalArgumentException("invalid reward material");
            if(amount<1||amount>64)throw new IllegalArgumentException("invalid reward amount");
        }
    }
    record Stage(String id,String title,Kind kind,String reference,String description,String nextCommand,Target target) {
        Stage(String id,String title,Kind kind,String reference,String description,String nextCommand) {
            this(id,title,kind,reference,description,nextCommand,null);
        }
        Stage {
            id=RpgStoryRules.id(id); title=text(title,60); description=text(description,320);
            Objects.requireNonNull(kind); reference=reference==null?"":reference;
            nextCommand=text(nextCommand,180);
            if(!nextCommand.startsWith("/mycli "))throw new IllegalArgumentException("story advice must use an existing mycli entry");
            if(Set.of(Kind.TALK,Kind.TALK_OR_GRADUATE,Kind.CONTRACT,Kind.SITE_CLEAR).contains(kind))RpgStoryRules.id(reference);
            if(Set.of(Kind.COMBAT_LEVEL,Kind.CONQUEST_CLEAR,Kind.KILL_HOSTILE).contains(kind)&&
                    (!reference.matches("[1-9][0-9]?|100")))throw new IllegalArgumentException("combat level/floor/kills must be 1..100");
            if(kind==Kind.TRIAL_FLOOR&&!reference.matches("[1-9]|1[0-5]"))throw new IllegalArgumentException("trial floor must be 1..15");
            if(kind==Kind.VISIT_AREA)parseArea(reference);
        }
    }
    record AreaSpec(String world, double x, double y, double z, double radius) {
        boolean contains(String current, double px, double py, double pz) {
            double dx=px-x,dy=py-y,dz=pz-z;
            return world.equals(current) && dx*dx+dy*dy+dz*dz<=radius*radius;
        }
    }
    record ContractGuidance(String state,String reason,String nextCommand) {
        boolean inProgress() { return state.equals("in_progress"); }
        boolean canAccept() { return state.equals("ready_to_accept"); }
    }
    static ContractGuidance contractGuidance(String requiredId,String activeId,String acceptanceReason) {
        if(requiredId.equals(activeId))return new ContractGuidance("in_progress","","/mycli guild status");
        return switch(acceptanceReason) {
            case "available" -> new ContractGuidance("ready_to_accept","","/mycli guild accept "+requiredId);
            case "exam_contract_incompatible" -> new ContractGuidance("blocked_by_exam",acceptanceReason,"/mycli guild exam status");
            case "another_contract_active", "active_snapshot_invalid" ->
                    new ContractGuidance("blocked_by_other",acceptanceReason,"/mycli guild status");
            case "paused" -> new ContractGuidance("paused",acceptanceReason,"/mycli tasks info "+requiredId);
            default -> new ContractGuidance("unavailable",acceptanceReason,"/mycli tasks info "+requiredId);
        };
    }
    static AreaSpec parseArea(String reference) {
        String[] parts=reference==null?new String[0]:reference.split(":");
        if(parts.length!=5||parts[0].isBlank())throw new IllegalArgumentException("area reference must be world:x:y:z:radius");
        try{
            double x=Double.parseDouble(parts[1]),y=Double.parseDouble(parts[2]),z=Double.parseDouble(parts[3]),r=Double.parseDouble(parts[4]);
            if(!Double.isFinite(x)||!Double.isFinite(y)||!Double.isFinite(z)||!Double.isFinite(r)||r<1||r>500)
                throw new IllegalArgumentException("invalid area bounds");
            return new AreaSpec(parts[0],x,y,z,r);
        }catch(NumberFormatException invalid){throw new IllegalArgumentException("invalid area numbers");}
    }
    record Chapter(String id,String title,String introduction,List<String> requires,List<Stage> stages,List<RewardItem> rewards,String prologue,String epilogue) {
        Chapter(String id,String title,String introduction,List<String> requires,List<Stage> stages) {
            this(id,title,introduction,requires,stages,List.of(),"","");
        }
        Chapter(String id,String title,String introduction,List<String> requires,List<Stage> stages,List<RewardItem> rewards) {
            this(id,title,introduction,requires,stages,rewards,"","");
        }
        Chapter {
            id=RpgStoryRules.id(id);title=text(title,60);introduction=text(introduction,480);
            requires=List.copyOf(requires);requires.forEach(RpgStoryRules::id);stages=List.copyOf(stages);
            rewards=rewards==null?List.of():List.copyOf(rewards);
            prologue=optionalText(prologue,320);
            epilogue=optionalText(epilogue,320);
            if(stages.isEmpty()||stages.size()>12)throw new IllegalArgumentException("chapter needs 1..12 stages");
            if(stages.stream().map(Stage::id).distinct().count()!=stages.size())throw new IllegalArgumentException("duplicate stage ID");
        }
    }
    record Facts(boolean member,boolean enrolled,boolean catalog,boolean cast,boolean commission,
                 String route,Set<String> conversations,Set<String> contracts,
                 boolean combatRole,int combatLevel,Set<Integer> clearedFloors,boolean combatReady,
                 boolean hasCompanion,Set<String> visitedAreas,int hostileKills,int maxTrialFloor,Set<String> clearedSites) {
        Facts(boolean member,boolean enrolled,boolean catalog,boolean cast,boolean commission,
              String route,Set<String> conversations,Set<String> contracts){
            this(member,enrolled,catalog,cast,commission,route,conversations,contracts,false,1,Set.of(),false,false,Set.of(),0,0,Set.of());
        }
        // Retain callers and frozen chapters from before the preparation step.
        Facts(boolean member,boolean enrolled,boolean catalog,boolean cast,boolean commission,
              String route,Set<String> conversations,Set<String> contracts,
              boolean combatRole,int combatLevel,Set<Integer> clearedFloors){
            this(member,enrolled,catalog,cast,commission,route,conversations,contracts,combatRole,combatLevel,clearedFloors,false,false,Set.of(),0,0,Set.of());
        }
        Facts(boolean member,boolean enrolled,boolean catalog,boolean cast,boolean commission,
              String route,Set<String> conversations,Set<String> contracts,
              boolean combatRole,int combatLevel,Set<Integer> clearedFloors,boolean combatReady){
            this(member,enrolled,catalog,cast,commission,route,conversations,contracts,combatRole,combatLevel,clearedFloors,combatReady,false,Set.of(),0,0,Set.of());
        }
        Facts {route=route==null?"":route;conversations=Set.copyOf(conversations);contracts=Set.copyOf(contracts);
            clearedFloors=Set.copyOf(clearedFloors);visitedAreas=visitedAreas==null?Set.of():Set.copyOf(visitedAreas);
            clearedSites=clearedSites==null?Set.of():Set.copyOf(clearedSites);
            if(combatLevel<1||combatLevel>100||clearedFloors.stream().anyMatch(n->n<1||n>100)||hostileKills<0||maxTrialFloor<0)
                throw new IllegalArgumentException("invalid combat facts");}
        boolean graduated(){return member&&enrolled&&catalog&&cast&&commission;}
    }
    record Progress(int completed,int total,String currentId,List<String> completedIds) {
        Progress {completedIds=List.copyOf(completedIds);}
        boolean ready(){return completed==total;}
    }
    static boolean matches(Stage stage,Facts f){
        return switch(stage.kind){
            case TALK -> f.conversations.contains(stage.id+"@"+stage.reference);
            case TALK_OR_GRADUATE -> f.conversations.contains(stage.id+"@"+stage.reference)||f.graduated();
            case MEMBER -> f.member;
            case ENROLLED -> f.enrolled;
            case CATALOG -> f.catalog;
            case CAST -> f.cast;
            case COMMISSION -> f.commission;
            case ROUTE -> ROUTES.contains(f.route);
            case CONTRACT -> f.contracts.contains(stage.reference);
            case COMBAT_ROLE -> f.combatRole;
            case COMBAT_READY -> f.combatRole&&f.combatReady;
            case COMBAT_LEVEL -> f.combatLevel>=Integer.parseInt(stage.reference);
            case CONQUEST_CLEAR -> f.clearedFloors.contains(Integer.parseInt(stage.reference));
            case HAS_COMPANION -> f.hasCompanion;
            case VISIT_AREA -> f.visitedAreas.contains(stage.id);
            case KILL_HOSTILE -> f.hostileKills>=Integer.parseInt(stage.reference);
            case TRIAL_FLOOR -> f.maxTrialFloor>=Integer.parseInt(stage.reference);
            case SITE_CLEAR -> f.clearedSites.contains(stage.reference);
        };
    }
    static Progress evaluate(Chapter chapter,Facts facts){
        var complete=new ArrayList<String>();String current="";
        for(Stage stage:chapter.stages){if(!matches(stage,facts)){current=stage.id;break;}complete.add(stage.id);}
        return new Progress(complete.size(),chapter.stages.size(),current,complete);
    }
    static String id(String value){if(value==null||!value.matches("[a-z][a-z0-9_]{1,47}"))throw new IllegalArgumentException("invalid stable story ID");return value;}
    static String text(String value,int max){if(value==null||value.isBlank()||value.length()>max||value.chars().anyMatch(Character::isISOControl))throw new IllegalArgumentException("invalid bounded story text");return value;}
    static String optionalText(String value,int max){if(value==null||value.isBlank())return "";String clean=value.strip();if(clean.length()>max||clean.chars().anyMatch(Character::isISOControl))throw new IllegalArgumentException("invalid optional story text");return clean;}
    private RpgStoryRules(){}
}
