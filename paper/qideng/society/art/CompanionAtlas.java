import java.awt.*;
import java.awt.image.BufferedImage;
import java.io.*;
import java.nio.file.*;
import javax.imageio.ImageIO;

/** Offline atlas compiler. Preserve every original square and its alpha at the client glyph resolution. */
final class CompanionAtlas {
    public static void main(String[] args)throws Exception{
        var sheet=ImageIO.read(Path.of(args[0]).toFile());
        if(sheet.getWidth()!=1536||sheet.getHeight()!=1024)throw new IOException("3 x 2 portrait atlas expected");
        Path folder=Files.createDirectories(Path.of(args[1]));
        for(int i=0;i<6;i++){
            var tile=sheet.getSubimage((i%3)*512,(i/3)*512,512,512);
            var sprite=new BufferedImage(192,192,BufferedImage.TYPE_INT_ARGB);
            var canvas=sprite.createGraphics();
            canvas.drawImage(tile.getScaledInstance(192,192,Image.SCALE_AREA_AVERAGING),0,0,null);
            canvas.dispose();
            if(!ImageIO.write(sprite,"png",folder.resolve("job"+i+".png").toFile()))throw new IOException("encoder");
        }
    }
}