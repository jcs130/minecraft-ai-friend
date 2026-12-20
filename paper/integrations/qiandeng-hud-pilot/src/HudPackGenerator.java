package org.qiandengji.hudpilot;

import java.awt.AlphaComposite;
import java.awt.BasicStroke;
import java.awt.Color;
import java.awt.Font;
import java.awt.FontMetrics;
import java.awt.GradientPaint;
import java.awt.Graphics2D;
import java.awt.Polygon;
import java.awt.RenderingHints;
import java.awt.geom.Arc2D;
import java.awt.geom.Area;
import java.awt.geom.Ellipse2D;
import java.awt.geom.Rectangle2D;
import java.awt.geom.RoundRectangle2D;
import java.awt.image.BufferedImage;
import java.awt.image.IndexColorModel;
import java.awt.image.WritableRaster;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.MessageDigest;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.zip.Deflater;
import java.util.zip.ZipEntry;
import java.util.zip.ZipOutputStream;
import javax.imageio.IIOImage;
import javax.imageio.ImageIO;
import javax.imageio.ImageWriteParam;
import javax.imageio.ImageWriter;
import javax.imageio.stream.ImageOutputStream;

/**
 * Generates a pure-vanilla 1.21.1 server resource pack (< 200 KB, zero client mods)
 * combining authentic SAO Aincrad layout proportions with Qiandeng Cloud City's
 * High-Tech Arcane-Fantasy visual language (smoked astral crystal, glowing cyan
 * astrolabe geometry, molten arcane gold highlights, and a 240x240 rotating magic circle).
 */
public final class HudPackGenerator {
    private static final int HUD_W = 460;
    private static final int HUD_H = 104;
    private static final int TGT_W = 380;
    private static final int TGT_H = 64;
    private static final int BAR_W = 508;
    private static final int BAR_H = 48;
    private static final int GUI_W = 688;
    private static final int GUI_H = 444;
    private static final int HOLO_W = 460;
    private static final int HOLO_H = 300;
    private static final int CIRCLE_S = 240;
    private static final String CH_SET =
            "0123456789/ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz:.- ";

    private static final Color ARCANE_BG_OPAQUE = new Color(14, 23, 41);
    private static final Color ARCANE_CARD_OPAQUE = new Color(18, 29, 52);
    private static final Color ARCANE_FOOTER_OPAQUE = new Color(16, 26, 46);
    private static final Color ARCANE_TRAY_OPAQUE = new Color(22, 35, 62);
    private static final Color ARCANE_CYAN = new Color(56, 189, 248);
    private static final Color ARCANE_ICE = new Color(186, 230, 253);
    private static final Color ARCANE_GOLD = new Color(245, 158, 11);
    private static final Color ARCANE_GOLD_BRIGHT = new Color(252, 211, 77);
    private static final Color ARCANE_VIOLET = new Color(168, 85, 247);
    private static final Color ARCANE_MUTED = new Color(148, 163, 184);
    private static final Color ARCANE_TEXT = new Color(241, 245, 249);
    private static final Color ARCANE_DIVIDER = new Color(51, 65, 85);

    private final Font uiFontBold;
    private final Font uiFontPlain;
    private final Font monoFontBold;
    private final Font condensedFont;

    private HudPackGenerator() {
        String cjkFamily = pickFont("PingFang SC", "Hiragino Sans GB", "Heiti SC", "SansSerif");
        String monoFamily = pickFont("Menlo", "Monaco", "Avenir Next", "Monospaced");
        String condFamily = pickFont("Avenir Next Condensed", "DIN Condensed", "Helvetica Neue", "Menlo");
        this.uiFontBold = new Font(cjkFamily, Font.BOLD, 16);
        this.uiFontPlain = new Font(cjkFamily, Font.PLAIN, 14);
        this.monoFontBold = new Font(monoFamily, Font.BOLD, 15);
        this.condensedFont = new Font(condFamily, Font.BOLD, 16);
    }

    public static void main(String[] args) throws Exception {
        if (args.length < 1) {
            throw new IllegalArgumentException("Usage: HudPackGenerator <output.zip>");
        }
        Path out = Path.of(args[0]);
        Files.createDirectories(out.toAbsolutePath().getParent());
        HudPackGenerator gen = new HudPackGenerator();
        byte[] zipBytes = gen.buildZip();
        Files.write(out, zipBytes);
        MessageDigest sha1 = MessageDigest.getInstance("SHA-1");
        StringBuilder hex = new StringBuilder();
        for (byte b : sha1.digest(zipBytes)) {
            hex.append(String.format("%02x", b & 0xFF));
        }
        System.out.printf("Generated %s (%d bytes, %.1f KB, sha1=%s)%n",
                out, zipBytes.length, zipBytes.length / 1024.0, hex);
    }

    private static String pickFont(String... candidates) {
        String[] available = java.awt.GraphicsEnvironment
                .getLocalGraphicsEnvironment()
                .getAvailableFontFamilyNames();
        for (String want : candidates) {
            for (String has : available) {
                if (has.equalsIgnoreCase(want)) {
                    return has;
                }
            }
        }
        return "SansSerif";
    }

    private byte[] buildZip() throws IOException {
        Map<String, byte[]> files = new LinkedHashMap<>();
        files.put("pack.mcmeta", jsonBytes("""
                {
                  "pack": {
                    "pack_format": 34,
                    "description": "Qiandeng Cloud City Serene Arcane x SAO UI + 3D VFX (Zero Mod)"
                  }
                }
                """));

        // 1. Core shader for top-left anchoring & shadow discard on custom color tags
        files.put("assets/minecraft/shaders/core/rendertype_text.vsh", buildVertexShader());

        // 1b. Silence vanilla "Inventory" label in custom 54-slot chest GUIs
        byte[] hideInvLang = jsonBytes("{\n  \"container.inventory\": \"\"\n}\n");
        files.put("assets/minecraft/lang/en_us.json", hideInvLang);
        files.put("assets/minecraft/lang/zh_cn.json", hideInvLang);
        files.put("assets/minecraft/lang/zh_tw.json", hideInvLang);

        // 2. Vanilla bossbar (WHITE), heart/armor cleanup, and arcane circular hotbar
        byte[] clear1x1 = pngBytes(clearImage(1, 1));
        files.put("assets/minecraft/textures/gui/sprites/boss_bar/white_background.png", clear1x1);
        files.put("assets/minecraft/textures/gui/sprites/boss_bar/white_progress.png", clear1x1);
        for (String heart : new String[]{
                "container", "container_blinking", "full", "full_blinking",
                "half", "half_blinking", "absorbing_full", "absorbing_half"}) {
            files.put("assets/minecraft/textures/gui/sprites/hud/heart/" + heart + ".png", clear1x1);
        }
        for (String armor : new String[]{"armor_empty", "armor_half", "armor_full"}) {
            files.put("assets/minecraft/textures/gui/sprites/hud/" + armor + ".png", clear1x1);
        }
        byte[] foodEmpty = pngBytes(renderFoodCrystal(0));
        byte[] foodHalf = pngBytes(renderFoodCrystal(1));
        byte[] foodFull = pngBytes(renderFoodCrystal(2));
        for (String suffix : new String[]{"", "_hunger"}) {
            files.put("assets/minecraft/textures/gui/sprites/hud/food_empty" + suffix + ".png", foodEmpty);
            files.put("assets/minecraft/textures/gui/sprites/hud/food_half" + suffix + ".png", foodHalf);
            files.put("assets/minecraft/textures/gui/sprites/hud/food_full" + suffix + ".png", foodFull);
        }
        files.put("assets/minecraft/textures/gui/sprites/hud/experience_bar_background.png",
                pngBytes(renderXpConduit(false)));
        files.put("assets/minecraft/textures/gui/sprites/hud/experience_bar_progress.png",
                pngBytes(renderXpConduit(true)));
        files.put("assets/minecraft/textures/gui/sprites/hud/hotbar.png", pngBytes(renderHotbar()));
        files.put("assets/minecraft/textures/gui/sprites/hud/hotbar_selection.png",
                pngBytes(renderHotbarSelection()));

        // 3. Space provider
        files.put("assets/minecraft/font/space.json", buildSpaceFont());

        // 4. HUD images & hud.json font mapping (each tile <= 256x256)
        Map<String, FontEntry> fontEntries = new LinkedHashMap<>();

        // \uE001\uE002 : Smoked Astral Crystal SAO Chassis (2x1 tiles of 230x104 -> 231 GUI px)
        putGridImage(files, fontEntries, "qiandeng:hud/chassis.png", renderChassis(),
                1, 2, 52, 7, new String[]{"\uE001\uE002"});

        // \uE100..\uE129 : 21 Stepped-notch plasma HP bars
        for (int i = 0; i <= 20; i++) {
            char cL = (char) ('\uE100' + i * 2);
            char cR = (char) ('\uE101' + i * 2);
            putGridImage(files, fontEntries, String.format("qiandeng:hud/hp_%02d.png", i * 5),
                    renderHpBar(i / 20.0), 1, 2, 52, 7, new String[]{"" + cL + cR}, 48);
        }

        // \uE200..\uE215 : 11 Arcane cyan-violet stamina bars
        for (int i = 0; i <= 10; i++) {
            char cL = (char) ('\uE200' + i * 2);
            char cR = (char) ('\uE201' + i * 2);
            putGridImage(files, fontEntries, String.format("qiandeng:hud/stamina_%02d.png", i * 10),
                    renderStaminaBar(i / 10.0), 1, 2, 52, 7, new String[]{"" + cL + cR}, 32);
        }

        // \uE300..\uE313 : 10 lower diamond-rune status pills (blessings, combat alerts, micro-events, low stamina)
        putGridImage(files, fontEntries, "qiandeng:hud/pill_green.png",
                renderStatusPill(new Color(94, 234, 212), "星矿赐福  ·  采矿双倍暴击 +15% · 星泉广场"),
                1, 2, 52, 7, new String[]{"\uE300\uE301"}, 48);
        putGridImage(files, fontEntries, "qiandeng:hud/pill_yellow.png",
                renderStatusPill(new Color(252, 211, 77), "连击蓄势  ·  主动战技冷却中"),
                1, 2, 52, 7, new String[]{"\uE302\uE303"}, 48);
        putGridImage(files, fontEntries, "qiandeng:hud/pill_red.png",
                renderStatusPill(new Color(251, 113, 133), "遁影披风触发  ·  移速+25% 危急警报"),
                1, 2, 52, 7, new String[]{"\uE304\uE305"}, 48);
        putGridImage(files, fontEntries, "qiandeng:hud/pill_parry.png",
                renderStatusPill(new Color(16, 185, 129), "完美盾反  ·  护壁生辉 减伤15%"),
                1, 2, 52, 7, new String[]{"\uE306\uE307"}, 48);
        putGridImage(files, fontEntries, "qiandeng:hud/pill_fish.png",
                renderStatusPill(new Color(56, 189, 248), "溪风赐福  ·  钓鱼稀有与大尺寸 +15%"),
                1, 2, 52, 7, new String[]{"\uE308\uE309"}, 48);
        putGridImage(files, fontEntries, "qiandeng:hud/pill_feather.png",
                renderStatusPill(new Color(186, 230, 253), "轻羽赐福  ·  野外移速 +8% · 跃云就绪"),
                1, 2, 52, 7, new String[]{"\uE30A\uE30B"}, 48);
        putGridImage(files, fontEntries, "qiandeng:hud/pill_blade.png",
                renderStatusPill(new Color(253, 230, 138), "锋芒赐福  ·  巡逻怪与微事件掉率 +15%"),
                1, 2, 52, 7, new String[]{"\uE30C\uE30D"}, 48);
        putGridImage(files, fontEntries, "qiandeng:hud/pill_meteor.png",
                renderStatusPill(new Color(192, 132, 252), "公共微事件  ·  星辉陨落 晶矿谷进行中"),
                1, 2, 52, 7, new String[]{"\uE30E\uE30F"}, 48);
        putGridImage(files, fontEntries, "qiandeng:hud/pill_elite.png",
                renderStatusPill(new Color(251, 113, 133), "公共微事件  ·  游荡精英现身 暮光林地"),
                1, 2, 52, 7, new String[]{"\uE310\uE311"}, 48);
        putGridImage(files, fontEntries, "qiandeng:hud/pill_low_stam.png",
                renderStatusPill(new Color(245, 158, 11), "战斗体力不足  ·  低于 15 暂无法闪避"),
                1, 2, 52, 7, new String[]{"\uE312\uE313"}, 48);

        // \uE400..\uE409 : ActionBar base strips per weapon archetype + Daily Exploration context strip
        putGridImage(files, fontEntries, "qiandeng:hud/skill_gs.png",
                renderSkillBar("三段", "裂地弧斩", "闪避", "举盾", ARCANE_GOLD_BRIGHT),
                1, 2, 24, 17, new String[]{"\uE400\uE401"});
        putGridImage(files, fontEntries, "qiandeng:hud/skill_sp.png",
                renderSkillBar("三段", "疾风突刺", "闪避", "举盾", ARCANE_ICE),
                1, 2, 24, 17, new String[]{"\uE402\uE403"});
        putGridImage(files, fontEntries, "qiandeng:hud/skill_st.png",
                renderSkillBar("法球", "星环爆裂", "闪避", "举盾", ARCANE_VIOLET),
                1, 2, 24, 17, new String[]{"\uE404\uE405"});
        putGridImage(files, fontEntries, "qiandeng:hud/skill_cb.png",
                renderSkillBar("速射", "能量星矢", "三连", "举盾", new Color(94, 234, 212)),
                1, 2, 24, 17, new String[]{"\uE406\uE407"});
        putGridImage(files, fontEntries, "qiandeng:hud/skill_daily.png",
                renderDailyBar(),
                1, 2, 24, 17, new String[]{"\uE408\uE409"}, 64);

        // \uE800..\uE82B : Top-Right Target / Boss HUD chassis + 21 stepped HP bars
        putGridImage(files, fontEntries, "qiandeng:hud/tgt_chassis.png",
                renderTargetChassis(), 1, 2, 32, 7, new String[]{"\uE800\uE801"}, 64);
        for (int i = 0; i <= 20; i++) {
            char tL = (char) ('\uE802' + i * 2);
            char tR = (char) ('\uE803' + i * 2);
            putGridImage(files, fontEntries, String.format("qiandeng:hud/tgt_hp_%02d.png", i * 5),
                    renderTargetHpBar(i / 20.0), 1, 2, 32, 7, new String[]{"" + tL + tR}, 32);
        }

        // Landscape 688x444 (1.55:1) Arcane-Tech 3-column chest GUI overlays (Profile / AI Maid / Cloud Compass)
        putGridOverlay(files, fontEntries, "qiandeng:hud/gui_attr.png", renderGuiOverlay(0),
                "\uE500\uE501\uE502\uE503", "\uE504\uE505\uE506\uE507");
        putGridOverlay(files, fontEntries, "qiandeng:hud/gui_maid.png", renderGuiOverlay(1),
                "\uE508\uE509\uE50A\uE50B", "\uE50C\uE50D\uE50E\uE50F");
        putGridOverlay(files, fontEntries, "qiandeng:hud/gui_daily.png", renderGuiOverlay(2),
                "\uE510\uE511\uE512\uE513", "\uE514\uE515\uE516\uE517");

        // Hi-DPI 460x300 (1.53:1) seamless translucent Arcane-Tech 3D hologram panels (Profile + AI Maid)
        putHoloPanel(files, fontEntries, "qiandeng:hud/holo_panel.png", renderHoloPanel(false),
                "\uE700\uE701", "\uE702\uE703");
        putHoloPanel(files, fontEntries, "qiandeng:hud/holo_maid.png", renderHoloPanel(true),
                "\uE704\uE705", "\uE706\uE707");

        // \uE710 : 240x240 Star-Orbit Astrolabe Magic Circle (height=120, ascent=67 centers at vertex origin)
        putGridImage(files, fontEntries, "qiandeng:hud/magic_circle.png", renderMagicCircle(),
                1, 1, 120, 67, new String[]{"\uE710"});
        // \uE711 : 240x240 Hollow outer orbital halo for 3D hologram backdrop (clear center r < 84)
        putGridImage(files, fontEntries, "qiandeng:hud/backdrop_halo.png", renderBackdropHalo(),
                1, 1, 120, 67, new String[]{"\uE711"});
        // \uE713 : 160x120 Upward Holographic Projection Beam cone (height=70, ascent=38)
        putGridImage(files, fontEntries, "qiandeng:hud/proj_beam.png", renderProjectionBeam(),
                1, 1, 70, 38, new String[]{"\uE713"});

        // Condensed mixed-case glyph sheet
        BufferedImage glyphSheet = renderGlyphAtlas();
        files.put("assets/qiandeng/textures/hud/glyphs.png", pngBytes(glyphSheet));
        String row1 = CH_SET;
        StringBuilder row2 = new StringBuilder();
        StringBuilder rowAb = new StringBuilder();
        StringBuilder rowTgtTop = new StringBuilder();
        for (int i = 0; i < CH_SET.length(); i++) {
            row2.append((char) ('\uE600' + i));
            rowAb.append((char) ('\uE660' + i));
            rowTgtTop.append((char) ('\uE900' + i));
        }
        fontEntries.put("atlas_row1", new FontEntry("qiandeng:hud/glyphs.png", 10, -3,
                new String[]{row1}));
        fontEntries.put("atlas_row2", new FontEntry("qiandeng:hud/glyphs.png", 10, -12,
                new String[]{row2.toString()}));
        fontEntries.put("atlas_actionbar", new FontEntry("qiandeng:hud/glyphs.png", 10, 10,
                new String[]{rowAb.toString()}));
        fontEntries.put("atlas_tgt_top", new FontEntry("qiandeng:hud/glyphs.png", 10, 3,
                new String[]{rowTgtTop.toString()}));

        files.put("assets/minecraft/font/hud.json", buildHudFontJson(fontEntries));

        // 5. True 3D curved-mesh ItemDisplay combat VFX models & painterly textures
        VfxPackBuilder.addAllVfxAssets(files);

        ByteArrayOutputStream baos = new ByteArrayOutputStream();
        try (ZipOutputStream zos = new ZipOutputStream(baos)) {
            zos.setLevel(Deflater.BEST_COMPRESSION);
            for (Map.Entry<String, byte[]> entry : files.entrySet()) {
                ZipEntry ze = new ZipEntry(entry.getKey());
                ze.setTime(0L);
                zos.putNextEntry(ze);
                zos.write(entry.getValue());
                zos.closeEntry();
            }
        }
        return baos.toByteArray();
    }

    private void putGridImage(Map<String, byte[]> files, Map<String, FontEntry> fontEntries,
            String namespacedPng, BufferedImage img, int rows, int cols,
            int height, int ascent, String[] charRows) throws IOException {
        putGridImage(files, fontEntries, namespacedPng, img, rows, cols, height, ascent, charRows, 128);
    }

    private void putGridImage(Map<String, byte[]> files, Map<String, FontEntry> fontEntries,
            String namespacedPng, BufferedImage img, int rows, int cols,
            int height, int ascent, String[] charRows, int paletteCap) throws IOException {
        softQuantize(img);
        stampGridAnchors(img, rows, cols);
        savePng(files, namespacedPng, img, paletteCap);
        fontEntries.put(namespacedPng, new FontEntry(namespacedPng, height, ascent, charRows));
    }

    private void putGridOverlay(Map<String, byte[]> files, Map<String, FontEntry> fontEntries,
            String namespacedPng, BufferedImage img, String topChars, String botChars) throws IOException {
        softQuantize(img);
        stampGridAnchors(img, 2, 4);
        String topPng = namespacedPng.replace(".png", "_top.png");
        String botPng = namespacedPng.replace(".png", "_bot.png");
        BufferedImage topImg = img.getSubimage(0, 0, GUI_W, GUI_H / 2);
        BufferedImage botImg = img.getSubimage(0, GUI_H / 2, GUI_W, GUI_H / 2);
        savePng(files, topPng, topImg);
        savePng(files, botPng, botImg);
        fontEntries.put(topPng, new FontEntry(topPng, 111, 13, new String[]{topChars}));
        fontEntries.put(botPng, new FontEntry(botPng, 111, -98, new String[]{botChars}));
    }

    private void putHoloPanel(Map<String, byte[]> files, Map<String, FontEntry> fontEntries,
            String namespacedPng, BufferedImage img, String topChars, String botChars) throws IOException {
        softQuantize(img);
        stampGridAnchors(img, 2, 2);
        String topPng = namespacedPng.replace(".png", "_top.png");
        String botPng = namespacedPng.replace(".png", "_bot.png");
        BufferedImage topImg = img.getSubimage(0, 0, HOLO_W, HOLO_H / 2);
        BufferedImage botImg = img.getSubimage(0, HOLO_H / 2, HOLO_W, HOLO_H / 2);
        savePng(files, topPng, topImg);
        savePng(files, botPng, botImg);
        fontEntries.put(topPng, new FontEntry(topPng, 75, 75, new String[]{topChars}));
        fontEntries.put(botPng, new FontEntry(botPng, 75, 0, new String[]{botChars}));
    }

    private static void softQuantize(BufferedImage img) {
        int w = img.getWidth();
        int h = img.getHeight();
        for (int y = 0; y < h; y++) {
            for (int x = 0; x < w; x++) {
                int argb = img.getRGB(x, y);
                int a = (argb >>> 24) & 0xFF;
                if (a == 0) {
                    if (argb != 0) img.setRGB(x, y, 0);
                    continue;
                }
                if (a == 1) continue;
                int na = snapChannel(a);
                int nr = snapChannel((argb >>> 16) & 0xFF);
                int ng = snapChannel((argb >>> 8) & 0xFF);
                int nb = snapChannel(argb & 0xFF);
                img.setRGB(x, y, (na << 24) | (nr << 16) | (ng << 8) | nb);
            }
        }
    }

    private static int snapChannel(int v) {
        if (v >= 252) return 255;
        if (v <= 3) return 0;
        return v & 0xF8;
    }

    private static void savePng(Map<String, byte[]> files, String namespacedPng, BufferedImage img) throws IOException {
        savePng(files, namespacedPng, img, 128);
    }

    private static void savePng(Map<String, byte[]> files, String namespacedPng, BufferedImage img, int paletteCap) throws IOException {
        int colon = namespacedPng.indexOf(':');
        String ns = namespacedPng.substring(0, colon);
        String rel = namespacedPng.substring(colon + 1);
        files.put("assets/" + ns + "/textures/" + rel, pngBytes(img, paletteCap));
    }

    private static void stampGridAnchors(BufferedImage img, int rows, int cols) {
        int cellW = img.getWidth() / cols;
        int cellH = img.getHeight() / rows;
        int tinyAlpha = 0x01000000;
        for (int r = 0; r < rows; r++) {
            int yBot = (r + 1) * cellH - 1;
            for (int c = 0; c < cols; c++) {
                int xL = c * cellW;
                int xR = (c + 1) * cellW - 1;
                if ((img.getRGB(xL, yBot) >>> 24) == 0) img.setRGB(xL, yBot, tinyAlpha);
                if ((img.getRGB(xR, yBot) >>> 24) == 0) img.setRGB(xR, yBot, tinyAlpha);
            }
        }
    }

    private static BufferedImage clearImage(int w, int h) {
        return new BufferedImage(w, h, BufferedImage.TYPE_INT_ARGB);
    }

    private static Graphics2D hiGraphics(BufferedImage img) {
        Graphics2D g = img.createGraphics();
        g.setRenderingHint(RenderingHints.KEY_ANTIALIASING, RenderingHints.VALUE_ANTIALIAS_ON);
        g.setRenderingHint(RenderingHints.KEY_TEXT_ANTIALIASING, RenderingHints.VALUE_TEXT_ANTIALIAS_ON);
        g.setRenderingHint(RenderingHints.KEY_RENDERING, RenderingHints.VALUE_RENDER_QUALITY);
        return g;
    }

    private BufferedImage renderHotbar() {
        BufferedImage img = clearImage(182, 22);
        Graphics2D g = hiGraphics(img);
        for (int i = 0; i < 9; i++) {
            double cx = 11.0 + i * 20.0;
            double cy = 11.0;
            g.setColor(new Color(15, 23, 42, 205));
            g.fill(new Ellipse2D.Double(cx - 9.0, cy - 9.0, 18.0, 18.0));
            g.setStroke(new BasicStroke(1.2f));
            g.setColor(new Color(186, 230, 253, 225));
            g.draw(new Ellipse2D.Double(cx - 9.2, cy - 9.2, 18.4, 18.4));
        }
        g.dispose();
        return img;
    }

    private BufferedImage renderHotbarSelection() {
        BufferedImage img = clearImage(24, 23);
        Graphics2D g = hiGraphics(img);
        double cx = 12.0;
        double cy = 11.5;
        g.setStroke(new BasicStroke(3.2f));
        g.setColor(new Color(252, 211, 77, 100));
        g.draw(new Ellipse2D.Double(cx - 10.0, cy - 10.0, 20.0, 20.0));
        g.setStroke(new BasicStroke(2.0f));
        g.setColor(ARCANE_GOLD_BRIGHT);
        g.draw(new Ellipse2D.Double(cx - 10.0, cy - 10.0, 20.0, 20.0));
        g.setStroke(new BasicStroke(0.9f));
        g.setColor(new Color(186, 230, 253, 210));
        g.draw(new Ellipse2D.Double(cx - 8.4, cy - 8.4, 16.8, 16.8));
        g.dispose();
        return img;
    }

    /** Renders a 9x9 Arcane Energy Crystal (0=empty, 1=half, 2=full) replacing brown vanilla food icons. */
    private BufferedImage renderFoodCrystal(int state) {
        BufferedImage img = clearImage(9, 9);
        Graphics2D g = img.createGraphics();
        Polygon outer = new Polygon(new int[]{4, 8, 4, 0}, new int[]{0, 4, 8, 4}, 4);
        Polygon inner = new Polygon(new int[]{4, 7, 4, 1}, new int[]{1, 4, 7, 4}, 4);
        g.setColor(new Color(12, 20, 38, 225));
        g.fillPolygon(outer);
        if (state == 0) {
            g.setColor(new Color(71, 85, 105, 175));
            g.drawPolygon(inner);
        } else {
            Polygon fill = (state == 1)
                    ? new Polygon(new int[]{4, 4, 1}, new int[]{1, 7, 4}, 3)
                    : inner;
            g.setPaint(new GradientPaint(1, 1, new Color(186, 230, 253), 7, 7, ARCANE_CYAN));
            g.fillPolygon(fill);
            g.setColor(new Color(94, 234, 212, 225));
            g.drawPolygon(inner);
            img.setRGB(3, 3, 0xFFFFFFFF);
            if (state == 2) img.setRGB(4, 2, 0xFFE0F2FE);
        }
        g.dispose();
        return img;
    }

    /** Renders the 182x5 razor-thin starlight XP conduit replacing vanilla's chunky green bar. */
    private BufferedImage renderXpConduit(boolean fill) {
        BufferedImage img = clearImage(182, 5);
        Graphics2D g = hiGraphics(img);
        if (!fill) {
            g.setColor(new Color(12, 20, 38, 210));
            g.fillRect(0, 1, 182, 3);
            g.setColor(new Color(38, 56, 92, 210));
            g.fillRect(2, 2, 178, 1);
            g.setColor(new Color(56, 189, 248, 195));
            g.fillRect(0, 1, 2, 3);
            g.fillRect(180, 1, 2, 3);
        } else {
            g.setColor(new Color(56, 189, 248, 95));
            g.fillRect(1, 1, 180, 3);
            g.setPaint(new GradientPaint(0, 2, ARCANE_CYAN, 181, 2, ARCANE_GOLD_BRIGHT));
            g.fillRect(2, 2, 178, 1);
            g.setColor(ARCANE_GOLD_BRIGHT);
            g.fillRect(178, 1, 3, 3);
            g.setColor(Color.WHITE);
            g.fillRect(179, 2, 2, 1);
        }
        g.dispose();
        softQuantize(img);
        return img;
    }

    private BufferedImage renderChassis() {
        BufferedImage img = clearImage(HUD_W, HUD_H);
        Graphics2D g = hiGraphics(img);

        // 1. Left obsidian arcane sigil cap (x=2..16, y=8..54)
        Rectangle2D cap = new Rectangle2D.Double(2, 8, 14, 46);
        g.setColor(new Color(14, 22, 40, 198));
        g.fill(cap);
        g.setStroke(new BasicStroke(1.2f));
        g.setColor(new Color(125, 211, 252, 225));
        g.draw(cap);
        // 4-point starlight crest centered at (9, 31)
        Polygon star = new Polygon(
                new int[]{9, 11, 14, 11, 9, 7, 4, 7},
                new int[]{25, 29, 31, 33, 37, 33, 31, 29},
                8);
        g.setColor(new Color(253, 230, 138));
        g.fillPolygon(star);

        // 2. Main 45-degree chamfered Serene smoked astral crystal backing plate (x=20..456, y=8..54)
        Polygon body = new Polygon(
                new int[]{20, 456, 434, 20},
                new int[]{8, 8, 54, 54},
                4);
        g.setPaint(new GradientPaint(0, 8, new Color(18, 30, 54, 186),
                0, 54, new Color(10, 18, 34, 198)));
        g.fillPolygon(body);

        Polygon sheen = new Polygon(
                new int[]{21, 453, 447, 21},
                new int[]{9, 9, 20, 20},
                4);
        g.setPaint(new GradientPaint(0, 9, new Color(186, 230, 253, 38),
                0, 20, new Color(186, 230, 253, 4)));
        g.fillPolygon(sheen);

        g.setStroke(new BasicStroke(1.4f));
        g.setColor(new Color(125, 211, 252, 225));
        g.drawPolygon(body);

        // Champagne-gold hairline corner accents
        g.setStroke(new BasicStroke(1.4f));
        g.setColor(new Color(253, 230, 138));
        g.drawLine(20, 8, 30, 8);
        g.drawLine(20, 8, 20, 18);
        g.drawLine(20, 54, 30, 54);
        g.drawLine(20, 54, 20, 44);

        // 3. Stepped-notch SAO HP channel (x=128..446, y=16..44)
        Polygon hpTrack = new Polygon(
                new int[]{128, 446, 434, 286, 272, 128},
                new int[]{16, 16, 30, 30, 44, 44},
                6);
        g.setColor(new Color(7, 11, 22, 218));
        g.fillPolygon(hpTrack);
        g.setStroke(new BasicStroke(1.4f));
        g.setColor(new Color(186, 230, 253, 215));
        g.drawPolygon(hpTrack);

        // 4. Twin smoked crystal sub-boxes beneath right tail (y=35..60)
        RoundRectangle2D hpBox = new RoundRectangle2D.Float(284, 35, 92, 25, 2, 2);
        RoundRectangle2D lvBox = new RoundRectangle2D.Float(380, 35, 66, 25, 2, 2);
        g.setColor(new Color(15, 25, 45, 205));
        g.fill(hpBox);
        g.fill(lvBox);
        g.setStroke(new BasicStroke(1.1f));
        g.setColor(new Color(125, 211, 252, 195));
        g.draw(hpBox);
        g.setColor(new Color(253, 230, 138, 200));
        g.draw(lvBox);

        // 5. Lower smoked crystal status & mana/stamina strip (y=66..96)
        Polygon strip = new Polygon(
                new int[]{20, 424, 412, 20},
                new int[]{66, 66, 96, 96},
                4);
        g.setColor(new Color(12, 21, 38, 188));
        g.fillPolygon(strip);
        g.setStroke(new BasicStroke(1.1f));
        g.setColor(new Color(125, 211, 252, 170));
        g.drawPolygon(strip);

        g.setColor(new Color(7, 11, 22, 210));
        g.fillRect(22, 67, 398, 4);
        // Subtle 15% (dodge threshold), 50%, 75% notch ticks along stamina trough
        g.setColor(new Color(253, 230, 138, 150));
        g.fillRect(22 + (int) Math.round(396 * 0.15), 67, 1, 4);
        g.setColor(new Color(186, 230, 253, 120));
        g.fillRect(22 + (int) Math.round(396 * 0.50), 67, 1, 4);
        g.fillRect(22 + (int) Math.round(396 * 0.75), 67, 1, 4);

        g.dispose();
        return img;
    }

    private BufferedImage renderHpBar(double ratio) {
        BufferedImage img = clearImage(HUD_W, HUD_H);
        if (ratio <= 0.001) {
            return img;
        }
        Graphics2D g = hiGraphics(img);
        double clamped = Math.max(0.02, Math.min(1.0, ratio));

        Color cTop;
        Color cBot;
        if (clamped > 0.50) {
            cTop = new Color(94, 234, 212);
            cBot = new Color(16, 185, 129);
        } else if (clamped > 0.20) {
            cTop = new Color(253, 224, 71);
            cBot = new Color(234, 88, 12);
        } else {
            cTop = new Color(251, 113, 133);
            cBot = new Color(225, 29, 72);
            g.setStroke(new BasicStroke(2.8f));
            g.setColor(new Color(244, 63, 94, 215));
            g.drawPolygon(new int[]{20, 456, 434, 20}, new int[]{8, 8, 54, 54}, 4);
        }

        Polygon innerNotch = new Polygon(
                new int[]{131, 440, 432, 284, 270, 131},
                new int[]{19, 19, 27, 27, 41, 41},
                6);
        int fillW = (int) Math.round(309.0 * clamped);
        Area activeFill = new Area(innerNotch);
        activeFill.intersect(new Area(new Rectangle2D.Double(131, 19, fillW, 23)));

        g.setPaint(new GradientPaint(0, 19, cTop, 0, 41, cBot));
        g.fill(activeFill);

        // Subtle diagonal tech segment ticks inside plasma fill
        Area tickLines = new Area();
        for (int tx = 152; tx < 131 + fillW; tx += 22) {
            Polygon seg = new Polygon(
                    new int[]{tx, tx + 2, tx - 5, tx - 7},
                    new int[]{19, 19, 41, 41},
                    4);
            tickLines.add(new Area(seg));
        }
        tickLines.intersect(activeFill);
        g.setColor(new Color(255, 255, 255, 42));
        g.fill(tickLines);

        Area gloss = new Area(activeFill);
        gloss.intersect(new Area(new Rectangle2D.Double(131, 20, fillW, 3)));
        g.setColor(new Color(255, 255, 255, 115));
        g.fill(gloss);

        g.dispose();
        return img;
    }

    private BufferedImage renderStaminaBar(double ratio) {
        BufferedImage img = clearImage(HUD_W, HUD_H);
        if (ratio <= 0.001) {
            return img;
        }
        Graphics2D g = hiGraphics(img);
        double clamped = Math.max(0.04, Math.min(1.0, ratio));
        int w = (int) Math.round(396.0 * clamped);
        if (ratio <= 0.151) {
            g.setPaint(new GradientPaint(22, 67, new Color(251, 113, 133), 22 + Math.max(8, w), 67, ARCANE_GOLD));
            g.fillRect(22, 67, w, 4);
            g.setColor(Color.WHITE);
            g.fillRect(22 + Math.max(0, w - 2), 67, 2, 4);
        } else {
            g.setPaint(new GradientPaint(22, 67, new Color(125, 211, 252), 22 + w, 67, new Color(253, 230, 138)));
            g.fillRect(22, 67, w, 4);
            g.setColor(new Color(255, 255, 255, 75));
            for (int tick = 1; tick < 5; tick++) {
                int tx = 22 + (int) Math.round(396.0 * (tick * 0.20));
                if (tx < 22 + w) g.fillRect(tx, 67, 1, 4);
            }
        }
        g.dispose();
        return img;
    }

    private BufferedImage renderDailyBar() {
        BufferedImage img = clearImage(BAR_W, BAR_H);
        Graphics2D g = hiGraphics(img);

        Polygon bar = new Polygon(
                new int[]{14, BAR_W - 6, BAR_W - 14, 6},
                new int[]{4, 4, BAR_H - 4, BAR_H - 4},
                4);
        g.setPaint(new GradientPaint(0, 4, new Color(18, 30, 52, 210),
                0, BAR_H - 4, new Color(10, 18, 34, 218)));
        g.fillPolygon(bar);
        g.setStroke(new BasicStroke(1.3f));
        g.setColor(new Color(125, 211, 252, 215));
        g.drawPolygon(bar);
        drawTechCorners(g, 14, 4, BAR_W - 28, BAR_H - 8, 6, new Color(253, 230, 138));

        int[] xs = {14, 166, 284, 402};
        int[] ws = {146, 112, 112, 92};
        int[] bXs = {62, 214, 332, 446};
        int[] bWs = {90, 56, 56, 42};
        String[] labels = {"精力", "委托", "灯币", "特效"};
        Color[] strokes = {
                new Color(125, 211, 252, 185),
                new Color(94, 234, 212, 185),
                new Color(253, 230, 138, 195),
                new Color(192, 132, 252, 185)
        };

        for (int i = 0; i < 4; i++) {
            RoundRectangle2D pill = new RoundRectangle2D.Float(xs[i], 10, ws[i], 28, 5, 5);
            g.setColor(new Color(20, 33, 58, 212));
            g.fill(pill);
            g.setColor(strokes[i]);
            g.setStroke(new BasicStroke(1.1f));
            g.draw(pill);

            g.setFont(uiFontBold.deriveFont(11.5f));
            g.setColor(i == 2 ? new Color(253, 230, 138) : ARCANE_ICE);
            g.drawString(labels[i], xs[i] + 10, 28);

            RoundRectangle2D badge = new RoundRectangle2D.Float(bXs[i], 14, bWs[i], 20, 4, 4);
            g.setColor(new Color(10, 17, 32, 236));
            g.fill(badge);
            g.setStroke(new BasicStroke(0.95f));
            g.setColor(strokes[i]);
            g.draw(badge);
        }

        g.dispose();
        return img;
    }

    private BufferedImage renderTargetChassis() {
        BufferedImage img = clearImage(TGT_W, TGT_H);
        Graphics2D g = hiGraphics(img);

        Polygon body = new Polygon(
                new int[]{14, TGT_W - 2, TGT_W - 2, 2},
                new int[]{4, 4, TGT_H - 4, TGT_H - 4},
                4);
        g.setPaint(new GradientPaint(0, 4, new Color(22, 30, 52, 200),
                0, TGT_H - 4, new Color(12, 18, 34, 212)));
        g.fillPolygon(body);

        g.setStroke(new BasicStroke(1.3f));
        g.setColor(new Color(251, 113, 133, 210));
        g.drawPolygon(body);
        g.setColor(new Color(253, 230, 138));
        g.drawLine(TGT_W - 14, 4, TGT_W - 2, 4);
        g.drawLine(TGT_W - 2, 4, TGT_W - 2, 14);
        g.drawLine(2, TGT_H - 4, 14, TGT_H - 4);

        // Recessed HP bar trough cleanly between top row (y=8..24) and bottom row (y=40..56)
        RoundRectangle2D trough = new RoundRectangle2D.Float(16, 27, 348, 10, 2, 2);
        g.setColor(new Color(7, 11, 22, 225));
        g.fill(trough);
        g.setStroke(new BasicStroke(1.0f));
        g.setColor(new Color(253, 230, 138, 185));
        g.draw(trough);

        g.dispose();
        return img;
    }

    private BufferedImage renderTargetHpBar(double ratio) {
        BufferedImage img = clearImage(TGT_W, TGT_H);
        if (ratio <= 0.001) {
            return img;
        }
        Graphics2D g = hiGraphics(img);
        double clamped = Math.max(0.02, Math.min(1.0, ratio));
        int fillW = (int) Math.round(344.0 * clamped);
        g.setPaint(new GradientPaint(18, 29, new Color(251, 113, 133),
                18 + fillW, 35, new Color(253, 230, 138)));
        g.fillRect(18, 29, fillW, 6);
        g.setColor(new Color(255, 255, 255, 115));
        g.fillRect(18, 29, fillW, 2);
        g.setColor(Color.WHITE);
        g.fillRect(18 + Math.max(0, fillW - 2), 29, 2, 6);
        g.dispose();
        return img;
    }

    private BufferedImage renderStatusPill(Color dotColor, String label) {
        BufferedImage img = clearImage(HUD_W, HUD_H);
        Graphics2D g = hiGraphics(img);

        // Glowing rotated diamond rune marker
        int cx = 33;
        int cy = 83;
        Polygon diamond = new Polygon(
                new int[]{cx, cx + 6, cx, cx - 6},
                new int[]{cy - 6, cy, cy + 6, cy},
                4);
        g.setColor(dotColor);
        g.fillPolygon(diamond);
        g.setStroke(new BasicStroke(1.0f));
        g.setColor(new Color(255, 255, 255, 220));
        g.drawPolygon(diamond);

        g.setFont(uiFontBold.deriveFont(13.0f));
        g.setColor(new Color(8, 12, 24, 195));
        g.drawString(label, 47, 89);
        g.setColor(ARCANE_TEXT);
        g.drawString(label, 46, 88);

        g.dispose();
        return img;
    }

    private BufferedImage renderSkillBar(String lmbLabel, String rmbLabel, String fLabel, String shiftLabel, Color accent) {
        BufferedImage img = clearImage(BAR_W, BAR_H);
        Graphics2D g = hiGraphics(img);

        Polygon bar = new Polygon(
                new int[]{14, BAR_W - 6, BAR_W - 14, 6},
                new int[]{4, 4, BAR_H - 4, BAR_H - 4},
                4);
        g.setPaint(new GradientPaint(0, 4, new Color(20, 32, 56, 224),
                0, BAR_H - 4, new Color(11, 19, 36, 224)));
        g.fillPolygon(bar);
        g.setStroke(new BasicStroke(1.6f));
        g.setColor(new Color(accent.getRed(), accent.getGreen(), accent.getBlue(), 220));
        g.drawPolygon(bar);

        int[] xs = {16, 144, 308, 422};
        int[] ws = {122, 158, 108, 70};
        int[] badgeXs = {82, 230, 358, -1};
        int[] badgeWs = {50, 66, 52, 0};
        String[] keys = {"LMB", "RMB", "F", "SHFT"};
        String[] labels = {lmbLabel, rmbLabel, fLabel, shiftLabel};

        for (int i = 0; i < 4; i++) {
            int sx = xs[i];
            int sw = ws[i];
            RoundRectangle2D pill = new RoundRectangle2D.Float(sx, 10, sw, 28, 5, 5);
            Color stroke = (i == 1)
                    ? accent
                    : (i == 3 ? new Color(192, 132, 252, 190) : new Color(56, 189, 248, 180));
            Color keyColor = (i == 1)
                    ? accent
                    : (i == 3 ? new Color(192, 132, 252) : ARCANE_ICE);

            g.setColor(new Color(22, 35, 62, 220));
            g.fill(pill);
            g.setColor(stroke);
            g.setStroke(new BasicStroke(1.2f));
            g.draw(pill);

            g.setFont(monoFontBold.deriveFont(9.5f));
            g.setColor(keyColor);
            g.drawString(keys[i], sx + 5, 28);

            int keyW = g.getFontMetrics().stringWidth(keys[i]);
            g.setFont(uiFontBold.deriveFont(11.5f));
            g.setColor(ARCANE_TEXT);
            g.drawString(labels[i], sx + keyW + 8, 28);

            if (badgeXs[i] >= 0) {
                RoundRectangle2D badge = new RoundRectangle2D.Float(badgeXs[i], 14, badgeWs[i], 20, 4, 4);
                g.setColor(new Color(10, 17, 32, 236));
                g.fill(badge);
                g.setStroke(new BasicStroke(1.0f));
                g.setColor(i == 1 ? accent : new Color(56, 189, 248, 150));
                g.draw(badge);
            }
        }

        g.dispose();
        return img;
    }

    // ==================== Landscape 1.55:1 (688x444) Zero-Bleed Arcane-Tech SAO Menu ====================

    private BufferedImage renderGuiOverlay(int tabIdx) {
        boolean maidTab = (tabIdx == 1);
        boolean compassTab = (tabIdx == 2);
        BufferedImage img = clearImage(GUI_W, GUI_H);
        Graphics2D g = hiGraphics(img);

        int[] gearCols = {1, 3, 5, 7};
        Area cardArea = new Area(new Rectangle2D.Double(0, 0, 352, GUI_H));
        for (int col : gearCols) {
            int sx = 16 + col * 36;
            cardArea.subtract(new Area(new RoundRectangle2D.Float(sx + 1, 181, 30, 30, 5, 5)));
        }
        for (int col = 0; col < 9; col++) {
            int sx = 16 + col * 36;
            cardArea.subtract(new Area(new Ellipse2D.Float(sx + 2, 398, 28, 28)));
        }

        // Region A (0..352): 100% Opaque Midnight Astral Crystal base
        Area topBody = new Area(new Rectangle2D.Double(0, 0, 352, 388));
        topBody.intersect(cardArea);
        g.setColor(ARCANE_BG_OPAQUE);
        g.fill(topBody);

        Area footerBody = new Area(new Rectangle2D.Double(0, 388, 352, GUI_H - 388));
        footerBody.intersect(cardArea);
        g.setColor(ARCANE_FOOTER_OPAQUE);
        g.fill(footerBody);
        g.setColor(new Color(56, 189, 248, 120));
        g.drawLine(1, 388, 351, 388);

        // Subtle etched concentric astrolabe magic-circle watermark behind upper silhouette
        g.setStroke(new BasicStroke(1.0f));
        g.setColor(new Color(56, 189, 248, 34));
        g.drawOval(176 - 68, 108 - 68, 136, 136);
        g.drawOval(176 - 58, 108 - 58, 116, 116);
        drawRotatedSquare(g, 176, 108, 64, 0.0, new Color(245, 158, 11, 32));
        drawRotatedSquare(g, 176, 108, 64, Math.PI / 4.0, new Color(56, 189, 248, 30));

        // Glowing cyan + platinum rings around bottom 9 circular hotbar slots
        for (int col = 0; col < 9; col++) {
            int cx = 32 + col * 36;
            g.setStroke(new BasicStroke(1.6f));
            g.setColor(ARCANE_ICE);
            g.draw(new Ellipse2D.Float(cx - 14.5f, 397.5f, 29f, 29f));
            g.setStroke(new BasicStroke(1.0f));
            g.setColor(new Color(56, 189, 248, 140));
            g.draw(new Ellipse2D.Float(cx - 16.0f, 396.0f, 32f, 32f));
        }

        // Card glowing cyan frame + golden tech corner brackets
        g.setStroke(new BasicStroke(1.5f));
        g.setColor(ARCANE_CYAN);
        g.drawRect(0, 0, 351, GUI_H - 1);
        drawTechCorners(g, 1, 1, 350, GUI_H - 2, 10, ARCANE_GOLD_BRIGHT);

        // Header (y=10..44)
        String header = compassTab ? "✦ 云城罗盘 · 日常与设置 ✦"
                : (maidTab ? "✦ 星咏女仆 · 纱织 ✦" : "✦ 栖灯行者 · 角色面板 ✦");
        g.setFont(uiFontBold.deriveFont(13.5f));
        g.setColor(ARCANE_TEXT);
        int hw = g.getFontMetrics().stringWidth(header);
        g.drawString(header, 176 - hw / 2, 30);
        g.setPaint(new GradientPaint(18, 44, ARCANE_CYAN, 334, 44, ARCANE_GOLD));
        g.drawLine(18, 44, 334, 44);

        // Center emblem (Astrolabe Compass for tab 2, luminous silhouette for tab 0/1)
        if (compassTab) {
            drawCompassEmblem(g, 176, 110);
        } else {
            drawArcaneSilhouetteAndNodes(g, 176, 108, 1.06, maidTab);
        }

        // Middle Equipment Tray (row 4, sy=180, cols 1,3,5,7)
        Area tray = new Area(new RoundRectangle2D.Float(22, 174, 308, 42, 6, 6));
        for (int col : gearCols) {
            int sx = 16 + col * 36;
            tray.subtract(new Area(new RoundRectangle2D.Float(sx + 1, 181, 30, 30, 5, 5)));
        }
        g.setColor(ARCANE_TRAY_OPAQUE);
        g.fill(tray);
        g.setStroke(new BasicStroke(1.4f));
        for (int i = 0; i < gearCols.length; i++) {
            int sx = 16 + gearCols[i] * 36;
            g.setColor(i == 0 ? ARCANE_GOLD_BRIGHT : ARCANE_CYAN);
            g.draw(new RoundRectangle2D.Float(sx, 180, 32, 32, 5, 5));
        }

        // Row 5 slim segmented quick-control pills (unobstructed over empty slots 45,47,49,51,53)
        String[] pills = {"角色", "女仆", "罗盘", "全息", "关闭"};
        for (int i = 0; i < 5; i++) {
            int px = 16 + (i * 2) * 36 - 4;
            int pw = 40;
            boolean activePill = (i == tabIdx);
            RoundRectangle2D pillRect = new RoundRectangle2D.Float(px, 224, pw, 22, 4, 4);
            g.setColor(activePill ? ARCANE_GOLD : new Color(24, 39, 68));
            g.fill(pillRect);
            g.setStroke(new BasicStroke(1.0f));
            g.setColor(activePill ? ARCANE_GOLD_BRIGHT : new Color(56, 189, 248, 170));
            g.draw(pillRect);

            g.setFont(uiFontBold.deriveFont(10.5f));
            g.setColor(activePill ? Color.WHITE : ARCANE_ICE);
            int tw = g.getFontMetrics().stringWidth(pills[i]);
            g.drawString(pills[i], px + (pw - tw) / 2, 239);
        }

        // Airy 2x2 neon-gradient stat bars
        g.setColor(ARCANE_DIVIDER);
        g.drawLine(18, 256, 334, 256);

        String[] statNames = compassTab
                ? new String[]{"精力", "委托", "灯币", "星徽"}
                : (maidTab ? new String[]{"羁绊", "HP", "ATK", "ARM"} : new String[]{"HP", "ATK", "SP", "ARM"});
        String[] statVals = compassTab
                ? new String[]{"120/360", "1 / 2", "640", "18"}
                : (maidTab ? new String[]{"Lv.5", "205", "33", "75"} : new String[]{"205 / 205", "33", "23", "75"});
        double[] statRatios = compassTab
                ? new double[]{0.33, 0.50, 0.72, 0.60}
                : (maidTab ? new double[]{0.80, 1.00, 0.72, 0.65} : new double[]{1.00, 0.74, 0.56, 0.65});
        Color[] statStarts = {
                new Color(94, 234, 212),
                ARCANE_GOLD_BRIGHT,
                ARCANE_CYAN,
                ARCANE_VIOLET
        };
        Color[] statEnds = {
                new Color(16, 185, 129),
                ARCANE_GOLD,
                new Color(14, 165, 233),
                new Color(99, 102, 241)
        };

        for (int i = 0; i < 4; i++) {
            int colX = (i % 2 == 0) ? 24 : 186;
            int rowY = (i < 2) ? 280 : 322;
            g.setFont(uiFontBold.deriveFont(11f));
            g.setColor(ARCANE_ICE);
            g.drawString(statNames[i], colX, rowY);

            g.setFont(monoFontBold.deriveFont(11f));
            g.setColor(ARCANE_TEXT);
            int vw = g.getFontMetrics().stringWidth(statVals[i]);
            g.drawString(statVals[i], colX + 140 - vw, rowY);

            g.setColor(new Color(30, 46, 77));
            g.fillRoundRect(colX, rowY + 6, 140, 6, 3, 3);
            int fillPx = (int) Math.round(140 * statRatios[i]);
            g.setPaint(new GradientPaint(colX, rowY + 6, statStarts[i], colX + fillPx, rowY + 6, statEnds[i]));
            g.fillRoundRect(colX, rowY + 6, fillPx, 6, 3, 3);
        }

        String footerLine = compassTab
                ? "点击上方槽位切换赐福 / 特效 / HUD 模式"
                : (maidTab ? "伴侣 · 守位反击 (Elo 1164)   |   星轨魔导终端"
                : "特质 · 震荡重锋   |   点击槽位切赐福与特效");
        g.setFont(uiFontPlain.deriveFont(10.5f));
        g.setColor(ARCANE_MUTED);
        int fw = g.getFontMetrics().stringWidth(footerLine);
        g.drawString(footerLine, 176 - fw / 2, 368);

        // Region B (open air center rail): smoked astral crystal circular buttons + molten gold active
        int activeIdx = compassTab ? 4 : (maidTab ? 1 : 0);
        int activeCy = 96 + activeIdx * 68;

        Polygon cardPtr = new Polygon(
                new int[]{351, 376, 351},
                new int[]{activeCy - 10, activeCy, activeCy + 10},
                3);
        g.setColor(ARCANE_CARD_OPAQUE);
        g.fillPolygon(cardPtr);
        g.setStroke(new BasicStroke(1.3f));
        g.setColor(ARCANE_CYAN);
        g.drawLine(352, activeCy - 10, 376, activeCy);
        g.drawLine(376, activeCy, 352, activeCy + 10);

        int railCx = 412;
        for (int r = 0; r < 5; r++) {
            int cy = 96 + r * 68;
            boolean active = (r == activeIdx);
            drawArcaneCircleButton(g, railCx, cy, 26, active, r);
            if (active) {
                Polygon railPtr = new Polygon(
                        new int[]{447, 466, 447},
                        new int[]{cy - 9, cy, cy + 9},
                        3);
                g.setColor(ARCANE_GOLD);
                g.fillPolygon(railPtr);
                g.setStroke(new BasicStroke(1.1f));
                g.setColor(ARCANE_GOLD_BRIGHT);
                g.drawPolygon(railPtr);
            }
        }

        // Region C (open air right stack): 4 tightly stacked 196x48 (4.08:1) arcane crystal bars
        int stackTop = compassTab ? 196 : (maidTab ? 140 : 72);
        String[] subLabels = compassTab
                ? new String[]{"高产精力 · 3选2", "观星祈愿切换", "特效清晰度", "HUD 降级开关"}
                : (maidTab
                ? new String[]{"女仆配装", "战术策略", "茶点好感", "MCP 协同"}
                : new String[]{"装备总览", "AI 女仆 · 纱织", "观星祈愿切换", "星穹特效切换"});
        for (int r = 0; r < 4; r++) {
            int by = stackTop + r * 48;
            drawArcaneSubRow(g, 470, by, 196, 48, r == 0, subLabels[r], r);
        }

        g.dispose();
        return img;
    }

    private static void drawCompassEmblem(Graphics2D g, int cx, int cy) {
        g.setStroke(new BasicStroke(1.5f));
        g.setColor(new Color(125, 211, 252, 220));
        g.drawOval(cx - 46, cy - 46, 92, 92);
        g.setColor(new Color(253, 230, 138, 195));
        g.drawOval(cx - 34, cy - 34, 68, 68);
        drawRotatedSquare(g, cx, cy, 42, 0.0, new Color(56, 189, 248, 185), 1.4f);
        drawRotatedSquare(g, cx, cy, 42, Math.PI / 4.0, new Color(253, 230, 138, 210), 1.4f);
        Polygon needle = new Polygon(
                new int[]{cx, cx + 8, cx + 28, cx + 8, cx, cx - 8, cx - 28, cx - 8},
                new int[]{cy - 28, cy - 8, cy, cy + 8, cy + 28, cy + 8, cy, cy - 8},
                8);
        g.setColor(new Color(186, 230, 253, 235));
        g.fillPolygon(needle);
        g.setColor(ARCANE_GOLD_BRIGHT);
        g.fillOval(cx - 6, cy - 6, 12, 12);
        g.setColor(Color.WHITE);
        g.fillOval(cx - 2, cy - 2, 4, 4);
    }

    // ==================== Anime-Ratio 1.53:1 (460x300) Arcane-Tech 3D Hologram ====================

    private BufferedImage renderHoloPanel(boolean maidTab) {
        BufferedImage img = clearImage(HOLO_W, HOLO_H);
        Graphics2D g = hiGraphics(img);

        // 1. Left tall portrait Arcane Crystal Card (172x268 -> 0.64:1)
        g.setColor(new Color(12, 20, 38, 214));
        g.fillRect(12, 16, 172, 268);

        // Etched background astrolabe ring inside holo card
        g.setStroke(new BasicStroke(1.0f));
        g.setColor(new Color(maidTab ? 168 : 56, maidTab ? 85 : 189, maidTab ? 247 : 248, 42));
        g.drawOval(98 - 54, 112 - 54, 108, 108);
        drawRotatedSquare(g, 98, 112, 52, Math.PI / 4.0, new Color(245, 158, 11, 34));

        g.setStroke(new BasicStroke(1.5f));
        g.setColor(maidTab ? ARCANE_VIOLET : ARCANE_CYAN);
        g.drawRect(12, 16, 172, 268);
        drawTechCorners(g, 13, 17, 170, 266, 8, ARCANE_GOLD_BRIGHT);

        g.setFont(uiFontBold.deriveFont(12.5f));
        g.setColor(ARCANE_TEXT);
        String name = maidTab ? "纱织 · AI女仆" : "TownWalk";
        int nw = g.getFontMetrics().stringWidth(name);
        g.drawString(name, 78 - nw / 2, 35);
        g.setFont(monoFontBold.deriveFont(10.5f));
        g.setColor(ARCANE_GOLD_BRIGHT);
        g.drawString(maidTab ? "Lv.5" : "LV.18", 132, 35);
        g.setPaint(new GradientPaint(20, 44, maidTab ? ARCANE_VIOLET : ARCANE_CYAN, 176, 44, ARCANE_GOLD));
        g.drawLine(20, 44, 176, 44);

        drawArcaneSilhouetteAndNodes(g, 98, 112, 0.98, maidTab);
        g.setColor(ARCANE_DIVIDER);
        g.drawLine(20, 186, 176, 186);

        g.setFont(monoFontBold.deriveFont(10.5f));
        g.setColor(ARCANE_ICE);
        g.drawString("HP", 22, 206);
        g.setColor(ARCANE_TEXT);
        g.drawString(maidTab ? "205 / 205" : "192 / 205", 112, 206);
        g.setColor(new Color(28, 42, 72));
        g.fillRoundRect(22, 212, 152, 6, 3, 3);
        g.setPaint(new GradientPaint(22, 212, new Color(94, 234, 212), 164, 212, new Color(16, 185, 129)));
        g.fillRoundRect(22, 212, maidTab ? 152 : 142, 6, 3, 3);

        g.setFont(monoFontBold.deriveFont(9.5f));
        g.setColor(ARCANE_ICE);
        g.drawString(maidTab ? "Elo 1164 · GUARD · 守擂2W" : "ATK 33 · SP 23 · ARM 75", 22, 235);

        g.setFont(uiFontBold.deriveFont(10.5f));
        g.setColor(ARCANE_GOLD_BRIGHT);
        g.drawString(maidTab ? "▸ 星辉裁决剑 + 圣盾铠" : "▸ 星辉裁决剑 +3", 22, 255);
        g.setFont(uiFontPlain.deriveFont(10f));
        g.setColor(ARCANE_MUTED);
        g.drawString(maidTab ? "▸ N.E.K.O. MCP 已配对" : "▸ 纱织 · 守位反击", 22, 273);

        int activeRow = maidTab ? 1 : 0;
        int activeCy = 50 + activeRow * 50;

        // Connector triangle -> center active circle
        Polygon cardPtr = new Polygon(
                new int[]{184, 206, 184},
                new int[]{activeCy - 8, activeCy, activeCy + 8},
                3);
        g.setColor(new Color(14, 23, 41, 226));
        g.fillPolygon(cardPtr);
        g.setStroke(new BasicStroke(1.2f));
        g.setColor(ARCANE_CYAN);
        g.drawLine(184, activeCy - 8, 206, activeCy);
        g.drawLine(206, activeCy, 184, activeCy + 8);

        // 2. Center 5 arcane circular buttons
        int railCx = 237;
        for (int r = 0; r < 5; r++) {
            int cy = 50 + r * 50;
            boolean active = (r == activeRow);
            drawArcaneCircleButton(g, railCx, cy, 18, active, r);
            if (active) {
                Polygon railPtr = new Polygon(
                        new int[]{262, 278, 262},
                        new int[]{cy - 7, cy, cy + 7},
                        3);
                g.setColor(ARCANE_GOLD);
                g.fillPolygon(railPtr);
            }
        }

        // 3. Right tightly stacked 166x40 (4.15:1) cascading bars aligned to active orbital button
        String[] subLabels = maidTab
                ? new String[]{"女仆战备状态", "战术 · 守位反击", "星咏茶点 Lv.5", "MCP 协同在线"}
                : new String[]{"装备与属性", "AI 女仆 · 纱织", "观星祈愿 · 28m", "自由五专业"};
        int stackTop = maidTab ? 80 : 30;
        for (int r = 0; r < 4; r++) {
            int by = stackTop + r * 40;
            drawArcaneSubRow(g, 282, by, 166, 40, r == 0, subLabels[r], r);
        }

        g.dispose();
        return img;
    }

    // ==================== 240x240 Star-Orbit Astrolabe Magic Circle ====================

    private BufferedImage renderMagicCircle() {
        BufferedImage img = clearImage(CIRCLE_S, CIRCLE_S);
        Graphics2D g = hiGraphics(img);
        double cx = CIRCLE_S / 2.0;
        double cy = CIRCLE_S / 2.0;

        // Flat translucent concentric aura discs (low PNG entropy, crisp 3D glow)
        g.setColor(new Color(56, 189, 248, 28));
        g.fill(new Ellipse2D.Double(cx - 112, cy - 112, 224, 224));
        g.setColor(new Color(168, 85, 247, 24));
        g.fill(new Ellipse2D.Double(cx - 86, cy - 86, 172, 172));
        g.setColor(new Color(56, 189, 248, 32));
        g.fill(new Ellipse2D.Double(cx - 56, cy - 56, 112, 112));

        // Concentric outer glowing cyan double-rings
        g.setStroke(new BasicStroke(2.2f));
        g.setColor(new Color(186, 230, 253, 235));
        g.draw(new Ellipse2D.Double(cx - 112, cy - 112, 224, 224));
        g.setStroke(new BasicStroke(1.3f));
        g.setColor(new Color(56, 189, 248, 215));
        g.draw(new Ellipse2D.Double(cx - 104, cy - 104, 208, 208));

        // 36 precision astrolabe degree ticks along outer band
        for (int i = 0; i < 36; i++) {
            double ang = Math.toRadians(i * 10.0);
            double r0 = (i % 3 == 0) ? 100.0 : 104.0;
            double r1 = 112.0;
            g.setStroke(new BasicStroke(i % 3 == 0 ? 1.8f : 1.0f));
            g.setColor(i % 9 == 0 ? ARCANE_GOLD_BRIGHT : new Color(125, 211, 252, 205));
            g.drawLine((int) Math.round(cx + r0 * Math.cos(ang)),
                    (int) Math.round(cy + r0 * Math.sin(ang)),
                    (int) Math.round(cx + r1 * Math.cos(ang)),
                    (int) Math.round(cy + r1 * Math.sin(ang)));
        }

        // Inscribed glowing golden 8-point starlight octagram
        drawRotatedSquare(g, (int) cx, (int) cy, 98, 0.0, new Color(245, 179, 26, 220), 2.0f);
        drawRotatedSquare(g, (int) cx, (int) cy, 98, Math.PI / 4.0, new Color(252, 211, 77, 225), 2.0f);

        // Star vertices glowing dots
        for (int i = 0; i < 8; i++) {
            double ang = Math.toRadians(i * 45.0);
            int vx = (int) Math.round(cx + 98 * Math.cos(ang));
            int vy = (int) Math.round(cy + 98 * Math.sin(ang));
            g.setColor(ARCANE_GOLD_BRIGHT);
            g.fillOval(vx - 3, vy - 3, 6, 6);
            g.setColor(Color.WHITE);
            g.fillOval(vx - 1, vy - 1, 2, 2);
        }

        // Inner arcane-violet & cyan orbital rings
        g.setStroke(new BasicStroke(1.8f));
        g.setColor(new Color(192, 132, 252, 215));
        g.draw(new Ellipse2D.Double(cx - 66, cy - 66, 132, 132));
        g.setStroke(new BasicStroke(1.4f));
        g.setColor(new Color(56, 189, 248, 225));
        g.draw(new Ellipse2D.Double(cx - 56, cy - 56, 112, 112));

        // 12 micro-rune dashes between r=56 and r=66 + 4 cardinal diamond markers
        for (int i = 0; i < 12; i++) {
            double ang = Math.toRadians(i * 30.0);
            g.setStroke(new BasicStroke(1.5f));
            g.setColor(new Color(224, 242, 254, 195));
            g.drawLine((int) Math.round(cx + 57 * Math.cos(ang)),
                    (int) Math.round(cy + 57 * Math.sin(ang)),
                    (int) Math.round(cx + 65 * Math.cos(ang)),
                    (int) Math.round(cy + 65 * Math.sin(ang)));
        }
        for (int i = 0; i < 4; i++) {
            double ang = Math.toRadians(i * 90.0);
            int dx = (int) Math.round(cx + 61 * Math.cos(ang));
            int dy = (int) Math.round(cy + 61 * Math.sin(ang));
            Polygon dia = new Polygon(new int[]{dx, dx + 5, dx, dx - 5},
                    new int[]{dy - 5, dy, dy + 5, dy}, 4);
            g.setColor(ARCANE_GOLD_BRIGHT);
            g.fillPolygon(dia);
        }

        // Luminous central compass reticle + 4-point starlight core
        g.setStroke(new BasicStroke(1.6f));
        g.setColor(new Color(186, 230, 253, 230));
        g.draw(new Ellipse2D.Double(cx - 22, cy - 22, 44, 44));
        int icx = (int) cx;
        int icy = (int) cy;
        Polygon coreStar = new Polygon(
                new int[]{icx, icx + 4, icx + 15, icx + 4, icx, icx - 4, icx - 15, icx - 4},
                new int[]{icy - 15, icy - 4, icy, icy + 4, icy + 15, icy + 4, icy, icy - 4},
                8);
        g.setColor(Color.WHITE);
        g.fillPolygon(coreStar);
        g.setColor(ARCANE_CYAN);
        g.fillOval(icx - 3, icy - 3, 6, 6);

        g.dispose();
        return img;
    }

    /** Renders a hollow 240x240 orbital backdrop halo with zero graphics inside r < 84. */
    private BufferedImage renderBackdropHalo() {
        BufferedImage img = clearImage(CIRCLE_S, CIRCLE_S);
        Graphics2D g = hiGraphics(img);
        double cx = CIRCLE_S / 2.0;
        double cy = CIRCLE_S / 2.0;

        // Annular cyan/violet glow strictly confined to r=84..114
        g.setColor(new Color(56, 189, 248, 30));
        g.fill(new Ellipse2D.Double(cx - 114, cy - 114, 228, 228));
        g.setComposite(AlphaComposite.Clear);
        g.fill(new Ellipse2D.Double(cx - 84, cy - 84, 168, 168));
        g.setComposite(AlphaComposite.SrcOver);

        g.setStroke(new BasicStroke(2.2f));
        g.setColor(new Color(186, 230, 253, 235));
        g.draw(new Ellipse2D.Double(cx - 113, cy - 113, 226, 226));
        g.setStroke(new BasicStroke(1.3f));
        g.setColor(new Color(56, 189, 248, 210));
        g.draw(new Ellipse2D.Double(cx - 104, cy - 104, 208, 208));
        g.setStroke(new BasicStroke(1.5f));
        g.setColor(new Color(168, 85, 247, 215));
        g.draw(new Ellipse2D.Double(cx - 86, cy - 86, 172, 172));

        // 36 astrolabe ticks (r=104..113) + 12 inner rune spokes (r=86..96)
        for (int i = 0; i < 36; i++) {
            double ang = Math.toRadians(i * 10.0);
            double r0 = (i % 3 == 0) ? 101.0 : 105.0;
            g.setStroke(new BasicStroke(i % 3 == 0 ? 1.8f : 1.0f));
            g.setColor(i % 9 == 0 ? ARCANE_GOLD_BRIGHT : new Color(125, 211, 252, 205));
            g.drawLine((int) Math.round(cx + r0 * Math.cos(ang)),
                    (int) Math.round(cy + r0 * Math.sin(ang)),
                    (int) Math.round(cx + 113.0 * Math.cos(ang)),
                    (int) Math.round(cy + 113.0 * Math.sin(ang)));
        }
        for (int i = 0; i < 12; i++) {
            double ang = Math.toRadians(i * 30.0);
            g.setStroke(new BasicStroke(1.4f));
            g.setColor(new Color(192, 132, 252, 215));
            g.drawLine((int) Math.round(cx + 87.0 * Math.cos(ang)),
                    (int) Math.round(cy + 87.0 * Math.sin(ang)),
                    (int) Math.round(cx + 96.0 * Math.cos(ang)),
                    (int) Math.round(cy + 96.0 * Math.sin(ang)));
        }
        for (int i = 0; i < 8; i++) {
            double ang = Math.toRadians(i * 45.0);
            int vx = (int) Math.round(cx + 109.0 * Math.cos(ang));
            int vy = (int) Math.round(cy + 109.0 * Math.sin(ang));
            Polygon dia = new Polygon(new int[]{vx, vx + 4, vx, vx - 4},
                    new int[]{vy - 4, vy, vy + 4, vy}, 4);
            g.setColor(ARCANE_GOLD_BRIGHT);
            g.fillPolygon(dia);
            g.setColor(Color.WHITE);
            g.fillOval(vx - 1, vy - 1, 2, 2);
        }

        g.dispose();
        return img;
    }

    /** Renders a 160x120 translucent upward holographic projection cone. */
    private BufferedImage renderProjectionBeam() {
        BufferedImage img = clearImage(160, 120);
        Graphics2D g = hiGraphics(img);

        Polygon cone = new Polygon(
                new int[]{52, 108, 152, 8},
                new int[]{114, 114, 6, 6},
                4);
        g.setPaint(new GradientPaint(80, 114, new Color(56, 189, 248, 42),
                80, 6, new Color(168, 85, 247, 14)));
        g.fillPolygon(cone);

        g.setStroke(new BasicStroke(1.1f));
        g.setColor(new Color(186, 230, 253, 75));
        g.drawLine(56, 112, 18, 10);
        g.drawLine(80, 114, 80, 8);
        g.drawLine(104, 112, 142, 10);

        g.setStroke(new BasicStroke(1.2f));
        g.setColor(new Color(56, 189, 248, 108));
        g.draw(new Ellipse2D.Double(40, 85, 80, 14));
        g.setColor(new Color(252, 211, 77, 94));
        g.draw(new Ellipse2D.Double(22, 41, 116, 18));

        g.setStroke(new BasicStroke(1.0f));
        for (int y : new int[]{24, 48, 72, 98}) {
            int half = (y == 24) ? 26 : (y == 48 ? 22 : (y == 72 ? 18 : 14));
            g.setColor(new Color(186, 230, 253, 70));
            g.drawLine(80 - half, y, 80 - half + 6, y);
            g.drawLine(80 + half - 6, y, 80 + half, y);
        }

        g.dispose();
        return img;
    }

    private void drawArcaneCircleButton(Graphics2D g, int cx, int cy, int r, boolean active, int iconKind) {
        g.setColor(active ? ARCANE_GOLD : new Color(14, 23, 41, 232));
        g.fill(new Ellipse2D.Double(cx - r, cy - r, r * 2.0, r * 2.0));
        g.setStroke(new BasicStroke(active ? 1.8f : 1.4f));
        g.setColor(active ? ARCANE_GOLD_BRIGHT : ARCANE_CYAN);
        g.draw(new Ellipse2D.Double(cx - r, cy - r, r * 2.0, r * 2.0));

        double outerR = r + 3.8;
        g.setStroke(new BasicStroke(1.2f));
        g.setColor(active ? new Color(252, 211, 77, 225) : new Color(186, 230, 253, 185));
        g.draw(new Ellipse2D.Double(cx - outerR, cy - outerR, outerR * 2.0, outerR * 2.0));

        // 4 subtle cardinal compass ticks on outer halo
        g.setStroke(new BasicStroke(1.2f));
        for (int i = 0; i < 4; i++) {
            double ang = Math.toRadians(i * 90.0);
            g.drawLine((int) Math.round(cx + (outerR - 1.5) * Math.cos(ang)),
                    (int) Math.round(cy + (outerR - 1.5) * Math.sin(ang)),
                    (int) Math.round(cx + (outerR + 2.5) * Math.cos(ang)),
                    (int) Math.round(cy + (outerR + 2.5) * Math.sin(ang)));
        }

        drawVectorIcon(g, cx, cy, r * 0.56, active ? Color.WHITE : ARCANE_ICE, iconKind);
    }

    private void drawArcaneSubRow(Graphics2D g, int x, int y, int w, int h,
            boolean active, String label, int badgeKind) {
        g.setColor(active ? ARCANE_GOLD : new Color(14, 23, 41, 232));
        g.fillRect(x, y, w, h);
        g.setStroke(new BasicStroke(1.2f));
        g.setColor(active ? ARCANE_GOLD_BRIGHT : new Color(56, 189, 248, 210));
        g.drawRect(x, y, w, h);
        if (!active) {
            drawTechCorners(g, x, y, w, h, 4, ARCANE_CYAN);
        }

        int bx = x + h / 2;
        int by = y + h / 2;
        double br = h * 0.30;
        g.setColor(active ? new Color(255, 255, 255, 50) : new Color(30, 48, 84, 220));
        g.fill(new Ellipse2D.Double(bx - br, by - br, br * 2.0, br * 2.0));
        g.setStroke(new BasicStroke(1.1f));
        g.setColor(active ? Color.WHITE : ARCANE_CYAN);
        g.draw(new Ellipse2D.Double(bx - br, by - br, br * 2.0, br * 2.0));

        drawVectorIcon(g, bx, by, br * 0.65, active ? Color.WHITE : ARCANE_ICE, badgeKind);

        g.setFont(uiFontBold.deriveFont(h >= 44 ? 12.5f : 11.5f));
        g.setColor(active ? Color.WHITE : ARCANE_TEXT);
        g.drawString(label, x + h - 4, by + 4);
    }

    private static void drawTechCorners(Graphics2D g, int x, int y, int w, int h, int len, Color color) {
        g.setStroke(new BasicStroke(1.8f));
        g.setColor(color);
        g.drawLine(x, y, x + len, y);
        g.drawLine(x, y, x, y + len);
        g.drawLine(x + w, y, x + w - len, y);
        g.drawLine(x + w, y, x + w, y + len);
        g.drawLine(x, y + h, x + len, y + h);
        g.drawLine(x, y + h, x, y + h - len);
        g.drawLine(x + w, y + h, x + w - len, y + h);
        g.drawLine(x + w, y + h, x + w, y + h - len);
    }

    private static void drawRotatedSquare(Graphics2D g, int cx, int cy, double r, double angle, Color color) {
        drawRotatedSquare(g, cx, cy, r, angle, color, 1.0f);
    }

    private static void drawRotatedSquare(Graphics2D g, int cx, int cy, double r, double angle,
            Color color, float stroke) {
        int[] xs = new int[4];
        int[] ys = new int[4];
        for (int i = 0; i < 4; i++) {
            double a = angle + i * Math.PI / 2.0;
            xs[i] = (int) Math.round(cx + r * Math.cos(a));
            ys[i] = (int) Math.round(cy + r * Math.sin(a));
        }
        g.setStroke(new BasicStroke(stroke));
        g.setColor(color);
        g.drawPolygon(xs, ys, 4);
    }

    private static void drawVectorIcon(Graphics2D g, int cx, int cy, double s, Color color, int kind) {
        g.setColor(color);
        g.setStroke(new BasicStroke((float) Math.max(1.4, s * 0.16),
                BasicStroke.CAP_ROUND, BasicStroke.JOIN_ROUND));
        switch (kind) {
            case 0 -> {
                double hr = s * 0.34;
                g.fill(new Ellipse2D.Double(cx - hr, cy - s * 0.72, hr * 2.0, hr * 2.0));
                g.fill(new Arc2D.Double(cx - s * 0.72, cy - s * 0.04, s * 1.44, s * 1.32, 0, 180, Arc2D.PIE));
            }
            case 1 -> {
                double hr = s * 0.28;
                g.fill(new Ellipse2D.Double(cx - s * 0.56, cy - s * 0.62, hr * 2.0, hr * 2.0));
                g.fill(new Arc2D.Double(cx - s * 0.85, cy - s * 0.02, s * 1.12, s * 1.1, 0, 180, Arc2D.PIE));
                g.fill(new Ellipse2D.Double(cx + s * 0.04, cy - s * 0.50, hr * 1.8, hr * 1.8));
                g.fill(new Arc2D.Double(cx - s * 0.18, cy + s * 0.08, s * 0.96, s * 0.96, 0, 180, Arc2D.PIE));
            }
            case 2 -> {
                RoundRectangle2D box = new RoundRectangle2D.Double(
                        cx - s * 0.74, cy - s * 0.56, s * 1.48, s * 1.0, s * 0.35, s * 0.35);
                g.fill(box);
                Polygon tail = new Polygon(
                        new int[]{(int) (cx - s * 0.35), (int) (cx - s * 0.45), (int) (cx - s * 0.05)},
                        new int[]{(int) (cy + s * 0.40), (int) (cy + s * 0.76), (int) (cy + s * 0.40)},
                        3);
                g.fillPolygon(tail);
            }
            case 3 -> {
                double pr = s * 0.52;
                g.fill(new Ellipse2D.Double(cx - pr, cy - s * 0.76, pr * 2.0, pr * 2.0));
                Polygon tip = new Polygon(
                        new int[]{(int) (cx - pr * 0.82), cx, (int) (cx + pr * 0.82)},
                        new int[]{(int) (cy - s * 0.06), (int) (cy + s * 0.82), (int) (cy - s * 0.06)},
                        3);
                g.fillPolygon(tip);
                g.setColor(new Color(14, 23, 41, 220));
                g.fill(new Ellipse2D.Double(cx - s * 0.2, cy - s * 0.44, s * 0.4, s * 0.4));
            }
            default -> {
                g.setStroke(new BasicStroke((float) Math.max(1.8, s * 0.24)));
                g.draw(new Ellipse2D.Double(cx - s * 0.42, cy - s * 0.42, s * 0.84, s * 0.84));
                g.setStroke(new BasicStroke((float) Math.max(1.8, s * 0.22),
                        BasicStroke.CAP_ROUND, BasicStroke.JOIN_ROUND));
                for (int i = 0; i < 8; i++) {
                    double ang = Math.toRadians(i * 45.0);
                    g.drawLine((int) Math.round(cx + s * 0.48 * Math.cos(ang)),
                            (int) Math.round(cy + s * 0.48 * Math.sin(ang)),
                            (int) Math.round(cx + s * 0.74 * Math.cos(ang)),
                            (int) Math.round(cy + s * 0.74 * Math.sin(ang)));
                }
            }
        }
    }

    private static void drawArcaneSilhouetteAndNodes(Graphics2D g, int cx, int cy, double scale, boolean maidTab) {
        int ringR = (int) Math.round(47 * scale);
        int ringCy = cy + (int) Math.round(2 * scale);

        g.setStroke(new BasicStroke(1.3f));
        g.setColor(new Color(56, 189, 248, 175));
        g.drawOval(cx - ringR, ringCy - ringR, ringR * 2, ringR * 2);

        // 8 cardinal compass ticks around rune halo
        for (int i = 0; i < 8; i++) {
            double ang = Math.toRadians(i * 45.0);
            int r0 = ringR - 3;
            int r1 = ringR + 4;
            g.setColor(i % 2 == 0 ? ARCANE_GOLD_BRIGHT : ARCANE_CYAN);
            g.drawLine((int) Math.round(cx + r0 * Math.cos(ang)),
                    (int) Math.round(ringCy + r0 * Math.sin(ang)),
                    (int) Math.round(cx + r1 * Math.cos(ang)),
                    (int) Math.round(ringCy + r1 * Math.sin(ang)));
        }

        // Luminous ice-cyan silhouette with soft glow outline
        g.setColor(new Color(56, 189, 248, 95));
        int glowHeadR = (int) Math.round(11 * scale);
        g.fillOval(cx - glowHeadR, cy - (int) Math.round(47.5 * scale), glowHeadR * 2, glowHeadR * 2);

        g.setColor(ARCANE_ICE);
        int headR = (int) Math.round(9.5 * scale);
        g.fillOval(cx - headR, cy - (int) Math.round(46 * scale), headR * 2, headR * 2);
        Polygon torso = new Polygon(
                new int[]{
                        cx - (int) Math.round(13 * scale),
                        cx + (int) Math.round(13 * scale),
                        cx + (int) Math.round(9 * scale),
                        cx - (int) Math.round(9 * scale)
                },
                new int[]{
                        cy - (int) Math.round(24 * scale),
                        cy - (int) Math.round(24 * scale),
                        cy + (int) Math.round(12 * scale),
                        cy + (int) Math.round(12 * scale)
                },
                4);
        g.fillPolygon(torso);
        g.setStroke(new BasicStroke((float) (5.4 * scale), BasicStroke.CAP_ROUND, BasicStroke.JOIN_ROUND));
        g.drawLine(cx - (int) Math.round(13 * scale), cy - (int) Math.round(21 * scale),
                cx - (int) Math.round(21 * scale), cy + (int) Math.round(8 * scale));
        g.drawLine(cx + (int) Math.round(13 * scale), cy - (int) Math.round(21 * scale),
                cx + (int) Math.round(21 * scale), cy + (int) Math.round(8 * scale));
        g.setStroke(new BasicStroke((float) (6.4 * scale), BasicStroke.CAP_ROUND, BasicStroke.JOIN_ROUND));
        g.drawLine(cx - (int) Math.round(5.5 * scale), cy + (int) Math.round(12 * scale),
                cx - (int) Math.round(8.5 * scale), cy + (int) Math.round(46 * scale));
        g.drawLine(cx + (int) Math.round(5.5 * scale), cy + (int) Math.round(12 * scale),
                cx + (int) Math.round(8.5 * scale), cy + (int) Math.round(46 * scale));

        for (int i = 0; i < 10; i++) {
            double ang = Math.toRadians(i * 36.0 - 90.0);
            int nx = (int) Math.round(cx + ringR * Math.cos(ang));
            int ny = (int) Math.round(ringCy + ringR * Math.sin(ang));
            boolean lit = maidTab ? (i == 1 || i == 6) : (i == 2 || i == 7);
            int nr = lit ? 4 : 3;
            g.setColor(lit ? ARCANE_GOLD_BRIGHT : ARCANE_CYAN);
            g.fillOval(nx - nr, ny - nr, nr * 2, nr * 2);
        }
    }

    public static int glyphHiWidth(char ch) {
        return switch (ch) {
            case 'i', 'l', 'I', '.', ':' -> 4;
            case 'W', 'M' -> 12;
            case 'w', 'm' -> 10;
            default -> 8;
        };
    }

    private BufferedImage renderGlyphAtlas() {
        int cellW = 12;
        int cellH = 20;
        BufferedImage img = clearImage(cellW * CH_SET.length(), cellH);
        Graphics2D g = hiGraphics(img);
        Font baseFont = condensedFont.deriveFont(16.0f);

        for (int i = 0; i < CH_SET.length(); i++) {
            int x0 = i * cellW;
            char ch = CH_SET.charAt(i);
            int tw = glyphHiWidth(ch);
            img.setRGB(x0, cellH - 1, 0x01000000);
            img.setRGB(x0 + tw - 1, cellH - 1, 0x01000000);

            if (ch == ' ') {
                continue;
            }
            String s = String.valueOf(ch);
            Font f = baseFont;
            g.setFont(f);
            FontMetrics fm = g.getFontMetrics();
            int sw = fm.stringWidth(s);
            if (sw > tw - 1) {
                float scaledPt = Math.max(11.0f, 16.0f * (tw - 1) / (float) sw);
                f = baseFont.deriveFont(scaledPt);
                g.setFont(f);
                fm = g.getFontMetrics();
                sw = fm.stringWidth(s);
            }
            int baseline = (cellH - fm.getHeight()) / 2 + fm.getAscent();
            int tx = x0 + Math.max(0, (tw - sw) / 2);

            g.setClip(x0, 0, tw, cellH);
            g.setColor(new Color(8, 12, 24, 190));
            g.drawString(s, tx + 1, baseline + 1);
            g.setColor(Color.WHITE);
            g.drawString(s, tx, baseline);
            g.setClip(null);
        }
        g.dispose();
        return img;
    }

    private byte[] buildSpaceFont() {
        StringBuilder sb = new StringBuilder();
        sb.append("{\n  \"providers\": [\n    {\n      \"type\": \"space\",\n      \"advances\": {\n");
        Map<Character, Integer> adv = spaceAdvances();
        int idx = 0;
        for (Map.Entry<Character, Integer> e : adv.entrySet()) {
            idx++;
            sb.append(String.format("        \"\\u%04X\": %d%s%n",
                    (int) e.getKey(), e.getValue(), idx < adv.size() ? "," : ""));
        }
        sb.append("      }\n    }\n  ]\n}\n");
        return sb.toString().getBytes(StandardCharsets.UTF_8);
    }

    public static Map<Character, Integer> spaceAdvances() {
        Map<Character, Integer> map = new LinkedHashMap<>();
        int[] bits = {1, 2, 4, 8, 16, 32, 64, 128, 256};
        for (int i = 0; i < bits.length; i++) {
            map.put((char) ('\uF800' + i), -bits[i]);
            map.put((char) ('\uF810' + i), bits[i]);
        }
        return map;
    }

    private byte[] buildHudFontJson(Map<String, FontEntry> entries) {
        StringBuilder sb = new StringBuilder("{\n  \"providers\": [\n");
        int idx = 0;
        for (FontEntry fe : entries.values()) {
            idx++;
            sb.append("    {\n");
            sb.append("      \"type\": \"bitmap\",\n");
            sb.append("      \"file\": \"").append(fe.file).append("\",\n");
            sb.append("      \"height\": ").append(fe.height).append(",\n");
            sb.append("      \"ascent\": ").append(fe.ascent).append(",\n");
            sb.append("      \"chars\": [");
            for (int r = 0; r < fe.chars.length; r++) {
                if (r > 0) sb.append(", ");
                sb.append("\"").append(escapeJson(fe.chars[r])).append("\"");
            }
            sb.append("]\n    }").append(idx < entries.size() ? "," : "").append("\n");
        }
        sb.append("  ]\n}\n");
        return sb.toString().getBytes(StandardCharsets.UTF_8);
    }

    private static String escapeJson(String s) {
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            if (c < 0x20 || c >= 0x7F) {
                sb.append(String.format("\\u%04x", (int) c));
            } else if (c == '"' || c == '\\') {
                sb.append('\\').append(c);
            } else {
                sb.append(c);
            }
        }
        return sb.toString();
    }

    private byte[] buildVertexShader() {
        return """
                #version 150

                #moj_import <fog.glsl>

                in vec3 Position;
                in vec4 Color;
                in vec2 UV0;
                in ivec2 UV2;

                uniform sampler2D Sampler2;

                uniform mat4 ModelViewMat;
                uniform mat4 ProjMat;
                uniform int FogShape;

                out float vertexDistance;
                out vec4 vertexColor;
                out vec2 texCoord0;

                void main() {
                    vec3 pos = Position;
                    vec4 light = texelFetch(Sampler2, UV2 / 16, 0);
                    vec4 outColor = Color * light;

                    bool isGuiOrtho = abs(ProjMat[3][0] + 1.0) < 0.01 && abs(ProjMat[3][1] - 1.0) < 0.01;
                    if (isGuiOrtho) {
                        ivec3 c = ivec3(round(Color.rgb * 255.0));

                        // Discard custom drop-shadow vertices so HUD/skillbar/target stay ultra crisp
                        if (c == ivec3(63, 62, 62) || c == ivec3(62, 63, 61)
                                || c == ivec3(61, 62, 63) || c == ivec3(63, 61, 62)
                                || c == ivec3(62, 61, 63) || c == ivec3(63, 62, 61)
                                || c == ivec3(61, 63, 62) || c == ivec3(60, 62, 62)
                                || c == ivec3(60, 63, 61) || c == ivec3(60, 61, 63)) {
                            gl_Position = vec4(-10.0, -10.0, -10.0, 1.0);
                            vertexDistance = 0.0;
                            vertexColor = vec4(0.0);
                            texCoord0 = UV0;
                            return;
                        }

                        float guiWidth = 2.0 / ProjMat[0][0];

                        // #FCFAF8 -> 231-px HUD graphics pinned at top-left (8, 8)
                        if (c == ivec3(252, 250, 248)) {
                            pos.x += -(guiWidth * 0.5) + 115.5 + 8.0;
                            pos.y += 5.0;
                            outColor = vec4(1.0, 1.0, 1.0, Color.a) * light;
                        }
                        // #F8FCF4 -> HUD crisp ice-white text pinned with top-left HUD
                        else if (c == ivec3(248, 252, 244)) {
                            pos.x += -(guiWidth * 0.5) + 115.5 + 8.0;
                            pos.y += 5.0;
                            outColor = vec4(0.95, 0.98, 1.0, Color.a) * light;
                        }
                        // #F4F8FC -> HUD solar-gold LV accent pinned with top-left HUD
                        else if (c == ivec3(244, 248, 252)) {
                            pos.x += -(guiWidth * 0.5) + 115.5 + 8.0;
                            pos.y += 5.0;
                            outColor = vec4(0.99, 0.83, 0.30, Color.a) * light;
                        }
                        // #F0FAF8 -> 191-px Target HUD graphics pinned at top-right (guiWidth - 8 - 191, 8)
                        else if (c == ivec3(240, 250, 248)) {
                            pos.x += (guiWidth * 0.5) - 95.5 - 8.0;
                            pos.y += -14.0;
                            outColor = vec4(1.0, 1.0, 1.0, Color.a) * light;
                        }
                        // #F0FCF4 -> Target HUD crisp ice-white text pinned at top-right
                        else if (c == ivec3(240, 252, 244)) {
                            pos.x += (guiWidth * 0.5) - 95.5 - 8.0;
                            pos.y += -14.0;
                            outColor = vec4(0.95, 0.98, 1.0, Color.a) * light;
                        }
                        // #F0F4FC -> Target HUD solar-gold accent text pinned at top-right
                        else if (c == ivec3(240, 244, 252)) {
                            pos.x += (guiWidth * 0.5) - 95.5 - 8.0;
                            pos.y += -14.0;
                            outColor = vec4(0.99, 0.83, 0.30, Color.a) * light;
                        }
                        // #FCF4F8 -> ActionBar skill strip (centered above hotbar, pure RGBA)
                        else if (c == ivec3(252, 244, 248)) {
                            outColor = vec4(1.0, 1.0, 1.0, Color.a) * light;
                        }
                        // #FCF8F4 -> ActionBar solar-gold dynamic badge text (centered, shadowless)
                        else if (c == ivec3(252, 248, 244)) {
                            outColor = vec4(0.99, 0.83, 0.30, Color.a) * light;
                        }
                        // #F4FCF8 -> ActionBar ice-white dynamic badge text (centered, shadowless)
                        else if (c == ivec3(244, 252, 248)) {
                            outColor = vec4(0.95, 0.98, 1.0, Color.a) * light;
                        }
                        // #F8F4FC -> Chest GUI overlay (pure RGBA)
                        else if (c == ivec3(248, 244, 252)) {
                            outColor = vec4(1.0, 1.0, 1.0, Color.a) * light;
                        }
                        // Vanilla XP level green (0x80FF20 = RGB 128,255,32) -> Arcane Solar Gold
                        else if (c == ivec3(128, 255, 32)) {
                            outColor = vec4(0.99, 0.83, 0.30, Color.a) * light;
                        }
                    }

                    gl_Position = ProjMat * ModelViewMat * vec4(pos, 1.0);
                    vertexDistance = fog_distance(pos, FogShape);
                    vertexColor = outColor;
                    texCoord0 = UV0;
                }
                """.getBytes(StandardCharsets.UTF_8);
    }

    private static final class ColorBox {
        final List<Map.Entry<Integer, Integer>> items;
        final long weight;
        final int minR, maxR, minG, maxG, minB, maxB, minA, maxA;

        ColorBox(List<Map.Entry<Integer, Integer>> items) {
            this.items = items;
            int r0 = 255, r1 = 0, g0 = 255, g1 = 0, b0 = 255, b1 = 0, a0 = 255, a1 = 0;
            long wSum = 0L;
            for (Map.Entry<Integer, Integer> entry : items) {
                int argb = entry.getKey();
                int a = (argb >>> 24) & 0xFF;
                int r = (argb >>> 16) & 0xFF;
                int g = (argb >>> 8) & 0xFF;
                int b = argb & 0xFF;
                if (r < r0) r0 = r;
                if (r > r1) r1 = r;
                if (g < g0) g0 = g;
                if (g > g1) g1 = g;
                if (b < b0) b0 = b;
                if (b > b1) b1 = b;
                if (a < a0) a0 = a;
                if (a > a1) a1 = a;
                wSum += entry.getValue();
            }
            this.minR = r0;
            this.maxR = r1;
            this.minG = g0;
            this.maxG = g1;
            this.minB = b0;
            this.maxB = b1;
            this.minA = a0;
            this.maxA = a1;
            this.weight = wSum;
        }

        int axisSpan(int axis) {
            return switch (axis) {
                case 0 -> maxR - minR;
                case 1 -> maxG - minG;
                case 2 -> maxB - minB;
                default -> (maxA - minA) * 2;
            };
        }

        int widestAxis() {
            int bestAxis = 3;
            int bestSpan = axisSpan(3);
            for (int axis = 0; axis < 3; axis++) {
                int span = axisSpan(axis);
                if (span > bestSpan) {
                    bestSpan = span;
                    bestAxis = axis;
                }
            }
            return bestAxis;
        }

        double score() {
            if (items.size() <= 1) return -1.0;
            int span = axisSpan(widestAxis());
            if (span <= 0) return -1.0;
            return span * Math.sqrt((double) weight);
        }

        static int channel(int argb, int axis) {
            return switch (axis) {
                case 0 -> (argb >>> 16) & 0xFF;
                case 1 -> (argb >>> 8) & 0xFF;
                case 2 -> argb & 0xFF;
                default -> (argb >>> 24) & 0xFF;
            };
        }
    }

    /**
     * Converts any ARGB image to an 8-bit indexed PNG palette (max 256 entries),
     * preserving exact index 0 for alpha=0 and exact index 1 for 0x01000000 grid anchors.
     * Falls back to 4D RGBA median-cut when unique colors exceed the 256-entry budget.
     */
    private static BufferedImage toIndexed256(BufferedImage src, int paletteCap) {
        final int anchorArgb = 0x01000000;
        int w = src.getWidth();
        int h = src.getHeight();
        boolean hasAnchor = false;
        Map<Integer, Integer> counts = new LinkedHashMap<>();
        for (int y = 0; y < h; y++) {
            for (int x = 0; x < w; x++) {
                int argb = src.getRGB(x, y);
                int alpha = (argb >>> 24) & 0xFF;
                if (alpha == 0) continue;
                if (argb == anchorArgb) {
                    hasAnchor = true;
                    continue;
                }
                counts.merge(argb, 1, Integer::sum);
            }
        }

        int reserved = hasAnchor ? 2 : 1;
        int maxColors = Math.max(8, Math.min(128, paletteCap)) - reserved;
        int n;
        byte[] r;
        byte[] g;
        byte[] b;
        byte[] a;
        Map<Integer, Integer> colorToIdx = new HashMap<>(counts.size() * 2 + 1);

        if (counts.size() <= maxColors) {
            n = reserved + counts.size();
            r = new byte[n];
            g = new byte[n];
            b = new byte[n];
            a = new byte[n];
            if (hasAnchor) {
                a[1] = 1;
            }
            int idx = reserved;
            for (Integer argbObj : counts.keySet()) {
                int argb = argbObj;
                a[idx] = (byte) ((argb >>> 24) & 0xFF);
                r[idx] = (byte) ((argb >>> 16) & 0xFF);
                g[idx] = (byte) ((argb >>> 8) & 0xFF);
                b[idx] = (byte) (argb & 0xFF);
                colorToIdx.put(argbObj, idx++);
            }
        } else {
            List<ColorBox> boxes = new ArrayList<>(maxColors);
            boxes.add(new ColorBox(new ArrayList<>(counts.entrySet())));
            while (boxes.size() < maxColors) {
                int bestIdx = -1;
                double bestScore = 0.0;
                for (int i = 0; i < boxes.size(); i++) {
                    double s = boxes.get(i).score();
                    if (s > bestScore) {
                        bestScore = s;
                        bestIdx = i;
                    }
                }
                if (bestIdx < 0) break;

                ColorBox target = boxes.get(bestIdx);
                int axis = target.widestAxis();
                List<Map.Entry<Integer, Integer>> sorted = new ArrayList<>(target.items);
                sorted.sort(Comparator.comparingInt(e -> ColorBox.channel(e.getKey(), axis)));

                long halfWeight = target.weight / 2L;
                long acc = 0L;
                int split = 0;
                while (split < sorted.size() - 1) {
                    acc += sorted.get(split).getValue();
                    split++;
                    if (acc >= halfWeight) break;
                }
                split = Math.max(1, Math.min(sorted.size() - 1, split));

                boxes.set(bestIdx, new ColorBox(sorted.subList(0, split)));
                boxes.add(new ColorBox(sorted.subList(split, sorted.size())));
            }

            n = reserved + boxes.size();
            r = new byte[n];
            g = new byte[n];
            b = new byte[n];
            a = new byte[n];
            if (hasAnchor) {
                a[1] = 1;
            }
            for (int i = 0; i < boxes.size(); i++) {
                ColorBox box = boxes.get(i);
                long sumR = 0L, sumG = 0L, sumB = 0L, sumA = 0L, wSum = 0L;
                boolean allOpaque = true;
                for (Map.Entry<Integer, Integer> entry : box.items) {
                    int argb = entry.getKey();
                    int wPx = entry.getValue();
                    int ca = (argb >>> 24) & 0xFF;
                    if (ca != 255) allOpaque = false;
                    sumR += (long) ((argb >>> 16) & 0xFF) * wPx;
                    sumG += (long) ((argb >>> 8) & 0xFF) * wPx;
                    sumB += (long) (argb & 0xFF) * wPx;
                    sumA += (long) ca * wPx;
                    wSum += wPx;
                }
                int palIdx = reserved + i;
                int repR = (int) Math.round(sumR / (double) wSum);
                int repG = (int) Math.round(sumG / (double) wSum);
                int repB = (int) Math.round(sumB / (double) wSum);
                int repA = allOpaque ? 255 : Math.max(2, Math.min(254, (int) Math.round(sumA / (double) wSum)));
                r[palIdx] = (byte) Math.max(0, Math.min(255, repR));
                g[palIdx] = (byte) Math.max(0, Math.min(255, repG));
                b[palIdx] = (byte) Math.max(0, Math.min(255, repB));
                a[palIdx] = (byte) repA;
                for (Map.Entry<Integer, Integer> entry : box.items) {
                    colorToIdx.put(entry.getKey(), palIdx);
                }
            }
        }

        IndexColorModel icm = new IndexColorModel(8, n, r, g, b, a);
        BufferedImage indexed = new BufferedImage(w, h, BufferedImage.TYPE_BYTE_INDEXED, icm);
        WritableRaster raster = indexed.getRaster();
        for (int y = 0; y < h; y++) {
            for (int x = 0; x < w; x++) {
                int argb = src.getRGB(x, y);
                int alpha = (argb >>> 24) & 0xFF;
                int palIdx;
                if (alpha == 0) {
                    palIdx = 0;
                } else if (hasAnchor && argb == anchorArgb) {
                    palIdx = 1;
                } else {
                    palIdx = colorToIdx.getOrDefault(argb, 0);
                }
                raster.setSample(x, y, 0, palIdx);
            }
        }
        return indexed;
    }

    private static byte[] pngBytes(BufferedImage img) throws IOException {
        return pngBytes(img, 128);
    }

    static byte[] pngBytes(BufferedImage img, int paletteCap) throws IOException {
        BufferedImage encoded = toIndexed256(img, paletteCap);
        ByteArrayOutputStream baos = new ByteArrayOutputStream();
        Iterator<ImageWriter> writers = ImageIO.getImageWritersByFormatName("png");
        if (writers.hasNext()) {
            ImageWriter writer = writers.next();
            try (ImageOutputStream ios = ImageIO.createImageOutputStream(baos)) {
                writer.setOutput(ios);
                ImageWriteParam param = writer.getDefaultWriteParam();
                if (param.canWriteCompressed()) {
                    param.setCompressionMode(ImageWriteParam.MODE_EXPLICIT);
                    param.setCompressionQuality(0.0f);
                }
                writer.write(null, new IIOImage(encoded, null, null), param);
            } finally {
                writer.dispose();
            }
            return baos.toByteArray();
        }
        ImageIO.write(encoded, "PNG", baos);
        return baos.toByteArray();
    }

    private static byte[] jsonBytes(String s) {
        return s.getBytes(StandardCharsets.UTF_8);
    }

    private record FontEntry(String file, int height, int ascent, String[] chars) {}
}
