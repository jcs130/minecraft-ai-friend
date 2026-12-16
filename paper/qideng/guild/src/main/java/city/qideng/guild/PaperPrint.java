package city.qideng.guild;

import java.awt.image.BufferedImage;
import java.util.*;
import org.bukkit.entity.Player;
import org.bukkit.map.*;

/** One 256x256 print, split *after* colour diffusion so adjacent frames share their edge. */
@SuppressWarnings("deprecation")
final class PaperPrint extends MapRenderer {
    static final int SIDE=128;
    private final Map<MapCanvas,byte[]> painted=new WeakHashMap<>();
    private final java.util.function.Function<Player,byte[]> privateView;
    private byte[] pixels;
    PaperPrint(byte[] pixels) { this(pixels,null); }
    PaperPrint(byte[] cover,java.util.function.Function<Player,byte[]> view) {
        super(view!=null);
        this.privateView=view;
        change(cover);
    }
    void change(byte[] data) {
        if(data.length!=16384) throw new IllegalArgumentException("bad map length");
        this.pixels=data;
        painted.clear();
    }
    void bind(MapView map) {
        map.setTrackingPosition(false);
        map.setUnlimitedTracking(false);
        map.setLocked(true);
        for(var other:List.copyOf(map.getRenderers())) map.removeRenderer(other);
        map.addRenderer(this);
    }
    @Override public void render(MapView view,MapCanvas canvas,Player p) {
        byte[] paint=privateView==null?null:privateView.apply(p);
        if(paint==null || paint.length!=16384) paint=pixels;
        if(painted.put(canvas,paint)==paint) return;
        for(int y=0,k=0;y<128;y++) for(int x=0;x<128;x++) canvas.setPixel(x,y,paint[k++]);
    }
    // Read the actual Paper palette once, on the server thread. The quantizer itself is pure.
    static int[] colors() {
        var rgb=new ArrayList<Integer>();
        for(int i=0;i<256;i++) {
            if(i<4) { rgb.add(0);continue; }
            try { var c=MapPalette.getColor((byte)i); if(c==null) break; rgb.add(c.getRGB()); }
            catch(IndexOutOfBoundsException | IllegalArgumentException ex) { break; }
        }
        if(rgb.size()<200) throw new IllegalStateException("missing map palette");
        return rgb.stream().mapToInt(Integer::intValue).toArray();
    }
    // A shutter underneath each exhibit. Never duplicate a donor's photograph into empty frames.
    static byte[] inlay(int panel,int tile) {
        byte[] plate=new byte[16384];
        int base=new int[]{35,23,51}[panel],ink=new int[]{82,122,126}[panel];
        for(int x=0;x<128;x++) for(int y=0;y<128;y++) {
            int a=(tile%2)*128+x,b=(tile/2)*128+y;
            int dx=Math.abs(a-128),dy=Math.abs(b-128),r=dx+dy,edge=Math.max(dx,dy);
            boolean trim=edge==119 || edge==114 || (edge>103 && r>=213 && r<=218);
            boolean star=(r>34 && r<38 || r>45 && r<48 || r<20 && Math.min(dx,dy)<4);
            plate[y*128+x]=(byte)(trim?74:star?ink:base);
        }
        return plate;
    }
    private static int clamp(int v) { return Math.clamp(v,0,255); }
    static byte[][] print(BufferedImage image,int grid,int[] colors) {
        int n=grid*SIDE;
        if(image.getWidth()!=image.getHeight() || image.getWidth()%n!=0 || grid<1 || grid>3)
            throw new IllegalArgumentException("non-square print");
        int scale=image.getWidth()/n;
        byte[][] result=new byte[grid*grid][16384];
        int[][] now=new int[3][n+2],later=new int[3][n+2];
        int[] channels=new int[3];
        for(int y=0;y<n;y++) {
            int d=y%2==0?1:-1,start=d==1?0:n-1;
            for(int x=start;x>=0 && x<n;x+=d) {
                int r=0,g=0,b=0;
                for(int u=0;u<scale;u++) for(int v=0;v<scale;v++) {
                    int c=image.getRGB(x*scale+u,y*scale+v);
                    r+=c>>16&255;g+=c>>8&255;b+=c&255;
                }
                int m=scale*scale;
                channels[0]=r=clamp((r+m/2)/m+now[0][x+1]/16);
                channels[1]=g=clamp((g+m/2)/m+now[1][x+1]/16);
                channels[2]=b=clamp((b+m/2)/m+now[2][x+1]/16);
                int best=Integer.MAX_VALUE,idx=0;
                for(int i=4;i<colors.length;i++) {
                    int c=colors[i],dr=r-(c>>16&255),dg=g-(c>>8&255),db=b-(c&255);
                    int dist=(2*dr*dr+4*dg*dg+3*db*db);
                    if(dist<best) { best=dist; idx=i; if(dist==0) break; }
                }
                result[y/128*grid+x/128][(y%128)*128+x%128]=(byte)idx;
                for(int i=0;i<3;i++) {
                    int error=channels[i]-(colors[idx]>>(16-i*8)&255);
                    now[i][x+1+d]+=error*7;
                    later[i][x+1-d]+=error*3;
                    later[i][x+1]+=error*5;
                    later[i][x+1+d]+=error;
                }
            }
            var tmp=now; now=later; later=tmp;
            for(int[] line:later) Arrays.fill(line,0);
        }
        return result;
    }
}
