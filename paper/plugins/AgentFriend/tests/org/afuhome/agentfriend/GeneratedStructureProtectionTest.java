package org.afuhome.agentfriend;

import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.function.Function;
import net.minecraft.world.level.levelgen.structure.BoundingBox;

/** Synthetic native bounds. No CraftWorld, chunks, players or disk accesses are needed. */
public final class GeneratedStructureProtectionTest {
    private static int checks;
    private static void check(boolean value, String label) {
        checks++;
        if (!value) throw new AssertionError(label);
    }
    private static GeneratedStructureProtection.Building at(List<BoundingBox> parts, int x, int z) {
        return GeneratedStructureProtection.building(null, "test:town",
                () -> new BoundingBox(-64, 20, -64, 64, 100, 64), parts, Function.identity(), x, z);
    }
    public static void main(String[] args) {
        var east = new BoundingBox(16, 32, 16, 31, 39, 31);
        var parts = new ArrayList<>(Collections.nCopies(512, east));
        var compact = at(parts, -1, -1);
        check(!compact.chunkLocal() && compact.pieces().size() == 512, "small structures stay reusable");
        parts.add(new BoundingBox(-17, 65, -1, -16, 69, 0));
        var west = at(parts, -1, -1);
        check(west.chunkLocal() && west.pieces().size() == 1, "large start is local only");
        var last = west.pieces().getFirst();
        check(last.id().endsWith(":512") && last.containsBlock(-16, 69, -1), "piece 513 and inclusive upper edge");
        check(!last.containsBlock(-15, 69, -1) && !last.containsBlock(-16, 70, -1), "no filled envelope");
        check(at(parts, -2, 0).pieces().getFirst().id().equals(last.id()), "negative crossing retains identity");
        check(at(parts, -1, -2).pieces().isEmpty(), "interior gap remains empty");
        check(at(parts, 1, 1).pieces().size() == 512, "same start, other chunk, all local pieces");
        parts.add(east);
        check(at(parts, 1, 1) == null, "overlap budget exhausted returns unknown, not truncated bounds");
        check(at(parts, -1, 0).pieces().size() == 1, "local overflow does not pollute another chunk");
        check(at(List.of(), 0, 0) == null, "missing bounds stay unknown");
        check(GeneratedStructureProtection.building(null, "test:town",
                () -> { throw new AssertionError("unbounded envelope"); }, Collections.nCopies(8193, east),
                Function.identity(), 0, 0) == null, "oversize input stays unknown before scanning");
        System.out.println("GeneratedStructureProtectionTest: " + checks + " checks passed");
    }
}
