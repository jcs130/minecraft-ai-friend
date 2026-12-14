package org.afuhome.agentfriend;

import java.awt.*;
import java.awt.geom.AffineTransform;
import java.awt.geom.Path2D;
import java.awt.image.BufferedImage;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.regex.Pattern;
import javax.imageio.ImageIO;
import javax.imageio.stream.MemoryCacheImageOutputStream;

/** Immutable server observations only. No player camera, block entities, names or world access.
 * Block data such as stair facing is not part of the observation. Use on a worker thread. */
final class ShelterViews {
    private ShelterViews() {}
    private static final int W = 604, H = 474, GAP = 14;
    private static final Pattern MATERIAL = Pattern.compile("[A-Z0-9_]{1,128}");
    private static final Color PAPER = new Color(0xeff4f7), INK = new Color(0x182e42);
    private record Cell(int x, int y, int z, String material) {}

    static byte[] png(List<String> blocks) {
        if (blocks == null || blocks.isEmpty() || blocks.size() > 15 * 15 * 12)
            throw new IllegalArgumentException("invalid_shelter_sample_size");
        var cells = new ArrayList<Cell>();
        Set<Integer> seen = new HashSet<>();
        for (String line : blocks) {
            if (line == null || line.length() > 144) throw badCell();
            String[] f = line.split(",", 4);
            if (f.length != 4 || !MATERIAL.matcher(f[3]).matches()) throw badCell();
            int x = Integer.parseInt(f[0]), y = Integer.parseInt(f[1]), z = Integer.parseInt(f[2]);
            if (x < -7 || x > 7 || z < -7 || z > 7 || y < -1 || y > 10
                    || !seen.add((x+7) + 15*(z+7) + 225*(y+1))) throw badCell();
            if (!(f[3].equals("AIR") || f[3].equals("CAVE_AIR") || f[3].equals("VOID_AIR")))
                cells.add(new Cell(x,y,z,f[3]));
        }
        if (cells.isEmpty()) throw badCell();
        var image = new BufferedImage(2*W+3*GAP, 2*H+3*GAP, BufferedImage.TYPE_INT_RGB);
        var g = image.createGraphics();
        try {
            g.setRenderingHint(RenderingHints.KEY_ANTIALIASING, RenderingHints.VALUE_ANTIALIAS_ON);
            g.setRenderingHint(RenderingHints.KEY_TEXT_ANTIALIASING, RenderingHints.VALUE_TEXT_ANTIALIAS_ON);
            g.setColor(INK);
            g.fillRect(0,0,image.getWidth(),image.getHeight());
            for (int i=0; i<4; i++) panel(g, cells, i);
        } finally { g.dispose(); }
        var bytes = new ByteArrayOutputStream();
        try (var target = new MemoryCacheImageOutputStream(bytes)) {
            if (!ImageIO.write(image, "png", target)) throw new IOException("PNG writer unavailable");
        } catch (IOException e) { throw new UncheckedIOException(e); }
        return bytes.toByteArray();
    }

    private static IllegalArgumentException badCell() { return new IllegalArgumentException("invalid_shelter_cell"); }

    private static void panel(Graphics2D page, List<Cell> cells, int i) {
        var g = (Graphics2D)page.create(GAP+i%2*(W+GAP),GAP+i/2*(H+GAP),W,H);
        try {
            g.setColor(PAPER);
            g.fillRoundRect(0,0,W,H,16,16);
            g.setColor(new Color(0xdde7ed));
            g.fillRect(0,46,W,1);
            g.setColor(new Color(0x126c70));
            g.fillRoundRect(13,9,32,28,7,7);
            g.setFont(new Font(Font.SANS_SERIF,Font.BOLD,18));
            g.setColor(Color.WHITE);
            g.drawString(String.valueOf((char)('A'+i)),22,30);
            g.setColor(INK);
            String title = switch(i) {
                case 0 -> "Exterior    /    SE";
                case 1 -> "Exterior    /    NW";
                case 2 -> "Top view    /    Full height";
                default -> "Cutaway    /    Bed level";
            };
            g.drawString(title,57,30);
            g.setFont(new Font(Font.SANS_SERIF,Font.PLAIN,16));
            String side = i==3 ? "Y -1 to +1    /    N up" : i==2 ? "N up" : "Block model";
            g.drawString(side,W-16-g.getFontMetrics().stringWidth(side),29);
            if (i<2) iso(g,cells,i==0 ? 1 : -1);
            else overhead(g,cells,i==3);
        } finally { g.dispose(); }
    }

    // Opposite true isometric views. Each horizontal half tile is sqrt(3) times its rise.
    private static void iso(Graphics2D g, List<Cell> cells, int sign) {
        var sorted = new ArrayList<>(cells);
        sorted.sort(Comparator.comparingInt((Cell c) -> sign*(c.x+c.z) + c.y)
                .thenComparingInt(Cell::y).thenComparingInt(Cell::x));
        int left=100, right=-100, top=100, bottom=-100;
        for (Cell c: sorted) {
            int u=sign*(c.x-c.z), v=sign*(c.x+c.z)-2*c.y;
            left=Math.min(left,u-1); right=Math.max(right,u+1);
            top=Math.min(top,v-3); bottom=Math.max(bottom,v+1);
        }
        double h = Math.min(40, Math.min((W-40)/((right-left)*Math.sqrt(3)), (H-85.0)/(bottom-top)));
        double w = Math.sqrt(3)*h, cx = (W-w*(left+right))/2, cy = (H+46-h*(top+bottom))/2;
        for (Cell c: sorted) {
            String m = c.material;
            boolean torch = torch(m), glass = glass(m);
            double b=torch ? .14 : box(m) ? .44 : .5;
            double height=bed(m) ? .56 : m.endsWith("_SLAB") ? .5 : torch ? .75 : box(m) ? .88 : 1;
            double x=cx+sign*(c.x-c.z)*w, y=cy+(sign*(c.x+c.z)-2*c.y)*h;
            double a=2*w*b, d=2*h*b, roof=y-2*height*h;
            Color color=color(m);
            face(g, shade(color,.83),x-a,roof,x,roof+d,x,y+d,x-a,y);
            face(g, shade(color,.66),x+a,roof,x,roof+d,x,y+d,x+a,y);
            face(g,color,x,roof-d,x+a,roof,x,roof+d,x-a,roof);
            var saved = g.getTransform();
            g.transform(new AffineTransform(a,d,-a,d,x,roof-d));
            topDetail(g,m);
            g.setTransform(saved);
            if (glass) {
                g.setColor(new Color(255,255,255,195));
                g.drawLine((int)(x-a*.7),(int)(roof+d*.5),(int)(x-a*.4),(int)(roof+d*1.7));
            }
        }
    }

    private static void face(Graphics2D g, Color color, double... xy) {
        var path=new Path2D.Double();
        path.moveTo(xy[0],xy[1]);
        for(int n=2;n<xy.length;n+=2)path.lineTo(xy[n],xy[n+1]);
        path.closePath();
        g.setColor(color);g.fill(path);
        g.setColor(new Color(26,42,52,100));g.draw(path);
    }

    private static void overhead(Graphics2D g, List<Cell> cells, boolean cut) {
        int minX=0,maxX=0,minZ=0,maxZ=0;
        for(Cell c:cells){
            minX=Math.min(minX,c.x);maxX=Math.max(maxX,c.x);
            minZ=Math.min(minZ,c.z);maxZ=Math.max(maxZ,c.z);
        }
        int step=Math.min(64,Math.min((W-30)/(maxX-minX+1),(H-75)/(maxZ-minZ+1)));
        int x0=(W-step*(maxX-minX+1))/2,y0=(H+46-step*(maxZ-minZ+1))/2;
        var sorted=new ArrayList<>(cells);
        sorted.sort(Comparator.comparingInt(Cell::y).thenComparingInt(Cell::x).thenComparingInt(Cell::z));
        for(Cell c:sorted){
            if(cut && c.y>1)continue;
            String m=c.material;
            int pad=torch(m)?step/3:box(m)?2:0;
            int x=x0+(c.x-minX)*step+pad,z=y0+(c.z-minZ)*step+pad,s=step-2*pad;
            Color fill=color(m);
            // In the section view walls at head height would otherwise merge into
            // a floor built from identical planks. Distinguish the roof steps too.
            if (cut && c.y==1 && !glass(m) && !torch(m) && !bed(m)) fill=shade(fill,.70);
            else if (!cut && c.y>=2) fill=shade(fill,.80+.02*c.y);
            g.setColor(fill);g.fillRect(x,z,s,s);
            g.setColor(new Color(28,47,54,85));g.drawRect(x,z,s,s);
            var saved=g.getTransform();
            g.translate(x,z);g.scale(s,s);
            topDetail(g,m);
            g.setTransform(saved);
        }
    }

    private static boolean torch(String m){return m.endsWith("TORCH")||m.endsWith("LANTERN");}
    private static boolean box(String m){return m.endsWith("CHEST")||m.equals("BARREL");}
    private static boolean glass(String m){return m.contains("GLASS");}
    private static boolean bed(String m){return m.equals("BED_FOOT")||m.equals("BED_HEAD")||m.endsWith("_BED");}
    private static Color shade(Color c,double k){
        return new Color((int)(c.getRed()*k),(int)(c.getGreen()*k),(int)(c.getBlue()*k),c.getAlpha());
    }
    private static Color color(String m) {
        if(bed(m))return new Color(0xf05246);
        if(glass(m))return new Color(63,192,226,120);
        if(torch(m))return new Color(0xffd43e);
        if(box(m))return new Color(0xbe7730);
        if(m.equals("GRASS_BLOCK"))return new Color(0xa2bf75);
        if(m.contains("DIRT")||m.equals("FARMLAND"))return new Color(0xa68260);
        if(m.endsWith("_LOG")||m.endsWith("_WOOD"))return new Color(0x97613d);
        if(m.contains("BRICK")&&!m.contains("STONE"))return new Color(0xbe6653);
        if(m.contains("PLANKS")||m.contains("OAK")||m.contains("SPRUCE")||m.contains("BIRCH"))
            return new Color(m.startsWith("SPRUCE")||m.startsWith("DARK_OAK")?0xb58451:0xe5b878);
        if(m.equals("WATER"))return new Color(0x629bc4);
        if(m.endsWith("_WOOL")||m.contains("QUARTZ"))return new Color(0xe3e0d7);
        if(m.contains("FURNACE")||m.contains("DEEPSLATE"))return new Color(0x4b555d);
        return new Color(0x969fa3);
    }

    private static void topDetail(Graphics2D g,String m){
        g.scale(.01,.01);
        g.setColor(new Color(57,37,23,95));
        if(m.contains("PLANKS")){
            g.fillRect(0,31,100,4);g.fillRect(0,64,100,4);g.fillRect(29,0,3,31);g.fillRect(65,35,3,30);
        }else if(m.contains("BRICK")||m.contains("COBBLE")){
            g.fillRect(0,48,100,4);g.fillRect(27,0,4,48);g.fillRect(70,52,4,48);
        }else if(m.endsWith("_LOG")||box(m)){
            g.fillRect(5,5,90,90);g.setColor(new Color(0xe3aa69));g.fillRect(15,15,70,70);
            if(box(m)){g.setColor(new Color(0x57341c));g.fillRect(10,44,80,12);}
        }else if(m.equals("BED_HEAD")){
            g.setColor(Color.WHITE);g.fillRoundRect(8,8,84,84,16,16);
        }else if(glass(m)){
            g.setColor(new Color(245,255,255,200));
            g.fillPolygon(new int[]{5,5,66,50},new int[]{50,66,5,5},4);
            g.fillPolygon(new int[]{40,53,95,95},new int[]{95,95,53,40},4);
        }else if(torch(m)){
            g.setColor(new Color(0xfff7c2));g.fillRect(20,20,60,60);
        }
    }
}
