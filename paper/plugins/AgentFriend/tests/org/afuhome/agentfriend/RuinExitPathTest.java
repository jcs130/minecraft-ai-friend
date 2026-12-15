package org.afuhome.agentfriend;

import java.util.Collections;
import java.util.List;

public final class RuinExitPathTest {
    private static int count;
    private static void check(boolean pass) {
        if (!pass) throw new AssertionError("exit path "+count);
        count++;
    }
    private static RuinExitPath parse(Object value) {
        return RuinExitPath.read(value,-283,37,328,-201,75,410);
    }
    private static void refuse(Object row) {
        try { parse(row); throw new AssertionError("invalid exit path accepted"); }
        catch (IllegalArgumentException expected) { count++; }
    }
    public static void main(String[] args) {
        var stair=List.of(-225,44,368);
        var exit=parse(List.of(stair,List.of(-225,43,367)));
        check(exit.contains(-225,44,368));
        check(exit.contains(-225,43.5,368));
        check(exit.contains(-225,45.25,368));
        check(exit.contains(-225,43,367));
        check(!exit.contains(-225,43,368));
        check(!exit.contains(-225,46,368));
        check(!exit.contains(-225,64,368));
        check(!exit.contains(-225,44,371));
        check(!exit.contains(-222,44,368));
        check(!exit.contains(-225,Double.NaN,368));
        check(!parse(List.of()).contains(-225,44,368));
        refuse("bad");
        refuse(List.of(stair,stair));
        refuse(Collections.nCopies(4097,stair));
        refuse(List.of(List.of(-225, "44", 368)));
        refuse(List.of(List.of(-225,44.01,368)));
        refuse(List.of(List.of(-225,44)));
        refuse(List.of(List.of(-225,36,368)));
        refuse(List.of(List.of(-225,76,368)));
        refuse(List.of(List.of(-225,44,410)));
        refuse(List.of(List.of(-201,44,368)));
        refuse(List.of(List.of(-284,44,368)));
        System.out.println("PASS "+count+" surveyed exit path checks");
    }
}
