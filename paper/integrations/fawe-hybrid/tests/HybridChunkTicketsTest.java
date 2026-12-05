package org.afuhome.compat;

import java.io.InputStream;
import net.minecraft.server.level.TicketType;

/** Verifies HybridChunkTickets resolves cleanly when Moonrise ChunkHolderManager is absent. */
public final class HybridChunkTicketsTest {
    public static void main(String[] args) throws Exception {
        byte[] helperBytes;
        try (InputStream in = HybridChunkTickets.class.getResourceAsStream("HybridChunkTickets.class")) {
            if (in == null) throw new AssertionError("HybridChunkTickets.class missing");
            helperBytes = in.readAllBytes();
        }
        ClassLoader parent = HybridChunkTicketsTest.class.getClassLoader();
        ClassLoader noMoonrise = new ClassLoader(parent) {
            @Override
            protected Class<?> loadClass(String name, boolean resolve) throws ClassNotFoundException {
                if (name.startsWith("ca.spottedleaf.moonrise.")) {
                    throw new ClassNotFoundException(name);
                }
                if ("org.afuhome.compat.HybridChunkTickets".equals(name)) {
                    Class<?> defined = defineClass(name, helperBytes, 0, helperBytes.length);
                    if (resolve) resolveClass(defined);
                    return defined;
                }
                return super.loadClass(name, resolve);
            }
        };
        Class<?> helper = Class.forName("org.afuhome.compat.HybridChunkTickets", true, noMoonrise);
        var method = helper.getMethod("unloadCooldown");
        TicketType<?> first = (TicketType<?>) method.invoke(null);
        TicketType<?> second = (TicketType<?>) method.invoke(null);
        if (first == null || first != second) {
            throw new AssertionError("Expected a stable non-null fallback TicketType");
        }
        if (first.timeout() != 100L) {
            throw new AssertionError("Expected timeout 100, got " + first.timeout());
        }
        System.out.println("PASS HybridChunkTickets fallback TicketType verified (timeout=" + first.timeout() + ")");
    }
}
