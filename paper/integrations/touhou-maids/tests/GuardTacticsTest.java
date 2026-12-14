package local.tlmcompat.hybrid;

public final class GuardTacticsTest {
    private static int checks;
    static void expect(boolean ok) {
        if (!ok) throw new AssertionError("guard case " + (checks + 1));
        checks++;
    }
    public static void main(String[] args) {
        for (double d : new double[]{0, 1, 2.99, 3, 3.01, 4, 4.1, 8, 8.1, 12, 16, 16.01}) {
            for (int mask=0; mask<4; mask++) {
                boolean incoming=(mask&1)!=0, arena=(mask&2)!=0;
                expect(GuardTactics.engaged(d*d, incoming, arena) == (d <= 8 || d <= 16 && mask!=0));
            }
            expect(GuardTactics.preferContact(d*d,false,false) == (d<=3));
            expect(GuardTactics.preferContact(d*d,false,true) == (d<=4));
            expect(!GuardTactics.preferContact(d*d,true,true));
            expect(!GuardTactics.preferContact(d*d,true,false));
        }
        for (double invalid : new double[]{Double.NaN,Double.POSITIVE_INFINITY, -1}) {
            expect(!GuardTactics.engaged(invalid,true,true));
            expect(!GuardTactics.preferContact(invalid,false,true));
        }
        // Exactly one safe combination. Changed epoch, manual orders, social anchors
        // and missing proof of idleness may never silently restore combat control.
        for (int mask=0; mask<64; mask++)
            expect(GuardTactics.canResume(53,53+(mask&1),(mask&2)==0,(mask&4)==0,
                    (mask&8)!=0,(mask&16)!=0,(mask&32)==0)==(mask==0));
        System.out.println("GuardTacticsTest: " + checks + " checks");
    }
}
