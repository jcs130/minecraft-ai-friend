import java.nio.file.*;
import java.util.ArrayList;
import java.util.List;
import org.objectweb.asm.*;
import org.objectweb.asm.tree.*;
import org.objectweb.asm.tree.analysis.*;

/**
 * Allow Paper/Youer chest-layout CraftContainer menus in GuiOps.checkClose
 * while keeping all cursor, temporary-slot, and slot-layout checks intact.
 */
public final class CraftContainerSafeClosePatch {
    private static final String OWNER = "com/dwinovo/numen/hosted/tools/GuiOps";
    private static final String MENU_DESC = "Lnet/minecraft/world/inventory/AbstractContainerMenu;";
    private static final String CHECK_DESC = "(Lcom/dwinovo/numen/hosted/api/entity/NumenPlayer;"
        + MENU_DESC + ")Lcom/dwinovo/numen/hosted/tools/GuiOps$CloseCheck;";

    public static void main(String[] args) throws Exception {
        ClassNode type = new ClassNode();
        new ClassReader(Files.readAllBytes(Path.of(args[0]))).accept(type, 0);
        if (!OWNER.equals(type.name)) {
            throw new IllegalStateException("Wrong class: " + type.name);
        }
        for (MethodNode m : type.methods) {
            if ("isSafeChestMenu".equals(m.name)) {
                throw new IllegalStateException("Class already contains isSafeChestMenu");
            }
        }

        int changes = 0;
        for (MethodNode method : type.methods) {
            if (!"checkClose".equals(method.name) || !CHECK_DESC.equals(method.desc)) continue;
            AbstractInsnNode[] all = method.instructions.toArray();
            List<AbstractInsnNode> ops = new ArrayList<>();
            for (AbstractInsnNode insn : all) {
                if (!(insn instanceof FrameNode) && !(insn instanceof LineNumberNode) && !(insn instanceof LabelNode)) {
                    ops.add(insn);
                }
            }
            for (int i = 0; i + 7 < ops.size(); i++) {
                if (!(ops.get(i) instanceof VarInsnNode aload) || aload.getOpcode() != Opcodes.ALOAD || aload.var != 1) continue;
                if (!(ops.get(i + 1) instanceof MethodInsnNode getClassCall) || getClassCall.getOpcode() != Opcodes.INVOKEVIRTUAL
                    || !"java/lang/Object".equals(getClassCall.owner) || !"getClass".equals(getClassCall.name)) continue;
                if (!(ops.get(i + 2) instanceof LdcInsnNode ldc) || !(ldc.cst instanceof Type t)
                    || !"Lnet/minecraft/world/inventory/ChestMenu;".equals(t.getDescriptor())) continue;
                if (!(ops.get(i + 3) instanceof JumpInsnNode ifNe) || ifNe.getOpcode() != Opcodes.IF_ACMPNE) continue;
                if (ops.get(i + 4).getOpcode() != Opcodes.ICONST_1) continue;
                if (!(ops.get(i + 5) instanceof JumpInsnNode gotoEnd) || gotoEnd.getOpcode() != Opcodes.GOTO) continue;
                if (ops.get(i + 6).getOpcode() != Opcodes.ICONST_0) continue;
                if (!(ops.get(i + 7) instanceof VarInsnNode istore) || istore.getOpcode() != Opcodes.ISTORE || istore.var != 5) continue;

                // Remove every instruction/frame/label strictly between aload(1) and istore(5) inclusive of iconst_0,
                // except keep any LineNumberNode/LabelNode? No: deleting FrameNodes inside the replaced span avoids
                // stale stack-map frames for labels that are no longer jump targets.
                AbstractInsnNode cursor = aload.getNext();
                while (cursor != null && cursor != istore) {
                    AbstractInsnNode next = cursor.getNext();
                    if (cursor instanceof FrameNode || cursor instanceof JumpInsnNode
                        || cursor instanceof MethodInsnNode || cursor instanceof LdcInsnNode
                        || cursor.getOpcode() == Opcodes.ICONST_1 || cursor.getOpcode() == Opcodes.ICONST_0) {
                        method.instructions.remove(cursor);
                    }
                    cursor = next;
                }
                method.instructions.insert(aload, new MethodInsnNode(
                    Opcodes.INVOKESTATIC, OWNER, "isSafeChestMenu", "(" + MENU_DESC + ")Z", false));
                changes++;
                break;
            }
            new Analyzer<>(new BasicVerifier()).analyze(type.name, method);
        }
        if (changes != 1) {
            throw new IllegalStateException("Expected one ChestMenu class check in checkClose, found " + changes);
        }

        MethodNode helper = buildHelper();
        new Analyzer<>(new BasicVerifier()).analyze(type.name, helper);
        type.methods.add(helper);

        ClassWriter output = new ClassWriter(ClassWriter.COMPUTE_MAXS);
        type.accept(output);
        Files.write(Path.of(args[1]), output.toByteArray(), StandardOpenOption.CREATE_NEW);
        System.out.println("Verified CraftContainer safe-close check in GuiOps");
    }

    private static MethodNode buildHelper() {
        MethodNode m = new MethodNode(Opcodes.ACC_STATIC, "isSafeChestMenu", "(" + MENU_DESC + ")Z", null, null);
        LabelNode checkName = new LabelNode();
        LabelNode retTrue = new LabelNode();
        LabelNode retFalse = new LabelNode();

        m.instructions.add(new VarInsnNode(Opcodes.ALOAD, 0));
        m.instructions.add(new MethodInsnNode(Opcodes.INVOKEVIRTUAL, "java/lang/Object", "getClass", "()Ljava/lang/Class;", false));
        m.instructions.add(new VarInsnNode(Opcodes.ASTORE, 1));
        m.instructions.add(new VarInsnNode(Opcodes.ALOAD, 1));
        m.instructions.add(new LdcInsnNode(Type.getObjectType("net/minecraft/world/inventory/ChestMenu")));
        m.instructions.add(new JumpInsnNode(Opcodes.IF_ACMPNE, checkName));
        m.instructions.add(new InsnNode(Opcodes.ICONST_1));
        m.instructions.add(new InsnNode(Opcodes.IRETURN));

        m.instructions.add(checkName);
        m.instructions.add(new FrameNode(Opcodes.F_APPEND, 1, new Object[]{"java/lang/Class"}, 0, null));
        m.instructions.add(new VarInsnNode(Opcodes.ALOAD, 1));
        m.instructions.add(new MethodInsnNode(Opcodes.INVOKEVIRTUAL, "java/lang/Class", "getName", "()Ljava/lang/String;", false));
        m.instructions.add(new VarInsnNode(Opcodes.ASTORE, 2));
        m.instructions.add(new LdcInsnNode("org.bukkit.craftbukkit.inventory.CraftContainer"));
        m.instructions.add(new VarInsnNode(Opcodes.ALOAD, 2));
        m.instructions.add(new MethodInsnNode(Opcodes.INVOKEVIRTUAL, "java/lang/String", "equals", "(Ljava/lang/Object;)Z", false));
        m.instructions.add(new JumpInsnNode(Opcodes.IFNE, retTrue));
        m.instructions.add(new VarInsnNode(Opcodes.ALOAD, 2));
        m.instructions.add(new LdcInsnNode("org.bukkit.craftbukkit."));
        m.instructions.add(new MethodInsnNode(Opcodes.INVOKEVIRTUAL, "java/lang/String", "startsWith", "(Ljava/lang/String;)Z", false));
        m.instructions.add(new JumpInsnNode(Opcodes.IFEQ, retFalse));
        m.instructions.add(new VarInsnNode(Opcodes.ALOAD, 2));
        m.instructions.add(new LdcInsnNode(".inventory.CraftContainer"));
        m.instructions.add(new MethodInsnNode(Opcodes.INVOKEVIRTUAL, "java/lang/String", "endsWith", "(Ljava/lang/String;)Z", false));
        m.instructions.add(new JumpInsnNode(Opcodes.IFEQ, retFalse));

        m.instructions.add(retTrue);
        m.instructions.add(new FrameNode(Opcodes.F_APPEND, 1, new Object[]{"java/lang/String"}, 0, null));
        m.instructions.add(new InsnNode(Opcodes.ICONST_1));
        m.instructions.add(new InsnNode(Opcodes.IRETURN));

        m.instructions.add(retFalse);
        m.instructions.add(new FrameNode(Opcodes.F_SAME, 0, null, 0, null));
        m.instructions.add(new InsnNode(Opcodes.ICONST_0));
        m.instructions.add(new InsnNode(Opcodes.IRETURN));

        m.maxStack = 2;
        m.maxLocals = 3;
        return m;
    }
}
