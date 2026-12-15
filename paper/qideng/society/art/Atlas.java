import java.awt.RenderingHints;
import java.awt.image.BufferedImage;
import javax.imageio.ImageIO;
import java.nio.file.*;
import java.util.*;

/** Compile five generated 4x2 portrait sheets into the resource pack's per-person font tiles.
 * Run from paper/qideng with Java 25. Regular pack builds consume the checked-in tiles. */
class Atlas {
    static final String[][] ROWS={
        {"r01","r02","r03","r04", "r05","r06","r07","r08"},
        {"r09","r10","r11","r12", "s00","s01","s02","s03"},
        {"s04","s10","s11","s12", "s13","s14","s20","s21"},
        {"s22","s23","s24","smith", "armor","cleric","fletch","sheep"},
        {"flag","ward","linxi","suli", "vera","mia","barton","allen"}
    };
    public static void main(String[] args) throws Exception {
        if(args.length!=2)throw new IllegalArgumentException("atlas source directory, output directory");
        Path out=Files.createDirectories(Path.of(args[1]));
        var seen=new HashSet<String>();
        for(int n=0;n<ROWS.length;n++) {
            var src=ImageIO.read(Path.of(args[0],"sheet-"+(n+1)+".png").toFile());
            int w=src.getWidth()/4,h=src.getHeight()/2;
            if(w<320 || h<460 || Math.abs((double)w/h-2.0/3.0)>.055)throw new IllegalArgumentException("sheet "+n);
            for(int i=0;i<ROWS[n].length;i++) {
                var name=ROWS[n][i];
                int x=i%4*w,y=i/4*h;
                var image=new BufferedImage(161,249,BufferedImage.TYPE_INT_RGB);
                var g=image.createGraphics();
                try {
                    g.setRenderingHint(RenderingHints.KEY_INTERPOLATION, RenderingHints.VALUE_INTERPOLATION_BICUBIC);
                    int pad=(w-(h-10)*161/249)/2;
                    g.drawImage(src,0,0,161,249,x+pad,y+5,x+w-pad,y+h-5,null);
                } finally { g.dispose(); }
                if(!seen.add(name) || !ImageIO.write(image,"png",out.resolve(name+".png").toFile()))
                    throw new IllegalStateException(name);
            }
        }
        System.out.println("Portrait atlas compiled for "+seen.size()+" residents");
    }
}
