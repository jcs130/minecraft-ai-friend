package org.qiandengji.hudpilot;

import java.awt.image.BufferedImage;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.Locale;
import java.util.Map;

/**
 * Generates pure-vanilla 1.21.1 3D curved-mesh custom item models (CustomModelData 9100..9131),
 * painterly multi-frame dissolve/tear textures, and .png.mcmeta animated strips for ItemDisplay combat VFX.
 */
public final class VfxPackBuilder {
    private VfxPackBuilder() {}

    public static void addAllVfxAssets(Map<String, byte[]> files) throws IOException {
        // 1. CustomModelData router on minecraft:echo_shard
        files.put("assets/minecraft/models/item/echo_shard.json", buildEchoShardRouter());

        // 2. Greatsword 3D 225-deg sweeping crescent slash (f0..f5) + ground shockwave crown (f0..f2)
        for (int f = 0; f < 6; f++) {
            String texName = "gs_slash_f" + f;
            files.put("assets/qiandeng/models/vfx/" + texName + ".json",
                    buildGreatswordSlashModel("qiandeng:item/vfx/" + texName));
            saveVfxPng(files, texName, renderGreatswordSlashFrame(f), 96);
        }
        for (int f = 0; f < 3; f++) {
            String texName = "gs_shock_f" + f;
            files.put("assets/qiandeng/models/vfx/" + texName + ".json",
                    buildShockwaveCrownModel("qiandeng:item/vfx/" + texName, "qiandeng:item/vfx/gs_ring"));
            saveVfxPng(files, texName, renderShockwaveCrownFrame(f), 80);
        }
        saveVfxPng(files, "gs_ring", renderShockwaveRingTexture(), 72);

        // 3. Spear 3D conical supersonic lance + Mach rings (f0..f4)
        for (int f = 0; f < 5; f++) {
            String texName = "sp_lance_f" + f;
            files.put("assets/qiandeng/models/vfx/" + texName + ".json",
                    buildSpearLanceModel("qiandeng:item/vfx/" + texName, "qiandeng:item/vfx/sp_ring"));
            saveVfxPng(files, texName, renderSpearLanceFrame(f), 80);
        }
        saveVfxPng(files, "sp_ring", renderMachRingTexture(), 64);

        // 4. Staff 3D flowing rune cylinder (.mcmeta 8-frame loop) + floor seal + 3D starburst nova (f0..f3)
        files.put("assets/qiandeng/models/vfx/st_pillar.json",
                buildStaffPillarModel("qiandeng:item/vfx/st_pillar", "qiandeng:item/vfx/st_seal"));
        saveVfxPng(files, "st_pillar", renderStaffPillarStrip(8), 96);
        files.put("assets/qiandeng/textures/item/vfx/st_pillar.png.mcmeta", jsonBytes("""
                {
                  "animation": {
                    "frametime": 2,
                    "interpolate": true
                  }
                }
                """));
        saveVfxPng(files, "st_seal", renderStaffSealTexture(), 80);

        for (int f = 0; f < 4; f++) {
            String texName = "st_nova_f" + f;
            files.put("assets/qiandeng/models/vfx/" + texName + ".json",
                    buildStaffNovaModel("qiandeng:item/vfx/" + texName));
            saveVfxPng(files, texName, renderStaffNovaFrame(f), 96);
        }
        files.put("assets/qiandeng/models/vfx/st_crystal.json",
                buildStaffCrystalModel("qiandeng:item/vfx/st_crystal"));
        saveVfxPng(files, "st_crystal", renderStaffCrystalTexture(), 72);

        // 5. Crossbow 3D muzzle flash + 4-frame .mcmeta pulsing 3D plasma bolt
        files.put("assets/qiandeng/models/vfx/cb_muzzle.json",
                buildCrossbowMuzzleModel("qiandeng:item/vfx/cb_muzzle", "qiandeng:item/vfx/sp_ring"));
        saveVfxPng(files, "cb_muzzle", renderCrossbowMuzzleTexture(), 72);

        files.put("assets/qiandeng/models/vfx/cb_bolt.json",
                buildCrossbowBoltModel("qiandeng:item/vfx/cb_bolt"));
        saveVfxPng(files, "cb_bolt", renderCrossbowBoltStrip(4), 72);
        files.put("assets/qiandeng/textures/item/vfx/cb_bolt.png.mcmeta", jsonBytes("""
                {
                  "animation": {
                    "frametime": 1,
                    "interpolate": true
                  }
                }
                """));

        // 6. Universal 3D hit-confirm spark & Aegis parry barrier
        files.put("assets/qiandeng/models/vfx/fx_hit.json",
                buildHitSparkModel("qiandeng:item/vfx/fx_hit"));
        saveVfxPng(files, "fx_hit", renderHitSparkTexture(), 64);

        files.put("assets/qiandeng/models/vfx/fx_aegis.json",
                buildParryAegisModel("qiandeng:item/vfx/fx_aegis"));
        saveVfxPng(files, "fx_aegis", renderParryAegisTexture(), 80);

        // 7. Serene Filigree research showcase suite (CMD 9140..9149): high negative-space, zero clutter
        for (int f = 0; f < 3; f++) {
            String texName = "sr_slash_f" + f;
            files.put("assets/qiandeng/models/vfx/" + texName + ".json",
                    buildSereneSlashModel("qiandeng:item/vfx/" + texName));
            saveVfxPng(files, texName, renderSereneSlashFrame(f), 72);
        }
        files.put("assets/qiandeng/models/vfx/sr_seal.json",
                buildGroundPlaneModel("qiandeng:item/vfx/sr_seal", 22.0, 8.06));
        saveVfxPng(files, "sr_seal", renderSereneSealTexture(), 72);

        files.put("assets/qiandeng/models/vfx/sr_halo.json",
                buildGroundPlaneModel("qiandeng:item/vfx/sr_halo", 18.0, 8.12));
        saveVfxPng(files, "sr_halo", renderSereneHaloTexture(), 64);

        files.put("assets/qiandeng/models/vfx/sr_bloom.json",
                buildGroundPlaneModel("qiandeng:item/vfx/sr_bloom", 18.0, 8.08));
        saveVfxPng(files, "sr_bloom", renderSereneBloomTexture(), 56);

        files.put("assets/qiandeng/models/vfx/sr_hit.json",
                buildSereneHitModel("qiandeng:item/vfx/sr_hit"));
        saveVfxPng(files, "sr_hit", renderSereneHitTexture(), 56);

        files.put("assets/qiandeng/models/vfx/sr_aegis.json",
                buildSereneAegisModel("qiandeng:item/vfx/sr_aegis"));
        saveVfxPng(files, "sr_aegis", renderSereneAegisTexture(), 64);

        files.put("assets/qiandeng/models/vfx/sr_ribbon.json",
                buildSereneRibbonModel("qiandeng:item/vfx/sr_ribbon", "qiandeng:item/vfx/sr_bloom"));
        saveVfxPng(files, "sr_ribbon", renderSereneNeedleTexture(true), 64);

        files.put("assets/qiandeng/models/vfx/sr_dart.json",
                buildSereneDartModel("qiandeng:item/vfx/sr_dart"));
        saveVfxPng(files, "sr_dart", renderSereneNeedleTexture(false), 64);
    }

    private static void saveVfxPng(Map<String, byte[]> files, String name, BufferedImage img, int paletteCap)
            throws IOException {
        files.put("assets/qiandeng/textures/item/vfx/" + name + ".png", HudPackGenerator.pngBytes(img, paletteCap));
    }

    private static byte[] jsonBytes(String s) {
        return s.getBytes(StandardCharsets.UTF_8);
    }

    private static byte[] buildEchoShardRouter() {
        StringBuilder sb = new StringBuilder();
        sb.append("{\n  \"parent\": \"minecraft:item/generated\",\n");
        sb.append("  \"textures\": {\n    \"layer0\": \"minecraft:item/echo_shard\"\n  },\n");
        sb.append("  \"overrides\": [\n");
        int[][] cmds = {
                {9100, 0}, {9101, 1}, {9102, 2}, {9103, 3}, {9104, 4}, {9105, 5},
                {9106, 6}, {9107, 7}, {9108, 8},
                {9110, 10}, {9111, 11}, {9112, 12}, {9113, 13}, {9114, 14},
                {9120, 20}, {9121, 21}, {9122, 22}, {9123, 23}, {9124, 24}, {9125, 25},
                {9130, 30}, {9131, 31}, {9132, 32}, {9133, 33},
                {9140, 40}, {9141, 41}, {9142, 42}, {9143, 43}, {9144, 44},
                {9145, 45}, {9146, 46}, {9147, 47}, {9148, 48}, {9149, 49}
        };
        for (int i = 0; i < cmds.length; i++) {
            int cmd = cmds[i][0];
            String model = switch (cmd) {
                case 9100, 9101, 9102, 9103, 9104, 9105 -> "qiandeng:vfx/gs_slash_f" + (cmd - 9100);
                case 9106, 9107, 9108 -> "qiandeng:vfx/gs_shock_f" + (cmd - 9106);
                case 9110, 9111, 9112, 9113, 9114 -> "qiandeng:vfx/sp_lance_f" + (cmd - 9110);
                case 9120 -> "qiandeng:vfx/st_pillar";
                case 9121, 9122, 9123, 9124 -> "qiandeng:vfx/st_nova_f" + (cmd - 9121);
                case 9125 -> "qiandeng:vfx/st_crystal";
                case 9130 -> "qiandeng:vfx/cb_muzzle";
                case 9131 -> "qiandeng:vfx/cb_bolt";
                case 9132 -> "qiandeng:vfx/fx_hit";
                case 9133 -> "qiandeng:vfx/fx_aegis";
                case 9140, 9141, 9142 -> "qiandeng:vfx/sr_slash_f" + (cmd - 9140);
                case 9143 -> "qiandeng:vfx/sr_seal";
                case 9144 -> "qiandeng:vfx/sr_halo";
                case 9145 -> "qiandeng:vfx/sr_bloom";
                case 9146 -> "qiandeng:vfx/sr_hit";
                case 9147 -> "qiandeng:vfx/sr_aegis";
                case 9148 -> "qiandeng:vfx/sr_ribbon";
                default -> "qiandeng:vfx/sr_dart";
            };
            sb.append("    { \"predicate\": { \"custom_model_data\": ").append(cmd)
                    .append(" }, \"model\": \"").append(model).append("\" }")
                    .append(i < cmds.length - 1 ? "," : "").append("\n");
        }
        sb.append("  ]\n}\n");
        return jsonBytes(sb.toString());
    }

    // ==================== 1.21.1 Legal 3D Curved Model JSON Builders ====================

    /**
     * Builds an 11-segment 225-degree curved sweeping crescent ribbon + volumetric outer bevel rim.
     * Strict 1.21.1 bounds: from/to inside [-16, 32], angles in {-45, -22.5, 0, 22.5, 45}.
     */
    private static byte[] buildGreatswordSlashModel(String texRef) {
        StringBuilder el = new StringBuilder();
        boolean first = true;

        // 11 consecutive sectors covering -112.5 to +112.5 deg:
        // Groups: (-X, [-22.5, 0, 22.5]), (+Z, [-45, -22.5, 0, 22.5, 45]), (+X, [-22.5, 0, 22.5])
        String[] dirs = {"-X", "-X", "-X", "+Z", "+Z", "+Z", "+Z", "+Z", "+X", "+X", "+X"};
        double[] angles = {-22.5, 0.0, 22.5, -45.0, -22.5, 0.0, 22.5, 45.0, -22.5, 0.0, 22.5};

        for (int i = 0; i < 11; i++) {
            double u0 = (i / 11.0) * 16.0;
            double u1 = ((i + 1) / 11.0) * 16.0;
            double yOff = (i % 2) * 0.03;
            String d = dirs[i];
            double ang = angles[i];

            if (!first) el.append(",\n");
            first = false;

            // Dual-layer sculpted curved blade ribbon (rIn=7.0->22.5 main, rIn=9.5->20.0 upper ridge)
            switch (d) {
                case "+Z" -> {
                    el.append(boxElement(
                            3.55, 7.98 + yOff, 15.0,
                            12.45, 8.02 + yOff, 30.5,
                            "y", ang,
                            face("up", u0, 16, u1, 0, 0) + ",\n"
                                    + "        " + face("down", u0, 0, u1, 16, 0)));
                    el.append(",\n").append(boxElement(
                            4.10, 8.92 + yOff, 17.5,
                            11.90, 8.97 + yOff, 28.0,
                            "y", ang,
                            face("up", u0, 16, u1, 0, 0) + ",\n"
                                    + "        " + face("down", u0, 0, u1, 16, 0)));
                    // Volumetric outer curved rim at r=30.0 (height 6.15..9.85)
                    el.append(",\n").append(boxElement(
                            3.55, 6.15 + yOff, 30.15,
                            12.45, 9.85 + yOff, 30.35,
                            "y", ang,
                            face("south", u0, 0.5, u1, 6.5, 0) + ",\n"
                                    + "        " + face("north", u1, 0.5, u0, 6.5, 0)));
                }
                case "+X" -> {
                    el.append(boxElement(
                            15.0, 7.98 + yOff, 3.55,
                            30.5, 8.02 + yOff, 12.45,
                            "y", ang,
                            face("up", u0, 16, u1, 0, 270) + ",\n"
                                    + "        " + face("down", u0, 0, u1, 16, 90)));
                    el.append(",\n").append(boxElement(
                            17.5, 8.92 + yOff, 4.10,
                            28.0, 8.97 + yOff, 11.90,
                            "y", ang,
                            face("up", u0, 16, u1, 0, 270) + ",\n"
                                    + "        " + face("down", u0, 0, u1, 16, 90)));
                    el.append(",\n").append(boxElement(
                            30.15, 6.15 + yOff, 3.55,
                            30.35, 9.85 + yOff, 12.45,
                            "y", ang,
                            face("east", u0, 0.5, u1, 6.5, 0) + ",\n"
                                    + "        " + face("west", u1, 0.5, u0, 6.5, 0)));
                }
                default -> { // "-X"
                    el.append(boxElement(
                            -14.5, 7.98 + yOff, 3.55,
                            1.0, 8.02 + yOff, 12.45,
                            "y", ang,
                            face("up", u0, 16, u1, 0, 90) + ",\n"
                                    + "        " + face("down", u0, 0, u1, 16, 270)));
                    el.append(",\n").append(boxElement(
                            -12.0, 8.92 + yOff, 4.10,
                            -1.5, 8.97 + yOff, 11.90,
                            "y", ang,
                            face("up", u0, 16, u1, 0, 90) + ",\n"
                                    + "        " + face("down", u0, 0, u1, 16, 270)));
                    el.append(",\n").append(boxElement(
                            -14.35, 6.15 + yOff, 3.55,
                            -14.15, 9.85 + yOff, 12.45,
                            "y", ang,
                            face("west", u0, 0.5, u1, 6.5, 0) + ",\n"
                                    + "        " + face("east", u1, 0.5, u0, 6.5, 0)));
                }
            }
        }
        return wrapModelJson(texRef, null, el.toString());
    }

    /** Builds a cornerless 8-petal circular jagged shockwave crown + hollow molten ground ring. */
    private static byte[] buildShockwaveCrownModel(String texRef, String ringTex) {
        StringBuilder el = new StringBuilder();
        // Horizontal cracked molten circular ground ring (#t1)
        el.append(boxElementTex(-12.0, 8.06, -12.0, 28.0, 8.10, 28.0, "y", 0.0,
                faceTex("up", 0, 0, 16, 16, 0, "#t1") + ",\n        "
                        + faceTex("down", 0, 0, 16, 16, 0, "#t1")));

        // Circular 8-sided tapered shockwave spike walls (width=11.0 at r=13.5 around [8,8,8])
        double y0 = 8.08;
        double y1 = 24.5;
        String[] wallSpecs = {
                boxElement(2.5, y0, -5.5, 13.5, y1, -5.45, "y", 0.0,
                        face("north", 0, 0, 16, 16, 0) + ",\n        " + face("south", 0, 0, 16, 16, 0)),
                boxElement(2.5, y0, 21.45, 13.5, y1, 21.5, "y", 0.0,
                        face("north", 0, 0, 16, 16, 0) + ",\n        " + face("south", 0, 0, 16, 16, 0)),
                boxElement(-5.5, y0, 2.5, -5.45, y1, 13.5, "y", 0.0,
                        face("east", 0, 0, 16, 16, 0) + ",\n        " + face("west", 0, 0, 16, 16, 0)),
                boxElement(21.45, y0, 2.5, 21.5, y1, 13.5, "y", 0.0,
                        face("east", 0, 0, 16, 16, 0) + ",\n        " + face("west", 0, 0, 16, 16, 0)),
                boxElement(2.5, y0, -5.5, 13.5, y1, -5.45, "y", 45.0,
                        face("north", 0, 0, 16, 16, 0) + ",\n        " + face("south", 0, 0, 16, 16, 0)),
                boxElement(2.5, y0, -5.5, 13.5, y1, -5.45, "y", -45.0,
                        face("north", 0, 0, 16, 16, 0) + ",\n        " + face("south", 0, 0, 16, 16, 0)),
                boxElement(2.5, y0, 21.45, 13.5, y1, 21.5, "y", 45.0,
                        face("north", 0, 0, 16, 16, 0) + ",\n        " + face("south", 0, 0, 16, 16, 0)),
                boxElement(2.5, y0, 21.45, 13.5, y1, 21.5, "y", -45.0,
                        face("north", 0, 0, 16, 16, 0) + ",\n        " + face("south", 0, 0, 16, 16, 0))
        };
        for (String w : wallSpecs) {
            el.append(",\n").append(w);
        }
        // Radial inner crossed shock flames
        for (double yAng : new double[]{-45.0, 45.0}) {
            el.append(",\n").append(boxElement(7.94, 8.08, -6.0, 8.02, 22.8, 22.0, "y", yAng,
                    face("east", 0, 0, 16, 16, 0) + ",\n        " + face("west", 0, 0, 16, 16, 0)));
        }
        return wrapModelJson(texRef, ringTex, el.toString());
    }

    /** Builds a 3D supersonic Spear conical lance (4 axial blades + 3 tapered perpendicular Mach rings). */
    private static byte[] buildSpearLanceModel(String lanceTex, String ringTex) {
        StringBuilder el = new StringBuilder();
        double[] zAngles = {0.0, -45.0, 45.0};
        boolean first = true;
        for (int i = 0; i < zAngles.length; i++) {
            if (!first) el.append(",\n");
            first = false;
            double xOff = i * 0.015;
            el.append(boxElement(7.96 + xOff, 1.5, -12.0, 8.02 + xOff, 14.5, 31.0,
                    "z", zAngles[i],
                    face("east", 16, 0, 0, 16, 0) + ",\n        " + face("west", 0, 0, 16, 16, 0)));
        }
        // Horizontal axial blade
        el.append(",\n").append(boxElement(1.5, 7.96, -12.0, 14.5, 8.02, 31.0,
                "z", 0.0,
                face("up", 0, 0, 16, 16, 90) + ",\n        " + face("down", 0, 0, 16, 16, 270)));

        // 3 tapered perpendicular sonic Mach shock rings (#t1 texture)
        double[][] rings = {
                {-5.0, 14.5},
                {7.0, 10.5},
                {19.0, 6.8}
        };
        for (double[] r : rings) {
            double rz = r[0];
            double rad = r[1];
            el.append(",\n").append(boxElementTex(
                    8.0 - rad, 8.0 - rad, rz,
                    8.0 + rad, 8.0 + rad, rz + 0.04,
                    "z", 0.0,
                    faceTex("north", 0, 0, 16, 16, 0, "#t1") + ",\n        "
                            + faceTex("south", 0, 0, 16, 16, 0, "#t1")));
        }
        return wrapModelJson(lanceTex, ringTex, el.toString());
    }

    /** Builds an 8-sided vertical hollow flowing rune cylinder + floor seal raised above y=8. */
    private static byte[] buildStaffPillarModel(String wallTex, String sealTex) {
        StringBuilder el = new StringBuilder();
        // Floor astrolabe seal (#t1) flush above y=8
        el.append(boxElementTex(-11.0, 8.05, -11.0, 27.0, 8.10, 27.0, "y", 0.0,
                faceTex("up", 0, 0, 16, 16, 0, "#t1") + ",\n        "
                        + faceTex("down", 0, 0, 16, 16, 0, "#t1")));

        double y0 = 8.10;
        double y1 = 31.80;
        // North & South walls rotated -45, 0, +45 -> wait: 8 sides = N/S/E/W + 4 corners rotated +-45
        // Pair 1: N/S planes at z = -6.5 and z = +22.5, x = 2.0..14.0 (width 12 for radius 14.5 -> 2*14.5*tan(22.5)=12.01!)
        String[] wallSpecs = {
                // north/south/east/west panels
                boxElement(2.0, y0, -6.5, 14.0, y1, -6.45, "y", 0.0,
                        face("north", 0, 0, 16, 16, 0) + ",\n        " + face("south", 0, 0, 16, 16, 0)),
                boxElement(2.0, y0, 22.45, 14.0, y1, 22.5, "y", 0.0,
                        face("north", 0, 0, 16, 16, 0) + ",\n        " + face("south", 0, 0, 16, 16, 0)),
                boxElement(-6.5, y0, 2.0, -6.45, y1, 14.0, "y", 0.0,
                        face("east", 0, 0, 16, 16, 0) + ",\n        " + face("west", 0, 0, 16, 16, 0)),
                boxElement(22.45, y0, 2.0, 22.5, y1, 14.0, "y", 0.0,
                        face("east", 0, 0, 16, 16, 0) + ",\n        " + face("west", 0, 0, 16, 16, 0)),
                // 4 diagonal corners rotated +-45 around [8,8,8]
                boxElement(2.0, y0, -6.5, 14.0, y1, -6.45, "y", 45.0,
                        face("north", 0, 0, 16, 16, 0) + ",\n        " + face("south", 0, 0, 16, 16, 0)),
                boxElement(2.0, y0, -6.5, 14.0, y1, -6.45, "y", -45.0,
                        face("north", 0, 0, 16, 16, 0) + ",\n        " + face("south", 0, 0, 16, 16, 0)),
                boxElement(2.0, y0, 22.45, 14.0, y1, 22.5, "y", 45.0,
                        face("north", 0, 0, 16, 16, 0) + ",\n        " + face("south", 0, 0, 16, 16, 0)),
                boxElement(2.0, y0, 22.45, 14.0, y1, 22.5, "y", -45.0,
                        face("north", 0, 0, 16, 16, 0) + ",\n        " + face("south", 0, 0, 16, 16, 0))
        };
        for (String w : wallSpecs) {
            el.append(",\n").append(w);
        }
        return wrapModelJson(wallTex, sealTex, el.toString());
    }

    /** Builds a 3D multi-axis starburst explosion crown for Staff detonation. */
    private static byte[] buildStaffNovaModel(String texRef) {
        StringBuilder el = new StringBuilder();
        // Horizontal ground ring
        el.append(boxElement(-12, 0.35, -12, 28, 0.40, 28, "y", 0.0,
                face("up", 0, 0, 16, 16, 0) + ",\n        " + face("down", 0, 0, 16, 16, 0)));
        // 4 vertical starburst planes around Y (0, +45, -45, 90)
        for (double ang : new double[]{0.0, 45.0, -45.0}) {
            el.append(",\n").append(boxElement(-11.0, -4.0, 7.98, 27.0, 28.0, 8.02, "y", ang,
                    face("north", 0, 0, 16, 16, 0) + ",\n        " + face("south", 0, 0, 16, 16, 0)));
        }
        el.append(",\n").append(boxElement(7.98, -4.0, -11.0, 8.02, 28.0, 27.0, "y", 0.0,
                face("east", 0, 0, 16, 16, 0) + ",\n        " + face("west", 0, 0, 16, 16, 0)));
        // 2 diagonal X-axis tilted burst planes (+45, -45)
        for (double ang : new double[]{45.0, -45.0}) {
            el.append(",\n").append(boxElement(-10.0, 7.97, -10.0, 26.0, 8.03, 26.0, "x", ang,
                    face("up", 0, 0, 16, 16, 0) + ",\n        " + face("down", 0, 0, 16, 16, 0)));
        }
        return wrapModelJson(texRef, null, el.toString());
    }

    private static byte[] buildCrossbowMuzzleModel(String muzzleTex, String ringTex) {
        StringBuilder el = new StringBuilder();
        double[] zAngles = {0.0, 45.0, -45.0};
        for (int i = 0; i < zAngles.length; i++) {
            if (i > 0) el.append(",\n");
            el.append(boxElement(7.96 + i * 0.01, -2.5, -2.5, 8.02 + i * 0.01, 18.5, 18.5,
                    "z", zAngles[i],
                    face("east", 0, 0, 16, 16, 0) + ",\n        " + face("west", 0, 0, 16, 16, 0)));
        }
        el.append(",\n").append(boxElementTex(0.5, 0.5, 7.98, 15.5, 15.5, 8.02, "z", 0.0,
                faceTex("north", 0, 0, 16, 16, 0, "#t1") + ",\n        "
                        + faceTex("south", 0, 0, 16, 16, 0, "#t1")));
        return wrapModelJson(muzzleTex, ringTex, el.toString());
    }

    private static byte[] buildCrossbowBoltModel(String boltTex) {
        String el = boxElement(7.97, 4.6, -10.0, 8.03, 11.4, 26.0, "z", 0.0,
                face("east", 16, 0, 0, 16, 0) + ",\n        " + face("west", 0, 0, 16, 16, 0))
                + ",\n"
                + boxElement(4.6, 7.97, -10.0, 11.4, 8.03, 26.0, "z", 0.0,
                face("up", 0, 0, 16, 16, 90) + ",\n        " + face("down", 0, 0, 16, 16, 270));
        return wrapModelJson(boltTex, null, el);
    }

    /** Builds a 3D faceted amethyst star-crystal comet spearhead along +Z for Staff followup. */
    private static byte[] buildStaffCrystalModel(String crystalTex) {
        StringBuilder el = new StringBuilder();
        double[] zAngles = {0.0, 45.0, -45.0};
        for (int i = 0; i < zAngles.length; i++) {
            if (i > 0) el.append(",\n");
            el.append(boxElement(7.96 + i * 0.01, 4.4, -8.0, 8.02 + i * 0.01, 11.6, 26.0,
                    "z", zAngles[i],
                    face("east", 16, 0, 0, 16, 0) + ",\n        " + face("west", 0, 0, 16, 16, 0)));
        }
        el.append(",\n").append(boxElement(4.4, 7.97, -8.0, 11.6, 8.03, 26.0, "z", 0.0,
                face("up", 0, 0, 16, 16, 90) + ",\n        " + face("down", 0, 0, 16, 16, 270)));
        return wrapModelJson(crystalTex, null, el.toString());
    }

    /** Builds a 3D crossed-plane 6-ray impact spark flash around [8,8,8]. */
    private static byte[] buildHitSparkModel(String texRef) {
        StringBuilder el = new StringBuilder();
        for (double yAng : new double[]{0.0, 45.0, -45.0}) {
            if (el.length() > 0) el.append(",\n");
            el.append(boxElement(-3.0, -3.0, 7.98, 19.0, 19.0, 8.02, "y", yAng,
                    face("north", 0, 0, 16, 16, 0) + ",\n        " + face("south", 0, 0, 16, 16, 0)));
        }
        el.append(",\n").append(boxElement(7.98, -3.0, -3.0, 8.02, 19.0, 19.0, "y", 0.0,
                face("east", 0, 0, 16, 16, 0) + ",\n        " + face("west", 0, 0, 16, 16, 0)));
        for (double xAng : new double[]{45.0, -45.0}) {
            el.append(",\n").append(boxElement(-2.0, 7.98, -2.0, 18.0, 8.02, 18.0, "x", xAng,
                    face("up", 0, 0, 16, 16, 0) + ",\n        " + face("down", 0, 0, 16, 16, 0)));
        }
        return wrapModelJson(texRef, null, el.toString());
    }

    /** Builds a curved 5-panel translucent hexagonal Aegis shield arc around [8,8,8]. */
    private static byte[] buildParryAegisModel(String texRef) {
        return buildArcShieldPanels(texRef, -1.0, 17.0);
    }

    /** Builds a hollow-center curved 5-panel filigree Aegis arc around [8,8,8]. */
    private static byte[] buildSereneAegisModel(String texRef) {
        return buildArcShieldPanels(texRef, 0.0, 16.0);
    }

    private static byte[] buildArcShieldPanels(String texRef, double yMin, double yMax) {
        StringBuilder el = new StringBuilder();
        double[] angles = {-45.0, -22.5, 0.0, 22.5, 45.0};
        for (int i = 0; i < angles.length; i++) {
            if (i > 0) el.append(",\n");
            double u0 = (i / 5.0) * 16.0;
            double u1 = ((i + 1) / 5.0) * 16.0;
            el.append(boxElement(5.55, yMin, 19.8, 10.45, yMax, 19.86, "y", angles[i],
                    face("north", u0, 0, u1, 16, 0) + ",\n        "
                            + face("south", u1, 0, u0, 16, 0)));
        }
        return wrapModelJson(texRef, null, el.toString());
    }

    /** Builds an airy razor-thin 225-degree Serene Crescent Ribbon + crisp leading edge bevel. */
    private static byte[] buildSereneSlashModel(String texRef) {
        StringBuilder el = new StringBuilder();
        String[] dirs = {"-X", "-X", "-X", "+Z", "+Z", "+Z", "+Z", "+Z", "+X", "+X", "+X"};
        double[] angles = {-22.5, 0.0, 22.5, -45.0, -22.5, 0.0, 22.5, 45.0, -22.5, 0.0, 22.5};
        for (int i = 0; i < 11; i++) {
            double u0 = (i / 11.0) * 16.0;
            double u1 = ((i + 1) / 11.0) * 16.0;
            double yOff = (i % 2) * 0.025;
            if (i > 0) el.append(",\n");
            switch (dirs[i]) {
                case "+Z" -> {
                    el.append(boxElement(3.9, 7.98 + yOff, 18.5, 12.1, 8.02 + yOff, 29.5, "y", angles[i],
                            face("up", u0, 16, u1, 0, 0) + ",\n        " + face("down", u0, 0, u1, 16, 0)));
                    el.append(",\n").append(boxElement(3.9, 7.40 + yOff, 29.25, 12.1, 8.60 + yOff, 29.45, "y", angles[i],
                            face("south", u0, 0.5, u1, 3.5, 0) + ",\n        " + face("north", u1, 0.5, u0, 3.5, 0)));
                }
                case "+X" -> {
                    el.append(boxElement(18.5, 7.98 + yOff, 3.9, 29.5, 8.02 + yOff, 12.1, "y", angles[i],
                            face("up", u0, 16, u1, 0, 270) + ",\n        " + face("down", u0, 0, u1, 16, 90)));
                    el.append(",\n").append(boxElement(29.25, 7.40 + yOff, 3.9, 29.45, 8.60 + yOff, 12.1, "y", angles[i],
                            face("east", u0, 0.5, u1, 3.5, 0) + ",\n        " + face("west", u1, 0.5, u0, 3.5, 0)));
                }
                default -> {
                    el.append(boxElement(-13.5, 7.98 + yOff, 3.9, -2.5, 8.02 + yOff, 12.1, "y", angles[i],
                            face("up", u0, 16, u1, 0, 90) + ",\n        " + face("down", u0, 0, u1, 16, 270)));
                    el.append(",\n").append(boxElement(-13.45, 7.40 + yOff, 3.9, -13.25, 8.60 + yOff, 12.1, "y", angles[i],
                            face("west", u0, 0.5, u1, 3.5, 0) + ",\n        " + face("east", u1, 0.5, u0, 3.5, 0)));
                }
            }
        }
        return wrapModelJson(texRef, null, el.toString());
    }

    /** Builds a sleek horizontal ground filigree ring plane strictly inside [-16, 32]. */
    private static byte[] buildGroundPlaneModel(String texRef, double halfSpan, double yPlane) {
        String el = boxElement(8.0 - halfSpan, yPlane, 8.0 - halfSpan, 8.0 + halfSpan, yPlane + 0.04, 8.0 + halfSpan, "y", 0.0,
                face("up", 0, 0, 16, 16, 0) + ",\n        " + face("down", 0, 0, 16, 16, 0));
        return wrapModelJson(texRef, null, el);
    }

    /** Builds a pinpoint 3D 4-ray diamond hit-glint model within [0, 16]. */
    private static byte[] buildSereneHitModel(String texRef) {
        StringBuilder el = new StringBuilder();
        for (double yAng : new double[]{0.0, 45.0, -45.0}) {
            if (el.length() > 0) el.append(",\n");
            el.append(boxElement(0.0, 0.0, 7.98, 16.0, 16.0, 8.02, "y", yAng,
                    face("north", 0, 0, 16, 16, 0) + ",\n        " + face("south", 0, 0, 16, 16, 0)));
        }
        el.append(",\n").append(boxElement(7.98, 0.0, 0.0, 8.02, 16.0, 16.0, "y", 0.0,
                face("east", 0, 0, 16, 16, 0) + ",\n        " + face("west", 0, 0, 16, 16, 0)));
        return wrapModelJson(texRef, null, el.toString());
    }

    /** Builds an ultra-slender Serene photon spear needle + 2 razor-thin hollow outer Mach rings. */
    private static byte[] buildSereneRibbonModel(String ribbonTex, String ringTex) {
        StringBuilder el = new StringBuilder();
        el.append(boxElement(7.97, 6.2, -10.0, 8.03, 9.8, 30.0, "z", 0.0,
                face("east", 16, 0, 0, 16, 0) + ",\n        " + face("west", 0, 0, 16, 16, 0)));
        el.append(",\n").append(boxElement(6.2, 7.97, -10.0, 9.8, 8.03, 30.0, "z", 0.0,
                face("up", 0, 0, 16, 16, 90) + ",\n        " + face("down", 0, 0, 16, 16, 270)));
        double[][] rings = {{-3.0, 14.0}, {11.0, 9.5}};
        for (double[] r : rings) {
            el.append(",\n").append(boxElementTex(8.0 - r[1], 8.0 - r[1], r[0], 8.0 + r[1], 8.0 + r[1], r[0] + 0.04,
                    "z", 0.0, faceTex("north", 0, 0, 16, 16, 0, "#t1") + ",\n        " + faceTex("south", 0, 0, 16, 16, 0, "#t1")));
        }
        return wrapModelJson(ribbonTex, ringTex, el.toString());
    }

    /** Builds an ultra-sleek Firefly photon dart along -8..24 Z. */
    private static byte[] buildSereneDartModel(String dartTex) {
        String el = boxElement(7.97, 6.4, -8.0, 8.03, 9.6, 24.0, "z", 0.0,
                face("east", 16, 0, 0, 16, 0) + ",\n        " + face("west", 0, 0, 16, 16, 0))
                + ",\n"
                + boxElement(6.4, 7.97, -8.0, 9.6, 8.03, 24.0, "z", 0.0,
                face("up", 0, 0, 16, 16, 90) + ",\n        " + face("down", 0, 0, 16, 16, 270));
        return wrapModelJson(dartTex, null, el);
    }

    private static byte[] wrapModelJson(String tex0, String tex1, String elements) {
        StringBuilder sb = new StringBuilder();
        sb.append("{\n  \"textures\": {\n    \"0\": \"").append(tex0).append("\"");
        if (tex1 != null) {
            sb.append(",\n    \"t1\": \"").append(tex1).append("\"");
        }
        sb.append("\n  },\n  \"elements\": [\n");
        sb.append(elements);
        sb.append("\n  ]\n}\n");
        return sb.toString().getBytes(StandardCharsets.UTF_8);
    }

    private static String boxElement(double x1, double y1, double z1, double x2, double y2, double z2,
            String axis, double angle, String faces) {
        return boxElementTex(x1, y1, z1, x2, y2, z2, axis, angle, faces);
    }

    private static String boxElementTex(double x1, double y1, double z1, double x2, double y2, double z2,
            String axis, double angle, String faces) {
        return String.format(Locale.ROOT,
                "    {\n"
                        + "      \"from\": [%.3f, %.3f, %.3f],\n"
                        + "      \"to\": [%.3f, %.3f, %.3f],\n"
                        + "      \"shade\": false,\n"
                        + "      \"rotation\": { \"origin\": [8, 8, 8], \"axis\": \"%s\", \"angle\": %.1f },\n"
                        + "      \"faces\": {\n"
                        + "        %s\n"
                        + "      }\n"
                        + "    }",
                x1, y1, z1, x2, y2, z2, axis, angle, faces);
    }

    private static String face(String dir, double u1, double v1, double u2, double v2, int rot) {
        return faceTex(dir, u1, v1, u2, v2, rot, "#0");
    }

    private static String faceTex(String dir, double u1, double v1, double u2, double v2, int rot, String texRef) {
        if (rot == 0) {
            return String.format(Locale.ROOT,
                    "\"%s\": { \"uv\": [%.3f, %.3f, %.3f, %.3f], \"texture\": \"%s\" }",
                    dir, u1, v1, u2, v2, texRef);
        }
        return String.format(Locale.ROOT,
                "\"%s\": { \"uv\": [%.3f, %.3f, %.3f, %.3f], \"rotation\": %d, \"texture\": \"%s\" }",
                dir, u1, v1, u2, v2, rot, texRef);
    }

    // ==================== Painterly Multi-Frame Texture Synthesis ====================

    /** Renders 6 sequential brushstroke frames (128x128) for Greatsword 225-deg crescent slash. */
    private static BufferedImage renderGreatswordSlashFrame(int frame) {
        int s = 128;
        BufferedImage img = new BufferedImage(s, s, BufferedImage.TYPE_INT_ARGB);

        // Sweep envelope: tip races across arc (u: 0->1), trailing edge chases & dissolves
        double[] headArr = {0.52, 0.88, 1.00, 1.02, 1.05, 1.08};
        double[] tailArr = {-0.05, 0.05, 0.14, 0.34, 0.56, 0.78};
        double[] dissolveArr = {0.00, 0.00, 0.06, 0.24, 0.48, 0.72};
        double head = headArr[frame];
        double tail = tailArr[frame];
        double erode = dissolveArr[frame];

        for (int y = 0; y < s; y++) {
            double v = y / (double) (s - 1); // 0 = outer sharp tip, 1 = inner hub
            for (int x = 0; x < s; x++) {
                double u = x / (double) (s - 1); // 0 = trailing wing, 1 = leading point

                // Directional anisotropic noise stretched along arc direction u
                double streak = fbm(u * 6.5 - frame * 0.4, v * 16.0, 101);
                double wisps = fbm(u * 14.0 + 3.1, v * 14.0 - frame * 0.5, 202);

                double span = Math.max(0.08, head - tail);
                double arcPos = (u - tail) / span; // 0 = tail, 1 = head
                if (arcPos <= 0.0 || arcPos >= 1.0) continue;

                // Sharp nose at head, long feathered taper at tail
                double arcEnv = Math.sin(Math.pow(arcPos, 0.75) * Math.PI);
                arcEnv = Math.pow(arcEnv, 0.65);

                // Crescent radial thickness tapers toward outer wing tips
                double bladeCenter = 0.22 + (1.0 - arcPos) * 0.10;
                double halfThick = 0.10 + Math.sin(arcPos * Math.PI) * 0.24;
                double distFromBlade = Math.abs(v - bladeCenter) / halfThick;
                if (distFromBlade >= 1.35) continue;

                // Striated energy plasma lines inside blade body
                double radialProfile = Math.max(0.0, 1.0 - distFromBlade);
                double energy = radialProfile * (0.68 + 0.48 * streak);
                double outerGlow = Math.max(0.0, 1.0 - Math.abs(v - bladeCenter) / (halfThick * 1.45));
                double intensity = Math.max(energy, outerGlow * 0.42) * arcEnv;

                // Edge tearing & spark erosion in later frames
                double threshold = erode * (1.15 - 0.55 * arcPos) + 0.16 * (1.0 - radialProfile);
                double val = intensity + (wisps - 0.5) * 0.42 - threshold;
                if (val <= 0.02) continue;

                // Multi-stop RPG palette: white-hot core -> ice cyan -> electric cyan -> violet wake,
                // with molten solar-gold highlights near leading edge (arcPos > 0.68)
                double norm = clamp01(val * 1.55);
                double leadGlow = clamp01((arcPos - 0.62) * 2.6) * clamp01(1.0 - Math.abs(v - bladeCenter) * 3.5);
                double r, g, b;
                if (norm > 0.72) {
                    r = 255;
                    g = 252;
                    b = 255;
                } else if (norm > 0.40) {
                    double t = (norm - 0.40) / 0.32;
                    r = lerp(56, 235, t);
                    g = lerp(189, 250, t);
                    b = lerp(248, 255, t);
                } else {
                    double t = norm / 0.40;
                    r = lerp(110, 56, t);
                    g = lerp(68, 189, t);
                    b = lerp(235, 248, t);
                }
                if (leadGlow > 0.05) {
                    r = lerp(r, 255, leadGlow * 0.85);
                    g = lerp(g, 215, leadGlow * 0.65);
                    b = lerp(b, 95, leadGlow * 0.55);
                }
                int a = (int) Math.round(clamp01(norm * 1.15) * 245.0);
                if (a >= 10) {
                    img.setRGB(x, y, argb(a, r, g, b));
                }
            }
        }
        return img;
    }

    /** Renders 3 rising jagged lava-crimson & white-gold ground shockwave crown textures (64x64). */
    private static BufferedImage renderShockwaveCrownFrame(int frame) {
        int s = 64;
        BufferedImage img = new BufferedImage(s, s, BufferedImage.TYPE_INT_ARGB);
        double fade = 1.0 - frame * 0.25;
        for (int y = 0; y < s; y++) {
            double v = y / (double) (s - 1); // 0 = top spike, 1 = ground base
            double invV = 1.0 - v;
            for (int x = 0; x < s; x++) {
                double u = x / (double) (s - 1);
                double petalShape = Math.sin(u * Math.PI); // Taper cleanly at edges to avoid flat box corners
                double edge = fbm(u * 10.0, v * 4.5 + frame * 0.7, 303);
                double spikeHeight = (0.32 + 0.56 * edge + 0.16 * Math.sin(u * Math.PI * 5.0)) * (0.45 + 0.55 * petalShape);
                if (invV > spikeHeight - frame * 0.16) continue;

                double baseGlow = Math.pow(clamp01(1.0 - invV / Math.max(0.08, spikeHeight)), 0.65) * fade * (0.35 + 0.65 * petalShape);
                double heat = clamp01(1.0 - invV * 1.35) * (0.65 + 0.35 * edge);
                double r = lerp(230, 255, heat);
                double g = lerp(34, 232, Math.pow(heat, 1.3));
                double b = lerp(68, 165, Math.pow(heat, 2.0));
                int a = (int) Math.round(clamp01(baseGlow * 1.35) * 245.0);
                if (a >= 10) img.setRGB(x, y, argb(a, r, g, b));
            }
        }
        return img;
    }

    /** Renders a hollow cracked molten crimson-gold circular ground shockwave ring (64x64). */
    private static BufferedImage renderShockwaveRingTexture() {
        int s = 64;
        BufferedImage img = new BufferedImage(s, s, BufferedImage.TYPE_INT_ARGB);
        double half = (s - 1) / 2.0;
        for (int y = 0; y < s; y++) {
            for (int x = 0; x < s; x++) {
                double dx = (x - half) / half;
                double dy = (y - half) / half;
                double r = Math.hypot(dx, dy);
                if (r > 0.96 || r < 0.54) continue;
                double ang = Math.atan2(dy, dx);
                double cracks = Math.pow(Math.abs(Math.cos(ang * 6.0 + fbm(dx * 5.0, dy * 5.0, 317) * 2.2)), 4.0);
                double band = clamp01(1.0 - Math.abs(r - 0.76) / 0.18);
                double val = band * (0.58 + 0.52 * cracks);
                if (val < 0.08) continue;
                double heat = clamp01((band - 0.50) * 2.0);
                double rC = lerp(225, 255, heat);
                double gC = lerp(32, 224, heat * 0.9);
                double bC = lerp(68, 128, heat * 0.75);
                img.setRGB(x, y, argb((int) (clamp01(val * 1.15) * 238), rC, gC, bC));
            }
        }
        return img;
    }

    /** Renders 5 frames (128x128) for Spear 3D supersonic lance (u=length -12..31, v=fin width). */
    private static BufferedImage renderSpearLanceFrame(int frame) {
        int s = 128;
        BufferedImage img = new BufferedImage(s, s, BufferedImage.TYPE_INT_ARGB);
        double head = Math.min(1.0, 0.65 + frame * 0.14);
        double tailDissolve = frame * 0.20;
        for (int y = 0; y < s; y++) {
            double v = y / (double) (s - 1);
            double distCenter = Math.abs(v - 0.5) * 2.0; // 0 = central shaft, 1 = outer fin
            for (int x = 0; x < s; x++) {
                double u = x / (double) (s - 1); // 0 = tail, 1 = tip (+Z)
                if (u > head || u < tailDissolve) continue;

                double normU = (u - tailDissolve) / Math.max(0.15, head - tailDissolve);
                // Conical spear silhouette: sharp needle at u=1, flared helical shock ribbons behind
                double maxR = 0.92 * Math.sin(Math.pow(1.0 - normU * 0.78, 0.8) * Math.PI * 0.5);
                maxR = Math.max(0.06, Math.min(0.95, (1.0 - u) * 0.85 + 0.14));
                double windRibbon = fbm(u * 9.0 - frame * 0.9, v * 12.0, 404);

                double coreFactor = clamp01(1.0 - distCenter / Math.max(0.06, maxR * 0.42));
                double wakeFactor = clamp01(1.0 - distCenter / maxR) * (0.45 + 0.7 * windRibbon);
                double alphaEnv = clamp01(Math.sin(normU * Math.PI) * 1.35) * (1.0 - frame * 0.16);
                double val = Math.max(coreFactor, wakeFactor * 0.72) * alphaEnv;
                if (val < 0.06) continue;

                double r = lerp(56, 255, coreFactor);
                double g = lerp(189, 252, coreFactor);
                double b = lerp(248, 255, coreFactor);
                if (windRibbon > 0.62 && coreFactor < 0.4) {
                    r = lerp(r, 168, 0.55);
                    g = lerp(g, 85, 0.55);
                    b = lerp(b, 247, 0.55);
                }
                int a = (int) Math.round(clamp01(val * 1.25) * 245.0);
                if (a >= 10) img.setRGB(x, y, argb(a, r, g, b));
            }
        }
        return img;
    }

    /** Renders a smooth luminous concentric sonic Mach shock ring (64x64). */
    private static BufferedImage renderMachRingTexture() {
        int s = 64;
        BufferedImage img = new BufferedImage(s, s, BufferedImage.TYPE_INT_ARGB);
        double half = (s - 1) / 2.0;
        for (int y = 0; y < s; y++) {
            for (int x = 0; x < s; x++) {
                double dx = (x - half) / half;
                double dy = (y - half) / half;
                double r = Math.hypot(dx, dy);
                if (r > 0.98 || r < 0.45) continue;
                double ang = Math.atan2(dy, dx);
                double n = fbm(Math.cos(ang) * 3.0 + 4.0, Math.sin(ang) * 3.0 + 4.0, 505);
                double ringDist = Math.abs(r - 0.78) / 0.18;
                double intensity = clamp01(1.0 - ringDist) * (0.65 + 0.45 * n);
                if (intensity < 0.06) continue;
                double core = clamp01((intensity - 0.45) * 1.8);
                int a = (int) Math.round(intensity * 225.0);
                img.setRGB(x, y, argb(a, lerp(56, 245, core), lerp(189, 252, core), lerp(248, 255, core)));
            }
        }
        return img;
    }

    /** Renders an 8-frame looping seamless helical violet-cyan rune stream + gold rune sparks (64 x 512). */
    private static BufferedImage renderStaffPillarStrip(int frames) {
        int w = 64;
        int h = w * frames;
        BufferedImage img = new BufferedImage(w, h, BufferedImage.TYPE_INT_ARGB);
        for (int f = 0; f < frames; f++) {
            double phase = f / (double) frames;
            for (int y = 0; y < w; y++) {
                double v = y / (double) (w - 1); // 0 = top, 1 = bottom
                double scrollV = (v + phase) % 1.0;
                // Smooth upper fade with glowing base connection into floor astrolabe seal
                double vertFade = clamp01(Math.pow(Math.sin(v * Math.PI * 0.92 + 0.08), 0.7) + (v > 0.72 ? (v - 0.72) * 1.4 : 0.0));
                for (int x = 0; x < w; x++) {
                    double u = x / (double) (w - 1);
                    double warp = periodicFbm(u * 4.0, scrollV * 4.0, 4, 606) * 0.35;
                    double helixA = Math.pow(Math.max(0.0, Math.sin((u * 2.0 + scrollV * 1.0) * Math.PI * 2.0 + warp)), 2.8);
                    double helixB = Math.pow(Math.max(0.0, Math.sin((u * 2.0 - scrollV * 1.0) * Math.PI * 2.0 - warp)), 3.6) * 0.78;
                    double sparkNode = Math.pow(Math.max(0.0, Math.sin((u * 4.0 + scrollV * 2.0) * Math.PI * 2.0)), 14.0)
                            * Math.pow(Math.max(0.0, Math.cos((scrollV * 3.0 - u * 2.0) * Math.PI * 2.0)), 6.0);
                    double aura = periodicFbm(u * 6.0, scrollV * 6.0, 6, 619) * 0.38;
                    double val = (Math.max(helixA, helixB) * 0.85 + aura + sparkNode * 0.95) * vertFade;
                    if (val < 0.14) continue;

                    double norm = clamp01((val - 0.14) * 1.65);
                    // Violet-indigo primary helix blended with electric cyan counter-helix & golden rune nodes
                    double cyanMix = clamp01((helixB - helixA * 0.5) * 1.4);
                    double r = lerp(lerp(152, 64, cyanMix), 255, norm * 0.72);
                    double g = lerp(lerp(68, 212, cyanMix), 232, norm * 0.82);
                    double b = lerp(lerp(248, 255, cyanMix), 255, norm * 0.65);
                    if (sparkNode > 0.25) {
                        r = lerp(r, 255, clamp01(sparkNode * 1.8));
                        g = lerp(g, 215, clamp01(sparkNode * 1.8));
                        b = lerp(b, 96, clamp01(sparkNode * 1.8));
                    }
                    int a = (int) Math.round(clamp01(norm * 1.15) * 238.0);
                    if (a >= 10) img.setRGB(x, f * w + y, argb(a, r, g, b));
                }
            }
        }
        return img;
    }

    /** Renders a glowing ground astrolabe seal (64x64) for Staff pillar base. */
    private static BufferedImage renderStaffSealTexture() {
        int s = 64;
        BufferedImage img = new BufferedImage(s, s, BufferedImage.TYPE_INT_ARGB);
        double half = (s - 1) / 2.0;
        for (int y = 0; y < s; y++) {
            for (int x = 0; x < s; x++) {
                double dx = (x - half) / half;
                double dy = (y - half) / half;
                double r = Math.hypot(dx, dy);
                if (r > 0.98) continue;
                double ang = Math.atan2(dy, dx);
                double ringOuter = clamp01(1.0 - Math.abs(r - 0.88) / 0.10);
                double ringInner = clamp01(1.0 - Math.abs(r - 0.52) / 0.08);
                double star = Math.pow(Math.max(0.0, Math.cos(ang * 4.0)), 6.0) * clamp01(1.0 - r);
                double val = Math.max(ringOuter, Math.max(ringInner * 0.9, star * 0.85));
                if (val < 0.08) continue;
                double rCol = lerp(168, 252, ringInner);
                double gCol = lerp(85, 211, ringInner);
                double bCol = lerp(247, 77, ringInner * 0.65);
                img.setRGB(x, y, argb((int) (val * 235), rCol, gCol, bCol));
            }
        }
        return img;
    }

    /** Renders 4 expanding multi-ray starburst explosion frames (128x128) with crisp incandescent gold/violet rays. */
    private static BufferedImage renderStaffNovaFrame(int frame) {
        int s = 128;
        BufferedImage img = new BufferedImage(s, s, BufferedImage.TYPE_INT_ARGB);
        double half = (s - 1) / 2.0;
        double ringRadius = 0.28 + frame * 0.21;
        double fade = 1.0 - frame * 0.18;
        for (int y = 0; y < s; y++) {
            for (int x = 0; x < s; x++) {
                double dx = (x - half) / half;
                double dy = (y - half) / half;
                double r = Math.hypot(dx, dy);
                if (r > 0.98) continue;
                double ang = Math.atan2(dy, dx);
                double spikes = Math.pow(Math.abs(Math.cos(ang * 4.0)), 6.0) * clamp01(1.0 - r * 0.78);
                double shock = clamp01(1.0 - Math.abs(r - ringRadius) / (0.12 + frame * 0.025));
                double n = fbm(dx * 5.0 + 5.0, dy * 5.0 + 5.0, 707 + frame);
                double core = frame <= 1 ? clamp01(1.0 - r / (0.38 - frame * 0.12)) : clamp01(1.0 - r / 0.14) * 0.5;
                double val = Math.max(core, Math.max(spikes * 1.05, shock * 0.95)) * (0.72 + 0.38 * n) * fade;
                if (val < 0.06) continue;
                double goldCore = clamp01(core * 1.2 + Math.pow(spikes, 2.0) * (1.0 - r) * 0.75);
                double rC = lerp(168, 255, Math.max(goldCore, shock * 0.55));
                double gC = lerp(72, 232, Math.max(goldCore, shock * 0.45));
                double bC = lerp(248, 255, clamp01(shock * 0.65 + (1.0 - goldCore) * 0.2));
                if (goldCore > 0.65) {
                    rC = 255; gC = 242; bC = 195;
                }
                img.setRGB(x, y, argb((int) (clamp01(val * 1.25) * 244), rC, gC, bC));
            }
        }
        return img;
    }

    /** Renders a crisp 6-point emerald-gold muzzle flash + thin outer arcane reticle (64x64). */
    private static BufferedImage renderCrossbowMuzzleTexture() {
        int s = 64;
        BufferedImage img = new BufferedImage(s, s, BufferedImage.TYPE_INT_ARGB);
        double half = (s - 1) / 2.0;
        for (int y = 0; y < s; y++) {
            for (int x = 0; x < s; x++) {
                double dx = (x - half) / half;
                double dy = (y - half) / half;
                double r = Math.hypot(dx, dy);
                if (r > 0.96) continue;
                double ang = Math.atan2(dy, dx);
                double rays = Math.pow(Math.abs(Math.cos(ang * 3.0)), 8.0) * clamp01(1.0 - r);
                double reticle = clamp01(1.0 - Math.abs(r - 0.76) / 0.08) * 0.75;
                double core = clamp01(1.0 - r / 0.32);
                double val = Math.max(core, Math.max(rays, reticle));
                if (val < 0.06) continue;
                double mix = clamp01(core + rays * 0.4);
                img.setRGB(x, y, argb((int) (clamp01(val) * 242), lerp(40, 255, mix), lerp(225, 248, mix), lerp(195, 165, mix)));
            }
        }
        return img;
    }

    /** Renders a 4-frame pulsing 3D crossbow sleek plasma needle texture (64 x 256). */
    private static BufferedImage renderCrossbowBoltStrip(int frames) {
        int w = 64;
        int h = w * frames;
        BufferedImage img = new BufferedImage(w, h, BufferedImage.TYPE_INT_ARGB);
        for (int f = 0; f < frames; f++) {
            double pulse = 0.88 + 0.12 * Math.sin(f * Math.PI * 0.5);
            for (int y = 0; y < w; y++) {
                double distCenter = Math.abs(y / (double) (w - 1) - 0.5) * 2.0;
                for (int x = 0; x < w; x++) {
                    double u = x / (double) (w - 1); // 0=tail, 1=head
                    double widthAtU = (u > 0.76) ? (1.0 - u) / 0.24 * 0.62 : (0.10 + u * 0.44);
                    double profile = clamp01(1.0 - distCenter / Math.max(0.04, widthAtU));
                    double wake = fbm(u * 8.0 - f * 0.7, y / (double) w * 10.0, 808);
                    double val = profile * (0.72 + 0.36 * wake) * pulse * Math.pow(u, 0.28);
                    if (val < 0.06) continue;
                    double core = clamp01((profile - 0.42) * 2.1);
                    img.setRGB(x, f * w + y,
                            argb((int) (clamp01(val * 1.25) * 248), lerp(40, 255, core), lerp(230, 252, core), lerp(195, 225, core)));
                }
            }
        }
        return img;
    }

    /** Renders a faceted amethyst star-crystal head & glowing comet wake (64x64). */
    private static BufferedImage renderStaffCrystalTexture() {
        int s = 64;
        BufferedImage img = new BufferedImage(s, s, BufferedImage.TYPE_INT_ARGB);
        for (int y = 0; y < s; y++) {
            double distCenter = Math.abs(y / (double) (s - 1) - 0.5) * 2.0;
            for (int x = 0; x < s; x++) {
                double u = x / (double) (s - 1); // 0=comet tail, 1=crystal tip
                double crystalWidth = (u >= 0.62)
                        ? ((u <= 0.76) ? (u - 0.50) * 2.8 : (1.0 - u) / 0.24 * 0.75)
                        : (0.08 + u * 0.36);
                double profile = clamp01(1.0 - distCenter / Math.max(0.04, crystalWidth));
                double facet = 0.75 + 0.25 * Math.sin((u * 14.0 + distCenter * 6.0));
                double val = profile * facet * (u >= 0.55 ? 1.0 : Math.pow(u / 0.55, 0.65));
                if (val < 0.06) continue;
                double core = clamp01((profile - 0.45) * 2.0);
                double r = lerp(168, 255, core);
                double g = lerp(85, 240, core);
                double b = lerp(247, 255, core);
                if (u > 0.70 && core > 0.65) {
                    r = 255; g = 235; b = 205;
                }
                img.setRGB(x, y, argb((int) (clamp01(val * 1.2) * 246), r, g, b));
            }
        }
        return img;
    }

    /** Renders a sharp 6-ray white-gold & cyan hit-confirm impact spark flash (64x64). */
    private static BufferedImage renderHitSparkTexture() {
        int s = 64;
        BufferedImage img = new BufferedImage(s, s, BufferedImage.TYPE_INT_ARGB);
        double half = (s - 1) / 2.0;
        for (int y = 0; y < s; y++) {
            for (int x = 0; x < s; x++) {
                double dx = (x - half) / half;
                double dy = (y - half) / half;
                double r = Math.hypot(dx, dy);
                if (r > 0.96) continue;
                double ang = Math.atan2(dy, dx);
                double rays = Math.pow(Math.abs(Math.cos(ang * 3.0)), 10.0) * clamp01(1.0 - r * 0.92);
                double diag = Math.pow(Math.abs(Math.sin(ang * 2.0)), 14.0) * clamp01(1.0 - r * 1.1) * 0.8;
                double core = clamp01(1.0 - r / 0.34);
                double val = Math.max(core, Math.max(rays, diag));
                if (val < 0.06) continue;
                double white = clamp01(core * 1.3 + rays * 0.35);
                double rC = lerp(70, 255, white);
                double gC = lerp(215, 238, white);
                double bC = lerp(255, 168, clamp01(white * 0.9));
                if (core > 0.55) {
                    rC = 255; gC = 252; bC = 235;
                }
                img.setRGB(x, y, argb((int) (clamp01(val * 1.2) * 248), rC, gC, bC));
            }
        }
        return img;
    }

    /** Renders a curved golden-emerald honeycomb Aegis barrier texture (64x64). */
    private static BufferedImage renderParryAegisTexture() {
        int s = 64;
        BufferedImage img = new BufferedImage(s, s, BufferedImage.TYPE_INT_ARGB);
        double half = (s - 1) / 2.0;
        for (int y = 0; y < s; y++) {
            for (int x = 0; x < s; x++) {
                double dx = (x - half) / half;
                double dy = (y - half) / half;
                // Shield silhouette: rounded octagon/kite profile
                double shieldDist = Math.max(Math.abs(dx) * 1.05, Math.abs(dy) * 0.95) * 0.72 + Math.hypot(dx, dy) * 0.32;
                if (shieldDist > 0.96) continue;

                // Honeycomb hex-cell edge pattern
                double hx = (dx + 1.0) * 4.5;
                double hy = (dy + 1.0) * 5.2;
                int row = (int) Math.floor(hy);
                double cx = (hx - Math.floor(hx)) - 0.5 + ((row & 1) == 1 ? 0.5 : 0.0);
                if (cx > 0.5) cx -= 1.0;
                double cy = (hy - Math.floor(hy)) - 0.5;
                double hexEdge = clamp01((Math.hypot(cx, cy) - 0.34) * 5.0);

                double border = clamp01(1.0 - Math.abs(shieldDist - 0.87) / 0.09);
                double crest = Math.pow(clamp01(1.0 - Math.hypot(dx, dy) / 0.55), 1.6) * 0.55;
                double val = Math.max(border, Math.max(crest, hexEdge * 0.65 * clamp01(1.0 - shieldDist * 0.5)));
                if (val < 0.08) continue;

                double goldMix = clamp01(border * 1.2 + crest * 0.5);
                double r = lerp(24, 255, goldMix);
                double g = lerp(225, 220, goldMix);
                double b = lerp(175, 96, goldMix);
                int a = (int) Math.round(clamp01(border * 0.95 + hexEdge * 0.55 + crest * 0.45) * 235.0);
                if (a >= 10) img.setRGB(x, y, argb(a, r, g, b));
            }
        }
        return img;
    }

    // ==================== Serene Filigree Texture Suite (>80% Negative Space) ====================

    /** Renders 3 razor-thin calligraphic moon-white & champagne-gold slash frames (128x128). */
    private static BufferedImage renderSereneSlashFrame(int frame) {
        int s = 128;
        BufferedImage img = new BufferedImage(s, s, BufferedImage.TYPE_INT_ARGB);
        double head = (frame == 0) ? 0.72 : (frame == 1 ? 1.00 : 1.04);
        double tail = (frame == 0) ? 0.02 : (frame == 1 ? 0.16 : 0.44);
        double erode = (frame == 2) ? 0.52 : 0.0;
        for (int y = 0; y < s; y++) {
            double v = y / (double) (s - 1); // 0 = outer sharp rim, 1 = inner center
            for (int x = 0; x < s; x++) {
                double u = x / (double) (s - 1);
                double arcPos = (u - tail) / Math.max(0.1, head - tail);
                if (arcPos <= 0.0 || arcPos >= 1.0) continue;

                double bladeV = 0.11 + 0.04 * (1.0 - arcPos);
                double edgeDist = Math.abs(v - bladeV);
                // Razor-sharp 2-3px core + delicate twilight calligraphy ribbon behind (~85% empty)
                double coreEdge = clamp01(1.0 - edgeDist / 0.045);
                double trailRibbon = (v > bladeV) ? clamp01(1.0 - (v - bladeV) / 0.16) * 0.45 : 0.0;
                double arcEnv = Math.pow(Math.sin(arcPos * Math.PI), 0.55);
                double wisps = fbm(u * 10.0, v * 14.0 - frame * 0.5, 911);
                double val = Math.max(coreEdge, trailRibbon * (0.5 + 0.7 * wisps)) * arcEnv - erode * (1.0 - coreEdge) * 0.65;
                if (val < 0.08) continue;

                double hot = clamp01(coreEdge * 1.2 + clamp01(arcPos - 0.65) * 0.5);
                double r = lerp(110, 255, hot);
                double g = lerp(212, 248, hot);
                double b = lerp(252, 224, hot * 0.65);
                if (arcPos > 0.72 && coreEdge > 0.45) {
                    r = 255; g = 236; b = 176; // Warm champagne-gold tip gleam
                }
                int a = (int) Math.round(clamp01(val * 1.15) * (frame == 2 ? 175.0 : 235.0));
                if (a >= 10) img.setRGB(x, y, argb(a, r, g, b));
            }
        }
        return img;
    }

    /** Renders an ultra-fine ground filigree astrolabe double ring (>85% negative space, 128x128). */
    private static BufferedImage renderSereneSealTexture() {
        int s = 128;
        BufferedImage img = new BufferedImage(s, s, BufferedImage.TYPE_INT_ARGB);
        double half = (s - 1) / 2.0;
        for (int y = 0; y < s; y++) {
            for (int x = 0; x < s; x++) {
                double dx = (x - half) / half;
                double dy = (y - half) / half;
                double r = Math.hypot(dx, dy);
                if (r > 0.98) continue;
                double ang = Math.atan2(dy, dx);
                double outerHair = clamp01(1.0 - Math.abs(r - 0.90) / 0.030);
                double innerHair = clamp01(1.0 - Math.abs(r - 0.74) / 0.025);
                double ticks = (r > 0.75 && r < 0.89)
                        ? Math.pow(Math.abs(Math.cos(ang * 8.0)), 24.0) * 0.75
                        : 0.0;
                double compass = (r > 0.42 && r < 0.95)
                        ? Math.pow(Math.max(0.0, Math.cos(ang * 4.0)), 32.0) * clamp01(1.0 - Math.abs(r - 0.82) / 0.14)
                        : 0.0;
                double val = Math.max(outerHair, Math.max(innerHair * 0.85, Math.max(ticks, compass)));
                if (val < 0.08) continue;

                double gold = clamp01(outerHair + compass * 0.8);
                double rCol = lerp(125, 253, gold);
                double gCol = lerp(211, 232, gold);
                double bCol = lerp(252, 168, gold * 0.85);
                img.setRGB(x, y, argb((int) (clamp01(val) * 218), rCol, gCol, bCol));
            }
        }
        return img;
    }

    /** Renders a counter-rotating pale ice-cyan geometric inscribed diamond/octagram ring (96x96). */
    private static BufferedImage renderSereneHaloTexture() {
        int s = 96;
        BufferedImage img = new BufferedImage(s, s, BufferedImage.TYPE_INT_ARGB);
        double half = (s - 1) / 2.0;
        for (int y = 0; y < s; y++) {
            for (int x = 0; x < s; x++) {
                double dx = (x - half) / half;
                double dy = (y - half) / half;
                double r = Math.hypot(dx, dy);
                if (r > 0.98) continue;
                double ring = clamp01(1.0 - Math.abs(r - 0.62) / 0.028);
                double diamondA = clamp01(1.0 - Math.abs((Math.abs(dx) + Math.abs(dy)) - 0.84) / 0.032);
                double diamondB = clamp01(1.0 - Math.abs(Math.max(Math.abs(dx), Math.abs(dy)) - 0.59) / 0.026);
                double val = Math.max(ring, Math.max(diamondA * 0.85, diamondB * 0.78));
                if (val < 0.08) continue;
                img.setRGB(x, y, argb((int) (clamp01(val) * 205), lerp(125, 240, ring * 0.6), lerp(225, 249, ring * 0.6), 255));
            }
        }
        return img;
    }

    /** Renders a 90% hollow hairline luminous shock-ring for clean pulse/Mach accents (64x64). */
    private static BufferedImage renderSereneBloomTexture() {
        int s = 64;
        BufferedImage img = new BufferedImage(s, s, BufferedImage.TYPE_INT_ARGB);
        double half = (s - 1) / 2.0;
        for (int y = 0; y < s; y++) {
            for (int x = 0; x < s; x++) {
                double dx = (x - half) / half;
                double dy = (y - half) / half;
                double r = Math.hypot(dx, dy);
                double hairline = clamp01(1.0 - Math.abs(r - 0.88) / 0.065);
                if (hairline < 0.08) continue;
                double bright = clamp01((hairline - 0.4) * 1.7);
                img.setRGB(x, y, argb((int) (hairline * 215), lerp(155, 255, bright), lerp(235, 248, bright), lerp(255, 215, bright * 0.6)));
            }
        }
        return img;
    }

    /** Renders a pinpoint 4-point diamond star glint (64x64). */
    private static BufferedImage renderSereneHitTexture() {
        int s = 64;
        BufferedImage img = new BufferedImage(s, s, BufferedImage.TYPE_INT_ARGB);
        double half = (s - 1) / 2.0;
        for (int y = 0; y < s; y++) {
            for (int x = 0; x < s; x++) {
                double dx = (x - half) / half;
                double dy = (y - half) / half;
                double r = Math.hypot(dx, dy);
                if (r > 0.94) continue;
                double ang = Math.atan2(dy, dx);
                double rays = Math.pow(Math.abs(Math.cos(ang * 2.0)), 18.0) * clamp01(1.0 - r * 0.95);
                double core = clamp01(1.0 - r / 0.16);
                double val = Math.max(core, rays);
                if (val < 0.08) continue;
                double warm = clamp01(core + rays * 0.35);
                img.setRGB(x, y, argb((int) (val * 240), lerp(135, 255, warm), lerp(228, 244, warm), lerp(255, 198, warm)));
            }
        }
        return img;
    }

    /** Renders a hollow-center filigree Aegis frame: 100% clear inside r<0.72, gold-jade bevel border only (64x64). */
    private static BufferedImage renderSereneAegisTexture() {
        int s = 64;
        BufferedImage img = new BufferedImage(s, s, BufferedImage.TYPE_INT_ARGB);
        double half = (s - 1) / 2.0;
        for (int y = 0; y < s; y++) {
            for (int x = 0; x < s; x++) {
                double dx = (x - half) / half;
                double dy = (y - half) / half;
                double shieldDist = Math.max(Math.abs(dx) * 1.05, Math.abs(dy) * 0.95) * 0.72 + Math.hypot(dx, dy) * 0.32;
                if (shieldDist > 0.96 || shieldDist < 0.70) continue; // Strictly clear center for 100% crosshair clarity

                double border = clamp01(1.0 - Math.abs(shieldDist - 0.90) / 0.055);
                double rimHex = clamp01(1.0 - Math.abs(shieldDist - 0.79) / 0.045)
                        * (0.45 + 0.55 * Math.pow(Math.abs(Math.sin(Math.atan2(dy, dx) * 6.0)), 4.0));
                double val = Math.max(border, rimHex * 0.65);
                if (val < 0.08) continue;

                double gold = clamp01(border * 1.25);
                img.setRGB(x, y, argb((int) (clamp01(val) * 228), lerp(110, 253, gold), lerp(231, 224, gold), lerp(183, 130, gold)));
            }
        }
        return img;
    }

    /** Renders a razor-slender photon needle/dart texture along u=0..1 (64x64). */
    private static BufferedImage renderSereneNeedleTexture(boolean isSpearRibbon) {
        int s = 64;
        BufferedImage img = new BufferedImage(s, s, BufferedImage.TYPE_INT_ARGB);
        for (int y = 0; y < s; y++) {
            double distCenter = Math.abs(y / (double) (s - 1) - 0.5) * 2.0;
            for (int x = 0; x < s; x++) {
                double u = x / (double) (s - 1);
                double halfW = (u > 0.75) ? (1.0 - u) / 0.25 * 0.42 : (0.06 + u * 0.28);
                double prof = clamp01(1.0 - distCenter / Math.max(0.03, halfW));
                double tailFade = Math.pow(u, isSpearRibbon ? 0.55 : 0.40);
                double val = prof * tailFade;
                if (val < 0.08) continue;
                double core = clamp01((prof - 0.52) * 2.1);
                double r = isSpearRibbon ? lerp(110, 255, core) : lerp(245, 255, core);
                double g = isSpearRibbon ? lerp(220, 250, core) : lerp(205, 245, core);
                double b = isSpearRibbon ? lerp(255, 255, core) : lerp(120, 220, core);
                img.setRGB(x, y, argb((int) (clamp01(val * 1.2) * 238), r, g, b));
            }
        }
        return img;
    }

    // ==================== Deterministic Smooth Noise & Color Math ====================

    private static double periodicFbm(double x, double y, int period, int seed) {
        double sum = 0.0;
        double amp = 0.5;
        double freq = 1.0;
        for (int oct = 0; oct < 2; oct++) {
            sum += amp * periodicValueNoise(x * freq, y * freq, period * (1 << oct), seed + oct * 31);
            freq *= 2.0;
            amp *= 0.5;
        }
        return sum;
    }

    private static double periodicValueNoise(double x, double y, int period, int seed) {
        int ix = (int) Math.floor(x);
        int iy = (int) Math.floor(y);
        double fx = x - ix;
        double fy = y - iy;
        double ux = fx * fx * (3.0 - 2.0 * fx);
        double uy = fy * fy * (3.0 - 2.0 * fy);
        int ix0 = Math.floorMod(ix, period);
        int ix1 = Math.floorMod(ix + 1, period);
        int iy0 = Math.floorMod(iy, period);
        int iy1 = Math.floorMod(iy + 1, period);
        double nx0 = hash2(ix0, iy0, seed) + (hash2(ix1, iy0, seed) - hash2(ix0, iy0, seed)) * ux;
        double nx1 = hash2(ix0, iy1, seed) + (hash2(ix1, iy1, seed) - hash2(ix0, iy1, seed)) * ux;
        return nx0 + (nx1 - nx0) * uy;
    }

    private static double fbm(double x, double y, int seed) {
        double sum = 0.0;
        double amp = 0.5;
        double freq = 1.0;
        for (int oct = 0; oct < 3; oct++) {
            sum += amp * valueNoise(x * freq, y * freq, seed + oct * 31);
            freq *= 2.05;
            amp *= 0.5;
        }
        return sum;
    }

    private static double valueNoise(double x, double y, int seed) {
        int ix = (int) Math.floor(x);
        int iy = (int) Math.floor(y);
        double fx = x - ix;
        double fy = y - iy;
        double ux = fx * fx * (3.0 - 2.0 * fx);
        double uy = fy * fy * (3.0 - 2.0 * fy);
        double n00 = hash2(ix, iy, seed);
        double n10 = hash2(ix + 1, iy, seed);
        double n01 = hash2(ix, iy + 1, seed);
        double n11 = hash2(ix + 1, iy + 1, seed);
        double nx0 = n00 + (n10 - n00) * ux;
        double nx1 = n01 + (n11 - n01) * ux;
        return nx0 + (nx1 - nx0) * uy;
    }

    private static double hash2(int x, int y, int seed) {
        int h = x * 374761393 + y * 668265263 + seed * 1442695041;
        h = (h ^ (h >>> 13)) * 1274126177;
        h = h ^ (h >>> 16);
        return (h & 0x7FFFFFFF) / (double) 0x7FFFFFFF;
    }

    private static double lerp(double a, double b, double t) {
        return a + (b - a) * clamp01(t);
    }

    private static double clamp01(double v) {
        return Math.max(0.0, Math.min(1.0, v));
    }

    private static int argb(int a, double r, double g, double b) {
        int ia = Math.max(0, Math.min(255, a));
        int ir = Math.max(0, Math.min(255, (int) Math.round(r)));
        int ig = Math.max(0, Math.min(255, (int) Math.round(g)));
        int ib = Math.max(0, Math.min(255, (int) Math.round(b)));
        return (ia << 24) | (ir << 16) | (ig << 8) | ib;
    }
}
