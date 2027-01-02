import com.olencounters.compat.LocationCandidateErrors;
import com.olencounters.location.LocationFinder;
import java.lang.reflect.Constructor;
import java.lang.reflect.Field;
import java.lang.reflect.Method;
import java.util.concurrent.CompletionException;
import java.util.concurrent.atomic.AtomicReference;

/**
 * Verifies that after ChunkBudgetErrorPatch transforms LocationFinder.class:
 * - ChunkBudgetExceededException -> RejectionReason.CHUNK_BUDGET, firstError stays null.
 * - UngeneratedChunkException -> RejectionReason.UNGENERATED, firstError stays null.
 * - Genuine unexpected RuntimeException -> RejectionReason.ERROR, firstError recorded.
 */
public final class ChunkBudgetErrorPatchTest {
    private static int checks;

    private static void check(boolean ok, String label) {
        checks++;
        if (!ok) throw new AssertionError("FAILED: " + label);
    }

    public static void main(String[] args) throws Exception {
        ClassLoader cl = LocationFinder.class.getClassLoader();
        Class<?> ctxCls = Class.forName(LocationFinder.class.getName() + "$SearchContext", true, cl);
        Class<?> candCls = Class.forName(LocationFinder.class.getName() + "$Candidate", true, cl);
        Class<?> outCls = Class.forName(LocationFinder.class.getName() + "$CandidateOutcome", true, cl);
        Class<?> budgetCls = Class.forName(LocationFinder.class.getName() + "$ChunkBudgetExceededException", true, cl);
        Class<?> ungenCls = Class.forName(LocationFinder.class.getName() + "$UngeneratedChunkException", true, cl);

        Constructor<?> budgetCtor = budgetCls.getDeclaredConstructor();
        Constructor<?> ungenCtor = ungenCls.getDeclaredConstructor();
        budgetCtor.setAccessible(true);
        ungenCtor.setAccessible(true);
        Throwable budgetEx = (Throwable) budgetCtor.newInstance();
        Throwable ungenEx = (Throwable) ungenCtor.newInstance();
        Throwable wrappedBudget = new CompletionException(budgetEx);
        Throwable wrappedUngen = new CompletionException(ungenEx);
        Throwable realErr = new IllegalStateException("unexpected_test_failure");

        // 1) Pure helper assertions
        check(LocationCandidateErrors.isChunkBudget(budgetEx), "direct ChunkBudgetExceededException");
        check(LocationCandidateErrors.isChunkBudget(wrappedBudget), "wrapped ChunkBudgetExceededException");
        check(!LocationCandidateErrors.isChunkBudget(realErr), "RuntimeException is not chunk budget");
        check(LocationCandidateErrors.isUngenerated(ungenEx), "direct UngeneratedChunkException");
        check(LocationCandidateErrors.isUngenerated(wrappedUngen), "wrapped UngeneratedChunkException");
        check(!LocationCandidateErrors.isUngenerated(realErr), "RuntimeException is not ungenerated");

        // 1b) Cycle and deep-nesting termination guards
        class CyclicCompletion extends CompletionException { CyclicCompletion() { super(); } }
        CyclicCompletion cycleA = new CyclicCompletion();
        CyclicCompletion cycleB = new CyclicCompletion();
        cycleA.initCause(cycleB);
        cycleB.initCause(cycleA);
        check(LocationCandidateErrors.unwrap(cycleA) != null, "A->B->A cycle terminates within depth bound");
        check(!LocationCandidateErrors.isChunkBudget(cycleA), "cyclic CompletionException is not chunk budget");
        check(!LocationCandidateErrors.isUngenerated(cycleA), "cyclic CompletionException is not ungenerated");
        Throwable deep = budgetEx;
        for (int i = 0; i < 12; i++) deep = new CompletionException(deep);
        check(LocationCandidateErrors.unwrap(deep) instanceof CompletionException, "deep nesting stops at depth bound");

        // 2) Patched LocationFinder.lambda$searchNextBatch$3 end-to-end invocation
        // Allocate SearchContext via sun.misc.Unsafe so we don't need a live Bukkit World/Plugin.
        Field unsafeField = Class.forName("sun.misc.Unsafe").getDeclaredField("theUnsafe");
        unsafeField.setAccessible(true);
        Object unsafe = unsafeField.get(null);
        Method alloc = unsafe.getClass().getMethod("allocateInstance", Class.class);
        Object ctx = alloc.invoke(unsafe, ctxCls);
        Field firstErrorField = ctxCls.getDeclaredField("firstError");
        firstErrorField.setAccessible(true);
        firstErrorField.set(ctx, new AtomicReference<Throwable>());

        Constructor<?> candCtor = candCls.getDeclaredConstructor(int.class, int.class, int.class);
        candCtor.setAccessible(true);
        Object candidate = candCtor.newInstance(100, 200, 7);

        Method handler = LocationFinder.class.getDeclaredMethod("lambda$searchNextBatch$3", ctxCls, candCls, Throwable.class);
        handler.setAccessible(true);
        Method reasonMethod = outCls.getDeclaredMethod("reason");
        reasonMethod.setAccessible(true);

        Object budgetOut = handler.invoke(null, ctx, candidate, wrappedBudget);
        check("CHUNK_BUDGET".equals(String.valueOf(reasonMethod.invoke(budgetOut))), "budget rejection reason");
        check(((AtomicReference<?>) firstErrorField.get(ctx)).get() == null, "budget exhaustion must NOT record unexpected error");

        Object ungenOut = handler.invoke(null, ctx, candidate, wrappedUngen);
        check("UNGENERATED".equals(String.valueOf(reasonMethod.invoke(ungenOut))), "ungenerated rejection reason");
        check(((AtomicReference<?>) firstErrorField.get(ctx)).get() == null, "ungenerated chunk must NOT record unexpected error");

        Object errOut = handler.invoke(null, ctx, candidate, realErr);
        check("ERROR".equals(String.valueOf(reasonMethod.invoke(errOut))), "genuine failure keeps ERROR reason");
        check(((AtomicReference<?>) firstErrorField.get(ctx)).get() == realErr, "genuine failure IS recorded in firstError");

        System.out.println("PASS " + checks + " ChunkBudgetErrorPatchTest checks");
    }
}
