import java.awt.image.BufferedImage;
import java.io.IOException;
import java.nio.file.*;
import javax.imageio.ImageIO;

/**
 * Build-time rasterizer for the two master illustrations. A single sprite must fit the
 * game's 256 px glyph page, even when the displayed text only uses 16 logical pixels.
 * Each tile has its own sampling boundary. No source files are changed.
 * Usage from paper/qideng: java society/tools/PortraitFont.java
 */
public final class PortraitFont {
    private static final int SIZE=192;
    private static final Path HERE=Path.of("society","companion");
    private static void compile(String key,int rows)throws IOException{
        var art=ImageIO.read(HERE.resolve(key+".png").toFile());
        int s=art.getWidth()/3;
        if(art.getWidth()!=3*s||art.getHeight()!=s*rows||s<SIZE)throw new IOException("wrong layout");
        var atlas=new BufferedImage(3*SIZE,rows*SIZE,BufferedImage.TYPE_INT_RGB);
        for(int y=0;y<atlas.getHeight();y++)for(int x=0;x<atlas.getWidth();x++){
            int red=0,green=0,blue=0;
            // 8x8 regular supersampling. Never sample an adjacent card.
            for(int i=1;i<16;i+=2)for(int j=1;j<16;j+=2){
                int rgb=art.getRGB((x*16+i)*s/(SIZE*16),(y*16+j)*s/(SIZE*16));
                red+=rgb>>16&255;
                green+=rgb>>8&255;
                blue+=rgb&255;
            }
            atlas.setRGB(x,y,((red+32)>>6)<<16 | ((green+32)>>6)<<8 | ((blue+32)>>6));
        }
        if(!ImageIO.write(atlas,"png",HERE.resolve(key+"-glyphs.png").toFile()))throw new IOException("PNG writer");
    }
    public static void main(String[] args)throws IOException{
        compile("harbour",1);
        compile("atelier",2);
    }
}
