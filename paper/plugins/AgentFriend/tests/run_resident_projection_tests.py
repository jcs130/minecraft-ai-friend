"""Compile the original Vortex and AgentFriend entry methods against deterministic lifecycle fixtures."""
from pathlib import Path
import argparse
import subprocess
import tempfile

def method(source,signature):
    # Pinned production Java methods, no generated copies of the implementation.
    start=source.index('    '+signature)
    end=source.index('\n    }',start)+6
    return source[start:end]

def build(paper):
    af=paper/'plugins/AgentFriend/src/org/afuhome/agentfriend'
    vr=paper/'integrations/vortex-rpg/src/org/qiandengji/vortex'
    api=(vr/'ResidentRpgApi.java').read_text('utf8')
    native=(af/'NativeRpg.java').read_text('utf8')
    combat=(af/'CombatRpg.java').read_text('utf8')
    bridge=(vr/'VortexBridge.java').read_text('utf8')
    key=next(line for line in api.splitlines() if 'final String COMBAT_XP =' in line)
    return HARNESS.replace('//API','\n'.join([key,method(api,'private String waitingReason('),
        method(api,'Map<String,Object> combatCheckpoint('),method(api,'void combatXp(')]))\
        .replace('//BRIDGE',method(bridge,'public Map<String,Object> residentCombatCheckpoint('))\
        .replace('//AF',method(native,'boolean needsCombatProjection('))\
        .replace('//RETRY',method(combat,'private record ProjectionRetry('))\
        .replace('//SYNC',method(combat,'private void projectResidentExperience('))

HARNESS=r"""
import java.util.*;
import java.util.concurrent.*;
public class ProjectionTest {
 static final UUID id = UUID.randomUUID();
 static final class Player {
   UUID identity=id; boolean online=true;
   UUID getUniqueId(){return identity;} String getName(){return "Synthetic";}
   boolean isOnline(){return online;}
 }
 static final class Profile {
   Map<String,String> m=new HashMap<>();long xp=1000;
   Map<String,String> metadata(){return m;}
   void putMetadata(String k,String v){m.put(k,v);}
 }
 static class Vortex {
   Profile p=new Profile(); boolean loading, detached, change; int grants;
   Vortex playerProfileService(){return this;}
   Optional<Profile> profile(UUID key){check(key.equals(id));return detached?Optional.empty():Optional.of(p);}
   Profile profile(Player actor){return change?new Profile():p;}
   boolean qiandengjiLoading(UUID id){return loading;}
   void grantExperience(Player actor,long amount,String source) {
     check(!loading && amount>0 && actor.getUniqueId().equals(id) && source.equals("native_resident_activity"));
     p.xp+=amount;grants++;
   }
 }
 static class Api {
    Set<UUID> ready=new HashSet<>(),loaded=new HashSet<>(),reportedBootFailures=new HashSet<>();
    Map<UUID,CompletableFuture<?>> reads=new HashMap<>(),writes=new HashMap<>();
    Vortex vortex=new Vortex(); Player who=new Player();
    Player actor(UUID id){return who;}
    //API
 }
 static class Bukkit {static boolean isPrimaryThread(){return true;}}
 static class Plugin {
    boolean selected=true,probeUnavailable;
    Api residents;
    boolean isEnabled(){return true;}
    //BRIDGE
    Object call(String name,Class<?>[] kinds,Object... values) {
       check(name.equals("residentCombatCheckpoint") && Arrays.equals(kinds,new Class[]{UUID.class}));
       if(probeUnavailable)throw new IllegalStateException("checkpoint_unavailable");
       return residentCombatCheckpoint((UUID)values[0]);
    }
    //AF
    Plugin nativeRpg(){return this;}
    int warnings;
    Plugin getLogger(){return this;}
    void warning(String cause){check(cause.contains("projection pending"));warnings++;}
 }
 static class ResidentCli {
    static int calls;
    static boolean lostProfile;
    static void nativeCall(String name,Class<?>[] types,Object... values) throws ReflectiveOperationException {
      check(name.equals("combatExperience")&&Arrays.equals(types,new Class[]{UUID.class,long.class}));
      check(values[0].equals(id));calls++;
      if(lostProfile)throw new java.lang.reflect.InvocationTargetException(new IllegalArgumentException("vortex_profile_not_ready"));
      plugin.residents.combatXp((UUID)values[0],(long)values[1]);
    }
 }
 static Plugin plugin=new Plugin();
 static class Ledger {
    long points=22;
    Ledger snapshot(){return this;}
    Ledger player(UUID key,String name){check(id.equals(key));return this;}
    long xp(){return points;}
 }
 static Ledger ledger=new Ledger();
 //RETRY
 Map<UUID,ProjectionRetry> nextResidentProjection=new HashMap<>();
 //SYNC
 static int checks;
 static void check(boolean good){checks++;if(!good)throw new AssertionError("check "+checks);}
 static void refused(Runnable r){try{r.run();throw new AssertionError("accepted unsafe write");}catch(IllegalStateException|IllegalArgumentException ok){checks++;}}
 void run() {
   Player p=new Player(); long t=100_000;
   var a=new Api();var v=a.vortex;
   projectResidentExperience(p,t);
   plugin.residents=a;
   for(int i=0;i<50;i++)projectResidentExperience(p,t+=5000);
   check(plugin.warnings==0 && ResidentCli.calls==0 && v.grants==0);
   check(a.reads.isEmpty() && a.loaded.isEmpty() && v.p.m.isEmpty());
   refused(()->a.combatXp(id,22));
   check(plugin.residentCombatCheckpoint(id).get("state").equals("inactive"));
   a.reads.put(id,new CompletableFuture<>());projectResidentExperience(p,t+=5000);
   check(plugin.warnings==0 && ResidentCli.calls==0);
   a.reads.get(id).completeExceptionally(new IllegalStateException());
   projectResidentExperience(p,t+=5000);projectResidentExperience(p,t+=20000);
   check(plugin.warnings==1 && ResidentCli.calls==0);
   a.reads.clear();a.loaded.add(id);a.writes.put(id,CompletableFuture.failedFuture(new IllegalStateException()));
   projectResidentExperience(p,t+=60000);
   check(plugin.warnings==2 && v.p.m.isEmpty());
   a.writes.clear();a.reportedBootFailures.add(id);
   check(plugin.residentCombatCheckpoint(id).get("state").equals("profile_initialization_failed"));
   a.reportedBootFailures.clear();a.ready.add(id);v.loading=true;
   projectResidentExperience(p,t+=61000);refused(()->a.combatXp(id,22));
   check(v.grants==0 && v.p.m.isEmpty());
   v.loading=false;v.detached=true;refused(()->a.combatXp(id,22));
   v.detached=false;v.change=true;refused(()->a.combatXp(id,22));
   v.change=false;a.who.online=false;refused(()->a.combatXp(id,22));
   a.who.online=true;a.who.identity=UUID.randomUUID();refused(()->a.combatXp(id,22));
   a.who.identity=id;check(v.p.m.isEmpty());
   String key=Api.COMBAT_XP;
   check(key.equals("qiandengji.resident.combatXp"));
   v.p.m.put(key,"7");projectResidentExperience(p,t+=5000);
   check(v.grants==1 && v.p.xp==1015 && v.p.m.get(key).equals("22"));
   for(int i=0;i<20;i++)projectResidentExperience(p,t+=5000);
   check(v.grants==1 && v.p.xp==1015 && ResidentCli.calls==1 && plugin.warnings==2);
   // Restart using the actual metadata shape. An old total never subtracts XP.
   var copy=new Api();copy.ready.add(id);
   copy.vortex.p.m.putAll(v.p.m);copy.vortex.p.xp=v.p.xp;plugin.residents=copy;
   projectResidentExperience(p,t+=5000);
   check(copy.vortex.grants==0 && ResidentCli.calls==1);
   ledger.points=29;projectResidentExperience(p,t+=5000);
   check(copy.vortex.p.xp==1022 && copy.vortex.grants==1 && ResidentCli.calls==2);
   ledger.points=22;projectResidentExperience(p,t+=5000);
   check(copy.vortex.p.xp==1022 && copy.vortex.p.m.get(key).equals("29") && plugin.warnings==3);
   for(String wrong:List.of("-1","missing","999999999999999999999999999")) {
     copy.vortex.p.m.put(key,wrong);refused(()->copy.combatXp(id,22));check(copy.vortex.p.m.get(key).equals(wrong));
   }
   ledger.points=0;projectResidentExperience(p,t+=61000);
   check(copy.vortex.grants==1 && ResidentCli.calls==2 && plugin.warnings==3);
   // A profile can still detach after the probe. One hour of ticks must not mean
   // sixty failed writes or sixty warnings, even if new combat credit arrives.
   copy.vortex.p.putMetadata(key,"29");ledger.points=34;ResidentCli.lostProfile=true;
   for(int i=0;i<=720;i++){
      if(i==60)ledger.points=41;
      projectResidentExperience(p,t+=5000);
   }
   check(ResidentCli.calls==10 && plugin.warnings==5 && copy.vortex.grants==1);
   check(copy.vortex.p.m.get(key).equals("29") && nextResidentProjection.get(id).nextAt()==t+900_000);
   // A distinct read fault must be visible and must not fall back to a blind write.
   ResidentCli.lostProfile=false;plugin.probeUnavailable=true;
   projectResidentExperience(p,t+=900_000);
   check(plugin.warnings==6 && ResidentCli.calls==10 && nextResidentProjection.get(id).nextAt()==t+60_000);
   projectResidentExperience(p,t+=60_000);
   check(plugin.warnings==6 && ResidentCli.calls==10 && nextResidentProjection.get(id).nextAt()==t+120_000);
   plugin.probeUnavailable=false;
   projectResidentExperience(p,t+=120_000);
   check(nextResidentProjection.isEmpty() && copy.vortex.grants==2 && copy.vortex.p.xp==1034);
   check(copy.vortex.p.m.get(key).equals("41") && ResidentCli.calls==11);
   projectResidentExperience(p,t+=5000);
   check(ResidentCli.calls==11 && copy.vortex.grants==2);
   plugin.selected=false;check(plugin.needsCombatProjection(id,24));
   System.out.println("PASS "+checks+" resident projection assertions, dormant -> loading -> confirmed delta -> reload");
 }
 public static void main(String[] args){new ProjectionTest().run();}
}
"""

def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--jdk',type=Path,required=True)
    opts=parser.parse_args()
    with tempfile.TemporaryDirectory(prefix='projection-') as directory:
        java=Path(directory)/'ProjectionTest.java'
        java.write_text(build(Path(__file__).resolve().parents[3]),encoding='utf8')
        subprocess.run([opts.jdk/'bin/javac','-encoding','UTF-8','-proc:none','--release','21',java],check=True)
        subprocess.run([opts.jdk/'bin/java','-cp',directory,'ProjectionTest'],check=True)
if __name__=='__main__':
    main()
