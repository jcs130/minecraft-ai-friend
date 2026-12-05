package com.dwinovo.numen.hosted.tools;

import java.lang.reflect.Method;
import java.nio.file.Files;
import java.nio.file.Path;
import net.minecraft.world.entity.player.Player;
import net.minecraft.world.inventory.AbstractContainerMenu;
import net.minecraft.world.inventory.ChestMenu;
import net.minecraft.world.inventory.CraftingMenu;
import net.minecraft.world.inventory.MerchantMenu;
import net.minecraft.world.item.ItemStack;
import org.bukkit.inventory.InventoryView;

/**
 * Verifies the patched GuiOps bytecode loads under -Xverify:all and accepts
 * Bukkit/Paper CraftContainer menus while rejecting unrelated menu classes.
 */
public final class CraftContainerSafeCloseTest {
    private static int checks;

    private static void check(boolean value, String message) {
        checks++;
        if (!value) throw new AssertionError(message);
    }

    private static Object unsafeInstance(Class<?> type) throws Exception {
        Class<?> unsafeClass = Class.forName("sun.misc.Unsafe");
        var field = unsafeClass.getDeclaredField("theUnsafe");
        field.setAccessible(true);
        Object unsafe = field.get(null);
        return unsafeClass.getMethod("allocateInstance", Class.class).invoke(unsafe, type);
    }

    private static final class BogusMenu extends AbstractContainerMenu {
        private BogusMenu() { super(null, 0); }
        @Override public ItemStack quickMoveStack(Player p, int slot) { return ItemStack.EMPTY; }
        @Override public boolean stillValid(Player p) { return false; }
        @Override public InventoryView getBukkitView() { return null; }
    }

    public static void main(String[] args) throws Exception {
        byte[] patchedBytes = Files.readAllBytes(Path.of(args[0]));
        ClassLoader parent = CraftContainerSafeCloseTest.class.getClassLoader();
        ClassLoader loader = new ClassLoader(parent) {
            @Override
            protected Class<?> loadClass(String name, boolean resolve) throws ClassNotFoundException {
                if ("com.dwinovo.numen.hosted.tools.GuiOps".equals(name)) {
                    Class<?> defined = defineClass(name, patchedBytes, 0, patchedBytes.length);
                    if (resolve) resolveClass(defined);
                    return defined;
                }
                return super.loadClass(name, resolve);
            }
        };
        Class<?> guiOps = Class.forName("com.dwinovo.numen.hosted.tools.GuiOps", true, loader);
        Method isSafe = guiOps.getDeclaredMethod("isSafeChestMenu", AbstractContainerMenu.class);
        isSafe.setAccessible(true);

        Object chest = unsafeInstance(ChestMenu.class);
        Object paperCraft = unsafeInstance(Class.forName("org.bukkit.craftbukkit.inventory.CraftContainer"));
        Object legacyCraft = unsafeInstance(Class.forName("org.bukkit.craftbukkit.v1_21_R1.inventory.CraftContainer"));
        Object crafting = unsafeInstance(CraftingMenu.class);
        Object merchant = unsafeInstance(MerchantMenu.class);
        Object bogus = unsafeInstance(BogusMenu.class);

        check((Boolean) isSafe.invoke(null, chest), "ChestMenu must remain allowed");
        check((Boolean) isSafe.invoke(null, paperCraft), "Paper CraftContainer must be allowed");
        check((Boolean) isSafe.invoke(null, legacyCraft), "Relocated CraftContainer must be allowed");
        check(!(Boolean) isSafe.invoke(null, crafting), "CraftingMenu is not a chest menu");
        check(!(Boolean) isSafe.invoke(null, merchant), "MerchantMenu is not a chest menu");
        check(!(Boolean) isSafe.invoke(null, bogus), "Unrelated AbstractContainerMenu must be rejected");
        System.out.println("PASS " + checks + " GuiOps CraftContainer safe-close bytecode checks");
    }
}
