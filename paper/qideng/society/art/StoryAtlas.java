import java.awt.*;
import java.awt.image.BufferedImage;
import java.nio.file.*;
import javax.imageio.ImageIO;
import java.util.*;

/** Offline asset import only. The released plugin never reads an atlas from a user or a network. */
final class StoryAtlas {
    static final String[] CAST={"r05","r01","r02","r09","mia","suli"};
    static final String[] WITNESSES={"r06","r02","r01","r10","suli","mia"};
    static BufferedImage cut(BufferedImage src,int x,int y,int w,int h,int width,int height) {
        var image=new BufferedImage(width,height,BufferedImage.TYPE_INT_RGB);
        var g=image.createGraphics();
        try {
            g.setRenderingHint(RenderingHints.KEY_INTERPOLATION,RenderingHints.VALUE_INTERPOLATION_BICUBIC);
            g.drawImage(src,0,0,width,height,x,y,x+w,y+h,null);
        } finally { g.dispose(); }
        return image;
    }
    static void save(Path p,String name,BufferedImage b) throws Exception {
        if(!ImageIO.write(b,"png",p.resolve(name+".png").toFile())) throw new IllegalStateException();
    }
    public static void main(String[] args) throws Exception {
        var folder=Path.of(args[0]);
        var dest=Files.createDirectories(Path.of(args[1]));
        for(int i=0;i<CAST.length;i++) {
            var key=CAST[i];
            var closeup=ImageIO.read(folder.resolve("qd17-story-"+(i/2+1)+".png").toFile());
            int w=closeup.getWidth()/4,h=closeup.getHeight()/2;
            if(w<300 || h<420) throw new IllegalStateException("grid");
            for(int j=0;j<4;j++) {
                int height=Math.min(h-8,Math.round((w-8)*112f/108));
                save(dest,key+"_"+j,cut(closeup,w*j+4,i%2*h+4,w-8,height,162,168));
            }
            panorama(folder.resolve("qd17-scene-"+key+".png"),dest,key,4);
            String who=WITNESSES[i];
            panorama(folder.resolve("qd17-witness-"+who+".png"),dest,"clue_"+who,0);
        }
    }
    static void panorama(Path source,Path dest,String key,int offset) throws Exception {
        var wide=ImageIO.read(source.toFile());
        int sw=wide.getWidth(),sh=wide.getHeight()/2;
        System.out.println(key+" "+sw+"x"+sh);
        if(sw<1000 || sh<380) throw new IllegalStateException("panorama");
        for(int j=0;j<2;j++) {
            // Trim only the central atlas seam. Keep the whole vertical extent for full-length figures.
            int width=Math.min(sw,Math.round((sh-6)*304f/112));
            var panel=cut(wide,(sw-width)/2,sh*j+3,width,sh-6,456,168);
            for(int k=0;k<2;k++) save(dest,key+"_"+(offset+2*j+k),panel.getSubimage(k*228,0,228,168));
        }
    }
}
