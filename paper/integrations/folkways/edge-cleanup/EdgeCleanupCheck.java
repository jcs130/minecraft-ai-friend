package io.github.izakyl.folkways.core.travel.internal.graph;
import it.unimi.dsi.fastutil.longs.*;
import java.util.*;
public final class EdgeCleanupCheck {
 static LongSet cells(long... arr){return new LongLinkedOpenHashSet(arr);}
 static Map<?,?> map(Object o,String name) throws ReflectiveOperationException {
  var field=o.getClass().getDeclaredField(name);field.setAccessible(true);return (Map<?,?>)field.get(o);
 }
 public static void main(String[] args)throws Exception {
  EdgeTerrain t=new EdgeTerrain(null,null,null);
  Object b=Long.valueOf(2), a=Long.valueOf(1);
  t.add(a,cells(1,2)); t.add(b,cells(2));
  t.remove(a,cells(1));
  if(args[0].equals("no-section")) t.remove(a,cells(32));
  if(args[0].equals("no-cell")) t.remove(a,cells(1));
  if(args[0].equals("mixed")) t.remove(a,cells(32,1,2));
  if(!args[0].equals("mixed")) t.remove(a,cells(2));
  Map<?,?> sections=map(t,"sections"); if(sections.size()!=1) throw new AssertionError("section lost");
  Map<?,?> cells=map(sections.values().iterator().next(),"cells");
  if(cells.size()!=1||!Set.of(b).equals(cells.get(2L)))throw new AssertionError("lost peer or incomplete cleanup");
  t.remove(a,null); t.remove(b,cells(2));t.sync();
  if(!sections.isEmpty())throw new AssertionError("section leak");
  System.out.println("OK "+args[0]);
 }
}