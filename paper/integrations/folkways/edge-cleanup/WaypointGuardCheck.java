package io.github.izakyl.folkways.core.travel.internal.graph;

import it.unimi.dsi.fastutil.longs.*;
import java.util.*;
import java.lang.reflect.*;
import java.nio.file.Path;

public final class WaypointGuardCheck {
    static LongSet cells(long... ids) { return new LongLinkedOpenHashSet(ids); }
    static void check(boolean ok, String why) {
        if (!ok) throw new AssertionError(why);
    }
    static Object field(Object o, String name) throws ReflectiveOperationException {
        var f = o.getClass().getDeclaredField(name);
        f.setAccessible(true);
        return f.get(o);
    }
    static Set<?> at(EdgeTerrain t, long cell) throws ReflectiveOperationException {
        for (var section : ((Map<?,?>)field(t, "sections")).values()) {
            var selected = (Set<?>) ((Map<?,?>)field(section, "cells")).get(cell);
            if (selected != null) return selected;
        }
        return Set.of();
    }
    @SuppressWarnings("unchecked")
    static void run(int stale) throws Exception {
        EdgeTerrain t = new EdgeTerrain(null, null, null);
        Waypoints w = new Waypoints(t);
        int a = w.admit(12L, 1), b = w.admit(13L, 1);
        LongSet old = cells(32,1,2,3);
        w.link(a,b,10,2,old);
        var edge = w.linksFrom(a).getFirst();
        if (stale != 0) {
            // Discard the old reverse index, then restore only its surviving entries.
            t.remove(edge, old);
            t.sync();
            LongSet survivors = cells(2,3);
            if ((stale & 1) == 0) survivors.add(32);
            if ((stale & 2) == 0) survivors.add(1);
            t.add(edge, survivors);
        }
        w.link(b,a,12,2,cells(2,4));
        var peer = w.linksFrom(b).getFirst();
        var dirty = (Set<Object>)field(t, "dirty");
        dirty.add(edge);
        w.link(a,b,7,3,cells(1,5,64)); // real Waypoints.link -> track -> EdgeTerrain.remove
        check(dirty.isEmpty(), "stale dirty record");
        check(w.linksFrom(a).size()==1 && w.linksFrom(b).size()==1 &&
              w.linksFrom(a).getFirst()==edge && w.linksFrom(b).getFirst()==peer, "link identities");
        check(edge.ticks==7 && edge.from==a && edge.to==b && edge.terrain.equals(cells(1,5,64)), "new witness");
        check(at(t,32).isEmpty() && at(t,3).isEmpty(), "old witness left behind");
        check(at(t,2).equals(Set.of(peer)) && at(t,4).equals(Set.of(peer)), "shared peer lost");
        for (long id : new long[]{1,5,64}) check(at(t,id).equals(Set.of(edge)), "missing new reverse index "+id);
        w.link(a,b,7,4,cells(1,5,64));
        check(w.linksFrom(a).size()==1 && at(t,1).equals(Set.of(edge)), "repeated witness");
        dirty.add(edge);
        check(w.retireTerrain() && w.linksFrom(a).isEmpty() && at(t,1).isEmpty() && at(t,64).isEmpty(), "retire original");
        check(at(t,2).equals(Set.of(peer)) && w.linksFrom(b).size()==1, "retire impacted peer");
        dirty.add(peer);
        check(w.retireTerrain() && !w.retireTerrain(), "retire peer");
        t.sync();
        check(((Map<?,?>)field(t,"sections")).isEmpty() && ((Set<?>)field(t,"reshaping")).isEmpty(), "leaked sections");
    }
    public static void main(String[] args) throws Exception {
        boolean original = args[0].equals("baseline");
        for (Class<?> type : new Class<?>[]{EdgeTerrain.class, Waypoints.class}) {
            var from = Path.of(type.getProtectionDomain().getCodeSource().getLocation().toURI());
            check(from.toRealPath().equals(Path.of(args[1]).toRealPath()), "unexpected class source "+from);
        }
        for (int stale : new int[]{0,1,2,3}) {
            try {
                run(stale);
                check(!original || stale==0,"expected old null dereference");
                System.out.println("PASS "+args[0]+" graph missingMask="+stale);
            } catch (NullPointerException npe) {
                var trace = npe.getStackTrace();
                int line = (stale & 1) != 0 ? 92 : 93;
                if (!original || stale==0 || !trace[0].getClassName().equals(EdgeTerrain.class.getName()) ||
                    !trace[0].getMethodName().equals("remove") || trace[0].getLineNumber()!=line ||
                    !trace[1].getMethodName().equals("track") || trace[1].getLineNumber()!=466 ||
                    !trace[2].getMethodName().equals("link") || trace[2].getLineNumber()!=394) throw npe;
                System.out.println("REPRODUCED old link:394 -> track:466 -> remove:"+line+" missingMask="+stale);
            }
        }
        if (!original) {
            for (String mode : new String[]{"normal","no-section","no-cell","mixed"}) {
                EdgeCleanupCheck.main(new String[]{mode});
            }
        }
    }
}
