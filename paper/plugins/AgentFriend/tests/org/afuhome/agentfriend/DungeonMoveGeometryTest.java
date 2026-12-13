package org.afuhome.agentfriend;
import org.afuhome.agentfriend.DungeonEnemyMoves.Move;
public final class DungeonMoveGeometryTest {
 static int n=0;
 static void test(Move m,double x,double z,boolean want){
  if(m.covers(x,z,0)!=want || m.covers(x,z,1.75)!=want || m.covers(x,z,-1.75)!=want || m.covers(x,z,1.751) || m.covers(x,z,-1.751)) throw new AssertionError(m+" "+x+","+z);
  n+=5;
 }
 public static void main(String[] args){
  for(Move m:Move.values()){
    test(m,9,9,false);
    int hot=0,safe=0;
    for(int x=-6;x<=6;x++)for(int z=-6;z<=6;z++)if(x*x+z*z<=36){if(m.covers(x,z,0))hot++;else safe++;}
    if(hot==0||safe==0)throw new AssertionError(m);
    System.out.println(m+" "+m.shape()+" hit="+hot+" safe="+safe);
  }
  for(Move m:new Move[]{Move.BELL,Move.SURGE}){
    test(m,0,m.spread-.01,false);test(m,0,m.spread,true);test(m,m.reach,0,true);test(m,m.reach+.01,0,false);
  }
  test(Move.WALTZ,0,2,true);test(Move.WALTZ,0,3,false);test(Move.WALTZ,4,0,true);test(Move.WALTZ,6.01,0,false);
  test(Move.SUNDIAL,3,3,true);test(Move.SUNDIAL,0,3,false);test(Move.ROOTS,3,3,false);test(Move.ROOTS,0,3,true);
  test(Move.BROADSIDE,0,-6,true);test(Move.BROADSIDE,4,0,false);test(Move.GALE,-6,0,true);test(Move.GALE,0,4,false);
  test(Move.QUAKE,0,4,true);test(Move.QUAKE,0,4.1,false);test(Move.DUEL,3,2,false);test(Move.DUEL,3,1,true);
  for(Move m:Move.values())if(m.shape().equals("line")){test(m,m.reach,m.spread,true);test(m,-.1,0,false);test(m,4,m.spread+.01,false);}
  System.out.println("PASS "+n+" point checks + "+Move.values().length+" shape sweeps");
 }
}
