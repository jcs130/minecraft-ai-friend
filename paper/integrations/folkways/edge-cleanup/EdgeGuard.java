import org.objectweb.asm.*;
import static org.objectweb.asm.Opcodes.*;
import java.nio.file.*;
import java.security.MessageDigest;
import java.util.HexFormat;

public final class EdgeGuard {
    private static final String EDGE = "io/github/izakyl/folkways/core/travel/internal/graph/EdgeTerrain";
    private static final String DESC = "(Ljava/lang/Object;Lit/unimi/dsi/fastutil/longs/LongSet;)V";

    public static void main(String[] args) throws Exception {
        byte[] original = Files.readAllBytes(Path.of("EdgeTerrain.before.class"));
        if (!HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(original))
                .equals("f1c0bcbd2eeb70d16cbfe941b75bf109e08e5c91a500f05517a55d9a935626c8"))
            throw new IllegalStateException("Unexpected original class");
        ClassReader reader = new ClassReader(original);
        if (!reader.getClassName().equals(EDGE)) throw new IllegalStateException("Unexpected name");
        // Existing loop header already has a stack map. The added branches have an empty stack.
        ClassWriter writer = new ClassWriter(reader, 0);
        int[] guards = {0};
        reader.accept(new ClassVisitor(ASM9, writer) {
            @Override public MethodVisitor visitMethod(int access, String name, String desc,
                    String signature, String[] exceptions) {
                MethodVisitor original = super.visitMethod(access, name, desc, signature, exceptions);
                if (!name.equals("remove") || !desc.equals(DESC)) return original;
                return new MethodVisitor(ASM9, original) {
                    Label loop;
                    Label last;
                    String cast;
                    @Override public void visitLabel(Label value) {
                        last = value;
                        super.visitLabel(value);
                    }
                    @Override public void visitTypeInsn(int op, String type) {
                        cast = op == CHECKCAST ? type : null;
                        super.visitTypeInsn(op, type);
                    }
                    @Override public void visitVarInsn(int op, int slot) {
                        if (op == ALOAD && slot == 3 && loop == null) loop = last;
                        super.visitVarInsn(op, slot);
                        if (op != ASTORE || (slot != 8 && slot != 9)) return;
                        if (loop == null || slot != 8 + guards[0] ||
                                !(slot == 8 ? EDGE + "$Section" : "java/util/Set").equals(cast))
                            throw new IllegalStateException("Unexpected remove layout");
                        super.visitVarInsn(ALOAD, slot);
                        super.visitJumpInsn(IFNULL, loop); // missing index: continue with next cell
                        guards[0]++;
                    }
                };
            }
        }, 0);
        if (guards[0] != 2) throw new IllegalStateException("Missing guards");
        Files.write(Path.of("EdgeTerrain.after.class"), writer.toByteArray());
    }
}
