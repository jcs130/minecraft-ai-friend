import java.awt.Image;
import java.awt.image.BufferedImage;
import java.io.*;
import java.nio.file.*;
import javax.imageio.ImageIO;

/** Offline resource compilation. All pixels of the approved banner fit in three 192px bitmap glyphs. */
class StationTextures {
    public static void main(String[] args) throws IOException {
        Path source=Path.of(args[0]), output=Path.of(args[1]);
        Files.createDirectories(output);
        for(String id:new String[]{"alia","qiyue","ferry","chart","station","bell","lights"}) {
            var art=ImageIO.read(source.resolve(id+".png").toFile());
            if(art.getWidth()!=art.getHeight()*3) throw new IOException("expected panoramic illustration");
            var strip=new BufferedImage(576,192,BufferedImage.TYPE_INT_RGB);
            var pen=strip.createGraphics();
            pen.drawImage(art.getScaledInstance(576,192,Image.SCALE_AREA_AVERAGING),0,0,null);
            pen.dispose();
            for(int i=0;i<3;i++) {
                if(!ImageIO.write(strip.getSubimage(i*192,0,192,192),"png",
                        output.resolve(id+i+".png").toFile())) throw new IOException(id);
            }
        }
    }
}
