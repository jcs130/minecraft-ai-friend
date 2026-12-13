package org.afuhome.agentfriend;

import java.io.BufferedInputStream;
import java.io.DataInputStream;
import java.io.File;
import java.io.FileInputStream;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.Map;
import org.bukkit.Bukkit;
import org.bukkit.World;
import org.bukkit.block.data.BlockData;
import org.bukkit.command.CommandSender;
import org.bukkit.scheduler.BukkitTask;

/** Batched Bukkit BlockData importer for pre-exported schematic paste files. */
final class SchematicBatchPaster {
    private SchematicBatchPaster() { }

    static void command(AgentFriendPlugin plugin, CommandSender sender, String[] args) {
        if (args.length != 4) {
            sender.sendMessage("用法：mycli admin schemplace <world> <file.paste>");
            return;
        }
        String worldName = args[2];
        String fileName = args[3];
        if (!fileName.matches("[A-Za-z0-9._-]{1,64}\\.paste")) {
            sender.sendMessage("文件名无效：" + fileName);
            return;
        }
        World world = Bukkit.getWorld(worldName);
        if (world == null) {
            sender.sendMessage("世界未加载：" + worldName);
            return;
        }
        File file = new File(plugin.getDataFolder(), fileName);
        if (!file.isFile()) {
            sender.sendMessage("文件不存在：" + file.getName());
            return;
        }
        try {
            BlockData[] palette;
            int total;
            short[] xs, ys, zs;
            int[] idxs;
            int invalidStates = 0;
            try (DataInputStream in = new DataInputStream(new BufferedInputStream(new FileInputStream(file), 65536))) {
                int paletteCount = in.readUnsignedShort();
                palette = new BlockData[paletteCount];
                Map<String, Integer> fallbackWarned = new HashMap<>();
                for (int i = 0; i < paletteCount; i++) {
                    int len = in.readUnsignedShort();
                    byte[] bytes = in.readNBytes(len);
                    String raw = new String(bytes, StandardCharsets.UTF_8);
                    try {
                        palette[i] = Bukkit.createBlockData(raw);
                    } catch (IllegalArgumentException bad) {
                        invalidStates++;
                        if (fallbackWarned.putIfAbsent(raw, 1) == null) {
                            plugin.getLogger().warning("Skipping unsupported BlockData state: " + raw);
                        }
                    }
                }
                total = in.readInt();
                xs = new short[total];
                ys = new short[total];
                zs = new short[total];
                idxs = new int[total];
                for (int i = 0; i < total; i++) {
                    xs[i] = in.readShort();
                    ys[i] = in.readShort();
                    zs[i] = in.readShort();
                    idxs[i] = in.readUnsignedShort();
                }
            }
            sender.sendMessage("开始导入 " + total + " 个方块至 " + world.getName() + "（无效状态 " + invalidStates + " 个）");
            final int batchSize = 12_000;
            final int[] cursor = {0, 0}; // cursor[0]=index, cursor[1]=placed
            final BukkitTask[] holder = new BukkitTask[1];
            holder[0] = Bukkit.getScheduler().runTaskTimer(plugin, () -> {
                int end = Math.min(total, cursor[0] + batchSize);
                for (int i = cursor[0]; i < end; i++) {
                    BlockData bd = palette[idxs[i]];
                    if (bd == null) continue;
                    world.getBlockAt(xs[i], ys[i], zs[i]).setBlockData(bd, false);
                    cursor[1]++;
                }
                cursor[0] = end;
                if (end >= total) {
                    if (holder[0] != null) holder[0].cancel();
                    String msg = "MC_SCHEMPLACE_DONE world=" + world.getName()
                            + " total=" + total + " placed=" + cursor[1];
                    plugin.getLogger().info(msg);
                    sender.sendMessage(msg);
                }
            }, 1L, 1L);
        } catch (Exception ex) {
            sender.sendMessage("导入失败：" + ex.getMessage());
            plugin.getLogger().log(java.util.logging.Level.WARNING, "schemplace failed", ex);
        }
    }
}
