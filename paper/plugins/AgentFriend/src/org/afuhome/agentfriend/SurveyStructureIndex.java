package org.afuhome.agentfriend;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.function.IntFunction;

/** One immutable, bounded index per loaded large structure. No chunk or entity references. */
final class SurveyStructureIndex {
    static final int MAX_PIECES = 65536;
    private static final int MAX_REFERENCES = 131072;
    private static final int MAX_BUCKET = 4096;

    record Box(int minX, int minY, int minZ, int maxX, int maxY, int maxZ) {
        boolean covers(int x, int z) { return x >= minX && x <= maxX && z >= minZ && z <= maxZ; }
    }
    private record Part(int ordinal, Box box) {}
    record Hit(List<String> parts, String state) {}
    private final Map<Long, List<Part>> byChunk;
    private static final SurveyStructureIndex LIMITED = new SurveyStructureIndex(null);
    private SurveyStructureIndex(Map<Long, List<Part>> byChunk) { this.byChunk = byChunk; }
    private static long key(int x, int z) { return ((long)x << 32) | (z & 0xffffffffL); }

    static SurveyStructureIndex build(int count, boolean fortress, IntFunction<Box> bounds) {
        if (count < 1 || count > MAX_PIECES) return LIMITED;
        Map<Long, List<Part>> map = new HashMap<>();
        int budget = MAX_REFERENCES;
        for (int i = 0; i < count; i++) {
            Box box = bounds.apply(i);
            if (box.minX > box.maxX || box.minY > box.maxY || box.minZ > box.maxZ) return LIMITED;
            // Overhauled fortresses also save individual decorative blocks and wall planes.
            // These are not walkable sections. Preserve original piece ordinals in the ledger.
            if (fortress && (box.minX == box.maxX || box.minY == box.maxY || box.minZ == box.maxZ)) continue;
            int left = box.minX >> 4, right = box.maxX >> 4, top = box.minZ >> 4, bottom = box.maxZ >> 4;
            long cells = (right - left + 1L) * (bottom - top + 1L);
            if (cells > budget) return LIMITED;
            budget -= (int)cells;
            Part part = new Part(i, box);
            for (int cx = left; cx <= right; cx++) for (int cz = top; cz <= bottom; cz++) {
                List<Part> bucket = map.computeIfAbsent(key(cx, cz), ignored -> new ArrayList<>());
                if (bucket.size() >= MAX_BUCKET) return LIMITED;
                bucket.add(part);
            }
        }
        return new SurveyStructureIndex(map);
    }

    Hit find(int x, int y, int z) {
        if (byChunk == null) return new Hit(List.of(), "structure_index_limit");
        List<String> parts = new ArrayList<>();
        boolean below = false, above = false;
        for (Part part : byChunk.getOrDefault(key(x >> 4, z >> 4), List.of())) {
            Box b = part.box;
            if (!b.covers(x, z)) continue;
            if (y > b.maxY) above = true;
            else if (y < b.minY) below = true;
            else parts.add(Integer.toString(part.ordinal));
        }
        return new Hit(List.copyOf(parts), !parts.isEmpty() ? "inside_piece" :
                above && !below ? "above_passage" : below && !above ? "below_passage" : "outside_piece");
    }
}
