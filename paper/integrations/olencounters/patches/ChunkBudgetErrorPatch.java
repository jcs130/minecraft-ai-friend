import java.nio.file.Files;
import java.nio.file.Path;
import org.objectweb.asm.*;
import org.objectweb.asm.tree.*;

/**
 * Exact-shape ASM patch on OlEncounters LocationFinder.lambda$searchNextBatch$3.
 * Routes expected ChunkBudgetExceededException and UngeneratedChunkException to their
 * dedicated RejectionReason values without invoking SearchContext.recordError(Throwable).
 */
public final class ChunkBudgetErrorPatch implements Opcodes {
    private static final String FINDER = "com/olencounters/location/LocationFinder";
    private static final String CONTEXT = FINDER + "$SearchContext";
    private static final String CANDIDATE = FINDER + "$Candidate";
    private static final String OUTCOME = FINDER + "$CandidateOutcome";
    private static final String REASON = FINDER + "$RejectionReason";
    private static final String HELPER = "com/olencounters/compat/LocationCandidateErrors";
    private static final String LAMBDA_DESC =
            "(L" + CONTEXT + ";L" + CANDIDATE + ";Ljava/lang/Throwable;)L" + OUTCOME + ";";

    public static void main(String[] args) throws Exception {
        if (args.length != 2) throw new IllegalArgumentException("Usage: ChunkBudgetErrorPatch <input.class> <output.class>");
        byte[] original = Files.readAllBytes(Path.of(args[0]));
        var reader = new ClassReader(original);
        var tree = new ClassNode();
        reader.accept(tree, 0);
        if (!FINDER.equals(tree.name)) throw new IllegalArgumentException("wrong class: " + tree.name);

        int patched = 0;
        for (var method : tree.methods) {
            if ("lambda$searchNextBatch$3".equals(method.name) && LAMBDA_DESC.equals(method.desc)) {
                boolean hasRecordError = false;
                for (var ins : method.instructions) {
                    if (ins instanceof MethodInsnNode call && CONTEXT.equals(call.owner) && "recordError".equals(call.name)) {
                        hasRecordError = true;
                    }
                    if (ins instanceof MethodInsnNode call && HELPER.equals(call.owner)) {
                        throw new IllegalStateException("already_patched");
                    }
                }
                if (!hasRecordError) throw new IllegalStateException("unexpected lambda$searchNextBatch$3 shape");

                var checkUngenerated = new LabelNode();
                var unexpected = new LabelNode();
                var code = new InsnList();

                // if (LocationCandidateErrors.isChunkBudget(error)) return CandidateOutcome.rejected(candidate.attempt, CHUNK_BUDGET);
                code.add(new VarInsnNode(ALOAD, 2));
                code.add(new MethodInsnNode(INVOKESTATIC, HELPER, "isChunkBudget", "(Ljava/lang/Throwable;)Z", false));
                code.add(new JumpInsnNode(IFEQ, checkUngenerated));
                code.add(new VarInsnNode(ALOAD, 1));
                code.add(new FieldInsnNode(GETFIELD, CANDIDATE, "attempt", "I"));
                code.add(new FieldInsnNode(GETSTATIC, REASON, "CHUNK_BUDGET", "L" + REASON + ";"));
                code.add(new MethodInsnNode(INVOKESTATIC, OUTCOME, "rejected", "(IL" + REASON + ";)L" + OUTCOME + ";", false));
                code.add(new InsnNode(ARETURN));

                // if (LocationCandidateErrors.isUngenerated(error)) return CandidateOutcome.rejected(candidate.attempt, UNGENERATED);
                code.add(checkUngenerated);
                code.add(new FrameNode(F_SAME, 0, null, 0, null));
                code.add(new VarInsnNode(ALOAD, 2));
                code.add(new MethodInsnNode(INVOKESTATIC, HELPER, "isUngenerated", "(Ljava/lang/Throwable;)Z", false));
                code.add(new JumpInsnNode(IFEQ, unexpected));
                code.add(new VarInsnNode(ALOAD, 1));
                code.add(new FieldInsnNode(GETFIELD, CANDIDATE, "attempt", "I"));
                code.add(new FieldInsnNode(GETSTATIC, REASON, "UNGENERATED", "L" + REASON + ";"));
                code.add(new MethodInsnNode(INVOKESTATIC, OUTCOME, "rejected", "(IL" + REASON + ";)L" + OUTCOME + ";", false));
                code.add(new InsnNode(ARETURN));

                // Otherwise preserve original error recording and RejectionReason.ERROR.
                code.add(unexpected);
                code.add(new FrameNode(F_SAME, 0, null, 0, null));
                method.instructions.insert(code);
                patched++;
            }
        }
        if (patched != 1) throw new IllegalStateException("expected exactly 1 lambda$searchNextBatch$3, found " + patched);
        var writer = new ClassWriter(reader, ClassWriter.COMPUTE_MAXS);
        tree.accept(writer);
        Files.write(Path.of(args[1]), writer.toByteArray());
        System.out.println("ChunkBudgetErrorPatch: guarded LocationFinder.lambda$searchNextBatch$3");
    }
}
