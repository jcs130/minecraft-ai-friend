package org.afuhome.worldvariety;

import java.io.File;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Comparator;
import java.util.HashSet;
import java.util.List;
import java.util.Random;
import java.util.Set;
import org.bukkit.Location;
import org.bukkit.World;
import org.bukkit.configuration.file.YamlConfiguration;

/** Offline hints never confer permission. Each one must pass all live checks. */
record PatrolSites(String world, int spawnX, int spawnZ, List<Site> sites) {
    record Site(int x, int y, int z) {
        double squared(int dx, int dz) {
            return ((double)x-dx)*(x-(double)dx) + ((double)z-dz)*(z-(double)dz);
        }
        // If the patrol footprint crosses the chunk edge, the native search
        // can legitimately skip the neighbouring chunk (sampling stride).
        // Do not spend the shared budget unless it is already loaded.
        boolean contained() {
            return (x & 15)>=6 && (x & 15)<=9 && (z & 15)>=6 && (z & 15)<=9;
        }
        boolean readyToProbe(World w) {
            if (contained()) return true;
            for (int cx=(x-6)>>4; cx<=(x+6)>>4; cx++)
                for (int cz=(z-6)>>4; cz<=(z+6)>>4; cz++)
                    if (!w.isChunkLoaded(cx,cz)) return false;
            return true;
        }
        boolean eligible(int sx, int sz, int min, int max, double bx, double bz, double radius) {
            return min > 0 && max >= min && squared(sx, sz) >= (double)min*min
                    && squared(sx, sz) <= (double)max*max && radius > 0
                    && Math.abs(x+.5-bx) < radius && Math.abs(z+.5-bz) < radius;
        }
    }

    static PatrolSites read(File f) throws Exception {
        YamlConfiguration cfg = new YamlConfiguration();
        cfg.load(f);
        if (cfg.getInt("schema") != 1 || !cfg.isString("world") || !cfg.isList("candidates"))
            throw new IllegalArgumentException("patrol_hints_schema");
        int[] spawn = point(cfg.get("spawn"), 2);
        List<?> all = cfg.getList("candidates");
        if (all == null || all.isEmpty() || all.size() > 256)
            throw new IllegalArgumentException("patrol_hints_count");
        Set<Long> seen = new HashSet<>();
        List<Site> sites = new ArrayList<>();
        for (Object row : all) {
            int[] p = point(row, 3);
            if (!seen.add(((long)(p[0]>>4)<<32) ^ ((p[2]>>4)&0xffffffffL)))
                throw new IllegalArgumentException("duplicate_search_chunk");
            sites.add(new Site(p[0], p[1], p[2]));
        }
        return new PatrolSites(cfg.getString("world"), spawn[0], spawn[1], List.copyOf(sites));
    }

    private static int[] point(Object raw, int n) {
        if (!(raw instanceof List<?> a) || a.size()!=n) throw new IllegalArgumentException("patrol_hint_length");
        int[] values = new int[n];
        for (int i=0; i<n; i++) {
            if (!(a.get(i) instanceof Integer v) || Math.abs((long)v)>29_999_980)
                throw new IllegalArgumentException("patrol_hint_value");
            values[i]=v;
        }
        return values;
    }

    boolean applies(World w) {
        if (!w.getName().equals(world)) return false;
        Location origin = w.getSpawnLocation();
        return origin.getBlockX()==spawnX && origin.getBlockZ()==spawnZ;
    }

    // Shuffle comparable distances, so a blocked point cannot monopolize one
    // player's next search. No live coordinates are stored or written to disk.
    List<Site> ranked(List<Location> players, Random random) {
        var copy = new ArrayList<>(sites);
        Collections.shuffle(copy, random);
        copy.sort(Comparator.comparingInt(s -> {
            double nearest = Double.POSITIVE_INFINITY;
            for (var p : players) nearest = Math.min(nearest,s.squared(p.getBlockX(),p.getBlockZ()));
            return (int)Math.sqrt(nearest)/256;
        }));
        return copy;
    }
}
