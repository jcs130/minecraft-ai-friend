import java.nio.file.Files;
import java.nio.file.Path;
import org.objectweb.asm.*;
import org.objectweb.asm.tree.*;

/**
 * Exact-shape bytecode guard on PlayerProfileService.profile(Player).
 * Citizens/Folkways NPC fake-Player entities carry Bukkit metadata "NPC" and never
 * enter PlayerJoinEvent; returning a transient UnifiedPlayer prevents them from
 * entering profiles or triggering shutdown revision conflicts (disk=1, expected=0).
 */
public final class NpcProfileGuardPatch implements Opcodes {
    static final String OWNER = "io/vortexcore/rpg/PlayerProfileService";
    static final String HELPER = "io/vortexcore/rpg/NativeProfileSnapshots";
    static final String PROFILE_DESC = "(Lorg/bukkit/entity/Player;)Lio/vortexcore/player/UnifiedPlayer;";

    public static void main(String[] args) throws Exception {
        if (args.length != 2) throw new IllegalArgumentException("Usage: NpcProfileGuardPatch <input.class> <output.class>");
        Path input = Path.of(args[0]), output = Path.of(args[1]);
        byte[] original = Files.readAllBytes(input);
        var reader = new ClassReader(original);
        var tree = new ClassNode();
        reader.accept(tree, 0);
        if (!OWNER.equals(tree.name)) throw new IllegalArgumentException("wrong class: " + tree.name);
        int patched = 0;
        for (var method : tree.methods) {
            if ("profile".equals(method.name) && PROFILE_DESC.equals(method.desc)) {
                for (var ins : method.instructions) {
                    if (ins instanceof MethodInsnNode call && HELPER.equals(call.owner) && "isNpcPlayer".equals(call.name)) {
                        throw new IllegalStateException("already_patched");
                    }
                }
                var proceed = new LabelNode();
                var guard = new InsnList();
                guard.add(new VarInsnNode(ALOAD, 1));
                guard.add(new MethodInsnNode(INVOKESTATIC, HELPER, "isNpcPlayer", "(Lorg/bukkit/entity/Player;)Z", false));
                guard.add(new JumpInsnNode(IFEQ, proceed));
                guard.add(new VarInsnNode(ALOAD, 1));
                guard.add(new MethodInsnNode(INVOKESTATIC, HELPER, "transientNpcProfile", PROFILE_DESC, false));
                guard.add(new InsnNode(ARETURN));
                guard.add(proceed);
                guard.add(new FrameNode(F_SAME, 0, null, 0, null));
                method.instructions.insert(guard);
                patched++;
            }
        }
        if (patched != 1) throw new IllegalStateException("expected exactly 1 profile(Player) method, found " + patched);
        var writer = new ClassWriter(reader, ClassWriter.COMPUTE_MAXS);
        tree.accept(writer);
        Files.write(output, writer.toByteArray());
        System.out.println("NpcProfileGuardPatch: guarded PlayerProfileService.profile(Player)");
    }
}
