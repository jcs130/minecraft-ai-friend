import java.awt.Image;
import java.awt.image.BufferedImage;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import javax.imageio.ImageIO;

/**
 * Offline Cloud City 3:1 banner compiler.
 * Reads full-bleed raw scenes (PNG/JPG), center-crops to exact 3:1 aspect ratio,
 * downscales cleanly to 576x192, and splits into three 192x192 font glyph tiles.
 */
final class BannerTextures {
    private static final String[] SCENES = {"plaza", "forge", "court", "spire"};

    private BannerTextures() {}

    public static void main(String[] args) throws IOException {
        if (args.length < 2) {
            throw new IllegalArgumentException("Usage: BannerTextures <raw-dir> <tile-out-dir> [preview-dir]");
        }
        Path rawDir = Path.of(args[0]);
        Path outDir = Path.of(args[1]);
        Path previewDir = args.length >= 3 ? Path.of(args[2]) : null;
        Files.createDirectories(outDir);
        if (previewDir != null) {
            Files.createDirectories(previewDir);
        }

        for (String id : SCENES) {
            BufferedImage src = readScene(rawDir, id);
            int w = src.getWidth();
            int h = src.getHeight();
            int cropW = Math.min(w, h * 3);
            int cropH = cropW / 3;
            int x0 = Math.max(0, (w - cropW) / 2);
            int y0 = Math.max(0, (h - cropH) / 2);
            BufferedImage cropped = src.getSubimage(x0, y0, cropW, cropH);

            BufferedImage strip = new BufferedImage(576, 192, BufferedImage.TYPE_INT_RGB);
            var pen = strip.createGraphics();
            pen.drawImage(cropped.getScaledInstance(576, 192, Image.SCALE_AREA_AVERAGING), 0, 0, null);
            pen.dispose();

            if (previewDir != null) {
                Path stripOut = previewDir.resolve("banner-" + id + ".png");
                if (!ImageIO.write(strip, "png", stripOut.toFile())) {
                    throw new IOException("Failed writing preview strip " + stripOut);
                }
            }
            for (int i = 0; i < 3; i++) {
                Path tileOut = outDir.resolve(id + i + ".png");
                if (!ImageIO.write(strip.getSubimage(i * 192, 0, 192, 192), "png", tileOut.toFile())) {
                    throw new IOException("Failed writing tile " + tileOut);
                }
            }
            System.out.printf("Compiled %s: raw=%dx%d crop=%dx%d@(%d,%d) -> 3x192x192%n",
                    id, w, h, cropW, cropH, x0, y0);
        }
    }

    private static BufferedImage readScene(Path rawDir, String id) throws IOException {
        for (String ext : new String[]{".png", ".jpg", ".jpeg"}) {
            Path candidate = rawDir.resolve(id + ext);
            if (Files.isRegularFile(candidate)) {
                BufferedImage img = ImageIO.read(candidate.toFile());
                if (img == null) {
                    throw new IOException("Unreadable image: " + candidate);
                }
                return img;
            }
        }
        throw new IOException("Missing raw scene for " + id + " in " + rawDir);
    }
}
