package org.qiandengji.hudpilot;

import io.papermc.paper.datacomponent.DataComponentTypes;
import io.papermc.paper.datacomponent.item.CustomModelData;
import java.time.Duration;
import java.util.List;
import java.util.concurrent.ThreadLocalRandom;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.title.Title;
import org.bukkit.Bukkit;
import org.bukkit.Color;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.Particle;
import org.bukkit.Sound;
import org.bukkit.World;
import org.bukkit.entity.Arrow;
import org.bukkit.entity.Display;
import org.bukkit.entity.Entity;
import org.bukkit.entity.ItemDisplay;
import org.bukkit.entity.LivingEntity;
import org.bukkit.entity.Player;
import org.bukkit.inventory.ItemStack;
import org.bukkit.plugin.Plugin;
import org.bukkit.util.Transformation;
import org.bukkit.util.Vector;
import org.joml.Quaternionf;
import org.joml.Vector3f;

/**
 * Choreographs true 3D curved-mesh ItemDisplay VFX (CMD 9100..9149), frame sequences,
 * far-field tangent sparks, and layered combat audio for zero-mod Paper.
 */
public final class VfxDirector {
    private static final int CMD_GS_SLASH_BASE = 9100; // 9100..9105
    private static final int CMD_GS_SHOCK_BASE = 9106; // 9106..9108
    private static final int CMD_SP_LANCE_BASE = 9110; // 9110..9114
    private static final int CMD_ST_PILLAR = 9120;
    private static final int CMD_ST_NOVA_BASE = 9121;  // 9121..9124
    private static final int CMD_ST_CRYSTAL = 9125;
    private static final int CMD_CB_MUZZLE = 9130;
    private static final int CMD_CB_BOLT = 9131;
    private static final int CMD_FX_HIT = 9132;
    private static final int CMD_FX_AEGIS = 9133;
    private static final int CMD_SR_SLASH_BASE = 9140; // 9140..9142
    private static final int CMD_SR_SEAL = 9143;
    private static final int CMD_SR_HALO = 9144;
    private static final int CMD_SR_BLOOM = 9145;
    private static final int CMD_SR_HIT = 9146;
    private static final int CMD_SR_AEGIS = 9147;
    private static final int CMD_SR_RIBBON = 9148;
    private static final int CMD_SR_DART = 9149;

    private final Plugin plugin;

    public VfxDirector(Plugin plugin) {
        this.plugin = plugin;
    }

    public static ItemStack vfxItem(int customModelData) {
        ItemStack is = new ItemStack(Material.ECHO_SHARD);
        // The first float carries the original integral frame ID in the modern item model.
        is.setData(DataComponentTypes.CUSTOM_MODEL_DATA, CustomModelData.customModelData().addFloat(customModelData));
        return is;
    }

    private static boolean isSereneStyle(CombatEngine.VfxMode mode) {
        return mode == CombatEngine.VfxMode.SERENE || mode == CombatEngine.VfxMode.COMPACT;
    }

    private static ItemDisplay spawnVfxDisplay(World world, Location loc, int cmd,
            Transformation transform, List<Entity> tracker) {
        ItemDisplay id = world.spawn(loc, ItemDisplay.class, entity -> {
            entity.setItemStack(vfxItem(cmd));
            entity.setItemDisplayTransform(ItemDisplay.ItemDisplayTransform.NONE);
            entity.setBillboard(Display.Billboard.FIXED);
            entity.setBrightness(new Display.Brightness(15, 15));
            entity.setViewRange(0.45f);
            entity.setInterpolationDuration(0);
            entity.setInterpolationDelay(0);
            entity.setTransformation(transform);
            entity.setPersistent(false);
        });
        tracker.add(id);
        return id;
    }

    /**
     * Greatsword "裂地弧斩": 3D 225-deg sweeping diagonal curved crescent blade (6 frames)
     * plus "震荡重锋" 3D ground shockwave crown, layered steel/wind audio, and far-field sparks.
     */
    public void playGreatswordSlash(Player player, Location eyeOrigin, Vector3f horiz,
            CombatEngine.VfxMode mode, List<Entity> tracker) {
        World world = player.getWorld();
        float dirYaw = yawFromDir(horiz.x, horiz.z);

        if (isSereneStyle(mode)) {
            world.playSound(player.getLocation(), Sound.ENTITY_PLAYER_ATTACK_SWEEP, 0.70f, 1.12f);
            world.playSound(player.getLocation(), Sound.ENTITY_BREEZE_WIND_BURST, 0.45f, 1.35f);
            world.playSound(player.getLocation(), Sound.BLOCK_AMETHYST_BLOCK_CHIME, 0.75f, 1.55f);

            Location slashLoc = player.getLocation().clone()
                    .add(horiz.x * 2.30, 1.12, horiz.z * 2.30);
            slashLoc.setYaw(dirYaw);
            slashLoc.setPitch(0f);

            Quaternionf q0 = new Quaternionf()
                    .rotateY((float) Math.toRadians(-42.0))
                    .rotateZ((float) Math.toRadians(-15.0))
                    .rotateX((float) Math.toRadians(-12.0));
            Quaternionf q1 = new Quaternionf()
                    .rotateY((float) Math.toRadians(42.0))
                    .rotateZ((float) Math.toRadians(-15.0))
                    .rotateX((float) Math.toRadians(-12.0));

            ItemDisplay slash = spawnVfxDisplay(world, slashLoc, CMD_SR_SLASH_BASE,
                    new Transformation(new Vector3f(), q0, new Vector3f(1.18f, 1.18f, 1.18f), new Quaternionf()),
                    tracker);
            Bukkit.getScheduler().runTaskLater(plugin, () -> {
                if (!slash.isValid()) return;
                slash.setInterpolationDelay(0);
                slash.setInterpolationDuration(9);
                slash.setTransformation(new Transformation(
                        new Vector3f(0f, 0.03f, 0.12f), q1, new Vector3f(1.48f, 1.32f, 1.48f), new Quaternionf()));
            }, 1L);
            Bukkit.getScheduler().runTaskLater(plugin, () -> {
                if (slash.isValid()) slash.setItemStack(vfxItem(CMD_SR_SLASH_BASE + 1));
            }, 3L);
            Bukkit.getScheduler().runTaskLater(plugin, () -> {
                if (slash.isValid()) slash.setItemStack(vfxItem(CMD_SR_SLASH_BASE + 2));
            }, 6L);
            Bukkit.getScheduler().runTaskLater(plugin, () -> {
                if (slash.isValid()) slash.remove();
                tracker.remove(slash);
            }, 10L);

            Location bloomLoc = player.getLocation().clone().add(horiz.x * 2.55, 0.05, horiz.z * 2.55);
            bloomLoc.setYaw(dirYaw);
            bloomLoc.setPitch(0f);
            ItemDisplay bloom = spawnVfxDisplay(world, bloomLoc, CMD_SR_BLOOM,
                    new Transformation(new Vector3f(), new Quaternionf(), new Vector3f(0.55f, 1.0f, 0.55f), new Quaternionf()),
                    tracker);
            Bukkit.getScheduler().runTaskLater(plugin, () -> {
                if (!bloom.isValid()) return;
                bloom.setInterpolationDelay(0);
                bloom.setInterpolationDuration(8);
                bloom.setTransformation(new Transformation(
                        new Vector3f(),
                        new Quaternionf().rotateY((float) Math.toRadians(28.0)),
                        new Vector3f(2.15f, 1.0f, 2.15f),
                        new Quaternionf()));
            }, 1L);
            Bukkit.getScheduler().runTaskLater(plugin, () -> {
                if (bloom.isValid()) bloom.remove();
                tracker.remove(bloom);
            }, 10L);

            if (mode == CombatEngine.VfxMode.SERENE) {
                Particle.DustOptions moteGold = new Particle.DustOptions(Color.fromRGB(0xFDE68A), 0.22f);
                Particle.DustOptions moteCyan = new Particle.DustOptions(Color.fromRGB(0xBAE6FD), 0.22f);
                double baseYaw = Math.atan2(horiz.x, horiz.z);
                for (int i = 0; i < 10; i++) {
                    double ang = baseYaw + Math.toRadians(-82.0 + i * (164.0 / 9.0));
                    double r = 2.60 + (i % 2) * 0.30;
                    double px = player.getX() + Math.sin(ang) * r;
                    double pz = player.getZ() + Math.cos(ang) * r;
                    double py = player.getY() + 1.08 + Math.sin(i * 0.7) * 0.18;
                    world.spawnParticle(Particle.DUST, px, py, pz, 1, 0.03, 0.03, 0.03, (i % 2 == 0) ? moteGold : moteCyan);
                }
            }
            return;
        }

        // Multi-layered impact audio (deep swing + wind burst + crystalline blade ring)
        world.playSound(player.getLocation(), Sound.ENTITY_PLAYER_ATTACK_SWEEP, 0.9f, 0.78f);
        world.playSound(player.getLocation(), Sound.ENTITY_BREEZE_WIND_BURST, 0.65f, 1.25f);
        world.playSound(player.getLocation(), Sound.BLOCK_AMETHYST_BLOCK_CHIME, 0.85f, 1.55f);

        if (mode == CombatEngine.VfxMode.OFF) return;

        // Spawn centered forward through target chests so the 225-deg crescent cuts across both dummies
        Location slashLoc = player.getLocation().clone()
                .add(horiz.x * 2.35, 1.08, horiz.z * 2.35);
        slashLoc.setYaw(dirYaw);
        slashLoc.setPitch(0f);

        Quaternionf startRot = new Quaternionf()
                .rotateY((float) Math.toRadians(-38.0))
                .rotateZ((float) Math.toRadians(-16.0))
                .rotateX((float) Math.toRadians(-14.0));
        Quaternionf endRot = new Quaternionf()
                .rotateY((float) Math.toRadians(42.0))
                .rotateZ((float) Math.toRadians(-16.0))
                .rotateX((float) Math.toRadians(-14.0));

        ItemDisplay slash = spawnVfxDisplay(world, slashLoc, CMD_GS_SLASH_BASE,
                new Transformation(new Vector3f(0f, 0f, 0f), startRot, new Vector3f(1.20f, 1.20f, 1.20f), new Quaternionf()),
                tracker);

        // Smooth 10-tick physical sweep interpolation
        Bukkit.getScheduler().runTaskLater(plugin, () -> {
            if (!slash.isValid()) return;
            slash.setInterpolationDelay(0);
            slash.setInterpolationDuration(10);
            slash.setTransformation(new Transformation(
                    new Vector3f(0f, 0.04f, 0.14f), endRot, new Vector3f(1.50f, 1.38f, 1.50f), new Quaternionf()));
        }, 1L);

        // Deterministic 6-frame ignition -> tear -> dissolve progression
        for (int step = 1; step <= 5; step++) {
            final int frameCmd = CMD_GS_SLASH_BASE + step;
            Bukkit.getScheduler().runTaskLater(plugin, () -> {
                if (slash.isValid()) {
                    slash.setItemStack(vfxItem(frameCmd));
                }
            }, step * 2L);
        }
        Bukkit.getScheduler().runTaskLater(plugin, () -> {
            if (slash.isValid()) slash.remove();
            tracker.remove(slash);
        }, 14L);

        // "震荡重锋" 3D ground shockwave crown sitting flush above arena floor
        Location shockLoc = player.getLocation().clone().add(horiz.x * 2.55, 0.04, horiz.z * 2.55);
        shockLoc.setYaw(dirYaw);
        shockLoc.setPitch(0f);
        ItemDisplay shock = spawnVfxDisplay(world, shockLoc, CMD_GS_SHOCK_BASE,
                new Transformation(new Vector3f(0f, 0f, 0f), new Quaternionf(), new Vector3f(0.85f, 0.78f, 0.85f), new Quaternionf()),
                tracker);

        Bukkit.getScheduler().runTaskLater(plugin, () -> {
            if (!shock.isValid()) return;
            shock.setInterpolationDelay(0);
            shock.setInterpolationDuration(8);
            shock.setTransformation(new Transformation(
                    new Vector3f(0f, 0f, 0f),
                    new Quaternionf().rotateY((float) Math.toRadians(22.0)),
                    new Vector3f(1.85f, 1.35f, 1.85f),
                    new Quaternionf()));
        }, 1L);
        for (int f = 1; f <= 2; f++) {
            final int cmd = CMD_GS_SHOCK_BASE + f;
            Bukkit.getScheduler().runTaskLater(plugin, () -> {
                if (shock.isValid()) shock.setItemStack(vfxItem(cmd));
            }, f * 4L);
        }
        Bukkit.getScheduler().runTaskLater(plugin, () -> {
            if (shock.isValid()) shock.remove();
            tracker.remove(shock);
        }, 14L);

        // Far-field tangent sparks strictly outside r=2.3m (zero near-camera dust blocks)
        if (mode == CombatEngine.VfxMode.FULL) {
            Particle.DustOptions gold = new Particle.DustOptions(Color.fromRGB(0xFCD34D), 0.38f);
            Particle.DustOptions cyan = new Particle.DustOptions(Color.fromRGB(0x38BDF8), 0.36f);
            double baseYaw = Math.atan2(horiz.x, horiz.z);
            for (int i = 0; i < 14; i++) {
                double ang = baseYaw + Math.toRadians(-95.0 + i * (190.0 / 13.0));
                double r = 2.65 + (i % 2) * 0.35;
                double px = player.getX() + Math.sin(ang) * r;
                double pz = player.getZ() + Math.cos(ang) * r;
                double py = player.getY() + 1.05 + Math.sin(i * 0.7) * 0.22;
                world.spawnParticle(Particle.DUST, px, py, pz, 1, 0.04, 0.04, 0.04, (i % 2 == 0) ? gold : cyan);
                if (i % 3 == 0) {
                    world.spawnParticle(Particle.ELECTRIC_SPARK, px, py, pz, 1, 0.03, 0.03, 0.03, 0.02);
                }
            }
        }
    }

    /**
     * Spear "疾风突刺": 3D crossed-fin supersonic lance + 3 tapered Mach wind rings
     * surging forward beyond 2.1m without blocking player camera vision.
     */
    public void playSpearThrust(Player player, Location eyeOrigin, Vector dir,
            CombatEngine.VfxMode mode, List<Entity> tracker) {
        World world = player.getWorld();
        if (isSereneStyle(mode)) {
            world.playSound(player.getLocation(), Sound.ITEM_TRIDENT_RIPTIDE_2, 0.72f, 1.48f);
            world.playSound(player.getLocation(), Sound.BLOCK_AMETHYST_BLOCK_CHIME, 0.65f, 1.78f);

            Vector rightTmp = dir.clone().crossProduct(new Vector(0, 1, 0));
            if (rightTmp.lengthSquared() < 1e-4) rightTmp = new Vector(1, 0, 0);
            final Vector camRight = rightTmp.normalize();
            final Vector camUp = camRight.clone().crossProduct(dir).normalize();

            Location convergePt = eyeOrigin.clone().add(dir.clone().multiply(10.0));
            Location ribLoc = eyeOrigin.clone()
                    .add(dir.clone().multiply(2.45))
                    .add(camRight.clone().multiply(0.32))
                    .add(camUp.clone().multiply(-0.20));
            Vector aimDir = convergePt.toVector().subtract(ribLoc.toVector()).normalize();
            ribLoc.setYaw(yawFromDir(aimDir.getX(), aimDir.getZ()));
            ribLoc.setPitch((float) -Math.toDegrees(Math.asin(Math.max(-0.98, Math.min(0.98, aimDir.getY())))));

            ItemDisplay ribbon = spawnVfxDisplay(world, ribLoc, CMD_SR_RIBBON,
                    new Transformation(new Vector3f(), new Quaternionf(), new Vector3f(0.78f, 0.78f, 0.95f), new Quaternionf()),
                    tracker);
            ribbon.setTeleportDuration(1);

            Bukkit.getScheduler().runTaskLater(plugin, () -> {
                if (!ribbon.isValid()) return;
                ribbon.setInterpolationDelay(0);
                ribbon.setInterpolationDuration(9);
                ribbon.setTransformation(new Transformation(
                        new Vector3f(),
                        new Quaternionf().rotateZ((float) Math.toRadians(120.0)),
                        new Vector3f(1.05f, 1.05f, 1.38f),
                        new Quaternionf()));
            }, 1L);

            final int[] lanceTick = {0};
            Bukkit.getScheduler().runTaskTimer(plugin, task -> {
                lanceTick[0]++;
                if (!ribbon.isValid() || !player.isOnline() || lanceTick[0] > 10) {
                    task.cancel();
                    return;
                }
                Location follow = player.getEyeLocation().clone()
                        .add(dir.clone().multiply(2.55 + lanceTick[0] * 0.26))
                        .add(camRight.clone().multiply(0.24))
                        .add(camUp.clone().multiply(-0.18));
                Vector dynAim = player.getEyeLocation().clone().add(dir.clone().multiply(11.0))
                        .toVector().subtract(follow.toVector()).normalize();
                follow.setYaw(yawFromDir(dynAim.getX(), dynAim.getZ()));
                follow.setPitch((float) -Math.toDegrees(Math.asin(Math.max(-0.98, Math.min(0.98, dynAim.getY())))));
                ribbon.teleport(follow);
            }, 1L, 1L);

            Bukkit.getScheduler().runTaskLater(plugin, () -> {
                if (ribbon.isValid()) ribbon.remove();
                tracker.remove(ribbon);
            }, 12L);

            if (mode == CombatEngine.VfxMode.SERENE) {
                Particle.DustOptions slipCyan = new Particle.DustOptions(Color.fromRGB(0xBAE6FD), 0.20f);
                Particle.DustOptions slipGold = new Particle.DustOptions(Color.fromRGB(0xFDE68A), 0.20f);
                for (int step = 0; step < 6; step++) {
                    double ang = step * 1.25;
                    double rad = 0.78 + (step % 2) * 0.16;
                    Location pt = eyeOrigin.clone()
                            .add(dir.clone().multiply(2.5 + step * 0.50))
                            .add(camRight.clone().multiply(Math.cos(ang) * rad))
                            .add(camUp.clone().multiply(Math.sin(ang) * rad));
                    world.spawnParticle(Particle.DUST, pt, 1, 0.02, 0.02, 0.02, (step % 2 == 0) ? slipCyan : slipGold);
                }
            }
            return;
        }

        world.playSound(player.getLocation(), Sound.ITEM_TRIDENT_RIPTIDE_2, 0.9f, 1.35f);
        world.playSound(player.getLocation(), Sound.ENTITY_BREEZE_WIND_BURST, 0.7f, 1.55f);

        if (mode == CombatEngine.VfxMode.OFF) return;

        Vector rightTmp = dir.clone().crossProduct(new Vector(0, 1, 0));
        if (rightTmp.lengthSquared() < 1e-4) rightTmp = new Vector(1, 0, 0);
        final Vector camRight = rightTmp.normalize();
        final Vector camUp = camRight.clone().crossProduct(dir).normalize();

        // Off-axis lance origin down-right from eye converging smoothly onto crosshair target
        Location convergePt = eyeOrigin.clone().add(dir.clone().multiply(10.0));
        Location lanceLoc = eyeOrigin.clone()
                .add(dir.clone().multiply(2.55))
                .add(camRight.clone().multiply(0.34))
                .add(camUp.clone().multiply(-0.22));
        Vector aimDir = convergePt.toVector().subtract(lanceLoc.toVector()).normalize();
        float aimYaw = yawFromDir(aimDir.getX(), aimDir.getZ());
        float aimPitch = (float) -Math.toDegrees(Math.asin(Math.max(-0.98, Math.min(0.98, aimDir.getY()))));
        lanceLoc.setYaw(aimYaw);
        lanceLoc.setPitch(aimPitch);

        ItemDisplay lance = spawnVfxDisplay(world, lanceLoc, CMD_SP_LANCE_BASE,
                new Transformation(new Vector3f(0f, 0f, 0f), new Quaternionf(), new Vector3f(0.88f, 0.88f, 1.05f), new Quaternionf()),
                tracker);
        lance.setTeleportDuration(1);

        // Spiral forward surge while riding smoothly ahead of player's dash velocity
        Bukkit.getScheduler().runTaskLater(plugin, () -> {
            if (!lance.isValid()) return;
            lance.setInterpolationDelay(0);
            lance.setInterpolationDuration(9);
            lance.setTransformation(new Transformation(
                    new Vector3f(0f, 0f, 0f),
                    new Quaternionf().rotateZ((float) Math.toRadians(150.0)),
                    new Vector3f(1.10f, 1.10f, 1.48f),
                    new Quaternionf()));
        }, 1L);

        final int[] lanceTick = {0};
        Bukkit.getScheduler().runTaskTimer(plugin, task -> {
            lanceTick[0]++;
            if (!lance.isValid() || !player.isOnline() || lanceTick[0] > 11) {
                task.cancel();
                return;
            }
            Location follow = player.getEyeLocation().clone()
                    .add(dir.clone().multiply(2.6 + lanceTick[0] * 0.26))
                    .add(camRight.clone().multiply(0.24))
                    .add(camUp.clone().multiply(-0.18));
            Vector dynAim = player.getEyeLocation().clone().add(dir.clone().multiply(12.0))
                    .toVector().subtract(follow.toVector()).normalize();
            follow.setYaw(yawFromDir(dynAim.getX(), dynAim.getZ()));
            follow.setPitch((float) -Math.toDegrees(Math.asin(Math.max(-0.98, Math.min(0.98, dynAim.getY())))));
            lance.teleport(follow);
        }, 1L, 1L);

        for (int f = 1; f <= 4; f++) {
            final int frameCmd = CMD_SP_LANCE_BASE + f;
            Bukkit.getScheduler().runTaskLater(plugin, () -> {
                if (lance.isValid()) {
                    lance.setItemStack(vfxItem(frameCmd));
                }
            }, f * 2L);
        }
        Bukkit.getScheduler().runTaskLater(plugin, () -> {
            if (lance.isValid()) lance.remove();
            tracker.remove(lance);
        }, 13L);

        // Clean lateral slipstream sparks strictly outside r=0.72m of sightline (zero white particle blobs)
        if (mode == CombatEngine.VfxMode.FULL) {
            Particle.DustOptions slipCyan = new Particle.DustOptions(Color.fromRGB(0x38BDF8), 0.30f);
            Particle.DustOptions slipWhite = new Particle.DustOptions(Color.fromRGB(0xE0F2FE), 0.28f);
            for (int step = 0; step < 8; step++) {
                double ang = step * 1.15;
                double rad = 0.78 + (step % 2) * 0.18;
                Location pt = eyeOrigin.clone()
                        .add(dir.clone().multiply(2.5 + step * 0.45))
                        .add(camRight.clone().multiply(Math.cos(ang) * rad))
                        .add(camUp.clone().multiply(Math.sin(ang) * rad));
                world.spawnParticle(Particle.DUST, pt, 1, 0.02, 0.02, 0.02, (step % 2 == 0) ? slipCyan : slipWhite);
                world.spawnParticle(Particle.ELECTRIC_SPARK, pt, 1, 0.02, 0.02, 0.02, 0.02);
            }
        }
    }

    /**
     * Arcane Staff "星环爆裂": Phase 1 renders a 3D animated .mcmeta vertical flowing rune pillar;
     * Phase 2 implodes then triggers Phase 3 3D starburst nova + "星轨回响" orbiting amethyst shard.
     */
    public void playStaffStarBurst(Player player, Location targetCenter, CombatEngine.VfxMode mode,
            List<Entity> tracker, DetonationHandler onDetonate) {
        World world = targetCenter.getWorld();
        world.playSound(player.getLocation(), Sound.BLOCK_BEACON_ACTIVATE, 0.7f, 1.55f);
        world.playSound(targetCenter, Sound.BLOCK_AMETHYST_BLOCK_CHIME, 1.0f, 1.25f);

        if (mode == CombatEngine.VfxMode.OFF) {
            Bukkit.getScheduler().runTaskLater(plugin, () -> {
                if (player.isOnline()) onDetonate.detonate(null);
            }, 10L);
            return;
        }

        if (isSereneStyle(mode)) {
            ItemDisplay seal = spawnVfxDisplay(world, targetCenter.clone().add(0, 0.03, 0), CMD_SR_SEAL,
                    new Transformation(new Vector3f(), new Quaternionf(), new Vector3f(0.85f, 1.0f, 0.85f), new Quaternionf()),
                    tracker);
            ItemDisplay halo = (mode == CombatEngine.VfxMode.SERENE)
                    ? spawnVfxDisplay(world, targetCenter.clone().add(0, 0.05, 0), CMD_SR_HALO,
                            new Transformation(new Vector3f(), new Quaternionf(), new Vector3f(0.65f, 1.0f, 0.65f), new Quaternionf()),
                            tracker)
                    : null;

            Bukkit.getScheduler().runTaskLater(plugin, () -> {
                if (seal.isValid()) {
                    seal.setInterpolationDelay(0);
                    seal.setInterpolationDuration(9);
                    seal.setTransformation(new Transformation(
                            new Vector3f(),
                            new Quaternionf().rotateY((float) Math.toRadians(48.0)),
                            new Vector3f(1.50f, 1.0f, 1.50f),
                            new Quaternionf()));
                }
                if (halo != null && halo.isValid()) {
                    halo.setInterpolationDelay(0);
                    halo.setInterpolationDuration(9);
                    halo.setTransformation(new Transformation(
                            new Vector3f(),
                            new Quaternionf().rotateY((float) Math.toRadians(-68.0)),
                            new Vector3f(1.25f, 1.0f, 1.25f),
                            new Quaternionf()));
                }
            }, 1L);

            if (mode == CombatEngine.VfxMode.SERENE) {
                Particle.DustOptions moteCyan = new Particle.DustOptions(Color.fromRGB(0xBAE6FD), 0.20f);
                Particle.DustOptions moteGold = new Particle.DustOptions(Color.fromRGB(0xFDE68A), 0.20f);
                for (long delay : new long[]{3L, 6L}) {
                    final boolean second = (delay == 6L);
                    Bukkit.getScheduler().runTaskLater(plugin, () -> {
                        if (!seal.isValid()) return;
                        for (int k = 0; k < 2; k++) {
                            double ang = (second ? 1.57 : 0.0) + k * Math.PI;
                            Location pt = targetCenter.clone().add(Math.cos(ang) * 1.6, second ? 0.85 : 0.42, Math.sin(ang) * 1.6);
                            world.spawnParticle(Particle.DUST, pt, 1, 0.02, 0.02, 0.02, (k == 0) ? moteCyan : moteGold);
                        }
                    }, delay);
                }
            }

            Bukkit.getScheduler().runTaskLater(plugin, () -> {
                if (seal.isValid()) seal.remove();
                tracker.remove(seal);
                if (halo != null) {
                    if (halo.isValid()) halo.remove();
                    tracker.remove(halo);
                }
                if (!player.isOnline()) return;

                world.playSound(targetCenter, Sound.BLOCK_AMETHYST_CLUSTER_BREAK, 0.75f, 1.55f);
                world.playSound(targetCenter, Sound.BLOCK_AMETHYST_BLOCK_RESONATE, 0.80f, 1.65f);

                playSereneHollowBloom(targetCenter, tracker);
                playSerenePinpointHit(targetCenter.clone().add(0, 0.75, 0), tracker);

                LivingEntity primary = onDetonate.detonate(null);
                if (primary != null && primary.isValid()) {
                    spawnEchoShardFollowup(player, primary, mode, tracker, onDetonate);
                }
            }, 10L);
            return;
        }

        // Phase 1: 3D octagonal flowing rune cylinder (.mcmeta animated, raised flush above ground)
        Location pillarLoc = targetCenter.clone().add(0, 0.03, 0);
        ItemDisplay pillar = spawnVfxDisplay(world, pillarLoc, CMD_ST_PILLAR,
                new Transformation(new Vector3f(0f, 0f, 0f), new Quaternionf(), new Vector3f(1.15f, 1.15f, 1.15f), new Quaternionf()),
                tracker);

        Bukkit.getScheduler().runTaskLater(plugin, () -> {
            if (!pillar.isValid()) return;
            pillar.setInterpolationDelay(0);
            pillar.setInterpolationDuration(7);
            pillar.setTransformation(new Transformation(
                    new Vector3f(0f, 0f, 0f),
                    new Quaternionf().rotateY((float) Math.toRadians(90.0)),
                    new Vector3f(1.32f, 1.50f, 1.32f),
                    new Quaternionf()));
        }, 1L);

        // Phase 2 (tick 8): Dramatic 2-tick implosion contraction
        Bukkit.getScheduler().runTaskLater(plugin, () -> {
            if (!pillar.isValid()) return;
            pillar.setInterpolationDelay(0);
            pillar.setInterpolationDuration(2);
            pillar.setTransformation(new Transformation(
                    new Vector3f(0f, 0f, 0f),
                    new Quaternionf().rotateY((float) Math.toRadians(140.0)),
                    new Vector3f(0.28f, 1.45f, 0.28f),
                    new Quaternionf()));
        }, 8L);

        // Phase 3 (tick 10): Detonation -> 3D multi-axis Starburst Nova + homing shard
        Bukkit.getScheduler().runTaskLater(plugin, () -> {
            if (pillar.isValid()) pillar.remove();
            tracker.remove(pillar);
            if (!player.isOnline()) return;

            world.playSound(targetCenter, Sound.ENTITY_FIREWORK_ROCKET_LARGE_BLAST, 0.85f, 1.35f);
            world.playSound(targetCenter, Sound.BLOCK_AMETHYST_BLOCK_RESONATE, 0.9f, 1.65f);

            Location novaLoc = targetCenter.clone().add(0, 0.55, 0);
            ItemDisplay nova = spawnVfxDisplay(world, novaLoc, CMD_ST_NOVA_BASE,
                    new Transformation(new Vector3f(0f, 0f, 0f), new Quaternionf(), new Vector3f(0.65f, 0.65f, 0.65f), new Quaternionf()),
                    tracker);

            Bukkit.getScheduler().runTaskLater(plugin, () -> {
                if (!nova.isValid()) return;
                nova.setInterpolationDelay(0);
                nova.setInterpolationDuration(8);
                nova.setTransformation(new Transformation(
                        new Vector3f(0f, 0.1f, 0f),
                        new Quaternionf().rotateY((float) Math.toRadians(55.0)),
                        new Vector3f(1.68f, 1.55f, 1.68f),
                        new Quaternionf()));
            }, 1L);

            for (int f = 1; f <= 3; f++) {
                final int frameCmd = CMD_ST_NOVA_BASE + f;
                Bukkit.getScheduler().runTaskLater(plugin, () -> {
                    if (nova.isValid()) nova.setItemStack(vfxItem(frameCmd));
                }, f * 2L);
            }
            Bukkit.getScheduler().runTaskLater(plugin, () -> {
                if (nova.isValid()) nova.remove();
                tracker.remove(nova);
            }, 12L);

            if (mode == CombatEngine.VfxMode.FULL) {
                world.spawnParticle(Particle.END_ROD, novaLoc, 10, 0.65, 0.55, 0.65, 0.06);
                world.spawnParticle(Particle.WITCH, novaLoc, 8, 0.65, 0.45, 0.65, 0.05);
            }

            LivingEntity primary = onDetonate.detonate(null);
            if (primary != null && primary.isValid()) {
                spawnEchoShardFollowup(player, primary, mode, tracker, onDetonate);
            }
        }, 10L);
    }

    private void spawnEchoShardFollowup(Player player, LivingEntity target, CombatEngine.VfxMode mode,
            List<Entity> tracker, DetonationHandler onEchoStrike) {
        World world = target.getWorld();
        Vector fwd = player.getEyeLocation().getDirection().setY(0);
        if (fwd.lengthSquared() < 1e-4) fwd = new Vector(0, 0, -1);
        fwd.normalize();
        Vector right = new Vector(-fwd.getZ(), 0, fwd.getX());
        Location startLoc = player.getEyeLocation().clone().add(right.multiply(0.42)).add(0, 0.35, 0);
        Location destLoc = target.getLocation().add(0, 1.15, 0);

        Vector flightDir = destLoc.toVector().subtract(startLoc.toVector());
        if (flightDir.lengthSquared() < 1e-4) flightDir = fwd;
        flightDir.normalize();
        float fYaw = yawFromDir(flightDir.getX(), flightDir.getZ());
        float fPitch = (float) -Math.toDegrees(Math.asin(Math.max(-0.98, Math.min(0.98, flightDir.getY()))));
        startLoc.setYaw(fYaw);
        startLoc.setPitch(fPitch);

        boolean serene = isSereneStyle(mode);
        int shardCmd = serene ? CMD_SR_DART : CMD_ST_CRYSTAL;
        Vector3f shardScale = serene ? new Vector3f(0.48f, 0.48f, 1.05f) : new Vector3f(0.65f, 0.65f, 0.65f);
        ItemDisplay crystal = spawnVfxDisplay(world, startLoc, shardCmd,
                new Transformation(new Vector3f(0f, 0f, 0f), new Quaternionf(), shardScale, new Quaternionf()),
                tracker);
        crystal.setTeleportDuration(5);

        Bukkit.getScheduler().runTaskLater(plugin, () -> {
            if (crystal.isValid() && target.isValid()) {
                Location hitLoc = target.getLocation().add(0, 1.15, 0);
                hitLoc.setYaw(fYaw);
                hitLoc.setPitch(fPitch);
                crystal.teleport(hitLoc);
                if (serene) {
                    playSerenePinpointHit(hitLoc, tracker);
                }
                onEchoStrike.detonate(target);
            }
            Bukkit.getScheduler().runTaskLater(plugin, () -> {
                if (crystal.isValid()) crystal.remove();
                tracker.remove(crystal);
            }, 6L);
        }, 5L);
    }

    /** Crossbow 3D muzzle reticle flare + sleek 3D .mcmeta pulsing plasma darts ahead of eye. */
    public void playCrossbowMuzzleAndBolt(Player player, Arrow arrow, boolean burst, boolean withMuzzle,
            CombatEngine.VfxMode mode, List<Entity> tracker) {
        if (mode == CombatEngine.VfxMode.OFF) return;

        World world = player.getWorld();
        Vector dir = arrow.getVelocity().clone();
        if (dir.lengthSquared() < 1e-4) dir = player.getLocation().getDirection();
        dir.normalize();
        float yaw = yawFromDir(dir.getX(), dir.getZ());
        float pitch = (float) -Math.toDegrees(Math.asin(Math.max(-0.98, Math.min(0.98, dir.getY()))));

        boolean serene = isSereneStyle(mode);
        if (withMuzzle) {
            Location muzzleLoc = player.getEyeLocation().clone().add(dir.clone().multiply(1.45)).add(0, -0.08, 0);
            muzzleLoc.setYaw(yaw);
            muzzleLoc.setPitch(pitch);
            if (serene) {
                Quaternionf qM0 = new Quaternionf().rotateX((float) Math.toRadians(90.0));
                Quaternionf qM1 = new Quaternionf()
                        .rotateX((float) Math.toRadians(90.0))
                        .rotateY((float) Math.toRadians(35.0));
                ItemDisplay muzzle = spawnVfxDisplay(world, muzzleLoc, CMD_SR_BLOOM,
                        new Transformation(new Vector3f(), qM0, new Vector3f(0.14f, 0.14f, 0.14f), new Quaternionf()),
                        tracker);
                Bukkit.getScheduler().runTaskLater(plugin, () -> {
                    if (!muzzle.isValid()) return;
                    muzzle.setInterpolationDelay(0);
                    muzzle.setInterpolationDuration(3);
                    muzzle.setTransformation(new Transformation(
                            new Vector3f(0f, 0f, 0.08f), qM1, new Vector3f(0.34f, 0.34f, 0.34f), new Quaternionf()));
                }, 1L);
                Bukkit.getScheduler().runTaskLater(plugin, () -> {
                    if (muzzle.isValid()) muzzle.remove();
                    tracker.remove(muzzle);
                }, 5L);
            } else {
                ItemDisplay muzzle = spawnVfxDisplay(world, muzzleLoc, CMD_CB_MUZZLE,
                        new Transformation(new Vector3f(0f, 0f, 0f), new Quaternionf(), new Vector3f(0.28f, 0.28f, 0.28f), new Quaternionf()),
                        tracker);
                Bukkit.getScheduler().runTaskLater(plugin, () -> {
                    if (!muzzle.isValid()) return;
                    muzzle.setInterpolationDelay(0);
                    muzzle.setInterpolationDuration(3);
                    muzzle.setTransformation(new Transformation(
                            new Vector3f(0f, 0f, 0.10f),
                            new Quaternionf().rotateZ((float) Math.toRadians(45.0)),
                            new Vector3f(0.72f, 0.72f, 0.72f),
                            new Quaternionf()));
                }, 1L);
                Bukkit.getScheduler().runTaskLater(plugin, () -> {
                    if (muzzle.isValid()) muzzle.remove();
                    tracker.remove(muzzle);
                }, 5L);
            }
        }

        // Spawn 1.45m ahead of arrow origin so 3D bolt never blocks near-eye viewport
        Location boltLoc = arrow.getLocation().clone().add(dir.clone().multiply(1.45));
        boltLoc.setYaw(yaw);
        boltLoc.setPitch(pitch);
        float scX = serene ? (burst ? 0.46f : 0.40f) : (burst ? 0.44f : 0.38f);
        float scZ = serene ? (burst ? 1.40f : 1.22f) : (burst ? 1.55f : 1.38f);
        ItemDisplay boltVfx = spawnVfxDisplay(world, boltLoc, serene ? CMD_SR_DART : CMD_CB_BOLT,
                new Transformation(new Vector3f(0f, 0f, 0f), new Quaternionf(), new Vector3f(scX, scX, scZ), new Quaternionf()),
                tracker);
        boltVfx.setTeleportDuration(1);

        Particle.DustOptions trailEmerald = new Particle.DustOptions(Color.fromRGB(0x5EEAD4), 0.28f);
        Particle.DustOptions trailGold = new Particle.DustOptions(Color.fromRGB(0xFDE68A), 0.20f);
        final int[] stepTick = {0};
        Bukkit.getScheduler().runTaskTimer(plugin, task -> {
            stepTick[0]++;
            if (!arrow.isValid() || arrow.isInBlock() || arrow.getTicksLived() > 30) {
                if (boltVfx.isValid()) boltVfx.remove();
                tracker.remove(boltVfx);
                task.cancel();
                return;
            }
            if (boltVfx.isValid()) {
                Vector v = arrow.getVelocity();
                Location next = arrow.getLocation().clone();
                if (v.lengthSquared() > 1e-4) {
                    Vector vn = v.clone().normalize();
                    next.setYaw(yawFromDir(vn.getX(), vn.getZ()));
                    next.setPitch((float) -Math.toDegrees(Math.asin(Math.max(-0.98, Math.min(0.98, vn.getY())))));
                }
                boltVfx.teleport(next);
                if (mode == CombatEngine.VfxMode.FULL) {
                    world.spawnParticle(Particle.DUST, next, 1, 0.02, 0.02, 0.02, trailEmerald);
                    if ((stepTick[0] & 1) == 0) {
                        world.spawnParticle(Particle.ELECTRIC_SPARK, next, 1, 0.02, 0.02, 0.02, 0.01);
                    }
                } else if (mode == CombatEngine.VfxMode.SERENE && (stepTick[0] & 1) == 0) {
                    world.spawnParticle(Particle.DUST, next, 1, 0.01, 0.01, 0.01, trailGold);
                }
            }
        }, 1L, 1L);
    }

    /** Spawns a crisp 5-tick 3D crossed-star impact spark on target hit confirmation. */
    public void playHitSpark(Location hitCenter, boolean heavy, CombatEngine.VfxMode mode, List<Entity> tracker) {
        if (mode == CombatEngine.VfxMode.OFF) return;
        World world = hitCenter.getWorld();
        boolean serene = isSereneStyle(mode);
        float zRoll = (float) (ThreadLocalRandom.current().nextDouble(-35.0, 35.0));
        Quaternionf rot = new Quaternionf().rotateZ((float) Math.toRadians(zRoll));
        float s0 = serene ? (heavy ? 0.45f : 0.30f) : (heavy ? 0.58f : 0.38f);
        float s1 = serene ? (heavy ? 1.05f : 0.75f) : (heavy ? 1.32f : 0.92f);
        ItemDisplay spark = spawnVfxDisplay(world, hitCenter, serene ? CMD_SR_HIT : CMD_FX_HIT,
                new Transformation(new Vector3f(0f, 0f, 0f), rot, new Vector3f(s0, s0, s0), new Quaternionf()),
                tracker);

        Bukkit.getScheduler().runTaskLater(plugin, () -> {
            if (!spark.isValid()) return;
            spark.setInterpolationDelay(0);
            spark.setInterpolationDuration(4);
            spark.setTransformation(new Transformation(
                    new Vector3f(0f, 0f, 0f),
                    new Quaternionf(rot).rotateY((float) Math.toRadians(serene ? 25.0 : 35.0)),
                    new Vector3f(s1, s1, s1),
                    new Quaternionf()));
        }, 1L);

        if (mode == CombatEngine.VfxMode.FULL) {
            world.spawnParticle(Particle.ELECTRIC_SPARK, hitCenter, heavy ? 6 : 3, 0.16, 0.16, 0.16, 0.08);
        } else if (mode == CombatEngine.VfxMode.SERENE && heavy) {
            world.spawnParticle(Particle.ELECTRIC_SPARK, hitCenter, 2, 0.10, 0.10, 0.10, 0.04);
        }
        Bukkit.getScheduler().runTaskLater(plugin, () -> {
            if (spark.isValid()) spark.remove();
            tracker.remove(spark);
        }, serene ? 6L : 5L);
    }

    /** Spawns a 3D curved golden-emerald hexagonal Aegis parry barrier ahead of the defending player. */
    public void playParryAegis(Player player, boolean perfect, CombatEngine.VfxMode mode, List<Entity> tracker) {
        Location fxLoc = player.getLocation().add(0, 1.1, 0);
        World world = player.getWorld();
        if (isSereneStyle(mode)) {
            world.playSound(fxLoc, Sound.ITEM_SHIELD_BLOCK, 0.80f, perfect ? 1.45f : 1.05f);
            world.playSound(fxLoc, Sound.BLOCK_AMETHYST_BLOCK_CHIME, 0.85f, perfect ? 1.72f : 1.35f);

            Vector horiz = player.getLocation().getDirection().setY(0);
            if (horiz.lengthSquared() < 1e-4) horiz = new Vector(0, 0, -1);
            horiz.normalize();
            float dirYaw = yawFromDir(horiz.getX(), horiz.getZ());

            Location aegisLoc = player.getEyeLocation().clone()
                    .add(horiz.clone().multiply(1.45))
                    .add(0, -0.22, 0);
            aegisLoc.setYaw(dirYaw);
            aegisLoc.setPitch(0f);

            float s0 = perfect ? 0.65f : 0.55f;
            float s1 = perfect ? 1.18f : 0.96f;
            ItemDisplay aegis = spawnVfxDisplay(world, aegisLoc, CMD_SR_AEGIS,
                    new Transformation(new Vector3f(), new Quaternionf(), new Vector3f(s0, s0, s0), new Quaternionf()),
                    tracker);
            Bukkit.getScheduler().runTaskLater(plugin, () -> {
                if (!aegis.isValid()) return;
                aegis.setInterpolationDelay(0);
                aegis.setInterpolationDuration(8);
                aegis.setTransformation(new Transformation(
                        new Vector3f(0f, 0.02f, 0.10f),
                        new Quaternionf().rotateZ((float) Math.toRadians(perfect ? 4.0 : 0.0)),
                        new Vector3f(s1, s1, s1),
                        new Quaternionf()));
            }, 1L);

            if (mode == CombatEngine.VfxMode.SERENE) {
                world.spawnParticle(Particle.ELECTRIC_SPARK, aegisLoc.clone().add(0, 0.55, 0), 4, 0.45, 0.12, 0.45, 0.02);
            }
            Bukkit.getScheduler().runTaskLater(plugin, () -> {
                if (aegis.isValid()) aegis.remove();
                tracker.remove(aegis);
            }, perfect ? 16L : 12L);
            return;
        }
        world.playSound(fxLoc, Sound.ITEM_SHIELD_BLOCK, 1.0f, perfect ? 1.38f : 0.96f);
        if (perfect) {
            world.playSound(fxLoc, Sound.BLOCK_ANVIL_PLACE, 0.35f, 1.80f);
            world.playSound(fxLoc, Sound.BLOCK_AMETHYST_BLOCK_CHIME, 0.9f, 1.60f);
        }

        if (mode == CombatEngine.VfxMode.OFF) return;

        Vector horiz = player.getLocation().getDirection().setY(0);
        if (horiz.lengthSquared() < 1e-4) horiz = new Vector(0, 0, -1);
        horiz.normalize();
        float dirYaw = yawFromDir(horiz.getX(), horiz.getZ());

        Location aegisLoc = player.getEyeLocation().clone()
                .add(horiz.clone().multiply(1.35))
                .add(0, -0.25, 0);
        aegisLoc.setYaw(dirYaw);
        aegisLoc.setPitch(0f);

        float s0 = perfect ? 0.55f : 0.50f;
        float s1 = perfect ? 1.25f : 0.95f;
        ItemDisplay aegis = spawnVfxDisplay(world, aegisLoc, CMD_FX_AEGIS,
                new Transformation(new Vector3f(0f, 0f, 0f), new Quaternionf(), new Vector3f(s0, s0, s0), new Quaternionf()),
                tracker);

        Bukkit.getScheduler().runTaskLater(plugin, () -> {
            if (!aegis.isValid()) return;
            aegis.setInterpolationDelay(0);
            aegis.setInterpolationDuration(8);
            aegis.setTransformation(new Transformation(
                    new Vector3f(0f, 0.04f, 0.14f),
                    new Quaternionf().rotateZ((float) Math.toRadians(perfect ? 8.0 : 3.0)),
                    new Vector3f(s1, s1 * 1.04f, s1),
                    new Quaternionf()));
        }, 1L);

        if (mode == CombatEngine.VfxMode.FULL) {
            world.spawnParticle(Particle.ELECTRIC_SPARK, aegisLoc, perfect ? 12 : 6, 0.55, 0.45, 0.55, 0.04);
        }
        Bukkit.getScheduler().runTaskLater(plugin, () -> {
            if (aegis.isValid()) aegis.remove();
            tracker.remove(aegis);
        }, 12L);
    }

    /** Spawns snappy 7-tick LMB combo 3D slashes (GS alternating diagonals + 3rd heavy shock; SP forward glint). */
    public void playMeleeComboSlash(Player player, int comboStep, WeaponArchetype arch,
            CombatEngine.VfxMode mode, List<Entity> tracker) {
        if (mode == CombatEngine.VfxMode.OFF) return;
        World world = player.getWorld();

        boolean serene = isSereneStyle(mode);
        if (arch == WeaponArchetype.GREATSWORD) {
            Vector horiz = player.getLocation().getDirection().setY(0);
            if (horiz.lengthSquared() < 1e-4) horiz = new Vector(0, 0, -1);
            horiz.normalize();
            float dirYaw = yawFromDir(horiz.getX(), horiz.getZ());

            boolean heavy3 = comboStep >= 3;
            boolean leftToRight = (comboStep == 2);
            double rollDeg = heavy3 ? -14.0 : (leftToRight ? 24.0 : -22.0);
            double startYawDeg = leftToRight ? 36.0 : (heavy3 ? -42.0 : -34.0);
            double endYawDeg = leftToRight ? -36.0 : (heavy3 ? 42.0 : 34.0);
            float s0 = serene ? (heavy3 ? 1.10f : 0.88f) : (heavy3 ? 1.05f : 0.85f);
            float s1 = serene ? (heavy3 ? 1.36f : 1.12f) : (heavy3 ? 1.32f : 1.05f);

            Location slashLoc = player.getLocation().clone()
                    .add(horiz.clone().multiply(2.15))
                    .add(0, 1.12, 0);
            slashLoc.setYaw(dirYaw);
            slashLoc.setPitch(0f);

            Quaternionf q0 = new Quaternionf()
                    .rotateY((float) Math.toRadians(startYawDeg))
                    .rotateZ((float) Math.toRadians(rollDeg))
                    .rotateX((float) Math.toRadians(-12.0));
            Quaternionf q1 = new Quaternionf()
                    .rotateY((float) Math.toRadians(endYawDeg))
                    .rotateZ((float) Math.toRadians(rollDeg))
                    .rotateX((float) Math.toRadians(-12.0));

            ItemDisplay slash = spawnVfxDisplay(world, slashLoc,
                    serene ? CMD_SR_SLASH_BASE : CMD_GS_SLASH_BASE + 1,
                    new Transformation(new Vector3f(), q0, new Vector3f(s0, s0, s0), new Quaternionf()),
                    tracker);
            Bukkit.getScheduler().runTaskLater(plugin, () -> {
                if (!slash.isValid()) return;
                slash.setInterpolationDelay(0);
                slash.setInterpolationDuration(5);
                slash.setTransformation(new Transformation(new Vector3f(0f, 0f, 0.1f), q1, new Vector3f(s1, s1, s1), new Quaternionf()));
            }, 1L);
            Bukkit.getScheduler().runTaskLater(plugin, () -> {
                if (slash.isValid()) slash.setItemStack(vfxItem(serene ? CMD_SR_SLASH_BASE + 1 : CMD_GS_SLASH_BASE + 3));
            }, serene ? 2L : 3L);
            if (serene) {
                Bukkit.getScheduler().runTaskLater(plugin, () -> {
                    if (slash.isValid()) slash.setItemStack(vfxItem(CMD_SR_SLASH_BASE + 2));
                }, 4L);
            }
            Bukkit.getScheduler().runTaskLater(plugin, () -> {
                if (slash.isValid()) slash.remove();
                tracker.remove(slash);
            }, 7L);

            if (heavy3) {
                if (serene) {
                    world.playSound(player.getLocation(), Sound.ENTITY_PLAYER_ATTACK_CRIT, 0.80f, 1.05f);
                    world.playSound(player.getLocation(), Sound.BLOCK_AMETHYST_BLOCK_CHIME, 0.65f, 1.72f);
                    playSereneHollowBloom(player.getLocation().clone().add(horiz.clone().multiply(2.45)), tracker);
                } else {
                    world.playSound(player.getLocation(), Sound.ENTITY_PLAYER_ATTACK_CRIT, 0.9f, 0.92f);
                    world.playSound(player.getLocation(), Sound.BLOCK_ANVIL_LAND, 0.35f, 1.45f);
                    Location shockLoc = player.getLocation().clone().add(horiz.clone().multiply(2.45)).add(0, 0.04, 0);
                    shockLoc.setYaw(dirYaw);
                    ItemDisplay shock = spawnVfxDisplay(world, shockLoc, CMD_GS_SHOCK_BASE,
                            new Transformation(new Vector3f(), new Quaternionf(), new Vector3f(0.55f, 0.55f, 0.55f), new Quaternionf()),
                            tracker);
                    Bukkit.getScheduler().runTaskLater(plugin, () -> {
                        if (!shock.isValid()) return;
                        shock.setInterpolationDelay(0);
                        shock.setInterpolationDuration(6);
                        shock.setTransformation(new Transformation(new Vector3f(), new Quaternionf().rotateY((float) Math.toRadians(18.0)), new Vector3f(1.25f, 1.0f, 1.25f), new Quaternionf()));
                    }, 1L);
                    Bukkit.getScheduler().runTaskLater(plugin, () -> {
                        if (shock.isValid()) shock.remove();
                        tracker.remove(shock);
                    }, 9L);
                }
            }
        } else if (arch == WeaponArchetype.SPEAR) {
            Location eye = player.getEyeLocation();
            Vector dir = eye.getDirection().normalize();
            Vector right = dir.clone().crossProduct(new Vector(0, 1, 0));
            if (right.lengthSquared() < 1e-4) right = new Vector(1, 0, 0);
            right.normalize();
            Vector camUp = right.clone().crossProduct(dir).normalize();

            Location glintLoc = eye.clone()
                    .add(dir.clone().multiply(2.2))
                    .add(right.clone().multiply(0.25))
                    .add(camUp.clone().multiply(-0.16));
            Vector aim = eye.clone().add(dir.clone().multiply(9.0)).toVector().subtract(glintLoc.toVector()).normalize();
            glintLoc.setYaw(yawFromDir(aim.getX(), aim.getZ()));
            glintLoc.setPitch((float) -Math.toDegrees(Math.asin(Math.max(-0.98, Math.min(0.98, aim.getY())))));

            if (serene) {
                ItemDisplay glint = spawnVfxDisplay(world, glintLoc, CMD_SR_RIBBON,
                        new Transformation(new Vector3f(), new Quaternionf(), new Vector3f(0.55f, 0.55f, 0.72f), new Quaternionf()),
                        tracker);
                Bukkit.getScheduler().runTaskLater(plugin, () -> {
                    if (!glint.isValid()) return;
                    glint.setInterpolationDelay(0);
                    glint.setInterpolationDuration(5);
                    glint.setTransformation(new Transformation(
                            new Vector3f(0f, 0f, 0.65f),
                            new Quaternionf().rotateZ((float) Math.toRadians(75.0)),
                            new Vector3f(0.72f, 0.72f, 1.10f),
                            new Quaternionf()));
                }, 1L);
                Bukkit.getScheduler().runTaskLater(plugin, () -> {
                    if (glint.isValid()) glint.remove();
                    tracker.remove(glint);
                }, 6L);
            } else {
                ItemDisplay glint = spawnVfxDisplay(world, glintLoc, CMD_SP_LANCE_BASE + 1,
                        new Transformation(new Vector3f(), new Quaternionf(), new Vector3f(0.58f, 0.58f, 0.72f), new Quaternionf()),
                        tracker);
                Bukkit.getScheduler().runTaskLater(plugin, () -> {
                    if (!glint.isValid()) return;
                    glint.setInterpolationDelay(0);
                    glint.setInterpolationDuration(5);
                    glint.setTransformation(new Transformation(new Vector3f(0f, 0f, 0.65f), new Quaternionf().rotateZ((float) Math.toRadians(65.0)), new Vector3f(0.75f, 0.75f, 1.15f), new Quaternionf()));
                }, 1L);
                Bukkit.getScheduler().runTaskLater(plugin, () -> {
                    if (glint.isValid()) glint.setItemStack(vfxItem(CMD_SP_LANCE_BASE + 3));
                }, 3L);
                Bukkit.getScheduler().runTaskLater(plugin, () -> {
                    if (glint.isValid()) glint.remove();
                    tracker.remove(glint);
                }, 7L);
            }
        }
    }

    /** Spawns an angled volumetric 3D showcase of the Greatsword curved slash + Staff rune pillar 3.8m ahead. */
    public void playAngledShowcase(Player player, List<Entity> tracker) {
        World world = player.getWorld();
        Vector dir = player.getLocation().getDirection().setY(0).normalize();
        Location stage = player.getLocation().clone().add(dir.clone().multiply(3.8));
        float yaw = yawFromDir(dir.getX(), dir.getZ()) + 145f;

        Location slashLoc = stage.clone().add(0, 1.15, 0);
        slashLoc.setYaw(yaw);
        slashLoc.setPitch(0f);
        Quaternionf rot = new Quaternionf()
                .rotateZ((float) Math.toRadians(18.0))
                .rotateX((float) Math.toRadians(-10.0));
        ItemDisplay slash = spawnVfxDisplay(world, slashLoc, CMD_GS_SLASH_BASE + 2,
                new Transformation(new Vector3f(0f, 0f, 0f), rot, new Vector3f(1.25f, 1.25f, 1.25f), new Quaternionf()),
                tracker);

        Location shockLoc = stage.clone().add(0, 0.02, 0);
        shockLoc.setYaw(yaw);
        ItemDisplay shock = spawnVfxDisplay(world, shockLoc, CMD_GS_SHOCK_BASE + 1,
                new Transformation(new Vector3f(0f, 0f, 0f), new Quaternionf(), new Vector3f(1.35f, 1.1f, 1.35f), new Quaternionf()),
                tracker);

        Vector right = new Vector(-dir.getZ(), 0, dir.getX());
        Location pillarLoc = stage.clone().add(right.multiply(2.2)).add(0, 0.02, 0);
        ItemDisplay pillar = spawnVfxDisplay(world, pillarLoc, CMD_ST_PILLAR,
                new Transformation(new Vector3f(0f, 0f, 0f), new Quaternionf(), new Vector3f(0.85f, 1.0f, 0.85f), new Quaternionf()),
                tracker);

        Bukkit.getScheduler().runTaskLater(plugin, () -> {
            for (Entity e : new Entity[]{slash, shock, pillar}) {
                if (e.isValid()) e.remove();
                tracker.remove(e);
            }
        }, 40L);
    }

    // ==================== Serene Filigree Non-Intrusive Showcase Suite ====================

    /** Snappy 9-tick razor crescent ribbon leaving >80% viewport negative space cleanly clear. */
    public void playSereneSlash(Player player, boolean reverse, List<Entity> tracker) {
        World world = player.getWorld();
        Vector fwd = player.getLocation().getDirection().setY(0);
        if (fwd.lengthSquared() < 1e-4) fwd = new Vector(0, 0, -1);
        fwd.normalize();
        float dirYaw = yawFromDir(fwd.getX(), fwd.getZ());

        world.playSound(player.getLocation(), Sound.ENTITY_PLAYER_ATTACK_SWEEP, 0.55f, reverse ? 1.32f : 1.18f);
        world.playSound(player.getLocation(), Sound.BLOCK_AMETHYST_BLOCK_CHIME, 0.70f, reverse ? 1.75f : 1.55f);

        Location slashLoc = player.getLocation().clone().add(fwd.clone().multiply(2.25)).add(0, 1.15, 0);
        slashLoc.setYaw(dirYaw);
        slashLoc.setPitch(0f);

        double rollDeg = reverse ? 18.0 : -15.0;
        double startYaw = reverse ? 40.0 : -40.0;
        double endYaw = reverse ? -40.0 : 40.0;
        Quaternionf q0 = new Quaternionf()
                .rotateY((float) Math.toRadians(startYaw))
                .rotateZ((float) Math.toRadians(rollDeg))
                .rotateX((float) Math.toRadians(-12.0));
        Quaternionf q1 = new Quaternionf()
                .rotateY((float) Math.toRadians(endYaw))
                .rotateZ((float) Math.toRadians(rollDeg))
                .rotateX((float) Math.toRadians(-12.0));

        ItemDisplay slash = spawnVfxDisplay(world, slashLoc, CMD_SR_SLASH_BASE,
                new Transformation(new Vector3f(), q0, new Vector3f(1.12f, 1.12f, 1.12f), new Quaternionf()),
                tracker);
        Bukkit.getScheduler().runTaskLater(plugin, () -> {
            if (!slash.isValid()) return;
            slash.setInterpolationDelay(0);
            slash.setInterpolationDuration(8);
            slash.setTransformation(new Transformation(new Vector3f(0f, 0.03f, 0.12f), q1, new Vector3f(1.38f, 1.25f, 1.38f), new Quaternionf()));
        }, 1L);
        Bukkit.getScheduler().runTaskLater(plugin, () -> {
            if (slash.isValid()) slash.setItemStack(vfxItem(CMD_SR_SLASH_BASE + 1));
        }, 2L);
        Bukkit.getScheduler().runTaskLater(plugin, () -> {
            if (slash.isValid()) slash.setItemStack(vfxItem(CMD_SR_SLASH_BASE + 2));
        }, 5L);
        Bukkit.getScheduler().runTaskLater(plugin, () -> {
            if (slash.isValid()) slash.remove();
            tracker.remove(slash);
        }, 9L);

        Particle.DustOptions moteGold = new Particle.DustOptions(Color.fromRGB(0xFDE68A), 0.22f);
        double baseYaw = Math.atan2(fwd.getX(), fwd.getZ());
        for (int i = 0; i < 10; i++) {
            double ang = baseYaw + Math.toRadians(-82.0 + i * (164.0 / 9.0));
            double r = 2.6 + (i % 2) * 0.25;
            double px = player.getX() + Math.sin(ang) * r;
            double pz = player.getZ() + Math.cos(ang) * r;
            double py = player.getY() + 1.08 + (reverse ? 1 : -1) * Math.sin((i - 4.5) * 0.22) * 0.35;
            world.spawnParticle(Particle.DUST, px, py, pz, 1, 0.03, 0.03, 0.03, moteGold);
        }
    }

    /** Ground-hugging counter-rotating filigree astrolabe rings + soft firefly motes ending in hollow bloom. */
    public void playSereneAstrolabe(Location center, List<Entity> tracker) {
        World world = center.getWorld();
        world.playSound(center, Sound.BLOCK_BEACON_ACTIVATE, 0.50f, 1.65f);
        world.playSound(center, Sound.BLOCK_AMETHYST_BLOCK_CHIME, 0.85f, 1.35f);

        ItemDisplay seal = spawnVfxDisplay(world, center.clone().add(0, 0.03, 0), CMD_SR_SEAL,
                new Transformation(new Vector3f(), new Quaternionf(), new Vector3f(0.85f, 1.0f, 0.85f), new Quaternionf()),
                tracker);
        ItemDisplay halo = spawnVfxDisplay(world, center.clone().add(0, 0.05, 0), CMD_SR_HALO,
                new Transformation(new Vector3f(), new Quaternionf(), new Vector3f(0.65f, 1.0f, 0.65f), new Quaternionf()),
                tracker);

        Bukkit.getScheduler().runTaskLater(plugin, () -> {
            if (seal.isValid()) {
                seal.setInterpolationDelay(0);
                seal.setInterpolationDuration(42);
                seal.setTransformation(new Transformation(
                        new Vector3f(),
                        new Quaternionf().rotateY((float) Math.toRadians(68.0)),
                        new Vector3f(1.55f, 1.0f, 1.55f),
                        new Quaternionf()));
            }
            if (halo.isValid()) {
                halo.setInterpolationDelay(0);
                halo.setInterpolationDuration(42);
                halo.setTransformation(new Transformation(
                        new Vector3f(),
                        new Quaternionf().rotateY((float) Math.toRadians(-92.0)),
                        new Vector3f(1.30f, 1.0f, 1.30f),
                        new Quaternionf()));
            }
        }, 1L);

        Particle.DustOptions moteCyan = new Particle.DustOptions(Color.fromRGB(0xBAE6FD), 0.20f);
        Particle.DustOptions moteGold = new Particle.DustOptions(Color.fromRGB(0xFDE68A), 0.22f);
        final int[] tick = {0};
        Bukkit.getScheduler().runTaskTimer(plugin, task -> {
            tick[0] += 3;
            if (tick[0] > 42 || !seal.isValid()) {
                task.cancel();
                return;
            }
            for (int k = 0; k < 2; k++) {
                double ang = (tick[0] * 0.22) + k * Math.PI;
                double rad = 1.65 + (k * 0.25);
                Location pt = center.clone().add(Math.cos(ang) * rad, 0.18 + (tick[0] / 42.0) * 1.15, Math.sin(ang) * rad);
                world.spawnParticle(Particle.DUST, pt, 1, 0.03, 0.03, 0.03, (k == 0) ? moteCyan : moteGold);
            }
        }, 1L, 3L);

        Bukkit.getScheduler().runTaskLater(plugin, () -> {
            if (seal.isValid()) seal.remove();
            if (halo.isValid()) halo.remove();
            tracker.remove(seal);
            tracker.remove(halo);

            world.playSound(center, Sound.BLOCK_AMETHYST_CLUSTER_BREAK, 0.70f, 1.55f);
            playSereneHollowBloom(center, tracker);
            playSerenePinpointHit(center.clone().add(0, 0.65, 0), tracker);
        }, 44L);
    }

    /** Expanding hollow hairline shock-ring leaving center 90% crystal clear. */
    public void playSereneHollowBloom(Location center, List<Entity> tracker) {
        World world = center.getWorld();
        ItemDisplay bloom = spawnVfxDisplay(world, center.clone().add(0, 0.06, 0), CMD_SR_BLOOM,
                new Transformation(new Vector3f(), new Quaternionf(), new Vector3f(0.50f, 1.0f, 0.50f), new Quaternionf()),
                tracker);
        Bukkit.getScheduler().runTaskLater(plugin, () -> {
            if (!bloom.isValid()) return;
            bloom.setInterpolationDelay(0);
            bloom.setInterpolationDuration(7);
            bloom.setTransformation(new Transformation(
                    new Vector3f(),
                    new Quaternionf().rotateY((float) Math.toRadians(28.0)),
                    new Vector3f(2.10f, 1.0f, 2.10f),
                    new Quaternionf()));
        }, 1L);
        Bukkit.getScheduler().runTaskLater(plugin, () -> {
            if (bloom.isValid()) bloom.remove();
            tracker.remove(bloom);
        }, 9L);
    }

    /** Pinpoint 5-tick 4-ray diamond star-glint at hit location. */
    public void playSerenePinpointHit(Location loc, List<Entity> tracker) {
        World world = loc.getWorld();
        float zRoll = (float) ThreadLocalRandom.current().nextDouble(-25.0, 25.0);
        Quaternionf q = new Quaternionf().rotateZ((float) Math.toRadians(zRoll));
        ItemDisplay hit = spawnVfxDisplay(world, loc, CMD_SR_HIT,
                new Transformation(new Vector3f(), q, new Vector3f(0.35f, 0.35f, 0.35f), new Quaternionf()),
                tracker);
        Bukkit.getScheduler().runTaskLater(plugin, () -> {
            if (!hit.isValid()) return;
            hit.setInterpolationDelay(0);
            hit.setInterpolationDuration(4);
            hit.setTransformation(new Transformation(new Vector3f(), new Quaternionf(q).rotateY(0.4f), new Vector3f(0.88f, 0.88f, 0.88f), new Quaternionf()));
        }, 1L);
        Bukkit.getScheduler().runTaskLater(plugin, () -> {
            if (hit.isValid()) hit.remove();
            tracker.remove(hit);
        }, 6L);
    }

    /** Hollow-center curved filigree Aegis keeping crosshair and target silhouettes 100% clear. */
    public void playSereneHollowAegis(Player player, List<Entity> tracker) {
        World world = player.getWorld();
        Vector fwd = player.getLocation().getDirection().setY(0);
        if (fwd.lengthSquared() < 1e-4) fwd = new Vector(0, 0, -1);
        fwd.normalize();
        float dirYaw = yawFromDir(fwd.getX(), fwd.getZ());

        world.playSound(player.getLocation(), Sound.ITEM_SHIELD_BLOCK, 0.75f, 1.45f);
        world.playSound(player.getLocation(), Sound.BLOCK_AMETHYST_BLOCK_CHIME, 0.85f, 1.72f);

        Location aegisLoc = player.getEyeLocation().clone().add(fwd.clone().multiply(1.45)).add(0, -0.22, 0);
        aegisLoc.setYaw(dirYaw);
        aegisLoc.setPitch(0f);

        ItemDisplay aegis = spawnVfxDisplay(world, aegisLoc, CMD_SR_AEGIS,
                new Transformation(new Vector3f(), new Quaternionf(), new Vector3f(0.72f, 0.72f, 0.72f), new Quaternionf()),
                tracker);
        Bukkit.getScheduler().runTaskLater(plugin, () -> {
            if (!aegis.isValid()) return;
            aegis.setInterpolationDelay(0);
            aegis.setInterpolationDuration(12);
            aegis.setTransformation(new Transformation(new Vector3f(0f, 0.02f, 0.10f), new Quaternionf(), new Vector3f(1.18f, 1.18f, 1.18f), new Quaternionf()));
        }, 1L);
        world.spawnParticle(Particle.ELECTRIC_SPARK, aegisLoc.clone().add(0, 0.55, 0), 6, 0.55, 0.15, 0.55, 0.02);
        Bukkit.getScheduler().runTaskLater(plugin, () -> {
            if (aegis.isValid()) aegis.remove();
            tracker.remove(aegis);
        }, 32L);
    }

    /** Off-axis slender sonic spear ribbon followed by 3 gliding champagne-gold photon darts. */
    public void playSereneRibbonAndDarts(Player player, List<Entity> tracker) {
        World world = player.getWorld();
        Location eye = player.getEyeLocation();
        Vector dir = eye.getDirection().normalize();
        Vector rightTmp = dir.clone().crossProduct(new Vector(0, 1, 0));
        if (rightTmp.lengthSquared() < 1e-4) rightTmp = new Vector(1, 0, 0);
        final Vector right = rightTmp.normalize();
        final Vector camUp = right.clone().crossProduct(dir).normalize();

        world.playSound(player.getLocation(), Sound.ITEM_TRIDENT_RIPTIDE_2, 0.65f, 1.48f);

        Location converge = eye.clone().add(dir.clone().multiply(11.0));
        Location ribLoc = eye.clone().add(dir.clone().multiply(2.45)).add(right.clone().multiply(0.32)).add(camUp.clone().multiply(-0.20));
        Vector aim = converge.toVector().subtract(ribLoc.toVector()).normalize();
        ribLoc.setYaw(yawFromDir(aim.getX(), aim.getZ()));
        ribLoc.setPitch((float) -Math.toDegrees(Math.asin(Math.max(-0.98, Math.min(0.98, aim.getY())))));

        ItemDisplay ribbon = spawnVfxDisplay(world, ribLoc, CMD_SR_RIBBON,
                new Transformation(new Vector3f(), new Quaternionf(), new Vector3f(0.75f, 0.75f, 0.90f), new Quaternionf()),
                tracker);
        Bukkit.getScheduler().runTaskLater(plugin, () -> {
            if (!ribbon.isValid()) return;
            ribbon.setInterpolationDelay(0);
            ribbon.setInterpolationDuration(10);
            ribbon.setTransformation(new Transformation(
                    new Vector3f(0f, 0f, 2.2f),
                    new Quaternionf().rotateZ((float) Math.toRadians(110.0)),
                    new Vector3f(1.05f, 1.05f, 1.35f),
                    new Quaternionf()));
        }, 1L);
        Bukkit.getScheduler().runTaskLater(plugin, () -> {
            if (ribbon.isValid()) ribbon.remove();
            tracker.remove(ribbon);
        }, 13L);

        // 10 ticks later: launch 3 silky gliding photon darts (-7, 0, +7 deg)
        Bukkit.getScheduler().runTaskLater(plugin, () -> {
            if (!player.isOnline()) return;
            world.playSound(player.getLocation(), Sound.ENTITY_IRON_GOLEM_ATTACK, 0.45f, 1.55f);
            world.playSound(player.getLocation(), Sound.BLOCK_AMETHYST_BLOCK_CHIME, 0.70f, 1.85f);
            Particle.DustOptions moteGold = new Particle.DustOptions(Color.fromRGB(0xFDE68A), 0.22f);
            double[] spreadDeg = {-7.0, 0.0, 7.0};
            for (double deg : spreadDeg) {
                double rad = Math.toRadians(deg);
                double c = Math.cos(rad), s = Math.sin(rad);
                Vector dDir = new Vector(dir.getX() * c - dir.getZ() * s, dir.getY(), dir.getX() * s + dir.getZ() * c).normalize();
                Location dLoc = eye.clone().add(dDir.clone().multiply(1.85)).add(0, -0.14, 0);
                dLoc.setYaw(yawFromDir(dDir.getX(), dDir.getZ()));
                dLoc.setPitch((float) -Math.toDegrees(Math.asin(Math.max(-0.98, Math.min(0.98, dDir.getY())))));
                ItemDisplay dart = spawnVfxDisplay(world, dLoc, CMD_SR_DART,
                        new Transformation(new Vector3f(), new Quaternionf(), new Vector3f(0.45f, 0.45f, 1.15f), new Quaternionf()),
                        tracker);
                dart.setTeleportDuration(2);

                final int[] t = {0};
                Bukkit.getScheduler().runTaskTimer(plugin, task -> {
                    t[0] += 2;
                    if (!dart.isValid() || t[0] > 18) {
                        if (dart.isValid()) dart.remove();
                        tracker.remove(dart);
                        task.cancel();
                        return;
                    }
                    Location next = dLoc.clone().add(dDir.clone().multiply(t[0] * 0.65));
                    dart.teleport(next);
                    world.spawnParticle(Particle.DUST, next, 1, 0.02, 0.02, 0.02, moteGold);
                }, 2L, 2L);
            }
        }, 10L);
    }

    /** Choreographs a 17.5s continuous 5-stage showcase demonstrating non-intrusive readable 3D VFX. */
    public void playSereneDemoReel(Player player, List<Entity> tracker, Runnable onHitDummies) {
        Vector fwd = player.getLocation().getDirection().setY(0);
        if (fwd.lengthSquared() < 1e-4) fwd = new Vector(0, 0, -1);
        final Vector stageFwd = fwd.normalize();
        Location stageGround = player.getLocation().clone().add(stageFwd.clone().multiply(3.5));

        Bukkit.getScheduler().runTaskLater(plugin, () -> {
            if (!player.isOnline()) return;
            showPhaseSubtitle(player, "§f〔1/5〕§b流光细弧斩 §7· 镂空留白 + 极细高光刃口", 2600);
            playSereneSlash(player, false, tracker);
            onHitDummies.run();
        }, 12L);

        Bukkit.getScheduler().runTaskLater(plugin, () -> {
            if (!player.isOnline()) return;
            playSereneSlash(player, true, tracker);
            onHitDummies.run();
        }, 36L);

        Bukkit.getScheduler().runTaskLater(plugin, () -> {
            if (!player.isOnline()) return;
            showPhaseSubtitle(player, "§f〔2/5〕§e微光星轨地阵 §7· 贴地双环 + 萤火微粒", 2800);
            playSereneAstrolabe(stageGround, tracker);
        }, 72L);

        Bukkit.getScheduler().runTaskLater(plugin, () -> {
            if (!player.isOnline()) return;
            showPhaseSubtitle(player, "§f〔3/5〕§a流金空心星盾 §7· 准星全透明 + 边缘光棱", 2200);
            playSereneHollowAegis(player, tracker);
        }, 138L);

        Bukkit.getScheduler().runTaskLater(plugin, () -> {
            if (!player.isOnline()) return;
            showPhaseSubtitle(player, "§f〔4/5〕§b丝带穿云光轨 §7· 离轴细针 + 细线音爆环", 2400);
            playSereneRibbonAndDarts(player, tracker);
        }, 192L);

        Bukkit.getScheduler().runTaskLater(plugin, () -> {
            if (!player.isOnline()) return;
            showPhaseSubtitle(player, "§f〔5/5〕§6全景清辉协奏 §7· 多特效叠加依然清透", 3200);
            playSereneAstrolabe(stageGround, tracker);
        }, 250L);

        Bukkit.getScheduler().runTaskLater(plugin, () -> {
            if (!player.isOnline()) return;
            playSereneHollowAegis(player, tracker);
        }, 258L);

        Bukkit.getScheduler().runTaskLater(plugin, () -> {
            if (!player.isOnline()) return;
            playSereneSlash(player, false, tracker);
            onHitDummies.run();
        }, 268L);

        Bukkit.getScheduler().runTaskLater(plugin, () -> {
            if (!player.isOnline()) return;
            playSereneSlash(player, true, tracker);
            onHitDummies.run();
            playSereneHollowBloom(stageGround, tracker);
        }, 284L);
    }

    private static void showPhaseSubtitle(Player player, String sub, long stayMs) {
        player.showTitle(Title.title(
                Component.empty(),
                Component.text(sub),
                Title.Times.times(Duration.ofMillis(80), Duration.ofMillis(stayMs), Duration.ofMillis(250))));
    }

    @FunctionalInterface
    public interface DetonationHandler {
        LivingEntity detonate(LivingEntity followTarget);
    }

    private static float yawFromDir(double dx, double dz) {
        return (float) Math.toDegrees(Math.atan2(-dx, dz));
    }
}
