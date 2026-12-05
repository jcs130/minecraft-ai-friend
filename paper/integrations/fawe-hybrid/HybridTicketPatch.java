import java.nio.file.*;
import org.objectweb.asm.*;
import org.objectweb.asm.tree.*;
import org.objectweb.asm.tree.analysis.*;

/** Pinned build-time overlay replacing Moonrise ChunkHolderManager.UNLOAD_COOLDOWN access. */
public final class HybridTicketPatch implements Opcodes {
    private static final String TARGET = "com/sk89q/worldedit/bukkit/adapter/impl/fawe/v1_21_R1/PaperweightPlatformAdapter";
    private static final String MOONRISE_MANAGER = "ca/spottedleaf/moonrise/patches/chunk_system/scheduling/ChunkHolderManager";
    private static final String TICKET_DESC = "Lnet/minecraft/server/level/TicketType;";

    public static void main(String[] args) throws Exception {
        ClassNode node = new ClassNode();
        new ClassReader(Files.readAllBytes(Path.of(args[0]))).accept(node, 0);
        if (!TARGET.equals(node.name)) {
            throw new IllegalStateException("Wrong class: " + node.name);
        }
        int replacements = 0;
        for (MethodNode method : node.methods) {
            for (AbstractInsnNode insn : method.instructions.toArray()) {
                if (insn instanceof MethodInsnNode call && "org/afuhome/compat/HybridChunkTickets".equals(call.owner)) {
                    throw new IllegalStateException("Already patched");
                }
                if (insn instanceof FieldInsnNode field
                    && field.getOpcode() == GETSTATIC
                    && MOONRISE_MANAGER.equals(field.owner)
                    && "UNLOAD_COOLDOWN".equals(field.name)
                    && TICKET_DESC.equals(field.desc)) {
                    method.instructions.set(field, new MethodInsnNode(
                        INVOKESTATIC, "org/afuhome/compat/HybridChunkTickets", "unloadCooldown",
                        "()" + TICKET_DESC, false));
                    replacements++;
                }
            }
            new Analyzer<>(new BasicVerifier()).analyze(node.name, method);
        }
        if (replacements < 1) {
            throw new IllegalStateException("Expected at least one UNLOAD_COOLDOWN field read, found " + replacements);
        }
        ClassWriter writer = new ClassWriter(ClassWriter.COMPUTE_MAXS);
        node.accept(writer);
        Files.write(Path.of(args[1]), writer.toByteArray(), StandardOpenOption.CREATE_NEW);
        System.out.println("Replaced " + replacements + " Moonrise UNLOAD_COOLDOWN access(es) in " + node.name);
    }
}
